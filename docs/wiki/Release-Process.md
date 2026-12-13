# Release Process

Maintainers only.

1. Update `version` in `package.json` and move `## [Unreleased]` in `CHANGELOG.md` to `## [x.y.z] - YYYY-MM-DD`.
2. `bun run lint && bun run typecheck && bun test && bun run e2e:install`.
3. Commit, then tag and push:
   ```bash
   git tag -s vX.Y.Z -m vX.Y.Z && git push origin main vX.Y.Z
   ```
4. `.github/workflows/release.yml` then:
   - checks the tag equals `package.json`'s version;
   - builds 7 binaries (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`, `linux-x64-musl`, `linux-arm64-musl`, `windows-x64.exe`), ad-hoc signs the macOS ones and verifies the signature;
   - writes `SHA256SUMS`;
   - creates a **build provenance attestation** (`actions/attest-build-provenance`) for every binary;
   - renders `pii-proxy.rb` (Homebrew formula);
   - creates the GitHub release with notes taken from the changelog section; tags with `-` (e.g. `v0.7.0-rc.1`) become pre-releases.
5. Homebrew tap: copy `pii-proxy.rb` from the release to `crazyads69/homebrew-tap/Formula/pii-proxy.rb` and push.
6. Wiki: copy `docs/wiki/*.md` into the wiki repo (below).

## Verifying a release yourself

```bash
gh release download vX.Y.Z -R crazyads69/pii-proxy -p 'pii-proxy-linux-x64' -p SHA256SUMS
sha256sum --check --ignore-missing SHA256SUMS
gh attestation verify pii-proxy-linux-x64 -R crazyads69/pii-proxy
```

## Publishing the wiki

The wiki is a separate git repository. Enable it in **Settings → Features → Wikis** and create any first page in the web UI, then:

```bash
git clone https://github.com/crazyads69/pii-proxy.wiki.git
cp pii-proxy/docs/wiki/*.md pii-proxy.wiki/
cd pii-proxy.wiki && git add -A && git commit -m "docs: sync wiki" && git push
```

`Home.md` is the landing page, `_Sidebar.md` and `_Footer.md` appear on every page. Links between pages use the page name without `.md` (`[Operations](Operations)`).
