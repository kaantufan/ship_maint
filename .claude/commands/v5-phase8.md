# /v5-phase8 — Final Validation & Load Test

## Objective
Comprehensive validation of the entire V5 implementation.

## Tests

### 8.1 All-Sector E2E
For EACH of 15 sectors:
1. Register with sector → correct features
2. Onboarding → sector terminology
3. Dashboard → correct widgets
4. Create WO → complete lifecycle
5. Sidebar → correct menu items

### 8.2 Maritime Regression (SHIP-BLOCKER)
Full maritime flow unchanged:
- Login → Dashboard → WO → PM → Certificates → Surveys → Fleet → Running Hours → BOM
- Health score calculation correct
- All existing features functional

### 8.3 RBAC Matrix Test
Each role × each endpoint category:
- SUPER_ADMIN: tenant management only
- ADMIN: full tenant access
- MANAGER: site-scoped management
- TECHNICIAN: assigned tasks only
- VIEWER: read-only
- REQUESTER: request form only

### 8.4 Security Penetration
- SQL injection on all text inputs
- XSS on all text inputs
- CSRF on all POST/PUT/DELETE
- JWT manipulation
- Cross-tenant access attempts
- Webhook SSRF attempts

### 8.5 Build & Audit
- `cd backend && npx tsc --noEmit` → 0 errors
- `cd frontend && npx tsc --noEmit && npm run build` → 0 errors
- `cd backend && npx vitest run` → all pass
- `npm audit --audit-level=high` → 0 high/critical
