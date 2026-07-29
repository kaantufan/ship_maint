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

`NERYTH_SECURITY_OUTBOX_TEST_DATABASE_URL` was not configured, so the existing disposable-PostgreSQL outbox contract remains intentionally skipped rather than being pointed at a shared or production database. The focused auth suite and new deterministic stateful lifecycle test exercised the route-level reset behavior with no real email, user, token, or database mutation. No production, email-provider, or external runtime action was run.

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

The integration suite runs only when `NERYTH_PASSWORD_RESET_TEST_DATABASE_URL` is an explicit `postgresql://` literal-loopback URL on a non-default port and `DATABASE_URL` is byte-for-byte identical. Otherwise Vitest skips the suite before opening a connection. It never falls back to `DATABASE_URL` alone.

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
