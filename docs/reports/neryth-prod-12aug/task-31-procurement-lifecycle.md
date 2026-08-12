# Task 31 — Procurement lifecycle closure

Status: `IMPLEMENTATION_GREEN_RELEASE_MANIFEST_BLOCKED`

- Immutable source base: `e40f13737af22380571b7d88a69431b8f5d156b9`
- Task 30 implementation: `45bace3875eff3fb4654470ef27da2ee2e3a2728`
- Task 30 evidence: `563a92b2d666518933b42c99964bd5034cdfadab`
- Task 31 implementation: `e5a45e51333823a6be18dc35831926c62506038c`
- Task 31 guarded-browser selector follow-up: `5dc787f7b7d81f3b526339f25bbfcfed6a383a4e`
- Exact tested Task 31 SHA: `5dc787f7b7d81f3b526339f25bbfcfed6a383a4e`
- Branch: `codex/Neryth_prod_12Aug-core-lifecycle`
- Worktree: `/Users/kaantufan/Desktop/neryth-prod-12aug-core-lifecycle`
- No production, provider, DNS, store, external-service, native, or mobile write was performed.
- No Prisma schema or migration change was required; the immutable baseline was not edited.

## Closed contracts

1. Purchase receipt is manager-or-higher only at both route and service boundaries.
   The authorization response no longer advertises `RECEIVE` to technicians.
2. Receipt commands require the purchase-order aggregate version, each line's
   exact prior received quantity, and each linked inventory item's version.
   Unsupported root and line fields fail closed.
3. The receipt transaction locks the order, sorted order lines, and sorted stock
   rows; it validates every mutable expectation before creating a receipt or
   stock/audit side effect. Stock mutation uses the client-observed version.
4. Same-key concurrent receipts serialize and replay one committed result;
   payload drift fails closed. Receipt, line, aggregate, stock, audit, outbox,
   and command effects share one rollback boundary.
5. The live actor role/facility/assignment check remains inside the durable
   command transaction, so an authorization downgrade between preflight and
   mutation produces no receipt effect.
6. Organization-wide material-request and purchase-order reads omit inactive or
   deleted facilities. Purchase-order facility enrichment is explicitly tenant
   and live-facility scoped.
7. Material-request create and receipt payloads use exact-field validation.
   Quantity and money values are canonical decimal strings on the HTTP wire;
   all JSON numbers are rejected at that boundary.
8. The legacy unaudited purchase-order hard-delete HTTP mutator returns `410`
   with `PROCUREMENT_LEGACY_MUTATOR_DISABLED`; the service hard-delete entry
   point was removed. The versioned/idempotent/audited cancel transition is the
   supported lifecycle operation.
9. The purchase-order detail UI sends the observed order, line, and inventory
   versions. The guarded browser journey proves supplier creation, exact decimal
   PO creation, idempotency headers, submission, pending approval, and separation
   of duties.

## TDD receipts

- Initial backend RED: `11 failed / 75 passed` across the first five focused
  files. Minimum authorization, exact receipt, and inactive-facility changes
  turned the focused set GREEN.
- Initial frontend RED: `3 failed / 14 passed`; the API and detail page then sent
  all aggregate/line/stock expectations and passed `17/17` focused tests.
- Unknown-field RED: `1 failed`; exact root/item field validation made it GREEN.
- Self-review found the legacy hard-delete bypass. Its RED receipt was
  `2 failed / 47 passed`; removing the service mutator and returning the stable
  `410` contract produced `49/49` GREEN.
- Final key backend focused command:

  ```text
  npx vitest run src/routes/procurementCoverageWave.test.ts \
    src/services/purchaseOrderService.test.ts \
    src/services/purchaseReceiptService.test.ts \
    src/services/materialRequestService.test.ts \
    src/services/procurementAuthorizationService.test.ts \
    src/services/procurementWorkflowService.test.ts
  Test Files 6 passed (6)
  Tests      94 passed (94)
  ```

- The first guarded Task 31 browser attempt reached the created PO but timed out
  because the test looked for the abbreviated accessible name `Submit`; the
  real translated button is `Submit for Approval` / `Onaya Gönder`. The narrow
  selector follow-up commit corrected that test-only mismatch; the final raw
  guarded result records the journey as passed.

## Real PostgreSQL acceptance

The opt-in suites ran against disposable `pgvector/pgvector:pg16` container
`neryth-task31-pg-0812`, database `neryth_task31`, on loopback port `55441`.
The application runner was deliberately unprivileged:

```text
task31_runner|super=false|bypassrls=false|createdb=false|createrole=false
49 successfully applied migrations
```

Command shape:

```text
NERYTH_INVENTORY_SUPPLIER_TEST_DATABASE_URL=<disposable runner URL> \
NERYTH_MR_PO_MAPPING_TEST_DATABASE_URL=<disposable runner URL> \
NERYTH_PART_UPDATE_TEST_DATABASE_URL=<disposable runner URL> \
NERYTH_PROCUREMENT_LIFECYCLE_TEST_DATABASE_URL=<disposable runner URL> \
NERYTH_PO_CANCEL_RECEIPT_TEST_DATABASE_URL=<disposable runner URL> \
npx vitest run \
  src/__tests__/integration/inventory-supplier-concurrency.postgres.test.ts \
  src/__tests__/integration/material-request-po-receipt.postgres.test.ts \
  src/__tests__/integration/part-update.postgres.test.ts \
  src/__tests__/integration/procurement-lifecycle.postgres.test.ts \
  src/__tests__/integration/purchase-order-cancel-receipt.postgres.test.ts

Test Files 5 passed (5)
Tests      25 passed (25)
```

The new Task 31 file passed `7/7`: full request-to-receipt lifecycle, technician
denial with zero effects, stale aggregate/line/inventory expectations, concurrent
same-key replay plus payload-drift conflict, audit-failure rollback, live role
downgrade interleaving, and inactive-facility read omission.

Cleanup receipt:

```text
TASK31_PG_CLEANUP containers=0 port_55441_listeners=0
```

The database was disposable, contained no production data, and is not
recoverable after cleanup.

## Full gates

| Gate | Result |
| --- | --- |
| Backend Vitest | `227 passed / 14 skipped` files; `4,400 passed / 98 skipped` tests |
| Frontend Vitest | Two ordinary parallel attempts exposed unrelated timing flakes in AccessManagement then Login; both failing tests passed alone. Serialized complete rerun: `134/134` files, `2,597/2,597` tests passed |
| Backend TypeScript build | passed |
| Backend ESLint | passed |
| Frontend TypeScript + Vite build | passed; `6,623` modules transformed |
| Frontend ESLint | passed |
| Strict i18n parity | passed; 11 locales, 2,851 keys each, zero missing/extra/empty |
| i18n sector leak | passed |
| Raw SQL tenant scope | passed; 453 TS files, 68 call sites, 10 reviewed exemptions |
| Upsert tenant scope | passed; 453 TS files, 7 call sites, zero violations |
| API contract | passed; 318 client calls matched 396 backend routes |
| Scope contract | passed against immutable base |
| No-new-`any` | passed against immutable base; an intermediate 39-occurrence RED was reduced to zero |
| Diff whitespace check | passed |

## Guarded browser evidence

The final exact clean SHA was exercised with:

```text
NERYTH_RELEASE_EXPECTED_SHA=5dc787f7b7d81f3b526339f25bbfcfed6a383a4e \
NERYTH_RELEASE_SUITE=full \
NERYTH_RELEASE_LOAD_PROFILE=none \
bash scripts/run-guarded-predeploy-acceptance.sh
```

The launcher completed hermetic backend/frontend production builds, deployed all
49 migrations to a fresh owned database, and ran the real Chromium suite. A
private read-only copy of the raw JSON was inspected before the runner's mandated
temporary-directory deletion, then deleted. It contained:

```text
passed=32 skipped=9 failed=0 timedOut=0
TASK31 tests/e2e/procurement-lifecycle.spec.ts = passed
GUARDED_PROCESS_GROUP_CLEAN original_exit=0 members=0
```

Final cleanup readback was:

```text
global_zero={adminUsers:0,adminSessions:0,adminPasskeys:0,adminAuditLogs:0,
companies:0,users:0,outbox:0,deliveryEvents:0,materialRequests:0,
purchaseOrders:0,purchaseReceipts:0,procurementAudits:0,inventoryItems:0}
containers=0 owned_volumes=0 owned_ports=0 attested_pids=0 process_groups=0
load_secret_files=0 temp_files=0 recovery_record=consumed sha_unchanged=1 tree_clean=1
```

The top-level launcher exits fail-closed after raw Playwright success because the
frozen shared `tests/e2e/release-suite-manifest.json` does not register 13 tests
currently collected by the full suite, including Task 30 and Task 31. It reports
`Extra release tests` before validating their statuses. Shared manifest ownership
is outside Tasks 30/31, so it was not edited. The Task 31 browser journey is
green, but the repository-wide guarded release gate remains blocked until the
manifest owner registers the exact identities and reruns the launcher.

## Self-review and residual risk

- Tenant/facility/RBAC boundaries fail closed. No global Prisma client was added
  for application tenant data; raw SQL locks include `companyId`.
- Receipt validation precedes every irreversible effect. Real interleaving and
  rollback tests prove no partial receipt, line, stock, command, or audit write.
- Exact decimal/version requirements intentionally break stale pre-Task31 receipt
  clients with a validation error. The web caller is upgraded; native/mobile
  procurement writes remain closed and were not changed.
- Pre-existing in-process compatibility lifecycle helpers remain for old trusted
  scripts/tests, but HTTP transitions use durable command services. The only
  unaudited HTTP hard-delete route was closed.
- The frozen release manifest is the only known Task 31 gate blocker. No deploy
  or external mutation was attempted.
