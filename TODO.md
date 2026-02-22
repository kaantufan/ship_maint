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

## Phase 11: Email Notification System

### 11.1 — Email Transport Configuration `[NEW]` 🔴

**Current state:** The entire codebase has zero email capability. No SMTP config, no `nodemailer`, no transactional email service integration exists. Notifications are stored in the `Notification` table and displayed in-app only. When a maintenance task goes overdue or a work order is assigned, the responsible engineer gets **no email** — they must actively open the application to see it.  
**Target state:** Pluggable email transport layer with support for SMTP (self-hosted) and Resend/SendGrid API (SaaS). Tenant-level email configuration. Graceful degradation: if email is not configured, in-app notifications still work.

**Architecture — Email Service Layers:**

```
┌─────────────────────────────────────────────────────┐
│  Application Layer (routes, services, scheduler)    │
│         ↓ logActivity / createNotification          │
├─────────────────────────────────────────────────────┤
│  EmailService (facade)                              │
│    - shouldSendEmail(userId, notificationType)      │
│    - sendNotificationEmail(notification)             │
│    - sendBulkDigest(userId, notifications[])         │
├─────────────────────────────────────────────────────┤
│  Transport Adapters                                 │
│    ├── SmtpTransport (nodemailer)                   │
│    ├── ResendTransport (@resend/node)               │
│    └── NoopTransport (dev/test, logs only)          │
├─────────────────────────────────────────────────────┤
│  Template Engine (Handlebars / MJML)                │
│    - maintenance-due.hbs                            │
│    - work-order-assigned.hbs                        │
│    - overdue-alert.hbs                              │
│    - digest-summary.hbs                             │
└─────────────────────────────────────────────────────┘
```

**Database Changes:**

```prisma
// Company model — add email config
model Company {
  // ... existing fields
  emailProvider    String?  // 'smtp' | 'resend' | 'sendgrid' | null
  emailConfig      Json?    // { host, port, user, pass } or { apiKey }
  emailFromAddress String?  // 'noreply@company.com'
  emailFromName    String?  // 'ShipMaint Notifications'
}

// User model — add email preferences
model User {
  // ... existing fields
  emailNotifications Boolean @default(true)
  emailDigestHour    Int?    // null = immediate, 0-23 = daily digest at hour
}
```

**Tasks:**

**Backend — Transport Layer:**
- [ ] Install dependencies: `nodemailer`, `@types/nodemailer`, `handlebars`
- [ ] Create `backend/src/services/emailService.ts` — facade with `sendEmail(to, subject, html, text?)` method
- [ ] Create `backend/src/services/email/smtpTransport.ts` — nodemailer SMTP adapter
- [ ] Create `backend/src/services/email/resendTransport.ts` — Resend API adapter (optional, behind feature flag)
- [ ] Create `backend/src/services/email/noopTransport.ts` — development/test adapter that logs to console
- [ ] Transport selection: read from `Company.emailProvider` → instantiate correct adapter
- [ ] Add email config fields to `backend/src/config/index.ts` — global fallback `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`
- [ ] Add connection pooling: reuse nodemailer transporter per tenant (cache by `companyId`)
- [ ] Add retry logic: failed emails retry 3× with exponential backoff via pg-boss delayed job

**Backend — Template System:**
- [ ] Create `backend/src/templates/` directory for Handlebars email templates
- [ ] Create `maintenance-due.hbs` — upcoming maintenance notification with part/facility/date details
- [ ] Create `overdue-alert.hbs` — overdue maintenance with urgency indicators and direct link
- [ ] Create `work-order-assigned.hbs` — new work order assignment with checklist preview
- [ ] Create `work-order-completed.hbs` — work order completion summary
- [ ] Create `low-stock-alert.hbs` — inventory shortage warning with current/minimum quantities
- [ ] Create `digest-summary.hbs` — daily digest collecting all unread notifications
- [ ] Create `backend/src/services/email/templateRenderer.ts` — compile & render Handlebars templates with data

**Backend — Integration:**
- [ ] Hook into existing `createNotification()` flow: after DB insert, check user preference → queue email job
- [ ] Add pg-boss job `send-email` with payload `{ to, subject, templateName, templateData, companyId }`
- [ ] Add pg-boss recurring job `email-daily-digest` — runs at configurable hour, collects unread notifications per user, sends digest
- [ ] Add `POST /api/admin/email/test` — send test email to verify configuration (PLATFORM_ADMIN only)

**Database:**
- [ ] Create Prisma migration adding `emailProvider`, `emailConfig`, `emailFromAddress`, `emailFromName` to Company
- [ ] Create Prisma migration adding `emailNotifications`, `emailDigestHour` to User

**Frontend — User Preferences:**
- [ ] Add "Email Notifications" toggle to My Account page (calls `PATCH /api/auth/profile`)
- [ ] Add "Digest Mode" dropdown: "Immediate" | "Daily Digest at HH:00"
- [ ] Show email status indicator in notification dropdown ("Email alerts: ON/OFF")

**Frontend — Admin Configuration:**
- [ ] Add "Email Settings" tab to Settings page (SYSTEM_ADMIN only)
- [ ] Form fields: Provider selector (SMTP/Resend/None), SMTP host/port/user/pass, from address/name
- [ ] "Send Test Email" button with result feedback
- [ ] Save via `PUT /api/admin/email-config`

---

### 11.2 — Critical Notification Forcing `[NEW]` 🔴

**Current state:** All notification types are treated equally. An overdue maintenance on a CRITICAL part generates the same in-app notification as a low-stock warning.  
**Target state:** Critical notifications (`MAINTENANCE_OVERDUE` on `CRITICAL`/`HIGH` criticality parts) always send email regardless of user preference. Safety-critical items in a maritime context must never be silently ignored.

**Tasks:**
- [ ] Define `FORCE_EMAIL_TYPES` constant: `['MAINTENANCE_OVERDUE', 'RUNNING_HOURS_OVERDUE']` when part criticality is `CRITICAL` or `HIGH`
- [ ] In `emailService.shouldSendEmail()`: bypass user preference check for forced types
- [ ] Add `forced: boolean` flag to email job metadata for audit purposes
- [ ] Log forced email sends separately for compliance tracking

---

## Phase 12: Reports & Data Export

### 12.1 — Export Engine Setup `[NEW]` 🔴

**Current state:** No data export capability exists. Users cannot download CSV, Excel, or PDF reports. All data is viewable only through the web UI. For maritime compliance, shore-based offices often need to submit maintenance reports to classification societies (Lloyd's, DNV, BV) in document form.  
**Target state:** Multi-format export engine supporting CSV and PDF. Triggered per-entity or as scheduled reports.

**Architecture — Report Service:**

```
┌─────────────────────────────────────────────────────┐
│  Report Request                                      │
│  POST /api/reports/generate                          │
│  { type, format, filters, dateRange }                │
├─────────────────────────────────────────────────────┤
│  ReportService                                       │
│    ├── buildQuery(type, filters) → Prisma query      │
│    ├── fetchData(query) → raw data                   │
│    ├── transformData(data, type) → report rows       │
│    └── renderOutput(rows, format) → file buffer      │
├─────────────────────────────────────────────────────┤
│  Format Renderers                                    │
│    ├── CsvRenderer  → CSV string with BOM for Excel  │
│    ├── PdfRenderer  → pdfkit/puppeteer output        │
│    └── (future) XlsxRenderer → exceljs output        │
├─────────────────────────────────────────────────────┤
│  Delivery                                            │
│    ├── HTTP download (Content-Disposition: attachment)│
│    └── (future) Email attachment via Phase 11         │
└─────────────────────────────────────────────────────┘
```

**Tasks:**

**Backend — Core:**
- [ ] Install dependencies: `pdfkit` (or `@react-pdf/renderer` for server-side), `csv-stringify`
- [ ] Create `backend/src/services/reportService.ts` — orchestrator with `generateReport(type, format, filters, companyId)` method
- [ ] Create `backend/src/services/reports/csvRenderer.ts` — convert data rows to CSV with UTF-8 BOM for Excel compatibility
- [ ] Create `backend/src/services/reports/pdfRenderer.ts` — generate branded PDF with header, table, page numbers, timestamp
- [ ] PDF branding: company name from `Company.name`, logo placeholder, "Generated by ShipMaint" footer

**Backend — Report Types:**
- [ ] `maintenance-history` — All maintenance records for a date range, grouped by facility/system/part
  - Columns: Date, Facility, System, Part, Type, Performed By, Status, Description, Running Hours
  - Filters: facilityId, systemId, status, dateRange, performedById
- [ ] `overdue-maintenance` — All parts with overdue maintenance as of report date
  - Columns: Facility, System, Part, Criticality, Last Maintenance, Next Due, Days Overdue
  - Sort: criticality DESC, daysOverdue DESC
- [ ] `inventory-status` — Current stock levels for all inventory items
  - Columns: Item Name, Part Number, Current Stock, Minimum Stock, Status (OK/LOW/OUT), Supplier, Location
  - Filters: status (LOW_STOCK only), supplierId
- [ ] `work-order-summary` — Work orders for a date range with completion stats
  - Columns: WO Number, Title, Priority, Status, Assigned To, Created, Due Date, Completed Date
  - Filters: status, priority, assigneeId, dateRange
- [ ] `stock-movement-log` — All stock movements for audit trail
  - Columns: Date, Item, Type (IN/OUT/ADJUSTMENT), Quantity, Previous Stock, New Stock, Reason, Performed By

**Backend — Routes:**
- [ ] Create `backend/src/routes/reports.ts`
- [ ] `POST /api/reports/generate` — accepts `{ type, format, filters }`, returns file download
- [ ] `GET /api/reports/types` — returns available report types with their filter schemas
- [ ] Register route in `backend/src/routes/index.ts`
- [ ] Add plan limits: `basic` plan → 10 reports/month, `pro` → unlimited, `enterprise` → unlimited + scheduled

**Frontend — Export UI:**
- [ ] Add "Export" button to Maintenance page toolbar → dropdown: CSV, PDF
- [ ] Add "Export" button to Inventory page toolbar
- [ ] Add "Export" button to Work Orders page toolbar
- [ ] Create `frontend/src/components/ExportModal.tsx` — format selector + filter configuration
- [ ] Date range picker for maintenance history and work order reports
- [ ] Show download progress indicator (for large reports)
- [ ] Add report type definitions to `frontend/src/services/api.ts`

---

### 12.2 — Scheduled Reports `[NEW]` 🟡

**Current state:** No scheduled reporting.  
**Target state:** SYSTEM_ADMIN can configure weekly/monthly auto-generated reports delivered via email (requires Phase 11).

**Tasks:**
- [ ] Add `ScheduledReport` model to Prisma schema:
  ```prisma
  model ScheduledReport {
    id         String   @id @default(uuid())
    type       String   // report type key
    format     String   @default("pdf")
    filters    Json?
    schedule   String   // 'weekly' | 'monthly'
    dayOfWeek  Int?     // 0-6 for weekly
    dayOfMonth Int?     // 1-28 for monthly
    recipients Json     // string[] of email addresses
    isActive   Boolean  @default(true)
    lastRunAt  DateTime?
    createdAt  DateTime @default(now())
    updatedAt  DateTime @updatedAt

    companyId String
    company   Company @relation(fields: [companyId], references: [id])

    createdById String
    createdBy   User @relation(fields: [createdById], references: [id])
  }
  ```
- [ ] Add pg-boss recurring job `scheduled-reports` — daily check at 07:00 UTC, generate and email due reports
- [ ] Create `GET /api/reports/scheduled` — list configured scheduled reports
- [ ] Create `POST /api/reports/scheduled` — create new scheduled report
- [ ] Create `DELETE /api/reports/scheduled/:id` — remove scheduled report
- [ ] Frontend: Add "Scheduled Reports" section to Settings page

---

## Phase 13: Audit Trail via Prisma Middleware

### 13.1 — Automatic Activity Logging `[REFACTOR]` 🔴

**Current state:** The `ActivityLog` model exists in the Prisma schema with all necessary fields (`action`, `entityType`, `entityId`, `description`, `metadata`, `userId`, `companyId`). However, **no code anywhere creates activity log entries**. The dashboard activity feed works around this by querying `MaintenanceRecord` directly — a workaround that only shows maintenance-related activity and misses all other entity changes.  

Phase 9.1 already planned a manual `logActivity()` utility. This phase **supersedes Phase 9.1** with a more robust approach: Prisma Client Extensions middleware that automatically captures all CUD (Create/Update/Delete) operations without requiring manual calls at every route.

**Target state:** Every create, update, and delete operation across all tenant-scoped models automatically generates an `ActivityLog` entry via Prisma middleware. Manual `logActivity()` calls are only needed for non-CRUD actions (login, logout, file uploads).

**Architecture — Prisma Middleware Audit:**

```
┌─────────────────────────────────────────────────────┐
│  Route Handler                                       │
│  e.g., POST /maintenance → prisma.maintenanceRecord  │
│         .create({ data: { ... } })                   │
├─────────────────────────────────────────────────────┤
│  Prisma Client Extension ($allOperations)            │
│    1. Before: capture operation + model + args       │
│    2. Execute: run original operation                 │
│    3. After: write ActivityLog with diff              │
│                                                      │
│  Tracked models: MaintenanceRecord, Part, System,    │
│    Facility, WorkOrder, InventoryItem, StockMovement, │
│    User, Document, BillOfMaterial                    │
│                                                      │
│  Skipped models: ActivityLog (prevent recursion),    │
│    Notification, Session, RefreshToken               │
├─────────────────────────────────────────────────────┤
│  ActivityLog table ← automatic insert                │
└─────────────────────────────────────────────────────┘
```

**Tasks:**

**Backend — Middleware:**
- [ ] Create `backend/src/middleware/prismaAudit.ts` — Prisma Client Extension using `$allOperations`
- [ ] Define `AUDITED_MODELS` constant — whitelist of models to track:
  ```typescript
  const AUDITED_MODELS = [
    'MaintenanceRecord', 'Part', 'System', 'Facility',
    'WorkOrder', 'InventoryItem', 'StockMovement',
    'User', 'Document', 'BillOfMaterial', 'Supplier',
    'FacilityType', 'MaintenanceType', 'ChecklistItem',
  ];
  ```
- [ ] Define `SKIP_MODELS` constant — models that must NOT be audited to prevent infinite loops: `['ActivityLog', 'Notification', 'Session', 'RefreshToken']`
- [ ] Map Prisma operations to `LogAction`: `create` → `CREATE`, `update/upsert` → `UPDATE`, `delete/deleteMany` → `DELETE`
- [ ] Extract `userId` from AsyncLocalStorage context (set by auth middleware)
- [ ] Extract `companyId` from the tenant Prisma client context
- [ ] For `update` operations: capture before-state via `findUnique` before executing, compute diff of changed fields, store diff in `metadata` JSON
- [ ] For `delete` operations: capture full entity state before deletion, store in `metadata` for potential recovery
- [ ] For `create` operations: store created entity ID and key fields in `metadata`
- [ ] Handle `updateMany` / `deleteMany`: log a single entry with count and filter criteria in description

**Backend — AsyncLocalStorage for User Context:**
- [ ] Create `backend/src/utils/requestContext.ts` — `AsyncLocalStorage<{ userId: string; companyId: string }>` instance
- [ ] Modify auth middleware to call `requestContext.run({ userId, companyId }, next)` so downstream Prisma calls can access the current user
- [ ] In audit middleware: `const ctx = requestContext.getStore()` to get userId/companyId

**Backend — Manual Logger (Non-CRUD Actions):**
- [ ] Create `backend/src/utils/activityLogger.ts` — `logActivity(action, entityType, entityId?, description, metadata?)` for login/logout/upload
- [ ] Add manual `logActivity('LOGIN', 'User', userId, 'User logged in')` to auth login route
- [ ] Add manual `logActivity('UPLOAD', 'Document', docId, 'File uploaded')` to document upload route

**Backend — Query & Dashboard:**
- [ ] Update `GET /api/dashboard/activity` to query `ActivityLog` table instead of `MaintenanceRecord` workaround
- [ ] Create `GET /api/activity-logs?entityType=&entityId=&userId=&action=&page=&limit=` — paginated activity log query
- [ ] Add date range filter: `startDate`, `endDate`
- [ ] Response format: `{ logs: ActivityLog[], pagination: { page, limit, total, pages } }`

**Frontend:**
- [ ] Update Dashboard activity feed to use new `/api/activity-logs` endpoint
- [ ] Add activity icon mapping: CREATE → ➕, UPDATE → ✏️, DELETE → 🗑️, LOGIN → 🔐, UPLOAD → 📎
- [ ] Add "View All Activity" link → dedicated activity log page
- [ ] Create `frontend/src/pages/ActivityLog.tsx` — filterable, paginated activity log viewer
- [ ] Add entity-level activity: on facility/part detail pages, show "Recent Activity" section filtered by `entityType` + `entityId`

---

## Phase 14: Real-Time Notifications (SSE)

### 14.1 — Server-Sent Events Endpoint `[NEW]` 🟡

**Current state:** Notifications are fetched via polling (`GET /api/notifications` with TanStack Query `refetchInterval`). Users see new notifications only when the next poll cycle fires (typically 30–60 seconds). There is no WebSocket or SSE infrastructure.  
**Target state:** Server-Sent Events (SSE) endpoint streams new notifications to connected clients in real-time. Falls back to polling if SSE connection drops.

**Why SSE over WebSocket:**
- SSE is simpler: unidirectional (server → client), built on HTTP/1.1
- No additional library needed (no `socket.io` dependency)
- Works behind Caddy reverse proxy without special config
- Sufficient for notifications (server push only; client doesn't need to send messages)

**Tasks:**

**Backend — SSE Infrastructure:**
- [ ] Create `backend/src/services/sseManager.ts` — manages SSE connections per user:
  ```typescript
  class SSEManager {
    private connections: Map<string, Set<Response>>; // userId → Set<res>
    
    addConnection(userId: string, res: Response): void;
    removeConnection(userId: string, res: Response): void;
    sendToUser(userId: string, event: string, data: any): void;
    sendToCompany(companyId: string, event: string, data: any): void;
    getConnectionCount(): number;
  }
  ```
- [ ] Create `GET /api/notifications/stream` SSE endpoint:
  - Set headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`
  - Send heartbeat every 30 seconds (`:keepalive\n\n`) to maintain connection
  - On `req.on('close')`: clean up connection from SSEManager
  - Authenticate via JWT cookie (same as other endpoints)
- [ ] Add connection limits: max 3 concurrent SSE connections per user (prevent tab leak)
- [ ] Add tenant isolation: SSEManager tracks `companyId` per connection, never cross-broadcast

**Backend — Event Integration:**
- [ ] After `createNotification()` writes to DB, call `sseManager.sendToUser(userId, 'notification', notification)`
- [ ] After work order status change: broadcast `sseManager.sendToCompany(companyId, 'work-order-update', { id, status })`
- [ ] After maintenance review (approve/reject): send `sseManager.sendToUser(performedById, 'maintenance-reviewed', { id, status })`
- [ ] After stock movement causes LOW_STOCK: send `sseManager.sendToCompany(companyId, 'low-stock', { itemId, currentStock, minimumStock })`

**Frontend — EventSource Client:**
- [ ] Create `frontend/src/hooks/useSSE.ts` — hook that manages EventSource lifecycle:
  ```typescript
  function useSSE() {
    // Connect to /api/notifications/stream
    // On 'notification' event → invalidate notifications query + show toast
    // On 'work-order-update' event → invalidate work orders query
    // On error/close → fallback to polling, attempt reconnect with backoff
    // On tab visibility change → disconnect when hidden, reconnect when visible
  }
  ```
- [ ] Mount `useSSE()` in `App.tsx` (when user is authenticated)
- [ ] On new notification event: show `react-hot-toast` with notification title
- [ ] On reconnect: fetch missed notifications via `GET /api/notifications?since=lastEventTimestamp`
- [ ] Add SSE connection status indicator in notification bell: green dot = connected, yellow = reconnecting

**Caddy Configuration:**
- [ ] Verify SSE works through Caddy reverse proxy (should work by default with HTTP/1.1)
- [ ] If needed, add `flush_interval -1` to Caddy config for the SSE route

---

## Phase 15: Dashboard Trends & Analytics

### 15.1 — Trend Data Endpoints `[NEW]` 🟡

**Current state:** Dashboard shows current-state snapshot only: total counts, overdue list, upcoming list, and activity feed. There are no historical trend charts. A chief engineer cannot see "how many maintenance tasks were completed per month over the last 6 months" or "what's our overdue rate trend."  
**Target state:** Dashboard includes trend data for key metrics over configurable time ranges. Sparkline charts in stat cards. Maintenance completion rate over time. Stock consumption trends.

**Tasks:**

**Backend — Aggregate Endpoints:**
- [ ] Create `GET /api/dashboard/trends/maintenance` — monthly maintenance stats:
  ```json
  {
    "period": "6months",
    "data": [
      { "month": "2026-01", "completed": 42, "overdue": 3, "pending": 5, "rejected": 1 },
      { "month": "2026-02", "completed": 38, "overdue": 7, "pending": 3, "rejected": 2 }
    ]
  }
  ```
  - Query parameters: `period` (3months, 6months, 12months), `facilityId` (optional)
  - Group by: `DATE_TRUNC('month', "performedDate")` via Prisma raw query or `$queryRaw`
- [ ] Create `GET /api/dashboard/trends/work-orders` — monthly work order stats:
  - Fields: `created`, `completed`, `overdue`, `avgCompletionDays`
  - Same period/facility filters
- [ ] Create `GET /api/dashboard/trends/inventory` — monthly stock movement summary:
  - Fields: `totalIn`, `totalOut`, `adjustments`, `shortageEvents`
- [ ] Create `GET /api/dashboard/trends/completion-rate` — single metric:
  - `completionRate = completed / (completed + overdue)` per month
  - Returns array for sparkline rendering
- [ ] Apply MemoryCache (or Redis per Phase 20) with 5-minute TTL to all trend endpoints (expensive queries)

**Frontend — Trend Visualizations:**
- [ ] Add sparkline charts to existing StatCards using Recharts `<AreaChart>` mini variant
  - Total Maintenance stat card → completion count last 6 months sparkline
  - Overdue stat card → overdue count trend sparkline (red line if increasing)
  - Work Orders stat card → created vs completed mini bar chart
- [ ] Create `frontend/src/components/TrendChart.tsx` — reusable Recharts component:
  - Props: `data`, `dataKeys`, `colors`, `height`, `showLegend`
  - Responsive, matches existing Tailwind theme
- [ ] Add "Analytics" tab/section to Dashboard page below stat cards:
  - Maintenance completion trend (line chart, 6-month default)
  - Work order throughput (bar chart: created vs completed per month)
  - Overdue rate (line chart with target threshold line at 5%)
- [ ] Add period selector (3M / 6M / 12M) toggle for all trend charts
- [ ] Add facility filter dropdown for trend data (filters trend queries by facilityId)

---

### 15.2 — Facility Health Score `[NEW]` 🟡

**Current state:** No aggregate health metric per facility. The chief engineer must manually check each system's parts to understand overall facility condition.  
**Target state:** Each facility gets a calculated health score (0–100) based on maintenance compliance, overdue items, and criticality weights.

**Tasks:**

**Backend:**
- [ ] Create `GET /api/facilities/:id/health-score` — returns:
  ```json
  {
    "score": 87,
    "breakdown": {
      "maintenanceCompliance": 92,
      "overdueItems": 3,
      "criticalOverdue": 0,
      "avgDaysOverdue": 2.1,
      "partsCovered": 45,
      "partsTotal": 48
    },
    "trend": [90, 88, 85, 87]  // last 4 months
  }
  ```
- [ ] Scoring formula:
  - Base: 100 points
  - Deduction per overdue CRITICAL part: −10 points
  - Deduction per overdue HIGH part: −5 points
  - Deduction per overdue MEDIUM part: −2 points
  - Deduction per overdue LOW part: −1 point
  - Minimum score: 0
- [ ] Cache result with 15-minute TTL (expensive query across all parts in facility)

**Frontend:**
- [ ] Display health score badge on facility cards (color-coded: 80–100 green, 50–79 yellow, 0–49 red)
- [ ] Show score breakdown tooltip on hover
- [ ] Add mini trend sparkline next to score

---

## Phase 16: Bulk Operations

### 16.1 — Bulk Maintenance Review `[NEW]` 🟡

**Current state:** Each maintenance record must be reviewed (approved/rejected) individually via `PATCH /maintenance/:id/review`. When a chief engineer has 30 pending records after a maintenance round, they must click approve 30 times.  
**Target state:** Bulk approve/reject with optional comment. Select multiple records and apply action.

**Tasks:**

**Backend:**
- [ ] Create `POST /api/maintenance/bulk-review` endpoint:
  ```typescript
  // Request body
  {
    ids: string[];          // maintenance record IDs
    status: 'APPROVED' | 'REJECTED';
    comment?: string;       // applied to all
  }
  // Response
  {
    success: number;
    failed: { id: string; reason: string }[];
  }
  ```
- [ ] Validate all records belong to the same company
- [ ] Validate user has review permission for all records
- [ ] Execute in a transaction: approve/reject each record + update part dates + BOM stock deduction
- [ ] Create notification per record owner
- [ ] Return partial success: some records may fail (already reviewed, wrong company) while others succeed
- [ ] Add rate limit: max 50 records per bulk operation

**Frontend:**
- [ ] Add checkbox column to maintenance records table
- [ ] Add "Select All" checkbox in table header (selects current page)
- [ ] Show floating action bar when records are selected: "X selected — Approve | Reject"
- [ ] Bulk reject: show comment modal before submitting
- [ ] Show result summary toast: "25 approved, 2 failed (already reviewed)"

---

### 16.2 — Bulk Work Order Assignment `[NEW]` 🟡

**Current state:** Each work order must be assigned individually. No batch operations.  
**Target state:** Select multiple pending work orders and assign to a single person, or reassign from one person to another.

**Tasks:**

**Backend:**
- [ ] Create `POST /api/work-orders/bulk-assign` endpoint:
  ```typescript
  {
    ids: string[];
    assigneeId: string;
  }
  ```
- [ ] Validate all work orders are in `PENDING` or `IN_PROGRESS` status
- [ ] Validate assignee is active and belongs to the same company
- [ ] Create assignment notification for the assignee (one summary notification, not N separate ones)

**Frontend:**
- [ ] Add checkbox column to work orders table/kanban
- [ ] Show "Assign Selected (X)" button when records are selected
- [ ] Personnel picker modal for bulk assignment target

---

### 16.3 — Bulk Stock Movement `[NEW]` 🟡

**Current state:** Stock IN/OUT movements are done one item at a time via `POST /inventory/:id/movement`. When a shipment of 15 different items arrives, the operator must enter 15 separate movements.  
**Target state:** Batch stock movement entry — multiple items in a single form submission.

**Tasks:**

**Backend:**
- [ ] Create `POST /api/inventory/bulk-movement` endpoint:
  ```typescript
  {
    type: 'IN' | 'OUT' | 'ADJUSTMENT';
    reason: string;
    items: { inventoryItemId: string; quantity: number }[];
  }
  ```
- [ ] Execute all movements in a single transaction with optimistic locking (`version` check per item)
- [ ] Return per-item result: `{ inventoryItemId, previousStock, newStock, success, error? }`
- [ ] Trigger LOW_STOCK notifications for any item that drops below `minimumStock`

**Frontend:**
- [ ] Create `frontend/src/components/BulkStockModal.tsx`:
  - Dynamic row list: item selector + quantity input per row
  - "Add Row" button for additional items
  - Item search/autocomplete from inventory
  - Type selector (IN/OUT/ADJUSTMENT) and reason field (shared across all items)
  - Submit all at once
- [ ] Add "Bulk Movement" button to Inventory page toolbar

---

## Phase 17: Frontend Test Coverage

### 17.1 — Test Infrastructure Setup `[NEW]` 🟡

**Current state:** The frontend has **zero test files**. No test runner is configured. Backend has minimal tests (`validators.test.ts`, `sanitize.test.ts`, `workOrderService.test.ts`) using Vitest. The frontend uses Vite but doesn't have Vitest configured for component testing.  
**Target state:** Vitest + React Testing Library + MSW (Mock Service Worker) configured and ready. Smoke tests for all pages. Critical user flow tests.

**Tasks:**

**Configuration:**
- [ ] Install dev dependencies:
  ```
  vitest @testing-library/react @testing-library/jest-dom @testing-library/user-event
  msw jsdom @types/testing-library__jest-dom
  ```
- [ ] Create `frontend/vitest.config.ts`:
  ```typescript
  import { defineConfig } from 'vitest/config';
  import react from '@vitejs/plugin-react';

  export default defineConfig({
    plugins: [react()],
    test: {
      environment: 'jsdom',
      globals: true,
      setupFiles: ['./src/__tests__/setup.ts'],
      css: false, // skip CSS processing in tests
      coverage: {
        provider: 'v8',
        reporter: ['text', 'lcov'],
        exclude: ['node_modules/', 'src/__tests__/'],
      },
    },
  });
  ```
- [ ] Create `frontend/src/__tests__/setup.ts`:
  - Import `@testing-library/jest-dom`
  - Setup MSW server with `beforeAll/afterEach/afterAll` hooks
- [ ] Create `frontend/src/__tests__/mocks/handlers.ts`:
  - MSW handlers for core API endpoints: `/auth/me`, `/dashboard/stats`, `/notifications`
  - Return realistic mock data matching API response shapes
- [ ] Create `frontend/src/__tests__/mocks/server.ts` — MSW `setupServer()` instance
- [ ] Add npm scripts to `frontend/package.json`:
  ```json
  "test": "vitest run",
  "test:watch": "vitest",
  "test:coverage": "vitest run --coverage"
  ```

---

### 17.2 — Smoke Tests (All Pages Render) `[NEW]` 🟡

**Current state:** No tests verify that pages render without crashing.  
**Target state:** Every page component has a smoke test confirming it mounts and renders key elements.

**Tasks:**

- [ ] Create `frontend/src/__tests__/pages/Dashboard.test.tsx`:
  - Renders without crash
  - Shows stat cards
  - Shows maintenance calendar section
- [ ] Create `frontend/src/__tests__/pages/Login.test.tsx`:
  - Renders email and password fields
  - Shows login button
- [ ] Create `frontend/src/__tests__/pages/Maintenance.test.tsx`:
  - Renders filter controls
  - Renders maintenance record list (with mocked data)
- [ ] Create `frontend/src/__tests__/pages/WorkOrders.test.tsx`:
  - Renders view toggle (list/kanban)
  - Renders work order items
- [ ] Create `frontend/src/__tests__/pages/Inventory.test.tsx`:
  - Renders inventory table
  - Shows stock status badges
- [ ] Create `frontend/src/__tests__/pages/FacilityDetail.test.tsx`:
  - Renders system tree view
  - Shows facility name and details
- [ ] Create `frontend/src/__tests__/pages/Settings.test.tsx`:
  - Renders four tabs
  - Tab switching works

---

### 17.3 — Critical Flow Tests `[NEW]` 🟡

**Current state:** No integration tests for user workflows.  
**Target state:** Key user flows are tested end-to-end within the frontend (API calls mocked via MSW).

**Tasks:**

- [ ] **Login Flow:** Type credentials → submit → redirect to dashboard → auth token stored
- [ ] **Create Maintenance Record:** Navigate to maintenance → open form → fill fields → submit → record appears in list
- [ ] **Review Maintenance:** Click maintenance record → approve → status changes to APPROVED → counters update
- [ ] **Stock Movement:** Navigate to inventory → select item → add movement → stock updates → toast shown
- [ ] **Work Order Assignment:** Open work order → assign to personnel → notification count increases
- [ ] **Logout Flow:** Click logout → redirect to login → protected routes inaccessible

---

## Phase 18: Maintenance Cost Tracking

### 18.1 — Cost Data Model `[NEW]` 🟢

**Current state:** No cost tracking exists. `InventoryItem` has no `unitPrice`. Maintenance records have no labor cost. There is no way to answer "How much did we spend on maintenance for Engine Room #1 last quarter?" — a question every ship management company's shore office asks regularly.  
**Target state:** Unit prices on inventory items, labor rates per personnel rank, and automatic cost calculation on maintenance completion.

**Database Changes:**

```prisma
// InventoryItem — add pricing
model InventoryItem {
  // ... existing fields
  unitPrice      Decimal? @db.Decimal(10, 2)  // price per unit in base currency
  currency       String   @default("USD")
}

// MaintenanceRecord — add cost breakdown
model MaintenanceRecord {
  // ... existing fields
  laborHours     Decimal? @db.Decimal(5, 2)
  laborCost      Decimal? @db.Decimal(10, 2)
  materialCost   Decimal? @db.Decimal(10, 2)   // auto-calculated from BOM
  totalCost      Decimal? @db.Decimal(10, 2)   // laborCost + materialCost
}

// PersonnelRank cost configuration (company-level)
model RankCostConfig {
  id             String   @id @default(uuid())
  rank           PersonnelRank
  costPerHour    Decimal  @db.Decimal(8, 2)
  currency       String   @default("USD")
  effectiveFrom  DateTime @default(now())
  
  companyId      String
  company        Company  @relation(fields: [companyId], references: [id])
  
  @@unique([companyId, rank, effectiveFrom])
  @@map("rank_cost_configs")
}
```

**Tasks:**

**Backend — Data Model:**
- [ ] Create Prisma migration adding `unitPrice`, `currency` to `InventoryItem`
- [ ] Create Prisma migration adding `laborHours`, `laborCost`, `materialCost`, `totalCost` to `MaintenanceRecord`
- [ ] Create `RankCostConfig` model and migration
- [ ] Seed default rank cost configs for demo company

**Backend — Cost Calculation:**
- [ ] On maintenance approval (in maintenance review handler):
  1. Calculate `materialCost` = sum of (BOM item `unitPrice` × BOM `quantity`) for all BOM items
  2. Look up performer's rank → find `RankCostConfig.costPerHour`
  3. Calculate `laborCost` = `laborHours` × `costPerHour`
  4. Calculate `totalCost` = `laborCost` + `materialCost`
  5. Update the maintenance record with calculated costs
- [ ] If `unitPrice` is null for any BOM item, log warning but don't block — set materialCost to partial amount with metadata note
- [ ] Create `GET /api/reports/cost-summary?facilityId=&period=` — cost breakdown report:
  ```json
  {
    "period": "2026-Q1",
    "totalCost": 15420.50,
    "laborCost": 8200.00,
    "materialCost": 7220.50,
    "byFacility": [
      { "facilityId": "...", "name": "Engine Room", "totalCost": 9800.00 }
    ],
    "bySystem": [
      { "systemId": "...", "name": "Main Engine", "totalCost": 5200.00 }
    ]
  }
  ```

**Frontend — Cost Input:**
- [ ] Add `unitPrice` field to InventoryItem create/edit form (optional, number input with currency)
- [ ] Add `laborHours` field to Maintenance record create form (optional, decimal input)
- [ ] Show `materialCost`, `laborCost`, `totalCost` on maintenance record detail view (read-only, auto-calculated)

**Frontend — Cost Configuration:**
- [ ] Add "Cost Settings" tab to Settings page
- [ ] Table: Rank | Cost per Hour | Currency | Effective From
- [ ] Edit inline or via modal
- [ ] Save via `PUT /api/admin/rank-costs`

**Frontend — Cost Reports:**
- [ ] Add cost column to maintenance records table (sortable)
- [ ] Add "Cost Summary" card to Dashboard for SYSTEM_ADMIN
- [ ] Integrate with Report engine (Phase 12): add `cost-summary` report type

---

## Phase 19: Stock Reorder Automation

### 19.1 — Purchase Request System `[NEW]` 🟢

**Current state:** When stock drops below `minimumStock`, a `LOW_STOCK` notification is created but nothing else happens. The purchasing officer must manually track which items need reordering, create purchase orders outside the system, and manually enter stock-in when items arrive. There is no systematic link between low stock detection and procurement action.  
**Target state:** Automatic purchase request generation when stock hits reorder level. Purchase requests flow through an approval workflow. Approved PRs link to stock-in movements on receipt.

**Database Changes:**

```prisma
enum PurchaseRequestStatus {
  DRAFT
  PENDING_APPROVAL
  APPROVED
  ORDERED
  PARTIALLY_RECEIVED
  RECEIVED
  CANCELLED
}

model PurchaseRequest {
  id              String                @id @default(uuid())
  prNumber        String                @unique  // auto-generated: PR-YYYYMM-NNNN
  status          PurchaseRequestStatus @default(DRAFT)
  notes           String?
  totalAmount     Decimal?              @db.Decimal(12, 2)
  currency        String                @default("USD")
  
  supplierId      String?
  supplier        Supplier?             @relation(fields: [supplierId], references: [id])
  
  approvedById    String?
  approvedBy      User?                 @relation("PRApprover", fields: [approvedById], references: [id])
  approvedAt      DateTime?
  
  createdById     String
  createdBy       User                  @relation("PRCreator", fields: [createdById], references: [id])
  
  createdAt       DateTime              @default(now())
  updatedAt       DateTime              @updatedAt
  
  companyId       String
  company         Company               @relation(fields: [companyId], references: [id])
  
  items           PurchaseRequestItem[]
  
  @@index([companyId])
  @@index([status])
  @@map("purchase_requests")
}

model PurchaseRequestItem {
  id                String          @id @default(uuid())
  quantity          Int
  unitPrice         Decimal?        @db.Decimal(10, 2)
  totalPrice        Decimal?        @db.Decimal(10, 2)
  receivedQuantity  Int             @default(0)
  
  purchaseRequestId String
  purchaseRequest   PurchaseRequest @relation(fields: [purchaseRequestId], references: [id], onDelete: Cascade)
  
  inventoryItemId   String
  inventoryItem     InventoryItem   @relation(fields: [inventoryItemId], references: [id])
  
  @@map("purchase_request_items")
}
```

**Tasks:**

**Backend — Auto-Generation:**
- [ ] Add `reorderPoint` and `reorderQuantity` fields to `InventoryItem` (migration)
  - `reorderPoint`: stock level that triggers PR generation (defaults to `minimumStock`)
  - `reorderQuantity`: how many to order (default: `minimumStock * 2 - currentStock`)
- [ ] Create `backend/src/services/purchaseService.ts`:
  - `checkAndCreatePurchaseRequests(companyId)` — scan all items where `currentStock <= reorderPoint` and no open PR exists for that item
  - Auto-create `PurchaseRequest` in `DRAFT` status, grouped by `supplierId`
  - Generate `prNumber`: `PR-YYYYMM-NNNN` with auto-increment per company per month
- [ ] Add pg-boss recurring job `check-reorder-levels` — runs every 6 hours, calls `checkAndCreatePurchaseRequests()` for all active companies

**Backend — CRUD Routes:**
- [ ] Create `backend/src/routes/purchaseRequests.ts`:
  ```
  GET    /api/purchase-requests              — List PRs with filters (status, dateRange, supplierId)
  GET    /api/purchase-requests/:id          — PR detail with items
  POST   /api/purchase-requests              — Create manual PR
  PUT    /api/purchase-requests/:id          — Update PR (while DRAFT)
  PATCH  /api/purchase-requests/:id/submit   — Submit for approval (DRAFT → PENDING_APPROVAL)
  PATCH  /api/purchase-requests/:id/approve  — Approve (PENDING_APPROVAL → APPROVED), SYSTEM_ADMIN only
  PATCH  /api/purchase-requests/:id/order    — Mark as ordered (APPROVED → ORDERED)
  PATCH  /api/purchase-requests/:id/receive  — Record partial/full receipt → auto stock-in movement
  DELETE /api/purchase-requests/:id          — Cancel PR (soft: status → CANCELLED)
  ```
- [ ] Register route in `backend/src/routes/index.ts`
- [ ] On receive: for each item, create `StockMovement` type `IN` with `reason: 'PR-YYYYMM-NNNN receipt'`, update `currentStock`
- [ ] If all items fully received: status → `RECEIVED`
- [ ] If partial: status → `PARTIALLY_RECEIVED`

**Frontend:**
- [ ] Create `frontend/src/pages/PurchaseRequests.tsx`:
  - List view with status filter tabs: Draft | Pending | Approved | Ordered | Received
  - PR cards showing: PR number, supplier, item count, total amount, status badge
  - Click to view detail
- [ ] Create `frontend/src/components/PurchaseRequestForm.tsx`:
  - Supplier selector, notes
  - Dynamic item rows: inventory item autocomplete + quantity + unit price
  - Auto-calculate total per row and grand total
- [ ] Create `frontend/src/components/ReceiveModal.tsx`:
  - Show PR items with ordered vs received quantities
  - Input received quantity per item
  - On submit: call receive endpoint
- [ ] Add "Purchase Requests" to sidebar navigation (visible to SYSTEM_ADMIN and ADMIN)
- [ ] Add PR count badge to sidebar: pending approval count
- [ ] Add "Create PR" quick action on inventory items with LOW_STOCK status

---

## Phase 20: Redis Cache & Horizontal Scaling

### 20.1 — Cache Abstraction Layer `[REFACTOR]` 🟢

**Current state:** `backend/src/config/cache.ts` implements a `MemoryCache` class with in-process `Map<string, { value, expiry }>`. The file header comment explicitly states: *"NOT suitable for multi-instance deployments"*. When running multiple backend instances behind a load balancer (planned for production scaling), each instance maintains its own cache — leading to inconsistent reads and cache stampede on write-through invalidation.  
**Target state:** Abstract `CacheProvider` interface with two implementations: `MemoryCache` (dev/single-instance) and `RedisCache` (production/multi-instance). Swap via environment variable. Zero changes to consuming code.

**Architecture — Cache Interface:**

```typescript
// backend/src/config/cacheProvider.ts
interface CacheProvider {
  get<T>(key: string): Promise<T | null>;
  set<T>(key: string, value: T, ttlMs: number): Promise<void>;
  delete(key: string): Promise<boolean>;
  deletePattern(pattern: string): Promise<number>;  // e.g., 'dashboard:*'
  has(key: string): Promise<boolean>;
  clear(): Promise<void>;
  getStats(): Promise<{ hits: number; misses: number; size: number }>;
}
```

**Tasks:**

**Backend — Abstraction:**
- [ ] Create `backend/src/config/cacheProvider.ts` — define `CacheProvider` interface
- [ ] Refactor `backend/src/config/cache.ts` → implement `MemoryCacheProvider implements CacheProvider`
  - Adapt existing `MemoryCache` methods to async interface (wrap in `Promise.resolve()`)
  - Keep cleanup interval for TTL expiry
- [ ] Create `backend/src/config/redisCache.ts` → implement `RedisCacheProvider implements CacheProvider`
  - Use `ioredis` package (better cluster support than `redis`)
  - `get/set` with JSON serialization
  - `deletePattern` using `SCAN` + `DEL` (not `KEYS *` — never use KEYS in production)
  - Connection pool: reuse single `Redis` instance per process
  - Graceful degradation: if Redis is unavailable, log error and return cache miss (don't crash)
- [ ] Create `backend/src/config/cacheFactory.ts` — factory that reads `CACHE_PROVIDER` env var:
  ```typescript
  function createCacheProvider(): CacheProvider {
    if (process.env.CACHE_PROVIDER === 'redis') {
      return new RedisCacheProvider(process.env.REDIS_URL || 'redis://localhost:6379');
    }
    return new MemoryCacheProvider();
  }
  ```
- [ ] Replace all `MemoryCache` imports across codebase with `cacheProvider` singleton
- [ ] Update `backend/src/config/index.ts` — add `cacheProvider`, `redisUrl` config fields

**Backend — Session & Job Queue:**
- [ ] Evaluate pg-boss: already uses PostgreSQL, no Redis needed for job queue ✅
- [ ] JWT refresh tokens use DB storage, no Redis needed ✅ 
- [ ] Rate limiter (if express-rate-limit): add Redis store option via `rate-limit-redis` package

**Infrastructure:**
- [ ] Add Redis service to `docker-compose.yml`:
  ```yaml
  redis:
    image: redis:7-alpine
    restart: unless-stopped
    volumes:
      - redis_data:/data
    command: redis-server --maxmemory 256mb --maxmemory-policy allkeys-lru
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      timeout: 3s
  ```
- [ ] Add Redis to `docker-compose.prod.yml` with password authentication:
  ```yaml
  redis:
    image: redis:7-alpine
    restart: unless-stopped
    command: redis-server --requirepass ${REDIS_PASSWORD} --maxmemory 512mb --maxmemory-policy allkeys-lru
    volumes:
      - redis_data:/data
  ```
- [ ] Add `REDIS_URL`, `REDIS_PASSWORD`, `CACHE_PROVIDER` to `.env.example`
- [ ] Update Dockerfile.backend to ensure `ioredis` is in production dependencies

**Observability:**
- [ ] Add `/api/health` cache stats: `cacheProvider.getStats()` in health endpoint response
- [ ] Log cache hit/miss ratio every 5 minutes (info level)
- [ ] Add cache stats to admin dashboard (Phase 15 integration)

---

## Phase 21: Certificate & Survey Calendar `[NEW — SALES CRITICAL]` 🔴

> **ÖNCELİK:** DEAL BREAKER — Hiçbir denizcilik şirketi sertifika/sörvey takibi olmayan bir sistem satın almaz.
> Sınıf kuruluşu sertifikaları (Certificate of Class, Safety Equipment, IOPP, ISPP, Load Line vb.) ve periyodik sörveyler (Annual, Intermediate, Special/Docking) gemi operasyonunun en kritik yasal gereklilikleridir. Süreleri geçen sertifika = liman devleti tutuklaması (Port State Detention).

### 21.1 — Veritabanı Modelleri (Prisma Schema)

**Hedef:** Certificate, CertificateCategory, Survey, SurveyType modellerini schema.prisma'ya ekle.

```prisma
// ============================================
// SERTİFİKA & SÖRVEY YÖNETİMİ
// ============================================

enum CertificateStatus {
  ACTIVE
  EXPIRING_SOON   // 90 gün veya daha az kaldı
  EXPIRED
  RENEWED
  SUSPENDED
}

enum ClassSociety {
  DNV
  LLOYDS_REGISTER
  BUREAU_VERITAS
  ABS
  NIPPON_KAIJI
  CCS
  RINA
  KOREAN_REGISTER
  INDIAN_REGISTER
  TURKISH_LLOYD
  OTHER
}

enum SurveyStatus {
  SCHEDULED
  DUE_SOON        // 60 gün veya daha az kaldı
  OVERDUE
  IN_PROGRESS
  COMPLETED
  POSTPONED
}

enum SurveyType {
  ANNUAL
  INTERMEDIATE
  SPECIAL          // Docking survey
  TAIL_SHAFT
  BOILER
  SAFETY_EQUIPMENT
  SAFETY_RADIO
  SAFETY_CONSTRUCTION
  LOAD_LINE
  IOPP
  ISPP
  IAPP
  CAS              // Condition Assessment Scheme
  CONTINUOUS       // Continuous survey (machinery/hull)
  BOTTOM           // In-water bottom survey
  OTHER
}

model Certificate {
  id              String            @id @default(uuid())
  name            String            // "Certificate of Class", "SOLAS Safety Equipment Certificate"
  certificateNo   String?           // Sertifika numarası
  category        String            // statutory, class, flag_state, p_and_i
  issuedBy        String            // Veren kuruluş adı
  classSociety    ClassSociety?
  issuedDate      DateTime
  expiryDate      DateTime
  lastEndorsement DateTime?         // Son ciro tarihi (Annual endorsement)
  nextEndorsement DateTime?         // Sonraki ciro tarihi
  status          CertificateStatus @default(ACTIVE)
  documentUrl     String?           // S3 PDF/scan URL
  notes           String?
  metadata        Json?             // Ek alanlar (window dates, endorsement records)

  facilityId String
  facility   Facility @relation(fields: [facilityId], references: [id], onDelete: Cascade)

  companyId String
  company   Company @relation(fields: [companyId], references: [id])

  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  @@index([companyId])
  @@index([facilityId])
  @@index([expiryDate])
  @@index([status])
  @@map("certificates")
}

model Survey {
  id             String       @id @default(uuid())
  surveyType     SurveyType
  description    String?
  classSociety   ClassSociety
  surveyorName   String?
  surveyorEmail  String?
  dueDate        DateTime
  windowStart    DateTime?    // Survey window başlangıcı
  windowEnd      DateTime?    // Survey window bitişi
  completedDate  DateTime?
  findings       String?      // Bulgular
  conditions     String?      // Conditions of Class
  status         SurveyStatus @default(SCHEDULED)
  documentUrl    String?      // Survey raporu S3 URL
  estimatedCost  Decimal?     @db.Decimal(12, 2)
  actualCost     Decimal?     @db.Decimal(12, 2)
  notes          String?
  metadata       Json?

  facilityId String
  facility   Facility @relation(fields: [facilityId], references: [id], onDelete: Cascade)

  companyId String
  company   Company @relation(fields: [companyId], references: [id])

  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  @@index([companyId])
  @@index([facilityId])
  @@index([dueDate])
  @@index([status])
  @@map("surveys")
}
```

**Görevler:**
- [ ] Yukarıdaki enum ve model tanımlarını `backend/prisma/schema.prisma`'ya ekle
- [ ] Company modeline `certificates Certificate[]` ve `surveys Survey[]` relation ekle
- [ ] Facility modeline `certificates Certificate[]` ve `surveys Survey[]` relation ekle
- [ ] NotificationType enum'a `CERTIFICATE_EXPIRING`, `CERTIFICATE_EXPIRED`, `SURVEY_DUE`, `SURVEY_OVERDUE` ekle
- [ ] `npx prisma migrate dev --name add-certificate-survey-models` migration oluştur
- [ ] **TEST:** Migration hatasız çalışmalı, `npx prisma studio` ile tablolar görüntülenmeli

### 21.2 — Backend API Routes

**Hedef:** Sertifika ve sörvey CRUD + otomatik status güncelleme.

**Endpoints:**

```
# Certificate CRUD
GET    /api/certificates                     — List (filterable: facilityId, status, category, classSociety)
GET    /api/certificates/:id                 — Detail
POST   /api/certificates                     — Create
PUT    /api/certificates/:id                 — Update
DELETE /api/certificates/:id                 — Delete
POST   /api/certificates/:id/renew           — Renew (yeni expiryDate, eski kayıt RENEWED olur)
GET    /api/certificates/expiring            — Expiring soon dashboard widget data
GET    /api/certificates/export              — CSV/PDF export (Phase 12 entegrasyonu)

# Survey CRUD
GET    /api/surveys                          — List (filterable: facilityId, surveyType, status, classSociety)
GET    /api/surveys/:id                      — Detail
POST   /api/surveys                          — Create
PUT    /api/surveys/:id                      — Update (completedDate girilince status → COMPLETED)
DELETE /api/surveys/:id                      — Delete
POST   /api/surveys/:id/postpone             — Postpone (yeni dueDate + sebep)
GET    /api/surveys/upcoming                 — Upcoming surveys dashboard widget data
GET    /api/surveys/export                   — CSV/PDF export

# Dashboard aggregation
GET    /api/certificates/summary             — { total, active, expiringSoon, expired } per facility
GET    /api/surveys/summary                  — { total, scheduled, dueSoon, overdue, completed } per facility
```

**Görevler:**
- [ ] `backend/src/routes/certificates.ts` oluştur — full CRUD + renew + expiring endpoint
- [ ] `backend/src/routes/surveys.ts` oluştur — full CRUD + postpone + upcoming endpoint
- [ ] Zod validation şemaları: createCertificateSchema, updateCertificateSchema, createSurveySchema, updateSurveySchema
- [ ] `backend/src/routes/index.ts`'e `/certificates` ve `/surveys` route'larını register et
- [ ] Expiry date'e göre otomatik status güncelleme: GET list sorgusu sırasında `status` alanını hesapla (90 gün kala → EXPIRING_SOON, geçmiş → EXPIRED)
- [ ] Company-scoped filtreleme: tüm sorgulara `companyId` otomatik eklenmeli (tenant middleware)
- [ ] **TEST:** Postman/curl ile tüm CRUD endpointlerini test et, company isolation'ı doğrula

### 21.3 — Otomatik Uyarı Job'ları (pg-boss)

**Hedef:** Sertifika süresi dolmadan 90/60/30/7 gün önce uyarı, sörvey tarihi yaklaşınca uyarı.

**Görevler:**
- [ ] `backend/src/services/jobQueue.ts`'e `check-certificate-expiry` recurring job ekle (günlük 06:00 UTC)
  ```typescript
  // Logic:
  // 1. Tüm ACTIVE sertifikaları tara
  // 2. expiryDate - now <= 90 gün → status: EXPIRING_SOON + Notification oluştur
  // 3. expiryDate < now → status: EXPIRED + URGENT Notification
  // 4. Eşik: 90/60/30/7 gün → farklı severity
  ```
- [ ] `check-survey-due` recurring job ekle (günlük 06:00 UTC)
  ```typescript
  // Logic:
  // 1. SCHEDULED surveyları tara
  // 2. dueDate - now <= 60 gün → status: DUE_SOON + Notification
  // 3. dueDate < now → status: OVERDUE + URGENT Notification
  ```
- [ ] Email notification entegrasyonu (Phase 11 hazırsa): Expiry uyarıları email olarak da gönder
- [ ] **TEST:** Test sertifikası oluştur (expiryDate = bugün + 30 gün), job'u manuel tetikle, Notification tablosunda kayıt doğrula
- [ ] **TEST:** Test sertifikası oluştur (expiryDate = dün), job çalıştır → status EXPIRED olmalı + notification oluşmalı
- [ ] **TEST:** Sörvey oluştur (dueDate = bugün + 15 gün), job çalıştır → status DUE_SOON olmalı

### 21.4 — Frontend: Sertifika Yönetim Sayfası

**Hedef:** Sertifika listesi, oluşturma/düzenleme formu, renew workflow, durum renk kodlaması.

**Görevler:**
- [ ] `frontend/src/pages/Certificates.tsx` oluştur
  - DataTable: certificateNo, name, category, issuedBy, issuedDate, expiryDate, status, actions
  - Status badge renkleri: ACTIVE=yeşil, EXPIRING_SOON=sarı, EXPIRED=kırmızı, RENEWED=mavi
  - Filtreler: facility dropdown, category dropdown (statutory/class/flag_state/p_and_i), status
  - "Yeni Sertifika" ve "Yenile" butonları
- [ ] `frontend/src/components/CertificateForm.tsx` — Create/edit modal form
  - Alanlar: name, certificateNo, category (select), classSociety (select), issuedBy, issuedDate (datepicker), expiryDate (datepicker), document (file upload), notes
  - Validation: expiryDate > issuedDate zorunlu
- [ ] `frontend/src/components/CertificateRenewModal.tsx` — Hızlı yenileme: sadece yeni expiryDate + yeni documentUrl
- [ ] `frontend/src/components/CertificateExpiryWidget.tsx` — Dashboard widget: "Expiring in 90 days" card with count + list
- [ ] Sidebar nav'a "Certificates" linki ekle (`Layout.tsx`)
- [ ] `App.tsx`'e `/certificates` route ekle
- [ ] `api.ts`'e certificate endpoint fonksiyonları ekle
- [ ] **TEST:** Sertifika oluştur → listede görün → düzenle → kaydet → yenile → eski kayıt "RENEWED" olmalı
- [ ] **TEST:** 30 gün sonraya expiryDate olan sertifika sarı badge göstermeli

### 21.5 — Frontend: Sörvey Takvimi & Yönetim Sayfası

**Hedef:** Sörvey listesi + takvim görünümü, sörvey planlama, findings kaydı.

**Görevler:**
- [ ] `frontend/src/pages/Surveys.tsx` oluştur
  - Çift görünüm: Tablo + Takvim (toggle butonu)
  - Tablo: surveyType, classSociety, dueDate, windowStart–windowEnd, status, surveyorName
  - Takvim: FullCalendar veya mevcut MaintenanceCalendar adaptasyonu
  - Status badge renkleri: SCHEDULED=mavi, DUE_SOON=sarı, OVERDUE=kırmızı, COMPLETED=yeşil, POSTPONED=gri
- [ ] `frontend/src/components/SurveyForm.tsx` — Create/edit form
  - Alanlar: surveyType (select), classSociety (select), dueDate, windowStart, windowEnd, surveyorName, surveyorEmail, estimatedCost, notes
- [ ] `frontend/src/components/SurveyCompletionModal.tsx` — Sörvey tamamlama: completedDate, actualCost, findings, conditions, documentUrl
- [ ] `frontend/src/components/SurveyCalendarWidget.tsx` — Dashboard widget: "Upcoming Surveys" card
- [ ] Sidebar nav'a "Surveys" linki ekle
- [ ] `App.tsx`'e `/surveys` route ekle
- [ ] `api.ts`'e survey endpoint fonksiyonları ekle
- [ ] **TEST:** Sörvey oluştur → takvimde görün → postpone et → yeni tarihte görün → complete et → status yeşil olmalı
- [ ] **TEST:** Geçmiş tarihli sörvey kırmızı badge göstermeli (OVERDUE)

### 21.6 — Dashboard Entegrasyonu

**Görevler:**
- [ ] Dashboard.tsx'e iki yeni StatCard ekle: "Expiring Certificates" (30 gün içinde) + "Upcoming Surveys" (60 gün içinde)
- [ ] Dashboard'a "Certificate & Survey Timeline" mini-takvim bölümü ekle (son 6 ay + gelecek 6 ay)
- [ ] Kritik uyarı banner: Expired sertifika varsa kırmızı banner "⚠️ X sertifikanın süresi dolmuş!"
- [ ] **TEST:** Dashboard'da expiring sertifika sayısı doğru gösterilmeli
- [ ] **TEST:** Tüm sertifikalar aktif ise banner görünmemeli

---

## Phase 22: Fleet Overview Dashboard `[NEW — SALES DEMO]` 🔴

> **ÖNCELİK:** Satış demosunun yıldızı — çoklu gemi/tesis yönetimini tek bakışta gösteren dashboard.
> Shore office (kara ofisi) yöneticileri tüm filoyu tek ekrandan izlemek ister. Mevcut Dashboard tek bir facility'ye odaklı, filo genelini görmüyor.

### 22.1 — Backend: Fleet Aggregation API

**Hedef:** Tüm facility'lerin sağlık skorunu, bakım durumunu, sertifika/sörvey özetini toplayan API.

**Endpoints:**
```
GET /api/fleet/overview         — { totalFacilities, totalSystems, totalParts, overallHealth }
GET /api/fleet/health-scores    — [{ facilityId, name, healthScore, overdueCount, upcomingCount, certificateStatus }]
GET /api/fleet/alerts           — Top priority alerts across all facilities (limit 20)
GET /api/fleet/comparison       — Side-by-side facility health comparison data
```

**Görevler:**
- [ ] `backend/src/routes/fleet.ts` oluştur
- [ ] Health score hesaplama algoritması:
  ```typescript
  // healthScore = 100 - penaltyPoints
  // penaltyPoints:
  //   +5 per overdue maintenance
  //   +10 per expired certificate
  //   +3 per upcoming maintenance (due in 7 days)
  //   +2 per expiring certificate (30 days)
  //   +8 per overdue survey
  // Min: 0, Max: 100
  ```
- [ ] Fleet overview: Company'nin tüm facility'lerini agrege et — `GROUP BY facility` ile overdue/pending/completed counts
- [ ] Fleet alerts: Tüm facility'lerden expiring certificates + overdue surveys + overdue maintenance → birleşik priority listesi
- [ ] `backend/src/routes/index.ts`'e `/fleet` route register et
- [ ] **TEST:** 3 facility oluştur, her birine farklı durumda maintenance/certificate ekle, health score'ların farklı olduğunu doğrula
- [ ] **TEST:** Filo geneli özet sayıları tek facility sayılarının toplamına eşit olmalı

### 22.2 — Frontend: Fleet Dashboard Sayfası

**Hedef:** Filo genel durumu gösteren ana sayfa — facility grid, health gauges, alert feed.

**Görevler:**
- [ ] `frontend/src/pages/FleetDashboard.tsx` oluştur
  - Header: "Fleet Overview" + toplam istatistikler (Total Vessels/Facilities, Active, In Port, At Sea)
  - Facility grid: Card-based layout, her card'da:
    - Facility adı + tipi ikonu
    - Health score gauge (CircularProgressbar veya custom SVG)
    - Mini istatistik: overdue bakım, expiring cert, upcoming survey
    - Status indicator: 🟢 Good (>80), 🟡 Warning (50-80), 🔴 Critical (<50)
    - Tıklanınca FacilityDetail'e yönlendirme
  - Sıralama: healthScore ascending (en kötü önce), name, type
  - Filtre: facilityType, status (all/critical/warning/good)
- [ ] `frontend/src/components/HealthScoreGauge.tsx` — Circular progress + score number + color
- [ ] `frontend/src/components/FleetAlertFeed.tsx` — Real-time alert listesi (son 20 filo uyarısı)
- [ ] `frontend/src/components/FleetComparisonChart.tsx` — Bar chart: facility'leri health score'a göre karşılaştır
- [ ] Sidebar'a "Fleet Overview" linki ekle (Dashboard'un üstüne)
- [ ] `App.tsx`'e `/fleet` route ekle
- [ ] `api.ts`'e fleet endpoint fonksiyonları ekle
- [ ] **TEST:** Fleet dashboard'da tüm facility'ler görünmeli, health score renkleri doğru olmalı
- [ ] **TEST:** Critical facility'ye tıklayınca FacilityDetail'e gitmeli
- [ ] **TEST:** "Show critical only" filtresi düşük health score'lu facility'leri göstermeli

### 22.3 — Fleet Map Görünümü (Opsiyonel)

**Görevler:**
- [ ] `frontend/src/components/FleetMap.tsx` — Leaflet veya Mapbox ile dünya haritası
  - Facility lokasyonları marker olarak (lat/lng Facility modeline eklenmeli)
  - Marker rengi health score'a göre (yeşil/sarı/kırmızı)
  - Marker tıklanınca popup: facility adı + health score + hızlı link
- [ ] Facility modeline `latitude Decimal?` ve `longitude Decimal?` alanları ekle (Prisma migration)
- [ ] Facility create/edit formuna konum alanları ekle
- [ ] **TEST:** Haritada marker'lar doğru konumda görünmeli, health renkleri doğru olmalı

---

## Phase 23: QR Code Integration `[NEW — COMPETITOR DIFFERENTIATOR]` 🟡

> **ÖNCELİK:** Rakiplerden ayrıştırıcı — AMOS/Bass'da yok. Sahada bakım yapan mühendis telefonu ile QR okutarak direkt ilgili ekipman sayfasına ulaşır. Bakım geçmişi, parça listesi, teknik doküman hepsi bir scan uzağında.

### 23.1 — QR Code Generation Service

**Hedef:** Her Part, System, Facility için benzersiz QR kodu üret.

**Görevler:**
- [ ] `npm install qrcode @types/qrcode` backend'e ekle
- [ ] `backend/src/services/qrCodeService.ts` oluştur
  ```typescript
  // generateQR(entityType: 'facility'|'system'|'part', entityId: string, companySubdomain: string): Promise<Buffer>
  // QR content: https://{subdomain}.gemibakım.com/scan/{entityType}/{entityId}
  // Output: PNG buffer (200x200px default, configurable)
  ```
- [ ] QR data formatı: URL-based deep link (mobil tarayıcıdan direk çalışır)
- [ ] Batch QR generation: Birden fazla entity için toplu QR üret
- [ ] **TEST:** QR servisini çağır, dönen PNG'yi decode edip URL'in doğru olduğunu kontrol et

### 23.2 — Backend API Endpoints

**Endpoints:**
```
GET  /api/qr/:entityType/:entityId          — Single QR code (PNG image response)
GET  /api/qr/:entityType/:entityId/svg      — Single QR code (SVG response)  
POST /api/qr/batch                          — Batch generate { items: [{entityType, entityId}] } → ZIP file
GET  /api/qr/labels/:facilityId             — Print-ready PDF: all parts/systems for a facility on A4 sticker sheet
GET  /api/scan/:entityType/:entityId        — Scan redirect → entity detail page (handles auth redirect)
```

**Görevler:**
- [ ] `backend/src/routes/qrCodes.ts` oluştur
- [ ] Single QR endpoint: entity'nin varlığını kontrol et, QR üret, `Content-Type: image/png` döndür
- [ ] SVG variant: `Content-Type: image/svg+xml`
- [ ] Batch endpoint: Archiver ile ZIP oluştur, her QR'ı `entityType-entityId.png` olarak adlandır
- [ ] Print labels endpoint: PDFKit ile A4 sayfa, 3x8 veya 4x10 etiket düzeni, her etikette QR + entity adı + ID
- [ ] Scan redirect: Auth yoksa login'e yönlendir + return URL, auth varsa entity detail sayfasına redirect
- [ ] `backend/src/routes/index.ts`'e register et
- [ ] **TEST:** QR endpoint'i çağır → PNG döndüğünü ve decode edildiğini doğrula
- [ ] **TEST:** Batch endpoint → ZIP içinde doğru sayıda QR dosyası olmalı
- [ ] **TEST:** Scan redirect → auth yokken login'e, auth varken entity detail'e gitmeli

### 23.3 — Frontend: QR Code Entegrasyonu

**Görevler:**
- [ ] `frontend/src/components/QRCodeButton.tsx` — Herhangi bir entity detay sayfasında "QR Kodu" butonu
  - Tıklanınca: Modal'da QR kodu göster + "İndir PNG" + "İndir SVG" + "Yazdır" butonları
- [ ] `frontend/src/components/QRPrintSheet.tsx` — Toplu etiket yazdırma arayüzü
  - Facility seç → tüm parçalar/sistemler listelenir → seçim yap → "Etiket Yazdır" → PDF indir
- [ ] FacilityDetail.tsx, SystemDetail (varsa), Part detail sayfalarına QRCodeButton ekle
- [ ] Parts listesi sayfasına "QR Etiketleri Yazdır" bulk action butonu ekle
- [ ] `api.ts`'e QR endpoint fonksiyonları ekle
- [ ] **TEST:** Part detay sayfasında QR butonu tıkla → modal'da QR görünmeli
- [ ] **TEST:** İndir butonu çalışmalı, indirilen PNG geçerli QR olmalı
- [ ] **TEST:** Toplu etiket PDF'i açılabilir ve okunabilir olmalı

### 23.4 — Mobil QR Tarama Deneyimi

**Görevler:**
- [ ] Scan URL'i (`/scan/:entityType/:entityId`) mobil tarayıcıda test et
- [ ] Responsive entity detail sayfaları: dar ekranda okunabilir olmalı (Phase 26 PWA ile entegre)
- [ ] Native kamera ile QR okutma: tarayıcının URL çubuğu detection'ı yeterli (ek kütüphane gereksiz)
- [ ] **TEST:** Telefonla QR kodu okut → doğru sayfaya yönlendirmeli
- [ ] **TEST:** Auth token yoksa login → login sonrası entity sayfasına dönmeli

---

## Phase 24: ISM/SOLAS Compliance Dashboard `[NEW — ENTERPRISE SALES]` 🔴

> **ÖNCELİK:** Enterprise müşteri kazanmanın anahtarı — ISM Code (International Safety Management) ve SOLAS (Safety of Life at Sea) uyumluluğunu takip eden dashboard. Port State Control denetimine hazırlık durumunu gösterir. Compliance gap'leri otomatik tespit eder.

### 24.1 — Compliance Framework Modelleri

**Hedef:** ISM Code ve SOLAS bölümlerini checkliste dönüştüren model yapısı.

```prisma
model ComplianceFramework {
  id          String @id @default(uuid())
  code        String // "ISM", "SOLAS", "MARPOL", "MLC"
  version     String // "2018 Rev", "Chapter II-1"
  description String
  isActive    Boolean @default(true)

  sections ComplianceSection[]

  companyId String
  company   Company @relation(fields: [companyId], references: [id])

  @@unique([companyId, code, version])
  @@map("compliance_frameworks")
}

model ComplianceSection {
  id          String @id @default(uuid())
  sectionNo   String // "1.2.3", "II-1/Reg.3-1"
  title       String // "Safety and Environmental Protection Policy"
  description String?
  parentId    String?
  parent      ComplianceSection? @relation("SectionHierarchy", fields: [parentId], references: [id])
  children    ComplianceSection[] @relation("SectionHierarchy")

  frameworkId String
  framework   ComplianceFramework @relation(fields: [frameworkId], references: [id], onDelete: Cascade)

  checks ComplianceCheck[]

  @@map("compliance_sections")
}

model ComplianceCheck {
  id             String   @id @default(uuid())
  requirement    String   // "Company must establish a safety management system"
  evidence       String?  // "SMS Manual uploaded", "Drill records for last 12 months"
  status         String   @default("not_assessed") // not_assessed, compliant, non_compliant, partially_compliant, not_applicable
  assessedDate   DateTime?
  assessedBy     String?
  nextReviewDate DateTime?
  documentUrl    String?  // Kanıt doküman URL'i
  notes          String?
  priority       String   @default("medium") // critical, high, medium, low

  sectionId String
  section   ComplianceSection @relation(fields: [sectionId], references: [id], onDelete: Cascade)

  facilityId String
  facility   Facility @relation(fields: [facilityId], references: [id], onDelete: Cascade)

  companyId String
  company   Company @relation(fields: [companyId], references: [id])

  @@index([companyId])
  @@index([facilityId])
  @@index([status])
  @@map("compliance_checks")
}
```

**Görevler:**
- [ ] Yukarıdaki modelleri `schema.prisma`'ya ekle
- [ ] Company modeline `complianceFrameworks ComplianceFramework[]`, `complianceChecks ComplianceCheck[]` relation ekle
- [ ] Facility modeline `complianceChecks ComplianceCheck[]` relation ekle
- [ ] Migration oluştur: `npx prisma migrate dev --name add-compliance-models`
- [ ] **TEST:** Migration çalışmalı, Prisma Studio'da tablolar görünmeli

### 24.2 — ISM Code Seed Data

**Hedef:** ISM Code'un 16 bölümünü ve ana gereksinimlerini seed olarak yükle.

**Görevler:**
- [ ] `backend/prisma/seeds/ismCode.ts` oluştur
  ```typescript
  // ISM Code sections (IMO Res. A.741(18)):
  // 1. General
  // 2. Safety and Environmental Protection Policy
  // 3. Company Responsibilities and Authority
  // 4. Designated Person(s)
  // 5. Master's Responsibility and Authority
  // 6. Resources and Personnel
  // 7. Shipboard Operations
  // 8. Emergency Preparedness
  // 9. Reports and Analysis of Non-Conformities, Accidents, Hazardous Occurrences
  // 10. Maintenance of the Ship and Equipment
  // 11. Documentation
  // 12. Company Verification, Review and Evaluation
  // 13-16. Additional requirements
  ```
- [ ] Her bölümün altına 3-5 spesifik gereksinim ekle (ComplianceCheck olarak)
- [ ] Seed komutu: `npx prisma db seed` ile ISM framework'ü yükle
- [ ] **TEST:** Seed sonrası ISM framework + sections + checks tabloları dolu olmalı

### 24.3 — Backend: Compliance API

**Endpoints:**
```
GET    /api/compliance/frameworks                — List frameworks
POST   /api/compliance/frameworks                — Create framework
GET    /api/compliance/frameworks/:id            — Framework detail with sections
GET    /api/compliance/checks?facilityId=X       — Checks for a facility (filterable by status, section)
PUT    /api/compliance/checks/:id                — Update check (status, evidence, notes)
POST   /api/compliance/checks/bulk-assess        — Bulk status update
GET    /api/compliance/score/:facilityId         — Compliance score (% compliant)
GET    /api/compliance/gaps/:facilityId          — Non-compliant / not-assessed items only
GET    /api/compliance/report/:facilityId        — Compliance report data (for PDF generation)
GET    /api/compliance/psc-readiness/:facilityId — Port State Control readiness score
```

**Görevler:**
- [ ] `backend/src/routes/compliance.ts` oluştur
- [ ] Compliance score hesaplama:
  ```typescript
  // score = (compliantCount / (totalCount - notApplicableCount)) * 100
  // Ayrıca section bazlı breakdown: her section'ın kendi score'u
  ```
- [ ] PSC readiness score: certificates (valid?), surveys (up to date?), compliance checks (compliant?), maintenance (overdue?)
  ```typescript
  // pscScore = weightedAverage([
  //   { weight: 0.30, score: certificateScore },
  //   { weight: 0.25, score: surveyScore },
  //   { weight: 0.25, score: complianceScore },
  //   { weight: 0.20, score: maintenanceScore }
  // ])
  ```
- [ ] Gap analysis: Non-compliant + not_assessed items, sorted by priority
- [ ] `backend/src/routes/index.ts`'e register et
- [ ] **TEST:** Facility'nin tüm checks'lerini "compliant" yap → score 100% olmalı
- [ ] **TEST:** 5/10 check "non_compliant" → score ~50% olmalı
- [ ] **TEST:** PSC readiness: expired certificate varken score < 50 olmalı

### 24.4 — Frontend: Compliance Dashboard

**Görevler:**
- [ ] `frontend/src/pages/Compliance.tsx` oluştur
  - Framework seçici: ISM / SOLAS / MARPOL tab'ları
  - Compliance score: büyük circular gauge (%0-100)
  - Section breakdown: accordion listesi, her section'da progress bar
  - Check detayları: expandable rows, status dropdown, evidence upload, notes
  - Gap report: "Show gaps only" toggle → non-compliant/not-assessed filtreleme
- [ ] `frontend/src/components/ComplianceGauge.tsx` — Büyük circular progress (yeşil >80%, sarı 50-80%, kırmızı <50%)
- [ ] `frontend/src/components/ComplianceSectionCard.tsx` — Section card with progress + expandable checks
- [ ] `frontend/src/components/PSCReadinessCard.tsx` — Port State Control hazırlık skoru + breakdown
- [ ] `frontend/src/components/ComplianceCheckRow.tsx` — Inline edit: status, evidence upload, assessor, date
- [ ] Sidebar'a "Compliance" linki ekle
- [ ] `App.tsx`'e `/compliance` route ekle
- [ ] `api.ts`'e compliance endpoint fonksiyonları ekle
- [ ] **TEST:** ISM framework sections accordion açılmalı, checks listelenspell
- [ ] **TEST:** Check status değiştir → score güncellenspell, gauge animasyonu olmalı
- [ ] **TEST:** "Show gaps only" toggle → sadece non-compliant items görünmeli

### 24.5 — Dashboard Entegrasyonu & Compliance Report

**Görevler:**
- [ ] Dashboard'a "PSC Readiness" StatCard ekle: skor + trend (Phase 15 entegrasyonu)
- [ ] FacilityDetail'e compliance score badge ekle
- [ ] Fleet Dashboard'a (Phase 22) facility card'larına compliance score ekle
- [ ] Compliance PDF raporu: Phase 12 report engine ile entegre → "Compliance Status Report" butonu
- [ ] **TEST:** Dashboard'da PSC readiness score doğru hesaplanmalı
- [ ] **TEST:** Fleet dashboard'da her facility'nin compliance score'u görünmeli

---

## Phase 25: Self-Serve Onboarding & Trial `[NEW — CONVERSION RATE]` ✅

> **ÖNCELİK:** Satış sürtünmesini ortadan kaldırır — müşteri adayı "demo iste → 3 gün bekle → toplantı yap" yerine direkt kayıt olup kullanmaya başlar. PLG (Product-Led Growth) stratejisinin temeli. Trial → Paid conversion rate %15-25 hedefi.

### 25.1 — Public Registration Endpoint

**Hedef:** Anonim kullanıcı kayıt olup kendi company/tenant'ını oluşturabilecek.

**Görevler:**
- [ ] `backend/src/routes/registration.ts` oluştur
  ```
  POST /api/register — Public endpoint (no auth required)
  Body: {
    companyName: string,
    subdomain: string,        // auto-suggested from companyName
    fullName: string,
    email: string,
    password: string,
    companySize: 'small'|'medium'|'large',   // Optional, for analytics
    industry: 'maritime'|'offshore'|'port'|'yacht'   // Optional
  }
  ```
- [ ] Registration flow:
  1. Subdomain availability check (`GET /api/register/check-subdomain/:subdomain`)
  2. Create Company (status: 'trial', plan: 'pro', trialEndsAt: now + 14 days)
  3. Create User (role: SYSTEM_ADMIN)
  4. Create default FacilityType'lar (Gemi, Yat, Platform, Liman Tesisi)
  5. Create default Rank'lar (Kaptan, Başmühendis, 2. Mühendis, vb.)
  6. Create default MaintenanceType'lar (Routine, Overhaul, Inspection, Survey-Prep)
  7. Auto-login: JWT token'ları döndür
- [ ] Rate limiting: IP başına 3 kayıt/saat (brute-force koruması)
- [ ] Email verification (Phase 11 hazırsa): Kayıt sonrası email doğrulama linki gönder
- [ ] `backend/src/routes/index.ts`'e register et — AUTH MIDDLEWARE DIŞINDA
- [ ] **TEST:** Registration endpoint → company + user + default data oluşturulmalı
- [ ] **TEST:** Aynı subdomain ile ikinci kayıt → 409 Conflict
- [ ] **TEST:** Rate limiting: 4. kayıt denemesi → 429 Too Many Requests
- [ ] **TEST:** Auto-login token'ları geçerli olmalı

### 25.2 — Frontend: Kayıt Sayfası

**Görevler:**
- [ ] `frontend/src/pages/Register.tsx` oluştur
  - Modern, temiz form: companyName, subdomain (auto-slug), fullName, email, password, confirmPassword
  - Subdomain preview: "yourcompany.gemibakım.com" — real-time availability check (debounced)
  - Password strength meter
  - "14 Gün Ücretsiz Deneyin" CTA butonu
  - Alt link: "Zaten hesabınız var mı? Giriş yapın"
- [ ] Login sayfasına "Hesap oluştur" linki ekle
- [ ] Kayıt sonrası otomatik redirect → Onboarding wizard (25.3)
- [ ] `App.tsx`'e `/register` route ekle (public route)
- [ ] **TEST:** Kayıt formu doldur → başarılı kayıt → onboarding wizard'a yönlendirme
- [ ] **TEST:** Subdomain "taken" durumunda kırmızı uyarı göstermeli
- [ ] **TEST:** Password mismatch → form submit edilememeli

### 25.3 — Onboarding Wizard

**Hedef:** İlk kullanımda adım adım rehber — first time experience.

**Görevler:**
- [ ] `frontend/src/pages/Onboarding.tsx` oluştur — Multi-step wizard
  - **Step 1 — Hoş geldiniz:** Logo upload (opsiyonel), company bilgi güncelleme
  - **Step 2 — İlk tesisinizi ekleyin:** Facility oluşturma formu (name, type, description)
  - **Step 3 — Sistem ve parça ekleyin:** 2-3 örnek sistem ve parça oluşturma (skip butonu ile)
  - **Step 4 — Ekibinizi davet edin:** Email ile kullanıcı davet formu (skip butonu ile)
  - **Step 5 — Hazırsınız!** Dashboard'a yönlendirme + "Demo verilerle doldur" butonu
- [ ] Progress bar: her adımda %20 ilerliyor
- [ ] "Atla" butonu: her adımda opsiyonel (skip)
- [ ] onboardingCompleted flag: User modeline `onboardingCompleted Boolean @default(false)` ekle
- [ ] Login sonrası check: `!user.onboardingCompleted` ise `/onboarding`'e redirect et
- [ ] **TEST:** Yeni kayıt → onboarding wizard başlamalı
- [ ] **TEST:** Her step atlanabilir olmalı
- [ ] **TEST:** Son step → Dashboard'a gitmeli + onboardingCompleted=true

### 25.4 — Demo Data Seeding

**Hedef:** Trial kullanıcılara sistemin dolu halini göster — boş bir dashboard satış yapmaz.

**Görevler:**
- [ ] `backend/src/services/demoSeedService.ts` oluştur
  ```typescript
  // seedDemoData(companyId: string): void
  // Creates:
  // - 2 sample facilities ("MV Pacific Star", "MV Atlantic Runner")
  // - Each with 5-6 systems (Main Engine, Generator, Boiler, Steering, Navigation)
  // - Each system with 3-4 parts
  // - 10 maintenance records (mix of completed, pending, overdue)
  // - 3 work orders (assigned, in-progress, completed)
  // - 5 inventory items with realistic quantities
  // - 2 certificates (1 active, 1 expiring soon)
  // - 3 surveys (1 completed, 1 upcoming, 1 overdue)
  ```
- [ ] Demo data flagged: `metadata: { isDemo: true }` — trial sona erince temizlenebilir
- [ ] Onboarding wizard Step 5'ten trigger: "Demo Verileri Yükle" butonu → POST /api/demo/seed
- [ ] `backend/src/routes/demo.ts` — POST /api/demo/seed + DELETE /api/demo/clear
- [ ] **TEST:** Demo seed → facility, system, part, maintenance, certificate, survey verileri oluşturulmalı
- [ ] **TEST:** Demo clear → metadata.isDemo=true olan tüm veriler temizlenmeli
- [ ] **TEST:** Dashboard demo verilerle dolu görünmeli

### 25.5 — Trial Management & Uyarılar

**Görevler:**
- [ ] Trial countdown banner: "Deneme süreniz X gün sonra bitiyor" — header'da sarı banner
- [ ] Trial expiry job (pg-boss): Günlük kontrol — trialEndsAt < now + 3 gün → uyarı notification
- [ ] Trial expired: trialEndsAt < now → company status='suspended', login'de "Deneme süreniz doldu, plan seçin" mesajı
- [ ] Plan upgrade sayfası: `frontend/src/pages/Pricing.tsx` — basic/pro/enterprise comparison table + upgrade butonu (Stripe entegrasyonu ileride)
- [ ] `backend/src/middleware/auth.ts`'e trial check ekle: suspended company → 403 hata (read-only mod opsiyonel)
- [ ] **TEST:** trialEndsAt geçmiş company → login başarısız + uyarı mesajı
- [ ] **TEST:** Trial countdown banner doğru gün sayısını göstermeli
- [ ] **TEST:** Upgrade sayfası planları karşılaştırmalı

---

## Phase 26: Mobile PWA `[NEW — FIELD USAGE]` 🟡

> **ÖNCELİK:** Sahadaki teknisyen/mühendis telefonundan bakım kaydı girer, fotoğraf çeker, QR okutarak parça bilgisine ulaşır. Tam native app değil ama offline shell ile hızlı erişim sağlar. App store publish'e gerek yok.

### 26.1 — PWA Foundation

**Görevler:**
- [ ] `frontend/public/manifest.json` oluştur
  ```json
  {
    "name": "Gemi Bakım - Maritime Maintenance",
    "short_name": "GemiBakım",
    "description": "Ship & facility maintenance management system",
    "start_url": "/",
    "display": "standalone",
    "orientation": "portrait-primary",
    "background_color": "#1e293b",
    "theme_color": "#3b82f6",
    "icons": [
      { "src": "/icons/icon-72x72.png", "sizes": "72x72", "type": "image/png" },
      { "src": "/icons/icon-96x96.png", "sizes": "96x96", "type": "image/png" },
      { "src": "/icons/icon-128x128.png", "sizes": "128x128", "type": "image/png" },
      { "src": "/icons/icon-144x144.png", "sizes": "144x144", "type": "image/png" },
      { "src": "/icons/icon-192x192.png", "sizes": "192x192", "type": "image/png" },
      { "src": "/icons/icon-512x512.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable" }
    ]
  }
  ```
- [ ] `frontend/public/sw.js` — Service Worker (veya Vite PWA plugin kullan: `vite-plugin-pwa`)
  ```typescript
  // Cache strategy:
  // - App shell (HTML, CSS, JS): Cache-First → offline'da bile açılır
  // - API calls: Network-First → offline'da cache'den döner
  // - Images: Cache-First with expiration (7 days)
  ```
- [ ] `npm install vite-plugin-pwa` frontend'e ekle
- [ ] `vite.config.ts`'e VitePWA plugin ekle
- [ ] `index.html`'e manifest link + theme-color meta tag ekle
- [ ] **TEST:** Lighthouse PWA audit > 90 skor olmalı
- [ ] **TEST:** "Add to Home Screen" prompt çalışmalı (Android Chrome, iOS Safari)
- [ ] **TEST:** Offline'da app shell yüklenmeli (boş data ama kırık sayfa olmamalı)

### 26.2 — Responsive Layout Optimizasyonu

**Görevler:**
- [ ] Tüm sayfalarda mobil breakpoint kontrolü: `sm:`, `md:` Tailwind responsive class'ları
- [ ] Sidebar: Mobilde hamburger menü + overlay
- [ ] DataTable: Mobilde horizontal scroll veya card-based layout (stack view)
- [ ] Form'lar: Mobilde full-width input'lar, modal yerine full-screen page
- [ ] Dashboard StatCard'ları: Mobilde 2-column grid (4-column → 2-column)
- [ ] Calendar: Mobilde list view default (calendar → list toggle)
- [ ] Touch-friendly: Buton boyutları min 44x44px, yeterli padding
- [ ] **TEST:** iPhone SE (375px) ve iPad (768px) boyutlarında tüm sayfalar kullanılabilir olmalı
- [ ] **TEST:** Sidebar hamburger açılıp kapanmalı, body scroll lock olmalı
- [ ] **TEST:** DataTable mobilde yatay scroll çalışmalı

### 26.3 — Kamera Entegrasyonu

**Görevler:**
- [ ] Bakım kaydı oluştururken fotoğraf çekme:
  ```html
  <input type="file" accept="image/*" capture="environment" />
  ```
- [ ] Multi-photo support: birden fazla fotoğraf eklenebilmeli
- [ ] Fotoğraf preview: thumbnail grid, tıkla büyüt
- [ ] EXIF data stripping: privacy/security için upload öncesi EXIF metadata temizle
- [ ] Image compression: büyük fotoğrafları client-side resize (max 1920px, quality 80%)
- [ ] **TEST:** Telefon kamerasıyla fotoğraf çek → maintenance record'a ekle → galeri'de görün
- [ ] **TEST:** 10MB fotoğraf → compress sonrası < 500KB olmalı

### 26.4 — Offline Support (Temel)

**Görevler:**
- [ ] Offline detection: `navigator.onLine` + offline banner gösterimi
- [ ] Offline read: Son görüntülenen facility/system/part detayları IndexedDB cache'de
- [ ] Online-only actions: Form submit, file upload → offline'da "Bağlantı gerekli" mesajı
- [ ] Background sync (gelecek): Offline'da girilen veriler online olunca sync (V2)
- [ ] **TEST:** WiFi kapat → uygulama açılmalı + "Çevrimdışı" banner görünmeli
- [ ] **TEST:** Daha önce görüntülenen facility detayı offline'da yüklenmeli

---

## Phase 27: White-Label Branding `[NEW — CHANNEL SALES]` 🟢

> **ÖNCELİK:** Kanal satış enabler — deniz acentaları, ship management firmaları, classification society'ler kendi markalarıyla satabilir. Her tenant kendi logo, renk, domainini kullanır. Teknik olarak mevcut Company.logoUrl ve customDomain alanları temel oluşturuyor, genişletilmesi lazım.

### 27.1 — Branding Configuration Model

**Görevler:**
- [ ] Company modeline branding alanları ekle:
  ```prisma
  // Mevcut:
  // logoUrl      String?
  // customDomain String?
  
  // Yeni eklenecek:
  primaryColor    String?  @default("#3b82f6")  // Ana renk (hex)
  secondaryColor  String?  @default("#1e293b")  // İkincil renk
  accentColor     String?  @default("#10b981")  // Vurgu rengi
  loginBgImage    String?  // Login sayfası arka plan görseli URL
  faviconUrl      String?  // Favicon URL
  emailLogoUrl    String?  // Email template'lerinde kullanılacak logo
  appTitle        String?  @default("Gemi Bakım") // Uygulama başlığı
  supportEmail    String?  // Destek email adresi
  supportUrl      String?  // Destek sayfası URL
  ```
- [ ] Migration oluştur: `npx prisma migrate dev --name add-branding-fields`
- [ ] **TEST:** Migration çalışmalı, default değerler doğru uygulanmalı

### 27.2 — Backend: Branding API

**Endpoints:**
```
GET  /api/branding                 — Public (no auth) — subdomain'den company branding datası döndür
PUT  /api/branding                 — SYSTEM_ADMIN only — branding güncelle
POST /api/branding/logo            — Logo upload (S3)
POST /api/branding/favicon         — Favicon upload (S3)
POST /api/branding/login-bg        — Login background upload (S3)
```

**Görevler:**
- [ ] `backend/src/routes/branding.ts` oluştur
- [ ] GET /api/branding: Auth gerektirmez (login sayfasında çağrılacak) — subdomain'den company tespit + branding fields döndür
- [ ] PUT /api/branding: SYSTEM_ADMIN only, Zod validation (hex color format, URL format)
- [ ] Dosya upload'ları: S3'e `branding/{companyId}/logo.png`, `branding/{companyId}/favicon.ico` gibi kaydet
- [ ] Cache: Branding verisi sık değişmez, 1 saat cache-control header ekle
- [ ] `backend/src/routes/index.ts`'e register et
- [ ] **TEST:** GET /branding → default renkleri döndürmeli
- [ ] **TEST:** PUT /branding ile primaryColor değiştir → GET sonrası yeni renk dönmeli
- [ ] **TEST:** Logo upload → S3'te dosya oluşmalı, logoUrl güncellenmeli

### 27.3 — Frontend: Dynamic Theming

**Görevler:**
- [ ] `frontend/src/hooks/useBranding.ts` — Login öncesi branding verisi fetch et
  ```typescript
  // 1. Subdomain'den company tespit
  // 2. GET /api/branding çağır
  // 3. CSS custom properties set et:
  //    document.documentElement.style.setProperty('--primary', primaryColor)
  //    document.documentElement.style.setProperty('--secondary', secondaryColor)
  // 4. Favicon dinamik güncelle
  // 5. document.title güncelle
  ```
- [ ] `tailwind.config.js` güncelle: CSS custom property reference
  ```javascript
  // colors: { primary: 'var(--primary)', secondary: 'var(--secondary)', accent: 'var(--accent)' }
  ```
- [ ] Login.tsx: Branding logo + arka plan görseli + renk teması uygula
- [ ] Layout.tsx: Sidebar rengi branding'den al, logo branding'den al
- [ ] Email template'leri (Phase 11): emailLogoUrl + primaryColor kullan
- [ ] **TEST:** Company A (mavi) ve Company B (kırmızı) farklı renklerde login sayfası göstermeli
- [ ] **TEST:** Logo değişikliği sonrası sidebar ve login'de yeni logo görünmeli
- [ ] **TEST:** Default branding (hiç set edilmemişse) mevcut tasarım korunmalı

### 27.4 — Frontend: Branding Settings Sayfası

**Görevler:**
- [ ] Settings sayfasına "Branding" tab'ı ekle (SYSTEM_ADMIN only)
  - Logo upload (drag'n'drop + preview)
  - Favicon upload + preview
  - Login arka plan görseli upload + preview
  - Renk seçiciler: primary, secondary, accent (color picker input)
  - App title text input
  - Canlı önizleme: mini preview box'ta değişiklikleri göster
  - "Kaydet" + "Varsayılana Dön" butonları
- [ ] **TEST:** Renk değiştir → canlı önizlemede anında görünmeli
- [ ] **TEST:** Kaydet → sayfa yenile → yeni renkler uygulanmış olmalı
- [ ] **TEST:** "Varsayılana Dön" → default renkler geri gelmeli

---

## Phase 28: Public API & Webhooks `[NEW — ENTERPRISE LOCK-IN]` 🟢

> **ÖNCELİK:** Enterprise müşteriler kendi ERP/CMMS/procurement sistemleriyle entegrasyon ister. Public API + Webhooks = müşterinin sisteminize bağımlılığı (sticky integration). Zaten planService'de `apiAccess: true` feature flag var, onu aktifleştiriyoruz.

### 28.1 — API Key Management

**Hedef:** Enterprise müşteriler API key oluşturup, yönetebilecek.

```prisma
model ApiKey {
  id          String   @id @default(uuid())
  name        String   // "ERP Integration", "BI Dashboard", "Mobile App"
  keyHash     String   @unique  // bcrypt hash of actual key (key sadece oluşturma anında gösterilir)
  prefix      String   // İlk 8 karakter (key identification: "gemi_abc1...")
  permissions Json     // ["read:maintenance", "write:work-orders", "read:inventory"]
  lastUsedAt  DateTime?
  expiresAt   DateTime?
  isActive    Boolean  @default(true)
  rateLimit   Int      @default(1000)  // requests per hour

  companyId String
  company   Company @relation(fields: [companyId], references: [id])

  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  @@index([companyId])
  @@index([prefix])
  @@map("api_keys")
}
```

**Görevler:**
- [ ] ApiKey modelini `schema.prisma`'ya ekle
- [ ] Company modeline `apiKeys ApiKey[]` relation ekle
- [ ] Migration oluştur: `npx prisma migrate dev --name add-api-key-model`
- [ ] API key generation: `crypto.randomBytes(32).toString('hex')` → `gemi_` prefix + base64
- [ ] Key hashing: Sadece hash sakla, plain key sadece oluşturma anında döndür
- [ ] **TEST:** Migration çalışmalı

### 28.2 — API Key Authentication Middleware

**Görevler:**
- [ ] `backend/src/middleware/apiKeyAuth.ts` oluştur
  ```typescript
  // 1. Authorization: Bearer gemi_xxxx header'ından key çıkar
  // 2. Prefix ile ApiKey tablosundan ada, isActive + expiresAt kontrol
  // 3. bcrypt.compare ile tam key doğrula
  // 4. rateLimit kontrolü (memory veya Redis rate limiter)
  // 5. lastUsedAt güncelle
  // 6. req.companyId ve req.apiKeyPermissions set et
  // 7. Feature flag kontrolü: company.features.apiAccess === true olmalı
  ```
- [ ] Rate limiter: Sliding window, API key başına requests/hour
- [ ] Permission check middleware: `requirePermission('read:maintenance')`
- [ ] Combined auth: JWT VEYA API Key kabul et (mevcut auth middleware ile birleşik)
- [ ] **TEST:** Geçerli API key → 200, geçersiz → 401
- [ ] **TEST:** Expired API key → 401
- [ ] **TEST:** Rate limit aşımı → 429
- [ ] **TEST:** apiAccess feature flag kapalı → 403

### 28.3 — API Key Management Endpoints

**Endpoints:**
```
GET    /api/api-keys               — List active keys (hash'i döndürme, prefix + name + lastUsed)
POST   /api/api-keys               — Create key (plain key SADECE bu response'da döner)
DELETE /api/api-keys/:id            — Revoke key
PUT    /api/api-keys/:id            — Update name/permissions/rateLimit
GET    /api/api-keys/:id/usage      — Usage stats (last 30 days, requests count per day)
```

**Görevler:**
- [ ] `backend/src/routes/apiKeys.ts` oluştur
- [ ] Create endpoint: key üret → hash'le → kaydet → response'da plain key döndür + "BU KEY BİR DAHA GÖSTERİLMEZ" uyarısı
- [ ] List endpoint: Hash'i ASLA döndürme, sadece prefix + name + createdAt + lastUsedAt + isActive
- [ ] Permissions framework:
  ```typescript
  // Available permissions:
  // read:facilities, write:facilities
  // read:systems, write:systems
  // read:parts, write:parts
  // read:maintenance, write:maintenance
  // read:work-orders, write:work-orders
  // read:inventory, write:inventory
  // read:certificates, write:certificates
  // read:surveys, write:surveys
  // read:compliance
  // read:fleet
  ```
- [ ] `backend/src/routes/index.ts`'e register et
- [ ] **TEST:** Key oluştur → plain key döner → aynı key ile API çağrısı yap → başarılı
- [ ] **TEST:** Key listele → plain key dönmemeli, sadece prefix
- [ ] **TEST:** Key revoke et → artık çalışmamalı

### 28.4 — Webhook Subscriptions

**Hedef:** Müşteriler event'lere subscribe olup kendi endpoint'lerine bildirim alabilecek.

```prisma
model WebhookSubscription {
  id        String   @id @default(uuid())
  url       String   // https://customer-erp.com/webhook
  events    Json     // ["maintenance.created", "work-order.completed", "certificate.expiring"]
  secret    String   // HMAC signing secret
  isActive  Boolean  @default(true)
  failCount Int      @default(0)  // Consecutive failures (5'te auto-disable)
  lastError String?

  companyId String
  company   Company @relation(fields: [companyId], references: [id])

  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  @@index([companyId])
  @@map("webhook_subscriptions")
}
```

**Available Events:**
```
maintenance.created, maintenance.updated, maintenance.completed, maintenance.overdue
work-order.created, work-order.assigned, work-order.completed
inventory.low-stock, inventory.movement
certificate.created, certificate.expiring, certificate.expired, certificate.renewed
survey.scheduled, survey.due-soon, survey.completed, survey.overdue
```

**Görevler:**
- [ ] WebhookSubscription modelini `schema.prisma`'ya ekle
- [ ] Company modeline `webhookSubscriptions WebhookSubscription[]` relation ekle
- [ ] Migration oluştur
- [ ] `backend/src/services/webhookService.ts` oluştur
  ```typescript
  // dispatchWebhook(companyId: string, event: string, payload: object): void
  // 1. companyId'nin aktif subscriptions'larını bul
  // 2. event matching: subscription.events includes event
  // 3. HMAC-SHA256 signature: X-Webhook-Signature header
  // 4. POST to subscription.url with JSON payload
  // 5. Retry logic: 3 attempts with exponential backoff (1s, 5s, 30s)
  // 6. Failure tracking: failCount++, 5 consecutive failure → auto-disable + notification
  ```
- [ ] pg-boss job: `dispatch-webhook` — async webhook delivery (non-blocking)
- [ ] Webhook trigger points: maintenance routes, work order routes, certificate routes, survey routes, inventory routes
- [ ] **TEST:** Webhook subscription oluştur → maintenance oluştur → webhook URL'ine POST geldiğini doğrula
- [ ] **TEST:** HMAC signature doğrulama (alıcı tarafta)
- [ ] **TEST:** 5 ardışık hata → subscription auto-disable

### 28.5 — Webhook Management Endpoints

**Endpoints:**
```
GET    /api/webhooks                — List subscriptions
POST   /api/webhooks               — Create subscription (auto-verify URL with test POST)
PUT    /api/webhooks/:id            — Update URL/events
DELETE /api/webhooks/:id            — Delete subscription
POST   /api/webhooks/:id/test       — Send test event
GET    /api/webhooks/:id/deliveries — Recent delivery attempts (last 50)
```

**Görevler:**
- [ ] `backend/src/routes/webhooks.ts` oluştur
- [ ] Create: URL verify → test POST gönder, 200 beklenir
- [ ] Delivery log: Son 50 delivery attempt (success/fail, response code, duration)
- [ ] `backend/src/routes/index.ts`'e register et
- [ ] **TEST:** Webhook URL verify başarısızsa → 400 "URL unreachable"
- [ ] **TEST:** Test event gönder → delivery log'da success kaydı olmalı

### 28.6 — Frontend: API & Webhooks Management

**Görevler:**
- [ ] Settings sayfasına "API & Integrations" tab'ı ekle (SYSTEM_ADMIN + enterprise plan only)
- [ ] API Keys bölümü:
  - Key listesi: name, prefix, lastUsedAt, permissions tags, actions (revoke)
  - "Create API Key" butonu → modal: name, permissions checkboxes → oluştur → KEY GÖSTER (copyable, "Bu key tekrar gösterilmez" uyarısı)
  - Key usage chart: Günlük request sayısı (son 30 gün)
- [ ] Webhooks bölümü:
  - Subscription listesi: URL, events, status (active/disabled), failCount
  - "Add Webhook" butonu → modal: URL, events (multi-select checkboxes), → oluştur
  - "Test" butonu → test event gönder
  - Delivery log: her subscription için son deliveries (expandable rows)
- [ ] Plan check: Enterprise plan dışındaki planlar için "Upgrade to Enterprise for API access" banner
- [ ] **TEST:** API key oluştur → bir kere göster → modal kapatınca bir daha erişilemez
- [ ] **TEST:** Webhook ekle → test event → delivery log'da kayıt görünmeli
- [ ] **TEST:** Basic/Pro plan ile API tab'ında upgrade banner göstermeli

### 28.7 — API Documentation (Swagger/OpenAPI)

**Görevler:**
- [ ] `npm install swagger-ui-express swagger-jsdoc` backend'e ekle
- [ ] `backend/src/config/swagger.ts` — OpenAPI 3.0 spec konfigürasyonu
  ```typescript
  // openapi: "3.0.0"
  // info: { title: "Gemi Bakım API", version: "1.0.0" }
  // servers: [{ url: "https://{subdomain}.gemibakım.com/api" }]
  // securitySchemes: { apiKey: { type: "http", scheme: "bearer" }, jwt: { type: "http", scheme: "bearer" } }
  ```
- [ ] Route'lara JSDoc annotation ekle (en azından main CRUD routes)
- [ ] `/api/docs` endpoint'i: Swagger UI serve et
- [ ] API reference sayfası: Public `/docs` path'inde erişilebilir
- [ ] **TEST:** `/api/docs` açıldığında Swagger UI görünmeli
- [ ] **TEST:** API key ile Swagger UI'dan endpoint çağrılabilmeli (Try it out)

---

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
| 11 | Phase 13 (Audit trail) | Supersedes Phase 9; Prisma middleware captures all CUD ops automatically |
| 12 | Phase 10 (Misc) | Quality-of-life improvements |
| 13 | Phase 11 (Email notifications) | 🔴 Critical for maritime safety — overdue alerts must reach engineers offline |
| 14 | Phase 12.1 (Reports & export) | 🔴 Classification society compliance requires document output |
| 15 | Phase 14 (Real-time SSE) | 🟡 UX improvement — reduces notification latency from 30s poll to instant |
| 16 | Phase 15 (Dashboard trends) | 🟡 Analytics layer enables data-driven maintenance planning |
| 17 | Phase 16 (Bulk operations) | 🟡 Operational efficiency — chief engineers review 30+ records at once |
| 18 | Phase 17 (Frontend tests) | 🟡 Prevents regressions as feature surface area grows |
| 19 | Phase 18 (Cost tracking) | 🟢 Financial visibility — shore office budget & compliance reporting |
| 20 | Phase 12.2 (Scheduled reports) | 🟡 Depends on Phase 11 (email) + Phase 12.1 (export engine) |
| 21 | Phase 19 (Stock reorder) | 🟢 Procurement automation — reduces manual tracking overhead |
| 22 | Phase 20 (Redis cache) | 🟢 Scaling prep — only needed when multi-instance deployment begins |
| 23 | Phase 21 (Certificate & Survey) | 🔴 DEAL BREAKER — no maritime company buys without certificate/survey tracking |
| 24 | Phase 25 (Self-Serve Onboarding) | 🔴 PLG — removes sales friction, enables trial → paid conversion |
| 25 | Phase 22 (Fleet Overview) | 🔴 Sales demo "wow" moment — shore office sees entire fleet at a glance |
| 26 | Phase 24 (ISM/SOLAS Compliance) | 🔴 Enterprise sales key — regulatory compliance is mandatory |
| 27 | Phase 23 (QR Code Integration) | 🟡 Clear competitor differentiator — AMOS/Bass don't have this |
| 28 | Phase 26 (Mobile PWA) | 🟡 Field usage — engineers use phones on board, no app store needed |
| 29 | Phase 27 (White-Label Branding) | 🟢 Channel sales enabler — agencies/managers resell under own brand |
| 30 | Phase 28 (Public API & Webhooks) | 🟢 Enterprise lock-in — ERP/CMMS integration makes switching costly |

---

## Files to Create (New)

```
# Phase 1–10 (Original)
backend/src/routes/personnel.ts                    — Personnel CRUD API
backend/src/utils/password.ts                      — Password generation utility
backend/.env.example                               — Environment variable template
frontend/src/pages/Personnel.tsx                   — Personnel management page
frontend/src/pages/MyAccount.tsx                   — My Account page
frontend/src/components/MaintenanceCalendar.tsx     — Calendar component

# Phase 11 — Email Notification System
backend/src/services/emailService.ts               — Email facade (shouldSendEmail, sendNotificationEmail, sendBulkDigest)
backend/src/services/email/smtpTransport.ts        — Nodemailer SMTP adapter
backend/src/services/email/resendTransport.ts      — Resend API adapter (optional)
backend/src/services/email/noopTransport.ts        — Dev/test adapter (console.log only)
backend/src/services/email/templateRenderer.ts     — Handlebars template compilation & render
backend/src/templates/maintenance-due.hbs          — Upcoming maintenance email template
backend/src/templates/overdue-alert.hbs            — Overdue maintenance email template
backend/src/templates/work-order-assigned.hbs      — Work order assignment email template
backend/src/templates/work-order-completed.hbs     — Work order completion email template
backend/src/templates/low-stock-alert.hbs          — Inventory shortage email template
backend/src/templates/digest-summary.hbs           — Daily digest summary email template

# Phase 12 — Reports & Data Export
backend/src/services/reportService.ts              — Report orchestrator (generateReport)
backend/src/services/reports/csvRenderer.ts        — CSV renderer with UTF-8 BOM
backend/src/services/reports/pdfRenderer.ts        — PDF renderer with branding
backend/src/routes/reports.ts                      — Report generation & scheduled report endpoints

# Phase 13 — Audit Trail via Prisma Middleware
backend/src/middleware/prismaAudit.ts              — Prisma Client Extension for auto ActivityLog
backend/src/utils/requestContext.ts                — AsyncLocalStorage for userId/companyId propagation
backend/src/utils/activityLogger.ts                — Manual logActivity() for non-CRUD actions (login, upload)
frontend/src/pages/ActivityLog.tsx                 — Filterable, paginated activity log viewer

# Phase 14 — Real-Time Notifications (SSE)
backend/src/services/sseManager.ts                 — SSE connection manager (per-user, per-company broadcast)
frontend/src/hooks/useSSE.ts                       — EventSource hook with reconnection & fallback

# Phase 15 — Dashboard Trends & Analytics
frontend/src/components/TrendChart.tsx             — Reusable Recharts trend visualization component

# Phase 16 — Bulk Operations
frontend/src/components/BulkStockModal.tsx          — Multi-item stock movement form

# Phase 17 — Frontend Test Coverage
frontend/vitest.config.ts                          — Vitest config for React component testing
frontend/src/__tests__/setup.ts                    — Test setup (jest-dom, MSW server)
frontend/src/__tests__/mocks/handlers.ts           — MSW API mock handlers
frontend/src/__tests__/mocks/server.ts             — MSW setupServer instance
frontend/src/__tests__/pages/Dashboard.test.tsx    — Dashboard smoke test
frontend/src/__tests__/pages/Login.test.tsx        — Login smoke test
frontend/src/__tests__/pages/Maintenance.test.tsx  — Maintenance smoke test
frontend/src/__tests__/pages/WorkOrders.test.tsx   — Work Orders smoke test
frontend/src/__tests__/pages/Inventory.test.tsx    — Inventory smoke test
frontend/src/__tests__/pages/FacilityDetail.test.tsx — Facility Detail smoke test
frontend/src/__tests__/pages/Settings.test.tsx     — Settings smoke test

# Phase 18 — Maintenance Cost Tracking
(No new files — uses existing routes with added endpoints)

# Phase 19 — Stock Reorder Automation
backend/src/services/purchaseService.ts            — Auto-PR generation & reorder logic
backend/src/routes/purchaseRequests.ts             — Purchase request CRUD + workflow endpoints
frontend/src/pages/PurchaseRequests.tsx            — Purchase request list & management page
frontend/src/components/PurchaseRequestForm.tsx    — PR create/edit form with dynamic item rows
frontend/src/components/ReceiveModal.tsx            — PR receipt entry modal

# Phase 20 — Redis Cache & Horizontal Scaling
backend/src/config/cacheProvider.ts                — CacheProvider interface definition
backend/src/config/redisCache.ts                   — Redis CacheProvider implementation (ioredis)
backend/src/config/cacheFactory.ts                 — Cache provider factory (env-based selection)

# Phase 21 — Certificate & Survey Calendar
backend/src/routes/certificates.ts                 — Certificate CRUD + renew + expiring endpoint
backend/src/routes/surveys.ts                      — Survey CRUD + postpone + upcoming endpoint
frontend/src/pages/Certificates.tsx                — Certificate list, filters, status badges
frontend/src/pages/Surveys.tsx                     — Survey list + calendar toggle view
frontend/src/components/CertificateForm.tsx         — Certificate create/edit modal form
frontend/src/components/CertificateRenewModal.tsx   — Quick renewal modal (new expiryDate + document)
frontend/src/components/CertificateExpiryWidget.tsx — Dashboard widget: expiring certificates
frontend/src/components/SurveyForm.tsx              — Survey create/edit form
frontend/src/components/SurveyCompletionModal.tsx   — Survey completion (findings, cost, document)
frontend/src/components/SurveyCalendarWidget.tsx    — Dashboard widget: upcoming surveys

# Phase 22 — Fleet Overview Dashboard
backend/src/routes/fleet.ts                        — Fleet aggregation API (overview, health scores, alerts)
frontend/src/pages/FleetDashboard.tsx              — Fleet overview with facility grid + health gauges
frontend/src/components/HealthScoreGauge.tsx        — Circular progress health score visualization
frontend/src/components/FleetAlertFeed.tsx          — Real-time fleet alert list
frontend/src/components/FleetComparisonChart.tsx    — Bar chart facility health comparison
frontend/src/components/FleetMap.tsx                — Leaflet/Mapbox world map (optional)

# Phase 23 — QR Code Integration
backend/src/services/qrCodeService.ts              — QR code generation service (PNG + SVG)
backend/src/routes/qrCodes.ts                      — QR code endpoints (single, batch, labels, scan redirect)
frontend/src/components/QRCodeButton.tsx            — QR code modal (view, download PNG/SVG, print)
frontend/src/components/QRPrintSheet.tsx            — Bulk QR label print interface

# Phase 24 — ISM/SOLAS Compliance Dashboard
backend/src/routes/compliance.ts                   — Compliance CRUD + score + gaps + PSC readiness
backend/prisma/seeds/ismCode.ts                    — ISM Code seed data (16 sections + requirements)
frontend/src/pages/Compliance.tsx                  — Compliance dashboard with framework tabs + gauges
frontend/src/components/ComplianceGauge.tsx         — Circular compliance score visualization
frontend/src/components/ComplianceSectionCard.tsx   — Section progress card with expandable checks
frontend/src/components/PSCReadinessCard.tsx        — Port State Control readiness score + breakdown
frontend/src/components/ComplianceCheckRow.tsx      — Inline check edit (status, evidence, assessor)

# Phase 25 — Self-Serve Onboarding & Trial
backend/src/routes/registration.ts                 — Public registration endpoint (no auth)
backend/src/routes/demo.ts                         — Demo data seed/clear endpoints
backend/src/services/demoSeedService.ts            — Demo data generator (facilities, maintenance, certs)
frontend/src/pages/Register.tsx                    — Public registration page
frontend/src/pages/Onboarding.tsx                  — Multi-step onboarding wizard
frontend/src/pages/Pricing.tsx                     — Plan comparison + upgrade page

# Phase 26 — Mobile PWA
frontend/public/manifest.json                      — PWA manifest (icons, theme, display)
frontend/public/sw.js                              — Service worker (or via vite-plugin-pwa)

# Phase 27 — White-Label Branding
backend/src/routes/branding.ts                     — Branding API (public GET, admin PUT, file uploads)
frontend/src/hooks/useBranding.ts                  — Dynamic branding hook (CSS vars, favicon, title)

# Phase 28 — Public API & Webhooks
backend/src/middleware/apiKeyAuth.ts                — API key authentication middleware
backend/src/routes/apiKeys.ts                      — API key management CRUD
backend/src/routes/webhooks.ts                     — Webhook subscription management
backend/src/services/webhookService.ts             — Webhook dispatch + HMAC signing + retry logic
backend/src/config/swagger.ts                      — OpenAPI 3.0 spec configuration
```

## Files to Modify (Existing)

```
# Phase 1–10 (Original)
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

# Phase 11 — Email Notification System
backend/prisma/schema.prisma            — Add emailProvider/emailConfig/emailFromAddress to Company; emailNotifications/emailDigestHour to User
backend/src/config/index.ts             — Add SMTP_HOST/PORT/USER/PASS fallback config
backend/src/services/jobQueue.ts        — Add send-email and email-daily-digest pg-boss jobs
frontend/src/pages/MyAccount.tsx        — Add email preference toggle and digest mode selector
frontend/src/pages/Settings.tsx         — Add "Email Settings" tab (SYSTEM_ADMIN only)
frontend/src/services/api.ts            — Add email config, test email, profile update endpoints

# Phase 12 — Reports & Data Export
backend/src/routes/index.ts             — Register reports route
backend/prisma/schema.prisma            — Add ScheduledReport model (Phase 12.2)
backend/src/services/jobQueue.ts        — Add scheduled-reports recurring job
frontend/src/pages/Maintenance.tsx      — Add "Export" button to toolbar
frontend/src/pages/Inventory.tsx        — Add "Export" button to toolbar
frontend/src/pages/WorkOrders.tsx       — Add "Export" button to toolbar
frontend/src/services/api.ts            — Add report generation endpoints

# Phase 13 — Audit Trail via Prisma Middleware
backend/src/config/tenantPrisma.ts      — Apply prismaAudit extension to tenant Prisma client
backend/src/middleware/auth.ts          — Wrap next() in requestContext.run() for AsyncLocalStorage
backend/src/routes/auth.ts             — Add manual logActivity('LOGIN') call
backend/src/routes/documents.ts        — Add manual logActivity('UPLOAD') call
backend/src/routes/dashboard.ts        — Update /activity endpoint to query ActivityLog
frontend/src/pages/Dashboard.tsx        — Update activity feed to use /api/activity-logs
frontend/src/services/api.ts            — Add activity-logs endpoint

# Phase 14 — Real-Time Notifications (SSE)
backend/src/routes/notifications.ts     — Add GET /notifications/stream SSE endpoint
backend/src/routes/index.ts             — Register SSE route
frontend/src/App.tsx                    — Mount useSSE() hook when authenticated
frontend/src/services/api.ts            — Add SSE stream URL constant

# Phase 15 — Dashboard Trends & Analytics
backend/src/routes/dashboard.ts        — Add /trends/maintenance, /trends/work-orders, /trends/inventory, /trends/completion-rate, /facilities/:id/health-score
frontend/src/pages/Dashboard.tsx        — Add sparkline charts to StatCards, Analytics section, period/facility selectors
frontend/src/pages/FacilityDetail.tsx   — Add health score badge and breakdown tooltip

# Phase 16 — Bulk Operations
backend/src/routes/maintenance.ts       — Add POST /maintenance/bulk-review endpoint
backend/src/routes/workOrders.ts        — Add POST /work-orders/bulk-assign endpoint
backend/src/routes/inventory.ts         — Add POST /inventory/bulk-movement endpoint
frontend/src/pages/Maintenance.tsx      — Add checkbox selection + floating action bar
frontend/src/pages/WorkOrders.tsx       — Add checkbox selection + bulk assign button
frontend/src/pages/Inventory.tsx        — Add "Bulk Movement" button
frontend/src/services/api.ts            — Add bulk operation endpoints

# Phase 17 — Frontend Test Coverage
frontend/package.json                   — Add test scripts and dev dependencies

# Phase 18 — Maintenance Cost Tracking
backend/prisma/schema.prisma            — Add unitPrice/currency to InventoryItem; laborHours/laborCost/materialCost/totalCost to MaintenanceRecord; RankCostConfig model
backend/src/routes/maintenance.ts       — Add cost calculation on approval; add cost fields to create form
backend/src/routes/inventory.ts         — Add unitPrice to create/update schema
frontend/src/pages/Maintenance.tsx      — Add laborHours input, cost display on detail view
frontend/src/pages/Inventory.tsx        — Add unitPrice field to create/edit form
frontend/src/pages/Settings.tsx         — Add "Cost Settings" tab
frontend/src/pages/Dashboard.tsx        — Add cost summary card (SYSTEM_ADMIN)

# Phase 19 — Stock Reorder Automation
backend/prisma/schema.prisma            — Add PurchaseRequest, PurchaseRequestItem models; reorderPoint/reorderQuantity to InventoryItem
backend/src/routes/index.ts             — Register purchaseRequests route
backend/src/services/jobQueue.ts        — Add check-reorder-levels recurring job
frontend/src/components/Layout.tsx      — Add "Purchase Requests" sidebar nav item
frontend/src/App.tsx                    — Add /purchase-requests route
frontend/src/services/api.ts            — Add purchase request CRUD endpoints

# Phase 20 — Redis Cache & Horizontal Scaling
backend/src/config/cache.ts             — Refactor to implement CacheProvider interface (MemoryCacheProvider)
backend/src/config/index.ts             — Add CACHE_PROVIDER, REDIS_URL, REDIS_PASSWORD config
backend/src/routes/index.ts             — Add cache stats to /health endpoint
docker-compose.yml                      — Add Redis service
docker-compose.prod.yml                 — Add Redis service with password auth

# Phase 21 — Certificate & Survey Calendar
backend/prisma/schema.prisma            — Add Certificate, Survey models + CertificateStatus/ClassSociety/SurveyType/SurveyStatus enums
backend/src/routes/index.ts             — Register /certificates and /surveys routes
backend/src/services/jobQueue.ts        — Add check-certificate-expiry and check-survey-due recurring jobs
frontend/src/App.tsx                    — Add /certificates and /surveys routes
frontend/src/components/Layout.tsx      — Add "Certificates" and "Surveys" sidebar links
frontend/src/pages/Dashboard.tsx        — Add expiring certificates + upcoming surveys StatCards + critical banner
frontend/src/services/api.ts            — Add certificate and survey CRUD endpoints

# Phase 22 — Fleet Overview Dashboard
backend/prisma/schema.prisma            — Add latitude/longitude to Facility model (optional map feature)
backend/src/routes/index.ts             — Register /fleet route
frontend/src/App.tsx                    — Add /fleet route
frontend/src/components/Layout.tsx      — Add "Fleet Overview" sidebar link (above Dashboard)
frontend/src/services/api.ts            — Add fleet endpoint functions

# Phase 23 — QR Code Integration
backend/src/routes/index.ts             — Register /qr and /scan routes
frontend/src/pages/FacilityDetail.tsx   — Add QRCodeButton to facility detail
frontend/src/pages/Inventory.tsx        — Add "Print QR Labels" bulk action
frontend/src/services/api.ts            — Add QR endpoint functions

# Phase 24 — ISM/SOLAS Compliance Dashboard
backend/prisma/schema.prisma            — Add ComplianceFramework, ComplianceSection, ComplianceCheck models
backend/src/routes/index.ts             — Register /compliance route
backend/prisma/seed.ts                  — Import ISM Code seed data
frontend/src/App.tsx                    — Add /compliance route
frontend/src/components/Layout.tsx      — Add "Compliance" sidebar link
frontend/src/pages/Dashboard.tsx        — Add PSC Readiness StatCard
frontend/src/pages/FacilityDetail.tsx   — Add compliance score badge
frontend/src/services/api.ts            — Add compliance endpoint functions

# Phase 25 — Self-Serve Onboarding & Trial
backend/prisma/schema.prisma            — Add onboardingCompleted to User model
backend/src/routes/index.ts             — Register /register and /demo routes (public)
backend/src/services/jobQueue.ts        — Add check-trial-expiry recurring job
backend/src/middleware/auth.ts          — Add trial/suspended company check
frontend/src/App.tsx                    — Add /register, /onboarding, /pricing routes (public + protected)
frontend/src/pages/Login.tsx            — Add "Create account" link
frontend/src/components/Layout.tsx      — Add trial countdown banner in header
frontend/src/services/api.ts            — Add registration, demo, pricing endpoints

# Phase 26 — Mobile PWA
frontend/vite.config.ts                 — Add VitePWA plugin configuration
frontend/index.html                     — Add manifest link + theme-color meta tag
frontend/src/components/Layout.tsx      — Hamburger menu for mobile, responsive sidebar
frontend/src/pages/Dashboard.tsx        — 2-column grid on mobile
frontend/src/components/DataTable.tsx    — Horizontal scroll or card view on mobile
frontend/package.json                   — Add vite-plugin-pwa dependency

# Phase 27 — White-Label Branding
backend/prisma/schema.prisma            — Add primaryColor, secondaryColor, accentColor, loginBgImage, faviconUrl, emailLogoUrl, appTitle, supportEmail, supportUrl to Company
backend/src/routes/index.ts             — Register /branding route
frontend/tailwind.config.js             — Add CSS custom property references for dynamic theming
frontend/src/pages/Login.tsx            — Apply branding logo + background + theme
frontend/src/components/Layout.tsx      — Sidebar color and logo from branding
frontend/src/pages/Settings.tsx         — Add "Branding" tab (SYSTEM_ADMIN only)
frontend/src/services/api.ts            — Add branding endpoints

# Phase 28 — Public API & Webhooks
backend/prisma/schema.prisma            — Add ApiKey, WebhookSubscription models
backend/src/routes/index.ts             — Register /api-keys, /webhooks, /api/docs routes
backend/src/routes/maintenance.ts       — Add webhook dispatch triggers
backend/src/routes/workOrders.ts        — Add webhook dispatch triggers
backend/src/routes/certificates.ts      — Add webhook dispatch triggers (Phase 21)
backend/src/routes/inventory.ts         — Add webhook dispatch triggers
backend/src/services/jobQueue.ts        — Add dispatch-webhook async job
frontend/src/pages/Settings.tsx         — Add "API & Integrations" tab (enterprise only)
frontend/src/services/api.ts            — Add API key and webhook management endpoints
backend/package.json                    — Add swagger-ui-express, swagger-jsdoc dependencies
```

---

*This TODO is designed to be executed sequentially by phase. Each task is independent enough to be committed separately. No existing working features should break during implementation.*

---
---

# Analiz Raporu — Yapılabilirlik & Öneri Fizibilitesi

> **Tarih:** 2026-02-14  
> **Analiz Kapsamı:** Tüm backend/frontend/infra kodu + mevcut TODO.md karşılaştırmalı inceleme  
> **Perspektif:** Yazılım Mühendisi + Gemi Mühendisi (denizcilik domain bilgisi)

---

## Fizibilite Skalası

| Seviye | Tanım |
|--------|-------|
| **F1 — Hemen Yapılabilir** | < 2 saat · tek dosya/modül · sıfır yan etki · regresyon riski çok düşük |
| **F2 — Kısa Sprint** | 2–8 saat · 2–5 dosya · düşük–orta risk · test ile güvenle deploy |
| **F3 — Planlı Sprint** | 1–3 gün · çoklu dosya + migration · orta risk · staging test gerekli |
| **F4 — Proje Seviyesi** | > 3 gün · mimari değişiklik · yüksek risk · ayrı branch + kapsamlı test |

---

## Öneri 1: Scheduler ve Notification Job'larında Tenant/Aktiflik/Soft-Delete Filtreleri

### Sorun Tanımı
`generatePlannedWorkOrders()` ve `checkMaintenanceNotifications()` tüm `Part` kayıtlarını filtresiz çekiyor:

```typescript
// workOrderScheduler.ts — satır 39
const partsNeedingWork = await prisma.part.findMany({
    where: {
        nextMaintenanceDate: { not: null }
        // ❌ deletedAt filtresi yok
        // ❌ company.isActive kontrolü yok
        // ❌ company.status (suspended/trial-expired) kontrolü yok
        // ❌ facility.deletedAt kontrolü yok
    },
    ...
});
```

Aynı şekilde `checkMaintenanceNotifications()` (`notifications.ts` satır 70) da aynı eksik filtrelere sahip.

### Gerçek Dünya Etkisi
- Askıya alınmış (suspended) bir denizcilik şirketine bildirim ve iş emri üretilmeye devam eder
- Soft-delete ile silinen parçalar/tesisler hayalet iş emirleri oluşturur
- Trial süresi biten bir tenant'ın verileri üzerinde iş emri üretimi devam eder
- Bunlar operatörleri yanıltır ve loglara gereksiz gürültü ekler

### Yapılacaklar

| # | Görev | Dosya | Fizibilite |
|---|-------|-------|------------|
| 1.1 | `generatePlannedWorkOrders()` sorgusuna `deletedAt: null` filtresi ekle (Part, System, Facility) | `backend/src/utils/workOrderScheduler.ts` | **F1** |
| 1.2 | Aynı sorguya `company.isActive: true` + `company.status: { not: 'suspended' }` filtresi ekle | `backend/src/utils/workOrderScheduler.ts` | **F1** |
| 1.3 | Subscription/trial süresi kontrolü: `company.subscriptionEndDate > now` OR `company.trialEndsAt > now` OR `company.status = 'active'` | `backend/src/utils/workOrderScheduler.ts` | **F1** |
| 1.4 | `checkMaintenanceNotifications()` sorgusuna aynı 3 filtre seti ekle | `backend/src/utils/notifications.ts` | **F1** |
| 1.5 | Running hours notification sorgusuna aynı filtre seti ekle | `backend/src/utils/notifications.ts` | **F1** |
| 1.6 | Overdue work order kontrolüne `company.isActive` filtresi ekle | `backend/src/utils/workOrderScheduler.ts` | **F1** |

### Uygulama Detayı — Önerilen Where Clause

```typescript
// Part sorgularında kullanılacak ortak filtre:
const activePartFilter = {
    nextMaintenanceDate: { not: null },
    deletedAt: null,                          // soft-delete
    system: {
        deletedAt: null,                      // system soft-delete
        facility: {
            deletedAt: null,                  // facility soft-delete
            company: {
                isActive: true,
                status: { notIn: ['suspended'] },
                // Subscription check: null = unlimited (eski tenant'lar)
                OR: [
                    { subscriptionEndDate: null },
                    { subscriptionEndDate: { gte: new Date() } }
                ]
            }
        }
    }
};
```

### Risk Değerlendirmesi
- **Regresyon riski:** Çok düşük — sadece ek where koşulları; mevcut davranış daraltılıyor, genişletilmiyor
- **Performans:** N+1 artış yok; Prisma relation filtresi zaten eager-load yapıyor
- **Test:** Mevcut test varsa etkilenmez; yeni test eklenmesi önerilir

### Karar: ✅ **HEMEN YAPILMALI (F1)**
Toplam 6 değişiklik, tümü < 30 dakika. Sıfır migration, sıfır frontend değişikliği. Üretime bypass riski olmadan alınabilir.

---

## Öneri 2: BOM Stok Düşümünde Shortage (Eksik Stok) Görünürlüğü

### Sorun Tanımı
`maintenanceService.ts` bakım onayında BOM stok düşümü yaparken negatif stoku `Math.max(newStock, 0)` ile sıfıra kırpıyor:

```typescript
// maintenanceService.ts — satır 260-270
const newStock = item.currentStock - bom.quantity;

await tx.stockMovement.create({
    data: {
        ...
        newStock: Math.max(newStock, 0),    // ❌ Gerçek shortage gizleniyor
    }
});

await tx.inventoryItem.update({
    where: { id: item.id },
    data: {
        currentStock: Math.max(newStock, 0), // ❌ Gerçek shortage gizleniyor
    }
});
```

### Gerçek Dünya Etkisi (Gemi Mühendisi Perspektifi)
- **Gemide:** Ambar mevcudu ekside gözükmez → satın alma planı yapılamaz → bir sonraki bakımda malzeme bulunamaz
- **Survey/Denetim:** Class surveyor'ı "spare parts register" kontrolünde gerçek tüketimi göremez
- **ISM Code Sec. 10.3:** "The Company should establish procedures ensuring that the ship is maintained in conformity…" — stok kontrolü açık bırakılmış olur

### Yapılabilirlik Analizi — 3 Alternatif

#### Alternatif A: Negatif stoka izin ver (en basit, **F1**)
- `Math.max(newStock, 0)` → `newStock` olarak değiştir
- `currentStock` negatif değer alabilir
- **Artı:** Gerçek shortage anında görülür; rapor/dashboard'da filtrelenebilir
- **Eksi:** UI'da negatif stok gösterilecek; bazı hesaplamalarda edge case olabilir
- **Risk:** Düşük — `currentStock` alanı zaten `Int`, negatif değer alabilir

#### Alternatif B: Ayrı `shortage` alanı ekle (**F2**)
- `InventoryItem` modeline `shortage Int @default(0)` ekle
- Düşümde `currentStock = max(0)` + `shortage = abs(min(0, newStock))` yaz
- **Artı:** Mevcut stok mantığı bozulmaz; shortage ayrı raporlanır
- **Eksi:** Prisma migration gerekir; frontend'de shortage gösterimi eklenmeli
- **Risk:** Düşük–orta — migration basit ama frontend değişikliği gerektirir

#### Alternatif C: `StockMovement` tablosunda shortage metadata tut (**F1**)
- `StockMovement.reason` veya `metadata` alanına shortage miktarını yaz
- `currentStock` sıfırda kal
- **Artı:** Migration yok; mevcut davranış korunur; raporlamada `StockMovement.reason` filtrelenir
- **Eksi:** Gerçek shortage `InventoryItem` üzerinde görünmez; raporlama karmaşıklaşır

### Önerilen Yaklaşım: **Alternatif A (F1) + LOW_STOCK bildirim iyileştirmesi**

```typescript
// Değişiklik 1: Stok kırpmayı kaldır
const newStock = item.currentStock - bom.quantity;

await tx.stockMovement.create({
    data: {
        ...
        newStock: newStock,  // Negatife de düşebilir
    }
});

await tx.inventoryItem.update({
    where: { id: item.id },
    data: {
        currentStock: newStock,  // Negatife de düşebilir
    }
});

// Değişiklik 2: Shortage varsa ek uyarı
if (newStock < 0) {
    logger.warn('BOM deduction caused stock shortage', {
        inventoryItemId: item.id,
        name: item.name,
        shortage: Math.abs(newStock),
    });
}
```

### Risk Değerlendirmesi
- **Regresyon:** Frontend inventory listesinde negatif stok gösterilecek → "kırmızı badge" veya "0 (← -3 eksik)" formatında UI güncellemesi önerilir ama engelleyici değil
- **Mevcut StockMovement kaydı:** `previousStock` ve `newStock` alanları zaten `Int`, negatif değer alabilir
- **Raporlama:** Dashboard `/inventory?lowStock=true` filtresi `currentStock <= minimumStock` diye çalışıyor → negatif stok otomatik olarak bu filtreye düşer ✅

### Karar: ✅ **HEMEN YAPILMALI (F1)**
Tek dosyada 2 satır değişikliği. Negatif stok bilgisi operasyon için kritik. Frontend inventory sayfasında ufak bir format iyileştirmesi (F2 seviyesinde) follow-up olarak planlanabilir.

---

## Öneri 3: Offline Sync Kuralları ve Çatışma Çözümü

### Mevcut Durum Analizi

**Frontend tarafı:**
- `offlineAPI.ts` — Electron ortamında `window.electronAPI.db.*` üzerinden yerel SQLite'a okuma/yazma
- `window.electronAPI.sync.addToQueue(entity, id, action, data)` — kuyruk sistemi
- Tüm CRUD işlemleri önce yerel DB'ye, sonra kuyruğa yazılıyor

**Backend tarafı:**
- Hiçbir `/sync` endpoint'i mevcut değil
- Backend tamamen "online-first" kurgusu; sync için hiç hazırlık yok
- `WorkOrder.version` ve `Part.version` alanları optimistic locking için var ama sync context'inde kullanılmıyor

**Electron tarafı:**
- Bu repo'da Electron main process kodu yok (muhtemelen ayrı repo veya henüz geliştirilmemiş)
- `vite-env.d.ts` içinde `ElectronAPI` type tanımı var ama implementasyon mevcut değil

### Gerçek Dünya Etkisi (Gemi Ortamı)
- Açık denizde uydu bağlantısı pahalı/yavaş/kesintili (VSAT: 256kbps–2Mbps, latency 600ms+)
- Bakım personeli gemide offline çalışıp, limanda veya internet bağlantısı olduğunda sync yapacak
- Birden çok kişi aynı parçaya bakım kaydı girebilir → çatışma
- "Son yazan kazanır" (LWW) politikası bakım kaydı kaybına yol açabilir — **denizcilik güvenliği açısından kabul edilemez**

### Yapılabilirlik Analizi

| Bileşen | Durum | Efor |
|---------|-------|------|
| Backend sync endpoint'leri | Sıfırdan yazılacak | **F4** (3+ gün) |
| Çatışma çözüm stratejisi tasarımı | Tasarım kararı gerekli | **F3** (1–2 gün tasarım) |
| Electron main process (sync engine) | Mevcut değil, sıfırdan | **F4** (5+ gün) |
| Offline-first SQLite schema mirroring | Kısmen var ama eksik | **F3** |
| Frontend offline/online geçiş UI | `networkStore.ts` temeli var | **F2** |

### Önerilen Çatışma Stratejisi (Tasarım Kararı)

Denizcilik bakım sistemleri için önerilen yaklaşım:

1. **Bakım kayıtları:** "Create-only, no conflict" — her offline kayıt UUID ile yaratılır, sync'te INSERT yapılır. Aynı ID varsa conflict → server-wins + client copy'si saklanır.

2. **İş emirleri:** "Server-wins + version check" — offline'da WO status değişikliği yapılırsa version uyuşmazlığında server versiyonu korunur, client'a merge conflict UI gösterilir.

3. **Stok hareketleri:** "Append-only log" — sadece immutable hareket kayıtları sync edilir; `currentStock` server tarafında yeniden hesaplanır.

4. **Parça / Sistem / Tesis:** "Server-wins" — config verisi; offline'da edit conflict'i nadirdir.

### Risk Değerlendirmesi
- **Teknik karmaşıklık:** Yüksek — CRDT veya event-sourcing düşünülebilir ama overkill
- **Test kapsamı:** Offline sync hatalarını yakalamak zordur; simülasyon test gerekir
- **UX:** Conflict resolution UI olmadan kullanıcı deneyimi kötü olur

### Karar: ⏳ **ERTELENMELI — Ayrı Proje Olarak Planlanmalı (F4)**

**Gerekçe:** 
- Electron main process henüz bu repo'da mevcut değil
- Backend'de sync altyapısı sıfır
- Tahmini toplam efor: 2–3 hafta (tasarım + backend + Electron + test)
- Mevcut TODO.md'deki Phase 1–5 çok daha yüksek öncelikli ve düşük riskli
- Offline sync ayrı bir Phase 11 veya ayrı proje olarak planlanmalı

**Şimdilik yapılabilecek hazırlık (F1–F2):**
- [ ] Backend entity'lerinde `syncId: String?` alanı eklenmesi (gelecekte idempotent upsert için)
- [ ] Mevcut `version` alanlarının sync senaryolarında kullanılması için dokümantasyon
- [ ] Çatışma stratejisi tasarım dokümanı yazılması

---

## Öneri 4: Terminoloji/Dil Standardizasyonu

### Mevcut Durum

**Dinamik terminoloji sistemi zaten var:**
- `Company.terminology` JSON alanı (schema.prisma)
- `authStore.ts` → `DEFAULT_TERMINOLOGY` tanımı + `useTerminology()` hook'u
- `Layout.tsx` → navigasyonda `t.facilities` şeklinde dinamik kullanım

**Sorun noktaları:**

| Alan | Mevcut | Tutarsızlık |
|------|--------|-------------|
| Sidebar navigasyon | `t.facilities` + hardcoded "İş Emirleri", "Bakım", "Envanter" | Karma: yarısı dinamik, yarısı hardcoded Türkçe |
| `Layout.tsx` başlık | "ShipMaint — Bakım Yönetim Sistemi" | Hardcoded Türkçe |
| Seed data — rank isimleri | "Baş Mühendis", "2. Mühendis", "Teknisyen" | Hardcoded Türkçe (admin.ts satır 210) |
| Scheduler/notification mesajları | "Planlı Bakım", "GECİKMİŞ", "Otomatik İş Emri" | Hardcoded Türkçe |
| TODO.md Phase 1.1 | Zaten "Turkish → English" dönüşümü planlanmış | ✅ Çakışma — aynı konu |

### TODO.md ile Çakışma Analizi
Phase 1.1 bu konuyu zaten kapsamlı şekilde tanımlamış. Benim ekleyebileceğim ek değer:

1. **Backend mesajları da kapsama alınmalı:** TODO Phase 1.1 sadece frontend'i hedefliyor. Ama scheduler, notification utility, seed data da Türkçe metinler içeriyor.

2. **Terminoloji altyapısı genişletilmeli:** Mevcut `Company.terminology` sadece `facility/system/part` kelimelerini tutuyor. Navigasyon öğeleri, bildirim başlıkları, iş emri türleri gibi alanlar da kapsamalı.

3. **i18n framework'ü değerlendirilmeli:** Mevcut yaklaşım ("her string'i elle değiştir") ölçeklenebilir değil. Ancak bu aşamada full i18n (react-i18next vb.) overkill olabilir — şirket başına tek dil varsayımı makul.

### Yapılabilirlik

| # | Görev | Fizibilite | Mevcut TODO ile İlişki |
|---|-------|------------|----------------------|
| 4.1 | Frontend string'lerini İngilizce'ye çevir | **F2** | TODO Phase 1.1 ile **aynı** → duplicate etme |
| 4.2 | Backend scheduler/notification mesajlarını İngilizce'ye çevir | **F2** | TODO'da **eksik**, eklenmeli |
| 4.3 | Seed data'daki Türkçe rank/type/template isimlerini İngilizce'ye çevir | **F1** | TODO'da **eksik**, eklenmeli |
| 4.4 | `Company.terminology` JSON yapısını genişlet (navigation, notifications) | **F3** | TODO'da **yok**, yeni kapsam |
| 4.5 | Full i18n framework (react-i18next) entegrasyonu | **F4** | **Ertelenebilir** |

### Karar: 🔄 **KISMI UYGULAMA**
- 4.1: TODO Phase 1.1 var → duplicate etme, orada takip et
- 4.2–4.3: **HEMEN EKLENMELİ** — Phase 1.1 kapsamına dahil et
- 4.4: **Phase 6 veya sonrasına planlayın** — zorunlu değil ama güzel olur
- 4.5: **ERTELENMELI** — şu aşamada overengineering

---

## Öneri 5: Ek Denizcilik Domain Modülleri (Kapsam Genişletme)

### Analiz
İlk analizde şu modüllerin eksik olduğu belirtilmişti:
- Sertifika/survey takvimi
- Calibration/measurement kayıtları
- Permit-to-work (hot work/enclosed space entry)
- Risk assessment
- NCR/defect yönetimi
- Dry-dock planlama

### Yapılabilirlik Değerlendirmesi

| Modül | Efor | Öncelik (gemi ops) | Bağımlılıklar |
|-------|------|---------------------|---------------|
| Sertifika/Survey takvimi | **F3** (2 gün) | 🔴 Yüksek — Class zorunlu | Yeni model + UI sayfası |
| Calibration kayıtları | **F3** (2 gün) | 🟡 Orta | Part modeline alt-tip olarak eklenebilir |
| Permit-to-work | **F4** (3+ gün) | 🟡 Orta — ISM Code | Ayrı workflow + approval chain |
| Risk assessment | **F4** (3+ gün) | 🟡 Orta — ISM Code | Form builder + scoring |
| NCR/Defect yönetimi | **F3** (2 gün) | 🔴 Yüksek — ISM Code | WorkOrder'a defect-subtype |
| Dry-dock planlama | **F4** (5+ gün) | 🟢 Uzun vade | Facility lifecycle + Gantt |

### Karar: ⏳ **SONRAKI FAZA PLANLANMALI**

Bu modüller mevcut Phase 1–10'un tamamlanmasından sonra ele alınmalı. Ancak**sertifika/survey takvimi** ve **NCR/defect yönetimi** en yüksek öncelikli olarak Phase 11'e eklenebilir.

**Gerekçe:** Mevcut sistem temel bakım takibi için iyi çalışıyor. Class survey eksikliği "classification society" ortamında sorun yaratır ama B2B SaaS olarak önce çekirdek değerin stabilize edilmesi daha kritik.

---

## Öneri 6: Ek Teknik İyileştirmeler (Analiz Sırasında Tespit Edilen)

### 6.1 — `generateWorkOrderNumber` Duplicate Tanım

`workOrderScheduler.ts` ve `workOrderService.ts` dosyalarında `generateWorkOrderNumber()` fonksiyonu **ayrı ayrı tanımlanmış**. Biri `prisma` direkt, diğeri `TenantPrismaClient` kullanıyor. Bu DRY ihlali ve potansiyel numara çakışması riski taşır (birinin tenant-scoped, diğerinin global sorgu yapması).

| Görev | Fizibilite |
|-------|------------|
| Fonksiyonu tek yerde tanımla, her iki yerden import et | **F1** |

### 6.2 — Scheduler Hardcoded Turkish Strings

`workOrderScheduler.ts` ve `notifications.ts` dosyalarındaki tüm bildirim ve iş emri başlıkları Türkçe:

```typescript
// workOrderScheduler.ts
title: `${part.name} - Planlı Bakım`,
// notifications.ts
title: `Gecikmiş: ${part.name}`,
message: `... bakımı ${Math.abs(daysUntilDue)} gün gecikmiş ...`,
```

| Görev | Fizibilite |
|-------|------------|
| Tüm scheduler/notification string'lerini İngilizce'ye çevir | **F1** |
| (Opsiyonel) Company.terminology'den dinamik çekmeyi değerlendir | **F3** |

### 6.3 — Health Endpoint'lerde Versiyon Bilgisi

Mevcut `/api/health` endpoint'i uptime, memory, DB latency dönüyor ama uygulama versiyonu yok. Deployment sonrası doğrulama için yararlı.

| Görev | Fizibilite |
|-------|------------|
| `package.json` version'ını `/api/health` response'una ekle | **F1** |

---

## Sonuç: Konsolide Aksiyon Planı

### 🟢 Hemen Yapılmalı (Bu Sprint — F1)

| # | Aksiyon | Dosya(lar) | Tahmini Süre |
|---|---------|------------|--------------|
| A1 | Scheduler'a tenant/aktiflik/soft-delete filtreleri ekle | `workOrderScheduler.ts` | 20 dk |
| A2 | Notification job'a aynı filtreleri ekle | `notifications.ts` | 20 dk |
| A3 | BOM stok düşümünde `Math.max(0)` kırpmasını kaldır | `maintenanceService.ts` | 10 dk |
| A4 | `generateWorkOrderNumber()` duplicate kaldır | `workOrderScheduler.ts` → import from `workOrderService.ts` | 15 dk |
| A5 | Health endpoint'e versiyon bilgisi ekle | `routes/index.ts` | 5 dk |

**Toplam: ~70 dakika, sıfır migration, sıfır frontend değişikliği**

### 🟡 Kısa Vadede Planlanmalı (Mevcut TODO Phase 1.1'e Eklenmeli — F2)

| # | Aksiyon | İlişkili Phase |
|---|---------|---------------|
| B1 | Backend scheduler/notification Türkçe string'lerini İngilizce'ye çevir | Phase 1.1'e ek |
| B2 | Seed data'daki rank ve tesis tipi isimlerini İngilizce'ye çevir | Phase 1.1'e ek |
| B3 | Frontend inventory sayfasında negatif stok gösterimi (shortage badge) | Phase 8.x'e ek |

### 🔵 Orta Vadede Planlanmalı (Phase 11 — F3/F4)

| # | Aksiyon | Efor |
|---|---------|------|
| C1 | Offline sync tasarım dokümanı + backend sync endpoint'leri | F4 (2–3 hafta) |
| C2 | Sertifika/Survey takvimi modülü | F3 (2 gün) |
| C3 | NCR/Defect yönetimi modülü | F3 (2 gün) |
| C4 | Company.terminology genişletmesi (dinamik UI dili) | F3 (1–2 gün) |

### ⚪ Ertelenmeli (Gerek Duyulduğunda)

| # | Aksiyon | Gerekçe |
|---|---------|---------|
| D1 | Full i18n framework (react-i18next) | Şu an overengineering |
| D2 | Calibration/Permit-to-work/Risk assessment modülleri | Core stabilize olduktan sonra |
| D3 | Dry-dock planlama | Niş ihtiyaç, uzun vade |

---

*Bu fizibilite raporu, kod tabanının 2026-02-14 tarihli snapshot'ı üzerinden hazırlanmıştır. Her öneri için ilgili satır numaraları ve dosya referansları doğrulanmıştır.*
