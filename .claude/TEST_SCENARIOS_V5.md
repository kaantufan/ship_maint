# Neryth V5 Multi-Sector CMMS — Comprehensive Test Scenarios

**Document Version:** 1.0
**Last Updated:** 2026-04-08
**Test Owner:** Kaan Tufan
**Project:** Neryth V5 (Maritime, Manufacturing, Aviation, Healthcare, Energy)

---

## Overview

This document contains **200+ manual test scenarios** organized by feature category. Each scenario includes a checkbox, clear action steps, expected result, and severity tag. Use this as your test checklist during QA validation.

**Color Legend:**
- `[CRITICAL]` — Ship blocker. Must pass before production release.
- `[HIGH]` — Major feature. Must pass before feature branch merge.
- `[MEDIUM]` — Important but non-blocking. Should pass in release cycle.
- `[LOW]` — Nice-to-have. Can defer to next sprint.

---

## 1. Registration & Onboarding (15 scenarios)

### 1.1 Sector Registration

- [ ] **Register with default sector** `[HIGH]`
  - **Action:** Open registration page, select "Default Sector", fill email/password, submit
  - **Expected:** Account created, redirect to onboarding, "Default" shown in sector dropdown
  - **Verify:** Dashboard loads with base features (WO, Equipment, Users, Reports)

- [ ] **Register with maritime sector** `[CRITICAL]`
  - **Action:** Registration → select "Maritime", complete form
  - **Expected:** Account created, onboarding shows maritime terminology (e.g., "Fleet", "Vessel")
  - **Verify:** All maritime modules visible in sidebar (Certificates, Surveys, BOM)

- [ ] **Register with manufacturing sector** `[CRITICAL]`
  - **Action:** Registration → select "Manufacturing", complete form
  - **Expected:** Account created, onboarding shows manufacturing terminology (e.g., "Production Lines", "Machine Hours")
  - **Verify:** Manufacturing modules visible (Equipment Health, Running Hours)

- [ ] **Register with aviation sector** `[HIGH]`
  - **Action:** Registration → select "Aviation", complete form
  - **Expected:** Account created, terminology shows "Flight Hours", "Aircraft"
  - **Verify:** Aviation-specific modules loaded

- [ ] **Register with healthcare sector** `[HIGH]`
  - **Action:** Registration → select "Healthcare", complete form
  - **Expected:** Account created, terminology shows "Medical Equipment", "Compliance"
  - **Verify:** Healthcare modules visible

- [ ] **Register with energy sector** `[HIGH]`
  - **Action:** Registration → select "Energy", complete form
  - **Expected:** Account created, terminology shows "Power Generation", "Assets"
  - **Verify:** Energy-specific features loaded

- [ ] **Invalid sector key in registration** `[CRITICAL]`
  - **Action:** POST `/auth/register` with `sectorKey: "invalid_sector_123"`
  - **Expected:** 400 Bad Request, error: `"INVALID_SECTOR_KEY"`
  - **Verify:** Form shows "Sector not found" message

- [ ] **Email verification on registration (valid code)** `[CRITICAL]`
  - **Action:** Register → check email for code → paste code in verification form
  - **Expected:** Email verified, dashboard unlocked, "Email verified" confirmation
  - **Verify:** Can create work orders (email-verified gate removed)

- [ ] **Email verification with expired code** `[HIGH]`
  - **Action:** Wait 24+ hours → try using old verification code
  - **Expected:** 400 Bad Request, error: `"VERIFICATION_CODE_EXPIRED"`
  - **Verify:** "Code expired. Resend" button available

- [ ] **Email verification with invalid code** `[HIGH]`
  - **Action:** Enter random 6-digit code (not from email)
  - **Expected:** 400 Bad Request, error: `"INVALID_VERIFICATION_CODE"`
  - **Verify:** Attempts counter increments

- [ ] **Rate limiting on registration (multiple attempts)** `[MEDIUM]`
  - **Action:** POST 5+ registration requests with same email in 1 minute
  - **Expected:** 6th request: 429 Too Many Requests, error: `"RATE_LIMIT_EXCEEDED"`
  - **Verify:** Rate limit resets after 1 hour

- [ ] **Onboarding wizard — complete all steps** `[HIGH]`
  - **Action:** Register → complete onboarding (company name, facility count, sector preset)
  - **Expected:** Wizard closes, dashboard fully accessible
  - **Verify:** Company name appears in header, initial equipment/templates loaded

- [ ] **Onboarding wizard — skip to dashboard** `[MEDIUM]`
  - **Action:** Register → click "Skip for now" on wizard step 1
  - **Expected:** Redirect to dashboard, wizard marked incomplete but dashboard functional
  - **Verify:** Can still manually complete setup later

- [ ] **Onboarding — sector terminology verification** `[HIGH]`
  - **Action:** Register with Maritime → check onboarding text for "Fleet", "Vessel", "Running Hours"
  - **Expected:** Maritime terminology used consistently
  - **Verify:** Manufacturing account shows "Production Lines" instead

- [ ] **Duplicate email registration** `[MEDIUM]`
  - **Action:** Register with existing email address
  - **Expected:** 409 Conflict, error: `"EMAIL_ALREADY_REGISTERED"`
  - **Verify:** Clear error message, can use "Sign in" link

- [ ] **Registration with weak password** `[MEDIUM]`
  - **Action:** Submit registration with password < 8 characters
  - **Expected:** 400 Bad Request, error: `"PASSWORD_TOO_WEAK"`, hint: "Min 8 chars, 1 uppercase, 1 number"
  - **Verify:** Password strength meter shown on form

---

## 2. RBAC & Roles (25+ scenarios)

### 2.1 Role Access & Permissions

- [ ] **Login as SUPER_ADMIN** `[CRITICAL]`
  - **Action:** Sign in with super admin account (set via env/database)
  - **Expected:** Full access to all features, settings, user management
  - **Verify:** Can access `/admin/settings`, create/delete tenants

- [ ] **Login as ADMIN (single tenant)** `[CRITICAL]`
  - **Action:** Sign in as tenant admin account
  - **Expected:** Full access to tenant resources, can manage users, change sector
  - **Verify:** Sidebar shows Settings, Users, Audit Log; no Global Admin panel

- [ ] **Login as MANAGER** `[CRITICAL]`
  - **Action:** Sign in as manager
  - **Expected:** Can create/assign WOs, view all team WOs, access reports
  - **Verify:** Cannot delete users, cannot change sector

- [ ] **Login as TECHNICIAN** `[CRITICAL]`
  - **Action:** Sign in as technician
  - **Expected:** Can view assigned WOs, complete WOs, view equipment
  - **Verify:** Cannot assign WOs to others, cannot delete equipment

- [ ] **Login as VIEWER** `[HIGH]`
  - **Action:** Sign in as viewer
  - **Expected:** Read-only access to WOs, Equipment, Reports
  - **Verify:** No edit buttons, no delete buttons, can export only

- [ ] **Login as REQUESTER** `[HIGH]`
  - **Action:** Sign in as requester
  - **Expected:** Can create WOs (NEW status), cannot complete WOs
  - **Verify:** "Create Work Order" button visible, "Complete" button absent

- [ ] **SUPER_ADMIN access forbidden endpoint (no-op)** `[CRITICAL]`
  - **Action:** SUPER_ADMIN tries GET `/equipment/{id}/delete` (hypothetical forbidden endpoint)
  - **Expected:** 403 Forbidden if endpoint locked, or full access if allowed
  - **Verify:** Consistent with SUPER_ADMIN authority

- [ ] **ADMIN tries to access Global Settings** `[CRITICAL]`
  - **Action:** ADMIN (non-super) tries to access `/admin/global-settings`
  - **Expected:** 403 Forbidden, error: `"INSUFFICIENT_PERMISSIONS"`
  - **Verify:** Redirect to /dashboard or error page

- [ ] **MANAGER tries to delete user** `[HIGH]`
  - **Action:** MANAGER clicks "Delete User" button on Users page
  - **Expected:** 403 Forbidden, error: `"ONLY_ADMINS_CAN_DELETE_USERS"`
  - **Verify:** Button disabled or hidden for MANAGER

- [ ] **TECHNICIAN tries to create new user** `[HIGH]`
  - **Action:** TECHNICIAN navigates to Users page, clicks "Add User"
  - **Expected:** 403 Forbidden OR page redirect, button should be hidden
  - **Verify:** Users page shows list only, no add button

- [ ] **TECHNICIAN tries to change sector** `[HIGH]`
  - **Action:** TECHNICIAN clicks Settings → change sector dropdown
  - **Expected:** Dropdown disabled or hidden, 403 if attempted via API
  - **Verify:** Only ADMIN can change sector

- [ ] **Role elevation attempt (technician to admin)** `[CRITICAL]`
  - **Action:** TECHNICIAN modifies local JWT token to change role to ADMIN
  - **Expected:** Next API call: 401 Unauthorized, error: `"INVALID_TOKEN"`
  - **Verify:** Token signature verification fails, session invalidated

- [ ] **Last admin self-deletion blocked** `[CRITICAL]`
  - **Action:** Only admin in tenant tries to delete self from Users page
  - **Expected:** 409 Conflict, error: `"CANNOT_DELETE_LAST_ADMIN"`
  - **Verify:** Delete button disabled with tooltip "You are the last admin"

- [ ] **MANAGER cross-site access attempt** `[CRITICAL]`
  - **Action:** MANAGER tries to GET `/api/equipment?tenantId=OTHER_TENANT_ID`
  - **Expected:** 403 Forbidden, error: `"CROSS_TENANT_ACCESS_DENIED"`
  - **Verify:** tenantPrisma context blocks query

- [ ] **WO ownership — technician cannot complete another's WO** `[CRITICAL]`
  - **Action:** Tech A assigned WO123, Tech B tries to PATCH `/workorders/123/complete`
  - **Expected:** 403 Forbidden, error: `"NOT_WO_ASSIGNEE"`
  - **Verify:** Tech B cannot see "Complete" button for WO123

- [ ] **WO ownership — manager can override** `[HIGH]`
  - **Action:** MANAGER tries to complete Tech A's WO123
  - **Expected:** 200 OK, WO marked as COMPLETED_BY_MANAGER
  - **Verify:** Audit log shows manager completed WO

- [ ] **Sidebar visibility per role (TECHNICIAN)** `[HIGH]`
  - **Action:** Log in as TECHNICIAN, check sidebar menu
  - **Expected:** Shows "My Work Orders", "Equipment", "Reports" (read-only)
  - **Verify:** "Users", "Settings", "Audit Log" NOT visible

- [ ] **Sidebar visibility per role (ADMIN)** `[HIGH]`
  - **Action:** Log in as ADMIN, check sidebar menu
  - **Expected:** Shows all menu items including Users, Settings, Audit Log
  - **Verify:** Global Admin section NOT visible (reserved for SUPER_ADMIN)

- [ ] **Button visibility per role (Create WO — REQUESTER)** `[HIGH]`
  - **Action:** Log in as REQUESTER, navigate to Work Orders
  - **Expected:** "Create Work Order" button visible
  - **Verify:** No "Assign", "Complete", "Delete" buttons for other's WOs

- [ ] **Button visibility per role (Complete WO — TECHNICIAN)** `[HIGH]`
  - **Action:** TECHNICIAN views assigned WO
  - **Expected:** "Complete Work Order" button visible
  - **Verify:** "Approve", "Reject", "Delete" buttons absent

- [ ] **Button visibility per role (Approve WO — MANAGER)** `[HIGH]`
  - **Action:** MANAGER views completed WO pending approval
  - **Expected:** "Approve" and "Reject" buttons visible
  - **Verify:** "Complete" button absent (technician's action)

- [ ] **Direct URL access to forbidden page (TECHNICIAN → Settings)** `[HIGH]`
  - **Action:** TECHNICIAN directly navigates to `/settings`
  - **Expected:** 403 Forbidden or redirect to `/dashboard`
  - **Verify:** No settings form displayed

- [ ] **Direct URL access to forbidden page (VIEWER → Edit Equipment)** `[HIGH]`
  - **Action:** VIEWER navigates to `/equipment/123/edit`
  - **Expected:** 403 Forbidden or redirect, form not visible
  - **Verify:** Edit button was hidden anyway

- [ ] **API endpoint requires auth (no token)** `[CRITICAL]`
  - **Action:** GET `/api/workorders` without Authorization header
  - **Expected:** 401 Unauthorized, error: `"MISSING_AUTH_TOKEN"`
  - **Verify:** Redirect to login or auth modal

- [ ] **API endpoint requires auth (invalid token)** `[CRITICAL]`
  - **Action:** GET `/api/workorders` with `Authorization: Bearer invalid_token`
  - **Expected:** 401 Unauthorized, error: `"INVALID_TOKEN"`
  - **Verify:** Token verification fails

- [ ] **Tenant isolation in RBAC (cross-tenant role lookup)** `[CRITICAL]`
  - **Action:** User from TenantA has ADMIN role in TenantA, tries to access TenantB's API
  - **Expected:** 403 Forbidden, error: `"CROSS_TENANT_ACCESS_DENIED"`
  - **Verify:** Role context tied to tenantId in middleware

---

## 3. Feature Gating (20+ scenarios)

### 3.1 Sector-Specific Features

- [ ] **Default sector — Certificate page NOT accessible** `[CRITICAL]`
  - **Action:** Log in as Default sector user, try to navigate to Certificates
  - **Expected:** Page not in sidebar menu, direct URL → 404 or redirect
  - **Verify:** Certificate feature disabled in feature gate

- [ ] **Default sector — Dashboard widgets (certificate absent)** `[HIGH]`
  - **Action:** Default sector dashboard loads
  - **Expected:** No "Certificate Expiry" widget, only shows WO, Equipment widgets
  - **Verify:** Feature gate config correctly gates widget display

- [ ] **Maritime sector — Certificate page ACCESSIBLE** `[CRITICAL]`
  - **Action:** Log in as Maritime user, navigate to Certificates
  - **Expected:** Certificates page loads, list view shows existing certs
  - **Verify:** CRUD buttons visible

- [ ] **Maritime sector — Survey page ACCESSIBLE** `[CRITICAL]`
  - **Action:** Log in as Maritime user, navigate to Surveys
  - **Expected:** Surveys page loads, can create/edit surveys
  - **Verify:** Survey module fully functional

- [ ] **Maritime sector — Running Hours labeled "Mileage"** `[HIGH]`
  - **Action:** Maritime user enters equipment running time
  - **Expected:** Label shows "Mileage (nm)" not "Running Hours"
  - **Verify:** Terminology matches maritime sector

- [ ] **Manufacturing sector — Running Hours labeled "Machine Hours"** `[HIGH]`
  - **Action:** Manufacturing user enters equipment running time
  - **Expected:** Label shows "Machine Hours (h)" not "Mileage"
  - **Verify:** Terminology matches manufacturing sector

- [ ] **Aviation sector — Running Hours labeled "Flight Hours"** `[HIGH]`
  - **Action:** Aviation user enters equipment running time
  - **Expected:** Label shows "Flight Hours (h)"
  - **Verify:** Terminology matches aviation sector

- [ ] **Healthcare sector — Features for compliance visible** `[HIGH]`
  - **Action:** Log in as Healthcare user
  - **Expected:** Compliance, Medical Equipment modules visible in sidebar
  - **Verify:** Healthcare-specific features functional

- [ ] **Energy sector — Features for assets visible** `[HIGH]`
  - **Action:** Log in as Energy user
  - **Expected:** Power Generation, Assets modules visible
  - **Verify:** Energy-specific features functional

- [ ] **API endpoint for disabled feature returns 403** `[CRITICAL]`
  - **Action:** Default sector user calls POST `/api/certificates` (disabled feature)
  - **Expected:** 403 Forbidden, error: `"FEATURE_DISABLED_FOR_SECTOR"`
  - **Verify:** Feature gate middleware blocks API access

- [ ] **Direct URL to disabled feature page redirects** `[HIGH]`
  - **Action:** Default sector user navigates to `/certificates`
  - **Expected:** 404 Not Found OR redirect to `/dashboard`
  - **Verify:** Page cannot be accessed

- [ ] **Dashboard widgets match enabled features** `[HIGH]`
  - **Action:** Load dashboard for Default sector vs. Maritime sector side-by-side
  - **Expected:** Default shows base widgets (WO, Equipment), Maritime shows Certificate widget too
  - **Verify:** Widget registry respects feature gate

- [ ] **Sidebar menu matches enabled features (Default sector)** `[HIGH]`
  - **Action:** Default sector user checks sidebar
  - **Expected:** Shows Work Orders, Equipment, Users, Reports, Settings
  - **Verify:** No Certificate, Survey, BOM menu items

- [ ] **Sidebar menu matches enabled features (Maritime sector)** `[HIGH]`
  - **Action:** Maritime sector user checks sidebar
  - **Expected:** Shows all base items PLUS Certificates, Surveys, BOM, Fleet Dashboard
  - **Verify:** Menu items dynamically loaded from feature gate

- [ ] **Sector change — features update correctly** `[CRITICAL]`
  - **Action:** User logged in as Default sector → ADMIN changes sector to Maritime → refresh page
  - **Expected:** Certificates, Survey pages now accessible, "Mileage" label appears
  - **Verify:** Feature cache invalidated on sector change

- [ ] **Feature flag toggle via admin panel** `[MEDIUM]`
  - **Action:** ADMIN navigates to Settings → Feature Management, toggles a feature off
  - **Expected:** Feature immediately hidden, sidebar updated, direct URL → 403
  - **Verify:** Cache invalidated for all users in tenant

- [ ] **Feature gate respects tenant scope** `[CRITICAL]`
  - **Action:** TenantA disables Certificate feature, TenantB keeps it enabled
  - **Expected:** TenantA users cannot access certificates, TenantB users can
  - **Verify:** Feature gate lookup includes tenantId

- [ ] **Preset checklist auto-created on sector change** `[MEDIUM]`
  - **Action:** User creates account with Maritime sector
  - **Expected:** "Pre-arrival Inspection", "Annual Certification" templates pre-created
  - **Verify:** Sector preset checklist visible in Checklist Builder

- [ ] **Preset terminology updates on sector change** `[HIGH]`
  - **Action:** Change sector from Maritime (vessel term) to Manufacturing (machine term)
  - **Expected:** Existing terminology in templates/WOs NOT retroactively updated (data preserved)
  - **Verify:** New WOs use new terminology, old data shows historical terms

- [ ] **Feature gate with no conflicts** `[MEDIUM]`
  - **Action:** Enable/disable features in any order, verify no race conditions
  - **Expected:** All features remain stable, no duplicate features shown
  - **Verify:** Feature registry loads cleanly without duplication

---

## 4. Work Order Lifecycle (15+ scenarios)

### 4.1 WO Creation & Lifecycle

- [ ] **Create WO manually (REQUESTER)** `[CRITICAL]`
  - **Action:** REQUESTER clicks "Create Work Order", fills title/description/priority, submits
  - **Expected:** WO created with status NEW, assigned to requesting user as creator
  - **Verify:** WO appears in list, can be assigned by MANAGER

- [ ] **Create WO via PM trigger (counter)** `[CRITICAL]`
  - **Action:** Running hours counter exceeds PM threshold (e.g., 1000 hours) → automatic trigger
  - **Expected:** WO auto-created with type "PREVENTIVE_MAINTENANCE", description references counter
  - **Verify:** WO shows in "Auto-Created" section, linked to equipment

- [ ] **Create WO via webhook** `[HIGH]`
  - **Action:** External system POSTs to `/webhooks/incoming/{webhook-id}` with WO payload
  - **Expected:** WO created in system, status NEW
  - **Verify:** Webhook event log shows success, WO linked to webhook source

- [ ] **Create WO via QR code scan** `[MEDIUM]`
  - **Action:** Technician scans QR code on equipment (mobile), fills quick WO form
  - **Expected:** WO created with equipment pre-populated, technician auto-assigned
  - **Verify:** WO shows in Tech's "My Work Orders"

- [ ] **Create WO from template** `[MEDIUM]`
  - **Action:** Click "Create from Template", select template, submit
  - **Expected:** WO created with title/description/checklist from template
  - **Verify:** Checklist items ready to fill when assigned

- [ ] **Assign WO to technician (MANAGER)** `[CRITICAL]`
  - **Action:** MANAGER opens WO (status NEW), clicks "Assign", selects technician, saves
  - **Expected:** WO status → ASSIGNED, technician notified (email + in-app)
  - **Verify:** WO appears in Tech's "My Work Orders"

- [ ] **Technician completes WO with checklist** `[CRITICAL]`
  - **Action:** TECHNICIAN opens assigned WO, fills checklist items, clicks "Mark Complete", submits
  - **Expected:** WO status → COMPLETED, timestamp recorded, signature required
  - **Verify:** Audit log shows completion, WO moved to "Pending Approval"

- [ ] **WO approval flow (MANAGER approves)** `[CRITICAL]`
  - **Action:** MANAGER views completed WO, clicks "Approve"
  - **Expected:** WO status → APPROVED, completion finalized
  - **Verify:** WO removed from approval queue, counted in metrics

- [ ] **WO rejection flow (MANAGER rejects)** `[HIGH]`
  - **Action:** MANAGER views completed WO, clicks "Reject", adds reason
  - **Expected:** WO status → REJECTED, reason recorded, notification sent to tech
  - **Verify:** Tech can reopen and complete again

- [ ] **WO cancellation with reason (MANAGER)** `[HIGH]`
  - **Action:** MANAGER clicks "Cancel" on WO, enters cancellation reason, submits
  - **Expected:** WO status → CANCELLED, reason logged, tech notified
  - **Verify:** Reason required (cannot cancel without reason)

- [ ] **WO cancellation without reason (blocked)** `[HIGH]`
  - **Action:** Attempt to cancel WO without entering reason
  - **Expected:** Validation error: "Cancellation reason required"
  - **Verify:** Cancel button disabled until reason entered

- [ ] **SLA timer starts on WO creation** `[CRITICAL]`
  - **Action:** Create WO, note creation time
  - **Expected:** SLA response/resolution timers start immediately
  - **Verify:** Timestamps recorded in database

- [ ] **SLA response time tracked** `[CRITICAL]`
  - **Action:** Create HIGH priority WO (2-hour response SLA), assign after 1 hour
  - **Expected:** Response time = 1 hour, dashboard shows "On Track"
  - **Verify:** SLA widget shows timer progress

- [ ] **SLA resolution time tracked** `[CRITICAL]`
  - **Action:** Create HIGH priority WO, complete after 4 hours
  - **Expected:** If 4-hour resolution SLA: status shows "On Track" or "Exceeded" accordingly
  - **Verify:** SLA dashboard updated

- [ ] **SLA escalation at 75% (notification to technician)** `[HIGH]`
  - **Action:** HIGH priority WO reaches 75% of response SLA time
  - **Expected:** Notification sent to assigned technician: "SLA at 75%"
  - **Verify:** Notification appears in-app + email

- [ ] **SLA escalation at 100% (notification to manager)** `[HIGH]`
  - **Action:** HIGH priority WO reaches 100% of response SLA time (overdue)
  - **Expected:** Notification sent to manager: "SLA Breached"
  - **Verify:** Notification appears in-app + email, WO marked red on dashboard

- [ ] **SLA escalation at 150% (notification to admin)** `[MEDIUM]`
  - **Action:** HIGH priority WO exceeds SLA by 50%
  - **Expected:** Notification sent to ADMIN: "Critical SLA Breach"
  - **Verify:** Escalation hierarchy working

- [ ] **WO with photo attachment** `[HIGH]`
  - **Action:** Create WO, click "Add Photo", upload equipment photo (<5MB)
  - **Expected:** Photo attached, visible in WO detail
  - **Verify:** Photo persists, can download/view

- [ ] **WO with digital signature** `[CRITICAL]`
  - **Action:** TECHNICIAN completes WO, signature field appears, signs digitally
  - **Expected:** Signature captured and stored with WO
  - **Verify:** Signature visible in completed WO, cannot be removed

---

## 5. Checklist Builder (15+ scenarios)

### 5.1 Template Creation & Field Types

- [ ] **Create checklist template with 8 field types** `[HIGH]`
  - **Action:** Click "New Checklist Template", add:
    1. Text field
    2. Number field
    3. Dropdown field
    4. Photo field
    5. Reading field (equipment counter)
    6. Signature field
    7. Checkbox (yes/no)
    8. Long text area
  - **Expected:** All 8 fields added, can be reordered, saved successfully
  - **Verify:** Template appears in list with all fields

- [ ] **Text field in checklist** `[HIGH]`
  - **Action:** Create checklist with text field, fill WO with this template, enter text
  - **Expected:** Text saved, displayed in WO detail
  - **Verify:** Text persists in audit log

- [ ] **Number field with min/max validation** `[HIGH]`
  - **Action:** Create number field with min=0, max=100, try entering 150
  - **Expected:** Validation error: "Value must be ≤ 100"
  - **Verify:** Form prevents submission with invalid number

- [ ] **Number field allows negative (if configured)** `[MEDIUM]`
  - **Action:** Create number field with allowNegative=true, enter -5
  - **Expected:** Value accepted and saved
  - **Verify:** Can be used for delta calculations

- [ ] **Photo field upload success** `[CRITICAL]`
  - **Action:** Fill checklist with photo field, upload PNG < 5MB
  - **Expected:** Photo uploaded, thumbnail displayed, can click to view full
  - **Verify:** Photo accessible via CDN or storage

- [ ] **Photo field rejects size >5MB** `[CRITICAL]`
  - **Action:** Try uploading 10MB JPEG to photo field
  - **Expected:** Validation error: "File must be ≤ 5MB"
  - **Verify:** Upload blocked, error message clear

- [ ] **Photo field rejects non-image** `[HIGH]`
  - **Action:** Try uploading PDF to photo field
  - **Expected:** Validation error: "Only image files (JPG, PNG, WebP) allowed"
  - **Verify:** File type validated on client + server

- [ ] **Reading field shows previous value** `[CRITICAL]`
  - **Action:** Equipment has previous reading = 1000 hours, create WO with reading field
  - **Expected:** "Previous: 1000h" shown as hint, current reading pre-populated or blank
  - **Verify:** Delta calculation available (new - old)

- [ ] **Dropdown field with predefined options** `[HIGH]`
  - **Action:** Create dropdown with options ["Good", "Fair", "Poor"], fill WO
  - **Expected:** Dropdown shows 3 options, can select one, saves correctly
  - **Verify:** Selected value stored in database

- [ ] **Signature field capture** `[CRITICAL]`
  - **Action:** Fill checklist, reach signature field, sign using touch/mouse
  - **Expected:** Signature canvas captures input, shows preview
  - **Verify:** Can clear signature and re-sign, final signature saved on submit

- [ ] **Submit incomplete checklist — validation error** `[CRITICAL]`
  - **Action:** Fill checklist partially (skip required fields), click "Submit"
  - **Expected:** Validation error: "Required: [Field Names]", form not submitted
  - **Verify:** Cannot progress without all required fields

- [ ] **Optional fields in checklist** `[MEDIUM]`
  - **Action:** Create checklist with 1 required field, 1 optional field, submit with only required filled
  - **Expected:** Submission succeeds, optional field blank
  - **Verify:** Optional field shows in WO as empty

- [ ] **Sector preset checklist auto-created** `[HIGH]`
  - **Action:** Register with Maritime sector
  - **Expected:** "Pre-arrival Inspection" template auto-created with maritime-specific fields
  - **Verify:** Template editable, can be used for WOs

- [ ] **Duplicate template** `[MEDIUM]`
  - **Action:** Create template "Daily Check", click "Duplicate"
  - **Expected:** New template "Daily Check (Copy)" created with same fields
  - **Verify:** Copy is editable, independent of original

- [ ] **Delete template (no active WOs)** `[MEDIUM]`
  - **Action:** Create unused template, click "Delete"
  - **Expected:** Template deleted, confirmation shown
  - **Verify:** Template no longer appears in list

---

## 6. Running Hours / Mileage / Counter Management (10+ scenarios)

### 6.1 Counter Entry & Validation

- [ ] **Enter new running hours value (valid)** `[CRITICAL]`
  - **Action:** Equipment with last reading 1000h, enter new reading 1050h, submit
  - **Expected:** Reading recorded, delta = 50h calculated, equipment list updated
  - **Verify:** Counter history shows both entries

- [ ] **Enter value less than previous (blocked)** `[CRITICAL]`
  - **Action:** Equipment with last reading 1000h, try to enter 950h
  - **Expected:** Validation error: "Value must be ≥ 1000h (previous reading)"
  - **Verify:** Cannot submit, warning shown with historical value

- [ ] **Enter 0 or negative value (blocked)** `[CRITICAL]`
  - **Action:** Try to enter running hours = 0 or -100
  - **Expected:** Validation error: "Value must be positive"
  - **Verify:** Input field rejects negative values

- [ ] **Counter-based PM trigger at threshold** `[CRITICAL]`
  - **Action:** Equipment configured with PM trigger at 5000 hours, enter 5000
  - **Expected:** WO auto-created: "Preventive Maintenance Due - 5000 Hour Service"
  - **Verify:** WO linked to equipment, assigned status NEW

- [ ] **Counter label matches sector (Maritime = Mileage)** `[CRITICAL]`
  - **Action:** Maritime sector, view equipment counter field
  - **Expected:** Field labeled "Mileage (nm)" with nautical mile unit
  - **Verify:** Matches maritime terminology

- [ ] **Counter label matches sector (Manufacturing = Machine Hours)** `[CRITICAL]`
  - **Action:** Manufacturing sector, view equipment counter field
  - **Expected:** Field labeled "Machine Hours (h)" with hour unit
  - **Verify:** Matches manufacturing terminology

- [ ] **Counter label matches sector (Aviation = Flight Hours)** `[HIGH]`
  - **Action:** Aviation sector, view equipment counter field
  - **Expected:** Field labeled "Flight Hours (h)"
  - **Verify:** Matches aviation terminology

- [ ] **Delta calculation correct** `[CRITICAL]`
  - **Action:** Enter reading 1050h when previous was 1000h
  - **Expected:** Delta calculated as 50h, displayed in WO
  - **Verify:** Audit log shows both readings and delta

- [ ] **Multiple entries for same equipment** `[HIGH]`
  - **Action:** Equipment has 3 readings (1000h, 1050h, 1100h), view history
  - **Expected:** All entries shown chronologically, deltas calculated
  - **Verify:** No data loss, can filter by date range

- [ ] **Counter unit conversion (if applicable)** `[MEDIUM]`
  - **Action:** Sector with multiple unit options, select different unit
  - **Expected:** Value converted correctly (e.g., km to nm)
  - **Verify:** All historical data converted, future entries in new unit

---

## 7. SLA Management (12+ scenarios)

### 7.1 SLA Configuration & Tracking

- [ ] **Configure SLA targets per priority** `[CRITICAL]`
  - **Action:** ADMIN → Settings → SLA Configuration
    - Set LOW = 48 hour response, 1 week resolution
    - Set MEDIUM = 24 hour response, 72 hour resolution
    - Set HIGH = 4 hour response, 24 hour resolution
    - Set CRITICAL = 1 hour response, 8 hour resolution
  - **Expected:** Configuration saved, confirmed in database
  - **Verify:** Settings persisted after logout/login

- [ ] **WO created — SLA timer starts** `[CRITICAL]`
  - **Action:** Create HIGH priority WO, note creation timestamp
  - **Expected:** SLA timers immediately active (response: 4h, resolution: 24h)
  - **Verify:** Timestamps in database match creation time

- [ ] **Response time tracked correctly** `[CRITICAL]`
  - **Action:** HIGH priority WO created at 08:00, assigned at 09:00
  - **Expected:** Response time = 1 hour, remaining response time = 3 hours
  - **Verify:** Dashboard SLA widget shows "1h / 4h" with green status

- [ ] **Resolution time tracked correctly** `[CRITICAL]`
  - **Action:** HIGH priority WO created at 08:00, completed at 20:00
  - **Expected:** Resolution time = 12 hours, SLA exceeded (24h threshold)
  - **Verify:** Dashboard shows "12h / 24h" with yellow/red status

- [ ] **Escalation at 75% response time** `[HIGH]`
  - **Action:** HIGH priority WO at 3 hours (75% of 4h response)
  - **Expected:** Notification to assigned technician: "SLA Response at 75%"
  - **Verify:** In-app notification shows, email sent

- [ ] **Escalation at 100% response time (breached)** `[HIGH]`
  - **Action:** HIGH priority WO at 4.5 hours (>100% of response SLA)
  - **Expected:** Notification to MANAGER: "SLA Response Breached"
  - **Verify:** WO dashboard shows red indicator, escalation logged

- [ ] **Escalation at 150% response time** `[MEDIUM]`
  - **Action:** HIGH priority WO at 6 hours (150% of 4h response)
  - **Expected:** Notification to ADMIN: "Critical SLA Response Breach"
  - **Verify:** Escalation chain (tech → manager → admin) working

- [ ] **SLA dashboard widget shows stats** `[HIGH]`
  - **Action:** Dashboard loaded with multiple WOs in different SLA states
  - **Expected:** Widget shows: "On Track: 5, At Risk: 2, Breached: 1"
  - **Verify:** Counts accurate, color-coded (green/yellow/red)

- [ ] **SLA report generation** `[HIGH]`
  - **Action:** Reports → SLA Performance, select date range, generate
  - **Expected:** PDF/Excel shows SLA compliance % per priority per month
  - **Verify:** Data accurate, can export

- [ ] **SLA pause on WO hold** `[MEDIUM]`
  - **Action:** Create HIGH priority WO, click "Hold", wait 2 hours
  - **Expected:** SLA timer paused while on hold
  - **Verify:** Timer resumes when hold released

- [ ] **SLA calculation includes only business hours (if configured)** `[MEDIUM]`
  - **Action:** ADMIN configures SLA to count business hours only (8am-5pm)
  - **Action:** HIGH priority WO created at 3pm, assigned at 8am next day
  - **Expected:** SLA response = 2 hours (not including after-hours)
  - **Verify:** Setting respected, SLA calculations exclude non-business time

- [ ] **SLA with no manager (escalation to admin)** `[HIGH]`
  - **Action:** WO breaches SLA in department with no manager assigned
  - **Expected:** Escalation notification goes directly to ADMIN instead
  - **Verify:** Fallback escalation working

---

## 8. Certificate & Compliance (10+ scenarios)

### 8.1 Certificate Lifecycle (Maritime/Healthcare/Energy)

- [ ] **Certificate feature only in correct sectors** `[CRITICAL]`
  - **Action:** Log in as Default sector, navigate to Certificates
  - **Expected:** 404 or redirect, feature not available
  - **Verify:** Log in as Maritime → Certificates accessible

- [ ] **Create certificate with expiry date** `[CRITICAL]`
  - **Action:** Certificates → "Create Certificate"
    - Name: "Lloyd's Register Class", Expiry: 2026-12-31, file: PDF
  - **Expected:** Certificate created, expiry date recorded
  - **Verify:** Certificate appears in list with countdown

- [ ] **Expiry notification at 30 days** `[HIGH]`
  - **Action:** Certificate expiring in 30 days
  - **Expected:** Admin receives email: "Certificate expiring in 30 days"
  - **Verify:** Email sent exactly at 30-day mark

- [ ] **Expiry notification at 14 days** `[MEDIUM]`
  - **Action:** Certificate expiring in 14 days
  - **Expected:** Escalated email: "Certificate expiring in 14 days - Action required"
  - **Verify:** Email sent to admin + manager

- [ ] **Expiry notification at 7 days** `[MEDIUM]`
  - **Action:** Certificate expiring in 7 days
  - **Expected:** Urgent email: "Certificate expires in 7 days"
  - **Verify:** Notification in-app shows red status

- [ ] **Expired certificate impacts health score** `[CRITICAL]`
  - **Action:** Certificate already past expiry date, view equipment health score
  - **Expected:** Health score shows "Certificate Expired" warning, overall score reduced
  - **Verify:** Health calculation includes expired certificate penalty

- [ ] **Compliance preset loaded for sector** `[CRITICAL]`
  - **Action:** Register with Maritime sector
  - **Expected:** Certificates preset auto-created (e.g., "Class Certificate", "Tonnage Certificate")
  - **Verify:** Presets visible in Certificates list, editable

- [ ] **Certificate PDF upload and storage** `[HIGH]`
  - **Action:** Create certificate, upload PDF (< 10MB)
  - **Expected:** PDF stored securely, can download from certificate detail
  - **Verify:** File accessible only to same-tenant users

- [ ] **Certificate edit (update expiry)** `[HIGH]`
  - **Action:** Certificate created, edit expiry date
  - **Expected:** Updated expiry saved, renewal date recalculated
  - **Verify:** Notification schedule updated

- [ ] **Certificate renewal workflow** `[MEDIUM]`
  - **Action:** Certificate near expiry, click "Request Renewal"
  - **Expected:** Renewal request created, assigned to admin, original cert marked "Pending Renewal"
  - **Verify:** Old cert hidden from active list until renewed

- [ ] **Certificate deletion (no compliance impact)** `[MEDIUM]`
  - **Action:** Delete non-critical certificate
  - **Expected:** Certificate deleted, health score updated, audit log shows deletion
  - **Verify:** Cannot delete if referenced by active WO

---

## 9. Email & Notifications (12+ scenarios)

### 9.1 Email Delivery & Notification Preferences

- [ ] **Welcome email on registration** `[CRITICAL]`
  - **Action:** Register with new email, check inbox
  - **Expected:** Welcome email received with login link, company name, next steps
  - **Verify:** Email from noreply@neryth.io, contains onboarding link

- [ ] **Email verification code sent** `[CRITICAL]`
  - **Action:** Register, verification code appears in email
  - **Expected:** Email contains 6-digit code, valid for 24 hours
  - **Verify:** Correct email address used, code works in app

- [ ] **WO assigned email to technician** `[CRITICAL]`
  - **Action:** MANAGER assigns WO to technician, tech has email=john@company.com
  - **Expected:** Email sent: "Work Order WO-001 assigned to you"
  - **Verify:** Email includes WO details, priority, deadline

- [ ] **WO completed email to creator + manager** `[CRITICAL]`
  - **Action:** Technician completes WO, both creator and manager have emails
  - **Expected:** Both receive email: "Work Order WO-001 completed and pending approval"
  - **Verify:** Email includes completion details, links to review

- [ ] **SLA warning email at 75%** `[HIGH]`
  - **Action:** HIGH priority WO approaching 75% of response SLA
  - **Expected:** Email to technician: "Work Order SLA at 75% - Please expedite"
  - **Verify:** Clear call-to-action, includes remaining time

- [ ] **SLA breach email at 100%** `[HIGH]`
  - **Action:** HIGH priority WO exceeds response SLA
  - **Expected:** Email to manager: "Work Order SLA Breached - Immediate Action"
  - **Verify:** Urgent tone, includes manager dashboard link

- [ ] **Certificate expiring email (30 days)** `[HIGH]`
  - **Action:** Certificate expiring in exactly 30 days
  - **Expected:** Email to admin: "Certificate expiring in 30 days"
  - **Verify:** Email includes certificate name, expiry date, renewal link

- [ ] **Notification preferences — toggle in-app/email** `[HIGH]`
  - **Action:** User Settings → Notifications → toggle "Email" off for WO assignments
  - **Expected:** Preference saved, no assignment emails sent (but in-app notification still shows)
  - **Verify:** Audit log shows preference change

- [ ] **Notification preferences — toggle off all** `[MEDIUM]`
  - **Action:** Toggle off "In-App" and "Email" for all notification types
  - **Expected:** No notifications sent, can be toggled back on
  - **Verify:** User receives no notifications despite events

- [ ] **In-app notification bell + unread count** `[CRITICAL]`
  - **Action:** Assign WO to user, observe top-right bell icon
  - **Expected:** Bell shows unread count badge, clicking opens notification drawer
  - **Verify:** Notifications listed with timestamps, can mark as read

- [ ] **Notification drawer shows 10 recent** `[HIGH]`
  - **Action:** Click notification bell
  - **Expected:** Drawer shows 10 most recent notifications, scrollable
  - **Verify:** Clicking notification links to relevant page (WO, certificate, etc.)

- [ ] **Email templates respect sector terminology** `[HIGH]`
  - **Action:** Maritime user assigned WO, check email
  - **Expected:** Email uses "Vessel" not "Equipment", "Mileage" not "Hours"
  - **Verify:** Email body respects sector terminology

---

## 10. Webhook & API (15+ scenarios)

### 10.1 Outgoing & Incoming Webhooks

- [ ] **Create outgoing webhook (URL + event + secret)** `[CRITICAL]`
  - **Action:** Admin → Settings → Webhooks → Create
    - URL: https://partner.com/hook
    - Events: ["WO_CREATED", "WO_COMPLETED"]
    - Secret: auto-generated
  - **Expected:** Webhook created, secret displayed once, cannot be retrieved again
  - **Verify:** Webhook appears in list with event count

- [ ] **Trigger event fires webhook with HMAC** `[CRITICAL]`
  - **Action:** Create WO → matches "WO_CREATED" event
  - **Expected:** POST sent to webhook URL with:
    - `X-Neryth-Signature: sha256=HMAC(body, secret)`
    - `X-Neryth-Timestamp: ISO8601`
    - JSON body with WO data
  - **Verify:** Webhook log shows success (200 status), delivery time

- [ ] **Webhook retry on failure (3x then stop)** `[HIGH]`
  - **Action:** Webhook URL returns 500 error
  - **Expected:** System retries at 5min, 15min, 1hour, then marks failed
  - **Verify:** Webhook log shows 4 attempts, final status FAILED

- [ ] **Webhook to private IP rejected (SSRF)** `[CRITICAL]`
  - **Action:** Try to create webhook to https://192.168.1.1/hook
  - **Expected:** 400 Bad Request: "SSRF detected - private IP not allowed"
  - **Verify:** Cannot save webhook with private/internal IP

- [ ] **Webhook signature validation (partner-side test)** `[MEDIUM]`
  - **Action:** Partner receives webhook, validates HMAC with secret
  - **Expected:** HMAC signature matches, payload untampered
  - **Verify:** Use HMAC-SHA256 with shared secret

- [ ] **Create API key (tenant-scoped)** `[CRITICAL]`
  - **Action:** User → Settings → API Keys → "Generate New Key"
  - **Expected:** Key generated (format: `neryth_live_XXXXX`), shown once
  - **Verify:** Key cannot be retrieved after closing dialog

- [ ] **API key from tenant A cannot access tenant B** `[CRITICAL]`
  - **Action:** Tenant A user gets API key, uses it to query Tenant B's WOs
    - `curl -H "Authorization: Bearer neryth_live_XXXXX" https://api.neryth.io/api/workorders?tenantId=TENANT_B`
  - **Expected:** 403 Forbidden: "CROSS_TENANT_ACCESS_DENIED"
  - **Verify:** API enforces tenant scope

- [ ] **Incoming webhook creates WO** `[CRITICAL]`
  - **Action:** POST to `/webhooks/incoming/{webhook-id}` with WO payload
  - **Expected:** WO created, status NEW, linked to webhook source
  - **Verify:** WO visible in system, can be assigned by manager

- [ ] **Incoming webhook with invalid JSON** `[HIGH]`
  - **Action:** POST `/webhooks/incoming/{webhook-id}` with malformed JSON
  - **Expected:** 400 Bad Request: "Invalid JSON"
  - **Verify:** No partial WO created

- [ ] **API rate limiting enforced** `[CRITICAL]`
  - **Action:** Make 100+ API requests within 1 minute
  - **Expected:** 101st request: 429 Too Many Requests: "Rate limit exceeded"
  - **Verify:** Rate limit resets after 1 hour

- [ ] **API rate limit shows remaining quota** `[HIGH]`
  - **Action:** Make API request, check response headers
  - **Expected:** Headers include `X-RateLimit-Remaining: 99`, `X-RateLimit-Reset: <timestamp>`
  - **Verify:** Client can track quota

- [ ] **Revoke API key** `[HIGH]`
  - **Action:** Settings → API Keys → Revoke key
  - **Expected:** Key revoked, next API call: 401 Unauthorized
  - **Verify:** Revoked key cannot be restored, must generate new key

- [ ] **API endpoint missing Authorization header** `[CRITICAL]`
  - **Action:** GET `/api/workorders` without Authorization header
  - **Expected:** 401 Unauthorized: "Missing Authorization header"
  - **Verify:** No auth → no access

- [ ] **API endpoint with invalid API key** `[CRITICAL]`
  - **Action:** GET `/api/workorders` with `Authorization: Bearer invalid_key`
  - **Expected:** 401 Unauthorized: "Invalid API key"
  - **Verify:** Invalid key rejected

- [ ] **Webhook event logging accessible** `[MEDIUM]`
  - **Action:** Admin → Webhooks → click webhook → view "Event Log"
  - **Expected:** List shows all triggered events with status, timestamp, payload
  - **Verify:** Can filter by event type, retry failed deliveries

---

## 11. Reporting & Export (8+ scenarios)

### 11.1 Report Generation & Delivery

- [ ] **Generate WO Summary report (PDF)** `[HIGH]`
  - **Action:** Reports → WO Summary, select date range, click "Generate PDF"
  - **Expected:** PDF generated with:
    - Total WOs, completion rate, average resolution time
    - By technician breakdown
    - By priority breakdown
  - **Verify:** PDF downloads, is readable, contains accurate data

- [ ] **Generate Cost Analysis report (Excel)** `[HIGH]`
  - **Action:** Reports → Cost Analysis, select year, click "Export Excel"
  - **Expected:** Excel file with:
    - WO counts by priority
    - Estimated labor costs
    - Materials costs (if tracked)
    - Trend analysis by month
  - **Verify:** Excel opens, formulas work, can be edited

- [ ] **CSV export of WO list** `[HIGH]`
  - **Action:** Work Orders → "Export as CSV"
  - **Expected:** CSV file with all WO columns (ID, Title, Status, Assignee, Created, etc.)
  - **Verify:** Can open in Excel, has proper headers

- [ ] **Scheduled report delivery (email)** `[MEDIUM]`
  - **Action:** Reports → Schedule Report
    - Weekly WO Summary
    - Every Monday at 8am
    - Recipients: manager@company.com
  - **Expected:** Report scheduled, first email sent on next Monday
  - **Verify:** Email contains report attachment

- [ ] **Large dataset report (10k records) — queue + email** `[MEDIUM]`
  - **Action:** Export WO list with 10,000+ records
  - **Expected:** "Report queued. You'll receive an email when ready."
  - **Verify:** Email arrives within 5 minutes with report link

- [ ] **Report respects tenant isolation** `[CRITICAL]`
  - **Action:** Tenant A generates report
  - **Expected:** Report contains only Tenant A data, cannot access Tenant B data
  - **Verify:** Verify by checking row count matches tenant's WO count

- [ ] **SLA Performance report** `[HIGH]`
  - **Action:** Reports → SLA Performance, select month
  - **Expected:** Shows % on-time, breach rate, by priority
  - **Verify:** Percentages accurate, colors indicate performance

- [ ] **Equipment Utilization report** `[MEDIUM]`
  - **Action:** Reports → Equipment Utilization
  - **Expected:** Shows equipment hours/mileage, PM intervals, upcoming maintenance
  - **Verify:** Data matches equipment counters in system

---

## 12. Sector Change (8+ scenarios)

### 12.1 Sector Switching & Data Migration

- [ ] **Change sector — features update** `[CRITICAL]`
  - **Action:** User in Default sector → ADMIN changes to Maritime → refresh
  - **Expected:** Certificates, Surveys pages now visible, "Mileage" label appears
  - **Verify:** Feature gate recalculated, sidebar updated

- [ ] **Change sector — terminology updates** `[CRITICAL]`
  - **Action:** Change from Maritime to Manufacturing
  - **Expected:** Dashboard shows "Machine Hours" instead of "Mileage"
  - **Verify:** All new WOs/equipment use manufacturing terminology

- [ ] **Change sector — existing data preserved** `[CRITICAL]`
  - **Action:** User has 10 WOs in Maritime, change to Manufacturing
  - **Expected:** All 10 WOs still exist, data intact
  - **Verify:** WO count unchanged, can still view/edit old WOs

- [ ] **Change sector — new facility types added** `[MEDIUM]`
  - **Action:** Change from Default to Aviation
  - **Expected:** Equipment facility types updated to include "Hangar", "Runway", etc.
  - **Verify:** Can create equipment with new facility types

- [ ] **Change sector — sidebar menu updates** `[HIGH]`
  - **Action:** Change from Maritime to Manufacturing, observe sidebar
  - **Expected:** "Surveys" menu item removed, manufacturing-specific items shown
  - **Verify:** Navigation reflects new sector

- [ ] **Change sector — compliance presets reloaded** `[MEDIUM]`
  - **Action:** Change from Default to Healthcare
  - **Expected:** Healthcare compliance presets loaded/available
  - **Verify:** New checklist templates for healthcare available

- [ ] **Change sector — equipment categories updated** `[MEDIUM]`
  - **Action:** Maritime user has "Vessel" category, change to Manufacturing
  - **Expected:** Categories updated to "Machine", "Line", etc.
  - **Verify:** Old "Vessel" data preserved, new equipment uses new categories

- [ ] **Change from Maritime to Default — cert/survey hidden but data preserved** `[CRITICAL]`
  - **Action:** Maritime user with 5 certificates, change to Default sector
  - **Expected:** Certificates page hidden (404), but data retained in DB
  - **Verify:** Change back to Maritime → certificates reappear with all data

---

## 13. Security & Input Validation (20+ scenarios)

### 13.1 Injection & XSS Prevention

- [ ] **SQL injection in search field** `[CRITICAL]`
  - **Action:** Search WOs with: `'; DROP TABLE workorders; --`
  - **Expected:** Treated as literal text, no SQL injection, results show 0 matches
  - **Verify:** workorders table still exists, no error

- [ ] **XSS in WO title** `[CRITICAL]`
  - **Action:** Create WO with title: `<img src=x onerror="alert('XSS')">`
  - **Expected:** Title stored as plain text, no JavaScript executes
  - **Verify:** View WO detail → no alert, HTML escaped

- [ ] **XSS in WO description** `[CRITICAL]`
  - **Action:** Create WO with description: `<script>alert('XSS')</script>`
  - **Expected:** Script stored as text, not executed
  - **Verify:** View WO → no alert, script shown as escaped text

- [ ] **XSS in note/comment field** `[HIGH]`
  - **Action:** Add note to WO: `<svg onload="alert('XSS')">`
  - **Expected:** SVG stored as text, no load event
  - **Verify:** Rendered as escaped HTML, no popup

- [ ] **CSRF attack without CSRF token** `[CRITICAL]`
  - **Action:** Attacker crafts form (no CSRF token), tricks user into submitting
  - **Expected:** Request rejected: 403 Forbidden
  - **Verify:** Can only submit forms with valid CSRF token

- [ ] **JWT expired — refresh flow** `[CRITICAL]`
  - **Action:** JWT expires (e.g., after 1 hour), make API call
  - **Expected:** 401 Unauthorized, app attempts refresh using refresh token
  - **Verify:** If refresh successful → continue; if not → logout

- [ ] **JWT tampered** `[CRITICAL]`
  - **Action:** Modify JWT payload (change role to ADMIN), send request
  - **Expected:** 401 Unauthorized, token signature verification fails
  - **Verify:** No privilege escalation, session invalidated

- [ ] **Brute force login — lockout** `[CRITICAL]`
  - **Action:** Attempt login 6+ times with wrong password
  - **Expected:** Account locked: "Too many attempts. Try again in 15 minutes."
  - **Verify:** Lockout enforced, can unlock via email or password reset

- [ ] **Brute force API login — rate limit** `[HIGH]`
  - **Action:** POST to `/auth/login` 20+ times rapidly
  - **Expected:** 429 Too Many Requests after threshold
  - **Verify:** IP-based rate limiting, resets after cooldown

- [ ] **Access API without auth** `[CRITICAL]`
  - **Action:** GET `/api/workorders` without Bearer token
  - **Expected:** 401 Unauthorized: "Authorization required"
  - **Verify:** Anonymous access blocked for all protected endpoints

- [ ] **Tenant A cannot access Tenant B data** `[CRITICAL]`
  - **Action:** Tenant A user queries `/api/workorders?tenantId=TENANT_B_ID`
  - **Expected:** 403 Forbidden, error: "CROSS_TENANT_ACCESS_DENIED"
  - **Verify:** Tenant isolation enforced at middleware level

- [ ] **File upload > 10MB rejected** `[CRITICAL]`
  - **Action:** Try to upload 15MB file to certificate PDF field
  - **Expected:** 413 Payload Too Large: "File exceeds 10MB limit"
  - **Verify:** Upload blocked before processing

- [ ] **File upload non-image to photo field** `[CRITICAL]`
  - **Action:** Try to upload Excel file to photo field
  - **Expected:** 400 Bad Request: "Only JPG, PNG, WebP allowed"
  - **Verify:** File type validated on server (not just client)

- [ ] **Audit log cannot be edited** `[CRITICAL]`
  - **Action:** Try to PATCH an audit log entry via API
  - **Expected:** 403 Forbidden: "Audit log is immutable"
  - **Verify:** Audit log read-only, cannot be modified

- [ ] **Audit log cannot be deleted** `[CRITICAL]`
  - **Action:** Try to DELETE audit log entry
  - **Expected:** 403 Forbidden
  - **Verify:** Audit trail preserved forever

- [ ] **Webhook URL with private IP rejected** `[CRITICAL]`
  - **Action:** Create webhook with URL: http://127.0.0.1/hook
  - **Expected:** 400 Bad Request: "SSRF detected"
  - **Verify:** Cannot create webhook with internal IPs (10.*, 172.*, 192.*)

- [ ] **API key cross-tenant access** `[CRITICAL]`
  - **Action:** Tenant A's API key used to access Tenant B via API
  - **Expected:** 403 Forbidden
  - **Verify:** API key scoped to tenant, cannot cross tenants

- [ ] **Password reset token expiry** `[HIGH]`
  - **Action:** Request password reset, wait 24+ hours, try to use token
  - **Expected:** 400 Bad Request: "Token expired"
  - **Verify:** Token valid for only 1 hour

- [ ] **Password reset token one-time use** `[HIGH]`
  - **Action:** Use password reset token once, try to use again
  - **Expected:** 400 Bad Request: "Token already used"
  - **Verify:** Each reset requires new token

- [ ] **Sensitive data not logged** `[HIGH]`
  - **Action:** Check audit/error logs for passwords, API keys, tokens
  - **Expected:** No passwords, keys, or tokens visible in logs
  - **Verify:** Logs only contain data necessary for debugging, sanitized

---

## 14. Tenant Isolation (10+ scenarios)

### 14.1 Multi-Tenant Data Separation

- [ ] **Create 2 tenants (via Admin)** `[HIGH]`
  - **Action:** Admin panel → Create Tenant
    - Tenant A: "Acme Corp"
    - Tenant B: "Widget Inc"
  - **Expected:** Both tenants created, separate databases/schema
  - **Verify:** Each tenant has isolated data

- [ ] **Tenant A cannot see Tenant B work orders** `[CRITICAL]`
  - **Action:** Tenant A user queries `/api/workorders`, verify no Tenant B WOs
  - **Expected:** Result set contains 0 Tenant B WOs
  - **Verify:** Query includes tenantId filter at database level

- [ ] **Tenant A cannot see Tenant B equipment** `[CRITICAL]`
  - **Action:** Tenant A user queries `/api/equipment`
  - **Expected:** Only Tenant A equipment returned
  - **Verify:** equipmentList.every(e => e.tenantId === TENANT_A_ID)

- [ ] **Tenant A cannot see Tenant B users** `[CRITICAL]`
  - **Action:** Tenant A user queries `/api/users`
  - **Expected:** Only Tenant A users returned
  - **Verify:** userList.every(u => u.tenantId === TENANT_A_ID)

- [ ] **Tenant A QR code scanned by Tenant B user** `[CRITICAL]`
  - **Action:** Tenant A equipment has QR code, Tenant B user scans it
  - **Expected:** 403 Forbidden: "Equipment not found" (implies cross-tenant denial)
  - **Verify:** Cannot create WO from Tenant A equipment

- [ ] **Tenant A API key used to access Tenant B data** `[CRITICAL]`
  - **Action:** Tenant A API key → GET `/api/workorders` with Tenant B data
  - **Expected:** 403 Forbidden: "Cross-tenant access denied"
  - **Verify:** API enforces tenant scope

- [ ] **File storage — tenant-prefixed paths** `[MEDIUM]`
  - **Action:** Upload file in Tenant A, inspect storage path
  - **Expected:** Path like `/storage/tenant-A-UUID/certificates/file.pdf`
  - **Verify:** Tenant B cannot access Tenant A files via direct URL

- [ ] **Redis — tenant-prefixed keys** `[MEDIUM]`
  - **Action:** Inspect Redis for session/cache keys
  - **Expected:** Keys like `cache:tenant-A-UUID:workorder:123`
  - **Verify:** Cross-tenant cache misses impossible

- [ ] **Database schema isolates tenants** `[HIGH]`
  - **Action:** Check database schema, verify tenantId indexed on all tables
  - **Expected:** All queries filtered by tenantId, foreign keys preserve tenant scope
  - **Verify:** No query returns cross-tenant data

- [ ] **Middleware enforces tenant context** `[CRITICAL]`
  - **Action:** Verify tenantResolver middleware in all request handlers
  - **Expected:** req.tenantId extracted from JWT, passed to all services
  - **Verify:** All database calls use `req.tenantPrisma` (tenant-scoped client)

---

## 15. Maritime Regression Test Suite (10+ scenarios)

### 15.1 Maritime-Specific Features

- [ ] **Maritime login — full dashboard accessible** `[CRITICAL]`
  - **Action:** Log in with Maritime tenant account
  - **Expected:** Dashboard loads, all maritime modules accessible
  - **Verify:** No errors in console, all widgets render

- [ ] **All maritime modules in sidebar** `[CRITICAL]`
  - **Action:** Observe sidebar for Maritime user
  - **Expected:** Shows: Work Orders, Equipment, Fleet, Certificates, Surveys, BOM, Reports, Settings
  - **Verify:** No missing modules, all clickable

- [ ] **Certificate CRUD operations** `[CRITICAL]`
  - **Action:** Create → Read → Update → Delete a certificate
  - **Expected:** All operations succeed, data persisted
  - **Verify:** Audit log shows all changes

- [ ] **Survey CRUD operations** `[CRITICAL]`
  - **Action:** Create → Read → Update → Delete a survey
  - **Expected:** All operations succeed
  - **Verify:** Survey linked to vessel, cannot delete if active WO references it

- [ ] **Fleet dashboard** `[CRITICAL]`
  - **Action:** Navigate to Fleet Dashboard
  - **Expected:** Shows all vessels with status, upcoming maintenance, health score
  - **Verify:** Data accurate, widgets interactive

- [ ] **Running hours entry for maritime** `[CRITICAL]`
  - **Action:** Enter mileage (nautical miles) for vessel
  - **Expected:** Labeled "Mileage (nm)", validates positive numbers
  - **Verify:** PM triggers calculated correctly

- [ ] **BOM management** `[CRITICAL]`
  - **Action:** Create Bill of Materials for vessel maintenance
  - **Expected:** Can add parts, quantities, costs, track inventory
  - **Verify:** WOs can reference BOM, cost calculations include BOM

- [ ] **Health score calculation** `[CRITICAL]`
  - **Action:** Health score = (100 - certificate_expiry_penalty - maintenance_overdue_penalty - ...)
  - **Expected:** Score shows correct calculation
  - **Verify:** Expired cert = -20 points, overdue PM = -10 points, etc.

- [ ] **Maritime-specific ranks visible** `[HIGH]`
  - **Action:** User list shows maritime ranks (Captain, Chief Engineer, etc.)
  - **Expected:** Rank field present and editable
  - **Verify:** Rank used in organizational hierarchy

- [ ] **Maritime compliance presets loaded** `[HIGH]`
  - **Action:** Checklist templates show maritime presets
  - **Expected:** "Pre-arrival Inspection", "Annual Class Survey", etc. available
  - **Verify:** Can be cloned and customized

---

## 16. Edge Cases & Error Handling (15+ scenarios)

### 16.1 Boundary Conditions & Recovery

- [ ] **Disabled feature URL direct access redirects** `[HIGH]`
  - **Action:** Default sector user types `/certificates` in browser
  - **Expected:** 404 or redirect to `/dashboard`
  - **Verify:** Page cannot be accessed, error message shown

- [ ] **Technician tries to complete another's WO** `[CRITICAL]`
  - **Action:** Tech A views Tech B's WO, clicks "Complete"
  - **Expected:** 403 Forbidden: "Not assigned to this work order"
  - **Verify:** Button hidden or disabled for non-assignee

- [ ] **Running hours decrease attempt** `[CRITICAL]`
  - **Action:** Equipment last reading 1000h, try to enter 950h
  - **Expected:** Validation error: "Cannot decrease running hours"
  - **Verify:** Submit button disabled, clear error message

- [ ] **Last admin self-delete blocked** `[CRITICAL]`
  - **Action:** Only admin in tenant clicks "Delete User" on self
  - **Expected:** 409 Conflict: "Cannot delete last admin"
  - **Verify:** Button disabled or hidden with explanation

- [ ] **Concurrent counter update conflict** `[HIGH]`
  - **Action:** Two technicians simultaneously enter running hours for same equipment
  - **Expected:** First succeeds, second: 409 Conflict: "Data changed, please refresh"
  - **Verify:** Optimistic locking prevents race condition

- [ ] **Sector change with active WOs** `[MEDIUM]`
  - **Action:** Equipment has active WO, sector changed
  - **Expected:** WO data preserved, can still be completed in new sector
  - **Verify:** No data loss, audit trail shows sector change

- [ ] **JWT expired during long form fill** `[MEDIUM]`
  - **Action:** User fills form for 2+ hours, JWT expires during fill
  - **Expected:** On submit: auto-refresh token, form saves successfully
  - **Verify:** No data loss, user continues seamlessly

- [ ] **Large file upload (50MB)** `[CRITICAL]`
  - **Action:** Try to upload 50MB file to certificate field
  - **Expected:** 413 Payload Too Large: "Max file size 10MB"
  - **Verify:** Upload rejected before server processing

- [ ] **Empty checklist submit** `[CRITICAL]`
  - **Action:** WO has checklist, try to submit without filling any fields
  - **Expected:** Validation error: "Required fields: [list]"
  - **Verify:** Cannot mark WO as complete without checklist filled

- [ ] **Webhook endpoint down — retry strategy** `[HIGH]`
  - **Action:** Webhook URL endpoint is offline, WO triggers event
  - **Expected:** System retries 3x at intervals (5min, 15min, 1hour), then marks FAILED
  - **Verify:** Webhook log shows all attempts, admin can manually retry

- [ ] **API rate limit exceeded** `[CRITICAL]`
  - **Action:** Make 101 API calls within 1 minute
  - **Expected:** 429 Too Many Requests: "Rate limit exceeded (100/min)"
  - **Verify:** Rate limit header shows reset time

- [ ] **Invalid sector key in registration** `[CRITICAL]`
  - **Action:** POST `/auth/register` with `sectorKey: "nonexistent"`
  - **Expected:** 400 Bad Request: "Sector not found"
  - **Verify:** Cannot register with invalid sector

- [ ] **Duplicate email registration** `[MEDIUM]`
  - **Action:** Register with email already in database
  - **Expected:** 409 Conflict: "Email already registered"
  - **Verify:** Cannot create second account with same email

- [ ] **SLA escalation with no manager assigned** `[HIGH]`
  - **Action:** WO breaches SLA, department has no manager
  - **Expected:** Escalation notification sent to ADMIN instead
  - **Verify:** Email/notification delivered to fallback recipient

- [ ] **Extreme data volume (1M+ work orders)** `[LOW]`
  - **Action:** System with 1M+ WOs, load list view
  - **Expected:** Pagination/virtualization prevents hang, loads in <2sec
  - **Verify:** No N+1 queries, indexing optimized

---

## Test Execution Checklist

Use this section to track your overall test progress:

### Phase 1: Registration & Onboarding (15 scenarios)
- [ ] All 15 scenarios completed

### Phase 2: RBAC & Roles (25 scenarios)
- [ ] All 25 scenarios completed

### Phase 3: Feature Gating (20 scenarios)
- [ ] All 20 scenarios completed

### Phase 4: Work Order Lifecycle (15 scenarios)
- [ ] All 15 scenarios completed

### Phase 5: Checklist Builder (15 scenarios)
- [ ] All 15 scenarios completed

### Phase 6: Running Hours / Mileage (10 scenarios)
- [ ] All 10 scenarios completed

### Phase 7: SLA Management (12 scenarios)
- [ ] All 12 scenarios completed

### Phase 8: Certificate & Compliance (10 scenarios)
- [ ] All 10 scenarios completed

### Phase 9: Email & Notifications (12 scenarios)
- [ ] All 12 scenarios completed

### Phase 10: Webhook & API (15 scenarios)
- [ ] All 15 scenarios completed

### Phase 11: Reporting & Export (8 scenarios)
- [ ] All 8 scenarios completed

### Phase 12: Sector Change (8 scenarios)
- [ ] All 8 scenarios completed

### Phase 13: Security & Input Validation (20 scenarios)
- [ ] All 20 scenarios completed

### Phase 14: Tenant Isolation (10 scenarios)
- [ ] All 10 scenarios completed

### Phase 15: Maritime Regression (10 scenarios)
- [ ] All 10 scenarios completed

### Phase 16: Edge Cases & Error Handling (15 scenarios)
- [ ] All 15 scenarios completed

---

## Summary

**Total Scenarios:** 200+
**CRITICAL Scenarios:** 65+
**HIGH Scenarios:** 75+
**MEDIUM Scenarios:** 40+
**LOW Scenarios:** 20+

**Success Criteria:**
- [ ] All CRITICAL scenarios PASS (blocker for release)
- [ ] All HIGH scenarios PASS (blocker for feature merge)
- [ ] All MEDIUM scenarios PASS (should pass in release cycle)
- [ ] All LOW scenarios PASS (nice-to-have)

**Test Environment:**
- Browser: Chrome/Safari/Firefox (latest)
- Device: Desktop + Mobile (iOS/Android)
- Network: Stable + simulate latency
- Database: PostgreSQL (staging)
- Email: Mailhog (test inbox)

**Notes for Kaan:**
- Run tests in order (Phases 1-16)
- Document any failures with screenshots
- Retest after bug fixes
- Mark completions as you go
- Communication: Note any blockers immediately

Good luck with testing! 🚀

---

**Document Maintained By:** Neryth V5 QA Team
**Last Review:** 2026-04-08
**Next Update:** Post-Phase 5 Implementation
