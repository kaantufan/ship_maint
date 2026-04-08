# /v5-phase1 — Schema + Sector Config + RBAC Foundation

## Objective
Establish the database schema, sector presets configuration, and RBAC middleware foundation.

## Tasks

### 1.1 Prisma Schema Update
- Add `sector String @default("maritime")` to Company model
- Add REQUESTER to Role enum if not present
- Run migration: `npx prisma migrate dev --name add-company-sector`
- Verify existing companies get "maritime" default

### 1.2 Sector Presets Config
- Create `backend/src/config/sectorPresets.ts`
- Define SectorKey type: 15 sectors (default + 14)
- Define SectorPreset interface with ALL fields:
  - key, label, icon, terminology, features, facilityTypes
  - maintenanceTypes, ranks, certificateTypes, compliancePresets
  - surveyTypes, runningHoursLabel, healthScoreWeights
  - checklistTemplates, slaDefaults
- Implement ALL 15 sector presets with full data
- V5 UNIVERSAL modules (all sectors ON): checklistBuilder, ranks, sla, fleet, runningHours, bom
- Sector-specific (varies): certificates, surveys, compliance

### 1.3 RBAC Middleware
- Create/update `backend/src/middleware/rbac.ts`
- 6 roles: SUPER_ADMIN, ADMIN, MANAGER, TECHNICIAN, VIEWER, REQUESTER
- requireRole(minimumRole) middleware
- Deny-by-default: unlisted actions = blocked
- Role hierarchy enforcement: no self-elevation
- Last admin protection

### 1.4 Middleware Chain
Ensure request processing order:
rateLimiter → helmet → cors → authenticate → tenantResolver → checkFeature → requireRole → validateInput → handler → auditLog

## Acceptance Criteria
- [ ] Migration runs successfully, existing data intact
- [ ] All 15 sector presets compile without errors
- [ ] requireRole() blocks unauthorized access (test each role)
- [ ] Backend build: 0 errors
- [ ] Maritime sector: unchanged behavior
