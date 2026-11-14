# Authentication fixes (AUTHN batch) - fix-auth

Branch `audit/full-system-audit-20261114`. No git write operations were run. No production contact, no SSH.
Test DB: `neryth_fix1` only. Env used for every vitest run:
`DATABASE_URL=$U DIRECT_URL=$U JWT_SECRET=ci-test-secret-key-not-for-production NODE_ENV=test` with
`U=postgresql://test:test@127.0.0.1:55432/neryth_fix1` (`npx prisma migrate deploy` applied once).

Baseline before any edit: `auth.test.ts`, `workspaceLoginService.test.ts`, `authService.test.ts`, `adminAuth.audit.test.ts` = 4 files, 275 tests, all green.

## Summary

| ID | Status |
|---|---|
| AUTHN-01 | FIXED & VERIFIED |
| AUTHN-02 | FIXED & VERIFIED |
| AUTHN-04 | FIXED & VERIFIED |
| AUTHN-06 / APP-01 | FIXED & VERIFIED (guard only; seeded credentials untouched) |
| AUTHN-08 | FIXED & VERIFIED |
| AUTHN-12 | FIXED & VERIFIED (`admin.ts:1076` not mine, see end) |

All six findings were confirmed in the current code before changing anything.

---

## AUTHN-01 (High) - shared-host login had no per-account throttle

- Root cause: lockout is keyed `(email, companyId)`; the `!req.tenantId` branch never recorded failures and only called `checkAccountLock` after the password was already correct.
- Changed:
  - `backend/src/routes/auth.ts`, `POST /login` shared-host branch: `checkAccountLock('shared:<email>', null, ip)` before `workspaceLoginService.prepare`; `recordLoginAttempt('shared:<email>', ip, false, null, ua)` when `prepare` returns `null` or `kind: 'invalid'`; success rows (`shared:<email>`, `companyId = null`) for `selection_required` and for a completed direct login (the existing per-tenant success row is kept). A locked identity gets the same generic `401 INVALID_CREDENTIALS` as a wrong password (no lockout oracle) after one dummy-hash compare for timing parity. Identifiers that are not a valid email (or an empty canonical form) return before any lock check or insert, so no attacker-keyed rows are created for them.
  - `backend/src/services/authService.ts`: `checkAccountLock` and `recordLoginAttempt` accept `companyId: string | null` (schema column was already nullable; Prisma `companyId: null` => `IS NULL`).
- Tests:
  - `routes/auth.test.ts`: rewrote `does not persist tenant lockout failures ... on the shared host` (it asserted the vulnerable behaviour on purpose) into the new `describe('shared-host lockout (AUTHN-01)')` with 6 tests: `records every failed shared-host attempt in the null-company shared namespace`, `refuses a locked shared identity before any password work, with the same generic 401`, `locks after five failures from one network using the real lock evaluation order`, `does not record attempts for identifiers that are not a valid email (no attacker-keyed rows)`, `records a shared success when the password verifies and a workspace must be selected`, `records a shared success next to the tenant success on a direct login and never a failure`.
  - Adjusted `does not issue a direct shared-host session when the selected tenant is locked`: its mock locked every `checkAccountLock` call; it now locks only non-null companies (so it keeps testing the tenant-scoped lock after the new shared lock).
  - `services/authService.test.ts`: `selects the pre-tenant shared namespace with companyId IS NULL (AUTHN-01)` and `stores a shared-host attempt with a null company (AUTHN-01)`. These two pass on the old code at runtime (JS accepts `null`); the type widening is what `tsc` enforces, I did not run `tsc` against the pre-fix code.
- Fails before (old code, `vitest run src/routes/auth.test.ts`): 5 AUTHN-01 tests failed with
  `expected "vi.fn()" to be called 5 times, but got 0 times` (recording), `expected "vi.fn()" to be called with arguments: [ Array(3) ]` (lock check), `expected "vi.fn()" to be called 5 times, but got 7 times` (never locks), and two success-record assertions. The "no row for non-email identifier" test passed before and after (regression guard).
- Real-DB check (not just mocks), throwaway script outside the repo against `neryth_fix1`: 5 failures from `203.0.113.7` under `shared:lockprobe@example.com`, `companyId NULL` =>
  `attacker net: {"locked":true,"retryAfterMs":899997,"scope":"source"}`, `other net: {"locked":false}`, tenant namespace (`lockprobe@example.com`, null) `{"locked":false}`. Rows deleted afterwards.
- Lockout-DoS trade-off (no new policy invented, existing `LOGIN_LOCKOUT_POLICY` reused as is):
  - Per (email, source network) the limit is 5 / 15 min, 10 / 1 h, 20 / 24 h, and the network key is the same /24 (IPv4) or /64 (IPv6) grouping the tenant host uses. One attacker network only locks itself out of that email; the real user on another network keeps working.
  - The account-wide ceiling (30 / 1 h, 100 / 24 h across all networks) is the DoS lever: an attacker with several source networks and Turnstile solving can push a victim's shared-host login into a lock lasting until the Nth newest failure leaves the window (up to ~24 h for the daily rule). Same exposure the tenant host and mobile already carry; it is the price of bounding distributed guessing.
  - Mitigations that exist and were kept: per-network dimension, window lengths, `tenantLoginLimiter` 20 / 15 min per IP and Turnstile per attempt; the lock is namespaced (`shared:`), so it does not lock the user's tenant-host or mobile login, and a victim can still sign in on a tenant host (if one is configured) while the shared-host namespace is locked.
  - New effects to be aware of: a locked real user sees the generic "Invalid credentials" with no retry hint (deliberate, no oracle); the shared lock is per email across all of that person's workspaces; success does not clear failures (same as tenant host: failures are windowed counts).
  - Row growth: a failed attempt on any syntactically valid email inserts one `login_attempts` row (already true on the tenant host for unknown users); rows are pruned after 30 days by `cleanupOldLoginAttempts` and insert rate is bounded by the per-IP limiter + Turnstile. Non-email identifiers insert nothing.

## AUTHN-02 (Medium) - 8 bcrypt compares per shared-host login

- Root cause: `workspaceLoginService.prepare` always ran `MAX_PASSWORD_COMPARISONS` (8) compares in parallel on the single JS thread.
- Changed: `backend/src/services/workspaceLoginService.ts`, `prepare`: compares `Math.max(1, candidates.length)` (dummy hash when there is no candidate). `MAX_PASSWORD_COMPARISONS` still bounds the candidate read (9-row overflow => `invalid`, 8 compares).
- Tests (`services/workspaceLoginService.test.ts`): rewrote the four assertions that pinned `toHaveBeenCalledTimes(8)` (direct candidate => 1, two candidates wrong password => 2, pending mobile deletion => 1; overflow stays 8 because 8 candidates are compared) and added `runs exactly one dummy-hash compare when the email has no candidate` and `runs max(1, candidates) compares for every candidate count up to the bound` (0,1,2,3,8).
- Fails before: 5 tests failed with `expected "vi.fn()" to be called 1 times, but got 8 times` (and `2 times, but got 8`). After: 12 / 12 pass.
- Count disclosure: the response body is unchanged (`invalid` for every failure, `selection_required` only after a correct password). Overflow still returns `invalid`.
- Residual risk (honest): the compares run in parallel but bcryptjs is single-threaded, so wall time still grows with the number of memberships (~0.23 s per extra compare on 1 CPU: unknown email and one-membership email now cost the same, a 2- to 8-membership email takes longer). That is a timing signal of "this email has several memberships", and it is only useful to someone who can already submit requests for that email. I did not add a response-time floor (the finding offered it as optional; `forgot-password` has one but there is no shared helper for this path and adding one would be a new abstraction). The CPU amplifier for unknown emails (8x) is gone.

## AUTHN-04 (Medium) - no audit trail for platform-admin authentication

- Root cause: the admin login family never called the audit helpers (they read the actor from `req.adminUser`, which does not exist before login).
- Changed: `backend/src/routes/adminAuth.ts`.
  - New tiny local `signInActorRequest(req, admin, session?)` (same `Object.create(req)` + `defineProperties` pattern the file already uses in `redactedAuditedStepUp`) so the EXISTING `auditAdminMutation` / `auditAdminMutationFailure` helpers can be used unchanged; `auditSignInFailure` wraps the failure helper.
  - Actions (all with a fixed `safePath`, no params/query/body): `ADMIN_LOGIN_PASSWORD` (password-only session issued; failure `INVALID_CREDENTIALS`), `ADMIN_LOGIN_TRUSTED_DEVICE`, `ADMIN_LOGIN_TOTP` (success, failure code e.g. `ADMIN_TOTP_INVALID`), `ADMIN_LOGIN_RECOVERY` (break-glass: success and failures `RECOVERY_CODE_INVALID` / `RECOVERY_CODE_REUSED` / `INVALID_CREDENTIALS`, on both `/admin/login/recovery` and `/admin/login/recovery/verify`), `ADMIN_LOGIN_PASSKEY` (success).
  - Success audit is written in the same transaction as the session where one exists (trusted device, TOTP, recovery/verify): an unwritable audit rolls the session back and returns `500 ADMIN_AUDIT_FAILED` (new `AdminAuditPersistenceError` branches added to those catch blocks, before the MFA-failure mapping so it is not counted as a wrong code). For the three non-transactional paths (password-only, direct recovery, passkey) the audit is written right after `createAdminSession` and before cookies/tokens are sent; failure there ends in the existing generic error response.
  - Failure audits are best-effort (logged on failure): the denial already happened, so the response stays the ordinary 401.
- Bounding / safety:
  - `admin_audit_logs.adminUserId` is a required FK, so only an EXISTING administrator can get an audit row. Unknown emails create no row (test asserts it) and an invalid MFA challenge token (administrator unknown) creates none. For the TOTP/recovery-verify failures the administrator id comes from the signed, verified challenge JWT.
  - No row for rate-limited / MFA-locked refusals (429) or Turnstile failures (administrator not looked up yet), so rows per administrator are bounded by the existing Redis login and MFA budgets.
  - Passwords, TOTP codes, recovery codes and trusted-device tokens are never passed to the helpers; tests assert the serialized audit calls do not contain them. The helper's own `FORBIDDEN_KEY` redaction is an additional layer.
- Tests (`routes/adminAuth.audit.test.ts`, new `describe('sign-in audit trail')`, 14 tests): password-only success; wrong password for an existing admin (no password in audit); unknown email => no audit row; rate-limited => no audit; trusted-device success in tx; TOTP success in tx without code; TOTP failure with the admin from the signed challenge; invalid challenge token => no audit; TOTP failure response kept when failure audit cannot be written; TOTP session withheld (`500 ADMIN_AUDIT_FAILED`, no cookie, no MFA failure counted) when success audit fails; recovery/verify success and failure; `/admin/login/recovery` success and failure; passkey success.
- Fails before: 10 of the 14 failed (`expected "vi.fn()" to be called with arguments: [ ObjectContaining{...} ]`, and `expected 200 to be 500`); the 4 negative / regression-guard tests pass before and after.
- Not covered: passkey assertion failures (not in the finding's list; the actor would need an extra lookup), password-step success when MFA is required (the challenge is not a session; the completed second factor is audited), and the tenant-side half of the finding (no LOGOUT / PASSWORD_CHANGE / PASSWORD_RESET activity rows in `auth.ts`), which this batch did not scope.

## AUTHN-06 / APP-01 (Medium) - seed has literal credentials and no production guard

- Root cause: `prisma/seed.ts` could be run with `NODE_ENV=production`; the ops contract only proved the deploy script never runs it and checked the owner block.
- Changed:
  - `backend/prisma/seed.ts`: top-level guard before `new PrismaClient()`: `NODE_ENV === 'production'` => `console.error('Refusing to run the development seed with NODE_ENV=production.')` and `process.exit(1)`.
  - `scripts/check-ops-security.cjs`: new `requireMatch` that the part of `seed.ts` before `async function main` contains the production check and `process.exit(1)`, and that no `new PrismaClient()` appears before the exit.
- Seeded credentials, demo users and everything else in the seed were NOT changed: they remain dev-only literals (the platform admin, the three demo tenant users, and the demo company), still required by local dev and tests.
- Verified: added the check first and ran `node scripts/check-ops-security.cjs` => `Operational security contract failed: - Development seed must refuse to run when NODE_ENV=production, before any database client is created` (exit 1); after the guard => `Operational security contract passed.` (exit 0). `NODE_ENV=production npx tsx prisma/seed.ts` => prints the refusal, exit 1, and it exits before any DB client exists (no database touched). (`npx tsx` downloaded `tsx` into the npx cache; nothing in the repo or lockfiles changed.) No `scripts/check-ops-security*.test.cjs` exists in the repo, so the script itself is the regression gate.
- Remaining risk: the guard keys on `NODE_ENV`; a production database reached from a shell with `NODE_ENV` unset is not protected. The admin TOTP first-enrolment (password-only trust-on-first-use) half of AUTHN-06 is not in this batch. Whether the seed ever ran against prod remains an owner check (see sec-authn.md).

## AUTHN-08 (Low) - account-state oracle before the password check

- Root cause: `COMPANY_INACTIVE`, `ACCOUNT_REJECTED`, `ACCOUNT_PENDING` were returned before the bcrypt result on tenant hosts.
- Changed: `backend/src/routes/auth.ts`, `POST /login` tenant-host path: the real `bcrypt.compare(password, user.passwordHash)` now runs first; a wrong password returns the generic `INVALID_CREDENTIALS` with the existing failed-attempt recording and `trackError`; the three state checks run afterwards and are therefore disclosed only to a caller who proved the password. The dummy-hash compares in those state branches were removed (the one real compare is the same bcrypt cost as before, so timing parity with the unknown-user path is unchanged). The existing failed-attempt recording in those state branches was kept as it was.
- Tests (`routes/auth.test.ts`): `should return 401 when company is inactive` now sets the password compare to true (it relied on the old order; renamed to state it) and a `describe.each` over the three codes asserts: wrong password => generic `INVALID_CREDENTIALS` + failed attempt recorded + no session; correct password => the specific code.
- Fails before: 3 tests (`returns the generic invalid-credentials response for a wrong password`) failed with `expected { code: 'COMPANY_INACTIVE', ... } to deeply equal { code: 'INVALID_CREDENTIALS', ... }` (same for `ACCOUNT_REJECTED`, `ACCOUNT_PENDING`); the "discloses after correct password" tests passed before and after.
- Remaining: users who verified the password but are pending/rejected/in a suspended tenant still add a failed-attempt row (pre-existing behaviour, kept). Mobile login (`mobileAuthService`) is outside this finding. No frontend code references these codes (grep of `frontend/src`).

## AUTHN-12 (Low) - re-authentication does not feed lockout counters

- Root cause: wrong `currentPassword` on change-password / change-email returned 401 without `recordLoginAttempt` or `checkAccountLock`.
- Changed: `backend/src/routes/auth.ts`, `POST /change-password` and `POST /change-email`: `checkAccountLock(req.user.email, req.user.companyId, ip)` before touching the password (`429 ACCOUNT_LOCKED`, same copy as `routes/demo.ts`); `recordLoginAttempt(..., false, ...)` on a wrong current password. In change-password it is recorded on the early compare and again in the catch for the in-transaction re-check race; in change-email the compare lives in the transaction, so it is recorded in the catch (after the rollback, so the row survives it; the insert is wrapped so a failed insert cannot turn the 401 into a 500).
- Tests (`routes/auth.test.ts`): `records a failed re-authentication attempt for a wrong current password`, `refuses a locked account before comparing the current password` (change-password); `records the failed step-up password against the lockout counters (AUTHN-12)`, `refuses a locked account before touching the password (AUTHN-12)` (change-email).
- Fails before: 4 tests failed (`expected "vi.fn()" to be called with arguments`, `expected 401 to be 429`, `expected 500 to be 429`).
- Note: counters are shared with login (same email + company), so repeated wrong re-auth passwords throttle both. A holder of a stolen access token can now also feed the account-wide counter (30/h across networks), the same DoS lever described under AUTHN-01.

---

## Commands run and results

| Command | Result |
|---|---|
| `npx prisma migrate deploy` (neryth_fix1) | all migrations applied |
| baseline `vitest run src/routes/auth.test.ts src/services/workspaceLoginService.test.ts src/services/authService.test.ts src/routes/adminAuth.audit.test.ts` | 4 files, 275 passed |
| new tests against old code (per finding, see above) | 12 failed in `auth.test.ts` (AUTHN-01: 5, AUTHN-08: 3, AUTHN-12: 4); 5 failed in `workspaceLoginService.test.ts`; 10 failed in `adminAuth.audit.test.ts`; `check-ops-security.cjs` exit 1 |
| `vitest run src/routes/auth src/routes/adminAuth src/services/authService src/services/workspaceLoginService src/services/mobileAuth src/routes/demo.test.ts src/routes/mobile` (every test file of the touched modules plus their neighbours that use the changed helpers) | 13 files, 531 passed, 0 failed |
| `vitest run src/__tests__/integration/mobile-push-revocation.postgres.test.ts src/__tests__/integration/tenant-isolation.test.ts` | 20 passed, 6 skipped (the postgres suite skips itself without its flag) |
| `node scripts/check-ops-security.cjs` | passed (exit 0) after the guard |
| `NODE_ENV=production npx tsx prisma/seed.ts` | refusal message, exit 1 |
| `NODE_OPTIONS=--max-old-space-size=4096 npx tsc --noEmit` | exit 2, but ONLY in files of other agents mid-edit (`routes/certificates.ts`, `routes/compliance.ts`, `middleware/validators` export, then `services/maintenanceService.test.ts` `workOrderAudit`, `utils/notifications.ts` implicit any). Zero errors in any file I touched; re-run 3 times over ~3 minutes, the error set changed between runs, not mine. |
| `npm run lint` | exit 1: 1 error in `src/__tests__/integration/tenantNegativeHarness.ts` (`no-useless-assignment`) and 2 warnings in `services/timeEntryService.ts`; not my files. `npx eslint` on my 4 non-test source files: 0 errors (test files are ignored by the repo's eslint config). |

Totals: 531 + 20 = 551 tests passed in the final runs, 0 failed, 6 skipped (pre-existing skip).

## Files modified or created

- `backend/src/routes/auth.ts`
- `backend/src/routes/auth.test.ts`
- `backend/src/services/authService.ts`
- `backend/src/services/authService.test.ts`
- `backend/src/services/workspaceLoginService.ts`
- `backend/src/services/workspaceLoginService.test.ts`
- `backend/src/routes/adminAuth.ts`
- `backend/src/routes/adminAuth.audit.test.ts`
- `backend/prisma/seed.ts`
- `scripts/check-ops-security.cjs`
- `docs/audit/_raw/fix-auth.md` (this file)

Throwaway verification script lived in the session scratch directory, not in the repo.

## Changes needed in files I do not own

- `backend/src/routes/admin.ts:1076` (god impersonation re-auth): same fix as AUTHN-12 (call `authService.checkAccountLock` before and `recordLoginAttempt(false)` after a failed compare, pattern in `routes/demo.ts`). Left untouched as instructed.
- Compile/lint state of the checkout is currently red because of other agents' in-flight files (listed under tsc / lint above); nothing is needed from me there.
