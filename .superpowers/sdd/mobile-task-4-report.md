# Task 4 Report — Durable sync, change feed, attachments, and deletion requests

## Status

- Result: DONE for the locally eligible backend slice
- Branch: `codex/mobile-app-v1`
- Parent baseline: `c5005a3dc941bee075f97b7e5ee439f2a7080032`
- Commit: this report is committed with the implementation; use the repository log for the immutable SHA
- Production, database tunnel, live PostgreSQL, live object storage, malware-scanner, or live BullMQ access: not used

## What changed

### Durable PostgreSQL ledger

- Added `MobileSyncBatch`, `MobileSyncOperation`, `MobileChangeEvent`, `MobileAttachmentUpload`, and `MobileDeletionRequest` with composite company/facility/user/device ownership.
- Added one forward-only migration, `20260805020000_mobile_durable_sync`, on top of the immutable V7.6 baseline.
- `MobileChangeEvent.sequence` is a database-generated `BIGSERIAL`; cursors carry the decimal `BIGINT` value rather than timestamps.
- Operation IDs and company idempotency keys are unique. PostgreSQL triggers make the complete accepted batch and operation identity/envelope immutable while allowing lifecycle/result columns to advance.
- Domain mutation, change event, applied receipt, and activity audit commit in one transaction. Expected conflicts are persisted only after the domain transaction rolls back, preventing partial completion or inventory writes.

### Protocol and authorization

- Supports protocol N/N-1 (`2` and `1`) with schema version `1`; bootstrap and `/me` advertise the same range.
- Uses canonical recursively key-sorted JSON SHA-256 payload hashes.
- Freezes device signing as Ed25519 over the exact unsigned operation envelope. The active device row supplies a canonical SPKI DER public key; raw signatures and keys accept canonical base64/base64url only.
- Batch acceptance re-derives company, principal, device, session, facility assignment, role/capability, full authorization fingerprint, lease, feature kill switch, signature, payload hash, and dependency graph from current server state.
- A batch and its operations are durably written before the `202 ACCEPTED` response. Exact batch resend returns the same durable receipt; a receipt cannot be moved to another batch, even when its payload hash matches.
- Same-entity input order is materialized as durable implicit dependencies. Independent ready entities are processed with bounded concurrency.
- Retry uses bounded full-jitter exponential delay and honors bounded `Retry-After` values. The original operation row is retried; no child retry operation is created.
- Resending or polling an accepted/processing batch wakes processing again. An exported PostgreSQL recovery poll rediscovers due accepted/retryable rows; PostgreSQL remains the source of truth.

### P0 operation processors

- Added server-FSM/CAS processors for work-order start, pause, and completion submission.
- Added checklist compare-and-set, monotonic meter append with part version CAS, comment append, non-overlapping time append, cleared evidence descriptor append, and inventory consumption.
- Inventory consumption uses the existing immutable `InventoryCommand`, stock movement, quantity parsing, version CAS, sufficient-stock predicate, and work-order material ledger. No stock or meter last-write-wins path was introduced.
- Approval and unknown/admin operations remain online-only and fail with canonical per-operation outcomes.
- Authorization fingerprint, active device, role/facility assignment, capabilities, and the offline-write kill switch are rechecked when the worker actually executes the operation. Stale work is quarantined.

### Change feed

- Added opaque HMAC-signed cursors bound to company, principal, and facility. Invalid, tampered, or cross-scope cursors fail closed.
- `cursor=null` starts a paginated, signed-watermark authoritative My Work snapshot: manager/admin roles receive facility work, requesters receive their created work, and technicians/viewers receive assigned work.
- After snapshot completion, the cursor advances from the captured watermark so changes committed during pagination are not skipped.
- Incremental change rows remain facility-scoped; non-manager roles additionally see only changes authored by their current principal.

### Private attachments

- Added strict init/complete validation, MIME allowlist, 25 MiB per-file limit, 250 MiB facility quota, entity/facility/current-device ownership, and role/capability checks.
- Storage keys are random opaque values with no tenant, attachment, bucket, credential, or public-URL disclosure.
- Multipart intents require bounded HTTPS parts, unique part numbers, bounded expiry, and reject credential-bearing headers or identifiers embedded by a provider.
- Completion verifies provider-reported size, SHA-256, detected MIME, and magic-byte evidence. Objects remain unavailable until a scanner returns `CLEAN`; missing/pending scanner evidence is fail-closed, and malicious/mismatched objects are rejected.
- External provider/scanner calls are outside database transactions; authorization/entity state is rechecked before persistence and completion.

### Privacy deletion requests

- Added idempotent pending-pseudonymization workflow state.
- The request transaction revokes refresh tokens, browser sessions, all mobile devices and refresh digests, push tokens, and the principal authorization revision before returning `202`.
- Audits preserve a stable legal reference but do not copy the free-text reason into audit metadata. The response never claims pseudonymization completed while the workflow is pending.

### API surface

Added exactly these authenticated routes under `/api/v1/mobile`:

- `POST /sync/batches`
- `GET /sync/batches/:batchId`
- `GET /sync/changes`
- `POST /attachments/init`
- `POST /attachments/:attachmentId/complete`
- `POST /privacy/deletion-requests`
- `GET /privacy/deletion-requests/current`

The change-feed facility is carried by the strict `x-neryth-facility-id` header because the frozen shared query schema permits only `cursor` and `limit`. All routes remain behind the existing mobile mutation limiter, CSRF/device boundary, and canonical mobile error wrapper.

## Changed files

- `backend/prisma/schema.prisma`: five durable mobile models, enums, relations, constraints, and indexes.
- `backend/prisma/migrations/20260805020000_mobile_durable_sync/migration.sql`: forward-only tables, indexes, composite foreign keys, checks, `BIGSERIAL`, and immutability triggers.
- `backend/src/config/tenantPrisma.ts`: tenant-scoped delegate allowlist.
- `backend/src/routes/mobile.ts`, `backend/src/routes/mobile.contract.test.ts`: exact seven-route surface and contract coverage.
- `backend/src/services/mobileAuthorizationService.ts`, `backend/src/services/mobileAuthorizationService.test.ts`: protocol N/N-1 advertisement and lease consistency.
- `backend/src/services/mobileSyncProtocol.ts`, `backend/src/services/mobileSyncProtocol.test.ts`: canonical hashing/signing, dependency ordering, signed cursor, and retry primitives.
- `backend/src/services/mobileSyncService.ts`, `backend/src/services/mobileSyncService.test.ts`: transactional batch acceptance, immutable receipts, polling, snapshot/change feed, and hostile acceptance tests.
- `backend/src/services/mobileSyncProcessor.ts`, `backend/src/services/mobileSyncProcessor.test.ts`: P0 domain processors, transactional apply/rollback, retry, concurrency, and authorization recheck.
- `backend/src/workers/mobileSyncWorker.ts`: PostgreSQL-backed wake and recovery-poll adapters.
- `backend/src/services/mobileAttachmentService.ts`, `backend/src/services/mobileAttachmentService.test.ts`: private multipart/scanner boundary and hostile tests.
- `backend/src/services/mobileDeletionService.ts`, `backend/src/services/mobileDeletionService.test.ts`: immediate access revocation and pending pseudonymization workflow.
- `backend/src/types/neryth-shared-mobile.d.ts`: types-only bridge to the real generated shared Task 4 schemas.
- `backend/src/__tests__/mobileSyncMigrationContract.test.ts`: migration and immutable-baseline contract.

## TDD evidence

Initial RED evidence was established before implementation:

- `mobileSyncProtocol.test.ts` failed because the protocol module did not exist.
- `mobileSyncMigrationContract.test.ts` failed because the forward migration did not exist and the placeholder baseline checksum was not accepted.
- `mobileSyncService.test.ts` failed because no durable sync service existed.

Final focused GREEN command:

```text
npm test -- --run src/services/mobileSyncService.test.ts src/services/mobileSyncProcessor.test.ts src/services/mobileAttachmentService.test.ts src/services/mobileDeletionService.test.ts src/services/mobileSyncProtocol.test.ts src/__tests__/mobileSyncMigrationContract.test.ts src/services/mobileAuthorizationService.test.ts src/routes/mobile.contract.test.ts
```

Result:

```text
Test Files  8 passed (8)
Tests       45 passed (45)
```

The hostile set covers N/N-1, expired lease, scope/assertion/hash/signature tamper, role downgrade, exact resend, foreign device/batch/cursor/attachment/deletion scope, cross-batch operation replay, full batch rollback, durable same-entity ordering, mandatory receipt/server version, invalid FSM, checklist/meter/inventory CAS, partial domain rollback, MIME/hash/magic/quota/provider/scanner failures, and canonical outcomes.

## Verification

- `npx prisma format`: PASS.
- `DATABASE_URL=postgresql://...@127.0.0.1:1/neryth DIRECT_URL=... npx prisma validate`: PASS without a database connection.
- Same isolated environment, `npx prisma generate`: PASS.
- `npx tsc --noEmit`: PASS.
- `npm run lint`: PASS with zero warnings.
- `npm run build`: PASS, including the real shared-package preparation step.
- Focused Task 4 suite: 8 files, 45/45 tests PASS.
- Full backend `npm test`: 211 files and 4,127 tests PASS; 11 files / 97 tests skipped by existing environment/policy gates; 0 failures.
- `npm run check:raw-sql`: PASS; 425 TypeScript files, 68 raw-SQL call sites, 10 existing exemptions.
- `npm run check:upsert`: PASS; 425 files, 7 upsert call sites, 0 exemptions.
- `git diff --check`: PASS before commit.
- Baseline migration SHA-256 remains `f191f0257b3dae587e7fc0d5653e992e886d54440b8e63ae16c97ff337f9abd6`.
- Migration lock SHA-256 remains `99836963713b4f5b269ad49af0ed3d7b0b2e336115c2f92dc9ac683d139d0900`.

The first full-suite run had one Task 4-unrelated fixture failure: the existing RAG evaluator called `mkdtemp` under a missing repository-root `tmp/rag-eval-artifacts` parent. Creating only that gitignored parent made the isolated RAG file pass 65/65; the final complete suite then passed with the counts above. No source was changed for that fixture issue.

## Self-review findings addressed

- Closed cross-batch receipt appropriation: operation identity is bound to its original immutable batch, not merely a matching payload hash.
- Persisted implicit same-entity dependency edges so ordering survives crashes/restarts and retry delays.
- Expanded database immutability from a small identity subset to the complete accepted batch/operation envelope.
- Moved terminal conflict persistence outside the domain transaction so partially created maintenance/inventory rows cannot commit on a later CAS conflict.
- Added execution-time authorization and offline kill-switch rechecks.
- Added authorization/entity rechecks around external attachment calls, serializable final quota accounting, opaque random storage keys, and provider credential-header rejection.
- Made APPLIED receipts fail closed when a durable receipt ID or server version is missing.
- Removed the unused cross-batch replay ledger instead of carrying dead semantics that contradicted original-batch retry/poll recovery.

## Risks and limits

- No live PostgreSQL migration or database-level rejection rehearsal was run. Prisma validation/generation and SQL contract tests prove the static boundary, not live migration behavior.
- The production attachment service intentionally returns `503 MOBILE_ATTACHMENT_PROVIDER_UNAVAILABLE` until a real private multipart provider is injected. Scanner absence leaves verified objects `PENDING_SCAN`; no availability claim is made without a clean verdict.
- If a provider initializes an upload but the final serializable authorization/quota transaction rejects it, the remote multipart upload may be orphaned. A provider abort/garbage-collection job is required during object-storage commissioning.
- The PostgreSQL recovery poll adapter is implemented but not registered as a new BullMQ queue in this task. Exact resend and batch status polling wake processing; deployments still need to schedule the exported poll for autonomous retry recovery.
- The initial authoritative snapshot covers current My Work work orders/checklists. Incremental events are emitted for Task 4 mobile-applied operations; this is not a general CDC stream for every legacy web/API mutation.
- A deletion request is database-idempotent, but its successful transaction immediately revokes the caller. If the `202` response is lost, the same revoked credential cannot poll/retry; the authenticated account-recovery/privacy channel must expose the durable request during later lifecycle work.
- The 97 skipped tests remain environment/policy-gated. This is a validated local backend slice, not production or release readiness.

## Recommended next steps

1. Rehearse the migration and composite/immutability constraints against isolated disposable PostgreSQL, then run the opt-in database suites.
2. Commission a private object-storage multipart adapter, abort/cleanup lifecycle, malware scanner, and real clean/malicious fixtures before enabling attachments.
3. Register a bounded autonomous PostgreSQL recovery poll in the worker runtime and prove process-kill/restart behavior.
4. Expand change-event production to legacy online mutation paths or a transactional outbox before treating the incremental feed as global entity CDC.
5. Provide a post-revocation authenticated privacy-status channel for lost deletion responses.
