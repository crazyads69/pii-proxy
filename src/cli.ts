#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import pkg from "../package.json" with { type: "json" };
import { type Args, parseArgs, str } from "./cli/args";
import { proxyUrl, runClaude } from "./cli/claude";
import { doctor } from "./cli/doctor";
import { paths } from "./cli/paths";
import { installService, logsCommand, platform, serviceControl, serviceInstalled, uninstallService } from "./cli/service";
import { setup, uninstall } from "./cli/setup";
import { setupSidecar, sidecarInstalled } from "./cli/sidecar";
import { bold, dim, green, printCheck, red, step, yellow } from "./cli/ui";
import { compareVersions, fetchRelease, installedBinary, readCa, rollback, upgradeBinary } from "./cli/upgrade";
import { ConfigError, configPath, loadConfig } from "./config";
import { NerClient } from "./ner/client";
import { PortInUseError, startProxy } from "./proxy/server";
import { Redactor } from "./redact/redactor";
import { Vault } from "./vault";

const HELP = `${bold(`pii-proxy ${pkg.version}`)} — local PII/secret-redacting proxy for Claude Code

${bold("Getting started")}
  setup [--no-sidecar] [--no-service] [--no-claude] [--port N] [--ca auto|<pem>|none] [--force]
                         config + token key + OCR/NER sidecar + background service + Claude Code settings
  doctor [--offline]     check everything and print how to fix what is wrong
  status                 one-line state of the proxy, service and sidecar

${bold("Run")}
  serve                  run the proxy in the foreground (what the service runs)
  claude [-- args]       run Claude Code through the proxy (starts one if none is running)
  scan <file|->          print text as the model would see it

${bold("Service")}  (macOS LaunchAgent / Linux systemd --user)
  service install|uninstall|start|stop|restart|status|logs [-f]

${bold("Sidecar")}  (OCR for images/PDFs, Vietnamese NER; python3 + tesseract)
  sidecar setup [--python <exe>] [--extra]    sidecar status

${bold("Maintenance")}
  upgrade [--check] [--version X.Y.Z] [--require-attestation] [--skip-attestation]
  upgrade --rollback     go back to the previous binary
  config path|show       which config file is used / the resolved settings
  uninstall [--purge]    remove service, Claude Code setting and binary (--purge: also ~/.pii-proxy)
  version | help

Options: --config <file> (or PII_PROXY_CONFIG). Docs: https://github.com/crazyads69/pii-proxy/wiki`;

async function scan(file: string | undefined, config?: string) {
  const cfg = loadConfig(process.env, config);
  const vault = new Vault(Vault.loadOrCreateKey(cfg.keyFile), { stickyMinLength: cfg.stickyMinLength });
  const redactor = new Redactor(vault, {
    detectors: cfg.detectors,
    sticky: cfg.sticky,
    cacheEntries: 0,
    actions: cfg.actions,
    ner: cfg.ner ? { client: new NerClient(cfg.ner), scopes: new Set(["user"]), onError: "skip" } : undefined,
  });
  const input = file && file !== "-" ? readFileSync(file, "utf8") : await Bun.stdin.text();
  const { text, result } = await redactor.redactString(input);
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
  const counts =
    Object.entries(result.counts)
      .map(([k, v]) => `${k}=${v}`)
      .join(" ") || "nothing found";
  console.error(`[pii-proxy scan] ${counts}${result.nerError ? ` (NER error: ${result.nerError})` : ""}`);
}

function serve(config?: string) {
  const cfg = loadConfig(process.env, config);
  const proxy = startProxy(cfg);
  let stopping = false;
  const shutdown = (sig: string) => {
    if (stopping) process.exit(1); // second signal: give up waiting
    stopping = true;
    console.error(`[pii-proxy] ${sig}: finishing in-flight requests (up to 10 s)`);
    proxy.stop(10_000).then(() => process.exit(0));
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

async function status(config?: string) {
  const cfg = loadConfig(process.env, config);
  const url = proxyUrl(cfg);
  let line = `${red("●")} proxy not running at ${url}`;
  try {
    const r = await fetch(`${url}/__pii-proxy/health`, { signal: AbortSignal.timeout(2000) });
    const h = (await r.json()) as Record<string, any>;
    line = `${r.ok ? green("●") : yellow("●")} proxy ${h.version} at ${url}, up ${h.uptimeS} s, ${h.requests} requests (${h.redacted} redacted, ${h.blocked} blocked)`;
    if (h.sidecar)
      line += `\n${h.sidecar.ok ? green("●") : red("●")} sidecar ${h.sidecar.ok ? `${h.sidecar.ocr}, NER ${h.sidecar.ner}` : "not reachable"}`;
  } catch {}
  console.log(line);
  if (serviceInstalled()) console.log(`${dim("service:")} ${serviceControl("status").out}`);
}

async function service(a: Args) {
  const action = a._[1];
  const bin = installedBinary();
  switch (action) {
    case "install": {
      if (!bin) throw new Error("not an installed binary; build or install it first");
      console.log(`installed ${installService(bin)}`);
      return;
    }
    case "uninstall":
      console.log(uninstallService() ? "service removed" : "no service installed");
      return;
    case "start":
    case "stop":
    case "restart":
    case "status": {
      if (!serviceInstalled()) throw new Error("no service installed (pii-proxy service install)");
      const r = serviceControl(action);
      console.log(r.out || (r.ok ? "ok" : "failed"));
      if (!r.ok && action !== "status") process.exitCode = 1;
      return;
    }
    case "logs": {
      const [cmd, args] = logsCommand(Boolean(a.flags.f || a.flags.follow));
      spawnSync(cmd, args, { stdio: "inherit" });
      return;
    }
    default:
      throw new Error(`usage: pii-proxy service install|uninstall|start|stop|restart|status|logs (${platform()})`);
  }
}

async function upgrade(a: Args, config?: string) {
  if (a.flags.rollback) {
    console.log(`rolled back to ${rollback()}`);
    if (serviceInstalled()) serviceControl("restart");
    return;
  }
  let caPem: string | undefined;
  try {
    caPem = loadConfig(process.env, config).caPem;
  } catch {}
  // same CA for the API call and the downloads (TLS inspection)
  caPem ??= readCa(process.env.PII_PROXY_CA_FILE ?? process.env.NODE_EXTRA_CA_CERTS);
  const rel = await fetchRelease({ version: str(a.flags.version), caPem });
  const newer = compareVersions(rel.version, pkg.version) > 0;
  if (a.flags.check) {
    console.log(newer ? `${pkg.version} → ${rel.version} available: ${rel.url}` : `up to date (${pkg.version}, latest ${rel.version})`);
    if (newer) process.exitCode = 10;
    return;
  }
  if (!newer && !a.flags.version) {
    console.log(`already up to date (${pkg.version})`);
    return;
  }
  step(`downloading ${rel.tag} (${rel.url})`);
  const r = await upgradeBinary(rel, {
    caPem,
    requireAttestation: Boolean(a.flags["require-attestation"]),
    skipAttestation: Boolean(a.flags["skip-attestation"]),
  });
  step(`checksum ok, attestation ${r.attestation}`);
  step(`${r.path}: ${r.from} → ${r.to} ${dim("(previous kept as .old; pii-proxy upgrade --rollback)")}`);
  // let the new binary refresh what it embeds (sidecar files/requirements), then restart
  if (sidecarInstalled()) {
    const s = spawnSync(r.path, ["sidecar", "setup", "--quiet"], { stdio: "inherit" });
    if (s.status !== 0) console.log(yellow("! sidecar refresh failed; run `pii-proxy sidecar setup`"));
  }
  if (serviceInstalled()) {
    const st = serviceControl("restart");
    step(st.ok ? "service restarted" : yellow(`service restart: ${st.out}`));
  }
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  const config = str(a.flags.config);
  if (a.flags.version && !a._.length) {
    console.log(pkg.version);
    return;
  }
  const cmd = a._[0] ?? (a.flags.help ? "help" : "serve");
  switch (cmd) {
    case "serve":
      return serve(config);
    case "claude":
      process.exitCode = await runClaude([...a._.slice(1), ...a.rest], config);
      return;
    case "scan":
      return scan(a._[1], config);
    case "setup":
      if (a.flags["claude-only"]) return setup({ sidecar: false, service: false, claude: true });
      await setup({
        port: a.flags.port ? Number(a.flags.port) : undefined,
        sidecar: typeof a.flags.sidecar === "boolean" ? a.flags.sidecar : undefined,
        service: a.flags.service !== false,
        claude: a.flags.claude !== false,
        ca: str(a.flags.ca),
        force: Boolean(a.flags.force),
      });
      console.log(`\n${green("done.")} Next: ${bold("pii-proxy doctor")}, then use ${bold("claude")} as usual.`);
      return;
    case "doctor": {
      const checks = await doctor({ configPath: config, offline: Boolean(a.flags.offline) });
      if (a.flags.json) console.log(JSON.stringify(checks, null, 2));
      else for (const c of checks) printCheck(c);
      if (checks.some((c) => c.level === "fail")) process.exitCode = 1;
      return;
    }
    case "status":
      return status(config);
    case "service":
      return service(a);
    case "sidecar":
      if (a._[1] === "setup") {
        const { warnings } = setupSidecar({ python: str(a.flags.python), extra: Boolean(a.flags.extra), quiet: Boolean(a.flags.quiet) });
        for (const w of warnings) console.log(`${yellow("!")} ${w}`);
        if (!a.flags.quiet) console.log(`${green("sidecar ready.")} ${dim("Restart the proxy to pick it up: pii-proxy service restart")}`);
        return;
      }
      if (a._[1] === "status") {
        const cfg = loadConfig(process.env, config);
        const r = await fetch(`http://127.0.0.1:${cfg.sidecar.port}/health`, { signal: AbortSignal.timeout(2000) }).catch(() => undefined);
        console.log(
          r?.ok
            ? JSON.stringify(await r.json())
            : `not running on 127.0.0.1:${cfg.sidecar.port}${sidecarInstalled() ? "" : " (not installed: pii-proxy sidecar setup)"}`,
        );
        return;
      }
      throw new Error("usage: pii-proxy sidecar setup|status");
    case "upgrade":
      return upgrade(a, config);
    case "uninstall":
      for (const d of uninstall({ purge: Boolean(a.flags.purge) })) step(d);
      return;
    case "config":
      if (a._[1] === "path") console.log(configPath(process.env, config) ?? `(none; defaults; setup writes ${paths().config})`);
      else if (a._[1] === "show") {
        const cfg = loadConfig(process.env, config);
        const { caPem, detectors, actions, ...rest } = cfg;
        const { allowValues, allowEmailDomains, keyTypes, customPatterns, ...toggles } = detectors;
        console.log(
          JSON.stringify(
            {
              ...rest,
              caPem: caPem ? "(loaded)" : undefined,
              detectors: toggles,
              customPatterns: customPatterns.length,
              allowValues: allowValues.size,
              actions: Object.fromEntries(actions),
            },
            null,
            2,
          ),
        );
      } else throw new Error("usage: pii-proxy config path|show");
      return;
    case "version":
      console.log(pkg.version);
      return;
    case "help":
      console.log(HELP);
      return;
    default:
      console.error(HELP);
      process.exit(2);
  }
}

main().catch((e) => {
  const msg = e instanceof ConfigError ? `config error: ${e.message}` : e instanceof PortInUseError ? e.message : (e as Error).message;
  console.error(`${red("error:")} ${msg}`);
  if (process.env.PII_PROXY_DEBUG) console.error(e);
  process.exit(1);
});
