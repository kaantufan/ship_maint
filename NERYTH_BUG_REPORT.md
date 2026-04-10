# Neryth V6 - QA Test Bug Report
**Test Date:** 2026-04-10
**Tester:** Claude (Automated QA)
**Admin Account:** ops.admin@demo.com
**App URL:** http://localhost:5173

---

## Test Summary
| Category | Tests | Passed | Failed | Blocked |
|----------|-------|--------|--------|---------|
| Login/Auth | 3 | 2 | 1 | 0 |
| Facility Management | 5 | 3 | 2 | 0 |
| Personnel/Workers | 4 | 2 | 1 | 1 |
| Assets/Fleet | 3 | 1 | 2 | 0 |
| Work Orders | 6 | 3 | 3 | 0 |
| Maintenance | 3 | 0 | 1 | 2 |
| Reports/Dashboard | 2 | 1 | 1 | 0 |
| Input Validation | 3 | 1 | 2 | 0 |
| V6 Features | 5 | 2 | 3 | 0 |
| UI/UX & i18n | 8 | 2 | 6 | 0 |
| **TOTAL** | **42** | **17** | **22** | **3** |

---

## Bugs Found

### BUG-001 (CRITICAL - BLOCKER)
- **Severity:** Critical
- **What:** POST /api/parts returns 500 Internal Server Error for ALL part creation attempts
- **Steps to Reproduce:**
  1. Login as admin
  2. Navigate to any facility detail page
  3. Attempt to create a new part via API: `POST /api/parts` with valid systemId, name, partNumber
  4. Server responds with 500 error
- **Expected:** Part is created successfully and appears in the system
- **Actual:** 500 error - server crashes on part creation. All facilities show "0 parts"
- **Possible Triggers:** V6 schema migration likely added new required relations (e.g., facilityType, sector fields) that aren't being satisfied during part creation. The Prisma model may have new non-nullable fields that the create endpoint doesn't provide.
- **Impact:** Cascading - blocks maintenance record creation (BUG-009), makes system hierarchy incomplete, Fleet shows 0 parts for all facilities
- **Console:** `AxiosError: Request failed with status code 500` in `loadParts` (WorkOrders.tsx:158)

---

### BUG-002 (HIGH)
- **Severity:** High
- **What:** All facilities display "General" or "GENERAL" sector type instead of their actual assigned sector
- **Steps to Reproduce:**
  1. Login as admin
  2. Navigate to Stations page
  3. Observe sector tags on each facility card
  4. Also visible in facility switcher dropdown
- **Expected:** Facilities show their assigned sector: MV Marmara Star = MARITIME, Istanbul Central Hospital = HEALTHCARE, Aegean Wind Farm = ENERGY, etc.
- **Actual:** All facilities show "General" or "GENERAL" regardless of their actual sector assignment. Only facilities with explicit facilityType records show a type tag (e.g., "Vessel", "Workshop")
- **Possible Triggers:** The V6 sector field is stored at the facility level but the UI reads from facilityType instead of sector. API-created facilities may not have facilityType records auto-created.
- **Screenshot:** Visible on Stations page and facility switcher dropdown

---

### BUG-003 (HIGH - cascading from BUG-001)
- **Severity:** High
- **What:** All facilities display "0 parts" in Fleet overview cards
- **Steps to Reproduce:**
  1. Navigate to Fleet page
  2. Observe the system/parts count on each facility card
- **Expected:** Facilities should show accurate parts count based on created parts
- **Actual:** All cards show "X systems - 0 parts" (e.g., "5 systems - 0 parts")
- **Possible Triggers:** Direct cascade from BUG-001 - parts cannot be created via API

---

### BUG-004 (MEDIUM)
- **Severity:** Medium
- **What:** Breadcrumb navigation shows raw UUID instead of human-readable facility name
- **Steps to Reproduce:**
  1. Navigate to Fleet page
  2. Click on any facility card to open detail view
  3. Observe the breadcrumb path at top of page
- **Expected:** Breadcrumb shows: Dashboard > Stations > Aegean Wind Farm
- **Actual:** Breadcrumb shows: Dashboard > Stations > 134207cd-6188-467f-8dcc-b05e24f07290 > Aegean Wind Farm
- **Possible Triggers:** The facility detail route includes the ID in the URL path, and the breadcrumb component renders the URL segment directly instead of resolving it to a name

---

### BUG-005 (MEDIUM)
- **Severity:** Medium
- **What:** Fleet page facility cards render with extremely low opacity on initial load, nearly invisible
- **Steps to Reproduce:**
  1. Navigate to Fleet page (http://localhost:5173/fleet)
  2. Observe the facility cards below the search bar - they are barely visible
  3. Scroll down and cards become fully visible
- **Expected:** Cards should render at full opacity immediately
- **Actual:** Cards render with ~10-15% opacity, almost invisible. After scrolling, they appear at full opacity
- **Possible Triggers:** CSS animation/transition on scroll-into-view that starts at opacity:0 but doesn't trigger properly for cards already in viewport on load. Possibly an IntersectionObserver-based animation that doesn't fire for initially-visible elements.

---

### BUG-006 (HIGH - DATA LEAK)
- **Severity:** High
- **What:** Work Order list shows work orders from ALL facilities regardless of currently selected facility context
- **Steps to Reproduce:**
  1. Switch to MV Marmara Star facility via the facility switcher
  2. Navigate to Work Orders page
  3. Observe the work order list
- **Expected:** Only work orders belonging to MV Marmara Star should be visible
- **Actual:** Work orders from all facilities (Bursa, Tuzla, Aegean, Antalya, Hospital, etc.) are visible. The "All Facilities" dropdown filter is set by default, but a user should only see their assigned facility's WOs.
- **Possible Triggers:** The Work Orders query doesn't apply facility-level filtering from the current facility context. The "All Facilities" default filter bypasses facility isolation. For non-admin roles, this would be a data leak.

---

### BUG-007 (MEDIUM)
- **Severity:** Medium
- **What:** Work Order "Assigned Person" dropdown shows ALL personnel across ALL facilities, not scoped to the selected facility
- **Steps to Reproduce:**
  1. Open Work Orders page
  2. Click to create a new work order (or edit existing)
  3. Open the "Assigned Person" dropdown
- **Expected:** Only personnel assigned to the currently selected facility should appear
- **Actual:** Personnel from all facilities are listed in the dropdown
- **Possible Triggers:** The personnel endpoint doesn't filter by facilityId when populating the assignment dropdown

---

### BUG-008 (CRITICAL - BLOCKER)
- **Severity:** Critical
- **What:** No admin-level workflow exists to activate/approve newly invited personnel. All created workers are stuck in PENDING status and cannot login.
- **Steps to Reproduce:**
  1. Login as admin
  2. Navigate to Personnel page
  3. Click "Yeni Personel" to invite a new worker
  4. Fill in details and submit - user is created with status=PENDING, emailVerified=false
  5. Navigate to the user's profile - no "Approve" or "Activate" button exists
  6. The user cannot login (returns "Account pending approval" error)
- **Expected:** Admin should be able to approve/activate workers directly, or there should be a bulk-approve mechanism. At minimum, the verify-email flow should be accessible.
- **Actual:** Workers are permanently stuck in PENDING status. The only paths to APPROVED are: (a) verify-email endpoint (requires emailVerificationToken that is never sent in dev), (b) God Dashboard approve (requires separate admin JWT). Neither is accessible to a regular admin.
- **Possible Triggers:** The user lifecycle assumes email verification works, but in development environments without email service, there's no fallback. Missing: admin manual-approve button on Personnel detail page.

---

### BUG-009 (HIGH - cascading from BUG-001)
- **Severity:** High
- **What:** Maintenance record creation is completely blocked because it requires a partId, and no parts can be created (BUG-001)
- **Steps to Reproduce:**
  1. Navigate to Maintenance page
  2. Click "Yeni Kayit" (New Record) to create a maintenance record
  3. The Part field is required but Part dropdown either shows no options or 500 error
- **Expected:** Parts should be selectable from the dropdown, allowing maintenance record creation
- **Actual:** Maintenance record cannot be created due to cascading part creation failure
- **Possible Triggers:** Direct cascade from BUG-001. The validator requires partId (UUID) as a mandatory field.

---

### BUG-010 (LOW)
- **Severity:** Low
- **What:** Breadcrumb shows lowercase route names instead of properly capitalized page titles
- **Steps to Reproduce:**
  1. Navigate to Certificates page - breadcrumb shows "certificates" (lowercase)
  2. Navigate to Surveys page - breadcrumb shows "surveys" (lowercase)
- **Expected:** Breadcrumb should show "Certificates", "Surveys" (capitalized)
- **Actual:** Shows raw URL path segment in lowercase: "certificates", "surveys"
- **Possible Triggers:** Breadcrumb component reads from URL path directly without a title lookup map

---

### BUG-011 (MEDIUM - i18n)
- **Severity:** Medium
- **What:** Certificates page filter dropdown mixes Turkish and English: "Tumu Stations" instead of "Tumu Istasyonlar" or "All Stations"
- **Steps to Reproduce:**
  1. Navigate to Certificates page
  2. Observe the filter dropdown on the right
- **Expected:** Consistent language - either fully Turkish or fully English
- **Actual:** "Tumu Stations" mixes Turkish "Tumu" prefix with English "Stations"
- **Possible Triggers:** i18n key missing for facility/station filter label in Turkish locale

---

### BUG-012 (MEDIUM - i18n)
- **Severity:** Medium
- **What:** Surveys page has zero Turkish translation - entire page is in English
- **Steps to Reproduce:**
  1. Set language to Turkish (default)
  2. Navigate to Surveys page
- **Expected:** Page should be fully translated to Turkish like other pages
- **Actual:** All text is English: "Surveys", "No surveys found", "Start by adding a new survey", "Add First Survey"
- **Possible Triggers:** Turkish i18n keys missing entirely for the Surveys module in the locale file

---

### BUG-013 (LOW - i18n)
- **Severity:** Low
- **What:** Settings page table column headers ("Name", "Level", "Description", "Permissions") remain in English when UI is in Turkish
- **Steps to Reproduce:**
  1. Navigate to Settings page
  2. Click on Tesis Turleri or Rutbeler tabs
  3. Observe column headers
- **Expected:** Column headers should be translated: "Ad", "Seviye", "Aciklama", "Izinler"
- **Actual:** Headers remain in English: "Name", "Level", "Description", "Permissions"
- **Possible Triggers:** Missing i18n keys for settings table column headers

---

### BUG-014 (MEDIUM - UX)
- **Severity:** Medium
- **What:** Facility switcher dropdown text has extremely low contrast/opacity, making facility names hard to read
- **Steps to Reproduce:**
  1. Click on the facility name in the top breadcrumb bar to open the switcher
  2. Observe the dropdown items
- **Expected:** Facility names should be clearly readable with good contrast
- **Actual:** Text appears very faint/washed out, approximately 40-50% opacity against white background
- **Possible Triggers:** CSS opacity or color property set too light on dropdown items. Possibly inheriting a disabled/inactive style.

---

### BUG-015 (HIGH)
- **Severity:** High
- **What:** Facility switcher dropdown only shows 7 of 9 total facilities. "Test Gemi" and "Tuzla Shipyard Dock-A" are missing.
- **Steps to Reproduce:**
  1. Click facility switcher in breadcrumb
  2. Scroll through the entire dropdown list
  3. Count facilities - only 7 appear
  4. Cross-reference with Fleet page which shows 9 total facilities
- **Expected:** All 9 facilities should appear in the switcher
- **Actual:** Missing: "Test Gemi" and "Tuzla Shipyard Dock-A"
- **Possible Triggers:** The facility switcher query may filter by sector != null, or by facilities that have a facilityType assignment. These two facilities may lack the required V6 sector/type linkage.

---

### BUG-016 (MEDIUM)
- **Severity:** Medium
- **What:** /dashboard route returns 404 "Sayfa Bulunamadi" after switching facility via the facility switcher
- **Steps to Reproduce:**
  1. Switch to MV Marmara Star via facility switcher
  2. Click "Dashboard" in sidebar
  3. Page shows 404 error
  4. Navigate to root "/" instead and dashboard loads correctly
- **Expected:** /dashboard route should load the dashboard page
- **Actual:** 404 page appears. Only "/" (root) loads the dashboard.
- **Possible Triggers:** React Router configuration doesn't include "/dashboard" as a valid route - the dashboard is only mapped to "/". The sidebar "Dashboard" link likely points to "/dashboard" while the actual route is "/".

---

### BUG-017 (MEDIUM - i18n)
- **Severity:** Medium
- **What:** Work Order page stat card labels ("Draft", "Open", "In Progress", "Completed (30d)", "Overdue") are not translated to Turkish
- **Steps to Reproduce:**
  1. Navigate to Work Orders page
  2. Observe the colored stat cards at the top
- **Expected:** Labels should be in Turkish: "Taslak", "Acik", "Devam Ediyor", "Tamamlanan (30g)", "Gecikmiş"
- **Actual:** Labels remain in English
- **Possible Triggers:** Missing i18n keys for work order status stat cards

---

### BUG-018 (MEDIUM - i18n)
- **Severity:** Medium
- **What:** Work Order creation modal has mixed language - modal title is Turkish ("Yeni Is Emri") but all field labels are English
- **Steps to Reproduce:**
  1. Navigate to Work Orders page
  2. Click the create button to open "Yeni Is Emri" modal
  3. Observe field labels
- **Expected:** Consistent language throughout the modal
- **Actual:** Modal title "Yeni Is Emri" is Turkish, but all fields are English: "Title", "Type", "Priority", "Description", "Facility", "System", "Part", "Scheduled Date", "Due Date", "Estimated Duration (hours)", "Assigned Person", "Checklist", "Notes". Only "Iptal"/"Olustur" buttons and "Ek notlar..." placeholder are Turkish.
- **Possible Triggers:** Field labels are hardcoded in English in the component JSX instead of using i18n translation keys

---

### BUG-019 (MEDIUM)
- **Severity:** Medium
- **What:** Work Order creation form shows no visual validation errors when submitting with empty required fields
- **Steps to Reproduce:**
  1. Open "Yeni Is Emri" modal
  2. Leave "Title" field empty (marked with *)
  3. Click "Olustur" (Create) button
  4. No error message, no red border, no feedback whatsoever
- **Expected:** Visual validation error: red border on Title field, error message like "Title is required"
- **Actual:** Form appears to silently fail with no user feedback
- **Possible Triggers:** Frontend validation may be preventing submit but not showing error states. Or the submit button may not be in the viewport and the click didn't register. Missing visual error state styling on form fields.

---

## UI/UX Observations

### Global Contrast Issues
The app has a recurring very-low-contrast theme affecting readability:
- Fleet cards render at near-zero opacity on initial load (BUG-005)
- Facility switcher dropdown text is extremely faint (BUG-014)
- 404 page text is barely visible against the light background
- Permission badges on Ranks page use SCREAMING_SNAKE_CASE (e.g., MAINTENANCE_VIEW, WORK_ORDER_VIEW) instead of human-readable labels

### i18n Coverage Gaps
Multiple pages have incomplete Turkish translation. Pattern: page titles and button labels are translated, but field labels, table headers, stat cards, and dropdown options remain in English. Worst offenders:
- Surveys page: 100% English (BUG-012)
- Work Order create modal: ~80% English fields (BUG-018)
- Work Order stat cards: 100% English (BUG-017)
- Settings table headers: 100% English (BUG-013)
- Certificates filter: Mixed language (BUG-011)

### V6 Feature Status
- **Facility Switcher:** Functional but incomplete - shows 7/9 facilities, low contrast text
- **Sector-Based Terminology:** Partially working - sidebar label changes between "Stations"/"Facilities" when switching sectors
- **Sector Display:** Broken - all facilities show "General/DEFAULT" instead of actual sector
- **Feature Gating per Facility:** Not testable due to incorrect sector assignment

### Design Recommendations (Dribbble Research)
Based on modern CMMS/dashboard design patterns:
- **Stats Cards:** Use colored accent bars (left border) instead of full background color for better readability
- **Navigation:** Consider a collapsible sidebar with icon-only mode for mobile
- **Data Tables:** Add row hover highlighting, inline actions menu, and batch selection
- **Empty States:** Current empty states are functional but could use more engaging illustrations
- **Color Palette:** The indigo/purple primary color is strong but needs better contrast ratios for accessibility (WCAG AA minimum 4.5:1)
- **Cards/Fleet:** Add visual status indicators (colored dots/icons) instead of relying on text labels
- **Mobile Responsiveness:** Not tested in this session - recommend separate mobile QA pass

---

## Notes

- Dashboard loaded successfully with "Test Gemi" MARITIME facility
- Turkish i18n working on login and dashboard (but inconsistent across pages)
- Created 5 facilities across different sectors: MARITIME (Tuzla), MANUFACTURING (Bursa), HEALTHCARE (Istanbul), ENERGY (Aegean), HOSPITALITY (Antalya)
- Created 40 workers (8 per facility: 3 shared + 5 unique, all ranked)
- Created 10 work orders across facilities via API
- Successfully tested work order full lifecycle: DRAFT -> OPEN -> IN_PROGRESS -> COMPLETED (with optimistic locking version field)
- Worker login blocked by PENDING status (BUG-008) - could not test role-based access
- Maintenance record creation blocked by parts 500 error (BUG-001 -> BUG-009)
- Backend package.json has JSON syntax error preventing Node.js commands from running in the backend directory

---

## Priority Fix Recommendations

### P0 - Ship Blockers
1. **BUG-001:** Fix parts API 500 error (unblocks maintenance records, fleet data)
2. **BUG-008:** Add admin approve/activate button for personnel (unblocks role-based testing)

### P1 - High Priority
3. **BUG-006:** Scope work orders to selected facility (data isolation)
4. **BUG-002:** Display correct sector type for each facility
5. **BUG-015:** Show all facilities in switcher dropdown
6. **BUG-009:** Cascading fix after BUG-001 is resolved

### P2 - Medium Priority
7. **BUG-004:** Resolve UUID in breadcrumb to facility name
8. **BUG-005:** Fix fleet card initial opacity animation
9. **BUG-007:** Scope assigned person dropdown to facility
10. **BUG-014:** Fix facility switcher dropdown contrast
11. **BUG-016:** Add /dashboard route alias
12. **BUG-017, BUG-018, BUG-011, BUG-012:** i18n coverage pass for missing translations
13. **BUG-019:** Add visual validation error states to forms

### P3 - Low Priority
14. **BUG-010:** Capitalize breadcrumb route segments
15. **BUG-013:** Translate settings table headers
