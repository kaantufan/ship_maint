# Task 4 — Admin review queue and tenant user controls

## Result

Implemented the platform-admin UI for manual 30-day evaluation approval and bounded tenant-user operations. No files were staged, committed, pushed, deployed, or reverted.

## Owned changes

- `frontend/src/services/adminApi.ts`
  - Added manual-evaluation status unions and client methods for approval, rejection, and remaining-day changes.
  - Added typed, paginated tenant-user client methods for list/suspend/reactivate operations.
- `frontend/src/pages/admin/AdminRegistrations.tsx`
  - Replaced legacy `VERIFIED` workflow states with pending-admin-approval, approved, and rejected presentation.
  - Added responsive approve/reject controls, confirm dialogs, validation, loading/disabled states, cache invalidation, request timestamp, and remaining-days editor limited to active approved evaluations.
  - All labels are localized; no status enum is rendered as UI text.
- `frontend/src/pages/admin/TenantDetail.tsx`
  - Added a paginated tenant-user panel with status, verified-email and role presentation.
  - Added suspend/reactivate dialogs. The UI disables suspension for `lastActiveAdminRequired` users and explains why.
  - No tenant role edits, deletion, creation, password reset, or platform-user controls were introduced.
- Tests and all 11 locale files
  - Added covering UI assertions and translated new admin keys with strict parity.

## TDD evidence

- RED: `npx vitest run src/pages/admin/AdminRegistrations.test.tsx src/pages/admin/AdminPages.test.tsx` initially reported missing approval/rejection/remaining-day controls and missing tenant-user controls (four feature-oriented failures; one original filter expectation was deliberately updated from retired `VERIFIED` to `PENDING_ADMIN_APPROVAL`).
- GREEN: the same focused command passes: `2` files, `23` tests.
- `npx tsc --noEmit` passes from `frontend/`.
- `node ../scripts/check-i18n-parity.js --strict` passes: 11 locales, 3035 keys, missing/extra/empty all zero.

## Task 3 DTO integration

The backend implementation confirmed the planned envelope and fields:

- registrations list: `{ data, total, page, pageSize, totalPages }`, with registration fields `reviewRequestedAt?`, `reviewedAt?`, `decisionReason?`;
- approval: `POST /admin/registrations/:id/approve` body `{ trialDays: 30 }`;
- rejection: `POST /admin/registrations/:id/reject` body `{ reason }`;
- remaining days: `PATCH /admin/registrations/:id/remaining-days` body `{ daysRemaining }`;
- tenant-user list: the same paged shape; each row has `lastActiveAdminRequired?`;
- tenant-user mutation: `PATCH /admin/tenants/:id/users/:userId/access` body `{ action: 'SUSPEND' | 'REACTIVATE', reason: string }`, where the trimmed reason is mandatory for both operations and must be 3–500 characters.

The mutation adapter now types the returned `{ success, data: { registration, subscription, replayed } }` shape and treats a false `success` value as a failed operation. Tenant-user dialogs now require and validate a 3–500-character reason before sending either suspend or reactivate.
