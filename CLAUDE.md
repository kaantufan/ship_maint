# Neryth — Claude Code Project Configuration (V7.2)

## Project Overview
Neryth is a **multi-tenant, multi-sector CMMS SaaS platform** supporting 11 industry sectors with **facility-level sector assignment**. Each facility within a company can belong to a different sector. Software-only — no hardware/sensor dependencies. All physical measurements (running hours, mileage, temperature) are entered manually by technicians. AI-powered chatbots and predictive maintenance features provide intelligent assistance.

**Tech Stack (V7.2):**
- Backend: Node 20 / Express 4 / Prisma 5 / PostgreSQL 16 (+ pgvector) / Redis 7 / BullMQ 5
- Frontend: React 18 / Vite 5 / TypeScript / Zustand / TanStack Query / Tailwind CSS
- Auth: JWT + refresh tokens, bcrypt, RBAC middleware, TOTP 2FA (V7.1)
- i18n: react-i18next (11 languages)
- AI/RAG: **OpenAI** (`gpt-4o-mini` + `text-embedding-3-small`, **1536 dim**) / pgvector / LangChain
  - Multi-provider config in `backend/src/config/aiConfig.ts` supports `openai | anthropic | ollama`. **Default: openai.**
- Testing: Vitest (unit) + Playwright (e2e, `tests/e2e/`) + k6 (load, `stress-test/`)
- DB access: Self-hosted Postgres on rented server, via **SSH tunnel** to `localhost:5433` (`scripts/db-tunnel.sh`)

---

## V7.2 Key Architecture

**V5 Model:** Company → single sector → features for entire company
**V6 Model:** Company → multiple Facilities → each Facility has its own sector → features per facility
**V7.1 Model:** V6 + **Conductor** continuous-improvement orchestrator (Layer 3) + multi-provider AI (OpenAI default) + Playwright e2e + k6 load + Zapier integration + hardened security (TOTP 2FA, P0/P1/P2 fixes).
**V7.2 Model:** V7.1's foundation + hardened tenant isolation (upsert handler, TOCTOU close, Redis pub/sub cache), relational integrity migration (15 snapshot columns + 16 net-new FKs), and frontend test coverage (21 test files, 317 tests).

A single company can have a maritime facility, a manufacturing plant, and an energy facility — each with sector-appropriate features, terminology, and modules. The Conductor wakes every 2 hours to audit the system across 6 tracks and produces decision-pending memos for Kaan to review.

---

## Agent Hierarchy (V7.2)

Multi-layer agent system with strict separation of concerns. **No agent crosses its authority boundary.**

### Layer Diagram

```
LAYER 0 — ORCHESTRATION
┌──────────────────────────────────────────────────┐
│  [A0] neryth_pm — PM Orchestrator                │
│  Authority: Delegate, approve/reject, ship       │
│  Rule: READ-ONLY — never writes code             │
└────────────┬─────────────────────────────────────┘
             │
LAYER 1 — PLANNING & ANALYSIS
┌────────────▼──────────────────┐
│  [A1] neryth_analyst          │
│  Authority: Analyze, spec,    │
│  research delegation          │
│  Rule: READ-ONLY              │
│  ┌─────────────────────────┐  │
│  │ [A1a/b] Web Researchers │  │
│  │ (ephemeral sub-agents)  │  │
│  └─────────────────────────┘  │
└───────────────────────────────┘

LAYER 2 — IMPLEMENTATION & QUALITY
┌──────────────────────────────────────────────────┐
│  Implementers              Quality Gates          │
│  ┌───────────────────┐    ┌───────────────────┐  │
│  │ [A2] neryth-fixer │    │ [A4] fixer-control│  │
│  │ Features, modules │    │ 14-step review    │  │
│  ├───────────────────┤    ├───────────────────┤  │
│  │ [A3] neryth-cyber │    │ [A5] neryth-tester│  │
│  │ Security harden   │    │ Production gate   │  │
│  ├───────────────────┤    └───────────────────┘  │
│  │ [A6] neryth-ux    │                           │
│  │ UI/UX design      │                           │
│  ├───────────────────┤                           │
│  │ [A7] neryth-ai    │                           │
│  │ OpenAI/RAG eng    │                           │
│  └───────────────────┘                           │
└──────────────────────────────────────────────────┘

LAYER 3 — CONTINUOUS IMPROVEMENT (NEW IN V7.1, SCAFFOLDED IN V7.2)
┌──────────────────────────────────────────────────┐
│  [C0] conductor — Master orchestrator             │
│  Cadence: every 2 hours (scheduled)               │
│  State: .conductor/state.json                     │
│  Rule: READ-ONLY (state + reports only)           │
│  ┌────────────────────────────────────────────┐  │
│  │ [C1] conductor-test-optimizer    (6h)      │  │
│  │ [C2] conductor-sec-auditor       (8h)      │  │
│  │ [C3] conductor-ux-council        (12h)     │  │
│  │ [C4] conductor-filetree-curator  (one-shot)│  │
│  │ [C5] conductor-db-architect      (12h)     │  │
│  │ [C6] conductor-feature-scout     (12h)     │  │
│  └────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────┘
```

### Agent Registry (V7.2)

| ID | Agent | Layer | Role | Definition | Access |
|----|-------|-------|------|------------|--------|
| A0 | `neryth-pm` | 0 | PM Orchestrator — decomposes tasks, delegates, enforces gates | `.claude/agents/neryth-pm.md` | **READ-ONLY** |
| A1 | `neryth-analyst` | 1 | System Analyst — codebase analysis, specs, research | `.claude/agents/neryth-analyst.md` | **READ-ONLY** |
| A2 | `neryth-fixer` | 2 | Implementation Lead — features, RBAC, modules, i18n | `.claude/agents/neryth-fixer.md` | **READ-WRITE** |
| A3 | `neryth-cybersec` | 2 | Security Engineer — OWASP, OWASP LLM, tenant audit, RAG security | `.claude/agents/neryth-cybersec.md` | **READ-WRITE** |
| A4 | `fixer-control` | 2 | Quality Gate — 14-step review, blocks regressions | `.claude/agents/fixer-control.md` | **READ-ONLY** |
| A5 | `neryth-tester` | 2 | Production Gate — zero-tolerance, performance, load, AI/RAG testing | `.claude/agents/neryth-tester.md` | **READ-ONLY** |
| A6 | `neryth-ux` | 2 | UI/UX Designer — mobile-first design, responsive, accessibility | `.claude/agents/neryth-ux.md` | **READ-WRITE** |
| A7 | `neryth-ai` | 2 | AI/RAG Engineer — OpenAI embeddings, chatbots, predictive AI | `.claude/agents/neryth-ai.md` | **READ-WRITE** |
| C0 | `conductor` | 3 | Continuous-Improvement Orchestrator — 2h scheduler | `.claude/agents/conductor.md` | **READ-ONLY** (state+reports) |
| C1 | `conductor-test-optimizer` | 3 | Test plan + coverage gap + flaky detect (every 6h) | `.claude/agents/conductor-test-optimizer.md` | **READ-ONLY** |
| C2 | `conductor-sec-auditor` | 3 | CIA-level security audit (every 8h) | `.claude/agents/conductor-sec-auditor.md` | **READ-ONLY** |
| C3 | `conductor-ux-council` | 3 | 4-perspective UX council + moderator (every 12h) | `.claude/agents/conductor-ux-council.md` | **READ-ONLY** |
| C4 | `conductor-filetree-curator` | 3 | ONE-SHOT — root cleanup proposal | `.claude/agents/conductor-filetree-curator.md` | **READ-ONLY** |
| C5 | `conductor-db-architect` | 3 | DB schema, indexes, migration plans (every 12h) | `.claude/agents/conductor-db-architect.md` | **READ-ONLY** |
| C6 | `conductor-feature-scout` | 3 | 5 scouts + 1 curator, feature ideas (every 12h) | `.claude/agents/conductor-feature-scout.md` | **READ-ONLY** |

### Delegation Rules

| Task Type | Delegate To | Gate After |
|-----------|-------------|------------|
| Codebase analysis, specs | A1 (analyst) | PM review |
| External research | A1 → A1a/A1b | Analyst synthesis |
| Feature implementation | A2 (fixer) | A4 (fixer_control) |
| Security hardening | A3 (cybersec) | A4 + A5 |
| UI/UX design & implementation | A6 (ux) | A4 (fixer_control) |
| AI/RAG features | A7 (ai) | A4 + A3 (security review) |
| Post-implementation review | A4 (fixer_control) | PM verdict |
| Production readiness | A5 (neryht_tester) | PM ship decision |

---

## V6 Commands

### Master Command
```
/v6-run      — Execute the full 10-phase V6 plan with quality gates
```

### Phase Commands

| Command | Phase | Description |
|---------|-------|-------------|
| `/v6-phase1` | 1 | Foundation — Schema + Facility-Level Sectors + RBAC |
| `/v6-phase2` | 2 | Facility-First Onboarding & Management |
| `/v6-phase3` | 3 | UI/UX Redesign — Design System + Core Pages |
| `/v6-phase4` | 4 | Core Features Enhancement (Checklist, SLA, RH, BOM) |
| `/v6-phase5` | 5 | Communication & Notification System |
| `/v6-phase6` | 6 | AI & RAG Infrastructure (pgvector, Ollama) |
| `/v6-phase7` | 7 | AI Chatbots (Help, Manual, Maintenance) |
| `/v6-phase8` | 8 | Predictive AI |
| `/v6-phase9` | 9 | Reporting + API Gateway + i18n |
| `/v6-phase10` | 10 | Final Validation & Polish |

### Gate Commands

| Command | Purpose | Agent |
|---------|---------|-------|
| `/v6-quality-gate` | 14-point quality check after each phase | A4 |
| `/v6-final-gate` | Production readiness check | A5 |
| `/v6-ship-decision` | Final ship/no-ship verdict | A0 |

### Phase Execution Order

```
Phase 1: Foundation — Schema + Facility-Level Sectors + RBAC
  → /v6-quality-gate

Phase 2: Facility-First Onboarding & Management
  → /v6-quality-gate

Phase 3: UI/UX Redesign — Design System + Core Pages
  → /v6-quality-gate

Phase 4: Core Features Enhancement
  → /v6-quality-gate

Phase 5: Communication & Notification System
  → /v6-quality-gate

Phase 6: AI & RAG Infrastructure
  → /v6-quality-gate

Phase 7: AI Chatbots
  → /v6-quality-gate

Phase 8: Predictive AI
  → /v6-quality-gate

Phase 9: Reporting + API Gateway + i18n
  → /v6-quality-gate

Phase 10: Final Validation & Polish
  → /v6-final-gate → /v6-ship-decision
```

### Quick Start
```
/v6-run
```

---

## V6 Facility-Level Architecture

### 11 Sectors (per facility) — Neryth 4.0 (3 May 2026)
Default (base), Maritime, Aviation, Manufacturing, Facility Management, Transportation, Energy, Telecommunications, Agriculture, Construction, Water & Wastewater

> **Note:** Healthcare, Hospitality, Education, Retail removed in 4.0 scope decision — Neryth focuses on industrial/infrastructure/operations sectors. CMMS features (PM/WO/SLA/certificates) align better with this set. Existing tenants with removed sectors get migrated to `DEFAULT` via Prisma migration.

### RBAC — 6 Roles (deny-by-default)
`SUPER_ADMIN > ADMIN > MANAGER > TECHNICIAN > VIEWER > REQUESTER`

**Blocking rules:**
1. REQUESTER cannot see costs or technician assignments
2. VIEWER has no write access anywhere
3. TECHNICIAN cannot modify PM schedules or approve WOs
4. MANAGER cannot change company settings or manage billing
5. ADMIN cannot access other tenants or system-level config
6. Only SUPER_ADMIN can manage sectors and feature flags
7. Role changes require same-level or higher authority
8. Self-role-elevation is blocked
9. Non-admin users only see ASSIGNED facilities
10. Facility creation is ADMIN-only

### Feature Gating (Facility-Level)
- Backend: `checkFacilityFeature()` middleware on routes — checks facility's sector
- Frontend: `useFacilityFeatures()` hook for conditional rendering
- Config: Sector presets define which features are enabled per facility
- Middleware: `facilityResolver` determines current facility context

### Universal Modules (all sectors, all facilities)
Checklist Builder, Ranks, SLA, Fleet/Sites, Running Hours, BOM

### Sector-Specific Modules
Certificates, Surveys, Compliance (enabled per facility's sector preset)

### AI/RAG Modules
Help Assistant, Manual Chatbot, Maintenance Assistant, Predictive AI

### Middleware Chain Order
```
rateLimiter → helmet → cors → authenticate → tenantResolver
→ facilityResolver → checkFacilityFeature → requireRole
→ validateInput → handler → auditLog
```

---

## Architecture Rules

### Tenant Isolation (CRITICAL)
Every database query MUST go through the Prisma client with tenant extension. Never use `prisma` directly — always use the tenant-scoped client from `req.tenantPrisma`. Breaking tenant isolation is a **ship-blocker**.

### Facility Isolation
Non-admin users only access data within their assigned facilities. RAG queries MUST filter by companyId AND facilityId. Cross-facility data leaks are ship-blockers.

### Error Contract
```json
{ "error": { "code": "ERROR_CODE", "message": "Human readable message" } }
```

### File Conventions
- Backend routes: `backend/src/routes/{module}.ts`
- Backend services: `backend/src/services/{module}Service.ts`
- Backend AI services: `backend/src/services/ai/{module}.ts`
- Frontend pages: `frontend/src/pages/{PageName}.tsx`
- Frontend components: `frontend/src/components/{ComponentName}.tsx`
- Frontend chat components: `frontend/src/components/chat/{Component}.tsx`
- i18n locales: `frontend/src/i18n/locales/{lang}.json`
- Tests: `backend/tests/{module}.test.ts`

### Build & Test Commands
```bash
cd backend && npx tsc --noEmit           # Backend type check
cd frontend && npx tsc --noEmit && npm run build  # Frontend build
cd backend && npx vitest run             # Run tests
npm run build                            # Full build
```

### Import Rules
- No circular imports
- Shared types in `shared/types/`
- Frontend API calls through TanStack Query hooks
- State management through Zustand stores

---

## Things to NOT Touch
- `docker-compose.yml` / `docker-compose.prod.yml` / `Dockerfile.*` / `Caddyfile*` — Infrastructure stable.
- `backend/src/middleware/tenantResolver.ts` — Core tenant isolation.
- Test infrastructure (`backend/vitest.config.ts`, `frontend/vitest.config.ts`, test helpers).
- **`god-dashboard/`** — Fully isolated admin tenant. See `god-dashboard/CLAUDE.md`. Layer 0-2 subagents are blocked from editing this tree by the `pre-tool-use.sh` hook.

> Hook enforcement: `.claude/hooks/pre-tool-use.sh` actively blocks Edit/Write on the files above. To override, escalate to PM (`neryth-pm`) with explicit justification.

## Key Documents
- **V7.2 Release Notes**: `V7.2_RELEASE_NOTES.md` — All audit findings closed, contract changes, migration notes
- **V7.1 Migration Plan**: `CLAUDE_CODE_MIGRATION.md` — Skills → subagent transition, MCP, hooks
- **Conductor Plan**: `CONDUCTOR_PLAN.md` — Layer 3 orchestrator design
- **V6 Plan (still current spec)**: `docs/plans/MULTI_SECTOR_PLAN_V6.html` — Facility-level transformation plan
- **Subagents**: `.claude/agents/*.md` (15 total — 8 Layer 0-2 + 7 Layer 3)
- **Commands**: `.claude/commands/` — v6-* (legacy-but-functional), v7-*/v7.2-* (active), conductor-* (active); V5-era commands archived to `.claude/commands/_archive/`
- **MCP config**: `.mcp.json` — postgres + github + filesystem + chrome-devtools
- **Env template**: `.env.claude.example` (copy to `.env.claude`, never commit)

## Rules
- **NEVER skip a quality gate.** Run `fixer-control` after every phase.
- **NEVER start a phase before the previous phase's gate passes.**
- If `fixer-control` returns BLOCKING findings, fix before proceeding.
- **PM (A0) decides WHAT and WHEN. Analyst (A1) decides HOW. Implementers (A2/A3/A6/A7) DO. Gates (A4/A5) VERIFY. Conductor (C0) monitors and proposes.**
- AI features are **ACTIVE** in V7.2 — using **OpenAI** (gpt-4o-mini + text-embedding-3-small 1536-dim).
- Every implementation must be verified via Playwright e2e (`tests/e2e/`) and k6 load (`stress-test/`).
- 0 errors tolerance — no phase passes with any build/test/lint errors.

## Language
- Code: English only (variables, comments, commits)
- UI strings: English default, translated via i18n
- Project owner speaks Turkish — Turkish translation quality is critical
