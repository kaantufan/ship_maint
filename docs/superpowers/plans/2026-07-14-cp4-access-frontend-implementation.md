# CP4 Tenant Access Frontend Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or `superpowers:executing-plans` to implement this plan task-by-task.

**Goal:** Add an ADMIN-only tenant Access Management surface, keep Personnel operational-only, and make role/rank, stale-version, navigation, and locale behavior explicit and testable.

**Architecture:** The page consumes the server-owned `/tenant-access/users` contract and renders only target `allowedActions`/`assignableRoles`; it never derives mutation authority from role hierarchy. Personnel keeps name/rank/facility/component-responsibility editing while account email, canonical access role, activation, approval, invite, reset, restore, and account deletion controls move to Access Management. The route, sidebar, and command palette use one exact tenant-ADMIN predicate (`user.role === 'ADMIN'`), while backend errors remain authoritative.

**Tech Stack:** React 18, TypeScript, React Router 6, TanStack Query 5, Zustand auth state, Axios client, react-hook-form, i18next with eleven locales, Vitest and Testing Library.

## Global Constraints

- Modify frontend files only; do not touch backend, schema, admin dashboard, Caddy, Docker, or existing CP2/CP3 work.
- `SUPER_ADMIN` is not a tenant Access Management target and cannot open the tenant page; only exact `ADMIN` may open it.
- Use server-provided `allowedActions`, `assignableRoles`, `denialReasons`, and `version`; do not infer target permissions from numeric role hierarchy.
- Every mutation sends `expectedVersion`; a `409` keeps the row visible, invalidates the list, and shows translated stale-data guidance.
- Every new user-facing string is added to `en`, `tr`, `de`, `es`, `fr`, `ja`, `ko`, `pt`, `ru`, `zh`, and `ar` with identical key parity.
- No secrets, raw email/security metadata, or canonical role/status controls remain in Personnel.
- Run focused tests, frontend typecheck/build, source lint with zero warnings, strict i18n parity, and i18n leak checks before handoff; do not commit.

---

### Task 1: Lock the frontend tenant-access API and query contract

**Files:**
- Create: `frontend/src/services/api/tenantAccess.ts`
- Modify: `frontend/src/services/api/index.ts`
- Modify: `frontend/src/services/queryKeys.ts`
- Test: `frontend/src/services/api/tenantAccess.test.ts`

**Interfaces:**
- `TenantAssignableRole`, `TenantAccessAction`, `TenantAccessUser`, and `TenantAccessMutation` match the locked contract in `docs/superpowers/plans/2026-07-14-cp4-access-sla-offline-release.md`.
- `tenantAccessAPI.getAll()` calls `GET /tenant-access/users`.
- `tenantAccessAPI.create(input)` calls `POST /tenant-access/users`.
- `tenantAccessAPI.changeRole(id, input)` calls `PATCH /tenant-access/users/:id/role`.
- `tenantAccessAPI.changeState(id, input)` calls `PATCH /tenant-access/users/:id/state`.
- `tenantAccessAPI.resetPassword(id, expectedVersion)` calls `POST /tenant-access/users/:id/reset-password`.
- `tenantAccessAPI.resendConfirmation(id, expectedVersion)` calls `POST /tenant-access/users/:id/resend-confirmation`.

- [ ] **Step 1:** Write failing API contract tests asserting exact methods, paths, bodies, and preserved standard errors.
- [ ] **Step 2:** Run `npx vitest run src/services/api/tenantAccess.test.ts` and capture the missing-module failure.
- [ ] **Step 3:** Implement the typed Axios wrapper and `queryKeys.tenantAccess.all()` without role inference or error swallowing.
- [ ] **Step 4:** Re-run the identical focused command and require PASS.

### Task 2: Build the ADMIN-only Access Management page

**Files:**
- Create: `frontend/src/pages/AccessManagement.tsx`
- Create: `frontend/src/pages/AccessManagement.test.tsx`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/config/sidebarRegistry.ts`
- Modify: `frontend/src/lib/paletteCommands.tsx`
- Modify: `frontend/src/components/CommandPalette.tsx` only if user context is required by the palette integration.

**Interfaces:**
- `AccessManagement` queries `queryKeys.tenantAccess.all()` and renders name, email, access role, operational rank, status, active state, email verification, 2FA, last activity, and target-specific actions.
- A row’s role selector options come only from `assignableRoles`; action buttons render only when the matching `allowedActions` value exists.
- Route guard renders `<Navigate to="/" replace />` for `MANAGER`, rank-enabled users, `SUPER_ADMIN`, and every non-ADMIN user.

- [ ] **Step 1:** Write failing page/route/navigation tests for exact ADMIN visibility, denial, separate role/rank labels, server action filtering, and palette/sidebar filtering.
- [ ] **Step 2:** Run `npx vitest run src/pages/AccessManagement.test.tsx` and capture expected failures.
- [ ] **Step 3:** Implement responsive loading/error/empty states and a create-user modal with semantic controls and translated strings.
- [ ] **Step 4:** Add the exact-ADMIN route and management navigation entry using the same predicate in route and sidebar; pass user context into the palette builder.
- [ ] **Step 5:** Re-run focused page/navigation tests and require PASS.

### Task 3: Add mutation behavior and 409 optimistic-concurrency handling

**Files:**
- Modify: `frontend/src/pages/AccessManagement.tsx`
- Modify: `frontend/src/pages/AccessManagement.test.tsx`
- Modify: all eleven `frontend/src/i18n/locales/*.json` files

**Interfaces:**
- Role mutation sends `{ role, expectedVersion }`; state mutation sends `{ isActive, expectedVersion }`; reset/resend send the current `version`.
- `isConflictError(error)` recognizes Axios status `409` and standard `STALE_VERSION`/`AUTHORIZATION_CHANGED` codes.

- [ ] **Step 1:** Add red tests for exact payloads, target action gating, and 409 invalidation/toast behavior.
- [ ] **Step 2:** Run the focused page test and verify the assertions fail.
- [ ] **Step 3:** Implement mutations, translated feedback, and conflict recovery; disable only the affected row action while pending.
- [ ] **Step 4:** Add and translate Access Management keys across eleven locales; run strict parity and leak checks.
- [ ] **Step 5:** Re-run focused tests and require PASS with no console warnings.

### Task 4: Remove account-lifecycle controls from Personnel and link to Access Management

**Files:**
- Modify: `frontend/src/pages/Personnel.tsx`
- Modify: `frontend/src/services/api/personnel.ts`
- Modify: `frontend/src/pages/PersonnelCapabilities.test.tsx`
- Modify: `frontend/src/pages/PersonnelResponsibilities.test.tsx`
- Modify: `frontend/src/pages/PersonnelMobile.test.tsx`
- Modify: all eleven locale files if operational-only copy is new.

**Interfaces:**
- Personnel exposes only operational name, rank, facilities, and component responsibilities.
- Personnel update payload contains only `name`, `rankId`, `facilityIds`, and `partIds`; no `email`, `role`, `status`, activation, approval, reset, invite, restore, or account-delete fields.
- Account creation is linked to Access Management for exact tenant ADMINs.

- [ ] **Step 1:** Write failing assertions that Personnel does not render email/role/status controls and sends operational-only update payloads.
- [ ] **Step 2:** Run focused Personnel tests and capture failures.
- [ ] **Step 3:** Remove lifecycle mutations/buttons/fields, preserve rank/facility/part workflows, and add a translated Access Management link for exact ADMINs.
- [ ] **Step 4:** Re-run Personnel focused tests and require PASS.

### Task 5: Final frontend quality gate and handoff

- [ ] **Step 1:** Run `npx tsc --noEmit` and `npm run build` in `frontend/`.
- [ ] **Step 2:** Run focused Access/Personnel tests plus the complete frontend Vitest suite.
- [ ] **Step 3:** Run `npm run lint -- --max-warnings=0`, strict i18n parity, and `npm run check:i18n-leak`.
- [ ] **Step 4:** Run `git diff --check`; confirm only frontend files and this plan are changed, with no commit.
- [ ] **Step 5:** Report exact files, test counts, and backend contract dependency to the parent.
