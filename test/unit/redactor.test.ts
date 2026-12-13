import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { restoreDeep, restoreText } from "../../src/restore/restore";
import { BODY_SECRETS, claudeCodeBody, setup, TOKEN } from "../helpers";

describe("redactBody", () => {
  test("no secret survives in prompt fields; protected fields untouched", async () => {
    const { redactor } = setup();
    const body = claudeCodeBody() as any;
    const res = await redactor.redactBody(body);
    expect(res.changed).toBe(true);
    const prompt = JSON.stringify({ system: body.system.slice(1), messages: body.messages }).replace(/iVBOR\w+/, "");
    for (const s of BODY_SECRETS) expect(prompt).not.toContain(s);
    expect(body.system[0].text).toContain("cch=0912345678"); // attribution block
    expect(body.messages[1].content[0]).toEqual({ type: "thinking", thinking: "I will read PII_NAME_zzzzzzzz", signature: "sig" });
    expect(body.messages[2].content[1].source.data).toBe("iVBORw0KGgo4111111111111111"); // media untouched
    expect(body.messages[1].content[1].id).toBe("toolu_1");
    expect(body.messages[3].content[0].input.fullName).toMatch(/^PII_NAME_[a-z]{8}$/);
    expect(body.messages[3].content[0].input.file_path).toBe("out.json");
    // account number learned from the later tool_result is replaced in the earlier Bash command
    expect(body.messages[1].content[1].input.command).toMatch(/^grep PII_[A-Z]+_[a-z]{8} db\.csv$/);
    expect(res.untouched).toHaveLength(1); // tools
  });

  test("changed=false when there is nothing to redact", async () => {
    const { redactor } = setup();
    const body = { messages: [{ role: "user", content: "refactor this function please" }] };
    const res = await redactor.redactBody(body);
    expect(res.changed).toBe(false);
    expect(res.counts).toEqual({});
  });

  test("byte-identical output across processes and across cached turns (prompt-cache safe)", async () => {
    const s1 = setup();
    const s2 = setup();
    const a = claudeCodeBody();
    const b = claudeCodeBody();
    const c = claudeCodeBody();
    await s1.redactor.redactBody(a);
    await s2.redactor.redactBody(b);
    const r = await s1.redactor.redactBody(c);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(JSON.stringify(c)).toBe(JSON.stringify(a));
    expect(r.cacheHits).toBeGreaterThan(0);
  });

  test("stale cache entries get sticky values learned later", async () => {
    const { redactor } = setup();
    const early = `Ticket text mentioning 998877665544 only, padded to be cached ${"x".repeat(80)}`;
    await redactor.redactBody({ messages: [{ role: "user", content: early }] }); // cached, number not PII yet
    const body = {
      messages: [
        { role: "user", content: early },
        { role: "user", content: '{"accountNumber": "998877665544"}' },
      ],
    };
    await redactor.redactBody(body);
    expect(body.messages[0].content).not.toContain("998877665544");
    const again = { messages: [{ role: "user", content: early }] };
    const res = await redactor.redactBody(again);
    expect(again.messages[0].content).toBe(body.messages[0].content);
    expect(res.cacheHits).toBe(1);
  });

  test("round trip: model echoes tokens -> client gets values -> re-redacted to the same tokens", async () => {
    const { redactor, vault } = setup();
    const body = claudeCodeBody() as any;
    await redactor.redactBody(body);
    const toolText: string = body.messages[2].content[0].content[0].text;
    expect(toolText.match(TOKEN)!.length).toBeGreaterThanOrEqual(4);
    const modelInput = { file_path: "fixture.ts", content: `export const c = ${toolText};` };
    const clientInput = restoreDeep(modelInput, vault);
    for (const s of ["Trần Thị Bảo Ngọc", "079198012345", "190366551234", "4111 1111 1111 1111"]) expect(clientInput.content).toContain(s);
    const next = { messages: [{ role: "assistant", content: [{ type: "tool_use", id: "t", name: "Write", input: clientInput }] }] };
    await redactor.redactBody(next);
    expect(next.messages[0].content[0].input).toEqual(modelInput);
  });

  test("allowlisted values are never tokenized (text and structured fields)", async () => {
    const { redactor } = setup({ allowlist: { values: ["Nguyễn Văn Test"] } });
    const body = {
      messages: [
        { role: "user", content: "user Nguyễn Văn Test" },
        { role: "assistant", content: [{ type: "tool_use", id: "t", name: "x", input: { fullName: "Nguyễn Văn Test" } }] },
      ],
    };
    await redactor.redactBody(body);
    expect(JSON.stringify(body)).not.toContain("PII_");
  });

  test("unknown block types: top-level text redacted, the rest reported to the guard", async () => {
    const { redactor } = setup();
    const body = { messages: [{ role: "user", content: [{ type: "future_block", text: "mail an@gmail.com", extra: "0912345678" }] }] };
    const res = await redactor.redactBody(body);
    expect(body.messages[0].content[0].text).toMatch(/^mail PII_EMAIL_/);
    expect(res.untouched.join()).toContain("0912345678");
    expect(res.untouched.join()).not.toContain("an@gmail.com");
  });
});

// ---------------------------------------------------------------- properties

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
    "PII_NAME_abcdefgh",
  ),
  fc.string({ maxLength: 12 }),
  fc.constantFrom(" ", "\n", ", ", '"', "{", "}", ": ", "\t", "đ", "ệ"),
);
const doc = fc.array(piece, { maxLength: 30 }).map((a) => a.join(""));

describe("properties", () => {
  test("restore(redact(x)) === x", async () => {
    const { redactor, vault } = setup();
    await fc.assert(
      fc.asyncProperty(doc, async (x) => {
        const { text } = await redactor.redactString(x);
        // a literal token in the input that the vault happens to know would be restored too
        if (x.includes("PII_") && restoreText(x, vault) !== x) return true;
        return restoreText(text, vault) === x;
      }),
      { numRuns: 400 },
    );
  });

  test("redact is idempotent: redact(redact(x)) === redact(x)", async () => {
    const { redactor } = setup();
    await fc.assert(
      fc.asyncProperty(doc, async (x) => {
        const once = (await redactor.redactString(x)).text;
        const twice = (await redactor.redactString(once)).text;
        return twice === once;
      }),
      { numRuns: 400 },
    );
  });

  test("redact(restore(redact(x))) === redact(x) (client history round-trip)", async () => {
    const { redactor, vault } = setup();
    await fc.assert(
      fc.asyncProperty(doc, async (x) => {
        const once = (await redactor.redactString(x)).text;
        return (await redactor.redactString(restoreText(once, vault))).text === once;
      }),
      { numRuns: 400 },
    );
  });

  test("no known secret survives redaction", async () => {
    const { redactor } = setup();
    const secrets = [
      "Nguyễn Văn An",
      "Trần Thị Bảo Ngọc",
      "0912 345 678",
      "079198012345",
      "4111 1111 1111 1111",
      "an.nguyen@gmail.com",
      "Bao Ngoc",
      "190366551234",
    ];
    await fc.assert(
      fc.asyncProperty(doc, async (x) => {
        const { text } = await redactor.redactString(x);
        // only check secrets standing alone (surrounded by separators), as glued text can legitimately differ
        return secrets.every((s) => !new RegExp(`(^|[\\s,{}":])${s.replace(/[+.]/g, "\\$&")}($|[\\s,{}"])`, "u").test(text));
      }),
      { numRuns: 400 },
    );
  });
});

describe("counts", () => {
  test("each replacement is counted once, also when a slot is recomputed for sticky values", async () => {
    const { redactor } = setup();
    const { text, result } = await redactor.redactString(
      "export GITHUB_TOKEN=ghp_Zq3Lm8Xk2Rt7Vn4Pw9Yb1Cd6Ef0Gh5Jk7Mn2Q\nDATABASE_URL=postgres://app:Kx9!mP2vQ-Lz7@db:5432/core",
    );
    expect(text.match(/PII_SECRET_[a-z]{8}/g)).toHaveLength(2);
    expect(result.counts).toEqual({ SECRET: 2 });
  });
});
