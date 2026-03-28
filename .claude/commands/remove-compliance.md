# /remove-compliance — Phase 0.1

**Agent:** neryth_fixer
**Phase:** 0 (Cleanup & Removal)
**Estimated Time:** 2h

## Objective
Remove the entire Compliance module (ISM, SOLAS, MARPOL framework tracking) from both backend and frontend.

## Steps

### Backend
1. Read and understand `backend/src/routes/compliance.ts` — note all endpoints
2. Remove route file: `backend/src/routes/compliance.ts`
3. Remove route registration from `backend/src/routes/index.ts` (the `complianceRouter` line)
4. Check for compliance references in services — remove any compliance-specific service logic
5. Comment out (do NOT delete) Prisma models with `// @deprecated — Removed in Phase 0`:
   - `ComplianceFramework`
   - `ComplianceSection`
   - `ComplianceCheck`
6. Remove compliance-related notification types if any
7. Remove compliance from seed data (`backend/prisma/seed.ts`)

### Frontend
1. Remove page: `frontend/src/pages/Compliance.tsx`
2. Remove route from `frontend/src/App.tsx` — the `/compliance` route
3. Remove navigation item from `frontend/src/components/Layout.tsx` — "Compliance" in sidebar
4. Remove API module from `frontend/src/services/api.ts` — `complianceAPI` section
5. Remove query keys from `frontend/src/services/queryKeys.ts` — `compliance` key factory
6. Remove any compliance imports from Dashboard or other pages

### Shared
1. Remove compliance-related types from `shared/types/index.ts`

## Validation
```bash
grep -ri "compliance" frontend/src/ --include="*.ts" --include="*.tsx" | grep -v node_modules
grep -ri "compliance" backend/src/ --include="*.ts" | grep -v node_modules | grep -v ".test." | grep -v "prisma"
cd backend && npx tsc --noEmit
cd frontend && npx tsc --noEmit
```
Both greps should return 0 results (excluding prisma schema comments). Both builds must pass.
