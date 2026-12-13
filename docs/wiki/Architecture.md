# Architecture

```mermaid
flowchart LR
  CC[Claude Code] -- "real values" --> H
  subgraph P["pii-proxy (Bun, 127.0.0.1:8788)"]
    H[handler] --> W[walker<br/>content blocks]
    W --> R[redactor<br/>detectors + vault]
    W --> M[media redactor]
    R --> V[(vault<br/>token ⇄ value<br/>memory only)]
    S[SSE restore] --> V
  end
  M -- "image/PDF" --> SC["sidecar (Python, 127.0.0.1:8790)<br/>Tesseract · PyMuPDF · underthesea"]
  R -- "text for NER" --> SC
  H -- "tokens only" --> UP["DLP / WARP → api.anthropic.com<br/>(or headroom)"]
  UP -- "stream with tokens" --> S
  S -- "real values" --> CC
```

## Request path

1. **`proxy/handler.ts`** — routing. `POST /v1/messages` and `/v1/messages/count_tokens` are redacted; every other path (`/v1/models`, …) is forwarded unchanged. Headers are forwarded as-is except hop-by-hop headers and `accept-encoding` (forced to identity so the response can be restored). Bodies with unknown content encodings are refused.
2. **`redact/walker.ts`** — walks the Messages body: `system` (after the attribution block), `messages[].content` (text, `tool_result`, `tool_use.input`, `document` text), skipping `cache_control`, ids, `thinking` signatures, `role:"system"` entries Claude Code injects, and tool definitions (handed to the guard).
3. **`redact/redactor.ts`** — for each string: an LRU cache (`redact/lru.ts`) keyed by the string; on a miss, `detect/detect.ts` collects candidates from:
   - `detect/patterns.ts` + `detect/validators.ts` (format rules, Luhn, CCCD province codes, phone prefixes),
   - `detect/keys.ts` (key names, labels, tables),
   - `detect/secrets.ts`,
   - custom patterns, NER spans (`ner/client.ts`),
   - `matcher.ts` (Aho–Corasick over sticky values).
   Overlaps are resolved, then each span becomes a token (`token.ts`, HMAC-SHA256) recorded in `vault.ts`, a mask, or a block.
4. **`media/redactor.ts`** — base64 images/PDFs go to the sidecar (`media/ocr.ts`): OCR words with boxes come back, are run through the same detectors plus OCR-tolerant rules, and the sidecar paints/redacts the boxes. Results are cached by input hash.
5. Upstream request with tokens only.

## Response path

- **`restore/sse.ts`** — a streaming SSE parser. Text and `input_json_delta` fragments are buffered just enough to restore a token split across events (a token is at most ~30 bytes), then re-emitted with the same event structure. `ping`, `message_*` and unknown events pass through.
- **`restore/restore.ts`** — non-streaming JSON responses.

## Invariants (tested)

| Invariant | Test |
|---|---|
| `redact(redact(x)) == redact(x)` | property test, 20,000 random docs (`stress.test.ts`) |
| `restore(redact(x)) == x` for every token action | property test |
| Same value → same token across processes with the same key | `matcher-vault.test.ts` |
| Untouched bytes for fields Claude Code needs byte-stable | `handler.test.ts` |
| SSE restore with any split of events | `sse.test.ts` (random chunking) |
| No real value in logs | `edges.test.ts` |

## Processes

`pii-proxy serve` runs the proxy; when `sidecar.autostart` is on it also supervises the sidecar (`sidecar/supervisor.ts`): reuse a healthy one on the port, else spawn it, restart with back-off (1 s → 30 s), stop it on shutdown. The sidecar script and requirements are embedded in the binary (`sidecar/assets.ts`) and written to `~/.pii-proxy/sidecar/` by `pii-proxy sidecar setup`.

## CLI

`src/cli.ts` dispatches to `src/cli/*`: `setup.ts`, `service.ts` (launchd/systemd), `sidecar.ts` (venv + pip), `upgrade.ts` (download, checksum, attestation, swap), `doctor.ts`, `claude.ts` (Claude Code settings and the `claude` wrapper), `paths.ts`, `args.ts`, `ui.ts`.
