# Neryth — Claude Code Project Configuration

## Project Overview
Multi-tenant maritime maintenance SaaS platform. Backend: Express + Prisma + PostgreSQL. Frontend: React 18 + TypeScript + Vite + Tailwind CSS.

## Agent Team

This project uses a 3-agent team structure for the pre-ship sprint. Each agent has a dedicated skill file in `.claude/skills/`.

| Agent | Role | Skill Path |
|-------|------|-----------|
| `neryth_fixer` | Implementation — writes all code changes | `.claude/skills/neryth_fixer/SKILL.md` |
| `fixer_control` | Quality gate — reviews changes after each phase | `.claude/skills/fixer_control/SKILL.md` |
| `neryth_cybersec` | Security hardening — audits and fixes vulnerabilities | `.claude/skills/neryth_cybersec/SKILL.md` |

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
  /security-final-audit → /fixer-control-final
```

### Quick Start
To run the entire sprint automatically in one go:
```
/run-sprint
```
This master command executes all phases sequentially with quality gates. See `.claude/commands/run-sprint.md`.

### Rules
- **NEVER skip a quality gate.** Run `/fixer-control-review` after every phase.
- **NEVER start a phase before the previous phase's review passes.**
- Commands within a phase are sequential — run them in the listed order.
- If `/fixer-control-review` returns BLOCKING findings, fix them before proceeding.
- The final `/fixer-control-final` is the ship/no-ship gate.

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
