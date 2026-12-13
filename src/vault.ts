import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { GrowingMatcher, type Matcher } from "./matcher";
import { suffixFromDigest, tokenLabel } from "./token";

export interface VaultOptions {
  /** Context-only values shorter than this are not made sticky. */
  stickyMinLength: number;
  /** Oldest entries are evicted beyond this many values. */
  maxEntries: number;
}

const DEFAULTS: VaultOptions = { stickyMinLength: 6, maxEntries: 200_000 };

/**
 * In-memory, bidirectional value <-> token map. Real values never leave RAM.
 *
 * Tokens are `PII_<TYPE>_<8 letters derived from HMAC-SHA256(key, value)>`. The key is
 * persisted (it is not PII) so a value maps to the same token across turns and
 * restarts; the redacted conversation prefix therefore stays byte-identical,
 * which keeps prompt caching and the API's preserved-thinking check working.
 */
export class Vault {
  private readonly opts: VaultOptions;
  private readonly byValue = new Map<string, string>();
  private readonly byToken = new Map<string, string>();
  private readonly sticky = new Set<string>();
  /** Sticky values in insertion order with the generation they created. */
  private readonly stickyLog: { gen: number; value: string }[] = [];
  private readonly matcher = new GrowingMatcher({ wholeWords: true });
  private matcherGen = -1;
  /** stickyLog index where the matcher's current base ends. */
  private baseEnd = 0;
  /** Bumped whenever the sticky set changes. */
  stickyGen = 0;

  constructor(
    private readonly key: Uint8Array,
    opts: Partial<VaultOptions> = {},
  ) {
    this.opts = { ...DEFAULTS, ...opts };
  }

  static loadOrCreateKey(path: string): Uint8Array {
    if (existsSync(path)) {
      const hex = readFileSync(path, "utf8").trim();
      if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error(`invalid HMAC key file: ${path}`);
      return Buffer.from(hex, "hex");
    }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const key = crypto.getRandomValues(new Uint8Array(32));
    writeFileSync(path, `${Buffer.from(key).toString("hex")}\n`, { mode: 0o600 });
    try {
      chmodSync(path, 0o600);
    } catch {
      // best effort on filesystems without POSIX modes
    }
    return key;
  }

  get size(): number {
    return this.byToken.size;
  }

  /**
   * Token for `value`, creating it if needed. A value keeps the first token it
   * received even if later seen under another type.
   *
   * @param sticky the value was found only through context and must be
   *   replaced wherever it appears later (see {@link stickyMatcher}).
   */
  tokenFor(type: string, value: string, sticky = false): string {
    if (sticky && value.length >= this.opts.stickyMinLength && !this.sticky.has(value)) {
      this.sticky.add(value);
      this.stickyGen++;
      this.stickyLog.push({ gen: this.stickyGen, value });
    }
    const existing = this.byValue.get(value);
    if (existing !== undefined) return existing;

    const label = tokenLabel(type);
    for (let attempt = 0; ; attempt++) {
      const hasher = new Bun.CryptoHasher("sha256", this.key);
      hasher.update(attempt === 0 ? value : `${value}\u0000${attempt}`);
      const token = `PII_${label}_${suffixFromDigest(hasher.digest())}`;
      const owner = this.byToken.get(token);
      if (owner === value) return token;
      if (owner === undefined) {
        if (this.byToken.size >= this.opts.maxEntries) this.evictOldest();
        this.byToken.set(token, value);
        this.byValue.set(value, token);
        return token;
      }
      // suffix collision with a different value: re-derive.
    }
  }

  valueOf(token: string): string | undefined {
    return this.byToken.get(token);
  }

  /** Matcher over all sticky values (whole words); updated lazily when the set changes. */
  stickyMatcher(): Matcher | undefined {
    if (this.sticky.size === 0) return undefined;
    if (this.matcherGen !== this.stickyGen) {
      const recent = this.stickyLog
        .slice(this.baseEnd)
        .map((e) => e.value)
        .filter((v) => this.sticky.has(v));
      if (this.matcher.update(() => this.sticky, recent, this.sticky.size)) this.baseEnd = this.stickyLog.length;
      this.matcherGen = this.stickyGen;
    }
    return this.matcher;
  }

  /** Sticky values added after generation `gen` (still present). */
  stickySince(gen: number): string[] {
    let lo = 0;
    let hi = this.stickyLog.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.stickyLog[mid].gen <= gen) lo = mid + 1;
      else hi = mid;
    }
    const out: string[] = [];
    for (let i = lo; i < this.stickyLog.length; i++) if (this.sticky.has(this.stickyLog[i].value)) out.push(this.stickyLog[i].value);
    return out;
  }

  private evictOldest() {
    const oldest = this.byToken.entries().next();
    if (oldest.done) return;
    const [token, value] = oldest.value;
    this.byToken.delete(token);
    this.byValue.delete(value);
    if (this.sticky.delete(value)) this.stickyGen++;
  }
}
