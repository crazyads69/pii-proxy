# Quick Start

```bash
# 1. optional but recommended: OCR + NER prerequisites
brew install tesseract tesseract-lang python

# 2. install + setup (service, Claude Code settings, sidecar)
curl -fsSL https://raw.githubusercontent.com/crazyads69/pii-proxy/main/install.sh | sh

# 3. check
pii-proxy doctor
```

A healthy `doctor` looks like:

```
• pii-proxy 0.6.0 — /Users/you/.local/bin/pii-proxy
✔ config — /Users/you/.pii-proxy/config.json
✔ up to date — latest release 0.6.0
✔ token key — /Users/you/.pii-proxy/hmac.key
✔ extra root CA — loaded
✔ upstream reachable — https://api.anthropic.com → HTTP 401
✔ proxy running — http://127.0.0.1:8788, up 42 s, 0 requests
✔ Claude Code — 2.1.346 (Claude Code)
✔ Claude Code → proxy — ~/.claude/settings.json env.ANTHROPIC_BASE_URL
✔ sidecar installed — /Users/you/.pii-proxy/venv
✔ tesseract — languages: eng, vie
✔ sidecar running — NER underthesea-crf, OCR tesseract vie+eng
✔ service — running (pid 4242)
```

(`HTTP 401` from the upstream is expected: the check sends no key; it proves TLS and routing work.)

## Use Claude Code as usual

```bash
claude
```

Inside Claude Code, `/status` shows `Anthropic base URL: http://127.0.0.1:8788`.

## See what the model sees

```bash
echo 'Khách hàng Trần Thị Bảo Ngọc, CCCD 079198012345, SĐT 0912 345 678' | pii-proxy scan -
# Khách hàng PII_NAME_ilbaauus, CCCD PII_CCCD_ootnqfcl, SĐT PII_PHONE_lzdezarr
# [pii-proxy scan] NAME=1 CCCD=1 PHONE=1
```

Your tokens differ: they are derived from your own key (`~/.pii-proxy/hmac.key`).

## Without installing a service

```bash
pii-proxy claude              # starts a proxy for this session if none is running
pii-proxy claude -- -p "summarise tests/fixtures/customers.json"
```

## Next

- Tune detectors and actions: [Configuration](Configuration)
- Corporate TLS inspection, managed policies: [Claude Code Integration](Claude-Code-Integration)
- Something is off: [Troubleshooting](Troubleshooting)
