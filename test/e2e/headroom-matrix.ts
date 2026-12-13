// Claude Code-shaped traffic through  pii-proxy -> headroom -> mock upstream,
// for several headroom modes. Verifies, per mode:
//   1. no raw PII / secret reaches the upstream (exact values + a detector re-scan)
//   2. every PII_* token that survives headroom's compression is complete and
//      known to the vault (no truncated / mangled tokens)
//   3. multi-turn: earlier upstream messages stay byte-identical (cache mode)
//   4. the streamed response is restored to real values by pii-proxy
//   5. headroom's own on-disk state (its HOME) holds no raw value
//   6. token mode: when the model calls headroom_retrieve on a <<ccr:...>> marker,
//      the content headroom serves back is the redacted form and the client never
//      sees the retrieve call
// Run: TIKTOKEN_CACHE_DIR=/tmp/tiktoken-cache bun run test/e2e/headroom-matrix.ts
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveConfig } from "../../src/config";
import { detect } from "../../src/detect/detect";
import { startProxy } from "../../src/proxy/server";
import { Vault } from "../../src/vault";

const MOCK = 19_988;
const HR = 18_776;
const PX = 18_779;

// ------------------------------------------------------------------ fixture
let seed = 42;
const rnd = () => {
  seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const pick = <T>(a: readonly T[]) => a[Math.floor(rnd() * a.length)] as T;
const alnum = (n: number) =>
  Array.from({ length: n }, () => pick("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789".split(""))).join("");
const digits = (n: number) => Array.from({ length: n }, () => Math.floor(rnd() * 10)).join("");
function luhnCard(prefix: string) {
  const body = prefix + digits(15 - prefix.length);
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    let d = Number(body[body.length - 1 - i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return body + ((10 - (sum % 10)) % 10);
}

const SUR = ["Nguyễn", "Trần", "Lê", "Phạm", "Hoàng", "Huỳnh", "Võ", "Đặng"];
const MID = ["Văn", "Thị", "Minh", "Ngọc", "Đức", "Thanh"];
const GIVEN = ["An", "Bình", "Châu", "Dũng", "Hà", "Khoa", "Linh", "Nam", "Phúc", "Quân", "Tâm", "Vy"];
const RAW = new Set<string>();
const keep = (v: string) => {
  RAW.add(v);
  return v;
};

const records = Array.from({ length: 240 }, (_, i) => ({
  id: i + 1,
  fullName: keep(`${pick(SUR)} ${pick(MID)} ${pick(GIVEN)} ${pick(GIVEN)}`),
  email: keep(`kh${i}.${alnum(4).toLowerCase()}@gmail.com`),
  phone: keep(`09${digits(8)}`),
  cccd: keep(`079${pick(["0", "1", "2", "3"])}${digits(2)}${digits(6)}`),
  card: keep(luhnCard("411111")),
  status: i % 13 === 0 ? "FAILED" : "ACTIVE",
  errorCode: i % 13 === 0 ? "EKYC_FACE_MISMATCH" : null,
  balance: 10_000 * i,
  createdAt: "2026-12-01T00:00:00Z",
}));
const ENV = {
  STRIPE_SECRET_KEY: keep(`sk_live_${alnum(32)}`),
  GITHUB_TOKEN: keep(`ghp_${alnum(36)}`),
  DB_PASSWORD: keep(`Pw-${alnum(10)}!`),
  INTERNAL_API_TOKEN: keep(alnum(40)),
};
const envFile = `${Object.entries(ENV)
  .map(([k, v]) => `${k}=${v}`)
  .join("\n")}\nNODE_ENV=staging\nPORT=3000\n`;
const logLines = records
  .filter((_, i) => i % 3 === 0)
  .map(
    (r, i) =>
      `2026-12-12T09:${String(i % 60).padStart(2, "0")}:11Z ${r.status === "FAILED" ? "ERROR" : "INFO "} ekyc.verify user=${r.email} phone=${r.phone} result=${r.status}${
        r.status === "FAILED" ? `\n    at verifyFace (src/ekyc/face.ts:88:13)\n    at async handler (src/routes/ekyc.ts:41:5)` : ""
      }`,
  )
  .join("\n");

const tools = ["Bash", "Read", "Write"].map((name) => ({
  name,
  description: `${name} tool`,
  input_schema: { type: "object", properties: { command: { type: "string" }, file_path: { type: "string" } } },
}));
const system = [
  { type: "text", text: "x-anthropic-billing-header: cc_version=2.1.346; cc_entrypoint=cli;" },
  { type: "text", text: "You are Claude Code, Anthropic's official CLI for Claude." },
];
const turn1: unknown[] = [
  { role: "user", content: [{ type: "text", text: "Vì sao một số khách eKYC bị FAILED? Kiểm tra API, log và .env giúp mình." }] },
  {
    role: "assistant",
    content: [
      { type: "tool_use", id: "toolu_01", name: "Bash", input: { command: "curl -s localhost:3000/api/customers" } },
      { type: "tool_use", id: "toolu_02", name: "Read", input: { file_path: "/srv/app/logs/ekyc.log" } },
      { type: "tool_use", id: "toolu_03", name: "Read", input: { file_path: "/srv/app/.env" } },
    ],
  },
  {
    role: "user",
    content: [
      { type: "tool_result", tool_use_id: "toolu_01", content: JSON.stringify({ data: records, total: records.length }, null, 2) },
      { type: "tool_result", tool_use_id: "toolu_02", content: logLines },
      { type: "tool_result", tool_use_id: "toolu_03", content: envFile },
    ],
  },
];
const turn2 = [
  ...turn1,
  { role: "assistant", content: [{ type: "text", text: "Các bản ghi FAILED đều có EKYC_FACE_MISMATCH." }] },
  { role: "user", content: [{ type: "text", text: `Liệt kê tên và email của khách FAILED đầu tiên, rồi kiểm tra key Stripe.` }] },
];
const turn3 = [
  ...turn2,
  { role: "assistant", content: [{ type: "text", text: "Đã liệt kê." }] },
  { role: "user", content: [{ type: "text", text: "Cảm ơn, tóm tắt lại." }] },
];

// ------------------------------------------------------------------ mock upstream
const upstream: string[] = [];
const retrievals: string[] = [];
const TOKEN_FULL = /PII_[A-Z]{1,16}_[a-z]{8}(?![a-z])/g;
const ev = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const start = ev("message_start", {
  type: "message_start",
  message: {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "m",
    content: [],
    stop_reason: null,
    usage: { input_tokens: 1, output_tokens: 0 },
  },
});
const end = (stop: string) =>
  ev("message_delta", { type: "message_delta", delta: { stop_reason: stop }, usage: { output_tokens: 9 } }) +
  ev("message_stop", { type: "message_stop" });
const mock = Bun.serve({
  port: MOCK,
  hostname: "127.0.0.1",
  async fetch(req) {
    const text = await req.text();
    if (!new URL(req.url).pathname.startsWith("/v1/messages")) return new Response("{}", { status: 404 });
    upstream.push(text);
    const body = JSON.parse(text) as { stream?: boolean; messages: { content: unknown }[] };
    const last = JSON.stringify(body.messages.at(-1));
    const marker = text.match(/<<ccr:([0-9a-f]+)/)?.[1];
    if (last.includes("toolu_ccr")) retrievals.push(last);
    // The model asks headroom for the compressed-away content once per marker.
    else if (marker && !retrievals.length) {
      const block = { type: "tool_use", id: "toolu_ccr1", name: "headroom_retrieve", input: { hash: marker } };
      if (body.stream === false)
        return Response.json({
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "m",
          content: [block],
          stop_reason: "tool_use",
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        });
      return new Response(
        start +
          ev("content_block_start", { type: "content_block_start", index: 0, content_block: { ...block, input: {} } }) +
          ev("content_block_delta", {
            type: "content_block_delta",
            index: 0,
            delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
          }) +
          ev("content_block_stop", { type: "content_block_stop", index: 0 }) +
          end("tool_use"),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    // Echo a few tokens back, split at awkward offsets, like a real stream.
    const echo = [...new Set(text.match(TOKEN_FULL) ?? [])].slice(0, 6).join(" | ");
    const answer = `Khách đầu tiên: ${echo}. Xong.`;
    const parts: string[] = [];
    for (let i = 0; i < answer.length; i += 7) parts.push(answer.slice(i, i + 7));
    if (body.stream === false)
      return Response.json({
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: "m",
        content: [{ type: "text", text: answer }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    const sse =
      start +
      ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) +
      parts
        .map((p) => ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: p } }))
        .join("") +
      ev("content_block_stop", { type: "content_block_stop", index: 0 }) +
      end("end_turn");
    return new Response(sse, { headers: { "content-type": "text/event-stream" } });
  },
});

// ------------------------------------------------------------------ helpers
const keyDir = mkdtempSync(join(tmpdir(), "hrm-key-"));
const vault = new Vault(Vault.loadOrCreateKey(join(keyDir, "k")));

async function send(messages: unknown[]) {
  const res = await fetch(`http://127.0.0.1:${PX}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": "k", "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 1024, stream: true, system, tools, messages }),
  });
  const sse = await res.text();
  let out = "";
  for (const line of sse.split("\n")) {
    if (!line.startsWith("data: ")) continue;
    const d = JSON.parse(line.slice(6));
    if (d.type === "content_block_delta") out += d.delta.text;
  }
  return { status: res.status, out, raw: sse };
}

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...filesUnder(p));
    else if (st.isFile() && st.size < 200_000_000) out.push(p);
  }
  return out;
}

async function waitHealth() {
  for (let i = 0; i < 240; i++) {
    if (
      await fetch(`http://127.0.0.1:${HR}/health`)
        .then((r) => r.ok)
        .catch(() => false)
    )
      return true;
    await Bun.sleep(500);
  }
  return false;
}

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

const scanOpts = resolveConfig({ keyFile: join(keyDir, "k") }).detectors;

// ------------------------------------------------------------------ baseline (no headroom)
const proxyCfg = (up: string) => resolveConfig({ port: PX, upstream: up, keyFile: join(keyDir, "k"), log: "quiet", guard: "off" });
{
  const p = startProxy(proxyCfg(`http://127.0.0.1:${MOCK}`), vault);
  await send(turn1);
  await p.stop();
}
const baseline = upstream.splice(0).at(-1) ?? "";
const baselineTokens = new Set(baseline.match(TOKEN_FULL) ?? []);
console.log(`fixture: ${RAW.size} raw values; baseline upstream ${baseline.length} bytes, ${baselineTokens.size} distinct tokens`);

// ------------------------------------------------------------------ matrix
const MODES: { name: string; flags: string[] }[] = (process.env.HRM_ONLY_CACHE ? [{ name: "c", flags: ["--mode", "cache"] }] : null) ?? [
  { name: "cache (default)", flags: ["--mode", "cache"] },
  { name: "token", flags: ["--mode", "token"] },
  { name: "token, target-ratio 0.4", flags: ["--mode", "token", "--target-ratio", "0.4"] },
];

for (const mode of MODES) {
  console.log(`\n=== headroom ${mode.flags.join(" ")}`);
  const home = mkdtempSync(join(tmpdir(), "hrm-home-"));
  const hr = spawn(
    "headroom",
    ["proxy", "--host", "127.0.0.1", "--port", String(HR), "--anthropic-api-url", `http://127.0.0.1:${MOCK}`, ...mode.flags],
    {
      cwd: home,
      env: {
        ...process.env,
        HOME: home,
        XDG_DATA_HOME: join(home, ".local/share"),
        XDG_CACHE_HOME: join(home, ".cache"),
        HEADROOM_TELEMETRY: "off",
        HEADROOM_BEACON: "off",
        DO_NOT_TRACK: "1",
        HEADROOM_OFFLINE: "1",
        NO_PROXY: "127.0.0.1,localhost",
      },
      stdio: "ignore",
    },
  );
  if (!(await waitHealth())) {
    check("headroom started", false);
    hr.kill("SIGKILL");
    continue;
  }
  const p = startProxy(proxyCfg(`http://127.0.0.1:${HR}`), vault);
  const t0 = performance.now();
  const r1 = await send(turn1);
  const r2 = await send(turn2);
  const r3 = await send(turn3);
  const ms = (performance.now() - t0) / 3;
  await p.stop();
  hr.kill("SIGTERM");
  await Bun.sleep(1500);

  const bodies = upstream.splice(0);
  check(
    "all requests succeeded",
    [r1, r2, r3].every((r) => r.status === 200),
    `${bodies.length} upstream requests, ~${ms.toFixed(0)} ms/turn`,
  );

  // 1. raw values
  const all = bodies.join("\n");
  const leaked = [...RAW].filter((v) => all.includes(v));
  check("no raw PII/secret reached upstream", leaked.length === 0, leaked.slice(0, 3).join(", "));
  const rescans = bodies.flatMap((b) =>
    detect(b, { ...scanOpts, name: false, keys: false, labels: false, context: false })
      .filter((s) => !s.protect)
      .map((s) => `${s.type}:${s.value.slice(0, 24)}`),
  );
  check("detector re-scan of upstream finds nothing", rescans.length === 0, [...new Set(rescans)].slice(0, 5).join(", "));

  // 2. token integrity
  const last = bodies.at(-1) ?? "";
  const full = last.match(TOKEN_FULL) ?? [];
  const unknown = full.filter((t) => vault.valueOf(t) === undefined);
  const fragments = (last.match(/PII_[A-Za-z_]*/g) ?? []).filter((t) => !/^PII_[A-Z]{1,16}_[a-z]{8}$/.test(t));
  check(
    "every surviving token is complete and known",
    unknown.length === 0 && fragments.length === 0,
    `${unknown.length} unknown, ${fragments.length} fragments`,
  );
  const kept = new Set(full);
  console.log(
    `  info  size ${last.length} B vs ${baseline.length} B without headroom (${(100 - (100 * last.length) / baseline.length).toFixed(1)}% smaller); distinct tokens kept ${kept.size}/${baselineTokens.size}; first FAILED customer still visible: ${last.includes(vault.tokenFor("NAME", records[0]!.fullName, false))}`,
  );

  // 3. prefix stability: upstream turn1 messages == same messages in turn3
  // cache_control breakpoints move to the newest message every turn (Claude Code
  // does the same); they are not part of the cached content, so compare without them.
  const m = bodies.map((b) => (JSON.parse(b, (k, v) => (k === "cache_control" ? undefined : v)) as { messages: unknown[] }).messages);
  const first = m[0] ?? [];
  if (process.env.HRM_DEBUG) {
    for (let t = 0; t < m.length; t++)
      console.log(`  dbg turn${t + 1}: ${m[t]!.map((x, i) => `#${i}:${JSON.stringify(x).length}`).join(" ")}`);
    for (let i = 0; i < first.length; i++)
      for (let t = 1; t < m.length; t++)
        if (JSON.stringify(first[i]) !== JSON.stringify(m[t]?.[i])) {
          const a = JSON.stringify(first[i]);
          const b = JSON.stringify(m[t]?.[i]);
          let k = 0;
          while (a[k] === b[k]) k++;
          console.log(
            `  dbg msg#${i} turn1 vs turn${t + 1} differ at ${k}:\n    A=${a.slice(Math.max(0, k - 80), k + 160)}\n    B=${b.slice(Math.max(0, k - 80), k + 160)}`,
          );
        }
  }
  const stable = first.every((msg, i) => JSON.stringify(msg) === JSON.stringify(m[2]?.[i]));
  const label = mode.flags.includes("cache")
    ? "earlier messages byte-identical across turns (cache_control ignored)"
    : "earlier messages byte-identical across turns (not promised in token mode)";
  if (mode.flags.includes("cache")) check(label, stable);
  else console.log(`  info  ${label}: ${stable}`);

  if (process.env.HRM_DUMP) Bun.write(`/tmp/hrm-${mode.flags.join("_")}.json`, last);

  // 4. restore
  const restoredOk = [r1, r2, r3].every((r) => !/PII_[A-Z]/.test(r.out) && [...RAW].some((v) => r.out.includes(v)));
  check("streamed answers restored to real values", restoredOk, JSON.stringify(r2.out.slice(0, 90)));

  // 6. CCR retrieval
  const marked = bodies.some((b) => b.includes("<<ccr:"));
  if (marked) {
    const got = retrievals.splice(0).join("\n");
    check("CCR: headroom served headroom_retrieve itself", got.length > 1_000, `${got.length} B retrieved`);
    check("CCR: retrieved content is the redacted form", TOKEN_FULL.test(got) && ![...RAW].some((v) => got.includes(v)));
    check("CCR: client never sees the retrieve call", ![r1, r2, r3].some((r) => r.raw.includes("headroom_retrieve")));
  } else {
    retrievals.length = 0;
    console.log("  info  no CCR marker in this mode");
  }

  // 5. headroom disk state
  const files = filesUnder(home);
  const diskHits = files.filter((f) => {
    const s = readFileSync(f).toString("latin1") + readFileSync(f).toString("utf8");
    return [...RAW].some((v) => s.includes(v));
  });
  check(
    "headroom's files hold no raw value",
    diskHits.length === 0,
    `${files.length} files scanned${diskHits.length ? `; hits: ${diskHits.join(", ")}` : ""}`,
  );
  rmSync(home, { recursive: true, force: true });
}

mock.stop(true);
rmSync(keyDir, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) FAILED` : "\nALL HEADROOM CHECKS PASSED");
process.exit(failures ? 1 : 0);
