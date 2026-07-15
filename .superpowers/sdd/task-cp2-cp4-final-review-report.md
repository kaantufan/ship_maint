# CP2–CP4 Final Review and Unresolved-Items Register

Date: 2026-07-15
Worktree: `/Users/kaantufan/Desktop/neryth-maintenance-cp2-cp4-continued`
Branch: `codex/maintenance-cp2-cp4`
Base: `be108fa`
Production deploy/migration: **not performed**

## Final bounded verdict

For the implemented CP2–CP4 scope, the independent review loop found and
closed the actionable P1 authorization, facility-scope, inventory, notification,
offline, SLA, embedding, tenant-link, and browser-accessibility defects. Current
bounded functional verdict: **P0 = 0, P1 = 0, actionable P2 = 0**. The immutable
coverage ratchet and local code gates are green. A disposable PostgreSQL
forward-migration rehearsal also passed. This remains an implementation-branch
verdict, not production sign-off: the local 5433 API fixture is unavailable for
the live HTTP probe and production access was not authorized.

## Friend feedback mapping

### 1. Maintenance form: system/part is missing

Closed for the facility-scoped flow. Facility → system → part queries now use
active parent predicates and facility-aware React Query keys. Running-hours
POST/GET no longer treats `PartAssignment` as an access grant; the actor's
active facility assignment is authoritative. Inactive/deleted facilities and
parents fail closed without leaking metadata. Inventory loading/error/empty
states have separate translated UI states with retry.

Evidence: `docs/superpowers/sdd/task-cp2-p1-fix-wave-report.md` — backend
focused 339/339 and affected frontend 44/44; latest full-suite evidence is
recorded below.

### 2. Work order material quantity must decrement inventory

Closed through the explicit WorkOrderMaterials ledger and the explicit
“Apply BOM” action. Consume/return commands use Decimal quantities, inventory
and line CAS versions, immutable `WORK_ORDER_USE`/`WORK_ORDER_RETURN`
movements, durable idempotency replay, and facility/tenant authorization. BOM
application carries a distinct command marker, one-time guard, parent-part
race check, and a locked UI state so a second click cannot deduct stock twice.
A real PostgreSQL 16.11 disposable rehearsal consumed and returned `0.5`,
restored stock exactly, and replayed both keys without duplicate movements.
The forward BOM-marker migration was separately applied in a disposable
PostgreSQL database; trigger function replacement and commit completed
successfully. The detail endpoint now projects persisted `bomApplied` state,
so reload/second-tab use cannot offer a misleading duplicate action.

Evidence: `docs/superpowers/sdd/task-cp3-work-order-material-rehearsal-report.md`,
`docs/superpowers/sdd/task-bom-apply-implementer-report.md`, and commit
`dab6c91`.

### 3. Who approves purchase/material requests and where?

Closed for the durable in-app path. Technician material requests create a
manager-scoped pending inbox item; the notification bell exposes the pending
approval CTA only after the authenticated principal/capability boundary is
ready. Submit commands, audit rows, notification outbox rows, worker leases,
and in-app delivery are idempotent. A real disposable worker rehearsal showed
one claim/send and a second drain with zero duplicates; receipts require
explicit inventory mapping.

Evidence: `.superpowers/sdd/task-cp3-worker-rehearsal-report.md`, the
server-authoritative `allowedActions` DTO tests, and final CP4-F browser
aggregate below.

The old non-durable material-request mutator exports are now deprecated
fail-closed stubs (410, `PROCUREMENT_LEGACY_MUTATOR_DISABLED`); only the
durable procurement workflow can mutate requests. This prevents an internal
caller from bypassing idempotency, outbox, and manager-first authorization.

### 4. Main account cannot receive manager/admin role

Closed for the supported tenant-access contract. Access Management and the
tenant-access routes are deny-by-default, capability-scoped, facility-aware,
and distinguish tenant `ADMIN`/`SUPER_ADMIN` from manager/technician roles.
Self-elevation is rejected; controlled recovery is an audited, separate
operator path rather than a UI bypass.

Evidence: CP4 capability/access focused suites and the tenant-admin recovery
runbook under `docs/runbooks/`.

The supported role model has no separate `TECHNICAL_MANAGER` enum: technical
management is represented by `MANAGER` plus the technical rank/department.
Self-elevation remains intentionally blocked; audited operator recovery is the
only controlled escalation path.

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
  material replay are covered. Procurement and work-order material mutations
  now lock and revalidate live actor/facility/work-order rows inside their
  transactions.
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
backend full Vitest:     130 files, 2979 passed, 37 skipped (3016 total)
frontend full Vitest:     104 files, 2159 passed
backend tsc --noEmit:     PASS
frontend tsc --noEmit:    PASS
backend build:            PASS
frontend build/Vite/PWA:  PASS (166 precache entries)
backend lint --max-warnings=0:  PASS
frontend lint --max-warnings=0: PASS
strict i18n parity:       PASS (2436 keys × 11 locales)
i18n leak:                PASS
raw SQL tenant scope:     PASS (13 callsites, 7 exempted)
upsert tenant scope:      PASS (5 callsites)
API contract:              PASS (276 client calls / 345 routes)
ops security:              PASS
coverage governance tests: PASS
coverage measurement:     PASS (backend/frontend LCOV present)
coverage ratchet:          PASS (backend changed lines 93.95%; frontend 94.07%; anti-gaming PASS)
disposable PostgreSQL forward migration: PASS (trigger function replacement; full Prisma deploy not run)
git diff --check:          PASS
```

The full test commands were run with `NODE_OPTIONS=--no-warnings`,
`FORCE_COLOR=` and backend `LOG_LEVEL=error` where applicable. The local HTTP
security probe was also attempted; API startup stopped at Prisma P1001 because
localhost:5433 had no Postgres tunnel.

## Unresolved or deliberately partial items

1. **SLA removal was not performed.** SLA is optional/default-off and capability
   gated. Full schema removal needs a separate product decision and migration.
2. **Production boundary remains open by authorization.** No SSH deploy, live
   tenant migration, real-provider embedding APPLY, or production queue failure
   rehearsal was run. The disposable migration/worker/material rehearsals are
   evidence for the implementation branch, not production sign-off.
3. **Legacy monetary Float mirrors remain.** Decimal fields are authoritative;
   removing compatibility mirrors requires a separate data-contract migration.
4. **Live HTTP security probe is externally blocked.** `verify:security`
   cannot reach localhost:3001 because the disposable Postgres tunnel at
   localhost:5433 is not running; starting the API fails with Prisma P1001.
   This is an environment prerequisite, not a passed security assertion, and
   must be rerun once the approved DB tunnel/API fixture is available.
5. **Full Prisma deploy/Apply BOM HTTP rehearsal is not claimed.** The
   disposable SQL rehearsal validates the forward trigger patch; the approved
   5433-backed API fixture is still required for end-to-end HTTP/security and
   migration-deploy evidence.

These are explicit scope/release boundaries, not hidden P0/P1 defects. No
production action was taken without approval.
