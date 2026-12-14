import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { type Config, loadConfig } from "../config";
import { startProxy } from "../proxy/server";

type Env = Record<string, string | undefined>;

/** ~/.claude/settings.json (or $CLAUDE_CONFIG_DIR/settings.json). */
export function claudeSettingsPath(env: Env = process.env): string {
  return join(env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "settings.json");
}

export function proxyUrl(cfg: Pick<Config, "host" | "port">): string {
  const host = cfg.host === "0.0.0.0" || cfg.host === "::" ? "127.0.0.1" : cfg.host;
  return `http://${host.includes(":") ? `[${host}]` : host}:${cfg.port}`;
}

function readJson(path: string): Record<string, any> {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, "utf8");
  if (!text.trim()) return {};
  try {
    const v = JSON.parse(text);
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch {}
  throw new Error(`${path} is not valid JSON; fix it first (Claude Code would reject it too)`);
}

function writeJsonAtomic(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.pii-proxy-tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}

export interface ClaudeChange {
  path: string;
  previous?: string;
  backup?: string;
  changed: boolean;
}

/**
 * Sets env.ANTHROPIC_BASE_URL in the user settings file. A settings file value
 * beats a shell export and also reaches background agents (Claude Code docs,
 * "Connect Claude Code to an LLM gateway"). Other keys are kept; a backup is written.
 */
export function configureClaude(url: string, env: Env = process.env): ClaudeChange {
  const path = claudeSettingsPath(env);
  const settings = readJson(path);
  const previous = settings.env?.ANTHROPIC_BASE_URL as string | undefined;
  if (previous === url) return { path, previous, changed: false };
  let backup: string | undefined;
  if (existsSync(path)) {
    backup = `${path}.bak-pii-proxy-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    copyFileSync(path, backup);
  }
  settings.env = { ...(settings.env ?? {}), ANTHROPIC_BASE_URL: url };
  writeJsonAtomic(path, settings);
  return { path, previous, backup, changed: true };
}

/** Removes env.ANTHROPIC_BASE_URL only if it still points at this proxy. */
export function unconfigureClaude(url: string, env: Env = process.env): ClaudeChange {
  const path = claudeSettingsPath(env);
  const settings = readJson(path);
  const previous = settings.env?.ANTHROPIC_BASE_URL as string | undefined;
  if (previous !== url) return { path, previous, changed: false };
  delete settings.env.ANTHROPIC_BASE_URL;
  if (!Object.keys(settings.env).length) delete settings.env;
  writeJsonAtomic(path, settings);
  return { path, previous, changed: true };
}

export function claudeBaseUrl(env: Env = process.env): string | undefined {
  return claudeBaseUrlIn(claudeSettingsPath(env));
}

/** env.ANTHROPIC_BASE_URL in one Claude Code settings file, if any. */
export function claudeBaseUrlIn(file: string): string | undefined {
  try {
    const v = readJson(file).env?.ANTHROPIC_BASE_URL;
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}

/** System directory holding managed-settings.json (+ managed-settings.d/). */
export function managedSettingsDir(): string {
  if (process.platform === "darwin") return "/Library/Application Support/ClaudeCode";
  if (process.platform === "win32") return "C:\\Program Files\\ClaudeCode";
  return "/etc/claude-code";
}

export interface ManagedPolicy {
  files: string[];
  allowedProviders?: string[];
  pinnedBaseUrl?: string;
}

/** Reads the managed settings that can stop Claude Code from using a local proxy. */
export function managedPolicy(dir = managedSettingsDir()): ManagedPolicy {
  const files: string[] = [];
  const main = join(dir, "managed-settings.json");
  if (existsSync(main)) files.push(main);
  const dropins = join(dir, "managed-settings.d");
  if (existsSync(dropins)) {
    for (const f of readdirSync(dropins).sort()) if (f.endsWith(".json") && !f.startsWith(".")) files.push(join(dropins, f));
  }
  const out: ManagedPolicy = { files };
  for (const f of files) {
    try {
      const s = JSON.parse(readFileSync(f, "utf8"));
      if (Array.isArray(s.allowedProviders)) out.allowedProviders = s.allowedProviders;
      if (typeof s.env?.ANTHROPIC_BASE_URL === "string") out.pinnedBaseUrl = s.env.ANTHROPIC_BASE_URL;
    } catch {}
  }
  return out;
}

export function claudeVersion(): string | undefined {
  const r = spawnSync("claude", ["--version"], { encoding: "utf8", timeout: 15_000 });
  return r.status === 0 ? r.stdout.trim() : undefined;
}

async function healthy(url: string): Promise<boolean> {
  try {
    const r = await fetch(`${url}/__pii-proxy/health`, { signal: AbortSignal.timeout(1500) });
    return r.status === 200 || r.status === 503;
  } catch {
    return false;
  }
}

/**
 * `pii-proxy claude [args...]`: runs Claude Code through the proxy. Uses the
 * running proxy (service) if there is one; otherwise starts one in this process
 * for the lifetime of the Claude Code session.
 */
export async function runClaude(args: string[], configPath?: string): Promise<number> {
  const cfg = loadConfig(process.env, configPath);
  const url = proxyUrl(cfg);
  let stop: (() => Promise<void>) | undefined;
  if (!(await healthy(url))) {
    const p = startProxy({ ...cfg, log: process.env.PII_PROXY_LOG === "debug" ? "debug" : "quiet" });
    stop = () => p.stop(2000);
  }
  // A settings-file env value beats a shell export (user, project and local settings
  // alike), so the variable alone would be ignored if any settings file names another
  // base URL. --settings outranks every settings file except managed policy.
  const own = args.includes("--settings") || args.some((a) => a.startsWith("--settings="));
  if (own) console.error("pii-proxy: --settings given; make sure it does not set env.ANTHROPIC_BASE_URL elsewhere");
  const claudeArgs = own ? args : ["--settings", JSON.stringify({ env: { ANTHROPIC_BASE_URL: url } }), ...args];
  const child = spawn("claude", claudeArgs, { stdio: "inherit", env: { ...process.env, ANTHROPIC_BASE_URL: url } });
  const code = await new Promise<number>((resolve) => {
    child.on("exit", (c, sig) => resolve(c ?? (sig ? 128 : 1)));
    child.on("error", (e) => {
      console.error(`cannot start claude: ${e.message} (is Claude Code installed? npm i -g @anthropic-ai/claude-code)`);
      resolve(127);
    });
  });
  await stop?.();
  return code;
}
