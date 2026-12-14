# Operations

## Files

| Path | What | Keep? |
|---|---|---|
| `~/.local/bin/pii-proxy` | the binary (`.old` = previous version after an upgrade) | |
| `~/.pii-proxy/config.json` | config (mode 600) | yes |
| `~/.pii-proxy/hmac.key` | token key (mode 600). Same key → same tokens → prompt cache survives restarts | **back it up with your dotfiles if you move machines** |
| `~/.pii-proxy/sidecar/`, `~/.pii-proxy/venv/` | sidecar script and Python environment (re-created by `pii-proxy sidecar setup`) | |
| `~/.pii-proxy/logs/pii-proxy.log` | service log on macOS (Linux: journald) | |
| `~/Library/LaunchAgents/com.github.crazyads69.pii-proxy.plist` | macOS service | |
| `~/.config/systemd/user/pii-proxy.service` | Linux service | |

No file ever contains a real value: the value ↔ token map lives in memory only.

## Service

```bash
pii-proxy service install      # (setup does this) start now and at log-in, restart on failure
pii-proxy service status
pii-proxy service restart      # after editing the config
pii-proxy service stop | start
pii-proxy service logs [-f]
pii-proxy service uninstall
```

- macOS: a LaunchAgent in your GUI session (`launchctl bootstrap gui/$UID …`), `KeepAlive`, log in `~/.pii-proxy/logs/`.
- Linux: a systemd **user** unit, `Restart=on-failure`, logs in `journalctl --user -u pii-proxy`. To keep it running without a log-in session (servers, SSH): `loginctl enable-linger $USER`.
- No user session bus (containers): `setup` warns and you run `pii-proxy serve` yourself.

### Environment for the service

The service gets `PATH` (including `/opt/homebrew/bin` for Tesseract) and `PII_PROXY_HOME` if you set it. For other variables (for example `OCR_ENGINE`), put the setting in the config file when one exists, or edit the plist/unit (`EnvironmentVariables` / `Environment=`) and restart.

## Health and status

```bash
pii-proxy status
curl -s http://127.0.0.1:8788/__pii-proxy/health | jq
```

```json
{
  "ok": true, "version": "0.6.0", "pid": 4242, "uptimeS": 3600,
  "upstream": "https://api.anthropic.com", "config": "/Users/you/.pii-proxy/config.json",
  "media": "redact", "ner": true, "vault": 1834,
  "requests": 912, "redacted": 640, "blocked": 0,
  "sidecar": { "managed": true, "ok": true, "ner": "underthesea-crf (ner_crf_2017_10_12)", "ocr": "tesseract vie+eng" }
}
```

HTTP 503 means a required sidecar is down (requests with images would be refused).

## Logs

One line per request, never content:

```
[pii-proxy] /v1/messages main 200 redacted={NAME:3,PHONE:2} hits=14 media=1{NAME:1,PHONE:1} ocr=0 hits=1 2ms vault=211 3.1ms
```

`logFormat: "json"` gives one JSON object per line for log shippers. `log: "debug"` adds passthrough lines and sidecar timings.

## Upgrades

```bash
pii-proxy upgrade --check       # exit code 10 when a newer release exists
pii-proxy upgrade               # latest
pii-proxy upgrade --version 0.6.0
pii-proxy upgrade --rollback    # back to the previous binary
```

An upgrade:

1. downloads the asset for your OS/CPU and `SHA256SUMS`, verifies the checksum;
2. verifies the build provenance attestation with `gh` when it is installed and logged in (`--require-attestation` makes it mandatory, `--skip-attestation` skips it); with `gh` not logged in it reports `attestation skipped (gh not logged in)`;
3. ad-hoc signs on macOS and runs the new binary once (`version`) before switching;
4. swaps atomically, keeping `pii-proxy.old`;
5. lets the new binary refresh the sidecar files (and re-runs pip only if its requirements changed);
6. restarts the service.

Homebrew installs: `brew upgrade pii-proxy`. `pii-proxy doctor` reports when an update is available.

Behind Cloudflare WARP the GitHub download uses the same `caFile` as the proxy.

## Graceful restarts

On `SIGTERM`/`SIGINT` the proxy stops accepting, lets in-flight requests and streams finish (up to 10 s), then stops the sidecar. A second signal exits immediately.

## Performance (Linux x64, 2 vCPU)

| | |
|---|---|
| All detectors over 0.93 MB of code + JSON | ~72 ms |
| First turn of a 0.81 MB history | ~180–230 ms |
| Following turns (+1 tool result), p50 | ~1.4 ms |
| SSE restore | ~100 MB/s |
| Proxy overhead on a small request, p50 | ~0.07 ms |
| Image redaction (first time / cached) | ~0.45 s / ~10 ms |
| Binary start | ~10 ms |

`bun run bench` reproduces the text numbers.
