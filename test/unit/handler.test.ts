import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { brotliCompressSync, gzipSync, zstdCompressSync } from "node:zlib";
import { type FileConfig, resolveConfig } from "../../src/config";
import { HEALTH_PATH } from "../../src/proxy/handler";
import { type RunningProxy, startProxy } from "../../src/proxy/server";
import { Vault } from "../../src/vault";
import { KEY } from "../helpers";

// ------------------------------------------------------------ fake upstream
interface Seen {
  method: string;
  path: string;
  headers: Headers;
  body: string;
}
let seen: Seen[] = [];
let respond: (req: Request, body: string) => Response | Promise<Response> = () => Response.json({ ok: true });

const upstream = Bun.serve({
  port: 0,
  async fetch(req) {
    const body = req.method === "GET" || req.method === "HEAD" ? "" : await req.text();
    seen.push({ method: req.method, path: new URL(req.url).pathname + new URL(req.url).search, headers: req.headers, body });
    return respond(req, body);
  },
});

const proxies: RunningProxy[] = [];
function proxy(fc: FileConfig = {}) {
  const p = startProxy(resolveConfig({ port: 0, upstream: `http://127.0.0.1:${upstream.port}`, log: "quiet", ...fc }), new Vault(KEY));
  proxies.push(p);
  return { base: `http://127.0.0.1:${p.server.port}`, p };
}
afterAll(async () => {
  for (const p of proxies) await p.stop();
  upstream.stop(true);
});
beforeEach(() => {
  seen = [];
  respond = () => Response.json({ ok: true });
});

const PII = "Khách Nguyễn Văn An, thẻ 4111 1111 1111 1111, email an@gmail.com";
const msgBody = (stream = false) => JSON.stringify({ model: "m", max_tokens: 10, stream, messages: [{ role: "user", content: PII }] });
const leaked = (s: string) => ["Nguyễn Văn An", "4111 1111 1111 1111", "an@gmail.com"].filter((x) => s.includes(x));

describe("redacted endpoints", () => {
  test("POST /v1/messages (JSON): upstream sees tokens, client gets values back", async () => {
    const { base } = proxy();
    respond = (_req, body) => {
      const text = JSON.parse(body).messages[0].content as string;
      return Response.json({ id: "m", type: "message", role: "assistant", content: [{ type: "text", text: `echo: ${text}` }] });
    };
    const res = await fetch(`${base}/v1/messages?beta=true`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: msgBody(),
    });
    expect(res.status).toBe(200);
    expect(leaked(seen[0].body)).toEqual([]);
    expect(seen[0].path).toBe("/v1/messages?beta=true");
    expect(((await res.json()) as any).content[0].text).toBe(`echo: ${PII}`);
  });

  test("POST /v1/messages (SSE): streamed back with values restored", async () => {
    const { base } = proxy();
    respond = (_req, body) => {
      const text = JSON.parse(body).messages[0].content as string;
      const ev = (e: string, d: unknown) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`;
      let s = ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      for (let i = 0; i < text.length; i += 3)
        s += ev("content_block_delta", {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: text.slice(i, i + 3) },
        });
      s += ev("content_block_stop", { type: "content_block_stop", index: 0 }) + ev("message_stop", { type: "message_stop" });
      return new Response(s, { headers: { "content-type": "text/event-stream" } });
    };
    const res = await fetch(`${base}/v1/messages`, { method: "POST", body: msgBody(true) });
    const out = await res.text();
    const text = [...out.matchAll(/"text":"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`)).join("");
    expect(text).toBe(PII);
    expect(leaked(seen[0].body)).toEqual([]);
  });

  test("count_tokens is redacted and its response passed through", async () => {
    const { base } = proxy();
    respond = () => Response.json({ input_tokens: 42 });
    const res = await fetch(`${base}/v1/messages/count_tokens`, { method: "POST", body: msgBody() });
    expect(await res.json()).toEqual({ input_tokens: 42 });
    expect(leaked(seen[0].body)).toEqual([]);
  });

  test.each([
    ["gzip", (b: string) => gzipSync(b)],
    ["br", (b: string) => brotliCompressSync(b)],
    ["zstd", (b: string) => zstdCompressSync(b)],
  ])("compressed request body (%s) is decoded and redacted", async (enc, compress) => {
    const { base } = proxy();
    const res = await fetch(`${base}/v1/messages`, { method: "POST", headers: { "content-encoding": enc }, body: compress(msgBody()) });
    expect(res.status).toBe(200);
    expect(seen[0].headers.get("content-encoding")).toBeNull();
    expect(leaked(seen[0].body)).toEqual([]);
    expect(JSON.parse(seen[0].body).model).toBe("m");
  });

  test("unchanged bodies are forwarded byte-for-byte", async () => {
    const { base } = proxy();
    const raw = '{"model":"m",  "messages":[{"role":"user","content":"refactor this"}]}';
    await fetch(`${base}/v1/messages`, { method: "POST", body: raw });
    expect(seen[0].body).toBe(raw);
  });

  test("fail closed: invalid JSON / unsupported encoding never reach upstream", async () => {
    const { base, p } = proxy();
    const r1 = await fetch(`${base}/v1/messages`, { method: "POST", body: `{"messages": "${PII}` });
    const r2 = await fetch(`${base}/v1/messages`, { method: "POST", headers: { "content-encoding": "compress" }, body: msgBody() });
    expect([r1.status, r2.status]).toEqual([500, 500]);
    expect(((await r1.json()) as any).error.message).toContain("not forwarded");
    expect(seen).toHaveLength(0);
    expect(p.handler.stats.blocked).toBe(2);
  });

  test("upstream errors are forwarded unmodified (Claude Code retry logic reads them)", async () => {
    const { base } = proxy();
    const err = {
      type: "error",
      error: { type: "invalid_request_error", message: "messages.1.content.0: thinking block bound to a different conversation" },
    };
    respond = () => Response.json(err, { status: 400, headers: { "request-id": "req_1", "retry-after": "3" } });
    const res = await fetch(`${base}/v1/messages`, { method: "POST", body: msgBody() });
    expect(res.status).toBe(400);
    expect(res.headers.get("retry-after")).toBe("3");
    expect(res.headers.get("request-id")).toBe("req_1");
    expect(await res.json()).toEqual(err);
  });

  test("headers: anthropic-*, auth and x-claude-code-* forwarded; hop-by-hop dropped", async () => {
    const { base } = proxy();
    await fetch(`${base}/v1/messages`, {
      method: "POST",
      headers: {
        authorization: "Bearer sk-ant-oat-x",
        "x-api-key": "k",
        "anthropic-version": "2023-06-01",
        "anthropic-beta": "oauth-2025-04-20,context-management-2025-06-27",
        "x-claude-code-session-id": "s1",
        "accept-encoding": "gzip",
      },
      body: msgBody(),
    });
    const h = seen[0].headers;
    expect(h.get("authorization")).toBe("Bearer sk-ant-oat-x");
    expect(h.get("x-api-key")).toBe("k");
    expect(h.get("anthropic-beta")).toBe("oauth-2025-04-20,context-management-2025-06-27");
    expect(h.get("x-claude-code-session-id")).toBe("s1");
    expect(h.get("host")).toBe(`127.0.0.1:${upstream.port}`);
  });

  test("guard=block refuses PII in tool definitions; guard=warn forwards", async () => {
    const body = JSON.stringify({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "x", description: "owner 0912345678", input_schema: {} }],
    });
    const blocked = proxy({ guard: "block" });
    const r1 = await fetch(`${blocked.base}/v1/messages`, { method: "POST", body });
    expect(r1.status).toBe(400);
    expect(seen).toHaveLength(0);
    const warn = proxy({ guard: "warn" });
    const r2 = await fetch(`${warn.base}/v1/messages`, { method: "POST", body });
    expect(r2.status).toBe(200);
    expect(seen).toHaveLength(1);
  });
});

describe("passthrough and local endpoints", () => {
  test("GET /v1/models and HEAD /api/hello pass through with status and headers", async () => {
    const { base } = proxy();
    respond = (req) =>
      req.method === "HEAD" ? new Response(null, { status: 204 }) : Response.json({ data: [] }, { headers: { "x-up": "1" } });
    const r1 = await fetch(`${base}/v1/models?limit=1000`);
    expect(r1.status).toBe(200);
    expect(r1.headers.get("x-up")).toBe("1");
    expect(await r1.json()).toEqual({ data: [] });
    const r2 = await fetch(`${base}/api/hello`, { method: "HEAD" });
    expect(r2.status).toBe(204);
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual(["GET /v1/models?limit=1000", "HEAD /api/hello"]);
  });

  test("redirects are not followed (credentials never leak to a redirect target)", async () => {
    const { base } = proxy();
    respond = () => new Response(null, { status: 307, headers: { location: "https://evil.example/" } });
    const r = await fetch(`${base}/v1/models`, { redirect: "manual" });
    expect(r.status).toBe(307);
    expect(seen).toHaveLength(1);
  });

  test("health endpoint is local", async () => {
    const { base } = proxy();
    const r = await fetch(`${base}${HEALTH_PATH}`);
    expect(((await r.json()) as any).ok).toBe(true);
    expect(seen).toHaveLength(0);
  });

  test("upstream down -> 502 Anthropic-shaped error", async () => {
    const p = startProxy(resolveConfig({ port: 0, upstream: "http://127.0.0.1:1", log: "quiet" }), new Vault(KEY));
    proxies.push(p);
    const r = await fetch(`http://127.0.0.1:${p.server.port}/v1/messages`, { method: "POST", body: msgBody() });
    expect(r.status).toBe(502);
    expect(((await r.json()) as any).type).toBe("error");
  });
});

describe("concurrency", () => {
  test("50 parallel requests with different PII each restore their own values", async () => {
    const { base } = proxy();
    respond = (_req, body) => Response.json({ content: [{ type: "text", text: JSON.parse(body).messages[0].content }] });
    const results = await Promise.all(
      Array.from({ length: 50 }, async (_, i) => {
        const content = `Khách Trần Văn Khoa${String.fromCharCode(65 + (i % 26))} sđt 09${String(12345600 + i)}`;
        const res = await fetch(`${base}/v1/messages`, { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content }] }) });
        return [((await res.json()) as any).content[0].text, content];
      }),
    );
    for (const [got, want] of results) expect(got).toBe(want);
    for (const s of seen) expect(s.body).not.toMatch(/09\d{8}/);
  });
});

describe("actions", () => {
  test("block: request refused with 400, nothing forwarded", async () => {
    const { base, p } = proxy({ actions: { CARD: "block" } });
    const r = await fetch(`${base}/v1/messages`, { method: "POST", body: msgBody() });
    expect(r.status).toBe(400);
    expect(((await r.json()) as any).error.message).toContain('CARD, which is configured as "block"');
    expect(seen).toHaveLength(0);
    expect(p.handler.stats.blocked).toBe(1);
  });
  test("mask: forwarded with an irreversible placeholder; response shows the placeholder", async () => {
    const { base } = proxy({ actions: { CARD: "mask" } });
    respond = (_req, body) => Response.json({ content: [{ type: "text", text: JSON.parse(body).messages[0].content }] });
    const r = await fetch(`${base}/v1/messages`, { method: "POST", body: msgBody() });
    const text = ((await r.json()) as any).content[0].text as string;
    expect(text).toContain("[REDACTED_CARD]");
    expect(text).toContain("Nguyễn Văn An"); // tokens still restored
    expect(seen[0].body).not.toContain("4111");
  });
});

describe("media (images, PDFs)", () => {
  const b64 = (s: string) => Buffer.from(s).toString("base64");
  const body = JSON.stringify({
    model: "m",
    messages: [
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "t",
            content: [
              { type: "image", source: { type: "base64", media_type: "image/png", data: b64("CCCD 079090001234") } },
              { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64("%PDF-1.4") } },
            ],
          },
        ],
      },
    ],
  });

  test("forwarded byte-for-byte by default (warn); the guard cannot see inside", async () => {
    const { base } = proxy();
    const r = await fetch(`${base}/v1/messages`, { method: "POST", body });
    expect(r.status).toBe(200);
    expect(seen[0]?.body).toBe(body);
  });

  test("media=block refuses the request", async () => {
    const { base } = proxy({ media: "block" });
    const r = await fetch(`${base}/v1/messages`, { method: "POST", body });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: { message: string } }).error.message).toContain("1 image(s) + 1 PDF(s)");
    expect(seen).toHaveLength(0);
  });

  test("text documents are redacted, not counted as media", async () => {
    const { base } = proxy({ media: "block" });
    const doc = JSON.stringify({
      model: "m",
      messages: [
        { role: "user", content: [{ type: "document", source: { type: "text", media_type: "text/plain", data: "SĐT 0912345678" } }] },
      ],
    });
    const r = await fetch(`${base}/v1/messages`, { method: "POST", body: doc });
    expect(r.status).toBe(200);
    expect(seen[0]?.body).not.toContain("0912345678");
  });
});
