// Measures what reaches the upstream for a large JSON tool_result (typical
// e2e API fixture), with and without headroom behind pii-proxy.
// Run: bun run test/e2e/measure-headroom.ts [headroom flags...]
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveConfig } from "../../src/config";
import { startProxy } from "../../src/proxy/server";

const MOCK = 19998,
  HR = 18786,
  PX = 18789;
const extraFlags = process.argv.slice(2);

let lastBody = "";
const mock = Bun.serve({
  port: MOCK,
  hostname: "127.0.0.1",
  async fetch(req) {
    lastBody = await req.text();
    return Response.json({
      id: "m",
      type: "message",
      role: "assistant",
      model: "x",
      content: [{ type: "text", text: "ok" }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  },
});

const surnames = ["Nguyễn", "Trần", "Lê", "Phạm", "Hoàng"];
const records = Array.from({ length: 300 }, (_, i) => ({
  id: i + 1,
  fullName: `${surnames[i % 5]} Văn ${String.fromCharCode(65 + (i % 26))}${i}`,
  email: `user${i}@gmail.com`,
  phone: `09${String(10000000 + i * 7919).slice(0, 8)}`,
  status: i % 17 === 0 ? "FAILED" : "ACTIVE",
  balance: 1000 * i,
  createdAt: "2026-12-01T00:00:00Z",
  branch: "HCM-01",
}));
const toolResult = JSON.stringify({ data: records, total: 300 }, null, 2);
const body = {
  model: "claude-opus-5-5",
  max_tokens: 1024,
  stream: false,
  system: [{ type: "text", text: "You are Claude Code." }],
  tools: [{ name: "Bash", description: "run", input_schema: { type: "object", properties: { command: { type: "string" } } } }],
  messages: [
    { role: "user", content: [{ type: "text", text: "Why did some customers fail? Check the API." }] },
    {
      role: "assistant",
      content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "curl -s localhost:3000/api/customers" } }],
    },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: toolResult }] },
  ],
};

async function send(port: number) {
  await fetch(`http://127.0.0.1:${port}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": "k", "anthropic-version": "2023-06-01" },
    body: JSON.stringify(body),
  });
  return lastBody;
}

const keyFile = join(mkdtempSync(join(tmpdir(), "k-")), "k");
const est = (s: string) => Math.round(s.length / 3.5); // rough token estimate for comparison only

const p1 = startProxy(resolveConfig({ port: PX, upstream: `http://127.0.0.1:${MOCK}`, keyFile, log: "quiet", guard: "off" }));
const direct = await send(PX);
await p1.stop();

const hr = spawn(
  "headroom",
  ["proxy", "--port", String(HR), "--host", "127.0.0.1", "--anthropic-api-url", `http://127.0.0.1:${MOCK}`, ...extraFlags],
  {
    env: { ...process.env, HEADROOM_TELEMETRY: "off", HEADROOM_BEACON: "off", DO_NOT_TRACK: "1", HEADROOM_OFFLINE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let hrLog = "";
hr.stdout!.on("data", (d) => (hrLog += d));
hr.stderr!.on("data", (d) => (hrLog += d));
for (let i = 0; i < 120; i++) {
  await Bun.sleep(500);
  if (
    await fetch(`http://127.0.0.1:${HR}/health`)
      .then((r) => r.ok)
      .catch(() => false)
  )
    break;
}
const p2 = startProxy(resolveConfig({ port: PX, upstream: `http://127.0.0.1:${HR}`, keyFile, log: "quiet", guard: "off" }));
const viaHr = await send(PX);
await p2.stop();
hr.kill("SIGTERM");
mock.stop(true);

const leaks = ["user0@gmail.com", "Nguyễn Văn A0"].filter((s) => viaHr.includes(s) || direct.includes(s));
console.log(`headroom flags: ${extraFlags.join(" ") || "(defaults)"}`);
console.log(`pii-proxy only      : ${direct.length} bytes (~${est(direct)} tok)`);
console.log(
  `pii-proxy + headroom: ${viaHr.length} bytes (~${est(viaHr)} tok)  -> ${(100 - (100 * viaHr.length) / direct.length).toFixed(1)}% smaller`,
);
console.log(
  `tokens intact after compression: ${/PII_NAME_[a-z]{8}/.test(viaHr)} ; raw PII upstream: ${leaks.length ? leaks.join(",") : "none"}`,
);
console.log(
  `FAILED rows still visible to the model: ${(viaHr.match(/FAILED/g) ?? []).length} of ${records.filter((r) => r.status === "FAILED").length}`,
);
if (process.env.HR_LOG) console.log(hrLog.slice(-4000));
process.exit(0);
