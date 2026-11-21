# Mobile account deletion flow (evidence id `account-deletion-flow-2026-11-14`)

Derived from the code on branch `mobile/store-readiness-ui-20261114` (operator notice added in commit `9a7b6cf4`). Backs
the public "Account and Data Deletion" page (`scripts/landing/content/legal/en.mjs`, `tr.mjs`, id `account-deletion`).

## Flow

1. In the app: Account, Privacy, "Request account deletion", then the current password (and an optional reason).
   UI: `mobile/src/components/AccountPrivacyControls.tsx`; API `POST /v1/mobile/privacy/deletion-requests`
   (`backend/src/routes/mobile.ts`).
2. `mobileDeletionService.create` (`backend/src/services/mobileDeletionService.ts`), in one database transaction:
   - verifies the live session and the current password;
   - records one `MobileDeletionRequest` per user with status `PSEUDONYMIZATION_PENDING` (a repeat request is a replay of the
     same row);
   - revokes all refresh tokens, device sessions, mobile devices and push tokens of that user, so every device signs out;
   - writes an activity-log entry `MOBILE_ACCOUNT_DELETION_REQUESTED` (with request IP);
   - enqueues one operator notice in the notification outbox (`MOBILE_DELETION_REQUEST_NOTICE`, e-mail to
     `support.neryth@gmail.com`; workspace, request and user ids and the due date only). Same transaction as the request, so a
     recorded request always has its notice; replays do not add another.
3. The app receives a short-lived status-only token to show the request state; it cannot access work data.
4. Operator side: the notice goes out through the existing outbox/e-mail worker; open requests are also listed for privileged
   admins in the admin dashboard (`backend/src/routes/admin.ts`, statuses `PSEUDONYMIZATION_PENDING`, `PROCESSING`).

## Fulfilment is manual

Nothing in the code erases or pseudonymizes the account automatically: the request stays `PSEUDONYMIZATION_PENDING` until the
operator carries it out by hand and updates the status. The service sets the due date to 30 days from the request
(`DELETION_DUE_MS`), matching the public promise. Legal audit references are preserved by design
(`legalAuditReferencesPreserved: true`).

## Fallback

A user who can no longer sign in writes to the support address from the account e-mail (stated on the public page); that
route is handled by e-mail, outside the code.
