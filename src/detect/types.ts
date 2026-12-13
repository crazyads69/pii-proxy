export interface Span {
  start: number;
  end: number;
  /** Token label, `[A-Z]{1,16}`. */
  type: string;
  value: string;
  /** Tie-breaker when two spans start at the same offset with the same length. */
  priority: number;
  /** Must be left untouched (an existing token). */
  protect?: boolean;
  /**
   * Found through surrounding context (a JSON key, NER) rather than its own
   * shape. Such values are made "sticky" so later occurrences without that
   * context are still replaced.
   */
  context?: boolean;
}

export interface CustomPattern {
  type: string;
  pattern: string;
  flags?: string;
  validate?: "luhn";
}

export interface CompiledPattern {
  type: string;
  re: RegExp;
  validate?: "luhn";
}

export interface DetectorToggles {
  /** Payment cards (IIN + Luhn) and Napas 9704. */
  card: boolean;
  /** 12-digit CCCD / personal identification number. */
  cccd: boolean;
  /** Vietnamese mobile and landline numbers. */
  phone: boolean;
  email: boolean;
  /** Vietnamese full names (surname-anchored). */
  name: boolean;
  /** Values of PII-named fields (`"fullName": "…"`, `stk='…'`). */
  keys: boolean;
  /** Numbers that need a nearby label: CMND, passport, GPLX, BHXH, MST, account, plate, DOB. */
  context: boolean;
  /** "Label: value" lines (Họ và tên:, Địa chỉ:, Dân tộc:, …). */
  labels: boolean;
  /** Dotted licence plates (51F-123.45) and BHYT card codes. */
  vehicleAndInsurance: boolean;
  /** "lat, lng" pairs inside Viet Nam. */
  location: boolean;
  /** API keys, tokens, private keys, passwords, credentials in URLs and auth headers. */
  secrets: boolean;
  /** IPv4 and MAC addresses (off by default: very common in dev traffic). */
  network: boolean;
  /** Gender, nationality, marital status, family members (field names only). */
  basicAttributes: boolean;
  /** Income, balance, credit limit/score, debt (field names only). */
  financial: boolean;
}

export interface DetectorOptions extends DetectorToggles {
  allowValues: ReadonlySet<string>;
  allowEmailDomains: ReadonlySet<string>;
  /** Normalized key (lowercase, no `_-` or spaces) -> token label. */
  keyTypes: ReadonlyMap<string, string>;
  customPatterns: readonly CompiledPattern[];
}
