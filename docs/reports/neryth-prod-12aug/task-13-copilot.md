# Task 13 — Work-order copilot and browser speech input

## Delivered commits

- Feature: `1f466a967ee7bab07f3b6b74190fa426f166d039` (`feat(ai): add work order copilot`)
- Privacy-boundary clarification: `48b0deb1697e5caeb02edecde9743e7de24d1bb3` (`fix(ai): clarify speech privacy boundary`)

## Implemented scope

- Added `POST /api/ai/work-order-copilot`, guarded by authentication, `VIEWER` RBAC, and the existing burst/daily AI rate limits.
- The endpoint intentionally accepts no trusted `facilityId`: it resolves the non-deleted work order through `getTenantPrisma(companyId)`, requires a facility, then calls `assertFacilityAccess` before calling evidence-bound `MAINTENANCE` chat.
- Added a read-only work-order detail copilot. It only sends an explicit user question and `workOrderId`; it does not call any work-order mutation endpoint or inject client-supplied work-order content into the model prompt.
- Tenant manual evidence remains first; the existing System KB fallback is surfaced with source title/type and immutable version when returned by the chat service.
- Added browser Web Speech API feature detection. Neryth does not record, upload, or store audio; only final transcription text fills the form, and the user must explicitly send it. Browser recognition-provider privacy remains browser-specific.
- Added the complete `workOrders.copilot` key set to all 11 locales.

## RED to GREEN evidence

- Backend focused suite: **29/29** tests passed.
  - Invalid/malformed work-order identifiers fail before data access.
  - A client-supplied `facilityId` cannot affect the resolved RAG scope.
  - Missing, facility-less, and inaccessible work orders return their machine-readable error contract before AI work.
- Frontend focused suite: **43/43** tests passed.
  - Copilot request shape/provenance rendering and safe error rendering.
  - Final-only browser transcript handling, unsupported recognition, and recognition failure handling.
  - Detail rendering for `VIEWER` and no copilot surface for `REQUESTER`.
  - i18n keys and locale parity tests.
- `node scripts/check-i18n-parity.js --strict`: passed; **2,849** keys in each locale, zero missing/extra/empty.
- `npx tsc --noEmit` passed in both `backend/` and `frontend/`.
- Targeted production-source ESLint passed with zero errors. Existing ESLint ignore rules exclude test files from that invocation; their coverage is in Vitest.
- `git diff --check` passed before each Task 13 commit.

## Intentionally skipped / bounded

- No live AI-provider invocation, production data, migration, OCR, sensor, audio upload, or work-order mutation was added or exercised.
- No browser E2E microphone capture was run: Web Speech support, permissions, and provider behavior differ by browser. The hook uses a deterministic recognition fake in unit tests.

## Residual risks

- The Web Speech API is not uniformly supported. Unsupported, denied, or failed recognition stays non-destructive and surfaces a translated message, but users need keyboard input as the fallback.
- Web Speech implementations may use a browser/provider recognition service. Neryth itself sends no audio; provider-level privacy and retention require browser/vendor review before a privacy-specific product claim.
- Copilot answers remain evidence-bound suggestions, not execution. Operators must review any recommendation and apply changes through existing guarded work-order controls.
