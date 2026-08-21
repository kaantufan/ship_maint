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
  bound to canonical configuration bytes, exact recipient bytes and OpenPGP
  fingerprint, measured Hostinger/DataHost/target PostgreSQL cluster identities,
  source/target/SHA/manifest/receipt inputs, and a random nonce. Configuration,
  recipient, source, or target replacement invalidates the token. Every binding
  is remeasured after durable intent and immediately before mutation. Unknown or
  ambiguous state fails closed.
- Crash recovery is journaled and fsynced before the first mutation. Recovery
  touches only exact journal-owned objects and preserves unrelated bytes.
  Token-specific journals have terminal `verified` or `recovered` states;
  recovery is idempotent, accepts empty/partial exact-owned outputs, rejects
  foreign replacements, removes the interrupted plan, and requires a fresh
  nonce/token before retry.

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

Each implemented mutating mode supports a read-only invocation which prints the exact
approval token and an `--apply` invocation which accepts only that token.
Mode order is enforced by signed/canonical receipts and a durable journal.
`--prepare-reverse-rollback` is intentionally fail-closed with
`NOT_IMPLEMENTED`; it cannot publish a receipt or advance workflow state until
a separately reviewed fresh-destination preflight exists.

## Target database and migration contract

Target names must match a fixed allowlist and cannot equal either source DB.
Create from `template0`, UTF-8, owner `postgres`; revoke PUBLIC and application
CONNECT through durable final receipt publication. Rehearsal and final use different names.

Run plain `prisma migrate deploy` against the empty target twice, but never
through host npm, a host checkout executable, or mutable host `node_modules`.
The runner uses the configured exact backend image ID and repository digest
with `--pull never`; attests the image and Docker daemon before and after each
run; and runs non-root with a read-only root filesystem, no-new-privileges, all
capabilities dropped, and a bounded noexec tmpfs. The owner password is securely
read from its owner-only file and delivered only on the container's stdin; it is never placed in
Docker `Config.Env`, argv, stdout, stderr, or a receipt. Required extensions are `plpgsql`,
`vector`, `pgcrypto`, and `btree_gist`. Successful target ledger rows must equal
the repo migration manifest; unresolved, rolled-back, failed, duplicate, and
extra rows must be zero. Schema and ledger digests must be identical before and
after the second deploy.

Before the first target mutation, the recursive membership closure must equal
exactly the login `neryth_app` role plus the existing NOLOGIN
`app_tenant_role`. The latter is the documented RLS policy role; it is not a
general privilege bundle. Any third role is denied, including every predefined
`pg_*` role (`pg_execute_server_program`, `pg_write_all_data`, server-file
roles, and similar future privilege bundles). The pre-mutation query also
rejects superuser, createdb, createrole, replication, bypass-RLS, wrong login
state, membership `ADMIN OPTION`, a non-inherited RLS edge, owner-role, and
reserved-role states. This gate runs before
`CREATE DATABASE`; the full gate runs again against the migrated target
immediately before the final receipt.

The final allowlist covers the target database and every non-system schema,
relation, sequence, column ACL, function, and independently grantable type. It
also evaluates every `pg_default_acl` row, including global function/type
defaults for objects created by both `postgres` and the application role and
schema-specific application grants for owner-created objects. PUBLIC,
grant-option, alternate-grantor, alternate-role, unexpected-schema, inherited,
and column-only grants are rejected. Existing and default type privileges are
revoked from PUBLIC and granted only to the application in `public`/`pgboss`;
function execution remains signature-allowlisted. The privilege digest includes
the recursive membership closure, ownership, all non-system object ACLs, and
all default ACL rows so same-size or out-of-band ACL drift changes the receipt.

Broad `EXECUTE ON ALL FUNCTIONS` is forbidden. Provision `pgboss`, but keep
application CONNECT revoked and prove there are no application writer sessions
through final receipt publication. Activation/CONNECT is a separately approved
operation outside these six source modes.

## Capture and assembly contract

Capture has a stable explicit column list per table. Plaintext rows are never
persisted. Bounded `COPY TO STDOUT` streams directly to approved recipient
encryption and detached signing. The manifest contains only table identifier,
column-list digest, row count, canonical row-set digest, ciphertext digest,
source release/schema digest, and UTC capture time.

The application role must have CONNECT revoked and all other source client
sessions must be zero before capture. The full approved row-set, schema,
cluster-identity, and freeze digests are checked again after capture,
immediately before assembly, and immediately before final verification. Any
post-capture admin, WebAuthn, recovery-code, admin-audit, or god-audit mutation
rejects the action; a capture receipt is never treated as a continuing freeze.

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
embedding zero results, journal cleanup result, immutable migration image/
daemon evidence, and measured writer-block state. A final receipt may be
created only after the mode result is verified, staging/temporary cleanup
completes, the journal is durably rewritten to terminal `verified`, and that
exact journal is securely reread. The receipt references the journal
path/size/digest as a required artifact. SIGKILL may leave a recoverable pending
journal or no receipt, but never a valid PASS receipt bound to a pending journal.

The standalone verifier rereads every referenced artifact securely and
recomputes all hashes, including the exact terminal journal. It independently
requires a clean expected repository HEAD with tracked, staged, and untracked
files considered and rebuilds the migration manifest from that clean tree. It
accepts only the pinned Ed25519 principal/namespace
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
  auto-recharge is not enabled. Gmail SMTP is the default invitation transport;
  both SendGrid enable flags are false. These provider flags come from the
  signed runtime-acceptance artifact bound to exact backend image ID/digest,
  daemon digest, and sanitized runtime-environment digest; database queries may
  not hardcode them. Real provider evaluation uses a disposable DB.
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
- repeated prepare/assemble/verify/recovery idempotence;
- poisoned host Prisma/npm/node_modules, mutable image tag, changed daemon,
  secret-in-argv/Config.Env, and missing container hardening;
- canonical-config mutation, recipient replacement/fingerprint swap, measured
  source/target cluster swap, and every post-capture admin-table mutation;
- receipt-before-terminal-journal, same-size journal tamper, writer/CONNECT
  activation before receipt, recursive-role escalation, unexpected ownership,
  predefined-role inheritance, extra schema/column/type/default ACL or function
  EXECUTE, relevant untracked file, and fake reverse PASS;
- kill -> exact-owned recovery -> fresh token -> success, including empty and
  partial output artifacts.

No live SSH, database, Docker, DNS, provider, secret, or root action is part of
the source implementation task.
