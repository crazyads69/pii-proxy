# Headroom (token savings)

[headroom](https://pypi.org/project/headroom-ai/) compresses large tool results. Put it **behind** pii-proxy so its store and caches only ever see redacted data:

```
Claude Code → pii-proxy :8788 → headroom :8787 → Anthropic
```

```bash
pip install "headroom-ai[proxy]"
headroom proxy --port 8787 --anthropic-api-url https://api.anthropic.com --mode cache
```

```json
{ "upstream": "http://127.0.0.1:8787" }
```

Do not use `headroom wrap claude` (it puts headroom in front). `scripts/start-with-headroom.sh` starts both.

## Measured (`bun run e2e:headroom`, headroom-ai 0.46.0)

Three Claude Code-shaped turns with an API response of 240 customers, an eKYC log and a `.env` file (1,202 real values):

| | `--mode cache` (recommended) | `--mode token` |
|---|---|---|
| Bytes sent vs. pii-proxy alone | −56% | −93% |
| Real values upstream (exact match + detector re-scan) | 0 | 0 |
| Tokens truncated or mangled by compression | 0 | 0 |
| Earlier turns byte-identical (prompt cache) | yes | no (by design of token mode) |
| `headroom_retrieve` (CCR) | — | served by headroom; retrieved content is the redacted form; Claude Code never sees the call |
| Real values in headroom's files on disk | 0 | 0 |

In token mode most rows become a `<<ccr:…>>` marker until the model retrieves them, so data-driven debugging needs an extra turn; prefer `cache`.
