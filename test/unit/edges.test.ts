import { describe, expect, test } from "bun:test";
import { resolveConfig } from "../../src/config";
import { Logger } from "../../src/log";
import { startProxy } from "../../src/proxy/server";
import { Lru } from "../../src/redact/lru";
import { restoreSse } from "../../src/restore/sse";
import { Vault } from "../../src/vault";
import { KEY, setup } from "../helpers";

describe("walker: other block types", () => {
  test("document (text and content sources), search_result, server tool results", async () => {
    const { redactor } = setup();
    const body = {
      messages: [
        {
          role: "user",
          content: [
            {
              type: "document",
              source: { type: "text", media_type: "text/plain", data: "sđt 0912345678" },
              title: "Hồ sơ Nguyễn Văn An",
              context: "email an@gmail.com",
            },
            { type: "document", source: { type: "content", content: [{ type: "text", text: "thẻ 4111 1111 1111 1111" }] } },
            { type: "document", source: { type: "base64", media_type: "application/pdf", data: "JVBERi0xLjQ0912345678" } },
            { type: "search_result", source: "x", title: "Trần Thị Bảo Ngọc", content: [{ type: "text", text: "CCCD 079198012345" }] },
            { type: "web_search_tool_result", tool_use_id: "s", content: { type: "x", encrypted: "0912345678" } },
          ],
        },
      ],
    };
    await redactor.redactBody(body);
    const json = JSON.stringify(body);
    for (const v of ["sđt 0912345678", "Nguyễn Văn An", "an@gmail.com", "4111 1111", "Trần Thị Bảo Ngọc", "079198012345"])
      expect(json).not.toContain(v);
    expect(json).toContain("JVBERi0xLjQ0912345678"); // base64 untouched
    expect(json).toContain('"encrypted":"0912345678"'); // server tool result untouched
  });

  test("non-object bodies and blocks are ignored", async () => {
    const { redactor } = setup();
    for (const b of [null, 42, "x", [], { messages: [null, 1, { role: "user", content: [null, 3, { noType: 1 }] }] }]) {
      expect((await redactor.redactBody(b)).changed).toBe(false);
    }
  });
});

describe("Lru", () => {
  test("evicts least recently used; size 0 stores nothing", () => {
    const l = new Lru<string, number>(2);
    l.set("a", 1);
    l.set("b", 2);
    l.get("a");
    l.set("c", 3);
    expect([l.get("a"), l.get("b"), l.get("c"), l.size]).toEqual([1, undefined, 3, 2]);
    const z = new Lru<string, number>(0);
    z.set("a", 1);
    expect(z.size).toBe(0);
  });
});

describe("SSE edge cases", () => {
  const vault = new Vault(KEY);
  const tok = vault.tokenFor("EMAIL", "a@gmail.com");
  const run = async (wire: string) =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(wire));
          c.close();
        },
      }).pipeThrough(restoreSse(vault, { text: true, toolInput: true })),
    ).text();

  test("malformed data and missing index pass through unchanged", async () => {
    const w =
      'event: content_block_delta\ndata: {not json\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"x"}}\n\n';
    expect(await run(w)).toBe(w);
  });
  test("initial text in content_block_start is restored", async () => {
    const out = await run(
      `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: `hi ${tok}` } })}\n\n`,
    );
    expect(out).toContain("hi a@gmail.com");
  });
  test("delta for an unknown block and delta types that are not restored pass through", async () => {
    const w = `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 5, delta: { type: "text_delta", text: tok } })}\n\nevent: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } })}\n\nevent: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 1, delta: { type: "citations_delta", citation: { cited_text: tok } } })}\n\n`;
    expect(await run(w)).toBe(w);
  });
  test("trailing event without blank line is still delivered", async () => {
    const w = `event: content_block_start\ndata: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}\n\nevent: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `x ${tok}` } })}`;
    expect(await run(w)).toContain("x a@gmail.com");
  });
});

describe("server", () => {
  test("binding a non-loopback host logs a warning", async () => {
    const err = console.error;
    const msgs: string[] = [];
    console.error = (m: string) => msgs.push(m);
    const p = startProxy(resolveConfig({ port: 0, host: "0.0.0.0", upstream: "http://127.0.0.1:1", log: "info" }), new Vault(KEY));
    console.error = err;
    await p.stop();
    expect(msgs.join()).toContain("other machines can reach this proxy");
  });
});

test("a hex run's opaque-id status does not depend on what follows it (idempotency)", async () => {
  const { redactor } = setup({ detectors: { context: false } });
  const x = '9704123456789012a5555555555554444+84 987 654 321#DIyk6"';
  const once = (await redactor.redactString(x)).text;
  expect((await redactor.redactString(once)).text).toBe(once);
});

test("an assignment inside another assignment's value is found (idempotency)", async () => {
  const { redactor } = setup({ detectors: { context: false } });
  const x = '"password": "S3cret!pass"-LE MINH TRI=h6API_KEY=Zm9vYmFyYmF6cXV4MTIzNDU2Nzg551F-123.45';
  const once = (await redactor.redactString(x)).text;
  expect(once).not.toContain("Zm9vYmFyYmF6cXV4");
  expect((await redactor.redactString(once)).text).toBe(once);
});

describe("operations", () => {
  test("health reports version, config and sidecar state; 503 when a required sidecar is down", async () => {
    const p = startProxy(
      resolveConfig({ port: 0, upstream: "http://127.0.0.1:1", log: "quiet", media: "redact", sidecar: { port: 1 } }),
      new Vault(KEY),
    );
    const r = await fetch(`http://127.0.0.1:${p.server.port}/__pii-proxy/health`);
    const j = (await r.json()) as Record<string, any>;
    await p.stop();
    expect(r.status).toBe(503);
    expect(j.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(j.media).toBe("redact");
    expect(j.sidecar.ok).toBe(false);
  });

  test("a second proxy on the same port fails with a clear error", async () => {
    const a = startProxy(resolveConfig({ port: 0, upstream: "http://127.0.0.1:1", log: "quiet" }), new Vault(KEY));
    let msg = "";
    try {
      startProxy(resolveConfig({ port: a.server.port, upstream: "http://127.0.0.1:1", log: "quiet" }), new Vault(KEY));
    } catch (e) {
      msg = (e as Error).message;
    }
    await a.stop();
    expect(msg).toContain("already in use");
  });

  test("stop() lets an in-flight streaming response finish", async () => {
    const up = Bun.serve({
      port: 0,
      fetch: () =>
        new Response(
          new ReadableStream({
            async start(c) {
              for (let i = 0; i < 5; i++) {
                c.enqueue(new TextEncoder().encode(`event: ping\ndata: {"type":"ping"}\n\n`));
                await Bun.sleep(60);
              }
              c.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    });
    const p = startProxy(resolveConfig({ port: 0, upstream: `http://127.0.0.1:${up.port}`, log: "quiet" }), new Vault(KEY));
    const res = await fetch(`http://127.0.0.1:${p.server.port}/v1/messages`, { method: "POST", body: '{"messages":[]}' });
    const stopping = p.stop(5000);
    const body = await res.text();
    await stopping;
    up.stop(true);
    expect(body.match(/ping/g)?.length).toBe(10);
  });

  test("json log format", () => {
    const log = console.log;
    const lines: string[] = [];
    console.log = (m: string) => lines.push(m);
    new Logger("info", "json").info("hello");
    console.log = log;
    expect(JSON.parse(lines[0] as string)).toMatchObject({ level: "info", msg: "hello" });
  });
});
