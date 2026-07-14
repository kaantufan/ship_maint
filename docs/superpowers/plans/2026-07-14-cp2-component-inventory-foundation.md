# CP2 Component Visibility and Inventory Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make maintained components visible according to facility access and make inventory facility-owned, idempotent, concurrency-safe, and consistently scoped across every operational reader and writer.

**Architecture:** `FacilityAssignment` is the read boundary; `PartAssignment` is responsibility metadata only. Inventory rows gain nullable facility ownership for safe legacy quarantine, while all new operational writes require a concrete same-tenant facility. Stock changes are immutable commands with compare-and-swap, persisted idempotency, facility snapshots, and semantic audit. No legacy row is assigned by guesswork.

**Tech Stack:** Express 4, Prisma 5/PostgreSQL 16, React 18, TanStack Query 5, Vitest 3, Playwright.

## Global Constraints

- Work only in `codex/maintenance-inventory-procurement-audit-plan` and never edit `god-dashboard/`, infrastructure files, `tenantResolver.ts`, test infrastructure, the squashed baseline migration, or `migration_lock.toml`.
- Every data path is company- and facility-scoped; foreign direct IDs are metadata-safe 404s.
- Every API error uses `{ error: { code, message } }`.
- Every UI string is translated in all eleven locale files.
- TDD order is mandatory: failing contract test, focused green test, reviewer, commit.
- Database work is additive and forward-only. Production execution is not authorized by this plan.
- CP2 must pass before CP3 starts.

---

## Locked domain contract

```ts
type PartResponsibilityFilter = 'all' | 'mine';

type InventoryAdjustmentCommand =
  | { type: 'RESTOCK'; quantity: number; reason?: string; expectedVersion: number; idempotencyKey: string }
  | { type: 'REMOVE'; quantity: number; reason: string; expectedVersion: number; idempotencyKey: string }
  | { type: 'COUNT_CORRECTION'; newQuantity: number; reason: string; expectedVersion: number; idempotencyKey: string };

type InventoryCapabilities = {
  view: boolean;
  manageCatalog: boolean;
  adjust: boolean;
  assignLegacyFacility: boolean;
};

type InventoryCommandResult =
  | {
      kind: 'ADJUSTMENT';
      commandId: string;
      movementId: string;
      itemId: string;
      facilityId: string;
      previousStock: number;
      newStock: number;
      version: number;
      replayed: boolean;
    }
  | {
      kind: 'ASSIGN_FACILITY';
      commandId: string;
      movementId: null;
      itemId: string;
      facilityId: string;
      previousStock: number;
      newStock: number;
      version: number;
      replayed: boolean;
    };
```

- `GET /parts?facilityId=&systemId=&responsibility=all|mine`; default is `all`.
- `PartAssignment` never grants or removes access.
- `RESTOCK` adds, `REMOVE` subtracts, and `COUNT_CORRECTION` stores the signed delta while setting the counted total.
- `TRANSFER` is rejected because paired warehouse transfer is outside this release.
- Legacy facility assignment is a persisted `ASSIGN_FACILITY` command and never creates a fake or zero-quantity stock movement.
- Quantity remains PostgreSQL/Prisma `Int` in CP2; validators require `Number.isSafeInteger`, command quantity `1..2_147_483_647`, counted stock `0..2_147_483_647`, and an overflow-safe result. CP3 performs the single Decimal conversion.
- Catalog creation always starts at zero stock. `currentStock` is canonical server state and is rejected on create/update; opening stock is entered through the same persisted, idempotent `RESTOCK` command as every later receipt.

## CP2-A — Maintained component visibility and terminology

**Files**

- Modify: `backend/src/routes/parts.ts`, `backend/src/routes/maintenance.ts`, `backend/src/services/maintenanceService.ts`, `backend/src/routes/dashboard.ts`, `backend/src/routes/search.ts`, `backend/src/middleware/auth.ts`, `backend/src/routes/bom.ts`.
- Modify: `frontend/src/pages/Maintenance.tsx`, `frontend/src/components/WorkOrderCreateModal.tsx`, `frontend/src/components/SetupChecklist.tsx`, `frontend/src/pages/Personnel.tsx`, `frontend/src/pages/FacilityDetail.tsx`, `frontend/src/services/api/parts.ts`, `frontend/src/services/queryKeys.ts`.
- Create: `backend/src/routes/parts.test.ts`, `backend/src/routes/bom.test.ts`, `frontend/src/pages/PersonnelResponsibilities.test.tsx`.
- Extend the adjacent maintenance, work-order, middleware, checklist, facility-detail, and simple-route tests.
- Modify all `frontend/src/i18n/locales/*.json` files.

### Task 1: Prove and remove the hidden component ACL

- [ ] **Step 1:** Add failing tests for an assigned technician with zero part assignments, `responsibility=mine`, an unassigned facility, a foreign tenant ID, and deleted system/part parents.
- [ ] **Step 2:** Run the focused backend tests and capture the failures.
- [ ] **Step 3:** Change parts, maintenance create, dashboard/search, BOM, and `checkPartAccess` to authorize the part through `part -> system -> facility` using tenant Prisma and facility scope.
- [ ] **Step 4:** Keep `PartAssignment` only in the explicit `mine` filter and personnel workload projection.
- [ ] **Step 5:** Re-run the focused tests; scan `rg 'partAssignment' backend/src` and require every remaining use to be responsibility-only.
- [ ] **Step 6:** Spec-review the role/facility matrix, then commit `fix(maintenance): align component visibility with facility access`.

### Task 2: Make cascade state deterministic

- [ ] **Step 1:** Add frontend tests for no facility, loading, failed load with retry, empty systems, no system selected, component loading/error/empty, 403 access change, rapid facility changes, rapid system changes, modal close/reopen, and stale responses.
- [ ] **Step 2:** Move `WorkOrderCreateModal` cascades to TanStack Query keys containing facility/system IDs; abort or ignore superseded requests.
- [ ] **Step 3:** Clear system and component immediately on facility change; clear component immediately on system change.
- [ ] **Step 4:** Render distinct translated states instead of treating error as empty data.
- [ ] **Step 5:** Run the component tests, build, lint with `--max-warnings=0`, and all i18n gates.

### Task 3: Separate maintained components from stock materials

- [ ] **Step 1:** Add real translations for `domain.maintainedComponent`, `domain.stockMaterial`, responsibility help, and every cascade state in all eleven locales.
- [ ] **Step 2:** Change Setup Checklist’s maintained-component action to `/facilities/:id` when an active facility exists and `/facilities` otherwise; keep inventory setup a separate concept.
- [ ] **Step 3:** Add `partIds` to Personnel form state, hydrate it from `partAssignments`, clear selected parts when their facility is removed, and submit `facilityIds + partIds` atomically.
- [ ] **Step 4:** State in copy that responsibility does not grant facility access.
- [ ] **Step 5:** Run parity, key-existence, leak, responsive, and keyboard tests.

## CP2-B — Inventory facility and idempotency schema

**Files**

- Modify: `backend/prisma/schema.prisma`, `backend/src/config/tenantPrisma.ts`, `shared/types/index.ts`, `backend/prisma/seed.ts`, `backend/src/services/demoSeedService.ts`.
- Create staged migration files: `backend/prisma/migrations/20260714120000_scope_reference_keys/migration.sql`, `backend/prisma/migrations/20260714121000_inventory_scope_idempotency_expand/migration.sql`, `backend/prisma/migrations/20260714122000_inventory_scope_backfill/migration.sql`, `backend/prisma/migrations/20260714122500_inventory_active_sku_unique/migration.sql`, `backend/prisma/migrations/20260714123000_inventory_assign_facility_kind/migration.sql`, and `backend/prisma/migrations/20260714123100_inventory_mapping_guard/migration.sql`.
- Create: `backend/scripts/auditInventoryScope.ts`, `backend/prisma/fixtures/inventory-scope-production-shaped.sql`.
- Create: `backend/src/services/inventoryScopeService.ts` and its test.

### Task 4: Add schema assertions before the migration

- [ ] **Step 1:** Assert `Facility @@unique([id, companyId])`, nullable `InventoryItem.facilityId`, nullable immutable `StockMovement.facilityId`, command-to-many-movements, and the required compound indexes.
- [ ] **Step 2:** Assert `InventoryCommand` has unique `(companyId,idempotencyKey)`, actor snapshot, payload hash, status, result, and timestamps.
- [ ] **Step 3:** Assert every new tenant-owned model is in `TENANT_SCOPED_MODELS` and every history relation uses `NoAction`/`Restrict`, not cascading deletion.
- [ ] **Step 4:** Run the schema tests red before editing the schema.

### Task 5: Implement staged forward-only migrations

- [ ] **Step 1:** `scope_reference_keys`: add only the composite `(id,companyId)` unique reference keys needed by later same-tenant FKs.
- [ ] **Step 2:** `inventory_scope_idempotency_expand`: add enum/table/nullable facility columns, explicit `inventoryCommandId`, supporting indexes, and `NOT VALID` composite FKs/checks. Do not backfill or enforce operational non-null here.
- [ ] **Step 3:** `inventory_scope_backfill`: preflight and perform deterministic item/movement backfill. For every auto-mapped item insert an immutable `ActivityLog` with `action=UPDATE`, `entityType=InventoryItem`, old/new facility, algorithm/evidence, cutover key, and null system actor; the JSON summary is not the audit record.
- [ ] **Step 4:** Validate FKs/checks, then create `20260714122500_inventory_active_sku_unique` containing `CREATE UNIQUE INDEX CONCURRENTLY "inventory_items_active_facility_part_number_uq" ON "inventory_items" ("companyId", "facilityId", lower(btrim("partNumber"))) WHERE "facilityId" IS NOT NULL AND "deletedAt" IS NULL AND "partNumber" IS NOT NULL AND btrim("partNumber") <> ''`. Service create/update trims stored SKU, compares case-insensitively, and maps violation to `PART_NUMBER_CONFLICT`.
- [ ] **Step 5:** Backfill an item only when the tenant has exactly one active facility or all active BOM parents resolve to exactly one facility; leave zero/multi-facility, disagreement, and duplicate normalized SKU candidates quarantined.
- [ ] **Step 6:** Derive movement facility from a consistent WO/maintenance parent; otherwise from mapped item; leave conflicts null.
- [ ] **Step 7:** Add exact DB trigger/constraint tests preventing cross-facility BOM links, facility mutation after history, inconsistent movement snapshots, and invalid null-to-facility mapping. Prefer declarative composite FK/CHECK when it is equivalent.
- [ ] **Step 8:** Add `CHECK ("inventoryCommandId" IS NULL OR (("type" = 'ADJUSTMENT' AND "quantity" <> 0) OR ("type" IN ('IN','OUT') AND "quantity" > 0)))` as `NOT VALID`, preflight new-command rows, then validate. This enforces signed CP2 corrections without reinterpreting legacy rows; service never creates `TRANSFER`.
- [ ] **Step 9:** Never mutate stock, version, timestamps, or movement counts during backfill.
- [ ] **Step 10:** Run `db:generate`, `prisma validate`, schema tests, and DB review after each stage before commit `feat(inventory): add facility scope and command ledger`.
- [ ] **Step 11:** Before Task 9, add `ASSIGN_FACILITY` in its own enum migration, then add a transactional mapping guard migration. The guard stores explicit mapping item/facility context on the command and permits item/snapshot `NULL -> facility` only while the same transaction presents that exact pending command; every other ledger mutation remains rejected.

### Task 6: Add a read-only inventory preflight

- [ ] **Step 1:** Implement `auditInventoryScope.ts` with mandatory tenant-safe reads and JSON output.
- [ ] **Step 2:** Report tenant facility counts, deterministic candidates, quarantines, duplicate part numbers, cross-tenant supplier references, BOM conflicts, movement parent conflicts, null snapshots, stock totals, row counts, and a stable fingerprint.
- [ ] **Step 3:** Do not provide `--apply`; legacy mapping must pass authenticated admin API policy.
- [ ] **Step 4:** Add fixture tests proving identical output on rerun and non-zero exit for blocking corruption.

## CP2-C — Inventory command and mapping API

**Files**

- Modify: `backend/src/routes/inventory.ts`, `backend/src/services/inventoryService.ts`, `backend/src/middleware/validators.ts`, `backend/src/routes/suppliers.ts`, `frontend/src/services/api/inventory.ts`, `shared/types/index.ts`.
- Extend/create route, service, and supplier tests.

### Task 7: Lock the route and capability contract

- [ ] **Step 1:** Add hostile tests for six roles, assigned/unassigned facilities, null legacy items, unknown fields, missing version/key, stale version, foreign tenant/facility/supplier, and direct ID access.
- [ ] **Step 2:** Implement `GET /inventory/capabilities`, facility-scoped list/detail/history, admin-only legacy list, required-facility create, CAS update/delete, adjustment, and null-to-facility mapping endpoints.
- [ ] **Step 3:** Reject canonical state fields and generic work-order/maintenance IDs from adjustment payloads.
- [ ] **Step 4:** Keep UI hiding advisory; direct API tests remain authoritative.

### Task 8: Implement persisted idempotent adjustment

- [ ] **Step 1:** Normalize payloads and hash with Node `crypto`, including actor, item, operation, quantity/count, reason, expected version, and key.
- [ ] **Step 2:** Reject fractions, unsafe integers, out-of-range values, and operations whose result would overflow before opening the transaction; repeat range predicates in the database update.
- [ ] **Step 3:** Authorize actor and parent item before returning a stored result.
- [ ] **Step 4:** Inside one transaction: create command, apply conditional item CAS, create immutable movement with facility snapshot, write semantic activity/low-stock notification, then store the result.
- [ ] **Step 5:** Same key/same actor/same hash returns the stored result; different actor or hash returns `409 IDEMPOTENCY_KEY_REUSED`.
- [ ] **Step 6:** `REMOVE` includes sufficient-stock in the update predicate; `COUNT_CORRECTION` rejects no-op corrections and records signed delta.
- [ ] **Step 7:** Rollback leaves no command or movement.

### Task 9: Make catalog mutation and legacy mapping safe

- [ ] **Step 1:** Update and delete require `expectedVersion`, increment version, and never accept facility mutation.
- [ ] **Step 2:** Validate supplier through tenant Prisma; foreign/missing supplier is metadata-safe not found.
- [ ] **Step 3:** Block delete while active BOM relations exist; preserve all ledger rows.
- [ ] **Step 4:** Map only null facility to a facility compatible with every BOM/movement; fill consistent null movement snapshots in the same transaction. Set a transaction-local proof containing the pending `ASSIGN_FACILITY` command ID. DB triggers must bind that proof to the same company, actor, item, and target facility before allowing either the item assignment or snapshot repair.
- [ ] **Step 5:** Reject duplicate facility part number, multi-facility BOM, conflicting movement, or concurrent mapping/adjustment deterministically.
- [ ] **Step 6:** Complete mapping with zero command-linked movements, an exact result JSON, and a semantic audit record. Command completion and movement triggers reject mismatched command kinds, item/facility context, actor scope, result identity, or ledger cardinality.
- [ ] **Step 7:** Run focused tests, raw SQL/upsert checks, lint, typecheck, and spec/quality review; commit `fix(inventory): serialize facility-scoped stock commands`.

## CP2-D — UI and downstream integrity

**Files**

- Modify: `frontend/src/pages/Inventory.tsx`, its tests, inventory API and query keys, and `frontend/src/pages/FacilityDetail.tsx`.
- Modify: `backend/src/routes/dashboard.ts`, `backend/src/routes/reports.ts`, `backend/src/services/reporting/reportEngine.ts`, `backend/src/workers/pdfWorker.ts`, `backend/src/routes/predictions.ts`, `backend/src/services/ai/partsDemand.ts`, `backend/src/services/maintenanceService.ts`, `backend/src/services/purchaseOrderService.ts`, seeds/demo seed, suppliers route.
- Extend the corresponding report, PDF, prediction, AI, maintenance, PO, inventory, and facility-detail tests.
- Modify all eleven locale files.

### Task 10: Make every inventory reader facility-aware

- [ ] **Step 1:** Inventory list/detail, supplier detail, dashboard low-stock, reports, PDF, predictions, and parts demand must filter by actor-accessible facility IDs and optional selected facility.
- [ ] **Step 2:** Admin tenant rollups include mapped inventory only; quarantined count is a separate reconciliation metric.
- [ ] **Step 3:** Raw SQL uses both `companyId` and facility scope.
- [ ] **Step 4:** BOM selectors use `queryKeys.inventory.forBom(facilityId)` and never serialize stock from a cross-facility or null item.
- [ ] **Step 5:** Add negative tests for every reader; no operational response may leak quarantine or another facility’s count/name/cost.

### Task 11: Contain temporary pre-CP3 writers

- [ ] **Step 1:** Until CP3 removes maintenance auto-deduction, require matching part/item facility, inventory CAS/version increment, and movement facility snapshot in the approval transaction.
- [ ] **Step 2:** Until CP3 replaces PO receipt, require matching PO/item facility, inventory CAS/version increment, and movement snapshot.
- [ ] **Step 3:** Add regression tests proving neither path can create a null facility movement or cross-facility stock change.

### Task 12: Implement honest inventory UI

- [ ] **Step 1:** Drive controls from server capabilities.
- [ ] **Step 2:** Require facility on create; add facility filter/column and separate admin legacy-mapping view.
- [ ] **Step 3:** Present Restock, Remove, and Count correction with correct labels and required reasons.
- [ ] **Step 4:** Generate one UUID per stable payload; preserve it after uncertain timeout, disable double submit, and rotate it only after definitive response/payload change.
- [ ] **Step 5:** On version conflict refetch and close; on insufficient stock refetch current stock and keep the modal actionable.
- [ ] **Step 6:** Render mapping blockers explicitly; never auto-guess.
- [ ] **Step 7:** Run UI tests at 360x800, 390x844, and 1440x900, i18n gates, spec review, and commit `fix(inventory): expose facility-safe stock operations`.

## CP2-E — PostgreSQL and release checkpoint

### Exact implementation and test manifest

- CP2-A backend exact tests: `backend/src/routes/parts.test.ts`, `backend/src/routes/bom.test.ts`, `backend/src/routes/maintenance.test.ts`, `backend/src/services/maintenanceService.test.ts`, `backend/src/services/workOrderService.test.ts`, `backend/src/middleware/auth.test.ts`, `backend/src/__tests__/routes/simpleRoutes.test.ts`. Frontend exact tests: `Maintenance.test.tsx`, `WorkOrderCreateModal.test.tsx`, `SetupChecklist.test.tsx`, `PersonnelResponsibilities.test.tsx`, `FacilityDetail.test.tsx`.
- CP2-B exact files are the schema, the four original staged migrations, the two forward-only mapping guard migrations (enum first, transactional guard second), audit script, production-shaped SQL fixture, inventory-scope service/test, tenant allowlist, shared types and seeds.
- CP2-C exact tests are `backend/src/routes/inventory.test.ts`, `backend/src/services/inventoryService.test.ts`, `backend/src/services/inventoryScopeService.test.ts`, and `backend/src/routes/suppliers.test.ts`.
- CP2-D exact tests are `backend/src/routes/reports.test.ts`, `backend/src/routes/predictions.test.ts`, `backend/src/services/ai/partsDemand.test.ts`, `backend/src/services/maintenanceService.test.ts`, `backend/src/services/purchaseOrderService.test.ts`, `backend/src/workers/pdfWorker.test.ts`, `frontend/src/pages/Inventory.test.tsx`, and `frontend/src/pages/FacilityDetail.test.tsx`.

```bash
cd backend
npx vitest run src/routes/parts.test.ts src/routes/bom.test.ts src/routes/maintenance.test.ts src/services/maintenanceService.test.ts src/services/workOrderService.test.ts src/middleware/auth.test.ts src/__tests__/routes/simpleRoutes.test.ts
npx vitest run src/services/inventoryScopeService.test.ts src/routes/inventory.test.ts src/services/inventoryService.test.ts src/routes/suppliers.test.ts
npx vitest run src/routes/reports.test.ts src/routes/predictions.test.ts src/services/ai/partsDemand.test.ts src/services/maintenanceService.test.ts src/services/purchaseOrderService.test.ts src/workers/pdfWorker.test.ts
cd ../frontend
npx vitest run src/pages/Maintenance.test.tsx src/components/WorkOrderCreateModal.test.tsx src/components/SetupChecklist.test.tsx src/pages/PersonnelResponsibilities.test.tsx src/pages/FacilityDetail.test.tsx
npx vitest run src/pages/Inventory.test.tsx src/pages/FacilityDetail.test.tsx
```

Representative red assertions are: assigned technician with zero `PartAssignment` sees facility parts; fractional/overflow CP2 quantities return 400; concurrent same-key creates one command/movement; cross-facility BOM returns conflict without stock serialization; final stock equals opening plus signed ledger delta. Implement the minimum route/service/constraint for the current assertion before running its full focused group.

```ts
export async function recordInventoryAdjustment(
  db: TenantPrismaClient,
  itemId: string,
  command: InventoryAdjustmentCommand,
  actor: FacilityScopeUser & { name: string },
): Promise<InventoryCommandResult>;

const updated = await tx.inventoryItem.updateMany({
  where: { id: itemId, facilityId: item.facilityId, version: command.expectedVersion },
  data: { currentStock: nextStock, version: { increment: 1 } },
});
if (updated.count !== 1) throw new InventoryVersionConflictError();
```

For each task, the first focused run is expected to FAIL on the named assertion or missing interface; after the minimal implementation, the identical command must PASS with zero warnings before review and commit.

### Task 13: Real PostgreSQL concurrency tests

- Create `backend/src/services/inventoryService.postgres.test.ts`.
- Test concurrent same-version remove, same-key replay, changed-payload conflict, count-correction versus remove, mapping versus movement, facility part-number uniqueness, transaction rollback, and `closing stock = opening stock + ledger delta`.
- Use PostgreSQL 16 with pgvector in an isolated container/cluster; PostgreSQL 17 is not accepted as PG16 evidence.

### Task 14: Rehearse migration twice

- [ ] **Step 1:** Deploy baseline plus CP2 migration to an empty disposable DB.
- [ ] **Step 2:** Deploy baseline, load `inventory-scope-production-shaped.sql`, capture audit fingerprint, deploy CP2, and compare counts/totals/fingerprint.
- [ ] **Step 3:** Smoke the prior app build for reads and explicitly record that old writes are not rollback-safe.
- [ ] **Step 4:** Verify baseline and protected-file diffs are empty.

### Task 15: Run the zero-warning gate and review

```bash
cd backend
npx prisma validate && npm run db:generate
npx tsc --noEmit && npm test && npm run lint -- --max-warnings=0 && npm run build
cd ../frontend
npm test -- --run && npm run lint -- --max-warnings=0 && npm run build
cd ..
npm run check:i18n-leak
node scripts/check-i18n-parity.js --strict
npm run check:raw-sql && npm run check:upsert
npm run check:api-contract && npm run check:ops-security
git diff --check
```

Scan logs for warnings, deprecations, unhandled rejections, React `act` warnings, and router warnings. Independent reviewers must report P0=0, P1=0, P2=0 before commit `test(inventory): close cp2 release gate`.

## Rollback and operational limits

- The schema is additive and nullable, but old application writes are not facility/idempotency aware; after CP2 commands exist, use fix-forward or retain the CP2 backend.
- Never drop new history/command data as rollback.
- Production migration, tunnel use, or legacy mapping needs a separate explicit operational approval.
- No new runtime dependency is required; use Node/browser crypto, Prisma, PostgreSQL, and existing TanStack Query.
