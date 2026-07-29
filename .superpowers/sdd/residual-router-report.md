# Residual Task B — React Router 8 / React 19 implementation report

## Status

**DONE**

- Branch: `codex/close-known-residual-risks-2026-07-29`
- Starting HEAD: `d7ee28f`
- Production/deployment actions: none
- Protected-file exception: `Dockerfile.frontend` only, including the
  controller-authorized same-layer Go cache cleanup described below.

## Implemented

### Dependency and runtime floor

- Replaced `react-router-dom` 6 with exact `react-router` 8.3.0.
- Upgraded React and React DOM to exact 19.2.7.
- Upgraded `lucide-react` to 1.27.0, whose peer range includes React 19.
- Upgraded React type packages to `@types/react` 19.2.17 and
  `@types/react-dom` 19.2.3.
- Raised the root and backend Node engine floor from 22.13.0 to 22.22.0 and
  updated both lockfile root records.
- Raised CI's pinned Node version to 22.22.0.

### Router migration

- Mechanically migrated all 100 frontend source/test Router consumers, mocks,
  `importActual` calls, and type imports from `react-router-dom` to
  `react-router`.
- No `RouterProvider` or `HydratedRouter` consumer exists, so no
  `react-router/dom` import was needed.
- Removed every obsolete `v7_startTransition` / `v7_relativeSplatPath`
  future prop.
- Updated Vite's `react-vendor` manual chunk entry to `react-router`.
- Retained `frontend/src/lib/safeNavigation*` and all navigation boundary
  checks unchanged.

### React 19 compatibility

- Added explicit `undefined` initial values and types to the Turnstile widget
  refs in `AdminTurnstileWidget.tsx` and `Login.tsx`.
- Updated the modal inert-focus test fixture from the React-18-era string
  attribute workaround to the React 19 boolean `inert` prop. Product modal
  focus logic was not weakened.

### Frontend image

- Pinned the frontend builder to `node:22.22-alpine`.
- Removed the obsolete `npm ci --legacy-peer-deps` bypass; the image now runs
  ordinary peer-enforced `npm ci`.
- The first full image build completed the Node/frontend build stage but
  exhausted Docker's storage while committing the unchanged xcaddy Go cache.
  Read-only evidence showed 19.68 GB of images, 15.32 GB reclaimable, and one
  1.776 GB stopped container belonging to this failed build.
- No global image/cache/volume prune was performed. The exact failed container
  `e7b681e8bf93...` was inspected and removed.
- With the controller's explicit narrow extension, the existing xcaddy `RUN`
  now executes `go clean -cache -modcache` after the binary is successfully
  built, in the same layer. `/usr/bin/caddy` and the runtime configuration are
  unchanged. The full rerun passed.

## TDD / compatibility RED → GREEN

1. Baseline production audit: **2 moderate Router vulnerabilities**,
   including GHSA-wrjc-x8rr-h8h6 and GHSA-337j-9hxr-rhxg. The isolated
   worktree initially had no installed test binary, so tests began after the
   clean dependency install.
2. Clean install and focused Router/auth tests: **123/123 PASS**.
3. First React 19 full suite: **2,537 passed / 1 failed**. The only failure was
   the modal inert fixture; React 19 correctly rejected `inert=""`.
4. Modal-focused rerun after the boolean fixture change: **10/10 PASS**.
5. Full frontend rerun: **123 files / 2,538 tests PASS**.
6. First production build found the stale Vite manual chunk entry
   `react-router-dom`; after changing it to `react-router`, the complete build
   passed.
7. First full Docker build found host Docker storage exhaustion after the
   frontend stage passed. After the authorized cache cleanup, the exact full
   image build passed.

## Verification

| Gate | Result |
|---|---|
| Focused Router/auth/admin/safe-navigation/Turnstile suite | PASS — 5 files, 123 tests |
| Modal React 19 compatibility suite | PASS — 10 tests |
| Complete frontend Vitest | PASS — 123 files, 2,538 tests |
| Frontend `tsc --noEmit` | PASS |
| Frontend production build | PASS — 6,666 modules transformed |
| Frontend ESLint | PASS |
| Frontend lockfile `npm ls --all --package-lock-only --json` | PASS — `problems: []`; no lockfile peer/invalid/extraneous problem |
| Clean Docker `npm ci` | PASS — peer-enforced install completed without force or legacy-peer bypass |
| Current shared-install `npm ls --all --json` | NON-BLOCKING LOCAL STATE — reports only `@emnapi/runtime@1.11.3` and `@img/sharp-wasm32@0.35.3` as extraneous platform-optional sharp/WASM artifacts; local `node_modules` was intentionally not mutated to beautify evidence |
| Resolved React tree | PASS — React/DOM 19.2.7, Router 8.3.0, lucide 1.27.0 |
| `npm audit --omit=dev --json` | PASS — 0 vulnerabilities at every severity |
| Forbidden Router advisory scan | PASS — all three requested GHSA IDs absent |
| Source/test `react-router-dom` scan | PASS — 0 occurrences |
| Obsolete Router future-flag scan | PASS — 0 occurrences |
| Strict i18n parity | PASS — 2,825 keys × 11 locales |
| i18n sector leak | PASS |
| Page identity checker tests | PASS — 3/3 |
| Authenticated page identity | PASS |
| API/navigation contract | PASS — 315 client calls / 393 backend routes |
| No-new-explicit-any | PASS against starting HEAD |
| Raw SQL tenant-scope check | PASS — 68 callsites, 10 exemptions |
| Upsert tenant-scope check | PASS — 6 callsites |
| Operational security gate | PASS — 130 tests plus static contract |
| Exact `Dockerfile.frontend` build | PASS |
| Final image | `neryth-router8-validation:d7ee28f`, `sha256:9c2b20d475b1...`, 60,012,405 bytes |
| Image Caddy verification | PASS — Caddy 2.11.4 and `dns.providers.cloudflare` |
| Image static SPA HTTP smoke | PASS — `/`, hashed JS asset, web manifest |
| Real-browser routing smoke | PASS — login → forgot-password → login; unauthenticated `/dashboard` → `/login` |

The browser smoke ran against the production Vite bundle without a backend.
The only console failure was the expected unavailable
`/api/branding/public` request; Router rendering and navigation remained
functional. The browser, preview server, and image smoke container were all
stopped. No owned listener or temporary container was left running.

## Files changed

- `frontend/package.json`, `frontend/package-lock.json`: React 19, Router 8,
  React 19 types, and React-19-compatible lucide dependency graph.
- `package.json`, `package-lock.json`, `backend/package.json`,
  `backend/package-lock.json`: Node 22.22 runtime floor.
- `.github/workflows/ci.yml`: CI Node 22.22.0 pin.
- `Dockerfile.frontend`: Node builder pin, peer-enforced install, and
  authorized same-layer Go cache cleanup.
- `frontend/vite.config.ts`: Router 8 vendor chunk entry.
- 100 files under `frontend/src/**`: mechanical source/test/mocking imports
  and obsolete future-prop removal.
- `frontend/src/components/admin/AdminTurnstileWidget.tsx`,
  `frontend/src/pages/Login.tsx`: explicit React 19 ref initialization.
- `frontend/src/components/Modal.test.tsx`: React 19 boolean inert fixture.
- `.superpowers/sdd/residual-router-report.md`: this report.

i18n keys added: none.

## Risks and follow-up

- The explicit Task B production audit is fully green. The dev-inclusive
  frontend audit still reports 15 high toolchain-only findings (Vitest
  coverage, ESLint, and PWA/Workbox chains). These were already assigned to
  the separate `residual-toolchain-brief.md` Task E and were not suppressed,
  overridden, or mixed into this production dependency uplift.
- The Vite build retains its existing warning for a chunk above 600 kB. This
  task did not enlarge or weaken the configured bundle gate.
- No backend business logic, tenant/facility isolation code, Prisma schema,
  Compose/Caddy configuration, `god-dashboard`, or production environment was
  touched.
