import { rootCertificates } from "node:tls";
import pkg from "../../package.json" with { type: "json" };
import type { Config } from "../config";
import { detect } from "../detect/detect";
import type { Logger } from "../log";
import { MediaRedactor, SidecarError } from "../media/redactor";
import { NerClient } from "../ner/client";
import { Lru } from "../redact/lru";
import { Redactor, type RedactResult } from "../redact/redactor";
import { walkRequest } from "../redact/walker";
import { restoreMessage } from "../restore/restore";
import { restoreSse } from "../restore/sse";
import { Vault } from "../vault";
import { apiError, clientHeaders, decodeBody, upstreamHeaders } from "./http";

/** Paths whose JSON body is prompt content. */
const REDACT_PATHS: ReadonlySet<string> = new Set(["/v1/messages", "/v1/messages/count_tokens"]);
/** Local status endpoint; never forwarded. */
export const HEALTH_PATH = "/__pii-proxy/health";

export interface ProxyStats {
  requests: number;
  redacted: number;
  blocked: number;
  startedAt: number;
}

export class ProxyHandler {
  readonly vault: Vault;
  readonly stats: ProxyStats = { requests: 0, redacted: 0, blocked: 0, startedAt: Date.now() };
  private readonly redactor: Redactor;
  private readonly media?: MediaRedactor;
  private readonly tls?: { ca: string[] };
  private readonly guardCache = new Lru<string, string[]>(5_000);
  private lastMedia = "0/0";
  /** Extra fields for the health endpoint (sidecar status). */
  health?: () => Promise<Record<string, unknown>>;

  constructor(
    private readonly cfg: Config,
    private readonly log: Logger,
    vault?: Vault,
  ) {
    this.vault = vault ?? new Vault(Vault.loadOrCreateKey(cfg.keyFile), { stickyMinLength: cfg.stickyMinLength });
    const ner = cfg.ner ? new NerClient(cfg.ner) : undefined;
    this.redactor = new Redactor(this.vault, {
      detectors: cfg.detectors,
      sticky: cfg.sticky,
      cacheEntries: cfg.cacheEntries,
      actions: cfg.actions,
      ner: ner && cfg.ner ? { client: ner, scopes: cfg.ner.scopes, onError: cfg.ner.onError } : undefined,
    });
    if (cfg.media === "redact") this.media = new MediaRedactor(this.redactor, cfg.ocr, ner);
    // Bun's fetch ignores NODE_EXTRA_CA_CERTS; pass the corporate root
    // (Cloudflare Zero Trust TLS inspection) together with the default roots.
    if (cfg.caPem) this.tls = { ca: [...rootCertificates, cfg.caPem] };
  }

  fetch = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    if (url.pathname === HEALTH_PATH) {
      const extra = this.health ? await this.health() : {};
      const sidecarDown = (this.cfg.media === "redact" || this.cfg.ner) && extra.sidecar && !(extra.sidecar as { ok: boolean }).ok;
      return Response.json(
        {
          ok: !sidecarDown,
          version: pkg.version,
          pid: process.pid,
          uptimeS: Math.round((Date.now() - this.stats.startedAt) / 1000),
          upstream: this.cfg.upstream,
          config: this.cfg.source ?? null,
          media: this.cfg.media,
          ner: Boolean(this.cfg.ner),
          vault: this.vault.size,
          ...this.stats,
          ...extra,
        },
        { status: sidecarDown ? 503 : 200 },
      );
    }
    this.stats.requests++;
    if (req.method === "POST" && REDACT_PATHS.has(url.pathname)) return this.redacted(req, url);
    return this.passthrough(req, url);
  };

  private upstream(url: URL, init: RequestInit): Promise<Response> {
    return fetch(this.cfg.upstream + url.pathname + url.search, {
      ...init,
      redirect: "manual",
      tls: this.tls,
    } as RequestInit);
  }

  private async passthrough(req: Request, url: URL): Promise<Response> {
    const res = await this.upstream(url, {
      method: req.method,
      headers: upstreamHeaders(req.headers),
      body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer(),
      signal: req.signal,
    }).catch((e: Error) => apiError(502, `pii-proxy: upstream unreachable (${e.message})`));
    this.log.debug(`${req.method} ${url.pathname} -> ${res.status} (passthrough)`);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: clientHeaders(res.headers) });
  }

  private async redacted(req: Request, url: URL): Promise<Response> {
    const t0 = performance.now();
    const kind = req.headers.get("x-claude-code-request-class") ?? "-";

    // ---- redact (fail closed: nothing is forwarded if this throws)
    let raw: string;
    let body: unknown;
    let result: RedactResult;
    let mediaChanged = false;
    let mediaNote = "";
    try {
      raw = decodeBody(new Uint8Array(await req.arrayBuffer()), req.headers.get("content-encoding"));
      body = JSON.parse(raw);
      // media first: values found in images/PDFs become sticky for the text in this same request
      const mediaItems = this.media ? walkRequest(body).mediaItems : [];
      let mediaBlocked: string[] = [];
      if (this.media && mediaItems.length) {
        const t = performance.now();
        const m = await this.media.redact(mediaItems);
        mediaChanged = m.changed;
        mediaBlocked = m.blocked;
        const counts =
          Object.entries(m.counts)
            .map(([k, v]) => `${k}:${v}`)
            .join(",") || "-";
        mediaNote = ` media=${mediaItems.length}{${counts}} ocr=${m.ocrCalls} hits=${m.cacheHits} ${(performance.now() - t).toFixed(0)}ms`;
      }
      result = await this.redactor.redactBody(body);
      result.blocked.push(...mediaBlocked.filter((b) => !result.blocked.includes(b)));
      if (mediaChanged) result.changed = true;
    } catch (e) {
      if (e instanceof SidecarError) {
        this.stats.blocked++;
        this.log.error(`${url.pathname} ${kind} not forwarded: ${e.message}`);
        return apiError(
          503,
          `pii-proxy: the request contains images/PDFs and media=redact, but ${e.message}. Start it (python3 sidecar/server.py) or remove the media; nothing was sent.`,
        );
      }
      this.stats.blocked++;
      this.log.error(`${url.pathname} ${kind} not forwarded: ${(e as Error).message}`);
      return apiError(500, `pii-proxy: redaction failed, request was not forwarded (${(e as Error).message})`);
    }
    if (result.blocked.length) {
      this.stats.blocked++;
      const labels = result.blocked.join(",");
      this.log.warn(`${url.pathname} ${kind} blocked by policy: ${labels}`);
      return apiError(
        400,
        `pii-proxy: request contains ${labels}, which is configured as "block"; it was not sent. Remove it from the conversation (or /clear) and retry.`,
      );
    }
    const payload = result.changed ? JSON.stringify(body) : raw;
    if (result.changed) this.stats.redacted++;

    // ---- guard: content forwarded unchanged on purpose (tool definitions, unknown blocks)
    const residual = this.guard(result.untouched);
    if (residual.length) {
      const labels = [...new Set(residual)].join(",");
      if (this.cfg.guard === "block") {
        this.stats.blocked++;
        this.log.warn(`${url.pathname} ${kind} blocked: ${labels} in non-redactable fields`);
        return apiError(
          400,
          `pii-proxy: sensitive data (${labels}) in fields that cannot be redacted (tool definitions or unknown blocks); request was not forwarded`,
        );
      }
      this.log.warn(`${url.pathname} ${kind}: ${labels} in non-redactable fields (forwarded, guard=warn)`);
    }
    // ---- media: pixels and PDF bytes are forwarded as-is
    const { images, pdfs } = result.media;
    if (images + pdfs > 0 && this.cfg.media !== "pass" && this.cfg.media !== "redact") {
      const what = [images && `${images} image(s)`, pdfs && `${pdfs} PDF(s)`].filter(Boolean).join(" + ");
      if (this.cfg.media === "block") {
        this.stats.blocked++;
        this.log.warn(`${url.pathname} ${kind} blocked: ${what} cannot be redacted`);
        return apiError(
          400,
          `pii-proxy: request contains ${what}, which cannot be redacted (media=block); it was not sent. Remove it from the conversation (or /clear) and retry.`,
        );
      }
      const sig = `${images}/${pdfs}`;
      if (sig !== this.lastMedia) this.log.warn(`${url.pathname} ${kind}: ${what} forwarded unscanned; the DLP may OCR/parse them`);
      this.lastMedia = sig;
    }
    const tRedact = performance.now() - t0;

    // ---- forward
    const headers = upstreamHeaders(req.headers);
    headers.set("content-type", "application/json");
    let res: Response;
    try {
      res = await this.upstream(url, { method: "POST", headers, body: payload, signal: req.signal });
    } catch (e) {
      this.log.error(`${url.pathname} ${kind} upstream: ${(e as Error).message}`);
      return apiError(502, `pii-proxy: upstream unreachable (${(e as Error).message})`);
    }

    const counts =
      Object.entries(result.counts)
        .map(([k, v]) => `${k}:${v}`)
        .join(",") || "-";
    const ner = result.nerCalls ? ` ner=${result.nerError ? "error" : "ok"}` : "";
    this.log.info(
      `${url.pathname} ${kind} ${res.status} redacted={${counts}} hits=${result.cacheHits}${ner}${mediaNote} vault=${this.vault.size} ${tRedact.toFixed(1)}ms`,
    );

    // ---- restore
    const status = { status: res.status, statusText: res.statusText, headers: clientHeaders(res.headers) };
    if (url.pathname !== "/v1/messages" || !res.body) return new Response(res.body, status);
    const type = res.headers.get("content-type") ?? "";
    if (type.includes("text/event-stream")) return new Response(res.body.pipeThrough(restoreSse(this.vault, this.cfg.restore)), status);
    if (res.ok && type.includes("application/json")) {
      return new Response(JSON.stringify(restoreMessage(await res.json(), this.vault, this.cfg.restore)), status);
    }
    // Errors pass through unmodified: Claude Code's retry logic matches on them.
    return new Response(res.body, status);
  }

  /** Labels of high-confidence detections in content that is forwarded as-is. */
  private guard(untouched: readonly string[]): string[] {
    if (this.cfg.guard === "off") return [];
    const found: string[] = [];
    for (const s of untouched) {
      let labels = this.guardCache.get(s);
      if (!labels) {
        labels = detect(s, { ...this.cfg.detectors, name: false, keys: false })
          .filter((x) => !x.protect)
          .map((x) => x.type);
        this.guardCache.set(s, labels);
      }
      found.push(...labels);
    }
    return found;
  }
}
