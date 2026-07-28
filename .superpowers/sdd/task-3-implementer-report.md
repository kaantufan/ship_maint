# Task 3 — Procurement Response and Material-request Read Policy Report

## TDD evidence

- RED: the focused procurement suite initially failed because the route coverage still asserted the legacy raw purchase-order detail envelope. The failure showed the new response policy's required `items: []` shape versus the raw object expectation.
- GREEN: after replacing that raw expectation with role-shaped response assertions, the focused suite passed with 41 tests across the policy, purchase-order route, and material-request service files.

## Implementation

- Added `procurementResponsePolicy.ts`, an explicit allowlist serializer for purchase orders, statistics, and receipt command results. `MANAGER`, `ADMIN`, and `SUPER_ADMIN` alone receive supplier contact details, aggregate totals, and line-price fields. Decimal fields are canonical strings.
- Routed every JSON purchase-order response through the appropriate serializer: list, detail, stats, all durable create/update/transition commands, and receipt. The PDF endpoint now requires `MANAGER`, preventing a low-role commercial PDF bypass.
- Preserved safe UI fields with nested allowlists: facility id/name, item count, item mapping and version/timestamps, part id/name/part number, and approver id/name. No nested raw spread remains.
- Low-role `vendorName` filtering returns a stable 403 and search only includes `poNumber`; the service receives an actor-derived commercial flag so supplier names cannot act as a hidden-field result oracle.
- Added material-request owner enforcement after facility access. `TECHNICIAN`, `VIEWER`, and `REQUESTER` receive metadata-safe `MATERIAL_REQUEST_NOT_FOUND` for a same-facility request they do not own. Their list query is owner-scoped too; `MANAGER` and `ADMIN` retain facility-scoped reads.

## Files

- `backend/src/services/procurementResponsePolicy.ts`
- `backend/src/services/procurementResponsePolicy.test.ts`
- `backend/src/routes/purchaseOrders.ts`
- `backend/src/services/purchaseOrderService.ts`
- `backend/src/services/materialRequestService.ts`
- `backend/src/services/materialRequestService.test.ts`
- `backend/src/routes/procurementCoverageWave.test.ts`

Plan drift: `materialRequestService.test.ts` was added to owned test scope because it is the existing direct service contract fixture for the newly required owner-read behavior. The original Task 3 brief named it in the focused authorization command even though it was omitted from the initial file list.

## Verification

- `npm test --prefix backend -- --run src/services/procurementResponsePolicy.test.ts src/routes/procurementCoverageWave.test.ts src/services/materialRequestService.test.ts` — PASS, 41 tests.
- `cd backend && npx tsc --noEmit` — PASS.
- `npm run lint --prefix backend` — PASS.
- `npm run check:raw-sql` — PASS, 386 TypeScript files scanned.
- `npm run check:upsert` — PASS, 386 TypeScript files scanned.
- `git diff --check` — PASS.

## Self-review and limits

- The policy is response-only: it does not change the pre-existing technician purchase-order creation permission, but a technician's own create/receipt response is redacted before it leaves the route.
- No global Prisma client or unscoped query was introduced. Facility access remains the first read boundary; the owner check then prevents a same-facility existence oracle.
- Browser/end-to-end testing was not run because this task changes API authorization serialization and the focused route/service suites exercise the relevant server boundary without requiring a live database fixture.
