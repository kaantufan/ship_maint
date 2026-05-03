# Neryth — Claude Code Project Configuration (V6)

## Project Overview
Neryth is a **multi-tenant, multi-sector CMMS SaaS platform** supporting 15 industry sectors with **facility-level sector assignment**. Each facility within a company can belong to a different sector. Software-only — no hardware/sensor dependencies. All physical measurements (running hours, mileage, temperature) are entered manually by technicians. AI-powered chatbots and predictive maintenance features provide intelligent assistance.

**Tech Stack:**
- Backend: Node 20 / Express 4 / Prisma 5 / PostgreSQL 16 (+ pgvector) / Redis 7 / BullMQ 5
- Frontend: React 18 / Vite 5 / TypeScript / Zustand / TanStack Query / Tailwind CSS
- Auth: JWT + refresh tokens, bcrypt, RBAC middleware
- i18n: react-i18next (11 languages)
- AI/RAG: Ollama (Qwen3-Embedding-8B + Llama 3.3 8B) / pgvector / Semantic Chunking

---

## V6 Key Architecture Change

**V5 Model:** Company → single sector → features for entire company
**V6 Model:** Company → multiple Facilities → each Facility has its own sector → features per facility

This means a single company can have a maritime facility, a manufacturing plant, and an energy facility — each with sector-appropriate features, terminology, and modules.

---

## Agent Hierarchy (V6)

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
│  │ [A2] neryth_fixer │    │ [A4] fixer_control│  │
│  │ Features, modules │    │ 14-step review    │  │
│  ├───────────────────┤    ├───────────────────┤  │
│  │ [A3] neryth_cyber │    │ [A5] neryht_tester│  │
│  │ Security harden   │    │ Production gate   │  │
│  ├───────────────────┤    └───────────────────┘  │
│  │ [A6] neryth_ux    │                           │
│  │ UI/UX design      │                           │
│  ├───────────────────┤                           │
│  │ [A7] neryth_ai    │                           │
│  │ AI/RAG engineer   │                           │
│  └───────────────────┘                           │
└──────────────────────────────────────────────────┘
```

### Agent Registry

| ID | Agent | Layer | Role | Skill Path | Access |
|----|-------|-------|------|------------|--------|
| A0 | `neryth_pm` | 0 | PM Orchestrator — decomposes tasks, delegates, enforces gates | `.claude/skills/neryth_pm/SKILL.md` | **READ-ONLY** |
| A1 | `neryth_analyst` | 1 | System Analyst — codebase analysis, specs, research | `.claude/skills/neryth_analyst/SKILL.md` | **READ-ONLY** |
| A1a/b | Web Researchers | 1 | Ephemeral — best practices, packages, patterns | Spawned by A1 | **WEB-ONLY** |
| A2 | `neryth_fixer` | 2 | Implementation Lead — features, RBAC, modules, i18n | `.claude/skills/neryth_fixer/SKILL.md` | **READ-WRITE** |
| A3 | `neryth_cybersec` | 2 | Security Engineer — OWASP, CORS, CSRF, tenant audit, RAG security | `.claude/skills/neryth_cybersec/SKILL.md` | **READ-WRITE** |
| A4 | `fixer_control` | 2 | Quality Gate — 14-step review, blocks regressions | `.claude/skills/fixer_control/SKILL.md` | **READ-ONLY** |
| A5 | `neryht_tester` | 2 | Production Gate — zero-tolerance, performance, load, AI/RAG testing | `.claude/skills/neryht_tester/SKILL.md` | **READ-ONLY** |
| A6 | `neryth_ux` | 2 | UI/UX Designer — mobile-first design, responsive, accessibility | `.claude/skills/neryth_ux/SKILL.md` | **READ-WRITE** |
| A7 | `neryth_ai` | 2 | AI/RAG Engineer — embeddings, chatbots, predictive AI | `.claude/skills/neryth_ai/SKILL.md` | **READ-WRITE** |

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
- `docker-compose.yml` / `Dockerfile` / `Caddyfile` — Infrastructure stable.
- `backend/src/middleware/tenantResolver.ts` — Core tenant isolation.
- Test infrastructure (`vitest.config.ts`, test helpers).
- God Dashboard (admin platform) — ALL changes are user-side only.

## Key Documents
- **V6 Plan**: `MULTI_SECTOR_PLAN_V6.html` — Full facility-level transformation plan
- **V5 Plan**: `MULTI_SECTOR_PLAN_V5.html` — Previous company-level plan (reference)
- **Agent Skills**: `.claude/skills/{agent_name}/SKILL.md`
- **Phase Commands**: `.claude/commands/v6-phase{1-10}.md`
- **Gate Commands**: `.claude/commands/v6-quality-gate.md`, `v6-final-gate.md`, `v6-ship-decision.md`

## Rules
- **NEVER skip a quality gate.** Run `/v6-quality-gate` after every phase.
- **NEVER start a phase before the previous phase's gate passes.**
- If `/v6-quality-gate` returns BLOCKING findings, fix before proceeding.
- **PM (A0) decides WHAT and WHEN. Analyst (A1) decides HOW. Implementers (A2/A3/A6/A7) DO. Gates (A4/A5) VERIFY.**
- AI features are **ACTIVE** in V6 — implemented in Phases 6-8.
- Every implementation must be verified via Chrome browser testing.
- 0 errors tolerance — no phase passes with any build/test/lint errors.

## Language
- Code: English only (variables, comments, commits)
- UI strings: English default, translated via i18n
- Project owner speaks Turkish — Turkish translation quality is critical
