// Detectors for the categories in Nghị định 356/2025/NĐ-CP (Điều 3, Điều 4)
// that can be recognised in text, plus per-type actions.
import { describe, expect, test } from "bun:test";
import { labels, redact, setup } from "../helpers";

const { redactor } = setup();
const r = (s: string) => redact(redactor, s);
const types = async (s: string) => labels(await r(s));

describe("context-gated numbers (label within 48 chars before)", () => {
  test.each([
    ["Số CMND: 123456789", "ID"],
    ["hộ chiếu số C1234567", "ID"],
    ["Passport No. P7654321", "ID"],
    ["GPLX 791200123456", "ID"],
    ["mã số BHXH 7912345678", "INSURANCE"],
    ["MST: 0312345678", "TAX"],
    ["mã số thuế 0312345678-001", "TAX"],
    ["STK 1903665512", "ACCOUNT"],
    ["số tài khoản: 0071000123456", "ACCOUNT"],
    ["biển số 51F12345", "PLATE"],
    ["Ngày sinh 02/01/1999", "DOB"],
    ["dob: 1999-01-02", "DOB"],
  ])("%s -> %s", async (s, type) => expect(await types(s)).toContain(type));

  test.each(["order 223456789", "ref C2234567", "id 2912345678", "build 2312345678", "released 02/01/1999", "51F12345"])(
    "no label, no match: %s",
    async (s) => expect(await r(s)).toBe(s),
  );
});

describe("formats that need no label", () => {
  test("dotted plates", async () => {
    expect(await types("xe 51F-123.45 và 59-X1 123.45")).toEqual(["PLATE", "PLATE"]);
  });
  test("BHYT 15-character code", async () => expect(await types("thẻ DN4797932178574")).toEqual(["INSURANCE"]));
  test("coordinates inside Viet Nam", async () => {
    expect(await types("vị trí 10.776889, 106.700806")).toEqual(["LOCATION"]);
    expect(await r("Paris 48.856600, 2.352200")).toBe("Paris 48.856600, 2.352200");
  });
  test("location fields with decimal values", async () => {
    expect(await r(`{"lat": 10.776889, "lng": 106.700806, "zoom": 12}`)).toMatch(
      /^\{"lat": PII_LOCATION_[a-z]{8}, "lng": PII_LOCATION_[a-z]{8}, "zoom": 12\}$/,
    );
  });
});

describe("'Label: value' lines", () => {
  test("Vietnamese document lines", async () => {
    const doc = [
      "Họ và tên: Phó Đức Phương",
      "Địa chỉ: 12 Lê Lợi, Phường Bến Thành, TP.HCM",
      "Dân tộc: Kinh",
      "Tôn giáo: Không",
      "Quê quán: Nam Định",
    ].join("\n");
    const out = await r(doc);
    for (const v of ["Phó Đức Phương", "12 Lê Lợi", "Bến Thành", "Kinh", "Nam Định"]) expect(out).not.toContain(v);
    expect(labels(out)).toEqual(["NAME", "ADDRESS", "SENSITIVE", "SENSITIVE", "ADDRESS"]);
  });
  test("ASCII labels and value stops at comma for non-address", async () => {
    expect(await r("ho ten: Tran Hung, sdt: 0912345678")).toMatch(/^ho ten: PII_NAME_[a-z]{8}, sdt: PII_PHONE_[a-z]{8}$/);
  });
  test("code is not a labelled value", async () => {
    const code = "const diaChi: string = getAddress(user); // dia chi: map(x => x.addr)";
    expect(await r(code)).toBe(code);
  });
});

describe("new field names", () => {
  test.each([
    [`"placeOfBirth": "Nam Định"`, "PLACE"],
    [`"gplx": "791200123456"`, "LICENSE"],
    [`"licensePlate": "51F-123.45"`, "PLATE"],
    [`"bhxh_number": "7912345678"`, "INSURANCE"], // unknown key, but "bhxh" is context for the 10 digits
    [`"soBhxh": "7912345678"`, "INSURANCE"],
    [`"password": "S3cret!pass"`, "SECRET"],
    [`"otp": "123456"`, "SECRET"],
    [`"username": "baongoc.tran"`, "USERNAME"],
    [`"religion": "Phật giáo"`, "SENSITIVE"],
  ])("%s -> %s", async (s, type) => {
    // fresh vault: a value keeps the label it was first tokenized with
    expect(labels(await redact(setup().redactor, s))).toEqual([type]);
  });

  test("basicAttributes and financial groups are opt-in", async () => {
    const s = `{"gender": "FEMALE", "nationality": "VN", "balance": 1500000, "salary": "25000000"}`;
    expect(await r(s)).toBe(s);
    const on = setup({ detectors: { basicAttributes: true, financial: true } });
    expect(labels(await redact(on.redactor, s))).toEqual(["PERSONAL", "PERSONAL", "FINANCIAL", "FINANCIAL"]);
  });

  test("network is opt-in; loopback never matched", async () => {
    const s = "client 10.20.30.40 mac 00:1A:2B:3C:4D:5E local 127.0.0.1";
    expect(await r(s)).toBe(s);
    const on = setup({ detectors: { network: true } });
    expect(labels(await redact(on.redactor, s))).toEqual(["NETWORK", "NETWORK"]);
  });
});

describe("actions", () => {
  test("mask: irreversible placeholder, not stored for restore", async () => {
    const { redactor, vault } = setup({ actions: { CARD: "mask" } });
    const { text, result } = await redactor.redactString("thẻ 4111 1111 1111 1111, sđt 0912345678");
    expect(text).toMatch(/^thẻ \[REDACTED_CARD\], sđt PII_PHONE_[a-z]{8}$/);
    expect(result.blocked).toEqual([]);
    expect(vault.size).toBe(1);
  });

  test("block: reported (also from cache hits)", async () => {
    const { redactor } = setup({ actions: { ID: "block" } });
    const long = `Hồ sơ: CMND số 123456789 ${"x".repeat(80)}`;
    expect((await redactor.redactString(long)).result.blocked).toEqual(["ID"]);
    const again = await redactor.redactString(long);
    expect(again.result.cacheHits).toBe(1);
    expect(again.result.blocked).toEqual(["ID"]);
  });

  test("masked context-only values are still found later without context", async () => {
    const { redactor } = setup({ actions: { ACCOUNT: "mask" } });
    const body = {
      messages: [
        { role: "user", content: '{"accountNumber": "998877665544"}' },
        { role: "user", content: "grep 998877665544 logs" },
      ],
    };
    await redactor.redactBody(body);
    expect(body.messages[1].content).toBe("grep [REDACTED_ACCOUNT] logs");
  });
});
