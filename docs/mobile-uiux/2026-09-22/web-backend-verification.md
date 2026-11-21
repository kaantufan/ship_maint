# Web/backend local verification — 2026-09-22

> Historical run below is preserved. Follow-up: the API-key test fixture clock was frozen/restored in `b124f40412aff8b4b023b4739cd76be0f2babd77`, without API changes. Node22 full rerun (`backend-node22-clock-fixed.log`) passed341 files/6,117 tests with23 files/139 integration tests skipped, exit0 and no worker error. Backend project lint/typecheck/build then passed. The original failure is not relabelled; latest release remains NO-GO because native DB hash and other gates are open.

## Result

**PARTIAL — no broad release-green claim.** Local presentation-adjacent quality gates were exercised without starting DB/external services. Lint, builds, frontend tests, and repository static checks passed; the backend full test suite has one failing test plus one Vitest worker error. The full suite is not baseline-proven because this worktree is dirty.

## Candidate identity and scope

- Dirty worktree base/HEAD SHA: `ef0b2b5a4fbbf19f3a3ded49337e2e0b1b49de29` (the supplied native baseline SHA).
- Worktree was dirty before these gates: mobile presentation files and existing `docs/mobile-uiux/` artifacts were already modified/untracked. The source candidate was understood as native presentation-only; this verification made no source/config/test edits. Backend/frontend source files were not changed.
- Environment: Node `v24.6.0`, npm `11.5.1`.
- Read `AGENTS.md`, `backend/package.json`, `frontend/package.json`, both Vitest configs, and their setup files before execution. Backend Vitest uses `src/**/*.test.ts` / `src/**/*.spec.ts`, Node, and `src/__tests__/setup.ts`; frontend Vitest uses `src/**/*.test.{ts,tsx}`, happy-dom, and `src/test/setup.ts`.
- Per handoff, no `.env` was carried into the candidate; no `.env` contents were inspected. Gate subprocesses used a clean environment (`env -i PATH=... HOME=...`), and service/database integration opt-ins were not enabled.

## Dependency setup

Installed the existing lockfile dependencies locally using `npm ci --ignore-scripts` in root, `backend/`, `frontend/`, and `shared/`; all exited 0. Install logs: `web-install-root.log`, `web-install-backend.log`, `web-install-frontend.log`, `web-install-shared.log`. npm install audit summaries reported 12 backend vulnerabilities (6 moderate, 6 high), 10 frontend (1 low, 4 moderate, 5 high), and 2 moderate shared; no audit remediation was run.

The first backend test/typecheck/build attempts showed the Prisma client had not been generated because install scripts were intentionally disabled. Per scope allowance, ran source-only `npm --prefix backend run db:generate`; Prisma Client v5.22.0 generated successfully from `backend/prisma/schema.prisma` (`web-prisma-generate.log`). This did not connect to a database. Initial failed test/build logs are retained as `web-backend-test.log` and `web-backend-build.log`; final rerun results are below.

## Gate outcomes

| Gate | Command | Outcome |
|---|---|---|
| Backend lint | `npm --prefix backend run lint` | PASS, exit 0 |
| Backend typecheck (requested spelling from repo root) | `npm --prefix backend exec -- tsc --noEmit` | Not a valid project-context invocation here: TypeScript printed help (exit 1; no tsconfig selected). |
| Backend typecheck (from `backend/`) | `npm exec -- tsc --noEmit` | PASS, exit 0 |
| Backend tests | `npm --prefix backend test` | FAIL: 340 files passed, 1 failed, 23 skipped; 6,116 tests passed, 1 failed, 139 skipped; 1 Vitest worker error. Duration 76s. |
| Backend build | `npm --prefix backend run build` | PASS, exit 0 after Prisma generation. |
| Frontend lint | `npm --prefix frontend run lint` | PASS, exit 0 |
| Frontend tests | `npm --prefix frontend test` | PASS: 159 files passed; 2,785 tests passed, 1 skipped. |
| Frontend build | `npm --prefix frontend run build` | PASS, exit 0; includes 3/3 font-precache contract tests. |
| i18n leak | `npm run check:i18n-leak` | PASS: no sector leaks found. |
| Strict locale parity | `node scripts/check-i18n-parity.js --strict` | PASS: all 10 compared non-English locales have 3,068 keys; missing=0, extra=0, empty=0. |
| Raw SQL scope | `npm run check:raw-sql` | PASS, exit 0. |
| Upsert scope | `npm run check:upsert` | PASS, exit 0. |

## Backend failure / limitations

- The one assertion failure is `backend/src/routes/apiKeys.test.ts:95`: test “creates a one-time-reveal key with a versioned least-privilege facility scope” expected HTTP 201 but got 400 (`web-backend-test-final.log`, lines 768–785). This is a confirmed failure in the dirty candidate run, **not proven to be introduced by this presentation-only candidate**; backend changes were not part of the scoped edits.
- Vitest also reported one unhandled worker error: `Timeout calling "onTaskUpdate"` (`web-backend-test-final.log`, lines 787–804).
- 23 backend test files / 139 tests were skipped. Database/Postgres integration suites and production-smoke checks require explicit opt-in/configuration and were not enabled; no database, Docker, external API, or production/shared service was contacted. These integration behaviors remain unverified.
- E2E was not run: safe authority/setup for it was not established, so it remains blocked/skipped by scope.
- The initial `npm --prefix backend exec -- tsc --noEmit` command ran at the repository root and printed TypeScript CLI help; the project-context equivalent from `backend/` passed. Both exact logs are retained.

## Logs

All command output logs are alongside this report under `docs/mobile-uiux/2026-09-22/`:

- Install: `web-install-root.log`, `web-install-backend.log`, `web-install-frontend.log`, `web-install-shared.log`
- Prisma codegen: `web-prisma-generate.log`
- Backend: `web-backend-lint.log`, `web-backend-typecheck.log`, `web-backend-test.log` (initial), `web-backend-build.log` (initial), `web-backend-typecheck-final.log` (requested root invocation), `web-backend-test-final.log`, `web-backend-build-final.log`, `web-backend-typecheck-project-context.log`
- Frontend: `web-frontend-lint.log`, `web-frontend-test.log`, `web-frontend-build.log`
- Repository gates: `web-i18n-leak.log`, `web-i18n-parity.log`, `web-raw-sql.log`, `web-upsert.log`

Each log records its exact command and `EXIT_CODE`. No migration, schema sync, seed, deploy, cleanup, e2e, or commit was performed.

## Handoff

Treat the backend suite as **not green** until the API-key test failure and Vitest worker error are investigated against a clean baseline. Run DB-backed integration gates only with explicit disposable-local DB authority and safety setup; do not infer them from these local gates.
