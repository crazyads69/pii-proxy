# Configuration

## Where the config comes from

First match wins:

1. `--config <file>` on the command line
2. `PII_PROXY_CONFIG=<file>`
3. `./pii-proxy.config.json` in the current directory
4. `~/.pii-proxy/config.json` (written by `pii-proxy setup`)
5. built-in defaults

`PII_PROXY_*` environment variables override file values. `pii-proxy config path` prints the file in use; `pii-proxy config show` prints the resolved settings. Unknown keys are an error (typos do not silently do nothing).

Editors autocomplete and validate the file through its schema:

```json
{ "$schema": "https://raw.githubusercontent.com/crazyads69/pii-proxy/main/schema/pii-proxy.schema.json" }
```

After editing, restart: `pii-proxy service restart`.

## Example

```json
{
  "$schema": "https://raw.githubusercontent.com/crazyads69/pii-proxy/main/schema/pii-proxy.schema.json",
  "port": 8788,
  "caFile": "/Library/Application Support/Cloudflare/installed_cert.pem",
  "detectors": { "network": true },
  "allowlist": { "values": ["Acme Corp"], "emailDomains": ["test.acme.vn"] },
  "extraKeys": { "ACCOUNT": ["soTaiKhoanThuHuong"] },
  "customPatterns": [{ "type": "EMPLOYEE_ID", "pattern": "\\bEMP-\\d{6}\\b" }],
  "actions": { "CARD": "block", "SECRET": "token" },
  "media": "redact",
  "ner": { "enabled": true },
  "log": "info",
  "logFormat": "json"
}
```

## Reference

### Server

| Key | Env | Default | Meaning |
|---|---|---|---|
| `host` | `PII_PROXY_HOST` | `127.0.0.1` | Listen address. A non-loopback address logs a warning: responses contain restored real values |
| `port` | `PII_PROXY_PORT` | `8788` | Listen port |
| `upstream` | `PII_PROXY_UPSTREAM` | `https://api.anthropic.com` | Where redacted requests go (or headroom, see [Headroom](Headroom)) |
| `caFile` | `PII_PROXY_CA_FILE`, falls back to `NODE_EXTRA_CA_CERTS` | — | Extra root CA (PEM) for TLS inspection |
| `keyFile` | `PII_PROXY_KEY_FILE` | `~/.pii-proxy/hmac.key` | HMAC key for tokens. Keep it: a new key means new tokens (one prompt-cache miss) |
| `maxBodyMB` | — | `256` | Largest request body (screenshots and PDFs are base64 inside it) |
| `cacheEntries` | — | `20000` | Redaction cache size (strings) |
| `log` | `PII_PROXY_LOG` | `info` | `quiet`, `info` (one line per request: counts and timings), `debug` |
| `logFormat` | `PII_PROXY_LOG_FORMAT` | `text` | `json`: one object per line |

### Detection

| Key | Default | Meaning |
|---|---|---|
| `detectors.card` | on | Payment cards (IIN + Luhn, NAPAS 9704), any separators |
| `detectors.cccd` | on | 12-digit CCCD with a valid province code |
| `detectors.phone` | on | Vietnamese mobile and landline, `0` / `84` / `+84`, also written with parentheses: `(028) 3822 1234`, `(+84) 912 345 678`, `+84 (0) 912 …` |
| `detectors.email` | on | E-mail (allowlisted domains and `logo@2x.png`-style file names excluded) |
| `detectors.name` | on | Vietnamese names (surname list, NFC/NFD, UPPER CASE) |
| `detectors.keys` | on | Values of PII-named keys in JSON/JS/YAML/kwargs (~150 Vietnamese/English names) |
| `detectors.context` | on | CMND, passport, GPLX, BHXH, MST, STK, plates, DOB when a label is within 48 characters; grouped account numbers (`STK 1903-6655-1234-01`) and card codes (`CVV: 123`) only right after their label |
| `detectors.labels` | on | `Label: value` lines and PII table columns (`Họ tên`, `SĐT`, `Địa chỉ`, …) |
| `detectors.vehicleAndInsurance` | on | Plates (`51F-123.45`), 15-character BHYT |
| `detectors.location` | on | `lat, lng` inside Vietnam |
| `detectors.secrets` | on | See [Secrets and API Keys](Secrets-and-API-Keys) |
| `detectors.network` | off | IPv4, MAC |
| `detectors.basicAttributes` | off | Gender, nationality, marital status, relatives (by key name) |
| `detectors.financial` | off | Income, balance, credit limit, debt (by key name) |
| `allowlist.values` | place names that look like person names (`Hà Nội`, `Thái Bình`, …), git SSH remotes | Exact strings never redacted |
| `allowlist.emailDomains` | `example.com`, `anthropic.com`, … | E-mail domains never redacted |
| `extraKeys` | — | `{ "<LABEL>": ["keyName", …] }` — more key names per token label |
| `customPatterns` | — | `[{ "type", "pattern", "flags"?, "validate"?: "luhn" }]` — JavaScript regex; copy your DLP profile's patterns here |
| `sticky` | `true` | A value found only through context is replaced wherever it appears later as a whole word |
| `stickyMinLength` | `6` | Shorter context-only values are not made sticky |

### What happens to a found value

`actions` maps a token label (`NAME`, `PHONE`, `CARD`, `SECRET`, `EMAIL`, `ID`, `CCCD`, `ACCOUNT`, `ADDRESS`, custom types …) to:

| Action | Sent upstream | Model sees | You get back |
|---|---|---|---|
| `token` (default) | `PII_CARD_qkdmzxra` | the token | the real value (restored) |
| `mask` | `[REDACTED_CARD]` | placeholder | `[REDACTED_CARD]` (not restorable) |
| `block` | nothing | — | HTTP 400 explaining why |

There is deliberately no "replace with a fake but realistic value" mode: a fake card or CCCD still matches the DLP's digit patterns. Tokens are letters only (`PII_<TYPE>_<8 letters a–z>`), so no numeric or e-mail rule matches them.

### Content forwarded as-is

| Key | Env | Default | Meaning |
|---|---|---|---|
| `guard` | `PII_PROXY_GUARD` | `warn` | Scans tool definitions and unknown blocks (forwarded unchanged): `off`, `warn` (log), `block` (refuse) |
| `media` | `PII_PROXY_MEDIA` | `warn` (`redact` after `setup` with sidecar) | Images/PDFs: `pass`, `warn` (log), `block` (refuse), `redact` (OCR, see [Images and PDFs](Images-and-PDFs)) |
| `restore.text` | — | `true` | Restore tokens in response text |
| `restore.toolInput` | — | `true` | Restore tokens in `tool_use` input (files/commands get real values) |

### Sidecar, OCR and NER

| Key | Env | Default | Meaning |
|---|---|---|---|
| `sidecar.autostart` | — | on when `media: redact` or NER is enabled and the sidecar is installed | The proxy runs and restarts `sidecar/server.py` |
| `sidecar.port` | — | `8790` | Sidecar port (127.0.0.1 only) |
| `sidecar.python`, `sidecar.script` | — | `~/.pii-proxy/venv/bin/python3`, `~/.pii-proxy/sidecar/server.py` | Override for a custom install |
| `ocr.url` | `PII_PROXY_OCR_URL` | `http://127.0.0.1:<sidecar.port>` | |
| `ocr.timeoutMs` | — | `120000` | Per sidecar call |
| `ocr.cacheBytes` | — | 256 MB | Redacted media kept in memory (by SHA-256 of the input) |
| `ocr.annotate` | — | `true` | Add a text block listing the tokens painted on each image |
| `ner.enabled` | — | `false` (`true` after `setup` with sidecar) | |
| `ner.url` | `PII_PROXY_NER_URL` (also enables NER) | sidecar URL | |
| `ner.threshold` | — | `0.6` | Minimum score |
| `ner.timeoutMs` | — | `4000` | |
| `ner.scopes` | — | `["user","tool_result"]` | Which content NER reads |
| `ner.onError` | — | `skip` | `block`: refuse the request when NER fails |
| `ner.labelMap` | — | PER/PERSON→NAME, ADDRESS, EMAIL, … | Model label → token label |

Sidecar environment variables (set them in the service environment if needed): `OCR_ENGINE` (`tesseract`\|`rapidocr`), `OCR_LANGS` (`vie+eng`), `OCR_MAX_PIXELS`, `IMAGE_MAX_PIXELS` (80 M), `PDF_MAX_PAGES` (300), `PDF_OCR_DPI` (200), `NER_BACKEND` (`underthesea`\|`hf`\|`gliner`\|`dummy`\|`off`), `NER_MODEL`, `SIDECAR_MAX_BODY`.

### Paths

| Env | Default | Meaning |
|---|---|---|
| `PII_PROXY_HOME` | `~/.pii-proxy` | config, key, sidecar, venv, logs |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | where `setup` writes Claude Code's `settings.json` |
