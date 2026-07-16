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
- [ ] **Step 4:** Validate FKs/checks, then create `20260714122500_inventory_active_sku_unique` with a transaction-compatible `CREATE UNIQUE INDEX "inventory_items_active_facility_part_number_uq" ON "inventory_items" ("companyId", "facilityId", lower(btrim("partNumber"))) WHERE "facilityId" IS NOT NULL AND "deletedAt" IS NULL AND "partNumber" IS NOT NULL AND btrim("partNumber") <> ''`. Prisma wraps `migrate deploy` migrations in a transaction; the pre-sales cutover therefore uses an atomic build instead of `CREATE INDEX CONCURRENTLY`, which PostgreSQL rejects inside that transaction. Service create/update trims stored SKU, compares case-insensitively, and maps violation to `PART_NUMBER_CONFLICT`.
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

This checkpoint is intentionally split into seven reviewer-gated commits. No later
sub-checkpoint starts until the previous commit has an independent
`P0/P1/P2/minor = 0/0/0/0` result.

### Task 10: Make every inventory reader facility-aware

#### Task 10.1: Operational readers — COMPLETE (`99472ea`, reviewer 0/0/0/0/0)

- [x] **Step 1:** Scope `backend/src/routes/dashboard.ts`, `backend/src/routes/suppliers.ts`, and `backend/src/routes/bom.ts` by active actor-accessible facilities. Admin rollups include mapped inventory only; quarantine is a separate admin reconciliation count.
- [x] **Step 2:** Supplier list counts and detail rows exclude quarantine, deleted items, and inaccessible facilities. A non-admin with no facility assignment receives count zero and an empty inventory relation.
- [x] **Step 3:** BOM GET/POST requires the maintained component facility to equal the inventory-item facility. Null legacy and cross-facility items receive deterministic domain errors before the database trigger.
- [x] **Step 4:** Extend `backend/src/routes/facilities.test.ts`, `backend/src/routes/operationalFacilityScope.test.ts`, and `backend/src/routes/bom.test.ts` with all-role, no-assignment, quarantine, cross-tenant, and cross-facility negatives.
- [x] **Step 5:** Run backend focused/full/static gates; independent review; commit `fix(inventory): scope operational inventory readers`.

#### Task 10.2: Reports, PDF, and predictions — COMPLETE (`a121fd0`, reviewer 0/0/0/0/0)

- [x] **Step 1:** Pass an actor-derived `InventoryReaderScope` to `backend/src/services/reporting/reportEngine.ts`; persist only the selected facility filter and re-resolve current assignments on every generate/regenerate/export.
- [x] **Step 2:** Scope `backend/src/routes/reports.ts`, report-engine raw SQL, and `backend/src/workers/pdfWorker.ts` by both `companyId` and facility IDs. The worker reloads `generatedBy` and current facility access because it does not run behind HTTP middleware.
- [x] **Step 3:** In `backend/src/routes/predictions.ts`, authorize the inventory item before reading cache. In `backend/src/services/ai/partsDemand.ts`, use tenant Prisma and immutable movement `facilityId`; never infer scope from optional maintenance/work-order parents.
- [x] **Step 4:** Extend `backend/src/routes/reports.test.ts`, `backend/src/services/reporting/reportEngine.test.ts`, `backend/src/workers/pdfWorker.test.ts`, `backend/src/routes/predictions.test.ts`, and `backend/src/services/ai/partsDemand.test.ts`. Include cache-before-auth, deleted actor, revoked assignment, quarantine, and raw-SQL scope negatives.
- [x] **Step 5:** Run focused/full/type/lint/raw-SQL gates; independent review; commit `fix(inventory): scope inventory analytics readers`.

### Task 11: Contain temporary pre-CP3 writers

#### Task 11.1: Temporary maintenance and purchase-order writers — COMPLETE (`ab31a73`, reviewer 0/0/0/0/0)

- [x] **Step 1:** Add one transaction-local linked-stock-delta helper rather than copying CAS logic. It requires mapped same-facility items, safe-integer quantities, version/stock predicates, version increment, and immutable facility snapshots.
- [x] **Step 2:** Until CP3 removes maintenance auto-deduction, route approval deductions through that helper. Insufficient stock, null/cross-facility BOMs, stale versions, or post-CAS failures roll back the entire approval.
- [x] **Step 3:** Until CP3 replaces PO receipt, require PO/part/item facility equality, overflow-safe CAS, version increment, and a facility-snapshotted IN movement in the same transaction.
- [x] **Step 4:** Extend `backend/src/services/maintenanceService.test.ts` and `backend/src/services/purchaseOrderService.test.ts` with rollback, race, null/cross-facility, overflow, version, and snapshot assertions.
- [x] **Step 5:** Independent review; commit `fix(inventory): contain legacy stock writers`.

#### Task 11.2: Seeds and cleanup — COMPLETE (`2dfc539`, reviewer 0/0/0/0/0)

- [x] **Step 1:** Update `backend/prisma/seed.ts` and `backend/src/services/demoSeedService.ts` so every item has an explicit facility and every non-zero opening balance is created through a persisted RESTOCK `InventoryCommand` plus one facility-snapshotted movement.
- [x] **Step 2:** Demo cleanup deletes movements, then commands, then items so RESTRICT ledger foreign keys remain valid.
- [x] **Step 3:** Extend `backend/src/services/seeds.test.ts` with facility, command, movement, opening-balance, and cleanup-order contracts.
- [x] **Step 4:** Independent review; commit `fix(seed): preserve facility inventory ledger`.

### Task 12: Implement honest inventory UI

#### Task 12.1: Typed frontend boundary and BOM selector

- [x] **Step 1:** Align `shared/types/index.ts`, `frontend/src/services/api/inventory.ts`, and API exports with the exact create/update/delete/adjust/map contracts. Create requires a non-null facility; clearable update fields use `null`; delete always requires `expectedVersion`.
- [x] **Step 2:** Add `queryKeys.inventory.forBom(facilityId)` and make `frontend/src/pages/FacilityDetail.tsx` request only inventory from the maintained component's facility.
- [x] **Step 3:** Extend `frontend/src/services/queryKeys.test.ts` and `frontend/src/pages/FacilityDetail.test.tsx`; run frontend type/build/lint gates; independent review; commit `refactor(inventory): type facility stock client`.

#### Task 12.2: Inventory UI and i18n

- [ ] **Step 1:** Drive catalog, adjustment, and legacy-mapping controls from server capabilities (`manageCatalog`, `adjust`, `assignLegacyFacility`), never a local role guess.
- [ ] **Step 2:** Require facility on create; start stock at zero; add facility filter/column and separate admin legacy-reconciliation view.
- [ ] **Step 3:** Present Restock, Remove, and Count correction with exact payloads. Remove/correction reasons are mandatory and canonical stock fields are never submitted.
- [ ] **Step 4:** Generate one UUID per stable payload; preserve it after uncertain timeout, disable double submit, and rotate it only after a definitive response or payload change.
- [ ] **Step 5:** Version conflict refetches and closes; insufficient stock refetches current stock/version and keeps the modal actionable; mapping blockers are explicit and never guessed.
- [ ] **Step 6:** Update all eleven locales and `frontend/src/pages/Inventory.test.tsx`; cover capability disagreement, stable-key retry, query scope, error recovery, and legacy mapping.
- [ ] **Step 7:** Run UI tests and browser checks at 360x800, 390x844, and 1440x900, strict i18n gates, independent review; commit `fix(inventory): expose facility-safe stock operations`.

## CP2-E — PostgreSQL and release checkpoint

### Exact implementation and test manifest

- CP2-A backend exact tests: `backend/src/routes/parts.test.ts`, `backend/src/routes/bom.test.ts`, `backend/src/routes/maintenance.test.ts`, `backend/src/services/maintenanceService.test.ts`, `backend/src/services/workOrderService.test.ts`, `backend/src/middleware/auth.test.ts`, `backend/src/__tests__/routes/simpleRoutes.test.ts`. Frontend exact tests: `Maintenance.test.tsx`, `WorkOrderCreateModal.test.tsx`, `SetupChecklist.test.tsx`, `PersonnelResponsibilities.test.tsx`, `FacilityDetail.test.tsx`.
- CP2-B exact files are the schema, the four original staged migrations, the two forward-only mapping guard migrations (enum first, transactional guard second), audit script, production-shaped SQL fixture, inventory-scope service/test, tenant allowlist, shared types and seeds.
- CP2-C exact tests are `backend/src/routes/inventory.test.ts`, `backend/src/services/inventoryService.test.ts`, `backend/src/services/inventoryScopeService.test.ts`, and `backend/src/routes/suppliers.test.ts`.
- CP2-D operational-reader tests are `backend/src/routes/facilities.test.ts`, `backend/src/routes/operationalFacilityScope.test.ts`, and `backend/src/routes/bom.test.ts`.
- CP2-D analytics-reader tests are `backend/src/routes/reports.test.ts`, `backend/src/services/reporting/reportEngine.test.ts`, `backend/src/workers/pdfWorker.test.ts`, `backend/src/routes/predictions.test.ts`, and `backend/src/services/ai/partsDemand.test.ts`.
- CP2-D writer/seed tests are `backend/src/services/maintenanceService.test.ts`, `backend/src/services/purchaseOrderService.test.ts`, and `backend/src/services/seeds.test.ts`.
- CP2-D frontend tests are `frontend/src/services/queryKeys.test.ts`, `frontend/src/pages/Inventory.test.tsx`, and `frontend/src/pages/FacilityDetail.test.tsx`.

```bash
cd backend
npx vitest run src/routes/parts.test.ts src/routes/bom.test.ts src/routes/maintenance.test.ts src/services/maintenanceService.test.ts src/services/workOrderService.test.ts src/middleware/auth.test.ts src/__tests__/routes/simpleRoutes.test.ts
npx vitest run src/services/inventoryScopeService.test.ts src/routes/inventory.test.ts src/services/inventoryService.test.ts src/routes/suppliers.test.ts
npx vitest run src/routes/facilities.test.ts src/routes/operationalFacilityScope.test.ts src/routes/bom.test.ts
npx vitest run src/routes/reports.test.ts src/services/reporting/reportEngine.test.ts src/workers/pdfWorker.test.ts src/routes/predictions.test.ts src/services/ai/partsDemand.test.ts
npx vitest run src/services/maintenanceService.test.ts src/services/purchaseOrderService.test.ts src/services/seeds.test.ts
cd ../frontend
npx vitest run src/pages/Maintenance.test.tsx src/components/WorkOrderCreateModal.test.tsx src/components/SetupChecklist.test.tsx src/pages/PersonnelResponsibilities.test.tsx src/pages/FacilityDetail.test.tsx
npx vitest run src/services/queryKeys.test.ts src/pages/Inventory.test.tsx src/pages/FacilityDetail.test.tsx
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

---

## 2026-07-15 execution closure addendum

The implementation was executed on the isolated `codex/maintenance-cp2-cp4`
worktree with CP2 → CP3 → CP4 reviewer gates. The following items are now
implemented and evidence-backed:

| Requirement | Implementation boundary | Evidence |
|---|---|---|
| Maintenance system/part visibility | Facility → system → part queries require active parent scope; `PartAssignment` is responsibility metadata only; running-hours reads/writes use the same facility boundary; inactive facilities are excluded. | `docs/superpowers/sdd/task-cp2-p1-fix-wave-report.md`, backend 339/339 focused, frontend 44/44 affected |
| Work-order material use and stock decrement | Explicit `WorkOrderMaterials` consume/return commands use Decimal quantities, inventory/line CAS, immutable OUT/IN movements, and idempotent replay. | `docs/superpowers/sdd/task-cp3-work-order-material-rehearsal-report.md`, live PG16 rehearsal |
| Purchase approval visibility | Durable material-request submit, manager-scoped inbox/count, notification outbox and worker delivery; receipt requires explicit inventory mapping and preserves Decimal authority. | `docs/superpowers/sdd/task-cp3-worker-rehearsal-report.md`, CP4-F 9-flow browser aggregate |
| Manager/admin role access | Tenant access APIs and Access Management UI use deny-by-default role/capability checks; controlled tenant-admin recovery is a separate audited path. | CP4 capability/access reports and focused auth/tenant-access suites |
| SLA optionality | SLA is progressive and facility-capability gated; disabled facilities do not require SLA configuration. It is not removed from schema. | `.superpowers/sdd/task-cp4-sla-final-review-report.md` |

### Deliberate product boundary

Maintenance approval does not implicitly deduct a BOM. Stock changes are only
made by an explicit work-order material command so a linked maintenance record
cannot deduct the same physical item twice. `WorkOrderMaterials` is the
auditable, retry-safe path. A future one-click “apply BOM to work order” action
must create the same explicit command payload and idempotency/audit contract; it
must not reintroduce implicit approval-side effects.

### Final execution commands

The closure run must record the exact commands and outputs in the parent final
report: full backend/frontend tests, both typechecks, both builds, both lint
gates with `--max-warnings=0`, strict i18n parity/leak, raw SQL/upsert/API and
ops-security checks, coverage measurement/governance, disposable Prisma
migration deploy, CP3 worker/material rehearsals, and the opt-in CP4-F browser
aggregate with strict axe `violations=[]` and `incomplete=[]`.
