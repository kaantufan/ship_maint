# Neryth database-layer audit (integrity, tenant ownership, performance)

Branch `audit/full-system-audit-20261114` @ 53d6ee9f. Read-only, static review. No database was reachable (Docker daemon down), so there are **no query plans**. Every index / performance finding below is labelled `Evidence: static (no query plan)`; the EXPLAIN to run later is given in section 5.

Scope reviewed: `backend/prisma/schema.prisma` (4,075 lines, read in full except the admin-auth models at lines 60-180), 75 migrations, `docker-compose.prod.yml`, `scripts/deploy.sh`, backup/PITR scripts, and the services/routes/workers cited per finding. Prior audits in `docs/audits/` were skimmed; closed items are not re-reported (see 2.0).

Severity scale: High / Medium / Low / Info. Class: Confirmed (code or schema shows it) / Potential (needs data or a plan to confirm impact) / Architectural risk / Optional.

---

## 1. Schema overview

| Item | Value |
|---|---|
| Models / enums | 110 / 69 |
| Migrations | 75 (`20260710120000_v76_baseline` squash + 74 later; 11,005 SQL lines, baseline is 2,312) |
| Models with `companyId` | 93 |
| Models without `companyId` | 17: platform/global (AdminUser, AdminWebAuthnCredential, AdminRecoveryCode, AdminSession, AdminTrustedDevice, WorkspaceLoginChallenge, AdminAuditLog, GodAuditLog, PlatformProviderState/Incident/Signal, SystemKbDocument/Chunk, SelfServiceVerificationCommand, DocumentMalwareReconciliationState) + Company itself + **ComplianceSection** (the only tenant-data model with no tenant column; ownership derives ComplianceSection -> ComplianceFramework.companyId, and `complianceService.ts:208,466,545` filters `framework: { companyId }` by hand) |
| Relation FKs by `onDelete` | Cascade 127, Restrict 119, SetNull 28, default 8. Company->child FKs: 63 Cascade, 22 Restrict (the Restrict ones are the newer inventory/procurement/mobile ledger tables) |
| Hubs (models holding an FK to it) | Company 85, User 42, Facility 34, Part 12, WorkOrder 12, InventoryItem 8, MobileDevice 7 |
| Tenancy enforcement | App-level only: `config/tenantPrisma.ts` Prisma extension. No RLS policies exist (`app_tenant_role` is created in `deploy.sh:1106` but no policy or `ENABLE ROW LEVEL SECURITY` appears in any migration). DB-level tenant integrity is enforced only where composite `(id, companyId)` FKs exist (see DB-04) |
| Extension coverage gap (cross-ref for the security slice) | Models with `companyId` not in `TENANT_SCOPED_MODELS`: LoginAttempt (documented), Subscription, SubscriptionEvent, SubscriptionUsageSnapshot, SelfServiceEnrollment, InventoryBalanceCheckpoint, UsageThreshold, UsageAlert. `GodAuditLog` is in the set but has no `companyId` column (the extension would inject a field that does not exist) |
| Raw SQL | 73 non-test files contain `$queryRaw/$executeRaw` (7 files use the `Unsafe` variants). The V7.2 audit (`docs/audits/raw-sql-scope-20260524.md`) certified 5 files. Re-certification belongs to the security slice but is flagged here as a coverage regression |

### Money / type / enum notes (details in DB-15, DB-27, DB-28)
- `Float` money: WorkOrder cost fields, TimeEntry, PurchaseOrder.totalAmount, PurchaseOrderItem legacy mirrors, AiUsageQuota.monthlyCostLimitUsd. Inventory quantities and PO line authority are already `Decimal`.
- All DateTime columns are `timestamp(3)` without time zone (149 in the baseline; no `timestamptz`).
- Free-string status-like columns that drive logic: `Company.status/plan`, `ComplianceCheck.status/priority`, `Certificate.category`, `AnomalyLog.severity`, `NotificationPreference.channel/type`.

---

## 2. Findings

### 2.0 Prior-work reconciliation (not re-reported unless open)
Verified closed in `schema.prisma`: TimeEntry (company/workOrder/user relations), WorkOrderSLA (composite FK), ChecklistResponse.workOrderId, RagConversation.companyId, ExternalIntegration.companyId, PurchaseOrder.companyId, NotificationPreference, WorkOrderAudit relations, DocumentTemplate cascade, ComplianceSection.parentId cascade, WorkOrder.approvedBy, name-snapshot columns.
**Still open from `v72-fk-additional-findings.md` -> DB-05.** The inventory/procurement/mobile families have since gained composite tenant FKs, but the core hierarchy did not (DB-04).

---

### DB-01  HIGH  Confirmed  Work-order history is not recorded; `WorkOrderAudit` is a dead table
- Evidence: model `schema.prisma:2362-2385` (action/oldValue/newValue/reason/changedBy). `grep -rn "workOrderAudit" backend/src` finds only `config/tenantPrisma.ts:60` (scope list) and an unrelated audit script; there is **no `workOrderAudit.create` anywhere**. `changeWorkOrderStatus` (`workOrderService.ts:662-720`) and `completeWorkOrder` (`:740-860`) change status inside a transaction but write no history row. The only trace is the generic `auditMiddleware` (`middleware/audit.ts:48-98`): written after the response via `setImmediate`, errors swallowed (`:35-37`, `:97`), `eventCode: GENERIC_MUTATION`, stores route + method + status code, **no old/new status**. `routes/workOrders.ts` sets no activity context.
- Tamper-evidence: none. `activity_logs` is mutable by the app role (DB-02); only rows with `metadata.cutoverKey LIKE 'cp2-inventory-scope-v1:%'` are protected (`20260714122000_inventory_scope_backfill/migration.sql:1056-1070`). No hash chain or signature on WO/maintenance records. Compare: procurement (`procurementCommandService.ts:172`) and shift handover (`shiftHandoverService.ts:773,858`) do write transactional audit rows, so WO is the outlier.
- Impact: for a CMMS used under class/ISM-style record keeping, "who moved WO X from IN_PROGRESS to COMPLETED, when, from what" cannot be proven from the DB; best-effort logging can silently miss events.
- Root cause: V6 model was added, writer never wired.
- SMALLEST fix (code-only, no migration): inside the existing `$transaction` blocks in `workOrderService.ts` (status change, complete, assign, approve, cost update) add `tx.workOrderAudit.create({ data: { workOrderId, action, oldValue, newValue, changedById, changedByNameSnapshot, companyId } })`. Table, FKs and indexes already exist. Optional follow-up (REQUIRES APPROVAL + isolated-DB test): DB-02 append-only enforcement.

### DB-02  MEDIUM  Confirmed  Runtime DB role has write access to every audit and ledger table
- Evidence: `scripts/deploy.sh:1114` grants SELECT, INSERT, UPDATE and the row-removal privilege on ALL TABLES IN SCHEMA public to the app role, re-applied on **every deploy** (comment near `deploy.sh:2880`). Immutability triggers exist only for `mobile_*` tables (e.g. `20260805040000_mobile_durable_sync_remediation/migration.sql:231-241`, `20260827020000`, `20260827030000`), `inventory_balance_checkpoints` (`20260714124100`) and the cutover subset of `activity_logs`. Not protected: `admin_audit_logs`, `god_audit_logs`, `activity_logs`, `work_order_audit`, `procurement_audits`, `shift_handover_audits`, `subscription_events`, `stock_movements`, `email_delivery_events`.
- Code reality: no application path updates or removes rows of `adminAuditLog`, `godAuditLog`, `activityLog`, `procurementAudit`, `shiftHandoverAudit`, `subscriptionEvent` (grep clean). The only mutators are `inventoryService.ts:857` (`stockMovement.updateMany` for legacy facility assignment) and `demoSeedService.ts:645` (trial-only demo clear).
- Impact: any SQL-injection or app-compromise primitive can rewrite audit history; nothing technically prevents it.
- SMALLEST fix: **schema/privilege change - REQUIRES APPROVAL + isolated-DB test.** Sketch (owner role; must run AFTER the blanket grant in `deploy.sh`, otherwise the next deploy re-grants it): withdraw the UPDATE and row-removal privileges from the app role on `admin_audit_logs, god_audit_logs, activity_logs, work_order_audit, procurement_audits, shift_handover_audits, subscription_events, email_delivery_events`. For `stock_movements`, replace the UPDATE grant with a BEFORE UPDATE trigger that only allows `facilityId` NULL -> value.
  Locking: catalog-only, no table lock of note. Backfill: none. Rollback: re-grant the privileges. Test: isolated DB, run the suite and the demo-clear path (it clears `stock_movements`; keep that table out of the change or exempt trial clear). Needs the grant block in `deploy.sh:1114-1127` edited (ops file: flag for approval).

### DB-03  MEDIUM  Confirmed  Maintenance records can be hard-removed (including APPROVED ones)
- Evidence: `maintenanceService.ts:640-672` calls `tx.maintenanceRecord.delete`; allowed to the performer, or any tenant admin even when `status === APPROVED`. `WorkOrder.maintenanceRecordId` is `onDelete: SetNull` (`schema.prisma:1201`), so a COMPLETED work order silently loses its record; `Photo` and `Document` cascade (`schema.prisma:1833,1896`). `StockMovement.maintenanceRecordId` is Restrict (`:1596`), so removing a record with stock history fails with an FK error rather than a clean 409.
- Impact: maintenance history is the product's evidentiary core; removing an approved record leaves the WO "completed" with no record and no trace beyond the generic log.
- SMALLEST fix (code-only): in the same transaction refuse removal when `status === APPROVED` or when a WorkOrder links to it (409); map the stock-movement FK case to 409. Longer term (schema): soft-delete column - REQUIRES APPROVAL.

### DB-04  MEDIUM  Architectural risk  Core child tables can disagree with the parent's `companyId` (no composite FK)
- Evidence: single-column FKs with no tenant binding although `@@unique([id, companyId])` already exists on User, Facility, System, Part, MaintenanceRecord, WorkOrder:
  - **FacilityAssignment** `schema.prisma:897-898` (user and facility FKs independent of `companyId`) - highest risk, it grants access.
  - **WorkOrder** `:1176-1205` (facility, system, part, assignedTo, createdBy, completedBy, approvedBy, maintenanceRecord).
  - **MaintenanceRecord** `:1382-1394` (part, performedBy, approvedBy, maintenanceType).
  - **Document** `:1833-1852` (facility, system, part, maintenanceRecord, workOrder, uploadedBy).
  - then WorkOrderChecklist/Comment/Audit, TimeEntry, RunningHoursLog, Photo, Certificate, Survey, ComplianceCheck, Notification, PartAssignment, DeviceSession, SensorReading and siblings.
  Already composite-bound (good): System->Facility, Part->System, all inventory/procurement/shift/mobile/material tables, SurveyFinding, WorkOrderSLA.
- Current mitigation: application validation (`validateWorkOrderRelations`, tenant extension). Triggers in `20260714122000` guard only inventory-movement scope.
- Impact: any path that bypasses the extension (raw SQL, scripts, future bug) can persist a cross-tenant link that the DB accepts.
- SMALLEST fix (schema, **REQUIRES APPROVAL + isolated-DB test**), per table, priority FacilityAssignment, WorkOrder, MaintenanceRecord, Document:
  ```sql
  -- 1. pre-check, must return 0 for every pair
  SELECT count(*) FROM work_orders wo JOIN facilities f ON f.id = wo."facilityId" WHERE f."companyId" <> wo."companyId";
  --    repeat for systemId/partId/assignedToId/createdById/completedById/approvedById and facility_assignments user/facility
  -- 2. add without a long lock
  ALTER TABLE work_orders ADD CONSTRAINT work_orders_facility_company_fkey
    FOREIGN KEY ("facilityId","companyId") REFERENCES facilities (id,"companyId")
    ON UPDATE NO ACTION NOT VALID;          -- default NO ACTION on removal, same as the inventory FKs
  -- 3. validate (does not block writes)
  ALTER TABLE work_orders VALIDATE CONSTRAINT work_orders_facility_company_fkey;
  ```
  Use Restrict/NoAction (the existing pattern, e.g. `schema.prisma:1460`), not SetNull: a composite-FK SET NULL would also null the NOT NULL `companyId` (the PostgreSQL 15+ column-list form is not expressible in Prisma). Facilities and users are soft-deleted, so Restrict is consistent. Locking: `ADD ... NOT VALID` takes a brief SHARE ROW EXCLUSIVE on both tables. Backfill: only if the pre-check finds mismatches. Rollback: drop the constraint by name. Test: restore a recent dump into an isolated DB, run the pre-checks, then the full suite. `schema.prisma` needs the matching `@relation(fields: [facilityId, companyId], references: [id, companyId], map: ...)`.

### DB-05  MEDIUM  Confirmed  Unfinished V7.2 relation items (scalar ids with no FK)
Open from `docs/audits/v72-fk-additional-findings.md`:
| Model.field (`schema.prisma`) | Gap |
|---|---|
| ChecklistResponse.companyId, .submittedById (`:2263-2264`) | no Company/User relation; user id has no name snapshot |
| PMThreshold.companyId, .facilityId (`:2350-2351`) | no relation |
| ExternalWorkOrderMapping.nerythWOId, .companyId, .facilityId (`:2869,2878-2879`) | no WorkOrder/Company relation; mapping can outlive or never match a WO |
| AiCostLog.companyId/.userId/.facilityId (`:3948-3950`) | no relations (the V7.2 doc said Cascade/SetNull) |
| RagConversation.userId, .facilityId (`:2499,2502`) | no User relation |
| Report.generatedById (`:3445`) | no User relation |
| AnomalyLog.acknowledgedById, SensorReading.recordedById (`:3658,3605`) | no User relation |
| ShiftHandover.openWorkOrderIds `String[]` (`:1269`) | relational data in an array, no FK |
| UsageAlert/UsageThreshold userId/facilityId (`:4029-4054`) | no relation |
Intentional exceptions (no FK is correct): LoginAttempt, ErrorTrackingLog, AdminAuditLog/GodAuditLog target ids (must survive tenant removal).
Fix: schema, **REQUIRES APPROVAL**; same expand pattern as DB-04 (orphan pre-check, `NOT VALID`, `VALIDATE`). Priority: ChecklistResponse and PMThreshold `companyId` (tenant-owned operational data), then ExternalWorkOrderMapping.

### DB-06  MEDIUM  Confirmed  External webhook creates a duplicate work order on re-delivery
- Evidence: `routes/integrations.ts:413-440`: `workOrder.create` first, `externalWorkOrderMapping.create` second, **two separate statements, no transaction**. The `(integrationId, externalWOId)` unique (`schema.prisma:2881`) is only hit after the WO exists. Replay protection is a Redis key on the signature (`isWebhookReplay`, `:388`), valid only inside its freshness window; a re-send with a new timestamp/signature and the same `externalWOId` creates WO #2, then fails `P2002` on the mapping -> 500, leaving an unmapped duplicate WO. The fallback id `EXT-${Date.now()}` is not idempotent.
- SMALLEST fix (code-only): `findFirst` the mapping by `(integrationId, externalWOId)` and return the existing WO; create WO + mapping in one `db.$transaction`; map `P2002` to the existing WO.

### DB-07  MEDIUM  Confirmed  Chat history lost-update and over-fetch
- Evidence: `services/ai/chatService.ts:824-858` reads `existing.messages` JSON, pushes two messages, writes the whole array back (read-modify-write, no version or lock). Two concurrent turns on one conversation overwrite each other. The list endpoint (`:1577-1590`) loads full `messages` JSON for up to `limit` conversations only to count them. The column is unbounded JSON (`schema.prisma:2494`).
- SMALLEST fix (code-only): append atomically with `UPDATE rag_conversations SET messages = messages || $1::jsonb WHERE id=$2 AND "companyId"=$3 AND "userId"=$4` (or a child table later); list with `select: { id, chatbotType, updatedAt }` and `jsonb_array_length`.

### DB-08  LOW  Confirmed  Random 6-hex WO/PO numbers; the documented retry does not exist
- Evidence: `workOrderService.ts:378-388`, `purchaseOrderService.ts:318-321`, `procurementWorkflowService.ts:800`: `WO-{year}-{3 random bytes}` = 16,777,216 values per tenant-year. The comment says "Caller catches P2002 retry", but `createWorkOrder` (`workOrderService.ts:398`), `routes/integrations.ts:413`, `utils/workOrderScheduler.ts:96` (swallows and moves on) and PO create do not retry. Mobile create has its own P2002 branch (`mobileFieldOperationsService.ts:643`); only `pmTriggerService.ts:286-295,497-520` retries.
- Math (birthday bound, not a measurement): P(at least one collision in a tenant-year) ~ n^2 / (2 x 16.7M): about 3% at 1,000 WOs/year, about 50% at ~4,800 WOs/year. The unique `(workOrderNumber, companyId)` (`schema.prisma:1220`) prevents corruption; the effect is a user-facing 500/409 and a skipped scheduled WO.
- No race: there is no `max+1` numbering anywhere (verified), so no sequence race.
- SMALLEST fix (code-only): 3-attempt loop reusing `isWorkOrderNumberCollision` (`pmTriggerService.ts:286`), or lengthen to 4 bytes.

### DB-09  HIGH  Confirmed (index absent) / impact Potential  Work-order child tables have no index on `workOrderId`
**Evidence: static (no query plan).** PostgreSQL does not index FK columns; a search of all migrations confirms no index exists on these:
| Table.column | Query that needs it | Why existing indexes do not serve it |
|---|---|---|
| `work_order_checklists."workOrderId"` | Every WO list page: `routes/workOrders.ts:205` `checklist: {orderBy sortOrder}` -> `WHERE "workOrderId" IN (...) ORDER BY "sortOrder"`; also `WO_INCLUDE` (`workOrderService.ts:360`, used by create/status/complete/update), mobile projection (`mobileSyncService.ts:904-921`), completion (`workOrderService.ts:748`) | table has only `(companyId)` (`schema.prisma:1341`); a `workOrderId` filter becomes a scan of the whole table across all tenants |
| `documents."workOrderId"` | `workOrderService.ts:564` (`document.findMany where workOrderId`), WO list `_count.documents` (`routes/workOrders.ts:206`) | documents indexes: `(companyId)`, `(companyId, facilityId, ragStatus)`, `(companyId, scanFacilityId, malwareScanStatus)`, unique `(companyId, supersedesDocumentId)` |
| `stock_movements("companyId","workOrderId")` | `workOrderMaterialService.ts:678` (`stockMovement.findMany where workOrderId ORDER BY createdAt`), WO list `_count.stockMovements` | indexes lead with `companyId` then `createdAt/inventoryItemId/facilityId/...`, none with `workOrderId` |
The same columns are also scanned by the FK integrity check whenever a WorkOrder row is removed (demo clear, `demoSeedService.ts:649`).
- Impact: the work-order list is the hottest endpoint; the checklist include runs on each page. Cost grows with total checklist rows in the database, not with the tenant.
- SMALLEST fix: **schema change - REQUIRES APPROVAL + isolated-DB test.**
  ```sql
  SET lock_timeout = '3s';
  CREATE INDEX IF NOT EXISTS "work_order_checklists_workOrderId_sortOrder_idx" ON "work_order_checklists" ("workOrderId","sortOrder");
  CREATE INDEX IF NOT EXISTS "documents_companyId_workOrderId_idx" ON "documents" ("companyId","workOrderId");
  CREATE INDEX IF NOT EXISTS "stock_movements_companyId_workOrderId_createdAt_idx" ON "stock_movements" ("companyId","workOrderId","createdAt");
  ```
  Locking: plain `CREATE INDEX` takes SHARE (blocks writes to that table during the build). `CONCURRENTLY` cannot run inside `prisma migrate deploy` (the repo says so in `20260714122500_inventory_active_sku_unique/migration.sql:2`). The non-quiescence deploy path runs `migrate deploy` while the old app still serves traffic (`deploy.sh:2868-2878`), so: build `CONCURRENTLY` out-of-band as the owner role first; keep the migration `IF NOT EXISTS` so it becomes a no-op. Backfill: none. Rollback: drop the three indexes by name. Add matching `@@index` lines to `schema.prisma` so `migrate diff` stays clean (non-partial on purpose). Test: isolated DB loaded from a restore, `EXPLAIN (ANALYZE, BUFFERS)` E1-E4 before/after, check insert latency on `stock_movements`.

### DB-10  MEDIUM  Potential  WO list `_count` aggregates scan whole child tables
**Evidence: static (no query plan).** `routes/workOrders.ts:206` selects `_count: { documents, stockMovements }` in the `findMany` page. Prisma implements a to-many `_count` as a `LEFT JOIN` onto `(SELECT "workOrderId", COUNT(*) FROM <child> GROUP BY "workOrderId")` over the **entire child table** (not filtered by the page's ids and not by `companyId`; the tenant extension scopes only the top-level model). This is known Prisma behaviour; confirm with E3 (capture the generated SQL with query logging on an isolated DB). An index (DB-09) cannot push the page's ids into that aggregate.
- SMALLEST fix (code-only): drop `_count` from the list; fetch counts for the page's ids with `documents.groupBy({ by:['workOrderId'], where:{ workOrderId:{ in: ids }}, _count })` (uses the DB-09 index) or return counts lazily on the detail view.

### DB-11  HIGH  Confirmed  Cron scanners load every tenant's parts into the API process
- Evidence: `utils/workOrderScheduler.ts:16-45`, `utils/notifications.ts:112-150` and `:245-280` (running-hours variant): `prisma.part.findMany` over all companies with `include: system -> facility -> company (full row incl. features/terminology JSON) -> assignments -> user`, **no `take`, no cursor, no batching**; the company row is materialised once per part. Run (a) 30 s after every backend start (`index.ts:714-729`), (b) by pg-boss every 6 h / daily (`jobQueue.ts:231-239`), and pg-boss is initialised **in the API process** (`index.ts:687`), so the scan competes with request handling and counts against the backend's 2 GB limit (`docker-compose.prod.yml:256`). Per-part work is sequential (`await createNotification` and `await workOrder.create` inside the loop, `workOrderScheduler.ts:75-160`). Dedup does one query per company in an awaited loop (`notifications.ts:162-177`) and filters `notifications` by `metadata #> '{dailyKey}'` with no `createdAt` bound (`notifications.ts:22-29`), against a table that is never pruned (DB-13), so cost rises monotonically.
- Impact: memory spike and long event-loop/DB occupancy at every deploy and on schedule; scales with total parts x tenants.
- SMALLEST fix (code-only): iterate company by company with keyset pagination (`take: 500`, `cursor`), `select` only the needed columns instead of `include company`, add `createdAt: { gte: startOfDay }` to the dedup query so `notifications_createdAt_idx` can serve it, and move the scans to the worker container. Remove the 30 s startup run or gate it behind a lock.

### DB-12  MEDIUM  Confirmed  Scheduler ignores soft-delete and ON_HOLD
- Evidence (all raw `prisma`, so the tenant extension does not apply): `workOrderScheduler.ts:~53` `workOrders: { where: { status: { in: ['DRAFT','OPEN','IN_PROGRESS'] } } }` has no `deletedAt: null` and no `ON_HOLD`. The overdue query at `workOrderScheduler.ts:165-175` has no `deletedAt: null`.
  1. A soft-deleted DRAFT/OPEN planned WO (WO removal route `routes/workOrders.ts:760-775`) still counts as "active", so planned maintenance for that part is **never regenerated**.
  2. An `ON_HOLD` WO is not counted, so a duplicate planned WO is generated.
  3. Soft-deleted overdue WOs keep notifying their assignee daily.
  No unique/partial index guards "one open PM WO per part", and the startup run can overlap the pg-boss run, so the check-then-create is racy (Potential duplicate).
- SMALLEST fix (code-only): add `deletedAt: null` to both queries, add `'ON_HOLD'` to the status list; optionally take an advisory lock around the generate run.

### DB-13  MEDIUM  Confirmed  Unbounded-growth tables with no retention job
Only these are pruned: `login_attempts` (`index.ts:738`, 48 h), `error_tracking_logs` (pg-boss job, `jobQueue.ts`), `refresh_tokens` (`authService.ts:1272`), expired `mobile_sync_snapshots` (`mobileSyncWorker.ts:111`), `storage_deletion_outbox` (after acknowledgement). pg-boss archives its own tables. **No pruning** for:
| Table | Growth driver | Note |
|---|---|---|
| `mobile_change_events` | 1-3 rows per WO/checklist change (FACILITY/ASSIGNEE/REQUESTER audiences, JSON payload) | **a trigger raises on any update or row removal** (`20260805040000_mobile_durable_sync_remediation/migration.sql:231-241`): retention is impossible without a migration; it also blocks cascades |
| `mobile_sync_operations`, `_batches`, recovery/review receipts | per mobile op, JSON payload | immutable (UPDATE restricted, FKs Restrict) |
| `usage_metering_buckets` | one row per (tenant, minute, route, method, user/facility attribution), each carrying a JSON `latencyReservoir` (`usageMeteringService.ts:60-200`, flushed every 60 s) | no row-removal code exists; a retention query on `bucketStart < X` needs an index on `bucketStart` alone |
| `activity_logs` | one row per successful mutation (`audit.ts`) plus mobile events | long-lived by design, but no archival path |
| `notifications` | daily MAINTENANCE_DUE/OVERDUE per part per assignee+admin (DB-11) | only removed by users (`routes/notifications.ts:199`) or demo clear |
| `notification_outbox`, `email_delivery_events` | per email/event | SENT rows kept forever |
| `ai_cost_logs`, `sensor_readings`, `anomaly_logs`, `prediction_logs`, `subscription_usage_snapshots` (1/day/tenant) | append-only | |
| Soft-deleted `users` | PII retained (see DB-14) | |
Impact: storage and index growth, slower scans (notification dedup, list counts), longer backup/restore. Docs promise automatic expiry (`docs/plans/NERYTH_SYSTEM_KB_TR.md:1123`); not implemented for these tables.
- SMALLEST fix (code-only for most): add pg-boss retention jobs next to `ERROR_TRACKING_RETENTION` (`jobQueue.ts`) for read notifications (>90 d), SENT outbox rows, `usage_metering_buckets` and `email_delivery_events`, in batches (`id IN (SELECT ... LIMIT 5000)`). Schema (**REQUIRES APPROVAL**): relax the mobile immutability trigger so rows older than N days can be removed when a retention setting is on; add a `usage_metering_buckets(bucketStart)` index if retention runs globally.

### DB-14  MEDIUM  Architectural risk  No tenant offboarding or erasure path; Company removal semantics are mixed
- Evidence: there is no `company.delete` and no tenant-removal route in `routes/admin.ts`/`godDashboard.ts` (tenants are only suspended). Company FKs are 63 Cascade / 22 Restrict; Cascade reaches `activity_logs`, `work_order_audit`, `maintenance_records` (via facility->system->part), documents, notifications; Restrict plus the immutable `mobile_*` triggers block everything newer. A manual removal of a `companies` row would either destroy legacy history (Cascade) or fail midway (Restrict), never cleanly.
- Users: `routes/personnel.ts:775-831` only sets `isActive=false, deletedAt`; email, name, phone and password hash stay forever; `*NameSnapshot` columns spread the name into history. Mobile has a pseudonymisation path (`mobileDeletionService.ts`), web users do not. Marketing text claims KVKK/GDPR erasure (`docs/plans/NERYTH_SYSTEM_KB_TR.md:1123-1126`).
- Related: the demo-clear route (`routes/demo.ts:96-153`) is guarded to `Company.status==='trial'` (good), but `clearDemoData` (`demoSeedService.ts:645-663`) does not clear WorkOrderMaterialLine, MaterialRequest, PurchaseOrder, InventoryBalanceCheckpoint, DocumentEmbedding, mobile rows, etc., all Restrict FKs, so the transaction would roll back with a 500 for any trial tenant that used those features (Potential). `scripts/cleanup-demo-tenant.sql` references a non-existent column `maintenance_records.operation` (stale).
- SMALLEST fix: policy decision first. Code-only: a documented offboarding runbook/script that removes rows in dependency order and handles the triggers explicitly; pseudonymise soft-deleted users after N days. Schema work **REQUIRES APPROVAL**.

### DB-15  MEDIUM  Confirmed  Money stored as `Float`
- Evidence: `schema.prisma:1167-1170` (WorkOrder laborCost/otherCost/partsSubtotal/totalCost), `:3710-3711` (TimeEntry), `:3732` (PurchaseOrder.totalAmount), `:3780-3781` (PO item legacy mirrors), `:3975`. `reportEngine.ts` sums them with `SUM(...)::float`. PO lines and inventory already moved to `Decimal` (`20260714150000_purchase_order_decimal_authority`), so the header total can disagree with the Decimal line totals by rounding.
- SMALLEST fix: **schema change - REQUIRES APPROVAL + isolated-DB test.** `ALTER TABLE work_orders ALTER COLUMN "laborCost" TYPE numeric(19,4) USING "laborCost"::numeric(19,4)` takes ACCESS EXCLUSIVE and rewrites the table; do it as expand/contract instead: add `*Decimal` columns, dual-write, backfill in batches, switch readers. Prisma `Decimal` changes every consumer's type. Rollback: keep the Float columns until the switch is verified.

### DB-16  MEDIUM  Architectural risk  Production Postgres is untuned and unbounded; the pool is implicit
- Evidence: `docker-compose.prod.yml:21-30` sets only `archive_mode`, `archive_command`, `archive_timeout`. No `max_connections`, `shared_buffers`, `work_mem`, `statement_timeout`, `lock_timeout`, `idle_in_transaction_session_timeout`, `log_min_duration_statement`, or `shared_preload_libraries=pg_stat_statements` (search over compose/scripts/prisma is empty). No memory limit on `db` (limits exist for clamav, backend, worker: lines 96, 256, 376). `DATABASE_URL` carries no `connection_limit`/`pool_timeout` (`config/database.ts:5-9` is a comment only). One `PrismaClient` per process (`config/database.ts:13`), so Prisma's default pool of `num_physical_cpus*2+1` applies to the backend and to the worker, plus pg-boss's own pool (`new PgBoss({ connectionString })`, `jobQueue.ts:62`, default 10) in the API process, plus one-off migration/backup/monitor sessions. Statement timeouts exist only as `SET LOCAL` inside three outbox services (`storageDeletionOutboxService.ts:70-74`, `notificationOutboxService.ts:618`, `securityEventOutboxService.ts:508`).
- Impact: one slow query (e.g. the DB-11 scan, an unindexed report) has no server-side bound; `pg_stat_statements` is not available, so section 5 needs a restart to enable it. Host CPU count unknown, so total connections vs the default `max_connections=100` cannot be computed here.
- Redis: `--maxmemory 512mb --maxmemory-policy noeviction` (`docker-compose.prod.yml:57-58`) is shared by BullMQ, rate limits, usage-metering buffers (`usageMeteringService.ts`) and the revocation authority; at the cap writes fail rather than evict.
- SMALLEST fix: ops config, **REQUIRES APPROVAL** (compose is "do not touch" in `CLAUDE.md`): add `-c shared_preload_libraries=pg_stat_statements`, `log_min_duration_statement=500`, and role-level `ALTER ROLE neryth_app SET statement_timeout='30s'` and `idle_in_transaction_session_timeout='60s'` (role-level is safer than cluster-wide because migrations/backups need long statements); set `connection_limit` explicitly in `DATABASE_URL`; add a memory limit on `db`.

### DB-17  MEDIUM  Confirmed  Backup/recovery: RPO claim not met by design, restore tooling partly stale
Summary of what the repo implements (config review only):
| Layer | Design | Source |
|---|---|---|
| Logical dump | `pg_dump --format=custom` + uploads tar, GPG-encrypted, signed manifest, uploaded to B2 (or owner-Mac pull); nightly 00:30 UTC; 28 scheduled + 3 pre-deploy sets retained locally | `backup.sh:306,315`, `install-production-schedules.sh:223`, defaults `backup.sh:48-52` |
| WAL | `archive_mode=on`, `archive_command=cp` to a **local Docker volume**, `archive_timeout=3600s`; hourly (minute 05) shipper forces `pg_switch_wal()`, encrypts, signs, uploads `--immutable` to B2 | `docker-compose.prod.yml:28-30`, `wal-archive.sh:216`, `install-production-schedules.sh:221` |
| Base backups | weekly physical base (Sat 22:30 UTC) off-site; daily bounded local base, exactly 2 retained | `install-production-schedules.sh:225-227`, `pitr-local-rotate.sh:17` |
| Drill | `pitr-drill.sh` restores base + WAL into a disposable PG16 and fails if it exceeds `PITR_RTO_MAX_SECONDS` (default 14,400 s = 4 h); **not on a timer** | `pitr-drill.sh:112,367`; timer list `install-production-schedules.sh:148` |
| Monitoring | WAL marker alert threshold 3,900 s | `wal-archive.sh:56`, `monitor.sh:43` |

**RPO as designed:** off-host PITR RPO is up to 1 h (hourly forced switch + upload) plus shipping time; the alert fires at 65 min. Anything after the last shipped segment exists only on the DB host's volume. The docs state "RPO < 1 hour, RTO < 4 hours" (`docs/plans/NERYTH_SYSTEM_KB_TR.md:1121`, `scripts/server-switch-docs.test.cjs:17`): "< 1 h" is not strictly met (worst case ~1 h + upload + a failed run), and logical-only recovery is RPO ~24 h. **RTO as designed:** the drill gate is 4 h; no measured value exists in the repo.

Gaps:
1. `restore.sh` is the legacy path: expects a plaintext `.dump` (backups are now `.gpg`), runs `pg_restore --clean --if-exists` into the **live** DB, does not stop writers, and runs as the owner role (`restore.sh:42-45`). `restore-offsite.sh` is the real path; make `restore.sh` fail closed or retire it.
2. Logical dumps do not contain roles/grants (`neryth_app`, `app_tenant_role`); `deploy.sh` `provision_app_database_roles` recreates them, but a bare restore will not.
3. Dump validation is `pg_restore --list` only (a parse test, `backup.sh:315`); real restore proof is the PITR drill, which is manual.
4. Local WAL spool and base backups share the DB host's failure domain until uploaded.
- SMALLEST fix: schedule `pitr-drill.sh` monthly (`install-production-schedules.sh`), shorten the shipper cadence to 15 min or lower `archive_timeout` if "< 1 h" is a promise, guard or retire `restore.sh`. All are ops-file changes, **REQUIRES APPROVAL**.

### DB-18  LOW  Architectural risk  No ANN index on `document_embeddings`; exact scan per facility
- Evidence: a search of the migrations finds `USING hnsw` only for `system_kb_chunks` (`20260812130000_system_kb/migration.sql:45-46`). `document_embeddings` has btree `(companyId, facilityId)`, `(companyId, sourceKey)` and unique keys only. Queries: `utils/vectorSearch.ts:138-166` and `services/ai/ragPipeline.ts:992-1000` filter `"companyId" = $ AND "facilityId" = $` then `ORDER BY embedding <=> $::vector LIMIT n`, an exact distance sort over every chunk of that facility. `vectorSearch.ts:138` also puts `embedding <=> $ <= threshold` in WHERE, which would defeat an ANN index anyway.
- Dimension consistency: OK. Column `vector(1536)` (`schema.prisma:2436,2482`), boot-time guard `aiConfig.ts:166-175`, default model `text-embedding-3-small`. (The Ollama default `qwen3-embedding:8b` in compose is blocked by that guard.)
- Assessment: exact search with a selective tenant+facility predicate is correct (100% recall) and fine until one facility holds a very large chunk count. Adding HNSW now would trade recall for speed under a filter and is **not recommended without data**. Revisit when E8 shows the sort dominating; pgvector 0.8.1 (compose image) supports `hnsw.iterative_scan` for filtered queries.
- Action: none now; capture E8.

### DB-19  LOW  Confirmed  Index hygiene and schema/migration naming drift
- 23 declared indexes are a leading prefix of another index/unique (heuristic over `schema.prisma`); write-hot ones: `ActivityLog @@index([companyId])` (`:2959`, covered by `(companyId, createdAt)`), `StockMovement (companyId)` (`:1616`), `Notification (companyId)` (`:2666`), `UsageMeteringBucket (companyId, bucketStart)` (`:4015`), `InventoryBalanceCheckpoint (companyId, inventoryItemId)` (`:1741`), `WorkOrderSLA (workOrderId)` duplicate of the `@unique` (`:2327`), `RefreshToken (token)` duplicate of the PK-unique (`:166`), `NotificationPreference (userId)` (`:2687`), `SystemKbChunk` two indexes covered by the unique (`:2486-2487`). Removing them costs nothing at read time and cuts write amplification on `activity_logs`/`stock_movements`/`notifications`. **REQUIRES APPROVAL + isolated-DB test**: drop each by name (brief ACCESS EXCLUSIVE; rollback = recreate). Verify with the unused-index query in section 5 first (FK checks use the composite).
- Hand-written migrations use shortened index names (e.g. `material_requests_company_facility_status_created_idx`, `20260714124100:235`) that differ from the names Prisma derives from `schema.prisma`. 52 declared composite index/unique names do not appear verbatim in any migration (inventory/procurement/mobile families). Not proof of missing indexes, but `prisma migrate diff`/`migrate dev` will report rename noise. Fix: add `map: "<actual name>"` to those `@@index/@@unique` (schema-file only, no SQL) and verify with `prisma migrate diff --from-migrations backend/prisma/migrations --to-schema-datamodel backend/prisma/schema.prisma --shadow-database-url <isolated>`; **REQUIRES APPROVAL**.
- Dev path `start-dev.sh:81` runs `prisma db push --accept-data-loss`, which skips every trigger, partial unique index, HNSW index and `NOT VALID` constraint in the migrations; local/dev DBs do not represent production behaviour.

### DB-20  LOW  Confirmed  Soft-delete is enforced only on some operations
- Evidence: `tenantPrisma.ts:119-238`: `deletedAt: null` is injected for `findMany/findFirst/findUnique/count/update`, **not** `aggregate`, `groupBy`, `updateMany`, nested `include`/`select` relations, `_count`, or raw SQL; the 7 soft-delete models are User, Facility, System, Part, WorkOrder, InventoryItem, Supplier. Existing `groupBy` callers pass `deletedAt: null` themselves (`analyticsService.ts:345-360`), so no current bug was found, but it is convention, not enforcement. Facility soft-delete does not cascade to systems/parts/WOs (`routes/facilities.ts:586`), so every reader must join through `facility.deletedAt` (reports do, `reportEngine.ts:95-140`). The WO removal route (`routes/workOrders.ts:766-775`) hard-removes the checklist rows (`workOrderChecklist.deleteMany`) and then soft-deletes the WO as two statements outside a transaction: a half-failure leaves a live WO without its checklist, and a "soft" delete irrecoverably loses child data.
- Unique + soft-delete: `Facility @@unique([identifier, companyId])` includes soft-deleted rows, so a removed facility's IMO/identifier cannot be reused (P2002 is surfaced, `facilities.ts:473`). `User (email, companyId)` likewise, but a restore path exists (`personnel.ts:1268-1321`). InventoryItem handles this correctly with a partial unique (`20260714122500`).
- SMALLEST fix (code-only): wrap the WO removal in one transaction and drop the checklist `deleteMany`; add `deletedAt: null` to `aggregate/groupBy` in the extension. Identifier reuse: partial unique (`WHERE "deletedAt" IS NULL`) - schema, **REQUIRES APPROVAL**.

### DB-21  LOW  Potential  Mobile sync identifiers are globally unique, not tenant-scoped
- Evidence: `MobileSyncBatch.id` is client-supplied (`mobileSyncService.ts:738-740`) and `MobileSyncOperation.opId @unique` (`schema.prisma:3162`) is global; the idempotency lookups are tenant-scoped, so a collision with another tenant's id surfaces as `P2002` -> 409 `IDEMPOTENCY_MISMATCH` (`mobileSyncService.ts:798`). Ids are UUID-validated, so exploitation needs a guessable UUID; effect would be a cross-tenant existence oracle/DoS, not data exposure. Changing it touches the composite correction FK (`schema.prisma:3198`): not worth it now. Class Optional.

### DB-22  LOW  Architectural risk  Mobile recovery sweep runs against every active tenant every 15 s
- Evidence: `workers/mobileSyncWorker.ts:186-205,241-250`: discovery is `Company.isActive OR pending batches` (not "has mobile devices"); per company it runs `reclaim` (updateMany), `poll` (snapshot cleanup, recovery and policy-preflight `findMany`s) and attachment cleanup, sequentially, up to 250 companies per sweep; started from the API process (`index.ts:688`). Baseline idle load scales with tenant count (>= 5 statements per tenant per 15 s). Correctness is fine (lease/CAS).
- SMALLEST fix (code-only): restrict discovery to companies with `mobileDevices: { some: { isActive: true } }` or with non-terminal batches.

### DB-23  LOW  Confirmed  N+1 and per-row write loops (worst first)
1. `services/ai/technicianMatching.ts:105-125` - one unbounded `workOrder.findMany` (all history, no date/`take`) per technician. Fix: one query with `assignedToId: { in: ids }` and a date bound.
2. `services/usageAnalyticsService.ts:200-220` - per enabled threshold, an unbounded `usageMeteringBucket.findMany`, run after each minute flush for every tenant. Fix: group by tenant, aggregate in SQL.
3. `services/usageMeteringService.ts:177-200` - one Redis read + one `upsert` per bucket key, sequential, every 60 s.
4. `utils/workOrderScheduler.ts:75-160` and `utils/notifications.ts:162-177` - see DB-11.
5. `services/purchaseReceiptService.ts:162-192`, `procurementReconciliationService.ts:107-110`, `workOrderMaterialService.ts:775` - per-line awaits inside transactions; bounded by PO size, acceptable.

### DB-24  LOW  Confirmed  Unbounded `findMany` on tenant-growing tables (list endpoints / snapshots)
Heuristic scan: 173 of 270 `findMany` calls have no `take`; most are bounded by nature (config tables). Those on growing data: `routes/inventory.ts:106-116` (item list) and `:164-168` (stock-movement ledger per item, `orderBy createdAt desc`, no limit; the ledger is append-only forever), `routes/dashboard.ts:290,348` (upcoming/overdue maintenance with a deep `system->facility` include), `routes/systems.ts:106`, `mobileSyncService.ts:904` (snapshot start loads all open WOs of a facility with checklists; guarded only by a per-WO checklist cap of 500, `:918`), `services/ai/failurePrediction.ts:32`, `optimalPM.ts:33`, `workers/predictionWorker.ts:54,123,229`, `timeEntryService.ts:335,516,638,675`, `reporting/reportEngine.ts:277,422` (all parts/inventory). **Evidence: static.** Fix (code-only): `take` + keyset cursor on the movement ledger and inventory list first.

### DB-25  LOW  Optional  Offset pagination
`routes/workOrders.ts:~196` (`page` up to 1,000,000, `limit` <= 100, plus a separate `count`), `routes/notifications.ts:37`, `purchaseOrderService.ts:223`, `workOrderCommentService.ts:96`, `routes/measurements.ts:77`, admin/god list endpoints (`admin.ts:156,248,1585`, `godDashboard.ts:235,582,758,989`). Limits are capped, so impact is bounded; the WO list also does `ORDER BY priority desc, dueDate asc, createdAt desc` with no supporting index (top-N sort over the tenant's matching rows). No change recommended until E2 shows cost.

### DB-26  LOW  Potential  Reports silently exclude WOs with NULL or inactive facility
`reportEngine.ts:90-140,420-470` INNER JOIN `facilities` with `f."isActive" = true AND f."deletedAt" IS NULL`. `WorkOrder.facilityId` is nullable (`schema.prisma:1178`, SetNull) and facilities can be deactivated, so historical totals change when a facility is deactivated and facility-less WOs never appear. Confirm intent; otherwise use `LEFT JOIN` for historical reports.

### DB-27  INFO  Optional  Timestamps are `timestamp(3)` without time zone
All `DateTime` columns (149 in the baseline) are zone-less; correct only because the server writes UTC. Raw-SQL inserts and trigger code use `CURRENT_TIMESTAMP`, which for zone-less columns is converted using the session `TimeZone`. `docker-compose.prod.yml` does not pin `TimeZone`/`TZ` (the stock image defaults to UTC). Pin `-c timezone=UTC` as a guard; no data change.

### DB-28  INFO  Optional  Enum-vs-string and JSON notes
`Company.status` (`active/suspended/trial`) and `Company.plan` are free strings that gate behaviour (`routes/demo.ts:90`, scheduler filters `status != 'suspended'`) while `Subscription.status` is the canonical enum, i.e. two sources of truth. JSON columns holding relational-ish data: `RagConversation.messages` (DB-07), `WebhookSubscription.events`, `MobileSyncBatch.operationOrder`, `ShiftHandover.openWorkOrderIds` (array of ids, DB-05). Acceptable for the sync/receipt payloads (immutable by design).

---

## 3. Safe code-only fixes (no migration), ranked by benefit

| # | Fix | Files | Closes |
|---|---|---|---|
| 1 | Write `WorkOrderAudit` rows in the existing transactions (status, complete, assign, approve, cost) | `backend/src/services/workOrderService.ts` (lines 662-860, 938-1030) | DB-01 |
| 2 | Bound and correct the schedulers: per-company keyset batches, `select` instead of `include company`, add `deletedAt: null` and `ON_HOLD`, add `createdAt >= today` to the dedup query, drop the 30 s startup run | `backend/src/utils/workOrderScheduler.ts`, `backend/src/utils/notifications.ts`, `backend/src/index.ts:714-729` | DB-11, DB-12 |
| 3 | Replace the WO-list `_count` with a grouped count on the page's ids | `backend/src/routes/workOrders.ts:206` | DB-10 |
| 4 | Make the webhook idempotent and atomic | `backend/src/routes/integrations.ts:400-440` | DB-06 |
| 5 | Retention jobs (read notifications, SENT outbox, usage buckets, email events) in pg-boss | `backend/src/services/jobQueue.ts`, new service next to `errorTrackingRetentionService.ts` | DB-13 (partial) |
| 6 | Atomic chat append + slim list select | `backend/src/services/ai/chatService.ts:824-858,1577-1590` | DB-07 |
| 7 | P2002 retry for WO/PO numbers (reuse `isWorkOrderNumberCollision`) | `workOrderService.ts:391-410`, `purchaseOrderService.ts:318-345`, `procurementWorkflowService.ts:800`, `routes/integrations.ts:413`, `utils/workOrderScheduler.ts:96` | DB-08 |
| 8 | Refuse removal of APPROVED / WO-linked maintenance records; map FK error to 409 | `backend/src/services/maintenanceService.ts:640-672` | DB-03 |
| 9 | One transaction for WO removal; drop the checklist `deleteMany` | `backend/src/routes/workOrders.ts:760-775` | DB-20 |
| 10 | Mobile recovery discovery limited to tenants with mobile devices | `backend/src/workers/mobileSyncWorker.ts:241-250` | DB-22 |
| 11 | Single query in technician matching | `backend/src/services/ai/technicianMatching.ts:105` | DB-23 |
| 12 | `take` + cursor on the movement ledger and inventory list | `backend/src/routes/inventory.ts:106-116,164-168` | DB-24 |
| 13 | Make `restore.sh` refuse encrypted sets / point to `restore-offsite.sh` | `scripts/restore.sh` (ops file, approval) | DB-17 |

Schema/ops changes (all **REQUIRES APPROVAL + isolated-DB test**, sketches above): DB-09 indexes, DB-04/DB-05 composite FKs, DB-02 privilege change, DB-15 numeric money, DB-19 index removal/`map:`, DB-13 trigger relaxation, DB-16 Postgres flags.

---

## 4. Verified OK (examined, no defect found)

- **Tenant-scoped uniqueness**: `User(email, companyId)`, `User(username, companyId)`, `WorkOrder(workOrderNumber, companyId)`, `PurchaseOrder(companyId, poNumber)`, `Facility(identifier, companyId)`, `Rank/FacilityType/MaintenanceType (name, companyId)`, all idempotency keys `(companyId, key)`. Global-by-design: `Company.subdomain`, `TenantDomain.domain`, subscription provider ids, `MobilePushToken.tokenHash`.
- **No `max+1` numbering** anywhere; no sequence race (collision handling is DB-08).
- **Inventory stock**: optimistic `version` CAS + `gte` guard + idempotency command row inside one transaction, atomic `updateMany`, immutable checkpoints (`inventoryService.ts:739-790`). No read-modify-write loss.
- **WO status/complete**: CAS on `(status, version)` inside `$transaction` (`workOrderService.ts:696-720,764-835`); PM trigger claims thresholds by CAS and retries number collisions (`pmTriggerService.ts:497-520`); running hours CAS (`runningHours.ts:136`).
- **Mobile sync**: durable batch/op rows, lease token CAS (`mobileSyncProcessor.ts:935,1064,1092,1118`), per-entity advisory lock (`:1014-1019`), immutable receipts/ops via triggers, `(companyId, idempotencyKey)` unique. Outbox claim uses `FOR UPDATE SKIP LOCKED` (`notificationOutboxService.ts:232`).
- **Registration/company creation** in one transaction (`routes/registration.ts:178`, `routes/admin.ts:793`); facility creation includes the assignment and auth-version bump in one transaction (`routes/facilities.ts:390-420`).
- **Composite tenant FKs** on the inventory, procurement, shift-handover, subscription, mobile, material-request and compliance-evidence families, with `NOT VALID`/validate in several migrations; scope guards/triggers on inventory-facing tables.
- **pgvector**: dimension 1536 consistent in schema, boot guard and docs; tenant+facility predicates present on every embedding query; HNSW on the platform KB (`system_kb_chunks`).
- **Deploy path**: the only schema mutation in `deploy.sh` is `prisma migrate deploy` (`:2779,2868,2876`); pre-deploy backup with freshness evidence (`:2575`, `--skip-backup` gated `:399-434`); quiescence migrations run in maintenance mode with zero app sessions (`:2820-2840`); the app role is non-superuser without `CREATEDB/BYPASSRLS` (`:1108`); migrations follow expand -> backfill -> contract.
- **Money in ledgers**: inventory quantities `Decimal(18,3)`, PO lines `Decimal(19,4)`, `AiCostLog.costUsd Decimal(10,6)`.
- **Caches** are in-process, keyed by company + role/scope fingerprint + facility with 30-60 s TTL (`routes/dashboard.ts:59-66`, `routes/fleet.ts:77`); no Redis result cache exists, so there is no cross-tenant Redis key risk. (The 24 h prediction caches, `routes/predictions.ts:133-287`, are never invalidated on data change: staleness, not isolation.)
- **Prior-audit closures** (2.0) hold in the current schema.

---

## 5. Queries / plans to capture from a real (isolated) DB later

Run on an isolated restore of a recent backup, never on production. `pg_stat_statements` is not preloaded in production (DB-16); enable it on the restore with `shared_preload_libraries='pg_stat_statements'`.

**EXPLAIN (ANALYZE, BUFFERS)** - substitute ids from the largest tenant:
- E1 checklist include: `SELECT * FROM work_order_checklists WHERE "workOrderId" = ANY ($1::text[]) ORDER BY "sortOrder";` (20 ids from the WO list)
- E2 WO list page: `SELECT * FROM work_orders WHERE "companyId"=$1 AND "deletedAt" IS NULL AND "facilityId"=$2 AND status=$3 ORDER BY priority DESC, "dueDate" ASC, "createdAt" DESC LIMIT 20 OFFSET 0;` plus the matching `SELECT count(*)`; also the TECHNICIAN variant with the `OR` on `assignedToId` / facility assignments.
- E3 the exact `_count` SQL: enable Prisma query logging on the isolated DB, call `GET /api/work-orders`, EXPLAIN the logged statement (expect the `LEFT JOIN (SELECT "workOrderId", COUNT(*) ... GROUP BY ...)` shape).
- E4 `SELECT * FROM stock_movements WHERE "companyId"=$1 AND "workOrderId"=$2 ORDER BY "createdAt";` and `SELECT * FROM documents WHERE "companyId"=$1 AND "workOrderId"=$2;`
- E5 notification dedup: `SELECT "userId", metadata FROM notifications WHERE "companyId"=$1 AND type = ANY($2) AND metadata #> '{dailyKey}' = '"2026-11-14"'::jsonb;`
- E6 scheduler parts scan: the SQL Prisma emits for `workOrderScheduler.ts:16-45` (log it), plus `EXPLAIN` of `SELECT count(*) FROM parts WHERE "nextMaintenanceDate" IS NOT NULL AND "deletedAt" IS NULL;`
- E7 mobile snapshot start: `SELECT ... FROM work_orders WHERE "companyId"=$1 AND "facilityId"=$2 AND "deletedAt" IS NULL AND status NOT IN ('COMPLETED','CANCELLED') ORDER BY id;`
- E8 vector search: `SELECT id, 1-(embedding <=> $1::vector) FROM document_embeddings WHERE "companyId"=$2 AND "facilityId"=$3 AND embedding IS NOT NULL ORDER BY embedding <=> $1::vector LIMIT 20;` on the facility with the most chunks.
- E9 report: the `WO_SUMMARY` totals query (`reportEngine.ts:90-105`) with a 12-month date range.
- E10 retention candidates: `EXPLAIN SELECT count(*) FROM usage_metering_buckets WHERE "bucketStart" < now() - interval '90 days';` (expect a seq scan; informs the `bucketStart` index decision).

**pg_stat_statements** (after enabling):
```sql
SELECT left(query,120) q, calls, round(total_exec_time) total_ms, round(mean_exec_time::numeric,1) mean_ms, rows
FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 25;
SELECT left(query,120) q, calls, round(mean_exec_time::numeric,1) mean_ms
FROM pg_stat_statements WHERE query ILIKE '%work_order_checklists%' OR query ILIKE '%stock_movements%' OR query ILIKE '%FROM "documents"%' ORDER BY total_exec_time DESC;
```

**Index usage / waste**:
```sql
SELECT relname, indexrelname, idx_scan, pg_size_pretty(pg_relation_size(indexrelid)) size
FROM pg_stat_user_indexes ORDER BY idx_scan ASC, pg_relation_size(indexrelid) DESC LIMIT 40;   -- DB-19 candidates
SELECT relname, seq_scan, seq_tup_read, idx_scan, n_live_tup
FROM pg_stat_user_tables ORDER BY seq_tup_read DESC LIMIT 20;                                  -- confirms DB-09/DB-10
```
**FK columns without a leading index** (catalog check that replaces my schema heuristic):
```sql
SELECT c.conrelid::regclass AS tbl, c.conname, a.attname
FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
WHERE c.contype='f' AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid=c.conrelid AND i.indkey[0]=c.conkey[1]);
```
**Size / growth / bloat / retention**:
```sql
SELECT relname, pg_size_pretty(pg_total_relation_size(relid)) total, n_live_tup, n_dead_tup
FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 25;   -- expect mobile_change_events, usage_metering_buckets, activity_logs, notifications
SELECT schemaname, relname, last_autovacuum, last_autoanalyze FROM pg_stat_user_tables ORDER BY n_dead_tup DESC LIMIT 15;
```
**Integrity pre-checks** for DB-04/05: the `SELECT count(*) ... <> companyId` join per FK pair (sketch in DB-04), orphan checks for `checklist_responses."submittedById"`, `pm_thresholds."companyId"`, `external_wo_mappings."nerythWOId"`.
**Connections / settings / grants** (run against the live DB read-only by the owner when allowed):
```sql
SELECT usename, application_name, state, count(*) FROM pg_stat_activity GROUP BY 1,2,3 ORDER BY 4 DESC;
SHOW max_connections; SHOW shared_buffers; SHOW timezone; SHOW statement_timeout;
SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants
 WHERE table_name IN ('activity_logs','admin_audit_logs','work_order_audit') AND grantee='neryth_app';   -- confirms DB-02
```
**Duplicate PM guard** (DB-12): `SELECT "partId", count(*) FROM work_orders WHERE status IN ('DRAFT','OPEN','IN_PROGRESS','ON_HOLD') AND "deletedAt" IS NULL AND type='PLANNED' GROUP BY 1 HAVING count(*)>1;`
**Drift**: `prisma migrate diff --from-url <isolated restore> --to-schema-datamodel backend/prisma/schema.prisma --script` (expect index-rename noise from DB-19; anything else is real drift).

---

## 6. What could not be checked, and why

- **No database**: Docker daemon down, no production access. No `EXPLAIN`, no row counts, no table/index sizes, no live grants, no actual `max_connections`/`TimeZone`, no `pg_stat_*`. Every performance finding is argued from schema + code; the magnitude of DB-09/DB-10/DB-11 is unknown until section 5 is run.
- **Prisma-generated SQL** was not captured (no engine run). The `_count` aggregate shape (DB-10) is stated from known Prisma behaviour and must be confirmed with E3.
- **Host CPU count / actual connection total** (Prisma default pool = CPUs x 2 + 1 per process) unknown, so pool headroom against `max_connections=100` could not be computed.
- **Migration/schema drift** could not be proven: no shadow DB. The name-based check (52 unmatched names) is inconclusive because hand-named indexes exist. Production state (`_prisma_migrations`, whether baseline-resolve was ever used) is not visible.
- **Live grants**: the DB-02 gap is read from `deploy.sh`, not from the production catalog.
- **Backups**: only scripts/config were reviewed. Not checked: the server-side state dir (last drill evidence, last WAL marker), B2 bucket object-lock/retention settings, whether the timers are actually installed, owner-Mac pull status.
- **Not read in depth**: schema lines 60-180 (admin auth models), `god-dashboard/`, mobile/frontend code, `adminAnalytics`/`godDashboard` aggregate queries, the 31 `user.findMany` calls without `take`, most of the 270-call `findMany` population (scanned heuristically; worst offenders hand-checked), the `docs/mobile-v1` capacity material.
- **Dev compose** (`docker-compose.yml:25`) uses `-c shared_preload_libraries=pgvector` (the extension library is named `vector`); could not test, dev-only, flagged for whoever runs it.
- **Security overlap** deliberately left to the other agents: tenant-extension bypass paths, raw-SQL scope re-certification (73 files vs 5 certified), RLS absence, API-key/auth tables.
