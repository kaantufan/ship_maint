# Task 34 Operations Remediation Follow-up

Date: 2026-08-12

Base: `8e671b72bd75395908d38503aa79dd8c5c4a77fb`

Tested implementation: `6dc8c6f5c52f437f3ce3d78859ef087b91d7ff63`

Branch: `codex/Neryth_prod_12Aug-ops-remediation`

## Outcome

- Notification material-request actions now use the exact target-route owner policy. TECHNICIAN, VIEWER, and REQUESTER actors can open only their own request; broader roles remain facility-scoped.
- Work-order comment reads and mutations now run behind the Task 30 advisory-lock and row-lock order. Work order, active facility, live actor role/status, and facility assignment are rechecked inside the same transaction as the operation.
- Socket work-order room resolution uses the canonical active/non-deleted facility and work-order resolver. Socket comment creation uses the same locked transaction and broadcasts only after commit.
- Report selection and non-admin saved-report lists use canonical active/non-deleted facility scope.
- Work-order and maintenance PDFs exclude deleted work orders and inactive/deleted facility asset graphs.
- Administrator org-wide WO summary, maintenance cost, SLA, and equipment-health report queries join and filter active, non-deleted tenant facilities. Equipment Prisma reads apply the same facility/system/part contract.
- The pre-existing Task 34 PostgreSQL fixture now defines its explicit notification UUID.

## TDD receipts

| Slice | RED | GREEN |
|---|---:|---:|
| Notification action owner parity | 3 failed / 15 | 15 / 15 |
| Socket live authorization helper | 4 failed / 13 | 13 / 13 |
| Socket transactional comment write | 1 failed / 12 | 12 / 12 |
| HTTP comment transaction boundary | 3 failed / 3 | 5 / 5 |
| Report route active facility scope | 10 failed / 60 | 60 / 60 |
| PDF operational filters | 3 failed / 21 | 21 / 21 |
| Admin org-wide report facility scope | 4 failed / 17 | 17 / 17 |

Final focused command covered all seven files: **143 / 143 passed**.

## Real PostgreSQL evidence

- Fresh disposable PostgreSQL 16 + pgvector container.
- `prisma migrate deploy`: **63 / 63 migrations applied**.
- Test database role: `neryth_app|rolsuper=false|rolbypassrls=false`.
- Real tests: **9 / 9 passed**:
  - assignment revoke versus comment write;
  - role downgrade versus comment write;
  - facility deactivation versus comment write;
  - work-order soft delete versus comment write;
  - admin org-wide active/inactive facility report separation across four report families;
  - four Task 34 notification/outbox/report lifecycle cases.
- Cleanup receipt: `cleanup=container_absent` after exact disposable container removal.

The opt-in invocation used `RUN_POSTGRES_INTEGRATION=1` plus dedicated disposable-only `NERYTH_OPERATIONS_REMEDIATION_TEST_DATABASE_URL`, `NERYTH_NOTIFICATION_REPORT_TEST_DATABASE_URL`, `DATABASE_URL`, and `DIRECT_URL` values. No production or developer database URL was used.

## Gates at tested implementation

| Gate | Result |
|---|---|
| Focused Vitest | PASS — 143 passed |
| Real PostgreSQL Vitest | PASS — 9 passed |
| Backend `tsc --noEmit` | PASS |
| Backend build | PASS |
| Backend ESLint | PASS |
| Raw SQL tenant-scope | PASS — 504 files, 68 callsites, 10 exemptions |
| Upsert tenant-scope | PASS — 504 files, 8 callsites, 0 exemptions |
| API contract | PASS — 328 client calls matched 439 backend routes |
| No-new-explicit-any against exact base | PASS |
| Product scope against exact base | PASS |
| Full backend Vitest | BASELINE BLOCKED — 4559 passed, 28 failed, 126 skipped |

The 28 full-suite failures are outside this diff and reproduce in two unchanged files: 27 stale API-key/webhook expectations in `advancedRoutes.test.ts`, and one stale inactive-facility expectation in `mobileSyncProcessor.test.ts`. Neither those tests nor their target API/webhook/mobile source files changed between the exact base and this implementation. This branch therefore does not claim a globally green release gate.

## Commit chain

1. `d0842c38ac8579f20099361bd3ba4f252d9999e4` — `test(operations): define notification fixture id`
2. `e252d77e11dab9b5a85abb79d526776f2b1bfb67` — `fix(operations): recheck live work order access`
3. `b3722f432ddb401a877233f38682c3db3914f74f` — `fix(reports): exclude inactive facility records`
4. `a6b3bbe22e74209a7053d1b30d2447031c04766e` — `test(operations): keep focused harnesses typed`
5. `6dc8c6f5c52f437f3ce3d78859ef087b91d7ff63` — `fix(reports): scope org-wide data to active facilities`

## Residual boundaries

- No frontend, manifest, fixture registry, RTL, mobile/native, schema, migration, infrastructure, or production state was changed.
- Immutable mobile change-feed rows make row-by-row PostgreSQL fixture deletion intentionally invalid; cleanup is the destruction of the dedicated disposable database container.
- Full backend release readiness remains blocked by the two pre-existing unrelated test files listed above until their owning lanes reconcile those expectations.
