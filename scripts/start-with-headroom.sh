#!/usr/bin/env bash
# Claude Code ──▶ pii-proxy :8788 ──▶ headroom :8787 ──▶ api.anthropic.com
#
# Order matters: pii-proxy goes FIRST so headroom (its compression store, CCR
# retrieval cache, semantic cache, logs) only ever sees redacted text.
# Do not use `headroom wrap claude`: it points Claude Code at headroom directly
# and skips pii-proxy.
set -euo pipefail
cd "$(dirname "$0")/.."

PII_PORT="${PII_PORT:-8788}"
HR_PORT="${HR_PORT:-8787}"
CF_CA="${CF_CA:-/Library/Application Support/Cloudflare/installed_cert.pem}"

# Python (httpx) in headroom needs the Cloudflare root too when TLS inspection is on.
if [[ -f "$CF_CA" ]]; then
  BUNDLE="${TMPDIR:-/tmp}/pii-proxy-ca-bundle.pem"
  cat "$(python3 -c 'import certifi; print(certifi.where())')" "$CF_CA" > "$BUNDLE"
  export SSL_CERT_FILE="$BUNDLE" REQUESTS_CA_BUNDLE="$BUNDLE"
  export PII_PROXY_CA_FILE="$CF_CA"
fi

export HEADROOM_TELEMETRY=off HEADROOM_BEACON=off DO_NOT_TRACK=1

headroom proxy --host 127.0.0.1 --port "$HR_PORT" --mode cache --anthropic-api-url https://api.anthropic.com &
HR_PID=$!
trap 'kill $HR_PID 2>/dev/null || true' EXIT

for _ in $(seq 1 60); do
  curl -sf "http://127.0.0.1:$HR_PORT/health" >/dev/null && break
  sleep 0.5
done

export PII_PROXY_PORT="$PII_PORT" PII_PROXY_UPSTREAM="http://127.0.0.1:$HR_PORT"
if [[ -n "${PII_PROXY_BIN:-}" ]]; then
  "$PII_PROXY_BIN" serve
else
  bun run src/cli.ts serve
fi
