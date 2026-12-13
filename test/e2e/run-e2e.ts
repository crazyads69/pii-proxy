// End-to-end with the real Claude Code CLI and the AOT-compiled proxy binary.
//
//   A  claude ─────────────────────────────▶ mock (DLP + model)   control: DLP must block
//   B  claude ─▶ pii-proxy ───────────────▶ mock                  Read -> Write -> answer
//   C  proxy restarted, `claude --continue`                       same tokens after restart, history re-redacted
//   D  claude ─▶ pii-proxy ─▶ headroom ───▶ mock                  (if `headroom` is installed)
//
// Checks on every request the mock receives: no secret, no Luhn-valid card.
// Checks across turns: the redacted conversation prefix is byte-stable
// (ignoring cache_control placement), which prompt caching depends on.
//
// Run: bun run build && bun run test/e2e/run-e2e.ts   (PII_PROXY_BIN to override)
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startMock } from "./mock-anthropic";

const CUSTOMER = {
  fullName: "Trần Thị Bảo Ngọc",
  email: "bao.ngoc.tran@gmail.com",
  phone: "0912 345 678",
  cccd: "079198012345",
  cardNumber: "4111 1111 1111 1111",
  accountNumber: "190366551234",
  address: "12 Lê Lợi, Phường Bến Thành",
  passport: "C1234567",
  gplx: "791200123456",
  githubToken: "ghp_Zq3Lm8Xk2Rt7Vn4Pw9Yb1Cd6Ef0Gh5Jk7Mn2Q",
  awsAccessKeyId: "AKIAZQ3LM8XK2RT7VN4P",
  databaseUrl: "postgres://app:Kx9!mP2vQ-Lz7@db.internal:5432/core",
};
/** What the DLP must never see; for the URL, only the password is secret. */
const SECRETS = [...Object.values(CUSTOMER).filter((v) => !v.startsWith("postgres://")), "Kx9!mP2vQ-Lz7"];
const PROMPT =
  "Khách hàng Trần Thị Bảo Ngọc (CCCD 079198012345) báo lỗi. Read customers.json, write the customer's fields to out.txt, then summarise.";

const MOCK_PORT = 19999;
const PROXY_PORT = 18788;
const HEADROOM_PORT = 18787;
const ROOT = join(import.meta.dir, "../..");
const BIN =
  process.env.PII_PROXY_BIN ??
  join(ROOT, "dist", process.platform === "linux" && process.arch === "x64" ? "pii-proxy-linux-x64" : "pii-proxy");

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "  PASS" : "  FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

function which(cmd: string): boolean {
  return spawnSync("which", [cmd]).status === 0;
}

async function waitHttp(url: string, tries = 120): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    if (
      await fetch(url)
        .then((r) => r.ok)
        .catch(() => false)
    )
      return true;
    await Bun.sleep(250);
  }
  return false;
}

async function startProxyBinary(upstream: string, keyFile: string, extraEnv: Record<string, string> = {}): Promise<ChildProcess> {
  const p = spawn(BIN, ["serve"], {
    env: {
      ...process.env,
      ...extraEnv,
      PII_PROXY_PORT: String(PROXY_PORT),
      PII_PROXY_UPSTREAM: upstream,
      PII_PROXY_KEY_FILE: keyFile,
      PII_PROXY_LOG: process.env.E2E_VERBOSE ? "info" : "quiet",
      NO_PROXY: "127.0.0.1,localhost",
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (!(await waitHttp(`http://127.0.0.1:${PROXY_PORT}/__pii-proxy/health`))) throw new Error("proxy binary did not start");
  return p;
}

async function stop(p: ChildProcess) {
  p.kill("SIGTERM");
  await new Promise((r) => p.once("exit", r));
}

async function claude(baseUrl: string, work: string, home: string, args: string[]) {
  const env = {
    ...process.env,
    HOME: home,
    ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_API_KEY: "sk-ant-api03-e2e-test-key",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
  };
  return await new Promise<{ code: number | null; result: string; stderr: string }>((resolve) => {
    const p = spawn(
      "claude",
      [
        ...args,
        "--output-format",
        "json",
        "--allowedTools",
        "Read,Write",
        "--permission-mode",
        "acceptEdits",
        "--model",
        "claude-opus-5-5",
        "--max-turns",
        "6",
      ],
      { cwd: work, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    const timer = setTimeout(() => p.kill("SIGKILL"), 120_000);
    p.on("close", (code) => {
      clearTimeout(timer);
      let result = "";
      try {
        result = JSON.parse(out.trim().split("\n").at(-1) ?? "{}").result ?? "";
      } catch {}
      resolve({ code, result, stderr: err });
    });
  });
}

function workspace() {
  const dir = mkdtempSync(join(tmpdir(), "pii-e2e-"));
  const home = join(dir, "home");
  const work = join(dir, "work");
  mkdirSync(home);
  mkdirSync(work);
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true }));
  writeFileSync(join(work, "customers.json"), JSON.stringify({ customers: [CUSTOMER] }, null, 2));
  return { dir, home, work };
}

/**
 * Claude Code itself re-shapes earlier messages between turns: it moves the
 * cache_control marker, and a message that carried it as `[{type:"text",
 * text}]` comes back as the plain string `text`. Both are the same prompt
 * content, so compare with the marker removed and single-text-block arrays
 * collapsed. Anything else that differs is the proxy's doing.
 */
function normalize(v: unknown): unknown {
  if (Array.isArray(v)) {
    const items = v.map(normalize);
    const only = items.length === 1 ? (items[0] as Record<string, unknown>) : undefined;
    if (only && only.type === "text" && Object.keys(only).length === 2 && typeof only.text === "string") return only.text;
    return items;
  }
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) if (k !== "cache_control") out[k] = normalize(x);
    return out;
  }
  return v;
}

function checkPrefixStable(bodies: { messages: unknown[] }[]) {
  let stable = true;
  for (let i = 1; i < bodies.length; i++) {
    const prev = bodies[i - 1].messages.map((m) => JSON.stringify(normalize(m)));
    const next = bodies[i].messages.map((m) => JSON.stringify(normalize(m)));
    const k = prev.findIndex((m, j) => next[j] !== m);
    if (k !== -1) {
      stable = false;
      if (process.env.E2E_DEBUG)
        console.log(`    turn ${i} message ${k} changed:\n    before ${prev[k].slice(0, 600)}\n    after  ${next[k]?.slice(0, 600)}`);
    }
  }
  check("redacted history is a byte-stable prefix across turns (prompt cache)", stable, `${bodies.length} main requests`);
}

function checkTask(
  ws: { work: string },
  r: { code: number | null; result: string; stderr: string },
  mock: ReturnType<typeof startMock>,
  turnsBefore: number,
) {
  check("claude exited 0", r.code === 0, r.code === 0 ? "" : r.stderr.slice(-400));
  check("no request blocked by DLP", mock.stats.blocked === 0, `${mock.stats.requests} requests`);
  check("Read -> Write -> answer completed", mock.stats.mainTurns - turnsBefore === 3, `${mock.stats.mainTurns - turnsBefore} main turns`);
  const out = existsSync(join(ws.work, "out.txt")) ? readFileSync(join(ws.work, "out.txt"), "utf8") : "";
  const missing = SECRETS.filter((s) => !out.includes(s));
  check("out.txt has every real value (tool input restored)", out !== "" && missing.length === 0, missing.join(", "));
  check("out.txt has no tokens", !/PII_[A-Z]+_[a-z]{8}/.test(out));
  check(
    "final answer has real values (stream restored)",
    r.result.includes(CUSTOMER.fullName) && r.result.includes(CUSTOMER.email),
    JSON.stringify(r.result).slice(0, 140),
  );
}

if (!which("claude")) throw new Error("claude CLI not found: npm i -g @anthropic-ai/claude-code");
if (!existsSync(BIN)) throw new Error(`proxy binary not found: ${BIN} (run ./scripts/build.sh all)`);
console.log(`claude ${spawnSync("claude", ["--version"], { encoding: "utf8" }).stdout.trim()} | proxy ${BIN}`);

const keyDir = mkdtempSync(join(tmpdir(), "pii-key-"));
const keyFile = join(keyDir, "hmac.key");

// ---------------------------------------------------------------- A
{
  console.log("\n=== A: control — Claude Code straight to the DLP");
  const ws = workspace();
  const mock = startMock({ port: MOCK_PORT, secrets: SECRETS, workdir: ws.work, logFile: join(ws.dir, "up.jsonl") });
  await claude(`http://127.0.0.1:${MOCK_PORT}`, ws.work, ws.home, ["-p", PROMPT]);
  check("DLP blocked the session", mock.stats.blocked > 0, `${mock.stats.blocked} blocked`);
  check("task did not complete", !existsSync(join(ws.work, "out.txt")));
  mock.server.stop(true);
  rmSync(ws.dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------- B + C
{
  const ws = workspace();
  const mock = startMock({ port: MOCK_PORT, secrets: SECRETS, workdir: ws.work, logFile: join(ws.dir, "up.jsonl") });
  let proxy = await startProxyBinary(`http://127.0.0.1:${MOCK_PORT}`, keyFile);

  console.log("\n=== B: Claude Code -> pii-proxy (AOT binary) -> DLP");
  const rB = await claude(`http://127.0.0.1:${PROXY_PORT}`, ws.work, ws.home, ["-p", PROMPT]);
  checkTask(ws, rB, mock, 0);
  checkPrefixStable(mock.stats.mainBodies);
  const tokensB = new Set(mock.stats.fileTokens);
  check("model saw tokens for all file fields", tokensB.size >= SECRETS.length, `${tokensB.size} tokens`);

  console.log("\n=== C: proxy restarted, `claude --continue` re-sends the history");
  await stop(proxy);
  proxy = await startProxyBinary(`http://127.0.0.1:${MOCK_PORT}`, keyFile);
  const before = mock.stats.mainBodies.length;
  const lastB = mock.stats.mainBodies[before - 1];
  rmSync(join(ws.work, "out.txt"));
  const rC = await claude(`http://127.0.0.1:${PROXY_PORT}`, ws.work, ws.home, ["-p", "--continue", "Nhắc lại tên khách hàng."]);
  check("claude exited 0", rC.code === 0, rC.stderr.slice(-300));
  check("no request blocked by DLP", mock.stats.blocked === 0);
  const firstC = mock.stats.mainBodies[before];
  const prevMsgs = lastB.messages.map((m) => JSON.stringify(normalize(m)));
  const nextMsgs = (firstC?.messages ?? []).map((m) => JSON.stringify(normalize(m)));
  const diff = prevMsgs.findIndex((m, i) => nextMsgs[i] !== m);
  if (diff !== -1 && process.env.E2E_DEBUG)
    console.log(`    message ${diff}:\n    before ${prevMsgs[diff].slice(0, 400)}\n    after  ${nextMsgs[diff]?.slice(0, 400)}`);
  check(
    "after restart, the old turns are redacted to identical bytes",
    prevMsgs.length > 0 && diff === -1,
    `${prevMsgs.length} earlier messages`,
  );
  check("answer restored after restart", rC.result.includes(CUSTOMER.fullName), JSON.stringify(rC.result).slice(0, 120));

  await stop(proxy);
  mock.server.stop(true);
  rmSync(ws.dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------- E
// Claude Code reads a screenshot with PII; the DLP OCRs images (as Cloudflare DLP can).
if (which("tesseract") && !process.env.SKIP_MEDIA) {
  const SIDECAR_PORT = 18_796;
  const sidecar = spawn("python3", [join(ROOT, "sidecar/server.py")], {
    env: { ...process.env, SIDECAR_PORT: String(SIDECAR_PORT) },
    stdio: "ignore",
  });
  if (!(await waitHttp(`http://127.0.0.1:${SIDECAR_PORT}/health`))) console.log("\n  SKIP  sidecar did not start");
  else {
    for (const media of (process.env.E2E_MEDIA_ONLY ? ["redact"] : ["warn", "redact"]) as ("warn" | "redact")[]) {
      console.log(`\n=== E (media=${media}): Claude Code Read(screenshot.png) -> pii-proxy -> DLP with OCR`);
      const ws = workspace();
      const fx = JSON.parse(spawnSync("python3", [join(import.meta.dir, "media/make_fixtures.py"), ws.work], { encoding: "utf8" }).stdout);
      const image = { file: join(ws.work, "form.png"), ocrSecrets: [fx.name, fx.cccd, fx.phone, fx.email, fx.card] };
      const mock = startMock({ port: MOCK_PORT, secrets: [], workdir: ws.work, logFile: join(ws.dir, "up.jsonl"), image });
      const proxy = await startProxyBinary(`http://127.0.0.1:${MOCK_PORT}`, keyFile, {
        PII_PROXY_MEDIA: media,
        PII_PROXY_OCR_URL: `http://127.0.0.1:${SIDECAR_PORT}`,
      });
      const r = await claude(`http://127.0.0.1:${PROXY_PORT}`, ws.work, ws.home, ["-p", "Xem screenshot form.png và cho biết của ai."]);
      if (media === "warn") {
        check("control: DLP's OCR sees the PII in the screenshot and blocks", mock.stats.blocked > 0, `${mock.stats.blocked} blocked`);
      } else {
        check("claude exited 0", r.code === 0, r.code === 0 ? "" : r.stderr.slice(-300));
        check("no request blocked by the OCR-ing DLP", mock.stats.blocked === 0, `${mock.stats.requests} requests`);
        check(
          "model got the tokens for the screenshot (painted + proxy note)",
          mock.stats.fileTokens.length >= 5,
          mock.stats.fileTokens.join(" "),
        );
        console.log(
          `  info  tokens Tesseract can read off the painted image itself: ${mock.stats.paintedReadable.length}/${mock.stats.fileTokens.length}`,
        );
        check(
          "answer restored to the real name and phone from the image",
          r.result.includes(fx.name) && r.result.includes(fx.phone),
          JSON.stringify(r.result).slice(0, 120),
        );
      }
      await stop(proxy);
      mock.server.stop(true);
      rmSync(ws.dir, { recursive: true, force: true });
    }
  }
  sidecar.kill("SIGTERM");
}

// ---------------------------------------------------------------- D
if (which("headroom") && !process.env.SKIP_HEADROOM) {
  console.log("\n=== D: Claude Code -> pii-proxy -> headroom -> DLP");
  const ws = workspace();
  const mock = startMock({ port: MOCK_PORT, secrets: SECRETS, workdir: ws.work, logFile: join(ws.dir, "up.jsonl") });
  const hr = spawn(
    "headroom",
    [
      "proxy",
      "--host",
      "127.0.0.1",
      "--port",
      String(HEADROOM_PORT),
      "--anthropic-api-url",
      `http://127.0.0.1:${MOCK_PORT}`,
      "--mode",
      "cache",
    ],
    {
      env: {
        ...process.env,
        HEADROOM_TELEMETRY: "off",
        HEADROOM_BEACON: "off",
        DO_NOT_TRACK: "1",
        HEADROOM_OFFLINE: "1",
        NO_PROXY: "127.0.0.1,localhost",
      },
      stdio: "ignore",
    },
  );
  if (await waitHttp(`http://127.0.0.1:${HEADROOM_PORT}/health`)) {
    const proxy = await startProxyBinary(`http://127.0.0.1:${HEADROOM_PORT}`, keyFile);
    const r = await claude(`http://127.0.0.1:${PROXY_PORT}`, ws.work, ws.home, ["-p", PROMPT]);
    checkTask(ws, r, mock, 0);
    await stop(proxy);
  } else {
    console.log("  SKIP  headroom did not start");
  }
  hr.kill("SIGTERM");
  mock.server.stop(true);
  rmSync(ws.dir, { recursive: true, force: true });
}

rmSync(keyDir, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) FAILED` : "\nALL E2E CHECKS PASSED");
process.exit(failures ? 1 : 0);
