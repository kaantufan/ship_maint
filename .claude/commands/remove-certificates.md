# /remove-certificates — Phase 0.3

**Agent:** neryth_fixer
**Phase:** 0 (Cleanup & Removal)
**Estimated Time:** 1h

## Objective
Remove the entire Certificates module (class society certificates with expiry tracking) from both backend and frontend.

## Steps

### Backend
1. Remove route file: `backend/src/routes/certificates.ts`
2. Remove route registration from `backend/src/routes/index.ts`
3. Comment out Prisma models with `// @deprecated — Removed in Phase 0`:
   - `Certificate`
   - Related enums (`CertificateStatus` if exists)
4. Remove certificate notification types (`CERTIFICATE_EXPIRING` etc.)
5. Remove certificate references from seed data
6. Check `backend/src/utils/notifications.ts` for certificate-related notification generators

### Frontend
1. Remove page: `frontend/src/pages/Certificates.tsx`
2. Remove route from `frontend/src/App.tsx`
3. Remove navigation item from `frontend/src/components/Layout.tsx`
4. Remove API module from `frontend/src/services/api.ts` — `certificatesAPI` section
5. Remove query keys from `frontend/src/services/queryKeys.ts`
6. Remove certificate references from Dashboard and Fleet pages (cert KPI cards, etc.)

### Shared
1. Remove certificate-related types from `shared/types/index.ts`

## Validation
```bash
grep -ri "certificate" frontend/src/ --include="*.ts" --include="*.tsx" | grep -v node_modules
cd backend && npx tsc --noEmit
cd frontend && npx tsc --noEmit
```
