# Security Model

## Goal and non-goals

**Goal**: let developers use Claude Code on code, logs, fixtures and screenshots that contain personal data or credentials, without that data reaching the model provider, and without tripping the organization's DLP.

**Not a goal**: replacing the DLP, or hiding anything *from* the DLP. pii-proxy sits **before** the DLP; anything it misses is still inspected and blocked exactly as before. It does not disable, bypass or tunnel around inspection.

## Data flow

```
Claude Code ─▶ pii-proxy (127.0.0.1) ─▶ [sidecar 127.0.0.1] ─▶ DLP/WARP ─▶ Anthropic
             real values                tokens only
```

| Asset | Where it lives | Protection |
|---|---|---|
| Real values | request/response bodies, the in-memory vault | memory only; never written to disk or logs; evicted after 200,000 entries |
| Token key | `~/.pii-proxy/hmac.key` | mode 600 in a mode 700 directory; without it tokens cannot be linked to values, and the vault is not persisted |
| Tokens | sent upstream | `PII_<TYPE>_<8 letters>` from HMAC-SHA256(key, value); not reversible without the vault, no digits or `@` |
| Images/PDFs | sent to the sidecar over loopback | processed in memory; redacted output cached in proxy memory only |

## What is guaranteed

- **Loopback only** by default (proxy and sidecar). Binding elsewhere logs a warning, because responses carry restored real values.
- **Fail closed**: malformed bodies, unknown encodings, sidecar errors with `media: redact`, NER errors with `onError: block`, and `block` actions all result in *nothing sent*.
- **No content in logs**: log lines contain counts, labels, paths and timings. The sidecar logs counts and timings only.
- **Deterministic and idempotent** redaction (property-tested): re-sending history never reveals a value that was redacted before.
- **Verified updates**: installer and upgrader check SHA-256 against the release's `SHA256SUMS`, and the GitHub build provenance attestation when `gh` is present; a failing binary is never installed.

## What is not guaranteed

- **Detection is heuristic.** Regexes, context, OCR and NER all miss things — see the limits on [Detectors](Detectors), [Secrets](Secrets-and-API-Keys#known-limit-stand-alone-secrets), [Images and PDFs](Images-and-PDFs#limits), [NER](NER). Measured rates are on the respective pages.
- **Model output is restored locally.** If the model writes a token into a file or command, the real value is written to your disk — that is the point. The model itself never saw the value.
- **Content forwarded as-is**: tool definitions (MCP tool descriptions) and unknown block types are not rewritten (to keep the prompt cache); `guard` scans them and can block.
- **A local attacker** with access to your user account can read process memory and the key; pii-proxy does not defend against that. Other local users can reach the loopback sidecar port on multi-user machines.
- **Desktop app, cloud sessions and Remote Control** do not go through the proxy.

## Recommendations

- Tell your security team before using it, with the summary in [Claude Code Integration](Claude-Code-Integration#telling-your-security-team).
- Copy the DLP profile's custom regexes into `customPatterns`, so the proxy redacts exactly what the DLP would block.
- Use `actions: { "SECRET": "mask" }` if credentials must never come back into files the model writes.
- Prefer `media: "block"` over `redact` for work involving real ID-card photos.
- Run `pii-proxy doctor` after OS or Claude Code upgrades.

Report vulnerabilities privately: see `SECURITY.md`.
