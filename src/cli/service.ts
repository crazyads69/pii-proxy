import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { paths, SERVICE_LABEL } from "./paths";

/**
 * Background service so the proxy starts at login and restarts on failure.
 *  - macOS: LaunchAgent in the gui/<uid> domain (launchctl bootstrap/bootout/kickstart)
 *  - Linux: systemd user unit (systemctl --user); logs in journald
 */
export type Platform = "launchd" | "systemd" | "unsupported";

export function platform(): Platform {
  if (process.platform === "darwin") return "launchd";
  if (process.platform === "linux") return "systemd";
  return "unsupported";
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function plistPath(): string {
  return join(homedir(), "Library", "LaunchAgents", `${SERVICE_LABEL}.plist`);
}

export function unitPath(): string {
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "systemd", "user", "pii-proxy.service");
}

/** Environment the service needs: PII_PROXY_HOME when not default, PATH for the sidecar's tesseract. */
function serviceEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  if (process.env.PII_PROXY_HOME) env.PII_PROXY_HOME = process.env.PII_PROXY_HOME;
  // launchd/systemd start with a minimal PATH; Homebrew's tesseract lives in /opt/homebrew/bin
  env.PATH = [...new Set([...(process.env.PATH ?? "").split(":"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"])]
    .filter(Boolean)
    .join(":");
  return env;
}

export function renderPlist(bin: string): string {
  const p = paths();
  const env = Object.entries(serviceEnv())
    .map(([k, v]) => `      <key>${xml(k)}</key><string>${xml(v)}</string>`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key><string>${SERVICE_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
      <string>${xml(bin)}</string>
      <string>serve</string>
    </array>
    <key>EnvironmentVariables</key>
    <dict>
${env}
    </dict>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key><true/>
    <key>ThrottleInterval</key><integer>5</integer>
    <key>StandardOutPath</key><string>${xml(p.log)}</string>
    <key>StandardErrorPath</key><string>${xml(p.log)}</string>
  </dict>
</plist>
`;
}

export function renderUnit(bin: string): string {
  const env = Object.entries(serviceEnv())
    .map(([k, v]) => `Environment="${k}=${v.replace(/"/g, '\\"')}"`)
    .join("\n");
  return `[Unit]
Description=pii-proxy: PII-redacting proxy for Claude Code
Documentation=https://github.com/crazyads69/pii-proxy/wiki
After=network-online.target

[Service]
ExecStart=${bin.includes(" ") ? `"${bin}"` : bin} serve
${env}
Restart=on-failure
RestartSec=2
# graceful stop lets streaming responses finish
TimeoutStopSec=15
NoNewPrivileges=true

[Install]
WantedBy=default.target
`;
}

function run(cmd: string, args: string[]) {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}

const uid = () => (process.getuid ? process.getuid() : 0);
const target = () => `gui/${uid()}/${SERVICE_LABEL}`;

export function installService(bin: string): string {
  const p = platform();
  mkdirSync(paths().logs, { recursive: true });
  if (p === "launchd") {
    const file = plistPath();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, renderPlist(bin));
    run("launchctl", ["bootout", target()]); // stale registration, if any
    // bootout returns before launchd has torn the job down; a bootstrap right after it
    // can fail ("Bootstrap failed: 5: Input/output error"), so retry briefly.
    let boot = run("launchctl", ["bootstrap", `gui/${uid()}`, file]);
    for (let i = 0; i < 10 && !boot.ok && !/already/i.test(boot.out); i++) {
      Bun.sleepSync(500);
      boot = run("launchctl", ["bootstrap", `gui/${uid()}`, file]);
    }
    if (!boot.ok && !/already/i.test(boot.out)) throw new Error(`launchctl bootstrap failed: ${boot.out}`);
    run("launchctl", ["enable", target()]);
    run("launchctl", ["kickstart", "-k", target()]);
    return file;
  }
  if (p === "systemd") {
    const file = unitPath();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, renderUnit(bin));
    const reload = run("systemctl", ["--user", "daemon-reload"]);
    if (!reload.ok) throw new Error(`systemctl --user daemon-reload failed: ${reload.out}`);
    const en = run("systemctl", ["--user", "enable", "--now", "pii-proxy.service"]);
    if (!en.ok) throw new Error(`systemctl --user enable failed: ${en.out}`);
    return file;
  }
  throw new Error("no service manager support on this OS; run `pii-proxy serve` from a startup task instead");
}

export function uninstallService(): boolean {
  const p = platform();
  if (p === "launchd") {
    const file = plistPath();
    if (!existsSync(file)) return false;
    run("launchctl", ["bootout", target()]);
    rmSync(file, { force: true });
    return true;
  }
  if (p === "systemd") {
    const file = unitPath();
    if (!existsSync(file)) return false;
    run("systemctl", ["--user", "disable", "--now", "pii-proxy.service"]);
    rmSync(file, { force: true });
    run("systemctl", ["--user", "daemon-reload"]);
    return true;
  }
  return false;
}

export function serviceInstalled(): boolean {
  const p = platform();
  return p === "launchd" ? existsSync(plistPath()) : p === "systemd" ? existsSync(unitPath()) : false;
}

/** The binary the installed service runs (to detect a service left pointing at an old path). */
export function serviceBinary(): string | undefined {
  const p = platform();
  const file = p === "launchd" ? plistPath() : p === "systemd" ? unitPath() : undefined;
  if (!file || !existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8");
  return p === "launchd" ? text.match(/<array>\s*<string>([^<]+)<\/string>/)?.[1] : text.match(/^ExecStart="?([^"\n]+?)"? serve$/m)?.[1];
}

export function serviceControl(action: "start" | "stop" | "restart" | "status"): { ok: boolean; out: string } {
  const p = platform();
  if (p === "launchd") {
    if (action === "start") {
      const b = run("launchctl", ["bootstrap", `gui/${uid()}`, plistPath()]);
      return b.ok || /already|in progress/i.test(b.out) ? run("launchctl", ["kickstart", target()]) : b;
    }
    if (action === "stop") return run("launchctl", ["bootout", target()]);
    if (action === "restart") return run("launchctl", ["kickstart", "-k", target()]);
    const r = run("launchctl", ["print", target()]);
    const state = r.out.match(/state = (\w+)/)?.[1] ?? "not loaded";
    const pid = r.out.match(/pid = (\d+)/)?.[1];
    return { ok: state === "running", out: `${state}${pid ? ` (pid ${pid})` : ""}` };
  }
  if (p === "systemd") {
    if (action === "status") {
      const r = run("systemctl", ["--user", "is-active", "pii-proxy.service"]);
      return { ok: r.out === "active", out: r.out || "unknown" };
    }
    return run("systemctl", ["--user", action, "pii-proxy.service"]);
  }
  return { ok: false, out: "unsupported OS" };
}

/** Command that shows the service log. */
export function logsCommand(follow: boolean): [string, string[]] {
  if (platform() === "systemd") return ["journalctl", ["--user", "-u", "pii-proxy.service", "-n", "200", ...(follow ? ["-f"] : [])]];
  return ["tail", ["-n", "200", ...(follow ? ["-f"] : []), paths().log]];
}
