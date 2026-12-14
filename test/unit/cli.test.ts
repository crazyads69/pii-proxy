import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import schema from "../../schema/pii-proxy.schema.json" with { type: "json" };
import { parseArgs } from "../../src/cli/args";
import { configureClaude, managedPolicy, proxyUrl, unconfigureClaude } from "../../src/cli/claude";
import { renderPlist, renderUnit } from "../../src/cli/service";
import { defaultConfig } from "../../src/cli/setup";
import { assetName, compareVersions, parseSums } from "../../src/cli/upgrade";
import { resolveConfig } from "../../src/config";

const dir = mkdtempSync(join(tmpdir(), "pii-cli-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("args", () => {
  test("flags, values, negation, passthrough", () => {
    const a = parseArgs(["setup", "--no-sidecar", "--port", "9000", "--ca=none", "-y", "--", "-p", "hi"]);
    expect(a._).toEqual(["setup"]);
    expect(a.flags).toEqual({ sidecar: false, port: "9000", ca: "none", yes: true });
    expect(a.rest).toEqual(["-p", "hi"]);
  });
});

describe("upgrade helpers", () => {
  test("semver compare", () => {
    expect(compareVersions("0.10.0", "0.9.9")).toBe(1);
    expect(compareVersions("v1.2.3", "1.2.3")).toBe(0);
    expect(compareVersions("1.2.3-rc.1", "1.2.3")).toBe(-1);
    expect(compareVersions("1.2.3", "1.3.0")).toBe(-1);
  });
  test("asset names", () => {
    expect(assetName("darwin", "arm64", false)).toBe("pii-proxy-darwin-arm64");
    expect(assetName("linux", "x64", true)).toBe("pii-proxy-linux-x64-musl");
    expect(assetName("win32", "x64", false)).toBe("pii-proxy-windows-x64.exe");
  });
  test("SHA256SUMS parsing (GNU and BSD binary-mode)", () => {
    const h = "a".repeat(64);
    const m = parseSums(`${h}  pii-proxy-linux-x64\n${"b".repeat(64)} *dist/pii-proxy-windows-x64.exe\nbad line\n`);
    expect(m.get("pii-proxy-linux-x64")).toBe(h);
    expect(m.get("pii-proxy-windows-x64.exe")).toBe("b".repeat(64));
  });
});

describe("Claude Code settings", () => {
  const env = { CLAUDE_CONFIG_DIR: join(dir, "claude") };
  test("adds the base URL, keeps everything else, backs up, and removes only its own value", () => {
    mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
    const file = join(env.CLAUDE_CONFIG_DIR, "settings.json");
    writeFileSync(file, JSON.stringify({ theme: "dark", env: { FOO: "1" }, permissions: { allow: ["Bash(ls)"] } }));
    const c = configureClaude("http://127.0.0.1:8788", env);
    expect(c.changed).toBe(true);
    expect(c.backup && existsSync(c.backup)).toBe(true);
    const s = JSON.parse(readFileSync(file, "utf8"));
    expect(s).toEqual({
      theme: "dark",
      env: { FOO: "1", ANTHROPIC_BASE_URL: "http://127.0.0.1:8788" },
      permissions: { allow: ["Bash(ls)"] },
    });
    expect(configureClaude("http://127.0.0.1:8788", env).changed).toBe(false);
    expect(unconfigureClaude("http://other:1", env).changed).toBe(false);
    expect(unconfigureClaude("http://127.0.0.1:8788", env).changed).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8")).env).toEqual({ FOO: "1" });
  });
  test("refuses to rewrite a broken settings file", () => {
    const e2 = { CLAUDE_CONFIG_DIR: join(dir, "broken") };
    mkdirSync(e2.CLAUDE_CONFIG_DIR, { recursive: true });
    writeFileSync(join(e2.CLAUDE_CONFIG_DIR, "settings.json"), "{ nope");
    expect(() => configureClaude("http://127.0.0.1:8788", e2)).toThrow("not valid JSON");
  });
  test("managed policy: allowedProviders and a pinned base URL", () => {
    const m = join(dir, "managed");
    mkdirSync(join(m, "managed-settings.d"), { recursive: true });
    writeFileSync(join(m, "managed-settings.json"), JSON.stringify({ allowedProviders: ["anthropic"] }));
    writeFileSync(join(m, "managed-settings.d", "20-gw.json"), JSON.stringify({ env: { ANTHROPIC_BASE_URL: "https://gw.corp" } }));
    expect(managedPolicy(m)).toMatchObject({ allowedProviders: ["anthropic"], pinnedBaseUrl: "https://gw.corp" });
  });
  test("proxy URL never uses a wildcard host", () => {
    expect(proxyUrl({ host: "0.0.0.0", port: 1 })).toBe("http://127.0.0.1:1");
    expect(proxyUrl({ host: "::1", port: 2 })).toBe("http://[::1]:2");
  });
});

describe("service files", () => {
  test("launchd plist runs `serve` with KeepAlive and an escaped path", () => {
    const p = renderPlist("/Users/a&b/.local/bin/pii-proxy");
    expect(p).toContain("<string>/Users/a&amp;b/.local/bin/pii-proxy</string>");
    expect(p).toContain("<key>KeepAlive</key><true/>");
    expect(p).toContain("<string>serve</string>");
  });
  test("systemd unit restarts on failure and stops gracefully", () => {
    const u = renderUnit("/home/a b/.local/bin/pii-proxy");
    expect(u).toContain('ExecStart="/home/a b/.local/bin/pii-proxy" serve');
    expect(u).toContain("Restart=on-failure");
    expect(u).toContain("WantedBy=default.target");
  });
});

describe("config", () => {
  test("the config `setup` writes is valid", () => {
    const c = resolveConfig(defaultConfig({ port: 8788, sidecar: true }) as never);
    expect(c.media).toBe("redact");
    expect(c.ner?.url).toBe("http://127.0.0.1:8790");
  });
  test("the generic PORT variable (web dev shells) does not move the proxy; PII_PROXY_PORT does", () => {
    expect(resolveConfig({}, { PORT: "3000" }).port).toBe(8788);
    expect(resolveConfig({}, { PORT: "3000", PII_PROXY_PORT: "9000" }).port).toBe(9000);
  });
  test("an upstream from the environment is validated like one from the file", () => {
    expect(() => resolveConfig({}, { PII_PROXY_UPSTREAM: "api.anthropic.com" })).toThrow(/upstream must be an http/);
    expect(resolveConfig({}, { PII_PROXY_UPSTREAM: "http://127.0.0.1:8787/" }).upstream).toBe("http://127.0.0.1:8787");
  });
  test("sidecar autostart: on for an installed sidecar, off when ocr.url/ner.url point elsewhere", () => {
    const home = mkdtempSync(join(tmpdir(), "pii-home-"));
    mkdirSync(join(home, "venv", "bin"), { recursive: true });
    mkdirSync(join(home, "sidecar"), { recursive: true });
    writeFileSync(join(home, "venv", "bin", "python3"), "");
    writeFileSync(join(home, "sidecar", "server.py"), "");
    const env = { PII_PROXY_HOME: home, PII_PROXY_MEDIA: "redact" };
    expect(resolveConfig({}, env).sidecar.autostart).toBe(true);
    expect(resolveConfig({}, { ...env, PII_PROXY_OCR_URL: "http://127.0.0.1:9999" }).sidecar.autostart).toBe(false);
    expect(resolveConfig({ ner: { enabled: true, url: "http://127.0.0.1:9998" } }, { PII_PROXY_HOME: home }).sidecar.autostart).toBe(false);
    expect(resolveConfig({ sidecar: { autostart: true } }, { ...env, PII_PROXY_OCR_URL: "http://127.0.0.1:9999" }).sidecar.autostart).toBe(
      true,
    );
    expect(resolveConfig({}, { PII_PROXY_HOME: home }).sidecar.autostart).toBe(false);
    rmSync(home, { recursive: true, force: true });
  });
  test("the JSON schema covers every config key", () => {
    const keys = Object.keys(schema.properties).sort();
    for (const k of [
      "host",
      "port",
      "upstream",
      "caFile",
      "detectors",
      "media",
      "ocr",
      "ner",
      "sidecar",
      "logFormat",
      "maxBodyMB",
      "actions",
    ])
      expect(keys).toContain(k);
    // every key the schema allows is accepted by the validator, and vice versa
    expect(() => resolveConfig(Object.fromEntries(keys.filter((k) => k !== "caFile").map((k) => [k, undefined])) as never)).not.toThrow();
    expect(() => resolveConfig({ bogus: 1 } as never)).toThrow("unknown config keys");
  });
  test("sidecar and log options are validated", () => {
    expect(() => resolveConfig({ sidecar: { port: 70000 } })).toThrow("sidecar.port");
    expect(() => resolveConfig({ logFormat: "xml" as never })).toThrow("logFormat");
    expect(() => resolveConfig({ maxBodyMB: 0 })).toThrow("maxBodyMB");
  });
});
