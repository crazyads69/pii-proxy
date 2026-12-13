// Randomised documents mixing every detector. STRESS_RUNS=20000 for a deep run.
import { expect, test } from "bun:test";
import fc from "fast-check";
import { restoreText } from "../../src/restore/restore";
import { setup } from "../helpers";

const RUNS = Number(process.env.STRESS_RUNS ?? 1500);

const piece = fc.oneof(
  fc.constantFrom(
    "Nguyễn Văn An",
    "Trần Thị Bảo Ngọc",
    "LE MINH TRI",
    "0912 345 678",
    "+84 987 654 321",
    "079198012345",
    "4111 1111 1111 1111",
    "5555555555554444",
    "9704123456789012",
    "an.nguyen@gmail.com",
    '"fullName": "Bao Ngoc"',
    '"accountNumber": "190366551234"',
    "028 3930 3279",
    "84912345678",
    "0.5",
    "+",
    ".",
    "stk='0011223344'",
    "Họ và tên: ",
    "Địa chỉ: 12 Lê Lợi",
    "\n",
    "CMND ",
    "123456789",
    "GPLX ",
    "791200123456",
    "51F-123.45",
    "10.776889, 106.700806",
    "DN4797932178574",
    "Ngày sinh: ",
    "02/01/1999",
    "hộ chiếu ",
    "C1234567",
    "Dân tộc: Kinh",
    "Nguyễn Văn An".normalize("NFD"),
    "ghp_aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3xY5",
    "AKIAIOSFODNN7EXAMPLQ",
    "API_KEY=Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5",
    "postgres://app:S3cr3t-Pa55@db:5432/x",
    "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXRlc3QtdmFsdWU",
    "550e8400-e29b-41d4-a716-446655440000",
    '"password": "S3cret!pass"',
  ),
  fc.string({ maxLength: 6 }),
  fc.constantFrom(" ", "\n", ", ", '"', "{", "}", ": ", "đ", "ệ", "a", "1", "@", "-"),
);
const doc = fc.array(piece, { maxLength: 30 }).map((a) => a.join(""));

test(`stress: exact restore and stable client round trip, all detectors (${RUNS} docs, shared vault)`, async () => {
  const { redactor, vault } = setup();
  await fc.assert(
    fc.asyncProperty(doc, async (x) => {
      const once = (await redactor.redactString(x)).text;
      if (!x.includes("PII_")) expect(restoreText(once, vault)).toBe(x);
      // what Claude Code sends back next turn is the restored text
      expect((await redactor.redactString(restoreText(once, vault))).text).toBe(once);
    }),
    { numRuns: RUNS },
  );
}, 600_000);

// Context rules look at the 48 characters before a number. Redacting shortens
// or lengthens the text in that window, so re-redacting already-redacted text
// can see a label the original did not. That never happens in practice (the
// client always sends real values back), so idempotency is checked without them.
test(`stress: idempotent without context rules (${RUNS} docs, shared vault)`, async () => {
  const { redactor } = setup({ detectors: { context: false } });
  await fc.assert(
    fc.asyncProperty(doc, async (x) => {
      const once = (await redactor.redactString(x)).text;
      expect((await redactor.redactString(once)).text).toBe(once);
    }),
    { numRuns: RUNS },
  );
}, 600_000);
