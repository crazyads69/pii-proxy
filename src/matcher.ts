const W = "[\\p{L}\\p{N}\\p{M}_]";

export interface Matcher {
  /** Matches as [start, end) pairs, sorted by start. */
  findAll(text: string): [number, number][];
  readonly size: number;
}

/**
 * Finds known literal values in text (used for "sticky" values).
 *
 * Backed by a single RegExp alternation. Measured on 1 MB of real source code:
 * JavaScriptCore scans such an alternation in ~1–1.6 ms regardless of size
 * (100 → 20k literals), versus ~9–16 ms/MB for a JS Aho–Corasick loop. The
 * cost is compilation (~60 ms at 20k literals), paid only when the set
 * changes.
 *
 * With `wholeWords`, a literal only matches where neither neighbouring
 * character is a letter, digit or "_" ("123456" is not found inside
 * "91234567", "abc+" not inside "abc+84"). The boundary is part of the regex —
 * checking it after matching would let a longer literal that fails the check
 * hide a shorter one that passes at the same position.
 */
export class LiteralMatcher implements Matcher {
  private readonly re: RegExp | undefined;
  readonly size: number;

  constructor(literals: Iterable<string>, opts: { wholeWords?: boolean } = {}) {
    const sorted = [...new Set(literals)].filter((s) => s.length > 0).sort((a, b) => b.length - a.length);
    this.size = sorted.length;
    if (!sorted.length) return;
    if (!opts.wholeWords) {
      this.re = new RegExp(sorted.map(escapeRegExp).join("|"), "g");
      return;
    }
    // Both sides must be non-word characters even when the literal itself starts
    // or ends with punctuation ("abc+" must not match inside "abc+84").
    this.re = new RegExp(`(?<!${W})(?:${sorted.map(escapeRegExp).join("|")})(?!${W})`, "gu");
  }

  /** Non-overlapping matches as [start, end) pairs, leftmost first. */
  findAll(text: string): [number, number][] {
    const out: [number, number][] = [];
    if (!this.re) return out;
    for (const m of text.matchAll(this.re)) out.push([m.index, m.index + m[0].length]);
    return out;
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Matcher over a set that only grows: a large base, rebuilt rarely, plus a
 * small delta of recent literals. Rebuilding one regex per new literal would
 * cost O(n) per addition (≈60 ms at 20k literals); here a rebuild happens only
 * when the delta reaches a quarter of the base (amortised O(1)), and lookups
 * scan two regexes. Overlaps between base and delta matches are resolved by
 * the caller (resolveSpans keeps the earliest, then longest).
 */
export class GrowingMatcher implements Matcher {
  private base: LiteralMatcher | undefined;
  private delta: LiteralMatcher | undefined;
  private baseSize = 0;

  constructor(private readonly opts: { wholeWords?: boolean } = {}) {}

  /** Rebuild from the full current set (`all`) and the part added since the last base (`recent`). */
  /** Returns true when the base was rebuilt (the caller's "recent" list starts over). */
  update(all: () => Iterable<string>, recent: readonly string[], total: number): boolean {
    if (!this.base || recent.length > Math.max(256, this.baseSize / 4)) {
      this.base = new LiteralMatcher(all(), this.opts);
      this.baseSize = total;
      this.delta = undefined;
      return true;
    }
    this.delta = recent.length ? new LiteralMatcher(recent, this.opts) : undefined;
    return false;
  }

  /** Number of literals in the last base rebuild (for tests and diagnostics). */
  get baseLiterals(): number {
    return this.baseSize;
  }

  get size(): number {
    return (this.base?.size ?? 0) + (this.delta?.size ?? 0);
  }

  findAll(text: string): [number, number][] {
    const a = this.base?.findAll(text) ?? [];
    const b = this.delta?.findAll(text) ?? [];
    if (!b.length) return a;
    if (!a.length) return b;
    return [...a, ...b].sort((x, y) => x[0] - y[0] || y[1] - x[1]);
  }
}
