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
  <img src="https://img.shields.io/badge/release_line-v7.6-blueviolet" alt="V7.6 release line" />
  <img src="https://img.shields.io/badge/status-pilot_hardening_in_progress-orange" alt="Pilot hardening in progress" />
  <img src="https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Node-22.13+-339933?logo=node.js&logoColor=white" alt="Node 22.13 or newer" />
  <img src="https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black" alt="React 18" />
  <img src="https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL" />
  <img src="https://img.shields.io/badge/Prisma-ORM-2D3748?logo=prisma&logoColor=white" alt="Prisma" />
  <img src="https://img.shields.io/badge/AI-OpenAI_gpt--4o--mini-412991?logo=openai&logoColor=white" alt="OpenAI" />
  <img src="https://img.shields.io/badge/i18n-11_locale_bundles-orange" alt="11 locale bundles" />
  <img src="https://img.shields.io/badge/License-Proprietary-red" alt="License" />
</p>

---

## Status

**Live:** [app.neryth.com](https://app.neryth.com) — production web/PWA pilot.

**Live executable SHA (re-verified 2026-08-20):** `f9d9f84973f433ae81057b396408dce113006d4b`.

**Current documentation/release line:** `main`. The public DataHost origin remains on the exact SHA above. The reliability, cookie-only web refresh credential with a memory-only access token, AI/RAG budget and mobile-pilot hardening changes are a separate candidate until they are committed, pass the exact-SHA release gates and are deployed.

**Decision:** `KEEP_CURRENT_ORIGIN_ONLINE__HOLD_NEW_CUSTOMER_ONBOARDING`. The public service is healthy, but the hardened candidate, real-provider AI quality receipt, signed backup/restore rehearsal and Hostinger malware-scanning parity are not all complete. This is not a general-availability, paid-email, legal-approval or formal-class claim.

**Live audit (2026-08-20):** production HEAD and the durable deployed marker match `f9d9f84…`; repeated public API and frontend probes returned HTTP 200 and the DataHost containers are healthy. Hostinger is not yet a safe cutover target: its database is behind the authoritative DataHost database, ClamAV is absent, and its backup/WAL/off-site state is stale. See the [current reliability audit](docs/reports/reliability-live-audit-2026-08-20.md) and [cutover authority report](docs/reports/database-authority-and-cutover-2026-08-20.md).

**Provider boundary:** OpenAI remains enabled using the owner's existing prepaid balance, with no new credit purchase or auto-recharge authorized. The 2026-08-20 billing readback found auto-reload still enabled, so pilot release remains blocked until the owner-approved disable action is completed and re-read. The hardened candidate adds strict budget, timeout, exact-1536 embedding and signed quality gates plus a crash-safe Darwin/arm64 launcher that runs the evaluator in a dedicated `neryth-staging` Colima authority; its real-provider evaluation and root-owned authority installation remain action-time release gates. SendGrid remains disabled under the no-payment policy; Gmail SMTP is the pilot path and must be delivery-tested before onboarding.

---

## Overview

Neryth is a production web/PWA pilot for a **multi-tenant**, **multi-sector** CMMS (Computerized Maintenance Management System) SaaS. Each tenant (Company) can have multiple Facilities, and **each Facility belongs to its own sector** — meaning a single company can run a maritime fleet, a manufacturing plant, and an energy site under one account, with sector-appropriate features, terminology, and modules.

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
| **Multi-tenancy** | Subdomain isolation, tenant-scoped Prisma access, raw-SQL/upsert scope gates |
| **Facility isolation** | Non-admin users only access assigned facilities |
| **i18n** | 11 locale bundles with strict key parity, including Arabic |
| **Auto HTTPS** | Caddy 2.10+, wildcard cert, Cloudflare-aware (`CF-Connecting-IP`) |
| **Rate limiting** | Auth: 20/15min, AI: 5/min + 100/day, per-tenant + per-user keys |
| **Audit logging** | Every mutating request logged (IP, user, diff) |
| **Secure cookies** | HttpOnly + Secure + SameSite, CSRF tokens, refresh-token rotation |

---

## Tech Stack

**Backend** — Node 22.13+, Express 4, Prisma 5, PostgreSQL 16 (+ pgvector), Redis 7, BullMQ 5, JWT + bcrypt, Winston

**Frontend** — React 18, Vite 7, TypeScript strict, Zustand, TanStack Query, Tailwind CSS, react-i18next

**AI** — LangChain (OpenAI provider, Anthropic + Ollama factories available), pgvector embeddings (text-embedding-3-small)

**Infra** — Docker Compose, Caddy 2.10+, Hostinger VPS origin in Germany (DataHost retired), Cloudflare DNS + proxy

---

## Quick Start

### Prerequisites
- Node 22.13+, npm 10+
- Docker + Docker Compose
- PostgreSQL 16 with pgvector (auto via docker-compose)

### Local development

```bash
# Install root and satellite dependencies
npm run install:all

# Configure the backend without committing secrets
cp backend/.env.example backend/.env

# Use only a disposable/local DATABASE_URL; this helper may synchronize its schema
# Start the local stack, or run backend/frontend separately with npm run dev
npm run start:local
```

The standard development endpoints are frontend `http://localhost:5173` and backend `http://localhost:3001`. The repository also supports the documented SSH-tunnel flow for the self-hosted PostgreSQL development database.

### Production

Do not start or replace production with a bare Compose command. Production changes must use the exact-SHA release procedure in [Deployment](#deployment), including backup, migration, health and rollback checks.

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
├── mobile/                      # Expo React Native pilot client with offline/runtime security gates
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
│   ├── specs/                   # Current SRS, SDD and technical specifications
│   ├── program-management/      # Canonical plan/report navigation and release status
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

### Middleware Chain

```
request-id → helmet → CSP nonce → CORS → parsers
  → payload validation/sanitization → error normalization
  → tenant resolution → CSRF → audit → rate limits → routes

protected route: authenticate → facilityResolver
  → checkFacilityFeature → requireRole → validateInput
  → handler → auditLog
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
| [Mobile security preflight handoff — 2026-09-29](docs/reports/2026-09-29-mobile-security-preflight-handoff.md) | Completed work, source-bound evidence, unresolved checks, and test-branch publication versus deployment boundary |
| [Project progress / memory](.superpowers/sdd/progress.md) | Current handoff first; older checkpoints retained as historical evidence |
| [`docs/specs/NERYTH_SOFTWARE_REQUIREMENTS_SPECIFICATION.md`](docs/specs/NERYTH_SOFTWARE_REQUIREMENTS_SPECIFICATION.md) | Current SRS, requirement IDs, pilot acceptance boundary and 8 rendered Mermaid requirement views |
| [`docs/specs/NERYTH_SOFTWARE_DESIGN_DESCRIPTION.md`](docs/specs/NERYTH_SOFTWARE_DESIGN_DESCRIPTION.md) | Current SDD with 18 rendered Mermaid context, container, component, ER, sequence, state, trust, recovery and deploy views |
| [`docs/superpowers/plans/2026-08-20-neryth-reliability-hardening.md`](docs/superpowers/plans/2026-08-20-neryth-reliability-hardening.md) | Active reliability, AI/RAG, security, mobile and Hostinger cutover implementation plan |
| [`docs/reports/reliability-live-audit-2026-08-20.md`](docs/reports/reliability-live-audit-2026-08-20.md) | Historical August 20 live audit; not a current provider/ownership verification |
| [`docs/reports/database-authority-and-cutover-2026-08-20.md`](docs/reports/database-authority-and-cutover-2026-08-20.md) | Authoritative database decision, restore-only cutover and rollback boundary |
| [`docs/reports/repository-hygiene-2026-08-20.md`](docs/reports/repository-hygiene-2026-08-20.md) | Branch/worktree cleanup receipt and preserved unique work |
| [`docs/runbooks/zero-cost-customer-pilot.md`](docs/runbooks/zero-cost-customer-pilot.md) | No-new-payment pilot configuration and terminal release gates |
| [`docs/program-management/README.md`](docs/program-management/README.md) | Canonical plan/report center and reading order |
| [`docs/program-management/2026-08-19-current-state-summary.md`](docs/program-management/2026-08-19-current-state-summary.md) | Previous pilot snapshot; superseded for release decisions by the 2026-08-20 audit above |
| [`docs/program-management/2026-08-19-remaining-work-plan.md`](docs/program-management/2026-08-19-remaining-work-plan.md) | Previous completed/waiting/deferred snapshot; retain for history |
| [`docs/program-management/release/2026-08-19-production-closure-packet.md`](docs/program-management/release/2026-08-19-production-closure-packet.md) | Pilot release evidence and exact-SHA closure |
| [`docs/program-management/release/2026-08-19-customer-pilot-operating-envelope.md`](docs/program-management/release/2026-08-19-customer-pilot-operating-envelope.md) | Allowed 3–5 customer operating envelope and stop conditions |
| [`docs/program-management/release/2026-08-20-open-gate-register.md`](docs/program-management/release/2026-08-20-open-gate-register.md) | Gates that remain action-time, intentionally open, GA-blocking or separate |
| [`docs/program-management/inventory/2026-08-20-mainline-branch-reconciliation.md`](docs/program-management/inventory/2026-08-20-mainline-branch-reconciliation.md) | Exact main/branch/worktree integration and preservation receipt |
| [`AGENTS.md`](AGENTS.md) | Operational engineering contract and ship-blocking invariants |
| [`CLAUDE.md`](CLAUDE.md) | Extended project narrative and tool hierarchy |
| [`docs/audits/`](docs/audits/) | Security, UX and technical audits; historical verdicts are not current release authority |
| [`docs/archive/`](docs/archive/) | Historical and superseded plans/reports |

---

## Build & Test

```bash
# Backend type check
cd backend && npx tsc --noEmit

# Frontend type check + build
cd frontend && npx tsc --noEmit && npm run build

# Tests (Vitest)
npm test --prefix backend
npm test --prefix frontend

# Full build
npm run build

# Tenant/facility and localization contract gates
npm run check:raw-sql
npm run check:upsert
npm run check:i18n-leak
node scripts/check-i18n-parity.js --strict
```

---

## Deployment

### Production (Hostinger VPS, Germany + Cloudflare)

```bash
# Deploy only an exact commit that passed the release gates
./scripts/deploy.sh --branch <release-branch> --expected-sha <full-40-hex-sha>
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

Production backups are encrypted and signed. The pilot operating boundary also requires a verified owner-Mac off-site pull on the configured six-hour schedule and a fresh acknowledgement receipt.

```bash
./scripts/backup.sh                         # create and verify a server backup set
npm run backup:owner:pull                   # pull/verify the encrypted set on owner Mac
./scripts/restore-offsite.sh <receipt-path> # controlled restore path; rehearse before use
```

Before enabling the scheduled owner-Mac pull, install it with the independently
reviewed full signing fingerprint (never a fingerprint learned from the remote
backup metadata):

```bash
bash scripts/install-owner-mac-recovery-toolchain.sh \
  --expected-sha <full-40-hex-release-sha>
bash scripts/install-owner-mac-backup-pull.sh \
  --signer-fingerprint <full-40-or-64-hex-signing-fingerprint>
```

The first command downloads hash-pinned upstream sources, builds a
dependency-closed recovery runtime, and commissions it atomically under the
root-owned `/opt/neryth/owner-mac-recovery/toolchains/v1` authority. Run both
commands from the same clean, reviewed release checkout.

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

1. Branch from the current verified release line; do not assume a historical branch name.
2. Make changes
3. Ensure `npm run build`, type checks, and i18n CI pass
4. Submit a PR and require the current CI/release gates; do not rely on a historical workflow name.

---

## License

Proprietary — All rights reserved.

---

<p align="center">
  Built with care by the <strong>Neryth</strong> team &middot;
  <a href="https://neryth.com">neryth.com</a>
</p>
