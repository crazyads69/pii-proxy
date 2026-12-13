# FAQ

**Does the model still understand my data?**
Yes, structurally. It sees `PII_NAME_ernlpcua` instead of a name, consistently for the same value, and the type is in the token. It can debug "customer X failed eKYC", write code and tests; files and commands it writes get the real values back.

**Will this get me in trouble with my company?**
It does not bypass the DLP — the DLP still inspects every request. But a tool that changes what passes through a security control should be cleared with your security team. See [Security Model](Security-Model).

**Does it work with a Claude.ai subscription (Pro/Max/Team)?**
Yes. The proxy forwards your login unchanged.

**Why not replace values with realistic fakes?**
A fake card or CCCD still matches the DLP's digit patterns and blocks the session. Letter-only tokens never do.

**Are the tokens secret?**
They are not reversible without the in-memory vault and the key. They are stable for a value across sessions on your machine (that keeps the prompt cache working).

**What happens after a restart?**
The vault is empty, but Claude Code re-sends the conversation in real values, which are redacted to the same tokens again (same key) — the model sees identical history.

**Can I run it for my whole team on one server?**
It is designed for one developer per machine on loopback: responses carry restored real values. A shared deployment would need TLS and authentication in front, which pii-proxy does not provide.

**Does it support Windows?**
The binary and `pii-proxy claude` work; there is no service integration yet.

**What about other AI tools?**
Anything that speaks the Anthropic Messages API and honours a base URL can use it. Only Claude Code is tested.

**How big is the overhead?**
~0.07 ms per small request, a few ms per turn on large histories (cached), ~0.45 s the first time an image is seen.

**Where are Vietnamese-specific rules documented?**
[Vietnam PII Catalog](Vietnam-PII-Catalog) (Vietnamese) maps every category of Decree 356/2025 to a detector.
