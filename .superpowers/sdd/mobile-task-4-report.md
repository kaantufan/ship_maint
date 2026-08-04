# Task 4 Remediation Report — Durable mobile sync boundary

## Status

- Result: REMEDIATION COMPLETE — independent spec/security re-review is still pending.
- Branch: `codex/mobile-app-v1`
- Original Task 4 commit: `ff7aa44a68f9a9dfad2dcc384266a711445a496d`
- Remediation commit: recorded in Git after this report is finalized.
- Production, SSH tunnel, live PostgreSQL, object storage, malware scanner, Redis/BullMQ, and deployment: NOT RUN by task policy.

## What changed

### Deletion and recovery credentials

- A durable `User.mobileDeletionRequestedAt` flag closes login, refresh, access-token, offline processing, device, and push paths after a deletion request.
- Credential-valid deletion-pending login never recreates a device/session. It returns only a 15-minute opaque `mobile_privacy_status` token.
- That token is accepted only by `GET /api/v1/mobile/privacy/deletion-requests/current`; access and refresh verifiers reject it.
- Status lookup is bound to company, principal, and deletion-request identity and rechecks the durable deletion flag.
- Pending and unknown principals retain the same public challenge keys and token/challenge lengths.

### Ledger integrity, retry, and ordering

- Operation-to-batch ownership uses `batchId + companyId + facilityId + userId + deviceId`; change-to-operation ownership uses `operationId + companyId + facilityId`.
- Batches persist immutable `deviceSessionId`; execution must match that still-live mobile session.
- DB triggers protect accepted identity/envelope, internal IDs, signed payload, dependencies, monotonic attempts, lifecycle, and processing lock-token transitions.
- Claim/attempt persistence commits before the domain transaction, so rollback cannot erase `attemptCount`.
- Retry uses persisted attempts, bounded exponential full jitter, bounded `Retry-After`, and a 300-second cap.
- Each attempt has a fresh lock token used by domain reads, finalization, terminal outcomes, retry, and stale recovery, closing ABA finalization.
- Same-entity in-batch order derives from signed `clientTimestamp + opId`, not outer array order.
- PostgreSQL advisory transaction locks serialize the canonical company/facility/parent entity across batches and replicas.

### Worker-time and entity authorization

- Execution rechecks company/subscription/trial, user/deletion state, authorization fingerprint, mobile kill switches, facility assignment, role/capability, device/session/revocation/expiry, and offline permission.
- Technician WorkOrder/checklist mutations require current WorkOrder assignment; Part measurements require an active assigned WorkOrder.
- REQUESTER/VIEWER writes remain denied. Entity reads stay tenant/facility scoped.
- PostgreSQL enforces per-company/per-user time-entry interval exclusion across WorkOrders. Mobile maps `23P01` to `TIME_ENTRY_OVERLAP`.

### Convergent change feed

- Events carry `FACILITY`, `ASSIGNEE`, or `REQUESTER` audience, not operation-author visibility.
- ADMIN/SUPER_ADMIN/MANAGER/VIEWER consume facility events; TECHNICIAN consumes assignee events; REQUESTER consumes creator events.
- DB WorkOrder/checklist triggers cover legacy web/API writes. Reassignment sends current data to the new assignee and a `VISIBILITY_REVOKED` tombstone to the old assignee; cancellation/deletion emits tombstones.
- Requester payloads remove assignee/personnel identity.
- Mobile WorkOrder/checklist changes rely on DB CDC only; other append operations emit explicit facility plus actor events.
- Initial sync uses immutable, auth-bound, 30-minute `MobileSyncSnapshot` rows. Signed `snapshotId + lastKey` cursors are stable under live inserts/deletes.
- Snapshot completion advances to the captured `BIGINT` watermark. Empty incremental pages return the same stable cursor.

### Attachments

- Intents require an exact HTTPS hostname allowlist through `MOBILE_ATTACHMENT_UPLOAD_HOSTS` and/or the S3 endpoint.
- Validation rejects userinfo, IP literals, localhost names, unapproved hosts, malformed/wrong-purpose URLs, embedded tenant/attachment IDs, excessive expiry, duplicate parts, and broad headers such as `Authorization` or `X-Api-Key`.
- Provider upload IDs are encrypted at rest; an HMAC digest binds completion.
- Reservations persist expiry, cleanup attempts, and physical deletion evidence.
- Expired uploads abort; rejected remote objects delete; authenticated cancellation uses `DELETE /attachments/:attachmentId`.
- Quota counts every object without `storageDeletedAt`, including rejected objects. Failed deletion cannot release quota.
- Scanner absence stays fail closed; availability requires a clean verdict.

### Autonomous recovery

- API startup registers a bounded 15-second recovery runtime and coordinates shutdown.
- Runtime is process-singleflight, unrefs its timer, bounds tenant/batch work, and continues after one tenant failure.
- Active-company discovery rotates a keyset cursor so later tenants are not starved.
- Only Company IDs are enumerated globally; tenant work uses `getTenantPrisma(companyId)`.
- Stale `PROCESSING` rows become `RETRYABLE` with the processing token cleared. Conditional claim plus advisory lock provides multi-replica safety.
- Expired materialized snapshots are cleaned during tenant polling.

## Changed files

- `backend/prisma/schema.prisma`, `backend/prisma/migrations/20260805020000_mobile_durable_sync/migration.sql`: ownership, deletion flag, session/lock, audiences, snapshots, attachment cleanup, CDC/immutability/lifecycle, and time exclusion.
- `backend/src/services/mobileAuthService.ts`, `mobileTokenService.ts`, `mobileDeletionService.ts`, `backend/src/utils/userAuthorizationVersion.ts`: deletion fail-close and restricted recovery.
- `backend/src/services/mobileSyncProtocol.ts`, `mobileSyncService.ts`, `mobileSyncProcessor.ts`: ordering, snapshots, audiences, committed claims, CAS locks, retry, and authorization.
- `backend/src/services/mobileAttachmentService.ts`: allowlisted multipart boundary and truthful cleanup/quota.
- `backend/src/workers/mobileSyncWorker.ts`, `backend/src/index.ts`: registered autonomous recovery lifecycle.
- `backend/src/config/index.ts`, `backend/.env.example`, `backend/src/config/tenantPrisma.ts`: host configuration and tenant-scoped snapshot delegates.
- `backend/src/routes/mobile.ts`: restricted privacy recovery and attachment cancellation.
- Focused test files cover auth, deletion, routes, protocol, ledger, processor, attachments, recovery, and migration contracts.

## TDD and verification

- Deletion remediation RED: 2 expected failures; GREEN: 33/33.
- Composite/order RED: 2 expected failures; later folded into the expanded hostile set.
- Final focused mobile hostile suite: 9 files, 79/79 PASS.
- Auth/privacy/worker hostile subset: 5 files, 51/51 PASS.
- Config/attachment/processor/recovery/migration subset: 5 files, 89/89 PASS.
- Full backend Vitest: 212 files passed / 11 skipped; 4,141 tests passed / 97 environment-policy skips; zero failures.
- `npm run lint`: PASS, zero warnings.
- `npx tsc --noEmit`: PASS.
- `npm run build`: PASS, including shared preparation.
- `npx prisma generate`: PASS.
- Parser-only `npx prisma validate` with placeholder local URLs: PASS; no DB connection.
- Raw-SQL scope: PASS, 426 files / 68 call sites / 10 existing exemptions.
- Upsert scope: PASS, 426 files / 7 call sites / zero exemptions.
- i18n leak and strict parity: PASS, 2,821 keys in each of 11 locales.
- `git diff --check`: PASS.
- Baseline migration SHA-256 remains `f191f0257b3dae587e7fc0d5653e992e886d54440b8e63ae16c97ff337f9abd6`.

## Risks and limits

- No live/disposable PostgreSQL migration was authorized. Static validation does not prove PL/pgSQL compilation or runtime constraint behavior.
- The time exclusion fails closed if legacy overlapping intervals exist; run a read-only preflight and explicit remediation before migration.
- No real multipart provider, remote abort/delete, scanner, object fixture, or quota reconciliation ran. The service remains unavailable until a provider is injected and hosts are allowlisted.
- A valid live HTTP security gate was NOT RUN. A probe against absent `localhost:3001` returned status zero and is not product evidence; its tracked report was restored exactly.
- The 97 skipped backend tests remain existing environment/policy gates.
- This is a locally validated backend slice, not release readiness. Independent review, isolated PostgreSQL rehearsal, storage/scanner commissioning, and client integration remain gates.

## Required next steps

1. Complete independent spec/security re-review and keep Task 4 open until zero blocking findings.
2. Preflight time overlaps and rehearse migration/FK/lifecycle/CDC/snapshot/exclusion/recovery races on isolated PostgreSQL.
3. Commission the private multipart provider and scanner with real expiry, abort/delete failure, cleanup retry, and quota fixtures.
4. Continue to Task 5 only after Task 4 approval and immutable remediation commit evidence.
