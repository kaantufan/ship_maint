# Neryth Admin Control Plane v1 Release Evidence

Date: 2026-07-15
Branch: `codex/admin-control-plane-v1`
Current commit: `7b98c2d` (`docs(admin-auth): document production security configuration`)

## Scope

This release adds the platform-admin control plane for human-readable activity,
tenant/user usage visibility, threshold alerts, AI usage/quota controls, admin
security, and tenant-to-platform support messaging.

The isolated `god-dashboard/` application and protected infrastructure files were
not modified by the admin feature work.

## Repository evidence

- Backend: 141 test files passed, 1 skipped; 3,019 tests passed, 37 skipped.
- Frontend: 107 test files passed; 2,177 tests passed.
- Root lint: passed.
- Root build: passed (backend TypeScript build and Vite/PWA build).
- API contract: passed — 308 client calls matched 382 backend routes.
- Strict i18n parity: passed — 2,640 keys across all 11 locales.
- i18n leak check: passed.
- Raw SQL tenant scope: passed — 13 callsites checked, 7 documented exemptions.
- Upsert tenant scope: passed — 6 callsites checked.
- Operational security contract: passed.
- Backend/frontend high-severity npm audit: 0 vulnerabilities.
- Live defensive security verification against the current production rollback:
  59 passed, 0 failed.

## E2E evidence boundary

`npm run test:e2e` collected 24 tests after installing the already-declared
`@axe-core/playwright` dependency. The run produced 15 failures because the local
frontend was not running at `http://localhost:5173` and E2E credentials were not
configured; 9 opt-in CP4 fixture flows were skipped. These are environment and
fixture blockers, not passing browser-flow evidence for the new admin pages.

## Production rollout evidence

An exact-SHA deploy was attempted with commit
`d9be0274979ac24ce7e904cfa76f7e9cc5a5107b`.

- Pre-deploy DB and uploads backups completed at `20260715_171236`.
- Encrypted off-site backup upload completed.
- The seven additive admin migrations applied successfully.
- New images built successfully.
- Health check failed because production configuration lacks the dedicated
  `ADMIN_JWT_SECRET`; the deployment script automatically restored the previous
  image set.
- Rollback health recovered: backend, worker, API health, frontend, DB, and Redis
  all passed.

The database migrations are not automatically rolled back by the deploy script;
they are additive and compatible with the previous application image.

## Required production configuration before retry

The server `.env` currently reports these values as missing or empty:

- `ADMIN_JWT_SECRET` — dedicated random secret, 32+ characters.
- `ADMIN_SESSION_HMAC_SECRET` — different dedicated random secret, 32+ characters.
- `ADMIN_WEBAUTHN_RP_ID` — expected `admin.neryth.com`.
- `ADMIN_WEBAUTHN_ORIGIN` — expected `https://admin.neryth.com`.
- `TURNSTILE_SECRET_KEY` — real Cloudflare Turnstile secret; cannot be generated locally.
- `TURNSTILE_EXPECTED_HOSTNAME` — expected `admin.neryth.com`.
- `TURNSTILE_EXPECTED_ACTION` — expected `admin-login`.

No production secret is stored in this document, the repository, or command
output. The deploy must not fall back to `JWT_SECRET` or disable Turnstile in
production.

## Remaining release gate

After the operations owner provisions the required values, rerun the deploy with
the exact pushed SHA, then verify migrations, health, `/admin/security`, admin
passkey login/step-up, revoked-session rejection, activity/usage/AI/support
routes, and browser console output in one authenticated session.
