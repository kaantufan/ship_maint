# 03 - Database Audit

Neryth (multi-tenant maintenance SaaS for ship operators). Audit branch `audit/full-system-audit-20261114`, cut from `53d6ee9f`. Date 2026-11-14. Linked from `docs/audit/00_EXECUTIVE_SUMMARY.md`.

Precedence: `docs/audit/_raw/lead-decisions.md` overrides every other input. Statuses and counts below follow it.

Status vocabulary (exactly one per finding): `FIXED & VERIFIED`, `IMPLEMENTED — AWAITING VERIFICATION`, `IDENTIFIED — NOT FIXED`, `BLOCKED — ACCESS REQUIRED`, `REQUIRES APPROVAL`, `RECOMMENDATION ONLY`.
`FIXED & VERIFIED` is used only where a fix report or lead-decisions records a regression test that failed before and passed after. The commit hash is always given. A dagger (†) means part of the finding is still open; the detail block says which part.

---

## 1. Scope, method and limits

### Scope
`backend/prisma/schema.prisma` (110 models, 69 enums), 75 migrations at audit start (76 now), `docker-compose.prod.yml`, `scripts/deploy.sh`, the backup/PITR scripts, and the services, routes and workers cited per finding. Fixes came from commits `ab4e1779` (maintenance/database batch) and `04da1da5` (tenant batch, data-integrity items only).

### Method and evidence level
1. **Static audit, no database.** The original audit ran with the Docker daemon down and no production access. It produced no query plans, no row counts, no table or index sizes, no live grants, no `pg_stat_*` data. Every performance finding (DB-09, DB-10, DB-11, DB-18, DB-22 to DB-25) is argued from schema and code only and is labelled `Evidence: static (no query plan)`.
2. **Production copy restored locally, afterwards.** A read-only `pg_dump` of production was restored into an isolated local container (`pgvector 0.8.1-pg16`, loopback only). Separately, the newest off-site backup set was decrypted and restored in a restore drill (see section 8.8).
   - What it **did** allow: migration rehearsal (`prisma migrate deploy`, `migrate status`, `migrate diff`) against the real schema and the real `_prisma_migrations` history; a check that the index set on the copy equals the index set on a fresh migrated database; row counts; proof that the newest off-site dump is restorable.
   - What it **did not** allow: representative query plans. Volumes are tiny. The copy holds 56 companies, 74 users and 28 work orders; the three tables touched by the index migration hold 24 (`work_order_checklists`), 6 (`documents`) and 12 (`stock_movements`) rows; the database is 55 MB. Plans would be sequential scans with or without the new indexes, so no `EXPLAIN` before/after was recorded. The benefit of the indexes is for growth and cannot be shown here.
3. **Opt-in real-database tests.** The fixes were exercised against synthetic tenants in disposable local databases (`neryth_fix3`, `neryth_fix4`, `neryth_mig`, same Postgres image). These suites are opt-in and pass as "skipped" unless an environment variable is set; CI now sets it for four of them (`6d3c15ea`), see CI-NEW-01.
4. **Host verification (read-only SSH).** PostgreSQL settings and backup state in sections 8.7 and 8.8 were read on the production host on 2026-11-14. No setting, grant or row was changed. Live grants (DB-02) and several settings were not captured (listed in 8.7).

### Limits
- Nothing was deployed. The index migration and every other change in this document exist only on the audit branch.
- No `EXPLAIN`, `pg_stat_statements` or index-usage data exists for production or the copy (queries are in section 10).
- No measurement of memory, latency or lock time under load.
- Not read in depth: schema lines 60-180 (admin auth models), `god-dashboard/`, mobile and frontend code, admin/god aggregate queries, the 31 `user.findMany` calls without `take`, most of the 270 `findMany` calls (scanned heuristically).
- Security overlap (tenant-extension bypass, raw-SQL re-certification, RLS, API-key tables) belongs to the security reports; only the data-integrity part is cross-referenced in section 11.

---

## 2. Summary

Register rows: 29 (DB-01 to DB-28 plus DB-NEW-01). Counts use the first-listed status where an item is split (†).

| Severity | FIXED & VERIFIED | IMPLEMENTED — AWAITING VERIFICATION | IDENTIFIED — NOT FIXED | BLOCKED — ACCESS REQUIRED | REQUIRES APPROVAL | RECOMMENDATION ONLY | Total |
|---|---|---|---|---|---|---|---|
| High | 1 | 2 | 0 | 0 | 0 | 0 | 3 |
| Medium | 2 | 1 | 6 | 0 | 5 | 0 | 14 |
| Low | 0 | 1 | 5 | 0 | 1 | 3 | 10 |
| Info | 0 | 0 | 0 | 0 | 0 | 2 | 2 |
| **Total** | **3** | **4** | **11** | **0** | **6** | **5** | **29** |

- Of the 11 `IDENTIFIED — NOT FIXED`, one is a product decision (DB-04, same change as TEN-02).
- Items marked †: DB-01 (High), DB-03 (Medium), DB-08 (Low), DB-11 (High).
- Fixed or implemented items: DB-01†, DB-03†, DB-06, DB-08†, DB-09, DB-11†, DB-12.

---

## 3. Findings register

Class: Confirmed (code or schema shows it), Potential (needs data or a plan), Architectural risk, Optional.

| ID | Severity | Class | Area | One-line description | Status |
|---|---|---|---|---|---|
| DB-01 | High | Confirmed | Audit trail | `WorkOrderAudit` had no writer; work-order history not recorded. Fixed for status, complete, assign, approve; soft-delete route, mobile writers, cost and escalation actions still write no row | FIXED & VERIFIED † (`ab4e1779`) |
| DB-02 | Medium | Confirmed | Audit trail | Runtime DB role can update and remove rows in every audit and ledger table; re-granted on every deploy | REQUIRES APPROVAL |
| DB-03 | Medium | Confirmed | Integrity | Approved maintenance records can be hard-removed; completed work order silently loses its record | IMPLEMENTED — AWAITING VERIFICATION † (`ab4e1779`) |
| DB-04 | Medium | Architectural risk | Integrity | Core child tables can disagree with parent `companyId` (no composite FK); same change as TEN-02 | IDENTIFIED — NOT FIXED (product decision) |
| DB-05 | Medium | Confirmed | Integrity | Unfinished V7.2 relation items: scalar ids with no FK (checklist responses, PM thresholds, external WO mapping, AI cost log and others) | REQUIRES APPROVAL |
| DB-06 | Medium | Confirmed | Concurrency | External webhook creates a duplicate work order on re-delivery (WO and mapping not atomic) | FIXED & VERIFIED (`ab4e1779`) |
| DB-07 | Medium | Confirmed | Concurrency | Chat history is a read-modify-write of one JSON array (lost update); list endpoint over-fetches | IDENTIFIED — NOT FIXED |
| DB-08 | Low | Confirmed | Concurrency | Random 6-hex WO/PO numbers; the documented P2002 retry did not exist. Fixed for WO create, webhook, scheduler; PO numbers not changed | IMPLEMENTED — AWAITING VERIFICATION † (`ab4e1779`) |
| DB-09 | High | Confirmed (index absent) / Potential (impact) | Performance | No index on `workOrderId` for three work-order child tables. Static evidence only | IMPLEMENTED — AWAITING VERIFICATION (`ab4e1779`) |
| DB-10 | Medium | Potential | Performance | WO list `_count` aggregates scan whole child tables (Prisma LEFT JOIN over the entire table) | IDENTIFIED — NOT FIXED |
| DB-11 | High | Confirmed | Performance | Cron scanners load every tenant's parts into the API process. Batching, `select` and dedupe bound done; still runs in the API process and at boot | IMPLEMENTED — AWAITING VERIFICATION † (`ab4e1779`) |
| DB-12 | Medium | Confirmed | Integrity | Scheduler ignored soft-delete and ON_HOLD; no guard against double generation | FIXED & VERIFIED (`ab4e1779`) |
| DB-13 | Medium | Confirmed | Retention | Unbounded-growth tables with no retention job (mobile ledgers, usage buckets, activity log, notifications, outbox) | IDENTIFIED — NOT FIXED |
| DB-14 | Medium | Architectural risk | Retention | No tenant offboarding or erasure path; Company removal semantics mixed; soft-deleted users keep PII | IDENTIFIED — NOT FIXED |
| DB-15 | Medium | Confirmed | Integrity | Money stored as `Float` (work-order costs, time entries, PO total) | REQUIRES APPROVAL |
| DB-16 | Medium | Architectural risk | Configuration | PostgreSQL untuned and unbounded; implicit connection pool; no `statement_timeout` | REQUIRES APPROVAL |
| DB-17 | Medium | Confirmed | Backup | RPO claim not met by design; restore tooling partly stale; verified state worse than design (section 8.8) | REQUIRES APPROVAL |
| DB-18 | Low | Architectural risk | Performance | No ANN index on `document_embeddings`; exact scan per facility | RECOMMENDATION ONLY |
| DB-19 | Low | Confirmed | Migration hygiene | 23 redundant indexes; hand-written migration index names differ from Prisma-derived names | REQUIRES APPROVAL |
| DB-20 | Low | Confirmed | Integrity | Soft-delete enforced only on some operations; WO removal is two non-atomic statements | IDENTIFIED — NOT FIXED |
| DB-21 | Low | Potential | Concurrency | Mobile sync ids are globally unique, not tenant-scoped (existence oracle / DoS only) | RECOMMENDATION ONLY |
| DB-22 | Low | Architectural risk | Performance | Mobile recovery sweep runs against every active tenant every 15 s | IDENTIFIED — NOT FIXED |
| DB-23 | Low | Confirmed | Performance | N+1 and per-row write loops (technician matching, usage thresholds, metering flush) | IDENTIFIED — NOT FIXED |
| DB-24 | Low | Confirmed | Performance | Unbounded `findMany` on growing tables (stock-movement ledger, inventory list, dashboard) | IDENTIFIED — NOT FIXED |
| DB-25 | Low | Optional | Performance | Offset pagination with no supporting sort index | RECOMMENDATION ONLY |
| DB-26 | Low | Potential | Integrity | Reports silently exclude work orders with NULL or inactive facility | IDENTIFIED — NOT FIXED |
| DB-27 | Info | Optional | Configuration | Timestamps are `timestamp(3)` without time zone; server time zone not pinned | RECOMMENDATION ONLY |
| DB-28 | Info | Optional | Integrity | Free-string status columns and JSON columns holding relational data | RECOMMENDATION ONLY |
| DB-NEW-01 | Medium | Confirmed | Migration hygiene | Migration history of the production copy is not clean: 25 pre-baseline rows with no repo directory; `migrate diff` shows drift | IDENTIFIED — NOT FIXED |

DB-21 is headed "Potential" and described as "Optional" in `database.md`; it is registered as Potential.

---

## 4. Detail blocks: High, Medium and fixed findings

Format: Problem · Impact · Root cause · Change made (commit, files) or proposed change · Tests / verification · Before/after evidence · Risk of the change · Status. Risk statements for proposed changes are this report's assessment from the inputs, not measurements.

### DB-01 - High - Work-order history not recorded
- **Problem.** The `WorkOrderAudit` model (`schema.prisma:2362-2385`) had no writer anywhere in `backend/src`. Status changes and completion wrote no history row. The only trace was the generic `auditMiddleware`: written after the response, errors swallowed, event code `GENERIC_MUTATION`, route + method + status code, no old or new status.
- **Impact.** Who moved a work order from IN_PROGRESS to COMPLETED, when and from what could not be proven from the database. Under class or ISM-style record keeping this is the central evidence gap. Procurement and shift handover already wrote transactional audit rows; work orders were the outlier.
- **Root cause.** The V6 model was added; the writer was never wired.
- **Change made** (`ab4e1779`): `backend/src/services/workOrderService.ts` gains a private `recordWorkOrderAudit(tx, ...)` (actor id and name snapshot). It is called inside the existing transactions after the claim succeeds: `changeWorkOrderStatus` (one `STATUS_CHANGE`), `completeWorkOrder` (`IN_PROGRESS -> COMPLETED`, metadata `maintenanceRecordId`), `assignWorkOrder` (`ASSIGNMENT`, plus `DRAFT -> OPEN` when assigning auto-opens a draft), `updateWorkOrder` (`ASSIGNMENT` when the assignee changes). `backend/src/services/maintenanceService.ts` `reviewMaintenanceRecordInTransaction` writes one `APPROVAL` row (`PENDING -> APPROVED|REJECTED`, reason = review comment) when the record is linked to a work order; the mobile review path calls the same function. No migration, no new columns.
- **Tests.** `workOrderService.full.test.ts` (new describe, 10 tests): one row per transition with correct actor/from/to, written inside `$transaction` after the status claim, none for rejected transitions or lost claims. `maintenanceService.test.ts`: APPROVED and REJECTED write one row, none for unlinked records or a lost claim. Real database: the complete-then-approve flow in `workOrderScheduler.postgres.test.ts` asserts the persisted rows `[STATUS_CHANGE IN_PROGRESS->COMPLETED, APPROVAL PENDING->APPROVED]` with actor and company.
- **Before/after.** 11 of 14 new service tests failed on the pre-fix code (the 3 that passed are the "writes none" negatives, which hold trivially without a writer). After: 106/106 in the file.
- **Still open (†).** `routes/workOrders.ts` soft delete (`workOrder.update`), mobile status writers (`mobileFieldOperationsService.ts:1049`, `mobileSyncProcessor.ts:281,334`) still change state without an audit row. Cost edits and escalation write none either (the fix covers only the four actions above). Atomicity is argued (same `tx` handle); a forced mid-transaction failure on a real database was not tested. Tamper-evidence is unchanged: no hash chain, and the table is still writable by the app role (DB-02).
- **Risk of the change.** Low to medium: one extra insert inside existing transactions; no schema change; rollback = revert the commit.
- **Status.** `FIXED & VERIFIED` for status, assign, complete, approve (`ab4e1779`); `IDENTIFIED — NOT FIXED` for the soft-delete route, mobile writers, cost and escalation actions.

### DB-02 - Medium - App role can rewrite audit and ledger tables
- **Problem.** `scripts/deploy.sh:1114` grants SELECT, INSERT, UPDATE and row removal on all public tables to the app role, re-applied on every deploy. Immutability triggers exist only for `mobile_*` tables, `inventory_balance_checkpoints` and the cutover subset of `activity_logs`. Unprotected: `admin_audit_logs`, `god_audit_logs`, `activity_logs`, `work_order_audit`, `procurement_audits`, `shift_handover_audits`, `subscription_events`, `stock_movements`, `email_delivery_events`.
- **Impact.** Any SQL-injection or app-compromise primitive can rewrite audit history. No application path updates or removes those rows today (grep clean); the only mutators are `inventoryService.ts:857` (`stockMovement.updateMany` for legacy facility assignment) and `demoSeedService.ts:645` (trial-only demo clear).
- **Root cause.** Blanket grant; immutability added table by table.
- **Proposed change** (not made): section 9, item 1.
- **Verification.** Read from `deploy.sh`, not from the production catalog; live grants were not captured. Confirm with the grants query in section 10.
- **Risk.** Low for the catalog change itself; medium operationally because the grant block in `deploy.sh` (ops file) must be edited or the next deploy re-grants, and the demo-clear path must be kept working.
- **Status.** `REQUIRES APPROVAL`.

### DB-03 - Medium - Approved maintenance records can be hard-removed
- **Problem.** `maintenanceService.ts:640-672` removes a record with `tx.maintenanceRecord.delete`; allowed to the performer or any tenant admin even when `APPROVED`. `WorkOrder.maintenanceRecordId` is `onDelete: SetNull`, so a COMPLETED work order silently loses its record; `Photo` and `Document` cascade; `StockMovement.maintenanceRecordId` is Restrict, so removal with stock history fails with an FK error instead of a clean 409.
- **Impact.** Maintenance history is the evidentiary core of the product. Removing an approved record leaves the work order "completed" with no record and no trace beyond the generic log.
- **Root cause.** Authorisation allowed removal at any status; no link check.
- **Change made** (`ab4e1779`, `backend/src/services/maintenanceService.ts` `deleteMaintenanceRecord`): an `APPROVED` record can be removed only by `SUPER_ADMIN` (before: any tenant ADMIN). Same `BusinessRuleError`, mapped to 403 by `routes/maintenance.ts`. A tenant `SUPER_ADMIN` cannot be created through tenant APIs (`fix-tenant-rbac.md` section 3), so in practice tenant users can no longer remove an approved record.
- **Tests.** `maintenanceService.test.ts` (59 passing): the old test "should allow ADMIN to delete an APPROVED record" was inverted to expect refusal; a SUPER_ADMIN-allowed test was added. No failed-before run was recorded for these two tests, so the status is not `FIXED & VERIFIED`.
- **Not done (†).** Refusing removal of a record that a work order links to; mapping the stock-movement FK error to 409; the longer-term soft-delete column (section 9, item 2). Also see FUN-11 (part dates are not rolled back when an approved record is removed).
- **Risk of the change.** Low (permission tightening; one code path).
- **Status.** `IMPLEMENTED — AWAITING VERIFICATION` for the permission change; the work-order-link refusal and 409 mapping are `IDENTIFIED — NOT FIXED`.

### DB-04 - Medium - Core child tables lack composite tenant FKs
- **Problem.** `@@unique([id, companyId])` exists on User, Facility, System, Part, MaintenanceRecord, WorkOrder, but the child tables use single-column FKs with no tenant binding: FacilityAssignment (grants access, highest risk), WorkOrder, MaintenanceRecord, Document, then WorkOrderChecklist/Comment/Audit, TimeEntry, RunningHoursLog, Photo, Certificate, Survey, ComplianceCheck, Notification, PartAssignment, DeviceSession, SensorReading. Already composite-bound: System to Facility, Part to System, all inventory, procurement, shift, mobile, material, SurveyFinding, WorkOrderSLA.
- **Impact.** Any path that bypasses the tenant extension (raw SQL, scripts, a future bug) can persist a cross-tenant link that the database accepts. Current mitigation is application validation only (`validateWorkOrderRelations`, tenant extension).
- **Root cause.** The composite-FK pattern was applied to newer families only.
- **Proposed change.** Section 9, item 3. Same change as TEN-02, which `lead-decisions.md` lists as a product decision sent to the backlog.
- **Risk.** Medium: briefly takes SHARE ROW EXCLUSIVE on both tables; needs a clean pre-check; touches `schema.prisma` relations.
- **Status.** `IDENTIFIED — NOT FIXED` (product decision). The schema change itself also `REQUIRES APPROVAL` plus an isolated-database test.

### DB-05 - Medium - Scalar ids with no FK (unfinished V7.2 items)
- **Problem.** Scalar ids without a relation: `ChecklistResponse.companyId/.submittedById`, `PMThreshold.companyId/.facilityId`, `ExternalWorkOrderMapping.nerythWOId/.companyId/.facilityId`, `AiCostLog.companyId/.userId/.facilityId`, `RagConversation.userId/.facilityId`, `Report.generatedById`, `AnomalyLog.acknowledgedById`, `SensorReading.recordedById`, `ShiftHandover.openWorkOrderIds String[]`, `UsageAlert/UsageThreshold userId/facilityId`. Intentional exceptions (no FK is correct): LoginAttempt, ErrorTrackingLog, AdminAuditLog/GodAuditLog target ids.
- **Impact.** Tenant-owned operational rows can be orphaned or point at nothing; a mapping can outlive or never match its work order.
- **Root cause.** Items from `docs/audits/v72-fk-additional-findings.md` left open.
- **Proposed change.** Same expand pattern as DB-04 (orphan pre-check, `NOT VALID`, `VALIDATE`). Priority: `ChecklistResponse` and `PMThreshold` `companyId`, then `ExternalWorkOrderMapping`. Section 9, item 4.
- **Risk.** Medium (pre-check may find orphans that need a decision).
- **Status.** `REQUIRES APPROVAL`.

### DB-06 - Medium - Webhook re-delivery created duplicate work orders
- **Problem.** `routes/integrations.ts` created the work order and the `externalWorkOrderMapping` in two separate statements without a transaction. The `(integrationId, externalWOId)` unique only fired after the work order existed; a re-send with a new timestamp and signature created WO #2 then failed `P2002` on the mapping with a 500, leaving an unmapped duplicate. The fallback id `EXT-${Date.now()}` was not idempotent. Same defect as INT-04.
- **Impact.** Duplicate work orders for the same external order; sender retries turned into 500/409 and lost or duplicated work.
- **Root cause.** No atomic create, no lookup before create, replay key consumed before processing.
- **Change made** (`ab4e1779`, `backend/src/routes/integrations.ts`): (1) look up the mapping by `(integrationId, externalWOId)` first and return the existing work order with the same 201 body (409 only if the mapped row is gone); (2) create work order + mapping in one `db.$transaction` inside `retryOnWorkOrderNumberCollision`; (3) a `P2002` on `externalWOId` rolls back and returns the winner's work order; (4) `externalWOId` coerced to a trimmed string (max 255) before it reaches a Prisma `where`, and the fallback id is now `EXT-<signature>`; (5) the replay key is released when processing fails after it was consumed; (6) invalid `data.priority` returns 400 instead of a Prisma 500. Items 4 to 6 go slightly beyond the literal ask and come from the INT-04 text.
- **Tests.** `integrations.test.ts` (8 new: one transaction; re-delivery returns the same WO; concurrent x3 gives one WO and identical bodies; fallback id; replay key released after failure; priority 400). Real database `integrations.postgres.test.ts` (3): re-delivery; 8 concurrent deliveries give 8 x 201, one distinct `workOrderId`, work-order count +1, mapping count 1; already-mapped id returns the owner.
- **Before/after.** Before: unit file 8 failed; real-database file 3/3 failed (`expected 500 to be 201`; concurrent run `[500,500,500,201,500,...]`). After: 22/22 and 3/3.
- **Remaining.** `timestamp` is still optional (a captured body is replayable after the 10-minute Redis TTL, but delivery is now idempotent through the mapping); the attributing ADMIN is still the oldest admin without an `isActive/deletedAt` filter; facility `isActive` is unchecked.
- **Risk of the change.** Medium: changes webhook response semantics (re-delivery now returns 201 with the original body; invalid priority now 400). Signing contract change is separate (INT-03).
- **Status.** `FIXED & VERIFIED` (`ab4e1779`).

### DB-07 - Medium - Chat history lost update and over-fetch
- **Problem.** `services/ai/chatService.ts:824-858` reads `existing.messages` JSON, pushes two messages and writes the whole array back with no version or lock. The list endpoint (`:1577-1590`) loads the full `messages` JSON of up to `limit` conversations only to count them. The column is unbounded JSON (`schema.prisma:2494`).
- **Impact.** Two concurrent turns on one conversation overwrite each other; list cost grows with conversation length.
- **Root cause.** Read-modify-write on a JSON array.
- **Proposed change (code only).** Append atomically with `UPDATE rag_conversations SET messages = messages || $1::jsonb WHERE id=$2 AND "companyId"=$3 AND "userId"=$4` (or a child table later); list with `select: { id, chatbotType, updatedAt }` and `jsonb_array_length`. Test: two concurrent turns keep both messages.
- **Risk.** Low to medium (raw SQL in a tenant-scoped service; must keep `companyId` and `userId` in the predicate).
- **Status.** `IDENTIFIED — NOT FIXED`.

### DB-08 - Low - Random WO/PO numbers without retry
- **Problem.** `workOrderService.ts:378-388`, `purchaseOrderService.ts:318-321`, `procurementWorkflowService.ts:800` build `WO-{year}-{3 random bytes}` (16,777,216 values per tenant-year). The comment promised a P2002 retry that `createWorkOrder`, the webhook, the scheduler and PO create did not have. The unique `(workOrderNumber, companyId)` prevents corruption; the effect is a user-facing 500/409 or a skipped scheduled work order. Birthday bound, not a measurement: about 3% collision chance at 1,000 work orders per tenant-year, about 50% at about 4,800.
- **Change made** (`ab4e1779`, `backend/src/services/workOrderService.ts`): exports `isWorkOrderNumberCollision` and `retryOnWorkOrderNumberCollision(attempt, 3)`; used in `createWorkOrder`, the webhook transaction and the scheduler transaction.
- **Tests.** `workOrderService.full.test.ts`: collision predicate; retry once then success with a different number; gives up after 3. No failed-before run was recorded for these tests.
- **Not done (†).** `purchaseOrderService.ts` and `procurementWorkflowService.ts` PO numbers. Mobile create has its own `P2002` branch.
- **Risk of the change.** Low.
- **Status.** `IMPLEMENTED — AWAITING VERIFICATION` for work-order paths; PO numbers `IDENTIFIED — NOT FIXED`.

### DB-09 - High - No index on `workOrderId` for three child tables
- **Problem.** PostgreSQL does not index FK columns. No index has `workOrderId` as leading column on `work_order_checklists` (only `companyId`), `documents` (indexes lead with `companyId`), or `stock_movements` (all lead with `companyId`, then `createdAt/inventoryItemId/facilityId/command ids`). Queries that need them: the work-order list include `checklist: { orderBy: sortOrder }` (`routes/workOrders.ts:205`), `WO_INCLUDE` (`workOrderService.ts:360`), the mobile projection (`mobileSyncService.ts:904-921`), completion (`workOrderService.ts:748`), `document.findMany where workOrderId` (`:564`), `stockMovement.findMany where workOrderId` (`workOrderMaterialService.ts:678`), and the FK check when a work order is removed (demo clear).
- **Impact.** The work-order list is the hottest endpoint. Cost grows with total rows in the child table across all tenants, not with the tenant. **Evidence: static (no query plan).** Magnitude unknown.
- **Root cause.** Indexes were never added for these FK columns.
- **Change made** (`ab4e1779`): `schema.prisma` gets three `@@index` lines; migration `backend/prisma/migrations/20261114120000_work_order_child_indexes/migration.sql` creates `work_order_checklists_workOrderId_sortOrder_idx`, `documents_companyId_workOrderId_idx`, `stock_movements_companyId_workOrderId_createdAt_idx` with plain `CREATE INDEX IF NOT EXISTS`. Details, rehearsal and rollback are in section 8.1.
- **Verification.** Catalog check across `schema.prisma` and all 76 migrations; live `pg_indexes` of a fresh migrated database and of the production copy agree (same index set before). Rehearsed on a clone of the production copy (0.45 s for the whole `migrate deploy`). The three indexes do not appear in `migrate diff` output.
- **Before/after evidence.** Index lists before/after in section 8.1. No `EXPLAIN` before/after and no regression test: the copy has a few dozen rows, plans are sequential scans either way.
- **Risk.** Low at current volumes. Plain `CREATE INDEX` takes a SHARE lock (blocks writes to that table during the build). Three more indexes add write cost on `stock_movements`, `documents`, `work_order_checklists`; insert latency was not measured.
- **Status.** `IMPLEMENTED — AWAITING VERIFICATION`. Not deployed. Resolve DB-NEW-01 first (section 8.4). The `database.md` status (`REQUIRES APPROVAL`) is superseded because the change now exists; the production deploy still needs approval.

### DB-10 - Medium - WO list `_count` aggregates scan whole child tables
- **Problem.** `routes/workOrders.ts:206` selects `_count: { documents, stockMovements }`. Prisma implements a to-many `_count` as a `LEFT JOIN` onto `(SELECT "workOrderId", COUNT(*) FROM <child> GROUP BY "workOrderId")` over the entire child table, not filtered by the page's ids or by `companyId` (the tenant extension scopes only the top-level model). **Evidence: static (no query plan);** stated from known Prisma behaviour, to be confirmed with E3.
- **Impact.** An index (DB-09) cannot push the page's ids into that aggregate, so cost still grows with table size. The Kanban view now issues five of these list queries per page load (FUN-07).
- **Root cause.** Relation `_count` in a paginated `findMany`.
- **Proposed change (code only).** Drop `_count` from the list; fetch counts for the page's ids with `documents.groupBy({ by:['workOrderId'], where:{ workOrderId:{ in: ids }}, _count })` (uses the DB-09 index), or return counts lazily on the detail view.
- **Risk.** Low to medium (response shape of the list changes if counts are dropped; frontend consumers must be checked).
- **Status.** `IDENTIFIED — NOT FIXED`.

### DB-11 - High - Cron scanners load every tenant's parts into the API process
- **Problem.** `utils/workOrderScheduler.ts`, `utils/notifications.ts` (maintenance and running-hours variants): `prisma.part.findMany` over all companies with `include system -> facility -> company (full row) -> assignments -> user`, no `take`, no cursor; company row materialised once per part. Runs 30 s after every backend start (`index.ts:714-729`) and via pg-boss every 6 h and daily, with pg-boss initialised in the API process, so scans compete with request handling and count against the backend's 2 GB limit. Per-part work was sequential; dedupe did one query per company and filtered `notifications` by `metadata #> '{dailyKey}'` with no `createdAt` bound against a table that is never pruned (DB-13).
- **Impact.** Memory spike and long event-loop and database occupancy at each deploy and on schedule; scales with parts x tenants.
- **Root cause.** Unbounded `include`-based scan in the API process.
- **Change made** (`ab4e1779`): `backend/src/utils/notifications.ts` reads parts with keyset pagination (`orderBy id`, `take 500` via `PART_SCAN_BATCH_SIZE`, `cursor`), `select` instead of `include company`, per-company dedupe sets cached across batches, and the dedupe query gains `createdAt >= start of the local day` (matches `dailyKey` and lets `notifications.createdAt` be used). `backend/src/utils/workOrderScheduler.ts`: same filters and batches; overdue scan batched by cursor with `select`.
- **Tests.** Mock tests assert pagination (`take`, `cursor`, `skip: 1`) and the `isActive: true` filter for both scanners; real-database test: 505+ parts across a batch boundary lose and repeat nothing. The fix report does not record a failed-before result for the batching assertions, and the memory reduction was **not measured** (batches bound the in-process row count to 500 parts plus names; argued, not measured).
- **Not done (†).** Moving the scans to the worker container; removing or gating the 30 s startup run (`index.ts:714-736`; now serialised by the advisory lock from FUN-02, so harmless but still present); the mobile recovery sweep (DB-22).
- **Risk of the change.** Medium: rewritten query shapes and rewritten tests in a scheduled path; per-part transaction plus advisory lock adds round trips.
- **Status.** `IMPLEMENTED — AWAITING VERIFICATION`. The fix report labels it `FIXED & VERIFIED`; downgraded here because no failed-before regression test for the batching is recorded and the bound is not measured.

### DB-12 - Medium - Scheduler ignored soft-delete and ON_HOLD
- **Problem.** With the raw client, the "already open" check had no `deletedAt: null` and no `ON_HOLD`; the overdue query had no `deletedAt: null`. A soft-deleted DRAFT/OPEN planned work order blocked regeneration forever; an ON_HOLD one let a duplicate be generated; soft-deleted overdue work orders kept notifying the assignee daily; no unique guard, and the boot-time run could overlap the pg-boss run (same defect as FUN-03).
- **Impact.** Planned maintenance silently stops for a part, or duplicates appear; ghost notifications.
- **Root cause.** Unscoped Prisma client used by design in the scheduler without the soft-delete filters.
- **Change made** (`ab4e1779`, `backend/src/utils/workOrderScheduler.ts`, `backend/src/utils/notifications.ts`): live-row filters, `facility.isActive: true`, `ON_HOLD` counts as open (blocks a duplicate generation, excluded from overdue notifications on purpose, consistent with `getWorkOrderStats`), per-part advisory lock (`pg_advisory_xact_lock(hashtextextended('planned-work-order:<companyId>:<partId>', 0))`) around check-and-create. Details are in the FUN-02 and FUN-03 blocks of `04_FUNCTIONAL_AUDIT.md`.
- **Tests.** Real database `workOrderScheduler.postgres.test.ts`: soft-deleted generated WO is regenerated (2 rows, 1 live); soft-deleted overdue WO produces no notification while the live control does; ON_HOLD with a different date yields 1; concurrent runs yield 1.
- **Before/after.** 9 of 15 real-database tests failed on the pre-fix scheduler (e.g. `expected [3 orders] to have a length of 1`); after 15/15.
- **Risk of the change.** Medium (scheduled path; behaviour change: assignees must be active).
- **Status.** `FIXED & VERIFIED` (`ab4e1779`).

### DB-13 - Medium - Unbounded-growth tables, no retention
- **Problem.** Only `login_attempts` (48 h), `error_tracking_logs`, `refresh_tokens`, expired `mobile_sync_snapshots`, acknowledged `storage_deletion_outbox` are pruned. No pruning for: `mobile_change_events` (a trigger raises on any update or row removal, so retention is impossible without a migration; it also blocks cascades), `mobile_sync_operations` and batches and receipts (immutable), `usage_metering_buckets` (one row per tenant, minute, route, method, attribution, with a JSON `latencyReservoir`), `activity_logs`, `notifications` (only removed by users or demo clear), `notification_outbox` and `email_delivery_events` (SENT rows kept forever), `ai_cost_logs`, `sensor_readings`, `anomaly_logs`, `prediction_logs`, `subscription_usage_snapshots`, soft-deleted `users` (PII, see DB-14). Docs promise automatic expiry (`docs/plans/NERYTH_SYSTEM_KB_TR.md:1123`).
- **Impact.** Storage and index growth, slower scans (notification dedupe, list counts), longer backup and restore. Volumes today are tiny (database 55 MB); this is a growth risk.
- **Root cause.** No retention jobs; mobile immutability triggers forbid removal.
- **Proposed change.** Code only: pg-boss retention jobs next to `ERROR_TRACKING_RETENTION` for read notifications (older than 90 d), SENT outbox rows, `usage_metering_buckets`, `email_delivery_events`, in batches (`id IN (SELECT ... LIMIT 5000)`). Schema (`REQUIRES APPROVAL`): relax the mobile immutability trigger for rows older than N days when a retention setting is on; add a `usage_metering_buckets(bucketStart)` index if retention runs globally (section 9, item 6).
- **Risk.** Medium (deleting data; needs a retention policy first).
- **Status.** `IDENTIFIED — NOT FIXED`.

### DB-14 - Medium - No tenant offboarding or erasure path
- **Problem.** There is no `company.delete` and no tenant-removal route; tenants are only suspended. Company FKs are 63 Cascade / 22 Restrict; Cascade reaches `activity_logs`, `work_order_audit`, `maintenance_records`, documents, notifications; Restrict plus the immutable `mobile_*` triggers block everything newer. A manual removal either destroys legacy history or fails midway. Web users are only deactivated (`routes/personnel.ts:775-831`): email, name, phone and password hash stay; `*NameSnapshot` columns spread the name into history. Mobile has a pseudonymisation path, web does not. Marketing text claims KVKK/GDPR erasure. The demo-clear route (trial tenants only) does not clear several Restrict-FK tables, so the transaction would roll back with a 500 for a trial tenant that used those features (Potential); `scripts/cleanup-demo-tenant.sql` references a non-existent column.
- **Impact.** No clean way to honour a tenant exit or an erasure request.
- **Root cause.** Mixed `onDelete` semantics and no offboarding design.
- **Proposed change.** Policy decision first. Code only: a documented offboarding runbook or script that removes rows in dependency order and handles the triggers explicitly; pseudonymise soft-deleted users after N days. Schema work `REQUIRES APPROVAL`.
- **Risk.** High if done without a policy (irreversible data loss).
- **Status.** `IDENTIFIED — NOT FIXED` (policy decision required).

### DB-15 - Medium - Money stored as Float
- **Problem.** `WorkOrder` labor/other/parts/total cost, `TimeEntry`, `PurchaseOrder.totalAmount`, PO item legacy mirrors, `AiUsageQuota.monthlyCostLimitUsd` are `Float`. `reportEngine.ts` sums with `SUM(...)::float`. PO lines and inventory are already `Decimal`, so a header total can disagree with line totals by rounding.
- **Impact.** Rounding drift in cost reports and PO totals.
- **Root cause.** Early schema; ledgers were migrated later.
- **Proposed change.** Expand/contract, not an in-place `ALTER ... TYPE` (ACCESS EXCLUSIVE and rewrite). Section 9, item 7.
- **Risk.** High: Prisma `Decimal` changes every consumer's type; dual-write period.
- **Status.** `REQUIRES APPROVAL`.

### DB-16 - Medium - PostgreSQL untuned and unbounded; implicit pool
- **Problem.** `docker-compose.prod.yml:21-30` sets only `archive_mode`, `archive_command`, `archive_timeout`. No `max_connections`, `shared_buffers`, `work_mem`, `statement_timeout`, `lock_timeout`, `idle_in_transaction_session_timeout`, `log_min_duration_statement`, `shared_preload_libraries=pg_stat_statements`. No memory limit on `db`. `DATABASE_URL` has no `connection_limit`/`pool_timeout`; one `PrismaClient` per process (default pool `num_physical_cpus*2+1`) in backend and worker, plus pg-boss's own pool (default 10) in the API process, plus one-off sessions. Statement timeouts exist only as `SET LOCAL` in three outbox services. Redis: `--maxmemory 512mb --maxmemory-policy noeviction`, shared by BullMQ, rate limits, usage buffers and the revocation authority; at the cap writes fail.
- **Impact.** One slow query has no server-side bound; `pg_stat_statements` is unavailable and needs a restart to enable.
- **Verified live** (section 8.7): `max_connections=100` with 23 in use at the sample, `shared_buffers=128MB`, `statement_timeout=0`. The host has 4 vCPU and 16 GB RAM; the pool total against `max_connections` was not computed.
- **Proposed change.** Section 9, item 8. Compose is a protected file in `CLAUDE.md`.
- **Risk.** Medium: `shared_preload_libraries` needs a database restart; role-level timeouts can break long jobs if set too low.
- **Status.** `REQUIRES APPROVAL`.

### DB-17 - Medium - Backup and recovery: RPO claim not met, restore tooling stale
- **Problem.** See section 8.8 for the design-versus-verified table. In short: the documented "RPO < 1 hour, RTO < 4 hours" is not met by design (worst case 1 h + upload + a failed run; logical-only recovery is about 24 h) and, as operated, off-host recovery depends on a manual owner-Mac pull. `restore.sh` is the legacy path (plaintext `.dump`, `pg_restore --clean --if-exists` into the live database, owner role, writers not stopped); logical dumps do not contain roles and grants; dump validation is `pg_restore --list` only; the PITR drill is manual and not on a timer; local WAL spool and base backups share the host's failure domain.
- **Impact.** See the verified state: off-site gaps of about a month and six days; PITR data only on the production VPS.
- **Proposed change (ops files, all `REQUIRES APPROVAL`).** Schedule `pitr-drill.sh` monthly (`install-production-schedules.sh`); shorten the shipper cadence or lower `archive_timeout` if "< 1 h" is a promise; guard or retire `restore.sh`; script the owner-Mac restore path (DRILL-05).
- **Risk.** Low to medium (ops scripts; test in an isolated environment).
- **Status.** `REQUIRES APPROVAL`.

### DB-NEW-01 - Medium - Migration history on the production copy is not clean
- **Problem.** On a copy of the production database `prisma migrate status` does not report a clean history. 25 pre-baseline rows exist in `_prisma_migrations` with no directory in the repo, and `prisma migrate diff` shows schema drift. `migrate deploy` of the new index migration still applied in about 0.45 s. Details in section 8.4.
- **Impact.** Unknown until classified: the next production deploy runs `migrate deploy`; a drift that matters (missing or extra constraints, enum states) would not be caught by the deploy script's success.
- **Root cause (observed, not proven).** The 25 rows are history from before the repo was squashed into `20260710120000_v76_baseline`. The drift statements are hand-written composite FKs and enum states that `schema.prisma` does not express. Cause of each statement not yet classified.
- **Proposed change.** None to code. Run the checks in section 8.4 before the next production deploy.
- **Risk.** Running `migrate dev`, `db push` or `migrate reset` against anything real could drop FKs and rebuild enums. Do not.
- **Status.** `IDENTIFIED — NOT FIXED`.

---

## 5. Low and Info findings not fixed

| ID | Severity | Class | Evidence | Smallest fix | Status |
|---|---|---|---|---|---|
| DB-18 | Low | Architectural risk | `USING hnsw` only on `system_kb_chunks`; `document_embeddings` has btree indexes only; queries filter `companyId` + `facilityId` then `ORDER BY embedding <=> $::vector LIMIT n` (exact scan per facility). Dimension 1536 consistent in schema, boot guard and docs | None now. Exact search with a selective predicate is correct (100% recall). HNSW would trade recall under a filter; not recommended without data. Capture E8; revisit `hnsw.iterative_scan` (pgvector 0.8.1) if the sort dominates | RECOMMENDATION ONLY |
| DB-19 | Low | Confirmed | 23 declared indexes are a leading prefix of another (write-hot: `activity_logs (companyId)`, `stock_movements (companyId)`, `notifications (companyId)`, `usage_metering_buckets`, `inventory_balance_checkpoints`, duplicates of `@unique` on `WorkOrderSLA`, `RefreshToken`, `NotificationPreference`, `SystemKbChunk`). 52 declared composite index/unique names do not appear verbatim in any migration (hand-written short names). Dev path `start-dev.sh:81` runs `prisma db push --accept-data-loss`, which skips triggers, partial uniques, HNSW and `NOT VALID` constraints | Drop redundant indexes by name after the unused-index query; add `map: "<actual name>"` to the 52 index/unique declarations (schema-file only) and verify with `migrate diff --from-migrations ... --shadow-database-url <isolated>` (section 9, item 9) | REQUIRES APPROVAL |
| DB-20 | Low | Confirmed | `tenantPrisma.ts:119-238` injects `deletedAt: null` for `findMany/findFirst/findUnique/count/update`, not `aggregate`, `groupBy`, `updateMany`, nested relations, `_count` or raw SQL (convention, not enforcement; no current bug found). WO removal (`routes/workOrders.ts`) hard-removes checklist rows then soft-deletes the WO as two statements outside a transaction. `Facility @@unique([identifier, companyId])` includes soft-deleted rows, so a removed facility's IMO cannot be reused | Wrap WO removal in one transaction and drop the checklist `deleteMany`; add `deletedAt: null` to `aggregate/groupBy` in the extension. Identifier reuse: partial unique (section 9, item 10, `REQUIRES APPROVAL`). See also FUN-12, FUN-18 | IDENTIFIED — NOT FIXED |
| DB-21 | Low | Potential | `MobileSyncBatch.id` client-supplied; `MobileSyncOperation.opId @unique` is global; a collision with another tenant's id surfaces as `P2002` to 409 `IDEMPOTENCY_MISMATCH`. Ids are UUID-validated; effect is an existence oracle or DoS, not data exposure | Not worth changing now (touches the composite correction FK) | RECOMMENDATION ONLY |
| DB-22 | Low | Architectural risk | `workers/mobileSyncWorker.ts:186-205,241-250`: discovery is `Company.isActive OR pending batches`; per company at least 5 statements per 15 s, up to 250 companies per sweep, started from the API process | Restrict discovery to companies with an active mobile device or non-terminal batches | IDENTIFIED — NOT FIXED |
| DB-23 | Low | Confirmed | `technicianMatching.ts:105-125` one unbounded `workOrder.findMany` per technician; `usageAnalyticsService.ts:200-220` per-threshold unbounded `findMany` after each minute flush; `usageMeteringService.ts:177-200` one Redis read + one `upsert` per bucket every 60 s; per-line awaits in PO/receipt/material transactions (bounded by PO size, acceptable) | One query with `assignedToId: { in: ids }` and a date bound; group by tenant and aggregate in SQL | IDENTIFIED — NOT FIXED |
| DB-24 | Low | Confirmed | 173 of 270 `findMany` calls have no `take`. Growing data: `routes/inventory.ts:106-116` (item list) and `:164-168` (stock-movement ledger, append-only), `routes/dashboard.ts:290,348`, `routes/systems.ts:106`, `mobileSyncService.ts:904`, `failurePrediction.ts:32`, `optimalPM.ts:33`, `predictionWorker.ts`, `timeEntryService.ts`, `reportEngine.ts:277,422`. Evidence: static | `take` + keyset cursor on the movement ledger and inventory list first. See also FUN-23d | IDENTIFIED — NOT FIXED |
| DB-25 | Low | Optional | Offset pagination (`routes/workOrders.ts` page up to 1,000,000, limit at most 100, separate `count`), notifications, PO, comments, measurements, admin/god lists; WO list sorts `priority desc, dueDate asc, createdAt desc` with no supporting index | No change until E2 shows cost | RECOMMENDATION ONLY |
| DB-26 | Low | Potential | `reportEngine.ts:90-140,420-470` INNER JOINs `facilities` with `isActive = true AND deletedAt IS NULL`; `WorkOrder.facilityId` is nullable (SetNull) and facilities can be deactivated, so historical totals change when a facility is deactivated and facility-less work orders never appear | Confirm intent; otherwise `LEFT JOIN` for historical reports | IDENTIFIED — NOT FIXED |
| DB-27 | Info | Optional | All `DateTime` columns (149 in the baseline) are `timestamp(3)` without time zone; correct only because the server writes UTC. `CURRENT_TIMESTAMP` in raw SQL and triggers converts using the session `TimeZone`. `docker-compose.prod.yml` does not pin `TimeZone` (stock image defaults to UTC). Live `TimeZone` was not captured | Pin `-c timezone=UTC` as a guard; no data change | RECOMMENDATION ONLY |
| DB-28 | Info | Optional | `Company.status` (`active/suspended/trial`) and `Company.plan` are free strings that gate behaviour while `Subscription.status` is the canonical enum (two sources of truth). JSON columns with relational-ish data: `RagConversation.messages` (DB-07), `WebhookSubscription.events`, `MobileSyncBatch.operationOrder`, `ShiftHandover.openWorkOrderIds` (DB-05). Acceptable for the immutable sync/receipt payloads | None | RECOMMENDATION ONLY |

---

## 6. Schema overview

| Item | Value |
|---|---|
| Models / enums | 110 / 69 |
| Migrations | 75 at audit start (`20260710120000_v76_baseline` squash + 74); 76 with the audit's index migration. 11,005 SQL lines, baseline 2,312 |
| Production copy | 111 tables (restore drill), 101 rows in `_prisma_migrations` (98 finished, 3 rolled back), last applied before the audit `20261003202000_mobile_attachment_pending_scan_rescan` |
| Models with `companyId` | 93 |
| Models without `companyId` | 17: platform/global (AdminUser, AdminWebAuthnCredential, AdminRecoveryCode, AdminSession, AdminTrustedDevice, WorkspaceLoginChallenge, AdminAuditLog, GodAuditLog, PlatformProviderState/Incident/Signal, SystemKbDocument/Chunk, SelfServiceVerificationCommand, DocumentMalwareReconciliationState), Company itself, and ComplianceSection (the only tenant-data model with no tenant column; ownership derives through ComplianceFramework, filtered by hand in `complianceService.ts:208,466,545`) |
| Relation FKs by `onDelete` | Cascade 127, Restrict 119, SetNull 28, default 8. Company to child: 63 Cascade, 22 Restrict (the Restrict ones are the newer inventory, procurement and mobile ledger tables) |
| Hubs (models holding an FK to it) | Company 85, User 42, Facility 34, Part 12, WorkOrder 12, InventoryItem 8, MobileDevice 7 |
| Tenancy enforcement | Application level only: Prisma extension `config/tenantPrisma.ts`. No RLS policies (0 on the host); `app_tenant_role` is created in `deploy.sh:1106` but no policy exists in any migration. Database-level tenant integrity exists only where composite `(id, companyId)` FKs exist (DB-04) |
| Extension coverage gap | Models with `companyId` outside `TENANT_SCOPED_MODELS`: LoginAttempt (documented), Subscription, SubscriptionEvent, SubscriptionUsageSnapshot, SelfServiceEnrollment, InventoryBalanceCheckpoint, UsageThreshold, UsageAlert. `GodAuditLog` is in the set but has no `companyId` column |
| Raw SQL | 73 non-test files contain `$queryRaw/$executeRaw` (7 use `Unsafe`); the V7.2 audit certified 5. The guard script now counts 336 callsites (tagged templates included, TEN-04) |
| Money / types | `Float` money (DB-15); `Decimal` inventory quantities and PO lines; all `DateTime` zone-less (DB-27); free-string status columns that drive logic: `Company.status/plan`, `ComplianceCheck.status/priority`, `Certificate.category`, `AnomalyLog.severity`, `NotificationPreference.channel/type` (DB-28) |

---

## 7. Topic summaries

These sections group findings by theme. Status is recorded only in section 3.

### 7.1 Integrity findings
DB-03 (approved record removal), DB-04 (core composite FKs, product decision), DB-05 (scalar ids without FK), DB-12 (scheduler eligibility), DB-15 (Float money), DB-20 (soft-delete coverage and WO removal atomicity), DB-26 (report joins), DB-28 (free strings). Verified sound: tenant-scoped uniqueness on users, work orders, POs, facilities and idempotency keys; inventory stock changes (version CAS, `gte` guard, command row in one transaction); WO status/complete CAS inside `$transaction`; registration and company creation in one transaction; composite tenant FKs on the inventory, procurement, shift-handover, subscription, mobile, material-request and compliance-evidence families.

### 7.2 Audit-trail and tamper-evidence findings
DB-01 (work-order history, fixed for four paths) and DB-02 (app role can rewrite audit and ledger tables). There is no hash chain or signature on work-order or maintenance records. Immutability triggers protect only `mobile_*` tables, `inventory_balance_checkpoints` and the cutover subset of `activity_logs`. After DB-01, `work_order_audit` rows are written but remain mutable by the app role until DB-02 is approved and applied. The remaining gaps (soft delete, mobile writers, cost and escalation actions) are listed under DB-01.

### 7.3 Concurrency and idempotency findings
DB-06 (webhook, fixed), DB-07 (chat lost update), DB-08 (number collisions), DB-12 (scheduler double generation, fixed with a per-part advisory lock), DB-21 (global mobile ids). Verified sound: inventory CAS, WO status and completion CAS, PM trigger claims with collision retry (`pmTriggerService.ts`), running-hours CAS, mobile sync lease-token CAS with per-entity advisory lock, outbox claim with `FOR UPDATE SKIP LOCKED`. There is no `max+1` numbering anywhere, so no sequence race.

### 7.4 Migration hygiene
See section 8 (index migration, DB-09) and 8.4 (DB-NEW-01). Related: DB-19 (index naming drift and redundant indexes) and the dev path `prisma db push --accept-data-loss` in `start-dev.sh:81`, which makes dev databases unrepresentative of production. Verified: the only schema mutation in `deploy.sh` is `prisma migrate deploy`; a pre-deploy backup with freshness evidence runs first; quiescence migrations run in maintenance mode; the app role is non-superuser without `CREATEDB/BYPASSRLS`.

### 7.5 Performance findings
DB-09 (indexes, implemented), DB-10 (`_count`), DB-11 (scanners, partly done), DB-18 (vector search), DB-22 (mobile sweep), DB-23 (N+1), DB-24 (unbounded lists), DB-25 (offset pagination). All are static; none has a plan. Measured values (volumes, host, settings) are in section 8.7 and in `05_PERFORMANCE_REPORT.md`.

### 7.6 Data-retention findings
DB-13 (no retention jobs; mobile immutability triggers block pruning), DB-14 (no offboarding or erasure path; soft-deleted users keep PII), DB-24 (append-only ledgers read without limits). Today the whole database is 55 MB, so none of this is a current capacity problem; it is a design gap that grows with every tenant.

---

## 8. Detail sections

### 8.1 Index migration `20261114120000_work_order_child_indexes` (DB-09)

**What it adds** (`ab4e1779`, `backend/prisma/migrations/20261114120000_work_order_child_indexes/migration.sql`, plus three `@@index` lines in `schema.prisma`; no `prisma generate` needed):

| Index | Table | Columns |
|---|---|---|
| `work_order_checklists_workOrderId_sortOrder_idx` | `work_order_checklists` | `("workOrderId","sortOrder")` |
| `documents_companyId_workOrderId_idx` | `documents` | `("companyId","workOrderId")` |
| `stock_movements_companyId_workOrderId_createdAt_idx` | `stock_movements` | `("companyId","workOrderId","createdAt")` |

All use `CREATE INDEX IF NOT EXISTS`. Non-partial on purpose.

**Verification done.**
- Searched `schema.prisma` and all 76 migrations: no index or unique has `workOrderId` as leading column on the three tables.
- Live `pg_indexes` of the migrated test database and of the production copy agree (the production copy has the same index set).
- Row counts on the production copy at rehearsal time: `work_order_checklists` 24, `documents` 6, `stock_movements` 12.
- No `EXPLAIN` before/after was recorded.

**Rehearsal on the production copy.** `DROP DATABASE IF EXISTS neryth_mig; CREATE DATABASE neryth_mig TEMPLATE neryth_prod_copy`, then `prisma migrate deploy`: `76 migrations found in prisma/migrations`, `Applying migration 20261114120000_work_order_child_indexes`, all migrations applied. Wall time of the whole command 0.45 s; the `_prisma_migrations` row shows `started_at 10:20:43.944` to `finished_at 10:20:43.950` (about 7 ms for the migration). `\d` after shows the three indexes. The migration was also applied on an empty database. The three indexes do not appear in `prisma migrate diff`. `migrate deploy` was not blocked by the history problem in DB-NEW-01.

**Locking assessment.**
- Plain `CREATE INDEX` takes a SHARE lock: it blocks writes to the table while the index builds, reads continue.
- At 24, 6 and 12 rows the lock is held for milliseconds.
- `CONCURRENTLY` cannot run inside the transaction Prisma wraps each migration in (the repo says so in `20260714122500_inventory_active_sku_unique/migration.sql:2`).
- The non-quiescence deploy path runs `migrate deploy` while the old application still serves traffic (`deploy.sh:2868-2878`). On much larger tables, build the indexes `CONCURRENTLY` out-of-band as the owner role first; the migration's `IF NOT EXISTS` then makes it a no-op.
- Not measured: the effect of three extra indexes on insert latency, particularly on `stock_movements`.

**Rollback SQL.**
```sql
DROP INDEX IF EXISTS "work_order_checklists_workOrderId_sortOrder_idx";
DROP INDEX IF EXISTS "documents_companyId_workOrderId_idx";
DROP INDEX IF EXISTS "stock_movements_companyId_workOrderId_createdAt_idx";
```
If the migration was recorded in `_prisma_migrations`, a code rollback after dropping the indexes also needs that row handled through the normal migration process, not by hand-editing the table.

**Status.** `IMPLEMENTED — AWAITING VERIFICATION`. Not deployed. Do not deploy before DB-NEW-01 is understood.

### 8.2 Test evidence (database-related)
Lead-run, sandbox disabled, isolated local Postgres (`pgvector 0.8.1-pg16`): backend `npm run test` before (clean worktree at `53d6ee9f`) 6767 passed, 7 failed (all environmental), 142 skipped, 396 files; after (audit branch) 6980 passed, 0 failed tests, 160 skipped, 405 files; the lease suite fails at file level for the disposable-database-name prefix reason and passes when given a correctly named database. Opt-in Postgres suites (tenant negative HTTP, tenant Prisma operations, scheduler, webhook): 187 passed + 1 expected fail (the documented `findUnique`-in-transaction visibility defect, TEN-10). This is consistent with the fix reports: 167 + 2 (TEN-NEW-01 tests now ordinary) + 15 (scheduler) + 3 (webhook) = 187.

### 8.3 What the restore of the production copy proved and did not prove
Proved: the schema and history of production can be loaded locally; `migrate deploy` applies the new migration to that history; the new indexes are the only change from this migration. Not proved: query plans, lock behaviour under concurrent writes, effect on a larger table, behaviour of the application against the restored data.

### 8.4 Migration-history drift on the production copy (DB-NEW-01)

**Observed** (`neryth_prod_copy`, untouched, before the audit migration):
- `prisma migrate status`: "Your local migration history and the migrations table from your database are different. The last common migration is: 20261003202000_mobile_attachment_pending_scan_rescan. The migration have not yet been applied: 20261114120000_work_order_child_indexes. The migrations from the database are not found locally in prisma/migrations", followed by 25 history entries.
- The 25 entries: `20260207210003_init`, `20260207222644_fresh_start`, `20260208103449_add_notifications`, `20260210143650_restructure_facility_inventory`, `20260210144658_add_document_fields`, `20260211100000_add_rls_policies`, `20260212100000_performance_indexes`, `20260217100000_accent_color_blue_turquoise`, `20260217100000_accent_color_mustard_yellow`, `20260218100000_wait_reason_and_substitute_part`, `20260222100000_add_missing_fk_indexes`, `20260229000000_create_document_embeddings`, `20260301000000_phase2_sensor_ai`, `20260404090000_create_admin_users`, `20260404100000_add_role_hierarchy_and_god_tracking`, `20260405230822_add_user_approval_workflow`, `20260423000000_add_pgvector_extension`, `20260423001000_add_phone_and_on_hold_status`, `20260423002000_add_ai_cost_log`, `20250409000000_phase2_sensor_ai` (listed three times), `20260507010000_add_admin_totp_columns`, `20260524000000_v72_relational_integrity`, `20260730120000_document_embedding_simple_fts`.
- `_prisma_migrations` in the copy: 101 rows, 98 finished, 3 rolled back, last = `20261003202000_...`. These are pre-baseline rows from before the repository squashed into `20260710120000_v76_baseline`.
- After `migrate deploy` applied only the new migration, `migrate status` on the rehearsal database printed "Database schema is up to date!" and no longer listed the old rows. The reason was not investigated.
- `prisma migrate diff --from-url <db> --to-schema-datamodel` on the rehearsal database and the test database is not empty. It proposes dropping many FKs (examples: `documents_workOrderId_fkey`, `checklist_responses_workOrderId_fkey`, `inventory_commands_workOrder_scope_fkey`, `document_embeddings_companyId_fkey`) and rebuilding the enums `DataSource` and `Sector`. This is pre-existing drift between `schema.prisma` and the migrations (hand-written composite FKs and enum states); the three new indexes do not appear in it.
- One thing to compare: the history lists a migration named `20260211100000_add_rls_policies`, while the host reports 0 RLS policies. Whether it was rolled back, superseded by the squash or never effective is not known.

**What must be checked before the next production deploy**

1. Work only on an isolated restore of a recent backup (the drill set is suitable), never on production.
2. Compare `_prisma_migrations` with the repository, in both directions:
   ```sql
   SELECT migration_name, checksum, finished_at, rolled_back_at FROM _prisma_migrations ORDER BY started_at;
   ```
   ```bash
   ls backend/prisma/migrations | grep -v migration_lock | sort > repo-names.txt
   # DB names (sorted) in db-names.txt, then:
   comm -23 db-names.txt repo-names.txt   # in the database only (expect the 25 pre-baseline rows)
   comm -13 db-names.txt repo-names.txt   # in the repo only (expect only the new index migration)
   ```
   Prisma stores a SHA-256 checksum of each `migration.sql`; compare it with `shasum -a 256 backend/prisma/migrations/<name>/migration.sql` for every row both sides share, to detect a migration file edited after it was applied. List the 3 rolled-back rows and confirm they are the repeated `20250409000000_phase2_sensor_ai` entries.
3. Run `npx prisma migrate status` against the restore and record the exact output (the "up to date" message after the deploy is unexplained, so capture it before and after applying the new migration on two fresh copies).
4. Produce the drift script and classify every statement:
   ```bash
   DATABASE_URL=<isolated restore> npx prisma migrate diff \
     --from-url "$DATABASE_URL" --to-schema-datamodel backend/prisma/schema.prisma --script > drift.sql
   ```
   Classes: (a) index-rename noise from DB-19; (b) statements that drop FKs, triggers or constraints that exist in the database and not in `schema.prisma` (hand-written composite FKs); (c) enum rebuilds. **Never apply `drift.sql`.** Statements in classes (b) and (c) describe objects production relies on.
5. Check whether the repository migrations alone reproduce the production schema: apply `migrate deploy` to an empty database, then compare `pg_dump --schema-only` of that database with the restored production copy. Alternatively `prisma migrate diff --from-migrations backend/prisma/migrations --to-url <restore> --shadow-database-url <empty isolated>`.
6. Do not run `migrate dev`, `db push` or `migrate reset` against anything real, and do not use `--accept-data-loss` outside a throwaway database.
7. Gate: deploy only when every drift statement is classified, the new migration is the only repo-only entry, and the checksum comparison is clean or explained.

### 8.5 Performance findings
See 7.5. Evidence level is static throughout; the measurable inputs and the capture plan are in `05_PERFORMANCE_REPORT.md` and section 10.

### 8.6 Data retention
See 7.6 and DB-13, DB-14.

### 8.7 PostgreSQL configuration as verified on the host (LIVE-14)

Read-only SSH on 2026-11-14. LIVE-14 (Low): default `shared_buffers=128MB` on a 16 GB host and `statement_timeout=0`; no impact at 55 MB, but a runaway query has no ceiling. Status `RECOMMENDATION ONLY` (as written in `live-infra.md`).

| Setting / fact | Verified value |
|---|---|
| Version | PostgreSQL 16.12 (`pgvector 0.8.1-pg16` image) |
| `max_connections` | 100; 23 in use at the sample |
| `shared_buffers` | 128MB (default); host has 16 GB RAM, 4 vCPU, no swap |
| `statement_timeout` | 0 (no limit) |
| `ssl` | off (private Docker network only; Postgres 5432 is not published) |
| Database size | 55 MB |
| Extensions | `btree_gist`, `pgcrypto`, `vector 0.8.1` |
| RLS policies | 0 |
| WAL | `wal_level=replica`, `archive_mode=on`; archiver 6075 archived, 0 failed; local WAL spool 127 files, 609 MB |
| Container | no memory limit on `db`; default user; no read-only rootfs, `cap_drop` or `no-new-privileges` (LIVE-16) |

Declared in `docker-compose.prod.yml` (DB-16): only `archive_mode`, `archive_command`, `archive_timeout`.

Not captured on the host (open): `work_mem`, `lock_timeout`, `idle_in_transaction_session_timeout`, `log_min_duration_statement`, `shared_preload_libraries` (whether `pg_stat_statements` is available), `TimeZone` (DB-27), role-level settings for the app role, live grants for the app role (DB-02), the effective connection pool sizes per process, actual connection breakdown by role and application. Queries are in section 10.

Observation (from the two facts above): the whole database (55 MB) fits inside the 128 MB `shared_buffers`, so the default is not a bottleneck today. It matters once data grows.

### 8.8 Backup and recovery: design versus verified state

Sources: design from `database.md` (DB-17, config review of the repo); verified state from `live-infra.md` (host, read-only) and `restore-drill.md` (restore drill on the owner's Mac, isolated local PostgreSQL; production was not touched except the routine encrypted pull by the existing job).

| Layer | Design (repo) | Verified state | IDs |
|---|---|---|---|
| Logical dump | `pg_dump --format=custom` + uploads tar, GPG-encrypted, signed manifest, nightly 00:30 UTC, B2 upload or owner-Mac pull; 28 scheduled + 3 pre-deploy sets retained locally | Nightly local encrypted dumps (about 4 MB) present for every day up to 2026-11-14 00:30; `neryth-backup` timer OK. `BACKUP_OFFSITE_MODE=owner-mac-pull`; latest marker `offsite_committed=false` | LIVE-01 |
| Off-site copy | Owner-Mac pull every 30 min (launchd); B2 path exists | **Stale about 6 days** (host monitor: `DATA_PROTECTION_DEGRADED`; last successful pull before the drill 2026-11-08 22:25; every run since failed at SSH). Off-site folder held sets for Oct 4, Oct 5, Nov 6, Nov 7, Nov 8 and Nov 14 only: gaps of about a month (Oct 6 to Nov 5) and Nov 9 to 13. Cause: SSH allowlisted by source IP in UFW, owner IP dynamic. Owner re-allowed the IP on 2026-11-14; it will break at the next IP change | LIVE-01, DRILL-01 |
| Restore proof | Dump validation is `pg_restore --list` (parse test) | **Restore drill passed** on set `scheduled_20261114_003013` (release `7c7cff49`): manifest signature valid, ciphertext SHA-256 matches, decrypt OK (4.05 MB to 4.74 MB), `pg_restore --exit-on-error` into an empty database exit 0 in about 2 s; restored 111 tables, 56 companies, 74 users, 28 work orders, 101 migration rows, extensions `btree_gist`, `pgcrypto`, `vector`; identical to a live read-only dump of the same day; uploads archive decrypts (25 entries). First restore evidence for this system | restore-drill |
| Validation marker | Job validates the pulled set | Job's own validation failed after the pull (`OWNER_MAC_RECOVERY_REFUSED: ENOENT ... gnupg/S.gpg-agent`); the set has no `.owner-mac-validation` marker, so the host keeps reporting the off-site copy as unacknowledged | DRILL-02 |
| WAL / PITR | `archive_mode=on`, local archive; hourly shipper forces `pg_switch_wal()`, encrypts, uploads `--immutable` to B2; weekly off-site base backup | Local archiving healthy (6075 archived, 0 failed). **Provider (off-host) WAL shipping is disabled by policy; PITR data exists only on the same VPS.** `neryth-wal-archive` and `neryth-pitr-base` fail with exit 78 on every run because `BACKUP_OFFSITE_MODE` is not `b2`; `neryth-monitor` fails because of LIVE-01. Permanent red units hide real failures | LIVE-11 |
| PITR drill | `pitr-drill.sh` into a disposable PG16, gate 4 h, **not on a timer** | No `pitr-drill-*.json` on the host or in the repo: no PITR restore evidence. PITR was not covered by the drill | DB-17 |
| RPO | Docs claim "< 1 hour": designed off-host PITR RPO up to 1 h + upload, alert at 65 min | Derived from the verified state: the effective off-host recovery point is the newest pulled nightly dump, i.e. up to about 24 h plus any pull gap (6 days at the time of the audit). PITR within 1 h exists only while the production VPS and its volume survive | DB-17, LIVE-01 |
| RTO | Docs claim "< 4 hours"; drill gate 4 h; no measured value in the repo | Not measured. The drill's restore step took about 2 s for a 4.74 MB dump; host provisioning, roles and grants, application start and DNS were not covered | DB-17 |
| Roles and grants | Logical dumps do not contain `neryth_app` / `app_tenant_role`; `deploy.sh` `provision_app_database_roles` recreates them | Not tested: restoring onto a fresh production host end to end | DB-17 |
| Restore tooling | `restore.sh` legacy (plaintext `.dump`, `pg_restore --clean --if-exists` into the live database, owner role); `restore-offsite.sh` is the real path | `restore-offsite.sh` supports only the Backblaze path (`B2_BUCKET` required) while production uses the owner-Mac path; the procedure actually needed (decrypt on the Mac, restore) is neither scripted nor documented as a runbook | DRILL-05 |
| Object storage | Uploads tar in the backup set | Production runs `STORAGE_PROVIDER=s3`. The `uploads_*.tar.gz.gpg` archive is a constant about 112 KB, so it covers only the legacy local volume. Documents, manuals and photos uploaded since the switch live in the bucket, **outside the backup set**. Versioning, object lock or a second copy could not be checked | DRILL-03 |
| Recovery key | Used for unattended verification | The recovery private key decrypts without a passphrase; anyone with the Mac user account can decrypt every backup; disk encryption is the only protection | DRILL-04 |
| Provider backups | Not in the repo design | VPS provider snapshots: 2 objects, schedule weekly; daily auto-backup is a paid add-on, not enabled | LIVE-07 |
| Alerting | Monitor mails degraded states | The monitor detected the stale off-site copy and mailed through the local transport; delivery to a mailbox could not be confirmed (`msmtp` installed, no log) | LIVE-01 |

Conclusion of this section: the newest off-site database backup is restorable (proved). The design promise (off-host PITR with RPO about 1 h) is not what runs; what runs is a nightly logical dump plus a manual pull that failed for long stretches, with PITR on the same host only and the object-storage content unprotected.

---

## 9. Schema changes that still REQUIRE APPROVAL

Every change below needs owner approval and an isolated-database test before it goes near production. SQL is a sketch built from `database.md`; table and constraint names need checking against the catalog. Test method for all: restore a recent backup into an isolated database (not production), run the pre-check, apply, run `npx prisma migrate status`, `migrate diff`, then the full test suite including the opt-in Postgres suites.

**1. DB-02 privilege withdrawal (audit and ledger tables)**
```sql
-- owner role; must run AFTER the blanket grant in deploy.sh, or the next deploy re-grants it
REVOKE UPDATE, DELETE ON admin_audit_logs, god_audit_logs, activity_logs, work_order_audit,
  procurement_audits, shift_handover_audits, subscription_events, email_delivery_events FROM neryth_app;
-- stock_movements: replace the UPDATE grant with a BEFORE UPDATE trigger that allows only facilityId NULL -> value
```
- Locking/downtime: catalog-only, no table lock of note, no downtime.
- Backfill: none.
- Rollback: `GRANT UPDATE, DELETE ON <same tables> TO neryth_app;`.
- Isolated test: run the full suite and the demo-clear path (it clears `stock_movements`; keep that table out of the change or exempt trial clear). `deploy.sh:1114-1127` (ops file) must be edited.

**2. DB-03 soft delete for maintenance records (longer term)**
```sql
ALTER TABLE maintenance_records ADD COLUMN "deletedAt" timestamp(3);
```
- Locking: nullable column without default is a catalog change, brief ACCESS EXCLUSIVE.
- Backfill: none. Readers must filter `deletedAt IS NULL`; the tenant extension's soft-delete model list must include the model.
- Rollback: `ALTER TABLE maintenance_records DROP COLUMN "deletedAt";` (before any row is soft-deleted).
- Isolated test: suite plus the delete/restore flow; check the Restrict FK from `stock_movements`.

**3. DB-04 composite tenant FKs (priority FacilityAssignment, WorkOrder, MaintenanceRecord, Document)** - same change as TEN-02
```sql
-- 1. pre-check, must return 0 for every pair
SELECT count(*) FROM work_orders wo JOIN facilities f ON f.id = wo."facilityId" WHERE f."companyId" <> wo."companyId";
-- repeat for systemId/partId/assignedToId/createdById/completedById/approvedById and facility_assignments user/facility
-- 2. add without a long lock
ALTER TABLE work_orders ADD CONSTRAINT work_orders_facility_company_fkey
  FOREIGN KEY ("facilityId","companyId") REFERENCES facilities (id,"companyId")
  ON UPDATE NO ACTION NOT VALID;
-- 3. validate (does not block writes)
ALTER TABLE work_orders VALIDATE CONSTRAINT work_orders_facility_company_fkey;
```
- Use Restrict/NoAction, not SetNull: a composite-FK `SET NULL` would also null the NOT NULL `companyId` (the PostgreSQL 15+ column-list form is not expressible in Prisma). Facilities and users are soft-deleted, so Restrict is consistent.
- Locking: `ADD ... NOT VALID` takes a brief SHARE ROW EXCLUSIVE on both tables; `VALIDATE` does not block writes. No downtime.
- Backfill: only if the pre-check finds mismatches (then a data decision, not a script).
- Rollback: drop the constraint by name.
- Isolated test: restore, run the pre-checks, apply, run the suite; `schema.prisma` needs the matching `@relation(fields: [facilityId, companyId], references: [id, companyId], map: ...)`.

**4. DB-05 missing FKs**
- Same expand pattern as item 3 per relation: orphan pre-check (for example `SELECT count(*) FROM checklist_responses c LEFT JOIN users u ON u.id = c."submittedById" WHERE u.id IS NULL`), `ADD CONSTRAINT ... NOT VALID`, `VALIDATE`. Priority: `ChecklistResponse.companyId`, `PMThreshold.companyId`, then `ExternalWorkOrderMapping`.
- Locking: brief SHARE ROW EXCLUSIVE per table. Backfill: orphans, if any, need a decision. Rollback: drop the constraint. Isolated test: as above; `schema.prisma` relations and the name-snapshot columns need review.

**5. DB-09 indexes (already written; deployment is what needs approval)** - section 8.1. Optional out-of-band `CREATE INDEX CONCURRENTLY IF NOT EXISTS` first if the tables have grown.

**6. DB-13 retention support**
```sql
CREATE INDEX IF NOT EXISTS "usage_metering_buckets_bucketStart_idx" ON "usage_metering_buckets" ("bucketStart");
-- mobile immutability trigger (migration 20260805040000_mobile_durable_sync_remediation, lines 231-241):
-- replace the function so removal is allowed for rows older than N days when a retention setting is on (design needed)
```
- Locking: plain `CREATE INDEX` takes SHARE on `usage_metering_buckets` (the largest-growing table; build `CONCURRENTLY` out-of-band if it is large). Trigger function replacement is a catalog change.
- Backfill: none. Rollback: drop the index; restore the previous trigger function body.
- Isolated test: run retention batches on a restore, confirm cascades and FK Restrict behaviour on `mobile_*`.

**7. DB-15 numeric money (expand/contract, never an in-place type change)**
```sql
-- in-place variant takes ACCESS EXCLUSIVE and rewrites the table; do NOT use it on a large table:
-- ALTER TABLE work_orders ALTER COLUMN "laborCost" TYPE numeric(19,4) USING "laborCost"::numeric(19,4);
ALTER TABLE work_orders ADD COLUMN "laborCostDecimal" numeric(19,4);   -- repeat per cost column
-- dual-write in the application, backfill in batches, switch readers, then drop the Float columns
```
- Locking: adding a nullable column is brief; backfill batches are row locks. Backfill: yes, in batches. Rollback: keep the Float columns until the switch is verified.
- Isolated test: totals in `reportEngine.ts` and PO header-versus-line totals before and after on a restore.

**8. DB-16 PostgreSQL configuration (ops file `docker-compose.prod.yml`, protected)**
```
-c shared_preload_libraries=pg_stat_statements   # needs a database restart
-c log_min_duration_statement=500
```
```sql
ALTER ROLE neryth_app SET statement_timeout = '30s';
ALTER ROLE neryth_app SET idle_in_transaction_session_timeout = '60s';
```
Role-level is safer than cluster-wide because migrations and backups need long statements. Also set `connection_limit` explicitly in `DATABASE_URL` and add a memory limit on `db`.
- Locking: none; role settings apply to new sessions; the library change needs a restart (seconds of downtime, application reconnects).
- Backfill: none. Rollback: `ALTER ROLE neryth_app RESET statement_timeout;` and remove the flags.
- Isolated test: run the suite, the scheduler and the backup job against the setting; check that no legitimate statement exceeds 30 s.

**9. DB-19 index removal and `map:`**
- Drop each redundant index by name after the unused-index query (section 10) and after checking that FK checks use the composite. Locking: brief ACCESS EXCLUSIVE per drop. Rollback: recreate the index. `map:` additions are schema-file only (no SQL); verify with `migrate diff --from-migrations ... --shadow-database-url <isolated>`.

**10. DB-20 identifier reuse for soft-deleted facilities**
```sql
-- replace the plain unique with a partial unique (sketch)
CREATE UNIQUE INDEX "facilities_identifier_companyId_active_key" ON facilities (identifier, "companyId") WHERE "deletedAt" IS NULL;
-- then drop the old unique constraint
```
- Locking: SHARE during build (small table). Backfill: none (existing rows already satisfy the stricter set). Rollback: recreate the old unique, which fails if soft-deleted duplicates were created in the meantime. Isolated test: create, delete and recreate a facility with the same identifier; check Prisma `@@unique` handling.

**11. FUN-02 follow-up: one planned work order per part and due date** (from `fix-functional-db.md`; needs a product decision because it also forbids a user creating a second PLANNED work order for the same part and date)
```sql
-- pre-check, must return 0 rows
SELECT "companyId","partId","scheduledDate",count(*) FROM work_orders
 WHERE type='PLANNED' AND "deletedAt" IS NULL AND "partId" IS NOT NULL GROUP BY 1,2,3 HAVING count(*)>1;
CREATE UNIQUE INDEX "work_orders_planned_part_cycle_key" ON "work_orders" ("companyId","partId","scheduledDate")
 WHERE "type"='PLANNED' AND "deletedAt" IS NULL AND "partId" IS NOT NULL;
```
- Locking: SHARE during build. Backfill: resolve duplicates found by the pre-check. Rollback: `DROP INDEX "work_orders_planned_part_cycle_key";`. Isolated test: scheduler suite plus manual create of a second PLANNED work order.

**12. DB-27 time zone guard** - `-c timezone=UTC` in compose (ops), no data change. Rollback: remove the flag. Verify with `SHOW timezone;`.

**Not proposed:** DB-18 HNSW index (not recommended without data), DB-21 global mobile ids (not worth it), DB-14 offboarding (no SQL until a policy exists).

---

## 10. Evidence to capture from production later

Run on an isolated restore of a recent backup, never on production. `pg_stat_statements` is not confirmed as preloaded in production (DB-16); enable it on the restore with `shared_preload_libraries='pg_stat_statements'`. Substitute ids from the largest tenant. Volumes today are tiny, so plans are only meaningful on a restore that has been grown with synthetic data or after production has grown.

**EXPLAIN (ANALYZE, BUFFERS)**
- E1 checklist include: `SELECT * FROM work_order_checklists WHERE "workOrderId" = ANY ($1::text[]) ORDER BY "sortOrder";` (20 ids from the WO list).
- E2 WO list page: `SELECT * FROM work_orders WHERE "companyId"=$1 AND "deletedAt" IS NULL AND "facilityId"=$2 AND status=$3 ORDER BY priority DESC, "dueDate" ASC, "createdAt" DESC LIMIT 20 OFFSET 0;` plus the matching `SELECT count(*)`; also the TECHNICIAN variant with the `OR` on `assignedToId` / facility assignments.
- E3 the exact `_count` SQL: enable Prisma query logging on the isolated database, call `GET /api/work-orders`, EXPLAIN the logged statement (expect the `LEFT JOIN (SELECT "workOrderId", COUNT(*) ... GROUP BY ...)` shape).
- E4 `SELECT * FROM stock_movements WHERE "companyId"=$1 AND "workOrderId"=$2 ORDER BY "createdAt";` and `SELECT * FROM documents WHERE "companyId"=$1 AND "workOrderId"=$2;`
- E5 notification dedupe: `SELECT "userId", metadata FROM notifications WHERE "companyId"=$1 AND type = ANY($2) AND metadata #> '{dailyKey}' = '"2026-11-14"'::jsonb;`
- E6 scheduler parts scan: the SQL Prisma emits for the new batched query (log it), plus `EXPLAIN SELECT count(*) FROM parts WHERE "nextMaintenanceDate" IS NOT NULL AND "deletedAt" IS NULL;`
- E7 mobile snapshot start: `SELECT ... FROM work_orders WHERE "companyId"=$1 AND "facilityId"=$2 AND "deletedAt" IS NULL AND status NOT IN ('COMPLETED','CANCELLED') ORDER BY id;`
- E8 vector search: `SELECT id, 1-(embedding <=> $1::vector) FROM document_embeddings WHERE "companyId"=$2 AND "facilityId"=$3 AND embedding IS NOT NULL ORDER BY embedding <=> $1::vector LIMIT 20;` on the facility with the most chunks.
- E9 report: the `WO_SUMMARY` totals query (`reportEngine.ts:90-105`) with a 12-month date range.
- E10 retention candidates: `EXPLAIN SELECT count(*) FROM usage_metering_buckets WHERE "bucketStart" < now() - interval '90 days';` (expect a sequential scan; informs the `bucketStart` index decision).

**pg_stat_statements** (after enabling)
```sql
SELECT left(query,120) q, calls, round(total_exec_time) total_ms, round(mean_exec_time::numeric,1) mean_ms, rows
FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 25;
SELECT left(query,120) q, calls, round(mean_exec_time::numeric,1) mean_ms
FROM pg_stat_statements WHERE query ILIKE '%work_order_checklists%' OR query ILIKE '%stock_movements%' OR query ILIKE '%FROM "documents"%' ORDER BY total_exec_time DESC;
```

**Index usage and waste**
```sql
SELECT relname, indexrelname, idx_scan, pg_size_pretty(pg_relation_size(indexrelid)) size
FROM pg_stat_user_indexes ORDER BY idx_scan ASC, pg_relation_size(indexrelid) DESC LIMIT 40;   -- DB-19 candidates
SELECT relname, seq_scan, seq_tup_read, idx_scan, n_live_tup
FROM pg_stat_user_tables ORDER BY seq_tup_read DESC LIMIT 20;                                  -- confirms DB-09/DB-10
```

**FK columns without a leading index** (catalog check that replaces the schema heuristic)
```sql
SELECT c.conrelid::regclass AS tbl, c.conname, a.attname
FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
WHERE c.contype='f' AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid=c.conrelid AND i.indkey[0]=c.conkey[1]);
```

**Size, growth, bloat, retention**
```sql
SELECT relname, pg_size_pretty(pg_total_relation_size(relid)) total, n_live_tup, n_dead_tup
FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 25;   -- expect mobile_change_events, usage_metering_buckets, activity_logs, notifications
SELECT schemaname, relname, last_autovacuum, last_autoanalyze FROM pg_stat_user_tables ORDER BY n_dead_tup DESC LIMIT 15;
```

**Integrity pre-checks (DB-04, DB-05):** the `SELECT count(*) ... <> companyId` join per FK pair (sketch in section 9, item 3), orphan checks for `checklist_responses."submittedById"`, `pm_thresholds."companyId"`, `external_wo_mappings."nerythWOId"`.

**Connections, settings, grants** (run against the live database read-only by the owner when allowed)
```sql
SELECT usename, application_name, state, count(*) FROM pg_stat_activity GROUP BY 1,2,3 ORDER BY 4 DESC;
SHOW max_connections; SHOW shared_buffers; SHOW timezone; SHOW statement_timeout;
SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants
 WHERE table_name IN ('activity_logs','admin_audit_logs','work_order_audit') AND grantee='neryth_app';   -- confirms DB-02
```

**Duplicate PM guard (DB-12):** `SELECT "partId", count(*) FROM work_orders WHERE status IN ('DRAFT','OPEN','IN_PROGRESS','ON_HOLD') AND "deletedAt" IS NULL AND type='PLANNED' GROUP BY 1 HAVING count(*)>1;`

**Drift (DB-NEW-01):** the commands in section 8.4.

---

## 11. Related findings owned by other reports (not counted above)

Listed because they touch data integrity or the database host. Statuses are copied as written in the owning input; they are not part of the 29-row register.

| ID | Where defined | Relevance | Status as written |
|---|---|---|---|
| TEN-01 | `fix-tenant-rbac.md`, commit `04da1da5` | `facilityTypeId` accepted another tenant's FK; now validated in the POST and PUT transactions | FIXED & VERIFIED (before: 201/200 and a leaked type name; after 3/3) |
| TEN-02 | `lead-decisions.md` | Composite tenant FKs for about 60 relations; same change as DB-04 | Product decision, backlog |
| TEN-03 | `fix-tenant-rbac.md`, `04da1da5` | Tenant extension coverage: `createManyAndReturn` wrote into another tenant before the fix; fail-closed guard added | FIXED & VERIFIED |
| TEN-06 | `lead-decisions.md` | No PostgreSQL RLS; 0 policies verified on the host; defence in depth | Product decision, backlog |
| TEN-07 | `fix-tenant-rbac.md`, `04da1da5` | Client-supplied work-order id: validated as UUID; collision returns a uniform 409 instead of a 500 existence oracle | FIXED & VERIFIED |
| TEN-10 | `fix-tenant-rbac.md` | `findUnique` through the base client cannot leak; inside an interactive transaction it cannot see that transaction's uncommitted rows (`it.fails` test) | No change for isolation; residual documented |
| LIVE-01 | `live-infra.md` | Off-site backups stale about 6 days | IDENTIFIED — durable fix REQUIRES APPROVAL |
| LIVE-07 | `live-infra.md` | Single points of failure in the control plane; provider backups weekly | RECOMMENDATION ONLY |
| LIVE-11 | `live-infra.md` | Three systemd units permanently failed (WAL archive, PITR base, monitor) | IDENTIFIED — fix in `install-production-schedules.sh` REQUIRES APPROVAL |
| LIVE-14 | `live-infra.md` | `shared_buffers` default, `statement_timeout=0` (section 8.7) | RECOMMENDATION ONLY |
| LIVE-16 | `live-infra.md` | Container hardening; no memory limit on `db` | REQUIRES APPROVAL |
| DRILL-01 | `restore-drill.md` | Off-site gaps (about a month, then Nov 9 to 13) | IDENTIFIED — durable fix REQUIRES APPROVAL |
| DRILL-02 | `restore-drill.md` | Owner-Mac validation step fails after a successful pull | IDENTIFIED |
| DRILL-03 | `restore-drill.md` | Object storage outside the backup set | BLOCKED — ACCESS REQUIRED |
| DRILL-04 | `restore-drill.md` | Recovery key without passphrase | RECOMMENDATION ONLY |
| DRILL-05 | `restore-drill.md` | `restore-offsite.sh` supports only the B2 path | IDENTIFIED |
| CI-NEW-01 | `lead-decisions.md` | CI enables 2 of 22 pre-existing `*.postgres.test.ts` suites; the audit added a step for 4 new ones (`6d3c15ea`) | IDENTIFIED — NOT FIXED |

---

## 12. Reconciliation notes (contradictions between inputs and how they were resolved)

1. **DB-09 status.** `database.md`: `REQUIRES APPROVAL`; `fix-functional-db.md`: `FIXED & VERIFIED`. Registered `IMPLEMENTED — AWAITING VERIFICATION`: the migration exists and was rehearsed, but no regression test failed before, no plan exists, and nothing is deployed.
2. **DB-11, DB-03, DB-08.** The fix report's summary labels DB-11 and quick wins #7 (DB-08) and #8 (DB-03) `FIXED & VERIFIED`. The detail text records no failed-before result for them (the DB-11 batching assertions, the inverted DB-03 test, the DB-08 retry tests) and states that parts remain undone. Registered `IMPLEMENTED — AWAITING VERIFICATION` with †.
3. **DB-01.** The fix report says `FIXED & VERIFIED` for the paths in its files and lists the soft-delete route and mobile writers as uncovered; `lead-decisions.md` confirms the split. Registered per the lead (†).
4. **DB-04 and TEN-02.** `database.md` marks DB-04 `REQUIRES APPROVAL`; `lead-decisions.md` lists TEN-02 (the same composite-FK change) as a product decision. Registered `IDENTIFIED — NOT FIXED` (product decision); the schema change itself still needs approval.
5. **DB-17 design versus host.** `database.md` describes hourly WAL shipping to B2 and weekly off-site base backups; `live-infra.md` verifies that provider shipping is disabled by policy and the related units fail. The verified state wins; section 8.8 shows both.
6. **DB-16 and LIVE-14.** `database.md` could not state `max_connections`, `shared_buffers` or `statement_timeout`; `live-infra.md` verified 100, 128MB and 0. Verified values are used.
7. **DB-21 class.** Heading "Potential", body "Optional"; registered Potential.
8. **Migration count.** `database.md` says 75 migrations; `fix-functional-db.md` says 76 (it adds the index migration). Both are correct at their own point in time.
9. **Test numbers.** `baseline.md` records a sandboxed backend run (6585 passed, 158 failed, all environmental); `lead-decisions.md` records the lead-run clean-worktree and audit-branch runs. The lead's numbers are used (section 8.2).
10. **DB-NEW-01 and the RLS migration name.** The history lists `20260211100000_add_rls_policies` while the host reports 0 policies. Recorded as an open comparison, not as a finding.
11. **`migrate status` after deploy.** The fix report observed "up to date" after the new migration was applied and did not investigate; this is carried as an open question in section 8.4, not as a result.
