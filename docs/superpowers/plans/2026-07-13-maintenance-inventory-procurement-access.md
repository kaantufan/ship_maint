# Maintenance, Inventory, Procurement and Access Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make component selection, work-order material consumption, procurement approval, and tenant-user role management coherent, facility-scoped, auditable, race-safe, and discoverable without expanding the product into a full warehouse or generic approval platform.

**Architecture:** Facility assignment becomes the read boundary for operational assets; `PartAssignment` becomes responsibility metadata rather than a hidden visibility ACL. Actual material use is represented by immutable stock movements linked to work-order material lines, while technicians create material requests that managers approve before purchasing converts them to purchase orders. Canonical RBAC roles and dynamic operational ranks are managed and displayed as separate concepts.

**Tech Stack:** Node.js 22.13, TypeScript 5.9, Express 4.18, Prisma 5.9/client 5.22, PostgreSQL 16, React 18, TanStack Query 5, Zustand 4.5, i18next 26, Vitest 3, Playwright.

## Global Constraints

- Do not edit `god-dashboard/`, protected infrastructure files, test infrastructure, `backend/src/middleware/tenantResolver.ts`, or the squashed Prisma baseline migration.
- Add small forward-only migrations above `backend/prisma/migrations/20260710120000_v76_baseline/`; never amend an already applied migration, and rehearse each migration against a production-shaped copy before deployment.
- Every tenant query must use `req.tenantPrisma`; every non-admin operational query must enforce assigned-facility scope.
- RBAC is deny-by-default. `VIEWER` and `REQUESTER` never mutate inventory; no user may change their own canonical role or deactivate the last active tenant admin.
- Every API error uses `{ "error": { "code": "ERROR_CODE", "message": "Human readable message" } }`.
- Every new UI string must exist in all 11 locale files; Turkish copy is reviewed manually.
- Money uses Prisma `Decimal`; material quantities use `Decimal(18,3)` plus an explicit unit.
- Inventory cannot become negative in the first release. An override is intentionally excluded until a separately audited policy exists.
- Stock-changing commands require an idempotency key and optimistic concurrency; retries must not duplicate movements.
- Implementation is split into independently mergeable PRs; no production deploy is part of this plan.

---

## Audit Method and Limits

Three parallel review tracks examined maintenance/inventory, procurement/RBAC, and admin-external blind spots. The audit used static cross-layer contract tracing, targeted Vitest runs, and official competitor help documentation. No source code was changed during the audit.

The database tunnel stayed closed. Therefore the current live role of the reported “primary account,” real SLA usage counts, and production data drift were not inspected. Those are explicit pre-migration evidence gates below, not assumptions hidden under the rug.

Targeted tests run during the audit:

- Maintenance/inventory track: 234 tests passed across service, route, validator, and frontend suites.
- Procurement/RBAC track: 85 tests passed across purchase-order service, personnel route, and RBAC matrix suites.
- Read-only contract probes still reproduced three gaps: missing technician part-assignment UI, missing inventory `expectedVersion`, and SLA `isActive` not persisting.

Passing legacy tests do not disprove the findings: several tests mock layer boundaries or intentionally preserve the broken legacy behavior.

## Executive Verdict

| Reported issue | Verdict | Root cause | Priority |
|---|---|---|---|
| Maintenance form does not show system parts | Confirmed, with two causes | `Part` (maintained component) and `InventoryItem` (consumable stock) are presented as the same idea; technicians are additionally filtered by `PartAssignment`, but the Personnel UI cannot manage that assignment | P1 after security containment |
| SLA configuration is unnecessary | Valid product complaint, not a safe immediate deletion | SLA is universal and prominent but is not integrated into the WO lifecycle; attach/escalation consumers are absent and several API contracts are broken | Hide/deprecate now; usage-gated sunset later |
| “Use two spark plugs and deduct two from stock” | Missing feature with unsafe partial infrastructure | `StockMovement.workOrderId` exists and the detail page is read-only, but there is no quantity entry; maintenance approval blindly deducts BOM defaults and can double-deduct a future usage flow | P1 |
| Who approves purchases and where? | Backend action exists; workflow is incomplete | `MANAGER+` can approve a facility-scoped pending PO only from its detail page; there is no request model, approver assignment, inbox, dashboard count, or notification | P1 |
| Cannot give the primary account manager access; “Technical Manager” appears | Confirmed role/rank contract bug | UI sends `role`, backend silently ignores it and returns 200; Personnel lists only technicians; unauthorized create silently falls back to technician; profile conflates RBAC role with rank | P0/P1 |

## Confirmed Additional Findings

### P0 — contain before feature work

1. `VIEWER`/`REQUESTER` can see cross-facility data through global search and the parts list because only selected roles receive facility filters (`backend/src/routes/search.ts`, `backend/src/routes/parts.ts`).
2. Any authenticated role can call `POST /inventory/:id/movements`; client-supplied work-order/maintenance references are not verified for tenant and facility ownership (`backend/src/routes/inventory.ts`, `backend/src/services/inventoryService.ts`).
3. Maintenance photo read/write/delete routes authenticate but do not authorize against the parent record and assigned facility (`backend/src/routes/maintenance.ts`).
4. A rank-based personnel manager can deactivate or reset a rank-less `ADMIN`, because target canonical role is not compared (`backend/src/routes/personnel.ts`).
5. Personnel update accepts unverified facility/part IDs and can create cross-tenant assignments (`backend/src/routes/personnel.ts`).

### P1 — workflow and integrity gaps

1. Inventory UI never sends mandatory `expectedVersion`, so normal movement submission fails with 400.
2. Inventory stock compare-then-write does not include version/stock in the update predicate; concurrent requests can lose an update.
3. PO receipt links a maintained `Part` indirectly to `InventoryItem` through BOM. Zero matches silently skip stock; multiple matches return an unresolvable 409.
4. PO submit/approve/cancel transitions lack CAS, semantic domain audit, idempotency, rejection reason, and separation of duties.
5. PO detail mutations invalidate only the list query; status/actions can remain stale. `approvedBy` is stored as a string but rendered as an object.
6. The dashboard’s `pendingRequests` is pending maintenance, not procurement.
7. Offline queue types exist, but primary forms do not enqueue. The UI implies offline support that the workflow does not provide.
8. Desktop sidebar, mobile bottom navigation, and command palette use different role/sector visibility rules.

### P2 — usability and accessibility

1. `PARTIALLY_RECEIVED` is missing from the PO detail status flow; the timeline renders all steps inactive.
2. PO cards are clickable `div`s, the More action is inert, hover-only actions fail on touch, and the fixed timeline overflows at 360 px.
3. Maintenance cascade selects do not distinguish loading, API error, “no systems,” “no components,” and “not authorized.”

## Product Decisions Locked by This Plan

1. An `InventoryItem` belongs to one facility inventory. Company-wide rollups are reports, not a shared stock bucket. Legacy rows receive a nullable `facilityId` during migration, are quarantined from operational use, and become usable only after an admin maps them to a facility; every new row requires a facility.
2. Facility assignment controls operational read access. `PartAssignment` means responsibility/specialization and may power “My components,” but it does not hide otherwise accessible components.
3. `Part` is renamed in user-facing copy to “maintained component/equipment”; `InventoryItem` is “stock material/consumable.” Database model names remain unchanged in this release.
4. Stock decreases when a technician explicitly records actual use, not when a WO completes or a maintenance record is approved.
5. A material issue is allowed to an assigned technician on an accessible `IN_PROGRESS` WO and to facility-scoped `MANAGER+`; return is allowed to the issuer or `MANAGER+`. `VIEWER` and `REQUESTER` are always denied.
6. BOM is a suggestion for planned quantities, never proof of actual consumption. Legacy BOM auto-deduction is disabled for migrated/new workflows to prevent double deduction.
7. A technician creates a `MaterialRequest` without supplier or price. A facility manager approves/rejects it; tenant admins are fallback approvers. Purchasing converts approved requests to POs.
8. The requester cannot approve their own request. Rejection requires a reason. No generic visual approval engine is built.
9. Material-request approval is an operational “this material is needed” decision. A converted, priced PO receives a separate commercial approval before sending; the PO creator cannot commercially approve it. The UI names both decisions explicitly so this does not look like the same approval happening twice.
10. SLA data is preserved, but SLA is removed from default Operations navigation and onboarding. It is exposed under Advanced Settings only when explicitly enabled after its core contracts are repaired; every sector, including telecom, remains disabled by default in this release.
11. Stock consumption and approval remain online-only in the first release. Offline WO drafts may continue, but the UI must say that stock-changing actions require a connection.
12. RAG/vector content is never organization-wide. Every embedded document must resolve to one concrete facility, and every vector query filters by both `companyId` and `facilityId`. An unlinked company manual may be stored, but embedding returns `FACILITY_REQUIRED_FOR_EMBEDDING` until it is assigned; legacy null or stale embeddings are quarantined, deterministically backfilled when possible, and otherwise excluded from retrieval.

## Explicit Non-goals

- Reservation, kitting, staging, bin routing, and multi-warehouse transfer orchestration.
- AI stock forecasts or automatic purchase recommendations.
- Generic approval rule builder or amount-threshold designer.
- Deleting SLA tables in the same release.
- Rebuilding the platform admin console or touching the ongoing admin-panel branch.

## Planned File Map

### New backend files

- `backend/src/services/facilityScopeService.ts` — one facility/role scope contract used by routes and services.
- `backend/src/services/personnelAuthorizationService.ts` — canonical-role/rank/self/last-admin authorization.
- `backend/src/services/workOrderMaterialService.ts` — consume/return/query logic and transaction boundary.
- `backend/src/services/materialRequestService.ts` — material request state machine.
- `backend/src/services/procurementAuthorizationService.ts` — approver resolution and transition permission.
- `backend/src/routes/workOrderMaterials.ts` — dedicated material ledger endpoints.
- `backend/src/routes/materialRequests.ts` — request/create/submit/approve/reject/convert endpoints.
- `backend/src/services/__tests__/facilityScopeService.test.ts`
- `backend/src/services/workOrderMaterialService.test.ts`
- `backend/src/services/materialRequestService.test.ts`
- `backend/src/services/personnelAuthorizationService.test.ts`
- `backend/src/routes/workOrderMaterials.test.ts`
- `backend/src/routes/materialRequests.test.ts`
- `backend/prisma/migrations/20260713170000_inventory_scope_and_idempotency/migration.sql`
- `backend/prisma/migrations/20260713180000_work_order_material_ledger/migration.sql`
- `backend/prisma/migrations/20260713190000_procurement_requests/migration.sql`
- `backend/prisma/migrations/20260713200000_sla_progressive_disclosure/migration.sql`

### New frontend files

- `frontend/src/components/work-orders/WorkOrderMaterials.tsx` — planned/used/returned material surface.
- `frontend/src/components/work-orders/MaterialActionModal.tsx` — accessible consume/return modal.
- `frontend/src/pages/MaterialRequests.tsx` — “My requests” and facility approval inbox.
- `frontend/src/pages/MaterialRequestDetail.tsx` — decision, reason, audit, and PO link.
- `frontend/src/pages/AccessManagement.tsx` — canonical tenant-user role and activation surface.
- `frontend/src/services/api/materialRequests.ts`
- `frontend/src/services/api/workOrderMaterials.ts`
- corresponding focused `.test.tsx` files.

### Existing files with major changes

- `backend/prisma/schema.prisma`, `shared/types/index.ts`
- `backend/src/routes/{search,parts,systems,maintenance,inventory,personnel,purchaseOrders,sla,index}.ts`
- `backend/src/services/{inventoryService,maintenanceService,purchaseOrderService,slaService,notificationDispatcher}.ts`
- `backend/src/config/{rbac,sectorPresets}.ts`
- `frontend/src/pages/{Maintenance,Inventory,WorkOrderDetail,PurchaseOrders,PurchaseOrderDetail,Personnel,MyAccount,SLAs}.tsx`
- `frontend/src/components/{SetupChecklist,NotificationBell,BottomNav,WorkOrderCreateModal}.tsx`
- `frontend/src/config/sidebarRegistry.ts`, `frontend/src/lib/paletteCommands.tsx`, `frontend/src/services/queryKeys.ts`
- all files under `frontend/src/i18n/locales/`.

## Delivery Sequence

> **2026-07-14 execution refinement:** CP1 is complete. Tasks 3-12 are superseded for execution detail by three independently reviewed checkpoint plans: [CP2 component and inventory foundation](./2026-07-14-cp2-component-inventory-foundation.md), [CP3 material and procurement workflows](./2026-07-14-cp3-material-procurement-workflows.md), and [CP4 access, SLA, offline, and release](./2026-07-14-cp4-access-sla-offline-release.md). This document remains the audit/decision source; the newer files own exact migration staging, interfaces, test order, reviewer gates, and commits.

The locked execution order is CP2 -> CP3 -> clean admin-branch integration -> CP4. CP2 and CP3 may not be declared complete on mock tests alone; both require PostgreSQL 16 + pgvector migration and concurrency rehearsal. CP4 may not enforce embedding `facilityId NOT NULL` until reconciliation has zero unresolved rows. Every checkpoint requires independent spec and quality reviewers with P0=0, P1=0, and P2=0.

```text
PR-1 Security containment (Tasks 1, 2, and Task 4 inventory authorization)
  -> PR-2 Inventory scope/idempotency + component visibility (remaining Task 4, then Task 3)
  -> PR-3 Material ledger schema/service
  -> PR-4 Work-order material UX
  -> PR-5 Procurement schema/state machine
  -> PR-6 Approval inbox/notifications/receipt
  -> PR-7 Tenant access management
  -> PR-8 SLA progressive disclosure
  -> PR-9 Navigation/offline/mobile/a11y and release gate
```

PR-1 is a release blocker and closes all five P0 findings before any new feature flag is enabled. Material ledger work depends on inventory scope/idempotency. Approval UX depends on the procurement state machine. Access Management and SLA are independent release trains; they must not block the material/procurement pilots. Access Management must be rebased after the active admin-panel branch is merged if shared routing/sidebar files conflict; it still must not edit `god-dashboard/`.

---

### Task 1: Contain cross-facility and parent-reference authorization gaps

**Files:**
- Create: `backend/src/services/facilityScopeService.ts`
- Create: `backend/src/services/__tests__/facilityScopeService.test.ts`
- Create: `backend/src/audits/documentEmbeddingScopeReconciliation.ts`
- Create: `backend/src/audits/documentEmbeddingScopeReconciliation.test.ts`
- Create: `backend/src/audits/documentEmbeddingScopeCli.ts`
- Create: `backend/src/audits/documentEmbeddingScopeCli.test.ts`
- Create: `backend/scripts/reconcile-document-embedding-scopes.ts`
- Create: `backend/src/middleware/protectedUploads.ts`
- Create: `backend/src/middleware/protectedUploads.test.ts`
- Create: `backend/src/routes/aiEmbeddingScope.test.ts`
- Create: `backend/src/routes/manualMediaContainment.test.ts`
- Create: `backend/src/queues/documentRequeue.test.ts`
- Create: `backend/src/services/storageService.s3.test.ts`
- Create: `backend/src/utils/protectedStorage.ts`
- Create: `backend/src/workers/documentWorker.test.ts`
- Create: `frontend/src/utils/protectedMediaCache.ts`
- Create: `frontend/src/utils/protectedMediaCache.test.ts`
- Modify: `backend/src/routes/search.ts`
- Modify: `backend/src/routes/parts.ts`
- Modify: `backend/src/routes/systems.ts`
- Modify: `backend/src/routes/maintenance.ts`
- Modify: `backend/src/routes/dashboard.ts`
- Modify: `backend/src/routes/bom.ts`
- Modify: `backend/src/routes/ai.ts`
- Modify: `backend/src/routes/manuals.ts`
- Modify: `backend/src/services/ai/ragPipeline.ts`
- Modify: `backend/src/utils/vectorSearch.ts`
- Modify: `backend/src/workers/documentWorker.ts`
- Modify: `backend/src/services/workOrderService.ts`
- Modify: `backend/src/queues/index.ts`
- Modify: `backend/src/routes/documents.ts`
- Modify: `backend/src/services/storageService.ts`
- Modify: `backend/src/index.ts`
- Modify: `frontend/vite.config.ts`
- Test: `backend/src/__tests__/integration/facility-isolation.test.ts`

**Interfaces:**
- Produces: `getAccessibleFacilityIds(db, user): Promise<string[] | null>` where `null` means tenant-wide admin access.
- Produces: `assertEntityFacilityAccess(db, user, facilityId): Promise<void>` throwing `FACILITY_ACCESS_DENIED`.
- Produces: `resolveMaintenanceParent(db, user, maintenanceRecordId, mode): Promise<AuthorizedMaintenanceRecord>`.

- [ ] **Step 1: Write failing role × facility tests.** Cover `ADMIN`, assigned/unassigned `MANAGER`, `TECHNICIAN`, `VIEWER`, and `REQUESTER` against global-search work-order/facility/component/personnel results, parts/systems/BOM lists, inventory/dashboard summaries, and photo GET/upload/update/delete. Include a foreign-tenant UUID and prove both 404/403 behavior and absence of metadata in the response.
- [ ] **Step 2: Run the focused tests and capture the expected failures.** Run `cd backend && npx vitest run src/services/__tests__/facilityScopeService.test.ts src/__tests__/integration/facility-isolation.test.ts`; expect failures for VIEWER/REQUESTER list scope and photo parent authorization.
- [ ] **Step 3: Implement one deny-by-default scope helper.** Admin roles return `null`; every other role resolves active `FacilityAssignment` IDs. Reject missing, deleted, inactive, foreign-company, and unassigned facilities with the standard error envelope.
- [ ] **Step 4: Replace route-specific role checks with the helper.** Apply the same `facilityId: { in: ids }` or nested facility predicate to search, personnel search results, parts, systems, BOM, maintenance records, inventory/dashboard data, and photo parent loading. BOM access requires the parent component and inventory item to belong to the same accessible facility. Do not fetch a parent globally and authorize afterward.
- [ ] **Step 5: Enforce the photo action matrix.** Assigned-facility users may read. Upload/caption/delete require record ownership or `MAINTENANCE_MANAGE`; `VIEWER`/`REQUESTER` always receive 403; `APPROVED` records are immutable for every non-admin action.
- [ ] **Step 6: Add file compensation tests.** If photo storage succeeds but DB insert fails, remove the stored object; if storage delete fails, retain the DB row and return a retryable error.
- [ ] **Step 7: Verify all affected routes.** Run the focused tests, `npm run check:raw-sql`, `npm run check:upsert`, backend typecheck, and lint.
- [ ] **Step 7a: Enforce concrete facility scope across the document-to-RAG lifecycle.** Every embed entrypoint resolves the document's canonical facility from its direct or system/part/maintenance/work-order parent graph. A linked-but-unresolved, conflicting, inaccessible, or foreign parent fails with `403 FACILITY_FORBIDDEN`; only a genuinely unlinked organization-wide document returns `409 FACILITY_REQUIRED_FOR_EMBEDDING`. The worker repeats canonical resolution under parent/document locks after external extraction and embedding work, then replaces all chunks atomically. Vector utilities require `facilityId` in both TypeScript and runtime and never treat `NULL` as tenant-wide. Manual or work-order facility moves update or quarantine linked embeddings and schedule a repeatable re-embed with stable `doc-<documentId>` identity: active jobs dedupe, terminal jobs are removed and re-added, and unknown/racing state fails closed.
- [ ] **Step 7b: Audit and reconcile legacy embedding scope without destructive defaults.** The audit classifies concrete, stale, null, detached, ambiguous, inactive-facility, and cross-tenant records. The CLI is dry-run by default; mutation requires both `--apply` and `--confirm-company-id`, remains tenant-scoped, updates deterministic stale scopes, quarantines unsafe rows from retrieval, and can requeue a document even when an older BullMQ job with the same document ID is terminal. Unit tests cover idempotent reruns and terminal-job replacement. Production execution is a separately approved operation.
- [ ] **Step 8: Commit.** `git commit -m "fix(security): enforce facility scope on operational reads"`.

### Task 2: Harden personnel authorization before exposing role editing

**Files:**
- Create: `backend/src/services/personnelAuthorizationService.ts`
- Create: `backend/src/services/personnelAuthorizationService.test.ts`
- Modify: `backend/src/routes/personnel.ts`
- Modify: `backend/src/config/rbac.ts`
- Modify: `backend/src/services/authService.ts`
- Modify: `backend/src/services/cacheInvalidator.ts`
- Modify: `backend/src/middleware/auth.ts`
- Modify: `backend/src/socket/socketServer.ts`
- Test: `backend/src/routes/personnel.test.ts`

**Interfaces:**
- Produces: `authorizeTenantUserChanges(db, actor, target, changes: TenantUserChangeSet): Promise<AuthorizedTenantUserChangeSet>`; every changed field is authorized together so mixed payloads cannot smuggle a security mutation.
- Produces: `validateAssignmentTargets(db, companyId, facilityIds, partIds): Promise<void>`.
- `TenantUserChangeSet` distinguishes `ROLE`, `ACTIVATION`, `STATUS`, `PASSWORD_RESET`, `RANK`, `FACILITY_ASSIGNMENT`, `PART_ASSIGNMENT`, and `DELETE/RESTORE`; unknown/mixed unauthorized fields reject the whole request.

- [ ] **Step 1: Write failing authorization tests.** Include rank-manager versus rank-less admin, self role change in both directions, self-deactivation, last-admin demotion/deactivation/delete/status change, manager reset-admin-password, mixed `rank+isActive` and `assignment+role` payloads, peer ADMIN management, tenant `SUPER_ADMIN` target/assignment, two admins concurrently demoting each other, and foreign facility/part IDs.
- [ ] **Step 2: Prove current failures.** Run `cd backend && npx vitest run src/services/personnelAuthorizationService.test.ts src/routes/personnel.test.ts`; expect the rank-less admin and cross-tenant assignment cases to fail.
- [ ] **Step 3: Implement the explicit actor matrix.** Tenant `ADMIN` may create/promote another user up to peer `ADMIN`, manage a different peer admin subject to last-admin protection, and manage lower roles. Tenant access routes cannot create, target, or modify tenant `SUPER_ADMIN` and can never create platform `AdminRole` identities. `MANAGER/TECHNICIAN` rank delegation may manage only lower operational rank/assignments inside facilities they manage and never canonical role, status, activation, password, delete, or restore.
- [ ] **Step 4: Protect the last tenant admin transactionally.** Count only active tenant `ADMIN` rows, not platform or `SUPER_ADMIN` identities. Acquire a company-scoped PostgreSQL transaction advisory lock before count+mutation; a concurrent second request returns `409 LAST_ACTIVE_ADMIN_REQUIRED`. Keep the raw SQL company-scoped and `check:raw-sql` compliant.
- [ ] **Step 5: Validate assignment IDs before destructive replacement.** Query all supplied facilities/parts through tenant Prisma, confirm count equality, part→system→facility membership, and that the actor is authorized to manage every target facility; then replace assignments in one transaction. Invalid input must leave existing assignments untouched.
- [ ] **Step 6: Route every personnel mutation through the same policy.** Cover create/soft-delete restore, update, approve/bulk-approve, delete/bulk-delete, restore, reset-password, resend-confirmation, and inline update. Remove global `rawPrisma` restore writes and keep assignment deletion/recreation inside the tenant transaction.
- [ ] **Step 7: Replace plaintext password reset.** Generate a one-time expiring reset link; never return, log, or email a plaintext password. Role/activation/password changes write semantic access audit, revoke refresh/device sessions, publish multi-node auth-cache invalidation, and disconnect/re-authorize open sockets.
- [ ] **Step 8: Remove silent role fallback.** Unknown or unauthorized roles return `400 INVALID_ROLE` or `403 ROLE_ASSIGNMENT_FORBIDDEN`; successful create/update responses include canonical `role` and `rank` separately.
- [ ] **Step 9: Run security and RBAC gates.** Run personnel/auth tests, `src/__tests__/integration/rbac-matrix.test.ts`, `npm run verify:security`, typecheck, lint, raw-SQL and upsert checks.
- [ ] **Step 10: Commit.** `git commit -m "fix(rbac): secure tenant user administration"`.

### Task 3: Standardize component visibility and fix domain terminology

**Files:**
- Modify: `backend/src/routes/parts.ts`
- Modify: `backend/src/services/maintenanceService.ts`
- Modify: `backend/src/services/workOrderService.ts`
- Modify: `backend/src/routes/bom.ts`
- Modify: `frontend/src/pages/Maintenance.tsx`
- Modify: `frontend/src/components/WorkOrderCreateModal.tsx`
- Modify: `frontend/src/components/SetupChecklist.tsx`
- Modify: `frontend/src/pages/Personnel.tsx`
- Test: `backend/src/services/maintenanceService.test.ts`
- Test: `backend/src/services/workOrderService.test.ts`
- Create: `backend/src/routes/parts.test.ts`
- Create: `backend/src/routes/bom.test.ts`
- Test: `frontend/src/pages/Maintenance.test.tsx`
- Test: `frontend/src/components/WorkOrderCreateModal.test.tsx`
- Create: `frontend/src/pages/Personnel.test.tsx`
- Test: `frontend/src/components/SetupChecklist.test.tsx`

**Interfaces:**
- Consumes: Task 1 facility scope and Task 2 assignment validation.
- Produces: `/parts?facilityId=&systemId=&responsibility=mine|all` with facility scope always applied.

- [ ] **Step 1: Write failing visibility-contract tests.** An assigned technician with no `PartAssignment` must see all non-deleted components in the assigned facility; `responsibility=mine` returns only assigned components; every non-admin is denied outside assigned facilities.
- [ ] **Step 2: Remove `PartAssignment` as a hidden read ACL.** Maintenance create and WO create validate facility/system/component nesting and facility access. Keep `PartAssignment` only for responsibility filters and workload assignment.
- [ ] **Step 3: Make cascade state explicit.** Maintenance and WO forms separately render loading, load failure with retry, no systems, no components, and permission-denied states. Clear system/component values when facility changes and component when system changes.
- [ ] **Step 4: Separate user-facing nouns.** Use i18n keys for “Maintained component” and “Stock material”; update onboarding so creating a maintained component links to `/facilities` unless an active facility ID is available, while stock setup links to `/inventory`. Do not invent a second checklist completion state until dashboard exposes a real facility-scoped inventory count.
- [ ] **Step 5: Keep responsibility management discoverable.** Personnel may optionally assign component responsibility after facility selection, but copy states that this does not grant/revoke facility access.
- [ ] **Step 6: Enforce BOM facility integrity.** BOM reads require parent component access; create/update requires component and inventory item in the same facility. Cross-facility or unmapped legacy inventory returns a standard error and never exposes stock levels.
- [ ] **Step 7: Run backend/frontend focused tests and all i18n gates.** Include strict parity, key existence, and sector leak checks.
- [ ] **Step 8: Commit.** `git commit -m "fix(maintenance): align component visibility with facility access"`.

### Task 4: Repair and restrict the generic inventory movement contract

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20260713170000_inventory_scope_and_idempotency/migration.sql`
- Modify: `backend/src/routes/inventory.ts`
- Modify: `backend/src/services/inventoryService.ts`
- Modify: `backend/src/middleware/validators.ts`
- Modify: `frontend/src/pages/Inventory.tsx`
- Create: `backend/src/routes/inventory.test.ts`
- Test: `backend/src/services/inventoryService.test.ts`
- Create: `frontend/src/pages/Inventory.test.tsx`

**Interfaces:**
- Produces: `recordInventoryAdjustment(db, itemId, { type, quantity, reason, expectedVersion, idempotencyKey }, actor)` for admin adjustments only.
- Produces: `InventoryCommand` as the one-row-per-command idempotency record; one command can own multiple movements in later tasks.
- Produces: `GET /inventory/capabilities` with `{ view, adjust, assignLegacyFacility }`.
- Generic adjustment input no longer accepts client-supplied `workOrderId` or `maintenanceRecordId`.

- [ ] **Step 1: Write failing contract/RBAC tests.** `VIEWER`, `REQUESTER`, `TECHNICIAN`, and unqualified `MANAGER` receive 403 for mutations; inventory list/detail/movement history is assigned-facility scoped; unknown fields are rejected; missing version/key is 400; stale version is 409; foreign-facility item is hidden.
- [ ] **Step 2: Ship the P0 role hotfix independently.** Put an explicit deny-by-default admin/capability guard on the movement route and matching UI control before the schema feature work. This step belongs in PR-1 and must not wait for facility/idempotency migration.
- [ ] **Step 3: Define adjustment semantics.** Public commands are `RESTOCK(quantity)`, `REMOVE(quantity)`, and `COUNT_CORRECTION(newQuantity)`. `COUNT_CORRECTION` stores movement delta as `newQuantity - oldQuantity`; remove/correction require a non-empty reason. Reject legacy `TRANSFER` at the API because paired warehouse transfer is out of scope.
- [ ] **Step 4: Add atomic CAS.** Use conditional `updateMany` with `id`, `version: expectedVersion`, and for REMOVE `currentStock >= quantity`; increment/decrement stock and version instead of writing a stale absolute value. Count correction uses the same version predicate. Create immutable command/movement/audit rows in the same transaction.
- [ ] **Step 5: Add persisted command idempotency.** Create `InventoryCommand(companyId, idempotencyKey, payloadHash, status, result)` with a compound unique key and link movements by `commandId`. Same key/same payload returns the stored result; same key/different payload returns `409 IDEMPOTENCY_KEY_REUSED`; a batch command may link multiple movements without violating uniqueness.
- [ ] **Step 6: Add facility ownership without guessing legacy data.** Add nullable `InventoryItem.facilityId` plus FK/index and facility-scoped part-number uniqueness for non-null part numbers. Add `StockMovement.facilityId` as an immutable facility snapshot, nullable only for quarantined legacy history. New create/update/movement requests require a same-tenant facility. Existing null rows are admin-only, cannot be adjusted/consumed/received, and appear in an “Unassigned legacy stock” mapping view; single-facility tenants and deterministic single-facility BOM usage may be backfilled automatically, while zero/multi-facility cases require explicit admin mapping or item split. Once an item has movements, facility changes are blocked; an audited stock transfer/split is a later feature.
- [ ] **Step 7: Fix the frontend payload.** Movement modal state stores item `version`, generates a UUID idempotency key per submit, disables double submit, and refetches on `409 INVENTORY_VERSION_CONFLICT`. Inventory create/edit includes a required facility and the legacy mapping action.
- [ ] **Step 8: Keep UI and API permissions identical.** Only users returned by `GET /inventory/capabilities` with `adjust=true` see adjustment controls; direct URL/API negative tests remain authoritative.
- [ ] **Step 9: Run focused tests, typecheck, lint, and security gates.** Add a real PostgreSQL two-request integration test; mocks alone are insufficient for concurrency.
- [ ] **Step 10: Commit.** `git commit -m "fix(inventory): scope and serialize stock movements"`.

### Task 5: Add the work-order material ledger schema

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20260713180000_work_order_material_ledger/migration.sql`
- Modify: `shared/types/index.ts`
- Modify: `backend/prisma/data-migration.ts`
- Modify: `backend/src/middleware/validators.ts`
- Modify: `backend/src/services/inventoryService.ts`
- Modify: `backend/src/services/reporting/reportEngine.ts`
- Modify: `backend/src/routes/reports.ts`
- Modify: `backend/src/routes/dashboard.ts`
- Modify: `frontend/src/pages/Inventory.tsx`
- Modify: `frontend/src/pages/FacilityDetail.tsx`
- Test: `backend/src/__tests__/schema-sync.test.ts`

**Interfaces:**
- Produces: `WorkOrderMaterialLine` with aggregate `issuedQuantity`, `returnedQuantity`, `unit`, `version`, snapshots, and unique `(companyId, workOrderId, inventoryItemId)`.
- Consumes: Task 4 `InventoryCommand` and facility ownership.
- Extends: `StockMovement` with immutable `facilityId` snapshot plus explicit `workOrderMaterialLineId`, optional `reversalOfId`, and `commandId` relations; no polymorphic `sourceId` pretending to be a foreign key.
- Produces: `InventoryBalanceCheckpoint(itemId, openingStock, capturedAt)` so reconciliation starts from a known migration cutoff.
- Produces enum: `StockMovementSource = LEGACY | LEGACY_MAINTENANCE_BOM | ADJUSTMENT | WORK_ORDER_USE | WORK_ORDER_RETURN | PURCHASE_RECEIPT` while preserving the original IN/OUT/ADJUSTMENT movement type.

- [ ] **Step 1: Write schema assertions before migration.** Assert aggregate-line uniqueness and indexes, command-to-many-movements, explicit line/reversal relations, and `Restrict/NoAction` deletion for inventory/ledger/audit relations. Inventory items with history use soft delete; hard delete must not cascade away movements.
- [ ] **Step 2: Extend Prisma schema without editing the baseline.** Convert `InventoryItem.currentStock/minimumStock`, `StockMovement.quantity/previousStock/newStock`, and `BillOfMaterial.quantity` from `Int` to `Decimal @db.Decimal(18, 3)` using explicit casts. Material lines use the same precision. Store item name/SKU/unit snapshots so history survives catalog edits.
- [ ] **Step 3: Lock the Decimal API contract.** Quantities cross JSON as canonical decimal strings, accept only values `> 0` with scale at most 3, preserve units, and never pass through JavaScript floating-point arithmetic. Update validators, shared types, form input `step="0.001"`, formatters, report sums, and tests.
- [ ] **Step 4: Write an idempotent forward migration.** Create enums/tables/indexes/constraints with explicit names. Classify existing BOM-generated movements as `LEGACY_MAINTENANCE_BOM` where evidence is deterministic and all others as `LEGACY`; do not rewrite their original movement type. Capture an opening balance checkpoint per item before new ledger commands.
- [ ] **Step 5: Define legacy behavior.** Existing movements remain historical; do not synthesize material lines from ambiguous records. Quarantined inventory is excluded from facility reports and operational selectors but included in an admin reconciliation report.
- [ ] **Step 6: Update reporting scope.** Dashboard and reports aggregate assigned-facility inventory for non-admins and tenant rollups for admins; validate Decimal sums and quarantine counts.
- [ ] **Step 7: Generate and validate Prisma client.** Run `cd backend && npm run db:generate && npx prisma validate`; apply migration with `prisma migrate deploy` to an empty DB and a baseline+production-shaped fixture DB, then compare row counts, checkpoints, constraints, and report totals.
- [ ] **Step 8: Commit.** `git commit -m "feat(inventory): add work order material ledger schema"`.

### Task 6: Implement atomic consume and return commands

**Files:**
- Create: `backend/src/services/workOrderMaterialService.ts`
- Create: `backend/src/services/workOrderMaterialService.test.ts`
- Create: `backend/src/routes/workOrderMaterials.ts`
- Create: `backend/src/routes/workOrderMaterials.test.ts`
- Modify: `backend/src/routes/index.ts`
- Modify: `backend/src/routes/inventory.ts`
- Modify: `backend/src/middleware/validators.ts`
- Modify: `backend/src/services/maintenanceService.ts`

**Interfaces:**
- Produces: `consumeMaterials(db, actor, workOrderId, command): Promise<MaterialCommandResult>`.
- Produces: `returnMaterial(db, actor, workOrderId, lineId, command): Promise<MaterialCommandResult>`.
- Consume command: `{ expectedWorkOrderVersion, idempotencyKey, lines: [{ inventoryItemId, quantity: DecimalString, expectedInventoryVersion }] }`.
- Return command: `{ quantity: DecimalString, expectedLineVersion, expectedInventoryVersion, expectedWorkOrderVersion, idempotencyKey, originalIssueMovementId, reason? }`.
- Produces: `GET /work-orders/:id/materials`, `GET /work-orders/:id/material-suggestions`, and debounced/paginated `GET /inventory?facilityId=&q=&cursor=` returning only `id,name,partNumber,unit,available,version`.

- [ ] **Step 1: Write state, permission, and atomicity tests.** Cover assigned/unassigned technician, `IN_PROGRESS` versus closed WO, foreign tenant/facility/item, insufficient stock, stale item/WO/line, duplicate key, changed payload, duplicate items in one batch, maximum batch size, batch rollback, consume→partial return, issuer versus another technician, manager correction after completion, unit mismatch, and return greater than the original issue’s remaining returnable quantity.
- [ ] **Step 2: Implement parent-first authorization.** Load the WO through tenant+facility scope, require assigned technician or `MANAGER+`, and verify every inventory item belongs to the same facility.
- [ ] **Step 3: Validate commands before locking.** Reject unknown fields, invalid UUID/key, duplicate inventory IDs, batch size above 50, non-positive/scale-above-3 quantities, unit mismatch, and unmapped inventory. Sort unique inventory IDs before writes to prevent inverse-order deadlocks.
- [ ] **Step 4: Implement the transaction.** Conditional WO update includes `id`, `status=IN_PROGRESS`, and `version=expectedWorkOrderVersion`; each inventory decrement includes item version and sufficient stock; material aggregate upsert uses its compound unique key; command, movements, aggregate, WO audit, and versions commit together. Retry PostgreSQL serialization/deadlock errors at most twice with jitter.
- [ ] **Step 5: Make return compensating, never destructive.** Link the return to `originalIssueMovementId`, verify its issuer and remaining returnable quantity, conditional-increment inventory, increment aggregate returned quantity, and retain the original issue. Technician returns are allowed only while `IN_PROGRESS`; `MANAGER+` may correct a completed WO with a required reason. Net-used WO cancel/delete is blocked until an audited return or disposition is recorded.
- [ ] **Step 6: Make status derived.** Do not persist a material status enum. Derive `netUsed = issuedQuantity - returnedQuantity` and display planned suggestion, over-plan, partially returned, and fully returned states from quantities. Actual use may exceed the BOM suggestion if stock and authorization checks pass.
- [ ] **Step 7: Disable BOM auto-deduction at cutover.** After the feature flag cutover, no new maintenance approval—standalone or WO-linked, with or without ledger lines—creates stock movements. BOM remains a suggestion; add regression coverage for empty-ledger and standalone maintenance so stock never deducts implicitly.
- [ ] **Step 8: Add deterministic errors.** Distinguish `INSUFFICIENT_STOCK`, `INVENTORY_VERSION_CONFLICT`, `WORK_ORDER_VERSION_CONFLICT`, `WORK_ORDER_STATE_CONFLICT`, `MATERIAL_LINE_VERSION_CONFLICT`, `MATERIAL_RETURN_EXCEEDS_USE`, and `IDEMPOTENCY_KEY_REUSED`.
- [ ] **Step 9: Implement authorized reads.** Material aggregate, transient BOM suggestions, and inventory catalog all load the WO/facility parent first. The catalog is facility-scoped, paginated, and exposes no supplier/cost data to roles lacking cost permission.
- [ ] **Step 10: Run a real PostgreSQL concurrency suite.** Two parallel consumes against the same version must yield one success/one conflict or two serialized correct deductions; inverse-order batches must not deadlock permanently; never a lost update.
- [ ] **Step 11: Commit.** `git commit -m "feat(work-orders): record atomic material consumption"`.

### Task 7: Add work-order material UX

**Files:**
- Create: `frontend/src/services/api/workOrderMaterials.ts`
- Create: `frontend/src/components/work-orders/WorkOrderMaterials.tsx`
- Create: `frontend/src/components/work-orders/MaterialActionModal.tsx`
- Create: `frontend/src/components/work-orders/WorkOrderMaterials.test.tsx`
- Modify: `frontend/src/pages/WorkOrderDetail.tsx`
- Modify: `frontend/src/services/queryKeys.ts`

**Interfaces:**
- Consumes: Task 6 commands and material-line query.
- Produces query keys: `workOrderMaterials.list(workOrderId)`, `inventory.catalog(facilityId, query)`, `inventory.item(itemId)`, and `dashboard.summary(facilityId)`; invalidation uses only keys actually defined here or already present.

- [ ] **Step 1: Write interaction tests.** Cover paginated BOM/catalog loading/error/empty, unit and available stock, over-plan actual use, partial return, wrong-issuer return, double-submit prevention, stale refetch, insufficient stock, online-only state, reload after an uncertain timeout, keyboard focus restore, and 360×800 layout.
- [ ] **Step 2: Render suggestion versus actual separately.** BOM data is a transient suggestion and actual quantity is editable; the UI labels stock as available and never claims consumption until the command succeeds. Fold the existing read-only `stockMovements` “Materials Used” block into this component as a clearly marked legacy history instead of rendering two competing sections.
- [ ] **Step 3: Implement one-handed mobile actions.** Use semantic buttons, 44×44 targets, visible focus, non-hover actions, a scroll-safe modal/bottom sheet, and text+icon status.
- [ ] **Step 4: Handle retries safely across reloads.** Persist pending command key plus payload hash in session storage and expose a server command-by-key result lookup. Keep the same key after timeout/unmount/reload; generate a new key only after a definitive response or the user changes the payload.
- [ ] **Step 5: Refresh every affected cache.** On success invalidate material lines, WO detail, inventory list/detail, dashboard low-stock, and maintenance detail where applicable.
- [ ] **Step 6: Run frontend tests, build, lint, i18n parity/leak, and Playwright at 360×800, 390×844, and 1440×900.**
- [ ] **Step 7: Commit.** `git commit -m "feat(work-orders): add actual material usage workflow"`.

### Task 8: Add material requests and harden procurement state transitions

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20260713190000_procurement_requests/migration.sql`
- Create: `backend/src/services/materialRequestService.ts`
- Create: `backend/src/services/procurementAuthorizationService.ts`
- Create: `backend/src/services/procurementCommandService.ts`
- Create: `backend/src/services/materialRequestService.test.ts`
- Create: `backend/src/routes/materialRequests.ts`
- Create: `backend/src/routes/materialRequests.test.ts`
- Modify: `backend/src/services/purchaseOrderService.ts`
- Modify: `backend/src/routes/purchaseOrders.ts`

**Interfaces:**
- Produces: `MaterialRequest`, `MaterialRequestItem`, `ProcurementAudit`, `ProcurementCommand`, and `NotificationOutbox` with unique domain-event/recipient/channel delivery keys.
- Produces request statuses `DRAFT | PENDING_APPROVAL | APPROVED | REJECTED | CONVERTED | CANCELLED` and adds PO `REJECTED`.
- Produces: `resolveProcurementApprovers(db, request): Promise<User[]>`.
- Produces: `transitionMaterialRequest(db, actor, id, { expectedVersion, transition, reason?, idempotencyKey }): Promise<MaterialRequest>` and equivalent PO transition command.

- [ ] **Step 1: Write the explicit request state table.** `DRAFT→PENDING_APPROVAL` requires creator, at least one item, and an eligible approver; `PENDING_APPROVAL→APPROVED|REJECTED` requires an eligible non-requester approver and rejection reason; requester may withdraw `PENDING_APPROVAL→CANCELLED`; creator may revise `REJECTED→DRAFT`; `APPROVED→CONVERTED` creates exactly one PO in the same transaction; `CONVERTED/CANCELLED` are terminal.
- [ ] **Step 2: Write the explicit PO state table.** `DRAFT→PENDING_APPROVAL`; `PENDING_APPROVAL→APPROVED|REJECTED`; `REJECTED→DRAFT` for commercial revision; `APPROVED→SENT`; receipt command drives `SENT|PARTIALLY_RECEIVED→PARTIALLY_RECEIVED|RECEIVED`; cancel is allowed only before any receipt; `RECEIVED/CANCELLED` are terminal. Rejection has actor/time/reason and PO creator/submitter cannot approve without an ADMIN override reason and semantic audit.
- [ ] **Step 3: Add request/command/audit/outbox schema.** Store requester, a real facility FK, optional WO, required-by date, reason, item snapshots, decision actor/time/reason, version, and unique request→PO relation. `ProcurementCommand` owns idempotency key/payload hash/result. `NotificationOutbox` stores event ID, recipient, channel, payload, lease, attempts, next attempt, sent/dead-letter timestamps with unique `(domainEventId, recipientId, channel)`. Extend notification enums for every event named in Task 9. Add real facility/inventory relations, creator/submitter/approver/rejector fields and version/audit to PO; convert PO money to `Decimal` and quantities to `Decimal(18,3)` with explicit casts.
- [ ] **Step 4: Implement approver resolution.** Active facility-assigned `MANAGER` users are primary approvers; active tenant `ADMIN` users are fallback recipients only when no eligible manager exists, while retaining emergency approval permission. Exclude requester/PO creator/submitter and all foreign/inactive/deleted users. Generic `rank.canApprove` and department labels are not authorization. If none remain, submit returns `409 NO_ELIGIBLE_APPROVER`.
- [ ] **Step 5: Lock the visibility and conversion matrix.** `TECHNICIAN` sees/creates own facility requests; eligible manager sees pending/all in assigned facilities; `ADMIN` sees tenant requests; `VIEWER/REQUESTER` cannot mutate. For MVP, facility-scoped `MANAGER+` may convert approved requests and see commercial costs; lower roles never receive supplier/cost fields.
- [ ] **Step 6: Implement CAS plus idempotency.** State ownership lives only in services; remove route prechecks. Use `{ id,status,version }`, increment version, and write command/audit/outbox in one transaction. Same key/same hash returns the first result; changed hash conflicts. Request conversion, PO creation, request `CONVERTED`, and audit are atomic. Freeze request items after submit and PO commercial fields after PO submit.
- [ ] **Step 7: Separate operational and commercial approval in copy and audit.** Technicians enter material/quantity/need date/reason/WO. Converter enters supplier, unit price, tax, and terms; the priced PO then requires commercial approval by someone other than creator/submitter.
- [ ] **Step 8: Run migration preflight.** Report orphan/cross-tenant facility references, invalid legacy approver IDs, NaN/Infinity/rounding cases, and legacy PO `partId` rows with zero/multiple inventory mappings. Require explicit mapping or audited non-stock confirmation; never silently classify them as one-off.
- [ ] **Step 9: Migrate legacy PO approvers safely.** Convert valid same-tenant user IDs to `approvedById`; preserve invalid strings as immutable legacy snapshots. Smoke the previous app build against the expanded schema/enum before rollout and do not drop historical actor text.
- [ ] **Step 10: Run service/route/state/concurrency tests and Prisma gates.**
- [ ] **Step 11: Commit.** `git commit -m "feat(procurement): add material request approval workflow"`.

### Task 9: Build approval inbox, notifications, and reliable receipt

**Files:**
- Create: `frontend/src/pages/MaterialRequests.tsx`
- Create: `frontend/src/pages/MaterialRequestDetail.tsx`
- Create: `frontend/src/services/api/materialRequests.ts`
- Modify: `backend/src/services/notificationDispatcher.ts`
- Modify: `backend/src/services/materialRequestService.ts`
- Modify: `backend/src/templates/emailTemplates.ts`
- Modify: `backend/src/routes/notificationPreferences.ts`
- Modify: `backend/src/services/purchaseOrderService.ts`
- Create: `backend/src/services/notificationOutboxService.ts`
- Create: `backend/src/workers/notificationOutboxWorker.ts`
- Create: `backend/src/workers/notificationOutboxWorker.test.ts`
- Modify: `backend/src/workers/index.ts`
- Modify: `backend/src/queues/index.ts`
- Modify: `backend/src/routes/dashboard.ts`
- Modify: `frontend/src/components/NotificationBell.tsx`
- Modify: `frontend/src/pages/Dashboard.tsx`
- Modify: `frontend/src/pages/PurchaseOrders.tsx`
- Modify: `frontend/src/pages/PurchaseOrderDetail.tsx`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/config/sidebarRegistry.ts`
- Modify: `frontend/src/services/queryKeys.ts`

**Interfaces:**
- Produces notification types: `MATERIAL_REQUEST_SUBMITTED`, `MATERIAL_REQUEST_APPROVED`, `MATERIAL_REQUEST_REJECTED`, `MATERIAL_REQUEST_CANCELLED`, `PURCHASE_ORDER_PENDING_APPROVAL`, `PURCHASE_ORDER_APPROVED`, `PURCHASE_ORDER_REJECTED`, `PURCHASE_ORDER_CANCELLED`, `PURCHASE_ORDER_RECEIVED`.
- Notification `actionUrl` accepts only same-app relative paths beginning with `/` and rejects protocol-relative `//` paths.
- Receipt command: `{ idempotencyKey, expectedPurchaseOrderVersion, items: [{ purchaseOrderItemId, quantity: DecimalString, expectedReceivedQuantity: DecimalString, expectedInventoryVersion? }] }`.

- [ ] **Step 1: Write recipient and deep-link tests.** Request submit goes only to resolved operational approvers; request outcome/cancel goes to requester; PO submit goes only to commercial approvers; PO outcome goes to creator/submitter and linked requester; receipt goes to linked requester. Duplicate transitions do not duplicate outbox rows; external action URLs never navigate. Never reuse the broad `dispatchToFacilityAdmins` helper.
- [ ] **Step 2: Persist domain change and outbox atomically.** Material-request and PO services write transition, audit, command, and outbox rows in one transaction. The worker leases rows, uses bounded exponential backoff, records attempts/dead-letter state, and deduplicates in-app notification by domain event. Email is honestly at-least-once unless provider idempotency exists; crash-before/after-send tests assert duplicate suppression where possible rather than impossible exactly-once delivery.
- [ ] **Step 3: Make notification policy exhaustive.** Unknown types fail fast instead of falling back to `SYSTEM_ALERT`. No-preference behavior is consistent between dispatcher and preference API: in-app defaults on, procurement email defaults off until explicitly enabled.
- [ ] **Step 4: Add a discoverable inbox.** Mount routes in `App.tsx` and shared navigation. Procurement page has URL-backed `?view=pending-approval`, “My requests,” and “Purchase orders” tabs; dashboard count includes only facility-scoped requests/POs the actor can actually approve and links directly to that view.
- [ ] **Step 5: Make the bell actionable.** Clicking a notification marks it read, closes the panel, and navigates only to a validated relative URL. Keep visible mobile actions and keyboard semantics.
- [ ] **Step 6: Link PO items directly to inventory.** `PurchaseOrderItem.inventoryItemId` is the normal path; explicit one-off text items can advance receipt without changing stock. Legacy null mappings require explicit inventory mapping or an audited “non-stock item” confirmation; BOM is never the receipt bridge.
- [ ] **Step 7: Make receipt idempotent and atomic.** Facility-scoped `MANAGER+` may receive. Reject duplicate item IDs, over-receipt, stale PO/item/inventory, deleted/unmapped/cross-facility inventory, and same-key/different-payload. Command, item CAS, inventory CAS, movement, PO status/audit, and requester outbox commit together; one-off lines omit stock movement by design.
- [ ] **Step 8: Fix current detail defects.** Render real approver/rejector relation or legacy snapshot, invalidate list/detail/inbox/dashboard keys after every mutation, add rejection/cancel reasons, render `PARTIALLY_RECEIVED`, and replace clickable div cards/inert More action with semantic controls.
- [ ] **Step 9: Run backend/frontend/worker/email tests, 360×800 visual checks, and technician→manager→technician E2E.** Include worker crash before lease, after provider send, dead-letter, and replay cases.
- [ ] **Step 10: Commit.** `git commit -m "feat(procurement): add approval inbox and stock-safe receipt"`.

### Task 10: Separate tenant access roles from operational ranks

**Files:**
- Create: `backend/src/services/tenantAccessService.ts`
- Create: `backend/src/services/tenantAccessService.test.ts`
- Create: `backend/src/routes/tenantAccess.ts`
- Create: `backend/src/routes/tenantAccess.test.ts`
- Modify: `backend/src/routes/index.ts`
- Create: `backend/scripts/auditTenantAdmins.ts`
- Create: `docs/runbooks/tenant-admin-recovery.md`
- Create: `frontend/src/pages/AccessManagement.tsx`
- Create: `frontend/src/pages/AccessManagement.test.tsx`
- Create: `frontend/src/services/api/tenantAccess.ts`
- Modify: `frontend/src/pages/Personnel.tsx`
- Modify: `frontend/src/pages/MyAccount.tsx`
- Modify: `frontend/src/services/api/personnel.ts`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/config/sidebarRegistry.ts`
- Test: `backend/src/routes/personnel.test.ts`

**Interfaces:**
- Consumes: Task 2 authorization service.
- Produces ADMIN-only `/tenant-access/users`; each row contains target-specific `{ allowedActions, assignableRoles, denialReasons }` computed server-side and rechecked on mutation.
- Keeps `/personnel` limited to operational personnel/rank/assignment data; it never exposes all admin security metadata to rank-based personnel managers.

- [ ] **Step 1: Write role/rank API and UX tests.** Verify ADMIN-only tenant-access listing, target-specific peer/self/last-admin actions, tenant `SUPER_ADMIN` exclusion, forbidden direct submit, canonical-role visibility only in Access Management, and separate profile labels for access role and operational rank. Prove a rank-enabled technician/manager cannot enumerate admin emails or security metadata through `/personnel`.
- [ ] **Step 2: Remove fake success behavior.** Personnel editing no longer shows a canonical-role selector unless capability allows it; successful responses display the persisted role returned by the backend.
- [ ] **Step 3: Add tenant Access Management.** The separate backend service/route lists tenant users, canonical role, active state, last login/security state, and per-target allowed actions. Personnel remains focused on lower operational users, rank, facility, component responsibility, and operational data.
- [ ] **Step 4: Make server capabilities authoritative.** UI never infers assignable roles from numeric hierarchy alone. Direct API requests still pass Task 2 authorization.
- [ ] **Step 5: Clarify profile language.** Show `Access role: MANAGER` and `Operational rank: Maintenance Manager`; never substitute rank for role.
- [ ] **Step 6: Add primary-account preflight and recovery runbook.** The read-only script reports approved/active tenant admins and the target account’s canonical role for one explicit company ID. Running it against production requires a separately approved DB-tunnel operation. If a tenant has zero admins, do not self-elevate: stop and use a step-up-authenticated, reason-required, semantically audited platform break-glass workflow after the active admin-panel branch is merged and its recovery endpoint is hardened.
- [ ] **Step 7: Rebase around the active admin-panel work only after it lands.** Resolve shared App/sidebar conflicts without editing `god-dashboard/` or platform-admin pages in this workstream.
- [ ] **Step 8: Run tenant-access/personnel/RBAC tests, frontend build/test/lint, all locale gates, and an E2E where a second admin promotes another user but cannot edit self/last admin.**
- [ ] **Step 9: Commit.** `git commit -m "fix(access): separate tenant roles from personnel ranks"`.

### Task 11: Move incomplete SLA configuration behind progressive disclosure

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20260713200000_sla_progressive_disclosure/migration.sql`
- Modify: `frontend/src/config/sidebarRegistry.ts`
- Modify: `frontend/src/components/SetupChecklist.tsx`
- Modify: `frontend/src/pages/SLAs.tsx`
- Modify: `frontend/src/pages/FacilityDetail.tsx`
- Modify: `frontend/src/pages/Dashboard.tsx`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/hooks/useFacilityFeatures.ts`
- Modify: `backend/src/routes/sla.ts`
- Modify: `backend/src/routes/facilities.ts`
- Modify: `backend/src/routes/dashboard.ts`
- Modify: `backend/src/routes/index.ts`
- Modify: `backend/src/services/slaService.ts`
- Modify: `backend/src/config/sectorPresets.ts`
- Modify: `backend/src/services/facilityService.ts`
- Test: `backend/src/services/slaService.test.ts`
- Test: `backend/src/routes/sla.test.ts`
- Test: `frontend/src/pages/SLAs.test.tsx`

**Interfaces:**
- Produces `Facility.slaEnabled Boolean @default(false)` and the derived capability `slaEnabled`; existing and new facilities remain false until an admin explicitly enables it.
- Preserves existing SLA records; no table or locale deletion in this release.

- [ ] **Step 1: Write failing route/service contracts.** Disabled facility returns deterministic `403 FEATURE_DISABLED`; foreign entity returns metadata-safe 404. Config list/create/update is ADMIN-only; `/breaches` is facility-scoped `MANAGER+`; WO SLA status first authorizes the parent WO. Cover config-ID lookup, active persistence/filtering, terminal WO exclusion, and standard errors.
- [ ] **Step 2: Add progressive-disclosure persistence.** Add `Facility.slaEnabled @default(false)` and a real optional `SLAConfig→Facility` FK in a forward migration with orphan preflight. Add an ADMIN-only facility-module mutation. Every existing/new sector, including telecom, stays false.
- [ ] **Step 3: Provide the enable path without a chicken-and-egg UI.** A facility’s Advanced Modules settings always shows the SLA toggle to authorized admins; SLA config/status navigation appears only after enabling. Remove SLA from default Operations and onboarding, clear dashboard/count assumptions, and mirror frontend hiding with backend guards.
- [ ] **Step 4: Repair the preserved core contract.** Fix config-ID lookup, facility relation, active toggle/filter, terminal-state breach rules, frontend/backend fields, and parent authorization. Do not implement auto-attach, scheduler, or escalation in this release.
- [ ] **Step 5: Collect production evidence only for the sunset/expansion decision.** With explicit operational approval, query tenant-scoped config/tracked-WO counts, last attach/update timestamps, and telemetry; export active configuration. This evidence does not block the security, hiding, or core-contract fixes above.
- [ ] **Step 6: Add a separate decision record after one release of telemetry.** If unused, plan export then forward-only table/API removal; if used, plan automatic attach, event mapping, scheduler, escalation notifications, and WO timer as a dedicated project before any sector defaults on.
- [ ] **Step 7: Run SLA tests, facility feature-gating integration tests, frontend gates, and all locale checks.**
- [ ] **Step 8: Commit.** `git commit -m "refactor(sla): move configuration behind explicit enablement"`.

### Task 12: Unify capability navigation, state offline boundaries, and close the release gate

**Files:**
- Modify: `frontend/src/config/sidebarRegistry.ts`
- Modify: `frontend/src/components/BottomNav.tsx`
- Modify: `frontend/src/lib/paletteCommands.tsx`
- Modify: `frontend/src/components/CommandPalette.tsx`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/components/RequireFeature.tsx`
- Modify: `frontend/src/hooks/useFacilityFeatures.ts`
- Modify: `frontend/src/store/authStore.ts`
- Modify: `frontend/src/db/offlineDatabase.ts`
- Modify: `frontend/src/db/syncEngine.ts`
- Modify: `frontend/src/components/OfflineBanner.tsx`
- Create: `tests/e2e/maintenance-material-consumption.spec.ts`
- Create: `tests/e2e/procurement-approval.spec.ts`
- Create: `tests/e2e/tenant-access-management.spec.ts`
- Create: `frontend/src/db/offlineDatabase.test.ts`
- Create: `frontend/src/config/sidebarRegistry.test.ts`

**Interfaces:**
- Produces one capability registry consumed by desktop, mobile, and command palette.
- Produces an explicit offline policy: read cache and supported drafts may queue; inventory/procurement decisions return `ONLINE_REQUIRED` without pretending to queue.

- [ ] **Step 1: Write visibility parity tests.** For six roles and representative sector/facility capabilities, assert identical visibility across sidebar, bottom nav, palette, `App.tsx` direct route guard/`RequireFeature`, and backend permission. Facility switch must invalidate and recompute capability cache; denial renders an access state instead of a redirect loop.
- [ ] **Step 2: Replace hardcoded mobile/palette lists.** Derive all navigation from the shared registry and the same role/permission/facility-feature resolver.
- [ ] **Step 3: Migrate and isolate offline state.** Bump Dexie schema version; quarantine or discard legacy `CREATE_PO/UPDATE_PO_STATUS` actions so they cannot replay against new APIs. Scope queue rows by `companyId+creatorUserId+facilityId+authzVersion`; derive that principal from authenticated state rather than caller input, re-authorize at sync time, and quarantine mismatched or now-forbidden drafts. Define explicit logout/tenant-switch sync, retain, and discard behavior instead of silently deleting another user's pending work. Reject service-worker sync messages whose caller-supplied company does not match the current principal. Before enabling the dormant Electron offline adapter, partition its database by principal or apply mandatory company and facility predicates to every query. If WO drafts are not truly wired to enqueue, remove that claim and its misleading banner state.
- [ ] **Step 4: Make offline boundaries honest.** Stock consume/return, adjustment, approve/reject, and receipt are disabled offline with translated reason; genuinely supported drafts use persistent idempotency keys and expose queued/failed/retry states.
- [ ] **Step 4a: Namespace local preferences.** Scope onboarding, checklist collapse/dismiss, preferred-facility, assistant greeting, and similar origin-wide keys by `companyId:userId`; remove or safely migrate legacy unscoped keys during the authenticated session boundary.
- [ ] **Step 5: Add end-to-end happy and hostile paths.** Test maintenance component visibility; use/return two stock units; concurrent insufficient-stock conflict; technician request→manager deep-link→operational approve→commercial PO approve→partial receive; unauthorized/cross-facility/cross-tenant 403; self/last-admin denial.
- [ ] **Step 5a: Add session and offline isolation paths.** In one SPA, cache Tenant A data, logout, log in as Tenant B, and prove no query, mutation, local component, branding, facility, chat, or pending-response state crosses the boundary. In two tabs, prove logout and principal replacement clear both tabs without an event echo loop. Queue an offline action as user A, switch to user B in the same tenant, and prove B cannot view, submit, discard, or inherit A's audit identity. Exercise the dormant service-worker and Electron entry points before enabling either and prove caller-controlled tenant IDs cannot widen scope.
- [ ] **Step 6: Add accessibility/responsive assertions.** Test 360×800, 390×844, 768×1024, and 1440×900. Cover dialog focus trap, accessible name/description, field-error association, `aria-live`, Escape/close focus restore, reduced motion, semantic links/buttons, text+color status, 44×44 targets, NotificationBell, material modal, approval inbox, and partial receipt.
- [ ] **Step 7: Run the canonical green gate.** Expected result is zero failures:

```bash
cd backend
npx tsc --noEmit
npm test
npm run lint
npm run verify:security
cd ../frontend
npm run build
npm test
npm run lint
cd ..
npm run check:i18n-leak
node scripts/check-i18n-parity.js --strict
npm run check:raw-sql
npm run check:upsert
npm run check:api-contract
npm run check:ops-security
npm run test:e2e
```

- [ ] **Step 8: Rehearse every schema PR.** Run `prisma migrate deploy` from baseline on an empty DB and a production-shaped fixture, then smoke the prior app build against the expanded schema before emitting new enum values.
- [ ] **Step 8a: Enforce non-null embedding scope only after reconciliation.** After the dry-run report has zero unresolved, ambiguous, cross-tenant, or inactive-facility rows and the apply result has been independently verified, add a new migration above the baseline that makes `DocumentEmbedding.facilityId` non-null, adds and validates the currently missing `Facility` foreign key, verifies `DocumentEmbedding.companyId` matches the referenced facility's company, and preserves or recreates the facility index. Rehearse forward deploy and rollback-safe prior-app compatibility on both empty and production-shaped databases; never rewrite the squashed baseline or delete legacy rows as an implicit migration side effect.
- [ ] **Step 9: Perform a self-review against every audit row.** Confirm each P0/P1 has a code change plus negative regression test; confirm no admin-console or protected-file edits; inspect migration rollback/forward behavior and notification recipient logs.
- [ ] **Step 10: Commit.** `git commit -m "test(workflows): close maintenance and procurement release gates"`.

## Error and Race-condition Acceptance Matrix

| Scenario | Required behavior |
|---|---|
| Two consume requests use same item version | One succeeds and one receives `409 INVENTORY_VERSION_CONFLICT`, or both serialize to mathematically correct stock; no lost update |
| Same idempotency key retried | Original result returned; no second stock movement/notification |
| Same key with changed payload | `409 IDEMPOTENCY_KEY_REUSED` |
| Batch contains one insufficient item | Entire transaction rolls back; zero lines/movements/stock changes |
| WO completes then maintenance approves | No second BOM deduction |
| Requester attempts own approval | `403 SELF_APPROVAL_FORBIDDEN` |
| Two admins concurrently remove admin rights | At least one admin remains; losing request gets `409 LAST_ACTIVE_ADMIN_REQUIRED` |
| Foreign tenant/facility reference supplied | 404 or 403 standard envelope; no metadata leak and no assignment/movement row |
| Notification delivery fails | State transition remains committed with outbox pending; in-app dedupe prevents duplicates, email is at-least-once with provider dedupe where available |
| Partial PO receipt retried | Received quantity and stock increase exactly once |
| User loses facility access mid-form | Submit denied; UI refetches capability and preserves only non-sensitive draft fields |
| Offline stock/approval attempt | No optimistic local success; translated `ONLINE_REQUIRED` state |
| Linked document has an unresolved, conflicting, inaccessible, or foreign parent | Embed/re-embed returns `403 FACILITY_FORBIDDEN`; no parent metadata or null-scoped vector row is exposed |
| Genuinely unlinked organization-wide document is submitted for embedding | Storage may remain, but embed/re-embed returns `409 FACILITY_REQUIRED_FOR_EMBEDDING`; no null-scoped vector row is created or retrieved |
| Document or work order moves facility while embedding is in flight | Worker locks and re-resolves scope at final commit; all chunks land atomically in the current facility or the job retries; no stale-facility chunk remains |
| Legacy embedding scope reconciliation is rerun | Dry-run is read-only; apply requires explicit company confirmation, is idempotent, quarantines ambiguous/null rows, repairs deterministic stale rows, and requeues terminal jobs exactly once |

## Rollout and Observability

1. Release PR-1/2 containment independently and monitor 403/404 deltas by route, role, tenant, and facility without logging sensitive IDs.
2. Put material ledger and material request UI behind tenant feature flags during pilot; schema remains backward compatible.
3. Pilot with one admin, one manager, and two technicians in a non-production tenant. Rehearse consume, return, reject, retry, partial receive, and last-admin protection.
4. Metrics: material command success/conflict/insufficient rate, duplicate-key suppression, request approval lead time, notification delivery latency, orphan movement count, PO receipt-to-stock reconciliation, and facility-scope denials.
5. Reconciliation job/report must assert: inventory current stock equals opening balance plus immutable movement sum; PO received totals match receipt movements; material line net consumed equals issue minus return.
6. Rollback is feature-flag/UI rollback plus forward schema compatibility. Do not delete new ledger/request rows or reverse the migration destructively.

## Source Benchmarks and Anti-bloat Rationale

- MaintainX models reserved/kitted/staged/issued parts. Neryth adopts only actual issue/return now: <https://help.getmaintainx.com/part-statuses-and-part-availability>
- UpKeep supports technician purchase requests and stock updates after fulfillment: <https://help.onupkeep.com/en/articles/1750207-how-to-create-and-manage-purchase-orders>
- Limble sends approver deep links and converts approved requests to POs: <https://help.limblecmms.com/en/articles/4303677/submitting-a-purchase-request> and <https://help.limblecmms.com/en/articles/4326764-the-purchase-approval-process>
- Fiix supports actual material quantities from a WO and WO-linked purchase requests: <https://helpdesk.fiixsoftware.com/hc/en-us/articles/4413567989140-Add-parts-to-a-work-order> and <https://helpdesk.fiixsoftware.com/hc/en-us/articles/17295402186132-Submit-a-purchase-request-from-a-work-order>

These references validate the direction, not an excuse to clone their warehouse complexity. Reservation, kitting, multi-store routing, and generic approval builders remain out of scope until real Neryth usage proves the need.

## Definition of Done

- All five reported complaints have either a working implementation or an explicitly measured deprecation decision.
- Every confirmed P0 has a negative integration test and is closed before new workflow flags are enabled.
- Facility, tenant, RBAC, parent-reference, self-change, and last-admin invariants pass hostile tests.
- Actual use and return reconcile with immutable stock movement totals; no BOM double deduction or PO receipt ambiguity remains.
- Manager approval is reachable from notification, dashboard, and a URL-backed inbox; requester sees outcome and reason.
- Canonical access role and operational rank are separate in API, UI, and copy.
- SLA is no longer a mandatory-looking navigation/onboarding item; preserved endpoints are correct and guarded.
- All 11 locales are at strict parity, all standard CI gates pass, and 390/768/1440 responsive/keyboard checks are green.

## Self-review Results

- Spec coverage: all user-reported items map to Tasks 3, 7, 9, 10, and 11; additional P0/P1 findings map to Tasks 1, 2, 4, 6, 8, and 12.
- Placeholder scan: clean; every action names its behavior, files, and verification target.
- Type consistency: facility scope, material command, request transition, notification, and capability interfaces are defined before downstream consumers.
- Protected scope: plan does not require edits to `god-dashboard/`, tenant resolver, infrastructure, test config, or baseline migration.
