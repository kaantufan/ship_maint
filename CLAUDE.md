# Neryth — Claude Code Project Configuration (V5)

## Project Overview
Neryth is a **multi-tenant, multi-sector CMMS SaaS platform** supporting 15 industry sectors. Software-only — no hardware/sensor dependencies. All physical measurements (running hours, mileage, temperature) are entered manually by technicians.

**Tech Stack:**
- Backend: Node 20 / Express 4 / Prisma 5 / PostgreSQL 16 / Redis 7 / BullMQ 5
- Frontend: React 18 / Vite 5 / TypeScript / Zustand / TanStack Query / Tailwind CSS
- Auth: JWT + refresh tokens, bcrypt, RBAC middleware
- i18n: react-i18next (11 languages)

---

## Agent Hierarchy (V5)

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
│  │ Features, modules │    │ 12-step review    │  │
│  ├───────────────────┤    ├───────────────────┤  │
│  │ [A3] neryth_cyber │    │ [A5] neryht_tester│  │
│  │ Security harden   │    │ Production gate   │  │
│  └───────────────────┘    └───────────────────┘  │
└──────────────────────────────────────────────────┘
```

### Agent Registry

| ID | Agent | Layer | Role | Skill Path | Access |
|----|-------|-------|------|------------|--------|
| A0 | `neryth_pm` | 0 | PM Orchestrator — decomposes tasks, delegates, enforces gates | `.claude/skills/neryth_pm/SKILL.md` | **READ-ONLY** |
| A1 | `neryth_analyst` | 1 | System Analyst — codebase analysis, specs, research | `.claude/skills/neryth_analyst/SKILL.md` | **READ-ONLY** |
| A1a/b | Web Researchers | 1 | Ephemeral — best practices, packages, patterns | Spawned by A1 | **WEB-ONLY** |
| A2 | `neryth_fixer` | 2 | Implementation Lead — features, RBAC, modules, i18n | `.claude/skills/neryth_fixer/SKILL.md` | **READ-WRITE** |
| A3 | `neryth_cybersec` | 2 | Security Engineer — OWASP, CORS, CSRF, tenant audit | `.claude/skills/neryth_cybersec/SKILL.md` | **READ-WRITE** |
| A4 | `fixer_control` | 2 | Quality Gate — 12-step review, blocks regressions | `.claude/skills/fixer_control/SKILL.md` | **READ-ONLY** |
| A5 | `neryht_tester` | 2 | Production Gate — zero-tolerance, performance, load | `.claude/skills/neryht_tester/SKILL.md` | **READ-ONLY** |

### Delegation Rules

| Task Type | Delegate To | Gate After |
|-----------|-------------|------------|
| Codebase analysis, specs | A1 (analyst) | PM review |
| External research | A1 → A1a/A1b | Analyst synthesis |
| Feature implementation | A2 (fixer) | A4 (fixer_control) |
| Security hardening | A3 (cybersec) | A4 + A5 |
| Post-implementation review | A4 (fixer_control) | PM verdict |
| Production readiness | A5 (neryht_tester) | PM ship decision |

---

## V5 Commands

### Master Command
```
/run-v5      — Execute the full 8-phase V5 plan with quality gates
```

### Phase Commands

| Command | Phase | Description |
|---------|-------|-------------|
| `/v5-phase1` | 1 | Schema + Sector Config + RBAC Foundation |
| `/v5-phase2` | 2 | Registration + Onboarding + Sector Selection |
| `/v5-phase3` | 3 | Frontend Feature Gating + RBAC UI |
| `/v5-phase4` | 4 | Backend Guards + Checklist + SLA + Common Features |
| `/v5-phase5` | 5 | i18n + Terminology + UI Polish |
| `/v5-phase6` | 6 | Reporting + Webhook + API Gateway |
| `/v5-phase7` | 7 | Settings + Admin Panel + Final Polish |
| `/v5-phase8` | 8 | Final Validation & Load Test |

### Gate Commands

| Command | Purpose | Agent |
|---------|---------|-------|
| `/quality-gate` | 8-point quality check after each phase | A4 |
| `/final-gate` | Production readiness check | A5 |
| `/ship-decision` | Final ship/no-ship verdict | A0 |

### Phase Execution Order

```
Phase 1: Schema + Sector Config + RBAC Foundation
  → /quality-gate

Phase 2: Registration + Onboarding + Sector Selection
  → /quality-gate

Phase 3: Frontend Feature Gating + RBAC UI
  → /quality-gate

Phase 4: Backend Guards + Checklist + SLA + Common Features
  → /quality-gate

Phase 5: i18n + Terminology + UI Polish
  → /quality-gate

Phase 6: Reporting + Webhook + API Gateway
  → /quality-gate

Phase 7: Settings + Admin Panel + Final Polish
  → /quality-gate

Phase 8: Final Validation & Load Test
  → /final-gate → /ship-decision
```

### Quick Start
```
/run-v5
```

---

## V5 Multi-Sector Architecture

### 15 Sectors
Default (base), Maritime, Aviation, Healthcare, Manufacturing, Facility Management, Transportation, Energy, Telecommunications, Agriculture, Hospitality, Education, Retail, Construction, Water & Wastewater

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

### Feature Gating
- Backend: `checkFeature()` middleware on routes
- Frontend: `useCompanyFeatures()` hook for conditional rendering
- Config: Sector presets define which features are enabled by default

### Universal Modules (all sectors)
Checklist Builder, Ranks, SLA, Fleet/Sites, Running Hours, BOM

### Sector-Specific Modules
Certificates, Surveys, Compliance (enabled per sector preset)

### Middleware Chain Order
```
rateLimiter → helmet → cors → authenticate → tenantResolver
→ checkFeature → requireRole → validateInput → handler → auditLog
```

---

## Architecture Rules

### Tenant Isolation (CRITICAL)
Every database query MUST go through the Prisma client with tenant extension. Never use `prisma` directly — always use the tenant-scoped client from `req.tenantPrisma`. Breaking tenant isolation is a **ship-blocker**.

### Error Contract
```json
{ "error": { "code": "ERROR_CODE", "message": "Human readable message" } }
```

### File Conventions
- Backend routes: `backend/src/routes/{module}.ts`
- Backend services: `backend/src/services/{module}Service.ts`
- Frontend pages: `frontend/src/pages/{PageName}.tsx`
- Frontend components: `frontend/src/components/{ComponentName}.tsx`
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
- `prisma/schema.prisma` — Schema locked. No migrations without explicit approval.
- `docker-compose.yml` / `Dockerfile` / `Caddyfile` — Infrastructure stable.
- `backend/src/middleware/tenantResolver.ts` — Core tenant isolation.
- Test infrastructure (`vitest.config.ts`, test helpers).

## Key Documents
- **V5 Plan**: `MULTI_SECTOR_PLAN_V5.html` — Full multi-sector transformation plan
- **Test Scenarios**: `.claude/TEST_SCENARIOS_V5.md` — 200+ manual test scenarios, 16 categories
- **Agent Skills**: `.claude/skills/{agent_name}/SKILL.md`
- **Phase Commands**: `.claude/commands/v5-phase{1-8}.md`

## Rules
- **NEVER skip a quality gate.** Run `/quality-gate` after every phase.
- **NEVER start a phase before the previous phase's gate passes.**
- If `/quality-gate` returns BLOCKING findings, fix before proceeding.
- **PM (A0) decides WHAT and WHEN. Analyst (A1) decides HOW. Implementers (A2/A3) DO. Gates (A4/A5) VERIFY.**
- AI features are **suspended** — documented in V5 plan for future integration.

## Language
- Code: English only (variables, comments, commits)
- UI strings: English default, translated via i18n
- Project owner speaks Turkish — Turkish translation quality is critical
