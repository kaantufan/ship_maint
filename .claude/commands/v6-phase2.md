# V6 Phase 2: Facility-First Onboarding & Management

## Phase Objective
Redesign onboarding flow so admins create **facilities first, each with its own sector**. Users see only assigned facilities. Implement "Tesislerim" (My Facilities) page for facility management and switching.

---

## Tasks

### Task 1: Redesign Onboarding Flow
**Files:** `frontend/src/pages/Onboarding.tsx`, `backend/src/routes/auth.ts`

New flow:
1. User registers → email verification
2. Login → "Create your first facility" screen (not sector picker at company level)
3. Facility sector picker (15 sectors with icons, descriptions)
4. Facility details: name, identifier, facilityType (populated from sector preset)
5. Confirm & Done → Auto-logged in, assigned to facility, redirected to dashboard

**Route Changes:**
- POST `/auth/register` — still creates company
- POST `/facilities` — new route, auto-seeds defaults based on sector
- GET `/facilities/{facilityId}/settings` — facility admin page

**Verify:** Registration → facility creation flow works end-to-end.

---

### Task 2: Create Sector Picker Component
**File:** `frontend/src/components/SectorPicker.tsx`

Visual component with:
- 15 sector cards (grid layout, responsive)
- Icon, name, short description per sector
- Click to select → highlights selected
- "Next" button (enabled after selection)
- Stores selection in local state (passed to facility creation)

Example sectors:
- Maritime (anchor icon): "Shipping, ports, offshore"
- Aviation (airplane icon): "Aircraft, airports, maintenance"
- Healthcare (hospital icon): "Hospitals, clinics, equipment"

**Verify:** Renders all 15 sectors, selection logic works.

---

### Task 3: Create "Tesislerim" (My Facilities) Page
**File:** `frontend/src/pages/MyFacilities.tsx`

Page displays:
- Grid or list of user's assigned facilities
- Each card shows: facility name, identifier, sector badge, quick stats (active WOs, technicians, last activity)
- "Create new facility" button (admin only, opens creation flow)
- Click facility → set as current + redirect to dashboard
- Facility settings icon → opens facility admin page (admin only)
- Mobile: stacked cards, large tap targets

**Verify:** Non-admin users see only assigned facilities, admin can create/edit.

---

### Task 4: Create Facility Creation Flow
**Files:** `frontend/src/pages/FacilitySetup.tsx`, `backend/src/routes/facilities.ts`

Form steps:
1. Facility name (text input, required)
2. Facility identifier (e.g., "DOCK_001", required, unique per company)
3. Sector picker (from Task 2)
4. Facility type selection (dynamically populated from sectorPresets for chosen sector)
5. Review & confirm
6. Submit → POST `/facilities` with name, identifier, sector, facilityType

Response: `{ facilityId, sector, defaults: { facilityTypes, maintenanceTypes, ... } }`

**Verify:** Form validates input, sector selection populates facility types correctly.

---

### Task 5: Seed Facility Defaults Function
**File:** `backend/src/services/facilityService.ts`

Function `seedFacilityDefaults(facilityId, sector)`:
- Auto-creates default facilityTypes (per sector preset)
- Auto-creates default maintenanceTypes (PM, BREAKDOWN, UPGRADE, etc.)
- Auto-creates default ranks (if sector uses ranking)
- Auto-creates default checklist templates (if sector has templates)
- All scoped to facility (not company)

Example (Maritime):
```typescript
await seedFacilityDefaults(facilityId, 'MARITIME');
// Creates: facilityTypes = ["Vessel", "Port Equipment"]
//          maintenanceTypes = ["Hull Maintenance", "Engine PM", ...]
//          templates = ["Vessel Inspection Checklist", ...]
```

**Verify:** Defaults created correctly, no duplicates on re-seed.

---

### Task 6: Facility Dashboard Context
**Files:** `frontend/src/context/FacilityContext.tsx`, `frontend/src/pages/Dashboard.tsx`

Context that:
- Stores current facility ID (localStorage key: `currentFacilityId`)
- Stores current facility object (name, sector, settings)
- Provides `setCurrentFacility(facilityId)` function
- Sidebar/header updates to show current facility name + sector badge
- All pages inherit facility context (features, terminology scoped to facility)

Dashboard changes:
- Shows facility name at top
- Stats scoped to current facility (active WOs, upcoming PM, technicians, etc.)
- Bottom nav/sidebar reflects facility's modules (based on sector features)

**Verify:** Facility switching updates all context-dependent components.

---

### Task 7: User-Facility Assignment
**Files:** `backend/src/models/userFacility.ts`, `backend/src/routes/userManagement.ts`

Table/model: `UserFacilityAssignment`
- userId
- facilityId
- role (per-facility role, e.g., user can be TECHNICIAN in Facility A, MANAGER in Facility B)
- assignedAt

Rules:
- Non-admin users only see assigned facilities
- Admin users see all facilities in company
- Can assign/unassign users to/from facilities (admin only)
- Removing user from facility removes all tokens/sessions for that facility

**Verify:** Non-admin can only access assigned facilities, admin can see all.

---

### Task 8: Update Registration Route
**File:** `backend/src/routes/auth.ts`

POST `/auth/register`:
- Remove sector from registration payload
- Still creates company (no change)
- Return: `{ companyId, userId, message: "Please create your first facility" }`
- Frontend redirects to facility creation flow
- Sector is now per-facility, not per-company

**Verify:** Registration no longer asks for sector.

---

### Task 9: Facility Switching UI
**Files:** `frontend/src/components/Layout.tsx`, `frontend/src/components/FacilitySwitcher.tsx`

UI component for facility switching:
- Desktop: Header dropdown (shows current facility name + sector badge)
- Mobile: Bottom nav with facility switcher button
- Dropdown/modal shows list of user's assigned facilities
- Click to switch → updates context → redirects to dashboard
- Stores selection in localStorage

**Verify:** Switching works on desktop (header) and mobile (nav), state persists.

---

## Verification Steps

1. **Registration Flow:** Register new user → create facility → assigned to facility ✓
2. **Facility List:** Navigate to "Tesislerim" → see all assigned facilities ✓
3. **Facility Switching:** Click facility → context updates → dashboard reflects facility ✓
4. **Non-Admin Access:** Non-admin user cannot see/access other facilities ✓
5. **Sector Defaults:** Create facility → defaults seeded → check DB ✓
6. **Terminology:** Switch between facilities with different sectors → terminology updates ✓
7. **Mobile Responsive:** Test facility switcher on 320px viewport ✓

---

## Critical Notes

- **Facility first:** Sector is now per-facility, not per-company
- **Backward compatibility:** Existing single-facility setups still work (one facility per company)
- **Performance:** Cache facility list in frontend to avoid repeated API calls
- **User assignment:** Admins must explicitly assign users to facilities

---

## Gate
After completion, run `/quality-gate` before proceeding to Phase 3.
