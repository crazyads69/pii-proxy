# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.6.0] - 2026-12-13
### Fixed
- `pii-proxy claude` passes the proxy URL with `--settings`, so it also works where a user or project settings file names another base URL (a settings-file value beats the environment variable).
- `pii-proxy doctor` warns when the current project's `.claude/settings*.json` overrides the base URL.
- `dob: 1995/08/15`, `phone: 0912.345.678`: unquoted key values with separators are redacted whole (only the first number group was).
- Phone numbers written with parentheses: `(028) 3822 1234`, `(+84) 912 345 678`, `+84 (0) 912 345 678`.
- Card verification codes after their label (`CVV: 123`, `mã CVV2 321`) and grouped account numbers after theirs (`STK 1903-6655-1234-01`).
- A text redacted while the NER sidecar was failing is no longer cached without NER; it is retried on the next turn. A cache entry made without NER (assistant scope) is not reused where NER applies.
- Animated GIF/WebP: only the first frame is scanned, so the image is always re-rendered as that frame; unscanned frames are no longer forwarded.
- `media: warn|block` count only inline images/PDFs; URL/file sources are not in the body.
- Installer and `upgrade`: `gh` installed but not logged in (exit code 4) no longer fails the install; the attestation check is reported as skipped (refused with `--require-attestation`). Release downloads no longer send `GITHUB_TOKEN` to the download host.
- The generic `PORT` environment variable no longer changes the proxy port (only `PII_PROXY_PORT`); `PII_PROXY_UPSTREAM` is validated.
- macOS service install retries `launchctl bootstrap` right after `bootout`.
- A token followed by a JSON escape (`PII_SECRET_…\nNEXT=`) is no longer re-detected as a secret when serialized bodies are scanned.

### Added
- One-line installer (`install.sh`, `install.ps1`) with SHA-256 and build provenance (`gh attestation verify`) checks.
- `pii-proxy setup` — config, token key, OCR/NER sidecar, background service and Claude Code settings in one idempotent command.
- `pii-proxy doctor`, `status`, `claude`, `service …`, `sidecar setup|status`, `upgrade [--check|--rollback]`, `config path|show`, `uninstall [--purge]`.
- Background service: macOS LaunchAgent, Linux systemd user unit.
- Self-upgrade: verified download, smoke test, atomic swap, rollback; refreshes the sidecar and restarts the service.
- The proxy supervises the sidecar (auto start, restart with backoff, stop with the proxy).
- Health endpoint reports version, config, sidecar state; 503 when a required sidecar is down.
- Graceful shutdown (in-flight streams finish), clear "port in use" error, `maxBodyMB`, JSON logs (`logFormat`).
- Config lookup falls back to `~/.pii-proxy/config.json`; JSON schema in `schema/`.
- The sidecar is not auto-started when `ocr.url` / `ner.url` point at your own sidecar; health then reports that one.
- Release workflow: 7 targets (incl. musl), ad-hoc signed macOS binaries, attestations, Homebrew formula.
- Sidecar limits: image pixel ceiling (decompression bombs), PDF page limit, protocol version.

## [0.5.0] - 2026-12-13
### Added
- `media: "redact"`: OCR (Tesseract `vie+eng`) and PDF redaction (PyMuPDF) through the local sidecar; tokens painted on images match text tokens; annotation block listing them.
- Vietnamese NER with the bundled underthesea CRF model, filtered by Vietnamese syllable structure and surnames.
- Table-column detection (markdown, psql output, OCR'd tables).
### Fixed
- Opaque-id boundaries and nested assignments broke idempotency; O(n²) table scan.

## [0.4.0] - 2026-12-13
### Added
- `media: pass|warn|block`; startup log lists `secrets`.
### Changed
- Secret detector false positives on real code cut from 21.8/MB to 0.33/MB (measured on 794 MB).
### Fixed
- NAPAS card before a UUID was missed.

## [0.3.0] - 2026-12-13
### Added
- Secret detection: 28 provider formats (gitleaks rules, Cloudflare DLP credential entries), URL/`Authorization` credentials, generic secret assignments.

## [0.2.0] - 2026-12-12
### Added
- Vietnamese PII catalog (Decree 356/2025), context and label rules, `actions` (token/mask/block), headroom integration, AOT binaries.

## [0.1.0] - 2026-12-12
### Added
- First version: redacting proxy for Claude Code with reversible tokens and SSE restore.

[Unreleased]: https://github.com/crazyads69/pii-proxy/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/crazyads69/pii-proxy/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/crazyads69/pii-proxy/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/crazyads69/pii-proxy/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/crazyads69/pii-proxy/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/crazyads69/pii-proxy/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/crazyads69/pii-proxy/releases/tag/v0.1.0
