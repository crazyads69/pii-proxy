// Benchmarks: bun run bench/bench.ts
// Corpus: real source files from node_modules + PII-laden JSON records, ~1 MB.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { resolveConfig } from "../src/config";
import { detect } from "../src/detect/detect";
import { LiteralMatcher } from "../src/matcher";
import { type RunningProxy, startProxy } from "../src/proxy/server";
import { Redactor } from "../src/redact/redactor";
import { restoreSse } from "../src/restore/sse";
import { Vault } from "../src/vault";

const KEY = new Uint8Array(32).fill(7);

function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    const s = statSync(p);
    if (s.isDirectory()) walk(p, out);
    else if (/\.(ts|js|md|json)$/.test(f) && s.size < 200_000) out.push(p);
  }
  return out;
}

function corpus(): { code: string; pii: string } {
  let code = "";
  for (const f of walk(join(import.meta.dir, "../node_modules"))) {
    code += readFileSync(f, "utf8");
    if (code.length > 700_000) break;
  }
  const sur = ["Nguyễn", "Trần", "Lê", "Phạm", "Hoàng"];
  let pii = "";
  for (let i = 0; i < 1500; i++) {
    pii += `{"id":${i},"fullName":"${sur[i % 5]} Văn An${i % 9}","email":"u${i}@gmail.com","phone":"09${String(12345678 + i).slice(0, 8)}","cccd":"0791980${String(10000 + i).slice(0, 5)}","note":"ok"}\n`;
  }
  return { code, pii };
}

function time<T>(fn: () => T, runs = 5): { ms: number; result: T } {
  fn(); // warm JIT
  const t0 = performance.now();
  let result!: T;
  for (let i = 0; i < runs; i++) result = fn();
  return { ms: (performance.now() - t0) / runs, result };
}

const rows: [string, string][] = [];
const row = (k: string, v: string) => {
  rows.push([k, v]);
  console.log(`${k.padEnd(48)} ${v}`);
};

const { code, pii } = corpus();
const text = code + pii;
const mb = text.length / 1e6;
const cfg = resolveConfig({ log: "quiet" });

// ---------------------------------------------------------------- detectors
{
  const all = time(() => detect(text, cfg.detectors));
  row(
    `detect: all detectors, ${mb.toFixed(2)}M chars`,
    `${all.ms.toFixed(1)} ms (${(mb / (all.ms / 1000)).toFixed(0)} MB/s), ${all.result.length} spans`,
  );
}

// ---------------------------------------------------------------- sticky matcher
{
  const values = Array.from({ length: 20_000 }, (_, i) => `acct-${(i * 7919).toString(36)}-${i}`);
  const regex = new RegExp(values.map((v) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
  const ac = new LiteralMatcher(values);
  const r = time(() => [...text.matchAll(regex)].length, 3);
  const a = time(() => ac.findAll(text).length, 3);
  row("sticky, 20k values: raw RegExp scan", `${r.ms.toFixed(1)} ms`);
  row("sticky, 20k values: LiteralMatcher scan", `${a.ms.toFixed(1)} ms`);
}

// ---------------------------------------------------------------- redactBody
{
  const records = pii.split("\n").filter(Boolean);
  const messages: unknown[] = [{ role: "user", content: "Debug the customer import." }];
  for (let i = 0; i < 60; i++) {
    messages.push({
      role: "assistant",
      content: [{ type: "tool_use", id: `t${i}`, name: "Bash", input: { command: `cat part${i}.json` } }],
    });
    messages.push({
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: `t${i}`,
          content: records.slice(i * 25, i * 25 + 25).join("\n") + code.slice(i * 9000, i * 9000 + 9000),
        },
      ],
    });
  }
  const body = { system: [{ type: "text", text: code.slice(0, 30_000) }], messages };
  const size = JSON.stringify(body).length / 1e6;
  const redactor = new Redactor(new Vault(KEY), { detectors: cfg.detectors, sticky: true, cacheEntries: 20_000 });
  const t0 = performance.now();
  await redactor.redactBody(structuredClone(body));
  const cold = performance.now() - t0;
  const warm: number[] = [];
  for (let i = 0; i < 10; i++) {
    const b = structuredClone(body) as { messages: unknown[] };
    b.messages.push({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "x", content: records[i] + code.slice(i * 5000, i * 5000 + 5000) }],
    });
    const t = performance.now();
    await redactor.redactBody(b);
    warm.push(performance.now() - t);
  }
  warm.sort((a, b) => a - b);
  row(`redactBody: ${size.toFixed(2)} MB history, first turn`, `${cold.toFixed(1)} ms`);
  row("redactBody: next turn (+1 new tool result), p50", `${warm[5].toFixed(2)} ms`);
}

// ---------------------------------------------------------------- SSE restore
{
  const vault = new Vault(KEY);
  const tok = vault.tokenFor("EMAIL", "bao@gmail.com");
  const ev = (d: unknown) => `event: content_block_delta\ndata: ${JSON.stringify(d)}\n\n`;
  let wire = 'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n';
  for (let i = 0; i < 50_000; i++)
    wire += ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: i % 40 ? "lorem ipsum " : ` ${tok} ` } });
  const bytes = new TextEncoder().encode(wire);
  const run = async () => {
    const src = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += 16_384) c.enqueue(bytes.slice(i, i + 16_384));
        c.close();
      },
    });
    return new Response(src.pipeThrough(restoreSse(vault, { text: true, toolInput: true }))).arrayBuffer();
  };
  await run();
  const t0 = performance.now();
  await run();
  const ms = performance.now() - t0;
  row(
    `SSE restore: 50k deltas (${(bytes.length / 1e6).toFixed(1)} MB)`,
    `${ms.toFixed(1)} ms (${(bytes.length / 1e6 / (ms / 1000)).toFixed(0)} MB/s)`,
  );
}

// ---------------------------------------------------------------- proxy overhead
{
  const upstream = Bun.serve({
    port: 0,
    fetch: async (req) => {
      await req.text();
      return Response.json({ content: [{ type: "text", text: "ok" }] });
    },
  });
  const proxy: RunningProxy = startProxy(
    resolveConfig({ port: 0, upstream: `http://127.0.0.1:${upstream.port}`, log: "quiet" }),
    new Vault(KEY),
  );
  const body = JSON.stringify({
    model: "m",
    messages: [{ role: "user", content: "Khách Nguyễn Văn An, sđt 0912345678, cần kiểm tra giao dịch." }],
  });
  const lat = async (url: string) => {
    const xs: number[] = [];
    for (let i = 0; i < 400; i++) {
      const t = performance.now();
      await (await fetch(url, { method: "POST", body })).arrayBuffer();
      xs.push(performance.now() - t);
    }
    xs.sort((a, b) => a - b);
    return { p50: xs[200], p99: xs[396] };
  };
  const direct = await lat(`http://127.0.0.1:${upstream.port}/v1/messages`);
  const via = await lat(`http://127.0.0.1:${proxy.server.port}/v1/messages`);
  row("small request, direct: p50 / p99", `${direct.p50.toFixed(2)} / ${direct.p99.toFixed(2)} ms`);
  row("small request, via proxy: p50 / p99", `${via.p50.toFixed(2)} / ${via.p99.toFixed(2)} ms`);
  await proxy.stop();
  upstream.stop(true);
}

if (process.env.BENCH_JSON) await Bun.write(process.env.BENCH_JSON, JSON.stringify(Object.fromEntries(rows), null, 2));
