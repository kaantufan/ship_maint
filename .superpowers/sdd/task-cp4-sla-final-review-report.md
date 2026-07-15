# CP4-B SLA final independent review

Date: 2026-07-15
Worktree: `/Users/kaantufan/Desktop/neryth/neryth-maintenance-cp2-cp4`
Branch: `codex/maintenance-cp2-cp4`

## Verdict

**CP4-B SLA: PASS. P0: 0 · P1: 0 · P2: 0 open.**

The P2 found during this review (active-config lookup using the raw,
whitespace-padded facility ID after validation) was fixed in
`getActiveSLAConfigForFacility`; the regression test is included in the
focused service suite.

No commit, production database operation, migration deployment, or live
tenant operation was performed.

## Independent contract review

### Exact configuration boundary

- `sla.configure` is granted only to the tenant `ADMIN` role in the backend
  capability map.
- SLA configuration service operations reject `SUPER_ADMIN` before any tenant
  query with `INSUFFICIENT_CAPABILITY`; lower roles receive the standard
  role-denial contract.
- Configuration list/read/create/update routes apply the exact-ADMIN guard
  before facility/config resolution, so an existing-vs-missing probe cannot be
  used by `SUPER_ADMIN`.
- The facility SLA module toggle uses the same exact capability and scopes
  both lookup and update to the authenticated company, active, non-deleted
  facility. The UI renders the toggle only from the fresh facility capability
  snapshot.

### Operational projection

- Assigned `MANAGER` users can read breach/status projections but cannot call
  the admin configuration list/detail endpoints.
- `SUPER_ADMIN` can read operational status, but receives the same status-only
  projection as `MANAGER`; SLA thresholds/configuration are redacted.
- Exact tenant `ADMIN` receives the full configuration payload where required.
- `REQUESTER` status access remains parent-authorized and status-only; breach
  and configuration access is denied.

### Tenant/facility scope and metadata safety

- Facility resolution requires the same tenant, active, non-deleted facility;
  non-admin actors additionally require an explicit assignment.
- Config, work-order status, and attach routes resolve the protected parent
  before invoking the service. Missing, foreign, unassigned, inactive, and
  deleted resources return the same canonical 404 boundary.
- Both route and service layers include the soft-delete predicate for work-order
  parents; deleted status/attach requests do not read tracking or create data.
- Service-level checks repeat tenant/facility/module authorization, so direct
  service calls cannot bypass the route boundary.

### Authoritative UI/data surfaces

- `GET /facilities/:id/features` only exposes active, non-deleted facilities and
  includes the server `isActive`, `slaEnabled`, complete capability map, and
  authorization epoch.
- `useFacilityFeatures` and `useCapabilities` fail closed during loading,
  fetching, stale/error, facility switch, actor switch, and authorization-epoch
  mismatch; retained React Query data is not exposed as authoritative.
- `SetupChecklist` requires exact tenant `ADMIN`, enabled server SLA module,
  fresh snapshot, and `sla.configure`; persisted facility state cannot grant
  the link.
- Dashboard SLA counts are facility-scoped and include only active SLA configs,
  active/non-deleted SLA facilities, and non-terminal/non-deleted work orders.

### Migration and API wire contract

- The SLA migration uses catalog guards for columns, indexes, foreign keys, and
  validation; it has no destructive DDL/data operation and is transactional.
- Existing disposable PostgreSQL rehearsal: fresh baseline-to-SLA apply passed;
  same migration rerun passed with zero stderr and all scoped constraints
  validated. A direct rerun on `neryth_sla_fresh` after this review also passed
  (`rc=0`, `stderr bytes=0`).
- Frontend SLA wire types use the backend names `responseDeadline`,
  `resolutionDeadline`, `escalationLevel`, `lastEscalatedAt`, and `createdAt`;
  removed aliases (`responseDueAt`, `resolutionDueAt`, `currentLevel`,
  `isBreached`) are rejected by compile-time regression tests. `slaConfig` is
  optional and admin-only.

## Verification evidence

```text
backend focused:
  npx vitest run src/services/slaService.test.ts src/routes/sla.test.ts \
    src/__tests__/slaMigrationContract.test.ts \
    src/services/capabilityService.test.ts src/middleware/checkFacilityModule.test.ts
  → 5 files, 52 tests passed

frontend focused:
  npx vitest run src/services/api/sla.test.ts src/pages/SLAs.test.tsx \
    src/components/SetupChecklist.test.tsx src/hooks/useFacilityFeatures.test.tsx \
    src/pages/FacilityDetail.test.tsx src/pages/Dashboard.test.tsx
  → 6 files, 50 tests passed

backend:  npx tsc --noEmit --pretty false                  PASS
frontend: npx tsc --noEmit --pretty false                  PASS
backend:  eslint SLA sources --max-warnings=0              PASS, zero warnings
frontend: eslint SLA/UI sources --max-warnings=0            PASS, zero warnings
repo:     git diff --check                                PASS
```

## Release boundary

This report closes CP4-B only. Branch-wide CP2–CP4 release gates, real local
browser/axe execution, and the pre-existing non-SLA Prisma migration issue
(`CREATE INDEX CONCURRENTLY` inside an older transaction) remain outside this
focused verdict and must stay visible in the parent release report.
