# Detectors

Every string in prompt content (user text, tool results, files read, `tool_use` input, documents, system prompt after the attribution block) goes through the same pipeline:

```
format rules ─┐
key names ────┤
labels/tables ┼─▶ resolve overlaps ─▶ action (token / mask / block) ─▶ sticky registration
context rules ┤
secrets ──────┤
custom ───────┤
NER (sidecar) ┘
```

## Rule families

| Family | How it decides | Example → token |
|---|---|---|
| **Format** | A validator, not just a regex: Luhn + issuer for cards, province code for CCCD, prefix tables for phones | `4111 1111 1111 1111` → `PII_CARD_…`; `0912.345.678` → `PII_PHONE_…` |
| **Keys** | The value of a key whose *name* means PII, in JSON, JS objects, YAML, Python kwargs and `tool_use` input | `"fullName": "Vo Van Vy"` → name redacted even without diacritics |
| **Labels** | `Label: value` in Vietnamese/English prose and forms | `Họ và tên: Trần Thị Bảo Ngọc`, `Địa chỉ: 12 Lê Lợi, Q.1` |
| **Tables** | Cells under a PII column header in markdown tables, `psql`/`mysql` output and OCR'd screenshots | `\| Họ tên \| SĐT \|` → every cell in those columns |
| **Context** | A number near a label word (48 characters); grouped account numbers and CVV/CVC only right after the label | `STK 190366551234`, `STK 1903-6655-1234-01`, `MST 0312345678`, `CMND 123456789`, `CVV: 123` |
| **Names** | Vietnamese surname list + Title Case words, NFC and NFD, UPPER CASE, ASCII forms | `NGUYỄN VĂN AN`, `Nguyen Van An` |
| **Secrets** | Provider formats, URL/header credentials, secret assignments | see [Secrets and API Keys](Secrets-and-API-Keys) |
| **Custom** | Your `customPatterns` | `EMP-004211` |
| **NER** | Local model in the sidecar | `nhờ anh Trí kiểm tra` → `Trí` (see [NER](NER)) |

The full list of Vietnamese data categories and how each is covered is in the [Vietnam PII Catalog](Vietnam-PII-Catalog) (mapped to Decree 356/2025).

## Overlaps

When candidates overlap, the earliest start wins, then the longest span, then priority (token > key > secret > card > CCCD > phone > e-mail > custom > context > format > label > name). Text already shaped like a token is protected, so redacting twice changes nothing (idempotency is property-tested with 20,000 random documents).

## Sticky values

A value found **only through context** (a key name, a label, a table column, NER) is registered as *sticky*: from then on it is replaced wherever it appears as a whole word, even without the context. Example: `"accountNumber": "190366551234"` in a fixture, and later the model writes `curl …/accounts/190366551234` — that occurrence is redacted too. `stickyMinLength` (6) keeps short words out.

## Things that are deliberately left alone

- UUIDs, git SHAs and long hex strings (digits inside them are not phones/CCCD/cards)
- Timestamps and dates in logs
- Province and city names, `git@github.com`-style remotes, `example.com` e-mails (allowlist)
- Code identifiers and expressions (see the secret rules)

## Why tokens and not fake values

A realistic fake value (another valid card number, another 12-digit CCCD) still matches the DLP's own patterns and gets the session blocked. Tokens are `PII_<TYPE>_<8 letters a–z>`: no digits, no `@`, derived with HMAC-SHA256 from your key, so the same value always gets the same token and the model can still tell two customers apart.

## Test what is detected

```bash
pii-proxy scan tests/fixtures/customers.json
kubectl logs deploy/api | pii-proxy scan -
```
