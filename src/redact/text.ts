import { detect, resolveSpans, selfDetectable } from "../detect/detect";
import type { DetectorOptions, Span } from "../detect/types";
import type { Matcher } from "../matcher";
import { labelOf, tokenLabel } from "../token";
import type { Vault } from "../vault";

export type Counts = Record<string, number>;

/** `text.slice(start, end)` is replaced by `text`. */
export interface Replacement {
  start: number;
  end: number;
  text: string;
}

/**
 * What happens to a detected value, per token label:
 * - token: reversible placeholder (default); restored in responses
 * - mask:  irreversible `[REDACTED_<TYPE>]`; the real value never comes back
 * - block: like mask, and the request is refused (see RedactResult.blocked)
 */
export type Action = "token" | "mask" | "block";

/** Per-call accumulator. */
export interface RedactContext {
  counts: Counts;
  /** Labels whose action is "block" that were found. */
  blocked: Set<string>;
}

const STICKY = "STICKY";
const SELF_DETECT_MEMO = 50_000;

/** Turns spans in a string into tokens. Stateless apart from the vault. */
export class TextRedactor {
  /** value -> whether detectors find it without context (pure, so memoizable). */
  private readonly selfDetect = new Map<string, boolean>();

  constructor(
    private readonly vault: Vault,
    private readonly detectors: DetectorOptions,
    private readonly stickyEnabled: boolean,
    private readonly actions: ReadonlyMap<string, Action> = new Map(),
  ) {}

  /** Full pass: detectors + `extra` spans (NER) + sticky values. */
  redact(text: string, extra: readonly Span[], ctx: RedactContext, sticky: Matcher | undefined): string {
    if (!text) return text;
    const spans = detect(text, this.detectors);
    for (const s of extra) if (!this.detectors.allowValues.has(s.value)) spans.push(s);
    if (this.stickyEnabled && sticky) pushSticky(text, sticky, spans);
    return this.render(text, resolveSpans(spans), ctx);
  }

  /**
   * Same detection as `redact`, but returns the replacement for each span
   * instead of the rewritten string (used to paint tokens onto images/PDFs).
   */
  plan(text: string, extra: readonly Span[], ctx: RedactContext, sticky: Matcher | undefined): Replacement[] {
    if (!text) return [];
    const spans = detect(text, this.detectors);
    for (const s of extra) if (!this.detectors.allowValues.has(s.value)) spans.push(s);
    if (this.stickyEnabled && sticky) pushSticky(text, sticky, spans);
    const out: Replacement[] = [];
    for (const s of resolveSpans(spans)) {
      if (s.protect) continue;
      out.push({ start: s.start, end: s.end, text: this.replacement(s.type, s.value, s.context === true, ctx) });
    }
    return out;
  }

  /** Whether `text` contains a whole-word occurrence of any literal in `m`. */
  containsSticky(text: string, m: Matcher): boolean {
    const spans: Span[] = [];
    pushSticky(text, m, spans);
    return spans.length > 0;
  }

  /** Token for a whole structured value (e.g. `tool_use.input.fullName`). */
  tokenizeValue(type: string, value: string, ctx: RedactContext): string {
    return this.replacement(type, value, true, ctx);
  }

  /** Placeholder for one value, applying the configured action. */
  private replacement(type: string, value: string, context: boolean, ctx: RedactContext): string {
    const label = type === STICKY ? labelOf(this.vault.tokenFor("PII", value)) : tokenLabel(type);
    const action = this.actions.get(label) ?? "token";
    bump(ctx.counts, label);
    const sticky = context && this.stickyEnabled && !this.isSelfDetectable(value);
    if (action === "token") return this.vault.tokenFor(label, value, sticky);
    // Masked values never come back, but context-only ones are still
    // registered so their later occurrences (without context) are found too.
    if (sticky) this.vault.tokenFor(label, value, true);
    if (action === "block") ctx.blocked.add(label);
    return `[REDACTED_${label}]`;
  }

  private isSelfDetectable(value: string): boolean {
    let v = this.selfDetect.get(value);
    if (v === undefined) {
      v = selfDetectable(value, this.detectors);
      if (this.selfDetect.size >= SELF_DETECT_MEMO) this.selfDetect.clear();
      this.selfDetect.set(value, v);
    }
    return v;
  }

  private render(text: string, spans: readonly Span[], ctx: RedactContext): string {
    let out = "";
    let pos = 0;
    let changed = false;
    for (const s of spans) {
      if (s.protect) continue;
      out += text.slice(pos, s.start) + this.replacement(s.type, s.value, s.context === true, ctx);
      pos = s.end;
      changed = true;
    }
    return changed ? out + text.slice(pos) : text;
  }
}

/** Sticky values match as whole words (enforced by the matcher's regex). */
function pushSticky(text: string, matcher: Matcher, into: Span[]) {
  for (const [start, end] of matcher.findAll(text)) {
    into.push({ start, end, type: STICKY, value: text.slice(start, end), priority: 60 });
  }
}

function bump(counts: Counts, label: string) {
  counts[label] = (counts[label] ?? 0) + 1;
}
