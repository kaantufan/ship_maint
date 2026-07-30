# Residual Task C — QUIC/HTTP/3 Closure Report

## Scope

- Base HEAD: `99eaebeb86a1d942398dcaee0e2df36b7b56109c`
- Branch: `codex/close-known-residual-risks-2026-07-29`
- Protected-file exception used exactly as authorized: the existing global
  `servers` block in `Caddyfile` now declares `protocols h1 h2`.
- The deployment entrypoint and its tests now validate Caddy's parse-time
  environment before deriving `PUBLIC_APP_URL` or starting a build.
- No Compose, Dockerfile, further Caddy, TLS/origin/WAF/header, application,
  migration, `god-dashboard`, host, or production changes were made.

## Implementation

1. Added `protocols h1 h2` to the existing global Caddy `servers` block.
2. Added the exported deterministic contract module
   `scripts/lib/quic-contract.cjs`:
   - its narrow, indentation-aware Compose parser reads only
     `services.frontend.ports`, supports short and long port syntax, ignores
     comments and block-scalar contents, and rejects missing, duplicate,
     aliased, ambiguous, or unsupported extraction structures;
   - its Caddy parser finds the global options block with balanced-brace
     scanning, enumerates every authored `servers` block, and rejects qualified
     listener overrides, duplicate blocks, duplicate/missing protocol
     directives, H3, and unparseable blocks;
   - its preprocessor guard rejects every import inside global options and every
     depth-zero top-level import, so imported content cannot inject a hidden
     global block or server override;
   - parse-time environment expansion is allowed only for the current exact
     non-structural contexts: global `ACME_EMAIL`, the four `APP_DOMAIN` site
     labels, `DNS_PROVIDER` plus `DNS_API_TOKEN` inside `tls`, and the two
     `APP_DOMAIN` redirect forms. Standalone/global expansion and expansion in
     `servers` or `protocols` structure is rejected.
3. Replaced the inline regex in `scripts/check-ops-security.cjs` with the
   exported contract and added `scripts/quic-contract.test.cjs` to the
   operational-security gate as a separate Node test invocation.

The current safe rule is unconditional: exactly one unqualified global
`servers` block must contain exactly one `protocols h1 h2` directive. Detecting
a real UDP 443 publish does **not** automatically permit H3; enabling H3
requires an explicit coordinated update to Compose, host/network tuning, and
this contract.

## Caddy Runtime Environment Guard

The sourced Bash helper `scripts/lib/caddy-env-guard.sh` now validates and
exports the exact effective values consumed by Compose/Caddy:

- `APP_DOMAIN` is required and must be a bounded, lowercase RFC-style
  hostname with valid label boundaries;
- `ACME_EMAIL` defaults to `admin@${APP_DOMAIN}` and must be one bounded,
  single email token;
- `DNS_PROVIDER` defaults to and must equal `cloudflare`;
- `DNS_API_TOKEN` is required, bounded to 1-256 characters, and limited to
  the token-safe `[A-Za-z0-9_-]` alphabet.

All four values reject whitespace, control/newline, brace, and structural
injection. The helper emits only the rejected variable name, never its value
or the DNS token. The accepted effective values are exported and made
read-only. `scripts/deploy.sh` sources the helper once, then calls
`validate_and_export_caddy_env` on the line immediately after `source .env`
and before `PUBLIC_APP_URL`, Docker build, or any deployment mutation.

The deployment test fixture now uses `DNS_PROVIDER=cloudflare` plus a
synthetic token while retaining `CLOUDFLARE_PURGE_REQUIRED=false`; it no longer
relies on the invalid `none` provider.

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

During reviewer hardening, the hostile fixture suite was added before its
exported module and first failed closed with `MODULE_NOT_FOUND`. After the
structural parsers were implemented and preprocessor bypasses were closed, all
`38/38` focused tests passed. Fixtures
cover:

- UDP-looking text in comments, environment values, block scalars, and another
  service without treating it as `frontend.ports`;
- real short-form and long-form UDP 443 detection;
- H3 rejection even when UDP 443 is genuinely published;
- listener-specific `servers :443` override rejection;
- missing/duplicate Compose and Caddy extraction boundaries;
- anchors, merge keys at both extraction and port-entry boundaries, port ranges,
  ambiguous indentation, duplicate protocol directives, unbalanced braces,
  quoted/comment braces, placeholder site labels, and trailing global blocks;
- imports inside global options, top-level imports before or after the global
  block, standalone `{$GLOBAL_OPTIONS}`, env expansion in listener/protocol
  structure, and a known env variable reused in the wrong context.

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
  - Caddy environment guard fixtures: `33/33`
  - QUIC hostile fixtures: `38/38`
  - Existing operational Node tests: `130/130`
  - Operational security source contract: passed
  - The same source contract retains the Cloudflare origin-only,
    trusted-proxy, TLS, and security-header assertions.
- Deploy rollback/email/forward-recovery tests run separately: `75/75`
- Exact hostile environment probe:
  - multiline `ACME_EMAIL` containing a `servers { protocols h1 h2 h3 }`
    payload exited `1` with `Invalid ACME_EMAIL`;
  - the downstream exact `caddy adapt --validate` command was not reached;
  - neither the payload nor the synthetic DNS token was echoed.
- `git diff --check`: passed

## Bounded Runtime Evidence

An unprivileged, unpublished, `--network none` container from the exact
validation image started with the updated Caddyfile. The authored HTTPS server
reported:

```text
server running ... "name":"srv0","protocols":["h1","h2"]
```

The generated `remaining_auto_https_redirects` helper is plaintext TCP `:80`.
Caddy logged `HTTP/3 skipped because it requires TLS` for that helper.
Fail-closed inspection of `/proc/net/udp` and `/proc/net/udp6` found no UDP
listener on port 80 or 443, and no UDP receive-buffer warning was present.
The helper's advertised capability list is therefore not an active QUIC
listener. Both temporary containers were stopped and removed.

## Self-Review and Remaining Boundaries

- H3 remains intentionally unavailable because production Compose still
  publishes TCP 443 only.
- Enabling H3 later must be an explicit coupled change: publish UDP 443, perform
  the required host/network tuning, and update the source contract.
- Caddy reports the repository's existing formatting warning at line 13. The
  changed line is not the warning source, and formatting the whole protected
  file would have created unrelated churn, so it was left unchanged.
- No production or host runtime was contacted or modified.
