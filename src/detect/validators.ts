/** Luhn (mod 10) checksum over a string of ASCII digits. */
export function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (n < 0 || n > 9) return false;
    if (double) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    double = !double;
  }
  return digits.length > 0 && sum % 10 === 0;
}

/**
 * Issuer (IIN) ranges and lengths for the card brands that Cloudflare's
 * predefined DLP entries cover: Visa, Mastercard, Amex, Diners, Discover,
 * JCB, UnionPay.
 */
export function isKnownIssuer(d: string): boolean {
  const len = d.length;
  if (d[0] === "4") return len === 13 || len === 16 || len === 19;
  const p2 = Number(d.slice(0, 2));
  const p3 = Number(d.slice(0, 3));
  const p4 = Number(d.slice(0, 4));
  if (p2 >= 51 && p2 <= 55) return len === 16;
  if (p4 >= 2221 && p4 <= 2720) return len === 16;
  if (p2 === 34 || p2 === 37) return len === 15;
  if ((p3 >= 300 && p3 <= 305) || p2 === 36 || p2 === 38) return len >= 14 && len <= 19;
  if (p4 === 6011 || p2 === 65 || (p3 >= 644 && p3 <= 649)) return len >= 16 && len <= 19;
  if (p4 >= 3528 && p4 <= 3589) return len >= 16 && len <= 19;
  if (p2 === 62) return len >= 16 && len <= 19;
  return false;
}

/** Napas domestic cards (BIN 9704), 16 or 19 digits; flagged without Luhn. */
export function isNapas(d: string): boolean {
  return d.startsWith("9704") && (d.length === 16 || d.length === 19);
}

export function isPaymentCard(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  return (isKnownIssuer(digits) && luhn(digits)) || isNapas(digits);
}

/**
 * Province/city codes (001–096, 63 codes) used as the first three digits of a
 * 12-digit CCCD / personal identification number (Thông tư 07/2016/TT-BCA).
 */
export const CCCD_PROVINCES: ReadonlySet<string> = new Set([
  "001",
  "002",
  "004",
  "006",
  "008",
  "010",
  "011",
  "012",
  "014",
  "015",
  "017",
  "019",
  "020",
  "022",
  "024",
  "025",
  "026",
  "027",
  "030",
  "031",
  "033",
  "034",
  "035",
  "036",
  "037",
  "038",
  "040",
  "042",
  "044",
  "045",
  "046",
  "048",
  "049",
  "051",
  "052",
  "054",
  "056",
  "058",
  "060",
  "062",
  "064",
  "066",
  "067",
  "068",
  "070",
  "072",
  "074",
  "075",
  "077",
  "079",
  "080",
  "082",
  "083",
  "084",
  "086",
  "087",
  "089",
  "091",
  "092",
  "093",
  "094",
  "095",
  "096",
]);

export function isCccd(digits: string): boolean {
  return digits.length === 12 && CCCD_PROVINCES.has(digits.slice(0, 3));
}
