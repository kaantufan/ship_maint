# Task 26 — Zapier private-beta connector internal closure

Status: `PRIVATE_BETA_CODE_READY_PROVIDER_REVIEW_PENDING`

## Closed internally

- A committed npm lockfile pins Zapier Platform Core and CLI `19.1.0`; clean
  installs are reproducible. There is no publish/push script.
- Authentication calls the real scoped external API `/auth` endpoint and
  requires tenant identity plus a non-empty facility scope. It does not use a
  generic health check and does not return the API key.
- The connector exposes only routes implemented by Neryth:
  `GET /work-orders` polling and `POST /work-orders` creation. Removed webhook
  subscription/status routes are not advertised.
- Polling uses Zapier pagination metadata, bounded pages of 50 and Neryth's
  stable work-order ID for deduplication. Missing IDs fail closed.
- Create uses a required immutable `Idempotency-Key` header. Zapier retries
  reuse it; the key is excluded from the JSON payload; the backend now provides
  durable replay and payload-drift rejection.
- HTTP classification retries only `429`, `408`/`425` and `5xx` classes with a
  capped delay. Validation/authorization `4xx` responses are not reclassified
  as transient.

## Evidence

- Connector contract: `6/6` passed.
- Zapier local validation: `24` checks passed, `0` failed, `0` publishing
  warnings; `8` non-blocking general warnings remain (dynamic facility/part
  dropdowns, clean-input flags and auth help links/manual URL review).
- Production dependency audit: `npm audit --omit=dev --audit-level=high` found
  `0` vulnerabilities.
- The CLI-only development tree reports transitive audit findings; these are
  not shipped runtime dependencies and remain a tooling upgrade/review item.

## Remaining external gates

- No `zapier push`, private invite, provider sandbox connection, marketplace
  promotion or provider publication was performed.
- Zapier private-beta owner review must confirm branding, auth help links,
  dynamic field ergonomics and provider-side retry/pagination behavior before
  inviting customers.
- No production tenant, provider secret or live work order was used.
