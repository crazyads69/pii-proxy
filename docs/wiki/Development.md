# Development

## Setup

```bash
git clone https://github.com/crazyads69/pii-proxy && cd pii-proxy
bun install                       # Bun ≥ 1.3
bun run src/cli.ts serve          # run from source
```

Sidecar from source:

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r sidecar/requirements.txt
python sidecar/server.py          # listens on 127.0.0.1:8790
```

## Layout

```
src/            proxy, detectors, CLI (see Architecture)
sidecar/        server.py (OCR, PDF, NER), requirements*.txt
schema/         JSON schema for the config
scripts/        build.sh, homebrew-formula.sh, entitlements.plist, start-with-headroom.sh
test/unit/      bun test
test/e2e/       end-to-end scripts (real binary, mock upstream, real Claude Code)
bench/          performance and false-positive measurement
docs/           catalog, wiki sources
```

## Checks

| Command | What |
|---|---|
| `bun run lint` / `bun run format` | Biome |
| `bun run typecheck` | `tsc --noEmit` |
| `bun test` | unit tests (~380, a few seconds) |
| `bun run test:deep` | property tests with 20,000 runs |
| `bun run e2e` | build + real Claude Code against a mock Anthropic API (scenarios A–E) |
| `bun run e2e:install` | `install.sh`, setup, doctor, upgrade, rollback, uninstall against a fake GitHub |
| `bun run e2e:sidecar` | sidecar install, supervision, restart |
| `bun run e2e:media` | images and PDFs through the binary (needs the sidecar) |
| `bun run e2e:media-robustness [n] [seed]` | leak rate on random screenshots |
| `bun run eval:ner` | NER precision/recall on 600 sentences |
| `bun run e2e:headroom` | headroom chain (needs `headroom-ai[proxy]`) |
| `bun run bench` | latency/throughput |
| `bun run build` / `bun run build:all` | AOT binaries in `dist/` |

CI runs lint, typecheck and unit tests on Linux and macOS, then the e2e suites on Linux.

## Adding a detector

1. Put the rule in `src/detect/patterns.ts` (format), `keys.ts` (key/label names) or `secrets.ts`. Prefer a validator over a looser regex.
2. Add positive **and** negative tests in `test/unit/detect.test.ts` / `secrets.test.ts`. Negatives matter: every false positive costs prompt-cache and model accuracy.
3. For secrets, run `bun run bench/fp/measure-secret-fp.ts <some large code tree>` and report the false-positive rate per MB before and after.
4. Update [Detectors](Detectors) / the catalog.

## Test data rules

- **Never commit real personal data or real credentials** — not in tests, fixtures, issues or screenshots.
- Use synthetic values: generated CCCD with a valid structure, test card numbers (`4111 1111 1111 1111`), names from a generator, keys made of random letters with the right prefix.
- GitHub push protection may flag synthetic tokens with real prefixes; build them by concatenation in tests (`"ghp_" + "x".repeat(36)`).

## Commit and PR

- Conventional, short commit messages (`detect: …`, `cli: …`, `docs: …`).
- Add a line under `## [Unreleased]` in `CHANGELOG.md`.
- The PR template asks for the checks above and for measured numbers when detection changes.
