# CP2–CP4 maintenance implementation progress

Base branch: `codex/maintenance-inventory-procurement-audit-plan` at `be108fa`.
Execution branch: `codex/maintenance-cp2-cp4`.

## Checkpoints

- [x] CP2 component visibility and inventory foundation (bounded implementation green; BOM implicit deduction deliberately excluded)
- [x] CP3 work-order material ledger and procurement workflow (Decimal/CAS/idempotency + disposable worker/material rehearsals green)
- [x] CP4 tenant access, SLA disclosure, capability/offline isolation (focused reviews and hostile browser green)
- [ ] Final PostgreSQL, security, i18n, accessibility, E2E and release gate (disposable-only checks pass, but coverage ratchet remains below the required changed-line/per-file thresholds; production deploy/migration intentionally not run)

## Review rule

Every checkpoint must have focused tests, an independent spec/quality review, and zero unresolved P0/P1/P2 findings before it is marked complete. Production deployment and real-data migration remain outside this implementation branch.

## Closure evidence index (2026-07-15)

- CP2 P1/P2 fix wave: `docs/superpowers/sdd/task-cp2-p1-fix-wave-report.md`
- CP3 work-order ledger rehearsal: `docs/superpowers/sdd/task-cp3-work-order-material-rehearsal-report.md`
- CP3 procurement worker rehearsal: `.superpowers/sdd/task-cp3-worker-rehearsal-report.md`
- CP4 SLA review: `.superpowers/sdd/task-cp4-sla-final-review-report.md`
- CP4 offline/embedding review: `.superpowers/sdd/task-cp4-offline-embedding-final-review-report.md`
- CP4-F browser/axe review: `.superpowers/sdd/task-browser-fixture-final-report.md`
- Branch aggregate: `.superpowers/sdd/task-cp2-cp4-final-review-report.md`

The only intentionally non-automatic behavior is BOM consumption: the ledger
is explicit at work-order material use, while maintenance approval remains
stock-neutral to prevent duplicate deductions. The final release gate is still
open because coverage ratchet closure needs additional route/service/page tests;
the current full test/lint/build pass is not sufficient evidence to mark it
green.
