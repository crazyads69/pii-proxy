# Secrets and API Keys

`detectors.secrets` (on by default) has three layers.

## 1. Provider formats

Formats from the default gitleaks rules, covering every credential entry in Cloudflare DLP's predefined profiles:

- **Cloud**: AWS access key ID (`AKIA…`/`ASIA…`), GCP API key (`AIza…`), Azure client secret, DigitalOcean, Cloudflare (`cfat_`, `cfk_`, `cfut_`)
- **Code hosting / packages**: GitHub (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`), GitLab (`glpat-`), npm (`npm_`), PyPI, Hugging Face, Terraform Cloud, Doppler
- **AI**: Anthropic (`sk-ant-…`, including Claude Code OAuth tokens), OpenAI (`sk-proj-`, `sk-svcacct-`, `sk-admin-`, legacy)
- **SaaS**: Slack tokens and webhooks, Discord webhooks, Stripe (`sk_/rk_` live/test), SendGrid, Twilio, Shopify, Linear, Telegram bot tokens
- **JWT** and **private keys** (PEM: RSA, EC, OpenSSH, encrypted; also `\n`-escaped inside JSON service-account files)

## 2. Credentials inside URLs and headers

- `scheme://user:PASSWORD@host` — only the password is replaced (Postgres, MySQL, MongoDB, Redis, AMQP, HTTPS, …)
- the value after `Bearer`, `Basic`, `Token`, `Bot`

## 3. Secret assignments

A secret-looking **name** (`*_KEY`, `*_SECRET`, `*_TOKEN`, `*PASSWORD*`, `clientSecret`, `privateKey`, `cookie`, `dsn`, `connectionString`, `webhookUrl`, …) assigned a **plausible** value, in `.env`, YAML, JSON, shell, code:

- passwords: ≥ 6 characters, not a plain word
- keys/tokens: ≥ 16 characters and ≥ 3.5 bits/character of entropy (the gitleaks generic threshold)
- a UUID under a `*_KEY`/`*_SECRET` name counts (Heroku keys are UUIDs); under `*Token` it is an id

Not treated as secrets: placeholders and documentation keys (`your-api-key-here`, `<TOKEN>`, `${VAR}`, `xxxxxxxx`, `changeme`, `AKIAIOSFODNN7EXAMPLE`, truncated `eyJhbGci...`), code (`process.env.X`, `block.substring(1)`, `x?.y`, `a ?? b`, type names), look-alike names (`maxTokens`, `input_tokens`, `nextPageToken`, `*_URL`, `*_HEADER`, `*_EXPIRES_AT`), dates, paths (`PWD=/Users/me`), ports, example URL passwords (`user:pass@`).

A secret found by name becomes [sticky](Detectors#sticky-values): if the model later puts it in a `curl` command, that is redacted too.

## Measured

| | Result |
|---|---|
| False positives on 794 MB of real, secret-free code (47,968 files: `node_modules`, Python stdlib and site-packages) | **0.33 per MB** (was 21.8/MB before tuning); most remaining hits are real-format tokens inside examples |
| Misses on 1,000,000 random keys under `API_KEY=` | 0.01% at 24 characters, 0 at 40 |

Re-run the measurement on your own code: `bun run bench/fp/measure-secret-fp.ts <dir>`.

## Known limit: stand-alone secrets

A random key with **no known prefix**, **no secret-looking name** and not in a URL/header — e.g. `curl -d '{"x":"Zq3Lm8…"}'` — is not detected. Measured on the same 794 MB:

| Rule that would catch it | False positives | Recall on 32-char keys |
|---|---|---|
| ≥ 20 chars, entropy ≥ 3.5 | 165 per MB (almost every file broken) | ~100% |
| ≥ 32 chars, entropy ≥ 4.5 | 1.8 per MB | 50–67% |
| 32+ hex chars | 10.9 per MB (hashes, SHAs) | hex keys only |

So it is not enabled. Add your organization's key formats as `customPatterns`.

## Images

In screenshots, OCR-tolerant rules also catch secret lines with `0/O` confusion (`T0KEN=`) and tokens split by spaces (`ghp_ Zq3… 7Vn…`). See [Images and PDFs](Images-and-PDFs).
