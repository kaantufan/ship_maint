# 09 — Test results

> **Superseded for "after" numbers.** This document was written at commit `8bd9ec41`, before the post-review follow-up commits. The final verification run on `13afea91` — including the steps marked "pending — lead to fill" below (backend build, document-scan authority, malware-ops, the opt-in PostgreSQL suites, the lease suite with a correctly named database, `check-no-new-explicit-any`) — is in [12_POST_REVIEW_ADDENDUM.md](12_POST_REVIEW_ADDENDUM.md) §3. Baseline numbers and the reproduction commands here remain valid.

| | |
|---|---|
| Audit date | 2026-11-14 |
| Tree measured | Baseline: `53d6ee9f` (clean worktree for the database-backed backend run; the audit checkout before any edit for everything else). After: `audit/full-system-audit-20261114` @ `8bd9ec41`. |
| Sources | `_raw/baseline.md` (first sandboxed pass), `_raw/lead-decisions.md` (lead-run numbers, they win), lead post-fix logs in the audit scratch area (`after-rest/<step>.log`, `after-db/*.log`, `baseline-db/test.log`), fixer reports for numbers marked "fixer-reported". |
| Rule | A step that was skipped or not re-run is never shown as passing. Where a number comes only from `lead-decisions.md` or a fixer report and no log of the run was supplied, the cell says so. |

## 1. Environment

| Item | Value |
|---|---|
| Machine | Local macOS 26.6.2 (Darwin 25.6.0) arm64; bash 3.2.57 (CI is ubuntu-24.04, bash 5). |
| Node | Local v24.6.0 / npm 11.5.1. CI uses Node 22.13.0 (`NODE_VERSION` in `ci.yml`; `engines >=22.13.0`; Node 24 satisfies the range, no engine warnings). **Nothing in this audit was run on Node 22.** |
| Database | Isolated local PostgreSQL container, image family `pgvector/pgvector:0.8.1-pg16`, loopback only (the migration log shows `127.0.0.1:55432`). Disposable databases per fixer and per run; no production database was touched. The production copy used for migration rehearsal was a read-only `pg_dump` restored into a local container. |
| Redis, ClamAV | Not available. Suites that need them are mocked or skipped. |
| Sandbox | The first pass (`baseline.md`) ran under macOS Seatbelt: loopback `listen()` denied (`listen EPERM`), writes to `/tmp/*` and `~/.cache` denied, no Postgres. That is why `baseline.md` records 158 failing backend tests. The lead then re-ran the backend suite with the sandbox disabled against the isolated Postgres, on a clean worktree of `53d6ee9f` (baseline) and on the audit branch (after). Those lead-run numbers replace the `baseline.md` backend numbers. Prisma generate in the sandbox needed `HOME=$TMPDIR/fakehome` (sandbox artefact only). |
| Playwright | `@playwright/test@1.60.0`, chromium present. The landing e2e needs a local server on 127.0.0.1:4176: impossible in the first pass, run by the lead with the sandbox disabled. |
| CI | The workflow was **not** run on this branch (`ci.yml` was changed in `6d3c15ea`; it runs on the audit PR). |
| Logs | The supplied step logs record command output but not exit codes. A result is read from the summary lines (counts, "GO", "PASS"). Empty `tsc` logs are read as zero errors, as the lead's summary states. |

## 2. Legend

| Result | Meaning |
|---|---|
| **PASS** | The command ran to completion in the environment above and its summary shows no failure. |
| **FAIL** | The command ran and at least one test or check failed. Every FAIL is classified in section 4 as **environmental** (caused by the sandbox or the disposable-database rules, not the product) or **real**, with evidence. |
| **COULD NOT RUN** | The command could not be executed in that environment (missing service, no script, sandbox denial). |
| **NOT RE-RUN** | The step ran in the baseline pass but no after-fix run exists. It says nothing about the fixed tree. Cells marked "pending — lead to fill" may still be filled by the lead. At the time of writing the lead's `after-rest` logs were complete for every step they cover; the NOT RE-RUN rows below have no log at all. |
| n/a | The step did not exist in that pass. |

## 3. Results

Backend vitest counts use the lead's runs (clean worktree vs audit branch, same machine, sandbox disabled, isolated Postgres, opt-in suites not enabled). The `baseline.md` figures are shown in the note column for reference.

| Check | Command | Baseline result | After result | Notes |
|---|---|---|---|---|
| shared build | `cd shared && npm run build` | PASS | PASS | `tsc -p tsconfig.json`, no output. |
| shared tests | `cd shared && npm test` | PASS: 6 files, 70 of 70 | PASS: 6 files, 70 of 70 | No change. |
| backend prisma generate | `HOME=$TMPDIR/fakehome npx prisma generate` | PASS (Prisma 5.22.0) | NOT RE-RUN | Schema changed only by three `@@index` lines (no client type change). `tsc` ran against the existing generated client. |
| backend migrations | `npx prisma migrate deploy` (empty database) | PASS (75 migrations, `baseline-db/migrate.log`) | PASS: 76 migrations, including `20261114120000_work_order_child_indexes` (`after-db/migrate.log`) | Also applied on a copy of the production database (see "Migration rehearsal" below). |
| backend typecheck | `NODE_OPTIONS=--max-old-space-size=4096 npx tsc --noEmit` | PASS: 0 errors | PASS: 0 errors (`after-db/tsc.log` empty) | |
| backend lint | `npm run lint` | PASS: 0 errors, 2 warnings | PASS: 0 errors, 2 warnings | Same two warnings (`timeEntryService.ts:17`, unused `_rate`, `_cost`); pre-existing. |
| backend pretest dependency security | `npm run test:security:dependencies` | FAIL (environmental): 22 of 23 | NOT RE-RUN | Failure was `listen EPERM` in the sandbox. Because `pretest` fails there, `npm test` never reaches vitest in a sandbox; vitest was invoked directly. No after log. |
| backend unit tests, sandboxed first pass | `npx vitest run` (sandbox on, no Postgres) | FAIL (environmental): 396 files (25 failed), 6585 passed, 158 failed, 172 skipped | n/a | `baseline.md`; superseded by the next row. |
| backend unit tests (lead run) | `npx vitest run` (sandbox off, isolated Postgres, opt-in env unset) | FAIL (environmental): 396 files (3 failed, 371 passed, 22 skipped); 6767 passed, 7 failed, 142 skipped | FAIL at file level only (environmental): 405 files (1 failed, 380 passed, 24 skipped); **6980 passed, 0 failed tests**, 160 skipped | Baseline: 7 failed tests, 6 in `ai/evaluation/releaseTrust.coverage` and `ragEvaluator` plus 1 file-level failure of the reconciliation lease suite. After: the same two AI files pass (`ragEvaluator` 72 tests, `releaseTrust.coverage` 6 tests); the lease suite still fails at file level for the same reason. See section 4. +9 files, +213 passed, +18 skipped against the baseline run. |
| backend reconciliation lease with a correctly named database | `NERYTH_DOCUMENT_MALWARE_RECONCILIATION_TEST_DATABASE_URL=<…/neryth_mobile_attachment_trigger_<suffix>>` | n/a | PASS (with the mobile attachment suites: 135 of 135), per `lead-decisions.md` | No log of this run was supplied. |
| backend opt-in Postgres suites (four suites) | see section 6 | n/a (the suites did not exist) | PASS: **187 passed + 1 expected-fail** (documented `findUnique`-inside-transaction visibility defect), per `lead-decisions.md` | No log of this run was supplied; the logged full run (`after-db/test.log`) had the opt-in env unset, where these files report 1, 1, 3 skipped and 15 skipped tests. Composition (fixer-reported): scheduler 15, webhook 3, tenant negative HTTP plus tenant Prisma operations 170 tests (167 passed + 3 expected-fail before TEN-NEW-01 was fixed). `lead-decisions.md` also records "176 passed" for the tenant suites after that fix; this does not reconcile arithmetically with 187 in total and is not resolved in the inputs. |
| backend build | `npm run build` (tsc plus build-boundary test) | PASS: 3 of 3 boundary tests, 1304 outputs | NOT RE-RUN | Pending — lead to fill. |
| backend AI contract tests | `npm run quality:ai:contract` | NOT RUN | NOT RE-RUN | Never run anywhere (section 5). |
| frontend typecheck | `npx tsc --noEmit` | PASS: 0 errors | PASS: 0 errors | |
| frontend lint | `npm run lint` | PASS: 0 errors, 0 warnings | PASS (`eslint src --ext .ts,.tsx`, no findings) | |
| frontend unit tests | `npx vitest run` | PASS: 166 files, 2872 tests (2871 passed, 1 skipped) | PASS: 172 files, 2935 tests (**2934 passed, 1 skipped**) | +6 files, +63 tests. The skip is `font-precache-contract`; it passes 3 of 3 inside `npm run build`. |
| frontend build | `npm run build` (tsc, vite build, font-precache contract) | PASS: 105 JS chunks + 1 CSS; PWA precache 157 entries, 3829 KiB | PASS: PWA precache 158 entries, 3844.53 KiB; font-precache contract 3 of 3 | Precache +1 entry, +about 15 KiB. |
| frontend i18n parity | `node scripts/check-i18n-parity.js --strict` | not in `baseline.md` | PASS (fixer-reported): 11 locales x 3131 keys, 0 missing | 27 keys added. No lead log. |
| god-dashboard typecheck | `npx tsc --noEmit` | PASS: 0 errors | PASS: 0 errors | |
| god-dashboard lint | none | COULD NOT RUN | COULD NOT RUN | The package has no `lint` script and no eslint config. |
| god-dashboard tests | `npm test` | PASS: 4 files, 32 of 32 | PASS: 4 files, 32 of 32 | |
| god-dashboard build | `npm run build` | PASS: JS 860.72 kB (238.10 kB gzip) | PASS: JS 860.72 kB (238.10 kB gzip) | Same chunk-size warning (>500 kB). The package is built in CI and deployed nowhere. |
| landing unit tests | `npm run test:landing:unit` | FAIL (environmental): 195 tests, 194 passed | PASS: 205 of 205 | The failing baseline test needs `listen` (`listen EPERM`); it passes with the sandbox off. Not a like-for-like change: +10 new tests in `seo-structure.test.mjs`, and the sandbox state differs. |
| landing build | `npm run build:landing` | PASS: `LANDING BUILD: GO` | PASS: `LANDING BUILD: GO` | Build run twice gave an identical tree hash (fixer-reported). |
| landing release check | `npm run check:landing-release` | PASS: `LANDING RELEASE: GO` | PASS: `LANDING RELEASE: GO` | |
| landing SEO check | `node scripts/landing/seo-check.mjs landing_page` | PASS: 26 pages, 26 sitemap URLs | PASS: 26 pages, 26 sitemap URLs | The check itself gained assertions (titles, JSON-LD, languages, alternates, icons). |
| landing performance budget | `node scripts/landing/performance-budget.mjs landing_page` | PASS (old script: first viewport 576,663 B; hero gate measured 0 B) | PASS: HTML 7,847 B, CSS 19,830 B, JS 3,422 B Brotli; first viewport 343,576 B; eager hero image 108,676 B; whole home page 574,857 B | The script was corrected (SEO-15); the old tree measured by the new script: first viewport 461,314 B. |
| landing e2e | `npm run test:landing` (Playwright, 6 viewports) | COULD NOT RUN (sandbox blocks the local server) | PASS: 146 passed, 4 skipped, 0 failed (150) | No baseline count exists; the fixer reports that the 138 pre-existing tests still pass and that an axe scan and a CTA-contrast test were added (axe runs at 1440 and 390 px only; skipped at the other four viewports by design). |
| landing source check | `node scripts/landing/source-check.mjs` | not in `baseline.md` | PASS (fixer-reported): 37 source files, 18 text artifacts | No lead log. |
| mobile (typecheck, lint, jest, contract, expo-doctor, prebuild) | per CI job `mobile-quality` | NOT RUN | NOT RE-RUN | `mobile/` was not installed. Never run (section 5). |
| root raw-SQL scope | `npm run check:raw-sql` | PASS: 657 files, 73 callsites, 12 exempted | PASS: 327 TypeScript files, 336 callsites, 24 exempted | **Not comparable**: the guard was rewritten (TEN-04) and counts tagged templates, comments and test files differently. |
| root upsert scope | `npm run check:upsert` | PASS: 9 callsites, 0 exempted | PASS: 664 files, 9 callsites, 0 exempted | |
| root API contract | `npm run check:api-contract` | PASS: 351 client calls matched 459 routes | PASS: 351 client calls matched 459 routes | |
| root page identity | `npm run check:page-identity` | PASS | PASS | |
| root no-new-any | `node scripts/check-no-new-explicit-any.cjs --base 53d6ee9f` | COULD NOT RUN as written (needs a base; PASS with `--base HEAD^1`, which covers only PR #27) | **FAIL (real): 47 new explicit `any` occurrences against `53d6ee9f`** (`chk-anybase.log`) | 13 are in production source (`config/tenantPrisma.ts` 5, `services/reporting/reportExporter.ts` 3, `utils/notifications.ts` 2, `routes/facilities.ts` 1, `services/workOrderService.ts` 1, `pages/Maintenance.tsx` 1); 34 are in new or edited test files. The `Maintenance.tsx` line (`canDeleteRecord`) is not among the lines changed by `2fc11c37` in that file, so it may be an existing `any` that the script counts as new; not investigated. The script is a diff gate and is not referenced from `.github/workflows`, so CI will not fail on it, but it is a repository rule and the audit branch breaks it. No ID assigned yet (lead). |
| root i18n leak | `npm run check:i18n-leak` | PASS | PASS | |
| root ops security | `npm run check:ops-security` | FAIL (environmental): 312 tests, 221 passed, 91 failed; final `check-ops-security.cjs` never ran in the chain | PASS: 312 tests, 312 passed, 0 failed (`chk-ops.log`, 1,025 s); final `check-ops-security.cjs` printed "Operational security contract passed." | Same 312 tests as the baseline; the 91 baseline failures were `/tmp` and `listen` denials of the sandbox and do not occur with the sandbox off. The chain includes the seed-guard assertion added by AUTHN-06. |
| root coverage ratchet | `npm run check:coverage` | COULD NOT RUN (needs `backend/coverage/lcov.info`, which needs `test:coverage` and Postgres) | NOT RE-RUN | Not run after the fixes. |
| root CI supply-chain contract | `npm run check:ci-supply-chain` | PASS | PASS: 10 of 10 tests | |
| root coverage governance | `npm run test:coverage-governance` | PASS | PASS: 18 of 18 tests | |
| root document-scan authority (extra) | `npm run check:document-scan-authority` | PASS: 4 authority, 35 fixtures | NOT RE-RUN | Pending — lead to fill. |
| root document malware ops (extra) | `npm run test:document-malware-ops` | PASS: 11 of 11 | NOT RE-RUN | Pending — lead to fill. |
| dependency audit (CI step) | `npm audit --omit=dev --audit-level=high` in backend and frontend | PASS: 0 high | NOT RE-RUN | `package.json` and lockfiles are unchanged on this branch (`git diff --name-only 53d6ee9f..HEAD`), so no new advisory is introduced by the diff. Not an audit of the current advisory database. |
| frontend coverage re-measure | v8 coverage into a temp directory | 64.20 / 55.47 / 58.99 (lines / functions / branches) vs recorded ratchet baseline 14.07 lines (PERF-NEW-01) | NOT RE-RUN | The measured value for the after tree is unknown. |
| Docker-dependent steps | `test:postgres-major-upgrade:docker`, `check:server-switch`, Docker image builds, Trivy image scan, zapier-integration | COULD NOT RUN | NOT RE-RUN | Never run (section 5). |
| backend checks per fix | various | n/a | PASS (fixer-reported) | Per-fix counts are in `08_IMPLEMENTATION_LOG.md`. Examples: `auth` family 13 files, 531 passed; API-key/hardening wide run 52 files, 1063 tests (1061 passed, 2 failed at the time: one pinned source test, updated afterwards by the lead; one `integrations.test.ts` flake attributed by the fixer to a concurrent edit by another fixer, 4 of 4 when run alone); touched-module run 24 files, 474 passed. |

### Migration rehearsal (DB-09, DB-NEW-01)

| Step | Result | Source |
|---|---|---|
| `prisma migrate deploy` on an empty database | PASS: 76 migrations applied | `after-db/migrate.log` |
| `prisma migrate deploy` on a copy of the production database | PASS: only `20261114120000_work_order_child_indexes` applied; whole command 0.45 s, migration row about 7 ms; row counts at rehearsal: `work_order_checklists` 24, `documents` 6, `stock_movements` 12 | `fix-functional-db.md`, `lead-decisions.md` |
| `prisma migrate status` on the untouched production copy | **Does not report a clean history.** 25 pre-baseline rows exist in `_prisma_migrations` with no directory in the repository (101 rows, 98 finished, 3 rolled back; last = `20261003202000_mobile_attachment_pending_scan_rescan`). Not blocking for `migrate deploy`. After the new migration `migrate status` on the rehearsal database printed "Database schema is up to date!" (not investigated why). | DB-NEW-01 |
| `prisma migrate diff` from the production copy to the schema | **Not empty**: proposes dropping many hand-written foreign keys and rebuilding enums `DataSource` and `Sector`. The three new indexes do not appear. Do not run `migrate dev` or `db push` against anything real. | `fix-functional-db.md` |

## 4. Why each non-PASS is not a product regression

| Row | Class | Evidence |
|---|---|---|
| backend pretest, first-pass backend vitest (158 failures), landing unit (1), root ops-security (91) in the baseline | Environmental | `listen EPERM: operation not permitted 127.0.0.1` under supertest or `net.listen` (116 of the 158), `EPERM: operation not permitted, mkdir '/private/tmp/neryth-…'` (42 of the 158), `/tmp/neryth-deploy.lock: Operation not permitted` (61 occurrences in the ops-security log). The three affected test files re-run in isolation failed identically. The sandbox-disabled lead run does not reproduce them. Not proven here that all 158 pass; their causes are all bind or `mkdir` errors. |
| Baseline lead run, 6 failures in `ai/evaluation/releaseTrust.coverage.test.ts` and `ragEvaluator.test.ts` | Environmental | The tests inspect Git state (for example `promise resolved "'shadowed'" instead of rejecting`); the clean worktree used for the baseline run is not a normal checkout. The lead attributes them to git-worktree state. The same tests pass in the after run in the audit checkout. |
| Baseline and after, `document-malware-reconciliation-lease.postgres.test.ts` fails at file level | Environmental | `Reconciliation lease database is outside the owned disposable prefix.` The suite requires the database name to start with `neryth_mobile_attachment_trigger_` (`assertDisposableUrl`). The lead's database had a different name. With a correctly named database the suite passes (135 of 135 with the mobile attachment suites, per `lead-decisions.md`). CI uses `neryth_mobile_attachment_trigger_reconcile_ci`. |
| Root ops-security, baseline | Environmental | Same evidence as the first row: `/tmp` writes denied by the sandbox. The identical 312 tests pass in the after run. |
| Root no-new-any, after | **Real** | `chk-anybase.log`: 47 new explicit `any` occurrences against `53d6ee9f`, listed with file and line (13 in production source). Not an environmental failure. Not wired into CI; the repository rule is broken until the occurrences are typed or the owner accepts them. |
| backend build, pretest, prisma generate, document-scan authority, document malware ops, npm audit, coverage ratchet, frontend coverage re-measure | NOT RE-RUN, not a failure | No after log exists. They are not evidence of a pass. |

One FAIL is classified as real: `check:no-new-any` (47 new explicit `any`, a code-style governance rule, not a behaviour defect). The one behaviour defect found by testing (TEN-NEW-01, same-tenant cross-facility read) was found by the new negative suite, fixed, and is now an ordinary passing test.

## 5. Never run anywhere

| Not run | Why it matters |
|---|---|
| Mobile package (`mobile/`: install, typecheck, lint, jest, contract, `expo-doctor`, prebuild) | The mobile app shares the Socket.IO origin policy, the attachment decrypt pin and the work-order writers touched here. 67 files under `mobile/` differ between production (`7c7cff49`) and `53d6ee9f`, before this branch. |
| AI contract suite (`npm run quality:ai:contract`) | Needs `../scripts/ai-eval-host-installer-v1.test.cjs` and related files. |
| Docker image builds (backend, worker, frontend) | Production builds on the host with `docker compose build --no-cache`. A build break would appear first during the deploy. |
| Trivy image scan | CI scans the filesystem only (DEP-06). |
| k6 load tests (`stress-test/`) | No load measurement exists for the changes (scheduler batches, Kanban five-request pattern, new indexes). |
| Server-switch and Postgres-major-upgrade Docker tests (`check:server-switch`, `test:postgres-major-upgrade:docker`) | Need Docker and long runtimes. |
| End-to-end tests against a running full stack (`tests/e2e/`, Playwright against web + API + database + Redis) | Only unit, mocked-route and database-backed suites ran. The inbound webhook (INT-03) and the Socket.IO origin policy were never exercised over a real network connection. |
| CI itself on this branch | First run will happen on the audit PR. |
| Anything on Node 22 | CI and production use 22.13.0; all local runs used Node 24.6.0. |
| 20 of the 22 pre-existing `*.postgres.test.ts` suites | They skip in CI (CI-NEW-01) and were not enabled locally either. |
| Browser checks of visual changes | Light and dark theme buttons, Kanban at `xl`, admin tables, focus rings, reduced motion, PhotoUploader on touch (`fix-frontend.md` list). |
| Google Rich Results Test, Search Console, field Core Web Vitals | Not available (SEO-09, SEO-17). |
| Real restore of production data beyond the drill | Drill covered the logical dump only (`_raw/restore-drill.md`). |

## 6. How to reproduce

All commands run from the repository root unless a directory is given. Replace `<user>`, `<password>` and `<db>` with the values of a disposable local database; never point these at production.

### Installs and static checks

```bash
export npm_config_cache=$TMPDIR/npm-cache
# sandboxed hosts only: HOME=$TMPDIR/fakehome for prisma generate (copy ~/.cache/prisma there first)
npm ci && (cd shared && npm ci) && (cd backend && npm ci) && (cd frontend && npm ci) && (cd god-dashboard && npm ci)

(cd shared && npm run build && npm test)
(cd backend && npx prisma generate && NODE_OPTIONS=--max-old-space-size=4096 npx tsc --noEmit && npm run lint && npm run build)
(cd frontend && npx tsc --noEmit && npm run lint && npx vitest run && npm run build)
(cd god-dashboard && npx tsc --noEmit && npm test && npm run build)

npm run test:landing:unit && npm run build:landing && npm run check:landing-release \
 && node scripts/landing/seo-check.mjs landing_page && node scripts/landing/performance-budget.mjs landing_page
npm run test:landing        # Playwright, needs a local server on 127.0.0.1:4176

for c in check:raw-sql check:upsert check:api-contract check:page-identity check:i18n-leak check:ops-security check:ci-supply-chain test:coverage-governance; do npm run $c || echo "FAILED $c"; done
node scripts/check-no-new-explicit-any.cjs --base 53d6ee9f     # currently FAILS on this branch: 47 new explicit any
node scripts/check-ops-security.cjs
```

### Backend suite against a disposable PostgreSQL (lead's method)

```bash
cd backend
export U=postgresql://<user>:<password>@127.0.0.1:<port>/<db>
DATABASE_URL=$U DIRECT_URL=$U npx prisma migrate deploy
DATABASE_URL=$U DIRECT_URL=$U JWT_SECRET=ci-test-secret-key-not-for-production NODE_ENV=test \
  npx vitest run --reporter=json --outputFile=$TMPDIR/be-vitest.json
```

The database must be PostgreSQL 16 with the `vector` extension (CI uses `pgvector/pgvector:0.8.1-pg16`). Run it with the sandbox disabled: supertest binds loopback ports and several tests write under the system temp directory.

### Opt-in Postgres suites added or enabled by this audit

Same database, same `DATABASE_URL`. Both URL variables must equal `DATABASE_URL` exactly or the suites throw in `beforeAll`. The database host must be loopback for the tenant suites. These suites write synthetic rows and do not clean up: use a disposable database.

```bash
cd backend
export U=postgresql://<user>:<password>@127.0.0.1:<port>/<db>
RUN_POSTGRES_INTEGRATION=1 \
NERYTH_TENANT_NEGATIVE_DATABASE_URL=$U \
NERYTH_FUNCTIONAL_TEST_DATABASE_URL=$U \
DATABASE_URL=$U DIRECT_URL=$U \
JWT_SECRET=ci-test-secret-key-not-for-production NODE_ENV=test \
  npx vitest run \
    src/__tests__/integration/tenant-negative-http.postgres.test.ts \
    src/__tests__/integration/tenant-prisma-operations.postgres.test.ts \
    src/utils/workOrderScheduler.postgres.test.ts \
    src/routes/integrations.postgres.test.ts
```

Expected (lead-run): 187 passed and 1 expected-fail. Without the variables the same files pass as skipped or as a single env-guard test; that is not a result.

### Reconciliation lease suite (pre-existing, enabled in CI)

The database name **must start with `neryth_mobile_attachment_trigger_`** (for example `neryth_mobile_attachment_trigger_reconcile_ci`), the host must be loopback, and the database must be migrated:

```bash
cd backend
R=postgresql://<user>:<password>@127.0.0.1:<port>/neryth_mobile_attachment_trigger_<suffix>
RUN_DOCUMENT_MALWARE_RECONCILIATION_POSTGRES=1 \
NERYTH_DOCUMENT_MALWARE_RECONCILIATION_TEST_DATABASE_URL=$R \
DATABASE_URL=$R JWT_SECRET=ci-test-secret-key-not-for-production NODE_ENV=test \
  npx vitest run src/__tests__/integration/document-malware-reconciliation-lease.postgres.test.ts
```

### Migration rehearsal on a production-shaped copy

```bash
# read-only dump on the host (deploy user), restore into a LOCAL disposable database, then:
DATABASE_URL=$COPY DIRECT_URL=$COPY npx prisma migrate status      # expect the DB-NEW-01 drift report
DATABASE_URL=$COPY DIRECT_URL=$COPY npx prisma migrate deploy      # expect only 20261114120000_work_order_child_indexes
```

Do not run `prisma migrate dev` or `prisma db push` against any database that matters.
