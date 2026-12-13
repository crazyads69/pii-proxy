import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { CCCD_PROVINCES, isCccd, isKnownIssuer, isNapas, isPaymentCard, luhn } from "../../src/detect/validators";

function withCheckDigit(body: string): string {
  for (let d = 0; d <= 9; d++) if (luhn(body + d)) return body + d;
  throw new Error("unreachable");
}

describe("luhn", () => {
  test.each(["4111111111111111", "5555555555554444", "378282246310005", "6011111111111117", "3530111333300000", "79927398713"])(
    "valid %s",
    (n) => expect(luhn(n)).toBe(true),
  );
  test.each(["4111111111111112", "79927398710", "", "12a4"])("invalid %p", (n) => expect(luhn(n)).toBe(false));

  test("property: exactly one check digit makes any body valid", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^\d{12,18}$/), (body) => {
        const valid = [...Array(10).keys()].filter((d) => luhn(body + d));
        return valid.length === 1;
      }),
    );
  });

  test("property: a single-digit change breaks the checksum", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^\d{15}$/), fc.nat(15), fc.integer({ min: 1, max: 9 }), (body, pos, delta) => {
        const n = withCheckDigit(body);
        const changed = n.slice(0, pos) + ((Number(n[pos]) + delta) % 10) + n.slice(pos + 1);
        return !luhn(changed);
      }),
    );
  });
});

describe("issuers", () => {
  test.each([
    ["4111111111111111", true],
    ["4222222222222", true],
    ["5105105105105100", true],
    ["2221000000000009", true],
    ["2720990000000007", true],
    ["2721000000000000", false],
    ["378282246310005", true],
    ["37828224631000", false], // amex must be 15
    ["30569309025904", true],
    ["6011000990139424", true],
    ["3566002020360505", true],
    ["6200000000000005", true],
    ["1734012345678000", false],
    ["9704000000000018", false],
  ])("%s -> %p", (n, ok) => expect(isKnownIssuer(n)).toBe(ok));

  test("napas", () => {
    expect(isNapas("9704123456789012")).toBe(true);
    expect(isNapas("9704123456789012345")).toBe(true);
    expect(isNapas("970412345678901")).toBe(false);
  });

  test("isPaymentCard requires issuer+luhn or napas", () => {
    expect(isPaymentCard("4111111111111111")).toBe(true);
    expect(isPaymentCard("4111111111111112")).toBe(false);
    expect(isPaymentCard("9704123456789012")).toBe(true);
    expect(isPaymentCard("411111111111")).toBe(false);
  });
});

describe("cccd", () => {
  test("63 province codes, all in 001..096", () => {
    expect(CCCD_PROVINCES.size).toBe(63);
    for (const c of CCCD_PROVINCES) expect(Number(c)).toBeWithin(1, 97);
  });
  test.each([
    ["079198012345", true],
    ["001203001234", true],
    ["096099000001", true],
    ["003198012345", false], // 003 is not a province code
    ["097198012345", false],
    ["07919801234", false],
  ])("%s -> %p", (n, ok) => expect(isCccd(n)).toBe(ok));
});
