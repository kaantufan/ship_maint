# Backend Maintenance Coverage Wave Report

## Scope

This wave adds focused backend tests for the maintenance/procurement and tenant-access surfaces on the `codex/maintenance-cp2-cp4` source snapshot (`36d5fff3caebdb4256cb3bafac33adb7819cbe95`). No production source, coverage configuration, or Vitest configuration was changed.

## Test coverage added

- Added `routes/procurementCoverageWave.test.ts` for material requests, procurement inbox/reconciliation, purchase orders, and work-order materials. The route-stack tests cover success responses, validation and permission failures, tenant/facility scoping, idempotency headers, CAS/version conflicts, serialization, and service error mapping.
- Expanded `routes/tenantAccess.test.ts` across list/get/create, role/state/facility/rank/password/confirmation operations, exact-admin enforcement, malformed input, stale versions, and error contracts.
- Expanded the procurement service suites for decimal material-request and PO flows, durable command idempotency/CAS, workflow transitions, receipt evidence, reconciliation drift, notification fallbacks, authorization, inbox filtering, and work-order material serialization/stock conflicts.
- Expanded `services/purchaseOrderService.test.ts` across filtered reads, statistics, checked relation connects, facility validation, decimal persistence, draft CAS, lifecycle transitions, cancellation, and requester-notification failure handling.
- Expanded `services/tenantAccessService.test.ts` across role/state/scope/rank mutations, exact-admin/legacy endpoint guards, capability DTO mapping, expected-version conflicts, assignment validation, password/confirmation flows, quota/rank/email guards, and tenant Prisma resolution.
- Expanded `services/tenantAdminRecoveryService.test.ts` across input/auth/TOTP failures, target eligibility, lock-time races, optimistic update conflicts, audit/session revocation, and already-admin idempotency.

## Verification

All checks below were run from the backend package in the isolated target worktree:

```text
npx vitest run
124 test files passed, 1 skipped
2932 tests passed, 37 skipped

npx tsc --noEmit
PASS

npm run lint
PASS

node scripts/check-coverage.cjs --measure --project backend
lines 66.73% · functions 80.38% · branches 80.19%
```

The immutable base/head coverage checker reports `91.25%` changed-line coverage overall. Every in-scope maintenance/tenant-access file meets its policy threshold:

| File | Lines | Policy |
| --- | ---: | ---: |
| `routes/materialRequests.ts` | 94.21% | new file ≥90% |
| `routes/procurementInbox.ts` | 97.26% | new file ≥90% |
| `routes/procurementReconciliation.ts` | 100% | new file ≥90% |
| `routes/purchaseOrders.ts` | 95.31% | changed file ≥70% |
| `routes/tenantAccess.ts` | 99.07% | new file ≥90% |
| `routes/workOrderMaterials.ts` | 100% | new file ≥90% |
| `services/materialRequestService.ts` | 96.72% | new file ≥90% |
| `services/notificationOutboxService.ts` | 91.16% | new file ≥90% |
| `services/procurementAuthorizationService.ts` | 98.32% | new file ≥90% |
| `services/procurementCommandService.ts` | 95.07% | new file ≥90% |
| `services/procurementInboxService.ts` | 100% | new file ≥90% |
| `services/procurementNotificationPolicy.ts` | 97.78% | new file ≥90% |
| `services/procurementReconciliationService.ts` | 95.28% | new file ≥90% |
| `services/procurementWorkflowService.ts` | 95.69% | new file ≥90% |
| `services/purchaseOrderService.ts` | 90.61% | changed file ≥70% |
| `services/purchaseReceiptService.ts` | 97.35% | new file ≥90% |
| `services/tenantAccessService.ts` | 97.44% | new file ≥90% |
| `services/tenantAdminRecoveryService.ts` | 96.67% | new file ≥90% |
| `services/workOrderMaterialService.ts` | 92.49% | new file ≥90% |

Anti-gaming diff scan: PASS. `git diff --check`: PASS.

## Remaining gate boundary

The complete immutable branch gate is still blocked by unrelated changed files outside this wave: `routes/bom.ts`, `routes/dashboard.ts`, `routes/index.ts`, `routes/notificationPreferences.ts`, `routes/sla.ts`, `services/ai/partsDemand.ts`, `services/jobQueue.ts`, and `services/notificationDispatcher.ts`. Their current coverage remains below the 70% changed-file threshold and should be handled by the corresponding feature/route coverage owners.

## Constraints

- No commit was created.
- The report and tests are currently in the isolated worktree and must be copied into the parent branch/worktree by the orchestrating agent.
