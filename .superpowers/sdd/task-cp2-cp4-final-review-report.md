# CP2–CP4 Final Review and Unresolved-Items Register

Date: 2026-07-15
Worktree: `/Users/kaantufan/Desktop/neryth/neryth-maintenance-cp2-cp4`
Branch: `codex/maintenance-cp2-cp4`
Base: `be108fa`
Production deploy/migration: **not performed**

## Final bounded verdict

For the implemented CP2–CP4 scope, the independent review loop found and
closed the actionable P1 authorization, facility-scope, inventory, notification,
offline, SLA, embedding, and browser-accessibility defects. Current bounded
functional verdict: **P0 = 0, P1 = 0, actionable P2 = 0**. This is not yet a
warning-free release verdict: the coverage ratchet is red and is listed below
as an explicit release blocker.

## Friend feedback mapping

### 1. Maintenance form: system/part is missing

Closed for the facility-scoped flow. Facility → system → part queries now use
active parent predicates and facility-aware React Query keys. Running-hours
POST/GET no longer treats `PartAssignment` as an access grant; the actor's
active facility assignment is authoritative. Inactive/deleted facilities and
parents fail closed without leaking metadata. Inventory loading/error/empty
states have separate translated UI states with retry.

Evidence: `docs/superpowers/sdd/task-cp2-p1-fix-wave-report.md` — backend
focused 339/339, affected frontend 44/44, full backend 2860 passed/37 skipped,
full frontend 2093 passed.

### 2. Work order material quantity must decrement inventory

Closed through the explicit WorkOrderMaterials ledger. Consume/return commands
use Decimal quantities, inventory and line CAS versions, immutable
`WORK_ORDER_USE`/`WORK_ORDER_RETURN` movements, durable idempotency replay, and
facility/tenant authorization. A real PostgreSQL 16.11 disposable rehearsal
consumed and returned `0.5`, restored stock exactly, and replayed both keys
without duplicate movements.

Evidence: `docs/superpowers/sdd/task-cp3-work-order-material-rehearsal-report.md`.

### 3. Who approves purchase/material requests and where?

Closed for the durable in-app path. Technician material requests create a
manager-scoped pending inbox item; the notification bell exposes the pending
approval CTA only after the authenticated principal/capability boundary is
ready. Submit commands, audit rows, notification outbox rows, worker leases,
and in-app delivery are idempotent. A real disposable worker rehearsal showed
one claim/send and a second drain with zero duplicates; receipts require
explicit inventory mapping.

Evidence: `.superpowers/sdd/task-cp3-worker-rehearsal-report.md` and final
CP4-F browser aggregate below.

### 4. Main account cannot receive manager/admin role

Closed for the supported tenant-access contract. Access Management and the
tenant-access routes are deny-by-default, capability-scoped, facility-aware,
and distinguish tenant `ADMIN`/`SUPER_ADMIN` from manager/technician roles.
Self-elevation is rejected; controlled recovery is an audited, separate
operator path rather than a UI bypass.

Evidence: CP4 capability/access focused suites and the tenant-admin recovery
runbook under `docs/runbooks/`.

### 5. SLA configuration is unnecessary

Implemented as optional/progressive disclosure, not removed. Disabled
facilities do not require SLA setup; only the exact tenant-admin capability can
configure it, while operational status projections remain available to allowed
roles. Removing the schema/module entirely would be a separate product and
migration decision.

Evidence: `.superpowers/sdd/task-cp4-sla-final-review-report.md` — backend
52/52 and frontend 50/50 focused tests.

## Independent reviewer closures

- CP2 reviewer P1/P2 wave: `docs/superpowers/sdd/task-cp2-p1-fix-wave-report.md`.
  It closed running-hours ACL/scope, maintenance actor scope and
  SUPER_ADMIN handling, manager work-order scope, active work-order parents,
  inventory error/retry UX, facility-aware part cache keys, and inactive
  facility cascade.
- CP3 idempotency/CAS review: `docs/superpowers/sdd/task-cp3-idempotency-final-report.md`.
  Draft PO create/update, Decimal authority, relation safety, and work-order
  material replay are covered.
- CP4 SLA review: `.superpowers/sdd/task-cp4-sla-final-review-report.md`.
- CP4 offline/embedding review: `.superpowers/sdd/task-cp4-offline-embedding-final-review-report.md`.
- CP4-F hostile browser review: `.superpowers/sdd/task-browser-fixture-final-report.md`.

## Browser and accessibility evidence

The guarded disposable fixture was rotated only through the explicit previous
nonce contract. Final serial run:

```text
npx playwright test tests/e2e/07-cp4-hostile-browser.spec.ts --reporter=line
→ 9 passed, 0 failed, 0 skipped (56.7s)
```

Complete-document axe artifacts for 360, 390, 768, and 1440 widths all have
`violations: []` and `incomplete: []`. The run also covered notification
approval deep-linking, technician request creation, requester self-approval
denial, fractional receipt, capability denial/facility switching, SLA A/B,
offline mutation/Electron bridge rejection, keyboard/focus, semantic links, and
target-size/responsive checks.

## Branch-wide verification

The final local/disposable verification set is:

```text
backend full Vitest:     122 files, 2860 passed, 37 skipped (2897 total)
frontend full Vitest:     96 files, 2093 passed
backend tsc --noEmit:     PASS
frontend tsc --noEmit:    PASS
backend build:            PASS
frontend build/Vite/PWA:  PASS (7203 modules, 166 precache entries)
backend lint --max-warnings=0:  PASS
frontend lint --max-warnings=0: PASS
strict i18n parity:       PASS (2431 keys × 11 locales)
i18n leak:                PASS
raw SQL tenant scope:     PASS (13 callsites, 7 exempted)
upsert tenant scope:      PASS (5 callsites)
API contract:              PASS (275 client calls / 344 routes)
ops security:              PASS
coverage governance tests: PASS (9/9)
coverage measurement:     PASS (backend/frontend LCOV present)
coverage ratchet:          FAIL (backend changed lines 65.59% < 80%; frontend 76.07% < 80%; per-file thresholds also fail)
disposable Prisma deploy:  PASS; 23 migrations, no pending migrations
git diff --check:          PASS
```

The full test commands were run with `NODE_OPTIONS=--no-warnings`,
`FORCE_COLOR=` and backend `LOG_LEVEL=error` where applicable. Vitest's
configuration tests still print the intentional “No .env file found” stdout
fixture message; it is not a runtime warning or failed assertion and does not
change the exit status.

## Unresolved or deliberately partial items

1. **BOM one-click consumption is not implicit.** Maintenance approval remains
   stock-neutral. The safe, implemented path is an explicit WorkOrderMaterials
   consume command. A future “apply BOM” button must translate the BOM into the
   same idempotent command/audit contract; adding a hidden approval-side effect
   would reintroduce double deduction risk.
2. **SLA removal was not performed.** SLA is optional/default-off and capability
   gated. Full schema removal needs a separate product decision and migration.
3. **Production boundary remains open by authorization.** No SSH deploy, live
   tenant migration, real-provider embedding APPLY, or production queue failure
   rehearsal was run. The disposable migration/worker/material rehearsals are
   evidence for the implementation branch, not production sign-off.
4. **Legacy monetary Float mirrors remain.** Decimal fields are authoritative;
   removing compatibility mirrors requires a separate data-contract migration.

5. **Coverage ratchet is not closed.** The anti-gaming scan passes, but the
   changed-line gate fails at backend 65.59% (4,131/6,298) and frontend
   76.07% (2,635/3,464), against the 80% minimum. The per-file failures are
   concentrated in the new material/procurement/tenant-access routes and
   services, purchase-order pages, WorkOrderMaterials, offline sync, and
   several dashboard/assistant components. This requires real branch/route
   tests; lowering or adding broad production exclusions would be an invalid
   workaround.

These are explicit scope/release decisions or gates, not hidden P0/P1 defects.
Until item 5 is closed, the branch must not be called warning-free or release
ready. No production action was taken without approval.
