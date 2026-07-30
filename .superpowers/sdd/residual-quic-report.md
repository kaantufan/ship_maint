# Residual Task C — QUIC/HTTP/3 Closure Report

## Scope

- Base HEAD: `99eaebeb86a1d942398dcaee0e2df36b7b56109c`
- Branch: `codex/close-known-residual-risks-2026-07-29`
- Protected-file exception used exactly as authorized: the existing global
  `servers` block in `Caddyfile` now declares `protocols h1 h2`.
- No Compose, Dockerfile, TLS/origin/WAF/header, application, migration,
  `god-dashboard`, host, or production changes were made.

## Implementation

1. Added `protocols h1 h2` to the existing global Caddy `servers` block.
2. Extended the existing operational-security source contract so that:
   - an explicit frontend UDP 443 publish permits a future intentional protocol
     change; and
   - while UDP 443 is unpublished, the global Caddy server protocol set must be
     exactly `h1` and `h2`.

The contract fails closed when either the global options/server block or the
production frontend service cannot be extracted.

## TDD Evidence

Before the Caddy change, the new contract failed with the single expected
failure:

```text
Operational security contract failed:
- Caddy must disable H3 unless the production frontend explicitly publishes UDP 443
```

After adding `protocols h1 h2`, the same contract passed:

```text
Operational security contract passed.
```

## Validation Evidence

Validation used the existing immutable image
`neryth-router8-validation@sha256:9c2b20d475b1854e024671d7d7b9769ce26f9a09369944594af84a01f02a1539`.
It reports Caddy `v2.11.4` and includes `dns.providers.cloudflare`.
A synthetic format-valid Cloudflare token was used only to provision the
module during validation; no real secret was read.

- `caddy validate --config - --adapter caddyfile`: `Valid configuration`
- `caddy adapt --validate --pretty --config - --adapter caddyfile`: passed
- Adapted authored HTTPS server:

```json
{
  "srv0": {
    "listen": [":443"],
    "protocols": ["h1", "h2"]
  }
}
```

- `npm run check:ops-security`: passed
  - Node tests: `130/130`
  - Operational security source contract: passed
  - The same source contract retains the Cloudflare origin-only,
    trusted-proxy, TLS, and security-header assertions.
- `git diff --check`: passed

## Bounded Runtime Evidence

An unprivileged, unpublished, `--network none` container from the exact
validation image started with the updated Caddyfile. The authored HTTPS server
reported:

```text
server running ... "name":"srv0","protocols":["h1","h2"]
```

No QUIC/HTTP/3 listener or UDP receive-buffer warning was present. The temporary
container was stopped and removed. Caddy also logged the benign
`HTTP/3 skipped because it requires TLS` message for its generated plaintext
HTTP-to-HTTPS redirect server; that TCP-only helper did not open a QUIC listener
and did not emit the receive-buffer warning.

## Self-Review and Remaining Boundaries

- H3 remains intentionally unavailable because production Compose still
  publishes TCP 443 only.
- Enabling H3 later must be an explicit coupled change: publish UDP 443, perform
  the required host/network tuning, and update the source contract.
- Caddy reports the repository's existing formatting warning at line 13. The
  changed line is not the warning source, and formatting the whole protected
  file would have created unrelated churn, so it was left unchanged.
- No production or host runtime was contacted or modified.
