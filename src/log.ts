import type { LogFormat, LogLevel } from "./config";

/**
 * Minimal leveled logger. Call sites only ever pass counts, labels, paths and
 * timings — never request content — so logs cannot become a new leak.
 * `json` writes one object per line for log shippers.
 */
export class Logger {
  constructor(
    private readonly level: LogLevel,
    private readonly format: LogFormat = "text",
  ) {}

  info(msg: string): void {
    if (this.level !== "quiet") this.write("info", msg);
  }

  debug(msg: string): void {
    if (this.level === "debug") this.write("debug", msg);
  }

  warn(msg: string): void {
    if (this.level !== "quiet") this.write("warn", msg);
  }

  error(msg: string): void {
    this.write("error", msg);
  }

  private write(level: "debug" | "info" | "warn" | "error", msg: string) {
    const out = level === "error" || level === "warn" ? console.error : console.log;
    if (this.format === "json") out(JSON.stringify({ ts: new Date().toISOString(), level, msg }));
    else out(`[pii-proxy] ${level === "info" || level === "debug" ? "" : `${level.toUpperCase()} `}${msg}`);
  }
}
