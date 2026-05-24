# Inline-Arrow Callback Audit — 2026-05-24

**Triggered by:** B6 Phase 1.5 fix (Modal focus thrash)
**Time-box:** 2 hours
**Scope completed:** Top 5 most-used modal forms

---

## What was fixed (Phase 1.5 — committed)

The root cause of B6 was that callers passed inline `onClose={() => ...}` props
to `<Modal>`, which produced a new function identity on every parent re-render.
This invalidated the `useCallback([onClose])` chain in Modal and caused the single
`useEffect([isOpen, handleKeyDown])` to re-run, re-queuing a `requestAnimationFrame`
that refocused the first DOM element (the X close button).

**Primary fix:** Split Modal.tsx effects into A (focus) and B (keydown listener) so
that Effect A only re-runs when `isOpen` changes, not when `onClose` changes identity.

**Callback stabilization (this PR):** Stabilized `onClose` props in the top 5 modal
forms to prevent residual identity churn into memoized children. Files changed:

| File | Handlers stabilized |
|------|---------------------|
| `frontend/src/pages/Inventory.tsx` | `closeModal`, `closeMovementModal`, `closeDeleteDialog` |
| `frontend/src/pages/Personnel.tsx` | `closeModal`, `closeDeleteDialog`, `closeBulkDeleteDialog`, `closeCredentialsModal` |
| `frontend/src/pages/Suppliers.tsx` | `closeModal`, `closeDeleteDialog` |
| `frontend/src/pages/Facilities.tsx` | `closeModal`, `closeDeleteDialog` |
| `frontend/src/pages/WorkOrders.tsx` | `closeCreateModal` (fixed in Task 1.5.5) |

---

## Deferred to V7.3

The following files still have inline arrow `onClose` / `onChange` props that
should be stabilized in the next round. None of these caused observable bugs in
the current sprint (the Modal fix is the safety net), but they are tech debt.

### Settings.tsx
- Line 229: `onClose={() => setDeleteId(null)}` on ConfirmDialog (facilityTypes)
- Line 453: `onClose={() => setDeleteId(null)}` on ConfirmDialog (ranks)
- Line 582: `onClose={() => setDeleteId(null)}` on ConfirmDialog (maintenanceTypes)
- Line 896: `onClose={() => setSelectedFeedback(null)}` on Modal

### Reports.tsx
- Line 501: `onClose={() => setDeleteId(null)}` on ConfirmDialog

### Maintenance.tsx
- Line 619: `onClose={() => setViewingRecord(null)}` on Modal
- Line 727: `onClose={() => setDeleteId(null)}` on ConfirmDialog

### Manuals.tsx
- Line 291: `onClose={() => setDeleteId(null)}` on ConfirmDialog

### Surveys.tsx
- Line 641: `onClose={() => setDeleteId(null)}` on ConfirmDialog

### ComplianceDetail.tsx
- Line 297: `onClose={() => setSelectedCheck(null)}` on Modal

### CertificateDetail.tsx
- Line 388: `onClose={() => setShowDeleteModal(false)}` on ConfirmDialog

### FacilityDetail.tsx
- Lines 466, 484, 578: Multiple inline onClose on Modal

### ApiIntegrationsSettings.tsx
- Lines 308, 320, 657, 669: Multiple inline onClose

### BrandingSettings.tsx
- Line 574: `onClose={() => setShowResetConfirm(false)}`

### PhotoUploader.tsx
- Line 270: `onClose={() => setIsCameraOpen(false)}`

### ChatLauncher.tsx
- Line 23: `onClose={() => setIsOpen(false)}` — low priority, chat panel is not a form

---

## Pattern: `onChange={(e) => setX(e.target.value)}`

Also found throughout the codebase in filter selects and form fields. These pass
inline arrows to native elements (not memoized components), so they do NOT cause
Modal re-focus issues. However, they ARE a memory allocation concern at high
render frequency. Addressed in WorkOrders form fields only; bulk refactor deferred.

**Estimated V7.3 effort:** 3-4 hours (mostly mechanical `useCallback` wrapping)

---

**Audit completed:** 2026-05-24
**Agent:** neryth-ux (Phase 1.5)
