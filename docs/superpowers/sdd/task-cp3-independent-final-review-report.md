# CP3 Independent Final Review

Date: 2026-07-15
Worktree: `/Users/kaantufan/Desktop/neryth-maintenance-cp2-cp4-continued`
Branch: `codex/maintenance-cp2-cp4`

## Scope

This read-only review rechecked the CP3 boundaries that connect maintenance
material usage to inventory and technician requests to purchasing:

- explicit work-order material consume/return commands;
- Decimal quantity and money authority;
- idempotency, optimistic CAS, and immutable movement/audit records;
- material-request approval inbox, notifications, purchase-order conversion,
  and explicit receipt-to-inventory mapping;
- tenant/facility authorization and inactive-facility fail-closed behavior.

## Evidence checked

- `docs/superpowers/sdd/task-cp3-idempotency-final-report.md`
- `docs/superpowers/sdd/task-cp3-work-order-material-rehearsal-report.md`
- `.superpowers/sdd/task-cp3-worker-rehearsal-report.md`
- CP2 facility-scope fix wave and CP4 browser/accessibility final reports
- disposable PostgreSQL 16.11 + pgvector migration and live rehearsal output
- full backend/frontend tests, typechecks, builds, lint, i18n, tenant-scope,
  API-contract, and ops-security gates
- maintenance-type company-scope guard and cross-tenant create/update tests

## Verdict

For the reviewed CP3 functional boundaries: **P0 = 0, P1 = 0, actionable
P2 = 0**.

The following behavior is intentionally explicit and is not a defect:

1. Maintenance approval does not silently deduct a BOM. Stock changes happen
   through the auditable WorkOrderMaterials command; the explicit Apply BOM
   action now creates that same command with a distinct marker and one-time
   guard rather than adding a second side effect.
2. Receipt inventory mapping is explicit. The system does not guess a part or
   facility when a purchase receipt is posted.
3. Decimal fields are authoritative; legacy Float mirrors remain only for
   compatibility and require a separate data-contract migration to remove.

4. Procurement and work-order material commands re-lock the live actor,
   facility assignment and aggregate rows inside their transactions before
   creating a command or stock movement. Detail DTOs expose server-authoritative
   `allowedActions`; the UI fails closed for creator/requester self-approval.

5. Work-order material reads expose persisted `bomApplied` state, and the
   forward-only PostgreSQL migration accepts the BOM marker without weakening
   the six-key manual-consume trigger contract. Disposable PostgreSQL function
   replacement rehearsal passed; this is not a production migration claim.

6. The legacy material-request mutator exports are retained only as deprecated
   fail-closed stubs; all real mutations use the durable procurement command
   workflow with idempotency, outbox delivery, and transaction-time approval.

## Release gate boundary

The functional CP3 review and immutable coverage ratchet are green. Anti-gaming
passes; changed-line coverage is recorded by the final gate after the latest
authorization/DTO wave. All per-file thresholds pass. The remaining boundary is operational:
no production deploy/live migration was authorized, and the live HTTP security
probe requires a running Postgres-backed API fixture.

No production SSH deploy, live tenant migration, provider-backed embedding
apply, or production queue-failure rehearsal was performed. The live HTTP
security probe still needs the approved Postgres-backed API fixture.
