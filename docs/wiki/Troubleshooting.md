# Troubleshooting

Start with `pii-proxy doctor` — every failing check prints its fix.

| Symptom | Cause | Fix |
|---|---|---|
| Claude Code still blocked by the DLP | Claude Code is not using the proxy | `/status` in Claude Code must show `Anthropic base URL: http://127.0.0.1:8788`; run `pii-proxy setup --claude-only`; a shell `ANTHROPIC_BASE_URL` pointing elsewhere is reported by `doctor` |
| … still blocked, `/status` is right | a value the detectors miss | `pii-proxy scan` the content; add the DLP's regex to `customPatterns`; [report it](https://github.com/crazyads69/pii-proxy/issues/new?template=detection.yml) with a **synthetic** sample |
| … blocked after reading a screenshot/PDF | `media` is `warn`/`pass`, or OCR missed it | `media: "redact"` + sidecar, or `media: "block"` |
| `HTTP 503 … OCR sidecar unreachable` | sidecar not installed/running | `pii-proxy sidecar setup`, `pii-proxy service restart`, `pii-proxy service logs` |
| `error: port 8788 … already in use` | a proxy is already running (service + manual `serve`) | `pii-proxy status`; stop one; or change `port` and re-run `setup --claude-only` |
| `upstream reachable ✘ … certificate` | Cloudflare WARP TLS inspection | set `caFile` (doctor prints the path) |
| `managed policy ✘ allowedProviders` | your organization forbids custom endpoints | only IT can change it |
| `400 pii-proxy: request contains CARD, which is configured as "block"` | `actions` says block | remove the value from the conversation (or `/clear`), or change the action |
| `400 … in fields that cannot be redacted` | `guard: block` found PII in tool definitions | fix the MCP server's tool description or set `guard: warn` |
| Prompt cache misses every turn | `hmac.key` changes (e.g. `PII_PROXY_HOME` differs between runs) | keep one key; check `pii-proxy config show` |
| Tokens (`PII_…`) appear in files Claude wrote | `restore.toolInput: false`, or `mask` action | default config restores |
| `attestation skipped (gh not logged in)` | `gh attestation verify` needs a GitHub login | `gh auth login` (or `GH_TOKEN`), then upgrade again if you want the check |
| Blocked only in one repository; `/status` there shows another base URL | that repository's `.claude/settings.json` or `.claude/settings.local.json` sets `env.ANTHROPIC_BASE_URL` (it outranks your user settings) | remove it there, or use `pii-proxy claude`; `pii-proxy doctor` run in the repository reports it |
| `pii-proxy upgrade`: `gh attestation verify failed` | release not attested yet, or `gh` cannot reach Sigstore (proxy/firewall) | check the release page; `--skip-attestation` only if you trust the source |
| `upgrade`: `installed with Homebrew` | binary is managed by brew | `brew upgrade pii-proxy` |
| macOS: `killed: 9` when running the binary | unsigned binary on Apple silicon | `codesign --force --sign - ~/.local/bin/pii-proxy` (installer/upgrader do this) |
| Linux: `service not installed: … Failed to connect to bus` | no systemd user session | `loginctl enable-linger $USER`, or run `pii-proxy serve` yourself |
| `pip install failed` during sidecar setup | TLS inspection for PyPI | `PIP_CERT=/path/to/root.pem pii-proxy sidecar setup` |
| `tesseract has no Vietnamese data` | missing language pack | `brew install tesseract-lang` / `apt install tesseract-ocr-vie` |
| Claude Code `Remote Control` unavailable | Claude Code disables it with a custom base URL | expected |

## Collecting information for a bug report

```bash
pii-proxy doctor --json        # versions and paths, no content
pii-proxy service logs | tail -50
PII_PROXY_DEBUG=1 pii-proxy <command>   # stack traces for CLI errors
```
