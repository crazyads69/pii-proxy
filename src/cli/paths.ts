import { homedir } from "node:os";
import { join } from "node:path";

/** Where pii-proxy keeps its state. Override with PII_PROXY_HOME (tests, portable installs). */
export function home(env: Record<string, string | undefined> = process.env): string {
  return env.PII_PROXY_HOME ?? join(homedir(), ".pii-proxy");
}

export const paths = (env: Record<string, string | undefined> = process.env) => {
  const h = home(env);
  return {
    home: h,
    config: join(h, "config.json"),
    key: join(h, "hmac.key"),
    logs: join(h, "logs"),
    log: join(h, "logs", "pii-proxy.log"),
    sidecarDir: join(h, "sidecar"),
    sidecarScript: join(h, "sidecar", "server.py"),
    sidecarRequirements: join(h, "sidecar", "requirements.txt"),
    venv: join(h, "venv"),
    venvPython: process.platform === "win32" ? join(h, "venv", "Scripts", "python.exe") : join(h, "venv", "bin", "python3"),
  };
};

export const REPO = "crazyads69/pii-proxy";
export const SERVICE_LABEL = "com.github.crazyads69.pii-proxy";
