# /remove-surveys — Phase 0.2

**Agent:** neryth_fixer
**Phase:** 0 (Cleanup & Removal)
**Estimated Time:** 1h

## Objective
Remove the entire Survey module (classification society surveys) from both backend and frontend.

## Steps

### Backend
1. Remove route file: `backend/src/routes/surveys.ts`
2. Remove route registration from `backend/src/routes/index.ts`
3. Comment out Prisma models with `// @deprecated — Removed in Phase 0`:
   - `Survey`
   - Related enums (`SurveyType`, `SurveyStatus` if they exist)
4. Remove survey references from seed data

### Frontend
1. Remove page: `frontend/src/pages/Surveys.tsx`
2. Remove route from `frontend/src/App.tsx`
3. Remove navigation item from `frontend/src/components/Layout.tsx`
4. Remove API module from `frontend/src/services/api.ts` — `surveysAPI` section
5. Remove query keys from `frontend/src/services/queryKeys.ts`
6. Remove survey references from Dashboard stats if present

### Shared
1. Remove survey-related types from `shared/types/index.ts`

## Validation
```bash
grep -ri "survey" frontend/src/ --include="*.ts" --include="*.tsx" | grep -v node_modules
cd backend && npx tsc --noEmit
cd frontend && npx tsc --noEmit
```
