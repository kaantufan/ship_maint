# Neryth baseline: build / test / lint / bundle size

Branch `audit/full-system-audit-20261114` @ `53d6ee9f` (tip of `codex/security-phase0-20261028`). Measured 2026-11-14.
Logs: `$TMPDIR/neryth-baseline/` (= `/tmp/claude-501/neryth-baseline/`). Nothing tracked was modified.

## 1. Environment

| Item | Value |
|---|---|
| Node / npm (local) | v24.6.0 / 11.5.1 (CI: Node 22.13.0, `engines >=22.13.0`; Node 24 satisfies the engines range, no engine warnings) |
| OS | macOS 26.6.2 (Darwin 25.6.0) arm64, bash 3.2.57 (CI is ubuntu-24.04, bash 5) |
| Sandbox | macOS Seatbelt. Loopback `listen()` is denied (`listen EPERM 127.0.0.1`), writes to `/tmp/*` and `~/.cache` are denied, only `$TMPDIR` and the repo are writable |
| Docker / Postgres / Redis / ClamAV | not available (Docker daemon not running) |
| Playwright | `@playwright/test@1.60.0`, chromium-1223 present in `~/Library/Caches/ms-playwright`, but the landing e2e needs a local server on 127.0.0.1:4176, which the sandbox forbids |
| Tools present | gpg, rclone, flock, pg_dump (Homebrew); `age` missing |
| Prisma workaround | `npx prisma generate` fails in the sandbox (`EPERM utime ~/.cache/prisma/.../libquery-engine`). Succeeded with `HOME=$TMPDIR/fakehome` after copying `~/.cache/prisma` there (no download). This is a sandbox artefact only |
| npm cache | `npm_config_cache=$TMPDIR/npm-cache` |

Install (`npm ci` everywhere, lockfiles untouched):

| Package | Duration | Packages | Warnings |
|---|---|---|---|
| root | 7 s | 106 | `npm audit`: 5 vulns (3 moderate, **2 critical**, see section 7) |
| shared | 12 s | | 0 vulns |
| backend | 176 s | 911 | deprecated `rimraf@2.7.1`, `inflight@1.0.6`, `glob@7.2.3`; 9 `TAR_ENTRY_ERROR EPERM` on dotfile dirs inside deps (`.idea/`, `.vscode/`, sandbox-only, harmless); 13 vulns (2 low, 11 moderate) |
| frontend | 81 s | 895 | deprecated `glob@11.1.0`; 14 vulns (3 low, 10 moderate, **1 high**) |
| god-dashboard | 41 s | 322 | 6 vulns (3 moderate, **3 high**) |

## 2. Summary table

Result legend: PASS / FAIL / COULD NOT RUN. "ENV" = failure attributed to the sandbox, not the code (not re-runnable here).

| Package | Step | Command | Result | Counts | Duration | Note |
|---|---|---|---|---|---|---|
| shared | build | `npm run build` | PASS | | 5 s | |
| shared | tests | `npm test` | PASS | 6 files, 70/70 tests | 12 s | |
| backend | prisma generate | `HOME=$TMPDIR/fakehome npx prisma generate` | PASS | Prisma 5.22.0 | 3 s | needs HOME workaround, see section 1 |
| backend | typecheck | `NODE_OPTIONS=--max-old-space-size=4096 npx tsc --noEmit` | PASS | 0 TS errors | 19 s | |
| backend | lint | `npm run lint` | PASS | 0 errors, 2 warnings | 4 s | unused `_rate`, `_cost` at `backend/src/services/timeEntryService.ts:17` |
| backend | `pretest` dependency-security | `npm run test:security:dependencies` | FAIL (ENV) | 23 tests: 22 pass, 1 fail | ~2 s | the failure is `listen EPERM`; because `pretest` fails, `npm test` never reaches vitest |
| backend | unit tests | `npx vitest run` (pretest skipped, CI env minus Postgres) | FAIL (ENV) | 396 files (25 failed, 27 fully skipped), 6915 tests: 6585 pass, **158 fail**, 172 skipped | 846 s | see section 3 |
| backend | build | `npm run build` (tsc + build-boundary test) | PASS | 3/3 boundary tests, 1304 outputs, 0 test artifacts | 15 s | |
| backend | AI contract tests | `npm run quality:ai:contract` | NOT RUN | | | not requested; needs `../scripts/ai-eval-host-installer-v1.test.cjs` etc. |
| frontend | typecheck | `npx tsc --noEmit` | PASS | 0 TS errors | 13 s | |
| frontend | lint | `npm run lint` | PASS | 0 errors, 0 warnings | 3 s | |
| frontend | unit tests | `npx vitest run` | PASS | 166 files, 2872 tests: 2871 pass, 0 fail, 1 skipped | 52 s | the 1 skip is `font-precache-contract` (it runs for real inside `npm run build`, where it passes 3/3) |
| frontend | build | `npm run build` (tsc, vite build, font-precache vitest) | PASS | 105 JS chunks + 1 CSS in `assets/` | 20 s | see section 4. Two consecutive builds give a byte-identical `dist/` (same content hash), so bundle diffs after fixes are attributable |
| god-dashboard | typecheck | `npx tsc --noEmit` | PASS | 0 TS errors | 3 s | |
| god-dashboard | lint | none | COULD NOT RUN | | | package has no `lint` script and no eslint config; CI does not lint it either |
| god-dashboard | unit tests | `npm test` | PASS | 4 files, 32/32 tests | 2 s | |
| god-dashboard | build | `npm run build` | PASS | 1 JS chunk, 1 CSS | 11 s | Vite warns about a >500 kB chunk |
| landing | unit | `npm run test:landing:unit` | FAIL (ENV) | 195 tests: 194 pass, 1 fail | 23 s | failing: "landing preview serves the generated product page from a configurable local port" (`listen EPERM`) |
| landing | build | `npm run build:landing` | PASS | `LANDING BUILD: GO` | 1 s | regenerated output is byte-identical (git clean) |
| landing | release check | `npm run check:landing-release` | PASS | `LANDING RELEASE: GO` | 1 s | |
| landing | SEO | `node scripts/landing/seo-check.mjs landing_page` | PASS | 26 pages, 26 sitemap URLs | <1 s | |
| landing | perf budget | `node scripts/landing/performance-budget.mjs landing_page` | PASS | see section 5 | 1 s | |
| landing | Playwright e2e | `npm run test:landing` | COULD NOT RUN | | | sandbox blocks local server bind (port 4176) |
| mobile | everything | `npm ci`, typecheck, lint, jest, contract, expo-doctor, prebuild | NOT RUN | | | mobile/ not installed (instruction: skip unless time allows). CI job `mobile-quality` runs: typecheck, lint, `npm test` (unit+kernel+component), `test:contract`, `expo-doctor@1.20.1`, `expo prebuild` + privacy-manifest diff, npm audit exception check, SBOM, k6 harness checks |
| root | raw-sql | `npm run check:raw-sql` | PASS | 657 files scanned, 73 raw-SQL callsites, 12 exempted | <1 s | |
| root | upsert | `npm run check:upsert` | PASS | 9 callsites, 0 exempted | 1 s | |
| root | api-contract | `npm run check:api-contract` | PASS | 351 client calls matched 459 backend routes | <1 s | |
| root | page-identity | `npm run check:page-identity` | PASS | | 1 s | |
| root | no-new-any | `npm run check:no-new-any` | COULD NOT RUN as written (exit 2) | | | needs a base: "Comparison base is required". With `--base HEAD^1` (PR #27 diff only) it PASSES. It is a diff gate, so this says nothing about the existing count |
| root | i18n-leak | `npm run check:i18n-leak` | PASS | | 1 s | |
| root | ops-security | `npm run check:ops-security` | FAIL (ENV) | `bash -n` of 27 scripts passed; `node --test`: 312 tests, 221 pass, **91 fail**; final `scripts/check-ops-security.cjs` never ran in the chain | 440 s | classification in section 3. `node scripts/check-ops-security.cjs` run on its own: PASS ("Operational security contract passed") |
| root | coverage | `npm run check:coverage` | COULD NOT RUN | | | exit 2: `backend LCOV report not found: backend/coverage/lcov.info`. Needs `test:coverage` first, which needs Postgres |
| root | ci-supply-chain | `npm run check:ci-supply-chain` | PASS | | 1 s | |
| root | coverage-governance | `npm run test:coverage-governance` | PASS | | 9 s | |
| root | doc-scan authority (extra) | `npm run check:document-scan-authority` | PASS | 4 authority, 0 migration reset, 35 fixtures | 1 s | |
| root | doc malware ops (extra) | `npm run test:document-malware-ops` | PASS | 11/11 | <1 s | |
| root | npm audit prod high+ (CI step) | `npm audit --omit=dev --audit-level=high` in backend / frontend | PASS | 0 high | | backend: 2 moderate (`react-router-dom` 6.x), frontend: 0 |
| not run (need Docker/DB) | | `test:postgres-major-upgrade:docker`, `check:server-switch`, backend vitest suites that need Postgres, `test:coverage`, `check:coverage`, Docker image builds, Trivy, zapier-integration | COULD NOT RUN | | | no Docker, no Postgres |

## 3. Failure details

### backend vitest (`npx vitest run`, 396 files, 6915 tests), FAIL (ENV)

Result: 6585 pass / 158 fail / 172 skipped, 25 failed files, 844 s. Env: CI's env minus Postgres (`DATABASE_URL`/`DOCUMENT_MALWARE_SCAN_TEST_DATABASE_URL` pointing at an unreachable localhost:5432, `JWT_SECRET`, `NODE_ENV=test`; `RUN_DOCUMENT_MALWARE_RECONCILIATION_POSTGRES` unset). `pretest` was skipped because it fails in the sandbox (see next section).

All 158 failures trace to sandbox restrictions, none to a Postgres connection or an assertion about product behaviour:

| Failures | Cause | Files |
|---|---|---|
| 82 | test timeout, 30 s each (`Test timed out in 30000ms`). Re-ran 3 of these files (aiRateLimits, errorReport, mobileS3AttachmentProvider) in isolation: same 10 failures again, each with `Error: listen EPERM: operation not permitted 127.0.0.1` underneath. Deterministic, not flaky | `middleware/aiRateLimits`, `mobileBoundary`, `mobileMutationRateLimit`, `routes/errorReport`, `godDashboard.audit`, `impersonationHandoff`, `sendgridEventWebhook`, `mobile.contract` (28), `mobilePrivateUploads` (11), `emailDeliveryWebhook.runtime` (7, "Server is not running"), `services/mobileS3AttachmentProvider` (1) |
| 34 | `listen EPERM: operation not permitted 0.0.0.0 / 127.0.0.1` (supertest binds a port) | `middleware/protectedUploads` (7), `registrationRateLimit` (1), `routes/feedback` (2), `fleet` (3), `godDashboard.authorization` (4), `maintenancePhotos` (3), `personnel.validation` (14) |
| 42 | `EPERM: operation not permitted, mkdir '/private/tmp/neryth-...'` (tests hard-code the system tmp dir, sandbox only allows `$TMPDIR`) | `services/mobileAttachmentRuntime` (8), `__tests__/integration/mobileSyncHostileTestSupport` (34) |
| suite-level, 0 failed tests | `beforeAll` hook timeouts (30 s) or mkdir EPERM before any test ran: `routes/scan.test.ts` (7 tests), `__tests__/integration/mobile-ingress-chain.test.ts` (13), `services/storageService.localProduction.test.ts` (3), `services/storageService.privateBudget.test.ts` (7); `document-malware-scan-lifecycle.postgres.test.ts` (2) fails at suite level because I set its DB URL as CI does and nothing listens | those 5 files. The 32 skipped tests in these 5 files are counted in the 172 skipped, but they are skipped *because the hook failed*, not by design |

Skipped by design (no DB env), the other 140 of the 172 skipped: **17 Postgres integration files are 100% skipped** because their opt-in env var is unset (`describe.skip`): auth-email-lifecycle, inventory-supplier-concurrency, material-request-po-receipt, mobile-account-authority, mobile-attachment-trigger, mobile-push-revocation, mobile-sync-conflicts, mobile-sync-hostile, mobile-work-order-review, notification-report-lifecycle, part-update, pm-thresholds, procurement-lifecycle, purchase-order-cancel-receipt, shift-handover, work-execution-lifecycle, work-order-completion (`*.postgres.test.ts`), plus `system-production-smoke`, `ai-rag-release-gate`, `emailDeliveryWebhook.integration`, `securityEventOutboxService.integration`, `sendgridDeliverabilityMonitor.integration`. Four more `*.postgres.test.ts` files (compliance-evidence-lifecycle, document-malware-reconciliation-lease, hostile-isolation-release-gate, operations-authorization-races) show 1 passing test each: that is only the env-guard test, the real suite is gated too (`document-malware-reconciliation-lease` is enabled in CI via `RUN_DOCUMENT_MALWARE_RECONCILIATION_POSTGRES=1`).
**Audit finding (CI coverage gap):** `.github/workflows/ci.yml` only sets `DOCUMENT_MALWARE_SCAN_TEST_DATABASE_URL` and `NERYTH_DOCUMENT_MALWARE_RECONCILIATION_TEST_DATABASE_URL`. None of the other `NERYTH_*_TEST_DATABASE_URL`, `PM_TEST_DATABASE_URL` or `RUN_POSTGRES_INTEGRATION` variables appear in the workflow, so by reading it 20 of the 22 `*.postgres.test.ts` suites (everything except `document-malware-scan-lifecycle` and `document-malware-reconciliation-lease`) plus the 5 gated `*.integration.test.ts` suites also skip in CI's backend job. `docs/reports/neryth-prod-12aug/` and `docs/superpowers/plans/` reference them (probably run by the staging/release gates); I did not verify that they run anywhere automatically. Backend coverage numbers (49.99% lines) therefore likely exclude them.
Not proven here (needs Postgres/Docker): that the 158 would pass; but their causes are all sandbox bind/mkdir errors.


### backend `pretest` (dependency-security), ENV
```
✖ Engine.IO rejects mismatched upgrade revisions and preserves a real EIO4 upgrade and heartbeat
  AssertionError: Error: listen EPERM: operation not permitted 127.0.0.1
      at runIsolated (backend/scripts/dependency-runtime-regression.test.cjs:18:10)
```
Environment: the test binds a loopback socket. Sandbox forbids it. 22 of 23 pass. In CI this passes. Note this means `npm test` (and `npm run test:coverage`) in this sandbox can never get past `pretest`, which is why vitest was invoked directly.

### landing unit, ENV
`landing preview serves the generated product page from a configurable local port` fails with `listen EPERM 127.0.0.1` (tests/landing/server.mjs). 194/195 pass.

### root `check:ops-security`, ENV (high confidence, not re-runnable here)
312 tests in the `node --test` chain, 91 failures. Dominant cause in the log: the shell scripts under test hard-code writes to `/tmp` and the sandbox denies them:
- 61 occurrences of `line N: /tmp/neryth-deploy.lock: Operation not permitted` (deploy*, rollback, forward-recovery, bootstrap, cutover tests)
- `mktemp: mkstemp failed on /tmp/neryth-bounded-command-deadline.*: Operation not permitted`
- many `<randomname>: Operation not permitted` temp-file errors in the backup / b2-migration tests (the "set_id ... fail_closed" and "env changed after release preflight" assertion mismatches follow from the script aborting early)
- one `ENOENT .../neryth-b2-migration-test-*/remote/db/*.dump.gpg` is a knock-on of the same aborted setup

These suites pass in CI on Linux where `/tmp` is writable. Not proven here: a small share of the 91 may also be macOS-vs-Linux differences (bash 3.2, BSD coreutils, `age` missing). The 221 passing tests include the Caddy/proxy contract tests and the backup-retention/restore tests. Side effect of the run: tests leaked a fixture file `authorization.json` (B2 fixture values, mode 0600) into the repo root. Removed afterwards.
Real-defect angle: scripts such as `scripts/deploy.sh` hard-code `/tmp/neryth-deploy.lock`; that is a portability smell, not a bug on the Linux target.

### root `check:coverage`
`Coverage gate error: backend LCOV report not found: backend/coverage/lcov.info`. Requires a prior `npm run test:coverage` in backend and frontend (backend needs Postgres). Not a code defect.

## 4. Frontend and god-dashboard bundles

Source maps: none. `build.sourcemap` is not set in `frontend/vite.config.ts` or `god-dashboard/vite.config.ts`; `dist/` contains 0 `.map` files in both. Frontend drops `console.*`/`debugger` in production (`esbuild.drop`).

### frontend (`frontend/dist`, Vite 7, PWA v1.3.0 generateSW)

| Metric | Value |
|---|---|
| JS chunks in `dist/assets` | 105 (+ `sw-network-only-v4.js`, `workbox-*.js` at the root) |
| JS total (assets/) | 3004 kB raw / 891 kB gzip (3.07 MB raw / 912 kB gz with the SW files) |
| CSS | 1 file, `index-BwkIoKR1.css` 112.6 kB raw / 18.8 kB gz |
| Locale JSON (fetched on demand, not in JS) | 10 files in `dist/assets`, 1.57 MB raw (see below) |
| Whole `dist` | 169 files, 5.74 MB raw (includes Inter font files and locale JSON) |
| PWA precache | 157 entries, 3829 KiB (`**/*.{js,css,svg,png,woff,woff2}`, locale JSON not precached) |
| Route-level code splitting | **Yes.** 58 `lazy(() => import(...))` calls in `frontend/src/App.tsx`; `Login`, `Register`, `NotFound` eager; `WorkspaceSelect` lazy |
| Initial (eager) JS | `index` + 6 modulepreloaded vendor chunks = 1,533,283 B raw / 440,378 B gzip (1.46 MiB / 430 KiB), plus the CSS (modulepreload list in `dist/index.html`) |
| Vite chunk warning | none (`chunkSizeWarningLimit` raised to 600 kB; the largest chunk, `index-DrZEdK_S.js`, is 599.07 kB, 1 kB under the limit) |

Largest 10 JS chunks (kB, Vite reports decimal kB; raw / gzip):

| # | Chunk | Raw | Gzip | Loaded |
|---|---|---|---|---|
| 1 | `assets/index-DrZEdK_S.js` (app entry) | 599.07 | 180.98 | eager |
| 2 | `assets/phosphor-vendor-xKUv-rRa.js` | 459.61 | 102.04 | eager |
| 3 | `assets/index-BZ8F7dzf.js` (`@sentry/react`, dynamic import in `src/utils/sentry.ts`) | 458.27 | 151.61 | lazy, loaded at startup if Sentry is configured |
| 4 | `assets/react-vendor-BXnMKcMV.js` | 172.15 | 56.78 | eager |
| 5 | `assets/motion-vendor-BRMBfNRA.js` (framer-motion) | 121.60 | 40.08 | eager |
| 6 | `assets/DeviceReset-BlW9Ty1x.js` | 99.04 | 33.49 | lazy; page imports `src/db/offlineDatabase` (Dexie offline store), so this chunk is mostly the Dexie/offline DB code, named after the page that Rollup picked |
| 7 | `assets/WorkOrderDetail-CbLm4Mtg.js` | 87.75 | 25.46 | lazy |
| 8 | `assets/utils-vendor-DAEaPc6k.js` (date-fns, axios, zustand) | 77.23 | 26.88 | eager |
| 9 | `assets/i18n-vendor-C8uPzN57.js` | 57.52 | 19.47 | eager |
| 10 | `assets/Settings-DEu8_4sc.js` | 53.11 | 11.09 | lazy |

Other notable chunks: `query-vendor` 46.10 / 14.15, `FacilityDetail` 44.92 / 11.22, `Dashboard` 42.57 / 11.33, `AccessManagement` 39.82 / 9.56, `Maintenance` 33.30 / 8.04, `Inventory` 30.64 / 7.93, `Facilities` 27.34 / 8.16, `WorkOrders` 27.01 / 7.17, `browser` 25.78 / 10.02. The remaining 87 chunks are each under 20 kB (537 kB raw in total).

Locale JSON assets (not JS; fetched on language switch, cached in Cache Storage): ru 227 kB, ar 197, ja 185, fr 175, ko 172, de 171, es 170, pt 168, tr 162, zh 147 (raw) = 10 files, plus `en.json` inlined in the entry chunk. Total of the 10 remote locales about 1.57 MB raw / about 0.43 MB gzip.

### god-dashboard (`god-dashboard/dist`, Vite 6.4.3)

| File | Raw | Gzip |
|---|---|---|
| `assets/index-Csb5925O.js` | 860.72 kB | 238.10 kB |
| `assets/index-DPdBEYLi.css` | 55.02 kB | 10.09 kB |
| `index.html` | 0.93 kB | 0.48 kB |

One single JS chunk, no code splitting at all (no `lazy`/dynamic imports in routes). Vite warns "Some chunks are larger than 500 kB". Total JS 860.7 kB raw / 238.1 kB gz, 0 source maps. Also prints a PostCSS `from` option warning (cosmetic).

## 5. Landing page (`landing_page/`, static, 40 HTML / 16 JPG / 3 woff2 / 4 CSS / 3 JS, 3.5 MB on disk)

`performance-budget.mjs` output: `HTML 8417B, CSS 19716B, JS 3422B Brotli; first viewport 576663B` -> PASS.

| Budget item | Limit | Measured | Headroom |
|---|---|---|---|
| HTML brotli (max page) | 30,000 | 8,417 | 72% |
| CSS brotli (total) | 35,000 | 19,716 | 44% |
| JS brotli (total) | 50,000 | 3,422 | 93% |
| Fonts raw (3 woff2) | 120,000 | 91,284 (measured by me) | 24% |
| Hero image raw (`hero.*.jpg`) | 120,000 | 115,932 (measured by me) | 3% |
| First viewport raw | 750,000 | 576,663 | 23% |

Images over 200 kB: `tarim` 254,771 B, `product-engineering` 235,781, `product-strategy` 220,713, `genel` 201,740 (all JPEG, not in the first viewport; the budget script does not cap them). Landing pages live under `landing_page/tr/` and `landing_page/en/`; `index.html` at the root is a 674 B gateway.

## 6. Coverage governance (`coverage-governance.json`, version 1)

| Project | Baseline lines / functions / branches (%) | Target | Ratchet metric |
|---|---|---|---|
| backend | 49.99 / 64.15 / 78.58 | 80 / 80 / 80 | lines only |
| frontend | 14.07 / 37.97 / 64.56 | 80 / 80 / 80 | lines only |
| god-dashboard | 24.55 / 20.17 / 18.64 | 80 / 80 / 80 | lines only |

Patch policy: changed lines 80%, new files 90%, changed files at least 70% when they have 10 or more instrumented lines, critical paths 90% (backend: `config/tenantPrisma`, `middleware/{auth,csrf,facilityResolver,tenantResolver}`, `workers/{index,workerConfig}`; frontend: `i18n`, `services/client`, `utils/{sentry,cacheSecurity}`). `minimumLongTermTarget` 80.
Declared debt (the whole gap to 80%, plus exemptions): all of `scripts/`, `.github/`, `tests/`, `stress-test/`, `shared/`, `landing_page/`, `mobile/`, `zapier-integration/`, `promotional-site/`, `backend|frontend/{prisma,scripts}`, `docs`, `reports` are classified as non-instrumented. Excluded from LCOV: test support dirs, `*.test.*`, `backend/src/index.ts`, `frontend/src/main.tsx`, `*.d.ts`. 
Re-measured here (cheap, v8 coverage into `$TMPDIR`, scope filtered with the governance exclusions, same `lcov.info` method the checker reads):

| Project | Measured lines / functions / branches (%) | Recorded baseline | Verdict |
|---|---|---|---|
| frontend (318 files) | **64.20 / 55.47 / 58.99** (8488/13222 lines) | 14.07 / 37.97 / 64.56 | **ratchet baseline is stale by about 50 points**: lines could fall from 64% to 14% and the gate would still pass. Branches are measured lower than the recorded baseline (58.99 vs 64.56) but only `lines` is ratcheted |
| god-dashboard (68 files) | 24.55 / 20.17 / 18.64 | 24.55 / 20.17 / 18.64 | exactly matches (so the method is the same one the repo used) |
| backend | not measured (needs Postgres) | 49.99 / 64.15 / 78.58 | unknown |

Observation (inference, not measured): a backend branch baseline (78.58) well above the line baseline (49.99) is unusual; treat the branch figure with caution.

## 7. Dependency audit (read-only `npm audit`, no `--fix`)

| Package | Prod (high+) | All deps |
|---|---|---|
| root | n/a | 5: 3 moderate, **2 critical**: `shell-quote` 1.8.4 - 1.10.0 (GHSA-pqg4-j6r4-53mv) via `concurrently`; `package.json` `overrides` pins `shell-quote` to **1.10.0**, which is inside the vulnerable range. `minimatch` moderate via eslint. Dev tooling only; CI does not audit root |
| shared | 0 | 0 |
| backend | 0 high (2 moderate: `react-router` / `react-router-dom` 6.x) | 13: 2 low, 11 moderate |
| frontend | 0 | 14: 3 low, 10 moderate, 1 high (`happy-dom`, dev dependency) |
| god-dashboard | 2 moderate (`react-router-dom` 6.x) | 6: 3 moderate, 3 high (`happy-dom`, `vite` via launch-editor, `source-map-js`). CI has no audit step for god-dashboard |

## 8. Static performance observations (no fixes made)

- **All 11 locales are NOT in the main chunk.** Only `en.json` is imported (`frontend/src/i18n/index.ts:5`); the other 10 are `new URL('./locales/xx.json', import.meta.url)` assets fetched on demand with an 8 s timeout and Cache Storage. Good. Locale files total 1.9 MB on disk.
- `phosphor-vendor` is 459.6 kB raw (102 kB gz) and is **eagerly** modulepreloaded. Forced by `manualChunks` in `frontend/vite.config.ts`; 157 source files import `@phosphor-icons/react` through the barrel. Biggest single optimisation candidate (eager icon library of nearly 0.5 MB).
- `framer-motion` (`motion-vendor`, 121.6 kB) is also eager.
- `@sentry/react` ends up in a 458 kB lazy chunk (`index-BZ8F7dzf.js`): fine for first paint, but heavy when Sentry is enabled.
- `recharts`: `charts-vendor-*.js` is 0.11 kB, so recharts is not in the shipped bundle at all. Its only importers are `src/components/KPICard.tsx` and `src/components/admin/premium/SparklineChart.tsx` (via `MetricCard.tsx`); no entry imports those components, so Rollup drops them. The `recharts` and `react-is` dependencies look dead for the production build (frontend). god-dashboard does ship recharts (860 kB single chunk).
- No xlsx or pdf libraries in `frontend/package.json` dependencies.
- Possibly misplaced / unused dependencies in `frontend/package.json` `dependencies` (grep for imports in `frontend/src`, `index.html`, `vite.config.ts`, not authoritative since `depcheck` is not installed and was not downloaded): `jsdom` and `@testing-library/dom` (test tooling listed as runtime deps), `@sentry/browser` (only mentioned in a comment; `@sentry/react` is used), `react-is`, `workbox-window`. `@fontsource/inter` is used via `@import` in `src/index.css`.
- Duplicate library versions in `frontend/package-lock.json`: 36 packages appear with more than one version, all in the dev/build/transitive tree (picomatch, semver, minimatch, brace-expansion, ajv, immer 10 and 11, react-is 16/17/19, redux 4/5, ...). Nothing duplicated among direct runtime libraries such as react.
- `frontend/public` is 80 kB total; nothing over 100 kB. Built `dist` includes Inter in both `.woff` and `.woff2` for many subsets (cyrillic, greek, vietnamese, ...), all matched by the PWA precache glob; the font-precache contract test claims to restrict that, passes 3/3 in `npm run build`.
- `frontend/vite.config.ts` `chunkSizeWarningLimit: 600` hides the warning for the 599 kB entry chunk.
- god-dashboard: single 860 kB chunk, no route splitting, `lucide-react` plus `recharts` in the entry.
- Explicit `any` (rough grep of `: any` / `as any` in non-test source): backend about 499 lines, frontend about 296. The diff-only gate `check:no-new-any` prevents growth but the existing count is large.
- Lint warnings: backend 2 (unused vars), frontend 0.

## 9. Re-run commands (copy-paste, from the repo root)

```bash
export npm_config_cache=$TMPDIR/npm-cache
# if running inside a sandbox that denies ~/.cache writes, prefix prisma with HOME=$TMPDIR/fakehome (copy ~/.cache/prisma there first)

# installs
npm ci && (cd shared && npm ci) && (cd backend && npm ci) && (cd frontend && npm ci) && (cd god-dashboard && npm ci)

# shared
(cd shared && npm run build && npm test)

# backend
(cd backend && npx prisma generate \
 && NODE_OPTIONS=--max-old-space-size=4096 npx tsc --noEmit \
 && npm run lint \
 && npm run test:security:dependencies \
 && DATABASE_URL=postgresql://test:test@localhost:5432/neryth_test JWT_SECRET=ci-test-secret-key-not-for-production NODE_ENV=test npx vitest run --reporter=json --outputFile=$TMPDIR/be-vitest.json \
 && npm run build)
# with a Postgres (as CI): add the CI env (DOCUMENT_MALWARE_*, RUN_DOCUMENT_MALWARE_RECONCILIATION_POSTGRES=1, ...), run `npx prisma migrate deploy` first and use `npm run test`

# frontend
(cd frontend && npx tsc --noEmit && npm run lint && npx vitest run --reporter=json --outputFile=$TMPDIR/fe-vitest.json && npm run build)

# god-dashboard
(cd god-dashboard && npx tsc --noEmit && npm test && npm run build)

# bundle table (script used for the numbers above; paste it from the audit scratch dir or recompute with gzip -c file | wc -c over dist/assets)
node $TMPDIR/neryth-baseline/bundle.cjs frontend/dist
node $TMPDIR/neryth-baseline/bundle.cjs god-dashboard/dist

# landing
npm run test:landing:unit && npm run build:landing && npm run check:landing-release \
 && node scripts/landing/seo-check.mjs landing_page && node scripts/landing/performance-budget.mjs landing_page

# root governance
for c in check:raw-sql check:upsert check:api-contract check:page-identity check:i18n-leak check:ops-security check:ci-supply-chain test:coverage-governance; do npm run $c || echo "FAILED $c"; done
node scripts/check-no-new-explicit-any.cjs --base HEAD^1     # for the "after" run use --base 53d6ee9f
node scripts/check-ops-security.cjs
# coverage ratchet (needs Postgres): (cd backend && npm run test:coverage) && (cd frontend && npm run test:coverage) && npm run check:coverage

# audits (read only)
for p in . shared backend frontend god-dashboard; do (cd $p && npm audit --omit=dev --audit-level=high; npm audit --json | tail -c 400); done

# clean up anything a test run leaked into the repo
git status --porcelain
```
