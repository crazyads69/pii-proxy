import type { Span } from "../detect/types";

/**
 * Client for the optional NER sidecar (`ner-sidecar/server.py`), which runs a
 * small local model and returns character spans.
 *
 *   POST {url}/detect {"texts": ["..."], "threshold": 0.6}
 *   200 {"results": [[{"start": 0, "end": 12, "label": "PERSON", "score": 0.98}], ...]}
 */
export interface NerOptions {
  url: string;
  timeoutMs: number;
  threshold: number;
  minChars: number;
  maxChars: number;
  /** Model label (case-insensitive, B-/I- prefix ignored) -> token label. Unmapped labels are dropped. */
  labelMap: Readonly<Record<string, string>>;
}

interface WireEntity {
  start: number;
  end: number;
  label: string;
  score: number;
}

const TRIM = /[\s,.;:()"'`]/;
const P_NER = 40;

export class NerClient {
  private readonly labels: Map<string, string>;
  private readonly endpoint: URL;

  constructor(private readonly opts: NerOptions) {
    this.labels = new Map(Object.entries(opts.labelMap).map(([k, v]) => [k.toUpperCase(), v.toUpperCase()]));
    this.endpoint = new URL("/detect", opts.url);
  }

  accepts(text: string): boolean {
    return text.length >= this.opts.minChars && text.length <= this.opts.maxChars && /\p{L}/u.test(text);
  }

  async detect(texts: string[]): Promise<Span[][]> {
    const res = await fetch(this.endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ texts, threshold: this.opts.threshold }),
      signal: AbortSignal.timeout(this.opts.timeoutMs),
    });
    if (!res.ok) throw new Error(`NER sidecar HTTP ${res.status}`);
    const data = (await res.json()) as { results?: unknown };
    if (!Array.isArray(data.results) || data.results.length !== texts.length) {
      throw new Error("NER sidecar returned a malformed response");
    }
    return (data.results as WireEntity[][]).map((entities, i) => this.toSpans(texts[i], entities ?? []));
  }

  private toSpans(text: string, entities: WireEntity[]): Span[] {
    const spans: Span[] = [];
    for (const e of entities) {
      const type = this.labels.get(
        String(e.label)
          .toUpperCase()
          .replace(/^[BI]-/, ""),
      );
      if (!type || !(e.score >= this.opts.threshold)) continue;
      let { start, end } = e;
      if (!(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end <= text.length && end > start)) continue;
      // models often include surrounding whitespace or punctuation
      while (start < end && TRIM.test(text[start])) start++;
      while (end > start && TRIM.test(text[end - 1])) end--;
      if (end - start < 2) continue;
      spans.push({ start, end, type, value: text.slice(start, end), priority: P_NER, context: true });
    }
    return spans;
  }
}
