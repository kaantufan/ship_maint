# Tenant isolation + RBAC fixes and cross-tenant negative suite

Branch `audit/full-system-audit-20261114`, 2026-11-14. Database: `neryth_fix3` only, synthetic tenants only (`TNA<run>` / `TNB<run>` markers). No git writes, no new dependencies, no production contact.

## 0. New finding (read first)

### TEN-NEW-01 — QR facility check is bypassed for every non-admin (same tenant, cross-facility read) — Medium (CLAUDE.md calls cross-facility leaks ship-blockers)
This is NOT a cross-tenant leak (a foreign-tenant facility id still returns 404: the second query is tenant-scoped, and the QR suite below proves it). It is a same-tenant facility-isolation break that the negative suite found.

- Request: `GET /api/v1/qr/labels/<facilityId of F2>` as a MANAGER / TECHNICIAN / VIEWER / REQUESTER assigned to F1 only. Also `GET /api/v1/qr/facility/<any id>` and facility entries of `POST /api/v1/qr/batch`.
- Code path: `backend/src/routes/qrCodes.ts`, `resolveEntityName`, case `'facility'`: `where: { id: entityId, ...facilityScope }`. For non-admins `facilityScope` is `{ id: { in: accessibleFacilityIds }, isActive: true, deletedAt: null }`; the spread replaces `id: entityId` with `id: { in: [...] }`. The query becomes "any accessible facility", returns a name, and the authorization passes for ANY facility id. `getFacilityLabels` then runs `db.facility.findFirst({ where: { id: facilityId ...} })` with no facility scope and returns the facility name, identifier, every system name and every part name / part number of the unassigned facility.
- Evidence: the suite test `facility isolation (same tenant): qr-facility-labels > read` failed with `expected [ 400, 403, 404, 409, 422 ] to include 200` (MANAGER of F1 got 200 for F2).
- File not owned by me. Required change (one line): in `resolveEntityName` use `where: { AND: [{ id: entityId }, facilityScope] }` for the `facility` case (the `system` and `part` cases nest the scope under `facility:` and are fine).
- Test status: the two tests that pin it (`facility isolation (same tenant): qr-facility-labels` and `TEN-NEW-01` block) run as `it.fails` so the suite is green while the bug exists. After the `qrCodes.ts` fix they turn red with "expected to fail"; then delete `knownLeak` on the `qr-facility-labels` descriptor and the `TEN-NEW-01` describe block (or change `it.fails` to `it`).

No cross-tenant leak was found by any negative test.

## 1. Part A — findings

| ID | Status |
|---|---|
| TEN-01 | FIXED & VERIFIED |
| TEN-03 | FIXED & VERIFIED (3 real bypasses; fail-closed default added) |
| TEN-10 | NO CHANGE NEEDED for isolation (cannot return another tenant's row); residual transaction-visibility defect documented with an `it.fails` test |
| TEN-04 | FIXED & VERIFIED |
| TEN-07 | FIXED & VERIFIED |
| RBAC-03 | FIXED & VERIFIED (list + detail; search was already safe) |
| RBAC-01 | NO CHANGE (analysis only, section 3) |

### TEN-01 — `facilityTypeId` cross-tenant FK injection — FIXED & VERIFIED
- Root cause: `facilities.facilityTypeId` is a single-column FK; the route accepted any UUID. `FacilityType.companyId` is required, so there are no global/system types: ownership = same tenant.
- Change (`routes/facilities.ts`): `assertFacilityTypeInTenant(tx, id)` runs in the POST and PUT transactions before the write; the tenant client scopes the lookup. Foreign or non-string id -> `400 { error: { code: 'INVALID_FACILITY_TYPE', ... } }`.
- Tests (HTTP, real DB), `tenant-negative-http.postgres.test.ts > TEN-01`: before the fix `POST` returned `201` (expected 400) and `PUT` returned `200` (expected 400), and the later facility list leaked the foreign type name (`expected '{"success":true,"data":[...' not to contain 'TNA...'`). After: 3/3 green, including "own-tenant type still accepted on create and update".

### TEN-03 — tenant extension operation coverage — FIXED & VERIFIED
- Proof against the real extension (`tenant-prisma-operations.postgres.test.ts`), before the change: `findFirstOrThrow({where:{id: B's}})` returned B's row, `findUniqueOrThrow` returned B's row, `createManyAndReturn({data:[{..., companyId: B}]})` created a row in tenant B from tenant A's client (`expected 'c9565ccd...' to be 'a7188ef5...'`). Run: `4 failed | 2 passed`. So all three were real bypasses (not just potential).
- Operation inventory: Prisma 5.22.0 for PostgreSQL exposes 16 model operations: findUnique, findUniqueOrThrow, findFirst, findFirstOrThrow, findMany, create, createMany, createManyAndReturn, update, updateMany, upsert, delete, deleteMany, count, aggregate, groupBy (`findRaw`/`aggregateRaw` are MongoDB-only; `updateManyAndReturn` is Prisma 6). Missing from the extension were exactly the three above.
- Change (`config/tenantPrisma.ts`): handlers for `findFirstOrThrow` (shares the new `scopeReadWhere` helper with `findFirst`/`findMany`, stays on Prisma's `query` so transactions and the not-found error type are preserved), `findUniqueOrThrow` (adds `companyId` and `deletedAt: null` to the unique `where`; Prisma >= 5 allows extra scalar filters beside a unique field), `createManyAndReturn` (same forcing as `createMany`).
- Fail-closed choice: I added a `$allOperations` handler that throws `Cross-tenant guard: <model>.<op> is not supported by the tenant client` for any operation not in `SCOPED_OPERATIONS` on a tenant-scoped model. Prisma chains `$allOperations` AFTER the named handler of the same operation (it does not replace it), so the guard only refuses operations without a handler. Grep confirmed no production call site uses the three operations (only tests on the base client), and the full backend suite is green, so nothing depends on pass-through. Rationale: a future Prisma upgrade adding an operation now fails loudly instead of running unscoped.
- Tests: `tenant-prisma-operations.postgres.test.ts` (7), `config/tenantPrisma.failClosed.test.ts` (4: unknown op refused, known op continues, non-scoped model passes through, all 16 ops have handlers). After: all green.

### TEN-10 — `findUnique` reads through the base client — NO CHANGE for isolation
- Test: `findUnique({where:{id: B's}})` from tenant A returns `null`; own row returned (`passes`). The base-client `findFirst` carries `companyId` (+ `deletedAt`) in SQL, so it cannot return another tenant's row.
- Residual (not a tenant leak): inside an interactive `$transaction` the override cannot see that transaction's own uncommitted rows. Reproduced; pinned as `it.fails('findUnique inside an interactive transaction sees its own uncommitted write')`. I did not change `findUnique` because existing tests (`config.test.ts`, `tenant-isolation.test.ts`) assert the base-client `findFirst` design and the task said to fix only if it can leak. Fix when wanted: execute via `query(args)` with `{...where, companyId}` as done for `findUniqueOrThrow`, then drop `.fails`.

### TEN-04 — raw-SQL guard — FIXED & VERIFIED
- Before: a fixture with an unscoped tagged template `db.$queryRaw\`SELECT * FROM work_orders\`` -> old guard `PASS`, exit 0 (checked with the HEAD version of the script).
- Change (`scripts/check-raw-sql-scope.cjs`): pattern now matches `$queryRaw` / `$executeRaw` in tagged-template, call and generic forms, the `...Unsafe` variants, and `Prisma.sql` / `Prisma.raw` composition; comment-only lines and `*.test.ts` / `*.spec.ts` / `__tests__` are skipped; optional `scanRoot` argv (used by the test). Added an in-script `ALLOWLIST` (below) because the callsites live in files I must not edit; stale allowlist entries print `WARN`.
- Result on the current tree: `scanned 327 files; 336 raw-SQL callsites, 24 exempted; PASS` (callsites went 73 -> 336 once tagged templates count; 10 existing pragma exemptions + 14 allowlisted).
- Test: `src/__tests__/rawSqlScopeGuard.test.ts` (11 tests: 7 unscoped forms fail, scoped passes, pragma works, comments/test files ignored, current tree passes with no stale entries).
- Known limit (unchanged): it is still a window heuristic (40 lines before / 20 after must contain `companyId`), not a per-table check.

### TEN-07 — client-supplied work-order id — FIXED & VERIFIED
- Mobile does not depend on it: `routes/mobile.ts` has no work-order create (only `/field/work-orders/:id/commands`); the only HTTP caller of `createWorkOrder` is `POST /work-orders`, and the frontend sends no `id`. Valid UUID client ids still work (idempotent command boundary kept).
- Before: `id: 'not-a-uuid'` -> `201` (expected 400); an existing id of another tenant -> `500` (expected 409), i.e. 500 vs 201 existence oracle.
- Change (`routes/workOrders.ts`): `validateClientWorkOrderId` (UUID or absent, else `400 Validation failed` with `details`) ahead of `validateWorkOrderCreate`; `isWorkOrderIdCollision` maps a P2002 on the primary key to `409 { error: { code: 'WORK_ORDER_ID_CONFLICT', message: 'Work order id is not available' } }`. Own-tenant and foreign-tenant collisions return byte-identical bodies; the victim row is verified unchanged.
- Tests: 3 in the HTTP suite (`TEN-07`), all green after.

### RBAC-03 — facility revocation vs assigned work orders — FIXED & VERIFIED
- Before (TECHNICIAN and VIEWER): after removing the user's `FacilityAssignment`, `GET /work-orders/:id` still returned `200` (`expected 200 to be 403`). With the detail fix alone, the list still returned the work order (`expected '{"success":true,...' not to contain '<id>'`).
- Change (`routes/workOrders.ts`): list filter for TECHNICIAN/VIEWER/REQUESTER is now only `facility.assignments.some(userId)` (the `assignedToId` OR branch is gone); detail drops the `personallyAssigned` bypass and always requires `assertFacilityAccess` for non-admins. A side effect: an assignee also loses read access when the facility is inactive (the facility check already refuses inactive facilities for writes).
- Search (`routes/search.ts`): it was NOT exploitable: `workOrderWhere.facilityId = { in: accessibleFacilityIds }` is ANDed for every non-admin, so the technician `assignedToId` OR was dead. I removed the misleading branch (cosmetic) and the test proves it for both roles.
- Tests: HTTP `RBAC-03` x2 roles (control: both users read via detail/list/search while assigned; after revocation 403 / absent / absent; a still-assigned technician unaffected), plus mocked `workOrders.test.ts` (one updated expectation, one new "assignee without facility assignment -> 403"). All green.

## 2. Verification commands and counts

```
cd backend
export U=postgresql://test:test@127.0.0.1:55432/neryth_fix3
DATABASE_URL=$U DIRECT_URL=$U npx prisma migrate deploy           # up to date
RUN_POSTGRES_INTEGRATION=1 NERYTH_TENANT_NEGATIVE_DATABASE_URL=$U DATABASE_URL=$U DIRECT_URL=$U \
  JWT_SECRET=ci-test-secret-key-not-for-production NODE_ENV=test \
  npx vitest run src/__tests__/integration/tenant-negative-http.postgres.test.ts \
                 src/__tests__/integration/tenant-prisma-operations.postgres.test.ts
```
- New postgres suites (configured): 2 files, 170 tests = 167 passed + 3 expected-fail (TEN-10 tx visibility, TEN-NEW-01 x2), ~6 s, repeated 3 times with identical results.
- Same two files with the env absent: 2 files pass (one assertion each), and they do not import the app/config (checked with `env -u DATABASE_URL -u JWT_SECRET`).
- Full backend `vitest run` (DATABASE_URL/JWT_SECRET set, opt-in absent): 380 files passed, 25 skipped, 6979 passed / 160 skipped (this includes other agents' concurrent edits).
- `npx tsc --noEmit`: exit 0. `npm run lint`: 0 errors, 2 warnings, both in `services/timeEntryService.ts` (not mine). `node backend/scripts/check-raw-sql-scope.cjs`: PASS.
- Touched-module files re-run: `workOrders.test.ts` (75), `facilities.test.ts`, `operationalFacilityScope.test.ts`, `tenantAccess.test.ts`, `src/config/*`, `tenantPrisma.transaction/upsert`, `tenant-isolation.test.ts`: green.

Remaining risk: the HTTP suite is opt-in (needs a disposable loopback Postgres); a CI job must set `RUN_POSTGRES_INTEGRATION=1` and `NERYTH_TENANT_NEGATIVE_DATABASE_URL`, otherwise it passes as "skipped". `package.json` is not mine; suggested script: `"test:tenant-negative:postgres": "vitest run src/__tests__/integration/tenant-negative-http.postgres.test.ts src/__tests__/integration/tenant-prisma-operations.postgres.test.ts"`. The suite leaves its synthetic rows in the database (as the existing hostile gate does); use a disposable database.

## 3. RBAC-01 — analysis only (no behaviour change)

What the code does: `routes/facilities.ts` POST (ADMIN-only, rule 10) takes `sector` and calls `seedFacilityDefaults(companyId, sector)` (sector-specific facility types, maintenance types, ranks); PUT (ADMIN) takes `sector` and flips `checkFacilityFeature` immediately for CERTIFICATES / SURVEYS / COMPLIANCE / FLEET. `canManageSectors` is false for ADMIN in `config/rbac.ts` but nothing enforces it.

What breaks if sector writes were SUPER_ADMIN-only:
1. Onboarding: `frontend/src/pages/Onboarding.tsx` step "sector" lets the first tenant ADMIN pick a sector and calls `POST /facilities` with it; registration only creates an ADMIN. Every new facility would be `DEFAULT` with no sector modules and no sector defaults.
2. No one could change it afterwards: there is no sector endpoint in the admin plane (no `sector` handling in `routes/admin.ts` / `godDashboard.ts`), and a tenant SUPER_ADMIN cannot be created through tenant APIs (personnel / tenant-access services block it). "SUPER_ADMIN only" would mean database edits.
3. Restricting only PUT is security theatre: an ADMIN can create a new facility with any sector at creation (rule 10 requires them to be able to), so entitlement is not protected unless creation is restricted too.
4. I found no UI that edits `sector` after creation (Facilities/FacilityDetail only show a badge), so a PUT restriction would break no screen, but it also would not stop anything.

Recommendation: decide whether sector is a commercial entitlement. If NO (my reading: sector presets are configuration/terminology, not billing), amend CLAUDE.md rule 6 to "sector is chosen by tenant ADMIN per facility; feature flags and plan limits are platform-only" and have `rbac-matrix.test.ts` stop asserting `canManageSectors` as if it were enforced (RBAC-07). If YES, gate the sector-gated modules by plan (`planService.canUseFeature`) instead of by who edits the field, and add an admin-plane sector endpoint (`tenant.manage`, audited) plus make tenant PUT reject a sector change. Do not ship the PUT-only restriction.

## 4. Part B — negative cross-tenant suite

File: `backend/src/__tests__/integration/tenant-negative-http.postgres.test.ts` (+ `tenantNegativeResources.ts` table, `tenantNegativeHarness.ts`, `tenantNegativeGate.ts`, `tenantNegativeDb.ts`).

Design: boots the real `app` from `index.ts` (real middleware chain: CSRF, sanitize, tenant resolver, rate limiters, real routers, real tenant Prisma extension, real Postgres) with only process side effects stubbed (HTTP listen, queues/workers, Redis revocation lookup answers "not revoked", sockets, schedulers) and `ADMIN_JWT_SECRET` set so the `/admin` checks are not vacuous. Two tenants A and B, each with 2 facilities (F1, F2) and ADMIN / MANAGER / TECHNICIAN / VIEWER / REQUESTER (non-admins assigned to F1 only). Tokens are minted per request (many mutations legitimately bump the actor's authorization version).

Every negative is paired with controls so a refusal cannot be vacuous: the owner's identical request must succeed (2xx), and B's own request on B's own row must succeed (the attacker credentials are valid). A refusal means 403/404 (400/409/422 accepted for write refusals), no victim marker in the body, lists must not contain the victim id, and a DB fingerprint of the victim row (and child counts) must be unchanged. Adding a resource = one entry in `resources` (seed, fingerprint, and the verbs that apply). Same-tenant facility isolation reuses the same table (`facilityScoped` verbs): a MANAGER of F1 must succeed on an F1 row and be refused the identical request on an F2 row.

### Coverage matrix (result: all pass; ✓ covered, — route does not exist / not applicable, ✗ not covered)

| Resource | read | list | update | delete | child-create | notes |
|---|---|---|---|---|---|---|
| work orders | ✓ | ✓ | ✓ | ✓ | ✓ (checklist item) | + F1/F2 MANAGER read/list/child |
| WO comments | ✓ | ✓ | ✓ | ✓ | ✓ | + F1/F2 read/child |
| WO checklist items | — | — | ✓ (toggle) | ✓ | ✓ (via work orders) | + F1/F2 update/delete |
| WO materials | ✓ | — | ✗ | — | ✗ | apply-bom / consume / return not covered |
| time entries | — | ✓ | ✓ | ✓ | ✓ (timer start) | + F1/F2 list/update/delete |
| WO photos | — | — | — | — | — | no such route; maintenance photos below; WO documents via documents |
| maintenance records | ✓ | ✓ | ✓ | ✓ | ✓ | + F1/F2 read/list |
| maintenance photos | ✓ | ✓ | ✓ (caption) | ✗ | ✗ (upload is multipart) | + F1/F2 read/update |
| systems | ✓ | ✓ | ✓ | ✓ | ✓ (part under system) | + F1/F2 read/list |
| parts | ✓ | ✓ | ✓ | ✓ | ✗ (BOM, running hours) | + F1/F2 read/list |
| inventory items | ✓ | ✓ | ✓ | ✓ | ✓ (stock movement) | + F1/F2 read/list |
| stock movements | ✓ | ✓ | — | — | (via inventory item) | read-only ledger |
| purchase orders | ✓ | ✓ | ✓ (PUT, cancel) | — (route disabled, 410) | ✗ (create needs items) | + F1/F2 read/list/update |
| material requests | ✓ | ✓ | ✓ (cancel) | — | ✗ | + F1/F2 read/list |
| suppliers | ✓ | ✓ | ✓ | ✓ | — | tenant-wide by design |
| documents | ✓ | — | ✗ | ✓ | ✗ (upload) | owner control = "past authorization" (no stored blob) |
| document download | ✓ | — | — | — | — | same |
| manuals | ✓ | ✓ | ✗ | ✓ | ✗ | + F1/F2 read/list |
| certificates | ✓ | ✓ | ✓ | ✓ | ✗ | + re-parent to foreign facility refused; facility selector = attacker's own facility |
| surveys | ✓ | ✓ | ✓ | ✓ | ✗ (findings) | re-parent field is ignored (row verified unchanged) |
| QR codes | ✓ (part, system, facility labels) | — | — | — | ✗ (batch) | TEN-NEW-01 pinned |
| users / personnel | ✓ | ✓ | ✓ (role) | ✗ (legacy endpoints retired) | ✓ (invitation with foreign facility/rank) | + PATCH facilities and operational-rank with foreign ids |
| ranks | — | ✓ | ✓ | ✓ | ✓ (operational-rank assign) | |
| shifts | — | ✓ | ✓ (status) | — | ✓ | + F1/F2 list/update/child; handover not covered |
| API keys | — | ✓ | ✓ | ✓ (revoke) | ✓ (create with foreign facility) | + rotate; usage not covered |
| webhooks | — | ✓ | ✓ | ✓ | — | `test` / `replay` deliberately not called (they make outbound requests) |
| integrations | — | ✓ | ✓ | ✓ | ✓ | `webhook/receive` not covered |
| notifications | — | ✓ | ✓ (read) | ✓ | — | |
| reports | ✓ | ✓ | — | ✓ | ✗ (generate) | + export |
| devices | — | ✓ | ✓ (force-remove) | ✗ | — | |
| facilities | ✓ | ✓ | ✓ | ✓ | ✓ (TEN-01 type ref) | + mass assignment of `companyId` |
| facility types | — | ✓ | ✓ | ✓ | — | |

Dedicated tests: tenant ADMIN and tenant SUPER_ADMIN JWT against 14 platform-admin endpoints (`/admin/tenants` incl. POST/PATCH/suspend, `/admin/god/*`, `/admin/analytics`, `/admin/usage`, `/admin/support`, `/admin/activity`, `/api/health/detailed`, both `/api` and `/api/v1`) -> all 401, tenants unchanged, nothing planted; mass assignment of `companyId` on facility create/update and work-order create; work-order create/update with a foreign facility / system / part / assignee; global search never returns the other tenant's names for all five roles; facility-scoped MANAGER of F1 vs a work order of F2 (read, list, child) and 13 more resources.

Not covered at all: maintenance types, PM thresholds, BOM, running hours, SLA, checklist templates/responses, compliance (checks/frameworks), fleet, dashboard, predictions, measurements, AI conversations/RAG, notification preferences, support, feedback, external API (API-key auth), mobile, socket rooms, document upload / maintenance photo upload (multipart), webhook test/replay, inbound integration webhook, PO/MR creation and transitions other than cancel.

## 5. Files

Modified:
- `backend/src/config/tenantPrisma.ts`
- `backend/src/routes/facilities.ts`
- `backend/src/routes/workOrders.ts`
- `backend/src/routes/workOrders.test.ts` (one expectation updated, one test added)
- `backend/src/routes/search.ts`
- `backend/scripts/check-raw-sql-scope.cjs`

Created (all tests/helpers):
- `backend/src/config/tenantPrisma.failClosed.test.ts`
- `backend/src/__tests__/rawSqlScopeGuard.test.ts`
- `backend/src/__tests__/integration/tenant-prisma-operations.postgres.test.ts`
- `backend/src/__tests__/integration/tenant-negative-http.postgres.test.ts`
- `backend/src/__tests__/integration/tenantNegativeResources.ts`
- `backend/src/__tests__/integration/tenantNegativeHarness.ts`
- `backend/src/__tests__/integration/tenantNegativeGate.ts`
- `backend/src/__tests__/integration/tenantNegativeDb.ts`
- `docs/audit/_raw/fix-tenant-rbac.md` (this file)

Raw-SQL exemptions added (all in the script's `ALLOWLIST`, matched by file + SQL text, no line numbers; I read every site; no source files were edited):
1. `routes/godDashboard.ts` — `SELECT 1` DB latency ping.
2. `routes/index.ts` — `SELECT 1` health ping.
3. `services/coreReadiness.ts` — `SELECT 1` readiness ping.
4. `services/jobQueue.ts` — `to_regnamespace('pgboss')` catalog lookup, no tenant data.
5. `services/analyticsService.ts` (5 callsites: `activity_logs`, `users`, `work_orders`) — platform-plane analytics, only reachable through `authenticateAdmin` (`routes/adminAnalytics.ts`); cross-tenant by design.
6. `services/mobileAttachmentService.ts` — `$queryRaw(query: Prisma.Sql)` interface member declaration, a type, not a call.
7. `services/mobileDeletionService.ts` — same, interface declaration.
8. `services/sendgridDeliverabilityMonitor.ts` (2 callsites) — `platform_provider_states` singleton row, no `companyId` column.
9. `utils/pgvector.ts` — `Prisma.raw` vector literal fragment (`::vector`), composes no table/predicate. (The JSDoc example line in the same file is now skipped as a comment.)

If you prefer inline `// @neryth/raw-sql-scope -- reason` pragmas, they would go on the 14 callsites above (files owned by other agents) and the `ALLOWLIST` can be deleted.

Changes needed in files I do not own:
- `backend/src/routes/qrCodes.ts` (TEN-NEW-01): `resolveEntityName`, case `'facility'`: replace `where: { id: entityId, ...facilityScope }` with `where: { AND: [{ id: entityId }, facilityScope] }`; then flip the two `it.fails` described in section 0.
- `backend/package.json` (optional): add the `test:tenant-negative:postgres` script and a CI job that sets the opt-in env (section 2).
- `docs`/`CLAUDE.md` (optional, RBAC-01 decision): rule 6 wording per section 3.
