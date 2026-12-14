# Claude Code Integration

## How Claude Code is pointed at the proxy

`pii-proxy setup` adds one key to your **user** settings file:

```json
// ~/.claude/settings.json
{ "env": { "ANTHROPIC_BASE_URL": "http://127.0.0.1:8788" } }
```

Why the settings file rather than a shell `export`: per the Claude Code docs, a settings-file `env` value applies over a shell export and also reaches background agents. Other keys in the file are kept, a timestamped backup is written next to it, and `pii-proxy uninstall` removes the key only if it still points at the proxy.

Precedence, highest first (checked with Claude Code 2.1.346): managed settings → `--settings` on the command line → the project's `.claude/settings.local.json` → the project's `.claude/settings.json` → `~/.claude/settings.json` → the shell environment. So a repository whose `.claude/settings*.json` sets `env.ANTHROPIC_BASE_URL` bypasses the proxy in that repository; `pii-proxy doctor`, run inside the project, warns about it.

Check inside Claude Code with `/status`: the `Anthropic base URL` line must show the proxy.

### Authentication

Nothing changes: pii-proxy needs no credential of its own. Your claude.ai login (subscription) or API key keeps working, because the proxy forwards `Authorization`, `x-api-key`, every `anthropic-*` and `x-claude-code-*` header unchanged.

### Other surfaces

| Surface | How |
|---|---|
| CLI | settings file (above), or `pii-proxy claude` |
| VS Code extension | reads the same settings file; or add `ANTHROPIC_BASE_URL` to `claudeCode.environmentVariables` |
| Claude Desktop app | uses its own third-party inference configuration, not `settings.json` — not covered |
| GitHub Actions / Agent SDK | set `ANTHROPIC_BASE_URL` in the job/process environment and run `pii-proxy serve` in the job |

### `pii-proxy claude`

Runs `claude` with `--settings '{"env":{"ANTHROPIC_BASE_URL":"<proxy>"}}'` (and the same variable in its environment). `--settings` outranks every settings file except managed policy, so this works even where a user or project settings file names another base URL. If no proxy answers on the configured port, it starts one inside the same process for the session and stops it afterwards. Arguments after `--` go to Claude Code; if you pass your own `--settings`, it is used instead and must not set another base URL:

```bash
pii-proxy claude -- --model claude-opus-5-5 -p "explain tests/fixtures/customers.json"
```

## What the proxy guarantees to Claude Code

pii-proxy follows the Claude Code gateway compatibility guide:

- **Endpoints**: `POST /v1/messages` and `/v1/messages/count_tokens` are redacted; everything else (`/v1/models`, `HEAD /api/hello`, …) is passed through. Query strings (`?beta=true`) are kept. Redirects are never followed.
- **Headers**: `anthropic-beta`, `anthropic-version` and all `x-claude-code-*` headers forwarded verbatim; response headers (including `anthropic-ratelimit-unified-*`) returned unchanged.
- **Body**: only string *values* inside prompt content change. Unknown fields, `cache_control`, block-form content, `role: "system"` entries, `safeguards`, `output_config`, tool definitions and tool-use IDs are untouched. `thinking` / `redacted_thinking` blocks (signed) are never modified. The first `system` block (attribution header) stays first and unchanged.
- **Streaming**: SSE events are passed through in order; `ping` events are not buffered (Claude Code's idle watchdog relies on them); `text_delta` and `input_json_delta` are restored even when a token is split across deltas; `safeguard_results` and unknown events pass unchanged.
- **Errors** from the upstream are returned unmodified so Claude Code's retry logic works.
- **Prompt cache**: redaction is deterministic, so every turn re-sends byte-identical earlier messages (also after a proxy restart).

## Corporate networks

### Cloudflare WARP / Zero Trust TLS inspection

Bun's `fetch` does not read `NODE_EXTRA_CA_CERTS` from the system; the proxy loads `caFile` itself and adds it to the default roots. `setup` sets it automatically when the WARP root is installed:

| OS | Cloudflare root |
|---|---|
| macOS | `/Library/Application Support/Cloudflare/installed_cert.pem` |
| Windows | `C:\ProgramData\Cloudflare\installed_cert.pem` |

`doctor` reports a TLS failure with the exact fix.

### Managed settings that block a local proxy

Organizations can stop Claude Code from using any custom endpoint. `doctor` reads the managed settings files (`/Library/Application Support/ClaudeCode/`, `/etc/claude-code/`, `C:\Program Files\ClaudeCode\`, including `managed-settings.d/`) and reports:

- `allowedProviders` without `"customEndpoint"` → Claude Code refuses `ANTHROPIC_BASE_URL` (v2.1.285+);
- a managed `env.ANTHROPIC_BASE_URL` → it wins over your settings.

Both need your IT/security team; there is no client-side workaround, by design.

### Features that are unavailable with a custom base URL

These are Claude Code behaviours, not pii-proxy limitations: **Remote Control** is disabled while `ANTHROPIC_BASE_URL` points at a non-Anthropic host, and the organization policy line in `/status` reads `not fetched with a custom ANTHROPIC_BASE_URL`.

## Telling your security team

Suggested summary:

> pii-proxy runs on 127.0.0.1 only. It replaces personal data and credentials in Claude Code requests with random-looking letter tokens before they reach the DLP, keeps the mapping in memory only, and writes no content to disk or logs. It does not disable or bypass the DLP: anything it misses is still inspected and blocked as before.
