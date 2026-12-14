import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { rootCertificates } from "node:tls";
import pkg from "../../package.json" with { type: "json" };
import entitlements from "../../scripts/entitlements.plist" with { type: "text" };
import { REPO } from "./paths";

type Env = Record<string, string | undefined>;

export interface Release {
  tag: string;
  version: string;
  url: string;
  assets: { name: string; url: string }[];
}

/** semver compare without pre-release ordering subtleties: 1.2.3 < 1.10.0; "1.2.3-rc.1" < "1.2.3". */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core, pre] = v.replace(/^v/, "").split("-", 2) as [string, string | undefined];
    return { n: core.split(".").map((x) => Number.parseInt(x, 10) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.n[i] ?? 0) - (y.n[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (x.pre && !y.pre) return -1;
  if (!x.pre && y.pre) return 1;
  return (x.pre ?? "").localeCompare(y.pre ?? "");
}

function isMusl(): boolean {
  if (process.platform !== "linux") return false;
  try {
    const r = spawnSync("ldd", ["--version"], { encoding: "utf8" });
    return /musl/i.test(`${r.stdout}${r.stderr}`);
  } catch {
    return false;
  }
}

/** Release asset for this machine: pii-proxy-<os>-<arch>[-musl][.exe]. */
export function assetName(platform = process.platform, arch = process.arch, musl = isMusl()): string {
  const os = platform === "win32" ? "windows" : platform;
  const a = arch === "arm64" ? "arm64" : "x64";
  return `pii-proxy-${os}-${a}${musl ? "-musl" : ""}${os === "windows" ? ".exe" : ""}`;
}

function apiBase(env: Env): string {
  return (env.PII_PROXY_RELEASES_API ?? `https://api.github.com/repos/${REPO}`).replace(/\/+$/, "");
}

function fetchOpts(env: Env, caPem?: string): RequestInit {
  const headers: Record<string, string> = { "user-agent": `pii-proxy/${pkg.version}`, accept: "application/vnd.github+json" };
  const token = env.GITHUB_TOKEN ?? env.GH_TOKEN;
  if (token) headers.authorization = `Bearer ${token}`;
  return { headers, ...(caPem ? { tls: { ca: [...rootCertificates, caPem] } } : {}) } as RequestInit;
}

export async function fetchRelease(opts: { version?: string; env?: Env; caPem?: string } = {}): Promise<Release> {
  const env = opts.env ?? process.env;
  const path = opts.version ? `/releases/tags/${opts.version.startsWith("v") ? opts.version : `v${opts.version}`}` : "/releases/latest";
  const r = await fetch(apiBase(env) + path, { ...fetchOpts(env, opts.caPem), signal: AbortSignal.timeout(15_000) });
  if (r.status === 404) throw new Error(opts.version ? `release ${opts.version} not found` : "no published release yet");
  if (!r.ok) throw new Error(`GitHub API HTTP ${r.status}${r.status === 403 ? " (rate limited? set GITHUB_TOKEN)" : ""}`);
  const j = (await r.json()) as { tag_name: string; html_url: string; assets: { name: string; browser_download_url: string }[] };
  return {
    tag: j.tag_name,
    version: j.tag_name.replace(/^v/, ""),
    url: j.html_url,
    assets: j.assets.map((a) => ({ name: a.name, url: a.browser_download_url })),
  };
}

async function download(url: string, env: Env, caPem?: string): Promise<Uint8Array> {
  // release assets are public; the API token is not sent to the download host (or its redirect target)
  const { GITHUB_TOKEN: _a, GH_TOKEN: _b, ...rest } = env;
  const opts = fetchOpts(rest, caPem);
  (opts.headers as Record<string, string>).accept = "application/octet-stream";
  const r = await fetch(url, { ...opts, redirect: "follow", signal: AbortSignal.timeout(300_000) });
  if (!r.ok) throw new Error(`download ${basename(url)}: HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

export function parseSums(text: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const line of text.split("\n")) {
    const [hash, file] = line.trim().split(/\s+\*?/) as [string, string | undefined];
    if (hash && file && /^[0-9a-f]{64}$/.test(hash)) m.set(basename(file), hash);
  }
  return m;
}

/** The running executable when it is an installed pii-proxy binary (not `bun run`). */
export function installedBinary(): string | undefined {
  const exe = process.execPath;
  return /pii-proxy(\.exe)?$/.test(basename(exe)) || /pii-proxy-[a-z0-9-]+(\.exe)?$/.test(basename(exe)) ? exe : undefined;
}

export interface UpgradeResult {
  from: string;
  to: string;
  path: string;
  attestation: "verified" | "skipped (gh not installed)" | "skipped (gh not logged in)" | "skipped";
}

/**
 * Downloads, verifies (SHA256SUMS + optional `gh attestation verify`), smoke-tests
 * and atomically swaps in the new binary. The previous binary stays next to it as
 * `<name>.old` for `pii-proxy upgrade --rollback`.
 */
export async function upgradeBinary(
  release: Release,
  opts: { env?: Env; caPem?: string; target?: string; requireAttestation?: boolean; skipAttestation?: boolean } = {},
): Promise<UpgradeResult> {
  const env = opts.env ?? process.env;
  const target = opts.target ?? installedBinary();
  if (!target) throw new Error("not running from an installed binary; use the installer or `bun run build`");
  if (/\/Cellar\/|\/homebrew\//i.test(target)) throw new Error("installed with Homebrew: run `brew upgrade pii-proxy`");
  const name = assetName();
  const asset = release.assets.find((a) => a.name === name);
  const sumsAsset = release.assets.find((a) => a.name === "SHA256SUMS");
  if (!asset) throw new Error(`release ${release.tag} has no asset ${name}`);
  if (!sumsAsset) throw new Error(`release ${release.tag} has no SHA256SUMS`);

  const sums = parseSums(new TextDecoder().decode(await download(sumsAsset.url, env, opts.caPem)));
  const bytes = await download(asset.url, env, opts.caPem);
  const got = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  if (sums.get(name) !== got) throw new Error(`checksum mismatch for ${name}: expected ${sums.get(name) ?? "none"}, got ${got}`);

  const tmp = join(dirname(target), `.${basename(target)}.new`);
  writeFileSync(tmp, bytes);
  chmodSync(tmp, 0o755);
  try {
    let attestation: UpgradeResult["attestation"] = "skipped";
    if (!opts.skipAttestation) {
      const gh = spawnSync("gh", ["attestation", "verify", tmp, "-R", REPO], { encoding: "utf8" });
      if (gh.error) {
        if (opts.requireAttestation) throw new Error("--require-attestation needs the GitHub CLI (gh)");
        attestation = "skipped (gh not installed)";
      } else if (gh.status === 4) {
        // exit code 4 = authentication required: gh is installed but not logged in (`gh auth login` / GH_TOKEN)
        if (opts.requireAttestation) throw new Error("--require-attestation needs an authenticated GitHub CLI (gh auth login)");
        attestation = "skipped (gh not logged in)";
      } else if (gh.status !== 0) {
        throw new Error(`gh attestation verify failed: ${`${gh.stderr}${gh.stdout}`.trim().split("\n").slice(-2).join(" ")}`);
      } else attestation = "verified";
    }
    if (process.platform === "darwin") {
      // unsigned arm64 code does not run; ad-hoc sign with the JIT entitlements Bun needs
      const ent = join(dirname(target), ".pii-proxy-entitlements.plist");
      writeFileSync(ent, entitlements);
      spawnSync("codesign", ["--force", "--sign", "-", "--entitlements", ent, tmp]);
      rmSync(ent, { force: true });
    }
    const smoke = spawnSync(tmp, ["version"], { encoding: "utf8", timeout: 20_000 });
    if (smoke.status !== 0 || smoke.stdout.trim() !== release.version) {
      throw new Error(`new binary failed its smoke test (printed ${JSON.stringify(smoke.stdout.trim())})`);
    }
    const old = `${target}.old`;
    rmSync(old, { force: true });
    renameSync(target, old);
    renameSync(tmp, target);
    return { from: pkg.version, to: release.version, path: target, attestation };
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function rollback(target = installedBinary()): string {
  if (!target) throw new Error("not running from an installed binary");
  const old = `${target}.old`;
  if (!existsSync(old)) throw new Error(`no previous binary at ${old}`);
  const cur = `${target}.rollback-tmp`;
  renameSync(target, cur);
  renameSync(old, target);
  renameSync(cur, old);
  return spawnSync(target, ["version"], { encoding: "utf8" }).stdout.trim();
}

export function readCa(caFile?: string): string | undefined {
  return caFile && existsSync(caFile) ? readFileSync(caFile, "utf8") : undefined;
}
