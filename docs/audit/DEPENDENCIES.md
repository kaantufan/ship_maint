# DEPENDENCIES

| | |
|---|---|
| Audit date | 2026-11-14 |
| Checkout | `audit/full-system-audit-20261114` @ `53d6ee9f` |
| Sources | each `package.json`, its `package-lock.json` (locked versions), `Dockerfile.*`, `docker-compose.prod.yml`, `.github/workflows/ci.yml`, installed `node_modules` metadata where present |
| Not done | `npm audit` / any vulnerability lookup (other agent). "Latest" version numbers are **not** asserted unless certain; "major behind" is stated only where the newer major is a known fact. `mobile/` and `zapier-integration/` have no `node_modules` installed here, so license data for them is **not checked**. |

---

## 1. Inventory by package

Seven independent npm projects, seven lockfiles, **no workspaces** (see `01_SYSTEM_ARCHITECTURE.md` ARCH-08).

| Package | Runtime deps | Dev deps | Engines | Lockfile | Key declared → locked versions |
|---|---|---|---|---|---|
| root `neryth` (tooling only) | 0 | 5 (`@axe-core/playwright`, `@eslint/js`, `@playwright/test ^1.60.0`, `concurrently`, `eslint ^10.4.0`) | node ≥22.13.0 | yes | `overrides: shell-quote 1.10.0` |
| `shared` (`@neryth/shared`) | 1 (`zod ^4.6.7`) | 2 (`typescript ^5.9.2`, `vitest 4.1.12`) | node ≥22.13.0 | yes | zod 4.6.7 |
| `backend` | 42 | 20 | node ≥22.13.0 | yes | express `^4.22.3` → 4.22.3; prisma/@prisma/client `^5.22.0` → 5.22.0; bullmq `^5.44.0` → 5.77.2; ioredis → 5.10.1; socket.io `^4.8.3` → 4.8.3; pg-boss `12.11.2` (exact); @langchain/* `^1.x`; puppeteer-core `25.15.0` (exact); @sparticuz/chromium `^143.0.4`; sharp `^0.35.5`; nodemailer `^10.1.7`; helmet 8.1.0; jsonwebtoken 9.0.3; bcryptjs 2.4.3; multer 2.5.0; @sentry/node 10.62.0; vitest 4.1.12; typescript 5.9.3; eslint `^10.4.0` |
| `frontend` | 30 | 24 | none declared | yes | react/react-dom `^18.2.0` → 18.3.1; vite `^7.3.7` → 7.3.7; react-router-dom `^7.18.0` → 7.18.2; zustand `^4.5.0` → 4.5.7; @tanstack/react-query `^5.17.19`; tailwindcss `^3.4.1` → 3.4.19; axios → 1.20.0; dexie 4.4.2; i18next 26.0.1; recharts 3.7.0; framer-motion 12.33.0; vitest 4.1.12; eslint `^9.39.5` |
| `god-dashboard` | 10 | 15 | none declared | yes | react `^18.3.1`; vite `^6.0.3` → 6.4.3; react-router-dom `^6.28.0` → 6.30.6; zustand `^5.0.1` → 5.0.12; recharts `^2.15.0`; tailwind 3.4.19 |
| `mobile` (`@neryth/mobile`) | 45 | 14 | node ≥22.13.0 | yes | expo `~57.0.31`; react-native `0.86.3`; react/react-dom `19.2.3`; typescript `~6.0.3`; expo-router 57.0.29; expo-sqlite 57.0.4; zustand `^5.0.8`; `@noble/ed25519 2.3.0` |
| `zapier-integration` | 1 (`zapier-platform-core 19.1.0`) | 0 | none | yes | `overrides: form-data 4.0.6` |

Runtime baseline (`Dockerfile.*`, `ci.yml`): **Node 22.13.0** (alpine, digest-pinned), TypeScript 5.9 (backend/frontend/shared), PostgreSQL 16 + pgvector 0.8.1, Redis 7, Caddy 2.11.4, ClamAV 1.4.5.

---

## 2. Outdated, end-of-life or notable declared versions

Statements are limited to what is certain from the declared version.

| Item | Declared | Why it matters |
|---|---|---|
| **Express 4** (`backend`) | `^4.22.3` (locked 4.22.3) | Express 5 has been the current major since 2024–25. 4.x still receives patches here (4.22.x is recent), but the whole middleware stack (`express-validator`, `multer`, `cookie-parser`, `@bull-board/express`, `@types/express ^4.17`) is built for 4; migration is a deliberate M-sized job (async error handling and path-matching changes). |
| **Prisma 5** | `prisma`/`@prisma/client ^5.22.0` | At least one major behind (Prisma 6 exists). Generated client uses `previewFeatures = ["postgresqlExtensions"]` and `Unsupported("vector(1536)")` columns with raw SQL for vectors; the custom `$extends` tenant layer in `config/tenantPrisma.ts` is tightly coupled to 5.x client extension internals — a major bump needs a regression pass on tenant scoping. Also `prisma` (the CLI) is in `dependencies`, needed at runtime for `migrate deploy`, which keeps the CLI and its engines in the production image. |
| **React 18** (`frontend`, `god-dashboard`) | `^18.2.0` / `^18.3.1` (locked 18.3.1) | React 19 is current and already used by `mobile` (19.2.3). `frontend` additionally declares `react-is ^19.2.4` next to React 18 (mismatched). |
| **Tailwind CSS 3** | `^3.4.1` / `^3.4.16` | v4 is a different engine/config; both web apps are one major behind. |
| **Node 22.13.0 (Docker + CI)** | exact, digest-pinned | Node 22 is an LTS line (maintenance phase), supported into 2027, but **22.13.0 is an early-2025 patch release**; because both `FROM` lines are digest-pinned there is no automatic uptake of later 22.x security patches. Needs periodic manual digest bumps. |
| **PostgreSQL 16** | `pgvector/pgvector:0.8.1-pg16` | Supported (community EOL Nov 2028). A tested 15→16 transition exists (`scripts/upgrade-postgres-major.sh`). |
| **Redis 7** | `redis:7-alpine` (floating tag) | Not digest-pinned, so rebuilds can change the image silently. |
| `bcryptjs` | `^2.4.3` (locked 2.4.3) | Pure-JS bcrypt; works, but it is slower than native and blocks the event loop at `BCRYPT_ROUNDS=12` under login bursts (rate limits cap this). Not an EOL finding. |
| **TypeScript 6.0.3 in `mobile`** vs 5.9.x elsewhere | | Different compiler major across packages that share `@neryth/shared` sources (mobile compiles shared types). |
| `crypto-js ^4.2.0`, `mathjs ^12.0.0` (`backend`) | | **No import found in `backend/src`, `scripts`, `prisma`** (heuristic scan of tracked sources). Candidates for removal (attack surface/install size). |
| `@types/sharp ^0.31.1` (backend dev) | | `sharp` ships its own types; this is a stale stub. |
| `eslint` split | backend/root `^10.4.0`; frontend/mobile `^9.x` | Root cause of `npm ci --legacy-peer-deps` in `Dockerfile.frontend` (the comment there still references ESLint 10 for the frontend, which now uses 9.39.5). |
| Expo SDK 57 / React Native 0.86 | pinned `~57.x`, `0.86.3` | Pinned to the SDK's own dependency map, validated by `expo-doctor@1.20.1`; fast-moving; `mobile/patches/` (patch-package) and `mobile/vendor/image-size` (vendored) are local forks to maintain. |
| **Mobile audit exceptions expiring** | `docs/mobile-v1/security/dependency-exceptions.json` | `deepmerge` (GHSA-gcqx-w48m-w2h4, low; expires 2027-01-31) and `glob` (GHSA-3g3m-2fjr-6pw4, moderate; expires 2027-01-05) are accepted tooling-only exceptions with hard expiry dates; CI validates them (`validate-npm-audit-exception.mjs`). Re-evaluate before January 2027. |

---

## 3. Duplicated libraries with diverging versions

(Declared ranges, direct dependencies only.)

| Library | Versions by package |
|---|---|
| react / react-dom | frontend `^18.2.0`, god-dashboard `^18.3.1`, **mobile `19.2.3`** |
| zustand | frontend **`^4.5.0`**, god-dashboard `^5.0.1`, mobile `^5.0.8` |
| react-router-dom | frontend **`^7.18.0`**, god-dashboard `^6.28.0` |
| recharts | frontend **`^3.7.0`**, god-dashboard `^2.15.0` |
| vite | frontend `^7.3.7`, **god-dashboard `^6.0.3`**, mobile `^7.3.7` (design preview) |
| date-fns | frontend `^3.3.1`, god-dashboard `^4.1.0` |
| axios | frontend `^1.6.7`, god-dashboard `^1.19.0` |
| typescript | backend `^5.9.3`, shared `^5.9.2`, god-dashboard `^5.6.3`, **frontend `^5.3.3`**, **mobile `~6.0.3`** |
| eslint / @eslint/js | root+backend `^10`, frontend+mobile `^9` |
| @tanstack/react-query | frontend `^5.17.19`, god-dashboard `^5.62.0`, mobile `^5.90.20` |
| i18next / react-i18next / react-hook-form | frontend and mobile differ only in minor ranges |
| sharp | backend `^0.35.5` (runtime), frontend `^0.35.4` (**dev**, build tooling) |
| @types/node | backend `^22.13.0`, mobile `^24.3.0` |
| zod | shared `^4.6.7`, mobile `^4.6.7`; frontend overrides to `4.6.7`; backend resolves 4.6.7 (LangChain 1.x line) — consistent after the Oct-2026 upgrade |
| uuid | backend and mobile override to 11.1.1 |
| Two PDF/Chromium stacks (backend) | `puppeteer-core 25.15.0` + `@sparticuz/chromium ^143` **and** Alpine `chromium` apk package in `Dockerfile.backend`; `pdfGenerator.ts` prefers the system binary and falls back to the packaged serverless one — the packaged Chromium is dead weight in the Alpine image. |

Misplaced/mis-scoped:

| Item | Where | Finding |
|---|---|---|
| `bullmq`, `ioredis`, `mathjs ^15.2.0`, `simple-statistics` at the repo root | **`origin/main`** root `package.json` (`dependencies`) | Present on `main` (stale); **already removed on the audit HEAD**, and `scripts/root-dependency-boundary.test.cjs` now enforces it (bullmq/ioredis/mathjs belong to `backend`; the root uses `ioredis` only embedded in one acceptance script). `main`'s root `mathjs ^15` also diverged from backend's `^12`. |
| `jsdom ^29.1.1`, `@testing-library/dom ^10.4.1` | `frontend` **`dependencies`** | Test-only libraries installed in the production-build dependency set (not bundled, but installed in the Docker build stage and counted as runtime by tooling). Also unreferenced: `@sentry/browser`, `workbox-window`, `react-is` (verify before removal; `@sentry/react` and `vite-plugin-pwa` may cover them). |
| `msw` (frontend dev) | | No reference found in `frontend/src`, `scripts`, configs. |
| `prisma` CLI | backend `dependencies` | Intentional (runtime `migrate deploy`). |
| `@neryth/shared` | backend, mobile (`file:../shared`) | Frontend uses `COPY shared/` in Docker but does not declare it. |

---

## 4. `overrides` in use

| Package | Override | Reason (from commit subjects; GHSA IDs not enumerated here) |
|---|---|---|
| root | `shell-quote 1.10.0` | transitive pin for tooling (`concurrently`). |
| shared | `source-map-js 1.2.2`; `vitest → vite ^7.3.7, rollup 4.62.2` | dev-chain advisories (`5a50224f`). |
| backend | `@xmldom/xmldom 0.8.15`, `body-parser@1 1.20.9`, `body-parser@2 2.4.0`, `dompurify 3.4.17`, `follow-redirects 1.16.2`, `ip-address 10.7.4`, `js-yaml 4.3.2`, `langsmith 0.11.0`, `nanoid 3.3.18`, `proxy-addr 2.0.8`, `qs 6.16.1`, `source-map-js 1.2.2`, `undici@7 7.30.1`, `uuid ^11.1.1`, `vitest → vite ^7.3.7 / rollup 4.62.2` | Production/dev advisories fixed by pinning transitive versions (`e8e272b6`, `49d15e61`, `4c97ec70`); `uuid` consolidation; Express 4's `body-parser@1` pinned to the patched 1.x. 15 hand-maintained pins = ongoing maintenance debt. |
| frontend | `js-yaml 4.3.2`, `nanoid 3.3.18`, `serialize-javascript >=7.0.5`, `vitest → vite ^7.3.7`, `follow-redirects 1.16.2`, `source-map-js 1.2.2`, `undici@7 7.30.1`, `fast-uri 3.1.9`, `postcss-selector-parser 6.1.5`, `zod 4.6.7` | `b96ee35c`, `18c29699` (production + dev advisories). |
| god-dashboard | `follow-redirects 1.16.2`, `vitest → vite $vite` | `e22b51a6`, `4c97ec70`; package that may not ship (ARCH-07). |
| mobile | `image-size $image-size`, `js-yaml@^3 3.15.2`, `js-yaml@^4 4.3.2`, `uuid 11.1.1`, `query-string → decode-uri-component 0.5.1`, `shell-quote 1.11.0`, `source-map-js 1.2.2`, `node-forge 1.4.2`, `@expo/cli → zod $zod` | `2c9f7c50`, `932bcb53`, `5260368c`, `a6eac202`, `e8d32236`; plus `patch-package` patches and a vendored `image-size`. |
| zapier | `form-data 4.0.6` | advisory pin. |

Observation: `.github/dependabot.yml` only watches `github-actions`; all npm advisories are handled by hand-written overrides.

---

## 5. Heavyweight client dependencies

| Package | Dep | Concern |
|---|---|---|
| `frontend` | `framer-motion ^12` (bundle ~tens of KB gz when used broadly), `recharts ^3` (charting + d3 sub-deps), `react-arborist`, `react-joyride ^3`, `@phosphor-icons/react` (icon set: tree-shake dependent), `dexie`, `socket.io-client`, `i18next` + the English locale JSON (≈155 KB, statically bundled; the other 10 locales, 160–230 KB each, are loaded on demand by a custom i18next backend in `src/i18n/index.ts`), `@sentry/react`, `@fontsource/inter` | The SPA is lazy-routed (`React.lazy` per page) but eager-loads `Login`, `Register`, `NotFound`; the bundled English resources and the PWA precache (`**/*.{js,css,svg,png,woff,woff2}`) mean first-install download is large. Bundle size was **not measured** in this audit (no build run). |
| `backend` image | `chromium` apk + `@sparticuz/chromium` + `sharp` + `@langchain/*` + `mammoth` + `pdf-parse` | Largest contributors to the image and memory footprint (PDF rendering runs Chromium in-process; commit `c431e992` caps concurrent renders). |
| `mobile` | Expo SDK 57 + 20 `expo-*` modules, `react-native-reanimated 4.5.1`, `react-native-worklets`, `expo-sqlite` (SQLCipher), `react-native-svg`, `react-native-view-shot` | Standard RN footprint; bundled-asset policy enforced by `scripts/verify-bundled-assets.cjs`; SBOM generated in CI. |
| `god-dashboard` | `recharts ^2`, `lucide-react ^0.468`, `date-fns ^4` | Duplicates the main SPA's charting stack at a different major. |

---

## 6. Licenses

Method: read the `license` field of every `package.json` under each installed `node_modules` (local macOS install of this checkout; platform-specific optional packages therefore show `darwin` variants — the production Alpine image will contain the `linuxmusl` equivalents under the same licenses). **No GPL/AGPL/SSPL/BUSL package was found as a sole license in any checked tree.**

| Tree | Packages | Dominant | Items to flag |
|---|---|---|---|
| backend (709) | MIT 488, Apache-2.0 151, ISC 29, BSD 28 | permissive | `@img/sharp-libvips-*` and `@img/sharp-wasm32` — **LGPL-3.0-or-later** (libvips binaries shipped through `sharp`, a *runtime* dependency of backend → inside the production image; acceptable when dynamically linked and not modified, but requires attribution/relinking-notice diligence in a proprietary SaaS); `jszip 3.10.1` — `(MIT OR GPL-3.0-or-later)` dual (choose MIT); `dompurify 3.4.17` — `(MPL-2.0 OR Apache-2.0)` (choose Apache); `@neryth/shared` has no `license` field (private). |
| frontend (749) | MIT 642, ISC 41, Apache-2.0 28 | permissive | `sharp` libvips LGPL as above (dev dependency — not shipped); `argparse` Python-2.0; `caniuse-lite` CC-BY-4.0; `@fontsource/inter` OFL-1.1 (font license — shipped; OFL requires keeping license text with the font; `scripts/landing/font-licenses/` exists for the landing). |
| god-dashboard (261), shared (44) | MIT/ISC/Apache/BSD | permissive | none. |
| root (102) | MIT 68, Apache-2.0 15 | | `axe-core`, `@axe-core/playwright` — **MPL-2.0** (dev only, not shipped); `spawn-command` — license `UNKNOWN`(dev only, via `concurrently`). |
| mobile, zapier-integration | — | | **Not checked** (no `node_modules`; lockfile contains license data only where npm recorded it — not parsed). |

Repository itself: no `LICENSE` file at the root; `zapier-integration/package.json` declares `"license": "MIT"` for the connector. The product's own licensing statement is **unknown — not determinable from repo**.

---

## 7. Docker base images and system packages

| Image | Reference | Pinning | Notes |
|---|---|---|---|
| Node (backend & frontend builder) | `node:22.13.0-alpine@sha256:f2dc6eea95f787e25f173ba9904c9d0647ab2506178c7b5b7c5a3d02bc4af145` | digest | Alpine release implied by the tag, not declared; patch level early-2025. |
| Caddy builder | `caddy:2.11.4-builder@sha256:c7ae80243a53…` | digest | `xcaddy build --with github.com/caddy-dns/cloudflare@v0.2.4` — pulls Go modules at build time from the network (not hash-pinned beyond the module version / go.sum of the plugin). |
| Caddy runtime | `caddy:2.11.4-alpine@sha256:5f5c8640aae0…` | digest | CMD `caddy run`. |
| PostgreSQL + pgvector | `pgvector/pgvector:0.8.1-pg16@sha256:33198da2828a…` | digest | Same digest in compose and CI. |
| Redis | `redis:7-alpine` | **tag only** | |
| ClamAV | `clamav/clamav:1.4.5-debian13-slim@sha256:c730bead5fe7…` | digest | signatures update via freshclam in-container. |
| Dev compose | `ankane/pgvector:pg16`, `redis:7-alpine`, `ollama/ollama:latest` | tag only | dev only; `ankane/pgvector` is the legacy image name. |
| CI runners | `ubuntu-24.04` | pinned OS | commit `940eb7c4`. |

System packages installed in the **production backend image** (`apk add`): `dumb-init`, `openssl`, `chromium`, `nss`, `freetype`, `freetype-dev`, `harfbuzz`, `ca-certificates`, `ttf-freefont` (no version pins, resolved from Alpine at build time; `freetype-dev` is a build header package that does not belong in a runtime image). Builder stage: `openssl`. No `USER` change for the Caddy image (stock). Production host packages: see `INFRASTRUCTURE.md` §6.

---

## 8. GitHub Actions and CI tooling versions

| Action / tool | Pin | Comment tag |
|---|---|---|
| `actions/checkout` | `3d3c42e5…` | `releases/v7.0.1` |
| `actions/setup-node` | `82076278…` | `releases/v7.0.0` |
| `actions/upload-artifact` | `043fb46d…` | `releases/v7.0.1` |
| `aquasecurity/trivy-action` | `ed142fd0…` | `v0.36.0` |
| `grafana/setup-k6-action` | `db07bd97…` | `v1.2.1` (k6 `2.1.0` parser) |
| `expo-doctor` | `npx --yes expo-doctor@1.20.1` | (fetched unpinned-by-hash at run time) |
| Node in CI | `22.13.0` | |

All actions are SHA-pinned (good). Open Dependabot branches target newer versions that are **not merged**: `setup-node 7.1.0`, `upload-artifact 7.0.2`, `setup-k6-action 1.3.0` (`origin/dependabot/github_actions/*`, none merged into HEAD). Dependabot ecosystem coverage: `github-actions` only; weekly; `open-pull-requests-limit: 5`. No Docker or npm ecosystem entries. `npx --yes` in CI and `curl … | sudo bash` text in `restore-offsite.sh` (rclone install hint) are supply-chain notes for the security audit.

---

## 9. External SaaS and third-party services

| Service | Purpose | Status per repo |
|---|---|---|
| Cloudflare (DNS, proxy/WAF/CDN, Turnstile, API for DNS-01 and cache purge) | Edge, TLS challenge, bot protection | Active (Caddy trusts only Cloudflare ranges) |
| Let's Encrypt (via Caddy ACME) | Certificates | Active |
| Hostinger (VPS) | Hosting | Active per `AGENTS.md`; DataHost = retired origin |
| GitHub (repo, Actions, Dependabot) | SCM/CI | Active; hosted CI had an account-billing failure on 2026-08-20 (status now unknown) |
| OpenAI (`gpt-4o-mini`, `text-embedding-3-small`) | Chat, RAG embeddings | Active, prepaid balance; Anthropic and Ollama optional |
| Sentry | Error tracking (backend + browser) | Optional DSN |
| Gmail SMTP | Transactional email (pilot path) | Active; app-password based |
| SendGrid | Invitation SMTP + event webhook | Implemented, **disabled** |
| Backblaze B2 (+ rclone) | Immutable off-site backups | `b2` mode only; in `owner-mac-pull` mode not written; legacy objects exist |
| Owner Mac (macOS LaunchAgent) | Off-site backup copy and recovery key | Active in zero-cost mode |
| Apple APNs / Google FCM | Mobile push | Implemented, `MOBILE_PUSH_ENABLED=false` default |
| Expo EAS | Mobile builds/signing | Configured (`eas.json`) |
| Paddle | Subscription billing / merchant of record | Readiness code only; checkout closed (`PADDLE_ENVIRONMENT=disabled`) |
| Zapier | Third-party automation | Private beta connector |
| WhatsApp Business (Meta) | Messaging | Env vars wired; usage not verified |
| Uptime heartbeat service (unnamed) | Independent uptime | Required by installer; vendor not named in repo |
| Gravatar | Avatar images | Allowed by backend CSP `img-src` |
| Google Fonts, jsDelivr | PWA runtime-cache rules in `vite.config.ts` | Dead rules (Caddy CSP forbids them) |
| `neryth.io` (logo URL) | Bull Board branding image | Only referenced in `utils/bullboard.ts`; a different domain than the product's — confirm ownership |
| Docker Hub / npm registry / Go proxy / Alpine mirrors | Build supply chain | Active at build time on the production host |
| Aqua Trivy, Grafana k6 | CI scanners | Active in CI |

---

## 10. Vulnerability scan results — see 02_SECURITY_AUDIT.md

*Placeholder. `npm audit` / Trivy results are owned by the security audit and intentionally not duplicated here.*
