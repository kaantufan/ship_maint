# CP3 Material Consumption and Procurement Workflow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record actual work-order material use and returns, turn technician material needs into a two-stage approval workflow, and receive purchased stock through a reconcilable, idempotent ledger.

**Architecture:** CP3 consumes CP2 facility-owned inventory and `InventoryCommand`. Exact decimals replace integer/float quantities and money. Material, procurement, receipt, audit, command, and notification-outbox state commits atomically. PostgreSQL-backed pg-boss drains the durable DB outbox; Redis/BullMQ is not the reliability boundary.

**Tech Stack:** Express 4, Prisma 5/PostgreSQL 16, pg-boss 12, React 18, TanStack Query 5, Vitest 3, Playwright, k6-compatible stress scripts.

## Global Constraints

- Start only after CP2 migration, PostgreSQL concurrency suite, and independent reviewers pass.
- Never infer receipt inventory through BOM; BOM is a suggestion only.
- Quantities cross JSON as canonical `DecimalString`; money and quantity never use JavaScript floating-point arithmetic.
- Every transition is service-owned, versioned, idempotent, audited, facility-scoped, and transactionally coupled to its outbox event.
- Every procurement/stock mutation is online-only. No production migration or real email send is authorized here.
- Baseline migration and protected files stay untouched; all UI copy has eleven-locale parity.

---

## Locked contracts

```ts
type DecimalString = string; // canonical, no exponent/trailing fractional zero
```

- Quantity storage is `Decimal(18,3)`, maximum magnitude `999999999999999.999`: command/order/receipt quantities are positive, stock snapshots are non-negative, and only `ADJUSTMENT` ledger delta may be signed non-zero.
- Money is `Decimal(19,4)` and non-negative where applicable.
- Backend uses `Prisma.Decimal`. Add direct frontend runtime dependency `decimal.js@10.6.0` in `frontend/package.json` and `frontend/package-lock.json`; inventory, BOM, material-ledger, receipt preview, and client totals use the shared exact-decimal helper instead of `parseFloat` or native multiplication.
- CP3-A switches inventory/BOM/material quantities only. Purchase-order quantity and money remain on the existing wire contract until CP3-D expands, backfills, verifies, and switches their shadow decimal columns. A temporary `Number(...)`, `.toFloat()`, or float adapter is forbidden.
- Material request: `DRAFT -> PENDING_APPROVAL -> APPROVED|REJECTED|CANCELLED`, `REJECTED -> DRAFT`, `APPROVED -> CONVERTED`.
- PO: `DRAFT -> PENDING_APPROVAL -> APPROVED|REJECTED`, `REJECTED -> DRAFT`, `APPROVED -> SENT`, receipt drives partial/full receipt, and cancellation stops after first receipt.

## CP3-A — Exact decimal and work-order material ledger

**Migration order:** `20260714124000_inventory_work_order_command_kinds` is enum-only; `20260714124100_inventory_decimal_material_ledger` performs the transactional schema/data/trigger cutover. The existing CP2 `123000`/`123100` migrations are immutable.

**Files:** modify schema, tenant Prisma allowlist, exact decimal helpers/validators, inventory/BOM/report/dashboard/PDF/parts-demand/maintenance/PO-receipt writers, inventory-scope audit, seeds, shared types, Inventory and Facility Detail; add exact `decimal.js@10.6.0` to the frontend package/lockfile; create the two migrations above, material-ledger audit service/script, schema/constraint tests, and frontend decimal helper/tests. PurchaseOrderCreate wire migration is explicitly deferred to CP3-D.

### Task 1: Write schema and decimal tests first

- [ ] **Step 1:** Assert explicit Decimal types, aggregate uniqueness, command-to-many movement cardinality, immutable snapshots, deletion restrictions, tenant/facility indexes, and the exact two-migration order.
- [ ] **Step 2:** Reject JSON numbers, exponent notation, leading plus/zero, negative zero, trailing fractional zero, scale >3, NaN/Infinity, blank, and precision overflow. Accept only canonical decimal strings.
- [ ] **Step 3:** Test legacy completed CP2 command results containing JSON numbers and new command results containing canonical strings; replay normalizes legacy values without rewriting immutable history.
- [ ] **Step 4:** Test exact report/dashboard/PDF/parts-demand sums and `0.1 + 0.2 = 0.3`; run every group RED for the intended missing contract before schema changes.

### Task 2: Add ledger schema

- [ ] **Step 1:** In enum-only migration `20260714124000`, add `WORK_ORDER_CONSUME` and `WORK_ORDER_RETURN` to `InventoryCommandKind`. Do not reference the new values in the same migration/transaction.
- [ ] **Step 2:** Add `StockMovementSource`: `LEGACY`, `LEGACY_MAINTENANCE_BOM`, `ADJUSTMENT`, `WORK_ORDER_USE`, `WORK_ORDER_RETURN`, `PURCHASE_RECEIPT`. Add nullable, deterministically backfill, set `NOT NULL`, then remove the default so every new writer supplies a source.
- [ ] **Step 3:** Add `WorkOrderMaterialLine(companyId,facilityId,workOrderId,inventoryItemId,issuedQuantity,returnedQuantity,unit/item/SKU snapshots,version)` with unique `(companyId,workOrderId,inventoryItemId)`, `returned <= issued`, and composite same-tenant/same-facility FKs; add matching parent unique reference keys first.
- [ ] **Step 4:** Add immutable `InventoryBalanceCheckpoint(companyId,facilityId?,inventoryItemId,cutoverKey,openingStock,capturedAt)` with unique `(companyId,inventoryItemId,cutoverKey)`. It references item by `(inventoryItemId,companyId)`, includes deleted/quarantined items, and rejects UPDATE/DELETE in the database.
- [ ] **Step 5:** Add material-line/reversal/PO-item relations and immutable unit/item/SKU snapshots. A future `procurementCommandId` may remain absent or be constrained NULL until its real FK exists; a free dangling UUID is forbidden.
- [ ] **Step 6:** Add nullable `workOrderId` + `workOrderFacilityId` context to `InventoryCommand` with a same-scope composite FK and context-exclusivity CHECK: mapping commands use only mapping context, WO commands use only WO context, adjustment commands use neither.
- [ ] **Step 7:** Replace, do not edit, the CP2 command/movement trigger in the forward migration. Use `NUMERIC(18,3)` locals and canonical `trim_scale(value)::text`. Cardinality is: adjustment exactly one movement, assign-facility zero, consume one-or-more, return exactly one reversal. Result IDs/counts must match actual command-linked rows.
- [ ] **Step 8:** Constrain previous/new stock and aggregates non-negative and returned <= issued. `ADJUSTMENT` quantity is signed non-zero; every other movement quantity is positive. History uses `Restrict/NoAction` and inventory remains soft-delete only.

### Task 3: Migrate and rehearse exact decimals

- [ ] **Step 1:** In one explicit transaction, lock inventory items, stock movements, BOM, inventory commands, and required work-order tables in deterministic order before preflight/checkpoint reads. Reject invalid scope, negative balances/minimums, non-positive BOM quantities, and precision overflow; never clamp or round silently.
- [ ] **Step 2:** Capture exactly one opening checkpoint for every inventory item before cutover; no `ON CONFLICT DO NOTHING`. Assert checkpoint count and exact opening/current totals before proceeding.
- [ ] **Step 3:** Convert inventory stock/minimum, movement quantity/balances, and BOM quantity using explicit `USING column::DECIMAL(18,3)` casts.
- [ ] **Step 4:** Classify only deterministic legacy evidence (`ADJUSTMENT`, `LEGACY_MAINTENANCE_BOM`, otherwise `LEGACY`); never synthesize actual material lines from historical BOM deductions.
- [ ] **Step 5:** Update every current writer/reader in the same cutover: inventory service/route, BOM, maintenance, PO receipt movement, inventory-scope audit, reports, dashboard, PDF, parts demand, seeds, shared/frontend inventory types, Inventory/Facility Detail, and formatters. PO commercial wire values remain deferred.
- [ ] **Step 6:** Rehearse baseline-to-head and production-shaped paths on ephemeral PostgreSQL 16 with pgvector. Verify row counts, exact totals, checkpoints, source classification, constraints, legacy replay, new string results, rollback-on-bad-fixture, and recorded lock/rewrite duration.
- [ ] **Step 7:** Publish rehearsal evidence and a rollback runbook. After the first fractional write, rollback is fix-forward or full verified DB restore plus the prior immutable app SHA; reverse integer ALTER is not promised.
- [ ] **Step 8:** DB/spec/quality review must return `P0/P1/P2/minor/warnings = 0`; commit `feat(inventory): add exact work order material ledger`.

## CP3-B — Atomic consume and return

**Files:** create `workOrderMaterialService.ts`, `workOrderMaterials.ts`, unit/route tests and `workOrderMaterialConcurrency.test.ts`; modify route index, validators, work-order/maintenance services/routes/tests.

### Task 4: Lock API and authorization

- `GET /work-orders/:id/materials`
- `GET /work-orders/:id/material-suggestions`
- `GET /work-orders/:id/material-catalog?q=&cursor=&limit=`
- `POST /work-orders/:id/materials/consume`
- `POST /work-orders/:id/materials/:lineId/return`
- `GET /work-orders/:id/material-commands/:idempotencyKey`

The catalog derives facility from the authorized WO. Assigned technician or facility `MANAGER+` may consume during `IN_PROGRESS`; technician returns only their own issue; `MANAGER+` may correct a completed WO with a reason. VIEWER/REQUESTER/unassigned users cannot mutate.

### Task 5: Implement consume transaction

- [ ] **Step 1:** Reject unknown fields, duplicate items, batch >50, invalid decimals, unit mismatch, stale versions, deleted/unmapped/cross-facility inventory.
- [ ] **Step 2:** Authorize parent WO before stored-command lookup; sort inventory IDs to avoid inverse lock order.
- [ ] **Step 3:** In one transaction CAS WO state/version, CAS every item version plus sufficient stock, update material lines, write movements/audit/result.
- [ ] **Step 4:** Retry only PostgreSQL serialization/deadlock (`P2034`) at most twice with jitter; do not retry business conflict.
- [ ] **Step 5:** Return deterministic stock/item/WO/line/state/return/key errors.

### Task 6: Implement compensating return and lifecycle guards

- [ ] **Step 1:** Lock original issue and sum all reversal quantities; partial return is allowed, over-return is rejected.
- [ ] **Step 2:** Link return to the issue without editing/deleting history; CAS inventory, line, and WO atomically.
- [ ] **Step 3:** Derive net-used/return status from quantities; do not add a status enum.
- [ ] **Step 4:** Block WO cancel/delete while net use exists until audited return/disposition.
- [ ] **Step 5:** Disable every maintenance BOM auto-deduction path at cutover.
- [ ] **Step 6:** Run unit/route/real-Postgres concurrency tests and reviewers; commit `feat(work-orders): record atomic material use and return`.

## CP3-C — Work-order material UX

**Files:** create material API, `WorkOrderMaterials.tsx`, `MaterialActionModal.tsx` and tests; modify WorkOrder Detail, query keys, Dexie/sync policy and locales; create `tests/e2e/07-work-order-materials.spec.ts`.

### Task 7: Build test-first interaction

- [ ] **Step 1:** Cover loading/error/empty/pagination, BOM vs actual, stock/unit, over-plan, partial return, wrong issuer, double submit, conflicts, online-only, timeout/reload, focus restore, and 360px.
- [ ] **Step 2:** Separate transient suggestions from actual ledger; fold existing movements into labeled legacy history.
- [ ] **Step 3:** Use semantic 44x44 controls, keyboard/focus-safe modal, text+icon states, and reduced motion.
- [ ] **Step 4:** Persist `{workOrderId,idempotencyKey,payloadHash,payload}` in session storage for uncertain outcomes; query command result before retry.
- [ ] **Step 5:** Invalidate WO, material, inventory, dashboard and relevant maintenance keys.
- [ ] **Step 6:** Quarantine legacy offline PO actions; never enqueue material/approval/receipt commands.
- [ ] **Step 7:** Run UI, responsive, i18n and E2E tests; commit `feat(work-orders): add actual material usage interface`.

## CP3-D — Material request and commercial state machine

**Files:** create staged migrations `20260714130000_purchase_order_status_rejected`, `20260714131000_procurement_expand`, `20260714132000_procurement_backfill`, and `20260714133000_procurement_contract`; create `audit-procurement-migration.ts`, authorization/command/request services/routes/tests and RBAC matrix; modify schema, PO services/routes/tests, tenant allowlist and shared types.

### Task 8: Add tenant-safe procurement schema

- [ ] **Step 1:** Add PO enum value in its own stage before any code emits it. In expand, add `MaterialRequest`, `MaterialRequestItem`, `ProcurementCommand`, `ProcurementAudit`, `NotificationOutbox`, `PurchaseReceipt`, and `PurchaseReceiptLine`; every child has `companyId`.
- [ ] **Step 2:** Prefer composite tenant parent keys/FKs for facility, inventory, request, PO, and receipt.
- [ ] **Step 3:** Add `InventoryDisposition = UNRESOLVED | STOCK | NON_STOCK`; outbox/aggregate enums; real actor relations and immutable snapshots. `UNRESOLVED` is the persisted legacy state and cannot be received.
- [ ] **Step 4:** PO items get exact quantity/money shadow columns during expand, inventory relation, disposition, received aggregate, and version. CHECK enforces `STOCK -> inventoryItemId non-null`, `NON_STOCK -> inventoryItemId null`, and `UNRESOLVED -> inventoryItemId null` until an audited mapping decision.
- [ ] **Step 5:** `ProcurementCommand` has nullable `materialRequestId` and `purchaseOrderId` same-company/facility composite FKs, actor relation/snapshot, command type, key/hash, status, result, and created/completed timestamps. Enforce `CHECK (num_nonnulls("materialRequestId","purchaseOrderId")=1)` and `UNIQUE("companyId","idempotencyKey")`; aggregate type/id is an API projection, not a polymorphic DB key.
- [ ] **Step 6:** `ProcurementAudit` has the same nullable request/PO parents plus exclusivity CHECK, company/facility/actor snapshots, from/to state, action, reason, metadata, and timestamp. `PurchaseOrder.materialRequestId` is a same-scope FK with `UNIQUE(materialRequestId)` so one request creates at most one PO.
- [ ] **Step 7:** `StockMovement.procurementCommandId` is a distinct FK. Receipt headers have unique procurement-command ownership; each receipt line has zero-or-one unique stock movement.

### Task 9: Implement explicit transition services

- [ ] **Step 1:** Table-test every allowed and forbidden source/target pair.
- [ ] **Step 2:** Remove route state prechecks; service transactions own `{id,status,version}` CAS.
- [ ] **Step 3:** Freeze request items after submit and commercial fields after PO submit.
- [ ] **Step 4:** Primary operational request approvers are active assigned canonical MANAGER users; active tenant ADMIN users are fallback only when no eligible manager exists. If none remain after exclusions, request submit returns `409 NO_ELIGIBLE_APPROVER`.
- [ ] **Step 5:** Normal commercial PO approvers are active assigned canonical MANAGER users in the PO facility who are neither creator nor submitter; active tenant ADMIN users are fallback. If none remain, PO submit returns `409 NO_ELIGIBLE_COMMERCIAL_APPROVER`. This resolver drives submit validation, pending inbox/count, and notification recipients.
- [ ] **Step 6:** Exclude requester/creator/submitter/inactive/deleted/foreign actors.
- [ ] **Step 7:** Requester never self-approves. Commercial self-approval requires no alternative, ADMIN/SUPER_ADMIN, explicit override, mandatory reason, and semantic audit.
- [ ] **Step 8:** Convert an approved request to exactly one PO atomically.
- [ ] **Step 9:** Label `SENT` as external-send confirmation, not a Neryth email claim.

### Task 10: Idempotency and migration safety

- [ ] **Step 1:** Hash actor, aggregate, transition, normalized decimals, reason, and body; re-authorize before returning stored result.
- [ ] **Step 2:** Commit state, audit, command, and outbox together.
- [ ] **Step 3:** Expand preserves old approver/Float/Int columns. Backfill preflights orphan/cross-tenant facility, invalid approver, bad money, over-receipt, missing actors, and ambiguous mapping. Money uses `round(("oldFloat"::numeric),4)`; fail if a finite non-negative source differs from rounded by more than `0.00005` or recomputed line/order totals drift by more than `0.0001`. Report and normalize binary noise within tolerance before dual-population.
- [ ] **Step 4:** Preserve valid actor relations and invalid legacy text snapshots. Legacy PO items default to `UNRESOLVED`; receipt stays blocked.
- [ ] **Step 5:** Contract validates new FKs/checks and switches application reads only after zero-drift verification. Do not drop legacy columns in this release.
- [ ] **Step 6:** Run each migration stage, state/RBAC/concurrency tests and reviewer gates; commit `feat(procurement): add material request approval state machine`.

## CP3-E — Inbox, durable notifications, and receipt ledger

**Files:** create receipt, notification-policy, outbox, processor and reconciliation services/tests; modify job queue, dispatcher/templates/preferences/routes, dashboard and PO routes; create inbox routes/tests and concurrency tests; create Material Request pages/APIs and modify PO pages, bell, dashboard, App/sidebar/query keys/offline policy/locales; create approval/receipt E2E and procurement stress script.

### Task 11: Structured receipt reconciliation

- [ ] **Step 1:** Test duplicate item, over-receipt, stale PO/item/inventory, deleted/unresolved/cross-facility, key reuse, concurrent receipt, and non-stock.
- [ ] **Step 2:** Lock/CAS in deterministic `PO -> sorted PO item IDs -> sorted inventory IDs` order. Retry only `P2034`/serialization/deadlock, at most twice with jitter.
- [ ] **Step 3:** In one transaction authorize, resolve idempotency, CAS PO/items/inventory, write receipt header/lines, movement, status, audit, command, and outbox.
- [ ] **Step 4:** Enforce receipt-line `quantity > 0`, unique `(purchaseReceiptId,purchaseOrderItemId)`, same-company/same-facility composite FKs, immutable item/unit/name/SKU/disposition snapshots, and one unique movement per line. PO item CHECK enforces `quantity > 0`, `receivedQuantity >= 0`, and `receivedQuantity <= quantity`. A deferred constraint trigger plus reconciliation gate enforces `STOCK -> exactly one movement`, `NON_STOCK -> zero movements`; `UNRESOLVED` is blocked.
- [ ] **Step 5:** Receipt lines are source of truth; item received quantity is a reconciled aggregate.
- [ ] **Step 6:** Add reconciliation and alarm on aggregate/ledger/stock drift.

### Task 12: Durable DB outbox through pg-boss

- [ ] **Step 1:** Domain transaction writes outbox; post-commit `PROCUREMENT_OUTBOX_DRAIN` enqueue is best-effort.
- [ ] **Step 2:** pg-boss schedules one-minute backlog drains.
- [ ] **Step 3:** Outbox has unique `(domainEventId,recipientId,channel)`, recipient/email snapshots with `SetNull` relation behavior and coherent status/timestamp CHECKs. Add partial `(availableAt,createdAt) WHERE status='PENDING'` and `(lockExpiresAt,createdAt) WHERE status='PROCESSING'` indexes; processor selects pending-ready OR processing-expired rows with `FOR UPDATE SKIP LOCKED`, renews lease, and applies bounded backoff/dead-letter/replay.
- [ ] **Step 4:** Upsert in-app notification by outbox ID, then SSE best-effort.
- [ ] **Step 5:** SMTP is honestly at-least-once; test crashes before lease, after persist, and after provider send.
- [ ] **Step 6:** Unknown event fails/dead-letters; never becomes `SYSTEM_ALERT`. Include converted-request and partial-receipt events.
- [ ] **Step 7:** Notification defaults are exhaustive: in-app on, procurement email off until opt-in. Request submit targets resolved operational approvers; request outcome/convert targets requester; PO submit targets resolved commercial approvers; PO outcome targets creator/submitter and linked requester; partial/full receipt targets linked requester.
- [ ] **Step 8:** Server action URLs must start `/` and not `//`.

### Task 13: Discoverable inbox and bell

- [ ] **Step 1:** Add URL-backed pending approvals, my requests, and PO views.
- [ ] **Step 2:** Count only ordinarily approvable accessible-facility work; emergency admin permission does not flood counts.
- [ ] **Step 3:** Bell marks read, closes, then navigates to validated relative URL.
- [ ] **Step 4:** Hide supplier/cost data from lower roles; render reasons and partial receipt.
- [ ] **Step 5:** Replace clickable cards/inert controls with semantic elements; invalidate all affected keys.
- [ ] **Step 6:** Run accessibility/mobile tests and reviewers; commit `feat(procurement): add approval inbox and stock-safe receipt`.

## Exact implementation and test manifest

The grouped file descriptions above resolve to this binding manifest; an implementer may add an adjacent test/helper only when the task reviewer confirms it is necessary.

- CP3-A create/modify: `backend/prisma/schema.prisma`, enum-only `backend/prisma/migrations/20260714124000_inventory_work_order_command_kinds/migration.sql`, transactional `backend/prisma/migrations/20260714124100_inventory_decimal_material_ledger/migration.sql`, `backend/src/lib/decimalString.ts` and tests, `backend/src/types/inventoryCommand.ts`, `backend/src/config/tenantPrisma.ts`, inventory/BOM validators, `backend/src/services/inventoryService.ts`, `backend/src/services/inventoryScopeService.ts`, `backend/src/services/maintenanceService.ts`, `backend/src/services/purchaseOrderService.ts` (receipt movement only), `backend/src/services/materialLedgerAuditService.ts`, `backend/src/services/reporting/reportEngine.ts`, `backend/src/routes/inventory.ts`, `backend/src/routes/bom.ts`, `backend/src/routes/reports.ts`, `backend/src/routes/dashboard.ts`, `backend/src/workers/pdfWorker.ts`, `backend/src/services/ai/partsDemand.ts`, `backend/scripts/auditInventoryScope.ts`, `backend/scripts/audit-material-ledger-migration.ts`, seeds, `shared/types/index.ts`, schema/migration/constraint/allowlist/inventory/BOM/maintenance/receipt/PDF/AI/audit/seed/report tests, `frontend/src/lib/decimalString.ts` and tests, `frontend/src/components/StockLevelBar.tsx` and tests, `frontend/src/pages/Inventory.tsx`, `frontend/src/pages/FacilityDetail.tsx`, their tests/query keys, `frontend/package.json`, `frontend/package-lock.json`, and affected locale files. `PurchaseOrderCreate.tsx` is not switched until CP3-D.
- CP3-B create/modify: `backend/src/services/workOrderMaterialService.ts`, `backend/src/services/workOrderMaterialService.test.ts`, `backend/src/routes/workOrderMaterials.ts`, `backend/src/routes/workOrderMaterials.test.ts`, `backend/src/__tests__/integration/workOrderMaterialConcurrency.test.ts`, `backend/src/routes/index.ts`, `backend/src/services/workOrderService.ts`, `backend/src/services/workOrderService.test.ts`, `backend/src/services/workOrderService.full.test.ts`, `backend/src/routes/workOrders.ts`, `backend/src/services/maintenanceService.ts`, `backend/src/services/maintenanceService.test.ts`, `backend/src/middleware/validators.ts`.
- CP3-C create/modify: `frontend/src/services/api/workOrderMaterials.ts`, `frontend/src/components/work-orders/WorkOrderMaterials.tsx`, `frontend/src/components/work-orders/WorkOrderMaterials.test.tsx`, `frontend/src/components/work-orders/MaterialActionModal.tsx`, `frontend/src/components/work-orders/MaterialActionModal.test.tsx`, `frontend/src/pages/WorkOrderDetail.tsx`, `frontend/src/pages/WorkOrderDetail.test.tsx`, `frontend/src/services/queryKeys.ts`, `frontend/src/db/offlineDatabase.ts`, `frontend/src/db/syncEngine.ts`, all eleven locale files, `tests/e2e/07-work-order-materials.spec.ts`.
- CP3-D create/modify: `backend/prisma/schema.prisma`, `backend/prisma/migrations/20260714130000_purchase_order_status_rejected/migration.sql`, `backend/prisma/migrations/20260714131000_procurement_expand/migration.sql`, `backend/prisma/migrations/20260714132000_procurement_backfill/migration.sql`, `backend/prisma/migrations/20260714133000_procurement_contract/migration.sql`, `backend/scripts/audit-procurement-migration.ts`, `backend/src/config/tenantPrisma.ts`, `backend/src/services/procurementAuthorizationService.ts`, `backend/src/services/procurementCommandService.ts`, `backend/src/services/materialRequestService.ts`, `backend/src/services/materialRequestService.test.ts`, `backend/src/routes/materialRequests.ts`, `backend/src/routes/materialRequests.test.ts`, `backend/src/services/purchaseOrderService.ts`, `backend/src/services/purchaseOrderService.test.ts`, `backend/src/routes/purchaseOrders.ts`, `backend/src/routes/procurementRbacMatrix.test.ts`, `backend/src/routes/index.ts`, `shared/types/index.ts`.
- CP3-E create/modify: `backend/src/services/purchaseReceiptService.ts`, `backend/src/services/purchaseReceiptService.test.ts`, `backend/src/services/procurementNotificationPolicy.ts`, `backend/src/services/procurementNotificationPolicy.test.ts`, `backend/src/services/notificationOutboxService.ts`, `backend/src/services/notificationOutboxService.test.ts`, `backend/src/services/notificationOutboxProcessor.ts`, `backend/src/services/notificationOutboxProcessor.test.ts`, `backend/src/services/procurementReconciliationService.ts`, `backend/src/services/procurementReconciliationService.test.ts`, `backend/src/services/jobQueue.ts`, `backend/src/services/notificationDispatcher.ts`, `backend/src/services/notificationDispatcher.test.ts`, `backend/src/templates/emailTemplates.ts`, `backend/src/routes/notificationPreferences.ts`, `backend/src/routes/notifications.ts`, `backend/src/routes/dashboard.ts`, `backend/src/routes/purchaseOrders.ts`, `backend/src/routes/procurementInbox.ts`, `backend/src/routes/procurementInbox.test.ts`, `backend/src/__tests__/integration/procurementConcurrency.test.ts`, `frontend/src/pages/MaterialRequests.tsx`, `frontend/src/pages/MaterialRequestDetail.tsx`, `frontend/src/pages/MaterialRequests.test.tsx`, `frontend/src/services/api/materialRequests.ts`, `frontend/src/services/api/procurementInbox.ts`, `frontend/src/pages/PurchaseOrders.tsx`, `frontend/src/pages/PurchaseOrderDetail.tsx`, `frontend/src/pages/PurchaseOrderDetail.test.tsx`, `frontend/src/components/NotificationBell.tsx`, `frontend/src/components/NotificationBell.test.tsx`, `frontend/src/pages/Dashboard.tsx`, `frontend/src/App.tsx`, `frontend/src/config/sidebarRegistry.ts`, `frontend/src/services/queryKeys.ts`, `frontend/src/db/offlineDatabase.ts`, `frontend/src/db/syncEngine.ts`, all eleven locale files, `tests/e2e/08-procurement-approval.spec.ts`, `tests/e2e/09-procurement-receipt.spec.ts`, `stress-test/scripts/07-procurement-concurrency.js`, `stress-test/run-all.sh`, `stress-test/README.md`.

Exact red/green commands:

```bash
cd backend
npx vitest run src/__tests__/schema-sync.test.ts src/__tests__/schemaSnapshots.test.ts
npx vitest run src/services/workOrderMaterialService.test.ts src/routes/workOrderMaterials.test.ts src/__tests__/integration/workOrderMaterialConcurrency.test.ts
npx vitest run src/services/materialRequestService.test.ts src/routes/materialRequests.test.ts src/routes/procurementRbacMatrix.test.ts src/services/purchaseOrderService.test.ts
npx vitest run src/services/purchaseReceiptService.test.ts src/services/procurementNotificationPolicy.test.ts src/services/notificationOutboxService.test.ts src/services/notificationOutboxProcessor.test.ts src/services/procurementReconciliationService.test.ts src/routes/procurementInbox.test.ts src/__tests__/integration/procurementConcurrency.test.ts
cd ../frontend
npx vitest run src/lib/decimalString.test.ts src/components/work-orders/WorkOrderMaterials.test.tsx src/components/work-orders/MaterialActionModal.test.tsx src/pages/WorkOrderDetail.test.tsx
npx vitest run src/pages/MaterialRequests.test.tsx src/pages/PurchaseOrderDetail.test.tsx src/components/NotificationBell.test.tsx
```

Representative failing assertions before implementation include: `expect(secondConcurrentCommand.status).toBe(409)`, `expect(receiptLines).toHaveLength(distinctRequestedItems)`, `expect(reconciliation.driftCount).toBe(0)`, and `expect(outboxRowsForEventRecipientChannel).toHaveLength(1)`. The minimal implementation is the service/constraint needed to make that assertion green; unrelated refactors wait for their own task.

Minimal implementation shapes to use verbatim:

```ts
const CANONICAL_UNSIGNED_DECIMAL = /^(0|[1-9]\d*)(?:\.(\d*[1-9]))?$/;

function parseCanonicalDecimal(
  value: string,
  scale: number,
  minimum: Decimal,
  maximum: Decimal,
): DecimalString {
  try {
    const match = CANONICAL_UNSIGNED_DECIMAL.exec(value);
    if (!match || (match[2]?.length ?? 0) > scale) throw new Error('INVALID_DECIMAL');
    const parsed = new Decimal(value);
    if (!parsed.isFinite() || !parsed.greaterThanOrEqualTo(minimum) || parsed.greaterThan(maximum)) {
      throw new Error('INVALID_DECIMAL');
    }
    if (parsed.toString() !== value) throw new Error('INVALID_DECIMAL');
    return value as DecimalString;
  } catch {
    throw new Error('INVALID_DECIMAL');
  }
}

export const parseQuantityDecimalString = (value: string) =>
  parseCanonicalDecimal(value, 3, new Decimal('0.001'), new Decimal('999999999999999.999'));

export const parseMoneyDecimalString = (value: string) =>
  parseCanonicalDecimal(value, 4, new Decimal('0'), new Decimal('999999999999999.9999'));

export function parseAdjustmentDelta(value: string): DecimalString {
  const sign = value.startsWith('-') ? '-' : '';
  const magnitude = parseCanonicalDecimal(
    sign ? value.slice(1) : value,
    3,
    new Decimal('0.001'),
    new Decimal('999999999999999.999'),
  );
  return `${sign}${magnitude}` as DecimalString;
}

export async function consumeMaterials(
  db: TenantPrismaClient,
  actor: MaterialActor,
  workOrderId: string,
  command: ConsumeMaterialCommand,
): Promise<MaterialCommandResult>;
```

Signed adjustment delta uses the separate canonical parser above and is never accepted by quantity/money entry points. The failing decimal tests cover blank, exponent, leading/trailing zero, negative zero, scale, parse exception, and overflow and expect deterministic `INVALID_DECIMAL`. The consume test must fail before the service exists, then pass with one command, one line aggregate, one movement per distinct input, and one atomic stock change.

Each first focused command is expected to FAIL on its named assertion/missing interface. Re-run the identical command after minimal implementation and require PASS with zero warnings before reviewer dispatch.

## CP3-F — Migration, E2E, load, and release gate

### Task 14: Rehearse and document rollback

- [ ] **Step 1:** Run baseline -> CP2 -> CP3 on empty PG16+pgvector.
- [ ] **Step 2:** Run the same on production-shaped fixture; compare rows, Decimal totals, checkpoints, constraints, quarantine and reconciliation.
- [ ] **Step 3:** Decimal writes are not old-client compatible; verify backup/restore and document DB restore + prior app, not app-only rollback.

### Task 15: Hostile E2E and load

- Separate browser contexts cover technician request, wrong facility, operational approval, conversion/pricing, self-approval denial, independent commercial approval, sent confirmation, partial/full receipt, bell/deep-link, duplicate retry, and offline rejection.
- Load covers 100 parallel consumes, 100 receipts, 1,000 outbox events/four workers, and two-tenant attacks; require drift 0, expected conflicts only, error rate <1%, and p95 <750ms in the test environment.

### Task 16: Zero-warning gate

```bash
cd backend
npm run db:generate && npx prisma validate
npx tsc --noEmit && npm run lint -- --max-warnings=0 && npm test && npm run build
cd ../frontend
npm run lint -- --max-warnings=0 && npm test -- --run && npm run build
cd ..
npm run check:raw-sql && npm run check:upsert
npm run check:api-contract && npm run check:ops-security
node scripts/check-i18n-parity.js --strict && npm run check:i18n-leak
npm run test:e2e
git diff --check
```

Scan for warnings, deprecations, unhandled rejections, React `act`, and router warnings. Schema, security, workflow, UX/accessibility, and release reviewers must each report P0=0, P1=0, P2=0 before commit `test(procurement): close cp3 workflow release gate`.
