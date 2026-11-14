# Follow-up fixes for the independent security review (REV-S-01 ... REV-S-05)

Branch `audit/full-system-audit-20261114`. No git write operations, no schema change, no new dependency, no `prisma generate`, `frontend/` untouched.
Test DB: `neryth_fix1` only (`prisma migrate deploy` applied). Env for every run: `DATABASE_URL=$U DIRECT_URL=$U JWT_SECRET=ci-test-secret-key-not-for-production NODE_ENV=test`, `U=postgresql://test:test@127.0.0.1:55432/neryth_fix1`.

| Item | Status |
|---|---|
| REV-S-01 | FIXED & VERIFIED |
| REV-S-02 | FIXED & VERIFIED |
| REV-S-03 | FIXED & VERIFIED (test-only; verified by in-test mutations, see below) |
| REV-S-04 | FIXED & VERIFIED |
| REV-S-05 | FIXED & VERIFIED (+ secondary-reader gap reported) |

Final gates: full backend suite `vitest run` = 382 files passed / 25 skipped (opt-in), 7023 tests passed / 164 skipped, 0 failed. Negative HTTP suite (`RUN_POSTGRES_INTEGRATION=1 NERYTH_TENANT_NEGATIVE_DATABASE_URL=$U`) = 167 passed (includes the pre-existing expected `it.fails` TEN-10). `tsc --noEmit` exit 0. `npm run lint`: 0 errors, 2 pre-existing warnings (`timeEntryService.ts` `_rate`/`_cost`).

---

## 1. REV-S-01 - re-authentication has its own lockout namespace

Confirmed: `routes/auth.ts` change-password / change-email called `checkAccountLock(req.user.email, companyId)` and `recordLoginAttempt(req.user.email, ...)`, the same `(email, companyId)` key login writes.

Change (`backend/src/routes/auth.ts`):
- `REAUTH_LOCK_PREFIX = 'reauth:'` and `reauthLockKey(userId)`; both endpoints now call `checkAccountLock(reauthLockKey(req.user.id), req.user.companyId, ip)` and record failures (the direct wrong-password branch, and the in-transaction `CURRENT_PASSWORD_INVALID` catch branches of both endpoints) under that key. Same helpers, same thresholds, same 429 `ACCOUNT_LOCKED` / 401 `CURRENT_PASSWORD_INVALID` shapes. Login thresholds untouched.
- Unwritability: the login handler records failures under the raw identifier when a username lookup misses (`recordLoginAttempt(identifier, ..., authenticationCompanyId)`), so a tenant-host attacker who knew a user id could have written `reauth:<id>`. The login handler now returns the generic 401 (after one dummy compare, no record) for any identifier starting with `reauth:` before touching the lock tables. The shared host only records `shared:` keys and already rejects non-email identifiers before any write; mobile uses digest keys; `demo.ts` records `actor.email`.

Tests (`routes/auth.test.ts`, describe "re-authentication lockout namespace (REV-S-01)", stateful in-memory lock store, threshold 5):
(a) change-password and change-email succeed while both login keys (`email|companyId` and `shared:email|null`) are locked; (b) 5 wrong current passwords -> 401 `CURRENT_PASSWORD_INVALID`, 6th -> 429 `ACCOUNT_LOCKED` with the original message, failures only under `reauth:user-1`; (c) 5 re-auth failures leave both login keys at 0 and a following tenant login gets 401 not 429; (d) login with identifier `reauth:user-1` records nothing and the key stays clean. Three older assertions updated to the new key (`reauth:user-1` instead of `test@example.com`).
Failed before: `5 failed | 144 skipped` (all five new tests red against the old code). After: `auth.test.ts` 149 passed (before adding item 2 tests).

Remaining risk: the login-lockout DoS on the shared host (attacker locks `shared:<email>`) is the accepted, documented trade-off; unchanged. `admin health` counters (REV-S-10) now also see `reauth:*` rows in `login_attempts` grouped by `email`; dashboard inflation only (REV-S-10 is backlog).

## 2. REV-S-02 - fixed response-time floor for failed shared-host logins

Change (`routes/auth.ts`): `SHARED_LOGIN_FAILURE_FLOOR_MS = 2200` (comment: 8 compares x ~220 ms = ~1760 ms worst case + ~25% headroom). `requestStartedAt` is taken at handler start; inside the `!req.tenantId` branch a local `rejectSharedLogin()` sleeps `floor - elapsed` (if positive) and then sends the same 401 `INVALID_CREDENTIALS`. It is used for all five failure exits of that branch: malformed/non-email/organization hint, locked identity, `prepare` -> null/invalid, direct-login tenant lock, `generateWorkspaceSelectionLoginSession` -> null. Successful logins (`selection_required`, direct session) are not delayed. Same pattern as forgot-password (`TARGET_MS = 800`, elapsed-from-start + `setTimeout`); that handler keeps its own inline copy (no shared helper existed; `forgot-password` untouched).

Floor: **2200 ms**. CPU cost for multi-workspace e-mails is unchanged (still one bcrypt compare per candidate, still on the main thread; no return to always-8 compares); the floor only delays the response, it does not hide the CPU load. Under heavy load a compare burst can exceed the floor, in which case the response is not padded (timing signal only under saturation). UX/ops note: every failed shared-host login now takes 2.2 s and holds the request open that long (bounded by the existing per-IP limiter + Turnstile).

Tests (`auth.test.ts`, "shared-host failure timing floor (REV-S-02)", fake timers, virtual clock at 10 ms steps): invalid-credentials failures with 0/1/4/8 simulated candidate compares (prepare delays 0/220/880/1760 ms) all resolve at exactly 2200 ms; a locked identity resolves at 2200 ms; a successful `selection_required` step resolves at 220 ms (not padded).
Failed before: 5 red (`expected 10/220/880/1760/10 to be 2200`). After: pass. The ten existing shared-host tests that hit the failure path now run through a `callLogin` helper (fake timers) so the file does not wait ~45 s of real time (file runtime 7 s).

## 3. REV-S-03 - raw-body mount for the inbound webhook

New file `backend/src/routes/integrations.rawBody.test.ts` (8 tests), `index.ts` untouched:
- Source pin (same technique as `emailDeliveryWebhook.test.ts`): a single `rawBodyMountIsCorrect(indexSource)` check = mount exists for exactly `/api/integrations/webhook/receive` and `/api/v1/integrations/webhook/receive`, with `limit: JSON_BODY_LIMIT` and a `verify` that assigns `rawBody = buf`, positioned after `app.use(mobileJsonBody)` and before `app.use(express.json({ limit: JSON_BODY_LIMIT }))`.
- Mutation cases proving the pin bites: the same check run on mutated copies of the `index.ts` text returns false when the mount is deleted, moved after the global parser, one path is dropped, or the `rawBody = buf` capture is removed.
- Behaviour: a minimal express app with the same two-parser arrangement on a loopback server; both webhook paths expose `req.rawBody` byte-identical to the posted body (extra whitespace, newline/tab, non-ASCII `é`, reordered keys; differs from `JSON.stringify(parsed)`), `/api/work-orders` gets no `rawBody`; a third test shows the reverse order (global parser first) yields no `rawBody`.
Result: 8 passed. "Failed before" does not apply to a pure coverage gap; the red evidence is the mutation cases (they assert the pin returns false for each removal/move).

## 4. REV-S-04 - `documentUrl` validator

Change (`middleware/validators.ts`, `validateDocumentUrl`, doc comment rewritten): after trim and the unchanged length limit: `''` -> accepted (clears); backslash or ASCII control char (`\u0000-\u001f`, `\u007f`) or leading `//` -> rejected; otherwise the browser view (tab/LF/CR stripped everywhere, leading C0/space stripped) is tested against `^[A-Za-z][A-Za-z0-9+.-]*:`; with a scheme it must be `http`/`https` (case-insensitive) and `URL.canParse` must hold; without a scheme it is a relative reference and is accepted. `null`/absent unchanged.
Tests (`documentUrl.validation.test.ts`, 4 routes x cases): still rejected - `javascript:alert(1)`, `JaVaScRiPt:alert(1)`, ` javascript:alert(1)`, `java\tscript:alert(1)`, `data:...`, `vbscript:...`, `file:///etc/passwd`, `ftp://...`, `//evil.example/a.pdf`, `uploads\\cert.pdf`, `https://`; now accepted - `uploads/ISM: Annual.pdf`, `uploads/javascript:alert(1)` (comment in the test: relative path, `/` precedes the colon, frontend renders only http/https as links), `certs/2024.pdf`, `www.example.com/x.pdf`, `/uploads/legacy.pdf` (extra), plus the previously accepted cases.
Failed before: 20 red (5 new accepted values x 4 routes). After: `documentUrl.validation.test.ts` 96 passed; `src/middleware` 24 files / 475 tests passed.
Remaining risk: a stored legacy value such as `ftp://...` or `C:/x.pdf` (has a non-http scheme) still cannot be re-saved unchanged (by design; the form must clear it).

## 5. REV-S-05 - assigned work orders vs. facility access

Decision applied: facility-less work order = assignment alone; facility work order = live facility (not deleted, active) + facility assignment, the same predicate in list, detail and search.
- `routes/workOrders.ts` list (TECHNICIAN/VIEWER/REQUESTER): `personnelFilter` = `[{ facility: { deletedAt: null, isActive: true, assignments: { some: { userId } } } }, { facilityId: null, assignedToId: userId }]`.
- `routes/workOrders.ts` detail: `assignedWithoutFacility = facilityId == null && assignedToId === user.id` short-circuits; otherwise `assertFacilityAccess` (already uses `ACTIVE_FACILITY`, so list and detail now agree for inactive facilities).
- `routes/search.ts`: for TECHNICIAN/VIEWER/REQUESTER the work-order filter is `AND [{ OR: [{ facilityId: { in: liveAssignedIds } }, { facilityId: null, assignedToId: userId }] }]` (live ids come from `getAccessibleFacilityIds`, active-only; VIEWER/REQUESTER now follow the same rule as in the list); MANAGER keeps `facilityId: { in: ids }` (existing `operationalFacilityScope.test.ts` pins that shape); ADMIN unscoped.
- Not changed: the predicate is duplicated in `workOrders.ts` and `search.ts` (a shared helper would have to live in `middleware/facilityAccess.ts` or a service, which are outside my file list); both carry a "keep in sync" comment and the real-DB test below covers parity. MANAGER with a facility-less work order assigned to them: visible in detail (as before RBAC-03), not in list/search (as before); not widened.

Tests: real DB, `tenant-negative-http.postgres.test.ts`, new describe "REV-S-05" (TECHNICIAN and VIEWER): (1) assignee sees their facility-less work order in list, detail and search while a same-facility non-assignee gets 403 / no list / no search hit; (2) a work order in a facility that is then deactivated: visible on all three surfaces while active, hidden on all three (detail 403, list and search absent) afterwards. Unit: `workOrders.test.ts` list filter assertion updated to the new predicate; new detail tests (facility-less assignee 200 without a facility lookup, facility-less other assignee 403, detail asserts the `facility: { deletedAt: null, isActive: true }` assignment predicate); new `routes/search.test.ts` (predicate per role). Original RBAC-03 tests (`RBAC-03: facility revocation ...`, detail 403 test) stay green.
Failed before: the 4 new real-DB tests red (`403 vs 200` for facility-less; inactive facility still listed). After: negative suite 167 passed; `workOrders.test.ts` + `search.test.ts` 84 passed.

### Secondary readers (read-only audit; no change made)

| Reader | Access check used | Same as work-order detail? |
|---|---|---|
| Comments (`routes/workOrderComments.ts` -> `socket/middleware/socketAuth.ts withLockedWorkOrderAccess`) | locks WO + facility; requires `facilityId` not null, facility `isActive`/not deleted, then (non-admin) a `facilityAssignment` row | Same for facility work orders (live facility + assignment, assignment alone never enough). Stricter for facility-less work orders: `!workOrder.facilityId` -> `WORK_ORDER_NOT_FOUND`, so the assignee of a facility-less work order sees it in list/detail but gets 404 on comments. Gap is in `socketAuth.ts` (not my file). Pre-existing, fail-closed. |
| Materials (`workOrderMaterialService.loadWorkOrder` / `assertLiveWorkOrderMutationScope`) | `workOrder.findFirst` with `facility: { deletedAt: null, isActive: true }`, then (non-admin) `facilityAssignment` on a live facility; re-checked inside the command transaction; `assignedToId` is only an extra mutation condition after those checks | Same for facility work orders. Facility-less -> 404 (relation filter), pre-existing fail-closed. Not my file. |
| Time entries (`timeEntryService.authorizeWorkOrder` -> `facilityScopeService.resolveWorkOrderParent`; timer start re-checks live facility + assignment under lock) | `facility: { id in accessibleIds, deletedAt: null, isActive: true }`, null facility -> 404 | Same for facility work orders; facility-less refused. Not my files. |
| Checklist items (`workOrders.ts` `POST/PATCH/DELETE /:id/checklist*`; reads come embedded in detail) | `requireWorkOrderFacilityAccess` -> `assertWorkOrderAccess` -> `assertFacilityAccess` (live facility + assignment; null facility = false for non-admin) | Same as detail for facility work orders (embedded checklist read uses the detail check). Writes on facility-less work orders refused for non-admins; I did not relax this write guard (outside the decided read scope; it also covers status/assign/complete). Pre-existing. |
| Documents (`routes/documents.ts`: download `assertDocumentFacilityAccess` -> `assertEntityFacilityAccess`; upload `resolveWorkOrderParent`, where `parent.assignedToId === user.id` is only checked after it) | live facility + assignment; a document whose work order has no facility resolves to `DOCUMENT_SCOPE_INVALID` (403) | Same for facility work orders; facility-less refused (deliberate fail-closed per the code comment). Not my file. |
| Also checked (reviewer's list) `mobileSyncService.ts:92`, `mobileFieldAccessService.ts:109` | mobile work scopes are always keyed by an explicit `facilityId` (`mobileWorkOrderScope(auth, facilityId, id)`); `assignedToId` only narrows TECHNICIAN inside that facility. I did not trace the upstream facility-access check of the mobile routes. | Facility-less work orders are unreachable on mobile. |

Net: none of the secondary readers treats "assignee" alone as a grant, so the RBAC-03 hole does not reappear there. The only gap: for a facility-less work order assigned to a non-admin, list/detail/search now show it but comments, materials, time entries, checklist writes and documents refuse (404/403). If the owner wants those to follow, the exact places are `socket/middleware/socketAuth.ts:322` (`!workOrder?.facilityId`), `services/workOrderMaterialService.ts:244`, `services/facilityScopeService.ts:382` (`resolveWorkOrderParent`), `middleware/facilityAccess.ts:assertFacilityAccess` null case, and `facilityScopeService.ts:149` (document scope).

---

## Files modified or created

Modified:
- `backend/src/routes/auth.ts`
- `backend/src/routes/auth.test.ts`
- `backend/src/middleware/validators.ts`
- `backend/src/routes/documentUrl.validation.test.ts`
- `backend/src/routes/workOrders.ts`
- `backend/src/routes/workOrders.test.ts`
- `backend/src/routes/search.ts`
- `backend/src/__tests__/integration/tenant-negative-http.postgres.test.ts`

Created:
- `backend/src/routes/integrations.rawBody.test.ts`
- `backend/src/routes/search.test.ts`
- `docs/audit/_raw/fix-review-security.md`

Not touched by me although they appear modified in `git status` (other agents): `services/reporting/reportExporter(.test).ts`, `utils/utils.test.ts`, `utils/workOrderScheduler(.postgres.test).ts`.
`authService.ts`, `tenantNegativeResources.ts`, `index.ts` needed no change.
