# NERYTH — Comprehensive Implementation Plan

**Date:** April 7, 2026
**Version:** 1.0
**Total Issues:** 175 (3 Critical, 38 High, 102 Medium, 32 Low)
**Estimated Effort:** 18–24 working days

---

## Scope Exclusions

- **AI Predictive Maintenance** — premature for current market stage
- **Offline-first mobile** — not targeting ships at sea yet
- **God mode audit visibility to tenants** — God mode is invisible by design; no tenant should ever see it

---

## Execution Methodology (Applied Per Phase)

Every phase follows this strict cycle:

1. Fix all bugs in the phase
2. Verify no new bugs were introduced (`tsc --noEmit` + `vitest run`)
3. If new bugs found → fix them immediately before proceeding
4. Plan each implementation item in detail
5. Implement the planned changes
6. Verify no new bugs were introduced again
7. Check UI/UX consistency (both themes, responsive)
8. Run full test suite
9. Security and abuse-vector review

**NEVER skip a gate. NEVER start the next phase before the current gate passes.**

---

## Issue Summary

| Area | Critical | High | Medium | Low | Total |
|------|----------|------|--------|-----|-------|
| Backend | 2 | 6 | 8 | 5 | 21 |
| Frontend UI/UX | 0 | 15 | 56 | 24 | 95 |
| God Dashboard | 1 | 17 | 38 | 3 | 59 |
| **TOTAL** | **3** | **38** | **102** | **32** | **175** |

---

# Phase 1 — Critical & High Backend Bug Fixes

**Priority:** Highest. Security and data integrity. Must be resolved before any feature work.

## 1.1 CRITICAL: SQL Injection Risk in Tenant Context

- **File:** `backend/src/config/tenantPrisma.ts` (lines 250, 273)
- **Issue:** `$executeRawUnsafe` with string interpolation for companyId. Even though UUID validation exists, parameterized queries are the only safe pattern.
- **Current code:**
  ```typescript
  await prisma.$executeRawUnsafe(`SELECT set_tenant_context('${companyId}')`)
  ```
- **Fix:** Replace with tagged template literal:
  ```typescript
  await prisma.$executeRaw`SELECT set_tenant_context(${companyId})`
  ```
- **Verification:** Unit test with malicious companyId strings. Confirm parameterized query in Prisma query log.
- **Security check:** Grep entire codebase for `$executeRawUnsafe` — there should be ZERO remaining.

## 1.2 CRITICAL: Insecure File Naming (Math.random)

- **File:** `backend/src/routes/manuals.ts` (line 18)
- **Issue:** `Math.random() * 1E9` for file naming is predictable and collision-prone.
- **Current code:**
  ```typescript
  const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
  ```
- **Fix:**
  ```typescript
  import crypto from 'crypto';
  const uniqueSuffix = Date.now() + '-' + crypto.randomUUID();
  ```
- **Verification:** Generate 10,000 filenames, confirm zero collisions. Grep codebase for all `Math.random` usages — replace any used for security/uniqueness purposes.

## 1.3 HIGH: Unimplemented Grace Period Tracking

- **File:** `backend/src/services/planService.ts` (line 156)
- **Issue:** `gracePeriodEndsAt: null` with TODO comment — feature never implemented.
- **Fix:** Either implement grace period calculation based on plan subscription date + configured grace days, OR remove the field entirely if not needed for MVP.
- **Decision required:** Define grace period business rules (how many days, what happens when expired).

## 1.4 HIGH: Unconfigured SMTP Provider

- **File:** `backend/src/config/email.ts` (line 14)
- **Issue:** TODO comment indicates SMTP not configured for production.
- **Fix:**
  1. Configure production SMTP provider (Resend, SendGrid, or AWS SES)
  2. Add environment variables: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`
  3. Add health check endpoint: `GET /api/health/email`
  4. Implement email queue with retry logic (at least 3 retries with exponential backoff)
- **Verification:** Send test email through each template (welcome, password reset, device alert). Monitor delivery rates.

## 1.5 HIGH: Missing Pagination Bounds in godDashboard Routes

- **File:** `backend/src/routes/godDashboard.ts` (lines 149-150, 499-500, 663-664)
- **Also:** `backend/src/routes/feedback.ts` (lines 71-72), `backend/src/routes/adminAnalytics.ts` (lines 267, 325)
- **Issue:** `page` and `pageSize` parsed without bounds, unlike `admin.ts` which properly clamps.
- **Fix:** Apply same pattern as admin.ts to ALL endpoints:
  ```typescript
  const page = Math.max(1, Math.min(10000, parseInt(req.query.page as string) || 1));
  const pageSize = Math.max(1, Math.min(100, parseInt(req.query.pageSize as string) || 20));
  ```
- **Verification:** Test with `page=-1`, `page=999999`, `pageSize=0`, `pageSize=10000`.

## 1.6 HIGH: Unsafe QR Width Parameter

- **File:** `backend/src/routes/qrCodes.ts` (line 72)
- **Issue:** `Number(width)` accepts any value — negative, extremely large, or NaN.
- **Fix:**
  ```typescript
  const safeWidth = Math.max(50, Math.min(2000, Number(width) || 200));
  ```
- **Verification:** Test with `width=-1`, `width=99999`, `width=abc`, `width=0`.

## 1.7 HIGH: Webhook SSRF Risk

- **File:** `backend/src/routes/webhooks.ts` (lines 91-96)
- **Issue:** URL validation only checks protocol but allows localhost/internal IPs.
- **Fix:** Create utility `isPublicUrl(url: string): boolean` that blocks:
  - `127.0.0.0/8` (loopback)
  - `10.0.0.0/8` (private)
  - `172.16.0.0/12` (private)
  - `192.168.0.0/16` (private)
  - `169.254.0.0/16` (link-local / AWS metadata)
  - `localhost`, `0.0.0.0`
  - Resolve DNS before checking (to catch DNS rebinding with private IPs)
- **Security check:** Test with `http://127.0.0.1`, `http://localhost`, `http://169.254.169.254/latest/meta-data/`.

## 1.8 HIGH: Silent Error Swallowing in Branding Routes

- **File:** `backend/src/routes/branding.ts` (12 catch blocks)
- **Issue:** Storage failures only log warnings but never propagate to response. User thinks upload succeeded when it failed.
- **Fix:** For critical operations (upload, delete primary asset): propagate error with 500 status. For non-critical (cleanup of old file after successful replacement): keep warn-only.
- **Verification:** Simulate storage failure (e.g., mock storage to throw), confirm user gets error response.

### Phase 1 Gate Checklist

- [ ] All 8 fixes implemented and tested
- [ ] `cd backend && npx tsc --noEmit` passes
- [ ] `cd backend && npx vitest run` passes (all existing tests)
- [ ] Manual test of each fixed endpoint with valid + invalid inputs
- [ ] No new TODO/FIXME introduced
- [ ] `grep -r '$executeRawUnsafe' backend/src/` returns zero results
- [ ] `grep -r 'Math.random' backend/src/` — only in non-security contexts
- [ ] Security review of each fix for bypass vectors

---

# Phase 2 — Medium & Low Backend Bug Fixes

**Priority:** Code quality and robustness. Less urgent but prevents future issues.

## 2.1 Standardize Error Response Format

- **Issue:** Mixed formats across routes: `{ success: false, error: msg }` vs `{ error: msg }` vs plain string.
- **Files affected:** `qrCodes.ts`, `admin.ts:787,798`, `documents.ts`, and others.
- **Fix:** Create shared utility functions:
  ```typescript
  // backend/src/utils/response.ts
  export function errorResponse(res: Response, status: number, message: string, code?: string) {
    return res.status(status).json({ success: false, error: { code: code || 'ERROR', message } });
  }
  export function successResponse(res: Response, data?: any) {
    return res.status(200).json({ success: true, data });
  }
  ```
- **Action:** Replace ALL `res.status().json()` error calls across every route file to use `errorResponse()`.
- **Verification:** Grep for `res.status(4` and `res.status(5` — every match should use `errorResponse()`.

## 2.2 API Key Validation Gaps

- **File:** `backend/src/routes/apiKeys.ts`
- **Fix 1:** Validate `permissions` array items individually against allowed enum values before filtering.
- **Fix 2:** Add upper bound for `rateLimit`: `Math.max(1, Math.min(10000, Number(rateLimit) || 1000))`.
- **Verification:** Test with `permissions: ['INVALID', 'READ']`, `rateLimit: 999999`.

## 2.3 Soft Delete Not Enforced on Update

- **File:** `backend/src/config/tenantPrisma.ts` (lines 139-157)
- **Issue:** `update` method verifies tenant but doesn't prevent updating soft-deleted records.
- **Fix:** Add `deletedAt: null` to the where clause in the update extension:
  ```typescript
  where: { ...args.where, deletedAt: null }
  ```
- **Caveat:** Only apply to models that have `deletedAt` field. Check schema first.

## 2.4 Standardize Logger Context

- **Issue:** Some `logger.error` calls include request context, others are bare strings.
- **Fix:** All `logger.error` calls must include: `{ error, userId: req.user?.id, path: req.path, method: req.method }`.
- **Action:** Find and replace across all route files. Create helper if needed:
  ```typescript
  function logContext(req: Request) {
    return { userId: (req as any).user?.id, path: req.path, method: req.method };
  }
  ```

## 2.5 Documents Route Error Specificity

- **File:** `backend/src/routes/documents.ts` (line 93)
- **Fix:** Replace generic `"Failed to fetch document"` with error details in logger call.

### Phase 2 Gate Checklist

- [ ] All fixes implemented
- [ ] `cd backend && npx tsc --noEmit` passes
- [ ] `cd backend && npx vitest run` passes
- [ ] Error response format audit: `grep -r 'res.status(' backend/src/routes/` — all use errorResponse/successResponse
- [ ] No bare `logger.error('string only')` calls remain

---

# Phase 3 — Frontend Accessibility & Critical UI Fixes

**Priority:** WCAG 2.1 AA compliance. Legal risk and professional quality requirement.

## 3.1 Modal Focus Trap (WCAG 2.4.3)

- **File:** `frontend/src/components/Modal.tsx`
- **Issue:** Tab focus escapes modal to background. Focus not returned after close.
- **Fix:**
  1. On open: save reference to trigger element, set `inert` attribute on background content
  2. Trap Tab/Shift+Tab within modal's focusable elements
  3. On close: remove `inert`, return focus to saved trigger element
  4. Handle Escape key to close
- **Implementation option:** Use `@headlessui/react` Dialog or implement custom focus trap hook.
- **Test:** Open modal → press Tab repeatedly → focus must cycle within modal only. Press Escape → modal closes, focus returns to trigger.

## 3.2 Missing aria-labels on Interactive Elements

| File | Element | Required aria-label |
|------|---------|-------------------|
| `NotificationBell.tsx` (line 113) | Bell icon button | `aria-label="Open notifications"` |
| `FileUpload.tsx` (lines 165-171) | Download/delete buttons | `aria-label="Download file"` / `aria-label="Delete file"` |
| `SearchInput.tsx` (lines 14-19) | Search input | `aria-label="Search"` |
| `DataTable.tsx` (lines 111-140) | Sortable headers | `aria-sort="ascending/descending/none"` |
| `NotificationBell.tsx` (lines 175-243) | Notification list | `aria-live="polite"` on container |
| `Modal.tsx` (line 70) | Close button | Change `title` to `aria-label="Close dialog"` |

## 3.3 Form Label Association (WCAG 1.3.1)

- **File:** `frontend/src/components/ui/FormInput.tsx`
- **Fix:**
  1. Generate unique ID for each input: `const inputId = id || useId()`
  2. Add `htmlFor={inputId}` on label element
  3. Add `id={inputId}` on input element
  4. Add `aria-invalid={!!error}` when validation fails
  5. Add `aria-describedby={errorId}` linking to error message element

## 3.4 Keyboard Navigation for Tabs and Tables

- **File:** `frontend/src/pages/Settings.tsx` (tabs)
  - Convert tab `div`/`span` elements to `<button>` with `role="tab"`
  - Add `aria-selected="true/false"` on each tab
  - Support Arrow Left/Right to move between tabs
- **File:** `frontend/src/components/DataTable.tsx` (sortable headers)
  - Add `role="columnheader"` and `tabIndex={0}` to sortable headers
  - Add Enter/Space key handler to trigger sort
  - Add `aria-sort` attribute reflecting current sort state

## 3.5 Button Loading State Implementation

- **File:** `frontend/src/components/ui/button.tsx`
- **Issue:** `loading` prop is accepted but never used — no spinner, no disabled state.
- **Fix:**
  ```tsx
  {loading && <Spinner className="w-4 h-4 mr-2 animate-spin" />}
  {children}
  // Also: disabled={disabled || loading}, aria-busy={loading}
  ```
- **Apply to all forms:** Login, Register, WorkOrders, MyAccount, Onboarding.

## 3.6 Double-Submit Prevention

- **Files:** `Login.tsx`, `Register.tsx`, `WorkOrders.tsx`, `MyAccount.tsx`, all form modals
- **Fix:** Every form submit button must:
  1. Accept `loading` state from mutation (`isPending` from useMutation)
  2. Set `disabled={isPending}` on button
  3. Show spinner while pending
  4. Re-enable on success/error

## 3.7 Missing Error States on Pages

- **Files:** `Facilities.tsx`, `FacilityDetail.tsx`, `Inventory.tsx`, `Maintenance.tsx`, `Personnel.tsx`, `Suppliers.tsx`
- **Fix:** Every page using `useQuery` must handle `isError`:
  ```tsx
  if (isError) return <ErrorState message="Failed to load data" onRetry={refetch} />;
  ```
- **Create:** `<ErrorState />` component with retry button if it doesn't exist.

### Phase 3 Gate Checklist

- [ ] Tab through every modal — focus never escapes
- [ ] Screen reader test: navigate Login, Dashboard, WorkOrders, Settings with VoiceOver/NVDA
- [ ] All forms prevent double-submit (test by clicking rapidly)
- [ ] Error states visible on API failure (test with network disconnect)
- [ ] `cd frontend && npx tsc --noEmit` passes
- [ ] `cd frontend && npm run build` succeeds with zero warnings

---

# Phase 4 — Frontend UI/UX Improvements

**Priority:** User experience quality. Polish for professional deployment.

## 4.1 Create Unified Loading Skeleton Component

- **Issue:** 3+ different skeleton implementations (Dashboard, FleetDashboard, MyAccount).
- **Fix:** Create `frontend/src/components/ui/Skeleton.tsx`:
  ```tsx
  interface SkeletonProps {
    variant: 'text' | 'card' | 'table-row' | 'stat' | 'circle';
    width?: string;
    height?: string;
    count?: number;
  }
  ```
- Replace all inline skeleton divs with `<Skeleton />` component.

## 4.2 Form Validation UX Overhaul

1. **Real-time inline validation:** Show errors on blur, clear on valid input
2. **Password strength indicator:** Create `<PasswordStrength />` component for Register and MyAccount
3. **Password confirmation match:** Real-time indicator (checkmark/X) as user types
4. **Subdomain availability:** Show spinner during API check in Register
5. **Character counter:** Add to all `<Textarea />` components, show `{current}/{max}`
6. **Autofocus first field:** Add `autoFocus` to first input in Onboarding, Register, all modals
7. **Unsaved changes warning:**
   - Listen to `beforeunload` event when form is dirty
   - Block in-app navigation with custom prompt (React Router `useBlocker`)

## 4.3 Design System Color Consistency

- **Issue:** 60+ hardcoded hex/rgba colors across Login, Register, Onboarding, HintButton, NotificationBell.
- **Action:**
  1. Grep for all hardcoded colors: `grep -rn '#[0-9a-fA-F]\{3,8\}' frontend/src/` and `grep -rn 'rgba\?' frontend/src/`
  2. Map each to the nearest CSS variable: `--n-bg`, `--n-surface`, `--n-text`, `--n-muted`, `--n-accent`, etc.
  3. Replace every hardcoded color with `var(--n-*)` or Tailwind class
  4. Test in both light and dark themes
- **Key files:** `Login.tsx`, `Register.tsx`, `Onboarding.tsx`, `HintButton.tsx`, `NotificationBell.tsx`, `StatCard.tsx`

## 4.4 Responsive Design Fixes

| Area | Fix |
|------|-----|
| DataTable | Add `overflow-x-auto` wrapper. Abbreviate column headers on `<768px`. Hide low-priority columns on mobile. |
| WorkOrders filters | Stack search + filter bar vertically on `<640px` with `flex-col` |
| Dashboard bento | Verify grid reflows at 768px. Test 375px (iPhone SE) layout. |
| InlineEdit | Add touch-friendly edit button visible on mobile (not hover-only pencil icon) |

## 4.5 Breadcrumb & Navigation

1. **WorkOrderDetail / FacilityDetail:** Add breadcrumbs showing entity name, not raw UUID
2. **Breadcrumbs component:** Accept optional `resolveLabel` prop to convert dynamic IDs to names
3. **Skip-to-content link:** Add hidden skip link as first focusable element in layout

## 4.6 Context-Aware Empty States

- Every list page: differentiate "no items exist" vs "no items match your filter"
- Pattern:
  ```tsx
  if (data.length === 0 && hasActiveFilters) return <EmptyState message="No results match your filters" action="Clear filters" />;
  if (data.length === 0) return <EmptyState message="No work orders yet" action="Create your first work order" />;
  ```

## 4.7 Pagination UI Enhancement

- **File:** `frontend/src/components/DataTable.tsx`
- Add "Page X of Y" text indicator
- Add per-page size selector: 10 / 25 / 50
- Show total record count: "Showing 1-10 of 342 records"

## 4.8 Tooltip System Standardization

- Standardize on single `<Tooltip>` component
- Wrap every icon-only button: `<Tooltip content="Delete"><IconButton>...</IconButton></Tooltip>`
- Either remove `HintButton` or merge its functionality into `Tooltip`

## 4.9 Color Contrast Audit (WCAG 1.4.3)

- Audit `--n-muted` color against all backgrounds (min 4.5:1 for normal text)
- Fix `NotificationBell` text: `rgba(127,147,166,0.55)` is too faint
- Specify explicit focus ring color matching theme: `focus-visible:ring-[var(--n-accent)]`
- Run automated contrast check on all color variable combinations

## 4.10 Notification System Polish

1. Add staggered entrance animation for notification items
2. Debounce the 15-second auto-refetch to prevent UI flicker
3. Add `aria-live="polite"` region for new notification announcements
4. Add descriptive badge count: `aria-label="${count} unread notifications"`

### Phase 4 Gate Checklist

- [ ] Visual regression: screenshot every page in BOTH light and dark themes
- [ ] Mobile responsive: test at 375px, 768px, 1024px, 1440px
- [ ] WCAG contrast checker passes for all text/background combinations
- [ ] All forms validate inline on blur
- [ ] `cd frontend && npx tsc --noEmit` passes
- [ ] `cd frontend && npm run build` succeeds

---

# Phase 5 — God Dashboard: Critical & Functional Fixes

**Total issues:** 59 (1 Critical, 17 High, 38 Medium, 3 Low)

## 5.1 Fix Non-Functional Buttons (13 items)

Every button without an onClick handler must either be wired to an API or removed.

| # | Page | Button | Action Required |
|---|------|--------|-----------------|
| 1 | `Companies.tsx` (651-654) | Edit Details (SlideOver) | Wire to `PATCH /api/god/companies/:id` |
| 2 | `DashboardOverview.tsx` (343) | View All (Activity) | Navigate to `/activity` or `/audit` page |
| 3 | `Notifications.tsx` (269) | Mute Alerts | Wire to `PATCH /api/god/notifications/mute` |
| 4 | `Notifications.tsx` (384) | Load Older | Implement cursor-based pagination |
| 5 | `Settings.tsx` (134-137) | Update Profile | Wire to `PATCH /api/god/profile` |
| 6 | `Settings.tsx` (206-209) | Rotate Password | Wire to `POST /api/god/auth/change-password` |
| 7 | `Settings.tsx` (302-305) | Purge Profile Data | Wire to `DELETE /api/god/profile` + confirmation modal |
| 8 | `Settings.tsx` (316-320) | Export CSV | Client-side CSV from audit data |
| 9 | `Analytics.tsx` (234-240) | Export Report | Generate PDF/CSV from analytics |
| 10 | `Categories.tsx` (71-74) | + Create New Category | Full CRUD modal with API |
| 11 | `Categories.tsx` (190-196) | Edit / Delete | Wire to `PUT/DELETE /api/god/categories/:id` |
| 12 | `PersonnelTracking.tsx` (582-584) | Update Profile | Wire to `PATCH /api/god/personnel/:id` |
| 13 | `PersonnelTracking.tsx` (585-587) | Deactivate | Wire to `PATCH` with `isActive: false` |

## 5.2 Remove Mock Data (12 instances)

All `MOCK_*` constants and hardcoded arrays → replace with real API data or graceful empty states.

| # | File | Mock Data | Resolution |
|---|------|-----------|------------|
| 1 | `Companies.tsx` (75-84) | `MOCK_COMPANIES` (8 entries) | Remove — API already returns real data |
| 2 | `DashboardOverview.tsx` (155-161) | `MOCK_ACTIVITY` | Wire to `GET /api/god/activity` |
| 3 | `PersonnelTracking.tsx` (52-70) | `MOCK_PERSONNEL` | Wire to `GET /api/god/personnel` |
| 4 | `PersonnelTracking.tsx` (63-69) | `MOCK_HEATMAP` | Wire to analytics endpoint or show empty state |
| 5 | `ErrorMonitor.tsx` (41-47) | `demoTrendData` | Wire to `GET /api/god/errors/trends` |
| 6 | `Analytics.tsx` (37-43) | `featureUsageData` | Wire to `GET /api/god/analytics/features` |
| 7 | `Notifications.tsx` (23-64) | `placeholderNotifications` | Wire to `GET /api/god/notifications` |
| 8 | `Categories.tsx` (36-48) | Hardcoded categories | Wire to `GET /api/god/categories` |
| 9 | `DashboardOverview.tsx` (318-330) | Static asset allocation legend | Wire to `GET /api/god/stats/assets` |
| 10 | `DashboardOverview.tsx` (408-422) | Static work order perf (92%, 78%) | Wire to `GET /api/god/stats/workorders` |
| 11 | `Analytics.tsx` (126-150) | Hardcoded pie chart data | Wire to `GET /api/god/analytics/workorders` |
| 12 | `Analytics.tsx` (152-169) | Hardcoded user growth data | Wire to `GET /api/god/analytics/growth` |

## 5.3 Missing API Integrations (10 features)

1. **Category CRUD:** Create `backend/src/routes/godCategories.ts` with full CRUD. Register in god dashboard router.
2. **Profile management:** Create `backend/src/routes/godProfile.ts` — GET/PATCH profile, DELETE account.
3. **Session termination:** `AuditSecurity.tsx` `handleTerminate()` → wire to real session invalidation endpoint.
4. **Announcement sending:** `Notifications.tsx` `handleSubmitAnnouncement()` → wire to notification broadcast API.
5. **Notification persistence:** `markAsRead()` / `markAllRead()` → persist via `PATCH /api/god/notifications/:id/read`.
6. **CSV/Report export:** Create `useExport` hook that generates CSV from current table data client-side.
7. **Empty chart fix:** `DashboardOverview.tsx` fleet trends chart passes `data={[]}` → wire to time-series API or show "No data" state.
8. **Personnel random scores:** Replace `Math.random() * 40 + 60` with real performance data from API.
9. **Facility detail navigation:** Wire arrow button `onClick` to `navigate(/facilities/${id})`.
10. **Company edit in SlideOver:** Wire "Edit Details" button to PATCH endpoint.

## 5.4 Form State Management (Settings page)

- **File:** `god-dashboard/src/pages/Settings.tsx`
- **Issue:** All inputs use `defaultValue`/`defaultChecked` with no `onChange` handlers.
- **Fix:**
  1. Implement controlled form with `useState` or `react-hook-form`
  2. Track dirty state
  3. Wire submit to API
  4. Show success/error toast on save

## 5.5 Data Display Fixes

| File | Issue | Fix |
|------|-------|-----|
| `Companies.tsx` (586, 597, 601) | Hardcoded "--" for Work Orders/Errors | Fetch from company stats API |
| `PersonnelTracking.tsx` (485-486) | Random performance score | Use real metric from API |
| `PersonnelTracking.tsx` (532) | "Main Port" hardcoded | Use `personnel.facility.name` from API |
| `Analytics.tsx` (94-96) | Random metric generation | Wire to real analytics endpoint |
| `AuditSecurity.tsx` (158) | "Last Shadow Mode" shows "--" | Implement tracking or remove field |
| `FeedbackCenter.tsx` (200-205) | "Avg Resolution Time" shows "--" | Calculate from feedback timestamps |

## 5.6 Missing Loading/Error States

Add to every page with API calls:
- Loading: show skeleton while fetching
- Error: show error banner with retry button
- Button actions: show spinner during mutation, disable button

### Phase 5 Gate Checklist

- [ ] Every button on god-dashboard either works or is removed
- [ ] Zero `MOCK_` constants in production code: `grep -r 'MOCK_\|mock_\|placeholder\|demoTrend' god-dashboard/src/`
- [ ] All charts display real data or graceful empty state
- [ ] `cd god-dashboard && npx tsc --noEmit` passes
- [ ] `cd god-dashboard && npm run build` succeeds
- [ ] Manual click-through of EVERY page and EVERY button
- [ ] Math.random not used for display data: `grep -r 'Math.random' god-dashboard/src/pages/`

---

# Phase 6 — Security Hardening

**Priority:** Must run after all feature work is complete (Phases 1-5).

## 6.1 SSRF Protection for All URL Inputs

- Create shared utility: `backend/src/utils/urlValidator.ts`
- Apply to: webhook URLs, branding logo URLs, any user-supplied URL
- Block: private IPs, localhost, link-local, AWS metadata (169.254.169.254)
- Implementation: resolve DNS first, then check if resolved IP is in blocked ranges

## 6.2 Rate Limiting Audit

| Endpoint Category | Current | Required |
|------------------|---------|----------|
| Auth (login, register) | ✅ Has limiter | Verify limits are appropriate |
| Sensitive auth (forgot/reset password) | ✅ 5/15min | OK |
| Refresh token | ✅ 60/15min | OK |
| File uploads | ❓ Check | Add 10/min per user |
| QR generation | ❓ Check | Add 30/min per user |
| API key creation | ❓ Check | Add 5/hour per user |
| God dashboard login | ❓ Check | Add 3/15min (stricter) |
| Bulk operations | ❓ Check | Add per-operation limits |
| Export endpoints | ❓ Check | Add 5/min per user |

**Test:** For each limited endpoint, send requests at 2x limit rate. Confirm proper 429 response with Retry-After header.

## 6.3 Input Sanitization Review

1. Audit all `req.body` access points for missing `express-validator` validation
2. Ensure all string inputs are: trimmed, length-limited, type-checked
3. XSS prevention: sanitize HTML in feedback descriptions, work order notes, comments
4. Create validation middleware factory for common patterns:
   ```typescript
   const paginationValidation = [
     query('page').optional().isInt({ min: 1, max: 10000 }),
     query('pageSize').optional().isInt({ min: 1, max: 100 }),
   ];
   ```

## 6.4 Tenant Isolation Verification

1. **Audit findUnique:** Grep for `findUnique` in all routes — should be `findFirst` for tenant-scoped Prisma extension to apply
2. **Cross-tenant test:** Create resource as Tenant A → attempt access as Tenant B → must return 404/403
3. **Soft-delete verification:** Confirm `deletedAt` filter applies on read, update, AND delete operations
4. **Integration test:** Write automated test that creates 2 tenants and verifies complete isolation

## 6.5 Admin Token Security

- **Current:** adminStore uses sessionStorage (good — clears on tab close)
- **Verify:** Admin JWT expiration enforced server-side (not just client-side)
- **Add:** Token rotation on sensitive operations (password change, role change)
- **Add:** Audit logging for ALL god-dashboard actions (who did what, when, to which tenant)

### Phase 6 Gate Checklist

- [ ] OWASP Top 10 review against all endpoints
- [ ] Tenant isolation test suite passes (automated)
- [ ] Rate limiting confirmed on ALL sensitive endpoints
- [ ] `grep -r '$executeRawUnsafe' backend/src/` returns zero results
- [ ] `grep -r 'findUnique' backend/src/routes/` — all are intentional (non-tenant-scoped)
- [ ] Security-focused code review of ALL changes from Phases 1-5
- [ ] No exposed secrets in response bodies (grep for password, token, secret in API responses)

---

# Phase 7 — Performance & Polish

## 7.1 Database Query Optimization

1. **Indexes:** Add for frequently filtered columns (status, createdAt, companyId on all tenant tables)
2. **Cursor pagination:** Replace offset-based pagination on large tables (work orders, audit logs) with cursor-based
3. **Select optimization:** Add `select` to Prisma queries to avoid fetching unused columns
4. **N+1 prevention:** Review all list endpoints with `include` — use `select` to limit included fields

## 7.2 Frontend Bundle Optimization

1. **Analysis:** Add `vite-plugin-visualizer` and run build to see bundle breakdown
2. **Code splitting:** Lazy load routes:
   ```tsx
   const WorkOrders = React.lazy(() => import('./pages/WorkOrders'));
   // Wrap in <Suspense fallback={<PageSkeleton />}>
   ```
3. **Tree shaking:** Import only used icons from lucide-react: `import { Plus } from 'lucide-react'` (not `import * as Icons`)
4. **Image optimization:** Add `width`/`height` attributes, use `loading="lazy"` on all images

## 7.3 API Response Caching

1. **Static resources:** Add `Cache-Control: public, max-age=3600` for QR codes, branding assets
2. **React Query tuning:** Set appropriate `staleTime` per query type:
   - User profile: `staleTime: 5 * 60 * 1000` (5 min)
   - Work order list: `staleTime: 30 * 1000` (30 sec)
   - Dashboard stats: `staleTime: 60 * 1000` (1 min)
3. **ETags:** Add for list endpoints to enable 304 Not Modified responses

## 7.4 Error Monitoring Setup

1. **Global error boundary:** Create `<ErrorBoundary>` component wrapping entire app
2. **Sentry integration:** Add for both frontend and backend (or alternative: LogRocket, Bugsnag)
3. **Alerting:** Configure alerts for: 500 errors (>5/min), auth failures (>10/min), tenant isolation violations (any)

### Phase 7 Gate Checklist

- [ ] Lighthouse performance score > 80 on Dashboard, WorkOrders, Login
- [ ] No N+1 queries visible in Prisma query logs
- [ ] Bundle size < 500KB gzipped (check `dist/assets/*.js` sizes)
- [ ] Error monitoring active and receiving test events

---

# Phase 8 — Internationalization (i18n)

**Run LAST — touches every UI file. Benefits from all previous phases being stable.**

## 8.1 i18n Infrastructure Setup

1. Install: `npm install react-i18next i18next i18next-http-backend i18next-browser-languagedetector`
2. Configure lazy loading per language namespace
3. Namespace structure:
   ```
   frontend/src/i18n/locales/
   ├── en/
   │   ├── common.json      (shared: buttons, labels, errors)
   │   ├── auth.json         (login, register, password)
   │   ├── dashboard.json
   │   ├── workOrders.json
   │   ├── maintenance.json
   │   ├── inventory.json
   │   ├── settings.json
   │   └── facilities.json
   └── tr/
       └── (same structure)
   ```
4. Language detection order: URL param → cookie → browser `navigator.language`
5. Add language switcher in Settings page and (optionally) navbar

## 8.2 String Extraction

1. Grep for all hardcoded English strings in TSX files
2. Create English (en) base translation files with proper nested key structure
3. Replace all hardcoded strings with `t('namespace:key')` calls
4. Handle:
   - Pluralization: `t('workOrders.count', { count: total })`
   - Interpolation: `t('welcome', { name: user.name })`
   - Date formatting: use `Intl.DateTimeFormat` with current locale
   - Number formatting: use `Intl.NumberFormat` with current locale

## 8.3 Language Packs

| Language | Priority | Notes |
|----------|----------|-------|
| English (en) | Base | Primary development language |
| Turkish (tr) | Highest | Owner is Turkish — must be highest quality, manually reviewed |
| Spanish (es) | Future | Large maritime market (Latin America) |
| Greek (el) | Future | Large maritime market (shipping) |

- **Turkish quality:** Every string must read naturally. No machine-translation-sounding phrases. Technical maritime terms should use industry-standard Turkish equivalents.

## 8.4 God Dashboard i18n

- God dashboard can remain **English-only** for now (internal tool, not tenant-facing)
- However: if impersonation view is used, it should respect the impersonated tenant's language preference

### Phase 8 Gate Checklist

- [ ] Zero hardcoded English strings in TSX: `grep -rn '"[A-Z][a-z]' frontend/src/pages/ frontend/src/components/` shows only computed strings
- [ ] Turkish translation 100% complete and manually reviewed
- [ ] Language switch works without page reload
- [ ] Date and number formatting respects locale
- [ ] No layout breakage with longer Turkish strings (Turkish is ~30% longer than English)
- [ ] Frontend builds clean: `cd frontend && npm run build`

---

# Execution Timeline & Dependencies

| Phase | Name | Est. Effort | Dependencies | Can Parallel With |
|-------|------|-------------|--------------|-------------------|
| 1 | Critical Backend Bugs | 1-2 days | None | — |
| 2 | Medium Backend Bugs | 1 day | Phase 1 | — |
| 3 | Frontend Accessibility | 2-3 days | Phase 1 | Phase 5 |
| 4 | Frontend UI/UX | 3-4 days | Phase 3 | Phase 5 |
| 5 | God Dashboard | 3-4 days | Phase 2 | Phase 3, 4 |
| 6 | Security Hardening | 2-3 days | Phases 1-5 | Phase 7 |
| 7 | Performance & Polish | 2-3 days | Phases 1-5 | Phase 6 |
| 8 | Internationalization | 3-4 days | Phases 1-7 | — |

**Total: 18–24 working days**

### Critical Path

```
Phase 1 → Phase 2 → Phase 5 ─────────────────────→ Phase 6 → Phase 8
Phase 1 → Phase 3 → Phase 4 ─────────────────────→ Phase 6 → Phase 8
                                    Phase 7 (floats after Phase 5) ──→
```

**Phases 3+4 and Phase 5 can run in parallel** (frontend and god-dashboard are independent codebases).

---

# Appendix: Quick Reference — All 175 Issues

## Backend (21 issues)

| # | Severity | File | Issue |
|---|----------|------|-------|
| 1 | CRITICAL | tenantPrisma.ts | $executeRawUnsafe SQL injection risk |
| 2 | CRITICAL | manuals.ts | Math.random() for file naming |
| 3 | HIGH | planService.ts | Unimplemented grace period tracking |
| 4 | HIGH | email.ts | Unconfigured SMTP provider |
| 5 | HIGH | godDashboard.ts | Missing pagination bounds (3 endpoints) |
| 6 | HIGH | qrCodes.ts | Unsafe QR width parameter |
| 7 | HIGH | webhooks.ts | SSRF risk in URL validation |
| 8 | HIGH | branding.ts | Silent error swallowing (12 catches) |
| 9 | MEDIUM | Multiple | Inconsistent error response formats |
| 10 | MEDIUM | apiKeys.ts | Permission array items not validated |
| 11 | MEDIUM | apiKeys.ts | Rate limit no upper bound |
| 12 | MEDIUM | tenantPrisma.ts | Soft delete not enforced on update |
| 13 | MEDIUM | documents.ts | Generic error message, no context |
| 14 | MEDIUM | feedback.ts | Missing pagination bounds |
| 15 | MEDIUM | adminAnalytics.ts | Missing pagination bounds |
| 16 | MEDIUM | Multiple | Inconsistent logger context |
| 17 | MEDIUM | godDashboard.ts | Additional pagination endpoint unbound |
| 18 | MEDIUM | seeds.test.ts | Math.random in test IDs |
| 19 | LOW | tenantPrisma.ts | Soft delete update edge case |
| 20 | LOW | documents.ts | Missing error specificity |
| 21 | LOW | Multiple | Inconsistent logger formatting |

## God Dashboard (59 issues)

- 13 non-functional buttons (see Phase 5.1)
- 12 mock data instances (see Phase 5.2)
- 10 missing API integrations (see Phase 5.3)
- 6 data display issues (see Phase 5.5)
- 5 missing loading/error states (see Phase 5.6)
- 4 form field issues (see Phase 5.4)
- 4 placeholder implementations
- 3 chart data issues
- 2 dialog/modal issues
- 3 TypeScript quality issues (unsafe `as any` casts)

## Frontend UI/UX (95 issues)

- 15 HIGH: Accessibility violations (aria-labels, focus trap, keyboard nav, label association)
- 56 MEDIUM: Loading states, form validation, design system colors, responsive, pagination, tooltips, contrast
- 24 LOW: Skeleton consistency, spacing, animation polish, minor component states
