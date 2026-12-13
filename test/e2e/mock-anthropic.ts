// Mock upstream that plays two roles at once:
//  1. the corporate DLP (Cloudflare Gateway style): any request body that
//     contains a known secret or a Luhn-valid card number gets a 403 block page
//  2. a scripted Claude model that drives a real Claude Code session:
//       turn 0 -> tool_use Read(customers.json)
//       turn 1 -> tool_use Write(out.txt) using the tokens it saw, streamed in
//                 3-char input_json_delta chunks so tokens split across deltas
//       turn 2 -> final text quoting the tokens, streamed in 2-char deltas
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";

export interface MockOptions {
  port: number;
  secrets: string[];
  workdir: string;
  logFile: string;
  /**
   * Image scenario: the model reads this file (a screenshot) instead of
   * customers.json, and the DLP also OCRs every inline image (Cloudflare DLP has OCR)
   * and blocks when one of `ocrSecrets` is readable.
   */
  image?: { file: string; ocrSecrets: string[] };
}

/** Text of every inline image in the body, read with Tesseract (vie+eng). */
export function ocrImages(json: unknown): string[] {
  const out: string[] = [];
  const walk = (x: unknown) => {
    if (Array.isArray(x)) for (const v of x) walk(v);
    else if (x && typeof x === "object") {
      const o = x as Record<string, any>;
      if (o.type === "image" && o.source?.type === "base64") {
        const r = spawnSync("tesseract", ["stdin", "stdout", "-l", "vie+eng", "--dpi", "150"], {
          input: Buffer.from(o.source.data, "base64"),
        });
        out.push(r.stdout.toString("utf8").normalize("NFC"));
      }
      for (const v of Object.values(o)) walk(v);
    }
  };
  walk(json);
  return out;
}

const TOKEN = /PII_([A-Z]+)_[a-z]{8}/g;

function luhnHit(body: string): boolean {
  for (const m of body.matchAll(/(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g)) {
    const d = m[0].replace(/\D/g, "");
    if (!/^(4|5[1-5]|3[47]|62|9704)/.test(d)) continue;
    let s = 0;
    for (let i = d.length - 1, alt = false; i >= 0; i--, alt = !alt) {
      let n = +d[i];
      if (alt) {
        n *= 2;
        if (n > 9) n -= 9;
      }
      s += n;
    }
    if (s % 10 === 0) return true;
  }
  return false;
}

function sse(events: [string, unknown][]): Response {
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(c) {
      for (const [e, d] of events) {
        c.enqueue(enc.encode(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`));
        await Bun.sleep(1);
      }
      c.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
}

function chunks(s: string, n: number) {
  const out: string[] = [];
  for (let i = 0; i < s.length; i += n) out.push(s.slice(i, i + n));
  return out;
}

function message(
  model: string,
  blocks: ({ type: "text"; text: string; piece: number } | { type: "tool_use"; name: string; input: unknown; piece: number })[],
  stop: string,
) {
  const ev: [string, unknown][] = [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: `msg_${crypto.randomUUID()}`,
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 50, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
        },
      },
    ],
    ["ping", { type: "ping" }],
  ];
  blocks.forEach((b, index) => {
    if (b.type === "text") {
      ev.push(["content_block_start", { type: "content_block_start", index, content_block: { type: "text", text: "" } }]);
      for (const t of chunks(b.text, b.piece))
        ev.push(["content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: t } }]);
    } else {
      ev.push([
        "content_block_start",
        {
          type: "content_block_start",
          index,
          content_block: { type: "tool_use", id: `toolu_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`, name: b.name, input: {} },
        },
      ]);
      for (const t of chunks(JSON.stringify(b.input), b.piece))
        ev.push(["content_block_delta", { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: t } }]);
    }
    ev.push(["content_block_stop", { type: "content_block_stop", index }]);
  });
  ev.push(["message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 20 } }]);
  ev.push(["message_stop", { type: "message_stop" }]);
  return ev;
}

function nonStream(model: string, text: string) {
  return Response.json({
    id: "msg_x",
    type: "message",
    role: "assistant",
    model,
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 2 },
  });
}

export function startMock(opts: MockOptions) {
  const stats = {
    requests: 0,
    blocked: 0,
    mainTurns: 0,
    tokensSeen: new Set<string>(),
    mainBodies: [] as { messages: unknown[] }[],
    fileTokens: [] as string[],
    paintedReadable: [] as string[],
  };
  const server = Bun.serve({
    port: opts.port,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const body = req.method === "POST" ? await req.text() : "";
      stats.requests++;
      const leaked = opts.secrets.filter((s) => body.includes(s));
      if (opts.image && body.includes('"image"')) {
        const text = ocrImages(JSON.parse(body)).join("\n");
        const digits = text
          .split("\n")
          .map((l) => l.replace(/\D/g, ""))
          .join("|");
        for (const v of opts.image.ocrSecrets) {
          const hit = /^[\d +.]+$/.test(v) ? digits.includes(v.replace(/\D/g, "")) : text.includes(v);
          if (hit) leaked.push(`ocr:${v}`);
        }
      }
      const card = luhnHit(body);
      const reqClass = req.headers.get("x-claude-code-request-class") ?? "-";
      appendFileSync(
        opts.logFile,
        `${JSON.stringify({ method: req.method, path: url.pathname, reqClass, leaked, card, bytes: body.length })}\n`,
      );
      if (leaked.length || card) {
        stats.blocked++;
        return new Response("<html><title>Access Denied | Cloudflare Gateway</title><body>Blocked by DLP policy</body></html>", {
          status: 403,
          headers: { "content-type": "text/html" },
        });
      }
      if (req.method === "HEAD" || url.pathname === "/api/hello") return new Response(null, { status: 200 });
      if (url.pathname === "/v1/models") return Response.json({ data: [], has_more: false, first_id: null, last_id: null });
      if (url.pathname === "/v1/messages/count_tokens") return Response.json({ input_tokens: 123 });
      if (url.pathname !== "/v1/messages")
        return Response.json({ type: "error", error: { type: "not_found_error", message: "nope" } }, { status: 404 });

      const json = JSON.parse(body);
      for (const m of body.matchAll(TOKEN)) stats.tokensSeen.add(m[0]);
      const model = json.model ?? "claude-opus-5-5";
      const toolNames: string[] = (json.tools ?? []).map((t: any) => t.name);
      const isMain = reqClass === "main" || (reqClass === "-" && toolNames.includes("Read") && toolNames.includes("Write"));
      if (!isMain || !toolNames.includes("Write")) {
        return json.stream ? sse(message(model, [{ type: "text", text: "ok", piece: 10 }], "end_turn")) : nonStream(model, "ok");
      }
      stats.mainTurns++;
      stats.mainBodies.push(json);
      const results = (json.messages as any[])
        .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
        .filter((b) => b.type === "tool_result");

      const last = (json.messages as any[]).at(-1);
      const lastIsText =
        typeof last?.content === "string" || (Array.isArray(last?.content) && !last.content.some((b: any) => b.type === "tool_result"));
      if (opts.image) {
        if (results.length === 0) {
          return sse(
            message(
              model,
              [
                { type: "text", text: "Looking at the screenshot.", piece: 4 },
                { type: "tool_use", name: "Read", input: { file_path: opts.image.file }, piece: 7 },
              ],
              "tool_use",
            ),
          );
        }
        // "vision": read the tokens painted on the redacted screenshot and answer with them
        const painted = ocrImages(results[0])
          .join("\n")
          .replace(/PII[ _|]([A-Z]+)[ _]([a-z]{8})/g, "PII_$1_$2");
        stats.paintedReadable = [...new Set(painted.match(/PII_[A-Z]+_[a-z]{8}/g) ?? [])];
        // a real model sees the picture and the proxy's note listing the hidden values
        const seen = `${painted}\n${JSON.stringify(results[0].content)}`;
        if (process.env.E2E_VERBOSE) console.log(`[mock vision] ${JSON.stringify(seen)}`);
        const name = seen.match(/PII_NAME_[a-z]{8}/)?.[0] ?? "<no NAME token>";
        const phone = seen.match(/PII_PHONE_[a-z]{8}/)?.[0] ?? "<no PHONE token>";
        stats.fileTokens = [...new Set(seen.match(/PII_[A-Z]+_[a-z]{8}/g) ?? [])];
        return sse(message(model, [{ type: "text", text: `Ảnh là của ${name}, SĐT ${phone}.`, piece: 3 }], "end_turn"));
      }
      if (results.length >= 2 && lastIsText) {
        const firstResult = JSON.stringify(results[0].content);
        const name = [...firstResult.matchAll(TOKEN)].find((m) => m[1] === "NAME")?.[0] ?? "<no NAME token>";
        return sse(message(model, [{ type: "text", text: `Khách hàng là ${name}.`, piece: 3 }], "end_turn"));
      }
      if (results.length === 0) {
        return sse(
          message(
            model,
            [
              { type: "text", text: "Reading the customer file.", piece: 4 },
              { type: "tool_use", name: "Read", input: { file_path: `${opts.workdir}/customers.json` }, piece: 7 },
            ],
            "tool_use",
          ),
        );
      }
      const firstResult = JSON.stringify(results[0].content);
      if (results.length === 1) stats.fileTokens = [...new Set([...firstResult.matchAll(TOKEN)].map((m) => m[0]))];
      const tok = (label: string) => [...firstResult.matchAll(TOKEN)].find((m) => m[1] === label)?.[0] ?? `<no ${label} token>`;
      if (results.length === 1) {
        // echo every token from the file, quoted so the JSON escaping path is exercised too
        const all = [...new Set([...firstResult.matchAll(TOKEN)].map((m) => m[0]))];
        const content = `${all.map((t, i) => `field${i}="${t}"`).join("\n")}\n`;
        return sse(
          message(
            model,
            [{ type: "tool_use", name: "Write", input: { file_path: `${opts.workdir}/out.txt`, content }, piece: 3 }],
            "tool_use",
          ),
        );
      }
      return sse(
        message(
          model,
          [{ type: "text", text: `Done. Customer ${tok("NAME")} <${tok("EMAIL")}>, card ${tok("CARD")}.`, piece: 2 }],
          "end_turn",
        ),
      );
    },
  });
  return { server, stats };
}
