// `pii-proxy sidecar setup` (real venv + pip from PyPI) and the supervisor:
// serve starts the sidecar itself, images are redacted, a killed sidecar comes back.
// Run: bun run test/e2e/sidecar-e2e.ts   (needs python3 >= 3.10 + tesseract with vie; dist binary built)
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetName } from "../../src/cli/upgrade";

const ROOT = join(import.meta.dir, "../..");
const work = mkdtempSync(join(tmpdir(), "pii-sidecar-"));
const HOME = join(work, "home");
const bin = join(HOME, ".local/bin/pii-proxy");
mkdirSync(join(HOME, ".local/bin"), { recursive: true });
copyFileSync(join(ROOT, "dist", assetName()), bin);
spawnSync("chmod", ["755", bin]);

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};
const upstreamBodies: string[] = [];
const upstream = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    upstreamBodies.push(await req.text());
    return Response.json({
      id: "m",
      type: "message",
      role: "assistant",
      model: "m",
      content: [{ type: "text", text: "ok" }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  },
});
const env = {
  ...process.env,
  HOME,
  NO_COLOR: "1",
  PII_PROXY_PORT: "18866",
  PII_PROXY_UPSTREAM: `http://127.0.0.1:${upstream.port}`,
  NO_PROXY: "127.0.0.1,localhost",
};
delete (env as Record<string, string | undefined>).PII_PROXY_HOME;
async function run(args: string[]) {
  const p = Bun.spawn([bin, ...args], { env, stdout: "pipe", stderr: "pipe" });
  const [o, e] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  await p.exited;
  return { status: p.exitCode, out: `${o}${e}` };
}

console.log("=== pii-proxy setup (sidecar auto-detected)");
const t0 = performance.now();
let r = await run(["setup", "--no-service", "--no-claude", "--sidecar"]);
check(
  "setup with sidecar",
  r.status === 0 && existsSync(join(HOME, ".pii-proxy/venv")),
  `${((performance.now() - t0) / 1000).toFixed(0)} s; ${r.out.trim().split("\n").slice(-4).join(" | ")}`,
);
const cfg = JSON.parse(readFileSync(join(HOME, ".pii-proxy/config.json"), "utf8"));
check("config enables media=redact and NER", cfg.media === "redact" && cfg.ner?.enabled === true);
const t1 = performance.now();
r = await run(["sidecar", "setup"]);
check(
  "re-running sidecar setup skips pip",
  r.status === 0 && /already up to date/.test(r.out),
  `${((performance.now() - t1) / 1000).toFixed(1)} s`,
);

console.log("\n=== serve supervises the sidecar");
const server = Bun.spawn([bin, "serve"], { env, stdout: "pipe", stderr: "pipe" });
let health: Record<string, any> = {};
for (let i = 0; i < 120; i++) {
  health = (await fetch("http://127.0.0.1:18866/__pii-proxy/health")
    .then((x) => x.json())
    .catch(() => ({}))) as Record<string, any>;
  if (health.sidecar?.ok) break;
  await Bun.sleep(250);
}
check(
  "sidecar started by the proxy and healthy",
  health.sidecar?.ok === true && health.sidecar?.managed === true,
  JSON.stringify(health.sidecar),
);

const fx = join(work, "fx");
mkdirSync(fx);
const RAW = JSON.parse(spawnSync("python3", [join(ROOT, "test/e2e/media/make_fixtures.py"), fx], { encoding: "utf8" }).stdout);
const body = JSON.stringify({
  model: "m",
  max_tokens: 10,
  messages: [
    {
      role: "user",
      content: [
        { type: "image", source: { type: "base64", media_type: "image/png", data: readFileSync(join(fx, "form.png")).toString("base64") } },
        { type: "text", text: "?" },
      ],
    },
  ],
});
let res = await fetch("http://127.0.0.1:18866/v1/messages", { method: "POST", body });
const sent = upstreamBodies.at(-1) ?? "";
const read = spawnSync("python3", [join(ROOT, "test/e2e/media/read_back.py")], { input: sent, encoding: "utf8", maxBuffer: 1 << 26 });
const text = read.stdout.normalize("NFC");
check(
  "image redacted through the installed binary + managed sidecar",
  res.status === 200 &&
    !text.includes(RAW.name) &&
    !text.replace(/\D/g, "").includes(RAW.cccd) &&
    /Values hidden in the image above/.test(sent),
);

const pid = Number(
  spawnSync("pgrep", ["-f", join(HOME, ".pii-proxy/sidecar/server.py")], { encoding: "utf8" })
    .stdout.trim()
    .split("\n")[0],
);
process.kill(pid, "SIGKILL");
let back = false;
for (let i = 0; i < 80 && !back; i++) {
  await Bun.sleep(250);
  const h = (await fetch("http://127.0.0.1:18866/__pii-proxy/health")
    .then((x) => x.json())
    .catch(() => ({}))) as Record<string, any>;
  back = h.sidecar?.ok === true && h.sidecar?.restarts >= 1;
}
check("a killed sidecar is restarted", back);
res = await fetch("http://127.0.0.1:18866/v1/messages", { method: "POST", body: body.replace(/"\?"/, '"again"') });
check("requests work after the restart", res.status === 200);

server.kill("SIGTERM");
await server.exited;
await Bun.sleep(500);
const left = spawnSync("pgrep", ["-f", join(HOME, ".pii-proxy/sidecar/server.py")], { encoding: "utf8" }).stdout.trim();
check("stopping the proxy stops the sidecar", !left, left);

upstream.stop(true);
rmSync(work, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) FAILED` : "\nALL SIDECAR CHECKS PASSED");
process.exit(failures ? 1 : 0);
