# AGENTS.md — Neryth (Codex operating guide)

> This is the instruction file for AI coding agents (Codex, and compatible tools) working in this repo.
> It is the **source of truth for how to build, test, and change Neryth safely.** Read it fully before editing.
> Human-oriented deep-dives live in `CLAUDE.md` and the `docs/` tree; this file is the operational contract.
> Last refreshed: 2026-10-04 · Production host: Hostinger VPS 1882252.

---

## 1. What Neryth is

Neryth is a **multi-tenant, multi-sector CMMS** (Computerized Maintenance Management System) SaaS platform.

- **Multi-tenant:** many companies share one deployment; every row is scoped to a `companyId`.
- **Multi-sector, per facility:** a company has one or more **facilities**, and **each facility** is assigned one of 11 industry sectors. Features, terminology, and modules are gated per facility's sector — not per company.
- **Software-only:** no hardware/sensors. All physical measurements (running hours, mileage, temperature) are entered manually by technicians.
- **AI-assisted:** OpenAI-backed chatbots (help / manual / maintenance) and predictive-maintenance features via pgvector RAG.

**11 sectors:** Default (base), Maritime, Aviation, Manufacturing, Facility Management, Transportation, Energy, Telecommunications, Agriculture, Construction, Water & Wastewater.

**6 RBAC roles (deny-by-default):** `SUPER_ADMIN > ADMIN > MANAGER > TECHNICIAN > VIEWER > REQUESTER`.

---

## 2. Tech stack (verified versions)

**Backend** (`backend/`, package `@neryth/backend`, Node ≥22.13 / CI on Node 22.13):
- TypeScript 5.9, Express 4.18, Prisma 5.9 / `@prisma/client` 5.22, PostgreSQL 16 + **pgvector**
- Redis 7 via ioredis; queues via **BullMQ 5** + pg-boss; realtime via socket.io 4
- AI/RAG: LangChain (`langchain` + `@langchain/openai|anthropic|ollama|core`); **default provider OpenAI** (`gpt-4o-mini` chat + `text-embedding-3-small`, **1536-dim**), configurable in `backend/src/config/aiConfig.ts`
- Auth: JWT + refresh tokens, bcryptjs, RBAC middleware, TOTP 2FA (otplib)
- Sentry, helmet, express-rate-limit, multer, sharp, puppeteer-core + `@sparticuz/chromium` (PDF), nodemailer, `@aws-sdk/client-s3`, winston
- Tests: **Vitest 3**

**Frontend** (`frontend/`, package `@neryth/frontend`):
- React 18, **Vite 7**, TypeScript 5.3, Tailwind 3.4
- State: Zustand 4.5; server state: TanStack Query 5 (+ TanStack Table 8)
- Routing react-router-dom 6, axios, socket.io-client, recharts 3, framer-motion 12, react-hook-form 7
- Offline/PWA: dexie 4 + vite-plugin-pwa 1
- **i18n: i18next 26 + react-i18next 17 + i18next-browser-languagedetector 8 — 11 languages**
- Tests: Vitest 3 + @testing-library/react + msw 2 + happy-dom/jsdom

**Infra:** Docker Compose (`docker-compose.yml` dev, `docker-compose.prod.yml` prod), Caddy reverse proxy (`Caddyfile`), self-hosted Postgres reached over an SSH tunnel in local dev.

---

## 3. Repository layout

| Path | What it is |
|---|---|
| `backend/` | Express + Prisma API server. See §5. |
| `frontend/` | React + Vite SPA. See §6. |
| `god-dashboard/` | **Isolated** super-admin dashboard app (own `package.json` + `CLAUDE.md`). **Do not edit** — see §10. |
| `landing_page/`, `mobile/`, `zapier-integration/` | Separate satellite apps/packages. |
| `shared/` | Code/types shared between apps (`shared/types/`). |
| `scripts/` | Repo-level ops scripts: `deploy.sh`, `db-tunnel.sh`, `monitor.sh`, `backup.sh`, `i18n-leak-check.cjs`, `check-i18n-parity.js`, sector/scope checks. |
| `docs/` | Docs tree: `plans/`, `audits/`, `specs/`, `blueprints/`, `reports/`, `marketing/`, `ui-mockups/`, etc. |
| `tests/` | Root **Playwright** e2e suite (`tests/e2e/*.spec.ts`, `playwright.config.ts`). |
| `stress-test/` | k6-style load scripts (`01-smoke` … `06-multi-tenant`, `run-all.sh`). |
| `.github/workflows/ci.yml` | CI pipeline (see §11). |
| `.claude/`, `.codex/`, `.agents/` | AI-tool configs (agents, commands, hooks, MCP servers). |
| `memory/`, `reports/`, `backups/` | Working memory, generated reports, DB backups. |

Root `package.json` (name `neryth`) is **not** an npm-workspaces monorepo; it orchestrates the sub-apps via `--prefix` + `concurrently`.

---

## 4. Setup, run, build, test

**Install everything:**
```bash
npm run install:all        # root + backend + frontend
```

**Environment files (never commit real secrets):**
- `backend/.env` — copy from `backend/.env.example`. Key vars: `DATABASE_URL`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `PORT`, `NODE_ENV`, `APP_URL`, `APP_DOMAIN`, `ALLOWED_ORIGINS`, `OPENAI_API_KEY`, upload/storage vars.
- Root `.env.claude` (optional, for tooling) — copy from `.env.claude.example`: `NERYTH_DATABASE_URL`, `NERYTH_DB_*` tunnel vars, `OPENAI_API_KEY`, `OPENAI_CHAT_MODEL`, `OPENAI_EMBEDDING_MODEL`, `GITHUB_TOKEN`.
- Prod uses `.env` from `.env.production.example`.

**Local Postgres over SSH tunnel** (the app expects Postgres on `localhost:5433`):
```bash
ssh -fN -L 5433:localhost:5432 neryth-hostinger  # use the verified Hostinger alias — see §12
pkill -f "5433:localhost:5432"            # close tunnel
```

**Run dev (both apps):**
```bash
npm run dev                # concurrently: backend (ts-node-dev) + frontend (vite)
npm run dev:backend        # backend only
npm run dev:frontend       # frontend only
```

**Backend commands** (run in `backend/`):
| Purpose | Command |
|---|---|
| Dev server | `npm run dev` |
| Typecheck | `npx tsc --noEmit` |
| Build | `npm run build` (`tsc`) |
| Test | `npm test` (`vitest run`) · `npm run test:coverage` |
| Lint | `npm run lint` (`eslint src --ext .ts`) |
| Prisma client | `npm run db:generate` |
| Migrate (dev) | `npm run db:migrate` (`prisma migrate dev`) |
| Migrate (deploy) | `npm run db:migrate:deploy` (`prisma migrate deploy`) |
| Seed | `npm run db:seed` |
| Security self-check | `npm run verify:security` |

**Frontend commands** (run in `frontend/`):
| Purpose | Command |
|---|---|
| Dev server | `npm run dev` |
| Typecheck + build | `npm run build` (`tsc && vite build`) |
| Test | `npm test` (`vitest run`) · `npm run test:coverage` |
| Lint | `npm run lint` (`eslint src --ext .ts,.tsx`) |

**Repo-level quality checks** (must pass — mirrored in CI):
```bash
npm run check:i18n-leak                        # no sector-specific i18n leaks
node scripts/check-i18n-parity.js --strict     # locale parity (see §9)
npm run check:raw-sql                          # raw SQL must stay tenant-scoped
npm run check:upsert                           # upserts must stay tenant-scoped
```

**Definition of green** before you consider a change done:
`tsc --noEmit` clean · `vite build` ok · `vitest run` all pass · lint clean · i18n parity + leak clean · relevant scope checks clean.

---

## 5. Backend structure & the middleware chain

`backend/src/`:
- `index.ts` — app bootstrap + middleware wiring.
- `routes/` (~60) — one file per module, mounted under `/api` (`routes/index.ts`).
- `services/` (~58) — business logic; `services/ai/` (RAG/chat/embeddings), `services/reporting/`.
- `middleware/` (~24) — tenant/facility/auth/RBAC/validation chain.
- `config/` (~13) — `database.ts`, `tenantPrisma.ts`, `rbac.ts`, `sectorPresets.ts`, `aiConfig.ts`, `cache.ts`, `logger.ts`, `sentry.ts`, `email.ts`.
- `workers/` (BullMQ: document/email/pdf/prediction), `socket/`, `queues/`, `utils/`, `__tests__/`.

**Middleware order (as wired in `index.ts`):**
```
request-id → helmet → cspNonce → cors → body/cookie parsers
→ enforceJsonContentType → validatePayloadStructure → sanitizeInput
→ normalizeErrorResponse → resolveTenant → csrfTokenSetter → csrfProtection
→ auditMiddleware → rate limiters → routes(/api)
```
Route-level guards compose on top: `authenticate → facilityResolver → checkFacilityFeature → requireRole → validateInput → handler → auditLog`.

**File conventions:**
- Routes `backend/src/routes/{module}.ts` · Services `backend/src/services/{module}Service.ts` · AI services `backend/src/services/ai/{module}.ts` · Tests `backend/src/**/{name}.test.ts`.

---

## 6. Frontend structure

`frontend/src/`:
- `pages/` (~45) route pages · `components/` (~136, incl. `chat/`, `measurements/`, `ui/`) · `services/` (~36 API clients) · `hooks/` (~20) · `store/` (~9 Zustand) · `lib/` (~8) · `i18n/` (config + 11 locales) · `db/` (dexie offline) · `__tests__/`.
- API calls go through **TanStack Query** hooks; global state through **Zustand** stores; shared types from `shared/types/`. No circular imports.

**File conventions:**
- Pages `frontend/src/pages/{PageName}.tsx` · Components `frontend/src/components/{Component}.tsx` · Chat `frontend/src/components/chat/{Component}.tsx` · Locales `frontend/src/i18n/locales/{lang}.json`.

---

## 7. Architecture invariants — DO NOT VIOLATE

These are ship-blockers. A change that breaks any of them is wrong even if it compiles and tests pass.

1. **Tenant isolation.** Every DB query must go through the tenant-scoped Prisma client (`req.tenantPrisma` / `config/tenantPrisma.ts`). **Never** use a raw/global `prisma` client for tenant data. Cross-tenant reads/writes are the #1 forbidden bug. `npm run check:raw-sql` and `check:upsert` enforce scoping — keep them green.
2. **Facility isolation.** Non-admin users only access data in their **assigned** facilities. RAG/vector queries must filter by **both** `companyId` AND `facilityId`. Cross-facility leaks are ship-blockers.
3. **RBAC, deny-by-default.** Respect the 6-role hierarchy. Notably: REQUESTER can't see costs or technician assignments; VIEWER has no writes anywhere; TECHNICIAN can't modify PM schedules or approve WOs; MANAGER can't change company settings/billing; ADMIN can't cross tenants; only SUPER_ADMIN manages sectors/feature flags. No self-role-elevation. Facility creation is ADMIN-only.
4. **Feature gating is per facility's sector.** Backend: `checkFacilityFeature()` middleware. Frontend: `useFacilityFeatures()` hook / `RequireFeature` guard. Don't hardcode sector assumptions.
5. **Error contract.** All API errors: `{ "error": { "code": "ERROR_CODE", "message": "Human readable message" } }`.
6. **i18n parity (see §9).** Every user-facing string comes from i18n — no hardcoded UI literals. Every key must exist in **all** locales; the strict parity gate must stay green.

---

## 8. Database & migrations

- Schema: `backend/prisma/schema.prisma` — **60 models**, provider postgresql, pgvector for embeddings.
- Migrations: `backend/prisma/migrations/` currently holds a **single squashed idempotent baseline** `20260710120000_v76_baseline` (the incremental history was intentionally squashed for V7.6). `migration_lock.toml` is present and must stay.
- To add a schema change: edit `schema.prisma`, then `npm run db:migrate` (dev) to create a new migration on top of the baseline. Do **not** rewrite or delete the baseline. In prod/CI, migrations apply via `prisma migrate deploy`.
- `prisma/seed.ts` seeds demo data; `prisma/data-migration.ts` holds one-off data moves.

---

## 9. i18n workflow (11 languages — kept at full parity)

- Locales: `frontend/src/i18n/locales/{en,tr,de,es,fr,ja,ko,pt,ru,zh,ar}.json` — **all at the same key set (currently 2213 leaf keys).**
- Config: `frontend/src/i18n/index.ts`. `SUPPORTED_LANGUAGES` registers **10** (ar is present/translated but excluded from the picker pending RTL layout work). `en` is the base/fallback; `tr` is the owner's language (translation quality is critical).
- **Adding/changing a key:**
  1. Add it to `en.json` (base) with real English copy — never a key-name echo like `"Delete Title"`.
  2. Add the same key to **all** other locales with a proper translation (keep placeholders like `{{count}}`, `{name}`, `<strong>` verbatim; keep acronyms/units/brand terms — SLA, OEE, PDF, IMO, kg, Neryth — unchanged).
  3. Reference it in code with `t('namespace.key')`.
- **Gates (all must pass):**
  - `frontend/src/__tests__/i18n-parity.test.ts` — locales mirror en.json.
  - `frontend/src/__tests__/i18n-keys-exist.test.ts` — every literal `t('...')` key in code exists in en.json.
  - `node scripts/check-i18n-parity.js --strict` — CI's strict check (missing/extra/empty across the active locales).
  - `npm run check:i18n-leak` — no sector-specific string leaks.
- Helpers: `lib/format.ts` (locale-aware number/currency/percent/filesize), `lib/dateLocale.ts` (date-fns locales for all 11 languages).

---

## 10. Things to NOT touch

The `.claude/hooks/pre-tool-use.sh` hook actively blocks edits to some of these.

- `docker-compose.yml`, `docker-compose.prod.yml`, `Dockerfile.*`, `Caddyfile*` — infrastructure, stable.
- `backend/src/middleware/tenantResolver.ts` — core tenant isolation.
- Test infrastructure: `backend/vitest.config.ts`, `frontend/vitest.config.ts`, `frontend/src/test/setup.ts`, shared test helpers.
- **`god-dashboard/`** — fully isolated admin tenant with its own `CLAUDE.md`; off-limits.
- The Prisma **baseline migration** `20260710120000_v76_baseline` and `migration_lock.toml`.

If a change genuinely requires touching one of these, call it out explicitly and explain why before doing it.

---

## 11. CI gates (`.github/workflows/ci.yml`, Node 22.13)

Jobs that must pass on PR → `main`:
- **lint-and-typecheck** — eslint + `tsc --noEmit` (both apps).
- **test-backend** — prisma migrate + schema sync + `vitest run` + coverage.
- **frontend-test** — the complete `vitest run` suite.
- **build** — full build.
- **docker** — docker image build.
- **security-scan** — `npm audit` (high+), Trivy, raw-SQL tenant-scope lint.
- **i18n-parity** — `node scripts/check-i18n-parity.js --strict` (fails on missing/extra/empty).

E2E (Playwright, `tests/e2e/`) and load (k6, `stress-test/`) are run out-of-band for release validation.
Run the canonical E2E gate from the repository root with `npm run test:e2e`; the root `playwright.config.ts` limits collection to `tests/e2e/`.

---

## 12. Deploy & server access

**Production server** (full detail is in the persisted SSH memory record):
- Hostinger VPS **1882252**, host `186.240.150.172` (`srv1882252.hstgr.cloud`), deploy user `nerythdeploy`, **publickey-only**.
- **Connect via `ssh neryth-hostinger`**, with its dedicated pinned known-hosts file and strict host-key verification. The old `neryth` alias still targets retired DataHost infrastructure; do not use it.
- Repo on server: `/home/nerythdeploy/neryth`, owned by UID 1000 (`nerythdeploy`), compose file `docker-compose.prod.yml`. Run Git and deployment as the deploy owner.
- Git remote: `origin` → GitHub `KaanTufan/ship_maint` (repo directory remains `neryth`). Any old `neryth-server` remote pointing to DataHost is obsolete and must not be used.

**Deploy** (`scripts/deploy.sh`, runs **on the server**):
1. Requires `.env` (from `.env.production.example`).
2. Requires `--expected-sha <full-commit-sha>`; fetches the requested `--branch` (default: current branch), verifies the remote SHA, and fast-forwards only.
3. Takes and validates a pre-deploy backup unless `--skip-backup` is explicitly used after a verified backup.
4. Builds images without cache, applies `prisma migrate deploy` through a one-off owner-credential container, and **never runs the development/demo seed**.
5. Replaces services without a full-stack `down`, verifies health with `monitor.sh`, records the deployed SHA, reconciles cron jobs, and automatically rolls back to the prior image set on failure.

> Deploy only a commit that passed the release gates, using its exact branch and immutable SHA. `main` is not implicitly selected or required by the script.

---

## 13. Coding conventions

- **Language:** all code, comments, commits in **English**. UI strings default English, translated via i18n (Turkish quality is critical — the owner is a Turkish speaker).
- **Match surrounding code:** naming, comment density, and idioms of the file you're editing.
- **Commits:** conventional-commit style (`feat(scope):`, `fix(scope):`, `refactor(scope):`, `docs(scope):`). Branch off, don't commit straight to `main`.
- **Imports:** no circular imports; shared types in `shared/types/`; frontend data via TanStack Query hooks; state via Zustand.
- **Zero-error tolerance:** don't leave a task with a failing typecheck, build, test, or lint.

---

## 14. Where to read more

- `CLAUDE.md` — the fuller project narrative + the Claude-Code agent hierarchy (Layers 0–3). The `.codex/agents/*.toml` files mirror those agent roles for Codex.
- `docs/plans/` — active specs (the V6 multi-sector plan is still the current functional spec).
- `V7.6_CLEANUP_PLAN.md`, `V7.5_FEATURE_AUDIT.md` — the current cleanup/feature-audit work.
- `V7.2_RELEASE_NOTES.md`, `SECURITY_BUG_AUDIT_REPORT.md`, `NERYTH_QA_AUDIT_V73.md` — recent audits/notes.
</content>
