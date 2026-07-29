# Residual Task E — Toolchain remediation report

Date: 2026-07-30
Base: `004d3657cdad3d6a25c007e2ea3cff9a8bf1cec7`
Implementation commits:

- `dcf971b20e38057a1f96b7747444ecbcb056bf5c`
- `d9600b97c540360e30ca562f1e586a60e7dcc9a1`
- `c75b9cb312dda65d00c3377b27c738ff00f2d839`
- `46b2d596e605028f0cfe296b806647ecd5a07cac`

## Outcome

The canonical full and production dependency audits are clean in the root,
backend, and frontend packages. The remediation removes the vulnerable test,
development-server, ESLint, and PWA build chains without `--force`,
`legacy-peer-deps`, audit suppression, lowered thresholds, or protected test
configuration edits.

| Package | Baseline full audit | Final full audit | Final production audit | `npm ls --all` |
| --- | ---: | ---: | ---: | --- |
| root | 1 high, 0 critical | 0 total | 0 total | clean |
| backend | 7 high, 0 critical | 0 total | 0 total | clean |
| frontend | 15 high, 0 critical | 0 total | 0 total | clean |

## Dependency strategy

- Upgraded Vitest and `@vitest/coverage-v8` together to `4.1.10` in both
  applications.
- Upgraded ESLint to `10.8.0`, `@eslint/js` to `10.0.1`, and
  `typescript-eslint` to `8.65.0`. Removed `eslint-plugin-react` because the
  existing config registered it but enabled no React plugin rule; the active
  React Hooks plugin and rules remain.
- Replaced `ts-node-dev` with `tsx watch`, removing the vulnerable
  `rimraf/glob/minimatch` development chain.
- Pinned backend Vite to audited major 7 (`7.3.6`) so Vitest does not select
  Vite 8 and its platform-optional peer inconsistency on a clean install.
- Preserved the existing `langsmith@0.6.0` security override. The added
  `p-queue@6.6.2` override is a no-op version pin: both LangSmith and
  `@langchain/core` already require that exact compatible version. It prevents
  npm from marking the shared package invalid when applying the existing
  LangSmith override; it does not replace a package with an unrequested
  transitive version.
- Updated root/frontend `minimatch` resolutions normally through npm; no new
  broad override was introduced.
- Replaced the vulnerable `vite-plugin-pwa`/Workbox build dependency chain with
  `@serwist/vite@9.5.12` and `serwist@9.5.12`. The existing static
  `public/manifest.json` remains the manifest source.

Lockfile movement is explained by the patched major upgrades and removal of the
Workbox dependency family. Clean installs and complete dependency trees were
verified after regeneration.

## PWA and security contract

- Added a tested Serwist service-worker source and covered build entry under
  `src/pwa`.
- Preserved the versioned `/sw-network-only-v4.js` URL.
- Preserved NetworkOnly behavior for authenticated `/api` requests and
  protected manual/photo downloads.
- Placed the authenticated `/api` NetworkOnly rule before navigation and image
  caching. A regression exercises a `mode: "navigate"` API URL ending in
  `.png` and proves that first-match dispatch still selects NetworkOnly.
- Preserved network-first navigation with a bounded shell cache.
- Kept HTML outside the precache manifest. The production worker build contains
  168 precache entries (3933.50 KiB); no `url:"index.html"` entry is injected.
- Enabled Serwist `precacheOptions.cleanupOutdatedCaches`. The activation
  regression proves that only an old Workbox precache for the active
  registration scope is deleted; runtime, user, and other-scope caches remain.
- Preserved bounded public font, CDN, and image caches.
- Replaced the Vite virtual registration module with a small native,
  production-only registration seam using scope `/` and `updateViaCache:
  "none"`. The existing hourly `registration.update()` lifecycle remains.
- Replaced the PWA checker's regex/source-text heuristics with a TypeScript AST
  contract checker. It follows `swSrc` to the installed worker factory and
  fails closed on rule ordering, strategy type, `swDest`/`swUrl` drift, native
  registration drift, cache-security attestation drift, HTML precaching,
  navigation fallback, and disabled obsolete-precache cleanup. The final
  checker suite passes 18/18, including one negative fixture for every
  reviewer-requested invariant and a misleading-comment bypass attempt.
- The final structural hardening treats runtime caching as a closed, exact
  seven-rule ordered inventory. It rejects unknown/catch-all/duplicate/extra
  rules, alternate handlers, navigation predicates with extra logic,
  alternate worker install paths, second registration calls or property
  accesses, and cache attestation outside the actual
  `purgeLegacyApiCache` return branch.

## Vitest 4 compatibility

The test-only compatibility edits preserve the original assertions:

- Constructor mocks now use constructable named functions where Vitest 4
  enforces JavaScript constructor semantics.
- The phase-2 BullMQ reset mock uses `vi.mocked` rather than adding a new
  explicit `any`.
- The RAG evaluator fixture creates its parent artifact directory
  deterministically.
- The frontend checklist test stubs the browser `prompt` API missing from the
  current happy-dom environment.
- The access-management assertions wait for their asynchronous location update.

No Vitest config, setup file, coverage provider, include/exclude list, or
threshold was changed.

## Verification

| Gate | Result |
| --- | --- |
| root lint | PASS |
| root build | PASS; frontend app and Serwist worker generated |
| backend full Vitest | PASS — 199 files passed, 11 skipped; 4056 tests passed, 98 skipped |
| frontend full Vitest | PASS — 126 files, 2550 tests |
| backend coverage | PASS — statements 72.02%, branches 67.20%, functions 77.32%, lines 74.14% |
| frontend coverage | PASS — 7,200/13,344 statements (53.95%), 5,887/11,343 branches (51.89%), 1,997/4,165 functions (47.94%), 6,544/11,802 lines (55.44%) |
| PWA/offline focused suite | PASS — 8 files, 51 tests |
| coverage-governance unit suite | PASS — 10/10 |
| immutable-SHA coverage governance | PASS — 95.35% frontend changed-line coverage |
| i18n leak | PASS |
| strict i18n parity | PASS — 2825 keys in each of 11 locales |
| raw-SQL scope | PASS — 68 call sites, 10 exemptions |
| upsert scope | PASS — 6 call sites, 0 exemptions |
| API contract | PASS — 315 client calls matched 393 backend routes |
| API contract checker unit suite | PASS — 18/18, including 14 PWA fail-closed fixtures |
| authenticated page identity | PASS |
| no-new-explicit-any | PASS against immutable base |
| ops security | PASS — 130/130 |
| diff check | PASS |
| protected-file review | PASS — no protected path changed |

Coverage measurement after the Vitest 4 run:

```json
{
  "backend": {
    "lines": 74.14,
    "functions": 77.33,
    "branches": 67.21
  },
  "frontend": {
    "lines": 55.44,
    "functions": 47.94,
    "branches": 51.89
  }
}
```

The backend line percentage differs from the prior Vitest 3 figure. An A/B run
on the same current code, tests, config, and 227-source-file set produced:

- Vitest 3: 47,061 / 60,262 lines = 78.09%
- Vitest 4: 15,871 / 21,404 lines = 74.15%

There is no test or source-file loss. Vitest 4 changed V8 coverage to
AST-aware remapping, which changes the executable-line denominator and removes
false-positive mappings. The final post-review run is 15,865 / 21,398 =
74.14%; the six-line denominator change comes from replacing one existing
`as any` mock cast with typed `vi.mocked`.

## Development-server smoke

A disposable, uniquely named pgvector environment exercised the real
`npm run dev` command through `tsx watch --clear-screen=false src/index.ts`.
No repository or shared environment file was sourced:

- Image: `pgvector/pgvector:pg16`
- PostgreSQL and API listeners: Docker-allocated or preselected unused
  loopback ports
- Redis: a deliberately closed loopback port

Both `DATABASE_URL` and `DIRECT_URL` pointed only to that disposable database.
All 43 migrations applied, the watcher compiled and listened, pg-boss started,
and Redis followed its expected fail-soft path. Real HTTP requests returned:

- `/api/health/live` -> `{"status":"alive"}`
- `/api/health` -> `{"status":"ok"}`

The first isolated attempt exposed that Prisma also requires `DIRECT_URL`; it
failed closed with `P1012` and its exact container and volume were removed
before the corrected run. The successful run terminated the
watcher's POSIX process group and asserted the API port closed, database port
closed, watcher absent, container absent, and volume absent. Cleanup used exact
names only; there was no broad Docker prune, production/shared database
contact, or surviving container, volume, process, or listener.

A reproducible sanitized command transcript, endpoint output, migration count,
and cleanup assertions are preserved in
[`residual-toolchain-dev-smoke-evidence.md`](residual-toolchain-dev-smoke-evidence.md).
It contains no credential, ephemeral resource ID, production hostname, or
permanent operations script.

## Files changed

- Root, backend, and frontend manifests and lockfiles: audited dependency
  upgrades/removals and reproducible resolutions.
- Backend Vitest compatibility tests:
  `phase2.integration.test.ts`, `emailQueueEvents.test.ts`,
  `aiProviderService.test.ts`, `embeddingService.test.ts`,
  `ragEvaluator.test.ts`, and `jobQueue.test.ts`.
- Frontend tooling: `eslint.config.js`, `vite.config.ts`,
  `src/pwa/workerEntry.ts`, and `vite-env.d.ts`.
- Frontend PWA runtime/tests: `src/pwa/serviceWorker.ts`,
  `src/pwa/serviceWorker.test.ts`, `src/lib/pwaRegistration.ts`,
  `src/lib/pwaRegistration.test.ts`, `src/pwa/workerEntry.test.ts`,
  `useServiceWorkerUpdate.ts`, and its test.
- Frontend compatibility-only test/code edits:
  `AccessManagement.test.tsx`, `Checklists.test.tsx`,
  `inventoryCommandRegistry.ts`, and `protectedMediaCache.ts`.
- API contract checker, its AST-backed `pwa-contract.cjs` module, and negative
  checker fixtures.
- Sanitized disposable development-server smoke evidence under
  `.superpowers/sdd/`.

The first immutable-SHA coverage-governance run correctly rejected 59.52%
frontend changed-line coverage and the then-root-level worker entry. The
follow-up moved the entry under the governed `src` tree and added direct tests
for production/dev, immediate/deferred, and disposal registration branches.
The final immutable comparison
`004d3657cdad3d6a25c007e2ea3cff9a8bf1cec7..46b2d596e605028f0cfe296b806647ecd5a07cac`
passes with 41/43 changed lines (95.35%); per-file patch coverage is 94.12%
for `pwaRegistration.ts` and 100% for both new worker source files.

## Reviewer finding closure

| Finding | Closure evidence |
| --- | --- |
| I-1: API can be shadowed by navigation/image caching | API NetworkOnly is ordered before both; first-match regression covers an overlapping navigation/image API request; source and generated-worker checks both confirm the order. |
| I-2: checker can pass unsafe wiring | AST traversal resolves the configured worker entry and linked factory, attests the exact seven-rule inventory and navigation expression, permits one install and one registration path only, and requires the cache-attestation return branch inside `purgeLegacyApiCache`. Fourteen independent PWA negative fixtures fail closed. |
| I-3: dev watcher not proven over HTTP | Disposable pgvector + migrations + real `npm run dev` returned both health endpoints and was explicitly torn down with closed-port and absent-resource assertions. |
| M-1: obsolete precaches accumulate | `cleanupOutdatedCaches: true` is enabled under `precacheOptions`; activation regression deletes the old active-scope Workbox precache only. |

## Risks and limits

- The existing production dependency on Multer 1 emits an npm deprecation
  warning even though all audits report zero vulnerabilities. Upgrading that
  production API is outside this dev-toolchain-only task and needs a separate
  compatibility review.
- The local verification host used Node 24.6/npm 11.5.1. The selected Vitest,
  Vite, ESLint, and Serwist versions support the repository's Node 22.13+ CI
  contract, but CI remains the authoritative Node 22 execution.
- No deploy, production/shared migration, or external write was performed.
  Database mutation was limited to the destroyed disposable smoke database.
- No i18n key was added or changed.
