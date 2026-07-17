# CP2–CP4 maintenance implementation progress

Base branch: `codex/maintenance-inventory-procurement-audit-plan` at `be108fa`.
Execution branch: `codex/maintenance-cp2-cp4`.

## Checkpoints

- [x] CP2 component visibility and inventory foundation (bounded implementation green; BOM application is explicit and idempotently guarded)
- [x] CP3 work-order material ledger and procurement workflow (Decimal/CAS/idempotency + disposable worker/material rehearsals green)
- [x] CP4 tenant access, SLA disclosure, capability/offline isolation (focused reviews and hostile browser green)
- [ ] Final production/security release gate (local code/coverage/i18n/tenant-scope/API/ops gates pass; disposable PostgreSQL BOM-trigger migration rehearsal passes; live HTTP security probe still needs the approved Postgres tunnel/API fixture; production deploy/migration intentionally not run)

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
is explicit at work-order material use, and the maintenance detail now has an
explicit, one-time guarded “Apply BOM” action that routes through the same
command/audit contract. The Apply BOM marker is accepted by a forward-only
PostgreSQL trigger patch, and the material detail projects persisted BOM state
after reload. Procurement and work-order mutations lock and revalidate live
authorization rows inside their transactions. The remaining release gate is
the externally blocked live HTTP security probe and the separately authorized
production boundary.

## Security route closure — `security_test_16_tem`

Base: `b3d542f`.

- [x] Wave 1: `adminAuth.ts` + `auth.ts` (33/33 PASS; commits `cfa06c5..a4eb92a`; independent spec and quality review Approved)
- [x] Wave 2A1: authorization writers, tenant access, facility/personnel,
  recovery/platform, rank batch and demo clear (204 PASS / 105 FAIL / 76
  UNKNOWN; independent spec/quality review Approved; 856/856 unified tests)
- [ ] Wave 2A2: platform admin tenant/domain/user routes (11 owned FAIL rows)
- [ ] Wave 2B: remaining personnel/facility access routes
- [ ] Wave 3: work-order/maintenance routes
- [ ] Wave 4: inventory/procurement routes
- [ ] Wave 5: reports/AI/integrations and remaining route files
- [ ] Wave 6: unresolved custom guards and dynamic mounts
- [ ] Final route gate: zero FAIL and zero UNKNOWN
- [ ] Final whole-branch security review and full gates
