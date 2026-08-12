# Task 33 — facility-scoped shift handover remediation

Status: `VALIDATED_LOCAL_SLICE` (live PostgreSQL/browser/native gates remain open)

- Reviewed source checkpoint: `09f0746f9d635f22cc73f8a9f395b3480a05478a`.
- Tenant/facility boundary: all service queries remain tenant-scoped; list
  queries now require an active, non-deleted facility even for organization-wide
  admin reads. Non-admin access still requires an explicit facility assignment.
- Handover boundary: outgoing and incoming actors must differ; an incoming actor
  must be active, non-deleted, assigned to the shift facility and have at least
  `TECHNICIAN` authority. Known validation, including the shift version, fails
  before the transaction. The generic status mutation can no longer bypass the
  workflow by writing `HANDED_OVER` directly.
- Time boundary: timestamps require explicit offsets which must match the
  supplied canonical IANA timezone at each instant, including DST transitions.
  Existing shifts bind subsequent shifts at the facility to the same canonical
  timezone.
- Idempotency: a completed handover can be replayed after the shift entered
  `HANDED_OVER`, but only for the original tenant actor and key.

## Verification

- Focused backend: `26/26` tests passed.
- Full backend: `227` files passed, `4,392` tests passed; `12` files / `78`
  environment-dependent tests skipped.
- Backend typecheck, build and focused lint: passed.
- Full frontend: `135/135` files and `2,596/2,596` tests passed.
- Frontend typecheck/build and full lint: passed.
- Strict i18n parity: `2,864` keys across all 11 locale files; leak check passed.
- Raw-SQL scope, upsert scope and API contract checks: passed.
- Production-task scope check passed against the reviewed immutable checkpoint.

## Residual boundaries

- `Facility` has no canonical timezone column. The service derives the binding
  from existing shifts, so the first-shift concurrent-create race cannot be
  eliminated without a schema/migration decision outside this remediation.
- No disposable PostgreSQL transaction/concurrency receipt or real browser
  receipt was produced in this slice; local unit/static/build evidence is not a
  staging claim.
- Native/mobile shift writes and offline synchronization remain disabled and
  externally blocked; this change does not open that write boundary.
- Dependency installation reported pre-existing high-severity audit findings
  (backend: 1, frontend: 2). They were not changed or triaged in Task 33.
