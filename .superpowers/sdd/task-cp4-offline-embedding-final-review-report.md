# CP4-D / CP4-E independent final review

Date: 2026-07-15
Branch: `codex/maintenance-cp2-cp4`
Worktree: `/Users/kaantufan/Desktop/neryth/neryth-maintenance-cp2-cp4`
Review mode: read-only; no source edits, commit, migration, production deploy, or live tenant-data mutation.

## Initial verdict (before remediation)

The independent review initially found three P1 and one P2 boundary defects. No P0 finding was identified. The remediation wave below addressed all four findings in this worktree; the final focused status is **GREEN for the reviewed CP4-D/E boundaries**, with live migration/production sign-off intentionally out of scope.

## Findings

### P1 — AI streaming POST bypasses `ONLINE_REQUIRED` — RESOLVED

**Evidence:** `frontend/src/hooks/useAIChat.ts:124-148` sends `POST /ai/chat/stream` with raw `fetch`. The request interceptor that calls `assertOnlineForMutation` is in `frontend/src/services/client.ts:39-53` and only sees Axios requests. The backend stream route is a POST (`backend/src/routes/ai.ts:113-174`) and `streamChat` creates a conversation when no ID is supplied and saves the response (`backend/src/services/ai/chatService.ts:495-514,591-599`).

**Impact:** With `navigator.onLine === false`, a streaming chat submit attempts the network and surfaces a generic fetch/network error instead of the required translated `ONLINE_REQUIRED` contract. It can also reach a partially available network and mutate conversation state, contrary to the cached-reads-only release policy. The existing `onlineMutationBoundary` tests cover Axios API calls, not this raw-fetch branch.

**Required correction:** Apply the same request-time offline assertion before the raw POST (or route streaming through a shared guarded client), and add an offline streaming test that proves no `fetch` call is made and the stable `ONLINE_REQUIRED` error is returned.

**Remediation:** `useAIChat` now calls `assertOnlineForMutation` immediately before the raw SSE POST (`frontend/src/hooks/useAIChat.ts:129-138`). The regression test proves an offline send never calls `fetch` and exposes the stable error (`frontend/src/hooks/useAIChat.test.tsx`).

### P1 — Inactive facility can still be selected from live UI lists — RESOLVED

**Evidence:** The API list filters `deletedAt` but not `isActive` (`backend/src/routes/facilities.ts:56-90`). `FacilitySwitcher` retains `isActive`/`isDeleted` in its list type (`frontend/src/components/FacilitySwitcher.tsx:52-58`) and correctly filters persisted hydration through `facilityStore.hydrateForPrincipal`, but `handleSelect` accepts only display fields and calls `setCurrentFacility` without status fields (`FacilitySwitcher.tsx:83-86`). The dropdown renders every `visibleFacilities` entry without an active/deleted filter (`FacilitySwitcher.tsx:155-163`). `MyFacilities` repeats the same status-dropping selection path (`frontend/src/pages/MyFacilities.tsx:36-44`) and renders all API rows (`MyFacilities.tsx:116-120,189-198`). `setCurrentFacility` itself does not validate status (`frontend/src/store/facilityStore.ts:85-98`); `isSelectableFacility` only helps during authoritative hydration (`facilityStore.ts:68-70,107-133`).

**Impact/reproduction:** Return an assigned facility with `isActive: false` from `GET /api/facilities`, open the switcher (or My Facilities), and click it. The client persists the facility with `isActive` omitted, so the selection is treated as selectable and is sent as `X-Facility-ID`. The backend will usually reject subsequent requests, but the UI has crossed the client authorization/context boundary and can show an unusable or revoked facility as current. This is the inaccessible/deleted/inactive selection case required by the CP4-D plan; there are no component tests for either selection surface.

**Required correction:** Filter live lists to `isActive === true && isDeleted !== true`, preserve status metadata in selection payloads, and make `setCurrentFacility` reject or clear non-selectable facilities. Add click-path tests for inactive, deleted, and revoked rows in both surfaces.

**Remediation:** `isSelectableFacility` is now fail-closed (`isActive === true`, non-deleted, no `deletedAt`), `setCurrentFacility` clears invalid selections, and both `FacilitySwitcher` and `MyFacilities` filter before rendering and preserve status metadata (`frontend/src/store/facilityStore.ts:25-35,70-105`; `frontend/src/components/FacilitySwitcher.tsx:52-97`; `frontend/src/pages/MyFacilities.tsx:36-47,75`). New component tests cover inactive/deleted rows and the selected payload (`frontend/src/components/FacilitySwitcher.test.tsx`, `frontend/src/pages/MyFacilities.test.tsx`); creation flows now attach the server-active status.

### P1 — Reconciliation APPLY is not atomic and can rescope vectors without a re-embedding — RESOLVED

**Evidence:** `backend/src/audits/documentEmbeddingScopeReconciliation.ts:297-320` updates each row's `facilityId`/`sourceKey` before optionally calling `enqueueDocument`. If `enqueueDocument` is absent for a `rescope` repair, the vector is left under the new facility with its old content; if enqueueing returns false or throws, earlier rows remain changed. There is no transaction, row lock, canonical document/facility re-read, or rollback around the repair loop. The exact company confirmation is enforced only by `parseDocumentEmbeddingScopeCliArgs` (`backend/src/audits/documentEmbeddingScopeCli.ts:34-40`), so direct callers can invoke `{apply: true}` without that guard. Existing reconciliation tests cover the successful callback path, not missing callback, queue failure, stale dry-run, or concurrent facility move.

**Impact:** A stale or partially applied repair can expose a document's old vector under the wrong facility until a later job runs. A failed APPLY can therefore create a temporary cross-facility retrieval leak while reporting an error to the operator.

**Required correction:** Make APPLY an explicit, service-level guarded operation; re-read and lock canonical document/facility scope inside one transaction; either enqueue/re-embed before committing the scope change or stage the repair so no wrong-facility vector is queryable; roll back all rows when queueing fails. Add tests for no confirmation, missing callback, callback failure, stale scope, and multi-row atomicity.

**Remediation:** APPLY now requires exact `confirmCompanyId` at the service boundary and the CLI passes it (`backend/src/audits/documentEmbeddingScopeReconciliation.ts:161-175`; `backend/scripts/reconcile-document-embedding-scopes.ts`). One tenant-scoped transaction takes a PostgreSQL advisory lock, locks canonical document/facility rows and each embedding row with `FOR UPDATE`, re-reads the canonical active scope, checks the original source/facility values, queues rescope re-embedding before the update, and rolls back on queue/update failure (`reconciliation.ts:317-434`). Tests cover missing confirmation, missing queue, callback failure with multi-row rollback, and idempotent APPLY.

### P2 — Exported RAG service boundary trusts caller facility scope — RESOLVED

**Evidence:** `ingestDocument` and `ingestTextContent` only check that `options.facilityId` is non-empty (`backend/src/services/ai/ragPipeline.ts:212-225,310-336`) and pass it directly to `storeEmbeddings` (`ragPipeline.ts:254-261`, `storeEmbeddings:98-136`). The exported `searchVectors` and utility searches constrain `companyId` and `facilityId`, but do not verify that the facility exists, is active, or is the canonical facility of the referenced document (`ragPipeline.ts:407-472`; `backend/src/utils/vectorSearch.ts:117-150,213-241,317-335`). The HTTP `/embed-document` route and `documentWorker` do perform canonical active-facility checks, so this is a service-contract gap rather than a currently demonstrated route bypass. The APIs are exported from `backend/src/services/ai/index.ts:61-76`.

**Impact:** A same-tenant caller can pass a different existing facility for a document ingestion and write that document's content under the wrong facility, or retain/retrieve vectors for an inactive facility. Composite FKs prevent a foreign-tenant parent, but they do not enforce document-to-facility canonical matching or active status.

**Required correction:** Resolve and validate canonical active facility inside the ingestion and retrieval service boundary (or make the functions private and expose only guarded route/worker adapters); add same-tenant wrong-facility, foreign-facility, inactive-facility, and source-key identity tests.

**Remediation:** RAG ingestion now resolves the tenant document and canonical facility and rejects mismatches/inactive facilities before clearing or writing vectors; manual ingestion and stats require an active tenant facility (`backend/src/services/ai/ragPipeline.ts:92-139,273-281,366-384,653-668`). The pgvector utility searches validate active tenant facility scope before SQL, including nearest-neighbor reference scope (`backend/src/utils/vectorSearch.ts:38-51,103-126,205-226,315-336`). Regression tests cover wrong same-tenant facility, inactive ingestion/search, and inactive vector search; existing composite-FK/migration tests cover foreign-parent rejection.

## Verified / closed areas

- CP4-D focused suite after remediation: **20 files, 217 tests passed**. The component tests emit only React Router's existing future-flag warning; no test failed.
- CP4-E focused suite after remediation: **10 files, 147 tests passed**. The prompt-injection test emitted its expected truncation warning; no test failed.
- Remediation-only regression rerun: frontend **6 files / 38 tests passed**, backend **3 files / 44 tests passed**.
- Backend and frontend `npx tsc --noEmit --pretty false`: passed.
- Backend and frontend `npm run lint -- --max-warnings=0`: passed.
- `git diff --check`: passed.
- `npm run check:raw-sql`: passed (tenant-scoped raw SQL gate).
- `npm run check:upsert`: passed (tenant-scoped upsert gate).
- `node scripts/check-i18n-parity.js --strict`: passed for all 11 locales (2,431 keys each).
- `npm run check:i18n-leak`: passed.
- Dexie migration is an actual V1-to-V2 upgrade; ownerless legacy action/cache payloads are quarantined/cleared and only redacted device-level counts remain. The pre-auth reset controller requires the authenticated proof path.
- Principal-bound authz fingerprints/epochs, BroadcastChannel session invalidation, fail-closed Electron adapter, and authoritative facility hydration were covered by the focused tests.
- Embedding expand/contract migrations, composite same-tenant FKs, source-key checks/indexes, document-worker canonical scope revalidation, and company+facility vector predicates passed the focused contract tests. No production migration or reconciliation APPLY was run in this review.
- The branch-wide diff check initially found one unrelated trailing-space line in `frontend/src/pages/PurchaseOrderDetail.tsx:529`; it was removed and the final diff check is green.

## Review limits

This was a static plus focused-test/remediation review of the nested worktree. No production host, live database, SSH tunnel, browser session, Electron shell, or real OpenAI/vector provider was exercised. The parent branch may contain unrelated changes; this report claims only the CP4-D/E paths and gates listed above. A real PostgreSQL migration rehearsal and production APPLY remain release-owner steps.

## Open warnings / residual limits

- The two new UI component tests emit React Router's existing v7 future-flag warning; this is test-harness noise, not a failed assertion or product error.
- The AI/RAG security suite emits its expected “user input truncated” logger warning for the hostile length fixture.
- BullMQ enqueueing is an external side effect and cannot be rolled back by a PostgreSQL transaction. APPLY now queues before changing scope and rolls back every database repair on queue/update failure; if a later database error occurs after a queue acceptance, the canonical document worker may process an extra idempotent job. A live queue/database failure rehearsal is still required before production APPLY.
- No live PostgreSQL migration, reconciliation APPLY, production host, or real provider was exercised in this remediation wave.
