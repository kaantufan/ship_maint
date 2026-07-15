# CP3 Independent Final Review

Date: 2026-07-15
Worktree: `/Users/kaantufan/Desktop/neryth/neryth-maintenance-cp2-cp4`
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

## Verdict

For the reviewed CP3 functional boundaries: **P0 = 0, P1 = 0, actionable
P2 = 0**.

The following behavior is intentionally explicit and is not a defect:

1. Maintenance approval does not silently deduct a BOM. Stock changes happen
   through the auditable WorkOrderMaterials command; a future BOM action must
   create that same command rather than add a second side effect.
2. Receipt inventory mapping is explicit. The system does not guess a part or
   facility when a purchase receipt is posted.
3. Decimal fields are authoritative; legacy Float mirrors remain only for
   compatibility and require a separate data-contract migration to remove.

## Release gate boundary

The functional CP3 review is green, but the branch is not warning-free yet:
the immutable coverage ratchet fails on the aggregate change. Anti-gaming
passes; changed-line coverage is backend **65.59%** and frontend **76.07%**,
both below the required **80%**, with additional per-file route/service/page
threshold failures. This is a release-blocking test-coverage item, not a CP3
authorization or data-integrity finding.

No production SSH deploy, live tenant migration, provider-backed embedding
apply, or production queue-failure rehearsal was performed.
