#!/usr/bin/env bash
# AOT single-file executables (Bun runtime + bytecode-compiled app, no deps).
#   ./scripts/build.sh                 # host target -> dist/pii-proxy
#   ./scripts/build.sh all             # every release target + dist/SHA256SUMS
#   ./scripts/build.sh darwin-arm64 linux-x64   # selected targets
set -euo pipefail
cd "$(dirname "$0")/.."
FLAGS=(--compile --minify --bytecode --no-compile-autoload-dotenv --no-compile-autoload-bunfig)
TARGETS=(darwin-arm64 darwin-x64 linux-x64 linux-arm64 linux-x64-musl linux-arm64-musl windows-x64)
mkdir -p dist
if [[ $# -eq 0 ]]; then
  bun build src/cli.ts "${FLAGS[@]}" --outfile dist/pii-proxy
  exit 0
fi
[[ "$1" == "all" ]] && set -- "${TARGETS[@]}"
for t in "$@"; do
  ext=""; [[ $t == windows-* ]] && ext=".exe"
  bun build src/cli.ts "${FLAGS[@]}" --target "bun-$t" --outfile "dist/pii-proxy-$t$ext" >/dev/null
  echo "dist/pii-proxy-$t$ext"
done
(cd dist && { command -v sha256sum >/dev/null && sha256sum pii-proxy-* || shasum -a 256 pii-proxy-*; } > SHA256SUMS)
