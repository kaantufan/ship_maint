# Security Hardening Review: Mobile Production Stateful Boundaries

## Evidence Basis

I inspected the realtime, database-pool, object-storage, cache-invalidation, and queue boundaries plus the Task 7 plan and Task 5 evidence reports. The evidence collection is integrity-bound in [`context.md`](./context.md). This is source-derived architecture analysis; no multi-replica, failover, or capacity environment was deployed or measured.

## Constraints

The target is a credible path toward 25,000 authenticated mobile sessions and 5,000 reconnect attempts per minute without weakening tenant/facility isolation or confusing backpressure with successful work. Infrastructure files are explicitly out of scope for this task. Prisma is 5.22, so contemporary PgBouncer documentation must be validated against the repository version. Mobile transports, Redis topology, pool sizes, worker concurrency, object storage, latency, and availability budgets still require owner decisions and measured evidence.

## Opportunity Portfolio

| Opportunity | Evidence | Options | Recommendation | Proposal |
|---|---|---|---|---|
| Move mobile continuity state behind redundant, scoped production boundaries | Process-local Socket.IO indexes, direct DB pool, uncommissioned storage/HA topology (E001–E008) | Harden single replica; redundant shared boundaries; separate realtime gateway | Select redundant shared boundaries after an isolated capacity rehearsal; retain the separate gateway as the scale-triggered successor | [Full proposal](./proposals/mobile-production-state-boundaries.md) |

## Recommendation Summary

I recommend Option 2 under the current constraints: two or more stateless API/realtime replicas, an authenticated Socket.IO Redis adapter boundary, transaction-pooling PgBouncer, HA Redis, and private durable object storage, introduced in measured phases. It is the smallest option that removes obvious single-process ownership while preserving the current application boundary. We should not mistake it for a drop-in config edit: transport/affinity, revocation propagation, adapter degradation, pool sizing, attachment integrity, and per-tenant fairness need hostile tests.

Option 1 remains a useful short-lived tactical posture for a small internal pilot, but it cannot substantiate the target concurrency. Option 3 becomes preferable when realtime failure domains, deployment cadence, or resource isolation materially differ from the API; the present evidence does not yet justify that service split.

## Next Decisions

- Approve or revise Option 2 and its availability/SLO assumptions.
- Choose managed versus self-operated HA Redis, PgBouncer, and object storage.
- Decide WebSocket-only mobile transport or sticky-session strategy for any polling fallback.
- Set measured connection, reconnect, DB-pool, queue, storage, and per-tenant fairness thresholds.
- Refresh the source collection and drift review immediately before implementation.
