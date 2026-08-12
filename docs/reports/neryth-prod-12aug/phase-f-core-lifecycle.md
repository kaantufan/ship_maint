# Faz F — Core CMMS lifecycle checkpoint (Tasks 30–34)

- Source SHA: `8f36c4000209cb2652971c01d688800549c3c573` (exact implementation checkpoint)
- Status: `PARTIAL_STATIC_AND_UNIT`
- No production, provider, DNS, store, or real-user mutation was performed.

## Existing contract evidence

The current product already exposes the work-order/maintenance/checklist/time/QR,
inventory/procurement, compliance/document, and notification/report surfaces. The
focused unit/route suites below were run against the isolated exact-SHA worktree:

| Slice | Evidence | Result |
|---|---|---:|
| Work-order, maintenance, QR, inventory, suppliers, purchase, compliance/document, reports and notification backend suites | 17 Vitest files | 511 passed |
| Work-order, checklist, maintenance, inventory, procurement, certificate, survey, report, compliance and notification frontend suites | 13 Vitest files | 186 passed |
| Strict i18n parity | 11 locales, 2,833 keys | passed |

## Boundary and skips

The required disposable PostgreSQL lifecycle suites were not run because no
`RUN_POSTGRES_INTEGRATION=1`/`DATABASE_URL` fixture is available in this worktree.
Real browser E2E was not run because the Playwright dependency/fixture is not
installed. Therefore this checkpoint does not claim race/concurrency, cross-facility
database readback, browser state coverage, or release readiness.

The implementation remains bounded by the plan: no invoice ingestion/matching,
automatic billing/payment, paywall, sensor/edge, external telemetry, telemetry
processing, WhatsApp Business, or OCR capability was added.

## Open gates

1. Run each disposable PostgreSQL lifecycle suite with two companies, two facilities,
   every role, stale versions, duplicate submissions, and foreign IDs.
2. Run guarded browser journeys for work execution, procurement, compliance evidence,
   notification/export, keyboard and screen-reader states.
3. Record rollback and export-resource exhaustion evidence before any release claim.
