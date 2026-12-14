// Install / setup / doctor / claude / upgrade / rollback / uninstall, end to end,
// against a fake GitHub Releases API, in a throwaway $HOME.
// Run: bun run test/e2e/install-e2e.ts   (builds two versions of the linux-x64 binary)
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetName } from "../../src/cli/upgrade";

const ROOT = join(import.meta.dir, "../..");
const ASSET = assetName();
const work = mkdtempSync(join(tmpdir(), "pii-install-"));
const HOME = join(work, "home");
mkdirSync(HOME);

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

// ---- two releases: the current version and current + 1 patch
const pkgPath = join(ROOT, "package.json");
const pkgText = readFileSync(pkgPath, "utf8");
const v1 = JSON.parse(pkgText).version as string;
const [maj, min, pat] = v1.split(".").map(Number) as [number, number, number];
const v2 = `${maj}.${min}.${pat + 1}`;
const releases: Record<string, string> = {};
for (const v of [v1, v2]) {
  const dir = join(work, "rel", v);
  mkdirSync(dir, { recursive: true });
  writeFileSync(pkgPath, pkgText.replace(`"version": "${v1}"`, `"version": "${v}"`));
  try {
    const b = spawnSync("bun", ["build", "src/cli.ts", "--compile", "--minify", "--bytecode", "--outfile", join(dir, ASSET)], {
      cwd: ROOT,
      encoding: "utf8",
    });
    if (b.status !== 0) throw new Error(b.stderr);
  } finally {
    writeFileSync(pkgPath, pkgText);
  }
  const sum = new Bun.CryptoHasher("sha256").update(readFileSync(join(dir, ASSET))).digest("hex");
  writeFileSync(join(dir, "SHA256SUMS"), `${sum}  ${ASSET}\n`);
  releases[v] = dir;
}
let latest = v1;
let tamper = false;
let apiPort = 0;
const api: ReturnType<typeof Bun.serve> = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(req): Response {
    const u = new URL(req.url);
    const rel = (v: string): Response =>
      Response.json({
        tag_name: `v${v}`,
        html_url: `https://github.com/crazyads69/pii-proxy/releases/tag/v${v}`,
        assets: [ASSET, "SHA256SUMS"].map((name) => ({ name, browser_download_url: `http://127.0.0.1:${apiPort}/dl/${v}/${name}` })),
      });
    if (u.pathname === "/releases/latest") return rel(latest);
    const tag = u.pathname.match(/^\/releases\/tags\/v(.+)$/)?.[1];
    if (tag) return releases[tag] ? rel(tag) : new Response("{}", { status: 404 });
    const dl = u.pathname.match(/^\/dl\/([^/]+)\/(.+)$/);
    if (dl) {
      const bytes = readFileSync(join(releases[dl[1] as string] as string, dl[2] as string));
      if (tamper && dl[2] === ASSET) bytes[bytes.length - 1] ^= 0xff;
      return new Response(bytes);
    }
    return new Response("not found", { status: 404 });
  },
});

apiPort = api.port as number;

// fake Anthropic upstream for the proxy and Claude Code
const upstream = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const u = new URL(req.url);
    if (u.pathname.startsWith("/v1/messages") && req.method === "POST") {
      const body = await req.text();
      const tok = body.match(/PII_NAME_[a-z]{8}/)?.[0] ?? "nobody";
      const ev = (e: string, d: unknown) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`;
      return new Response(
        ev("message_start", {
          type: "message_start",
          message: {
            id: "m",
            type: "message",
            role: "assistant",
            model: "m",
            content: [],
            stop_reason: null,
            usage: { input_tokens: 1, output_tokens: 0 },
          },
        }) +
          ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) +
          ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `Hello ${tok}` } }) +
          ev("content_block_stop", { type: "content_block_stop", index: 0 }) +
          ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } }) +
          ev("message_stop", { type: "message_stop" }),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    return Response.json({ type: "error", error: { type: "authentication_error", message: "no key" } }, { status: 401 });
  },
});

// A fake `gh` whose `attestation verify` exit code each check chooses (FAKE_GH_EXIT):
// 0 verified, 1 not attested / failed, 4 not logged in. Real gh would depend on the
// machine's login state and network access to Sigstore.
const fakeBin = join(HOME, "fakebin");
mkdirSync(fakeBin, { recursive: true });
const code = "$" + "{FAKE_GH_EXIT:-1}"; // shell parameter expansion, not a JS template
writeFileSync(join(fakeBin, "gh"), `#!/bin/sh\necho "fake gh exit ${code}" >&2\nexit "${code}"\n`, { mode: 0o755 });
const env = {
  ...process.env,
  HOME,
  PATH: `${join(HOME, ".local/bin")}:${fakeBin}:${process.env.PATH}`,
  PII_PROXY_RELEASES_API: `http://127.0.0.1:${api.port}`,
  PII_PROXY_UPSTREAM: `http://127.0.0.1:${upstream.port}`,
  PII_PROXY_PORT: "18877",
  NO_PROXY: "127.0.0.1,localhost",
  no_proxy: "127.0.0.1,localhost",
  NO_COLOR: "1",
};
delete (env as Record<string, string | undefined>).PII_PROXY_HOME;
delete (env as Record<string, string | undefined>).CLAUDE_CONFIG_DIR;
// Each check sets attestation behaviour explicitly; never inherit it from the caller (CI).
delete (env as Record<string, string | undefined>).PII_PROXY_SKIP_ATTESTATION;
delete (env as Record<string, string | undefined>).PII_PROXY_REQUIRE_ATTESTATION;
// async: the fake GitHub API and upstream live in this process, so the event loop must keep running
async function run(cmd: string, args: string[], extra: Record<string, string | undefined> = {}) {
  // undefined in `extra` removes the variable
  const merged = Object.fromEntries(Object.entries({ ...env, ...extra }).filter(([, v]) => v !== undefined)) as Record<string, string>;
  const p = Bun.spawn([cmd, ...args], { env: merged, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const timer = setTimeout(() => p.kill("SIGKILL"), 180_000);
  const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  await p.exited;
  clearTimeout(timer);
  return { status: p.exitCode, stdout, stderr };
}
const bin = join(HOME, ".local/bin/pii-proxy");
const out = (r: Awaited<ReturnType<typeof run>>) => `${r.stdout}${r.stderr}`.trim();

console.log(`=== install.sh (${ASSET})`);
tamper = true;
let r = await run("sh", [join(ROOT, "install.sh")], { PII_PROXY_SKIP_ATTESTATION: "1", PII_PROXY_NO_SETUP: "1" });
check(
  "tampered download is rejected (checksum)",
  r.status !== 0 && /checksum mismatch/.test(out(r)) && !existsSync(bin),
  out(r).split("\n").at(-1),
);
tamper = false;
r = await run("sh", [join(ROOT, "install.sh")], { PII_PROXY_NO_SETUP: "1" });
check(
  "with gh present, a release without provenance attestation is rejected",
  r.status !== 0 && /attestation/.test(out(r)),
  out(r).split("\n").at(-1),
);
r = await run("sh", [join(ROOT, "install.sh")], { PII_PROXY_NO_SETUP: "1", FAKE_GH_EXIT: "4", PII_PROXY_REQUIRE_ATTESTATION: "1" });
check(
  "gh not logged in + PII_PROXY_REQUIRE_ATTESTATION=1: refused",
  r.status !== 0 && /not logged in/.test(out(r)),
  out(r).split("\n").at(-1),
);
r = await run("sh", [join(ROOT, "install.sh")], { PII_PROXY_NO_SETUP: "1", FAKE_GH_EXIT: "4" });
check(
  "gh not logged in: installs on the checksum alone and says so",
  r.status === 0 && /not logged in/.test(out(r)) && existsSync(bin),
  out(r).split("\n").at(-1),
);
rmSync(bin, { force: true });
r = await run("sh", [join(ROOT, "install.sh"), "--no-sidecar", "--no-service"], { FAKE_GH_EXIT: "0" });
check("gh verifies the attestation: reported", /attestation verified/.test(out(r)), out(r).split("\n")[1]);
check("install.sh installs and runs setup", r.status === 0 && existsSync(bin), out(r).split("\n").slice(-3).join(" | "));
check("installed version", (await run(bin, ["version"])).stdout.trim() === v1, v1);

console.log("\n=== setup results");
const cfgFile = join(HOME, ".pii-proxy/config.json");
check("config written", existsSync(cfgFile));
check(
  "token key is mode 600",
  existsSync(join(HOME, ".pii-proxy/hmac.key")) && (statSync(join(HOME, ".pii-proxy/hmac.key")).mode & 0o777) === 0o600,
);
check("~/.pii-proxy is mode 700", (statSync(join(HOME, ".pii-proxy")).mode & 0o777) === 0o700);
const settings = JSON.parse(readFileSync(join(HOME, ".claude/settings.json"), "utf8"));
check(
  "Claude Code settings point at the proxy",
  settings.env?.ANTHROPIC_BASE_URL === "http://127.0.0.1:18877",
  settings.env?.ANTHROPIC_BASE_URL,
);
writeFileSync(join(HOME, ".claude/settings.json"), JSON.stringify({ ...settings, theme: "dark", env: { ...settings.env, FOO: "1" } }));
r = await run(bin, ["setup", "--no-sidecar", "--no-service"]);
const again = JSON.parse(readFileSync(join(HOME, ".claude/settings.json"), "utf8"));
check(
  "re-running setup is idempotent and keeps other settings",
  r.status === 0 && again.theme === "dark" && again.env.FOO === "1" && /config kept/.test(out(r)),
);

console.log("\n=== serve, status, doctor, claude");
const server = Bun.spawn([bin, "serve"], { env, stdout: "ignore", stderr: "ignore" });
for (let i = 0; i < 40; i++) {
  if (
    await fetch("http://127.0.0.1:18877/__pii-proxy/health")
      .then((x) => x.ok)
      .catch(() => false)
  )
    break;
  await Bun.sleep(150);
}
r = await run(bin, ["status"]);
check("status", /proxy .* at http:\/\/127\.0\.0\.1:18877/.test(out(r)), out(r).split("\n")[0]);
r = await run(bin, ["doctor", "--offline"]);
check(
  "doctor: proxy, upstream, Claude settings ok",
  /✔ proxy running/.test(out(r)) && /✔ upstream reachable/.test(out(r)) && /✔ Claude Code → proxy/.test(out(r)),
);
if (spawnSync("which", ["claude"]).status === 0) {
  writeFileSync(join(HOME, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true }));
  r = await run(bin, ["claude", "--", "-p", "Chào, mình là Trần Thị Bảo Ngọc", "--output-format", "text", "--model", "claude-opus-5-5"], {
    ANTHROPIC_API_KEY: "sk-ant-api03-test",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  });
  check(
    "`pii-proxy claude` runs Claude Code through the proxy; answer restored",
    /Hello Trần Thị Bảo Ngọc/.test(out(r)),
    out(r).slice(0, 80),
  ); // A settings file that names another base URL beats the environment variable;
  // `pii-proxy claude` must still route through the proxy (it passes --settings).
  const settingsFile = join(HOME, ".claude/settings.json");
  const saved = readFileSync(settingsFile, "utf8");
  writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(saved), env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:9" } }));
  const hostVars = Object.fromEntries(
    Object.keys(process.env)
      .filter((k) => k.startsWith("CLAUDE_CODE_"))
      .map((k) => [k, undefined]),
  );
  r = await run(bin, ["claude", "--", "-p", "Chào, mình là Trần Thị Bảo Ngọc", "--output-format", "text", "--model", "claude-opus-5-5"], {
    ...hostVars,
    ANTHROPIC_API_KEY: "sk-ant-api03-test",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  });
  writeFileSync(settingsFile, saved);
  check(
    "`pii-proxy claude` wins over a settings file pointing elsewhere",
    r.status === 0 && out(r).includes("Trần Thị Bảo Ngọc"),
    out(r).split("\n").at(-1),
  );
}
server.kill("SIGTERM");
await server.exited;
check("serve exits cleanly on SIGTERM", server.exitCode === 0, `exit ${server.exitCode}`);

console.log("\n=== upgrade / rollback");
r = await run(bin, ["upgrade", "--check"]);
check("--check: up to date", r.status === 0 && /up to date/.test(out(r)));
latest = v2;
r = await run(bin, ["upgrade", "--check"]);
check("--check: newer release reported (exit 10)", r.status === 10 && out(r).includes(v2), out(r));
r = await run(bin, ["upgrade"]);
check(
  "with gh present, an unattested release is refused",
  r.status !== 0 && /attestation/.test(out(r)) && (await run(bin, ["version"])).stdout.trim() === v1,
);
r = await run(bin, ["upgrade", "--require-attestation"], { FAKE_GH_EXIT: "4" });
check(
  "gh not logged in + --require-attestation: upgrade refused",
  r.status !== 0 && /authenticated/.test(out(r)),
  out(r).split("\n").at(-1),
);
tamper = true;
r = await run(bin, ["upgrade", "--skip-attestation"]);
check(
  "tampered upgrade is refused, binary unchanged",
  r.status !== 0 && /checksum mismatch/.test(out(r)) && (await run(bin, ["version"])).stdout.trim() === v1,
);
tamper = false;
r = await run(bin, ["upgrade"], { FAKE_GH_EXIT: "4" });
check(
  "upgrade swaps in the new binary (gh not logged in: attestation skipped, reported)",
  r.status === 0 && /gh not logged in/.test(out(r)) && (await run(bin, ["version"])).stdout.trim() === v2 && existsSync(`${bin}.old`),
  out(r).split("\n").at(-1),
);
r = await run(bin, ["upgrade", "--rollback"]);
check("rollback restores the previous binary", (await run(bin, ["version"])).stdout.trim() === v1, out(r));

console.log("\n=== uninstall");
r = await run(bin, ["uninstall"]);
const after = JSON.parse(readFileSync(join(HOME, ".claude/settings.json"), "utf8"));
check(
  "binary removed, Claude setting removed, other settings and config kept",
  !existsSync(bin) && !after.env?.ANTHROPIC_BASE_URL && after.theme === "dark" && existsSync(cfgFile),
  out(r).replace(/\n/g, " | "),
);

api.stop(true);
upstream.stop(true);
rmSync(work, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) FAILED` : "\nALL INSTALL CHECKS PASSED");
process.exit(failures ? 1 : 0);
