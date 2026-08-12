# Task 33 — facility-scoped shift handover remediation

Status: `VALIDATED_LOCAL_SLICE` (browser/native gates remain open)

- Remediation base checkpoint: `eb46838f56f293e167c19fff452bdb17f2e5789b`.
- Re-gate SHA chain: `071a2ffab9213dd981654c7b209c29247d17877c`
  (reviewed parent) -> `2c150114a197f14c9d5c5c7d3bd239c298e9cd9d`
  (exact tested implementation, `fix(shifts): authorize handover catch replays`).
- Machine-readable receipt:
  `docs/reports/neryth-prod-12aug/task-33-shift-handover-regate-evidence.json`.
  Its detached SHA-256 is recorded in the adjacent `.sha256` sidecar.
- Tenant/facility boundary: all service queries remain tenant-scoped; list
  queries now require an active, non-deleted facility even for organization-wide
  admin reads. Non-admin access still requires an explicit facility assignment.
- Handover boundary: `incomingUserId` is required and must differ from the
  outgoing actor. Facility state, both users, canonical DB roles, active/delete
  state, facility assignments, shift state/version, idempotency, open-work-order
  snapshot, CAS, handover and audit are rechecked or written in one transaction.
  Locks use one deterministic order: company/facility advisory lock, facility
  row, users by ID, assignments by user ID, then shift. No known validation is
  left between the irreversible CAS and audit commit. The generic status
  mutation cannot write `HANDED_OVER` directly.
- Time boundary: timestamps require explicit offsets which must match the
  supplied canonical IANA timezone at each instant, including DST transitions.
  The facility row is locked while the existing binding is checked and the new
  shift is created, serializing the two-first-shift race without a second
  timezone source of truth.
- Idempotency: request fingerprints are stored by an additive migration. A
  completed create or ACK replays only for the original actor, key and exact
  payload; different payloads fail closed. ACK locks its handover row before
  checking replay or applying its versioned mutation. Create catch replays also
  reacquire the facility boundary, both user rows, facility assignments and
  shift row before reading the committed handover. Internal fingerprints are not
  returned by the API.

## Verification

- Focused backend: `58/58` service/route/migration/integration tests passed. All
  `13/13` real PostgreSQL
  interleaving tests passed against an isolated PostgreSQL 16 database migrated
  by a `NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE` application role.
- Fresh-database migration: all `50/50` migrations deployed successfully after
  moving the referenced composite unique indexes ahead of their foreign keys;
  the Task 33 shift migration also reapplied idempotently.
- Full backend (opt-in database suites disabled and covered separately above):
  `228` files passed, `4,411` tests passed; `13` files / `91`
  environment-dependent tests skipped.
- Backend typecheck, build, full lint, Prisma generation and schema validation:
  passed.
- Full frontend: `135/135` files and `2,596/2,596` tests passed.
- Frontend typecheck/build and full lint: passed.
- Strict i18n parity: `2,864` keys across all 11 locale files; leak check passed.
- Raw-SQL scope, upsert scope and API contract checks: passed.
- Production-task scope check passed against the remediation base checkpoint.

## Residual boundaries

- `Facility` still has no canonical timezone column. The facility-row lock makes
  concurrent first creation deterministic, but deleting every shift removes the
  derived binding and permits a later shift to establish another timezone.
- The opt-in PostgreSQL suite covers assignment revoke, facility deactivation,
  incoming-user soft delete, competing first timezones, same-key create/ACK,
  payload mismatch and audit rollback. The disposable database and container
  were removed after the successful receipt; no real browser receipt is
  claimed.
- Native/mobile shift writes and offline synchronization remain disabled and
  externally blocked; this change does not open that write boundary.
- Dependency installation reported pre-existing high-severity audit findings
  (backend: 1, frontend: 2). They were not changed or triaged in Task 33.
