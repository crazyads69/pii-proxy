import { afterAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigError, loadConfig, resolveConfig } from "../../src/config";
import { NerClient } from "../../src/ner/client";
import { Redactor } from "../../src/redact/redactor";
import { Vault } from "../../src/vault";
import { KEY, tmpKeyFile } from "../helpers";

describe("config", () => {
  test("defaults", () => {
    const c = resolveConfig({});
    expect(c.host).toBe("127.0.0.1");
    expect(c.port).toBe(8788);
    expect(c.upstream).toBe("https://api.anthropic.com");
    expect(c.guard).toBe("warn");
    expect(c.ner).toBeUndefined();
    expect(c.detectors.keyTypes.get("fullname")).toBe("NAME");
  });

  test("env overrides file", () => {
    const c = resolveConfig(
      { port: 1, upstream: "http://a/" },
      { PII_PROXY_PORT: "9000", PII_PROXY_UPSTREAM: "http://b//", PII_PROXY_GUARD: "block" },
    );
    expect([c.port, c.upstream, c.guard]).toEqual([9000, "http://b", "block"]);
  });

  test("NER enabled by env URL", () => {
    expect(resolveConfig({}, { PII_PROXY_NER_URL: "http://127.0.0.1:8790" }).ner?.url).toBe("http://127.0.0.1:8790");
  });

  test.each([
    [{ bogus: 1 }, /unknown config keys: bogus/],
    [{ upstream: "api.anthropic.com" }, /http\(s\) URL/],
    [{ guard: "maybe" }, /guard must be/],
    [{ port: 70000 }, /invalid port/],
    [{ customPatterns: [{ type: "X", pattern: "(" }] }, /customPatterns\[0\]/],
    [{ customPatterns: [{ type: "X", pattern: "x", validate: "crc" }] }, /validate must be/],
    [{ caFile: "/no/such/file.pem" }, /caFile not found/],
  ])("rejects %p", (fc, msg) => {
    expect(() => resolveConfig(fc as never)).toThrow(ConfigError);
    expect(() => resolveConfig(fc as never)).toThrow(msg);
  });

  test("loadConfig reads a file and reports parse errors", () => {
    const dir = tmpKeyFile().replace(/hmac\.key$/, "");
    const ok = join(dir, "ok.json");
    const bad = join(dir, "bad.json");
    writeFileSync(ok, JSON.stringify({ port: 1234 }));
    writeFileSync(bad, "{nope");
    expect(loadConfig({}, ok).port).toBe(1234);
    expect(() => loadConfig({}, bad)).toThrow(/cannot read config/);
  });
});

// ------------------------------------------------------------ NER client + layer
let calls = 0;
let mode: "ok" | "500" | "malformed" | "slow" = "ok";
const sidecar = Bun.serve({
  port: 0,
  async fetch(req) {
    calls++;
    if (mode === "500") return new Response("boom", { status: 500 });
    if (mode === "slow") await Bun.sleep(300);
    const { texts } = (await req.json()) as { texts: string[] };
    if (mode === "malformed") return Response.json({ results: [] });
    return Response.json({
      results: texts.map((t) => {
        const out = [];
        for (const m of t.matchAll(/Bảo Ngọc/g)) out.push({ start: m.index - 1, end: m.index + 8 + 1, label: "B-PERSON", score: 0.97 });
        for (const m of t.matchAll(/Saigon/g)) out.push({ start: m.index, end: m.index + 6, label: "LOCATION", score: 0.99 });
        for (const m of t.matchAll(/Minh Khôi/g)) out.push({ start: m.index, end: m.index + 9, label: "PERSON", score: 0.3 });
        out.push({ start: -5, end: 2, label: "PERSON", score: 1 }); // out of bounds: ignored
        return out;
      }),
    });
  },
});
afterAll(() => sidecar.stop(true));

function nerRedactor(onError: "skip" | "block" = "skip", timeoutMs = 2000) {
  const cfg = resolveConfig({ ner: { enabled: true, url: `http://127.0.0.1:${sidecar.port}`, onError, timeoutMs } });
  return new Redactor(new Vault(KEY), {
    detectors: cfg.detectors,
    sticky: true,
    cacheEntries: 100,
    ner: { client: new NerClient(cfg.ner!), scopes: cfg.ner!.scopes, onError },
  });
}

describe("NER layer", () => {
  test("catches names without a surname; trims padding; ignores unmapped, low-score and out-of-bounds", async () => {
    mode = "ok";
    const { text } = await nerRedactor().redactString("Chị Bảo Ngọc ở Saigon nhờ Minh Khôi kiểm tra.");
    expect(text).toMatch(/^Chị PII_NAME_[a-z]{8} ở Saigon nhờ Minh Khôi kiểm tra\.$/);
  });

  test("one batched call per request; cached texts are not re-sent; assistant scope gets sticky only", async () => {
    mode = "ok";
    const r = nerRedactor();
    const long = "Ticket: khách hàng Bảo Ngọc phản ánh lỗi chuyển khoản. ".repeat(3);
    const before = calls;
    const body = {
      messages: [
        { role: "user", content: long },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "log: Bảo Ngọc login ok" }] },
        { role: "assistant", content: [{ type: "text", text: "Đã gọi Bảo Ngọc." }] },
      ],
    };
    await r.redactBody(body);
    expect(calls - before).toBe(1);
    expect((body.messages[2].content as any)[0].text).toMatch(/^Đã gọi PII_NAME_[a-z]{8}\.$/);
    await r.redactBody({ messages: [{ role: "user", content: long }] });
    expect(calls - before).toBe(1);
  });

  test.each(["500", "malformed", "slow"] as const)("sidecar %s: skip keeps the regex layer, block fails closed", async (m) => {
    mode = m;
    const skip = await nerRedactor("skip", 100).redactString("Bảo Ngọc, thẻ 4111 1111 1111 1111");
    expect(skip.result.nerError).toBeDefined();
    expect(skip.text).toMatch(/^Bảo Ngọc, thẻ PII_CARD_[a-z]{8}$/);
    expect(nerRedactor("block", 100).redactString("Bảo Ngọc")).rejects.toThrow(/NER unavailable/);
    mode = "ok";
  });

  test("a text redacted while the sidecar was down is retried with NER on the next turn, not served from cache", async () => {
    const r = nerRedactor("skip", 2000);
    const long = "Ticket: khách hàng Bảo Ngọc phản ánh lỗi chuyển khoản lúc sáng nay. ".repeat(2);
    mode = "500";
    const first = { messages: [{ role: "user", content: long }] };
    const res1 = await r.redactBody(first);
    expect(res1.nerError).toBeDefined();
    expect(first.messages[0].content).toContain("Bảo Ngọc");
    mode = "ok";
    const second = { messages: [{ role: "user", content: long }] };
    await r.redactBody(second);
    expect(second.messages[0].content).not.toContain("Bảo Ngọc");
    expect(second.messages[0].content).toMatch(/PII_NAME_[a-z]{8}/);
  });

  test("an assistant-scope cache entry (no NER) is not reused for the same text in user scope", async () => {
    mode = "ok";
    const r = nerRedactor();
    const long = "Kết quả: đã liên hệ Bảo Ngọc qua email, chờ phản hồi trong ngày hôm nay nhé.";
    const a = { messages: [{ role: "assistant", content: [{ type: "text", text: long }] }] };
    await r.redactBody(a);
    expect((a.messages[0].content as any)[0].text).toContain("Bảo Ngọc");
    const u = { messages: [{ role: "user", content: long }] };
    await r.redactBody(u);
    expect(u.messages[0].content).toMatch(/PII_NAME_[a-z]{8}/);
  });
});

// ------------------------------------------------------------ CLI
const CLI = join(import.meta.dir, "../../src/cli.ts");
function cli(args: string[], stdin?: string, env: Record<string, string> = {}) {
  const p = Bun.spawnSync(["bun", CLI, ...args], {
    stdin: stdin ? new TextEncoder().encode(stdin) : undefined,
    env: { ...process.env, PII_PROXY_KEY_FILE: tmpKeyFile(), ...env },
  });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}

describe("cli", () => {
  test("scan from stdin", () => {
    const r = cli(["scan", "-"], "Nguyễn Văn An 0912345678\n");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^PII_NAME_[a-z]{8} PII_PHONE_[a-z]{8}\n$/);
    expect(r.err).toContain("NAME=1 PHONE=1");
  });
  test("version / help / unknown", () => {
    expect(cli(["version"]).out.trim()).toMatch(/^\d+\.\d+\.\d+$/);
    expect(cli(["help"]).out).toContain("Getting started");
    expect(cli(["frobnicate"]).code).toBe(2);
  });
  test("config errors exit 1 with a readable message", () => {
    const dir = tmpKeyFile().replace(/hmac\.key$/, "");
    const bad = join(dir, "c.json");
    writeFileSync(bad, JSON.stringify({ guard: "nope" }));
    const r = cli(["scan", "-", "--config", bad], "x");
    expect(r.code).toBe(1);
    expect(r.err).toContain("config error: guard must be");
  });
});
