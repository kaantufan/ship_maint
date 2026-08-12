# Task 30 — Work execution lifecycle closure

Status: `IMPLEMENTATION_GREEN_RELEASE_MANIFEST_BLOCKED`

- Immutable source base: `e40f13737af22380571b7d88a69431b8f5d156b9`
- Implementation commit: `45bace3875eff3fb4654470ef27da2ee2e3a2728`
- Branch: `codex/Neryth_prod_12Aug-core-lifecycle`
- Worktree: `/Users/kaantufan/Desktop/neryth-prod-12aug-core-lifecycle`
- No production, provider, DNS, store, external-service, or native/mobile write was performed.
- No Prisma schema or migration change was required.

## Closed contracts

1. Timer start, checklist mutation/response, and work-order completion now use a
   shared company/facility/work-order advisory boundary plus row locks. Facility,
   actor, live role, and facility assignment are rechecked inside the transaction
   before mutation.
2. Completion rejects incomplete work-order checklist items and active timers. A
   generic status transition cannot bypass the completion workflow. Maintenance
   record creation and the versioned work-order completion CAS are atomic.
3. Checklist templates, responses, clone, and read paths are facility scoped.
   Required template fields fail closed; exact duplicate response submissions
   replay, while changed duplicates conflict. Terminal work orders reject late
   checklist mutation/response.
4. Historical time-entry read/update/delete and date-range reads enforce live
   facility authorization. Concurrent timer starts permit one active timer only.
5. Requester work-order list/detail responses omit assignee identity and all cost
   fields.
6. QR entity resolution and label/batch routes reject foreign, inactive, deleted,
   or otherwise inaccessible facilities without disclosing the target entity.
7. Maintenance next-due calculation uses elapsed UTC-day arithmetic, preserving
   the intended instant across DST and month-end boundaries.

## TDD receipts

- Requester serialization RED: `2 failed / 62 passed`; minimum fix GREEN:
  `64/64 passed`.
- Completion live-role/facility unit RED: `2 failed`; transaction-bound rechecks
  turned both GREEN.
- Checklist validation RED: `3/3 failed`; required evidence, replay, and conflict
  behavior turned GREEN.
- Maintenance due-date RED: two DST/month-end assertions failed before the UTC
  elapsed-day helper and passed after it.
- Final clean-SHA focused readback:

  ```text
  npx vitest run src/routes/qrCodes.test.ts src/routes/workOrders.test.ts \
    src/services/checklistService.test.ts src/services/maintenanceService.test.ts \
    src/services/workOrderService.full.test.ts src/services/workOrderService.test.ts \
    src/__tests__/integration/work-execution-lifecycle.postgres.test.ts
  Test Files 6 passed | 1 opt-in skipped (7)
  Tests      207 passed | 13 opt-in skipped (220)
  ```

## Real PostgreSQL acceptance

The opt-in suite ran against a local disposable PostgreSQL 16 + pgvector database:

```text
RUN_POSTGRES_INTEGRATION=1 \
NERYTH_WORK_EXECUTION_TEST_DATABASE_URL=<local disposable runner URL> \
npx vitest run src/__tests__/integration/work-execution-lifecycle.postgres.test.ts
Test Files 1 passed (1)
Tests      13 passed (13)
```

The 13 tests cover duplicate/foreign timer attempts, foreign historical time
access, checklist-completion rollback, generic completion bypass, role downgrade,
facility deactivation and assignment revocation interleavings, completion races
with checklist/timer writes, required checklist evidence and replay/conflict,
late response rejection, concurrent linked maintenance approval, and next-due
calculation.

Database receipt before cleanup:

```text
role       neryth_task30_runner
rolsuper   false
rolbypass  false
migrations 49
companies  0
```

Disposable container `neryth-task30-red-pg-0812-1820` was then removed and an
exact-name readback returned `cleanup|absent`. The database was disposable and is
not recoverable; it held no production data.

## Full gates

| Gate | Result |
| --- | --- |
| Backend Vitest | `227 passed / 13 skipped` files; `4,397 passed / 91 skipped` tests |
| Frontend Vitest | First run: unrelated Login routing flake (`2,595 passed / 1 failed`); isolated Login rerun `3/3`; complete rerun `134/134` files and `2,596/2,596` tests passed |
| Backend TypeScript build | passed |
| Backend ESLint | passed |
| Frontend TypeScript + Vite build | passed; `6,623` modules transformed |
| Frontend ESLint | passed |
| Strict i18n parity | passed; 11 locales, 2,851 keys each, zero missing/extra/empty |
| i18n sector leak | passed |
| Raw SQL tenant-scope | passed; 453 TS files, 68 call sites, 10 reviewed exemptions |
| Upsert tenant-scope | passed; 453 TS files, 7 call sites, zero violations |
| API contract | passed; 318 client calls, 396 backend routes |
| Scope contract | passed against immutable base |
| No-new-`any` | passed against immutable base |
| Diff whitespace check | passed |

## Guarded browser evidence

The exact clean implementation SHA was exercised twice with:

```text
NERYTH_RELEASE_EXPECTED_SHA=45bace3875eff3fb4654470ef27da2ee2e3a2728 \
NERYTH_RELEASE_SUITE=full \
NERYTH_RELEASE_LOAD_PROFILE=none \
bash scripts/run-guarded-predeploy-acceptance.sh
```

Both runs completed hermetic backend/frontend production builds and applied all
49 migrations to a fresh owned PostgreSQL database. The Playwright process-group
receipt was `GUARDED_PROCESS_GROUP_CLEAN original_exit=0 members=0`; the result
envelope included:

```text
tests/e2e/work-execution-lifecycle.spec.ts
Guarded work execution lifecycle > creates, executes, validates, and completes a checklist-backed work order
```

Final cleanup readback was:

```text
global_zero={adminUsers:0,adminSessions:0,adminPasskeys:0,adminAuditLogs:0,
companies:0,users:0,outbox:0,deliveryEvents:0,materialRequests:0,
purchaseOrders:0,purchaseReceipts:0,procurementAudits:0,inventoryItems:0}
containers=0 owned_volumes=0 owned_ports=0 attested_pids=0 process_groups=0
load_secret_files=0 temp_files=0 recovery_record=consumed sha_unchanged=1 tree_clean=1
```

The launcher still exited fail-closed after the successful Playwright process:
`tests/e2e/release-suite-manifest.json` does not enumerate 12 tests collected by
the current full suite, including the new Task 30 journey. The verifier reports
them as `Extra release tests` before checking their individual expected statuses.
That shared release-manifest ownership is outside Task 30, so it was not edited.
The implementation/browser journey is green, but the repository-wide guarded
release gate remains blocked until the manifest owner registers the exact test
identities and reruns the launcher.

## Self-review and residual risk

- Tenant/facility/RBAC checks are fail-closed and live authorization is rechecked
  under the mutation lock boundary. No global Prisma client was introduced for
  tenant data.
- Rollback behavior is proven for rejected completion and transaction failures;
  interleaving tests prove no terminal completion can race past checklist, timer,
  role, assignment, or facility revocation.
- Residual domain gap: the schema does not map a particular checklist template or
  template response as mandatory for a particular work order. Local work-order
  checklist items block completion and required template fields reject incomplete
  submissions, but completion cannot require an absent named template response
  without an additive domain mapping.
- New checklist errors use the nested API error contract. Some pre-existing
  work-order/QR error responses still use the historical flat shape; this task did
  not broaden into a route-wide compatibility rewrite.
- Native/mobile work execution writes remain closed and were not changed.
