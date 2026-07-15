# CP3-E Procurement Inbox, Notifications, and Frontend Workflow

## Scope

This work covers the tenant-facing frontend surface for durable material-request and purchase-order workflows:

- capability-gated material-request list and detail views;
- a procurement approval inbox and dashboard count;
- notification deep links with safe relative-path validation;
- durable mutation contracts (`expectedVersion` + `Idempotency-Key`);
- offline mutation blocking and explicit user feedback;
- exact decimal receipt quantities and facility-scoped inventory destination selection;
- self-approval prevention and commercial-field redaction for non-approvers;
- translated labels across all 11 locale files.

No implementation was deployed and no production database was touched.

## Changed frontend files

- `frontend/src/pages/MaterialRequests.tsx` — facility-scoped request list, request creation, approval inbox view, capability gates, offline handling, and semantic detail links.
- `frontend/src/pages/MaterialRequestDetail.tsx` — request detail, self-approval guard, durable submit/approve/reject/convert actions, focus-safe dialogs, and optimistic-safe invalidation.
- `frontend/src/pages/PurchaseOrders.tsx` — capability-based creation/cancellation, semantic card links, and commercial-field redaction.
- `frontend/src/pages/PurchaseOrderDetail.tsx` — durable PO transitions, rejection dialog, exact decimal receipt quantities, mapped stock destination selection, offline blocking, and commercial-field redaction.
- `frontend/src/components/NotificationBell.tsx` — durable procurement-count indicator, capability gate, safe notification deep links, semantic controls, and 44px touch targets.
- `frontend/src/pages/Dashboard.tsx` — pending procurement approval summary and link.
- `frontend/src/services/api/materialRequests.ts`, `frontend/src/services/api/procurementInbox.ts`, `frontend/src/services/api/notifications.ts`, `frontend/src/services/api/index.ts` — typed API contracts, idempotency-key generation, and inbox/count clients.
- `frontend/src/services/api/purchaseOrders.ts` — durable transition and receipt API wrappers.
- `frontend/src/services/queryKeys.ts` — procurement inbox/count query keys.
- `frontend/src/App.tsx` — material-request detail route in tenant/full route trees.
- `frontend/src/i18n/locales/*.json` — procurement/dashboard translations in all locales.
- `frontend/src/components/NotificationBell.test.tsx`, `frontend/src/pages/MaterialRequests.test.tsx`, `frontend/src/pages/MaterialRequestDetail.test.tsx` — focused regression coverage; test harnesses avoid router/i18n warning noise.

## Verification evidence

Executed from the nested CP2/CP4 worktree:

| Gate | Result |
| --- | --- |
| `frontend npx tsc --noEmit` | PASS |
| `frontend npm run lint -- --max-warnings=0` | PASS |
| `frontend npm test -- --run` | PASS — 88 files, 840 tests |
| focused procurement tests | PASS — 3 files, 4 tests |
| `frontend npm run build` | PASS — Vite production bundle |
| `node scripts/check-i18n-parity.js --strict` | PASS — 2431 keys × 11 locales, no missing/extra/empty |
| `npm run check:i18n-leak` | PASS |
| `git diff --check` | PASS |

## Boundaries

- The browser E2E workflow and live backend contract were not run in this frontend-only subtask; those remain release-level checks for the parent integration branch.
- Capability checks are intentionally UI defense-in-depth. The backend durable routes remain the authority for tenant/facility authorization, optimistic version conflicts, and idempotency replay.
- No production deployment, SSH operation, or real database migration was performed here.
