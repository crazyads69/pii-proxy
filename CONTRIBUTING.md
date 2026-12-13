# Contributing

Thanks for helping. The full developer guide is in the wiki:
[Development](https://github.com/crazyads69/pii-proxy/wiki/Development).

## Ground rules

1. **No real personal data or secrets anywhere** — issues, tests, fixtures, logs, screenshots.
   Use synthetic values in the real format.
2. **Every detection change needs both sides tested**: a positive case (it is caught) and a
   negative case (similar-looking ordinary text is left alone). Measure false positives on
   real code with `bun run bench/fp/measure-secret-fp.ts node_modules` when you touch secret rules.
3. **Redaction must stay deterministic and idempotent** — the stress properties in
   `test/unit/stress.test.ts` enforce it (`bun run test:deep` runs 20k cases each).
4. **Nothing may log request content.** Log counts, labels, paths and timings only.
5. Keep the Claude Code gateway contract: forward `anthropic-*` headers and unknown fields
   unchanged, never touch `thinking` blocks, keep the `system[0]` attribution block in place.

## Workflow

```bash
bun install
bun run lint && bun run typecheck && bun test test/unit
./scripts/build.sh && bun run e2e          # needs Claude Code installed
```

Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:` …)
and add a line under `## [Unreleased]` in `CHANGELOG.md`.
