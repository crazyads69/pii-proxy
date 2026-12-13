# Security policy

pii-proxy is a privacy tool, so a detection miss that sends real personal data or a
secret upstream, or anything that writes real values to disk or logs, is treated as a
security bug.

## Reporting

Report privately through **GitHub → Security → Report a vulnerability** (private
vulnerability reporting) on `crazyads69/pii-proxy`. Do not open a public issue.

**Never include real personal data or real secrets** in a report. Use synthetic values
in the same format (for example a Luhn-valid test card `4111 1111 1111 1111`, a CCCD
with a valid province code and invented digits).

You can expect an acknowledgement within 3 working days and a fix or mitigation plan
within 14 days for confirmed issues. Fixed issues are credited in the release notes
unless you ask otherwise.

## Supported versions

Only the latest release receives fixes. `pii-proxy upgrade` installs it.

## Scope

In scope: redaction misses for documented detectors, restore errors that leak tokens or
values to the wrong place, the proxy or sidecar writing values to disk/logs, the
installer/upgrader accepting an unverified binary, sidecar input handling (image/PDF
parsing), anything reachable from another machine when bound to 127.0.0.1.

Out of scope: values no documented detector claims to find (open a normal issue with a
synthetic example instead), and data you allowed through `allowlist` or `media: pass`.

## Verifying a release

Every binary has a SHA-256 in `SHA256SUMS` and a build provenance attestation:

```bash
gh attestation verify pii-proxy-darwin-arm64 -R crazyads69/pii-proxy
```

The installer and `pii-proxy upgrade` check the checksum always, and the attestation
whenever the GitHub CLI is installed.
