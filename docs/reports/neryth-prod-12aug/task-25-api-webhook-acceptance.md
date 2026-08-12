# Task 25 — API key and webhook internal acceptance closure

Status: `INTERNAL_ACCEPTANCE_IMPLEMENTED_EXTERNAL_SANDBOX_PENDING`

## Closed internally

- API keys have a complete create, list, update, rotate, revoke and expiration
  contract. The raw key is revealed only on create/rotate, stored only as a
  bcrypt hash, and scoped to explicit permissions plus at least one active
  tenant facility.
- External API authentication derives the tenant from bounded key material,
  then performs the lookup with the tenant-scoped Prisma client. Facility list,
  work-order list/detail and work-order creation are restricted to the key's
  facility allowlist.
- External work-order creation requires `Idempotency-Key`. The API derives a
  deterministic tenant/key-owned work-order number, returns the prior result
  for an identical retry, rejects payload drift, and resolves a concurrent
  unique-key race by reading the winning result.
- The guarded release fixture creates one expiring, least-privilege,
  single-facility API key. Its private `0600` manifest is repository-external;
  the guarded runner exports only that run-owned raw key and its bounded IDs to
  Playwright.
- `api-webhook-acceptance.spec.ts` has two no-skip, full-manifested cases. They
  prove canonical `/api/external` authentication and facility denial, real key
  rotation/revocation, no secret in management lists, webhook SSRF rejection,
  one-time secret reveal, HMAC body/timestamp/delivery binding, freshness and
  replay rejection.
- Webhook delivery validates every destination, pins an approved DNS address,
  checks the connected peer, rejects redirects, and applies independent total
  and inactivity timeouts. Transient failures use bounded 5/30/120 second
  retries; exhausted/permanent failures enter a dead-letter queue; manual
  replay verifies tenant/subscription ownership and reuses the delivery ID.
- Delivery/management logs contain identifiers and error codes, not raw
  webhook URLs, plaintext HMAC secrets, API keys or authorization headers.

## Evidence

- Focused backend lifecycle/sibling suites: `151/151` passed.
- Direct API/webhook security suites: `29/29` passed.
- Backend TypeScript: `npx tsc --noEmit` passed.
- Playwright discovery: `2` acceptance tests collected, `0` skipped; both full
  title paths are present in `release-suite-manifest.json`.
- Release result verifier self-test: `11` cases passed.
- Loopback webhook receiver contract uses the production
  `timestamp.deliveryId.body` signature and replay ID contract.

## Remaining external gates

- The exact-commit guarded browser/database rehearsal is an independent release
  gate. Until its machine-readable result is attached, this report does not
  claim that the browser lifecycle passed on the final commit.
- No third-party webhook endpoint, provider callback, DNS change or live tenant
  was used. Provider interoperability, provider-side retry observation and a
  human browser review remain external sandbox work.
- No production deployment or data mutation was performed.
