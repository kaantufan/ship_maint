# Residual password-reset accessibility and lifecycle report

## Scope completed

- Added independent visibility controls for the new-password and confirmation-password fields.
- Each control has a localized state-specific accessible name, `aria-pressed`, `aria-controls`, and a visible keyboard-focus ring.
- Added four real translations to every locale: show/hide new password and show/hide confirmation password.
- Added a focused UI test for distinct names in both states, keyboard tab/Enter operation, and retained submission coverage.
- Added an opt-in, real PostgreSQL reset lifecycle acceptance test that exercises the actual auth routes, Prisma transactions, bcrypt hashing, refresh-token semantics, and cleanup.

## TDD evidence

The new visibility-control test first failed because the existing icon button had no accessible name and the confirmation field had no visibility control. After the implementation it passes.

## Verification

- `frontend: vitest run src/pages/ResetPassword.test.tsx` — PASS, 4/4.
- `backend: vitest run src/routes/auth.test.ts src/services/securityEventOutboxService.integration.test.ts` — PASS, 90 active / 2 opt-in PostgreSQL skipped.
- `frontend: npm run lint` — PASS.
- `frontend: npm run build` (`tsc && vite build`) — PASS.
- `backend: npx tsc --noEmit` — PASS.
- `backend: npm run lint` — PASS.
- `backend: npm test -- --reporter=dot` — PASS, 4,036 active / 97 environment-gated skipped.
- `frontend: npm test -- --reporter=dot` — PASS; no failing suite was emitted. React Router future-flag warnings were non-failing.
- `node scripts/check-i18n-parity.js --strict` — PASS, 2,825 keys in every one of 11 locales.
- `npm run check:i18n-leak` — PASS.
- `git diff --check` — PASS.

## Isolated runtime boundary

`NERYTH_SECURITY_OUTBOX_TEST_DATABASE_URL` was not configured, so the existing disposable-PostgreSQL outbox contract remains intentionally skipped rather than being pointed at a shared or production database. The password-reset lifecycle acceptance test is different: it mutates only a controller-created, migrated, disposable PostgreSQL database after strict URL/environment attestation and an in-database ownership comment check. No production database, email provider, or external runtime action was run.

## Self-review

- Visibility is field-local: revealing one password does not reveal the other.
- Existing URL token scrubbing, password-policy validation, structured terminal-token errors, and submission behavior are unchanged and remain covered by the focused tests.
- No tenant middleware, production configuration, migration, or test configuration was modified.

## Review-fix verification (2026-07-29)

### Files changed for the review fix

- `backend/src/routes/authPasswordReset.integration.test.ts` — new opt-in real Prisma/bcrypt/auth-route lifecycle harness.
- `backend/src/routes/auth.test.ts` — removed the mock-only lifecycle test with its circular mocked password assertion.
- `frontend/src/i18n/locales/tr.json` — changed all four accessibility labels to the reset-screen terminology, `parola`.

### Disposable PostgreSQL ownership guard

The original literal-loopback guard below was superseded on 2026-07-30 by the fail-closed attestation described in the next section. It remains here only as historical evidence for the earlier review run.

Owned runtime command and migration result:

```text
docker run --name neryth-password-reset-20260729210631-75695 \
  --label neryth.disposable=password-reset \
  -p 127.0.0.1:57594:5432 \
  -v neryth-password-reset-20260729210631-75695:/var/lib/postgresql/data \
  pgvector/pgvector:pg16

DATABASE_URL=[named-loopback-disposable-url] DIRECT_URL=[same-url] \
  npx prisma migrate deploy

Datasource: PostgreSQL database neryth_reset_test, schema public at 127.0.0.1:57594
43 migrations found; all migrations successfully applied.
```

Focused disposable run:

```text
NODE_ENV=test TURNSTILE_ALLOW_NON_PRODUCTION_BYPASS=true \
DATABASE_URL=[named-loopback-disposable-url] \
DIRECT_URL=[same-url] \
JWT_SECRET=[ephemeral-test-secret] \
NERYTH_PASSWORD_RESET_TEST_DATABASE_URL=[same-url] \
vitest run src/routes/authPasswordReset.integration.test.ts

Test Files  1 passed (1)
Tests  1 passed (1)
```

The real route sequence proved: `/login` issued the pre-reset refresh token; `/forgot-password` persisted its reset digest and durable `SECURITY_PASSWORD_RESET` intent; `/reset-password` consumed that exact intent once; the persisted hash accepted only the new password through real `bcrypt.compare`; the stored prior refresh token was revoked and `/refresh` returned 401; old-password login returned 401; new-password login returned 200; and replay returned `400 RESET_TOKEN_INVALID_OR_EXPIRED`. The test cleanup hook deleted exact login-attempt, outbox, session, refresh-token, user, and company rows and asserted zero remaining rows for the owned company.

Runtime cleanup receipt:

```text
cleanup=PASS container=absent volume=absent loopback_port=57594=closed
```

Post-fix gates:

- `backend: npx tsc --noEmit` — PASS.
- `backend: npm run lint` — PASS.
- `backend: vitest run src/routes/auth.test.ts src/routes/authPasswordReset.integration.test.ts` — 89 passed, 1 safely skipped without named disposable URL.
- `frontend: vitest run src/pages/ResetPassword.test.tsx` — 4/4 PASS.
- `frontend: npm run lint && npm run build` — PASS.
- `node scripts/check-i18n-parity.js --strict` — PASS, 2,825 keys × 11 locales.
- `npm run check:i18n-leak` — PASS.
- `git diff --check` — PASS.

## Final fail-closed attestation evidence (2026-07-30)

The lifecycle suite now opens only when all three connection variables (`DATABASE_URL`, `DIRECT_URL`, and `NERYTH_PASSWORD_RESET_TEST_DATABASE_URL`) are byte-for-byte identical and the URL has exactly these properties: `postgresql://`, hostname `127.0.0.1`, an explicit port other than `5432` or `5433`, database path `/neryth_reset_test`, username `neryth_reset_test`, and exactly `schema=public` as its query. The test also requires the exact acknowledgement `NERYTH_PASSWORD_RESET_TEST_ACK=NERYTH_DISPOSABLE_PASSWORD_RESET` plus a 64-character lowercase-hex `NERYTH_PASSWORD_RESET_TEST_SENTINEL`.

Before any fixture write, the test performs a Prisma parameterized/raw SQL identity read of `current_database()`, `current_user`, `server_version`, and the current database comment. It rejects the database unless the name and user are exact and the comment is exactly `NERYTH_DISPOSABLE_PASSWORD_RESET:<sentinel>`. The test never creates, repairs, or removes that comment.

The deterministic no-environment guard contract covers localhost, `::1`, ports 5432 and 5433, wrong database, wrong username, unsafe query parameters, missing/wrong acknowledgement, missing/malformed sentinel, `DATABASE_URL`/`DIRECT_URL` mismatches, and absent/wrong/incomplete database-comment identity. Every case fails before a connection or fixture mutation.

The controller created a fresh uniquely named `pgvector/pgvector:pg16` container and volume on an ephemeral `127.0.0.1` port, applied all 43 migrations, then created the comment after migration with a newly generated sentinel (not recorded). It passed the acknowledgement and sentinel only to the focused test process. The comment was removed by the controller after the test, then the exact labelled container and volume were removed and the bound port was checked closed.

```text
vitest run src/routes/authPasswordReset.integration.test.ts \
  -t 'password reset lifecycle against an owned disposable PostgreSQL database'

Test Files  1 passed (1)
Tests  1 passed | 21 skipped (22)
attested disposable database cleanup: container absent, volume absent, port closed
```

Fixture cleanup becomes eligible immediately after database attestation and before the first fixture insert, so it also removes owned rows if setup stops after company creation but before user creation. It asserts zero owned `loginAttempt`, `notificationOutbox`, `deviceSession`, `refreshToken`, `user`, and `company` rows. A no-environment focused run passed 20 negative-rejection cases plus 1 positive guard-acceptance case, then safely skipped the lifecycle fixture test.
