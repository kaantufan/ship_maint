# Neryth — Claude Code Project Configuration

## Project Overview
Multi-tenant maritime maintenance SaaS platform. Backend: Express + Prisma + PostgreSQL. Frontend: React 18 + TypeScript + Vite + Tailwind CSS.

---

## Agent Hierarchy

This project uses a **multi-layer agent hierarchy** with clear separation of concerns. Each agent has a dedicated skill file and defined authority boundaries.

### Layer Diagram

```
KATMAN 0 — ORKESTRASYON
┌─────────────────────────────────────────────────────────┐
│  [A0] neryth_pm — Product Manager Orchestrator          │
│  Rol: Tüm agent'ları yöneten baş orkestratör            │
│  Yetki: Görev dağılımı, onay/red, kalite kapısı, ship   │
│  Kural: KOD YAZMAZ — sadece okur, analiz eder, delege   │
└────────────┬───────────────────────────────┬────────────┘
             │                               │
KATMAN 1 — PLANLAMA & ANALİZ                │
┌────────────▼──────────────────┐            │
│  [A1] neryth_analyst          │            │
│  Rol: Sistem Analisti         │            │
│  Yetki: Codebase analizi,     │            │
│  spec üretimi, araştırma      │            │
│  Kural: KOD YAZMAZ            │            │
│  ┌─────────────────────────┐  │            │
│  │ [A1a] Web Researcher #1 │  │            │
│  │ [A1b] Web Researcher #2 │  │            │
│  │ (ephemeral sub-agents)  │  │            │
│  └─────────────────────────┘  │            │
└───────────────────────────────┘            │
                                             │
KATMAN 2 — İMPLEMENTASYON & KALİTE          │
┌────────────────────────────────────────────▼────────────┐
│                                                         │
│  Implementation Agents          Quality Gates           │
│  ┌─────────────────────┐       ┌─────────────────────┐  │
│  │ [A2] neryth_fixer   │       │ [A4] fixer_control  │  │
│  │ Features, bugs, i18n│       │ Code review gate    │  │
│  ├─────────────────────┤       ├─────────────────────┤  │
│  │ [A3] neryth_cybersec│       │ [A5] neryht_tester  │  │
│  │ Security hardening  │       │ Production gate     │  │
│  ├─────────────────────┤       └─────────────────────┘  │
│  │ [A6] neryth         │                                │
│  │ UI Design System    │       Design Agents            │
│  ├─────────────────────┤       ┌─────────────────────┐  │
│  │ [A7] neryth_remake2 │       │ (neryth + remake2)  │  │
│  │ UI Patch/Cleanup    │       │ Visual design only  │  │
│  └─────────────────────┘       └─────────────────────┘  │
└─────────────────────────────────────────────────────────┘
```

### Agent Registry

| ID | Agent | Layer | Role | Skill Path | Code Access |
|----|-------|-------|------|------------|-------------|
| A0 | `neryth_pm` | 0 - Orchestration | PM Orchestrator — decomposes tasks, delegates, enforces gates, ship decision | `.claude/skills/neryth_pm/SKILL.md` | **READ-ONLY** |
| A1 | `neryth_analyst` | 1 - Planning | System Analyst — analyzes codebase, produces implementation specs, spawns researchers | `.claude/skills/neryth_analyst/SKILL.md` | **READ-ONLY** |
| A1a | Web Researcher #1 | 1 - Research | Ephemeral sub-agent — researches best practices, packages, patterns | Spawned by A1 | **WEB-ONLY** |
| A1b | Web Researcher #2 | 1 - Research | Ephemeral sub-agent — parallel research on specific questions | Spawned by A1 | **WEB-ONLY** |
| A2 | `neryth_fixer` | 2 - Implementation | Feature implementation — writes code, fixes bugs, removes modules, i18n | `.claude/skills/neryth_fixer/SKILL.md` | **READ-WRITE** |
| A3 | `neryth_cybersec` | 2 - Implementation | Security hardening — CORS, rate limiting, CSRF, auth, input validation | `.claude/skills/neryth_cybersec/SKILL.md` | **READ-WRITE** |
| A4 | `fixer_control` | 2 - Quality Gate | Code review — 10-step review protocol, blocks regressions | `.claude/skills/fixer_control/SKILL.md` | **READ-ONLY** |
| A5 | `neryht_tester` | 2 - Quality Gate | Production gate — zero-tolerance enforcement, 13 check areas | `.claude/skills/neryht_tester/SKILL.md` | **READ-ONLY** |
| A6 | `neryth` | 2 - Design | UI Design System — Neryth 3.0, visual design, tokens, layout | `.claude/skills/neryth/SKILL.md` | **READ-WRITE** |
| A7 | `neryth_remake2` | 2 - Design | UI Patch — navy cinematic cleanup, contrast, surfaces | `.claude/skills/neryth_remake2/SKILL.md` | **READ-WRITE** |

### Workflow: How Agents Collaborate

```
User Request
    │
    ▼
[A0] PM Orchestrator ────── Decompose & Plan
    │
    ├──► [A1] Analyst ────── Analyze codebase, produce spec
    │       │
    │       ├──► [A1a] Researcher ──► Return findings
    │       └──► [A1b] Researcher ──► Return findings
    │
    ▼
[A0] PM ────── Review spec, approve
    │
    ├──► [A2] Fixer ──────── Implement features/fixes
    ├──► [A3] Cybersec ───── Security hardening
    ├──► [A6] Neryth ─────── UI design changes
    └──► [A7] Remake2 ────── UI patch/cleanup
    │
    ▼
[A0] PM ────── Trigger quality gate
    │
    ├──► [A4] fixer_control ── Code review (10-step)
    └──► [A5] neryht_tester ── Production readiness
    │
    ▼
[A0] PM ────── Accept/Reject → Next phase or fix
```

### Delegation Rules

| Task Type | Delegate To | Gate After |
|-----------|-------------|------------|
| Codebase analysis, specs | A1 (neryth_analyst) | PM review |
| External research | A1 → A1a/A1b (Web Researchers) | Analyst synthesis |
| Feature implementation, bug fixes | A2 (neryth_fixer) | A4 (fixer_control) |
| Security hardening, vuln fixes | A3 (neryth_cybersec) | A4 + A5 |
| UI design (major) | A6 (neryth) | A4 (fixer_control) |
| UI fixes (contrast, theming) | A7 (neryth_remake2) | A4 (fixer_control) |
| Post-implementation review | A4 (fixer_control) | PM verdict |
| Production readiness | A5 (neryht_tester) | PM ship decision |

---

## Commands

### Orchestration Commands (PM — Layer 0)

| Command | Purpose | Agent |
|---------|---------|-------|
| `/run-sprint` | Execute full pre-ship sprint (all phases + gates) | A0 |
| `/plan-feature` | Decompose a feature into implementation plan | A0 → A1 |
| `/sprint-status` | Aggregated status of all phases and tasks | A0 |
| `/ship-decision` | Final ship/no-ship verdict | A0 |

### Analysis Commands (Analyst — Layer 1)

| Command | Purpose | Agent |
|---------|---------|-------|
| `/analyze-task` | Analyze codebase, produce implementation spec | A1 |
| `/analyze-impact` | Trace dependencies, assess change blast radius | A1 |
| `/research` | Spawn web researchers for external knowledge | A1 → A1a/A1b |

### Implementation Commands (Layer 2)

#### Phase 0: Module Removal
| Command | Agent |
|---------|-------|
| `/remove-compliance` | A2 |
| `/remove-surveys` | A2 |
| `/remove-certificates` | A2 |
| `/cleanup-orphans` | A2 |

#### Phase 1: Security Hardening
| Command | Agent |
|---------|-------|
| `/fix-cors` | A3 |
| `/fix-rate-limit` | A3 |
| `/fix-input-validation` | A3 |
| `/add-csrf` | A3 |
| `/audit-auth` | A3 |
| `/security-report` | A3 |

#### Phase 2: Feature Implementation
| Command | Agent |
|---------|-------|
| `/add-email-verification` | A2 |
| `/fix-password-visibility` | A2 |
| `/add-photo-upload` | A2 |
| `/fix-country-select` | A2 |
| `/add-camera-access` | A2 |

#### Phase 3: UI/UX Improvements
| Command | Agent |
|---------|-------|
| `/fix-dashboard` | A2 |
| `/fix-theme-compat` | A2 |

#### Phase 4: Internationalization
| Command | Agent |
|---------|-------|
| `/setup-i18n` | A2 |
| `/extract-i18n-strings` | A2 |
| `/create-language-packs` | A2 |

### Quality Gate Commands (Layer 2)

| Command | Purpose | Agent |
|---------|---------|-------|
| `/fixer-control-review` | 10-step quality gate after each phase | A4 |
| `/security-final-audit` | Full OWASP audit of final codebase | A3 |
| `/fixer-control-final` | Final ship gate (build, tests, coherence) | A4 |

---

## Sprint Plan

The full phased execution plan is in `.claude/NERYTH_SPRINT_PLAN.md`. Phases must be executed **in order** with quality gates between each.

### Phase Execution Order

```
Phase 0: Module Removal (cleanup first to reduce surface area)
  /remove-compliance → /remove-surveys → /remove-certificates → /cleanup-orphans
  Then: /fixer-control-review

Phase 1: Security Hardening
  /fix-cors → /fix-rate-limit → /fix-input-validation → /add-csrf → /audit-auth → /security-report
  Then: /fixer-control-review

Phase 2: Feature Implementation
  /add-email-verification → /fix-password-visibility → /add-photo-upload → /fix-country-select → /add-camera-access
  Then: /fixer-control-review

Phase 3: UI/UX Improvements
  /fix-dashboard → /fix-theme-compat
  Then: /fixer-control-review

Phase 4: Internationalization (last — touches all files)
  /setup-i18n → /extract-i18n-strings → /create-language-packs
  Then: /fixer-control-review

Phase 5: Final Validation
  /security-final-audit → /fixer-control-final → /ship-decision
```

### Quick Start
```
/run-sprint
```

### Rules
- **NEVER skip a quality gate.** Run `/fixer-control-review` after every phase.
- **NEVER start a phase before the previous phase's review passes.**
- Commands within a phase are sequential — run them in the listed order.
- If `/fixer-control-review` returns BLOCKING findings, fix them before proceeding.
- The final `/ship-decision` is the ship/no-ship gate.
- **PM (A0) decides WHAT to build and in what order.**
- **Analyst (A1) decides HOW to build it (produces specs).**
- **Implementers (A2/A3/A6/A7) DO the work.**
- **Quality gates (A4/A5) VERIFY the work.**

---

## Architecture Rules

### Tenant Isolation (CRITICAL)
Every database query MUST go through the Prisma client with tenant extension. Never use `prisma` directly — always use the tenant-scoped client from `req.tenantPrisma` or equivalent. Breaking tenant isolation is a **ship-blocker**.

### Error Contract
All API errors follow the format:
```json
{ "error": { "code": "ERROR_CODE", "message": "Human readable message" } }
```
Do not change this format. All new endpoints must follow it.

### Design System
Use the Neryth 3.1 design token system. See `.claude/skills/neryth/SKILL.md` for full design guidelines. Key rules:
- Use CSS custom variables (`--n-accent`, `--n-text`, `--n-bg`, etc.) — never hardcode colors
- Both light and dark themes must work — test in both
- Glassmorphism cards with `backdrop-filter: blur()`

### File Conventions
- Backend routes: `backend/src/routes/{module}.ts`
- Backend services: `backend/src/services/{module}Service.ts`
- Frontend pages: `frontend/src/pages/{PageName}.tsx`
- Frontend components: `frontend/src/components/{ComponentName}.tsx`
- i18n locales: `frontend/src/i18n/locales/{lang}.json`
- Tests: `backend/tests/{module}.test.ts`

### Build & Test Commands
```bash
# Backend build
cd backend && npx tsc --noEmit

# Frontend build
cd frontend && npx tsc --noEmit && npm run build

# Run tests
cd backend && npx vitest run

# Full build (both)
npm run build
```

### Import Rules
- No circular imports
- Shared types in `shared/types/`
- Frontend API calls through TanStack Query hooks
- State management through Zustand stores

## Things to NOT Touch
- `prisma/schema.prisma` — Schema is locked. No migrations without explicit approval.
- `docker-compose.yml` / `Dockerfile` / `Caddyfile` — Infrastructure is stable.
- `backend/src/middleware/tenantResolver.ts` — Core tenant isolation middleware.
- Test infrastructure (`vitest.config.ts`, test helpers) — Tests are passing at 85%+ coverage.

## Language
- Code: English only (variables, comments, commits)
- UI strings: English default, translated via i18n (Phase 4)
- Project owner speaks Turkish — Turkish translation quality is especially important
