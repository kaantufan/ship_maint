# Frontend fixes (audit branch `audit/full-system-audit-20261114`)

Scope: `frontend/src/**` and `frontend/public/manifest.json` only. No git writes, no new dependencies, no config changes.
Method: for FUN-06/07/08 a test was written and run RED first, then the fix. Accessibility items carry a Testing Library assertion or a computed WCAG ratio.

## Final results

| Check | Result |
|---|---|
| `npx tsc --noEmit` | 0 errors |
| `npm run lint` | 0 warnings / 0 errors |
| `npx vitest run` (full) | **172 files passed, 2934 tests passed, 1 skipped** (baseline 166 files / 2871 passed / 1 skipped; +6 files, +63 tests, 0 failures) |
| `npm run build` | OK. JS in `dist/assets` = 3212 KB total; precache 158 entries / 3844.53 KiB. No "before" size was recorded (no git/stash allowed), so a delta cannot be quoted; changes are small (one hook, one URL helper, a few aria attributes and 27 i18n keys; i18n JSON is lazy-loaded). |
| `node scripts/check-i18n-parity.js --strict` | passed, 11 locales x 3131 keys, missing 0 / extra 0 / empty 0 (27 keys added) |
| `npm run check:i18n-leak` | passed |
| `npm run check:page-identity` | passed |
| `npm run check:api-contract` | passed (351 client calls / 459 backend routes) |
| `npm run check:no-new-any` | could not run (needs a git base revision); no explicit `any` was added |

---

## Functional bugs

### FUN-06 Compliance headline % — FIXED & VERIFIED
- API contract (read-only `backend/src/services/complianceService.ts:171-184`): each framework returns `compliantChecks` (count), `totalChecks` and `compliancePercentage` as an integer **0-100**.
- Bug: `Math.round(totalCompliant / totalChecks)` (no `* 100`), so 80 % rendered "1 %".
- Fix (`pages/Compliance.tsx`): sum `compliantChecks` across frameworks and compute `Math.round(totalCompliant / totalChecks * 100)`; `totalChecks === 0` (or no frameworks) returns 0, no division by zero.
- Test: new `pages/Compliance.test.tsx` (5 tests: no frameworks, zero checks, 4/5, weighted 10/10 + 0/30, all compliant).
- RED output before the fix: `expected '1%' to be '80%'`, `expected '0%' to be '25%'`, `expected '1%' to be '100%'` (3 failed, 2 passed). GREEN after: 5/5.

### FUN-07 Work-order Kanban — FIXED & VERIFIED
- Backend (read-only, `routes/workOrders.ts:183-246`): list takes `status`, `limit` (default 20, **hard cap 100**), `page`; there is no board / unpaginated endpoint.
- Fix (`pages/WorkOrders.tsx`): while the Kanban view is shown, one query per status column (`DRAFT, OPEN, IN_PROGRESS, ON_HOLD, COMPLETED`) with `limit=100`, `page=1` and every active filter (type, priority, facility, search; a status filter fetches only its column). Column header shows the **true server total** (`pagination.total`), not the loaded count. When a column has more rows than loaded, an explicit translated indicator "Showing N of M" is rendered (`workOrders.columnShowing`). Grid is 5 columns on `xl`. The list-view pager is hidden in board mode. The list query/stats are unchanged.
- Deliberately kept: the ON_HOLD column (an existing test asserts it; the audit notes no code path sets it). CANCELLED is not a board column (terminal state, not requested).
- Tests: new `pages/WorkOrders.kanban.test.tsx` (real QueryClient, mocked API): per-column calls at `limit=100` incl. DRAFT; "showing 100 of 150" indicator only for the over-cap column; true total in header; filters forwarded to all 5 calls. RED before: 4/4 failed (no DRAFT card, no indicator, single list call). `WorkOrders.test.tsx` mock extended for the board query key.
- Limit: a COMPLETED column with > 100 rows stays capped at 100 (priority order); only the indicator is possible without a backend change.

### FUN-08 Pagination stuck on empty page — FIXED & VERIFIED
- `pages/PurchaseOrders.tsx`: added `useEffect(() => setPage(1), [statusFilter, supplierFilter, searchQuery, currentFacility?.id])` and the clamp below.
- Shared helper (3 pages need it, so it is justified): new `hooks/usePageClamp.ts` pulls the page back to the last existing page when the total shrinks (cancel/delete/status change/filter); it never acts while `total` is `undefined` (in-flight) so it cannot fight a normal page change. Applied to `PurchaseOrders`, `WorkOrders`, `Maintenance` (the latter two already reset on filter change but could not clamp on shrinking totals).
- Other paginated list pages checked: `Maintenance` and `WorkOrders` already reset on filter change; `MyAccount` and `admin/TenantDetail` (user list) have no filters; `admin/TenantList` and `AdminRegistrations` reset via `page: '1'` in `updateParams`. Inventory/Parts, MaterialRequests, Suppliers, Personnel, Documents have no server-page state in the frontend, so the bug pattern does not exist there.
- Tests: `PurchaseOrders.test.tsx` +2 (filter on page 2 requests page 1; shrinking total clamps back to page 1), RED before (both failed), `hooks/usePageClamp.test.tsx` 3 tests.

### APP-03 (frontend half) documentUrl scheme — FIXED & VERIFIED
- New `safeExternalUrl()` in `lib/safeNavigation.ts` (`new URL`, only `http:`/`https:`, returns the normalised href, catches errors; also rejects `java\tscript:`, `data:`, `file:`, relative `uploads/...`).
- `CertificateDetail.tsx` and `SurveyDetail.tsx` render a link (still `target="_blank" rel="noopener noreferrer"`) only when safe; otherwise the raw value is shown as plain text. `ComplianceDetail` declares `documentUrl` in a type but never renders it, so nothing to change there.
- Tests: `lib/safeNavigation.test.ts` (+14 cases), `CertificateDetail.test.tsx` (+1), `SurveyDetail.test.tsx` (+1).
- Side effect to know: legacy values like `uploads/cert.pdf` (written by `CertificateCreate`) used to render as a broken relative link; they now show as text. Backend half (validator) belongs to the backend agent.

---

## Accessibility / usability

### A11Y-04 on-colour contrast — FIXED & VERIFIED (computed + regression test)
New tokens `--n-on-accent/-ok/-crit/-warn` (`index.css`, light `:root`, `.dark`, `.auth-light`). Fill hues unchanged except the light **success button fill**, which now uses the existing `--n-ok-strong` (#047857, same green family) because white on #0F9D6E is only 3.46:1.

| Case | Before | After |
|---|---|---|
| dark `.btn-success` (#E6FAEF on #34D399) | 1.77 | 8.61 (ink #04222B) |
| light `.btn-success` | 3.18 | 5.48 (white on #047857) |
| dark `.btn-danger` (#FAEAEA on crit/.9) | 2.76 | 6.15 (hover 5.25) |
| light `.btn-danger` | 3.69 | 4.83 (hover 5.56); fill now solid, hover = `brightness(.92)` |
| dark `Button destructive` (white on #FB7185) | 2.69 | 6.15 |
| light `Button destructive` | 4.83 | 4.83 |
| light `Button success` | 3.46 | 5.48 |
| dark white on accent #22D3EE (skip link, banners, avatars, ~25 lines) | 1.81 | 9.16 |
| light white on accent #0A5A70 | 7.75 | 7.75 |
| dark ConfirmDialog warn (white on #FACC15) | 1.53 | 10.81 |
| light ConfirmDialog warn | 7.09 | 7.09 |
| light/dark OfflineBanner + UpdatePrompt (`bg-n-ok text-white`) | 3.46 / 1.7 | 5.48 / 8.61 |

Applied in `index.css` (`.btn-success`, `.btn-danger`), `ui/button.tsx`, `ConfirmDialog.tsx`, and the `bg-n-accent|ok|crit ... text-white` sweep (Layout skip link/banner/avatars, TrialBanner, ErrorBoundary, InstallPrompt, QRPrintSheet, ChatPanel, CommentInput/Item, NotificationBell, DemoDataSettings, PurchaseOrderDetail, MaterialRequests, FacilitySetup, Onboarding, WorkOrders filter badge, AdminLogin, AdminLayout, datepicker, bottom-sheet, progress, WorkOrderTimer, DataTable, OfflineBanner, UpdatePrompt).
Test: `__tests__/on-color-contrast.test.ts` parses the real `index.css` tokens and asserts >= 4.5 for accent/ok/crit/warn in light and dark (13 tests).

### A11Y-05 status text contrast — FIXED & VERIFIED (extra)
`StatusBadge` text now uses `--n-ok-strong` and a new `--n-crit-text` (#B91C1C light, = crit in dark): ok badge text on its tint 3.09 -> 4.89; crit 4.13 -> 5.54 (>= 4.5 on panel and bg-0 in both themes, asserted in the contrast test). `ExpiryBadge` (raw Tailwind -500 colours) NOT done.

### A11Y-03 completion dialog — FIXED & VERIFIED
`WorkOrderDetail` completion form now renders in the shared `Modal` (already has `role=dialog`, `aria-modal`, name, Tab trap, Escape, focus return, close button name). Two improvements made once in the shared `Modal.tsx`: unique `useId` title id (the hard-coded `modal-title` duplicated when modals stack) and a modal stack so Escape/Tab act only on the topmost modal (a ConfirmDialog opened from inside another modal no longer closes both). Escape is ignored while the completion is submitting. Tests: `WorkOrderDetail.test.tsx` (dialog name + `aria-modal` + label association, Escape closes + focus returns), `Modal.test.tsx` (+2: named dialog, stacked ids/Escape topmost only).
Not moved (not required by the brief): QRCodeButton, FeedbackWidget, BottomNav "More" overlays. `PhotoUploader` full-screen preview got `role="dialog" aria-modal`, a name, and Escape (no focus trap).

### A11Y-02 labels / required / errors — FIXED & VERIFIED
- `WorkOrderCreateModal`: all 9 fields get `htmlFor`/`id` (`useId`), Title and Facility `required` (star is `aria-hidden`), checklist-step input labelled, step delete button named + 44px; the submit button explains why it is disabled (`aria-describedby` -> `workOrders.requiredFieldsHint`, UX-16).
- `WorkOrderDetail`: completion form (3 labels) and waiting-reason form (2) associated.
- `FacilityDetail`: all 19 labels in the system, part, running-hours and BOM forms associated; running-hours validation moved from a toast to an inline `role="alert"` message wired with `aria-invalid` + `aria-describedby`, cleared on edit; `inputMode="decimal"` (UX-07).
- Tests: `WorkOrderCreateModal.test.tsx` (+2), `FacilityDetail.test.tsx` (+1), `WorkOrderDetail.test.tsx`.
- Existing test regex `/^Facility \*$/` changed to `/^Facility$/` because the star is now `aria-hidden` (accessible name no longer contains it; `required` is exposed instead).
- Not done: `SurveyCreate` (14), `Settings` forms (12), `Maintenance` form (12), `CertificateCreate` (10).

### A11Y-01 / A11Y-19 icon-only names, touch visibility — FIXED & VERIFIED (core) / partial sweep
- `WorkOrderDetail`: back, delete-WO, add-step, delete-step get translated `aria-label`s; checklist toggle is `role="checkbox"` + `aria-checked` + `aria-label` (item text); hit areas 44px (`p-3 -m-3`). The delete-step button was `opacity-0 group-hover:opacity-100`; it is now also visible on `focus-visible` and `@media(hover:none)`. Tests assert role, names and these classes.
- Same sweep (names via existing `common.*` keys plus 12 new `common.*` keys, 44px targets): Settings (3 tables, edit/delete with item name), Suppliers, WorkOrderTimer, PhotoUploader (+ overlay visible on touch/focus), CameraCapture, CommandPalette, MaintenanceCalendar, ui/datepicker, ui/combobox (Combobox + TagInput), QRCodeButton, QRPrintSheet, FeedbackWidget, InstallPrompt, CountrySelect, ApiIntegrationsSettings (3 copy buttons), CommentInput (remove attachment visible on touch, send), CommentItem, CertificateCreate, CertificateDetail, ComplianceTree + ComplianceDetail (expand/collapse with `aria-expanded`), Manuals delete, ResetPassword show/hide, UserDetailModal, DataTablePro, PurchaseOrders list cancel, PurchaseOrderDetail back.
- Tests: `WorkOrderTimer.test.tsx` (new), `WorkOrderDetail.test.tsx`. The rest is unit-test-less (attribute-only changes) and covered by tsc/lint/full suite; the heuristic `scripts/check-a11y-basics.js` now reports 2 unnamed icon buttons (no baseline was captured).
- Not done: `bottom-sheet.tsx` buttons, `SectorPicker`, `OnboardingTour` (Joyride props), `DataTable` pager arrows, `Reports`/`Maintenance` filter controls.

### UX-04 destructive confirmations — FIXED & VERIFIED
- Work-order **Cancel** now opens the shared `ConfirmDialog` stating the consequence (cancelled orders can no longer be started, edited or completed); buttons "Cancel work order" / "Keep work order" (the ambiguous "Cancel" label is avoided). Test asserts no `changeStatus` before confirm, none after "Keep", `changeStatus('CANCELLED', version)` after confirm.
- All five native `confirm()` calls replaced with `ConfirmDialog`: `PurchaseOrders` (list), `PurchaseOrderDetail`, `MaterialRequestDetail`, `WorkOrderTimer`, `Settings` feedback delete. The two `alert()` calls in `QRScanButton` became error toasts. A source-contract test now forbids `confirm(`/`alert(` in `src` (non-test).
- Existing tests updated to drive the dialog (`PurchaseOrders`, `PurchaseOrderDetail`, `MaterialRequestDetail`); the offline PO test now asserts the cancel control is disabled.
- Not done: undo toast for checklist-item delete (UX-04 second half).

### UX-12 undefined CSS classes — IMPLEMENTED — AWAITING VERIFICATION
`index.css`: `.table-card` (same surface as `.table-glass`, header `text-align: start`), `.icon-button` (44px, muted -> text-0 on hover, disabled state), plus `.btn-outline` and `.btn-sm` (also used but undefined; `.btn-sm` 40px, 44px on coarse pointers). Check in a browser: admin Tenants / Users / Registrations tables and the admin dialog/header icon buttons (light + dark); `Onboarding`/`Reports`/`FacilitySetup` outline buttons; row action buttons next to `.btn-sm`. Contract test asserts the classes exist. `badge-red` and `nav-glass` were not touched.

### A11Y-06 focus indicator — IMPLEMENTED — AWAITING VERIFICATION
Global `:where(a,button,input,select,textarea,summary,[tabindex]):focus-visible { outline: 2px solid rgb(var(--n-accent)); outline-offset: 2px }` in the base layer (accent vs bg-0 7.15 light / 10.80 dark). `ui/button.tsx` ring `accent/25` (1.51) -> solid accent ring with offset; `.input:focus` border `accent/.5` (2.33) -> solid accent (6.76 light / 8.93 dark vs field fill); `.focus-ring` and the WorkOrders row link rings now full-strength. Components that use `focus-visible:outline-none` plus their own faint ring (41 `outline-none`, 19 `focus:outline-none`) were not individually migrated. Look at: keyboard Tab through Work Orders, a form, the sidebar, in both themes.

### A11Y-16 / A11Y-10 reduced motion and toasts — IMPLEMENTED — AWAITING VERIFICATION
`main.tsx`: `<MotionConfig reducedMotion="user">` around `<App/>` (the CSS media rule for CSS animations already existed). Error toasts: 8 s and `role="alert"`/`aria-live="assertive"` (was 4 s, polite). Check with OS "reduce motion" on: modals/lists should not slide or scale.

### A11Y-11 manifest orientation — FIXED & VERIFIED
`frontend/public/manifest.json`: `"orientation": "portrait-primary"` removed (default = any; `vite.config.ts` already used `'any'`). Test in `__tests__/a11y-source-contract.test.ts`. The installed PWA must be reinstalled/refreshed on the device to pick it up.

### A11Y-08 / A11Y-12 menus and landmarks — FIXED & VERIFIED (partial)
`FacilitySwitcher`: Escape closes and returns focus to the trigger (test). `Layout` profile menu: named trigger (`aria-label`), `aria-haspopup`, `aria-expanded`, Escape + focus return; sidebar `<nav aria-label={t('nav.primary')}>`. Not done: arrow-key navigation in the switcher, `HintButton`, BottomNav "More" popup, `Breadcrumbs`/`Drawer` English aria labels, PersonalAssistant duplicate `<h1>`.

### A11Y-09 table header scope — FIXED & VERIFIED
`scope="col"` added to all 51 `<th>` that lacked it (DataTable, DataTablePro, CustomTable, UserDetailModal, Inventory, Maintenance, PurchaseOrderDetail, Reports, Settings, AdminUsage). Captions/labels per table NOT done. Contract test fails if any `<th>` lacks `scope`.

---

## NOT DONE (reason)
- UX-01 WorkOrders "assigned to me / overdue" filters, URL-synced filters, clickable stat cards; UX-03 optimistic checklist toggle; UX-08 Maintenance counts/locale; UX-14 pre-paint theme script (needs a new `public/theme-init.js` + `index.html` change; `index.html` is outside the allowed files) and manifest colours; UX-11 ExpiryBadge palette/i18n; A11Y-07 input resting border; A11Y-18 sub-12px text. All are outside this brief's priority list or need a design decision.
- Sticky mobile action bar, completion-dialog content (checklist/parts/photo summary), IA changes: DECISION items per the audit.
- QR / Feedback / BottomNav overlays on the shared Modal.

## Needs a visual check in a browser
1. Dark theme: WO "Complete" (`.btn-success`), Cancel/Delete dialogs (`.btn-danger`/ConfirmDialog), trial/impersonation banners, avatars, skip link.
2. Light theme: green success buttons are now #047857 instead of #0F9D6E; confirm it still looks like the same family.
3. Work Orders Kanban: 5 columns at `xl`, "Showing N of M" line, Draft column.
4. Admin tables and icon buttons (`.table-card`, `.icon-button`), `.btn-outline`/`.btn-sm` pages.
5. Settings tables and Suppliers cards: edit/delete buttons are now 44px, so rows are slightly taller.
6. PhotoUploader overlay on a touch device; CameraCapture controls.
7. Keyboard focus rings (Tab through Work Orders, forms) in both themes; reduced-motion OS setting.

## Backend changes needed / suggested (none required for these fixes)
- APP-03 backend half: validate `documentUrl` (https or `uploads/`) in the three validators (backend agent's file set).
- Optional: a board endpoint or per-status counts/`limit` above 100 so the Kanban COMPLETED column can be complete; `ON_HOLD` is never produced by any backend transition.

## i18n keys added (11 locales each, 27 keys; parity strict passes)
- `workOrders.columnShowing`, `workOrders.cancelConfirmTitle`, `workOrders.cancelConfirmMessage`, `workOrders.cancelConfirmAction`, `workOrders.cancelKeep`, `workOrders.deleteChecklistStep`, `workOrders.addChecklistStep`, `workOrders.requiredFieldsHint`, `workOrders.confirmDeleteTimeEntryTitle`
- `purchaseOrders.confirmCancelTitle`, `purchaseOrders.confirmCancelAction`, `purchaseOrders.confirmCancelKeep`
- `procurement.confirmCancelRequestTitle`, `procurement.confirmCancelRequestKeep`
- `common.copy`, `common.send`, `common.switchCamera`, `common.takePhoto`, `common.previousMonth`, `common.nextMonth`, `common.expand`, `common.collapse`, `common.firstPage`, `common.lastPage`, `common.showPassword`, `common.hidePassword`
- `nav.primary`

## Files modified or created (all under `frontend/`)
Created:
`src/hooks/usePageClamp.ts`, `src/hooks/usePageClamp.test.tsx`, `src/pages/Compliance.test.tsx`, `src/pages/WorkOrders.kanban.test.tsx`, `src/components/workorders/WorkOrderTimer.test.tsx`, `src/__tests__/on-color-contrast.test.ts`, `src/__tests__/a11y-source-contract.test.ts`.

Modified, non-test:
`public/manifest.json`, `src/index.css`, `src/main.tsx`, `src/lib/safeNavigation.ts`, `src/i18n/locales/{ar,de,en,es,fr,ja,ko,pt,ru,tr,zh}.json`,
pages: `Compliance`, `WorkOrders`, `WorkOrderDetail`, `PurchaseOrders`, `PurchaseOrderDetail`, `MaterialRequestDetail`, `MaterialRequests`, `Maintenance`, `Settings`, `Suppliers`, `FacilityDetail`, `FacilitySetup`, `Onboarding`, `CertificateDetail`, `CertificateCreate`, `SurveyDetail`, `ComplianceDetail`, `Manuals`, `ResetPassword`, `Inventory`, `Reports`, `admin/AdminLogin`, `admin/AdminLayout`, `admin/AdminUsage`,
components: `Modal`, `ConfirmDialog`, `Layout`, `FacilitySwitcher`, `StatusBadge`, `WorkOrderCreateModal`, `DataTable`, `PhotoUploader`, `CameraCapture`, `CommandPalette`, `MaintenanceCalendar`, `QRCodeButton`, `QRPrintSheet`, `QRScanButton`, `FeedbackWidget`, `InstallPrompt`, `CountrySelect`, `ApiIntegrationsSettings`, `DemoDataSettings`, `NotificationBell`, `OfflineBanner`, `UpdatePrompt`, `TrialBanner`, `ErrorBoundary`, `compliance/ComplianceTree`, `chat/ChatPanel`, `workorders/WorkOrderTimer`, `workorders/CommentInput`, `workorders/CommentItem`, `admin/UserDetailModal`, `admin/premium/DataTablePro`, `ui/button`, `ui/combobox`, `ui/datepicker`, `ui/bottom-sheet`, `ui/progress`, `ui/CustomTable`.

Modified tests:
`src/pages/WorkOrders.test.tsx`, `WorkOrderDetail.test.tsx`, `PurchaseOrders.test.tsx`, `PurchaseOrderDetail.test.tsx`, `MaterialRequestDetail.test.tsx`, `FacilityDetail.test.tsx`, `CertificateDetail.test.tsx`, `SurveyDetail.test.tsx`, `src/components/WorkOrderCreateModal.test.tsx`, `Modal.test.tsx`, `FacilitySwitcher.test.tsx`, `StatusBadge.test.tsx`, `src/lib/safeNavigation.test.ts`.

Build output `frontend/dist/` was regenerated by `npm run build` (artifact, not source).

---

## Follow-up after review (REV-F-05, REV-F-06, REV-F-07, REV-F-10)

Scope: `frontend/src/**` only. No git writes, no dependencies, no config edits. Backend files were read only.

### Final results

| Check | Result |
|---|---|
| `npx tsc --noEmit` | 0 errors |
| `npm run lint` | 0 warnings / 0 errors |
| `npx vitest run` (full) | **173 files passed, 2944 tests passed, 1 skipped** (previous 172 / 2934 / 1; +1 file for Maintenance delete, +10 tests in total, 0 failures) |
| `npm run build` | OK (precache 158 entries / 3845.84 KiB; font-precache contract test passes) |
| `node scripts/check-i18n-parity.js --strict` (CI job `i18n-parity`) | passed, 11 locales x 3132 keys, missing 0 / extra 0 / empty 0 |
| `npm run check:i18n-leak` / `check:page-identity` / `check:api-contract` | all passed (api-contract: 351 client calls / 459 backend routes) |

### REV-F-06 Kanban error and filter handling — FIXED & VERIFIED

Confirmed in code: the board was one `useQuery` over `Promise.all`; any rejected column made `boardData` undefined, `boardIsEmpty` true, and the page showed "no work orders". The list query (and stats) ran in Kanban mode too.

- **(a) Failed column.** The board is now `useQueries`, one query per column (`pages/WorkOrders.tsx`). A failed column renders an inline `role="alert"` message (`workOrders.columnLoadFailed`) with a "Retry" button (existing `common.retry`) that refetches only that column. Its header count shows an en dash. The other columns keep their cards. A column that is still loading shows its own small spinner; the full-page spinner shows only until the first column resolves. The page-level `EmptyState` appears only when no column is loading or failed and every total is 0.
- **(b) Status filter without a column (CANCELLED).** Chose: the board shows a single column for the filtered status. Reason: it needs no new string and reuses the existing column, badge and `noWorkOrdersInColumn`; a hint would have needed another key in 11 locales. Board statuses (DRAFT, OPEN, IN_PROGRESS, ON_HOLD, COMPLETED) behave as before (the other columns are not requested and show empty). With one column the grid is capped at `max-w-sm`.
- **(c) Query gating.** The list query is `enabled: !isKanban`. The stats call was split into its own query (`queryKeys.workOrders.stats(facilityId)`, new key helper), always on, so the KPI cards still show in both views; the stats are no longer fetched together with the 20-row page. Board queries are `enabled` only in Kanban. All keys live under the `['workOrders']` root (the detail page invalidates `queryKeys.workOrders.all()`, the create modal `['workOrders']`). Active queries refetch at once; the other view's query is stale and refetches on its next mount (verified in a test). Only change: the list query's data no longer carries `stats`.
- **Not done (outside the brief):** the list view still has no `isError` branch (a failed list page shows "no work orders"); the review noted this too.
- **Tests** (`pages/WorkOrders.kanban.test.tsx`, +5, real QueryClient): failed column shows alert + retry while other columns render and no empty state; retry re-requests only the failed status and recovers; all-empty success shows the empty state; all-empty with one failed column does not; CANCELLED filter queries and renders its own column; list view runs 1 list call and 0 board calls, switching to Kanban adds 5 board calls and no list call, `invalidateQueries(['workOrders'])` in Kanban refetches only board + stats, switching back refetches the list. `pages/WorkOrders.test.tsx` mock extended for `useQueries` and the stats key.

### REV-F-05 delete control on approved maintenance records — FIXED & VERIFIED

Confirmed: `Maintenance.tsx` showed the trash icon on every row; backend (`maintenanceService.ts:683-685`) rejects APPROVED deletes unless `UserRole.SUPER_ADMIN`, and the route maps that error to 403 `{ success:false, error:'Cannot delete approved record' }`.
- `pages/Maintenance.tsx`: new `canDeleteRecord(record) = status !== 'APPROVED' || user?.role === 'SUPER_ADMIN'`; the delete button renders only then. The page has no SUPER_ADMIN helper (`isAdmin` includes ADMIN), so the role is compared directly, the same way the backend does.
- 403 message: the existing `deleteMutation.onError` already shows `response.data.error` (string) or `.error.message`, so the server text reaches the toast. No change needed; a test now pins it.
- **Tests** (`pages/Maintenance.delete.test.tsx`, new, 3): ADMIN sees 1 delete control (the PENDING row, none on APPROVED); SUPER_ADMIN sees both; a 403 `Cannot delete approved record` ends in `toast.error('Cannot delete approved record')`.
- Open question from the review (a correction path for tenant ADMINs for approved records) is a product decision, not done.

### REV-F-07 cancel confirmation copy — FIXED & VERIFIED (copy)

Backend check (read only): `VALID_TRANSITIONS.CANCELLED = ['DRAFT']` (`workOrderService.ts:348`); `PATCH /work-orders/:id/status` takes `status` DRAFT, requires `requireRole('TECHNICIAN')` and facility access to that work order. **Roles that can reopen: TECHNICIAN, MANAGER, ADMIN, SUPER_ADMIN** (non-admin roles only for facilities they are assigned to). VIEWER and REQUESTER cannot. The UI has no reopen button (API only). While cancelled, edit, assign, checklist changes and COMPLETED are rejected, so "cannot be started, edited or completed" is true. I did not write "leaves the active lists": the unfiltered list still returns cancelled orders.
- New `workOrders.cancelConfirmMessage` (EN): "The work order will be marked as cancelled and can no longer be started, edited or completed. A user with the right role can reopen it as a draft." Changed in all 11 locales (TR: "İş emri iptal edildi olarak işaretlenir; artık başlatılamaz, düzenlenemez veya tamamlanamaz. Yetkili bir kullanıcı iş emrini daha sonra taslak olarak yeniden açabilir."). No test referenced the old text.

### REV-F-10 newly defined utility classes — IMPLEMENTED — AWAITING VERIFICATION (visual)

Tokens: every variable the four definitions use (`--n-radius-btn`, `--n-radius-card`, `--n-muted`, `--n-panel`, `--n-panel-alt`, `--n-text-0/1`, `--n-border`, `--n-accent`, `--n-bg-0`, `--n-shadow-panel`, `--mono`) already exists; nothing new.

Important mechanism (checked in the compiled CSS): component classes in `index.css` are emitted AFTER all Tailwind utilities, so a utility on the same element cannot beat them (`.btn-sm` sits at 100067, `.min-h-11` at 24318). Unlayered descendant selectors beat utilities by specificity.

Usage sites (test files excluded):
- **`.btn-sm` (28 elements):** `components/workorders/WorkOrderMaterials.tsx` 191, 201, 223, 257, 258, 279, 293, 294; `pages/Settings.tsx` 223, 385, 565; `pages/Manuals.tsx` 321, 338, 346; `pages/Maintenance.tsx` 441; `pages/FacilityDetail.tsx` 477, 525, 972; `pages/WorkOrderDetail.tsx` 519, 550, 699, 702, 729; `pages/Checklists.tsx` 275, 281, 351; `pages/SLAs.tsx` 260, 266. Most also carry `btn-primary`/`btn-secondary` (Checklists/SLAs also `btn` and `btn-ghost`); Manuals 346 carries `btn-sm` only.
- **`.btn-outline` (9):** `pages/Reports.tsx` 513, 643, 650; `pages/FacilitySetup.tsx` 346; `pages/Onboarding.tsx` 220, 290, 332, 366, 383.
- **`.icon-button` (9 lines, 13 buttons):** `pages/admin/AdminLayout.tsx` 310, 326, 336, 370; `AdminLogin.tsx` 247; `TenantList.tsx` 199 (3 buttons); `AdminDialog.tsx` 96; `AdminUsers.tsx` 87 and 88 (2 per line, desktop table and mobile cards).
- **`.table-card` (3):** `pages/admin/TenantList.tsx` 181, `AdminRegistrations.tsx` 302, `AdminUsers.tsx` 86.

Conflicts found and fixed:
1. `.icon-button` set `color`/`background`/`border`/`border-radius` and, being emitted after the utilities, overrode `text-n-ok` / `text-n-crit` on the activate, suspend and deactivate buttons (`TenantList.tsx:199`, `AdminUsers.tsx:87-88`): all would have turned grey. The hover rule would also have repainted them. Fix: colour, background, border and radius (and their hover) moved to zero-specificity `:where(.icon-button)` rules; layout and the 44px min size stay normal. Utilities on the element now win, and the muted/hover colours apply only when none is given.
2. `.table-card thead th` / `tbody td` (specificity 0,1,2) overrode utilities on cells: `px-5 py-10 text-center text-sm` on the loading and empty rows (`AdminUsers.tsx:87`, would have collapsed to 12px padding) and `text-right` on the Actions header (header text left, cells right), `text-xs` on cells. Fix: `.table-card` descendant rules rewritten as `:where(.table-card) ...`; `.table-glass` is untouched (its own rules were split out of the shared block unchanged). The surface (`.table-card` itself) is unchanged.
3. `.btn-sm` set `min-height: 2.5rem`, which beat explicit 44px targets: `FacilityDetail.tsx:477, 525` (`min-h-11`) and `Checklists.tsx:281` (`min-h-[44px]`) would have dropped to 40px on desktop. Fix: those three use `!min-h-11` / `!min-h-[44px]`. `FacilityDetail.test.tsx` updated (the print button now asserts `!min-h-11`).
4. Not conflicts, left as is: `.btn-sm` on `btn-primary`/`btn-secondary`/`btn`/`btn-ghost` elements intentionally wins over their padding and min-height (declared after them; this is the 44px to 40px desktop change, 44px on coarse pointers); `lg:hidden`/`md:hidden` on `.icon-button` still work (responsive variants are emitted after it); `.btn-sm` on `Manuals.tsx:346` now gets padding and a 40px min-height (it has `min-w-11`). Note the same "component class beats utility" effect applies to `.btn-outline`: `Reports.tsx:513` (`px-3 py-1.5 text-xs`) and `Onboarding.tsx:366` (`px-5 py-2`) get `.btn`'s padding and text size, so the Reports button grows to the full 44px it already asked for with `min-h-11`. Not changed (no other component class involved; no redesign).
- **Tests:** `__tests__/a11y-source-contract.test.ts` +2: the `:where` rules exist and `.icon-button` / `.table-card` have no bare colour or descendant rules; no element combines `btn-sm` with a non-important `min-h-11` / `min-h-[44px]`.
- **Look at in a browser (light and dark):** admin Tenants list (suspend/activate icons are red/green, hover keeps the colour) and Users (reset/deactivate icons, loading and empty row height, Actions header aligned right); Registrations table; admin header/dialog icon buttons; a `btn-sm` page (Work order detail, Settings, Materials) at desktop width (40px) and touch; Facility detail "Print labels" and "Add system" buttons (44px); Reports row action and Onboarding "Back" buttons.

### i18n keys

- Added (11 locales): `workOrders.columnLoadFailed`.
- Changed (11 locales): `workOrders.cancelConfirmMessage`.
- Reused: `common.retry`.

### Files modified or created (all under `frontend/src/`)
Created: `pages/Maintenance.delete.test.tsx`.
Modified: `pages/WorkOrders.tsx`, `pages/Maintenance.tsx`, `pages/FacilityDetail.tsx`, `pages/Checklists.tsx`, `services/queryKeys.ts`, `index.css`, `i18n/locales/{ar,de,en,es,fr,ja,ko,pt,ru,tr,zh}.json`.
Modified tests: `pages/WorkOrders.kanban.test.tsx`, `pages/WorkOrders.test.tsx`, `pages/FacilityDetail.test.tsx`, `__tests__/a11y-source-contract.test.ts`.
`frontend/dist/` was regenerated by `npm run build` (artifact).
