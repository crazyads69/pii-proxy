/**
 * Placeholder format: `PII_<TYPE>_<8 lowercase letters>`, e.g. `PII_NAME_qkdmzxra`.
 *
 * - ASCII only, no characters that need escaping in JSON, shell, regex or URLs,
 *   so a model can copy it verbatim into code, commands and file paths.
 * - Contains no digits and no `@`: no numeric DLP pattern (cards, IDs, phone
 *   or account numbers, `\d{n}` custom entries) and no email pattern can match
 *   a token, and a token is stable when redacted text is redacted again.
 */
export const TOKEN_SOURCE = "PII_[A-Z]{1,16}_[a-z]{8}";
export const TOKEN_SUFFIX_LENGTH = 8;
export const TOKEN_PREFIX = "PII_";

const TOKEN_EXACT = new RegExp(`^${TOKEN_SOURCE}$`);

/** A fresh global regex (callers own `lastIndex`). */
export function tokenRegex(): RegExp {
  return new RegExp(TOKEN_SOURCE, "g");
}

export function isToken(s: string): boolean {
  return TOKEN_EXACT.test(s);
}

/** Normalizes a detector type into a token label: `[A-Z]{1,16}`. */
export function tokenLabel(type: string): string {
  return (
    type
      .toUpperCase()
      .replace(/[^A-Z]/g, "")
      .slice(0, 16) || "PII"
  );
}

/** Label part of a token: `PII_NAME_3f9a2c1b` -> `NAME`. */
export function labelOf(token: string): string {
  return token.slice(TOKEN_PREFIX.length, token.length - TOKEN_SUFFIX_LENGTH - 1);
}

/** 8 letters a–z from the first 8 bytes of a digest (26^8 ≈ 2^37.6 values). */
export function suffixFromDigest(digest: Uint8Array): string {
  let out = "";
  for (let i = 0; i < TOKEN_SUFFIX_LENGTH; i++) out += String.fromCharCode(97 + (digest[i] % 26));
  return out;
}
