<p align="center">
  <img src="frontend/public/icons/icon-192x192.png" alt="Neryth" width="100" />
</p>

<h1 align="center">Neryth</h1>

<p align="center">
  <strong>Multi-tenant, multi-sector CMMS SaaS — facility-level architecture, AI-assisted maintenance.</strong>
</p>

<p align="center">
  <a href="#status">Status</a> &bull;
  <a href="#features">Features</a> &bull;
  <a href="#architecture">Architecture</a> &bull;
  <a href="#tech-stack">Tech Stack</a> &bull;
  <a href="#quick-start">Quick Start</a> &bull;
  <a href="#project-structure">Structure</a> &bull;
  <a href="#documentation">Docs</a> &bull;
  <a href="#deployment">Deploy</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/branch-v7.1-blueviolet" alt="Branch" />
  <img src="https://img.shields.io/badge/status-beta_live-success" alt="Status" />
  <img src="https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Node-22.13+-339933?logo=node.js&logoColor=white" alt="Node 22.13 or newer" />
  <img src="https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black" alt="React 18" />
  <img src="https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL" />
  <img src="https://img.shields.io/badge/Prisma-ORM-2D3748?logo=prisma&logoColor=white" alt="Prisma" />
  <img src="https://img.shields.io/badge/AI-OpenAI_gpt--4o--mini-412991?logo=openai&logoColor=white" alt="OpenAI" />
  <img src="https://img.shields.io/badge/i18n-6_active_/_11_total-orange" alt="i18n" />
  <img src="https://img.shields.io/badge/License-Proprietary-red" alt="License" />
</p>

---

## Status

**Live:** [app.neryth.com](https://app.neryth.com) (production beta) — apex, www, app, admin all 200/301, wildcard cert OK, Cloudflare proxied.
**Branch:** `v7.1` — sector-aware refactor + AI rate-limit split (5/min burst + 100/day cap).
**Stack maturity:** Backend & frontend solid, all 5 containers healthy. Latest stress test = beta GO YEŞİL.

---

## Overview

Neryth is a production-ready, **multi-tenant**, **multi-sector** CMMS (Computerized Maintenance Management System) SaaS. Each tenant (Company) can have multiple Facilities, and **each Facility belongs to its own sector** — meaning a single company can run a maritime fleet, a manufacturing plant, and an energy site under one account, with sector-appropriate features, terminology, and modules.

Software-only — no hardware/sensor dependencies. All physical measurements (running hours, mileage, temperature) are entered manually by technicians. AI-powered chatbots provide intelligent assistance for help, manuals, and maintenance.

---

## Features

### 11 Sectors (per facility)

`DEFAULT` &bull; `MARITIME` &bull; `AVIATION` &bull; `MANUFACTURING` &bull; `FACILITY_MANAGEMENT` &bull; `TRANSPORTATION` &bull; `ENERGY` &bull; `TELECOMMUNICATIONS` &bull; `AGRICULTURE` &bull; `CONSTRUCTION` &bull; `WATER_WASTEWATER`

Each sector ships its own terminology (facility, system, part, work order, technician, maintenance), KPI widgets, sidebar composition, and feature gates.

### 6-Role RBAC Hierarchy (deny-by-default)

```
SUPER_ADMIN > ADMIN > MANAGER > TECHNICIAN > VIEWER > REQUESTER
```

Plus a separate `AdminUser` table for platform-level operators (`SUPER_ADMIN`, `PLATFORM_ADMIN`, `PLATFORM_SUPPORT`).

### Universal Modules (all sectors)

| Module | Description |
|--------|-------------|
| **Dashboard** | Sector-aware KPI widgets, recent activity, upcoming maintenance |
| **Facilities** | Multi-facility per company, sector-assigned, facility-isolated access |
| **Maintenance** | Schedule, execute, review, approve — full lifecycle |
| **Work Orders** | Prioritized tasks, checklists, assignments, time tracking |
| **Inventory** | Stock levels, minimum thresholds, movement history |
| **Manuals** | Document library with categories, versioning, search |
| **Personnel** | Role-based crew management |
| **Suppliers** | Supplier directory + Purchase Orders (TOCTOU-aware approval flow) |
| **Reports** | KPI exports, compliance summaries |
| **Notifications** | Real-time + email alerts for due dates, approvals, assignments |

### Sector-specific Modules

Certificates (Maritime, Aviation, Energy, Water/Wastewater) &bull; Surveys &bull; Compliance frameworks &bull; Fleet dashboards.

### AI / Chatbot

Three specialized assistants powered by **OpenAI gpt-4o-mini**:
- **HELP** — system assistance
- **MANUAL** — technical document Q&A (RAG-backed via pgvector embeddings)
- **MAINTENANCE** — troubleshooting

Rate-limited per user: 5 req/min (anti-burst) + 100/day (anti-abuse).

### Platform

| Capability | Details |
|------------|---------|
| **Multi-tenancy** | Subdomain isolation, Prisma tenant client extension, Row-Level Security |
| **Facility isolation** | Non-admin users only access assigned facilities |
| **i18n** | 10 active LTR UI languages + Arabic bundle pending RTL layout support |
| **Auto HTTPS** | Caddy 2.10+, wildcard cert, Cloudflare-aware (`CF-Connecting-IP`) |
| **Rate limiting** | Auth: 20/15min, AI: 5/min + 100/day, per-tenant + per-user keys |
| **Audit logging** | Every mutating request logged (IP, user, diff) |
| **Secure cookies** | HttpOnly + Secure + SameSite, CSRF tokens, refresh-token rotation |

---

## Tech Stack

**Backend** — Node 22.13+, Express 4, Prisma 5, PostgreSQL 16 (+ pgvector), Redis 7, BullMQ 5, JWT + bcrypt, Winston

**Frontend** — React 18, Vite 7, TypeScript strict, Zustand, TanStack Query, Tailwind CSS, react-i18next

**AI** — LangChain (OpenAI provider, Anthropic + Ollama factories available), pgvector embeddings (text-embedding-3-small)

**Infra** — Docker Compose, Caddy 2.10+, DataHost deployment, Cloudflare DNS + proxy

---

## Quick Start

### Prerequisites
- Node 22.13+, npm 10+
- Docker + Docker Compose
- PostgreSQL 16 with pgvector (auto via docker-compose)

### Local development

```bash
# Clone + install
git clone <repo> neryth && cd neryth
cp .env.production.example .env

# Start database + redis
docker compose up -d db redis

# Backend
cd backend && npm install && npx prisma migrate deploy && npm run dev

# Frontend (separate terminal)
cd frontend && npm install && npm run dev
```

Frontend at `http://localhost:5173`, backend at `http://localhost:3000`.

### Production

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

Required env: `APP_DOMAIN`, `POSTGRES_PASSWORD`, `ACME_EMAIL`, `OPENAI_API_KEY`, `JWT_SECRET`, `REFRESH_SECRET`. See `.env.production.example` for full list.

---

## Project Structure

```
neryth/
├── README.md                    # This file
├── CLAUDE.md                    # AI agent project config (V6 architecture)
├── DEPLOYMENT_CHECKLIST.md      # Pre-deploy checklist
├── MANUAL_STEPS_CHECKLIST.md    # Manual ops steps
├── NERYTH_CONTINUE_PROMPT.md    # Active session prompt
│
├── docker-compose.yml           # Dev compose
├── docker-compose.prod.yml      # Prod compose
├── Dockerfile.backend
├── Dockerfile.frontend
├── Caddyfile                    # Auto-HTTPS reverse proxy
│
├── backend/                     # Node + Express + Prisma API
│   ├── src/
│   │   ├── routes/              # Express routers (1 file per module)
│   │   ├── services/            # Business logic (incl. ai/, prediction/, reporting/)
│   │   ├── middleware/          # auth, tenantResolver, requireRole, etc.
│   │   ├── config/              # database, logger, aiConfig, tenantPrisma
│   │   ├── workers/             # BullMQ background jobs
│   │   └── utils/
│   ├── prisma/                  # schema + migrations + seeds
│   ├── tests/                   # Vitest suites
│   └── uploads/                 # User-uploaded files (manuals, photos)
│
├── frontend/                    # React + Vite + TypeScript SPA
│   ├── src/
│   │   ├── pages/               # Route-level components
│   │   ├── components/          # Shared UI + dashboard widgets
│   │   ├── config/              # dashboardWidgetRegistry, sectorPresets
│   │   ├── hooks/               # useFacilityFeatures, etc.
│   │   ├── i18n/locales/        # 11 locale files (10 active LTR + Arabic RTL-pending)
│   │   ├── services/            # API clients (TanStack Query)
│   │   └── stores/              # Zustand state
│   ├── public/                  # Static assets (icons, manifest, sw.js)
│   └── scripts/                 # i18n CI strict + helper scripts
│
├── god-dashboard/               # Platform admin SPA (admin.neryth.com)
├── landing_page/                # Public marketing site (neryth.com)
├── ad-landing/                  # Ad campaign landing pages
├── mobile/                      # Expo React Native (early stage)
├── zapier-integration/          # Zapier triggers + actions
│
├── shared/types/                # Cross-tier TypeScript types
├── scripts/                     # Deploy, backup, restore, migration helpers
├── stress-test/                 # k6 load testing
├── tests/e2e/                   # End-to-end Playwright/Chrome MCP tests
│
├── docs/                        # All project documentation
│   ├── audits/                  # Security, test, design audits (CURRENT)
│   ├── plans/                   # Active plans, V6 spec, KB, test plans
│   ├── marketing/               # Pitch deck, competitive analyses
│   ├── archive/                 # Historical plans, old phases, V7 audits
│   ├── reports/                 # Business reports (docx/pptx)
│   ├── notes/                   # Dev notes, role plans, changelog
│   ├── specs/                   # Technical specs
│   ├── prompts/                 # AI/design prompts
│   ├── ui-mockups/              # Design mockups
│   ├── blueprints/              # Architecture diagrams
│   ├── BUG_REPORT.md            # Open bug tracker
│   ├── DEPLOYMENT.md            # Full deployment guide
│   ├── PRODUCTION_VERDICT.md    # Latest production-readiness verdict
│   ├── TODO.md                  # Active work items
│   └── USER_TEST_REPORT.md      # Latest user test report
│
└── backups/                     # Local DB + uploads backups
```

---

## Architecture

### V6 Facility-Level Model

```
Company (tenant)
   └── Facility 1  (sector: MARITIME)
   └── Facility 2  (sector: MANUFACTURING)
   └── Facility 3  (sector: ENERGY)
            ├── Systems
            ├── Parts
            ├── Maintenance Records
            └── Work Orders
```

### Middleware Chain (every protected route)

```
rateLimiter → helmet → cors → authenticate → tenantResolver
  → facilityResolver → checkFacilityFeature → requireRole
  → validateInput → handler → auditLog
```

### Tenant + Facility Isolation (CRITICAL)

- Every DB query goes through `req.tenantPrisma` (tenant-scoped Prisma client extension)
- Non-admin users see only ASSIGNED facilities (`facility_assignments` table)
- RAG queries filter by `companyId` AND `facilityId`

Breaking these is a **ship-blocker**. See `backend/src/middleware/tenantResolver.ts`.

### Error Contract

```json
{ "error": { "code": "ERROR_CODE", "message": "Human-readable message" } }
```

---

## Documentation

| Path | Contents |
|------|----------|
| [`CLAUDE.md`](CLAUDE.md) | Full V6 architecture spec + agent hierarchy + commands |
| [`docs/audits/`](docs/audits/) | Security audits (incl. **NERYTH_SECURITY_AUDIT_FULL_6MAY.md** — open P0/P1 list), competitive design audit, browser smoke tests |
| [`docs/plans/`](docs/plans/) | Active plans: V6 multi-sector spec, system KB plan, test plan, market research |
| [`docs/marketing/`](docs/marketing/) | Pitch deck (PDF + PPTX), competitive comparisons |
| [`docs/archive/`](docs/archive/) | Historical: V3-V5 plans, KIMI plans, Phase 1/3 plans, V7 audits, ZERO_LEAK reports |
| [`docs/reports/`](docs/reports/) | Business reports (DOCX/PPTX): pricing, market research, analysis |
| [`docs/notes/`](docs/notes/) | AI dev notes, role plans, hierarchy notes |
| [`DEPLOYMENT_CHECKLIST.md`](DEPLOYMENT_CHECKLIST.md) | Pre-deploy checklist |
| [`MANUAL_STEPS_CHECKLIST.md`](MANUAL_STEPS_CHECKLIST.md) | Manual ops steps (DNS, certs, post-deploy) |

---

## Build & Test

```bash
# Backend type check
cd backend && npx tsc --noEmit

# Frontend type check + build
cd frontend && npx tsc --noEmit && npm run build

# Tests (Vitest)
cd backend && npx vitest run

# Full build
npm run build

# i18n CI (strict — 0 missing/extra/empty across all 11 locale bundles)
cd frontend && node scripts/i18n-strict-check.js
```

---

## Deployment

### Production (DataHost + Cloudflare)

```bash
# Deploy only an exact commit that passed the release gates
./scripts/deploy.sh --branch v7.6-cleanup --expected-sha <full-commit-sha>
```

Production deploys apply migrations but never run the development/demo seed.
Provision production administrators through the authenticated platform workflow.

### DNS Setup

```
A     neryth.com         → server-ip
A     *.neryth.com       → server-ip   (wildcard for tenants)
A     app.neryth.com     → server-ip
A     admin.neryth.com   → server-ip
```

### Backups

Daily automated backups via cron at 03:00:

```bash
./scripts/backup.sh                              # manual
./scripts/restore-offsite.sh <set-id>             # retrieve + validate only; no DB mutation
```

The legacy `scripts/restore.sh` entrypoint is permanently disabled. Production
restore is allowed only through the signed, exact-SHA and write-fenced workflow
in [docs/runbooks/server-switch-runbook.md](docs/runbooks/server-switch-runbook.md).

For the full production setup guide, see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

---

## Things to NOT Touch

- `docker-compose.yml` / `Dockerfile.*` / `Caddyfile` — infrastructure stable
- `backend/src/middleware/tenantResolver.ts` — core tenant isolation
- Test infrastructure (`vitest.config.ts`, test helpers)
- `god-dashboard/` — admin platform, ALL changes are user-side only

---

## Code Style

- TypeScript strict mode
- All DB access through tenant-scoped Prisma (`req.tenantPrisma`)
- Express Router for route modules (`backend/src/routes/{module}.ts`)
- Service layer (`backend/src/services/{module}Service.ts`)
- Zustand for frontend state, TanStack Query for server state
- Tailwind CSS with Neryth design tokens (cyan-tinted, glassmorphic)
- i18n: English default, all UI strings translated; Turkish quality is critical
- Code & comments: English only

---

## Contributing

1. Branch from `v7.1` (current active dev branch)
2. Make changes
3. Ensure `npm run build`, type checks, and i18n CI pass
4. Submit PR — quality gate (`/v6-quality-gate` workflow) runs 14-step review

---

## License

Proprietary — All rights reserved.

---

<p align="center">
  Built with care by the <strong>Neryth</strong> team &middot;
  <a href="https://neryth.com">neryth.com</a>
</p>
