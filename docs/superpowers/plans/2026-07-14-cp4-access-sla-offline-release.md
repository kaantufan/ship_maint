# CP4 Access, SLA Disclosure, Offline Isolation, and Release Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Use the `playwright` skill for real-browser validation.

**Goal:** Separate tenant security roles from operational ranks, provide controlled tenant-admin recovery, hide incomplete SLA functionality behind explicit facility enablement, unify capability-aware navigation, isolate local state by principal, and close the release with hostile E2E/accessibility coverage.

**Architecture:** Tenant access is an ADMIN-only server-capability surface; personnel remains operational. SLA is a facility module disabled by default and guarded on both sides. Navigation derives from one capability registry plus backend capability payloads. This release supports offline reads only: every mutation is online-required, legacy queues are quarantined, and the dormant Electron adapter fails closed.

**Tech Stack:** Express 4, Prisma 5/PostgreSQL 16, React 18, TanStack Query 5, Zustand, Dexie 4, Vite PWA, Playwright 1.60, mandatory dev-only `@axe-core/playwright` 4.12.1.

## Global Constraints

- Start functional CP4 only after CP2 and CP3 pass their checkpoint reviewers.
- CP4 is a hard stop until the active admin worktree is clean and its final committed HEAD SHA is recorded. Do not start even backend-only CP4 work while this is false.
- Rebase onto that immutable SHA, not a moving branch name. Verify the branch ref equals the recorded SHA immediately before and after rebase; if it moved, stop and repeat stabilization.
- Resolve conflicts manually. Preserve CP1 protected uploads/session boundary, admin CSP/Sentry/router changes, and CP4 routes. Never use blanket `--ours/--theirs`.
- CP4 must not change `backend/src/routes/admin.ts`, admin frontend pages, `god-dashboard/`, Caddy/Docker files, or dirty duplicate files from the main worktree.
- Production break-glass, DB migration, DB tunnel, and embedding apply are separately approved operations; implementation and disposable tests are authorized here.
- Eleven-locale parity, standard errors, tenant/facility isolation, and zero-warning gates are mandatory.

---

## CP4-0 — Rebase and CP1 regression checkpoint

### Task 1: Stabilize the integration base

- [ ] **Step 1:** Confirm the admin worktree is clean and record its full committed HEAD SHA; otherwise CP4 does not start.
- [ ] **Step 2:** Verify `codex/admin-panel-rebuild-redesign` still points to that SHA, rebase onto the SHA, then verify the ref did not move during integration.
- [ ] **Step 3:** Manually merge `backend/src/index.ts`, `frontend/src/App.tsx`, and overlapping router/test files; inspect every conflict hunk.
- [ ] **Step 4:** Assert no diff in protected/admin paths.
- [ ] **Step 5:** Re-run CP1 full backend/frontend/security/i18n/API-contract gates before adding CP4 features.
- [ ] **Step 6:** Commit only if conflict resolution itself changes content: `chore(branch): integrate admin security baseline`.

## CP4-A — Tenant Access Management

**Files**

- Create: `backend/src/services/tenantAccessService.ts` and tests; `backend/src/routes/tenantAccess.ts` and tests; `backend/src/services/tenantAdminRecoveryService.ts` and tests.
- Create: `backend/scripts/audit-tenant-admins.ts`, `backend/scripts/recover-tenant-admin.ts`, `docs/runbooks/tenant-admin-recovery.md`.
- Create: `frontend/src/pages/AccessManagement.tsx` and tests; `frontend/src/services/api/tenantAccess.ts`.
- Modify: route index, personnel authorization/routes/tests, auth route, backend package scripts, Personnel, My Account, personnel API, query keys, App/sidebar and all locale files.

### Task 2: Lock the access API contract

```ts
type TenantAssignableRole = 'ADMIN' | 'MANAGER' | 'TECHNICIAN' | 'VIEWER' | 'REQUESTER';
type TenantAccessAction = 'CHANGE_ROLE' | 'ACTIVATE' | 'DEACTIVATE' | 'APPROVE' | 'RESTORE' | 'RESET_PASSWORD' | 'RESEND_CONFIRMATION';

interface TenantAccessUser {
  id: string;
  name: string;
  email: string;
  accessRole: TenantAssignableRole;
  operationalRank: { id: string; name: string } | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  isActive: boolean;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  lastActiveAt: string | null;
  version: string;
  allowedActions: TenantAccessAction[];
  assignableRoles: TenantAssignableRole[];
  denialReasons: Partial<Record<TenantAccessAction, string>>;
}
```

Endpoints are ADMIN-only: list/create, role patch, state patch, reset-password, resend-confirmation. Mutations require `expectedVersion`; target and actor are reloaded/locked inside the transaction. `SUPER_ADMIN` is never assignable or listed as a tenant target. Last activity comes from Device Session evidence, not a fabricated field.

### Task 3: Prove role/rank separation

- [ ] **Step 1:** Add failing service/route/UI tests for self change, last admin, peer admin, stale version, tenant SUPER_ADMIN exclusion, direct forbidden payload, rank manager enumeration, and server capability enforcement.
- [ ] **Step 2:** Move canonical role, activation, approval, reset, invite, and restore out of `/personnel`.
- [ ] **Step 3:** Reject old canonical fields at `/personnel` with `400 FIELD_MOVED_TO_TENANT_ACCESS`; never silently ignore them.
- [ ] **Step 4:** Keep Personnel limited to operational rank, facility, and component responsibility. A rank manager cannot enumerate admin email/security metadata.
- [ ] **Step 5:** UI renders `Access role: MANAGER` and `Operational rank: Maintenance Manager`; “Technical Manager” is not a new canonical role.
- [ ] **Step 6:** Use only server `allowedActions/assignableRoles`; recheck Task 2 authorization on every mutation.
- [ ] **Step 7:** Run RBAC/security/frontend/i18n reviewers; commit `fix(access): separate tenant roles from operational ranks`.

### Task 4: Add controlled primary-account recovery

- [ ] **Step 1:** Audit CLI requires explicit company and optional target email; it is read-only and reports active approved admins, target canonical role, and legacy tenant SUPER_ADMIN rows.
- [ ] **Step 2:** Recovery CLI requires `--company-id`, `--target-user-id`, `--platform-admin-id`, `--reason`, and exact confirmation `BREAK_GLASS_CONFIRM=<companyId>:<targetUserId>:ADMIN`. Target role is fixed to `ADMIN`; no `--role` input exists.
- [ ] **Step 3:** Prompt the platform admin password through hidden TTY stdin (never argv/env/log), verify it with bcrypt against `AdminUser.passwordHash`, then require and verify TOTP when configured. Accept only active platform `PLATFORM_ADMIN`/`SUPER_ADMIN`; reject inactive/pending/deleted/unverified target.
- [ ] **Step 4:** If target is already active/approved ADMIN, return deterministic `ALREADY_ACTIVE_ADMIN` without mutation. Otherwise lock company/target, promote only to ADMIN, bump authz state, revoke sessions, and write both `AdminAuditLog` and `GodAuditLog` with reason/actor/target/before/after in one transaction; publish cache/socket revocation after commit.
- [ ] **Step 5:** Unit/integration tests use disposable data. Never run recovery against production in this checkpoint.
- [ ] **Step 6:** Run runbook dry review and security reviewer; commit `feat(access): add audited tenant admin recovery tooling`.

## CP4-B — SLA progressive disclosure

**Files**

- Modify schema and create `backend/prisma/migrations/20260714140000_sla_progressive_disclosure/migration.sql`.
- Create `checkFacilityModule.ts` middleware and tests.
- Modify sector presets, facility/SLA/dashboard services/routes/tests, frontend facility/SLA APIs, facility-feature hook/tests, Facility Detail, SLAs, Setup Checklist, Dashboard, App/sidebar/query keys and eleven locales.

### Locked SLA data decision

- `Facility.slaEnabled Boolean @default(false)`; every existing/new facility remains false until ADMIN enables it.
- New SLA config requires concrete facility. Company-default/null config is no longer an operational selection concept.
- Existing null legacy configs are preserved for admin export/audit but never selected as fallback and never shown in operational navigation.
- At most one active non-null config per facility, enforced by a partial unique index.
- `SLAConfig` gets same-tenant facility FK; `WorkOrderSLA` gains required facility snapshot backfilled from WO and same-company/same-facility integrity with WO/config.
- A used legacy null-facility config is cloned once per distinct linked WO facility with identical business fields, and its WorkOrderSLA rows are re-pointed before integrity validation. Clone rows store `legacySourceConfigId`; partial unique `(legacySourceConfigId,facilityId)` makes retry deterministic. Preflight computes projected active configs and fails with `SLA_ACTIVE_CONFIG_COLLISION` if cloning would create a second active config in a facility; an admin must deactivate/select one before rerun. Clone, re-point, snapshot, and immutable ActivityLog are one transaction. Unused null configs remain export-only; no history is deleted.
- No auto-attach, scheduler, escalation notification, or default sector enablement in this release.

### Task 5: Write SLA negative contracts

- [ ] **Step 1:** Test config ID lookup, active persistence/filtering, disabled facility, foreign tenant/facility/config, role matrix, parent WO access, terminal WO exclusion, and standard errors.
- [ ] **Step 2:** Test facility A enablement never enables B; MANAGER sees accessible breaches but cannot configure; VIEWER/REQUESTER only see parent-authorized status projection.
- [ ] **Step 3:** Run tests red before route/service/schema changes.

### Task 6: Implement staged SLA migration and guard

- [ ] **Step 1:** Preflight orphan/cross-tenant config, duplicate active facility configs, legacy null-config usage topology, and WorkOrderSLA parent mismatch; fail on corruption while reporting unused null configs separately.
- [ ] **Step 2:** Add toggle, nullable snapshot and `legacySourceConfigId`; idempotently clone/re-point used null configs per WO facility in one transaction, backfill WorkOrderSLA facility, then add composite keys/FKs as `NOT VALID`, partial uniqueness and validate constraints.
- [ ] **Step 3:** Add ADMIN `PATCH /facilities/:id/modules/sla`.
- [ ] **Step 4:** Guard every config/breach/status/attach route on authorized parent facility plus `slaEnabled`; disabled returns `403 FEATURE_DISABLED`, foreign returns metadata-safe 404.
- [ ] **Step 5:** Fix config-ID lookup and `isActive` persistence. Exclude terminal WOs from breaches.
- [ ] **Step 6:** Expose Advanced Modules toggle to authorized ADMIN even while disabled; hide SLA nav/onboarding/dashboard elsewhere until enabled.
- [ ] **Step 7:** Rehearse empty/fixture DB, run reviewers and commit `refactor(sla): require explicit facility enablement`.

## CP4-C — Capability navigation parity

**Files**

- Create backend `capabilityService.ts` and tests.
- Create frontend `capabilityRegistry.ts`, `RequireCapability.tsx`, `AccessDenied.tsx`, `useCapabilities.ts` and tests.
- Modify auth/facility feature payloads, sidebar, BottomNav, Command Palette, App, existing feature guard, and query keys.

### Task 7: Establish one capability contract

- [ ] **Step 1:** Define stable capability keys for tenant access, personnel operations, settings, facility/work-order/maintenance/inventory/procurement/SLA and sector modules.
- [ ] **Step 2:** `/auth/me` returns global actor capabilities; `/facilities/:id/features` returns sector flags, module toggles, and actor-specific facility capabilities.
- [ ] **Step 3:** Capability cache keys include facility ID and session/authz epoch; switch/revocation invalidates immediately.
- [ ] **Step 4:** Sidebar, BottomNav, palette, and direct routes consume one registry. Backend remains authoritative.
- [ ] **Step 5:** Direct denial renders accessible reason state, not redirect loops.
- [ ] **Step 6:** Table-test six roles, representative sectors, facility switches, stale authz and direct URLs across every surface.
- [ ] **Step 7:** Reviewer and commit `refactor(navigation): unify capability-aware routes`.

## CP4-D — Offline, Electron, session, and preference isolation

**Files**

- Modify/create Dexie database/tests, sync engine/tests, `offlinePolicy.ts`, Offline Banner/tests, `sessionBoundary.ts`, auth store/tests.
- Modify `frontend/src/services/offlineAPI.ts`, its test, and `frontend/src/vite-env.d.ts`; create `frontend/.env.example` with `VITE_ENABLE_ELECTRON_OFFLINE=false`.
- Create `principalStorage.ts` and tests; modify Setup Checklist, onboarding, assistant, facility store, WO/Certificate/Survey create fallbacks.

### Task 8: Make offline policy honest

- [ ] **Step 1:** Assert that no current form caller relies on mutation queue; this release supports cached reads only.
- [ ] **Step 2:** Every mutation returns translated `ONLINE_REQUIRED` while offline; never optimistic queued success.
- [ ] **Step 3:** Dexie v2 quarantines all v1 actions: PO actions as `LEGACY_ACTION_UNSUPPORTED`, all ownerless actions as `LEGACY_OWNER_UNKNOWN`; none replay.
- [ ] **Step 4:** Delete ownerless legacy cache and every ownerless action payload. Preserve only device-scoped redacted aggregate counts by quarantine reason—no endpoint, entity ID, body, tenant, user, or facility data—and expose those counts only on a pre-auth “Clear local legacy data” device-reset surface. No authenticated principal may inspect or inherit them.
- [ ] **Step 5:** Remove caller-controlled company ID from service-worker messages and derive principal only from authenticated state.
- [ ] **Step 6:** Test User A -> User B same tenant, Tenant A -> Tenant B, authz loss, and two-tab logout without echo loops.

### Task 9: Fail-close dormant Electron adapter

- [ ] **Step 1:** Default `VITE_ENABLE_ELECTRON_OFFLINE` false, but treat the flag as reserved documentation only: this release never activates the adapter even if the flag is manually set true.
- [ ] **Step 2:** Replace every Electron DB entry point with unconditional `OFFLINE_ADAPTER_DISABLED`; no bridge self-declaration can authorize it while the main/preload source and principal-binding proof are outside this repo.
- [ ] **Step 3:** With flag false and true, inject malicious fake bridges claiming `apiVersion=2`, arbitrary tenant/user/authz binding, and `principalBinding=immutable`; prove zero `query/getAll/getById` calls.
- [ ] **Step 4:** Do not enable adapter until bridge source is inside a reviewed repo.

### Task 10: Namespace principal preferences

- [ ] **Step 1:** Scope onboarding, checklist state, assistant greeting, and facility selection by `companyId:userId`.
- [ ] **Step 2:** Keep theme, sidebar collapse, and PWA install dismissal device-scoped.
- [ ] **Step 3:** Remove dead unscoped `preferredFacility` fallback and migrate only data whose principal ownership is provable; otherwise discard safely.
- [ ] **Step 4:** Test logout, same-tenant user switch, cross-tenant switch, and inaccessible/deleted facility.
- [ ] **Step 5:** Run frontend/session/offline reviewers; commit `fix(offline): isolate principal state and disable unsafe replay`.

## CP4-E — Embedding database enforcement

**Files:** create expand migration `backend/prisma/migrations/20260714140500_document_embedding_source_key_expand/migration.sql` and contract migration `backend/prisma/migrations/20260714141000_document_embedding_scope_enforce/migration.sql`; modify `backend/prisma/schema.prisma`, `backend/src/audits/documentEmbeddingScopeReconciliation.ts` and tests, `backend/scripts/reconcile-document-embedding-scopes.ts`, `backend/src/services/ai/ragPipeline.ts`, `backend/src/utils/vectorSearch.ts`, `backend/src/workers/documentWorker.ts` and tests. Do not alter the baseline.

### Task 11: Gate NOT NULL/FK on zero-result reconciliation

- [ ] **Step 1:** Dry-run reconciliation must report zero null, detached, ambiguous, cross-tenant, inactive/deleted-facility, and canonical-scope-mismatch rows.
- [ ] **Step 2:** Apply is a separately approved tenant-confirmed operation; independently verify counts and source-document graph afterward.
- [ ] **Step 3:** Preserve supported manual `documentId=null` sources with required `sourceKey`: document chunks use `doc:<documentId>`; new manual sources get stable UUID-based `manual:<uuid>` at creation; legacy manual rows get deterministic `manual:legacy:<rowId>`. Add partial unique `(companyId,facilityId,sourceKey,chunkIndex)` for manual rows and keep document-backed uniqueness separately. Backfill is idempotent and never merges unrelated rows.
- [ ] **Step 4:** Expand first: add nullable `sourceKey`, deploy compatible writers/readers that always dual-populate/understand it, and pass prior-build read plus new-build write smoke. Backfill source keys and reconciliation while the column remains nullable.
- [ ] **Step 5:** Contract adds composite `DocumentEmbedding(documentId,companyId) -> Document(id,companyId)` and `(facilityId,companyId) -> Facility(id,companyId)` FKs plus `CHECK ((documentId IS NULL AND sourceKey LIKE 'manual:%') OR (documentId IS NOT NULL AND sourceKey = 'doc:' || documentId))` as `NOT VALID`; matching parent composite unique keys are mandatory.
- [ ] **Step 6:** After zero-result reconciliation validate both FKs/CHECK, enforce `facilityId NOT NULL` and `sourceKey NOT NULL`, and preserve/recreate retrieval indexes. After contract, rollback is fix-forward/new-writer only; old writer smoke is intentionally not claimed compatible.
- [ ] **Step 7:** Use `RESTRICT` unless hard facility deletion/source-document behavior is proven safe; do not delete embeddings as an implicit migration fix.
- [ ] **Step 8:** Rehearse empty and reconciled fixtures plus expand-phase prior-build read smoke; independent DB/security reviewer must pass.

## CP4-F — E2E, accessibility, and final release

**Files**

- Add disposable fixtures for second ADMIN, MANAGER, VIEWER, REQUESTER, second facility, and second tenant.
- Create E2E specs for tenant access, SLA disclosure, capability parity, session/offline isolation, and accessibility/responsive behavior.
- Add root dev dependency `@axe-core/playwright@4.12.1` to `package.json` and `package-lock.json` after rebase. It is the mandatory automated accessibility audit; zero violations and no suppressions are required.

### Exact implementation and test manifest

- Access create/modify: `backend/src/services/tenantAccessService.ts`, `backend/src/services/tenantAccessService.test.ts`, `backend/src/routes/tenantAccess.ts`, `backend/src/routes/tenantAccess.test.ts`, `backend/src/services/tenantAdminRecoveryService.ts`, `backend/src/services/tenantAdminRecoveryService.test.ts`, `backend/scripts/audit-tenant-admins.ts`, `backend/scripts/recover-tenant-admin.ts`, `docs/runbooks/tenant-admin-recovery.md`, `backend/src/routes/index.ts`, `backend/src/routes/personnel.ts`, `backend/src/routes/personnel.test.ts`, `backend/src/routes/personnel.validation.test.ts`, `backend/src/services/personnelAuthorizationService.ts`, `backend/src/services/personnelAuthorizationService.test.ts`, `backend/src/routes/auth.ts`, `backend/package.json`, `frontend/src/pages/AccessManagement.tsx`, `frontend/src/pages/AccessManagement.test.tsx`, `frontend/src/services/api/tenantAccess.ts`, `frontend/src/pages/Personnel.tsx`, `frontend/src/pages/PersonnelCapabilities.test.tsx`, `frontend/src/pages/MyAccount.tsx`, `frontend/src/services/api/personnel.ts`, `frontend/src/services/queryKeys.ts`, `frontend/src/App.tsx`, `frontend/src/config/sidebarRegistry.ts`, all eleven locale files.
- SLA create/modify: `backend/prisma/schema.prisma`, `backend/prisma/migrations/20260714140000_sla_progressive_disclosure/migration.sql`, `backend/src/middleware/checkFacilityModule.ts`, `backend/src/middleware/checkFacilityModule.test.ts`, `backend/src/config/sectorPresets.ts`, `backend/src/services/facilityService.ts`, `backend/src/services/slaService.ts`, `backend/src/services/slaService.test.ts`, `backend/src/routes/sla.ts`, `backend/src/routes/sla.test.ts`, `backend/src/routes/facilities.ts`, `backend/src/routes/facilities.test.ts`, `backend/src/routes/dashboard.ts`, `frontend/src/services/api/facilities.ts`, `frontend/src/services/api/sla.ts`, `frontend/src/hooks/useFacilityFeatures.ts`, `frontend/src/hooks/useFacilityFeatures.test.tsx`, `frontend/src/pages/FacilityDetail.tsx`, `frontend/src/pages/FacilityDetail.test.tsx`, `frontend/src/pages/SLAs.tsx`, `frontend/src/pages/SLAs.test.tsx`, `frontend/src/components/SetupChecklist.tsx`, `frontend/src/components/SetupChecklist.test.tsx`, `frontend/src/pages/Dashboard.tsx`, `frontend/src/App.tsx`, `frontend/src/config/sidebarRegistry.ts`, `frontend/src/services/queryKeys.ts`, all eleven locale files.
- Capabilities create/modify: `backend/src/services/capabilityService.ts`, `backend/src/services/capabilityService.test.ts`, `frontend/src/config/capabilityRegistry.ts`, `frontend/src/config/capabilityRegistry.test.ts`, `frontend/src/components/RequireCapability.tsx`, `frontend/src/components/RequireCapability.test.tsx`, `frontend/src/components/AccessDenied.tsx`, `frontend/src/hooks/useCapabilities.ts`, `frontend/src/hooks/useCapabilities.test.tsx`, `backend/src/routes/auth.ts`, `backend/src/routes/facilities.ts`, `frontend/src/config/sidebarRegistry.ts`, `frontend/src/components/BottomNav.tsx`, `frontend/src/lib/paletteCommands.tsx`, `frontend/src/components/CommandPalette.tsx`, `frontend/src/App.tsx`, `frontend/src/components/RequireFeature.tsx`, `frontend/src/services/queryKeys.ts`.
- Offline/session create/modify: `frontend/src/db/offlineDatabase.ts`, `frontend/src/db/offlineDatabase.test.ts`, `frontend/src/db/syncEngine.ts`, `frontend/src/db/syncEngine.test.ts`, `frontend/src/db/offlinePolicy.ts`, `frontend/src/db/offlinePolicy.test.ts`, `frontend/src/components/OfflineBanner.tsx`, `frontend/src/components/OfflineBanner.test.tsx`, `frontend/src/services/sessionBoundary.ts`, `frontend/src/services/sessionBoundary.test.tsx`, `frontend/src/store/authStore.ts`, `frontend/src/store/authStore.test.ts`, `frontend/src/services/offlineAPI.ts`, `frontend/src/services/offlineAPI.test.ts`, `frontend/src/vite-env.d.ts`, `frontend/.env.example`, `frontend/src/lib/principalStorage.ts`, `frontend/src/lib/principalStorage.test.ts`, `frontend/src/components/SetupChecklist.tsx`, `frontend/src/hooks/useOnboarding.ts`, `frontend/src/components/PersonalAssistant.tsx`, `frontend/src/store/facilityStore.ts`, `frontend/src/components/WorkOrderCreateModal.tsx`, `frontend/src/pages/CertificateCreate.tsx`, `frontend/src/pages/SurveyCreate.tsx`.
- Embedding create/modify: `backend/prisma/schema.prisma`, both named embedding migrations, `backend/src/audits/documentEmbeddingScopeReconciliation.ts`, `backend/src/audits/documentEmbeddingScopeReconciliation.test.ts`, `backend/scripts/reconcile-document-embedding-scopes.ts`, `backend/src/services/ai/ragPipeline.ts`, `backend/src/utils/vectorSearch.ts`, `backend/src/workers/documentWorker.ts`, `backend/src/workers/documentWorker.test.ts`.
- E2E/dependency create/modify: `tests/e2e/fixtures.ts`, `tests/e2e/tenant-access-management.spec.ts`, `tests/e2e/sla-progressive-disclosure.spec.ts`, `tests/e2e/capability-navigation-parity.spec.ts`, `tests/e2e/session-offline-isolation.spec.ts`, `tests/e2e/accessibility-responsive.spec.ts`, `package.json`, `package-lock.json`.

Exact focused commands:

```bash
cd backend
npx vitest run src/services/tenantAccessService.test.ts src/routes/tenantAccess.test.ts src/services/tenantAdminRecoveryService.test.ts src/routes/personnel.test.ts src/services/personnelAuthorizationService.test.ts
npx vitest run src/middleware/checkFacilityModule.test.ts src/services/slaService.test.ts src/routes/sla.test.ts src/routes/facilities.test.ts
npx vitest run src/services/capabilityService.test.ts src/audits/documentEmbeddingScopeReconciliation.test.ts src/workers/documentWorker.test.ts
cd ../frontend
npx vitest run src/pages/AccessManagement.test.tsx src/pages/PersonnelCapabilities.test.tsx
npx vitest run src/hooks/useFacilityFeatures.test.tsx src/pages/FacilityDetail.test.tsx src/pages/SLAs.test.tsx src/components/SetupChecklist.test.tsx
npx vitest run src/config/capabilityRegistry.test.ts src/components/RequireCapability.test.tsx src/hooks/useCapabilities.test.tsx
npx vitest run src/db/offlineDatabase.test.ts src/db/syncEngine.test.ts src/db/offlinePolicy.test.ts src/components/OfflineBanner.test.tsx src/services/sessionBoundary.test.tsx src/store/authStore.test.ts src/services/offlineAPI.test.ts src/lib/principalStorage.test.ts
```

Representative red assertions are: self/last-admin mutation returns 403/409, disabled SLA returns `FEATURE_DISABLED`, all four nav surfaces return the same capability decision, Dexie v1 actions have `QUARANTINED` and are never submitted, fake Electron bridge call count is zero, and embedding reconciliation blocking counts are zero. Implement only the minimal code/constraint needed for each red assertion, then run the full focused group before review.

Minimal implementation shapes to use verbatim:

```ts
export interface NavigationItemDef {
  id: string;
  href: string;
  capability: CapabilityKey;
  facilityContext: 'none' | 'optional' | 'required';
  mobilePlacement?: 'primary' | 'more';
}

export function assertElectronOfflineUnavailable(): never {
  throw new Error('OFFLINE_ADAPTER_DISABLED');
}
```

The malicious-bridge test runs with the feature flag both false and true, expects `OFFLINE_ADAPTER_DISABLED`, and asserts zero DB calls. A later project may replace this stub only after the bridge source is in-repo and independently proves authenticated principal binding. Capability tests instantiate one `NavigationItemDef` and assert sidebar, mobile, palette, and direct route return the identical decision.

Each first focused command is expected to FAIL on its named assertion/missing interface. Re-run the identical command after minimal implementation and require PASS with zero warnings before reviewer dispatch.

### Task 12: Run hostile real-browser workflows

- Admin promotes another user; target old session is revoked.
- Self-demotion and concurrent last-admin removal fail safely.
- Operational rank manager cannot open Access Management.
- SLA is absent while disabled; facility A enablement does not affect B; manager reads breaches but cannot configure.
- Cross-tenant/facility/config IDs are metadata-safe.
- Offline stock/approval/receipt never queues or claims success; legacy queue never replays.
- User B cannot see/submit/discard User A local state; two tabs clear without event loop.
- Fake Electron bridge receives zero SQL calls.

### Task 13: Accessibility/responsive matrix

Test 360x800, 390x844, 768x1024, and 1440x900. Cover focus trap, Escape/focus restore, accessible name/description, error association, `aria-live`, reduced motion, semantic links/buttons, text+color states, 44x44 targets, Bell, material modal, approval inbox, receipt, Access Management and SLA settings.

### Task 14: Migration and canonical zero-warning gate

```bash
git diff --check
cd backend
npx prisma validate && npm run db:generate
npx tsc --noEmit && npm test && npm run lint -- --max-warnings=0 && npm run build
cd ../frontend
npx tsc --noEmit && npm test -- --run && npm run lint -- --max-warnings=0 && npm run build
cd ..
npm run check:i18n-leak
node scripts/check-i18n-parity.js --strict
npm run check:raw-sql && npm run check:upsert
npm run check:api-contract && npm run check:ops-security
npm audit --audit-level=high
npm audit --prefix backend --audit-level=high
npm audit --prefix frontend --audit-level=high
npm run test:e2e
```

Also run `verify:security` against local backend + disposable DB/Redis, migration deploy from baseline on empty and production-shaped PG16+pgvector, prior-build expanded-schema smoke, and log scan for warning/deprecated/unhandled/React-act/router messages. No suppression is accepted to create artificial green.

### Task 15: Final independent review and commit

Security, DB/migration, role/capability, workflow, offline/session, UX/accessibility, and release reviewers independently inspect the full CP2–CP4 diff. Require P0=0, P1=0, P2=0, protected/admin diff empty, reconciliation drift zero, and every audit row linked to code plus negative test. Commit `test(release): close cp4 maintenance workflow gates`.

## Rollback and limits

- SLA migration preserves all records; disabling the module is the feature rollback. Never delete legacy SLA data implicitly.
- Embedding enforcement is allowed only after verified reconciliation and is fix-forward; never relax scope to recover availability.
- Dexie migration is privacy-biased: unsafe ownerless data is not exposed to a later principal.
- Recovery CLI implementation does not authorize running it on production.
- No deployment, push, PR, or production action is part of this plan.
