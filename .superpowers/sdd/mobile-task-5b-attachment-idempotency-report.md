# Mobile Task 5B — Attachment Initialization Idempotency Report

Date: 2026-08-05
Branch: `codex/mobile-app-v1`

## Outcome

Protocol-v2 attachment initialization is now bound to a client-stable evidence UUID and canonical idempotency key. Exact retries reuse the durable attachment row, allocation ID, and private object key; a reused identity with different canonical content returns `IDEMPOTENCY_MISMATCH` and writes a scoped security audit event.

Provider initialization is fenced by a database lease. Concurrent duplicate requests cannot allocate twice or consume reservation/quota twice. A duplicate that arrives while allocation is in progress receives an explicit durable `PENDING` descriptor and retry guidance. The same idempotent POST is the authenticated status/recovery endpoint, so a separate GET endpoint was not added.

## Implementation

- Shared protocol:
  - Added strict lowercase `clientEvidenceId` UUID validation.
  - Added a canonical 16–256 character `idempotencyKey` grammar.
  - Protocol v2 requires both values; protocol v1 remains wire-parse-compatible.
- Backend service:
  - Fails protocol-v1 initialization closed with HTTP 426 before reservation or provider work.
  - Hashes canonical init content together with server-derived company and device identity.
  - Serializes evidence identity and per-device capacity with transaction advisory locks.
  - Revalidates current facility assignment, capability, device session, and entity scope.
  - Returns only an opaque client completion token; the provider upload handle remains encrypted at rest and is never returned.
  - Preserves late-provider timeout cleanup and prevents cleanup from stealing a live initialization lease.
- Database:
  - Added immutable evidence identity, request hash, opaque-token hash, and initialization lease columns.
  - Added unique company/device/evidence and company/device/idempotency-key indexes.
  - Added forward-only migration `20260805110000_mobile_attachment_client_evidence_idempotency` with deterministic legacy backfill, constraints, and an update trigger that rejects identity mutation, lease theft, ownerless provider transition, and token poisoning.
- Tests:
  - Added exact lost-response replay, concurrent duplicate, mismatch/audit, protocol downgrade, opaque response, provider-handle separation, cleanup fencing, migration contract, and hostile PostgreSQL trigger coverage.

## Verification

- Shared attachment schema tests: **8 passed**.
- Shared TypeScript build: **PASS**.
- Focused backend attachment and migration-contract tests: **40 passed**.
- Prisma format, validate, and client generation: **PASS**.
- Backend TypeScript, ESLint, and build: **PASS**.
- Disposable loopback PostgreSQL: all **53 migrations applied**, hostile trigger integration **1 passed**; database `neryth_mobile_attachment_trigger_task5b_0805c` was explicitly dropped and absence verified.
- Raw SQL tenant-scope gate: **PASS** (427 files; 68 call sites, 10 exemptions).
- Upsert tenant-scope gate: **PASS** (427 files; 7 call sites, 0 exemptions).
- Full backend Vitest: **213 files passed, 12 skipped; 4200 tests passed, 98 environment-policy skips**.

An earlier full-suite run had one transient `UND_ERR_SOCKET` failure in the unrelated personnel validation suite. Its exact rerun passed 14/14, and the final full suite above passed cleanly.

## Security and Recovery Properties

- Client-supplied company, principal, or provider object identity is never authoritative.
- The durable row is created before provider allocation; all retries operate on its stable allocation/object identity.
- Provider URLs remain transient response data and are not persisted or logged.
- Provider upload IDs are encrypted at rest; API clients receive a deterministic opaque completion token instead.
- Idempotency mismatch is audited without recording request payloads, hashes, URLs, credentials, or provider handles in the audit metadata.
- Reservation cap and facility quota are evaluated only for a newly created evidence row.
- Kill windows converge through the durable row plus initialization/cleanup fencing; pending rows are recoverable by exact POST replay.

## Boundaries / Not Run

- No production migration or infrastructure change was performed.
- No real S3-compatible provider, malware scanner, presigned multipart upload, or external network integration was exercised. Provider behavior is covered with deterministic test doubles and the database boundary with disposable local PostgreSQL.
- No separate attachment status route was required because exact POST replay returns the durable `READY`, `PENDING`, or `TERMINAL` state.
- No `mobile/**` UI/evidence files were edited or staged by this task.
