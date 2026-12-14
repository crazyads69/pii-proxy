# Installation

## Requirements

| | Required | Notes |
|---|---|---|
| OS / CPU | macOS 12+ (Apple silicon or Intel), Linux x64/arm64 (glibc or musl), Windows x64 | Windows: no background service integration yet |
| Claude Code | any recent version | `ANTHROPIC_BASE_URL` support |
| For images/PDFs and NER (optional) | Python **3.10+**, **Tesseract** with Vietnamese data | installed by you; the Python packages are installed by `pii-proxy sidecar setup` |

## One-line install (macOS, Linux)

```bash
curl -fsSL https://raw.githubusercontent.com/crazyads69/pii-proxy/main/install.sh | sh
```

What it does:

1. Picks the right build (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, and `-musl` variants on Alpine; native arm64 under Rosetta).
2. Downloads it and `SHA256SUMS` from the latest GitHub release and **verifies the checksum**.
3. If the GitHub CLI (`gh`) is installed and logged in, **verifies the build provenance attestation** (`gh attestation verify`) and refuses a binary that fails it. `gh attestation verify` needs a login (exit code 4 otherwise); with `gh` installed but not logged in, the installer says so and relies on the checksum, unless `PII_PROXY_REQUIRE_ATTESTATION=1`.
4. On macOS, ad-hoc signs it (Apple silicon only runs signed code). Downloads made with `curl` are not quarantined, so Gatekeeper does not prompt.
5. Installs it to `~/.local/bin/pii-proxy` and runs [`pii-proxy setup`](#what-setup-does).

Options are environment variables; arguments after `--` go to `pii-proxy setup`:

```bash
# a specific version, another directory, no sidecar
curl -fsSL https://raw.githubusercontent.com/crazyads69/pii-proxy/main/install.sh \
  | PII_PROXY_VERSION=0.6.0 PII_PROXY_BIN_DIR=~/bin sh -s -- --no-sidecar
```

| Variable | Meaning |
|---|---|
| `PII_PROXY_VERSION` | version to install (default: latest) |
| `PII_PROXY_BIN_DIR` | install directory (default `~/.local/bin`) |
| `PII_PROXY_NO_SETUP=1` | only install the binary |
| `PII_PROXY_REQUIRE_ATTESTATION=1` | fail if `gh` is missing |
| `PII_PROXY_SKIP_ATTESTATION=1` | skip the attestation check even if `gh` is present |
| `GITHUB_TOKEN` | avoids GitHub API rate limits |

### Images, PDFs and NER (recommended)

Install Tesseract with Vietnamese *before* running the installer (or run `pii-proxy sidecar setup` afterwards):

```bash
brew install tesseract tesseract-lang python      # macOS
sudo apt install tesseract-ocr tesseract-ocr-vie python3-venv   # Debian/Ubuntu
sudo dnf install tesseract tesseract-langpack-vie python3       # Fedora
```

`setup` detects them and enables `media: "redact"` and NER automatically.

## Windows

```powershell
irm https://raw.githubusercontent.com/crazyads69/pii-proxy/main/install.ps1 | iex
```

Installs to `%LOCALAPPDATA%\pii-proxy\bin`, adds it to your user `PATH`, verifies the checksum (and attestation with `gh`), and runs `pii-proxy setup --no-service`. Start the proxy with `pii-proxy serve` (for example from Task Scheduler at log-on) or run Claude Code through it with `pii-proxy claude`.

## Homebrew

Each release publishes a formula (`pii-proxy.rb`). With a tap:

```bash
brew install crazyads69/tap/pii-proxy
pii-proxy setup --no-service
brew services start pii-proxy
```

Upgrade with `brew upgrade pii-proxy` (`pii-proxy upgrade` refuses to modify a Homebrew install).

## Manual install

```bash
V=0.6.0; A=pii-proxy-darwin-arm64   # pick your asset
curl -fLO https://github.com/crazyads69/pii-proxy/releases/download/v$V/$A
curl -fLO https://github.com/crazyads69/pii-proxy/releases/download/v$V/SHA256SUMS
shasum -a 256 -c SHA256SUMS --ignore-missing
gh attestation verify $A -R crazyads69/pii-proxy        # optional, recommended
chmod +x $A && mv $A ~/.local/bin/pii-proxy
codesign --force --sign - ~/.local/bin/pii-proxy          # macOS only
pii-proxy setup
```

## From source

```bash
git clone https://github.com/crazyads69/pii-proxy && cd pii-proxy
bun install && ./scripts/build.sh          # -> dist/pii-proxy
dist/pii-proxy setup
```

## What `setup` does

`pii-proxy setup` is idempotent; run it again any time.

| Step | Result | Skip with |
|---|---|---|
| Config | `~/.pii-proxy/config.json` (kept if it exists; `--force` rewrites). Sets `caFile` to the Cloudflare WARP root if installed | — |
| Token key | `~/.pii-proxy/hmac.key`, mode 600 | — |
| Sidecar | `~/.pii-proxy/venv` + `~/.pii-proxy/sidecar/`; enables `media: "redact"` and NER | `--no-sidecar` (forced on with `--sidecar`) |
| Service | macOS LaunchAgent / Linux systemd user unit, started now and at log-in | `--no-service` |
| Claude Code | `env.ANTHROPIC_BASE_URL` in `~/.claude/settings.json` (backup written, other keys kept) | `--no-claude` |

Other options: `--port <n>`, `--ca auto|<pem>|none`, `--force`, `--claude-only`.

Then run `pii-proxy doctor`.

## Uninstall

```bash
pii-proxy uninstall          # service, Claude Code setting, binary; keeps ~/.pii-proxy
pii-proxy uninstall --purge  # also deletes ~/.pii-proxy (config, token key, sidecar, logs)
```
