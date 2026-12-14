import { tokenRegex } from "../token";
import { isMeaningfulValue, normalizeKey } from "./keys";
import {
  BHYT,
  CCCD,
  CONTEXT_RULES,
  CONTEXT_WINDOW,
  COORDINATES,
  DIGIT_RUN,
  EMAIL,
  FILE_EXTENSION_TLDS,
  IPV4,
  KEY_VALUE,
  LABEL,
  labeledValue,
  labelType,
  MAC,
  NAME_ASCII,
  NAME_STOPWORDS,
  NAME_UPPER,
  NAME_VI,
  PHONE,
  PLATE,
} from "./patterns";
import {
  ASSIGNMENT,
  AUTH_SCHEME,
  isDocPassword,
  isPlausibleSecret,
  isSecretName,
  isTemplateKey,
  PROVIDER_RULES,
  URL_CREDENTIALS,
} from "./secrets";
import type { DetectorOptions, Span } from "./types";
import { isCccd, isPaymentCard, luhn } from "./validators";

// Tie-break priorities (only used when two spans share start and length).
const P_TOKEN = 100;
const P_KEY = 95;
const P_SECRET = 92;
const P_CARD = 90;
const P_CCCD = 85;
const P_PHONE = 80;
const P_EMAIL = 75;
const P_CUSTOM = 70;
const P_CONTEXT = 65;
const P_FORMAT = 60;
const P_LABEL = 55;
const P_NAME = 50;

const WORD = /[\p{L}\p{N}_]/u;
/** UUIDs and long hex digests: digits inside them are not phone/ID/card numbers. */
// Bounded by "not hex" rather than \b, so a following token (PII_...) or letter
// cannot change whether a run counts (keeps redaction idempotent).
const OPAQUE_ID = /(?<![0-9a-f])(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32,})(?![0-9a-f])/gi;
const NUMERIC_TYPES: ReadonlySet<string> = new Set([
  "CARD",
  "CVV",
  "CCCD",
  "PHONE",
  "ID",
  "INSURANCE",
  "TAX",
  "ACCOUNT",
  "PLATE",
  "DOB",
  "LOCATION",
  "NETWORK",
]);
/** Email preceded by "scheme://user:" is the password@host part of a URL. */
const URL_USERINFO_BEFORE = /:\/\/[^\s/@'"`]*:$/;
const LOOPBACK = /^(?:127\.|0\.0\.0\.0$|255\.255\.255\.255$)/;
const CODE_LIKE = /[(){}<>[\]]|=>|^\s*\/\//;

type IndexedMatch = RegExpExecArray & { indices: [number, number][] };

/**
 * Every match, including ones that start inside an earlier match. A candidate
 * can later lose overlap resolution to another detector; `matchAll` would
 * never have produced the alternatives that start inside it ("Lê Lợi Trần Thị"
 * hides "Trần Thị Bảo Ngọc"), which made redaction depend on what else was
 * found in the text.
 */
function* overlapping(re: RegExp, text: string): Generator<IndexedMatch> {
  // Shared global regexes are safe to reuse: detect() consumes each generator
  // to the end before starting another, and nothing else calls exec on them.
  re.lastIndex = 0;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    yield m as IndexedMatch;
    re.lastIndex = m.index + 1;
  }
  re.lastIndex = 0;
}

/**
 * Finds every candidate span in `text`. Spans may overlap; use
 * {@link resolveSpans} to pick the final set.
 */
export function detect(text: string, opts: DetectorOptions): Span[] {
  const spans: Span[] = [];
  const opaque: [number, number][] = [];
  if (/[0-9a-f]{8}/i.test(text)) for (const m of text.matchAll(OPAQUE_ID)) opaque.push([m.index, m.index + m[0].length]);
  const add = (start: number, end: number, type: string, priority: number, context = false) => {
    const value = text.slice(start, end);
    if (opts.allowValues.has(value)) return;
    if (opaque.length && NUMERIC_TYPES.has(type) && overlapsAny(opaque, start, end)) return;
    spans.push({ start, end, type, value, priority, context });
  };

  if (text.includes("PII_")) {
    for (const m of text.matchAll(tokenRegex())) {
      spans.push({ start: m.index, end: m.index + m[0].length, type: "TOKEN", value: m[0], priority: P_TOKEN, protect: true });
    }
  }

  if (opts.card) {
    for (const m of text.matchAll(DIGIT_RUN)) {
      // a longer 19-digit reading may run into a UUID; fall back to the shorter card
      const accept = (s: number, e: number) => !opaque.length || !overlapsAny(opaque, m.index + s, m.index + e);
      for (const [s, e] of findCards(m[0], accept)) add(m.index + s, m.index + e, "CARD", P_CARD);
    }
  }
  if (opts.cccd) {
    for (const m of overlapping(CCCD, text)) if (isCccd(m[0])) add(m.index, m.index + 12, "CCCD", P_CCCD);
  }
  if (opts.phone) {
    for (const m of overlapping(PHONE, text)) {
      // "(" belongs to the number only when its ")" is inside it too: "(028) 3822 1234", not "f(0912345678)"
      // a decimal fraction ("0.333333333", "Decimal('0.999999999')") is not a phone number
      if (/^0\.\d+$/.test(m[0])) continue;
      const skip = m[0].startsWith("(") && !m[0].includes(")") ? 1 : 0;
      add(m.index + skip, m.index + m[0].length, "PHONE", P_PHONE);
    }
  }
  if (opts.email && text.includes("@")) {
    for (const m of overlapping(EMAIL, text)) {
      if (FILE_EXTENSION_TLDS.has(m[1].toLowerCase())) continue;
      if (URL_USERINFO_BEFORE.test(text.slice(Math.max(0, m.index - 160), m.index))) continue;
      const domain = m[0].slice(m[0].lastIndexOf("@") + 1).toLowerCase();
      if (isAllowedDomain(domain, opts.allowEmailDomains)) continue;
      add(m.index, m.index + m[0].length, "EMAIL", P_EMAIL);
    }
  }
  if (opts.name) {
    for (const m of overlapping(NAME_VI, text)) add(m.index, m.index + m[0].length, "NAME", P_NAME);
    for (const re of [NAME_ASCII, NAME_UPPER]) {
      for (const m of overlapping(re, text)) {
        const words = m[0].split(/[ \t]+/);
        if (words.some((w, i) => i > 0 && NAME_STOPWORDS.has(w.toUpperCase()))) continue;
        add(m.index, m.index + m[0].length, "NAME", P_NAME);
      }
    }
  }
  if (opts.keys && opts.keyTypes.size > 0) {
    for (const m of text.matchAll(KEY_VALUE) as IterableIterator<IndexedMatch>) {
      const type = opts.keyTypes.get(normalizeKey(m[2]));
      if (!type) continue;
      const range = m.indices[m[4] !== undefined ? 4 : 5];
      if (!range) continue;
      // unquoted numbers: `dob: 1995/08/15` as a whole, never a 1–3 digit count
      if (m[4] === undefined && (m[5].match(/\d/g)?.length ?? 0) < 4) continue;
      if (!isMeaningfulValue(text.slice(range[0], range[1]), type)) continue;
      add(range[0], range[1], type, P_KEY, true);
    }
  }
  if (opts.context) {
    for (const rule of CONTEXT_RULES) {
      for (const m of overlapping(rule.value, text)) {
        // never start the window inside a word ("k0Ystk" must not read as "stk")
        let from = Math.max(0, m.index - CONTEXT_WINDOW);
        while (from > 0 && m.index - from < CONTEXT_WINDOW + 24 && WORD.test(text[from - 1])) from--;
        const before = text.slice(from, m.index);
        if (rule.context.test(before)) add(m.index, m.index + m[0].length, rule.type, P_CONTEXT);
      }
    }
  }
  if (opts.vehicleAndInsurance) {
    for (const m of overlapping(PLATE, text)) add(m.index, m.index + m[0].length, "PLATE", P_FORMAT);
    for (const m of overlapping(BHYT, text)) add(m.index, m.index + m[0].length, "INSURANCE", P_FORMAT);
  }
  if (opts.location) {
    for (const m of overlapping(COORDINATES, text)) add(m.index, m.index + m[0].length, "LOCATION", P_FORMAT);
  }
  if (opts.network) {
    for (const m of overlapping(IPV4, text)) if (!LOOPBACK.test(m[0])) add(m.index, m.index + m[0].length, "NETWORK", P_FORMAT);
    for (const m of overlapping(MAC, text)) add(m.index, m.index + m[0].length, "NETWORK", P_FORMAT);
  }
  if ((opts.labels || opts.keys) && text.includes("|")) {
    for (const [start, end, type] of tableCells(text, opts)) {
      const value = text.slice(start, end);
      if (isMeaningfulValue(value, type) && !CODE_LIKE.test(value)) add(start, end, type, P_LABEL, true);
    }
  }
  if (opts.labels && (text.includes(":") || text.includes("："))) {
    for (const m of overlapping(LABEL, text)) {
      const type = labelType(m[1]);
      const range = type && labeledValue(text, m.index + m[0].length, type);
      if (!type || !range) continue;
      // drop trailing whitespace and punctuation that belongs to the sentence
      const value = text.slice(range[0], range[1]).replace(/[\s.,;:!?+\-–—*_]+$/u, "");
      if (!isMeaningfulValue(value) || CODE_LIKE.test(value)) continue;
      add(range[0], range[0] + value.length, type, P_LABEL, true);
    }
  }
  if (opts.secrets) {
    for (const r of PROVIDER_RULES) {
      for (const m of text.matchAll(r.re)) {
        const v = m[r.group];
        if (!v || isTemplateKey(v)) continue;
        const start = m.index + (r.group === 0 ? 0 : m[0].indexOf(v));
        add(start, start + v.length, "SECRET", P_SECRET);
      }
    }
    if (text.includes("://")) {
      for (const m of text.matchAll(URL_CREDENTIALS)) {
        if (isDocPassword(m[1])) continue;
        const end = m.index + m[0].length - 2; // before "@" + first host char
        add(end - m[1].length, end, "SECRET", P_SECRET, true);
      }
    }
    for (const m of text.matchAll(AUTH_SCHEME)) {
      const start = m.index + m[0].length - m[1].length;
      // `Token targetOptionDeclaration` in prose/comments is not a credential
      if (!/^[A-Za-z]+$/.test(m[1]) && isPlausibleSecret("token", m[1])) add(start, start + m[1].length, "SECRET", P_SECRET, true);
    }
    // Resume at the value after each match: in `TRI=h6API_KEY=xyz` the value of TRI
    // holds another assignment; the result must not depend on whether "TRI" was
    // already replaced by a token (idempotency).
    const re = new RegExp(ASSIGNMENT.source, "g");
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const name = m[2] as string;
      const value = m[4] as string;
      const start = m.index + m[0].length - value.length - (m[3] as string).length;
      // only a value containing "=" or ":" can hold a nested assignment
      re.lastIndex = /[=:]/.test(value) ? Math.max(m.index + 1, start) : m.index + m[0].length;
      // a name that is (or contains) one of our tokens comes from earlier redaction
      if (name.includes("PII_") || !isSecretName(name) || !isPlausibleSecret(name, value, m[3] !== "")) continue;
      add(start, start + value.length, "SECRET", P_SECRET, true);
    }
  }
  for (const p of opts.customPatterns) {
    for (const m of overlapping(p.re, text)) {
      if (!m[0]) continue;
      if (p.validate === "luhn" && !luhn(m[0].replace(/\D/g, ""))) continue;
      add(m.index, m.index + m[0].length, p.type, P_CUSTOM);
    }
  }
  return spans;
}

/**
 * Card numbers inside one digit run. A card must start at the run start or
 * right after a separator, and end at the run end or right before one, so a
 * card is never cut out of a longer contiguous number. Greedy left to right,
 * longest valid length first.
 */
export function findCards(run: string, accept: (start: number, end: number) => boolean = () => true): [number, number][] {
  const out: [number, number][] = [];
  if (run.length < 13) return out;
  let start = 0;
  while (start < run.length) {
    let found = -1;
    let digits = "";
    const ends: number[] = []; // candidate end offsets (exclusive) with digit counts 13..19
    const counts: number[] = [];
    for (let i = start; i < run.length && digits.length < 19; i++) {
      const c = run[i];
      if (c === " " || c === "-") continue;
      digits += c;
      const atBoundary = i + 1 === run.length || run[i + 1] === " " || run[i + 1] === "-";
      if (digits.length >= 13 && atBoundary) {
        ends.push(i + 1);
        counts.push(digits.length);
      }
    }
    for (let k = ends.length - 1; k >= 0; k--) {
      if (isPaymentCard(digits.slice(0, counts[k])) && accept(start, ends[k] as number)) {
        found = ends[k];
        break;
      }
    }
    if (found !== -1) {
      out.push([start, found]);
      start = found + 1;
      continue;
    }
    // next group start: after the next separator
    let next = start;
    while (next < run.length && run[next] !== " " && run[next] !== "-") next++;
    start = next + 1;
  }
  return out;
}

/** `ranges` sorted and non-overlapping; binary search for one overlapping [start, end). */
function overlapsAny(ranges: [number, number][], start: number, end: number): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ranges[mid][1] <= start) lo = mid + 1;
    else if (ranges[mid][0] >= end) hi = mid - 1;
    else return true;
  }
  return false;
}

function isAllowedDomain(domain: string, allowed: ReadonlySet<string>): boolean {
  if (allowed.has(domain)) return true;
  for (let i = domain.indexOf("."); i !== -1; i = domain.indexOf(".", i + 1)) {
    if (allowed.has(domain.slice(i + 1))) return true;
  }
  return false;
}

/**
 * Deterministic, non-overlapping selection: protected spans always win; the
 * rest are taken greedily by earliest start, then longest, then priority.
 * Returns spans sorted by start.
 */
const TABLE_SEPARATOR = /^[\s|:+\-=—_]*$/;

/**
 * Cells under a PII column header in `|` tables: markdown, psql/mysql output and
 * OCR'd screenshots of them. A header row has at least one cell that is a known
 * label or key ("Họ tên", "SĐT", "full_name", "email") and no digits, and is
 * followed by a separator row (OCR turns separator rows into a few stray
 * characters, so a short line also counts). Rows must have the header's cell count.
 */
export function tableCells(text: string, opts: DetectorOptions): [number, number, string][] {
  const out: [number, number, string][] = [];
  const lines: [number, string][] = [];
  let pos = 0;
  for (const l of text.split("\n")) {
    lines.push([pos, l]);
    pos += l.length + 1;
  }
  const cells = (off: number, l: string) => {
    const res: [number, number][] = [];
    let s = 0;
    for (let i = 0; i <= l.length; i++) {
      if (i === l.length || l[i] === "|") {
        let a = s;
        let b = i;
        while (a < b && /\s/.test(l[a] as string)) a++;
        while (b > a && /\s/.test(l[b - 1] as string)) b--;
        res.push([off + a, off + b]);
        s = i + 1;
      }
    }
    // a leading/trailing "|" leaves an empty edge cell
    if (res.length && res[0]?.[0] === res[0]?.[1]) res.shift();
    if (res.length && res.at(-1)?.[0] === res.at(-1)?.[1]) res.pop();
    return res;
  };
  const columnType = (h: string) => labelType(h) ?? opts.keyTypes.get(normalizeKey(h));
  const isSeparator = (l: string) => TABLE_SEPARATOR.test(l) || (l.trim().length <= 6 && !/[\p{L}\p{N}]{4}/u.test(l));
  const nextIsSeparator = (i: number) => {
    for (let j = i + 1; j < lines.length; j++) {
      const n = (lines[j] as [number, string])[1];
      if (n.trim()) return isSeparator(n);
    }
    return false;
  };
  let cols: (string | undefined)[] | undefined;
  for (let i = 0; i < lines.length; i++) {
    const [off, l] = lines[i] as [number, string];
    if (!l.includes("|")) {
      if (!l.trim() || !isSeparator(l)) cols = undefined;
      continue;
    }
    if (isSeparator(l)) continue;
    const cs = cells(off, l);
    const texts = cs.map(([a, b]) => text.slice(a, b));
    const types = texts.map(columnType);
    if (types.some(Boolean) && !texts.some((t) => /\d/.test(t)) && nextIsSeparator(i)) {
      cols = types;
      continue;
    }
    if (!cols || cs.length !== cols.length) {
      cols = undefined;
      continue;
    }
    cs.forEach(([a, b], k) => {
      const type = cols?.[k];
      if (type && b > a) out.push([a, b, type]);
    });
  }
  return out;
}

export function resolveSpans(spans: Span[]): Span[] {
  if (spans.length <= 1) return spans;
  const prot = spans.filter((s) => s.protect).sort((a, b) => a.start - b.start);
  const rest = spans.filter((s) => !s.protect).sort((a, b) => a.start - b.start || b.end - a.end || b.priority - a.priority);
  const out: Span[] = [];
  let lastEnd = -1;
  let p = 0;
  for (const s of rest) {
    if (s.start < lastEnd) continue;
    while (p < prot.length && prot[p].end <= s.start) p++;
    if (p < prot.length && prot[p].start < s.end) continue; // overlaps a token
    out.push(s);
    lastEnd = s.end;
  }
  if (prot.length === 0) return out;
  return [...out, ...prot].sort((a, b) => a.start - b.start);
}

/** True when the detectors find `value` on its own, without key context. */
export function selfDetectable(value: string, opts: DetectorOptions): boolean {
  return detect(value, { ...opts, keys: false }).some((s) => !s.protect && s.start === 0 && s.end === value.length);
}
