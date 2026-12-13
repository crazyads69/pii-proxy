#!/usr/bin/env bash
# Renders the Homebrew formula for a release: scripts/homebrew-formula.sh 0.6.0 dist/SHA256SUMS > pii-proxy.rb
# Publish it in a tap repository (github.com/crazyads69/homebrew-tap, Formula/pii-proxy.rb).
set -euo pipefail
v="$1"; sums="$2"
sha() { grep " \*\{0,1\}pii-proxy-$1\$" "$sums" | cut -d' ' -f1; }
base="https://github.com/crazyads69/pii-proxy/releases/download/v$v"
cat <<RB
class PiiProxy < Formula
  desc "Local PII and secret redacting proxy for Claude Code (Vietnamese PII aware)"
  homepage "https://github.com/crazyads69/pii-proxy"
  version "$v"
  license "MIT"

  on_macos do
    on_arm do
      url "$base/pii-proxy-darwin-arm64"
      sha256 "$(sha darwin-arm64)"
    end
    on_intel do
      url "$base/pii-proxy-darwin-x64"
      sha256 "$(sha darwin-x64)"
    end
  end
  on_linux do
    on_arm do
      url "$base/pii-proxy-linux-arm64"
      sha256 "$(sha linux-arm64)"
    end
    on_intel do
      url "$base/pii-proxy-linux-x64"
      sha256 "$(sha linux-x64)"
    end
  end

  def install
    bin.install Dir["pii-proxy-*"].first => "pii-proxy"
  end

  def caveats
    <<~EOS
      Finish setup (config, sidecar, Claude Code settings):
        pii-proxy setup --no-service
      Run it in the background with Homebrew instead of the built-in service:
        brew services start pii-proxy
      Upgrade with brew upgrade (not pii-proxy upgrade).
    EOS
  end

  service do
    run [opt_bin/"pii-proxy", "serve"]
    keep_alive true
    log_path var/"log/pii-proxy.log"
    error_log_path var/"log/pii-proxy.log"
  end

  test do
    assert_equal version.to_s, shell_output("#{bin}/pii-proxy version").strip
  end
end
RB
