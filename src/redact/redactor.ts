import { isMeaningfulValue } from "../detect/keys";
import type { DetectorOptions, Span } from "../detect/types";
import { LiteralMatcher, type Matcher } from "../matcher";
import type { NerClient } from "../ner/client";
import type { Vault } from "../vault";
import { Lru } from "./lru";
import { type Action, type Counts, type RedactContext, type Replacement, TextRedactor } from "./text";
import { type Scope, type Slot, walkRequest } from "./walker";

export interface RedactorOptions {
  detectors: DetectorOptions;
  sticky: boolean;
  ner?: { client: NerClient; scopes: ReadonlySet<Scope>; onError: "skip" | "block" };
  cacheEntries: number;
  /** Per token label; default "token". */
  actions?: ReadonlyMap<string, Action>;
}

export interface RedactResult {
  /** Replacements per token label. */
  counts: Counts;
  /** Labels configured with action "block" that were found; the caller must not forward. */
  blocked: string[];
  /** Whether any slot changed (if not, the original bytes can be forwarded). */
  changed: boolean;
  /** Strings forwarded unchanged on purpose; input for the guard. */
  untouched: string[];
  media: { images: number; pdfs: number };
  cacheHits: number;
  nerCalls: number;
  nerError?: string;
}

/** Texts shorter than this are cheaper to redact than to look up. */
const CACHE_MIN_LENGTH = 64;

interface CacheEntry {
  out: string;
  /** Sticky generation the output is valid for. */
  stickyGen: number;
  /** NER spans for the input (so the entry can be recomputed without NER). */
  extra: Span[];
  blocked: string[];
  /** Whether NER spans are part of `out` (false when NER does not apply or failed). */
  ner: boolean;
}

interface Work {
  slot: Slot;
  input: string;
  out: string;
  gen: number;
  extra: Span[];
  blocked: string[];
  /** NER applies to this slot (scope and length). */
  wantNer: boolean;
  /** NER spans were obtained for `input`. */
  ner: boolean;
  /** Replacements made when `out` was computed in this request (undefined for cache hits). */
  counts?: Counts;
}

/**
 * Redacts Anthropic Messages request bodies.
 *
 * Output for a string is a pure function of (string, NER spans, sticky set),
 * independent of what was seen before or in which order — so after a restart
 * the re-sent history is redacted to the same bytes, and the redacted prefix
 * only changes when a value learned later actually occurs in an earlier turn.
 *
 * Claude Code re-sends the whole conversation on every turn, so results are
 * cached by input string: after the first turn only new content is scanned.
 */
export class Redactor {
  private readonly text: TextRedactor;
  private readonly cache: Lru<string, CacheEntry>;

  constructor(
    private readonly vault: Vault,
    private readonly opts: RedactorOptions,
  ) {
    this.text = new TextRedactor(vault, opts.detectors, opts.sticky, opts.actions);
    this.cache = new Lru(opts.cacheEntries);
  }

  /** Redacts one standalone string (CLI `scan`, tests). */
  /**
   * Replacements for text that is not part of the JSON body (OCR output),
   * with the same detectors, sticky values, actions and vault as the body.
   */
  planText(text: string, extra: readonly Span[], ctx: RedactContext): Replacement[] {
    return this.text.plan(text, extra, ctx, this.opts.sticky ? this.vault.stickyMatcher() : undefined);
  }

  async redactString(text: string): Promise<{ text: string; result: RedactResult }> {
    const body = { messages: [{ role: "user", content: text }] };
    const result = await this.redactBody(body);
    return { text: body.messages[0].content, result };
  }

  /** Redacts `body` in place. */
  async redactBody(body: unknown): Promise<RedactResult> {
    const { slots, untouched, media } = walkRequest(body);
    const result: RedactResult = { counts: {}, blocked: [], changed: false, untouched, media, cacheHits: 0, nerCalls: 0 };
    const blocked = new Set<string>();
    const genAtStart = this.vault.stickyGen;
    const matcherAtStart = this.vault.stickyMatcher();
    const work: Work[] = [];

    // 1) structured fields, cache hits, and the list of misses
    const misses: Work[] = [];
    for (const slot of slots) {
      const input = slot.get();
      const keyType = slot.key ? this.opts.detectors.keyTypes.get(slot.key) : undefined;
      if (keyType && this.opts.detectors.keys && isMeaningfulValue(input, keyType) && !this.opts.detectors.allowValues.has(input)) {
        const ctx: RedactContext = { counts: result.counts, blocked };
        this.assign(slot, this.text.tokenizeValue(keyType, input, ctx), result);
        continue;
      }
      const wantNer = this.wantsNer(slot.scope, input);
      // an entry made without NER (other scope, or the sidecar failed) is not reused where NER applies, and vice versa
      const cached = input.length >= CACHE_MIN_LENGTH ? this.cache.get(input) : undefined;
      const hit = cached && cached.ner === wantNer ? cached : undefined;
      const w: Work = {
        slot,
        input,
        out: hit?.out ?? "",
        gen: hit?.stickyGen ?? -1,
        extra: hit?.extra ?? [],
        blocked: hit?.blocked ?? [],
        wantNer,
        ner: hit?.ner ?? false,
      };
      if (hit) result.cacheHits++;
      else misses.push(w);
      work.push(w);
    }

    // 2) optional NER over cache misses, one batched call
    const nerSpans = await this.runNer(misses, result);

    // 3) detectors (+ sticky values known when the request arrived)
    for (const w of misses) {
      const spans = w.wantNer ? nerSpans.get(w.input) : undefined;
      w.extra = spans ?? [];
      w.ner = spans !== undefined;
      this.compute(w, matcherAtStart, genAtStart);
    }

    // 4) values learned later (in this request, or since a cache entry was
    //    made) are applied by recomputing from the original input — only for
    //    strings that actually contain one of them.
    const genNow = this.vault.stickyGen;
    const stale = work.filter((w) => w.gen !== genNow);
    if (stale.length) {
      const matcher = this.vault.stickyMatcher();
      const deltas = new Map<number, LiteralMatcher>();
      for (const w of stale) {
        let delta = deltas.get(w.gen);
        if (!delta) {
          delta = new LiteralMatcher(this.vault.stickySince(w.gen), { wholeWords: true });
          deltas.set(w.gen, delta);
        }
        if (delta.size > 0 && this.text.containsSticky(w.input, delta)) this.compute(w, matcher, genNow);
        else w.gen = genNow;
      }
    }

    // 5) write back, remember, collect
    for (const w of work) {
      this.assign(w.slot, w.out, result);
      for (const [label, n] of Object.entries(w.counts ?? {})) result.counts[label] = (result.counts[label] ?? 0) + n;
      for (const b of w.blocked) blocked.add(b);
      if (w.input.length >= CACHE_MIN_LENGTH) {
        this.cache.set(w.input, { out: w.out, stickyGen: w.gen, extra: w.extra, blocked: w.blocked, ner: w.ner });
      }
    }
    result.blocked = [...blocked];
    return result;
  }

  private compute(w: Work, matcher: Matcher | undefined, gen: number) {
    w.counts = {};
    const ctx: RedactContext = { counts: w.counts, blocked: new Set() };
    w.out = this.text.redact(w.input, w.extra, ctx, matcher);
    w.gen = gen;
    w.blocked = [...ctx.blocked];
  }

  private assign(slot: Slot, next: string, result: RedactResult) {
    if (next !== slot.get()) {
      slot.set(next);
      result.changed = true;
    }
  }

  private wantsNer(scope: Scope, text: string): boolean {
    const ner = this.opts.ner;
    return Boolean(ner?.scopes.has(scope) && ner.client.accepts(text));
  }

  /** NER spans per text; texts missing from the map got none (NER off, or the sidecar failed). */
  private async runNer(pending: Work[], result: RedactResult): Promise<Map<string, Span[]>> {
    const spans = new Map<string, Span[]>();
    const ner = this.opts.ner;
    if (!ner) return spans;
    const texts = [...new Set(pending.filter((p) => p.wantNer).map((p) => p.input))];
    if (texts.length === 0) return spans;
    result.nerCalls++;
    try {
      const found = await ner.client.detect(texts);
      for (const [i, t] of texts.entries()) spans.set(t, found[i] ?? []);
    } catch (e) {
      result.nerError = e instanceof Error ? e.message : String(e);
      if (ner.onError === "block") throw new Error(`NER unavailable: ${result.nerError}`);
    }
    return spans;
  }
}
