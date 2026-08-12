# Task 4 report — secure workspace selection login

Status: **DONE**

## Delivered

- Replaced shared-host organization-code authentication with email-only discovery and a workspace-selection response. Tenant hosts retain their existing email/username behavior and reject a mismatched optional organization hint without a cross-tenant fallback.
- Added durable `WorkspaceLoginChallenge` storage and migration `20260812120000_workspace_login_selection`. Challenges are five-minute, server-side, revoked/used stateful records with atomic `updateMany` claim semantics.
- Implemented bounded (8) bcrypt comparisons for same-email candidates; unknown email, invalid password, inactive/deleted user, ineligible company, overflow candidate list, invalid workspace, expired/replayed challenge, and nonce mismatch expose no workspace list and return the canonical generic credentials error.
- Added opaque workspace IDs; no company or user IDs are returned to the browser. Challenge JSON stores only a SHA-256 digest of the verified bcrypt hash, never the raw bcrypt hash or the plaintext password.
- Bound a selection challenge to a host-only, HttpOnly, Secure/SameSite=Strict `/api` nonce cookie. The server stores only its hash. Selection requires matching token + opaque workspace + nonce, then clears the nonce on success/failure; direct single-workspace login clears any stale nonce.
- Added `generateWorkspaceSelectionLoginSession()`: under the existing tenant-scoped user-row lock it rechecks digest, account/company eligibility, and issues the normal device-bound refresh/access session atomically. No device, refresh token, or final session is created before workspace selection.
- Added `/auth/select-workspace` with canonical validation/error envelope and the same dedicated auth rate limiter. The selection request keeps CSRF protection, using the CSRF cookie set during the preceding login request.
- Updated frontend login, API types, auth store, routes, client bootstrap handling, and a new accessible `WorkspaceSelect` page. The continuation token is in-memory only: Zustand persistence does not serialize it. Refresh/back/missing/expired/error paths clear it and return to login; the first heading receives focus and double clicks send one request.
- Added the eight new auth strings in all 11 locales. The brief listed the stale path `frontend/src/services/auth.ts`; the live seam was `frontend/src/services/api/auth.ts`, so that API module/test was changed instead.

## Scope extensions and rationale

- `backend/prisma/schema.prisma` and a new migration were necessary for server-side one-use/revocable challenges.
- `backend/src/services/authService.ts` and test were necessary to reuse the established tenant-scoped atomic device/refresh session flow without retaining a plaintext password.
- `backend/src/index.ts` was limited to adding the selection endpoint to the existing auth limiter paths.
- `frontend/src/services/client.ts` and test were limited to treating selection as pre-auth: its expected 401 is handled by `WorkspaceSelect`, not by a refresh/logout redirect.

## TDD evidence

- **RED:** Added `workspaceLoginService.test.ts` before the service. The first focused invocation could not load the test configuration because this isolated worktree had no installed backend dependencies (`Cannot find module 'vitest/config'`).
- Installed dependencies with `npm ci` in `backend/` and `frontend/` (no lockfile changes), then implemented the minimum flow.
- **GREEN:** backend focused suite passed **110/110**; frontend brief suite passed **7/7**. Expanded focused checks including auth service/API/client passed **184/184** total assertions/tests across their respective Vitest invocations.

## Verification

- `cd backend && npx vitest run src/services/workspaceLoginService.test.ts src/routes/auth.test.ts` — **PASS, 110/110**.
- `cd backend && npx vitest run src/services/authService.test.ts` — **PASS, 46/46**.
- `cd backend && npx tsc --noEmit` — **PASS**.
- `cd backend && npm run lint -- --quiet` — **PASS**.
- `cd frontend && npx vitest run src/pages/Login.test.tsx src/pages/WorkspaceSelect.test.tsx` — **PASS, 7/7**.
- `cd frontend && npx vitest run src/services/api/auth.test.ts src/services/client.test.ts` — **PASS, 21/21**.
- `cd frontend && npm run build` — **PASS**.
- `cd frontend && npm run lint -- --quiet` — **PASS**.
- `node scripts/check-i18n-parity.js --strict` — **PASS, 11/11 locales, 2833 keys, missing=0, extra=0, empty=0**.
- `npm run check:i18n-leak` — **PASS**.
- `npm run check:raw-sql` — **PASS, 68 callsites / 10 exemptions**.
- `npm run check:upsert` — **PASS, 7 callsites**.
- `git diff --check` — **PASS**.

## Concerns and boundaries

- Prisma client generation succeeded. `npx prisma validate` could not run in this worktree because required `DIRECT_URL` is not set; no database or production system was touched.
- The shared-host discovery is the deliberate, narrow pre-auth cross-tenant exception. It only reads same-email authentication fields and company display metadata, completes all bounded password comparisons, and performs no tenant application data access. Final session issuance is tenant-scoped.
- `npm ci` reported pre-existing dependency-audit findings (backend: 1 moderate/2 high; frontend: 2 moderate/2 high). Lockfiles were not modified and those findings are out of this task’s scope.
- No live browser, production migration application, or device/session integration run was performed; the migration and live-host behavior remain release gates.
