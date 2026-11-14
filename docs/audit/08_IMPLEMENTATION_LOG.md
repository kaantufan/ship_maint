# 08 — Implementation log

| | |
|---|---|
| Audit date | 2026-11-14 |
| Branch | `audit/full-system-audit-20261114`, 7 commits on top of `53d6ee9f` (tip of `codex/security-phase0-20261028`); 220 files changed in `53d6ee9f..HEAD` |
| Production | Unchanged. Runs `7c7cff49`. Nothing was deployed. No production setting, firewall rule, DNS record, Cloudflare setting, database row or file was changed. See `10_DEPLOYMENT_ROLLBACK_PLAN.md`. |
| Sources | Fix reports `_raw/fix-auth.md`, `fix-apikey-hardening.md`, `fix-tenant-rbac.md`, `fix-functional-db.md`, `fix-frontend.md`, `fix-landing-seo.md`; `_raw/lead-decisions.md` (wins on every conflict); `git log 53d6ee9f..HEAD` |
| Test numbers | Per-fix counts below are **fixer-reported** (run on throwaway databases during the work). Lead-run totals for the final tree are in `09_TEST_RESULTS.md`. |
| Protected files | None of the following were touched by any commit: `docker-compose*.yml`, `Dockerfile.*`, `Caddyfile*`, `backend/src/middleware/tenantResolver.ts`, `vitest.config.*`, test helpers, `god-dashboard/`, `package.json`/lockfiles, `scripts/deploy.sh`. Checked with `git diff --name-only 53d6ee9f..HEAD`. |

Status vocabulary (exactly one per item): `FIXED & VERIFIED`, `IMPLEMENTED — AWAITING VERIFICATION`, `IDENTIFIED — NOT FIXED`, `BLOCKED — ACCESS REQUIRED`, `REQUIRES APPROVAL`, `RECOMMENDATION ONLY`. Where a fix covers only part of a finding, the status line names the covered scope and the remainder is carried in `11_REMAINING_BACKLOG.md` with the same ID.

## Commits

| Commit | Subject | Findings |
|---|---|---|
| `6d3c15ea` | ci: run on every pull request and execute the opt-in Postgres suites | DEP-02 |
| `f1f4b8b6` | fix(auth): lock out shared-host login, audit admin sign-in, guard the seed | AUTHN-01, 02, 04, 06 (= APP-01), 08, 12 |
| `9ce0ba3f` | fix(security): hash API keys fully and tighten request-edge hardening | AUTHN-03 (= TEN-09), APP-03 (backend), APP-04, 05, 06, 10, 11; raw-body mount for INT-03 |
| `04da1da5` | fix(tenant): close scoping gaps and add a cross-tenant negative suite | TEN-01, 03, 04, 07, TEN-NEW-01, RBAC-03, APP-07 (= TEN-11) |
| `ab4e1779` | fix(maintenance): idempotent PM generation, work-order history, safe webhook | FUN-02, FUN-03 (= DB-11, DB-12), DB-01, DB-06 (= INT-04), DB-09, INT-02, 03, 05, FUN-I18N-04 (partial), quick wins DB-08 and DB-03 |
| `2fc11c37` | fix(frontend): compliance percentage, full Kanban, list paging and a11y | FUN-06, 07, 08, APP-03 (frontend), A11Y-01 to 06, 08 to 12, 16, 19, UX-04, UX-12 |
| `8bd9ec41` | feat(landing): maritime-first copy and technical SEO fixes | SEO-01, 02, 05, 06, 07, 08, 13, 14, 21, SEO-10 (favicon), SEO-12 (tags), SEO-15 (markup, gate), A11Y-13, A11Y-14 |

Only one database migration was added in the whole branch: `20261114120000_work_order_child_indexes` (three `CREATE INDEX IF NOT EXISTS`). No dependency, lockfile or infrastructure file changed.

---

## Commit `6d3c15ea` — CI

### DEP-02 — CI did not run for PRs into the release line (Medium)
- **Problem:** `.github/workflows/ci.yml` triggered on `pull_request` only for base `main`. PRs #20 to #27 targeted `codex/security-phase0-20261028`, so they merged with no CI of their own.
- **Impact:** No tests, raw-SQL lint, ops-security contract, npm audit or Trivy job ran before merge on the real integration line. The opt-in Postgres suites (including the new cross-tenant suite) would pass as "skipped".
- **Root cause:** Trigger list written when `main` was the integration branch (ARCH-01).
- **Change made:** `pull_request:` without a branch filter. New step in the backend job runs four opt-in suites with their env variables set (`RUN_POSTGRES_INTEGRATION=1`, `NERYTH_TENANT_NEGATIVE_DATABASE_URL`, `NERYTH_FUNCTIONAL_TEST_DATABASE_URL`, `DATABASE_URL`, `JWT_SECRET`, `NODE_ENV=test`): `tenant-negative-http.postgres.test.ts`, `tenant-prisma-operations.postgres.test.ts`, `workOrderScheduler.postgres.test.ts`, `integrations.postgres.test.ts`.
- **Relevant files:** `.github/workflows/ci.yml`.
- **Tests performed:** None possible locally. The workflow has not run on this line yet.
- **Before / after:** CI triggers: PRs into `main` only → every PR. Opt-in Postgres suites executed in CI: 2 of 22 pre-existing plus 0 of 4 new → 2 of 22 plus 4 of 4 new (CI-NEW-01 stays open for the other 20).
- **Risk of the change:** Low — workflow only; worst case is a red check or a longer run.
- **Status:** IMPLEMENTED — AWAITING VERIFICATION (proven only when the audit PR's CI runs).

---

## Commit `f1f4b8b6` — authentication

### AUTHN-01 — shared-host login had no per-account throttle (High)
- **Problem:** On the shared host (the canonical production login host) failed logins were never recorded and the lock was checked only after the password was already correct.
- **Impact:** Unlimited password guessing per account limited only by the per-IP limiter and Turnstile.
- **Root cause:** Lockout is keyed `(email, companyId)`; the `!req.tenantId` branch had no `companyId` to key on and skipped `recordLoginAttempt`.
- **Change made:** `POST /login` shared-host branch calls `checkAccountLock('shared:<email>', null, ip)` before `workspaceLoginService.prepare`, records a failed `shared:<email>` row (`companyId` NULL) when `prepare` returns `null` or `invalid`, and success rows for `selection_required` and for a completed direct login. A locked identity gets the same generic `401 INVALID_CREDENTIALS` after one dummy-hash compare. Identifiers that are not a valid email create no row. `checkAccountLock` and `recordLoginAttempt` accept `companyId: string | null`. Existing `LOGIN_LOCKOUT_POLICY` reused unchanged.
- **Relevant files:** `backend/src/routes/auth.ts`, `backend/src/services/authService.ts` (+ tests `routes/auth.test.ts`, `services/authService.test.ts`).
- **Tests performed (fixer-reported):** new `describe('shared-host lockout (AUTHN-01)')`, 6 tests; 2 `authService` tests. Five of them failed on the old code (for example `expected "vi.fn()" to be called 5 times, but got 0 times`). Real-database probe: 5 failures from one source network produced `locked: true` for that network, `locked: false` for another network and for the tenant namespace. A test that had asserted the vulnerable behaviour on purpose was rewritten.
- **Before / after:** failures recorded on shared host: 0 → every failure. Lock after 5 failures per (email, source network) per 15 min; account-wide ceiling 30 per hour and 100 per 24 h.
- **Risk of the change:** Medium — adds a lockout path to the main login. An attacker with several source networks and Turnstile solving can lock a victim's shared-host login for up to about 24 h (same exposure as the tenant host). A locked real user sees only "Invalid credentials". The lock is namespaced `shared:` and does not lock tenant-host or mobile login.
- **Status:** FIXED & VERIFIED

### AUTHN-02 — 8 bcrypt compares per shared-host login (Medium)
- **Problem:** Every shared-host login ran 8 bcrypt-12 compares in parallel for any email.
- **Impact:** About 1.9 s of CPU on the single JS thread per request, an 8x CPU amplifier for unknown emails.
- **Root cause:** `MAX_PASSWORD_COMPARISONS` used as the compare count rather than as the candidate bound.
- **Change made:** `prepare` runs `Math.max(1, candidates.length)` compares (dummy hash when there is no candidate). The 9-row overflow still returns `invalid`.
- **Relevant files:** `backend/src/services/workspaceLoginService.ts` (+ test).
- **Tests performed (fixer-reported):** four assertions pinning 8 compares rewritten; two added (zero candidates; 0, 1, 2, 3, 8 candidates). 5 failed on old code; 12 of 12 pass after.
- **Before / after:** compares per login 8 → 1 for an unknown email or a single membership.
- **Risk of the change:** Low — response bodies unchanged. Residual: wall time still grows with the number of memberships (about 0.23 s per extra compare on 1 CPU), a timing hint that an email has several memberships.
- **Status:** FIXED & VERIFIED

### AUTHN-04 — no audit trail for platform-admin authentication (Medium)
- **Problem:** Admin password login, TOTP, trusted-device login, passkey login and recovery-code use wrote no audit row.
- **Impact:** No evidence of who signed in, who failed, or when a break-glass recovery code was used.
- **Root cause:** The audit helpers read the actor from `req.adminUser`, which does not exist before login.
- **Change made:** Local `signInActorRequest` so the existing `auditAdminMutation` / `auditAdminMutationFailure` helpers are reused. Actions `ADMIN_LOGIN_PASSWORD`, `ADMIN_LOGIN_TRUSTED_DEVICE`, `ADMIN_LOGIN_TOTP`, `ADMIN_LOGIN_RECOVERY`, `ADMIN_LOGIN_PASSKEY`. Success audit is written in the session transaction where one exists; an unwritable audit rolls the session back with `500 ADMIN_AUDIT_FAILED`. Failure audits are best-effort. No row for unknown emails, rate-limited or Turnstile-failed attempts. Passwords, codes and tokens are never passed to the helpers.
- **Relevant files:** `backend/src/routes/adminAuth.ts` (+ `adminAuth.audit.test.ts`).
- **Tests performed (fixer-reported):** `describe('sign-in audit trail')`, 14 tests; 10 failed on old code, the 4 negative guards pass before and after.
- **Before / after:** audit rows for admin sign-in: none → one per success or failure for an existing administrator.
- **Risk of the change:** Medium — a failed audit write now blocks admin sign-in on the transactional paths (`500 ADMIN_AUDIT_FAILED`), by design.
- **Status:** FIXED & VERIFIED for platform-admin sign-in. The tenant-side half (no LOGOUT / PASSWORD_CHANGE / PASSWORD_RESET activity rows in `auth.ts`) and passkey assertion failures: IDENTIFIED — NOT FIXED (backlog row `AUTHN-04`).

### AUTHN-06 / APP-01 — seed ships literal credentials with no production guard (Medium)
- **Problem:** `prisma/seed.ts` could run with `NODE_ENV=production` and create a platform admin and demo users with committed passwords.
- **Impact:** A known-credential platform admin if the seed ever ran against production.
- **Root cause:** Only the deploy script was proven never to run the seed; the seed itself had no guard.
- **Change made:** Top-level guard before any database client exists: `NODE_ENV=production` prints a refusal and `process.exit(1)`. `scripts/check-ops-security.cjs` now fails if the guard is removed. Seeded values themselves unchanged (dev and tests need them).
- **Relevant files:** `backend/prisma/seed.ts`, `scripts/check-ops-security.cjs`.
- **Tests performed:** The contract check was added first and failed (exit 1), then passed (exit 0) after the guard. `NODE_ENV=production npx tsx prisma/seed.ts` prints the refusal, exit 1, no database touched (fixer-reported). Lead: counts-only query on production: seeded platform admin absent, zero `@demo.com` users.
- **Risk of the change:** Low — dev-only file plus one contract assertion. Residual: a production database reached from a shell with `NODE_ENV` unset is not protected.
- **Status:** FIXED & VERIFIED (code, and on production by the counts-only query). Residual platform-admin TOTP gap is LIVE-13.

### AUTHN-08 — account-state oracle before the password check (Low)
- **Problem:** `COMPANY_INACTIVE`, `ACCOUNT_REJECTED`, `ACCOUNT_PENDING` were returned before the bcrypt result on tenant hosts.
- **Impact:** Anyone could learn account or company state for an email without knowing the password.
- **Root cause:** State checks ran before `bcrypt.compare`.
- **Change made:** The real compare runs first; a wrong password returns the generic `INVALID_CREDENTIALS` (failed attempt still recorded); the three state codes are disclosed only after a correct password. The extra dummy compares in the state branches were removed (same bcrypt cost as before).
- **Relevant files:** `backend/src/routes/auth.ts` (+ test).
- **Tests performed (fixer-reported):** `describe.each` over the three codes (wrong password: generic code, attempt recorded, no session; correct password: the specific code). 3 failed on old code.
- **Risk of the change:** Low — changes only which error a wrong-password caller sees. A client that relied on the specific code without a correct password would now see the generic one; no frontend code references these codes.
- **Status:** FIXED & VERIFIED

### AUTHN-12 — re-authentication did not feed the lockout counters (Low)
- **Problem:** A wrong `currentPassword` on change-password and change-email returned 401 without recording an attempt or checking the lock.
- **Impact:** Stolen-token holders could guess the current password without limit.
- **Root cause:** No `recordLoginAttempt` / `checkAccountLock` in those handlers.
- **Change made:** Both handlers call `checkAccountLock` first (`429 ACCOUNT_LOCKED`) and `recordLoginAttempt(..., false, ...)` on a wrong password (for change-email in the catch after rollback, with the insert guarded).
- **Relevant files:** `backend/src/routes/auth.ts` (+ test).
- **Tests performed (fixer-reported):** 4 tests; all failed on old code.
- **Risk of the change:** Low — counters are shared with login, so repeated wrong re-auth passwords also throttle login. A stolen access token can now feed the account-wide counter (30 per hour).
- **Status:** FIXED & VERIFIED for tenant re-auth. `routes/admin.ts:1076` (platform impersonation re-auth) is audited but still not counted by lockout: IDENTIFIED — NOT FIXED (Low), in `11_REMAINING_BACKLOG.md`.

---

## Commit `9ce0ba3f` — API keys and request-edge hardening

### AUTHN-03 / TEN-09 — API-key hash verified only 72 bytes (Medium)
- **Problem:** `bcrypt` over `gemi_<48 chars>_<64 hex>` sees only the first 72 bytes: 18 of 64 secret hex characters were verified.
- **Impact:** A key differing from a real one only after byte 72 authenticated; 12 secret characters sit in plaintext in the database.
- **Root cause:** bcrypt input truncation.
- **Change made:** New `utils/apiKeyHash.ts`: `hashApiKey` = lowercase hex `sha256`; `verifyApiKeyHash` takes the legacy `bcrypt.compare` branch for stored hashes starting with `$2`, otherwise `timingSafeEqual`. Create and rotate store the sha256. The raw key format is unchanged, so no client changes.
- **Relevant files:** `backend/src/utils/apiKeyHash.ts` (new), `routes/apiKeys.ts`, `middleware/apiKeyAuth.ts`, `services/apiKeyScope.ts` (comment only) (+ tests, new `middleware/apiKeyAuth.test.ts`).
- **Tests performed (fixer-reported):** 5 new tests (new-format key; tail-only difference rejected; end to end through the real POST; legacy bcrypt key; wrong key against legacy hash). Pre-fix: end-to-end test failed `expected 200 to be 401`. Related suites pass (`apiKeys` 4, `externalApi` 7, `apiKeyScope` 4, `remaining` 66, `advancedRoutes` 101).
- **Risk of the change:** Medium — changes credential storage format. Legacy rows keep working until rotated (still weak). Keys created after deploy do NOT verify under the old code (see rollback in `10_DEPLOYMENT_ROLLBACK_PLAN.md`). The lead's count on the production copy was 0 rows in `api_keys`.
- **Status:** FIXED & VERIFIED. `schema.prisma` comment on `ApiKey.keyHash` still says bcrypt (comment only, not edited).

### APP-03 (backend) — `documentUrl` accepted any scheme (Low)
- **Problem:** Certificate, survey and compliance `documentUrl` accepted any string and was rendered as a link.
- **Impact:** Stored `javascript:` / `data:` links.
- **Root cause:** Length-only validators.
- **Change made:** `validateDocumentUrl(maxLength)`: string, trimmed, length-capped, and `''`, an `http(s)://` URL that parses, or the scheme-less `uploads/<name>` reference the certificate form submits (no colon, so it never parses as a scheme). Used on certificate create, update, renew and compliance check update. Surveys: no API path writes the field, nothing to change. See the lead's relaxation under "Changes made by the lead".
- **Relevant files:** `backend/src/middleware/validators.ts`, `routes/certificates.ts`, `routes/compliance.ts` (+ `documentUrl.validation.test.ts`).
- **Tests performed (fixer-reported):** 72 tests against the real validator chains (47 rejection tests failed pre-fix). Related suites: 131 tests across 5 files pass.
- **Risk of the change:** Medium — a form value that no longer matches is a 400. Existing stored values are not migrated or re-validated (the frontend now renders non-http(s) values as plain text). `PUT` with `documentUrl: null` on compliance is now accepted.
- **Status:** FIXED & VERIFIED (relaxed by the lead). Whether `uploads/<name>` refers to a stored file is FUN-NEW-01.

### APP-04 — Socket.IO origin `*` and `query.token` (Low)
- **Problem:** `cors.origin: '*'` with a false comment that auth validates origin, plus a `handshake.query.token` fallback.
- **Impact:** Any origin could open a socket; tokens could travel in URLs.
- **Root cause:** Unscoped CORS configuration and a legacy token path.
- **Change made:** `initSocketServer(httpServer, originPolicy)` (required, fail-closed) reuses the HTTP CORS allow-list function; an `allowRequest` hook applies the same policy to the `Origin` header on every transport. Requests without `Origin` (the mobile app) are allowed as on HTTP. `query.token` removed (web uses `auth: { token }`, mobile uses the `/mobile` namespace with `auth: { accessToken }`).
- **Relevant files:** `backend/src/socket/socketServer.ts`, `backend/src/index.ts` (+ test).
- **Tests performed (fixer-reported):** 5 new tests, all failed pre-fix. `socketServer.test.ts` 24 of 24; `src/socket` 65 of 65.
- **Risk of the change:** Medium — a native client that sends an `Origin` outside the allow-list is now refused. Verify web and mobile sockets after deploy.
- **Status:** FIXED & VERIFIED

### APP-05 — 10 MB JSON parsed before authentication (Low)
- **Problem:** `express.json({ limit: '10mb' })` while `validatePayloadStructure` rejects anything over 500,000 characters.
- **Impact:** 10 MB buffered per unauthenticated request. A body-parser overflow also fell through as `500 INTERNAL_ERROR` with a Sentry capture.
- **Root cause:** Parser limit never aligned with the structural cap; no overflow translator.
- **Change made:** `JSON_BODY_LIMIT = '600kb'` and `rejectOversizedJsonBody` (`entity.too.large` → `413 PAYLOAD_TOO_LARGE`) in `middleware/sanitize.ts`; the 500k-character cap now uses the same 413 body. No route needs more (uploads are multipart, webhooks have their own parsers, mobile has its own).
- **Relevant files:** `backend/src/middleware/sanitize.ts`, `backend/src/index.ts` (+ tests, new `index.bodyLimit.test.ts`).
- **Tests performed (fixer-reported):** `sanitize.test.ts` 38 of 38 (real express app over loopback: 700 kB → 413, 550 kB → 200); `index.bodyLimit.test.ts` 2 of 2. Behaviour tests could not fail "for a behavioural reason" pre-fix because the translator is new code.
- **Before / after:** pre-auth JSON limit 10 MB → 600 kB.
- **Risk of the change:** Low — no route needs more than the existing 500k-character cap; only multi-byte-heavy bodies between 500k characters and 600 kB change behaviour.
- **Status:** FIXED & VERIFIED

### APP-06 — AES-GCM decrypt did not pin tag or IV length (Low)
- **Problem:** `decryptSecret` accepted truncated GCM tags (Node default).
- **Impact:** Weakened forgery resistance of stored encrypted secrets and mobile upload ids.
- **Root cause:** No `authTagLength`, no length checks.
- **Change made:** `utils/encryption.ts`: `IV_BYTES = 12`, `AUTH_TAG_BYTES = 16`, `{ authTagLength: 16 }` on cipher and decipher, strict format and length checks. The format is unchanged, so existing ciphertext still decrypts. The same tag pin was applied by the lead in `services/mobileAttachmentService.ts`.
- **Relevant files:** `backend/src/utils/encryption.ts` (+ test), `backend/src/services/mobileAttachmentService.ts`.
- **Tests performed:** `encryption.test.ts` 8 of 8 (truncated tag, oversized tag, 8-byte IV, 2-part string rejected; independently built ciphertext decrypts); consumers `webhooks`, `integrations`, `webhookService`, `adminTotpService` pass (fixer-reported). For `mobileAttachmentService.ts`: the existing 133 tests pass; there is no dedicated truncated-tag test (lead).
- **Risk of the change:** Low — all existing ciphertext was created with 12-byte IV and 16-byte tag.
- **Status:** FIXED & VERIFIED for `utils/encryption.ts`; IMPLEMENTED — AWAITING VERIFICATION for `services/mobileAttachmentService.ts` (backlog row `APP-06`).

### APP-10 — scheme-blind CORS origin matching (Low)
- **Problem:** The `https://*.domain` wildcard did not require `https://`, and the verified-custom-domain database lookup ran for any origin.
- **Impact:** Plain-http origins could match; unauthenticated origins cost a database lookup.
- **Root cause:** String suffix matching without scheme.
- **Change made:** The wildcard requires `https://`; the custom-domain lookup runs only for `https:` origins. The 60 s negative-lookup cache from the audit was not added (new state).
- **Relevant files:** `backend/src/index.ts` (+ `index.bodyLimit.test.ts` source assertions).
- **Tests performed:** Two source-level assertions only. The origin function lives inside `index.ts` and is not exported, so there is no behavioural test.
- **Risk of the change:** Low — a custom domain reachable only over plain http no longer passes CORS; production custom domains are https.
- **Status:** IMPLEMENTED — AWAITING VERIFICATION

### APP-11 — non-recursive path-traversal filter (Low)
- **Problem:** `replace(/(\.\.[/\\])+/g, '')` applied once turned `....//` into `../`.
- **Impact:** Defence-in-depth gap (no file-path sink consumes sanitized strings).
- **Root cause:** Single-pass regex.
- **Change made:** `removePathTraversal` is one linear pass with an output stack. A "loop until stable" regex would be quadratic on nested input inside the 500 kB pre-auth body.
- **Relevant files:** `backend/src/middleware/sanitize.ts` (+ test).
- **Tests performed (fixer-reported):** `....//etc/passwd`, `....//....//etc`, `..././etc`, `....\\windows`; non-traversal strings unchanged; 80,000-deep nesting resolves in under 1.5 s. 5 failed pre-fix; 38 of 38 pass.
- **Risk of the change:** Low — strips the same set of sequences as before.
- **Status:** FIXED & VERIFIED

---

## Commit `04da1da5` — tenant isolation and RBAC

### TEN-01 — `facilityTypeId` cross-tenant foreign-key injection (Low)
- **Problem:** `POST` and `PUT /facilities` accepted any UUID as `facilityTypeId`.
- **Impact:** A tenant could attach another tenant's facility type and later read its name in the facility list.
- **Root cause:** Single-column FK, no ownership check (`FacilityType.companyId` is required, so ownership = same tenant).
- **Change made:** `assertFacilityTypeInTenant(tx, id)` runs in the create and update transactions; a foreign or non-string id returns `400 INVALID_FACILITY_TYPE`.
- **Relevant files:** `backend/src/routes/facilities.ts`.
- **Tests performed (fixer-reported):** HTTP suite against a real database, `TEN-01`: pre-fix `POST` 201 (expected 400), `PUT` 200 (expected 400), and the foreign type name leaked in the list; after: 3 of 3 including "own-tenant type still accepted".
- **Risk of the change:** Low.
- **Status:** FIXED & VERIFIED

### TEN-03 — tenant extension operation coverage (Medium)
- **Problem:** The Prisma tenant extension had no handler for `findFirstOrThrow`, `findUniqueOrThrow`, `createManyAndReturn`.
- **Impact:** All three were real bypasses: tenant A's client read tenant B's row and created a row in tenant B (proved on the real extension, `4 failed | 2 passed` before).
- **Root cause:** Allow-list of operations; anything unlisted passed through unscoped.
- **Change made:** Handlers for the three operations (shared `scopeReadWhere` helper; unique `where` gains `companyId` and `deletedAt: null`; create forces `companyId`). New `$allOperations` guard throws `Cross-tenant guard: <model>.<op> is not supported by the tenant client` for any operation without a handler on a tenant-scoped model. Prisma 5.22.0 exposes 16 model operations; a test asserts all 16 have handlers.
- **Relevant files:** `backend/src/config/tenantPrisma.ts` (+ `tenantPrisma.failClosed.test.ts`, `tenant-prisma-operations.postgres.test.ts`). `tenantResolver.ts` untouched.
- **Tests performed (fixer-reported):** 7 real-database tests and 4 fail-closed unit tests. No production call site uses the three operations (grep), full backend suite green.
- **Risk of the change:** Medium — fail-closed guard turns a future unhandled operation into a thrown error instead of unscoped execution.
- **Status:** FIXED & VERIFIED. TEN-10 (`findUnique` inside an interactive transaction cannot see its own uncommitted write) is not a leak and is carried as a documented expected-fail test.

### TEN-04 — raw-SQL scope guard matched only `...Unsafe` (Low)
- **Problem:** `scripts/check-raw-sql-scope.cjs` ignored tagged templates, so an unscoped `$queryRaw` passed.
- **Impact:** The CI guard gave false assurance (verified: an unscoped fixture passed with the old guard).
- **Root cause:** Pattern matched only the `Unsafe` call form.
- **Change made:** Matches `$queryRaw`/`$executeRaw` in tagged-template, call and generic forms, the `Unsafe` variants, and `Prisma.sql`/`Prisma.raw`; skips comments and test files; in-script `ALLOWLIST` of 14 reviewed callsites (matched by file and SQL text; stale entries print `WARN`).
- **Relevant files:** `backend/scripts/check-raw-sql-scope.cjs` (+ `rawSqlScopeGuard.test.ts`).
- **Tests performed:** 11 tests (7 unscoped forms fail, scoped passes, pragma, comments, current tree). Lead run on the final tree: `scanned 327 files; 336 raw-SQL callsites, 24 exempted; PASS`.
- **Before / after:** callsites seen by the guard 73 → 336; exempted 12 → 24 (10 pragma + 14 allowlisted). Still a window heuristic (40 lines before, 20 after must contain `companyId`).
- **Risk of the change:** Low — CI script only.
- **Status:** FIXED & VERIFIED

### TEN-07 — client-supplied work-order id (Low)
- **Problem:** `POST /work-orders` accepted any `id`.
- **Impact:** A non-UUID id returned 201; an existing id of another tenant returned 500 (existence oracle).
- **Root cause:** No validation or collision mapping.
- **Change made:** `validateClientWorkOrderId` (UUID or absent, else 400); `isWorkOrderIdCollision` maps P2002 on the primary key to `409 WORK_ORDER_ID_CONFLICT` with byte-identical bodies for own and foreign collisions. Valid UUID client ids still work (idempotent command boundary kept; mobile does not use this route).
- **Relevant files:** `backend/src/routes/workOrders.ts`.
- **Tests performed (fixer-reported):** 3 HTTP tests, pre-fix 201 and 500.
- **Risk of the change:** Low.
- **Status:** FIXED & VERIFIED

### TEN-NEW-01 — QR facility check bypassed for every non-admin (Medium, found by the negative suite)
- **Problem:** `GET /qr/labels/<facilityId>`, `/qr/facility/<id>` and facility entries of `/qr/batch` returned labels for any facility of the same tenant to a facility-scoped user.
- **Impact:** Same-tenant cross-facility read of facility name, identifier, system names, part names and part numbers (CLAUDE.md treats cross-facility leaks as ship-blockers). Not cross-tenant.
- **Root cause:** `where: { id: entityId, ...facilityScope }` — the spread replaced `id` with `{ in: accessibleFacilityIds }`.
- **Change made (by the lead):** `where: { AND: [{ id: entityId }, facilityScope] }`. The two pinning tests (`it.fails`) turned red and now run as normal tests.
- **Relevant files:** `backend/src/routes/qrCodes.ts`, `backend/src/__tests__/integration/tenant-negative-http.postgres.test.ts`, `tenantNegativeResources.ts`.
- **Tests performed:** Pre-fix: MANAGER of F1 got 200 for F2 (`expected [ 400, 403, 404, 409, 422 ] to include 200`). After: the tenant suites pass with the pinned tests as ordinary tests (`lead-decisions.md`: 176 passed).
- **Risk of the change:** Low — one query condition.
- **Status:** FIXED & VERIFIED

### RBAC-03 — facility revocation did not remove access to assigned work orders (Medium)
- **Problem:** After a technician or viewer lost a facility assignment, `GET /work-orders/:id` still returned 200 and the list still contained the work order.
- **Impact:** Access outlived the facility assignment.
- **Root cause:** `assignedToId` OR branch in the list filter and a `personallyAssigned` bypass in the detail route.
- **Change made:** List filter for TECHNICIAN/VIEWER/REQUESTER is only `facility.assignments.some(userId)`; the detail route always requires `assertFacilityAccess` for non-admins. `routes/search.ts`: the dead `assignedToId` branch removed (search was already safe).
- **Relevant files:** `backend/src/routes/workOrders.ts`, `routes/search.ts`, `routes/workOrders.test.ts`.
- **Tests performed (fixer-reported):** HTTP `RBAC-03` for TECHNICIAN and VIEWER (pre-fix `expected 200 to be 403`; after: 403 and absent from list and search); mocked tests updated.
- **Risk of the change:** Medium — behaviour change: an assignee also loses read access to a work order whose facility is inactive. A technician assigned a work order outside their facility assignment can no longer open it.
- **Status:** FIXED & VERIFIED

### APP-07 / TEN-11 — authenticated QR images were `Cache-Control: public` (Low)
- **Problem:** QR PNG and SVG responses were publicly cacheable.
- **Impact:** A shared cache could store a tenant-scoped authenticated response.
- **Root cause:** `public, max-age=86400`.
- **Change made:** `private, no-store` on both routes (chosen over `private, max-age`, matching the global `/api` policy).
- **Relevant files:** `backend/src/routes/qrCodes.ts`, `qrCodes.test.ts`.
- **Tests performed (fixer-reported):** one test (PNG and SVG); pre-fix `"Cache-Control": "public, max-age=86400"`. `qrCodes.test.ts` 7 of 7.
- **Risk of the change:** Low — browsers refetch QR images.
- **Status:** FIXED & VERIFIED

### Cross-tenant negative suite (new test asset)
- **Problem:** No test attacked tenant isolation over HTTP against a real database.
- **Change made:** Boots the real `app` from `index.ts` with real middleware, real tenant extension and real Postgres; two tenants with two facilities and five roles each; about 40 resource types; every refusal is paired with a control (the owner's identical request succeeds, and the attacker's own request on its own row succeeds); the victim row is fingerprinted before and after.
- **Relevant files:** `backend/src/__tests__/integration/tenant-negative-http.postgres.test.ts`, `tenantNegativeResources.ts`, `tenantNegativeHarness.ts`, `tenantNegativeGate.ts`, `tenantNegativeDb.ts`.
- **Result (fixer-reported):** No cross-tenant leak found. One same-tenant leak found (TEN-NEW-01). Not covered: maintenance types, PM thresholds, BOM, running hours, SLA, checklist templates/responses, compliance, fleet, dashboard, predictions, AI/RAG, external API, mobile, socket rooms, multipart uploads, webhook test/replay, inbound webhook.
- **Status:** FIXED & VERIFIED as a test asset. CI executes it only through the step added in `6d3c15ea`.

---

## Commit `ab4e1779` — maintenance, work-order history, webhook

### FUN-02 — planned-maintenance generator created a duplicate work order every day (High)
- **Problem:** Each daily run created another work order for a part until the last maintenance record was approved.
- **Impact:** Duplicate planned work orders and notifications for every due part.
- **Root cause:** The dedupe key was "an active WO exists" (`DRAFT|OPEN|IN_PROGRESS`); after completion, `nextMaintenanceDate` advances only on approval.
- **Change made:** `generatePlannedWorkOrders` works per part in one `$transaction` under `pg_advisory_xact_lock(hashtextextended('planned-work-order:<companyId>:<partId>', 0))`: re-read the part's date under the lock, skip when a non-deleted order exists that is open (`DRAFT|OPEN|IN_PROGRESS|ON_HOLD`) or `PLANNED` with `scheduledDate = part.nextMaintenanceDate` (any status), then create; wrapped in `retryOnWorkOrderNumberCollision`. A CANCELLED planned order for the current due date is NOT regenerated (owner choice open); a soft-deleted one is. No unique constraint added (follow-up SQL is in the function doc comment; product decision).
- **Relevant files:** `backend/src/utils/workOrderScheduler.ts` (+ `workOrderScheduler.postgres.test.ts`, `utils/utils.test.ts`).
- **Tests performed (fixer-reported):** 15 real-database tests (run twice → 1; 3 concurrent runs x 3 parts → 1 each; 3 days with a fake clock while COMPLETED and unapproved → 1; full flow generate → start → complete → approve → next window → exactly 2 orders). 9 of 15 failed on the old scheduler.
- **Before / after:** orders per part per due date: one per daily run → 1.
- **Risk of the change:** Medium — rewrites the daily generator. A REJECTED record leaves the part due and blocks regeneration (product decision). Verify the day after deploy.
- **Status:** FIXED & VERIFIED for duplicate generation. The rejected-record regeneration policy: REQUIRES APPROVAL (backlog row `FUN-02`).

### FUN-03 / DB-11 / DB-12 — scheduler ignored soft-delete, archived facilities, ON_HOLD, and scanned all tenants into memory (High)
- **Problem:** The scanners used the unscoped client without soft-delete or activity filters and loaded every tenant's parts with `include company`.
- **Impact:** Soft-deleted rows counted as live; archived facilities and inactive or suspended companies generated work and notifications; memory grew with the data set.
- **Root cause:** Raw client by design; unbounded `findMany`.
- **Change made:** `schedulablePartWhere(now)` (live part, system, facility; `facility.isActive`; company active, not suspended, subscription valid); `loadCompanyAdmins` requires `deletedAt: null`; keyset batches of `PART_SCAN_BATCH_SIZE = 500` with `select`; dedupe query gains `createdAt >= start of the local day`; overdue scan excludes soft-deleted orders and archived facilities; generated work is assigned only to an active, non-deleted `PartAssignment` of the same company. ON_HOLD blocks a duplicate planned order and is not overdue (consistent with `getWorkOrderStats`). Cross-tenant write safety argued and tested (`companyId` taken from the processed row).
- **Relevant files:** `backend/src/utils/notifications.ts`, `backend/src/utils/workOrderScheduler.ts`.
- **Tests performed (fixer-reported):** real-database tests for soft-deleted regeneration, soft-deleted overdue, archived facility, inactive/suspended/expired company, deactivated assignee, 505+ parts across a batch boundary, two-tenant isolation; mock tests assert `take`, `cursor`, `skip: 1`. Failed on HEAD.
- **Before / after:** rows held in process per scan: all parts → at most 500. Actual memory reduction not measured.
- **Risk of the change:** Medium — behaviour change for archived facilities and deactivated assignees (generated order becomes an unassigned DRAFT). The boot-time 30 s scheduler run in `index.ts` was not edited (harmless with the advisory lock).
- **Status:** FIXED & VERIFIED for eligibility and bounded scans (the memory bound itself is argued, not measured). The assignee is not role- or facility-validated: IDENTIFIED — NOT FIXED (backlog row `FUN-03`).

### DB-01 — `WorkOrderAudit` was a dead table (High)
- **Problem:** No code wrote work-order history.
- **Impact:** No record of who changed status, assignee or approved a work order.
- **Root cause:** Model existed without a writer.
- **Change made:** `recordWorkOrderAudit(tx, ...)` called inside the existing transactions after the claim succeeds: `changeWorkOrderStatus` (STATUS_CHANGE), `completeWorkOrder` (STATUS_CHANGE IN_PROGRESS → COMPLETED with `maintenanceRecordId`), `assignWorkOrder` (ASSIGNMENT, plus STATUS_CHANGE DRAFT → OPEN on auto-open), `updateWorkOrder` (ASSIGNMENT when the assignee changes), and `reviewMaintenanceRecordInTransaction` (APPROVAL). No column or migration.
- **Relevant files:** `backend/src/services/workOrderService.ts`, `backend/src/services/maintenanceService.ts`.
- **Tests performed (fixer-reported):** 10 service tests (one row per transition, inside `$transaction`, after the claim; none on rejected transitions or lost claims), 2 APPROVAL tests, and the real-database complete-and-approve flow asserting the persisted rows. 11 of 14 failed on HEAD (the 3 passing are trivial negatives). A forced mid-transaction failure on a real database was not separately tested.
- **Risk of the change:** Low — one extra insert in transactions that already exist; `work_order_audits` rows are ignored by the old code.
- **Status:** FIXED & VERIFIED for status change, assign, complete and approve in `workOrderService.ts` / `maintenanceService.ts`. Work-order soft delete (`routes/workOrders.ts`) and the mobile writers (`mobileFieldOperationsService.ts`, `mobileSyncProcessor.ts`) still write no history row: IDENTIFIED — NOT FIXED (backlog row `DB-01`).

### INT-02 — CSRF blocked the inbound integration webhook (High)
- **Problem:** `POST /api/integrations/webhook/receive` (and `/api/v1/...`) was not in `CSRF_EXEMPT_ROUTES`.
- **Impact:** A sender with only HMAC credentials was rejected with 403.
- **Root cause:** Missing exemption; the router is mounted at two prefixes.
- **Change made:** Both exact `METHOD path` entries added to `CSRF_EXEMPT_ROUTES`.
- **Relevant files:** `backend/src/middleware/csrf.ts`, `routes/integrations.ts` (comment).
- **Tests performed (fixer-reported):** `csrf.test.ts` 48 (both paths allowed without cookie; `/webhook/receive/extra`, `/api/v1/integrations/webhook` and the facility integrations route still 403); `integrations.test.ts` runs `csrfProtection` then the real handler (no signature → 401, wrong signature → 401, no work order). 4 failed pre-fix.
- **Risk of the change:** Low — exact-match exemption of a route that authenticates by HMAC.
- **Status:** FIXED & VERIFIED

### INT-03 — HMAC computed over re-serialized body (High)
- **Problem:** The signature was checked against `JSON.stringify(req.body)` after `sanitizeInput` rewrote the body.
- **Impact:** A sender signing its raw bytes validated only when its payload happened to be canonical.
- **Root cause:** No raw body was kept for this route.
- **Change made (by the lead, after the fixer reported it blocked on `index.ts`):** `index.ts` mounts a route-specific `express.json({ limit: JSON_BODY_LIMIT, verify })` on the two webhook paths that stores the raw bytes in `req.rawBody`; `integrations.ts` computes the HMAC over `rawBody` (fallback to `JSON.stringify(req.body)` only when no raw body exists). The handler then processes the sanitized body.
- **Relevant files:** `backend/src/index.ts`, `backend/src/routes/integrations.ts`.
- **Tests performed:** Handler-level test passes. Not exercised end to end over HTTP.
- **Risk of the change:** Medium — changes the signing contract: senders must sign the exact bytes they send. Per the owner there are no active customers or senders.
- **Status:** IMPLEMENTED — AWAITING VERIFICATION

### INT-04 / DB-06 — inbound webhook not atomic or idempotent (High)
- **Problem:** Work order and external mapping were separate statements; fallback id `EXT-${Date.now()}` was not idempotent; the replay key was consumed before processing.
- **Impact:** Duplicate work orders on re-delivery; an orphan order or a lost order after a post-key failure.
- **Root cause:** No transaction, no lookup by `(integrationId, externalWOId)` first.
- **Change made:** Look up the mapping first and return the existing work order with the same 201 body (409 only if the mapped order no longer exists); create work order and mapping in one `$transaction` inside `retryOnWorkOrderNumberCollision`; a P2002 on `externalWOId` rolls back and returns the winner's order; `externalWOId` coerced to a trimmed string of at most 255 characters; fallback id `EXT-<signature>`; the replay key is released when processing fails after it was consumed; invalid `data.priority` returns 400 instead of a 500.
- **Relevant files:** `backend/src/routes/integrations.ts` (+ `integrations.test.ts`, `integrations.postgres.test.ts`).
- **Tests performed (fixer-reported):** 8 new unit tests (22 of 22 in the file); real database, 3 tests including 8 concurrent deliveries → 8 x 201, one distinct `workOrderId`, one mapping, no orphan. 8 unit and 3 real-database tests failed on HEAD.
- **Risk of the change:** Medium — response semantics change for re-delivery (see the contract section). Residual: `timestamp` is still optional; the attributing ADMIN is the oldest admin without `isActive`/`deletedAt` filter.
- **Status:** FIXED & VERIFIED for atomicity and idempotency. The two residual hardening items above: IDENTIFIED — NOT FIXED (backlog row `INT-04`).

### INT-05 — Turnstile verification had no timeout (High)
- **Problem:** The siteverify `fetch` had no signal.
- **Impact:** A slow Cloudflare hangs tenant login, registration and admin login (fail-closed but unbounded).
- **Root cause:** No outbound timeout constant in the codebase.
- **Change made:** `signal: AbortSignal.timeout(5000)`; timeouts and network errors land in the existing `catch` and return `{ success: false, reason: 'verification-unavailable' }`. No fail-open switch.
- **Relevant files:** `backend/src/services/turnstileService.ts` (+ test).
- **Tests performed (fixer-reported):** `turnstileService.test.ts` 8 of 8; the hung-fetch test ran to the 30 s test timeout pre-fix.
- **Risk of the change:** Low — a verification slower than 5 s now fails the attempt.
- **Status:** FIXED & VERIFIED

### DB-09 — work-order child tables had no `workOrderId` index (High)
- **Problem:** `work_order_checklists`, `documents`, `stock_movements` had no index with `workOrderId` as leading or relevant column.
- **Impact:** Work-order list and detail queries scan whole child tables as data grows. Not measurable today (tables hold dozens of rows).
- **Root cause:** PostgreSQL does not index FK columns.
- **Change made:** Migration `20261114120000_work_order_child_indexes`: `work_order_checklists("workOrderId","sortOrder")`, `documents("companyId","workOrderId")`, `stock_movements("companyId","workOrderId","createdAt")`, all `CREATE INDEX IF NOT EXISTS`; matching `@@index` lines in `schema.prisma`. No `prisma generate` needed.
- **Relevant files:** `backend/prisma/migrations/20261114120000_work_order_child_indexes/migration.sql`, `backend/prisma/schema.prisma`.
- **Tests performed:** Applied on an empty database and on a copy of the production database: whole `migrate deploy` 0.45 s, migration row 7 ms; row counts at rehearsal 24 / 6 / 12. No `EXPLAIN` before and after (sequential scans either way at this size).
- **Risk of the change:** Low — plain `CREATE INDEX` takes a SHARE lock for milliseconds on tiny tables; old code runs unchanged with extra indexes. Rollback SQL is in `10_DEPLOYMENT_ROLLBACK_PLAN.md`.
- **Status:** FIXED & VERIFIED (on the production copy). See DB-NEW-01 for the migration-history drift observed on that copy.

### DB-08 (quick win) — work-order number collision retry (Low)
- **Problem:** Random 6-hex numbers with no retry on a unique violation.
- **Change made:** `isWorkOrderNumberCollision` and `retryOnWorkOrderNumberCollision(attempt, 3)`; used in `createWorkOrder`, the webhook transaction and the scheduler transaction.
- **Relevant files:** `backend/src/services/workOrderService.ts`.
- **Tests performed (fixer-reported):** predicate, retry once then success with a different number, gives up after 3 (`workOrderService.full.test.ts`).
- **Risk of the change:** Low.
- **Status:** FIXED & VERIFIED for work-order creation paths. Purchase-order and procurement numbers not changed: IDENTIFIED — NOT FIXED (backlog row `DB-08`).

### DB-03 (quick win) — approved maintenance records could be removed by any tenant ADMIN (Medium)
- **Problem:** `deleteMaintenanceRecord` allowed any tenant ADMIN to remove an APPROVED record.
- **Impact:** Loss of evidentiary maintenance history with no trace beyond the generic log.
- **Change made:** An APPROVED record can be removed only by SUPER_ADMIN; other actors get the existing `BusinessRuleError('Cannot delete approved record')`, which `routes/maintenance.ts` maps to 403.
- **Relevant files:** `backend/src/services/maintenanceService.ts` (+ `maintenanceService.test.ts`).
- **Tests performed (fixer-reported):** the test "should allow ADMIN to delete an APPROVED record" was inverted to expect refusal; SUPER_ADMIN-allowed test added; `maintenanceService.test.ts` 59 tests pass.
- **Risk of the change:** Low — behaviour change visible to tenant ADMINs.
- **Status:** FIXED & VERIFIED for the approved-record case. Refusal for work-order-linked records and mapping the stock-movement FK error to 409 not done: IDENTIFIED — NOT FIXED (backlog row `DB-03`).

### FUN-I18N-04 — report exports hard-coded `tr-TR` and `TRY` (High)
- **Problem:** Report PDF and CSV formatting used `tr-TR` and `TRY`.
- **Impact:** Wrong currency symbol and date format for any non-Turkish tenant.
- **Root cause:** No tenant locale or currency exists (the `Company` model has none).
- **Change made:** `exportToPDF` accepts `ReportFormatOptions { locale?, currency? }`; default locale `en-US`; with no currency, amounts render as plain 2-decimal numbers without symbol; invalid locale or currency fall back to the default. CSV has no locale-dependent formatting.
- **Relevant files:** `backend/src/services/reporting/reportExporter.ts` (+ test).
- **Tests performed (fixer-reported):** 3 new tests (neutral default; `de-DE` + `EUR` renders `1.234,50 €`; invalid fallback); `reportExporter.test.ts` 12 of 12; 3 failed on HEAD.
- **Risk of the change:** Medium — behaviour change: Turkish tenants that relied on `₺1.234,50` and `dd.mm.yyyy` now get `1,234.50` and `mm/dd/yyyy` until a tenant locale and currency exist.
- **Status:** IMPLEMENTED — AWAITING VERIFICATION (partial): exporter fixed; `routes/reports.ts:548` still hard-codes `tr-TR` for the header date; tenant locale and currency do not exist (backlog row `FUN-I18N-04`).

---

## Commit `2fc11c37` — frontend

### FUN-06 — compliance headline showed 80% as 1% (High)
- **Problem:** `Math.round(totalCompliant / totalChecks)` without `* 100`.
- **Impact:** The headline percentage was always 0 or 1.
- **Change made:** Sum `compliantChecks` across frameworks and compute `Math.round(totalCompliant / totalChecks * 100)`; zero checks returns 0.
- **Relevant files:** `frontend/src/pages/Compliance.tsx` (+ new `Compliance.test.tsx`).
- **Tests performed (fixer-reported):** 5 tests, run red first: `expected '1%' to be '80%'`, `'0%'` vs `'25%'`, `'1%'` vs `'100%'`.
- **Risk of the change:** Low.
- **Status:** FIXED & VERIFIED

### FUN-07 — work-order Kanban built from the first 20 rows, no DRAFT column (High)
- **Problem:** The board used the first page of the list query.
- **Impact:** Columns missing rows and DRAFT; counts wrong.
- **Change made:** In board mode one query per status column (`DRAFT, OPEN, IN_PROGRESS, ON_HOLD, COMPLETED`) with `limit=100`, `page=1` and every active filter; headers show the true `pagination.total`; a column with more than 100 shows "Showing N of M"; 5 columns at `xl`; list pager hidden in board mode. CANCELLED is not a column.
- **Relevant files:** `frontend/src/pages/WorkOrders.tsx` (+ `WorkOrders.kanban.test.tsx`, `WorkOrders.test.tsx`).
- **Tests performed (fixer-reported):** 4 new tests, red first (no DRAFT card, no indicator, single list call).
- **Risk of the change:** Low — five requests instead of one when the board is open; the backend caps `limit` at 100.
- **Status:** FIXED & VERIFIED up to the server cap. A column with more than 100 work orders shows the first 100; lifting that needs a backend change (backlog row `FUN-07`).

### FUN-08 — pagination stuck on an empty page (High)
- **Problem:** After a filter or total shrank, the purchase-order list kept a page past the end.
- **Change made:** Page reset on filter change in `PurchaseOrders.tsx`; new `hooks/usePageClamp.ts` pulls the page back when the total shrinks (used by `PurchaseOrders`, `WorkOrders`, `Maintenance`); inert while `total` is undefined.
- **Relevant files:** `frontend/src/hooks/usePageClamp.ts`, `pages/PurchaseOrders.tsx`, `WorkOrders.tsx`, `Maintenance.tsx`.
- **Tests performed (fixer-reported):** `PurchaseOrders.test.tsx` +2 (red first), `usePageClamp.test.tsx` 3.
- **Risk of the change:** Low.
- **Status:** FIXED & VERIFIED

### APP-03 (frontend) — `documentUrl` rendered as a link for any scheme (Low)
- **Change made:** `safeExternalUrl()` in `lib/safeNavigation.ts` (`http:`/`https:` only); `CertificateDetail.tsx` and `SurveyDetail.tsx` render a link only when safe, otherwise plain text.
- **Tests performed (fixer-reported):** `safeNavigation.test.ts` +14 cases, `CertificateDetail.test.tsx` +1, `SurveyDetail.test.tsx` +1.
- **Risk of the change:** Low — legacy `uploads/cert.pdf` values (written by `CertificateCreate`) used to render as a broken relative link and now show as text.
- **Status:** FIXED & VERIFIED

### A11Y-04 / A11Y-05 — contrast of action buttons and status text (High / Medium)
- **Problem:** Dark-mode action buttons were illegible (for example `.btn-success` 1.77:1); status badge text 3.09:1.
- **Change made:** New tokens `--n-on-accent`, `--n-on-ok`, `--n-on-crit`, `--n-on-warn` (light, `.dark`, `.auth-light`); light success fill uses the existing `--n-ok-strong`; `StatusBadge` text uses `--n-ok-strong` and new `--n-crit-text`. About 25 `bg-n-accent|ok|crit ... text-white` sites swept.
- **Relevant files:** `frontend/src/index.css`, `ui/button.tsx`, `ConfirmDialog.tsx`, `StatusBadge.tsx`, about 25 components and pages.
- **Tests performed:** New `on-color-contrast.test.ts` (13 tests) parses the real `index.css` and asserts at least 4.5 for accent/ok/crit/warn in both themes.
- **Before / after (computed WCAG ratios, fixer-reported):** dark `.btn-success` 1.77 → 8.61; light `.btn-success` 3.18 → 5.48; dark `.btn-danger` 2.76 → 6.15; light `.btn-danger` 3.69 → 4.83; dark `Button destructive` 2.69 → 6.15; light `Button success` 3.46 → 5.48; dark white-on-accent 1.81 → 9.16; dark ConfirmDialog warn 1.53 → 10.81; OfflineBanner and UpdatePrompt 3.46 / 1.7 → 5.48 / 8.61; ok badge text 3.09 → 4.89; crit badge text 4.13 → 5.54.
- **Risk of the change:** Low — the light success button fill changes from #0F9D6E to #047857 (same green family). Needs a visual check.
- **Status:** FIXED & VERIFIED. `ExpiryBadge` (raw Tailwind -500 colours) not done: backlog row `A11Y-05`.

### A11Y-03 — completion dialog was a bare div (High)
- **Change made:** The work-order completion form renders in the shared `Modal`. In `Modal.tsx`: unique `useId` title id and a modal stack so Escape and Tab act only on the topmost modal; Escape is ignored while the completion is submitting. `PhotoUploader` preview gets `role="dialog"`, `aria-modal`, a name and Escape.
- **Tests performed (fixer-reported):** `WorkOrderDetail.test.tsx` (name, `aria-modal`, label association, Escape and focus return), `Modal.test.tsx` +2.
- **Risk of the change:** Low.
- **Status:** FIXED & VERIFIED for the completion dialog, the `Modal` improvements and the `PhotoUploader` preview. `QRCodeButton`, `FeedbackWidget` and the BottomNav "More" overlay not moved to `Modal`: IDENTIFIED — NOT FIXED (backlog row `A11Y-03`).

### A11Y-02 — labels, required marker and inline errors (High)
- **Change made:** `htmlFor`/`id` (`useId`) on all 9 fields of `WorkOrderCreateModal`, the completion and waiting-reason forms, and all 19 labels in `FacilityDetail`; Title and Facility `required` (star `aria-hidden`); disabled submit explains itself (`aria-describedby` → `workOrders.requiredFieldsHint`); running-hours validation moved from a toast to an inline `role="alert"` message with `aria-invalid` and `aria-describedby`, `inputMode="decimal"`.
- **Tests performed (fixer-reported):** `WorkOrderCreateModal.test.tsx` +2, `FacilityDetail.test.tsx` +1, `WorkOrderDetail.test.tsx`; one existing regex changed from `/^Facility \*$/` to `/^Facility$/`.
- **Risk of the change:** Low.
- **Status:** FIXED & VERIFIED for the forms above. `SurveyCreate` (14 controls), `Settings` forms (12), `Maintenance` form (12) and `CertificateCreate` (10) not done: backlog row `A11Y-02`.

### A11Y-01 / A11Y-19 — icon-only names and 44 px targets (High / Medium)
- **Change made:** `aria-label`s on back, delete-work-order, add-step, delete-step; the checklist toggle is `role="checkbox"` with `aria-checked` and the item text as label; hit areas 44 px (`p-3 -m-3`); the delete-step button is also visible on `focus-visible` and `@media(hover:none)`. The same sweep (12 new `common.*` keys) covers Settings, Suppliers, WorkOrderTimer, PhotoUploader, CameraCapture, CommandPalette, MaintenanceCalendar, datepicker, combobox, QR components, FeedbackWidget, InstallPrompt, CountrySelect, ApiIntegrationsSettings, CommentInput/Item, CertificateCreate/Detail, ComplianceTree/Detail, Manuals, ResetPassword, UserDetailModal, DataTablePro, PurchaseOrders, PurchaseOrderDetail.
- **Tests performed (fixer-reported):** `WorkOrderTimer.test.tsx` (new), `WorkOrderDetail.test.tsx`; the rest is attribute-only and covered by tsc, lint and the suite. `scripts/check-a11y-basics.js` reports 2 unnamed icon buttons (no baseline captured).
- **Risk of the change:** Low — rows in Settings tables and Suppliers cards are slightly taller.
- **Status:** FIXED & VERIFIED for the sweep above. `bottom-sheet.tsx`, `SectorPicker`, `OnboardingTour`, `DataTable` pager arrows, `Reports` and `Maintenance` filter controls not done: backlog rows `A11Y-01`, `A11Y-19`.

### UX-04 — destructive actions without confirmation (High)
- **Change made:** Work-order Cancel opens `ConfirmDialog` with the consequence stated ("Cancel work order" / "Keep work order"); all five native `confirm()` calls replaced (`PurchaseOrders`, `PurchaseOrderDetail`, `MaterialRequestDetail`, `WorkOrderTimer`, `Settings`); two `alert()` calls in `QRScanButton` became error toasts. A source-contract test forbids `confirm(` and `alert(` in non-test `src`.
- **Tests performed (fixer-reported):** work-order cancel test (no `changeStatus` before confirm or after "Keep"; `changeStatus('CANCELLED', version)` after confirm); `PurchaseOrders`, `PurchaseOrderDetail`, `MaterialRequestDetail` tests updated to drive the dialog.
- **Risk of the change:** Low.
- **Status:** FIXED & VERIFIED. Undo toast for checklist-item delete not done: backlog row `UX-04`.

### UX-12 — undefined CSS classes (Medium)
- **Change made:** `.table-card`, `.icon-button`, `.btn-outline`, `.btn-sm` defined in `index.css` (44 px on coarse pointers for `.btn-sm`).
- **Tests performed:** Contract test asserts the classes exist. Not checked in a browser.
- **Risk of the change:** Low — admin tables, dialog icon buttons and outline buttons change appearance (they rendered with browser defaults).
- **Status:** IMPLEMENTED — AWAITING VERIFICATION (visual check of admin Tenants / Users / Registrations, Onboarding, Reports, FacilitySetup).

### A11Y-06 / A11Y-10 / A11Y-16 — focus ring, error toasts, reduced motion (Medium / Medium / Low)
- **Change made:** Global `:focus-visible` outline (2 px accent, offset 2 px; 7.15 light and 10.80 dark against the page background); `ui/button.tsx` ring and `.input:focus` made solid (field border contrast 2.33 → 6.76 light / 8.93 dark); error toasts 8 s with `role="alert"` and `aria-live="assertive"` (was 4 s, polite); `<MotionConfig reducedMotion="user">` in `main.tsx`.
- **Tests performed:** tsc, lint and the suite only; not checked in a browser or with the OS reduce-motion setting. 41 `outline-none` and 19 `focus:outline-none` components were not individually migrated.
- **Risk of the change:** Low.
- **Status:** IMPLEMENTED — AWAITING VERIFICATION

### A11Y-11 — manifest orientation lock (Medium)
- **Change made:** `"orientation": "portrait-primary"` removed from `frontend/public/manifest.json`.
- **Tests performed (fixer-reported):** `a11y-source-contract.test.ts`.
- **Risk of the change:** Low — an installed PWA needs a reinstall or refresh to pick it up.
- **Status:** FIXED & VERIFIED

### A11Y-08 / A11Y-12 / A11Y-09 — menus, landmarks, table header scope (Medium)
- **Change made:** `FacilitySwitcher` Escape closes and returns focus; profile menu named with `aria-haspopup`, `aria-expanded`, Escape; sidebar `<nav aria-label={t('nav.primary')}>`; `scope="col"` on all 51 `<th>` that lacked it (a contract test fails if any `<th>` lacks `scope`).
- **Tests performed (fixer-reported):** `FacilitySwitcher.test.tsx` (Escape and focus return), source-contract test.
- **Risk of the change:** Low.
- **Status:** FIXED & VERIFIED for the items above. Arrow-key navigation in the switcher, `HintButton`, BottomNav "More", English `Breadcrumbs`/`Drawer` aria labels, a duplicate `<h1>` in `PersonalAssistant` and per-table captions not done: backlog rows `A11Y-08`, `A11Y-12`, `A11Y-09`.

### Frontend totals (fixer-reported)
`tsc` 0 errors; lint 0 warnings; full vitest 172 files, 2934 passed, 1 skipped (baseline 166 files, 2871 passed, 1 skipped: +6 files, +63 tests); `npm run build` OK; i18n parity strict passes (11 locales x 3131 keys, 27 keys added); `check:api-contract` 351 client calls matched 459 routes; `check:no-new-any` could not run for the fixer (needs a git base) and no explicit `any` was believed added. Lead re-run: see `09_TEST_RESULTS.md`; there `check:no-new-any --base 53d6ee9f` reports 47 new explicit `any` across the whole branch (1 in the frontend, `pages/Maintenance.tsx`, on a line this commit did not change).

---

## Commit `8bd9ec41` — landing pages

All landing changes are made in `scripts/landing/**` and regenerated into `landing_page/` by `npm run build:landing` (never hand-edited). `Caddyfile` and `package.json` untouched.

### SEO-01 — no keyword fit; copy named neither ships nor maintenance (High)
- **Problem:** Titles, H1s, descriptions and body copy were generic ("shared workspace for maintenance teams").
- **Impact:** Nothing for a maritime buyer or search engine to match.
- **Change made:** New titles and descriptions for 7 pages x 2 locales (all titles at most 60 characters, descriptions at most 160, unique across 26 pages), new H1s, hero, value cards, product areas and closing CTA; nav CTA "Request a walkthrough". Certificates and class surveys are described as records and dates only (no reminder wording; a test fails the build on "reminder"/"hatırlatma"). No claims for AI, predictive, offline, mobile app, ISM/SOLAS/MARPOL/MLC or class approval; the FAQ states that Neryth is not class-approved.
- **Relevant files:** `scripts/landing/config.mjs`, `scripts/landing/v61-source/pages/*.html`, `scripts/landing/templates/v61-layout.mjs`, `seo-check.mjs`, `seo-structure.test.mjs`.
- **Before / after (examples):** home EN title `Neryth | A shared workspace for maintenance teams` → `Neryth | Planned maintenance software for ships`; home EN H1 → `Planned maintenance for every vessel, in one workspace.`; home TR H1 → `Her gemi için planlı bakım, tek çalışma alanında.` Full before and after tables for all pages: `_raw/fix-landing-seo.md` section 3.
- **Tests performed:** `seo-check` asserts every title and description equals `config.mjs`; `seo-structure.test.mjs` asserts ship/vessel/gemi in the home title and H1. Lead run: see `09_TEST_RESULTS.md`.
- **Risk of the change:** Medium — public marketing copy changed on all pages; the owner has not reviewed the text.
- **Status:** FIXED & VERIFIED (technical checks). Owner review of the copy is open (CRO-03).

### SEO-02 — no structured data (High)
- **Change made:** One `application/ld+json` block per page from `templates/v61-layout.mjs`. Home: `Organization` + `WebSite`. Product: `BreadcrumbList` + `SoftwareApplication` (8 true features, no `offers`, no `aggregateRating`, no `sameAs`). Other pages: `BreadcrumbList`. Resources and contact: `FAQPage` built by reading back the rendered questions.
- **Tests performed:** `seo-check` parses every block and asserts types, breadcrumb URLs, absence of `offers`/`aggregateRating`/`review`/`sameAs`, and that FAQPage text equals the visible text; 26 of 26 blocks parse. Google Rich Results Test not run.
- **Risk of the change:** Low — the strict CSP is unchanged (data blocks); verify no console violations after deploy.
- **Status:** FIXED & VERIFIED

### SEO-05 / SEO-06 / A11Y-13 — both languages in every DOM; Turkish alt text on English pages (Medium)
- **Change made:** `keepLocale()` drops the other language's `L-tr`/`L-en` spans (nested spans handled); per-language attribute text authored as `Türkçe||English` and resolved in `build.mjs`; 12 solution images plus closing-banner images carry real `width`/`height`.
- **Tests performed:** `seo-check`: no other-language span class on 26 pages; no Turkish letters in any EN `alt`/`aria-label`; no unresolved `||`; every `<img>` has `width`, `height`, `alt`. Layout checked in Chromium at 1440 and 390 px against the baseline.
- **Before / after:** home HTML 54,003 B → 50,908 B.
- **Risk of the change:** Medium — template-level change on every page. The language switcher is plain links to the counterpart URL.
- **Status:** FIXED & VERIFIED

### SEO-07 / SEO-08 — x-default, gateway canonical, sitemap (Medium)
- **Change made:** `x-default` points at the English page of each cluster (home: `/en/`); gateway `/` and `/landing.html` stay `noindex,follow` with canonical `/en/` (was `/tr/`); sitemap gains `lastmod` (from `PAGE_LASTMOD` or the document `effectiveDate`, never the clock) and `xhtml:link` `tr`/`en`/`x-default` alternates; `release-check.mjs` accepts the xhtml namespace.
- **Tests performed:** `seo-check` against the route table; a unit test proves the sitemap is byte-identical across builds.
- **Before / after:** sitemap 1,609 B → 9,958 B.
- **Risk of the change:** Low.
- **Status:** FIXED & VERIFIED

### SEO-10 (favicon part) / SEO-12 (tags) / SEO-13 / SEO-14 — icons, social tags, manifest (Low)
- **Change made:** Unhashed root `favicon.ico` emitted by the build (`artifact-policy.mjs` allows exactly that file); 192 px PNG `icon` link and `apple-touch-icon`; `og:site_name`, `og:image:width/height`, `og:locale:alternate`; manifest: no Turkish-only description, `display: browser`, `start_url /en/`, colours aligned, icons `purpose: any`.
- **Tests performed:** `seo-check` asserts the links on 26 pages; `seo-structure.test.mjs` (ICO header, manifest, declared 1500x837 equals the real size of `hero.jpg`).
- **Risk of the change:** Low.
- **Status:** FIXED & VERIFIED for SEO-13 and SEO-14. SEO-10 (404 body) REQUIRES APPROVAL (Caddy `handle_errors`); SEO-12 branded share image NOT DONE (owner decision): backlog rows `SEO-10`, `SEO-12`.

### SEO-15 — image priority and performance gate (Medium)
- **Change made:** The real first-viewport LCP image on desktop is the first depth-card photo; it gets `fetchpriority="high"`, the two below-the-fold band photos became `lazy`; exactly one `fetchpriority=high` per page is enforced. `performance-budget.mjs` now measures the eagerly loaded images of both home pages and fails if it finds none (it used to pass on 0 bytes).
- **Before / after (corrected script, same method both sides):** HTML Brotli largest 8,417 → 7,847 B; CSS Brotli 19,716 → 19,830 B; JS Brotli 3,422 → 3,422 B; eager hero image 115,932 (`hero.jpg`) → 108,676 B (`denizcilik.jpg`); first viewport raw 461,314 → 343,576 B; whole home page including lazy images 576,663 → 574,857 B. Local lab only; not a field Core Web Vitals measurement.
- **Risk of the change:** Low — if later review sees pop-in on slow connections, revert only the two `loading` attributes.
- **Status:** FIXED & VERIFIED for markup and the gate. AVIF/WebP and `srcset` NOT DONE (owner asset decision): backlog row `SEO-15`.

### SEO-21 — Turkish anchor slugs on English pages (Low)
- **Change made:** `SECTOR_ANCHORS_EN` rewrites `#denizcilik` etc. to `#maritime` on English pages only, including nav dropdown and drawer.
- **Tests performed:** `seo-check` still resolves every `#fragment` on every page.
- **Risk of the change:** Low — old English deep links with Turkish fragments no longer scroll to a section.
- **Status:** FIXED & VERIFIED

### A11Y-14 — CTA and label contrast on the landing site (Medium)
- **Change made:** `.btn-accent` text `--ink #1C1914` on `--accent-2 #D98A2B`; new `--accent-text #8F5509` for accent as text; `--ink-45` labels alpha .64; dark-band label alpha .62; calendar illustration marked days; sector numbers.
- **Before / after (computed):** primary CTA 3.99:1 → 6.36:1; `--ink-45` labels 2.86 / 2.82 / 2.77 → 5.14 / 4.98 / 4.82; accent as text 3.96 / 3.66 / 3.37 → 5.70 / 5.27 / 4.87; dark-band label 4.29 → 6.98; `.secnav a b` 1.71 → 4.82 or better. axe-core (WCAG 2 A/AA, 16 routes x 1440 and 390 px, reduced motion): color-contrast nodes 517 (1440) and 425 (390) → 0, except decorative `aria-hidden` ghost numerals (excluded in the e2e scan, commented).
- **Tests performed:** new axe scan and CTA contrast test in `tests/landing/accessibility.spec.ts`; `public-site.spec.ts` JSON-LD allowance and one-block assertion. Lead run: 146 passed, 4 skipped (see `09_TEST_RESULTS.md`).
- **Risk of the change:** Medium — visible brand colour change (see the contract section).
- **Status:** FIXED & VERIFIED

---

## Changes made by the lead outside the fixer batches

| Change | Where | What and why | Status |
|---|---|---|---|
| INT-03 raw body | `backend/src/index.ts` (in `9ce0ba3f`), `backend/src/routes/integrations.ts` (in `ab4e1779`) | Route-specific `express.json` with `verify` stores the exact bytes in `req.rawBody` for the two webhook paths; HMAC is computed over those bytes. The fixer had reported the change as blocked on `index.ts`. | IMPLEMENTED — AWAITING VERIFICATION (handler-level test only; not exercised over HTTP) |
| TEN-NEW-01 | `backend/src/routes/qrCodes.ts` | `AND` instead of spread; the two pinning `it.fails` tests turned red and now run as normal passing tests. | FIXED & VERIFIED |
| `documentUrl` validator relaxation | `backend/src/middleware/validators.ts` | The first version accepted only http(s) and rejected the scheme-less `uploads/<file name>` that `CertificateCreate.tsx` submits, which would have broken certificate creation. The validator now also accepts `^uploads/[^:\\\u0000-\u001f]+$` (no colon, no backslash, no control characters). `documentUrl.validation.test.ts` was updated to match (`uploads/Safety Equipment Certificate 2026.pdf` accepted; `uploads/javascript:alert(1)` rejected). | FIXED & VERIFIED (whether the file behind the reference is stored: FUN-NEW-01) |
| Pinned test update | `backend/src/routes/emailDeliveryWebhook.test.ts:257` | The source-pin looked for `express.json({ limit: '10mb' })`; updated to `express.json({ limit: JSON_BODY_LIMIT })` after APP-05. The suite was red without it. | FIXED & VERIFIED |
| Mobile attachment GCM tag | `backend/src/services/mobileAttachmentService.ts` (`decryptUploadId`) | `authTagLength: 16` on the decipher, the same pin as APP-06. Existing 133 tests pass; no dedicated truncated-tag test. | IMPLEMENTED — AWAITING VERIFICATION |
| CI steps | `.github/workflows/ci.yml` (`6d3c15ea`) | PRs of every base get CI; new step runs the four opt-in Postgres suites. | IMPLEMENTED — AWAITING VERIFICATION |

---

## Behaviour and contract changes a deployer or integrator must know

| # | Change | Who is affected | What to expect |
|---|---|---|---|
| 1 | **Shared-host lockout** (AUTHN-01) | Every user of the shared login host | Failed logins are recorded under a `shared:<email>` namespace (`companyId` NULL). After 5 failures per (email, source network) in 15 min, 10 in 1 h or 20 in 24 h, or 30 per hour / 100 per 24 h across networks, the identity is locked on the shared host. A locked identity gets the same `401 INVALID_CREDENTIALS` as a wrong password (no retry hint). The lock does not apply to tenant-host or mobile login. |
| 2 | **API key storage format** (AUTHN-03) | API-key users, Zapier and external-API integrations | New and rotated keys are stored as 64-character lowercase hex `sha256`. Existing rows (hash starting with `$2`) keep verifying through bcrypt until rotated (`POST /api/api-keys/:id/rotate`). Raw key format unchanged. Keys created after deploy fail under the old code after a rollback. Lead's count on the production copy: 0 rows in `api_keys` (re-check before deploy). |
| 3 | **JSON body limit 600 kB and 413** (APP-05) | API clients sending large JSON | Bodies over 600 kB get `413 PAYLOAD_TOO_LARGE` (`{ success: false, error: { code, message } }`); the 500,000-character structural cap uses the same body. Previously 10 MB was parsed and an overflow surfaced as 500. Mobile (`/api/v1/mobile`) and webhook parsers are unchanged. |
| 4 | **Webhook signature over raw bytes** (INT-03) | Senders of `POST /integrations/webhook/receive` | The HMAC-SHA256 in `x-neryth-signature` must be computed over the exact request bytes sent. Senders that signed `JSON.stringify(parsedBody)` verify only if their serialization was compact. |
| 5 | **Webhook idempotency response** (INT-04) | Same senders | A second delivery with the same `externalWOId` (new signature or timestamp) returns `201` with the existing `workOrderId` and `workOrderNumber`, not a second order. A byte-identical delivery inside the replay window still returns `409 Duplicate webhook delivery`. `409` is also returned when the mapped work order no longer exists. If processing fails after the replay key was consumed, the key is released so the retry is processed. Invalid `data.priority` returns `400`. Without `externalWOId` the id falls back to `EXT-<signature>`. |
| 6 | **CSRF exemption** (INT-02) | Webhook senders | `POST /api/integrations/webhook/receive` and `POST /api/v1/integrations/webhook/receive` need no CSRF cookie; authentication is the HMAC. Every other path is unchanged. |
| 7 | **Socket.IO origin enforcement; query-string token removed** (APP-04) | Web and mobile clients | The browser `Origin` must pass the HTTP CORS allow-list on every transport; requests without `Origin` (mobile app) are allowed. `handshake.query.token` is no longer read; web uses `auth: { token }`, mobile `auth: { accessToken }`. |
| 8 | **Approved maintenance records** (DB-03) | Tenant ADMINs | An APPROVED maintenance record can be deleted only by SUPER_ADMIN (403 `Cannot delete approved record` for others). |
| 9 | **Account-state error codes** (AUTHN-08) | Login clients | `COMPANY_INACTIVE`, `ACCOUNT_REJECTED`, `ACCOUNT_PENDING` are returned only after a correct password; a wrong password always gets `INVALID_CREDENTIALS`. |
| 10 | **Seed refuses production** (AUTHN-06) | Operators | `prisma/seed.ts` exits with an error when `NODE_ENV=production`. `scripts/check-ops-security.cjs` fails if the guard disappears. |
| 11 | **Report exporter default locale** (FUN-I18N-04) | Tenants that export PDF reports | Default locale `en-US`; amounts without a currency are plain 2-decimal numbers (no `₺`/`TRY`). The header date built in `routes/reports.ts:548` still uses `tr-TR`. |
| 12 | **Kanban request pattern** (FUN-07) | Work-order board users, backend load | Board view issues five list requests (one per status column) with `limit=100` instead of one request of 20 rows; columns show the true total and "Showing N of M" above 100. |
| 13 | **Landing pages single-language, new titles and H1s** (SEO-01, SEO-05, SEO-06) | Visitors, search engines | Each page ships only its own language; the seven commercial pages in each language changed title, description and H1 (legal pages unchanged); anchors on English pages are English; `x-default` points at the English page; gateway `/` canonical is `/en/`; primary CTA now links to the register page. Search engines will re-index; no URL changed. |
| 14 | **Amber colour change** (A11Y-14) | Landing visitors, brand | Primary CTA text is dark ink on amber `#D98A2B` (was light text on `#B26B12`); amber used as text is now `#8F5509`. The brand spec colour `#B26B12` remains for fills and borders. Owner decision on the token is open. |
| 15 | **Other** | | `documentUrl` accepts `http(s)://` URLs, empty, or `uploads/<name>`; QR images are `Cache-Control: private, no-store`; RBAC-03: assignees lose access to a work order when they lose the facility; `facilityTypeId` must belong to the tenant; client-supplied work-order ids must be UUIDs and collisions return `409 WORK_ORDER_ID_CONFLICT`; light-theme success buttons are `#047857`; the PWA manifest no longer locks portrait. |

---

## What was deliberately not changed

**Protected infrastructure files (changes need owner approval):** `docker-compose.yml`, `docker-compose.prod.yml`, `Dockerfile.*`, `Caddyfile*`, `scripts/deploy.sh`, `scripts/install-production-schedules.sh`, `scripts/restore.sh`. This leaves open: SEO-03 (HTML compression), SEO-04 (cache policy), SEO-10 (404 page), SEO-11 (301s), INF-01 to INF-05, INF-07, DB-02 (grant block in `deploy.sh`), DB-16 (Postgres tuning), DEP-01 (base image bump), LIVE-11, LIVE-15, LIVE-16, ARCH-12. Also untouched by rule: `backend/src/middleware/tenantResolver.ts`, `vitest.config.*` and test helpers (the `workOrderAudit` entry in `mockPrisma.ts` was worked around locally in one test), `god-dashboard/`, `package.json` and lockfiles (no dependency changed), `landing_page_v7_animation_final_30_07/` and the retired `scripts/landing/content/{en,tr}.mjs` modules (SEO-22).

**Product-decision items (left for the owner, not patched silently):** FUN-01 (SLA never attached to work orders), FUN-04 (no certificate or survey expiry evaluation or reminders), FUN-05 (operational e-mails and notification preferences not wired), FUN-09 (running-hour maintenance notifies but never creates a work order), INT-01 (outbound webhooks never fire), AUTHN-05 (no MFA for tenant users), AUTHN-07 (API-key lifecycle), TEN-06 (no PostgreSQL RLS), TEN-02 (composite tenant foreign keys), RBAC-05 (impersonation without tenant consent or visibility), the god-dashboard (adopt or delete), and the billing provider (none wired). RBAC-01 is RECOMMENDATION ONLY: tenant ADMIN may set a facility's sector, which contradicts CLAUDE.md rule 6, but restricting it breaks onboarding; the recommendation is to correct the rule text and keep the behaviour.

**Other deliberate non-changes:** a CANCELLED planned work order is not regenerated for the same cycle (a soft-deleted one is; one line to reverse, owner choice); no unique index on planned work orders (follow-up SQL in the scheduler doc comment, needs a product decision because it also forbids a user creating a second PLANNED order for the same part and date); no 60 s negative CORS cache (APP-10); no response-time floor on the shared-host login (AUTHN-02); no brand redesign — the three design directions (A Chart Room, B Bridge, C Night Watch) are mock-ups on a private canvas only, and only accessibility and defect fixes entered the branch; existing stored `documentUrl` values were not migrated; the boot-time 30 s scheduler run in `index.ts` was not removed; `ApiKey.keyHash` schema comment still says bcrypt; no real restore, deploy, firewall, DNS or Cloudflare action was taken.

---

## Post-review addendum

Two follow-up commits were made after the independent reviews: `9cc84479` (backend: scheduler dedupe rule, exporter defaults, re-authentication lockout namespace, failed-login time floor, `documentUrl` rule, facility-less work orders, raw-body mount test, removal of 47 new explicit `any`) and `13afea91` (frontend: Kanban error/empty handling, delete control on approved records, cancel copy, utility-class conflicts, types). Per-finding detail, the behaviour changes they add, and the final verification run are in [12_POST_REVIEW_ADDENDUM.md](12_POST_REVIEW_ADDENDUM.md).
