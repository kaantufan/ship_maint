# Task 4 Remediation Report — Durable mobile sync boundary

## Status

- Result: COMPLETE — final independent spec/security review APPROVED with zero Critical, Important, or Minor findings at `51acb6986f639561a0fb5f5ff27e2877daa806d0`.
- Branch: `codex/mobile-app-v1`
- Original Task 4 commit: `ff7aa44a68f9a9dfad2dcc384266a711445a496d`
- First remediation commit: `6bba176bf129c0d846760d4808a441dd06688c0b`
- This remediation wave: recorded by the commit containing this report.
- Production, SSH tunnel, live/disposable PostgreSQL, object storage, malware scanner, Redis/BullMQ, and deployment: NOT RUN by task policy.

## What changed

### Account-wide deletion fail-close

- `mobileDeletionRequestedAt` is now part of the common authentication eligibility policy. Ordinary web login, session creation, token-pair issuance, refresh rotation, HTTP access-token refresh, socket refresh, mobile authentication, and offline execution all deny a pending deletion request.
- Eligibility requires an explicitly selected `mobileDeletionRequestedAt === null`. An omitted/`undefined` field fails closed; canonical production projections select the field.
- The only override is the mobile privacy-recovery path, which may issue its restricted 15-minute `mobile_privacy_status` token without creating a device/session or ordinary access/refresh credentials.
- Creating a deletion request immediately invalidates the in-memory user cache and disconnects the user's live personnel sockets after the durable transaction commits.

### Signed operation integrity and TOCTOU closure

- A frozen operation-to-entity matrix binds all nine P0 operation types to `WorkOrder`, `WorkOrderChecklist`, or `Part`.
- Signed entity-type mismatches are rejected after signature validation but before ledger acceptance. Execution repeats the check before advisory locking and domain reads so a poisoned persisted row cannot alter the serialization key or authorization target.
- The processor locks the authoritative parent WorkOrder row(s) with tenant, facility, deletion, assignment, and active-status scope using `FOR UPDATE` before domain mutation. Checklist operations lock their signed parent; measurements lock the active WorkOrders authorizing the metered Part.
- Manual comment, time, evidence, inventory, and measurement append events target the current locked WorkOrder assignee(s) and requester(s), never the operation actor. Requester payloads strip personnel identity fields.

### Convergent CDC and immutable receipts

- WorkOrder facility moves emit parent plus every checklist tombstone to all old facility/assignee/requester audiences and current parent plus every checklist item to the new audiences.
- Assignee/requester changes similarly revoke the old audience and publish current state to the new audience. Nullable facility transitions and restoration from cancelled/deleted visibility are handled without leaving stale checklist rows.
- Hostile cursor tests prove old-facility/old-assignee convergence, new-facility/new-assignee current state, parent/child pairing, and cross-facility cursor rejection.
- Terminal operations (`APPLIED`, `CONFLICT`, `REJECTED`, `QUARANTINED`) and completed batches are immutable as complete database rows, not only selected receipt fields. Valid lifecycle, lock-token, attempt, `processedAt`, `completedAt`, and applied-version rules remain enforced.

### Attachment compensation and quota truth

- Multipart intent validation requires the decoded URL path to equal the exact opaque object key; suffix, prefix, and nested-object confusion are rejected.
- A provider allocation is persisted immediately with encrypted upload ID before intent validation and post-initialize authorization/persistence checks. Later failures force an abort through the durable row.
- Failed aborts remain `UPLOADING`, retain quota, become immediately cleanup-eligible, and are retried from the ledger. Completion/scanner/authorization/transaction failures mark the row rejected and force remote delete.
- Failed remote delete retains quota (`storageDeletedAt = null`) and cleanup evidence until a later durable cleanup succeeds. Scanner absence remains fail closed.

### Recovery and migration discipline

- Recovery discovers due `ACCEPTED`/`RETRYABLE` work and also `PROCESSING` batches whose operations are all terminal, closing the crash-after-last-operation/before-batch-finalize gap.
- Batch completion is conditional on `status = PROCESSING`, compatible with terminal row immutability and concurrent recovery.
- The previously committed migration `20260805020000_mobile_durable_sync` was restored byte-for-byte. All corrections live in the forward-only `20260805040000_mobile_durable_sync_remediation` migration.
- The forward migration adds/backfills session, audience, snapshot, attachment-cleanup, and deletion state; replaces lifecycle guards; installs CDC and immutable-event triggers; and adds the time-entry overlap exclusion.

## Changed files

- Prisma: `backend/prisma/schema.prisma`, restored original migration, and new `backend/prisma/migrations/20260805040000_mobile_durable_sync_remediation/migration.sql`.
- Authentication/deletion: `backend/src/utils/userAuthorizationVersion.ts`, `backend/src/services/authService.ts` consumers, `mobileAuthService.ts`, `personnelAuthorizationService.ts`, `backend/src/middleware/auth.ts` consumers, and `backend/src/routes/mobile.ts`.
- Sync/recovery: `backend/src/services/mobileSyncProtocol.ts`, `mobileSyncService.ts`, `mobileSyncProcessor.ts`, and `backend/src/workers/mobileSyncWorker.ts`.
- Attachments: `backend/src/services/mobileAttachmentService.ts`.
- Tests: focused auth, socket, route, attachment, protocol, sync, worker, migration-contract, and canonical fixture coverage under `backend/src/**`.

## TDD and verification

- Final focused mobile/auth/migration suite: 14 files, 257/257 PASS.
- Fail-closed projection/legacy-fixture suite: 7 files, 295/295 PASS.
- Full backend Vitest: 213 files passed / 11 skipped; 4,158 tests passed / 97 environment-policy skips; zero failures.
- One intermediate parallel focused run saw a local limiter HTTP socket close; the test passed isolated 5/5, the repeated focused suite passed 257/257, and the full suite passed.
- `npm run build`: PASS, including shared preparation.
- `npm run lint`: PASS, zero warnings.
- `npx tsc --noEmit`: PASS.
- `npx prisma format`: PASS and applied canonical formatting.
- Parser-only `npx prisma validate` with placeholder loopback URLs: PASS; no database connection.
- `npx prisma generate`: PASS with Prisma Client 5.22.0.
- Raw-SQL scope: PASS, 427 files / 68 call sites / 10 existing exemptions.
- Upsert scope: PASS, 427 files / 7 call sites / zero exemptions.
- i18n leak and strict parity: PASS, 2,821 keys in each of 11 locales.
- `git diff --check`: PASS.
- Original Task 4 migration SHA-256: `61b5f16b92b72627824c397f32542ea4543b9c4e782c2a9dad3845c973739825`, exactly matching `ff7aa44`.
- Forward remediation migration SHA-256: `dddcb67fdf0ad4e50e5b3778c53c204d61540df2b53bcc04ce35b83bb0a83372`.
- Squashed baseline SHA-256: `f191f0257b3dae587e7fc0d5653e992e886d54440b8e63ae16c97ff337f9abd6`.

## Risks and limits

- No live/disposable PostgreSQL migration was authorized. Prisma validation does not compile PL/pgSQL or prove runtime FK/trigger/exclusion behavior.
- The time-entry exclusion fails closed if legacy overlapping intervals exist. A read-only overlap preflight and explicit remediation are required before migration deploy.
- No real multipart provider, remote abort/delete, scanner, object fixture, or quota reconciliation ran. The service remains unavailable until a provider is injected and upload hosts are allowlisted.
- The 97 skipped tests remain existing environment/policy gates; they are not counted as product proof.
- This is a locally validated backend slice, not release readiness. Independent review, isolated PostgreSQL rehearsal, storage/scanner commissioning, and client integration remain gates.

## Required next steps

1. Commission the private multipart provider and scanner with real exact-key, allocation tombstone/idempotency, expiry, abort/delete failure, cleanup retry, malware and quota fixtures before attachment enablement.
2. Keep the opt-in hostile PostgreSQL trigger harness in the release gate and repeat it against the commissioned release database image.
3. Continue to Task 5 from the approved immutable Task 4 boundary.

## Final closure addendum (2026-08-05)

- Final commit range: `ff7aa44..51acb69`; final independent verdict: APPROVED, zero Critical/Important/Minor findings.
- Provider lifecycle and cleanup were converted from inferred state to durable, separately fenced allocation, completion, cleanup and provider-result phases. Every external provider/scanner call is bounded, cancellable and surrounded by lease ownership checks.
- Concurrent duplicate completion, stale discovery, expired lease recovery, ABORT/DELETE monotonicity, late initialization, evidence immutability, completion-hash poisoning and caller-settable PostgreSQL session-state bypasses have hostile regression coverage.
- Forward-only migrations preserve every previously committed migration byte-for-byte. Migration `1000` SHA-256 is `934fb1c63eeaba2d62b2e20bfb60aecd8e3c2610e26cb8543593533f184ffe6b`.
- Final backend result: 4,182 active tests passed / 98 existing policy or opt-in skips. Focused hostile/migration set: 35/35. The committed opt-in PostgreSQL harness also passed 1/1 on disposable PostgreSQL 16/pgvector after all migrations and the container was removed.
- Real object storage and malware-scanner commissioning remain NOT RUN; no production deployment or migration occurred.

## Final narrow attachment allocation and recovery remediation (2026-08-05)

- A quota-counted immutable `STAGED` reservation and client allocation ID are committed before `provider.initialize`. The transaction serializes the principal/device cap with a PostgreSQL advisory lock and rejects a sixth active cross-facility reservation with canonical `429 MOBILE_ATTACHMENT_ACTIVE_RESERVATION_LIMIT`, before any provider call.
- Provider initialize, abort, delete, and reconcile contracts carry the allocation ID. Cleanup only records `storageDeletedAt` after `ABSENT`; non-absence or provider failures retain the reservation, persist attempts/backoff, and clear the lease. No real adapter is asserted to satisfy this contract.
- Completion failures before provider finalization use multipart abort only. Successful completion records `UPLOADED` plus immutable `finalizedObjectAt` before scanner, authorization, or domain work; subsequent failure uses delete.
- Recovery is invoked by the mobile sync runtime independently of new initialization. It uses tenant-scoped keyset traversal (100-row pages, 500-row bounded maximum), conditional cleanup leases, expired `STAGED`/`UPLOADING` recovery, finalized-object cleanup, failed cleanup retries, and per-tenant continuation.
- Added only `20260805050000_mobile_attachment_allocation_recovery`; prior Task 4 remediation and baseline hashes remain unchanged. New migration SHA-256: `3c35101ce14f47322595f8e0648a2aabaa2b47df44fb0895d9ac12b450d48413`.

### Final narrow verification

- RED: 2/12 intentionally hostile failures (missing pre-provider `STAGED` ledger and missing durable finalized phase). GREEN: focused attachment/worker/migration contracts 23/23.
- Full backend Vitest: 213 files / 4,164 passed; 11 files / 97 existing environment-policy skips.
- Backend `tsc --noEmit`, lint, build; Prisma format, parser-only validate with loopback placeholders, and generate: PASS.
- Root raw-SQL, upsert, i18n leak, strict parity (2,821 keys × 11 locales), and `git diff --check`: PASS.

### Remaining boundary

- No live PostgreSQL, object provider, scanner, Redis/BullMQ, or external service was used. Provider commissioning must demonstrate the required `ABSENT|MULTIPART|OBJECT` reconciliation result before upload enablement; the default service remains fail-closed without an injected allowlisted adapter. Independent review remains the Task 4 close gate.

## Attachment lifecycle and cleanup fencing correction (2026-08-05)

- Result: LOCAL REMEDIATION GREEN — the fresh independent re-review is still pending, so Task 4 remains open.
- The attachment ledger now records an explicit monotonic provider lifecycle (`ALLOCATING -> MULTIPART -> OBJECT -> ABSENT`), explicit cleanup action (`ABORT` or `DELETE`), cleanup reason, and provider-absence evidence. Healthy `AVAILABLE`, `PENDING_SCAN`, and `QUARANTINED` rows have no cleanup action and are never selected by background recovery.
- `provider.complete()` changes the in-process phase to `OBJECT` immediately on return. A later finalized-ledger, scanner, authorization, or domain-transaction failure therefore compensates with `DELETE`; failures before that boundary retain `ABORT`. An authoritative provider `OBJECT` reconciliation durably promotes `ABORT` to `DELETE` and never regresses on retry.
- Every background post-provider mutation is fenced by the exact, still-unexpired cleanup lease token. A stale worker cannot record success, release quota, change action, or schedule failure after another replica owns the row. Provider absence and `storageDeletedAt` are committed together; quota remains counted on provider or ledger failure.
- User cancellation first writes a durable cleanup action and `REJECTED` state. Crash recovery therefore cannot strand a cancelled healthy object outside the cleanup selector.
- Committed migration `20260805050000_mobile_attachment_allocation_recovery` remains byte-identical. New forward-only migration `20260805060000_mobile_attachment_cleanup_fencing` backfills the provider phase/action/evidence ledger and adds database guards for provider upload metadata, lifecycle/action monotonicity, lease pairing/ownership, finalized evidence, and absence-before-quota-release.

### Correction TDD and verification

- RED: five targeted failures proved healthy-object over-selection, wrong ABORT after successful provider completion plus ledger failure, loss of the ABORT retry intent, stale-lease mutation, and missing database lifecycle/evidence guards.
- GREEN: attachment, worker-runtime, and migration-contract suite 28/28; backend TypeScript, lint, and build PASS.
- Full backend Vitest: 213 files passed / 11 skipped; 4,169 tests passed / 97 existing environment-policy skips; zero failures.
- Prisma format, parser-only validate with loopback placeholders, and generate PASS. No database connection was made.
- Raw-SQL scope PASS (427 files, 68 call sites, 10 existing exemptions); upsert scope PASS (427 files, 7 call sites, zero exemptions); strict i18n parity/leak PASS (2,821 keys in each of 11 locales); `git diff --check` PASS.
- Immutable SHA-256: baseline `f191f0257b3dae587e7fc0d5653e992e886d54440b8e63ae16c97ff337f9abd6`; 0200 `61b5f16b92b72627824c397f32542ea4543b9c4e782c2a9dad3845c973739825`; 0400 `dddcb67fdf0ad4e50e5b3778c53c204d61540df2b53bcc04ce35b83bb0a83372`; 0500 `3c35101ce14f47322595f8e0648a2aabaa2b47df44fb0895d9ac12b450d48413`. New 0600 SHA-256: `0a382d5aa0d8d37a14c0e1b206c6b98891e9fb62e9ef546099f3d89e931728d5`.

### Still not proven

- Live/disposable PostgreSQL migration and trigger execution, a real private multipart adapter, scanner, Redis/BullMQ, production, and deployment were not run by task policy. Static parser/unit evidence cannot replace those commissioning gates.
