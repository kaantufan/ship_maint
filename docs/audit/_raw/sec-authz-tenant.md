# Authorization / RBAC / Multi-tenant isolation audit (static)

Repo: neryth-audit-20261114.nosync, branch audit/full-system-audit-20261114 (53d6ee9f). Date: 2026-11-14.
Method: read-only static review plus two offline guard scripts. No requests to production, no dependency install.
All paths are relative to `backend/src/` unless prefixed.

Guard script output (run as-is):
- `node backend/scripts/check-raw-sql-scope.cjs` -> "scanned 657 files; 73 raw-SQL callsites, 12 exempted; PASS".
- `node backend/scripts/check-upsert-scope.cjs` -> "9 upsert callsites, 0 exempted; PASS".
- Own scan (python, same files): 207 raw-SQL callsites incl. tagged templates; only 15 lack `companyId` in the SQL text and all 15 are benign (advisory locks, `SELECT 1`, platform-only tables, type declarations).

Result summary: 0 Critical, 0 High, 6 Medium (4 of them architectural/potential), 12 Low. No exploitable cross-tenant read or write was found on the HTTP, socket, worker or API-key paths that were read. The isolation is app-layer only (no RLS).

---------------------------------------------------------------------------------------------------

## 1. How isolation works

1. Identity -> tenant. `middleware/auth.ts:authenticate` (line 166) verifies the HS256 JWT, checks revocation, then loads the user through `getTenantPrisma(decoded.companyId).user.findFirst({id})` (auth.ts:255), so the user row must belong to the claimed company. `req.user.companyId` therefore comes from the DB row, never from body/query/header. Verified by grep: no tenant-plane handler reads `companyId` from `req.body|query|params|headers` (only admin-plane routes do, by design). Cross-check against host tenant: auth.ts:337 (`user.companyId !== req.tenantId` -> 403, skipped only for god impersonation).
2. Host tenant resolution (`middleware/tenantResolver.ts:28-148`) is defence-in-depth only: subdomain / custom domain -> `req.tenantId`. `app` subdomain and localhost skip it (lines 38, 65). Caddy pins `X-Forwarded-Host/For` to real values (`Caddyfile:134-148`) so the header cannot be spoofed through the proxy.
3. Query scoping. `config/tenantPrisma.ts:getTenantPrisma(companyId)` is a Prisma `$extends` query extension:
   - scoped model allow-list `TENANT_SCOPED_MODELS` (tenantPrisma.ts:7-97, 86 models, matched case-insensitively);
   - `findMany/findFirst/count/aggregate/groupBy/updateMany/deleteMany`: spreads `companyId` last into `where` so a caller-supplied companyId is overridden (lines 154-235, 272-278, 305-309);
   - `findUnique` is rewritten to `findFirst` on the base client with companyId (186-213);
   - `update/delete`: requires `id` or a selector carrying the exact companyId, adds companyId to `where`, strips `companyId` from `data` (236-304);
   - `create/createMany/upsert`: forces companyId, checks compound-unique inner companyId, strips it on update (311-360);
   - soft-delete filtering for user/facility/system/part/workOrder/inventoryItem/supplier (103-111) with `_includeDeleted` escape hatch (160).
4. Facility scoping: `middleware/facilityResolver.ts` (param -> query -> `X-Facility-ID` -> body; tenant lookup; non-admin needs `FacilityAssignment`), `middleware/facilityAccess.ts` (`assertFacilityAccess`, `assertWorkOrderAccess`, `getAccessiblePartFacilityId`, all reject non-string selectors), `services/facilityScopeService.ts` (`getAccessibleFacilityIds`, `assertEntityFacilityAccess`, `parseOptionalFacilitySelector`, `DOCUMENT_FACILITY_INCLUDE`).
5. DB layer: 100 composite FKs `(id, companyId)` in schema.prisma bind child rows to the same tenant at DB level (e.g. systems->facility `systems_facility_company_fkey`, schema.prisma:995). About 60 other relations to tenant models are still single-column FKs (see TEN-02). PostgreSQL RLS is NOT present (see TEN-06).
6. Mutations on sensitive paths re-authorize inside the transaction under row locks (`lockAuthorizedWorkOrderExecution` services/workOrderService.ts:110-253, `withLockedWorkOrderAccess` socket/middleware/socketAuth.ts:295-420, personnel/rank/PM/checklist services). Raw SQL carries explicit `"companyId"` predicates.
7. Non-request contexts: BullMQ/pg-boss workers receive `companyId` in the job payload (producers are server code) and open `getTenantPrisma(job.companyId)` (workers/pdfWorker.ts:486, services/webhookService.ts:94,129,189); cron jobs that scan all tenants (`utils/notifications.ts:22-420`, `utils/workOrderScheduler.ts:17-213`, `services/planService.ts:173`) use the global client but write explicit `companyId`.
8. Socket.io rooms are named from the verified scope `companyId + facilityId + workOrderId` (socket/socketServer.ts:83-90, 596-642); join/typing/send re-resolve scope each time (657-760); emits use the same helper (830-861). SSE is keyed by authenticated userId (routes/notificationStream.ts:32-52) and closed at token expiry.
9. RAG: both vector queries filter `de."companyId" = $2 AND de."facilityId" = $N`, anchors and neighbours re-filtered (services/ai/ragPipeline.ts:984-1010, 1061-1110); facility is authorised by the route (`routes/ai.ts:99, 229`); the only global-client use in chatService is the shared System KB (`chatService.ts:561`).
10. Files: object keys are `<companyId>/<category>/<uuid><ext>` (services/storageService.ts:88-110, 235-236) and re-asserted on read; downloads go through authenticated routes with facility checks (routes/documents.ts:582-646, routes/manuals.ts:1249-1327, routes/maintenance.ts:664-720); `/uploads` is explicitly denied (middleware/protectedUploads.ts, index.ts:545); signed `/api/files/download` is an HMAC bearer capability with 24 h cap (storageService.ts:751-800); branding assets are the only public category.
11. API keys: key embeds the company id (`services/apiKeyScope.ts:40-70`), lookup is `getTenantPrisma(companyId).apiKey.findFirst({prefix})`, bcrypt compare, plan gate, per-key rate limit (`middleware/apiKeyAuth.ts:96-212`); scope = permissions + explicit facility list, enforced in every external handler (`routes/externalApi.ts:131-380`). Creation requires ADMIN + plan, validates facilities against tenant (`routes/apiKeys.ts:41-48, 86-135`).

---------------------------------------------------------------------------------------------------

## 2. Route coverage table

Mounts: `routes/index.ts` (v1 router is mounted at `/v1` AND at `/` for compatibility, index.ts:233-238; mobile only at `/v1/mobile`, 229-231). Global chain before routes (index.ts:157-430): cutover guard, CORS, body parsers, sanitize, resolveTenant, usage metering, CSRF, audit; `/api` rate limiter 472. "auth" is per-route `authenticate` unless stated. "TP" = uses `getTenantPrisma`. Raw global `prisma` is listed only when present.

| Route module (mount) | Auth | Tenant client | Role gate | Facility gate | Notes |
|---|---|---|---|---|---|
| auth.ts (/auth) | public for login/refresh/verify/reset; `authenticate` elsewhere | TP + raw prisma pre-auth | ADMIN for terminology | n/a | pre-auth flows use global prisma by necessity; auth slice |
| adminAuth/adminBootstrap (/auth) | admin-plane login | raw prisma | n/a | n/a | other slice |
| impersonationHandoff (/auth/impersonation) | public one-time code | raw | n/a | host/tenant check line 28 | see RBAC-05 |
| registration (/register) | public | raw prisma | n/a | n/a | rate limited (index.ts:504) |
| subscription (/subscription) | authenticate | service by req.user.companyId | ADMIN (router.use) | n/a | read-only billing view |
| admin*, godDashboard (/admin/*) | `authenticateAdmin` + non-recovery + bootstrap (index.ts:166-174) | raw prisma (platform plane) | per-route `requireAdminPermission` (all routes except GET /me); god: exact PLATFORM_ADMIN | n/a | separate secret, issuer/audience (auth.ts:392-396); see RBAC-06 |
| facilities (/facilities) | yes | TP | ADMIN for POST/PUT/DELETE | list/:id assignment check | TEN-01, RBAC-01 |
| facilityTypes, maintenanceTypes | yes | TP | ADMIN writes | tenant-wide by design | no tests |
| systems, parts | yes | TP | ADMIN writes | GET/:id facility check; create verifies system/facility | composite FK on systems->facility |
| maintenance (/maintenance) | yes | TP | TECHNICIAN writes, MANAGER review | `resolveMaintenanceParent`, `buildActivePartScope` | photos download via parent scope |
| work-orders (workOrders.ts) | yes | TP | TECHNICIAN writes; `hasPermission` on create/update/assign/delete | `requireWorkOrderFacilityAccess` on :id writes; GET :id facility OR personal assignment | RBAC-02, RBAC-03, TEN-07 |
| work-orders comments | `router.use(authenticate)` | TP in tx | TECHNICIAN writes | `withLockedWorkOrderAccess` | emits scoped |
| work-orders materials | yes | TP | none at route; service checks (workOrderMaterialService.ts:394) | service | REQUESTER redaction at service:655 |
| time-entries | yes | TP | VIEWER/TECHNICIAN/MANAGER per route | `resolveWorkOrderParent` | mounted at /time-entries with inner /work-orders/... paths (unusual URL; frontend has no caller) |
| shifts | yes | TP | MANAGER create, TECHNICIAN handover; read VIEWER+ (service) | assertFacilityAccess in service | locked actor checks |
| checklists | yes | TP (service) | MANAGER writes; reads open | facility via service | RBAC-04 |
| sla | yes | TP | ADMIN exact (config), MANAGER (attach/breaches) | `resolveSLAFacilityContext` + module guard | REQUESTER gets status projection only |
| pm-thresholds | yes | TP (service) | MANAGER writes; TECHNICIAN+perm for /check | derived from Part parent | strict body whitelist |
| documents (/documents) | yes | TP | TECHNICIAN writes | `assertDocumentFacilityAccess` | malware scan gate on download |
| manuals (/manuals) | yes | TP | `hasPermission('DOCUMENT_MANAGE')` writes, ADMIN delete | `userCanAccessManual`, `checkFacilityAccess` (uses global prisma, no isActive check) | list scoped to assigned + org-wide |
| personnel (/personnel) | yes | TP | `canManagePersonnelMiddleware` | rank + facility cascade in service | create/role/state moved to tenant-access |
| tenant-access | yes | TP | `requireExactTenantAdmin` (role === ADMIN) | n/a | SUPER_ADMIN blocked as target/role |
| ranks | yes | TP | admin or canCreateRanks (delete ADMIN) | n/a | cascade rules in tx |
| inventory, suppliers | yes | TP | ADMIN writes; reads all roles (capability INVENTORY_READ/SUPPLIERS_READ = REQUESTER+) | `operationalScope` / `assertEntityFacilityAccess` | suppliers are tenant-wide by design |
| purchase-orders, material-requests, procurement-inbox, procurement/reconciliation | yes | TP | role checks mostly in services (procurementAuthorizationService.ts:129,162,194,282); reconciliation MANAGER | `assertFacilityAccess` / service | no route-level tests |
| parts/:id/running-hours, parts/:id/bom | yes | TP | TECHNICIAN/ADMIN writes | part -> facility scope | BOM validates item in same facility |
| fleet (/fleet) | mount-level authenticate, VIEWER, facilityResolver, FLEET feature | TP | VIEWER | req.facility | cache key company+facility |
| qr (/qr), scan (/scan) | qr: yes; scan: public redirect, no DB | TP | none | `resolveEntityName` scoped | TEN-11 |
| branding (/branding) | `/public` host-bound; rest authenticate | TP + raw (public) | ADMIN writes | n/a | company-wide, id from req.user |
| api-keys, webhooks, integrations | yes | TP | ADMIN + plan feature | facility verified | integrations webhook/receive is public HMAC (see Verified) |
| devices, notifications, notification-preferences, support, feedback | yes | TP | per-user ownership; feedback admin routes ADMIN | n/a | own-row filters verified |
| notifications stream (SSE) | yes | n/a | none | user keyed | closes at token expiry |
| ai (/ai) | yes | TP | VIEWER (chat), MANAGER (embed) | `assertFacilityAccess`, conversations filtered by userId | rate limits by user |
| predictions, measurements, reports, dashboard, search | yes | TP | VIEWER/MANAGER | facilityResolver + parent checks; caches keyed by company+scope | no route tests for dashboard/search |
| demo | yes | TP | ADMIN | n/a | clear needs password + trial status |
| certificates, surveys, compliance | mount: authenticate+VIEWER+facilityResolver+feature | TP | TECHNICIAN+perm writes, MANAGER close/update | `assertFacilityAccess` per resource | TEN-05 |
| external (/external) | API key | TP via key company | permission per route | key facility list | verified |
| mobile (/v1/mobile) | mobile token service (`authenticateMobile`) | TP (services) | capability-based | lease facility scope, sync processor re-locks | sampled only |
| error-report (/error-report) | public | raw (platform table) | n/a | n/a | rate limited, no tenant data |
| emailDeliveryWebhook, sendgridEventWebhook | signature-verified, mounted in index.ts | service | n/a | n/a | other slice |
| mobile-private uploads (/mobile-private) | signed capability PUT | runtime | n/a | n/a | Caddy proxies `/mobile-private/*` |

Unmounted-but-registered: `utils/bullboard.ts` (see TEN-08).

---------------------------------------------------------------------------------------------------

## 3. Findings

Severity counts: Critical 0, High 0, Medium 6, Low 12.

### TEN-01  Cross-tenant foreign-key injection via `facilityTypeId`   | Low | Confirmed
- Component: `routes/facilities.ts` POST (line 341, 396) and PUT (498, 504); `middleware/validators.ts:56-59, 66-69` (isUUID only).
- Path: `POST /facilities` or `PUT /facilities/:id` with `facilityTypeId` = UUID of a FacilityType owned by another tenant -> `tx.facility.create/update({ data: { facilityTypeId } , include: { facilityType: true }})`. The tenant extension scopes the Facility row, not the nested relation; DB FK is single-column (`schema.prisma:941-942`, baseline migration line 1795, `ON DELETE SET NULL`).
- Preconditions: tenant ADMIN of A who knows B's FacilityType UUID (random v4, not enumerable; needs a leak).
- Impact: response returns B's `facilityType` (name, description); B deleting that type later nulls A's facility field (cross-tenant side effect). No write to B's data.
- Root cause: FK accepted without tenant lookup; no composite FK.
- Smallest fix: in both handlers, before write, `if (facilityTypeId) { const ft = await tx.facilityType.findFirst({ where: { id: facilityTypeId }, select: { id: true } }); if (!ft) -> 400 INVALID_FACILITY_TYPE }` (the tenant client scopes it).
- Negative test: extend `routes/facilities.test.ts`: tenant A admin posts tenant B facilityType id -> 400, and DB facility has null type.

### TEN-02  Tenant binding of ~60 relations exists only in application code   | Medium | Architectural risk
- Evidence: 100 composite `(id, companyId)` FKs exist, but relations such as `WorkOrder.assignedTo/facility/system/part/createdBy`, `Document.facility/system/part/workOrder/uploadedBy`, `FacilityAssignment.user/facility`, `PartAssignment.user/part`, `MaintenanceRecord.part/performedBy`, `TimeEntry.user/workOrder`, `Notification.user`, `WorkOrderComment.user/workOrder`, `Facility.facilityType`, `User.rank` are single-column (listing generated from schema.prisma; baseline migration lines 1825-1865 for work_orders). Every write path that I read validates these in code (work orders `validateWorkOrderRelations` workOrderService.ts:266-337; maintenance :93-249; inventory supplier :381-430; BOM bom.ts:270-290; PO items purchaseOrderService.ts:327-333; personnel assignments personnelAuthorizationService.ts:508-578; surveys surveyService.ts:235-250). The only miss found is TEN-01.
- Impact: one forgotten check = cross-tenant reference (and relation `include` then reads the foreign row, because includes are not scoped).
- Fix (smallest): add composite FKs `(fk, companyId) -> (id, companyId)` for the highest-risk relations first: `work_orders.assignedToId`, `documents.workOrderId/systemId/partId`, `facility_assignments.userId/facilityId`, `part_assignments.*`, `facilities.facilityTypeId`. Pattern already used (schema.prisma:995, 1460, 1647). Needs data audit first (`scripts/audit-work-order-assignees.ts` exists).
- Test: `__tests__/integration/hostile-isolation-release-gate.postgres.test.ts`: insert cross-tenant FK with the base client and expect a constraint error.

### TEN-03  Tenant extension has silent bypass classes; protection relies on conventions   | Medium | Architectural risk (Potential)
- Evidence (`config/tenantPrisma.ts`): no handlers for `findUniqueOrThrow`, `findFirstOrThrow`, `createManyAndReturn` (Prisma ^5.22 exposes all three); raw SQL and relation `include/select/some/every` are not scoped; 24 models are outside the allow-list. Of those, with a `companyId` column: `LoginAttempt` (nullable), `Subscription`, `SubscriptionEvent`, `SubscriptionUsageSnapshot`, `SelfServiceEnrollment`, `InventoryBalanceCheckpoint`, `UsageThreshold`, `UsageAlert`; `ComplianceSection` has no companyId (tenant only via `framework.companyId`, routes/compliance.ts:189-203, complianceService.ts:207, 465 filter it explicitly). All call sites I read pass explicit companyId (e.g. procurementReconciliationService.ts:51, usageAnalyticsService.ts:158-183). `godAuditLog` is in the allow-list (line 52) but has no `companyId` column, so any tenant-client use would throw rather than leak.
- Current exposure: none found; grep shows zero non-test uses of `findUniqueOrThrow/findFirstOrThrow/createManyAndReturn` (the hostile gate test calls them on the base client).
- Needs verification: that `getTenantPrisma(A).workOrder.findFirstOrThrow({where:{id: B's}})` returns a B row today (extension keys are per operation; I did not run it).
- Fix: add `findFirstOrThrow`/`findUniqueOrThrow` handlers delegating to the existing findFirst/findUnique logic, and an ESLint `no-restricted-properties` rule for the three methods plus `$queryRawUnsafe/$executeRawUnsafe` outside an allow-list. Remove `godAuditLog` from the set.
- Test: new cases in `__tests__/integration/tenant-isolation.test.ts` (TENANT-INT-09 "known potential leak vectors") against the Postgres harness.

### TEN-04  Raw-SQL scope guard only matches the `...Unsafe` variants   | Low | Confirmed
- Evidence: `backend/scripts/check-raw-sql-scope.cjs:34` `RAW_SQL_PATTERN = /\$(?:queryRawUnsafe|executeRawUnsafe)\s*[(<]/`; most of the 207 raw callsites are tagged `$queryRaw`/`$executeRaw` and are not linted. The check is also a 60-line text window for the word "companyId", not a per-table check.
- Impact: a future tagged-template query on a tenant table without `companyId` passes CI. My manual pass found none today.
- Fix: widen the regex to `\$(?:query|execute)Raw(?:Unsafe)?`, keep the pragma, and skip files under `__tests__`. Expect ~15 pragma additions for the benign sites listed above.
- Test: add a fixture case to the script's test or a vitest wrapper that runs it.

### TEN-05  Sector feature gate is keyed to the caller-supplied facility, not to the resource   | Low | Confirmed
- Evidence: `routes/index.ts:218-220` apply `facilityResolver, checkFacilityFeature('CERTIFICATES'|'SURVEYS'|'COMPLIANCE')` using `facilityId` from param/query/header/body; handlers never read `req.facility` (grep of certificates/surveys/compliance: no hits). `GET /certificates/:id` (certificates.ts:217), `GET /surveys/:id` (surveys.ts:211), `GET /compliance/checks/:id` (compliance.ts:281) only check facility access of the resource itself.
- Path: user assigned to facility A (feature on) and B (feature off by sector) calls `GET /certificates/<B cert>?facilityId=A` -> gate passes on A, data of B returned.
- Impact: sector-entitlement bypass only; tenant and facility authorization still hold.
- Fix: in those handlers assert `resource.facilityId === req.facility.id` (or evaluate `isSectorFeatureEnabled` for the resource's facility).
- Test: extend `__tests__/integration/facility-isolation.test.ts` FACILITY-INT-04 with a mismatched facility.

### TEN-06  No PostgreSQL RLS; isolation is a single layer   | Medium | Architectural risk
- Fact: the current migration set (76 directories, baseline `20260710120000_v76_baseline`) contains no `ENABLE ROW LEVEL SECURITY`, `CREATE POLICY` or `app.current_tenant` setting; none in `src/`. The May audit (`docs/audits/NERYTH_SECURITY_AUDIT_FULL_6MAY.md` P0-15) refers to a `20260211100000_add_rls_policies` migration that no longer exists in the tree, so RLS was lost in the baseline squash or removed. Production now connects as `neryth_app` (`docker-compose.prod.yml:120, 274`), a prerequisite for RLS.
- Realistic assessment of adding RLS:
  - Value: protects against the exact classes in TEN-02/03 (forgotten scope, raw SQL, `include` leaks) and SQL injection/RAG poisoning, since a compromised handler could not read another tenant.
  - Cost/risk: every query must run in a transaction with `SET LOCAL app.tenant_id` (Prisma pool + `$extends` can do it per request via `$transaction`, but costs one round trip and breaks the many "fire and forget" non-transactional paths); cross-tenant jobs (cron, webhook lookup before tenant is known `routes/integrations.ts:316`, login, registration, admin plane, `planService`, usage metering) need a separate BYPASSRLS role or a policy exception; the 100 composite FKs and `FOR UPDATE` raw SQL need testing under the restricted role; pgvector search plans must be re-benchmarked.
  - Recommended path: phase 1 - add composite FKs (TEN-02); phase 2 - RLS in shadow mode on 5-6 hot tables (work_orders, documents, document_embeddings, users, facility_assignments, notifications) with `FORCE ROW LEVEL SECURITY`, a `neryth_app` role without BYPASSRLS, and a second `neryth_platform` role for cross-tenant jobs; phase 3 - expand. Do not start before the Postgres hostile gate (item 8 of section 5) covers the real HTTP matrix.

### TEN-07  Work-order create accepts an unvalidated client `id`   | Low | Confirmed
- Evidence: `routes/workOrders.ts:488` passes `req.body` into `createWorkOrder`; `services/workOrderService.ts:14, 418` use `input.id` as primary key; `validateWorkOrderCreate` (validators.ts:419-459) has no `id` rule.
- Impact: (a) a technician with WORK_ORDER_CREATE can submit another tenant's work-order UUID; collision -> P2002 -> HTTP 500 vs 201 is an existence oracle (UUID must already be known); (b) non-UUID ids become unreachable by routes that validate `isUUID` (timer, materials) -> data-integrity noise. No overwrite occurs.
- Fix: `body('id').optional().isUUID()` in `validateWorkOrderCreate`; map P2002 on id to 409.
- Test: `routes/workOrders.test.ts` ("rejects non-UUID id", "foreign id collision returns 409 not 500").

### TEN-08  Queue admin endpoints are gated by tenant roles on shared, all-tenant queues (latent)   | Low | Confirmed (unreachable today)
- Evidence: `utils/bullboard.ts:72-76` mounts Bull Board with `requireRole('ADMIN')` and no `authenticate`; `:352-361` same for retry/clean/pause/resume/job-details. Since nothing sets `req.user` before them they always answer 401, and the `/api/*` variants sit after `app.use('/api', notFoundHandler)` (index.ts:553-556). Caddy does not proxy `/admin/queues` (Caddyfile:320-345).
- Risk: queues carry every tenant's jobs (job data includes companyId, documents, report parameters). If someone "fixes" the 401 by adding `authenticate`, any tenant ADMIN could pause/clean/inspect global queues.
- Fix: delete the mount or put it behind `authenticateAdmin` + `requireAdminPermission('security.manage')`.
- Test: `index.initialization`-style test asserting `/admin/queues` and `/api/admin/queues/x/pause` return 401/404 for a tenant ADMIN token.

### TEN-09  API-key bcrypt verification covers only the first 72 bytes   | Low | Confirmed
- Evidence: key format `gemi_<base64url(companyId)>_<64 hex>` (`services/apiKeyScope.ts:40-45`); for a UUID company id the prefix before the secret is 54 bytes, so bcrypt (`middleware/apiKeyAuth.ts:164`, hash at `routes/apiKeys.ts:117,187`, bcryptjs ^2.4.3) sees only 18 of the 64 secret hex digits. I confirmed offline that `bcryptjs.compareSync` accepts a key that differs after byte 72. 12 of those 18 digits are stored in clear as `prefix`, leaving 24 bits.
- Impact: a DB read (prefix + hash) lets an attacker recover a working key offline in about 2^24 bcrypt-12 evaluations; online guessing is impractical. Tenant binding still holds (company comes from the verified row).
- Fix: store/verify `sha256(rawKey)` (or HMAC with a server secret) in constant time instead of bcrypt; keep prefix for lookup; migrate by re-hashing on next successful auth and force rotation of keys older than the change.
- Test: `routes/apiKeys.test.ts` / `middleware` test that two keys differing only in the tail do not authenticate each other.

### TEN-10  `findUnique` override reads through the base client   | Low | Potential - needs verification
- Evidence: `config/tenantPrisma.ts:207` calls `prisma[delegate].findFirst(...)` on the global client, unlike update/delete which stay on Prisma's `query` callback "to keep the transaction" (lines 251-253, 291-293). Inside `db.$transaction(async tx => tx.<scopedModel>.findUnique(...))` the read would run on another connection, outside the lock/snapshot.
- Current exposure: most services use `findFirst` inside transactions (the code comment at routes/qrCodes.ts:44 shows this is known). `tx.mobileDevice.findUnique` (services/mobileAuthService.ts:544) and `tx.refreshToken.findUnique` (authService.ts:657, 1162) are the in-transaction uses; confirm whether `tx` there is the raw client.
- Fix: implement findUnique via `query(args)` after verifying ownership with a second scoped select, or ban `findUnique` on scoped models by lint.
- Test: `__tests__/tenantPrisma.transaction.test.ts`: findUnique inside a transaction sees an uncommitted insert.

### TEN-11  Authenticated QR images are marked publicly cacheable   | Low | Confirmed
- Evidence: `routes/qrCodes.ts:123, 160` set `Cache-Control: public, max-age=86400`, overriding the global `no-store` for `/api` (index.ts:471). Requests are authenticated and the payload is a scan URL (tenant subdomain + entity id), no secret.
- Impact: a shared cache in front (Cloudflare) could serve one tenant's QR to an unauthenticated user for the same URL; extension-less URLs are not cached by default, so exposure is theoretical.
- Fix: `private, max-age=86400`.
- Test: `routes/qrCodes.test.ts` header assertion.

### RBAC-01  Tenant ADMIN can set a facility's sector (rule 6 not enforced as written)   | Medium | Potential (spec conflict)
- Evidence: CLAUDE.md rule 6 "Only SUPER_ADMIN can manage sectors and feature flags"; `config/rbac.ts:60,125` give ADMIN `canManageSectors:false`; but `routes/facilities.ts:329, 344-347, 486, 509` let `requireRole('ADMIN')` set `sector` on create and update, which drives module availability (`checkFacilityFeature`, sector presets). `canManageSectors/canManageFeatureFlags` are referenced nowhere outside rbac.ts and its test (grep). Rule 10 (facility creation ADMIN-only) and rule 6 conflict for creation.
- Impact: a tenant ADMIN can switch a facility into a sector that enables CERTIFICATES/SURVEYS/COMPLIANCE/FLEET without platform involvement. If sectors are a commercial entitlement this bypasses it; if not, the rule text is wrong.
- Fix: decide the rule. Either gate `sector` changes on PUT with `getRoleCapabilities(role).canManageSectors` (and keep creation with the default sector for ADMIN) or amend CLAUDE.md/test.
- Test: extend `__tests__/integration/rbac-matrix.test.ts` with a route-level case: ADMIN PUT `/facilities/:id {sector}` -> 403 (if enforced).

### RBAC-02  Any facility-assigned TECHNICIAN can move any work order through its lifecycle   | Low | Potential (product decision)
- Evidence: `routes/workOrders.ts:544-551` (status), `571-578` (complete), `625-632` (waiting-reason), `668-675` and following (checklist) require only `requireRole('TECHNICIAN')` + `requireWorkOrderFacilityAccess`; `PUT /:id` (510) and `assign` (597) additionally require `hasPermission`. `lockAuthorizedWorkOrderExecution` (workOrderService.ts:110-250) checks role and facility assignment but not that the actor is the assignee or has WORK_ORDER_* rank permission. Valid transitions include DRAFT->OPEN, ->CANCELLED, CANCELLED->DRAFT (workOrderService.ts:342-348).
- Impact: a technician can release (DRAFT->OPEN), cancel or reopen colleagues' work orders; against rule 3 ("TECHNICIAN cannot approve WOs") if release counts as approval. Completion only creates a PENDING maintenance record, which a MANAGER must review, so PM schedules are not changed.
- Fix: if intended to be restricted, add assignee-or-`WORK_ORDER_MANAGE` check in `lockAuthorizedWorkOrderExecution` for status changes other than IN_PROGRESS->COMPLETED by the assignee.
- Test: `routes/workOrders.test.ts` / `work-execution-lifecycle.postgres.test.ts`: unassigned technician PATCH status -> 403.

### RBAC-03  Facility revocation does not remove access to already-assigned work orders   | Medium | Confirmed
- Evidence: list `routes/workOrders.ts:179-183` (`{ assignedToId: user.id } OR facility assignment`), detail `:447-448` (`personallyAssigned || assertFacilityAccess`), search `routes/search.ts:50-53`. Removing a user from a facility (tenant-access `/:id/facilities`, services/tenantAccessService.ts) does not unassign or block their work orders: no `assignedToId` handling in tenantAccessService.ts / routes/personnel.ts / personnelAuthorizationService.ts (grep). `audits/workOrderFacilityAssignmentAudit.ts` shows the drift is known.
- Path: admin removes technician T from facility F; T keeps `GET /work-orders/:id` (title, description, notes, costs, assignee email, checklist, document metadata, stock movements) for every WO of F that is still assigned to T, and keeps seeing them in list/search. Writes are blocked (`requireWorkOrderFacilityAccess`).
- Impact: rule 9 ("only ASSIGNED facilities") is violated for read access after revocation; exposure is bounded to open WOs previously assigned to T.
- Fix: in tenantAccessService facility change, either reject removal while the user has non-terminal assigned WOs in that facility or null `assignedToId` in the same transaction; and remove the `personallyAssigned` bypass or require the assignment to be in an accessible facility (`workOrders.ts:447`, `:181`, `search.ts:51`).
- Test: new case in `__tests__/integration/work-execution-lifecycle.postgres.test.ts` or `routes/workOrders.test.ts`: after facility removal GET `/work-orders/:id` -> 403.

### RBAC-04  Checklist templates and responses are readable by REQUESTER/VIEWER, including submitter identity   | Low | Confirmed
- Evidence: `routes/checklists.ts:17, 31, 126-128` are `authenticate`-only. `CHECKLISTS_READ` capability is ADMIN/personnel-manager only (`services/capabilityService.ts:77-79`). `getResponses` (services/checklistService.ts:452-471) returns `ChecklistResponse.submittedById` for any role that can see the work order; the work-order routes redact the same person data for REQUESTER (workOrders.ts:43-80).
- Impact: REQUESTER learns who performed the work, contradicting rule 1 and the WO redaction; route/capability drift for template definitions.
- Fix: strip `submittedById` for REQUESTER in `getResponses`, and gate `GET /checklists*` with the CHECKLISTS_READ capability (or `requireRole('VIEWER')`).
- Test: `routes/checklists.test.ts` role matrix.

### RBAC-05  God impersonation is not consented, not read-only and not visible to the tenant   | Medium | Architectural risk
- Evidence: `routes/admin.ts:1057-1200` (permission `tenant.impersonate` + step-up + password re-entry + rate limit 5/15 min; handoff code exchange). Positive: 15-minute token (`services/impersonationHandoffService.ts:15`), admin session/securityVersion re-checked on every request (middleware/auth.ts:228-250), actions flagged `isGodSession/godAdminId` in the activity event (middleware/audit.ts:67-91), `GodAuditLog` row written for issue and failure. Gaps: no tenant opt-in, support-ticket reference or reason field; audit rows live in `GodAuditLog` "invisible to tenants" (admin.ts comment at 1170); an impersonated tenant ADMIN can perform every mutation (create API keys, webhooks, invitations, ranks) because the god flag is not consulted anywhere except activity metadata and demo (grep `isGodSession`: only audit.ts, activityEventService, demo.ts).
- Impact: a compromised platform account or insider can plant persistent access in any tenant (API key, webhook, invited admin) with no tenant-side trace.
- Fix: require `reason` (+ optional ticket id) in the impersonate body and store it; add a `requireNotGodSession` guard on api-keys, webhooks, integrations, tenant-access, personnel, ranks, branding, demo routes (or make sessions read-only by default); surface a tenant-visible audit entry (Activity log filter for `isGodSession`).
- Test: `routes/impersonationHandoff.test.ts` / `godDashboard.authorization.test.ts`: impersonation token POST `/api-keys` -> 403.

### RBAC-06  God routes use an exact-role check that bypasses the permission matrix   | Low | Confirmed
- Evidence: `routes/godDashboard.ts:24-36` allows only `PLATFORM_ADMIN`; `config/adminPermissions.ts:20-45` gives `AdminRole.SUPER_ADMIN` a strict superset, so the most privileged admin role cannot use god routes while two weaker mechanisms exist. The mutating routes add step-up audit; read routes (users PII, sessions across tenants, activity) rely on the role alone. All reads are audited via `recordGodViewAudit` but a write failure of the audit is tolerated (godDashboard.ts:75-83).
- Impact: inconsistent privilege model; also no way to grant a narrower role access. Not an escalation.
- Fix: replace `requirePlatformAdmin` with `requireAdminPermission('tenant.read'|'tenant.manage')` per route.
- Test: `routes/godDashboard.authorization.test.ts`.

### RBAC-07  Role-hierarchy helpers and tests assert constants, not enforcement   | Low | Confirmed
- Evidence: `config/rbac.ts:26 canAssignRole`, `:138 isSelfRoleElevation`, and `ROLE_CAPABILITIES.canManageSectors/canManageFeatureFlags` are unused outside tests (grep). `__tests__/integration/rbac-matrix.test.ts:162-250` verifies the constant table ("Rule 5/6/10") and `requireRole`, not that routes enforce the rules. Real enforcement for rules 7/8 lives in `services/tenantAccessService.ts:342-362, 641` and `personnelAuthorizationService.ts:204-222`.
- Impact: false assurance; RBAC-01 passes the "Rule 6" test while the route allows the action.
- Fix: delete dead helpers or call them from the real paths; re-point tests at the services/routes.

---------------------------------------------------------------------------------------------------

## 4. Verified OK (with evidence)

Isolation mechanism
- Tenant id source is the verified DB user row, never request input: middleware/auth.ts:255, 337; no `req.body|query|params.companyId` in tenant routes (grep).
- Extension override order prevents caller-supplied companyId: config/tenantPrisma.ts:155-157, 171-173, 273-275, 306-308, 313, 330-352.
- 207 raw SQL callsites: tenant tables all carry `"companyId"`; locks are tenant-qualified (e.g. socketAuth.ts:250-257, personnelAuthorizationService.ts:525-562).
- Upsert callsites: 9, all with companyId in where+create (script PASS).
- JWT types separated: tenant secret vs `ADMIN_JWT_SECRET` with issuer/audience (middleware/auth.ts:392-396; config/index.ts:200-206). Tenant token cannot reach admin routes.

Routes / IDOR
- Work order: GET/PUT/status/assign/delete/checklist guarded (workOrders.ts:100-128, 541-760); comments/time/checklist responses via locked parent (workOrderComments.ts:23-235).
- Maintenance record + photos: parent resolved before child lookup (maintenance.ts:640-720, 973-1034).
- Documents/manuals: facility-resolved view/download/delete, malware gate, key scope assertion (documents.ts:517-792, manuals.ts:469-523, 1249-1327; services/storageService.ts:89-109).
- PM thresholds: strict field whitelist, facility derived from Part, update cannot re-parent (pmThresholds.ts:41-135, 190-250).
- Surveys/certificates/compliance: write bodies whitelisted in services (certificateService.ts:352-370, surveyService.ts:207-290); compliance sections reached through `framework.companyId` (complianceService.ts:207, 465).
- QR, search, dashboard, reports, predictions, fleet: scoped by `getAccessibleFacilityIds`; caches keyed by company + scope fingerprint + user for non-admin (dashboard.ts:59-66, 462-470; predictions.ts:133,167,209,243,287; fleet.ts:44).
- Inventory/suppliers/BOM/PO: supplier/part/inventory ids validated in the same facility (inventoryService.ts:381-430, bom.ts:270-300, purchaseOrderService.ts:327-333, 418-424).
- Personnel/tenant-access: SUPER_ADMIN cannot be created or managed through tenant APIs (personnelAuthorizationService.ts:161-187, tenantAccessService.ts:56-60, 294-300, 549-594); self role/state change blocked (personnelAuthorizationService.ts:204-222, tenantAccessService.ts:342-362, 641); rank cascade (permissionCascade.ts:20-60); rank managers cannot touch security fields (personnelAuthorizationService.ts:224-229); exact-ADMIN guard for tenant-access (tenantAccessService.ts:219-243).
- Ranks: non-admin needs canCreateRanks, level + permission cascade, canApprove admin-only (ranks.ts:24-31, 99-132, 138-143).
- API keys: key bound to tenant; facility list required; permissions whitelist; `requireApiPermission` on all four external routes; idempotency scoped by key id (apiKeys.ts:41-135; externalApi.ts:131-380).
- Inbound webhook: signature format check, HMAC, replay guard, company eligibility after signature, tenant client from integration row (integrations.ts:282-410). Outbound webhooks: ADMIN + plan, URL validation, delivery by subscription row under tenant client (webhooks.ts:30-45, services/webhookService.ts:92-146).
- Socket.io: tenant/facility/work-order room names; scope re-resolved per event; revocation path (socketServer.ts:83-90, 596-760, 829-861).
- SSE: per-user map, expiry at token end (notificationStream.ts:28-93).
- RAG: company + facility predicates in every vector query; facility authorised in route; conversation reads filtered by `userId` (routes/ai.ts:99, 229, 442-520; ragPipeline.ts:984-1110, 1370-1385).
- Reports: queue worker re-validates actor and uses tenant client (workers/pdfWorker.ts:475-500); filters parsed strictly (reports.ts:70-140).
- File serving: `/uploads` denied (protectedUploads.ts:34-45, index.ts:545); signed download requires HMAC + expiry cap + tenant key shape (storageService.ts:751-800); branding public endpoint resolves tenant only from Host (branding.ts:281-366).
- Caddy: `/api/internal/*` 404 on public hosts, origin restricted to Cloudflare, X-Forwarded-* normalised (Caddyfile:134-175).
- Rules 1-10 enforcement points: (1) workOrders.ts:43-80, 209, workOrderMaterialService.ts:655, sla.ts:171-173, maintenance.ts:119-222, parts.ts:281-320, time entries `redactTimeEntryRates`; (2) `hasPermission` blocks VIEWER/REQUESTER (auth.ts:504-530) + requireRole on writes; (3) pmThresholds.ts:166-215 (MANAGER) and `/check` needs TECHNICIAN + WORK_ORDER_CREATE (see RBAC-02 for status moves); (4) branding/terminology/SLA/subscription/webhooks/api-keys/integrations/demo all `requireRole('ADMIN')`; billing is read-only in-app (subscription.ts:11); (5) separate admin plane and token; (6) see RBAC-01; (7)+(8) tenantAccessService/personnelAuthorizationService; (9) facilityResolver/assertFacilityAccess plus RBAC-03 exception; (10) facilities.ts:327-330.

Prior-audit sample re-verified (no regressions): SB1 (ai.ts:99, 229), SB2 (manuals.ts:402-460), H1 (workOrders.ts:441-452), run-2 WO list scoping for VIEWER/REQUESTER (workOrders.ts:177-197), run-2 maintenance detail scope (maintenance.ts:256-276), run-3 embed-document facility check (ai.ts:339 onward), M7 webhook coercion (integrations.ts:310), run-2 `requireApiPermission` on external GETs (externalApi.ts:279, 336, 361).

---------------------------------------------------------------------------------------------------

## 5. Negative-test gap list (to drive new tests)

What exists (evidence):
- Extension-level, mock/unit: `__tests__/integration/tenant-isolation.test.ts` (TENANT-INT-01..10: findMany/findFirst/findUnique/update/delete/create/createMany/count/aggregate/groupBy/_includeDeleted), `__tests__/tenantPrisma.{transaction,upsert,softDelete,surveyFinding}.test.ts`, `__tests__/tenantIsolation.appSubdomain.test.ts`, `config/tenantPrisma.softDelete.test.ts`.
- Real Postgres: `hostile-isolation-release-gate.postgres.test.ts:286-355` (two companies x two facilities x six roles: work-order read/updateMany cross-tenant, cross-facility `updateWorkOrder`, requester redaction, assignment revoke, inactive facility, forged mobile principal, pgvector company+facility). Its own last test (`:509`) states it does not claim a 12-principal live HTTP matrix.
- Facility resolver: `facility-isolation.test.ts` (header tamper, assignment, feature gate); RBAC pure/constants: `rbac-matrix.test.ts`.
- Domain: `ai-rag-security`, `vectorSearch.tenantIsolation`, `aiEmbeddingScope`, `manualMediaContainment`, `documents.test` (3 hits), `maintenancePhotos.test`, `pm-thresholds.postgres`, `shift-handover.postgres`, `operations-authorization-races.postgres`, `work-execution-lifecycle.postgres`, `notification-report-lifecycle.postgres`, `mobile-sync-hostile.postgres`, `mobile-account-authority.postgres`, `operationalFacilityScope.test`, `compliance.facility.test`, `externalApi.test` (11), `personnel.test` (8), `auth.test` (55), `workOrders.test` (6), `bom.test` (5), `sla.test` (4).

Heuristic route-test scan (foreign-tenant wording in `routes/<module>*.test.ts`; counts are keyword hits, not proof):
- No route test file at all: adminActivity, dashboard, facilityTypes, maintenanceTypes, materialRequests, procurementInbox, procurementReconciliation, purchaseOrders (service-level postgres tests exist), runningHours, search.
- Test file but zero cross-tenant/IDOR assertions: ai, compliance, demo, devices, facilities, feedback, fleet, manuals, measurements, notifications, notificationPreferences, notificationStream, suppliers, support, systems, tenantAccess, timeEntries, workOrderComments (REST), workOrderMaterials, godDashboard.

Gap list by resource (tenant B cannot read / update / delete tenant A's X, over HTTP with two real tenants):
1. Comments (REST list/post/put/delete + socket room join of foreign WO).
2. Work-order materials (apply-bom, consume, return, GET) and checklist items (`/work-orders/:id/checklist/:checklistId`).
3. Time entries (stop-by-id, PUT, DELETE, costs).
4. Maintenance photos (list/download/caption/delete) and documents on WOs (HTTP level, both tenant and facility).
5. QR codes (single, batch with mixed ids, labels/:facilityId).
6. Certificates / surveys / findings / compliance checks (read, update, close) - tenant and facility.
7. API keys (list/rotate/revoke foreign id), webhooks (update/delete/test/replay foreign id), integrations (update/delete foreign id; `webhook/receive` with a facility from another tenant).
8. Devices (force-remove foreign session id), notifications (read/delete foreign id), notification preferences, support threads, feedback.
9. Ranks (update/delete foreign rank), facility types, maintenance types, suppliers (update/delete/get foreign id), inventory items/movements, PO / material request / procurement inbox / reconciliation foreign ids.
10. Parts, systems, facilities PUT/DELETE foreign ids; PM thresholds HTTP foreign id; runningHours, BOM foreign part/bomId.
11. SLA attach with foreign workOrderId/slaConfigId; shifts/handovers foreign ids.
12. Reports: saved report `:id`, export, delete with foreign id; AI conversations GET/DELETE foreign id; embed-document foreign doc.
13. Search / dashboard: tenant B user must not see tenant A names; non-admin only assigned facilities.
14. Vertical: for every ADMIN-only route, MANAGER gets 403 (no route matrix exists; rbac-matrix tests constants). Suggested single parametrised test iterating the route table in section 2.
15. Admin plane: tenant SUPER_ADMIN/ADMIN token against `/admin/*`, `/admin/god/*` -> 401/403 (godDashboard.authorization.test.ts covers admin roles only; add tenant-token case); impersonation token against sensitive routes (RBAC-05).
16. New regression tests for findings: TEN-01, TEN-05, TEN-07, TEN-09, TEN-10, RBAC-03, RBAC-04.
17. Mass-assignment: PUT/POST bodies containing `companyId`, `role`, `isActive`, `facilityId` of another tenant on user/facility/work-order/part/document endpoints (extension strips companyId but no HTTP-level test).

---------------------------------------------------------------------------------------------------

## 6. What I could not check, and why

- No dynamic testing (no running stack, no Postgres, no vitest runs): everything is static reading plus the two guard scripts and one offline bcrypt probe. TEN-03 and TEN-10 are therefore marked potential.
- `mobile` (services/mobile*.ts, about 10k lines) was sampled (auth wrapper, authorization lease, sync processor scope predicates, private upload route), not read exhaustively. Same for `services/purchaseOrderService.ts`, `procurement*`, `materialRequestService.ts`, `slaService.ts`, `reporting/*`, `documentWorker/predictionWorker/malware workers`, `adminTenantUserService`, `adminSupport`, `adminUsage` internals.
- Admin SPA (`god-dashboard/`), React frontend, Expo app, `ops/` and Cloudflare/WAF settings were out of scope; Caddy only read for header/path behaviour.
- I did not verify Prisma runtime behaviour of extensions for `findFirstOrThrow`/`createManyAndReturn` (TEN-03) or `findUnique` inside interactive transactions (TEN-10).
- Per-route validator completeness (`validators.ts`) was read only for routes involved in a finding; query-string object injection (`?facilityId[not]=x`) was checked where facility ids are used for authorization (all such sites typeof-check or go through `assertFacilityAccess`/`parseOptionalFacilitySelector`) but not exhaustively for non-authorization filters.
- Database role privileges of `neryth_app` (grants, ownership of tables) could not be verified without the DB.
- Authentication-slice items (login, refresh, 2FA, lockout, set-password, admin login) were deliberately not assessed.
