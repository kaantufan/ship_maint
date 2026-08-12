# Task 25 — API/webhook sandbox acceptance

Durum: `PARTIAL_STATIC_ONLY`

- Added loopback-only disposable webhook receiver with HMAC
  `timestamp.body` signing, constant-time comparison, ±300s freshness window,
  bounded body size and replay-key fencing.
- Added guarded Playwright journey; it cannot run without an explicitly
  attested disposable API key/tenant and loopback app.
- Tests: receiver contract `3/3` passed; `node --check` and diff check pass.
- Existing backend API key/webhook suites remain the primary unit contract;
  tenant/facility filtering and SSRF validation are not replaced by this
  receiver.
- Skip/block: no disposable PostgreSQL/API key/provider sandbox, browser,
  webhook endpoint or external callback was available; no real secret/data or
  provider mutation was used. Full API/webhook E2E, latency/retry/dead-letter
  and owner readback remain open.
- Terminal boundary: `READY_FOR_APPROVAL_NOT_DEPLOYED`.
