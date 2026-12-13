# pii-proxy

**pii-proxy** is a local proxy that sits between **Claude Code** and the **Anthropic API**. It replaces personal data and secrets with reversible tokens *before* a request leaves your machine, and puts the real values back into the response, so:

- a corporate DLP (Cloudflare Gateway, Microsoft Purview, …) no longer blocks your Claude Code session because a test fixture, a log line or a screenshot contained a phone number, a CCCD or an API key;
- the model still sees consistent placeholders (`PII_NAME_qkdmzxra`), so it can reason and write code;
- files and commands Claude Code writes get the **real** values back.

```
Claude Code ──(real values)──▶ pii-proxy :8788 ──(tokens only)──▶ [headroom] ──▶ DLP / WARP ──▶ api.anthropic.com
Claude Code ◀─(real values)── pii-proxy ◀──(tokens)──────────────────────────────────────────────┘
```

It is built for Vietnamese personal data (Decree 356/2025/NĐ-CP categories: CCCD, BHXH/BHYT, plates, bank accounts, Vietnamese names and addresses) and for credentials (28 provider key formats, URL/header credentials, secret assignments). Images and PDFs are redacted too, through a local OCR sidecar.

> pii-proxy reduces risk; it is not a guarantee. Tell your security team before you use it on a company machine. See [Security Model](Security-Model).

## Start here

| I want to… | Page |
|---|---|
| Install it in one command | [Installation](Installation) |
| Get Claude Code working through it in 5 minutes | [Quick Start](Quick-Start) |
| Đọc hướng dẫn bằng tiếng Việt | [Hướng dẫn tiếng Việt](Huong-dan-tieng-Viet) |
| Understand what it detects | [Detectors](Detectors), [Secrets and API Keys](Secrets-and-API-Keys), [Vietnam PII Catalog](Vietnam-PII-Catalog) |
| Redact screenshots and PDFs | [Images and PDFs](Images-and-PDFs), [NER](NER) |
| Tune it | [Configuration](Configuration) |
| Save tokens with headroom | [Headroom](Headroom) |
| Run it day to day, upgrade it | [Operations](Operations) |
| Fix a problem | [Troubleshooting](Troubleshooting), [FAQ](FAQ) |
| Know how it works | [Architecture](Architecture), [Claude Code Integration](Claude-Code-Integration) |
| Contribute | [Development](Development), [Release Process](Release-Process) |

## At a glance

- **One binary** (Bun, AOT-compiled, no runtime to install) for macOS, Linux (glibc and musl) and Windows.
- **Deterministic tokens** (HMAC-SHA256): the same value always gets the same token, across turns and restarts, so prompt caching keeps working.
- **Streaming restore**: tokens split across SSE deltas are reassembled; `tool_use` input is restored as it streams.
- **Fail closed**: if redaction cannot complete, nothing is sent.
- **Nothing written**: real values live only in memory; logs contain counts and timings, never content.
- **Measured**: 383 unit/property tests, Claude Code end-to-end tests, false-positive rate measured on 794 MB of real code, OCR leak rate measured on randomized screenshots read back by two OCR engines.
