import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import fc from "fast-check";
import { GrowingMatcher, LiteralMatcher } from "../../src/matcher";
import { Vault } from "../../src/vault";
import { KEY, tmpKeyFile } from "../helpers";

describe("LiteralMatcher", () => {
  test("property: matches are real occurrences, non-overlapping, leftmost-longest and maximal", () => {
    const alpha = fc.constantFrom("a", "b", "c", "ạ", "ệ");
    const word = fc.array(alpha, { minLength: 1, maxLength: 6 }).map((a) => a.join(""));
    fc.assert(
      fc.property(
        fc.array(word, { maxLength: 12 }),
        fc.array(alpha, { maxLength: 120 }).map((a) => a.join("")),
        (patterns, text) => {
          const set = new Set(patterns);
          const got = new LiteralMatcher(patterns).findAll(text);
          let lastEnd = 0;
          for (const [s, e] of got) {
            if (!set.has(text.slice(s, e)) || s < lastEnd) return false;
            // leftmost-longest: no longer pattern starts at s
            for (const p of set) if (p.length > e - s && text.startsWith(p, s)) return false;
            lastEnd = e;
          }
          // maximal: every occurrence overlaps a reported match
          for (const p of set) {
            for (let i = text.indexOf(p); i !== -1; i = text.indexOf(p, i + 1)) {
              if (!got.some(([s, e]) => i < e && s < i + p.length)) return false;
            }
          }
          return true;
        },
      ),
      { numRuns: 1000 },
    );
  });

  test("wholeWords: boundaries are part of the match, so a shorter valid literal is not hidden", () => {
    const m = new LiteralMatcher(["Ngày sinh", "Ngày sinh: ệ0", "123456", "+84", "abc+"], { wholeWords: true });
    expect(m.findAll("Ngày sinh: ệ028")).toEqual([[0, 9]]);
    expect(m.findAll("91234567 123456 (+84)")).toEqual([
      [9, 15],
      [17, 20],
    ]);
    expect(m.findAll("x+84 abc+84 abc+ ")).toEqual([[12, 16]]);
    expect(m.findAll("Ngày sinhx")).toEqual([]);
  });

  test("regex metacharacters are literal", () => {
    expect(new LiteralMatcher(["a.b", "(x)", "$1"]).findAll("axb a.b (x) $1")).toEqual([
      [4, 7],
      [8, 11],
      [12, 14],
    ]);
  });

  test("empty", () => {
    expect(new LiteralMatcher([]).findAll("abc")).toEqual([]);
    expect(new LiteralMatcher([""]).size).toBe(0);
  });

  test("20k literals: scan stays fast after compilation", () => {
    const text = "lorem ipsum dolor sit amet, ".repeat(40_000); // ~1.1 MB
    const m = new LiteralMatcher(Array.from({ length: 20_000 }, (_, i) => `acct-${(i * 7919).toString(36)}-${i}`));
    m.findAll(text);
    const t0 = performance.now();
    m.findAll(text);
    expect(performance.now() - t0).toBeLessThan(100);
  });
});

describe("GrowingMatcher", () => {
  test("base + delta: finds old and new literals; rebuilds the base when the delta grows", () => {
    const all: string[] = [];
    const g = new GrowingMatcher({ wholeWords: true });
    const add = (vals: string[], recentSinceBase: string[]) => {
      all.push(...vals);
      return g.update(() => all, recentSinceBase, all.length);
    };
    expect(add(["alpha-1"], ["alpha-1"])).toBe(true); // first call builds the base
    expect(add(["beta-22"], ["beta-22"])).toBe(false); // small delta
    expect(g.findAll("x alpha-1 y beta-22 z")).toEqual([
      [2, 9],
      [12, 19],
    ]);
    expect(g.findAll("only beta-22")).toEqual([[5, 12]]);
    expect(g.findAll("only alpha-1")).toEqual([[5, 12]]);
    const many = Array.from({ length: 300 }, (_, i) => `v-${i}-x`);
    expect(add(many, ["beta-22", ...many])).toBe(true); // delta > max(256, base/4)
    expect(g.baseLiterals).toBe(302);
    expect(g.size).toBe(302);
  });

  test("vault: thousands of sticky values stay cheap to add", () => {
    const v = new Vault(KEY, { stickyMinLength: 1 });
    const t0 = performance.now();
    for (let i = 0; i < 5000; i++) {
      v.tokenFor("X", `secret-value-${i}`, true);
      v.stickyMatcher()!.findAll("a secret-value-1 b");
    }
    expect(performance.now() - t0).toBeLessThan(10_000);
    expect(v.stickyMatcher()!.findAll("secret-value-4999 secret-value-0")).toHaveLength(2);
  });
});

describe("Vault", () => {
  test("deterministic across instances with the same key; differs with another key", () => {
    const a = new Vault(KEY).tokenFor("NAME", "Nguyễn Văn An");
    expect(new Vault(KEY).tokenFor("NAME", "Nguyễn Văn An")).toBe(a);
    expect(new Vault(new Uint8Array(32).fill(8)).tokenFor("NAME", "Nguyễn Văn An")).not.toBe(a);
    expect(a).toMatch(/^PII_NAME_[a-z]{8}$/);
  });

  test("a value keeps its first token regardless of later type", () => {
    const v = new Vault(KEY);
    const t = v.tokenFor("ACCOUNT", "0912345678");
    expect(v.tokenFor("PHONE", "0912345678")).toBe(t);
  });

  test("200k values: unique tokens, exact round-trip (exercises 32-bit prefix collisions)", () => {
    const v = new Vault(KEY, { maxEntries: 300_000 });
    const tokens = new Set<string>();
    for (let i = 0; i < 200_000; i++) {
      const value = `v${i}`;
      const t = v.tokenFor("X", value);
      tokens.add(t);
      if (v.valueOf(t) !== value) throw new Error(`round-trip failed at ${i}`);
    }
    expect(tokens.size).toBe(200_000);
  });

  test("eviction drops oldest and its sticky entry", () => {
    const v = new Vault(KEY, { maxEntries: 2, stickyMinLength: 1 });
    const t1 = v.tokenFor("X", "first", true);
    v.tokenFor("X", "second");
    const gen = v.stickyGen;
    v.tokenFor("X", "third");
    expect(v.valueOf(t1)).toBeUndefined();
    expect(v.stickyGen).toBe(gen + 1);
    expect(v.stickyMatcher()).toBeUndefined();
  });

  test("sticky set: min length, generation bumps once per value", () => {
    const v = new Vault(KEY, { stickyMinLength: 6 });
    v.tokenFor("X", "short", true);
    expect(v.stickyGen).toBe(0);
    v.tokenFor("X", "longer-value", true);
    v.tokenFor("X", "longer-value", true);
    expect(v.stickyGen).toBe(1);
    expect(v.stickyMatcher()!.findAll("a longer-value b")).toEqual([[2, 14]]);
  });

  test("key file: created with 0600, reused, rejected when malformed", () => {
    const path = tmpKeyFile();
    const k1 = Vault.loadOrCreateKey(path);
    expect(existsSync(path)).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(Buffer.from(Vault.loadOrCreateKey(path)).equals(Buffer.from(k1))).toBe(true);
    expect(readFileSync(path, "utf8").trim()).toMatch(/^[0-9a-f]{64}$/);
    writeFileSync(path, "nope");
    expect(() => Vault.loadOrCreateKey(path)).toThrow(/invalid HMAC key/);
  });
});
