# CP3 procurement outbox/worker disposable rehearsal

Date: 2026-07-15
Worktree: `/Users/kaantufan/Desktop/neryth/neryth-maintenance-cp2-cp4`
Scope: owned disposable tenant only; no production endpoint or database

## Guarded setup

- Added `backend/scripts/rehearse-cp4-procurement-worker.ts` and the
  `test:rehearse:cp4-worker` package command.
- The script requires `NODE_ENV=development`, the explicit CP4 confirmation,
  a nonce matching the owned fixture marker, and exactly
  `127.0.0.1:55440/neryth_cp4` (or localhost) as the PostgreSQL target.
- It verifies the fixture's technician, manager, facility, and inventory are
  same-tenant/facility before writing anything, then deletes only its own
  generated request/audit/command/outbox/notification rows.

## Live path exercised

1. Started the real pg-boss queue and procurement-outbox worker.
2. Created a material request through `createMaterialRequestDurable` with
   authoritative quantity `1.5`.
3. Submitted it through `submitMaterialRequestDurable`, which committed the
   command, audit, and manager notification outbox in one transaction.
4. Replayed the same submit idempotency key and received the original command
   without a second outbox event.
5. Drained the real lease-based notification worker and verified one `SENT`
   `IN_APP` row and exactly one manager notification upsert.
6. Drained again and verified no additional claim or duplicate notification.
7. Stopped pg-boss cleanly and confirmed generated fixture rows were removed.

## Exact evidence

```text
npx eslint scripts/rehearse-cp4-procurement-worker.ts \
  --max-warnings=0 --no-warn-ignored                         PASS

npm run test:rehearse:cp4-worker                          PASS
  firstDrain:  { claimed: 1, sent: 1, retried: 0, dead: 0 }
  secondDrain: { claimed: 0, sent: 0, retried: 0, dead: 0 }
  commandType: MATERIAL_REQUEST_SUBMIT
  commandStatus: COMPLETED
  outbox status: SENT, channel: IN_APP, attemptCount: 1
  notificationCount: 1

post-run database cleanup:
  CP4 worker rehearsal requests: 0
  CP4 worker rehearsal outbox rows: 0
```

The email provider channel remains intentionally disabled by the procurement
default policy; provider delivery is not silently claimed by this rehearsal.
The in-app durable worker path is live-verified against PostgreSQL 16 and the
real pg-boss queue.
