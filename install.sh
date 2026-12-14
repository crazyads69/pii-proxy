#!/bin/sh
# pii-proxy installer: downloads the release binary for this OS/CPU, verifies it,
# installs it and runs `pii-proxy setup`.
#
#   curl -fsSL https://raw.githubusercontent.com/crazyads69/pii-proxy/main/install.sh | sh
#   curl -fsSL .../install.sh | sh -s -- --no-sidecar          # args go to `pii-proxy setup`
#
# Environment:
#   PII_PROXY_VERSION=0.6.0     install a specific version (default: latest release)
#   PII_PROXY_BIN_DIR=~/bin     install location (default: ~/.local/bin)
#   PII_PROXY_NO_SETUP=1        only install the binary
#   PII_PROXY_REQUIRE_ATTESTATION=1   fail unless `gh attestation verify` succeeds
#   GITHUB_TOKEN                avoids GitHub API rate limits
set -eu

REPO="${PII_PROXY_REPO:-crazyads69/pii-proxy}"
API="${PII_PROXY_RELEASES_API:-https://api.github.com/repos/$REPO}"
VERSION="${PII_PROXY_VERSION:-latest}"
BIN_DIR="${PII_PROXY_BIN_DIR:-$HOME/.local/bin}"

say() { printf '\033[1m›\033[0m %s\n' "$*"; }
die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

# ---- platform
case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) die "unsupported OS $(uname -s); on Windows use install.ps1" ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) die "unsupported CPU $(uname -m)" ;;
esac
libc=""
if [ "$os" = linux ] && (ldd --version 2>&1 || true) | grep -qi musl; then libc="-musl"; fi
# Rosetta: prefer the native arm64 build on Apple silicon
if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then arch=arm64; fi
asset="pii-proxy-$os-$arch$libc"

# ---- tools
if command -v curl >/dev/null 2>&1; then
  get() { curl -fsSL --retry 3 ${GITHUB_TOKEN:+-H "Authorization: Bearer $GITHUB_TOKEN"} "$1"; }
  getf() { curl -fsSL --retry 3 -o "$2" "$1"; }
elif command -v wget >/dev/null 2>&1; then
  get() { wget -qO- ${GITHUB_TOKEN:+--header="Authorization: Bearer $GITHUB_TOKEN"} "$1"; }
  getf() { wget -qO "$2" "$1"; }
else
  die "curl or wget is required"
fi
if command -v sha256sum >/dev/null 2>&1; then sha() { sha256sum "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then sha() { shasum -a 256 "$1" | cut -d' ' -f1; }
else die "sha256sum or shasum is required"; fi

# ---- release metadata (no jq: pull browser_download_url values out of the JSON)
if [ "$VERSION" = latest ]; then url="$API/releases/latest"; else url="$API/releases/tags/v${VERSION#v}"; fi
json="$(get "$url")" || die "cannot read $url (rate limited? set GITHUB_TOKEN)"
tag="$(printf '%s' "$json" | tr ',' '\n' | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n1)"
urls="$(printf '%s' "$json" | tr ',' '\n' | sed -n 's/.*"browser_download_url": *"\([^"]*\)".*/\1/p')"
bin_url="$(printf '%s\n' "$urls" | grep "/$asset\$" | head -n1 || true)"
sums_url="$(printf '%s\n' "$urls" | grep '/SHA256SUMS$' | head -n1 || true)"
[ -n "$bin_url" ] || die "release $tag has no asset $asset"
[ -n "$sums_url" ] || die "release $tag has no SHA256SUMS"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM
say "downloading pii-proxy $tag ($asset)"
getf "$bin_url" "$tmp/$asset"
getf "$sums_url" "$tmp/SHA256SUMS"

# ---- verify
want="$(grep " \*\{0,1\}$asset\$" "$tmp/SHA256SUMS" | cut -d' ' -f1 | head -n1)"
got="$(sha "$tmp/$asset")"
[ -n "$want" ] && [ "$want" = "$got" ] || die "checksum mismatch for $asset (expected ${want:-none}, got $got)"
say "sha256 ok"
if command -v gh >/dev/null 2>&1 && [ "${PII_PROXY_SKIP_ATTESTATION:-0}" != 1 ]; then
  rc=0
  gh attestation verify "$tmp/$asset" -R "$REPO" >/dev/null 2>&1 || rc=$?
  if [ "$rc" = 0 ]; then say "build provenance attestation verified (gh)"
  elif [ "$rc" = 4 ]; then
    # exit code 4: gh is installed but not logged in
    [ "${PII_PROXY_REQUIRE_ATTESTATION:-0}" != 1 ] || die "PII_PROXY_REQUIRE_ATTESTATION=1 but gh is not logged in (gh auth login)"
    say "attestation not checked: gh is not logged in (sha256 verified)"
  else die "gh attestation verify failed for $asset (set PII_PROXY_SKIP_ATTESTATION=1 only if you trust the source)"; fi
elif [ "${PII_PROXY_REQUIRE_ATTESTATION:-0}" = 1 ]; then
  die "PII_PROXY_REQUIRE_ATTESTATION=1 but the GitHub CLI (gh) is not installed"
fi

chmod 755 "$tmp/$asset"
if [ "$os" = darwin ] && command -v codesign >/dev/null 2>&1; then
  # Apple silicon only runs signed code: ad-hoc sign with the JIT entitlements Bun needs
  cat >"$tmp/ent.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>com.apple.security.cs.allow-jit</key><true/>
<key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
<key>com.apple.security.cs.disable-executable-page-protection</key><true/>
<key>com.apple.security.cs.allow-dyld-environment-variables</key><true/>
<key>com.apple.security.cs.disable-library-validation</key><true/>
</dict></plist>
EOF
  codesign --force --sign - --entitlements "$tmp/ent.plist" "$tmp/$asset" >/dev/null 2>&1 || true
fi
"$tmp/$asset" version >/dev/null 2>&1 || die "the downloaded binary does not run on this machine"

mkdir -p "$BIN_DIR"
mv -f "$tmp/$asset" "$BIN_DIR/pii-proxy"
say "installed $BIN_DIR/pii-proxy ($("$BIN_DIR/pii-proxy" version))"
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) printf '\033[33m!\033[0m %s is not on PATH; add to your shell profile:\n    export PATH="%s:$PATH"\n' "$BIN_DIR" "$BIN_DIR" ;;
esac

if [ "${PII_PROXY_NO_SETUP:-0}" != 1 ]; then
  say "running pii-proxy setup $*"
  "$BIN_DIR/pii-proxy" setup "$@"
fi
