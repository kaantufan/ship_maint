# CP3 — Draft Purchase Order Idempotency / CAS Final Review

Date: 2026-07-15
Worktree: `/Users/kaantufan/Desktop/neryth/neryth-maintenance-cp2-cp4`
Branch: `codex/maintenance-cp2-cp4`

## Scope

This bounded review covered the two remaining CP3 concerns: direct draft
purchase-order `POST /purchase-orders` and `PUT /purchase-orders/:id`, plus
the work-order material consume/return path that connects maintenance usage to
inventory stock.

## Findings and resolution

### Draft PO create — fixed

The previous route called the legacy service directly and had no
`Idempotency-Key`. Concurrent retries could create multiple draft POs. The
route now uses `createPurchaseOrderDurable`:

- `PURCHASE_ORDER_CREATE` is a dedicated `ProcurementCommandType` value.
- The server generates the PO id, prepares the PO and its items in the same
  transaction as the command row, and keeps the composite parent FK strict.
- `lockIdempotencyKey: true` serializes same-tenant key races.
- The generated PO id is excluded from the payload hash, so a losing race
  replays the committed winner.
- The command result is stored as a Decimal-safe JSON projection.
- A `CREATE` procurement audit is written in the same transaction.
- `persistFailedCommand: false` is deliberate: a rolled-back prepared parent
  must never leave a dangling failed command row.

### Draft PO update — fixed

The previous route edited the draft without a version predicate and without an
idempotency key. It now uses `updatePurchaseOrderDraftDurable`:

- `expectedVersion` is required and normalized at the HTTP boundary.
- `PURCHASE_ORDER_UPDATE` is a dedicated command type.
- `updateMany` predicates on tenant, PO id, `DRAFT` status and exact version;
  a stale writer receives `PROCUREMENT_VERSION_CONFLICT`.
- A successful edit increments `PurchaseOrder.version` atomically.
- Item replacement stays in the same transaction as the CAS update.
- Same-key retries replay the stored result; changed payloads conflict.
- An `UPDATE` procurement audit is persisted with the command.
- A technician may edit only their own PO; managers/admins remain eligible.

### Prisma relation boundary — runtime defect found and fixed

The first implementation passed `companyId`/`facilityId` into Prisma's checked
nested item create input. Unit mocks did not expose this, but a real PG16
rehearsal failed with `Unknown argument companyId`. The nested write now uses
explicit tenant-safe `company.connect`, `facility.connect` and optional
`part.connect` composite references. This was re-run against PG16 successfully.

### Work-order material use/return — verified and polished

The existing CP3 ledger already had durable `WORK_ORDER_CONSUME` and
`WORK_ORDER_RETURN` commands, inventory version CAS, line version CAS,
idempotency replay, facility/tenant checks, and a no-over-return guard. The UI
now exposes the same Decimal(18,3) contract (`step/min = 0.001`) for both use
and return quantities instead of restricting consumption to integer steps.

## Schema / migration changes

- `backend/prisma/schema.prisma`: added `PURCHASE_ORDER_CREATE`,
  `PURCHASE_ORDER_UPDATE`, and audit action `UPDATE`.
- `backend/prisma/migrations/20260715100000_procurement_draft_commands/migration.sql`:
  forward-only enum additions; baseline migration untouched.
- `backend/src/services/procurementCommandService.ts`: excludes the generated
  PO id from create idempotency hashes.

## Exact verification evidence

### Unit / contract tests

- Backend focused procurement + PO suite: **17/17 passed**
  (`procurementDraftPurchaseOrder.test.ts`, `purchaseOrderService.test.ts`,
  `procurementWorkflowService.test.ts`, `procurementMigrationContract.test.ts`).
- Work-order material + inventory suite: **55/55 passed**.
- Frontend PO API/create suite: **7/7 passed**.
- Backend `npx tsc --noEmit`: passed.
- Frontend `npx tsc --noEmit`: passed.
- Backend targeted ESLint with `--no-ignore --no-warn-ignored`: passed with
  **0 errors / 0 warnings**.
- Frontend targeted ESLint with `--no-ignore --no-warn-ignored`: passed with
  **0 errors / 0 warnings**.
- `git diff --check`: passed.

### Disposable PostgreSQL rehearsal

Target: PostgreSQL 16.11 + pgvector on `127.0.0.1:55440`, database
`neryth_cp4`. `prisma migrate deploy` applied the new migration, and a second
run reported no pending migrations.

The live service script proved, against seeded tenant data:

1. draft create committed one PO;
2. same key + same payload replayed the same command id and did not create a
   second PO;
3. fractional quantity `1.5` and unit price `2.25` persisted through the
   Decimal fields;
4. update with version `1` committed version `2`;
5. stale version `1` was rejected with `PROCUREMENT_VERSION_CONFLICT`.

A second PG16 probe created and cleaned a PO with a real facility-local
`partId`; the persisted item retained the expected `partId`, `facilityId` and
`companyId`, proving the checked composite relation path as well as the
fractional/no-part path.

The same checked relation helper was also applied to the approved
material-request → PO conversion path. A disposable approved request with a
`1.5` quantity converted successfully on PG16; its PO item retained the
tenant/facility scope and Decimal quantity, and all probe rows were cleaned.

The rehearsal cleaned its temporary PO, items, command and audit rows. No
production database or outer `codex/landing-page` worktree was touched.

## Residual risk / boundary

- Legacy Float aggregate mirrors (`PurchaseOrder.totalAmount` and item money
  mirrors) remain for compatibility; Decimal line fields are authoritative and
  all new draft mutation arithmetic uses Decimal. Removing those mirrors would
  be a separate data-contract migration, not a draft idempotency defect.
- The disposable script intentionally ran without a worker `.env`; the app
  logged that the post-commit procurement outbox enqueue was unavailable. The
  database command/audit/PO transaction still committed correctly, and the
  production worker path is covered by the existing outbox/reconciliation
  tests. This is an environment setup note, not a code warning.

## Verdict

For the reviewed CP3 boundaries, **P0 = 0, P1 = 0, actionable P2 = 0**.
Direct draft create/update now have a durable idempotency + optimistic-CAS
contract, and work-order material use/return is connected to exact-decimal
inventory movements with UI parity.
