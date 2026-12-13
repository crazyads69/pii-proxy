import type { Config } from "../config";
import { Logger } from "../log";
import { SidecarSupervisor } from "../sidecar/supervisor";
import type { Vault } from "../vault";
import { ProxyHandler } from "./handler";

export interface RunningProxy {
  server: ReturnType<typeof Bun.serve>;
  handler: ProxyHandler;
  sidecar?: SidecarSupervisor;
  /** Stops accepting, lets in-flight requests (streams) finish for up to `graceMs`, then closes. */
  stop(graceMs?: number): Promise<void>;
}

export class PortInUseError extends Error {}

export function startProxy(cfg: Config, vault?: Vault): RunningProxy {
  const log = new Logger(cfg.log, cfg.logFormat);
  const handler = new ProxyHandler(cfg, log, vault);
  const sidecar = cfg.sidecar.autostart ? new SidecarSupervisor(cfg.sidecar, log) : undefined;
  if (sidecar) handler.health = async () => ({ sidecar: await sidecar.status() });
  else if (cfg.media === "redact" || cfg.ner) {
    // Not managed by us: report the health of whatever ocr.url / ner.url points at.
    const url = cfg.media === "redact" ? cfg.ocr.url : (cfg.ner?.url ?? cfg.ocr.url);
    const probe = new SidecarSupervisor({ ...cfg.sidecar, autostart: false }, log, url);
    handler.health = async () => ({ sidecar: await probe.status() });
  }
  let server: ReturnType<typeof Bun.serve>;
  try {
    server = serve(cfg, handler, log);
  } catch (e) {
    const err = e as { code?: string; message: string };
    if (err.code === "EADDRINUSE" || /in use/i.test(err.message)) {
      throw new PortInUseError(`port ${cfg.port} on ${cfg.host} is already in use (another pii-proxy? check \`pii-proxy status\`)`);
    }
    throw e;
  }
  void sidecar?.start();
  logStartup(cfg, server, log);
  const stop = async (graceMs = 10_000) => {
    server.stop(false);
    const until = Date.now() + graceMs;
    while (server.pendingRequests > 0 && Date.now() < until) await Bun.sleep(100);
    server.stop(true);
    await sidecar?.stop();
  };
  return { server, handler, sidecar, stop };
}

function serve(cfg: Config, handler: ProxyHandler, log: Logger) {
  return Bun.serve({
    hostname: cfg.host,
    port: cfg.port,
    maxRequestBodySize: cfg.maxBodyMB * 1024 * 1024,
    // Long thinking pauses: the upstream's ping events keep the stream alive;
    // the proxy itself must not cut idle connections.
    idleTimeout: 0,
    fetch: handler.fetch,
    error: (e) => {
      log.error(`unhandled: ${e.message}`);
      return Response.json({ type: "error", error: { type: "api_error", message: "pii-proxy internal error" } }, { status: 500 });
    },
  });
}

function logStartup(cfg: Config, server: ReturnType<typeof Bun.serve>, log: Logger) {
  const names = [
    "card",
    "cccd",
    "phone",
    "email",
    "name",
    "keys",
    "context",
    "labels",
    "vehicleAndInsurance",
    "location",
    "secrets",
    "network",
    "basicAttributes",
    "financial",
  ] as const;
  const toggles = names.filter((k) => cfg.detectors[k]).join(",");
  log.info(`listening on http://${cfg.host}:${server.port} -> ${cfg.upstream}`);
  log.info(
    `detectors=${toggles} custom=${cfg.detectors.customPatterns.length} ner=${cfg.ner ? cfg.ner.url : "off"} guard=${cfg.guard} media=${cfg.media} tls-ca=${cfg.caPem ? "custom+default" : "default"}`,
  );
  if (cfg.host !== "127.0.0.1" && cfg.host !== "localhost" && cfg.host !== "::1") {
    log.warn(`listening on ${cfg.host}: other machines can reach this proxy and its restored responses`);
  }
}
