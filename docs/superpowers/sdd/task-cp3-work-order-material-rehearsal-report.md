# CP3 Work-Order Material Live Rehearsal

## Scope

This rehearsal closes the last live-validation gap for the work-order material
ledger. It uses only the owned disposable CP4 fixture and a fresh corrective
work order. No production database, migration, queue, or external provider is
used.

## Guardrails

- `NODE_ENV=development`
- `DATABASE_URL=postgresql://...@127.0.0.1:55440/neryth_cp4`
- fixture confirmation: `NERYTH_DISPOSABLE_CP4`
- nonce-matched fixture marker: `cp4-run-20260715-1784074682-local-safe`
- every created row is deleted in `finally` with the exact company/work-order
  scope
- the work-order command path does not synthesize tokens, bypass tenant Prisma,
  or call a mock database

## Defect found and fixed

The first real run failed while completing the newly created
`InventoryCommand`. The tenant Prisma `update` guard performed its ownership
check through the root Prisma client, which cannot see an uncommitted command
inside the interactive transaction. The transaction then reported
`InventoryCommand not found` and rolled back the work order.

The completion writes now use the transaction-bound tenant delegate with
`updateMany` and a `count === 1` CAS assertion. This keeps the operation inside
the same transaction, preserves tenant filtering, and fails closed if another
writer changes the command state.

## Evidence

Focused static/unit checks:

```text
npx tsc --noEmit                         PASS
npx eslint src/services/workOrderMaterialService.ts scripts/rehearse-cp4-work-order-material.ts --max-warnings=0  PASS
npx vitest run src/services/workOrderMaterialService.test.ts src/services/inventoryService.test.ts --reporter=dot
Test Files  2 passed (2)
Tests       55 passed (55)
```

Disposable live run:

```text
npm run test:rehearse:cp4-work-order-material  PASS (exit 0)
```

The run used a fresh work order and produced:

- original stock `13`, final stock `13`
- consume quantity `0.5`, return quantity `0.5`
- material line `issuedQuantity=0.5`, `returnedQuantity=0.5`
- inventory version advanced exactly by two successful movements
- immutable ledger: `OUT/WORK_ORDER_USE` and `IN/WORK_ORDER_RETURN`
- two completed commands: `WORK_ORDER_CONSUME` and `WORK_ORDER_RETURN`
- same-key consume replay and same-key return replay both returned the original
  command without a second stock movement
- cleanup completed; no rehearsal work order, line, command, or movement remains

## Checkpoint decision

CP3 work-order material integration is GREEN for the bounded scope. The prior
transaction-boundary P1 is closed. This does not claim live production
deployment; migration and production verification remain explicit release
steps.
