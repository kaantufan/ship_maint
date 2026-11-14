# Fix report: functional reliability + database batch (FUN-02/03, DB-01/06/09/11/12, INT-02..05, FUN-I18N-04)

Branch `audit/full-system-audit-20261114`. No git write operations were run. Database used: `neryth_fix4` (tests) and `neryth_mig` (migration rehearsal), Docker container `neryth-audit-pg`. `npx prisma generate` was NOT run (schema change is `@@index` only).

Test command (all runs): `cd backend; U=postgresql://test:test@127.0.0.1:55432/neryth_fix4; DATABASE_URL=$U DIRECT_URL=$U JWT_SECRET=ci-test-secret-key-not-for-production NODE_ENV=test npx vitest run <files>`.
The two real-database suites are opt-in (same pattern as the existing `*.postgres.test.ts`): add `NERYTH_FUNCTIONAL_TEST_DATABASE_URL=$U`. Without it they are skipped, so default CI exercises the mock-based tests only.

"Failed before" evidence: for each finding I put the pre-fix file back from `git show HEAD:<path>` (read-only), ran the new tests, then restored the fixed file. Counts are quoted below.

## Summary

| Finding | Status |
|---|---|
| FUN-02 duplicate PM work orders | FIXED & VERIFIED |
| FUN-03 / DB-12 soft-delete, archived facility, ON_HOLD | FIXED & VERIFIED |
| DB-11 unbounded scanner | FIXED & VERIFIED (cursor batches; memory bound itself is argued, not measured) |
| DB-01 `WorkOrderAudit` never written | FIXED & VERIFIED (for the paths in my files; other writers listed under "Not covered") |
| INT-02 CSRF blocks webhook | FIXED & VERIFIED |
| INT-03 HMAC over re-serialized body | NOT FIXED: raw body is not available; needs `index.ts` change (below) |
| INT-04 / DB-06 webhook not atomic/idempotent | FIXED & VERIFIED (also on real PostgreSQL, 8 concurrent deliveries) |
| INT-05 Turnstile no timeout | FIXED & VERIFIED |
| DB-09 missing FK indexes | FIXED & VERIFIED on the production copy |
| Quick win #7 WO number retry | FIXED & VERIFIED (`createWorkOrder`, webhook) |
| Quick win #8 approved record delete | FIXED & VERIFIED |
| FUN-I18N-04 hard-coded tr-TR/TRY | PARTIALLY FIXED: exporter fixed; tenant locale/currency does not exist, and `routes/reports.ts` still hard-codes tr-TR |

## FUN-02 (High): planned-maintenance generator duplicates

- Root cause: dedupe key was "an active WO exists for the part" (`DRAFT|OPEN|IN_PROGRESS`); after completion the part's `nextMaintenanceDate` only advances on approval, so each daily run created another WO.
- Change, `backend/src/utils/workOrderScheduler.ts` `generatePlannedWorkOrders`: per candidate part, one `prisma.$transaction` that (1) takes `pg_advisory_xact_lock(hashtextextended('planned-work-order:<companyId>:<partId>', 0))`, (2) re-reads the part's `nextMaintenanceDate` under the lock and skips if it moved or the part is gone, (3) skips if a non-deleted WO exists for the part that is either open (`DRAFT|OPEN|IN_PROGRESS|ON_HOLD`) or `PLANNED` with `scheduledDate = part.nextMaintenanceDate` (any status, so a COMPLETED-awaiting-approval or CANCELLED order for the same due date counts), then (4) creates. The check and create are atomic per part and serialised across processes, so boot run + cron + replicas cannot double-create. Wrapped in `retryOnWorkOrderNumberCollision`.
- Decision: a CANCELLED planned WO for the current due date is NOT regenerated (the user decided that cycle; the part still shows as overdue in the maintenance notifications). A soft-deleted one IS regenerated (FUN-03). Say if you want CANCELLED to regenerate; it is one line in the `OR`.
- Unique constraint NOT added (as instructed). Follow-up SQL is in the function's doc comment:
  `CREATE UNIQUE INDEX "work_orders_planned_part_cycle_key" ON "work_orders" ("companyId","partId","scheduledDate") WHERE "type"='PLANNED' AND "deletedAt" IS NULL AND "partId" IS NOT NULL;` preceded by the duplicate pre-check `SELECT "companyId","partId","scheduledDate",count(*) FROM work_orders WHERE type='PLANNED' AND "deletedAt" IS NULL AND "partId" IS NOT NULL GROUP BY 1,2,3 HAVING count(*)>1;`. Needs a product decision: it also forbids a user creating a second PLANNED WO for the same part and date.
- Tests (real DB), `backend/src/utils/workOrderScheduler.postgres.test.ts`: run twice -> 1 WO; 3 concurrent runs x 3 parts -> 1 each; 3 days in a row with a fake clock while the WO is COMPLETED and unapproved -> still 1; CANCELLED same cycle -> 1; ON_HOLD with a different date -> 1; full real flow `generate -> start -> completeWorkOrder -> (3 days later, unapproved: still 1) -> reviewMaintenanceRecord(APPROVED) -> advance clock into the next window -> 3 runs (2 concurrent)` -> exactly 2 WOs total, the second with `scheduledDate = new nextMaintenanceDate`. Mock tests in `backend/src/utils/utils.test.ts` cover lock-before-check-before-create order, due-date-moved skip, and the where clause.
- Failed before: 9 of 15 real-DB tests failed on the HEAD scheduler (e.g. `expected [3 orders] to have a length of 1`). After: 15/15.

## FUN-03 / DB-11 / DB-12: eligibility and bounded scans

- Root cause: raw client without soft-delete/active filters; unbounded `findMany` with `include company`.
- Changes:
  - `backend/src/utils/notifications.ts`: new exported `schedulablePartWhere(now)` (live part/system/facility, `facility.isActive: true`, company active/not suspended/subscription valid), `loadCompanyAdmins` (admins now also require `deletedAt: null`), `PART_SCAN_BATCH_SIZE = 500`. `checkMaintenanceNotifications` now reads parts with keyset pagination (`orderBy id`, `take 500`, `cursor`), `select` instead of `include company`, per-company dedupe sets cached across batches, and the dedupe query gains `createdAt >= start of the local day` (matches `dailyKey`, lets `notifications.createdAt` be used).
  - `backend/src/utils/workOrderScheduler.ts`: same filters and batches for the generator; overdue scan now has `deletedAt: null`, `assignedToId not null`, excludes WOs on archived/deleted facilities (WOs with no facility are still notified, as before), is batched by cursor, uses `select`. Assignee is the first ACTIVE, non-deleted `PartAssignment` of the same company (a deactivated user no longer receives generated work; the WO becomes an unassigned DRAFT).
- ON_HOLD decision: the rest of the code (`getWorkOrderStats`: "ON_HOLD is still open work; it is paused, so it never counts as overdue") treats ON_HOLD as open but never overdue. So ON_HOLD blocks a duplicate planned WO and is excluded from overdue notifications. Consistent with DB-12's remark for generation; I did NOT add ON_HOLD to overdue, deliberately.
- Cross-tenant write safety (how I verified): the scheduler uses the unscoped client by design. Every row it writes takes `companyId` from `part.system.facility.companyId` (the row being processed); a part whose own `companyId` differs from its facility's company is skipped and logged; the assignee is accepted only if the assignment row's `companyId` equals it; admins come from a query keyed `companyId IN (...)` and are grouped by their own `companyId`, and `createdById` is taken from that company's list; the advisory-lock key, the dedupe `findFirst` and the `create` all carry that same `companyId`; notifications are written with it. Proven by tests: mock test "never assigns a user from another company", "skips a part whose company disagrees", and the real-DB test with two tenants where every WO, notification and attribution carries only its own tenant's ids and no notification reaches the other tenant's users. Two composite FKs (`parts_system_company_fkey`, `systems_facility_company_fkey`) already make part/system/facility companies agree in the database; the code check is defence in depth.
- Tests: real DB: soft-deleted generated WO is regenerated (2 rows, 1 live); soft-deleted overdue WO produces no notification while the live control does, and a second run does not re-notify; archived-facility tenant gets no WO and no overdue notification while the control tenant does; inactive / suspended / expired-subscription company gets none; deactivated assignee -> unassigned DRAFT; 505+ parts across a batch boundary lose and repeat nothing. Mock tests assert pagination (`take`, `cursor`, `skip: 1`) and the `isActive: true` filter for both scanners.
- Failed before: see FUN-02 count (same file): soft-delete, archived, overdue and assignee tests failed on HEAD.
- Not measured: actual memory reduction; batches bound the in-process row count to 500 parts plus their facility/system names.

## DB-01 (High): WorkOrderAudit written transactionally

- Root cause: model existed, no writer.
- Changes in `backend/src/services/workOrderService.ts`: private `recordWorkOrderAudit(tx, ...)` (actor id and name snapshot; name taken from the live actor when known, else one `user.findFirst`). Called inside the existing transactions, after the claim succeeds:
  - `changeWorkOrderStatus`: one `STATUS_CHANGE` row (covers start, hold-less transitions, cancellation, reopen).
  - `completeWorkOrder`: one `STATUS_CHANGE IN_PROGRESS -> COMPLETED`, metadata `{ maintenanceRecordId }`.
  - `assignWorkOrder`: one `ASSIGNMENT` row (old/new assignee ids, names in metadata) plus a `STATUS_CHANGE DRAFT -> OPEN` row when assigning auto-opens a draft.
  - `updateWorkOrder`: one `ASSIGNMENT` row when the assignee changes (other field edits are not audited; the model's actions are STATUS_CHANGE/ASSIGNMENT/APPROVAL/COST_UPDATE/ESCALATION).
  - `backend/src/services/maintenanceService.ts` `reviewMaintenanceRecordInTransaction`: one `APPROVAL` row (`PENDING -> APPROVED|REJECTED`, reason = review comment, metadata `{ maintenanceRecordId }`) when the record is linked to a work order, in the review transaction (covers web and the mobile review path, which calls this function).
  No columns added; no migration.
- Tests: `workOrderService.full.test.ts` (new describe "work order audit trail (DB-01)", 10 tests): each transition writes exactly one row with correct actor/from/to; the row is written inside `$transaction` and after the status claim; rejected transitions and lost claims (OptimisticLockError) write none. `maintenanceService.test.ts`: APPROVED and REJECTED write one `APPROVAL` row; none for unlinked records or when the review claim loses. Real DB: the complete + approve flow in the FUN-02 test asserts the persisted rows `[STATUS_CHANGE IN_PROGRESS->COMPLETED, APPROVAL PENDING->APPROVED]` with the actor and company.
- Failed before: 11 of 14 new service tests failed on HEAD (the 3 passing are the "writes none" negatives, which trivially hold without a writer). After: 106/106 in the file.
- Atomicity argument: audit insert runs on the `tx` handle of the same `$transaction` as the claim, so a rollback removes both. A forced mid-transaction failure on a real database was not separately tested.
- Not covered (outside my files): `routes/workOrders.ts:803` (soft delete via `workOrder.update`), `mobileFieldOperationsService.ts:1049`, `mobileSyncProcessor.ts:281,334` (mobile status writers) still change work-order state without an audit row. They need the same `tx.workOrderAudit.create` after their claim.

## INT-02 (High): CSRF blocks the inbound webhook

- Change `backend/src/middleware/csrf.ts`: added `'POST /api/integrations/webhook/receive'` and `'POST /api/v1/integrations/webhook/receive'` to `CSRF_EXEMPT_ROUTES` (exact method+path; the router is mounted at both `/api` and `/api/v1`). Header comment in `integrations.ts` corrected.
- Tests: `csrf.test.ts`: both paths allowed with no cookie; `/webhook/receive/extra`, `/api/v1/integrations/webhook`, `/api/v1/integrations/facilities/f1/integrations` still 403. `integrations.test.ts`: runs `csrfProtection` then the real handler: CSRF passes, then no signature -> 401, wrong signature -> 401, no WO created.
- Failed before: 4 tests (2 in each file). After: pass.

## INT-03 (High): HMAC over re-serialized body: NOT FIXED (needs `index.ts`)

- Finding confirmed: `integrations.ts` signs `JSON.stringify(req.body)` after `express.json` and `sanitizeInput` (which rewrites strings/keys). No raw body exists for this route: `index.ts:365` is `app.use(express.json({ limit: '10mb' }))` with no `verify`; `rawBody` appears only in `sendgridEventWebhookService`, which mounts its own `express.raw` parser (`routes/sendgridEventWebhook.ts`, mounted at `index.ts:163` before the global parser). I left verification as is.
- Exact minimal change needed in `backend/src/index.ts` (line ~365), your call to coordinate: keep the raw bytes for this one route only, before the global parser consumes them:
  ```ts
  app.use(express.json({
      limit: '10mb',
      verify: (req, _res, buf) => {
          if (/^\/api(\/v1)?\/integrations\/webhook\/receive\/?$/i.test((req as Request).path ?? req.url?.split('?')[0] ?? '')) {
              (req as Request & { rawBody?: Buffer }).rawBody = buf;
          }
      },
  }));
  ```
  (`mobileJsonBody` runs before and skips non-mobile paths, so this parser still sees the body.) Then in `integrations.ts` the HMAC `.update(...)` becomes `.update((req as Request & { rawBody?: Buffer }).rawBody ?? Buffer.alloc(0))`, and the handler must reject with 400/401 when `rawBody` is missing. Caveat for the integrator documentation: `sanitizeInput` still mutates `req.body` afterwards, so the handler would verify the signature over raw bytes but process the sanitized body, which is the desirable order. Existing senders that signed `JSON.stringify(parsedBody)` (key order preserved, no whitespace) keep verifying only if their serialization is compact; announce the change. I will make the `integrations.ts` half once `index.ts` carries `rawBody`.

## INT-04 / DB-06 (High): webhook idempotency and atomicity

- Root cause: WO and mapping were two statements; unique `(integrationId, externalWOId)` only hit after the WO existed; fallback id `EXT-${Date.now()}` is not idempotent; replay key consumed before processing.
- Change `backend/src/routes/integrations.ts`: (1) look up the mapping by `(integrationId, externalWOId)` first and, if found, return the existing WO with the same 201 body (409 only if the mapped WO row no longer exists); (2) create WO + mapping in one `db.$transaction`, inside `retryOnWorkOrderNumberCollision`; (3) a P2002 on `externalWOId` (concurrent delivery won) rolls our transaction back and returns the winner's WO with the same 201 body; (4) `externalWOId` is coerced to a trimmed string (<=255) before it reaches a Prisma `where` (operator-injection guard), fallback id is now `EXT-<signature>` so a byte-identical redelivery after the replay TTL maps to the same order; (5) the replay key is released (`releaseWebhookReplay`) when processing fails after it was consumed, so the sender's retry is processed instead of bounced with 409; (6) invalid `data.priority` now returns 400 instead of a Prisma 500 after the key was consumed. Items 4 to 6 are small additions beyond the literal ask, taken from the INT-04 finding text.
- Tests: `integrations.test.ts` (8 new): one transaction; re-delivery returns the same WO and creates nothing; concurrent x3 -> one WO and identical bodies (stateful fake with the unique); different ids separate; fallback id; replay key released after a failure; priority 400. Real DB `integrations.postgres.test.ts` (3): re-delivery; 8 concurrent `Promise.all` deliveries -> 8x 201, one distinct `workOrderId`, work-order count +1, mapping count 1 (no orphan, the losers rolled back); already-mapped id returns the owner.
- Failed before: unit file 8 failed on HEAD; real-DB file 3/3 failed (`expected 500 to be 201`; concurrent: `[500,500,500,201,500,...]`). After: 22/22 and 3/3.
- Remaining: `timestamp` is still optional (a captured body is replayable after the 10-minute Redis TTL, but now idempotent through the mapping); the attributing ADMIN is still the oldest admin without an `isActive/deletedAt` filter and facility `isActive` is unchecked (not in the brief; left).

## INT-05 (High): Turnstile timeout

- Change `backend/src/services/turnstileService.ts`: `signal: AbortSignal.timeout(5000)` on the siteverify `fetch` (no outbound timeout constant exists in the codebase; 5 s). Timeout and network errors land in the existing `catch` and return `{ success: false, reason: 'verification-unavailable' }`, i.e. fail closed through the same path as an invalid token. There is no fail-open switch in the code (non-production empty-secret bypass is unrelated and unchanged).
- Tests: `turnstileService.test.ts`: signal is `AbortSignal.timeout(5000)`, a fetch that only settles on abort resolves to `verification-unavailable`; network error fails closed.
- Failed before: the hung-fetch test ran to the 30 s test timeout (the bug itself). After: 8/8.

## DB-09 (High): work-order FK indexes

- Verification: `schema.prisma` and all 76 migrations: no index or unique has `workOrderId` as leading column on `work_order_checklists` (only `companyId`), `documents` (indexes lead with `companyId`; uniques `(id,companyId)`, `(companyId,supersedesDocumentId)`), `stock_movements` (all lead with `companyId` then createdAt/inventoryItemId/facilityId/command ids; the partial unique leads with `inventoryCommandId`). Live `pg_indexes` of `neryth_fix4` and of `neryth_prod_copy` agree (the production copy has the same index set).
- Schema: `@@index([workOrderId, sortOrder])` (WorkOrderChecklist), `@@index([companyId, workOrderId])` (Document), `@@index([companyId, workOrderId, createdAt])` (StockMovement). Migration `backend/prisma/migrations/20261114120000_work_order_child_indexes/migration.sql`, plain `CREATE INDEX IF NOT EXISTS`, comment header states the lock assumption (tables are tiny, few dozen rows; plain CREATE INDEX takes a SHARE lock, no CONCURRENTLY inside Prisma's transaction).
- Production-copy row counts at rehearsal time: `work_order_checklists` 24, `documents` 6, `stock_movements` 12.
- Rehearsal: `DROP DATABASE IF EXISTS neryth_mig; CREATE DATABASE neryth_mig TEMPLATE neryth_prod_copy`, then `prisma migrate deploy`:
  ```
  76 migrations found in prisma/migrations
  Applying migration `20261114120000_work_order_child_indexes`
  The following migration(s) have been applied: ... All migrations have been successfully applied.
  ```
  Wall time of the whole `migrate deploy` command 0.45 s; `_prisma_migrations` row `started_at 10:20:43.944` -> `finished_at 10:20:43.950` (about 7 ms for the migration itself).
- `\d` after (index lines): `work_order_checklists_workOrderId_sortOrder_idx btree ("workOrderId","sortOrder")`; `documents_companyId_workOrderId_idx btree ("companyId","workOrderId")`; `stock_movements_companyId_workOrderId_createdAt_idx btree ("companyId","workOrderId","createdAt")`.
- `prisma migrate status` on the UNTOUCHED production copy (`neryth_prod_copy`) before my migration reports (audit finding, I did not try to resolve it):
  `Your local migration history and the migrations table from your database are different: The last common migration is: 20261003202000_mobile_attachment_pending_scan_rescan. The migration have not yet been applied: 20261114120000_work_order_child_indexes. The migrations from the database are not found locally in prisma/migrations:` followed by 25 history entries (20260207210003_init, 20260207222644_fresh_start, 20260208103449_add_notifications, 20260210143650_restructure_facility_inventory, 20260210144658_add_document_fields, 20260211100000_add_rls_policies, 20260212100000_performance_indexes, 20260217100000_accent_color_blue_turquoise, 20260217100000_accent_color_mustard_yellow, 20260218100000_wait_reason_and_substitute_part, 20260222100000_add_missing_fk_indexes, 20260229000000_create_document_embeddings, 20260301000000_phase2_sensor_ai, 20260404090000_create_admin_users, 20260404100000_add_role_hierarchy_and_god_tracking, 20260405230822_add_user_approval_workflow, 20260423000000_add_pgvector_extension, 20260423001000_add_phone_and_on_hold_status, 20260423002000_add_ai_cost_log, 20250409000000_phase2_sensor_ai (listed 3 times), 20260507010000_add_admin_totp_columns, 20260524000000_v72_relational_integrity, 20260730120000_document_embedding_simple_fts). `_prisma_migrations` in the copy has 101 rows, 98 finished, 3 rolled back, last = `20261003202000_...`. These are pre-baseline history rows from before the repository squashed into `20260710120000_v76_baseline`.
  `migrate deploy` was not blocked by this and applied only my migration. After applying, `migrate status` on `neryth_mig` prints `Database schema is up to date!` (it no longer lists the old rows, as I observed it; I did not investigate why).
- `prisma migrate diff --from-url <db> --to-schema-datamodel` on both `neryth_mig` and `neryth_fix4` is NOT empty: it proposes dropping many FKs (e.g. `documents_workOrderId_fkey`, `checklist_responses_workOrderId_fkey`, `inventory_commands_workOrder_scope_fkey`, `document_embeddings_companyId_fkey`) and enum rebuilds (`DataSource`, `Sector`) on the production copy. These are pre-existing schema-vs-migrations drift (hand-written composite FKs / enum states), unrelated to my three indexes, which do NOT appear in the diff. Do not run `migrate dev` or `db push` against anything real.
- Rollback SQL:
  ```sql
  DROP INDEX IF EXISTS "work_order_checklists_workOrderId_sortOrder_idx";
  DROP INDEX IF EXISTS "documents_companyId_workOrderId_idx";
  DROP INDEX IF EXISTS "stock_movements_companyId_workOrderId_createdAt_idx";
  ```
- Not done: no `EXPLAIN` before/after (the production copy has a few dozen rows, plans would be sequential scans either way); the benefit is for growth, not measurable here. No `prisma generate` was needed.

## Quick wins

- #7 WO number collision (DB-08): `workOrderService.ts` exports `isWorkOrderNumberCollision` and `retryOnWorkOrderNumberCollision(attempt, 3)`. Used in `createWorkOrder` (the `workOrder.create` is re-run with a fresh number), the webhook transaction, and the scheduler transaction. Tests: collision predicate, retry once then success with a different number, gives up after 3 (`workOrderService.full.test.ts`). Not done: `purchaseOrderService.ts` / `procurementWorkflowService.ts` PO numbers (not my files), `mobileFieldOperationsService` already has its own branch.
- #8 approved maintenance record delete (DB-03): `maintenanceService.deleteMaintenanceRecord` now refuses an APPROVED record unless the actor is SUPER_ADMIN (was: any tenant ADMIN could). Same `BusinessRuleError('Cannot delete approved record')`, which `routes/maintenance.ts` already maps to 403. Tests changed: the previous test "should allow ADMIN to delete an APPROVED record" was inverted to expect refusal, plus a SUPER_ADMIN-allowed test. Not done: the "WO-linked record" refusal and mapping the stock-movement FK error to 409 from DB-03 (separate, bigger).

## FUN-I18N-04 (High): report exports hard-code tr-TR / TRY

- Company model has no locale or currency field (only `PurchaseOrder.currency @default("USD")`). Per brief, no fields added.
- Change `backend/src/services/reporting/reportExporter.ts`: new `ReportFormatOptions { locale?, currency? }` accepted by `exportToPDF` (not forwarded to the PDF renderer); default locale `en-US` (the backend's other date formatting, e.g. the scheduler); with no currency amounts render as plain 2-decimal numbers with no symbol instead of a wrong `TRY`; invalid locale/currency fall back to the default instead of throwing. Header date, equipment "last failure" date, metric numbers and currency columns all use it. CSV has no locale-dependent formatting in this file (raw values), so nothing to change there.
- Behaviour change to be aware of: Turkish tenants that relied on `₺1.234,50` / `dd.mm.yyyy` will now get `1,234.50` / `mm/dd/yyyy` until a tenant locale/currency exists and is passed.
- Gap / follow-up (not my files): add `Company.locale` and `Company.currency`; in `routes/reports.ts:548` pass them to `exportToPDF` and stop building `headerText` with `toLocaleDateString('tr-TR')` (that header is passed in explicitly, so it still shows tr-TR until the route is fixed).
- Tests: `reportExporter.test.ts` (3 new): default neutral output without `₺`/`TRY`; `de-DE` + `EUR` renders `1.234,50 €`; invalid inputs fall back. Failed before: 3/3 on HEAD; after 12/12.

## Commands and results

- New/changed unit tests: `csrf.test.ts` 48, `integrations.test.ts` 22, `turnstileService.test.ts` 8, `workOrderService.test.ts` 13 + `workOrderService.full.test.ts` 106, `maintenanceService.test.ts` 59, `utils/utils.test.ts` 77, `reportExporter.test.ts` 12: all pass.
- Real DB (opt-in): `workOrderScheduler.postgres.test.ts` 15/15, `integrations.postgres.test.ts` 3/3.
- Files of touched modules together (`src/utils src/services/workOrderService*.test.ts src/services/maintenanceService.test.ts src/routes/integrations*.test.ts src/middleware/csrf.test.ts src/services/turnstileService.test.ts src/services/reporting`, with the opt-in URL set): 24 files, 474 tests passed.
- Whole backend suite (`npx vitest run`, opt-in URL not set): 380 files passed, 25 skipped; 6978 tests passed, 160 skipped, 0 failed.
- `NODE_OPTIONS=--max-old-space-size=4096 npx tsc --noEmit`: 0 errors.
- `npm run lint`: 0 errors in my files; one pre-existing error in `src/__tests__/integration/tenantNegativeHarness.ts:119` (`no-useless-assignment`, another agent's file) and pre-existing warnings in `services/timeEntryService.ts`.

## Remaining risk

- Real-DB suites are opt-in, so CI will not run the concurrency proofs unless the env var is set; the mock tests still cover the logic.
- Generation dedupe relies on `scheduledDate` equality plus any open WO on the part. A user who edits a generated WO's `scheduledDate` while it is COMPLETED/CANCELLED could allow one regeneration for the unchanged cycle.
- A REJECTED maintenance record leaves the part due (rejection resets `nextMaintenanceDate` to the earlier computation) and the COMPLETED WO for that due date blocks regeneration; the user has to re-do the work manually. A product decision on rejection is needed.
- Scheduler assignee is not role/facility-validated (`validateWorkOrderRelations` equivalent), only active and same company.
- DB-01 audit covers the paths in my files; the soft-delete route and mobile writers are still unaudited.

## Every file modified or created

Modified:
- `backend/prisma/schema.prisma` (3 `@@index` lines)
- `backend/src/middleware/csrf.ts`
- `backend/src/middleware/csrf.test.ts`
- `backend/src/routes/integrations.ts`
- `backend/src/routes/integrations.test.ts`
- `backend/src/services/turnstileService.ts`
- `backend/src/services/turnstileService.test.ts`
- `backend/src/services/workOrderService.ts`
- `backend/src/services/workOrderService.full.test.ts`
- `backend/src/services/maintenanceService.ts`
- `backend/src/services/maintenanceService.test.ts`
- `backend/src/utils/workOrderScheduler.ts`
- `backend/src/utils/notifications.ts`
- `backend/src/utils/utils.test.ts` (existing tests for notifications.ts and workOrderScheduler.ts; scheduler/notification blocks rewritten for the new query shapes)
- `backend/src/services/reporting/reportExporter.ts`
- `backend/src/services/reporting/reportExporter.test.ts`

Created:
- `backend/prisma/migrations/20261114120000_work_order_child_indexes/migration.sql`
- `backend/src/utils/workOrderScheduler.postgres.test.ts`
- `backend/src/routes/integrations.postgres.test.ts`
- `docs/audit/_raw/fix-functional-db.md` (this file)

## Changes needed in files I do not own

1. `backend/src/index.ts` (INT-03): capture `rawBody` for `/api/integrations/webhook/receive` and `/api/v1/integrations/webhook/receive` in the `express.json` `verify` hook (snippet in the INT-03 section). Then I (or you) switch the HMAC in `integrations.ts` to the raw bytes.
2. `backend/src/routes/reports.ts:548`: header date hard-codes `tr-TR`; pass tenant locale/currency to `exportToPDF` once the Company has them.
3. `backend/src/routes/workOrders.ts:803` (soft delete) and `backend/src/services/mobileFieldOperationsService.ts:1049`, `mobileSyncProcessor.ts:281,334`: add a `WorkOrderAudit` row in the same transaction after their claims (DB-01 coverage).
4. `backend/src/index.ts:714-736` boot-time 30 s scheduler run (DB-11): with the advisory lock it is now harmless, but removing it or gating it is still advisable; not edited.
5. Optionally `backend/src/__tests__/helpers/mockPrisma.ts`: add `workOrderAudit` to `MODELS` (I worked around it locally in `maintenanceService.test.ts`).

## Follow-up after review (REV-F-01, REV-F-02, REV-F-04)

### REV-F-01 + REV-F-02: scheduler dedupe rule. Status: FIXED & VERIFIED

- Data model used: `WorkOrder.maintenanceRecordId String? @unique` -> `MaintenanceRecord.status` (`MaintenanceStatus`: `PENDING | APPROVED | REJECTED`, default PENDING). `completeWorkOrder` creates a PENDING record and links it; `reviewMaintenanceRecord` moves it to APPROVED or REJECTED and leaves the work order COMPLETED. The link is set to NULL if the record is deleted (`onDelete: SetNull`).
- "Awaiting a decision" is defined as: work order `COMPLETED` and (`maintenanceRecordId IS NULL` or its record has `status = 'PENDING'`, `companyId` = tenant). APPROVED and REJECTED never block.
- Verified in `maintenanceService`: APPROVED sets `part.nextMaintenanceDate = performedDate + interval` (and `lastMaintenanceDate`); REJECTED only recomputes it from `lastMaintenanceDate` (unchanged when null), so the part stays due. The generator re-reads the part's due date under the advisory lock and skips if it moved.
- Change, `backend/src/utils/workOrderScheduler.ts` (inside the same lock + transaction): skip a part iff a non-deleted `PLANNED` work order of the same `companyId` exists that is (1) `DRAFT|OPEN|IN_PROGRESS|ON_HOLD`, or (2) `COMPLETED` and awaiting a decision as above, or (3) `CANCELLED` with `scheduledDate = part.nextMaintenanceDate` (unchanged behaviour; commented as the one case that still relies on `scheduledDate`). Rules 1 and 2 use no date. Everything else (lock, single transaction, soft-delete / archived facility / inactive company filters, batching, explicit `companyId`) is untouched.
- Behaviour change to be aware of: the check now requires `type = 'PLANNED'` as specified; before, an open work order of any type (e.g. CORRECTIVE) on the part also blocked generation. An open corrective order no longer suppresses the planned one.
- Tests (real DB, `workOrderScheduler.postgres.test.ts`, new describe "REV-F-01 / REV-F-02"):
  - rescheduled + completed (real services) + record pending, 3 daily runs -> 1 order. FAILED before (`expected 2 to have length 1`), passes after.
  - rescheduled + COMPLETED with no maintenance record, 3 daily runs -> 1 order. FAILED before, passes after. (The same-date no-record case was already covered by the existing test and passed before as well.)
  - completed + record REJECTED -> next run (two concurrent) creates exactly one new OPEN order dated at the part's due date, a later run creates none. FAILED before (`expected 1 to have length 2`), passes after.
  - two pre-existing open duplicates (OPEN + DRAFT) for one part -> two runs add none (3 total). Passed before and after: the open arm already existed, so this one is a confirmation, not a regression test.
  - existing approve -> next cycle (exactly one new order on the new due date), CANCELLED same cycle, ON_HOLD, soft-delete, tenancy, batching tests unchanged and green.
  - Mock test in `backend/src/utils/utils.test.ts` updated to the new where-clause shape.
- Commands: `DATABASE_URL=$U DIRECT_URL=$U NERYTH_FUNCTIONAL_TEST_DATABASE_URL=$U JWT_SECRET=ci-test-secret-key-not-for-production NODE_ENV=test npx vitest run src/utils/workOrderScheduler.postgres.test.ts` -> before the scheduler change 16 passed / 3 failed (19); after 19/19. `... npx vitest run src/utils src/services/reporting src/services/maintenanceService.test.ts` (opt-in URL set) -> 18 files, 278 tests passed.
- Remaining risk:
  - A COMPLETED planned order with no maintenance record counts as awaiting forever. Legacy rows completed without a record, or whose PENDING record was deleted (FK is SetNull), would block that part until someone edits or deletes the order. Check before deploy: `SELECT id,"partId" FROM work_orders WHERE type='PLANNED' AND status='COMPLETED' AND "maintenanceRecordId" IS NULL AND "deletedAt" IS NULL;`.
  - A cancelled order that was rescheduled by a user still lets one regeneration through (rule 3 keeps `scheduledDate`, by decision).
  - A rejected record whose rejection did not change the due date regenerates an order dated at the old, past due date (priority CRITICAL); that is intended (the part is still overdue).
  - The optional unique index from FUN-02 would now be wrong for rule 2/rejection flows (it keys on `scheduledDate`); do not apply it as written.

### REV-F-04: report exporter default. Status: FIXED & VERIFIED (FUN-I18N-04 stays OPEN)

- Change, `backend/src/services/reporting/reportExporter.ts`: `locale`/`currency` parameters kept; defaults are `tr-TR` and `TRY` (`new Intl.NumberFormat(locale, {style:'currency', currency})`, exactly the pre-`ab4e1779` call). Header date, last-failure date, integer metrics and currency columns use them again; an invalid locale/currency falls back to the tr-TR / TRY default. The "no currency" plain-decimal branch was removed. `routes/reports.ts` (sole caller, still passes a `tr-TR` header) is untouched and now consistent with the body.
- Tests, `reportExporter.test.ts` (12 tests, same count): (a) default output pinned to the old output for a sample report: `₺1.234,50`, `₺99,00`, `12.345`, `12.08.2026`, header `... Report • <tr-TR date>`; (b) explicit `en-US` / `USD` -> `$1,234.50`, `$99.00`, `12,345`, `8/12/2026`, options not forwarded to the PDF renderer; (c) invalid inputs fall back to `₺1.234,50`. The default-output test FAILED against the `ab4e1779` exporter and PASSES against the `ab4e1779^` exporter and the new one (checked by swapping the file temporarily; restored).
- Command: `npx vitest run src/services/reporting/reportExporter.test.ts` -> 12/12.
- FUN-I18N-04 remains open as "needs a per-company locale/currency setting": add `Company.locale` and `Company.currency`, pass them from `routes/reports.ts` to `exportToPDF`, and drop the hard-coded `toLocaleDateString('tr-TR')` header there.

### Checks and files

- `NODE_OPTIONS=--max-old-space-size=4096 npx tsc --noEmit`: 0 errors. `npm run lint`: 0 errors, 2 pre-existing warnings (`services/timeEntryService.ts`).
- Not run: the whole backend suite (only the touched modules).
- Files modified in this follow-up:
  - `backend/src/utils/workOrderScheduler.ts`
  - `backend/src/utils/workOrderScheduler.postgres.test.ts`
  - `backend/src/utils/utils.test.ts` (one mock assertion for the scheduler where clause)
  - `backend/src/services/reporting/reportExporter.ts`
  - `backend/src/services/reporting/reportExporter.test.ts`
  - `docs/audit/_raw/fix-functional-db.md` (this section)
