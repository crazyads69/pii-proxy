import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { rootCertificates } from "node:tls";
import pkg from "../../package.json" with { type: "json" };
import { type Config, loadConfig } from "../config";
import { claudeBaseUrl, claudeBaseUrlIn, claudeSettingsPath, claudeVersion, managedPolicy, proxyUrl } from "./claude";
import { paths } from "./paths";
import { serviceBinary, serviceControl, serviceInstalled } from "./service";
import { sidecarFilesCurrent, sidecarInstalled, tesseractHint, tesseractLangs } from "./sidecar";
import type { Check } from "./ui";
import { compareVersions, fetchRelease, installedBinary, readCa } from "./upgrade";

/** Cloudflare WARP / Zero Trust root, as installed by the WARP client. */
export function cloudflareCert(): string | undefined {
  const candidates =
    process.platform === "darwin"
      ? ["/Library/Application Support/Cloudflare/installed_cert.pem"]
      : process.platform === "win32"
        ? ["C:\\ProgramData\\Cloudflare\\installed_cert.pem"]
        : ["/usr/local/share/ca-certificates/managed-warp.pem", "/etc/ssl/certs/managed-warp.pem"];
  return candidates.find((p) => existsSync(p));
}

async function upstreamReachable(cfg: Config): Promise<Check> {
  try {
    const r = await fetch(`${cfg.upstream}/v1/models`, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
      ...(cfg.caPem ? { tls: { ca: [...rootCertificates, cfg.caPem] } } : {}),
    } as RequestInit);
    // 401 without a key is the expected answer: TLS and routing work
    return { level: "ok", name: "upstream reachable", detail: `${cfg.upstream} → HTTP ${r.status}` };
  } catch (e) {
    const msg = (e as Error).message;
    const tls = /certificate|self.signed|UNABLE_TO_GET_ISSUER|issuer/i.test(msg);
    const cf = cloudflareCert();
    return {
      level: "fail",
      name: "upstream reachable",
      detail: msg,
      fix: tls
        ? `TLS inspection: set "caFile" in your config${cf ? ` to "${cf}"` : " to your corporate root CA (PEM)"}`
        : "check network/VPN (Cloudflare WARP connected?)",
    };
  }
}

async function proxyHealth(cfg: Config): Promise<{ check: Check; health?: Record<string, any> }> {
  const url = proxyUrl(cfg);
  try {
    const r = await fetch(`${url}/__pii-proxy/health`, { signal: AbortSignal.timeout(2000) });
    const h = (await r.json()) as Record<string, any>;
    if (h.version && h.version !== pkg.version) {
      return {
        health: h,
        check: {
          level: "warn",
          name: "proxy running",
          detail: `${url}, version ${h.version} (binary is ${pkg.version})`,
          fix: "pii-proxy service restart",
        },
      };
    }
    return {
      health: h,
      check: {
        level: r.ok ? "ok" : "warn",
        name: "proxy running",
        detail: `${url}, up ${h.uptimeS ?? "?"} s, ${h.requests ?? 0} requests`,
      },
    };
  } catch {
    return {
      check: {
        level: "fail",
        name: "proxy running",
        detail: `nothing answers at ${url}`,
        fix: serviceInstalled()
          ? "pii-proxy service start   (logs: pii-proxy service logs)"
          : "pii-proxy service install   (or run `pii-proxy serve`)",
      },
    };
  }
}

export async function doctor(opts: { configPath?: string; offline?: boolean } = {}): Promise<Check[]> {
  const out: Check[] = [];
  const bin = installedBinary();
  out.push({ level: "info", name: `pii-proxy ${pkg.version}`, detail: bin ?? `${process.execPath} (development)` });

  let cfg: Config;
  try {
    cfg = loadConfig(process.env, opts.configPath);
    out.push({ level: "ok", name: "config", detail: cfg.source ?? "defaults (no config file)" });
  } catch (e) {
    out.push({ level: "fail", name: "config", detail: (e as Error).message, fix: "pii-proxy setup   (or fix the file)" });
    return out;
  }

  if (!opts.offline) {
    try {
      const rel = await fetchRelease({ caPem: cfg.caPem ?? readCa(cloudflareCert()) });
      out.push(
        compareVersions(rel.version, pkg.version) > 0
          ? { level: "warn", name: "update available", detail: `${pkg.version} → ${rel.version}`, fix: "pii-proxy upgrade" }
          : { level: "ok", name: "up to date", detail: `latest release ${rel.version}` },
      );
    } catch (e) {
      out.push({ level: "info", name: "update check skipped", detail: (e as Error).message });
    }
  }

  if (existsSync(cfg.keyFile)) {
    const mode = statSync(cfg.keyFile).mode & 0o777;
    out.push(
      mode & 0o077 && process.platform !== "win32"
        ? { level: "warn", name: "token key", detail: `${cfg.keyFile} is mode ${mode.toString(8)}`, fix: `chmod 600 "${cfg.keyFile}"` }
        : { level: "ok", name: "token key", detail: cfg.keyFile },
    );
  } else out.push({ level: "info", name: "token key", detail: `will be created at ${cfg.keyFile}` });

  const cf = cloudflareCert();
  if (cf && !cfg.caPem) {
    out.push({
      level: "warn",
      name: "Cloudflare root CA",
      detail: `found ${cf} but caFile is not set`,
      fix: `set "caFile": "${cf}" in ${cfg.source ?? paths().config}`,
    });
  } else if (cfg.caPem) out.push({ level: "ok", name: "extra root CA", detail: "loaded" });

  out.push(await upstreamReachable(cfg));
  const { check, health } = await proxyHealth(cfg);
  out.push(check);

  // ---- Claude Code
  const ver = claudeVersion();
  out.push(
    ver ? { level: "ok", name: "Claude Code", detail: ver } : { level: "warn", name: "Claude Code", detail: "`claude` not on PATH" },
  );
  const want = proxyUrl(cfg);
  const inSettings = claudeBaseUrl();
  if (inSettings === want) out.push({ level: "ok", name: "Claude Code → proxy", detail: `${claudeSettingsPath()} env.ANTHROPIC_BASE_URL` });
  else {
    out.push({
      level: "warn",
      name: "Claude Code → proxy",
      detail: inSettings ? `settings point to ${inSettings}` : `ANTHROPIC_BASE_URL not set in ${claudeSettingsPath()}`,
      fix: "pii-proxy setup --claude-only   (or run Claude via `pii-proxy claude`)",
    });
  }
  // a settings-file env value beats a shell export, so the shell only matters without one
  if (!inSettings && process.env.ANTHROPIC_BASE_URL && process.env.ANTHROPIC_BASE_URL !== want) {
    out.push({
      level: "warn",
      name: "shell ANTHROPIC_BASE_URL",
      detail: process.env.ANTHROPIC_BASE_URL,
      fix: "unset it or point it at the proxy",
    });
  }
  // project and local settings outrank the user settings file in this directory
  for (const f of [join(process.cwd(), ".claude", "settings.json"), join(process.cwd(), ".claude", "settings.local.json")]) {
    const v = claudeBaseUrlIn(f);
    if (v && v !== want) {
      out.push({
        level: "warn",
        name: "project settings",
        detail: `${f} sets ANTHROPIC_BASE_URL=${v}, which overrides your user settings in this project`,
        fix: "remove it there, or run Claude via `pii-proxy claude` (its --settings wins over project settings)",
      });
    }
  }
  const policy = managedPolicy();
  if (policy.allowedProviders && !policy.allowedProviders.includes("customEndpoint")) {
    out.push({
      level: "fail",
      name: "managed policy",
      detail: `allowedProviders=${JSON.stringify(policy.allowedProviders)} in ${policy.files.join(", ")}`,
      fix: 'Claude Code refuses a custom ANTHROPIC_BASE_URL on this machine; ask IT to allow "customEndpoint"',
    });
  } else if (policy.pinnedBaseUrl && policy.pinnedBaseUrl !== want) {
    out.push({
      level: "fail",
      name: "managed policy",
      detail: `ANTHROPIC_BASE_URL pinned to ${policy.pinnedBaseUrl}`,
      fix: "the managed value wins; ask IT",
    });
  } else if (policy.files.length) out.push({ level: "ok", name: "managed policy", detail: "allows a custom endpoint" });

  // ---- sidecar
  const needSidecar = cfg.media === "redact" || Boolean(cfg.ner);
  if (needSidecar || sidecarInstalled()) {
    if (!sidecarInstalled()) {
      out.push({
        level: "fail",
        name: "sidecar installed",
        detail: "media=redact or NER enabled, but no sidecar",
        fix: "pii-proxy sidecar setup",
      });
    } else {
      out.push(
        sidecarFilesCurrent()
          ? { level: "ok", name: "sidecar installed", detail: paths().venv }
          : { level: "warn", name: "sidecar installed", detail: "files are from another version", fix: "pii-proxy sidecar setup" },
      );
    }
    const langs = tesseractLangs();
    out.push(
      !langs
        ? { level: cfg.media === "redact" ? "fail" : "warn", name: "tesseract", detail: "not found", fix: tesseractHint() }
        : langs.includes("vie")
          ? { level: "ok", name: "tesseract", detail: `languages: ${langs.filter((l) => l === "vie" || l === "eng").join(", ")}` }
          : { level: "fail", name: "tesseract", detail: "no Vietnamese data", fix: tesseractHint() },
    );
    const sc = health?.sidecar as { ok?: boolean; ner?: string; ocr?: string } | undefined;
    if (sc)
      out.push(
        sc.ok
          ? { level: "ok", name: "sidecar running", detail: `NER ${sc.ner}, OCR ${sc.ocr}` }
          : { level: "fail", name: "sidecar running", detail: "not reachable", fix: "pii-proxy service logs" },
      );
  }

  // ---- service
  if (serviceInstalled()) {
    const st = serviceControl("status");
    const sb = serviceBinary();
    out.push({ level: st.ok ? "ok" : "fail", name: "service", detail: st.out, fix: "pii-proxy service restart; pii-proxy service logs" });
    if (bin && sb && sb !== bin)
      out.push({ level: "warn", name: "service binary", detail: `service runs ${sb}`, fix: "pii-proxy service install" });
  } else out.push({ level: "info", name: "service", detail: "not installed (pii-proxy service install)" });
  return out;
}
