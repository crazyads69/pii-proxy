import { entropy, isPlaceholderSecret, isPlausibleSecret } from "../detect/secrets";
import type { Span } from "../detect/types";
import type { Replacement } from "../redact/text";

/** One OCR'd word with its box in image pixels (or PDF points). */
export interface OcrWord {
  text: string;
  box: [number, number, number, number];
  conf?: number;
}
export interface OcrLine {
  words: OcrWord[];
}

/** Words joined by spaces, lines by "\n"; `index[i]` is word i's [start, end) in `text`. */
export interface OcrText {
  text: string;
  words: { start: number; end: number; box: OcrWord["box"]; line: number }[];
}

export function buildText(lines: readonly OcrLine[]): OcrText {
  let text = "";
  const words: OcrText["words"] = [];
  lines.forEach((ln, li) => {
    if (li > 0) text += "\n";
    ln.words.forEach((w, wi) => {
      if (wi > 0) text += " ";
      words.push({ start: text.length, end: text.length + w.text.length, box: w.box, line: li });
      text += w.text;
    });
  });
  return { text, words };
}

const P_OCR = 30; // below every text detector: a real CARD/PHONE/... span wins on ties

/**
 * Extra rules for OCR output, which misreads characters (0/9, O/0, l/1) and
 * splits long tokens at spaces. On an image a false positive only blacks out
 * a few words, while a miss lets the DLP see the value, so these are broad:
 *  - any run of >= 9 digits with single separators (phones, CCCD, cards,
 *    accounts, even when a digit was misread and Luhn/province checks fail)
 *  - on a line naming a key/token/secret/password: the value to end of line
 *  - a provider prefix (ghp_, sk-, AKIA, ...) and the random-looking words after it
 *  - any long random-looking word (>= 20 chars), as for a standalone key
 *  - e-mail addresses with OCR spacing/misreads ("an. nguyen@gmaiL. com")
 */
// separators of up to 2 chars: OCR turns "9704-1532-7588" into "9704-1532- 7588"
const OCR_DIGITS = /(?<![\p{L}\p{N}])\d(?:[ .\-/–—]{0,2}\d){8,}(?![\p{L}\p{N}])/gu;
// OCR confuses 0/O, 1/l/I and 3/E: "GITHUB_TOKEN" is often read as "GTTHUB_T0KEN"
const OCR_SECRET_LINE =
  /(?:api[_ -]?k[e3]y|acc[e3]ss[_ -]?k[e3]y|s[e3]cr[e3]t|t[o0]k[e3]n|pa[s5][s5]w(?:[o0]r)?d|pwd|b[e3]ar[e3]r|auth[o0]rizati[o0]n|cr[e3]d[e3]ntial|privat[e3][_ -]?k[e3]y|c[o0][o0]ki[e3])[\w.-]*["'”’]?\s*[:=]\s*(.+)$/gim;
const OCR_PREFIX =
  /(?<![A-Za-z0-9])(?:gh[pousr]_|github_pat_|glpat-|xox[abporse]-|sk[-_]|rk_|pk_live_|AKIA|ASIA|AIza|npm_|pypi-|hf_|dop_v1_|shp(?:at|ss|ca)_|cf(?:at|k|ut)_|lin_api_|dp\.st\.|eyJ)\S*(?:\s+[A-Za-z0-9_\-+/=]{3,}){0,6}/g;
const WORD = /\S{20,}/g;
// "Email: <anything up to , ) " ;>" — the value even when "@" itself was misread
const OCR_EMAIL_LABEL = /(?:e-?mail|thư điện tử)["'”]?\s*[:=]?\s*["“']?([^,;)"”'\n]{6,60})/giu;
const DATE_TIME =
  /(?<!\d)(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4})(?:[ T]\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?)?(?!\d)|(?<!\d)\d{1,2}:\d{2}(?::\d{2})?(?!\d)/g;
// Monospace OCR inserts spaces after dots and misreads letters: "trang. 757@acme. vn", "qun.631@gmaiL. com"
const OCR_EMAIL =
  /[\w%+-][\w.%+-]*(?:(?<=\.)\s[\w%+-][\w.%+-]*)*(?:\(?[@©®]\)?|A(?=(?:gmail|yahoo|hotmail|outlook|icloud|proton|acme)\b))[\w\\|-]+(?:\s?[.,]{1,2}\s?[\w\\|-]+)*\s?[.,]{1,2}\s?[A-Za-z]{2,10}(?![\w])/gu;

function trimValue(v: string): [number, number] {
  let a = 0;
  let b = v.length;
  while (a < b && /[\s"'“”‘’`,;]/.test(v[a] as string)) a++;
  while (b > a && /[\s"'“”‘’`,;]/.test(v[b - 1] as string)) b--;
  return [a, b];
}

function randomish(w: string): boolean {
  return /\d/.test(w) || (/[a-z]/.test(w) && /[A-Z]/.test(w) && entropy(w) >= 3);
}

export function ocrSpans(text: string): Span[] {
  const out: Span[] = [];
  const add = (start: number, end: number, type: string) => {
    if (end - start >= 2) out.push({ start, end, type, value: text.slice(start, end), priority: P_OCR });
  };
  // timestamps are not identifiers: blank them (same length) before the digit-run rule
  const noDates = text.replace(DATE_TIME, (d) => "x".repeat(d.length));
  for (const m of noDates.matchAll(OCR_DIGITS)) add(m.index, m.index + m[0].length, "ID");
  for (const m of text.matchAll(OCR_EMAIL)) add(m.index, m.index + m[0].length, "EMAIL");
  for (const m of text.matchAll(OCR_EMAIL_LABEL)) {
    const v = m[1] as string;
    const [a, b] = trimValue(v);
    const value = v.slice(a, b);
    if (!value.includes(".") || /\s{2,}/.test(value) || value.split(/\s+/).length > 5) continue;
    const start = m.index + m[0].length - v.length + a;
    add(start, start + value.length, "EMAIL");
  }
  for (const m of text.matchAll(OCR_SECRET_LINE)) {
    const v = m[1] as string;
    const [a, b] = trimValue(v);
    const value = v.slice(a, b);
    if (value.length < 4 || isPlaceholderSecret(value) || /^(?:process\.env|os\.environ|\$\{)/.test(value)) continue;
    const start = m.index + m[0].length - v.length + a;
    add(start, start + value.length, "SECRET");
  }
  for (const m of text.matchAll(OCR_PREFIX)) {
    // keep the prefix word and the following words while they look random
    const parts = m[0].split(/(\s+)/);
    let len = (parts[0] as string).length;
    for (let i = 1; i + 1 < parts.length; i += 2) {
      if (!randomish(parts[i + 1] as string)) break;
      len += (parts[i] as string).length + (parts[i + 1] as string).length;
    }
    if (len >= 12 && !isPlaceholderSecret(m[0].slice(0, len))) add(m.index, m.index + len, "SECRET");
  }
  for (const m of text.matchAll(WORD)) {
    const [a, b] = trimValue(m[0]);
    const w = m[0].slice(a, b);
    if (w.length >= 20 && /\d/.test(w) && !/[/\\]/.test(w) && !w.includes("@") && isPlausibleSecret("token", w)) {
      add(m.index + a, m.index + b, "SECRET");
    }
  }
  return out;
}

export interface Mask {
  box: [number, number, number, number];
  /** Token or `[REDACTED_X]` painted inside the box (first box of a value only). */
  label: string;
}

/**
 * Pixel boxes covering each replaced character range. A range inside one OCR
 * word gets a proportional slice of the word's box; a range across words is
 * one box per line.
 */
export function toMasks(t: OcrText, reps: readonly Replacement[]): Mask[] {
  const masks: Mask[] = [];
  for (const r of reps) {
    const perLine = new Map<number, [number, number, number, number]>();
    for (const w of t.words) {
      if (w.end <= r.start || w.start >= r.end) continue;
      const len = Math.max(1, w.end - w.start);
      const a = (Math.max(r.start, w.start) - w.start) / len;
      const b = (Math.min(r.end, w.end) - w.start) / len;
      const [x0, y0, x1, y1] = w.box;
      const box: [number, number, number, number] = [x0 + (x1 - x0) * a, y0, x0 + (x1 - x0) * b, y1];
      const cur = perLine.get(w.line);
      perLine.set(
        w.line,
        cur ? [Math.min(cur[0], box[0]), Math.min(cur[1], box[1]), Math.max(cur[2], box[2]), Math.max(cur[3], box[3])] : box,
      );
    }
    let first = true;
    for (const box of perLine.values()) {
      masks.push({ box: box.map((v) => Math.round(v * 10) / 10) as Mask["box"], label: first ? r.text : "" });
      first = false;
    }
  }
  return masks;
}
