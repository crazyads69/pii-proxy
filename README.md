# pii-proxy

[![CI](https://github.com/crazyads69/pii-proxy/actions/workflows/ci.yml/badge.svg)](https://github.com/crazyads69/pii-proxy/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/crazyads69/pii-proxy)](https://github.com/crazyads69/pii-proxy/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A local proxy for **Claude Code** that replaces personal data and secrets in every request with reversible tokens before the request leaves your machine, and puts the real values back in the response.

```
Claude Code ──real values──▶ pii-proxy (127.0.0.1) ──tokens only──▶ DLP / proxy ──▶ api.anthropic.com
            ◀──real values── (restores tokens in the stream) ◀──────────────────────
```

```
Khách hàng Trần Thị Bảo Ngọc, CCCD 079203001234, SĐT 0912345678, key ghp_…
→ Khách hàng PII_NAME_ernlpcua, CCCD PII_CCCD_ootnqfcl, SĐT PII_PHONE_lzdezarr, key PII_SECRET_…
```

Built for developers on corporate machines where a DLP (Microsoft Purview, Cloudflare Zero Trust, …) blocks the whole Claude Code session as soon as a fixture, log line or screenshot contains a phone number or an ID. The model still sees consistent, typed placeholders and can keep working; files and commands it writes get the real values back.

- **Vietnamese-first, works for English**: names with/without diacritics, CCCD/CMND, phones, bank accounts, cards (Luhn, NAPAS), tax and insurance numbers, plates, addresses — mapped to Decree 356/2025 — plus e-mail, IPs, coordinates.
- **Secrets**: provider API keys (AWS, GCP, GitHub, Anthropic, OpenAI, Stripe, Slack, …), JWTs, private keys, URL passwords, `*_SECRET=` assignments.
- **Images and PDFs**: local OCR (Tesseract) and true PDF redaction; local Vietnamese NER for names without context.
- **Cache-safe**: deterministic HMAC tokens, byte-stable history, so Claude's prompt cache keeps working.
- **Fails closed**: if anything cannot be processed, nothing is sent.
- **One binary** (Bun AOT, 90–118 MB depending on platform, ~10 ms start), optional Python sidecar, launchd/systemd service, verified self-upgrade.

> pii-proxy does **not** bypass or disable your DLP; it runs before it, and the DLP still inspects every request. Tell your security team before using it on a work machine.

## Install

macOS / Linux:

```bash
curl -fsSL https://github.com/crazyads69/pii-proxy/releases/latest/download/install.sh | sh
```

The script verifies the SHA-256 checksum (and the GitHub build attestation when `gh` is installed), installs to `~/.local/bin`, and runs `pii-proxy setup`, which creates the config and key, installs the OCR/NER sidecar when Python 3.10+ and Tesseract are present, starts a background service, and points Claude Code at the proxy.

Other options — Homebrew, Windows, manual, from source: **[Installation](https://github.com/crazyads69/pii-proxy/wiki/Installation)**.

Then just run `claude`. `/status` in Claude Code shows `Anthropic base URL: http://127.0.0.1:8788`.

```bash
pii-proxy doctor        # checks everything, prints a fix for each problem
pii-proxy upgrade       # verified upgrade, keeps the previous binary (--rollback)
```

## Documentation

The **[wiki](https://github.com/crazyads69/pii-proxy/wiki)** has the details:

| | |
|---|---|
| Use | [Quick Start](https://github.com/crazyads69/pii-proxy/wiki/Quick-Start) · [Claude Code Integration](https://github.com/crazyads69/pii-proxy/wiki/Claude-Code-Integration) · [Configuration](https://github.com/crazyads69/pii-proxy/wiki/Configuration) · [Hướng dẫn tiếng Việt](https://github.com/crazyads69/pii-proxy/wiki/Huong-dan-tieng-Viet) |
| Detection | [Detectors](https://github.com/crazyads69/pii-proxy/wiki/Detectors) · [Secrets and API Keys](https://github.com/crazyads69/pii-proxy/wiki/Secrets-and-API-Keys) · [Images and PDFs](https://github.com/crazyads69/pii-proxy/wiki/Images-and-PDFs) · [NER](https://github.com/crazyads69/pii-proxy/wiki/NER) · [Vietnam PII Catalog](https://github.com/crazyads69/pii-proxy/wiki/Vietnam-PII-Catalog) |
| Run | [Operations](https://github.com/crazyads69/pii-proxy/wiki/Operations) · [Headroom](https://github.com/crazyads69/pii-proxy/wiki/Headroom) · [Troubleshooting](https://github.com/crazyads69/pii-proxy/wiki/Troubleshooting) · [FAQ](https://github.com/crazyads69/pii-proxy/wiki/FAQ) |
| Internals | [Security Model](https://github.com/crazyads69/pii-proxy/wiki/Security-Model) · [Architecture](https://github.com/crazyads69/pii-proxy/wiki/Architecture) · [Development](https://github.com/crazyads69/pii-proxy/wiki/Development) · [Release Process](https://github.com/crazyads69/pii-proxy/wiki/Release-Process) |

The wiki sources live in [`docs/wiki/`](docs/wiki) and are published by the `wiki` workflow on every change.

## Limits

Detection is rule-, OCR- and model-based and can miss things: random secrets with no known prefix and no telling variable name, all-lower-case names, handwriting, ID-card portraits. Measured rates are in the wiki. Anything missed is still seen — and blocked — by your DLP, exactly as without the proxy.

## Contributing

Issues and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). **Never put real personal data or real credentials in issues, tests or fixtures**; use synthetic values. Security reports: [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
