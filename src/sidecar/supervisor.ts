import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { SidecarOptions } from "../config";
import type { Logger } from "../log";

export interface SidecarStatus {
  managed: boolean;
  url: string;
  ok: boolean;
  ner?: string;
  ocr?: string;
  restarts?: number;
  error?: string;
}

/**
 * Runs sidecar/server.py as a child process and restarts it when it exits
 * (exponential backoff, max 30 s). If something already answers /health on the
 * port (a sidecar started by hand), it is used and not spawned.
 */
export class SidecarSupervisor {
  private child?: ChildProcess;
  private stopping = false;
  private restarts = 0;
  private backoff = 1000;
  private cached?: { at: number; status: SidecarStatus };
  readonly url: string;

  constructor(
    private readonly opts: SidecarOptions,
    private readonly log: Logger,
    url?: string,
  ) {
    this.url = (url ?? `http://127.0.0.1:${opts.port}`).replace(/\/+$/, "");
  }

  async start(): Promise<void> {
    if (!this.opts.autostart) return;
    if (await this.healthy(1000)) {
      this.log.info(`sidecar: using the one already running at ${this.url}`);
      return;
    }
    for (const [what, p] of [
      ["python", this.opts.python],
      ["script", this.opts.script],
    ] as const) {
      if (!existsSync(p)) {
        this.log.error(`sidecar: ${what} not found at ${p}; run \`pii-proxy sidecar setup\``);
        return;
      }
    }
    this.spawn();
    for (let i = 0; i < 120 && !this.stopping; i++) {
      if (await this.healthy(500)) {
        this.log.info(`sidecar: ready at ${this.url}`);
        return;
      }
      await Bun.sleep(250);
    }
    this.log.warn("sidecar: not healthy after 30 s; requests with media will fail closed until it is");
  }

  private spawn() {
    const child = spawn(this.opts.python, [this.opts.script], {
      env: { ...process.env, SIDECAR_PORT: String(this.opts.port), PYTHONUNBUFFERED: "1" },
      stdio: ["ignore", "ignore", "pipe"],
    });
    this.child = child;
    let buf = "";
    child.stderr?.on("data", (d: Buffer) => {
      buf += d.toString("utf8");
      for (let i = buf.indexOf("\n"); i !== -1; i = buf.indexOf("\n")) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        // the sidecar only logs counts and timings; tracebacks go to debug
        if (line.startsWith("[sidecar]")) this.log.debug(line);
        else if (line) this.log.debug(`[sidecar] ${line.slice(0, 300)}`);
      }
    });
    child.on("exit", (code, signal) => {
      this.cached = undefined;
      if (this.stopping) return;
      this.restarts++;
      this.log.warn(`sidecar exited (${signal ?? code}); restarting in ${this.backoff / 1000} s`);
      setTimeout(() => {
        if (!this.stopping) this.spawn();
      }, this.backoff);
      this.backoff = Math.min(30_000, this.backoff * 2);
    });
    // a run that stays up for a minute resets the backoff
    setTimeout(() => {
      if (this.child === child && child.exitCode === null) this.backoff = 1000;
    }, 60_000).unref();
  }

  private async healthy(timeoutMs: number): Promise<Record<string, unknown> | undefined> {
    try {
      const r = await fetch(`${this.url}/health`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) return undefined;
      const j = (await r.json()) as Record<string, unknown>;
      return j.ok ? j : undefined;
    } catch {
      return undefined;
    }
  }

  /** Health for /__pii-proxy/health, cached for 5 s. */
  async status(): Promise<SidecarStatus> {
    if (this.cached && Date.now() - this.cached.at < 5000) return this.cached.status;
    const h = await this.healthy(1000);
    const status: SidecarStatus = {
      managed: Boolean(this.child),
      url: this.url,
      ok: Boolean(h),
      ...(h ? { ner: String(h.nerModel ?? h.ner), ocr: `${h.ocr} ${h.ocrLangs ?? ""}`.trim() } : { error: "not reachable" }),
      ...(this.restarts ? { restarts: this.restarts } : {}),
    };
    this.cached = { at: Date.now(), status };
    return status;
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const c = this.child;
    if (!c || c.exitCode !== null) return;
    c.kill("SIGTERM");
    const exited = new Promise<void>((r) => c.once("exit", () => r()));
    const timeout = Bun.sleep(3000).then(() => c.kill("SIGKILL"));
    await Promise.race([exited, timeout]);
  }
}
