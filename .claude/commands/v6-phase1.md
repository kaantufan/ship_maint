# V6 Phase 1: Foundation — Schema + Facility-Level Sectors + RBAC

## Phase Objective
Transform from company-level to **facility-level sector architecture**. Each facility in a company can now have its own sector (Maritime, Aviation, Healthcare, etc.), enabling true multi-sector support within a single tenant.

---

## Tasks

### Task 1: Update Prisma Schema — Add `sector` to Facility Model
**File:** `backend/prisma/schema.prisma`

Add `sector` enum field to the `Facility` model:

```prisma
enum Sector {
  DEFAULT
  MARITIME
  AVIATION
  HEALTHCARE
  MANUFACTURING
  FACILITY_MANAGEMENT
  TRANSPORTATION
  ENERGY
  TELECOMMUNICATIONS
  AGRICULTURE
  HOSPITALITY
  EDUCATION
  RETAIL
  CONSTRUCTION
  WATER_WASTEWATER
}

model Facility {
  // ... existing fields ...
  sector Sector @default(DEFAULT)
  // ... rest of fields ...
}
```

**Validation:** TypeScript compile, Prisma type generation.

---

### Task 2: Create Sector Presets Configuration
**File:** `backend/src/config/sectorPresets.ts`

Create a sector-to-features map. Each sector defines:
- Feature flags (enabled/disabled modules)
- Default terminology (Work Order → Task, Technician → Mechanic, etc.)
- Default facility types (for that sector)
- Default maintenance types (PM, BREAKDOWN, UPGRADE, etc.)
- Checklist templates (pre-built for quick setup)

Example structure:

```typescript
export const sectorPresets: Record<Sector, SectorPreset> = {
  DEFAULT: { features: { ... }, terminology: { ... }, facilityTypes: [...], ... },
  MARITIME: { features: { ... }, terminology: { workOrder: "Maintenance Task", ... }, ... },
  AVIATION: { features: { ... }, terminology: { ... }, ... },
  // ... 15 sectors total
};
```

**Verify:** Import in services, no circular dependencies.

---

### Task 3: Update RBAC — 6-Role System with Deny-by-Default
**File:** `backend/src/config/rbac.ts`

Define role hierarchy:
```
SUPER_ADMIN > ADMIN > MANAGER > TECHNICIAN > VIEWER > REQUESTER
```

Blocking rules (deny-by-default):
1. REQUESTER: Cannot see costs, technician assignments, or SLA data
2. VIEWER: No write access anywhere
3. TECHNICIAN: Cannot modify PM schedules, approve WOs, or change facility settings
4. MANAGER: Cannot change company settings or manage billing
5. ADMIN: Cannot access other tenants or system-level config
6. SUPER_ADMIN: Full access (both tenants and system)
7. Role changes require same-level or higher authority
8. Self-role-elevation blocked

**Verify:** RBAC config loads, role hierarchy correct.

---

### Task 4: Create `requireRole()` Middleware
**File:** `backend/src/middleware/requireRole.ts`

Middleware that:
- Checks user's role for current facility
- Compares against allowed roles (parameter)
- Returns 403 Forbidden if user lacks role
- Preserves role in `req.user.role`

Example usage:
```typescript
router.post('/work-orders', requireRole('TECHNICIAN'), createWorkOrder);
```

**Verify:** Compile, test with multiple roles.

---

### Task 5: Create `checkFacilityFeature()` Middleware
**File:** `backend/src/middleware/checkFacilityFeature.ts`

Middleware that:
- Retrieves facility from `req.facility` (set by facilityResolver)
- Looks up facility's sector
- Checks if feature is enabled for that sector (via sectorPresets)
- Returns 403 Feature Not Enabled if disabled
- Preserves feature in `req.feature`

Example usage:
```typescript
router.get('/sla', checkFacilityFeature('SLA'), getSLA);
```

**Verify:** Feature gating works per sector.

---

### Task 6: Create `facilityResolver` Middleware
**File:** `backend/src/middleware/facilityResolver.ts`

Middleware that:
- Extracts facility ID from query param (`?facilityId=`) or header (`X-Facility-ID`)
- Verifies user has access to that facility (via UserFacilityAssignment table)
- Loads facility details (sector, name, etc.)
- Sets `req.facility` for downstream handlers
- For non-admin: only allows viewing assigned facilities

**Verify:** Facility resolution works, non-admin users blocked from other facilities.

---

### Task 7: Update Frontend Hook — `useCompanyFeatures()` → `useFacilityFeatures()`
**File:** `frontend/src/hooks/useFacilityFeatures.ts`

Replaces `useCompanyFeatures()` hook. Returns:
- Feature flags for current facility (not company)
- Scoped to facility's sector
- Updates when facility changes

Example:
```typescript
const { features } = useFacilityFeatures(); // { SLA: true, CERTIFICATES: false, ... }
```

**Verify:** Hook returns correct features per facility, no crashes on facility switch.

---

### Task 8: Update Frontend Hook — `useTerminology()` 
**File:** `frontend/src/hooks/useTerminology.ts`

Update hook to:
- Read facility's sector (from global state or context)
- Return sector-specific terminology (Work Order vs Task, etc.)
- Update when facility changes

Example:
```typescript
const { workOrder, technician } = useTerminology();
// Maritime: { workOrder: "Job", technician: "Crew Member" }
// Aviation: { workOrder: "Task", technician: "Mechanic" }
```

**Verify:** Terminology changes correctly when switching facilities.

---

## Verification Steps

1. **TypeScript Build:** `cd backend && npx tsc --noEmit` (no errors)
2. **Frontend Build:** `cd frontend && npx tsc --noEmit && npm run build` (no errors)
3. **Linting:** `npm run lint` (no errors)
4. **Schema:** Prisma schema loads without migration errors
5. **RBAC:** Manually verify 6 roles load in config
6. **Middleware chain:** Check order: rateLimiter → helmet → cors → authenticate → tenantResolver → facilityResolver → checkFeature → requireRole → handler

---

## Critical Notes

- **DO NOT touch** `prisma/schema.prisma` migrations without explicit approval (only add enum + field)
- **DO NOT touch** `backend/src/middleware/tenantResolver.ts` — core tenant isolation
- **DO NOT touch** docker files or infrastructure
- **Facility-scoping:** All downstream services must use facility's sector, not company's

---

## Gate
After completion, run `/quality-gate` before proceeding to Phase 2.
