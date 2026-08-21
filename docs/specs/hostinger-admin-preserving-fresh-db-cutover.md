# Hostinger Admin-Preserving Fresh-Database Cutover

Status: implementation specification

## Decision

The owner has declared every tenant/application row and every upload/queue item
on DataHost and Hostinger to be test data. The only real data is the platform
admin control plane. The cutover therefore MUST NOT restore the full DataHost
database and MUST NOT migrate the stale Hostinger database in place.

The target is a fresh database in the existing Hostinger PostgreSQL 16 cluster.
The old Hostinger database and DataHost remain unchanged rollback authorities
until the observation window ends. No paid provider or automatic recharge may
be enabled.

## Immutable source and runtime boundaries

- Every mode requires a clean, exact 40-hex release SHA and a repo migration
  manifest of `migration_name + sha256(migration.sql)`.
- The fresh database migration ledger must match the repo manifest exactly.
  Historical DataHost/Hostinger migration ledgers are never copied.
- Owner credentials are used only by bounded one-off migration/transfer
  processes. Backend and worker retain the non-owner application role.
- No secret, PII, database URL, credential hash, audit body, email, name, IP,
  row ID, token, or source row may be written to stdout, receipts, or logs.
- All external files are canonical absolute paths, regular files, single-link,
  owner-only, opened with `O_NOFOLLOW`, inode-bound, size-bounded, and
  re-attested before and after use.
- All subprocesses use fixed absolute executables, fixed argv, `shell:false`
  where JavaScript is used, a minimal allowlisted environment, and bounded
  timeouts. Caller `PATH`, `NODE_OPTIONS`, `BASH_ENV`, shell functions, preload
  variables, Docker controls, and locale/timezone drift are rejected/scrubbed.
- Every mutating mode has a separate read-only plan, a one-time action token
  bound to exact source/target/SHA/manifest/receipt inputs, and action-time
  revalidation. Unknown or ambiguous state fails closed.
- Crash recovery is journaled and fsynced before the first mutation. Recovery
  touches only exact journal-owned objects and preserves unrelated bytes.

## Authoritative data policy

Hostinger is authoritative for:

- `admin_users`
- `admin_webauthn_credentials`
- `admin_recovery_codes`

DataHost and Hostinger `admin_users` and WebAuthn count/full-row set digests
must be equal at final freeze. There is no automatic merge on mismatch.
DataHost is used only for this final parity proof; no DataHost row is imported.

Hostinger is authoritative for `admin_audit_logs` and `god_audit_logs` as well.
Both tables are copied exactly from Hostinger. Receipts expose counts and set
digests only; a DataHost audit union is forbidden.

The following are never copied:

- `admin_sessions` (target total and active counts must both be zero)
- `platform_provider_states`, `platform_provider_incidents`,
  `platform_provider_signals`
- tenant/application tables, `_prisma_migrations`, Redis state, uploads, RAG
  documents/embeddings, mobile sequence state, and provider telemetry.

Fresh provider state must remain fail closed: one state row,
`senderDisabled=true`, `monitorReady=false`, no active incident, and zero
incident/signal rows. SendGrid remains disabled. Gmail SMTP and OpenAI secrets
are runtime-only owner-controlled environment values, never transfer data.

## Required implementation

Add:

- `scripts/server-switch-admin-control-plane-transfer.sh`
- `scripts/server-switch-admin-control-plane-transfer.test.cjs`
- `scripts/verify-admin-control-plane-cutover-receipt.cjs`
- `scripts/verify-admin-control-plane-cutover-receipt.test.cjs`

Do not weaken or repurpose `scripts/server-switch-db-transfer.sh`.

The transfer script exposes fixed modes:

- `--capture-hostinger`
- `--capture-datahost`
- `--prepare-target`
- `--assemble-target`
- `--verify-target`
- `--prepare-reverse-rollback`

Each mutating mode supports a read-only invocation which prints the exact
approval token and an `--apply` invocation which accepts only that token.
Mode order is enforced by signed/canonical receipts and a durable journal.

## Target database and migration contract

Target names must match a fixed allowlist and cannot equal either source DB.
Create from `template0`, UTF-8, owner `postgres`; revoke PUBLIC and application
CONNECT until final verification. Rehearsal and final use different names.

Run plain `prisma migrate deploy` against the empty target with the exact
release artifact, then run it a second time. Required extensions are `plpgsql`,
`vector`, `pgcrypto`, and `btree_gist`. Successful target ledger rows must equal
the repo migration manifest; unresolved, rolled-back, failed, duplicate, and
extra rows must be zero. Schema and ledger digests must be identical before and
after the second deploy.

The application roles must be least privilege: no superuser, createdb,
createrole, replication, or bypass-RLS. Revoke PUBLIC schema rights, grant only
the required table/sequence/function privileges, provision the `pgboss` schema,
and grant CONNECT only after every transfer and verification invariant passes.

## Capture and assembly contract

Capture has a stable explicit column list per table. Plaintext rows are never
persisted. Bounded `COPY TO STDOUT` streams directly to approved recipient
encryption and detached signing. The manifest contains only table identifier,
column-list digest, row count, canonical row-set digest, ciphertext digest,
source release/schema digest, and UTC capture time.

Imports enter a random owner-only staging schema. PUBLIC and app-role rights are
revoked. In one SERIALIZABLE transaction with 10-second lock timeout and
five-minute statement timeout, lock the six admin tables, prove they start
empty, prove source digests/counts, prove zero orphans/collisions, and insert in
this order:

1. Hostinger `admin_users`
2. Hostinger `admin_webauthn_credentials`
3. Hostinger `admin_recovery_codes`
4. Hostinger `admin_audit_logs`
5. Hostinger `god_audit_logs`

No `setval` is applied. Staging is dropped only after immediate constraint,
count, digest, orphan, provider-state, and empty-tenant/session checks succeed.

## Receipt and verifier

Use canonical JSON with exact keys/types/order, schema version, exact release
SHA, source/target identities, migration manifest digest, DB/schema/extension
digests, per-table counts/set digests, Hostinger-exact audit result,
zero-orphan result,
role/privilege result, provider fail-closed result, tenant/session/document/
embedding zero results, journal cleanup result, and first-target-write state.

The standalone verifier rereads every referenced artifact securely and
recomputes all hashes. It accepts only the pinned Ed25519 principal/namespace
and a fixed root-owned public allowlist. The producer never reads the private
key. Unsigned, wrong-key, caller-selected trust-root, stale, reordered,
extra-key, same-size-tamper, symlink/hardlink, dirty-source, wrong-SHA, and
nonzero cleanup/tenant/session/provider evidence are rejected.

## Runtime acceptance before DNS

- Fresh empty Redis/cache/queues; BullMQ and pg-boss runnable counts zero.
- Empty uploads policy is receipt-bound; old uploads volume remains rollback
  state and is not mounted into the candidate.
- Documents and embeddings are zero.
- AI is OpenAI `gpt-4o-mini` + `text-embedding-3-small` at 1536 dimensions;
  auto-recharge is not enabled. Real provider evaluation uses a disposable DB.
- Gmail SMTP is the default invitation transport; both SendGrid enable flags
  are false.
- ClamAV exact image is healthy; signatures fresh; safe-file and EICAR tests
  pass through the private network.
- Monitor proves exact SHA/images, DB, Redis, backend, worker, frontend,
  ClamAV, queues, disk/memory, public/direct-origin policy, and backup freshness.
- A signed encrypted backup of the fresh target is restored to a disposable DB
  and reproduces exact admin counts/digests before DNS mutation.

## Rollback boundary

Before the first target write, Cloudflare may return to DataHost and DataHost
may be re-enabled. Old Hostinger/DataHost databases remain unchanged. After
the first target write (including an admin login/audit/session), DNS-only
rollback is forbidden: use forward-fix or image rollback against the same
target DB. A reverse server move requires a fresh destination DB and the same
selective control-plane transfer.

## Minimum hostile test matrix

- wrong/dirty SHA and migration manifest drift;
- target/source identity swap and DB-name injection;
- caller PATH/env/preload/Docker/shell-function injection;
- PII/secret/log redaction probes;
- symlink/hardlink/path/inode/same-size mutation;
- partial write and SIGTERM/SIGKILL at every mutation boundary;
- output collision and unrelated-file preservation;
- wrong/extra/missing table or receipt key;
- admin identity/WebAuthn digest mismatch;
- recovery-code union attempt;
- attempted DataHost audit or recovery-code union;
- admin session/provider/tenant/document/embedding nonzero;
- orphan FK, privilege, extension, schema, migration or queue mismatch;
- unsigned/wrong signer/caller trust root/replayed approval token;
- repeated prepare/assemble/verify/recovery idempotence.

No live SSH, database, Docker, DNS, provider, secret, or root action is part of
the source implementation task.
