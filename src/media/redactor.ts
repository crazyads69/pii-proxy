import type { Span } from "../detect/types";
import type { NerClient } from "../ner/client";
import type { Redactor } from "../redact/redactor";
import type { Counts, RedactContext } from "../redact/text";
import type { MediaItem } from "../redact/walker";
import { buildText, type Mask, type OcrLine, ocrSpans, toMasks } from "./ocr";

export interface OcrOptions {
  /** Sidecar base URL (sidecar/server.py). */
  url: string;
  timeoutMs: number;
  /** Bytes of redacted media kept in memory (keyed by SHA-256 of the input). */
  cacheBytes: number;
  /** Add a text block after each redacted image/PDF listing the tokens painted on it. */
  annotate: boolean;
}

export class SidecarError extends Error {}

function labelsOf(masks: readonly Mask[]): string[] {
  return [...new Set(masks.map((m) => m.label).filter(Boolean))];
}

interface CacheEntry {
  data: string;
  mediaType: string;
  /** Tokens painted on the media, in reading order. */
  labels: string[];
  counts: Counts;
  blocked: string[];
}

export interface MediaResult {
  counts: Counts;
  blocked: string[];
  changed: boolean;
  ocrCalls: number;
  cacheHits: number;
}

/**
 * Redacts inline images and PDFs: OCR (or the PDF text layer) -> the same
 * detectors, sticky values, vault and actions as text -> boxes painted black
 * with the token written inside (PDF: text removed from the content stream).
 * Output is cached by input hash so every turn re-sends identical bytes.
 */
export class MediaRedactor {
  private readonly cache = new Map<string, CacheEntry>();
  private cacheSize = 0;

  constructor(
    private readonly redactor: Redactor,
    private readonly opts: OcrOptions,
    private readonly ner?: NerClient,
  ) {}

  async redact(items: readonly MediaItem[]): Promise<MediaResult> {
    const res: MediaResult = { counts: {}, blocked: [], changed: false, ocrCalls: 0, cacheHits: 0 };
    for (const item of items) {
      const key = new Bun.CryptoHasher("sha256").update(item.kind).update(item.mediaType).update(item.data).digest("hex");
      let entry = this.cache.get(key);
      if (entry) res.cacheHits++;
      else {
        entry = item.kind === "pdf" ? await this.pdf(item) : await this.image(item);
        res.ocrCalls++;
        this.remember(key, entry);
      }
      for (const [k, n] of Object.entries(entry.counts)) res.counts[k] = (res.counts[k] ?? 0) + n;
      res.blocked.push(...entry.blocked);
      if (entry.data !== item.data || entry.mediaType !== item.mediaType) {
        item.set(entry.data, entry.mediaType);
        res.changed = true;
      }
      if (this.opts.annotate && entry.labels.length) {
        // Vision models read most painted tokens, but not always every letter; this gives
        // the exact tokens (restorable in the answer) next to the picture.
        item.annotate(`[pii-proxy] Values hidden in the ${item.kind === "pdf" ? "document" : "image"} above: ${entry.labels.join(", ")}`);
        res.changed = true;
      }
    }
    return res;
  }

  private async image(item: MediaItem): Promise<CacheEntry> {
    const ocr = await this.call<{ lines: OcrLine[]; frames?: number }>("/ocr/image", { data: item.data, media_type: item.mediaType });
    const ctx: RedactContext = { counts: {}, blocked: new Set() };
    const masks = await this.masksFor(ocr.lines, ctx);
    const blocked = [...ctx.blocked];
    // an animated image is always re-rendered: only its first frame was scanned, the rest are dropped
    if (!masks.length && !((ocr.frames ?? 1) > 1))
      return { data: item.data, mediaType: item.mediaType, labels: [], counts: ctx.counts, blocked };
    const out = await this.call<{ data: string; media_type: string }>("/render/image", {
      data: item.data,
      media_type: item.mediaType,
      masks,
    });
    return { data: out.data, mediaType: out.media_type, labels: labelsOf(masks), counts: ctx.counts, blocked };
  }

  private async pdf(item: MediaItem): Promise<CacheEntry> {
    const doc = await this.call<{ pages: { lines: OcrLine[] }[] }>("/pdf/words", { data: item.data });
    const ctx: RedactContext = { counts: {}, blocked: new Set() };
    const masks: (Mask & { page: number })[] = [];
    for (let p = 0; p < doc.pages.length; p++) {
      for (const m of await this.masksFor((doc.pages[p] as { lines: OcrLine[] }).lines, ctx)) masks.push({ ...m, page: p });
    }
    // always rewritten: metadata, attachments and form fields are dropped even without masks
    const out = await this.call<{ data: string }>("/pdf/redact", { data: item.data, masks });
    return { data: out.data, mediaType: "application/pdf", labels: labelsOf(masks), counts: ctx.counts, blocked: [...ctx.blocked] };
  }

  private async masksFor(lines: OcrLine[], ctx: RedactContext): Promise<Mask[]> {
    const t = buildText(lines);
    if (!t.text.trim()) return [];
    const extra: Span[] = ocrSpans(t.text);
    if (this.ner?.accepts(t.text)) extra.push(...((await this.ner.detect([t.text]))[0] ?? []));
    return toMasks(t, this.redactor.planText(t.text, extra, ctx));
  }

  private async call<T>(path: string, body: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(new URL(path, this.opts.url), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.opts.timeoutMs),
      });
    } catch (e) {
      throw new SidecarError(`OCR sidecar unreachable at ${this.opts.url} (${(e as Error).message})`);
    }
    if (!res.ok) throw new SidecarError(`OCR sidecar ${path} HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  private remember(key: string, e: CacheEntry) {
    const size = e.data.length;
    if (size > this.opts.cacheBytes) return;
    while (this.cacheSize + size > this.opts.cacheBytes && this.cache.size) {
      const [oldest, old] = this.cache.entries().next().value as [string, CacheEntry];
      this.cache.delete(oldest);
      this.cacheSize -= old.data.length;
    }
    this.cache.set(key, e);
    this.cacheSize += size;
  }
}
