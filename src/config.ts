import { existsSync, readFileSync } from "node:fs";
import { paths } from "./cli/paths";
import { buildKeyTypes } from "./detect/keys";
import type { CustomPattern, DetectorOptions, DetectorToggles } from "./detect/types";
import type { OcrOptions } from "./media/redactor";
import type { NerOptions } from "./ner/client";
import type { Action } from "./redact/text";
import type { Scope } from "./redact/walker";
import type { RestoreOptions } from "./restore/restore";
import { tokenLabel } from "./token";

export type GuardMode = "off" | "warn" | "block";
/** What to do with images/PDFs, which cannot be redacted (the DLP may OCR/parse them). */
export type MediaMode = "pass" | "warn" | "block" | "redact";
export type LogLevel = "quiet" | "info" | "debug";
export type LogFormat = "text" | "json";

/** Sidecar process supervised by the proxy (OCR/PDF/NER). */
export interface SidecarOptions {
  /** Start sidecar/server.py as a child process when media=redact or NER is enabled. */
  autostart: boolean;
  /** Python interpreter; default: the venv `pii-proxy sidecar setup` creates. */
  python: string;
  /** sidecar/server.py; default: the copy `pii-proxy sidecar setup` writes. */
  script: string;
  port: number;
}

/** Shape of `pii-proxy.config.json` (every field optional). */
export interface FileConfig {
  host?: string;
  port?: number;
  upstream?: string;
  caFile?: string | null;
  keyFile?: string;
  detectors?: Partial<DetectorToggles>;
  restore?: Partial<RestoreOptions>;
  allowlist?: { values?: string[]; emailDomains?: string[] };
  extraKeys?: Record<string, string[]>;
  customPatterns?: CustomPattern[];
  sticky?: boolean;
  stickyMinLength?: number;
  guard?: GuardMode;
  media?: MediaMode;
  /** OCR sidecar for media: "redact" (sidecar/server.py). */
  ocr?: Partial<OcrOptions>;
  cacheEntries?: number;
  /** Per token label (NAME, CARD, ...): "token" (default), "mask" or "block". */
  actions?: Record<string, Action>;
  ner?: Partial<NerOptions> & { enabled?: boolean; scopes?: Scope[]; onError?: "skip" | "block" };
  log?: LogLevel;
  logFormat?: LogFormat;
  /** Largest request body accepted, in MB (screenshots and PDFs are base64 in the body). */
  maxBodyMB?: number;
  sidecar?: Partial<SidecarOptions>;
  /** JSON schema reference for editors; ignored. */
  $schema?: string;
}

export interface Config {
  host: string;
  port: number;
  upstream: string;
  /** PEM of an extra trusted root (corporate TLS inspection). */
  caPem?: string;
  keyFile: string;
  detectors: DetectorOptions;
  restore: RestoreOptions;
  sticky: boolean;
  stickyMinLength: number;
  guard: GuardMode;
  media: MediaMode;
  ocr: OcrOptions;
  cacheEntries: number;
  actions: ReadonlyMap<string, Action>;
  ner?: NerOptions & { scopes: ReadonlySet<Scope>; onError: "skip" | "block" };
  log: LogLevel;
  logFormat: LogFormat;
  maxBodyMB: number;
  sidecar: SidecarOptions;
  /** Config file that was loaded, if any. */
  source?: string;
}

export const DEFAULT_ALLOW_VALUES = [
  "Hồ Chí Minh",
  "Ho Chi Minh",
  "HO CHI MINH",
  "Hà Nội",
  "Thái Bình",
  "Thái Nguyên",
  "Hà Giang",
  "Hà Nam",
  "Hà Tĩnh",
  "Lâm Đồng",
  "Đồng Nai",
  "Đồng Tháp",
  "Hồ Gươm",
  "Hồ Tây",
  "git@github.com",
  "git@gitlab.com",
  "git@bitbucket.org",
  "git@ssh.dev.azure.com",
];

export const DEFAULT_ALLOW_EMAIL_DOMAINS = [
  "anthropic.com",
  "example.com",
  "example.org",
  "example.net",
  "users.noreply.github.com",
  "noreply.github.com",
  "localhost",
  "test.invalid",
];

export const DEFAULT_NER_LABELS: Readonly<Record<string, string>> = {
  PERSON: "NAME",
  PER: "NAME",
  NAME: "NAME",
  FIRSTNAME: "NAME",
  LASTNAME: "NAME",
  FIRST_NAME: "NAME",
  LAST_NAME: "NAME",
  FULL_NAME: "NAME",
  PATIENT: "NAME",
  ADDRESS: "ADDRESS",
  STREET: "ADDRESS",
  STREET_ADDRESS: "ADDRESS",
  EMAIL: "EMAIL",
  PHONE: "PHONE",
  PHONENUMBER: "PHONE",
  PHONE_NUMBER: "PHONE",
  ACCOUNT_ID: "ACCOUNT",
  ACCOUNTNUMBER: "ACCOUNT",
  BANK_ACCOUNT: "ACCOUNT",
  BANK_ACCOUNT_NUMBER: "ACCOUNT",
  IDCARD: "ID",
  ID_NUMBER: "ID",
  ID_CARD_NUMBER: "ID",
  SSN: "ID",
  PASSPORT: "ID",
  BIRTHDATE: "DOB",
  DATE_OF_BIRTH: "DOB",
  DOB: "DOB",
};

const KNOWN_KEYS = new Set<keyof FileConfig>([
  "host",
  "port",
  "upstream",
  "caFile",
  "keyFile",
  "detectors",
  "restore",
  "allowlist",
  "extraKeys",
  "customPatterns",
  "sticky",
  "stickyMinLength",
  "guard",
  "media",
  "ocr",
  "cacheEntries",
  "actions",
  "ner",
  "log",
  "logFormat",
  "maxBodyMB",
  "sidecar",
  "$schema",
]);

export class ConfigError extends Error {}

type Env = Record<string, string | undefined>;

/**
 * Config file lookup: `--config`, then PII_PROXY_CONFIG, then ./pii-proxy.config.json,
 * then ~/.pii-proxy/config.json (what `pii-proxy setup` writes). Environment
 * variables PII_PROXY_* override file values.
 */
export function configPath(env: Env = process.env, path?: string): string | undefined {
  if (path) return path;
  if (env.PII_PROXY_CONFIG) return env.PII_PROXY_CONFIG;
  if (existsSync("pii-proxy.config.json")) return "pii-proxy.config.json";
  const home = paths(env).config;
  return existsSync(home) ? home : undefined;
}

export function loadConfig(env: Env = process.env, path?: string): Config {
  const file = configPath(env, path);
  let fc: FileConfig = {};
  if (file) {
    try {
      fc = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      throw new ConfigError(`cannot read config ${file}: ${(e as Error).message}`);
    }
  }
  return { ...resolveConfig(fc, env), source: file };
}

/** Validates a parsed config and applies defaults and environment overrides. */
export function resolveConfig(fc: FileConfig, env: Env = {}): Config {
  validate(fc);
  const caFile = env.PII_PROXY_CA_FILE ?? fc.caFile ?? env.NODE_EXTRA_CA_CERTS ?? undefined;
  if (caFile && !existsSync(caFile) && (env.PII_PROXY_CA_FILE || fc.caFile)) {
    throw new ConfigError(`caFile not found: ${caFile}`);
  }
  const t = fc.detectors ?? {};
  const detectors: DetectorOptions = {
    card: t.card ?? true,
    cccd: t.cccd ?? true,
    phone: t.phone ?? true,
    email: t.email ?? true,
    name: t.name ?? true,
    keys: t.keys ?? true,
    context: t.context ?? true,
    labels: t.labels ?? true,
    vehicleAndInsurance: t.vehicleAndInsurance ?? true,
    location: t.location ?? true,
    secrets: t.secrets ?? true,
    network: t.network ?? false,
    basicAttributes: t.basicAttributes ?? false,
    financial: t.financial ?? false,
    allowValues: new Set([...DEFAULT_ALLOW_VALUES, ...(fc.allowlist?.values ?? [])]),
    allowEmailDomains: new Set([...DEFAULT_ALLOW_EMAIL_DOMAINS, ...(fc.allowlist?.emailDomains ?? [])].map((d) => d.toLowerCase())),
    keyTypes: buildKeyTypes(fc.extraKeys ?? {}, { basicAttributes: t.basicAttributes ?? false, financial: t.financial ?? false }),
    customPatterns: (fc.customPatterns ?? []).map((p, i) => {
      const flags = [...new Set(`${p.flags ?? ""}g`)].join("");
      try {
        return { type: tokenLabel(p.type), re: new RegExp(p.pattern, flags), validate: p.validate };
      } catch (e) {
        throw new ConfigError(`customPatterns[${i}]: ${(e as Error).message}`);
      }
    }),
  };

  const n = fc.ner ?? {};
  const sidecarPort = Number(fc.sidecar?.port ?? 8790);
  if (!Number.isInteger(sidecarPort) || sidecarPort < 1 || sidecarPort > 65535)
    throw new ConfigError(`invalid sidecar.port: ${fc.sidecar?.port}`);
  const sidecarUrl = `http://127.0.0.1:${sidecarPort}`;
  const nerUrl = env.PII_PROXY_NER_URL ?? n.url ?? sidecarUrl;
  const nerOn = env.PII_PROXY_NER_URL ? true : (n.enabled ?? false);
  // not the generic PORT: shells for web development often export it (PORT=3000), and the
  // service (which does not see the shell) would then listen elsewhere than `setup` configured
  const upstream = (env.PII_PROXY_UPSTREAM ?? fc.upstream ?? "https://api.anthropic.com").replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]/.test(upstream)) throw new ConfigError(`upstream must be an http(s) URL: ${upstream}`);
  const port = Number(env.PII_PROXY_PORT ?? fc.port ?? 8788);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigError(`invalid port: ${port}`);
  const guard = (env.PII_PROXY_GUARD ?? fc.guard ?? "warn") as GuardMode;
  if (!["off", "warn", "block"].includes(guard)) throw new ConfigError(`guard must be off|warn|block, got ${guard}`);
  const media = (env.PII_PROXY_MEDIA ?? fc.media ?? "warn") as MediaMode;
  if (!["pass", "warn", "block", "redact"].includes(media)) throw new ConfigError(`media must be pass|warn|block|redact, got ${media}`);
  const ocrUrl = env.PII_PROXY_OCR_URL ?? fc.ocr?.url ?? sidecarUrl;
  try {
    new URL(ocrUrl);
  } catch {
    throw new ConfigError(`invalid ocr.url: ${ocrUrl}`);
  }
  const logFormat = (env.PII_PROXY_LOG_FORMAT ?? fc.logFormat ?? "text") as LogFormat;
  if (!["text", "json"].includes(logFormat)) throw new ConfigError(`logFormat must be text|json, got ${logFormat}`);
  const maxBodyMB = Number(fc.maxBodyMB ?? 256);
  if (!(maxBodyMB >= 1 && maxBodyMB <= 2048)) throw new ConfigError(`maxBodyMB must be 1..2048, got ${fc.maxBodyMB}`);
  const p = paths(env);
  const sidecarWanted = Boolean(nerOn || env.PII_PROXY_MEDIA === "redact" || fc.media === "redact");
  // An explicit ocr.url / ner.url elsewhere means the user runs their own sidecar: don't start ours.
  const externalSidecar = ocrUrl !== sidecarUrl || (nerOn && nerUrl !== sidecarUrl);
  const log = (env.PII_PROXY_LOG ?? fc.log ?? "info") as LogLevel;
  if (!["quiet", "info", "debug"].includes(log)) throw new ConfigError(`log must be quiet|info|debug, got ${log}`);

  return {
    host: env.PII_PROXY_HOST ?? fc.host ?? "127.0.0.1",
    port,
    upstream,
    caPem: caFile && existsSync(caFile) ? readFileSync(caFile, "utf8") : undefined,
    keyFile: env.PII_PROXY_KEY_FILE ?? fc.keyFile ?? paths(env).key,
    detectors,
    restore: { text: fc.restore?.text ?? true, toolInput: fc.restore?.toolInput ?? true },
    sticky: fc.sticky ?? true,
    stickyMinLength: fc.stickyMinLength ?? 6,
    guard,
    media,
    ocr: {
      url: ocrUrl,
      timeoutMs: fc.ocr?.timeoutMs ?? 120_000,
      cacheBytes: fc.ocr?.cacheBytes ?? 256 * 1024 * 1024,
      annotate: fc.ocr?.annotate ?? true,
    },
    cacheEntries: fc.cacheEntries ?? 20_000,
    actions: new Map(Object.entries(fc.actions ?? {}).map(([k, v]) => [tokenLabel(k), v])),
    ner:
      nerOn && nerUrl
        ? {
            url: nerUrl,
            timeoutMs: n.timeoutMs ?? 4000,
            threshold: n.threshold ?? 0.6,
            minChars: n.minChars ?? 3,
            maxChars: n.maxChars ?? 200_000,
            labelMap: n.labelMap ?? DEFAULT_NER_LABELS,
            scopes: new Set(n.scopes ?? ["user", "tool_result"]),
            onError: n.onError ?? "skip",
          }
        : undefined,
    log,
    logFormat,
    maxBodyMB,
    sidecar: {
      autostart: fc.sidecar?.autostart ?? (sidecarWanted && !externalSidecar && existsSync(p.venvPython) && existsSync(p.sidecarScript)),
      python: fc.sidecar?.python ?? p.venvPython,
      script: fc.sidecar?.script ?? p.sidecarScript,
      port: sidecarPort,
    },
  };
}

function validate(fc: FileConfig) {
  if (typeof fc !== "object" || fc === null || Array.isArray(fc)) throw new ConfigError("config must be a JSON object");
  const unknown = Object.keys(fc).filter((k) => !KNOWN_KEYS.has(k as keyof FileConfig));
  if (unknown.length) throw new ConfigError(`unknown config keys: ${unknown.join(", ")}`);
  if (fc.upstream !== undefined && !/^https?:\/\//.test(fc.upstream)) throw new ConfigError("upstream must be an http(s) URL");
  for (const [i, p] of (fc.customPatterns ?? []).entries()) {
    if (!p || typeof p.pattern !== "string" || typeof p.type !== "string") {
      throw new ConfigError(`customPatterns[${i}] needs "type" and "pattern"`);
    }
    if (p.validate !== undefined && p.validate !== "luhn") throw new ConfigError(`customPatterns[${i}].validate must be "luhn"`);
  }
  for (const [label, action] of Object.entries(fc.actions ?? {})) {
    if (!["token", "mask", "block"].includes(action)) throw new ConfigError(`actions.${label} must be token|mask|block`);
  }
}
