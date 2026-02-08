# Ship Maintenance Tracking System — Master TODO

> **Generated:** 2026-02-08  
> **Scope:** Refactor, bugfix, and new feature implementation based on gap analysis of existing codebase.  
> **Approach:** Fix existing → Refactor → Add new features. Never rewrite from scratch.

---

## Legend

| Tag | Meaning |
|-----|---------|
| `[REFACTOR]` | Existing feature that needs restructuring or improvement |
| `[BUGFIX]` | Existing bug or logic error that must be fixed |
| `[NEW]` | Feature that does not exist and must be built from scratch |
| `[UI/UX]` | Visual / interaction improvement |
| `[SECURITY]` | Security-related fix or improvement |

**Priority:** 🔴 Critical → 🟡 Important → 🟢 Nice-to-have

---

## Phase 1: Language & Foundation Fixes

### 1.1 — System Language: Turkish → English `[REFACTOR]` 🔴

**Current state:** All UI text is in Turkish. Backend seed data and comments are in Turkish.  
**Target state:** Full English UI. Code comments can remain as-is.

**Files requiring text changes:**

| File | Turkish Text Examples |
|------|---------------------|
| `frontend/src/components/Layout.tsx` | "Anasayfa", "Gemiler", "Bakım", "Çıkış Yap", "Gemi Bakım" |
| `frontend/src/pages/Login.tsx` | "Sisteme giriş yapın", "Giriş Yap", "E-posta", "Şifre", "Demo Kullanıcılar" |
| `frontend/src/pages/Dashboard.tsx` | "Hoş Geldiniz", "Gemi", "Parça", "Onay Bekleyen", "Gecikmiş Bakım", "Yaklaşan Bakımlar" etc. |
| `frontend/src/pages/Vessels.tsx` | "Gemiler", "Yeni Gemi", "Gemi Adı", "Bayrak", "Gemi Tipi", "İptal", "Ekle", "Güncelle" |
| `frontend/src/pages/VesselDetail.tsx` | "Sistemler", "Sistem Ekle", "Makineyi Düzenle", "Parçayı Düzenle", "Silme İşlemi" etc. |
| `frontend/src/pages/Maintenance.tsx` | "Bakım Kayıtları", "Yeni Bakım Kaydı", "Tüm Gemiler", "Bekliyor", "Onaylandı", "Reddedildi" |
| `frontend/src/components/ConfirmDialog.tsx` | "Onayla", "İptal", "İşleniyor..." |
| `frontend/src/store/authStore.ts` | `getRankDisplayName` returns Turkish rank names |

**Tasks:**
- [ ] Replace all Turkish UI strings with English equivalents
- [ ] Update `getRankDisplayName` to return English rank names
- [ ] Update date formatting: remove `{ locale: tr }` import, use default English locale
- [ ] Remove `import { tr } from 'date-fns/locale'` from all files
- [ ] Update seed data log messages to English (optional)

---

### 1.2 — Shared Types Package Cleanup `[REFACTOR]` 🟡

**Current state:** `shared/types/index.ts` defines types (`UserRole`, `Equipment`, `MaintenanceSchedule`) that are **completely out of sync** with the Prisma schema. Neither backend nor frontend imports from `shared/`.  
**Target state:** Remove or rewrite shared types to match the actual Prisma schema. Frontend should derive its types from a single source of truth.

**Tasks:**
- [ ] Rewrite `shared/types/index.ts` to match current Prisma schema models
- [ ] Export correct enums: `UserRole`, `PersonnelRank`, `CriticalLevel`, `MaintenanceStatus`, `LogAction`
- [ ] Export correct interfaces matching Prisma models
- [ ] Update frontend to import types from `@shared/types` (alias already configured in vite)
- [ ] Remove all inline `any` type annotations in frontend and replace with proper types

---

### 1.3 — API Response Format Consistency `[BUGFIX]` 🔴

**Current state:** Documents route uses `{ error: 'message' }` format. All other routes use `{ success: false, error: 'message' }`. Inconsistent response structure.  
**Target state:** All API responses follow `{ success: boolean, data?, error?, message? }` pattern.

**Tasks:**
- [ ] Fix `backend/src/routes/documents.ts` to use `{ success: false, error: '...' }` format consistently
- [ ] Audit all routes for response format consistency
- [ ] Ensure all error responses include `success: false`

---

## Phase 2: Security & Authorization Fixes

### 2.1 — Company-Level Data Isolation `[SECURITY]` 🔴

**Current state:** Several endpoints do NOT filter by `companyId`. A user who knows a UUID can access another company's data.  
**Target state:** Every query that returns entity data must be scoped to the user's `companyId`.

**Affected endpoints:**
| Endpoint | Issue |
|----------|-------|
| `GET /vessels/:id` | No `companyId` filter — any authenticated user can view any vessel |
| `GET /systems` | No `companyId` filter at all |
| `GET /systems/:id` | No `companyId` filter |
| `GET /machines` | No `companyId` filter |
| `GET /machines/:id` | No `companyId` filter |
| `GET /parts` | Filters by assignment for PERSONNEL but not by company for ADMIN |
| `GET /maintenance` | Same issue |
| `GET /maintenance/:id` | No company check |

**Tasks:**
- [ ] Add `companyId` filter to `GET /vessels/:id` — join through vessel.companyId
- [ ] Add `companyId` filter to all Systems endpoints — join vessel → company
- [ ] Add `companyId` filter to all Machines endpoints — join system → vessel → company
- [ ] Add `companyId` filter to all Parts endpoints for ADMIN role
- [ ] Add `companyId` filter to all Maintenance endpoints for ADMIN role
- [ ] Create a reusable utility `companyScope(user)` that returns the appropriate where clause

---

### 2.2 — Input Validation on All Routes `[BUGFIX]` 🔴

**Current state:** Only `POST /auth/login` and `POST /auth/change-password` use `express-validator`. All other routes trust raw `req.body` without validation.  
**Target state:** Every POST/PUT/PATCH endpoint validates its inputs.

**Tasks:**
- [ ] Add validation to `POST /vessels` (name required, imoNumber required + 7 digits)
- [ ] Add validation to `PUT /vessels/:id`
- [ ] Add validation to `POST /systems` (name required, vesselId required + UUID format)
- [ ] Add validation to `POST /machines` (name required, systemId required)
- [ ] Add validation to `POST /parts` (name required, machineId required, maintenanceIntervalDays > 0)
- [ ] Add validation to `POST /maintenance` (partId required, performedDate required, workDescription required)
- [ ] Add validation to `PATCH /maintenance/:id/review` (status must be APPROVED or REJECTED)
- [ ] Create reusable validation chains for common patterns (uuid, required string, positive integer)

---

### 2.3 — JWT Secret Safety `[SECURITY]` 🟡

**Current state:** `config.ts` has `jwtSecret: process.env.JWT_SECRET || 'default-secret-change-me'`. Development runs with a guessable secret.  
**Target state:** Application refuses to start if `.env` file or `JWT_SECRET` is missing, even in development.

**Tasks:**
- [ ] Make `JWT_SECRET` strictly required with no fallback
- [ ] Create `.env.example` file with documented variables
- [ ] Add startup check: if no `.env` file exists, log instructions and exit

---

## Phase 3: Personnel Management

### 3.1 — Personnel CRUD Endpoints `[NEW]` 🔴

**Current state:** No API endpoints exist to create, list, update, or delete users. Users only exist via seed data.  
**Target state:** Full personnel management accessible by SYSTEM_ADMIN.

**New API endpoints needed:**
```
GET    /api/personnel          — List all personnel in company
GET    /api/personnel/:id      — Get single personnel detail
POST   /api/personnel          — Create new personnel
PUT    /api/personnel/:id      — Update personnel info
DELETE /api/personnel/:id      — Deactivate personnel (soft delete)
POST   /api/personnel/:id/reset-password — Admin resets password
```

**Tasks:**
- [ ] Create `backend/src/routes/personnel.ts`
- [ ] Register route in `backend/src/routes/index.ts`
- [ ] `POST /personnel` should:
  - Accept: `name`, `email`, `rank`, `vesselIds[]`, `partIds[]`
  - Auto-generate a **unique personnel ID** (stored in DB)
  - Auto-generate a **12-character password** with uppercase + digits + special chars
  - Hash and store password
  - Return the generated credentials (one-time display)
- [ ] `GET /personnel` should return list with assigned vessels and parts
- [ ] `PUT /personnel/:id` should allow updating rank, vessel/part assignments
- [ ] `DELETE /personnel/:id` should set `isActive = false` (soft delete)
- [ ] `POST /personnel/:id/reset-password` should generate new 12-char password

---

### 3.2 — Unique Personnel ID Field `[NEW]` 🟡

**Current state:** Users are identified by UUID only. No human-readable unique ID.  
**Target state:** Each user has a `personnelId` field like `ENG-00042` that is auto-generated, unique, and displayed in the UI.

**Tasks:**
- [ ] Add `personnelId String @unique` field to `User` model in Prisma schema
- [ ] Create migration
- [ ] Auto-generate personnel ID in format `XXX-NNNNN` on user creation
- [ ] Display `personnelId` in all relevant UI screens

---

### 3.3 — Auto Password Generation `[NEW]` 🔴

**Current state:** No password generation. Seed uses hardcoded passwords.  
**Target state:** When creating a new user, system generates a secure 12-character password.

**Tasks:**
- [ ] Create utility `generateSecurePassword(length: number): string` in `backend/src/utils/password.ts`
  - Must include: uppercase letters, digits, special characters
  - Minimum 2 of each category guaranteed
- [ ] Use this utility when creating personnel via API
- [ ] Return generated password in the creation response (one-time, not stored in plain text)

---

### 3.4 — Personnel Management UI `[NEW]` 🔴

**Current state:** No personnel management page exists in the frontend.  
**Target state:** Admin can manage personnel from a dedicated page.

**Tasks:**
- [ ] Create `frontend/src/pages/Personnel.tsx`
- [ ] Add "Personnel" to sidebar navigation (visible only to SYSTEM_ADMIN)
- [ ] Personnel list view: table with name, email, rank, assigned vessels, status
- [ ] Add/Edit personnel modal with form fields:
  - Name, Email, Rank (dropdown)
  - Vessel assignments (multi-select)
  - Part assignments (multi-select, filtered by selected vessels)
- [ ] Show generated credentials in a one-time dialog on creation
- [ ] Password reset button per user
- [ ] Deactivate/activate toggle

---

## Phase 4: My Account Feature

### 4.1 — My Account Page `[NEW]` 🔴

**Current state:** No "My Account" page exists. Password change endpoint exists in backend (`POST /auth/change-password`) but no UI for it.  
**Target state:** Every user can access "My Account" to view profile, change password, and see their maintenance history.

**Tasks:**
- [ ] Create `frontend/src/pages/MyAccount.tsx`
- [ ] Add "My Account" link in sidebar (bottom section, near logout)
- [ ] Add route `/account` in `App.tsx`

**My Account — Sections:**

#### Profile Info (read-only for non-admins)
- [ ] Display: Name, Email, Personnel ID, Role, Rank
- [ ] Display: Assigned vessels list
- [ ] Display: Assigned parts list

#### Change Password
- [ ] Form: Current Password, New Password, Confirm New Password
- [ ] Frontend validation: min 6 chars, passwords match
- [ ] Call existing `POST /auth/change-password` endpoint
- [ ] Success toast: "Password changed successfully"

#### My Maintenance History
- [ ] Backend: Create `GET /api/auth/my-maintenance` endpoint
  - Returns all maintenance records where `performedById = currentUser.id`
  - Paginated, sorted by date desc
- [ ] Frontend: Paginated table showing user's past maintenance records
  - Columns: Date, Part, Vessel, Description, Status
  - Click to view detail

---

## Phase 5: Maintenance Records — Improvements

### 5.1 — 24-Hour Edit Window `[NEW]` 🔴

**Current state:** Personnel cannot edit their maintenance records after creation. No edit functionality exists at all.  
**Target state:** Personnel can edit their own records within 24 hours. After 24h, records become read-only. SYSTEM_ADMIN can always edit.

**Tasks:**

**Backend:**
- [ ] Create `PUT /api/maintenance/:id` endpoint
- [ ] Add logic: if `user.role !== SYSTEM_ADMIN`:
  - Check `record.performedById === user.id`
  - Check `record.createdAt` is within last 24 hours
  - Check `record.status === PENDING` (approved/rejected records cannot be edited)
  - If any check fails, return 403
- [ ] Allow editing: `workDescription`, `notes`, `performedDate`, `performedTime`

**Frontend:**
- [ ] Add edit button to maintenance records list (conditionally visible)
- [ ] Show edit button only if: record is user's own AND within 24h AND status is PENDING
- [ ] Create edit form (reuse create form modal, pre-filled)
- [ ] After 24h, show a lock icon/tooltip: "This record is locked for editing"

---

### 5.2 — Maintenance Reject → Recalculate Next Date `[BUGFIX]` 🔴

**Current state:** When a maintenance record is created, `nextMaintenanceDate` is immediately updated. If the record is later rejected, the date is NOT rolled back — the system incorrectly believes maintenance was done.  
**Target state:** `nextMaintenanceDate` should only be updated when status becomes APPROVED. If REJECTED, revert to previous date.

**Tasks:**
- [ ] Move `nextMaintenanceDate` update logic from `POST /maintenance` to `PATCH /maintenance/:id/review`
- [ ] On APPROVED: set `lastMaintenanceDate = performedDate`, calculate `nextMaintenanceDate`
- [ ] On REJECTED: do NOT update part dates
- [ ] On POST /maintenance (creation): do NOT update part dates anymore
- [ ] Add `previousNextMaintenanceDate` field or rely on recalculation from last approved record

---

### 5.3 — Overdue Parts Visibility Scoping `[BUGFIX]` 🔴

**Current state:** Dashboard overdue/upcoming endpoints check part assignments for PERSONNEL, but the frontend doesn't enforce that personnel only see parts assigned to them in overdue lists.  
**Target state:** Overdue/warning parts are ONLY visible to personnel assigned to those specific parts.

**Tasks:**
- [ ] Verify `GET /dashboard/overdue` correctly filters by `partAssignment` for PERSONNEL (currently appears correct)
- [ ] Verify `GET /dashboard/upcoming` correctly filters (currently appears correct)
- [ ] Ensure frontend overdue alerts don't show unfiltered data from other queries
- [ ] Add part assignment filter to `GET /parts` for PERSONNEL role (partially done, verify completeness)

---

## Phase 6: Dashboard & Calendar

### 6.1 — Dashboard Redesign `[REFACTOR]` `[UI/UX]` 🔴

**Current state:** Dashboard has stat cards + overdue/upcoming lists + activity feed. All text is Turkish. Layout is functional but basic.  
**Target state:** Professional English dashboard with maintenance calendar as the centerpiece.

**Tasks:**
- [ ] Translate all dashboard text to English
- [ ] Redesign stat cards: slightly more compact, with trend indicators if possible
- [ ] Move "Overdue Maintenance" to a prominent alert banner at the top (red background)
- [ ] Keep "Upcoming Maintenance" as a side panel
- [ ] Add maintenance calendar component (see 6.2)
- [ ] Improve activity feed: add icons per action type, better timestamp formatting

---

### 6.2 — Maintenance Calendar `[NEW]` 🔴

**Current state:** No calendar exists. Upcoming maintenance is shown as a list.  
**Target state:** Monthly calendar view on dashboard showing maintenance events per day.

**Tasks:**

**Backend:**
- [ ] Create `GET /api/dashboard/calendar?month=YYYY-MM` endpoint
  - Returns all parts with `nextMaintenanceDate` in the requested month
  - Filtered by user permissions (company + vessel/part assignments)
  - Returns: `{ date, partName, vesselName, machineName, criticality, partId }`
- [ ] Create `POST /api/dashboard/events` endpoint (SYSTEM_ADMIN only)
  - Allows admin to create manual calendar events
  - Fields: `title`, `date`, `description`, `vesselId` (optional)
- [ ] Create `GET /api/dashboard/events?month=YYYY-MM` endpoint
  - Returns manual events for the month
- [ ] Create `DELETE /api/dashboard/events/:id` endpoint

**Database:**
- [ ] Add `CalendarEvent` model to Prisma schema:
  ```
  model CalendarEvent {
    id          String   @id @default(uuid())
    title       String
    date        DateTime
    description String?
    vesselId    String?
    companyId   String
    createdById String
    createdAt   DateTime @default(now())
  }
  ```
- [ ] Create and run migration

**Frontend:**
- [ ] Build `frontend/src/components/MaintenanceCalendar.tsx`
  - Monthly grid view (7 columns × 5-6 rows)
  - Each day cell shows dots/badges for maintenance events
  - Color coding: red = overdue, yellow = due today, blue = upcoming, green = manual event
  - Click on day → show event details in a popover or side panel
  - Previous/Next month navigation
- [ ] Integrate calendar into Dashboard page
- [ ] For SYSTEM_ADMIN: "Add Event" button on calendar → modal form
- [ ] Calendar respects user permissions (only shows authorized vessels/parts)

---

## Phase 7: Sidebar & Navigation

### 7.1 — Collapsible Sidebar `[REFACTOR]` `[UI/UX]` 🔴

**Current state:** Sidebar is fixed at 256px (w-64). On mobile, hamburger button exists but behavior is basic sliding. No collapsed state for desktop.  
**Target state:** Sidebar can collapse to icon-only mode on desktop. Expands on hover or click. Mobile hamburger behavior preserved.

**Tasks:**
- [ ] Add `sidebarCollapsed` state (persisted in localStorage)
- [ ] Collapsed mode: show only icons (w-16), expand to full on hover
- [ ] Add toggle button (hamburger icon) at the top of sidebar
- [ ] Main content area adjusts: `lg:pl-64` → `lg:pl-16` when collapsed
- [ ] Tooltips on sidebar items when collapsed (show item name)
- [ ] Smooth CSS transition for expand/collapse
- [ ] Remember collapsed state across sessions

---

### 7.2 — Navigation Items Update `[REFACTOR]` 🔴

**Current state:** Sidebar has: Anasayfa, Gemiler, Bakım.  
**Target state:** English names + new items.

**New navigation structure:**
```
Dashboard          (all users)
Vessels            (all users — filtered by access)
Maintenance        (all users — filtered by access)
Personnel          (SYSTEM_ADMIN only)
───────────────
My Account         (all users, bottom section)
Logout             (all users, bottom section)
```

**Tasks:**
- [ ] Rename navigation items to English
- [ ] Add "Personnel" nav item (conditionally rendered for SYSTEM_ADMIN)
- [ ] Add "My Account" nav item in bottom section
- [ ] Add route `/personnel` in `App.tsx` with admin-only guard

---

## Phase 8: UI/UX Overhaul

### 8.1 — Login Page `[UI/UX]` 🟡

**Current state:** Clean design but Turkish text. Demo credentials shown.  
**Target state:** English text. Demo credentials hidden behind expandable section or removed for production.

**Tasks:**
- [ ] Translate all text to English
- [ ] Make demo credentials section collapsible (accordion) or flag-controlled
- [ ] Update copyright year: "2024" → "2026"
- [ ] Add subtle loading state animation

---

### 8.2 — Vessels Page `[UI/UX]` 🟡

**Current state:** Card grid layout. Functional. Turkish text.  
**Target state:** English text. Add status indicators per vessel.

**Tasks:**
- [ ] Translate all text to English
- [ ] Add maintenance health indicator per vessel card:
  - Green dot: all maintenance up to date
  - Yellow dot: upcoming maintenance within 7 days
  - Red dot: overdue maintenance exists
- [ ] Calculate this from parts' `nextMaintenanceDate` in the vessel query
- [ ] Add vessel card subtitle: "X systems, Y parts"

---

### 8.3 — Vessel Detail Page `[UI/UX]` 🟡

**Current state:** Tree view (System → Machine → Part) with expand/collapse. Functional. Turkish text.  
**Target state:** English text. Add part maintenance status badges.

**Tasks:**
- [ ] Translate all labels, buttons, modal titles to English
- [ ] Part rows: Show maintenance status badge (OK / Warning / Overdue)
- [ ] Part rows: Show `nextMaintenanceDate` in relative format ("in 5 days", "3 days overdue")
- [ ] Add `CRITICAL` to criticality dropdown (currently missing, only LOW/MEDIUM/HIGH)
- [ ] Consider: empty state illustrations instead of plain text

---

### 8.4 — Maintenance Page `[UI/UX]` 🟡

**Current state:** Filter + list layout. Turkish text. View detail modal. Approve/reject inline.  
**Target state:** English text. Better record cards. Inline edit.

**Tasks:**
- [ ] Translate all text to English
- [ ] Improve maintenance record cards:
  - Left color bar indicating status (green/yellow/red)
  - Better hierarchy info display
  - Document/photo attachment count badge
- [ ] Add "Edit" button (visible per 24h rule, see 5.1)
- [ ] Replace `prompt()` for rejection comment with proper modal
- [ ] Add pagination controls (backend supports it, frontend doesn't use it)

---

### 8.5 — Global UI Improvements `[UI/UX]` 🟡

**Tasks:**
- [ ] Add `react-hot-toast` `<Toaster />` component with consistent position (top-right)
  - Verify it's mounted in `App.tsx` or `main.tsx`
- [ ] Add page transition animations (simple fade-in)
- [ ] Add empty state illustrations/graphics for all list pages
- [ ] Add loading skeletons instead of spinner-only states
- [ ] Ensure dark mode consistency across all new components
- [ ] Add breadcrumb navigation to detail pages
- [ ] Confirm button states: loading spinner on all mutation buttons (partially done)

---

## Phase 9: Activity Log Implementation

### 9.1 — Write Activity Logs `[NEW]` 🟡

**Current state:** `ActivityLog` model exists in Prisma schema. Dashboard tries to show activity. But **no code ever creates activity log entries**. The dashboard activity feed actually queries `MaintenanceRecord` as a workaround.  
**Target state:** All significant actions create `ActivityLog` entries.

**Tasks:**
- [ ] Create `backend/src/utils/activityLogger.ts` utility:
  ```typescript
  async function logActivity(params: {
    userId: string;
    action: LogAction;
    entityType: string;
    entityId?: string;
    description: string;
    metadata?: any;
  })
  ```
- [ ] Add activity logging to:
  - User login/logout
  - Vessel create/update/delete
  - System create/update/delete
  - Machine create/update/delete
  - Part create/update/delete
  - Maintenance record create/review (approve/reject)
  - Document upload/delete
  - User create/update/deactivate
- [ ] Update `GET /dashboard/activity` to query `ActivityLog` table instead of hacking maintenance records

---

## Phase 10: Miscellaneous Fixes

### 10.1 — Photo Upload Support `[BUGFIX]` 🟡

**Current state:** Schema has `Photo` model. `MaintenanceRecord` has `photos` relation. But no photo upload endpoint exists — only document upload.  
**Target state:** Photos can be uploaded to maintenance records just like documents.

**Tasks:**
- [ ] Add `POST /api/documents/upload-photo/:maintenanceRecordId` endpoint
- [ ] Store as `Photo` record (not `Document`)
- [ ] Accept `caption` field
- [ ] Or: merge `Photo` and `Document` models into one with a `type` field (simpler)

---

### 10.2 — Pagination for All List Endpoints `[REFACTOR]` 🟡

**Current state:** Only `GET /maintenance` has pagination. All other list endpoints return ALL records.  
**Target state:** All list endpoints support pagination.

**Tasks:**
- [ ] Add `?page=1&limit=20` support to: `/vessels`, `/systems`, `/machines`, `/parts`, `/personnel`
- [ ] Return pagination metadata: `{ page, limit, total, pages }`
- [ ] Frontend: add pagination controls to large list pages

---

### 10.3 — Delete Protection `[BUGFIX]` 🟡

**Current state:** Deleting a vessel cascades to delete all systems, machines, parts, and maintenance records. No warning about data loss scope.  
**Target state:** Show impact summary before deletion. Consider soft delete.

**Tasks:**
- [ ] Backend: Create `GET /vessels/:id/delete-impact` that returns counts of affected entities
- [ ] Frontend: Show impact in confirm dialog ("This will delete 3 systems, 8 machines, 15 parts, 42 maintenance records")
- [ ] Consider implementing soft delete (`isActive = false`) instead of hard delete for vessels

---

## Implementation Order (Recommended)

| Order | Phase | Rationale |
|-------|-------|-----------|
| 1 | Phase 2 (Security) | Critical bugs must be fixed first |
| 2 | Phase 1.1 (Language) | Foundation for all subsequent UI work |
| 3 | Phase 1.3 (API consistency) | Fixes before building new features |
| 4 | Phase 5.2 (Maintenance date fix) | Core logic bug |
| 5 | Phase 3 (Personnel mgmt) | Needed for authorization workflow |
| 6 | Phase 4 (My Account) | User self-service feature |
| 7 | Phase 5.1 (24h edit) | Maintenance workflow improvement |
| 8 | Phase 7 (Sidebar) | Navigation for new pages |
| 9 | Phase 6 (Dashboard + Calendar) | Major new feature |
| 10 | Phase 8 (UI/UX) | Polish pass |
| 11 | Phase 9 (Activity logs) | Audit trail |
| 12 | Phase 10 (Misc) | Quality-of-life improvements |

---

## Files to Create (New)

```
backend/src/routes/personnel.ts         — Personnel CRUD API
backend/src/utils/password.ts           — Password generation utility
backend/src/utils/activityLogger.ts     — Activity log helper
backend/.env.example                    — Environment variable template
frontend/src/pages/Personnel.tsx        — Personnel management page
frontend/src/pages/MyAccount.tsx        — My Account page
frontend/src/components/MaintenanceCalendar.tsx — Calendar component
```

## Files to Modify (Existing)

```
backend/prisma/schema.prisma            — Add personnelId, CalendarEvent model
backend/src/routes/index.ts             — Register personnel route
backend/src/routes/vessels.ts           — Add companyId filters
backend/src/routes/systems.ts           — Add companyId filters
backend/src/routes/machines.ts          — Add companyId filters
backend/src/routes/parts.ts             — Fix company scoping
backend/src/routes/maintenance.ts       — Add edit endpoint, fix date logic
backend/src/routes/dashboard.ts         — Calendar endpoint, fix activity
backend/src/routes/documents.ts         — Fix response format
backend/src/config/index.ts             — Strict JWT_SECRET requirement
frontend/src/App.tsx                    — Add new routes
frontend/src/components/Layout.tsx      — Collapsible sidebar, English nav
frontend/src/pages/Login.tsx            — English text
frontend/src/pages/Dashboard.tsx        — English + calendar integration
frontend/src/pages/Vessels.tsx          — English + health indicators
frontend/src/pages/VesselDetail.tsx     — English + status badges
frontend/src/pages/Maintenance.tsx      — English + edit + pagination
frontend/src/store/authStore.ts         — English rank names
frontend/src/services/api.ts            — New API functions
frontend/src/components/ConfirmDialog.tsx — English defaults
shared/types/index.ts                   — Rewrite to match schema
```

---

*This TODO is designed to be executed sequentially by phase. Each task is independent enough to be committed separately. No existing working features should break during implementation.*
