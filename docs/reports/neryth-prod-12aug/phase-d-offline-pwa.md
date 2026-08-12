# Phase D — Web PWA safe-offline slice

**Status:** `LOCAL_SAFE_SLICE_GREEN` / `EXTERNAL_RUNTIME_PENDING`

## Delivered contract

- Browser read snapshots are principal (`companyId` + `userId`) and facility
  scoped, use an allowlist of low-sensitivity view-model fields, reject secrets,
  PII, private-document/evidence fields and binary values, and expire after a
  15-minute default TTL (maximum 64 KiB record).
- Browser drafts are principal/facility/draft-id scoped, allow only bounded
  form fields, reject password/token/email-verification/cost/private-document/
  evidence values and binary payloads, and expire after a one-hour default TTL
  (maximum 32 KiB record).
- Logout, principal replacement, authorization reset (including a disable or
  revocation signal), and facility changes clear the safe stores. A schema
  mismatch is removed on read instead of being returned to the caller.
- `syncEngine` remains an online-only dispatcher: browser snapshots/drafts are
  never an API mutation queue, service-worker replay source, or cross-tenant
  transport. Vite keeps `/api/**` on `NetworkOnly`.
- Offline mutation errors expose `ONLINE_REQUIRED` and the stable
  `MOBILE_DEEP_LINK_OR_QR` handoff marker. The banner states that changes are
  not replayed automatically.

## Verification evidence

| Check | Result |
| --- | --- |
| Focused Vitest (8 files) | 56 passed |
| `cd frontend && npm run build` | passed (`tsc` + Vite + PWA generateSW) |
| `cd frontend && npm run lint` | passed |
| `node scripts/check-i18n-parity.js --strict` | passed (11 locales, 0 missing/extra/empty) |
| `npm run check:i18n-leak` | passed |
| `git diff --check` (Task18 scope) | passed before commit |

## Deliberate limits

This is a static/browser contract slice. No live browser service-worker
session, device handoff, production database, provider, deployment, DNS, store
or live-data evidence was available here. Therefore this report does not claim
offline PWA release readiness or native mutation support; those remain external
gates.

The implementation commit and final report hash are supplied in the task
handoff after commit, because the commit hash cannot be embedded into its own
content without changing that hash.
