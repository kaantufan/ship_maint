# Neryth Mobile V1 Implementation Plan

**Base:** `origin/server_switch@6e1b3c7c734cb05f498f5a1dcf87a24813c8d9b3`
**Branch:** `codex/mobile-app-v1`
**Worktree:** `/Users/kaantufan/Desktop/neryth-mobile-v1`

## Global Constraints

- Work only in `/Users/kaantufan/Desktop/neryth-mobile-v1`. Do not alter, clean, reset, prune, stage, or copy files from `/Users/kaantufan/Desktop/neryth` or any other worktree.
- Do not modify `god-dashboard/`, `backend/src/middleware/tenantResolver.ts`, the Prisma baseline migration, `migration_lock.toml`, test infrastructure, `docker-compose*.yml`, `Dockerfile.*`, or `Caddyfile*`.
- Mobile tenant and facility scope is always server-derived. Client-supplied `companyId`, `principalId`, `facilityId`, role, capabilities, lease, and `authzVersion` are assertions to validate, never authorization sources.
- Preserve deny-by-default RBAC for `SUPER_ADMIN`, `ADMIN`, `MANAGER`, `TECHNICIAN`, `VIEWER`, and `REQUESTER`. Mobile `SUPER_ADMIN` has company field-operation scope only; no cross-tenant or platform controls.
- Capability and terminology are facility-authoritative for every supported sector. Never hardcode a maritime-only or company-wide sector assumption.
- API failures use `{ "error": { "code": "ERROR_CODE", "message": "Human readable message" } }`.
- The native offline-write engine is separate from the PWA. Do not weaken the browser's `ONLINE_REQUIRED` mutation boundary.
- Do not use blind last-write-wins. Status transitions are server FSM; measurements, evidence, comments, time, and inventory movements are append-only; checklist changes use item-level compare-and-set.
- Each operation is idempotent and durable. A repeated `opId` with a different payload hash returns `IDEMPOTENCY_MISMATCH`. Batch limits are 50 operations and 1 MiB.
- Access tokens live only in memory. Refresh tokens and vault keys use device-protected SecureStore/Keychain/Keystore. Biometrics unlock the local vault but never grant server authorization.
- Every persistent mobile entity includes company, principal, facility, local/server identifiers, base/server version, tombstone, and sync state. Each `(companyId, principalId)` has a distinct SQLCipher vault.
- Photos and files remain in the private app sandbox; never write them to the device gallery. Push payloads contain no person, facility, defect, cost, or maintenance detail.
- App name is `Neryth CMMS`; bundle/package is `com.neryth.cmms`; iOS minimum is 16.4; Android minimum is 29 and target is 36; Node is 22.13; EAS OTA is disabled for V1.
- Mobile has full key and placeholder parity for `en`, `tr`, `de`, `es`, `fr`, `ja`, `ko`, `pt`, `ru`, `zh`, and `ar`. Arabic is real RTL with mirrored navigation. All user-facing strings are localized.
- Operational controls have at least 48dp targets and 56dp rows, 200% text scaling support, non-color-only states, screen-reader labels/actions, reduced-motion behavior, and visible alternatives to gestures.
- Do not deploy, submit to stores, change production infrastructure, or use live credentials. Current single-host Compose/Caddy is not evidence of the 25,000-session target.
- Each implementation task uses focused tests, a full relevant package gate before commit, self-review, independent spec/quality review, and no unresolved Critical or Important findings.

## Task 1: Shared runtime-valid mobile contracts

Create a buildable `@neryth/shared` runtime package without breaking existing source aliases. Implement Zod schemas and inferred TypeScript types under `shared/types/mobile/` for:

- `MobilePrincipalSnapshot`
- `FacilityCapabilityManifest`
- `OfflineAuthorizationLease`
- `MobileOperationEnvelope`
- `MobileSyncBatchRequest`
- `MobileOperationResult`
- `MobileChangePage`
- `MobileAttachmentDescriptor`
- `MobilePushRegistration`
- `CanonicalApiError`

The schemas must validate UUID identifiers, ISO timestamps, SHA-256 hashes, non-empty dependency/idempotency values, protocol/schema versions, operation states, and exact batch limits. Reject duplicate `opId` values, dependency cycles within a batch, payloads over 1 MiB when UTF-8 encoded, more than 50 operations, and client timestamps outside a documented parseable shape. Unknown keys must be rejected on security-sensitive envelopes.

Add package build/typecheck/test scripts, a deterministic lockfile, and Vitest contract tests. Expose the runtime schemas through a stable `@neryth/shared/mobile` export. Do not change existing domain enums or existing frontend import behavior.

Acceptance:

- `npm --prefix shared ci`
- `npm --prefix shared run typecheck`
- `npm --prefix shared test`
- `npm --prefix shared run build`
- tests cover valid round trips, all boundary values, duplicate/cyclic dependencies, hash format, strict object rejection, and canonical error shape.

## Task 2: Expo 57 store and design foundation

Replace the legacy Expo 50 prototype with a controlled Expo SDK 57 / React Native 0.86 / React 19.2.3 development-build foundation in `mobile/`. Use Expo Router, TanStack Query, React Hook Form, Zod, and Zustand only for ephemeral UI state. Configure CNG/prebuild and SQLCipher-compatible `expo-sqlite`; Expo Go is not a release proof.

Create production config for `Neryth CMMS` / `com.neryth.cmms`, Android min 29/target 36, iOS min 16.4, HTTPS-only transport, minimal permissions, OTA disabled, development/preview/production EAS profiles, real generated icon/adaptive icon/splash assets, and no placeholder project ID or secrets. Do not request ATT, media-library, contacts, location, microphone, or unrelated permissions.

Build token-first light/dark UI primitives and an Expo Router shell with at most five tabs: My Work, Work, Assets, Inbox, More. QR is contextual. Always render current facility, identity, connection, last successful sync, and honest Saved/Pending/Syncing/Needs action state. Add responsive phone/tablet layouts, Arabic RTL/mirrored navigation, 11-locale parity, accessibility primitives, loading/empty/offline-no-cache/stale/permission-denied/queued/conflict/rejected/recovered state gallery, and the exact Claude Design master/wave prompt pack in `docs/mobile/design/CLAUDE_DESIGN_PROMPT_PACK.md`.

Acceptance:

- `npm --prefix mobile ci`
- `npm --prefix mobile run typecheck`
- `npm --prefix mobile run lint`
- `npm --prefix mobile test`
- `npm --prefix mobile run test:contract`
- `npx --prefix mobile expo-doctor`
- config tests prove package IDs, SDK targets, OTA off, permission allowlist, locale parity/placeholders, RTL, token contrast and touch-target invariants.

## Task 3: Mobile auth, device trust, bootstrap, and authorization snapshot

Add the following exact API surface under `/api/v1/mobile`:

```text
POST /auth/workspace
POST /auth/challenge
POST /auth/login
POST /auth/refresh
POST /auth/logout
GET  /me
POST /devices
DELETE /devices/:deviceId
PUT /devices/:deviceId/push-token
POST /bootstrap
POST /offline-lease/refresh
```

Add `MobileDevice` and `MobilePushToken` models plus forward-only migration. Workspace discovery returns a signed short-lived `workspaceToken` without user/company enumeration. Native login has a dedicated limiter, device challenge, and integrity risk signal; it does not silently bypass Turnstile-equivalent bot/risk controls. Mobile JWTs include `clientType=MOBILE`, device session, and `authzVersion`. CSRF exemption is limited to a verified mobile access token plus bound active device session, never absence of Origin. `/me` and bootstrap return current role, assigned facilities, facility capability manifests, authz version, protocol support, kill switches, and offline lease policy.

All device/push writes are tenant-scoped, ownership checked, deny-by-default, audited, idempotent where applicable, and never leak whether a foreign identifier exists. Push token ownership and rotation are transactional. Logout/revoke invalidates refresh/device sessions. App Attest/Play Integrity is a risk signal only.

Acceptance:

- migration is new and baseline remains byte-identical.
- focused tests cover enumeration resistance, limiter behavior, wrong device, stale authz, revoked/foreign facility, all six roles, token rotation, push ownership, CSRF boundary, error contract, and platform-admin exclusion.
- Prisma validate/generate, backend typecheck/build/lint and focused tests pass.

## Task 4: Durable sync, change feed, attachments, and deletion requests

Add `MobileSyncBatch`, `MobileSyncOperation`, `MobileChangeEvent`, `MobileAttachmentUpload`, and `MobileDeletionRequest` models with tenant/facility composite integrity, immutable operation identity, monotonic `BIGINT` change sequence, and required indexes. Add only a forward migration on top of the existing baseline.

Implement:

```text
POST /api/v1/mobile/sync/batches
GET  /api/v1/mobile/sync/batches/:batchId
GET  /api/v1/mobile/sync/changes
POST /api/v1/mobile/attachments/init
POST /api/v1/mobile/attachments/:attachmentId/complete
POST /api/v1/mobile/privacy/deletion-requests
GET  /api/v1/mobile/privacy/deletion-requests/current
```

Batch acceptance validates the shared strict schema, derives principal/company/device authorization from the current request, checks active facility assignment, capability, role, authz version, lease, device signature, payload hash and dependency graph, writes the durable PostgreSQL ledger transactionally, and returns `202 ACCEPTED` receipts. BullMQ may wake workers but is not the source of truth. Same-entity operations are ordered; independent entities have bounded concurrency. Retry uses full-jitter exponential backoff from 2 seconds to 5 minutes and honors `Retry-After` for 429.

Use opaque HMAC-signed monotonic cursors rather than timestamps. Support protocol N and N-1. Implement conflict outcomes and server-FSM authorization for the initial P0 operation types: work start/pause, checklist item CAS, append measurement, append comment/time/evidence descriptor/inventory consumption, and completion submission. Approval and admin configuration stay online-only.

Attachment initialization returns opaque IDs and private presigned multipart intent. Completion validates ownership, MIME/magic bytes metadata, size/quota/hash/scanner status contract and never accepts arbitrary public URLs. Deletion request immediately revokes interactive access and records a pseudonymization workflow state while preserving legally required audit references.

Acceptance:

- hostile tests cover cross-tenant/facility replay, foreign device/batch/cursor/attachment/deletion request, duplicate/reordered op, same op/different hash, partial batch rollback, stale lease/authz, role downgrade, invalid FSM, meter/inventory no-LWW, cursor tamper, MIME/hash/quota/scanner failures, and canonical per-operation errors.
- focused tests, Prisma validate/generate, backend typecheck/build/lint, raw SQL and upsert scope gates pass.

## Task 5: SQLCipher offline kernel and P0 vertical slice

Implement the mobile local data boundary with `expo-sqlite` SQLCipher enabled through native prebuild. Create one vault per `(companyId, principalId)`; store only vault key and refresh token in device-protected SecureStore, and keep access token in memory. Include migration journal/recovery, all required scope/version/tombstone/sync columns, private attachment staging, and explicit quarantine for revoked/expired authorization.

Implement a single-flight sync engine with the exact operation state machine `DRAFT -> QUEUED -> ACCEPTED -> APPLIED | RETRYABLE | CONFLICT | REJECTED | QUARANTINED`, batch limits, dependency ordering, payload hashing/signing, durable receipts, full-jitter retry, change cursor, process-kill recovery, logout/principal transition handoff, and honest local/server status. Never label locally saved work as server-received.

Connect the first production vertical slice end-to-end in the UI: secure unlock -> My Work -> assigned work card -> start -> three binary checklist items -> numeric meter -> private photo evidence -> review -> offline submit without an extra tap -> reconnect -> accepted/applied immutable receipt or conflict/correction state. VIEWER cannot enqueue mutations; REQUESTER sees request scope only; role/facility/capability revocation quarantines pending work.

Acceptance:

- tests cover airplane mode, process kill/relaunch, reboot-state restore, duplicate/reordered receipts, clock skew, 30-day disconnect/expired lease, two principals, two tenants, facility revoke, role downgrade, corrupt/interrupted migration, missing vault key, low storage, partial upload, conflict/rejection/recovery, and no gallery writes.
- typecheck, lint, unit, contract, locale, RTL and accessibility tests pass.
- a development prebuild proves SQLCipher/native config generation for iOS and Android without using Expo Go.

## Task 6: Remaining field workflows, inbox, push, and realtime contracts

Add role-gated request creation/tracking, facility-scoped asset search/detail, contextual QR authorization, timer, comments, inventory consumption, correction/defer/omit, manager approval, admin operational views, Inbox, Sync Center, retry/quarantine/recovery, low-storage and lost-device guidance. Keep billing, platform administration, AI/RAG, predictive maintenance, reports, certificates/surveys, personnel, purchasing, sensors, voice, and template builder out of mobile V1.

Add direct APNs/FCM registration abstractions, token rotation/revocation, minimal PII-free payload validation, authorized deep links, `/ws` websocket-only mobile transport, refresh re-authentication, reconnect backpressure, and server-side kill switch handling. Do not claim production push delivery without credentials/device evidence. Do not modify protected production Compose/Caddy files; document the separate Redis adapter/stateless replica/PgBouncer/HA Redis/object-storage ops change-set.

Acceptance:

- role matrix tests cover all six roles and forbidden fields/actions.
- facility/sector manifest tests cover all supported sectors without cross-facility cache bleed.
- push/deep-link/realtime tests cover foreign token/record, revoked device, PII payload rejection, token refresh and reconnect storm backpressure.
- relevant mobile/backend focused suites and package gates pass.

## Task 7: CI, security, store commissioning artifacts, and release evidence

Update root install scripts and GitHub CI so mobile install/typecheck/lint/unit/contract/config gates are mandatory and cached by lockfile. Add locale/screenshot contract gates for EN/TR/AR, mobile-backend contract drift, dependency audit, secret scan, SBOM generation, privacy-manifest diff, iOS privacy report checklist, Google Data Safety inventory, signed artifact SHA attestation format, and immutable commit recording. Do not place credentials in the repository and do not submit or deploy.

Create MASVS 2.1/MASTG 2.0 control mapping, mobile threat model, privacy/data-flow inventory, incident/kill-switch/recovery runbooks, App Store/Google Play metadata drafts, authenticated deletion URL contract, review demo-tenant checklist, TestFlight/Play internal pilot checklist, staged rollout/halt matrix, and honest device-loss RPO disclosure. Include the capacity/load test harness for 25,000 authenticated sessions and 5,000 reconnecting devices per minute, but label local/single-host results as non-production evidence.

Acceptance:

- all requested local automatic gates that do not require signing credentials, native store accounts, production infra, or physical devices pass.
- external/store/device/scale gates remain explicitly BLOCKED or NOT RUN with owners and evidence requirements; no false release-ready claim.
- independent whole-branch review and Neryth fixer-control quality gate report zero unresolved Critical/Important findings before handoff.
