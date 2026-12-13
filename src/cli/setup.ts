import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { loadConfig } from "../config";
import { Vault } from "../vault";
import { configureClaude, proxyUrl, unconfigureClaude } from "./claude";
import { cloudflareCert } from "./doctor";
import { paths, REPO } from "./paths";
import { installService, platform, serviceInstalled, uninstallService } from "./service";
import { findPython, setupSidecar, tesseractLangs } from "./sidecar";
import { dim, step, yellow } from "./ui";
import { installedBinary } from "./upgrade";

export interface SetupOptions {
  port?: number;
  /** true/false forces; undefined = install when python3 + tesseract(vie) are present. */
  sidecar?: boolean;
  service?: boolean;
  claude?: boolean;
  /** "auto" (Cloudflare root if installed), a PEM path, or "none". */
  ca?: string;
  force?: boolean;
}

export function defaultConfig(o: { port: number; caFile?: string; sidecar: boolean }): Record<string, unknown> {
  return {
    $schema: `https://raw.githubusercontent.com/${REPO}/main/schema/pii-proxy.schema.json`,
    host: "127.0.0.1",
    port: o.port,
    upstream: "https://api.anthropic.com",
    ...(o.caFile ? { caFile: o.caFile } : {}),
    guard: "warn",
    media: o.sidecar ? "redact" : "warn",
    ner: { enabled: o.sidecar },
    actions: { SECRET: "token" },
    log: "info",
  };
}

/**
 * One command from a fresh install to a working setup; safe to re-run.
 * 1 config (kept if present) 2 token key 3 sidecar 4 service 5 Claude Code settings.
 */
export async function setup(opts: SetupOptions = {}): Promise<void> {
  const p = paths();
  mkdirSync(p.home, { recursive: true, mode: 0o700 });
  chmodSync(p.home, 0o700);

  // ---- sidecar decision first: it decides media/ner in a new config
  let sidecar = opts.sidecar;
  if (sidecar === undefined) {
    const py = findPython();
    const langs = tesseractLangs();
    sidecar = Boolean(py && (py.version[0] > 3 || py.version[1] >= 10) && langs?.includes("vie"));
    if (!sidecar) step(dim("OCR/NER sidecar skipped (needs python3 ≥3.10 and tesseract with 'vie'); add later: pii-proxy sidecar setup"));
  }

  // ---- 1 config
  if (!existsSync(p.config) || opts.force) {
    const ca = opts.ca === "none" ? undefined : opts.ca && opts.ca !== "auto" ? opts.ca : cloudflareCert();
    writeFileSync(p.config, `${JSON.stringify(defaultConfig({ port: opts.port ?? 8788, caFile: ca, sidecar }), null, 2)}\n`, {
      mode: 0o600,
    });
    step(`config → ${p.config}${ca ? dim(` (caFile ${ca})`) : ""}`);
  } else step(dim(`config kept: ${p.config}`));
  const cfg = loadConfig(process.env, p.config);

  // ---- 2 key
  Vault.loadOrCreateKey(cfg.keyFile);
  step(`token key → ${cfg.keyFile}`);

  // ---- 3 sidecar
  if (sidecar) {
    const { warnings } = setupSidecar();
    for (const w of warnings) console.log(`  ${yellow("!")} ${w}`);
  }

  // ---- 4 service
  if (opts.service !== false) {
    const bin = installedBinary();
    if (!bin) step(dim("service skipped: not an installed binary (development run)"));
    else if (platform() === "unsupported") step(dim("service skipped: start `pii-proxy serve` from a startup task on this OS"));
    else {
      try {
        step(`service → ${installService(bin)}`);
      } catch (e) {
        // e.g. no systemd user session (containers, SSH without lingering)
        console.log(`  ${yellow("!")} service not installed: ${(e as Error).message}`);
        console.log(`    ${dim("run `pii-proxy serve` yourself, or on Linux: loginctl enable-linger $USER && pii-proxy service install")}`);
      }
    }
  }

  // ---- 5 Claude Code
  if (opts.claude !== false) {
    const url = proxyUrl(cfg);
    const c = configureClaude(url);
    step(
      c.changed
        ? `Claude Code → ${url} ${dim(`(${c.path}${c.backup ? `, backup ${c.backup}` : ""}${c.previous ? `, was ${c.previous}` : ""})`)}`
        : dim(`Claude Code already uses ${url}`),
    );
  }
}

export function uninstall(opts: { purge?: boolean } = {}): string[] {
  const done: string[] = [];
  if (serviceInstalled() && uninstallService()) done.push("service removed");
  try {
    const cfg = loadConfig();
    const c = unconfigureClaude(proxyUrl(cfg));
    if (c.changed) done.push(`ANTHROPIC_BASE_URL removed from ${c.path}`);
  } catch {}
  const p = paths();
  if (opts.purge) {
    rmSync(p.home, { recursive: true, force: true });
    done.push(`${p.home} deleted (config, token key, sidecar, logs)`);
  } else done.push(`kept ${p.home} (config + token key); --purge deletes it`);
  const bin = installedBinary();
  if (bin) {
    rmSync(bin, { force: true });
    rmSync(`${bin}.old`, { force: true });
    done.push(`${bin} deleted`);
  }
  return done;
}
