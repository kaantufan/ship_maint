# Security Hardening Proposal: Mobile Production Stateful Boundaries

## Decision

Choose how Neryth should own realtime connection state, database connections, revocation propagation, queue work, and attachment durability before a production mobile rollout targets high authenticated concurrency. The choice must preserve company/facility authorization at every hop and fail with explicit backpressure instead of cross-scope routing, duplicate apply, or false server acknowledgement.

## Executive Recommendation

The complete choice set is **Option 1: Hardened single replica**, **Option 2: Redundant shared state boundaries**, and **Option 3: Dedicated realtime gateway**. I recommend Option 2 after an isolated, synthetic, distributed rehearsal. It removes the clearest single-process ownership without forcing a premature service split. Option 1 is defensible only as a tightly capped pilot posture. Option 3 becomes attractive when measured realtime resource use or release/failure isolation justifies a separately owned service.

This recommendation is conditional. No capacity test, failover drill, PgBouncer compatibility rehearsal, or Redis/object-store commissioning was run in this task. If the mobile client cannot use WebSocket-only transport, the ingress design must preserve Socket.IO session affinity for polling; if that cannot be done safely, Option 2 is not ready.

## Evidence

I inspected the files bound in [`../context.md`](../context.md). E001 most strongly influenced the diagnosis because connection, principal, session, room, and handshake state are process-local. E002 and E003 show that adding replicas would also multiply direct database pools and expose storage-fallback ambiguity unless those boundaries are addressed together. The structural conclusion is inferred from these observed facts; it is not an observed production incident.

| Evidence | Finding or document | What it establishes |
|---|---|---|
| `E001` | `backend/src/socket/socketServer.ts` — process-local realtime state | Socket/session/room/rate indexes are owned by one process; no distributed adapter is evidenced. |
| `E002` | `backend/src/config/database.ts` — direct Prisma pool | Each replica would create direct database connections unless a pool boundary is introduced. |
| `E003` | `backend/src/services/storageService.ts` — storage fallback | S3-compatible storage exists, but a local fallback is not a redundant production attachment boundary. |
| `E004` | `backend/src/services/cacheInvalidator.ts` — revocation Pub/Sub | Redis invalidation exists, but it is not complete distributed Socket.IO ownership. |
| `E005` | `backend/src/queues/index.ts` — queue dependency | Worker continuity and retry behavior depend on the Redis/deployment topology. |
| `E006` | Mobile V1 implementation plan — Task 7 capacity target | The plan calls for 25,000 authenticated sessions, 5,000 reconnects/minute, and a separate production change set. |
| `E007` | Task 5a report — offline/evidence boundary | Focused source tests passed; physical-device and production storage proof remained external. |
| `E008` | Task 5b report — native shell boundary | Native tests passed; production composition and device commissioning remained unproven. |

## Current Design And Failure Mode

In the inspected design, an authenticated client reaches one Express/Socket.IO process. That process owns connected-socket indexes, principal/session indexes, room membership, handshake counters, and concurrency counters in memory. Prisma connects directly to PostgreSQL. Redis distributes some cache and revocation signals. Attachments may use S3-compatible storage or a local fallback, and queue workers share Redis-related dependencies.

The current shape is coherent for a bounded single process, but replica count changes its security semantics. Two independent socket indexes can make a per-principal connection cap incomplete, route a revocation to only part of the fleet, or lose cross-node room delivery. Two direct Prisma pools can exceed database connection budgets during reconnect storms. A Redis interruption can produce node-local Socket.IO delivery because the official adapter does not buffer cross-node packets. A local attachment fallback can make evidence availability depend on which replica serves a request.

None of those outcomes is evidence of a current exploit. They are credible failure modes created by ownership boundaries that do not yet match redundant deployment. The dangerous part is not merely downtime: a retry storm or partial acknowledgement can cause duplicate apply, per-tenant starvation, or a UI claiming server receipt without durable acceptance.

## Desired Invariants

- Every HTTP, socket, queue, database, and object-storage action carries and verifies company, principal, facility, device, authorization-version, and lease context appropriate to the action.
- A principal/session revocation reaches every live replica within an approved bounded interval and is fail-closed when the shared authority is unavailable.
- Connection and reconnect limits are enforceable across replicas and cannot be monopolized by one tenant.
- Backpressure is explicit (`429` plus bounded `Retry-After`, or a documented socket close/error) and never reported as success.
- A mutation is idempotent across retry, replica, worker, and failover boundaries; duplicate apply is zero in the acceptance workload.
- "Server received" means a durable, authorized server acknowledgement, not socket delivery, enqueue, or local save.
- Attachment bytes and metadata are private, integrity-bound, malware-scanned according to policy, and available independent of API replica.
- Database and Redis failures are contained without unbounded connection creation, memory growth, or silent cross-node partitioning.
- Rollback preserves protocol compatibility for installed clients and never requires weakening tenant/facility checks.

## Constraints And Non-Goals

This proposal does not edit compose/Caddy, choose a vendor, size production, or claim the target load is achieved. It does not turn Redis Pub/Sub into a durable event log, redesign mobile sync, or replace database transaction idempotency. The repository uses Prisma 5.22, while current Prisma PgBouncer guidance evolves; the exact client/PgBouncer combination must be rehearsed. Socket.IO documents that sticky sessions remain necessary when HTTP long polling is enabled and that its Redis adapter does not support connection-state recovery; those are design inputs, not details to discover after release.

## Before Architecture

[`../diagrams/mobile-production-state-boundaries-before.mmd`](../diagrams/mobile-production-state-boundaries-before.mmd) shows the inspected ownership. The important edge is the process-memory loop: rate, room, and connection truth does not cross a replica boundary. Direct DB pools and storage fallback create two more replica-sensitive edges.

```mermaid
flowchart LR
  M[Untrusted mobile clients] --> I[Single ingress]
  I --> A[API and realtime process]
  A --> P[(Process-local socket state)]
  A --> D[(Direct PostgreSQL pool)]
  A --> R[(Redis invalidation)]
  A --> O[(S3 or local storage)]
```

## Options

### Option 1: Hardened single replica

The strongest case for Option 1 is control of change. We keep one authority for process-local socket indexes, enforce a low pilot cap, bound direct DB connections and worker concurrency, require private object storage, add per-tenant budgets, and rehearse kill switches. There is no cross-node adapter or pool migration to destabilize a small internal pilot.

Security improves through explicit caps, storage fail-closed behavior, and better backpressure, but the single process remains an availability and capacity boundary. A process crash drops all sockets; maintenance interrupts everyone; the target concurrency cannot be inferred from a small pilot. Redis or DB saturation can still take out the whole mobile surface. I would accept this only with a written audience cap, a short pilot window, and automatic refusal above the validated ceiling.

The migration is modest: remove/disable local attachment fallback in production, tune fixed budgets, add tenant-tagged metrics without sensitive IDs, and drill recovery. Rollback is equally modest because the process model does not change. The residual risk is precisely why this cannot be the production target architecture.

After diagram: [`../diagrams/mobile-production-state-boundaries-single-replica-after.mmd`](../diagrams/mobile-production-state-boundaries-single-replica-after.mmd)

| Change | Before | After | Security consequence | Cost |
|---|---|---|---|---|
| Capacity | Implicit process ceiling | Measured hard pilot cap | Rejects overload before integrity degrades | Limits audience and availability |
| Storage | S3 or local fallback | Private object store required in production | Removes replica-local evidence ambiguity | Requires store/scanner commissioning |
| Backpressure | Local counters | Per-tenant plus global explicit rejection | Narrows noisy-neighbor abuse | Needs metrics and tuning |
| Failure domain | One process | One hardened process | No horizontal partition bugs | Single failure domain remains |

### Option 2: Redundant shared state boundaries

Option 2 keeps the current application deployment unit but makes replicas stateless with respect to shared delivery and infrastructure capacity. Two or more API/realtime replicas use the Socket.IO Redis adapter with authenticated/TLS Redis access, a transaction-pooling PgBouncer layer, HA Redis, private versioned object storage, and redundant bounded workers. Mobile uses WebSocket-only transport if product compatibility permits; otherwise ingress supplies tested affinity for polling.

The attractive part is proportionality. Cross-replica room delivery and revocation can share an explicit boundary, database connections can be capped independently of replica count, and evidence no longer depends on a local disk. The same company/facility claims must be revalidated at the consumer—not trusted because an event arrived through Redis. Distributed rate/fairness enforcement must use atomic server-side operations with TTLs and deny safely when state is unavailable. Adapter Pub/Sub is delivery coordination, not durable acknowledgement; database idempotency remains authoritative.

What gives me pause is partial infrastructure failure. Socket.IO documents that packets become node-local when Redis is unavailable. The design therefore needs adapter-health-aware readiness or degraded-mode rejection for integrity-sensitive broadcasts, plus reconnect jitter and bounded close reasons. PgBouncer transaction mode changes session semantics; prepared statement behavior and migrations must be tested specifically with Prisma 5.22. HA Redis adds failover, ACL, TLS, eviction, persistence, and split-brain decisions. These costs are real, but they are visible and testable without splitting the service API.

Roll out one shared boundary at a time behind compatibility flags: production object storage, PgBouncer canary, HA Redis/adapter shadow metrics, second replica, then distributed capacity. Roll back by draining the added replica and reverting the adapter/pool routing while preserving compatible DB/object data. Do not roll back to local attachment storage.

After diagram: [`../diagrams/mobile-production-state-boundaries-redundant-shared-boundaries-after.mmd`](../diagrams/mobile-production-state-boundaries-redundant-shared-boundaries-after.mmd)

| Change | Before | After | Security consequence | Cost |
|---|---|---|---|---|
| Realtime delivery | Process-local rooms/indexes | Redis-adapter cross-node delivery plus consumer re-authorization | Enables consistent routing without trusting event origin | Redis becomes critical; adapter degradation must fail safely |
| Connection fairness | Local counters | Atomic global and per-tenant budgets | Limits tenant starvation across replicas | Redis operations on connection/reconnect path |
| Database | Direct pool per process | PgBouncer transaction pool | Bounds connection explosion | Compatibility/tuning and extra hop |
| Evidence | S3 or local fallback | Private versioned object storage only | Replica-independent durability and recovery | Vendor/operations/scanner cost |
| Availability | Single replica | Redundant stateless replicas/workers | Contains process maintenance/crash | More memory, deployments, alerts, and drills |

### Option 3: Dedicated realtime gateway

Option 3 separates realtime connection ownership from the REST/domain API. Dedicated gateway replicas authenticate handshakes, enforce connection budgets, maintain rooms, and relay only a narrow event envelope. API replicas own authorization/domain transactions and emit revocation/domain events through a shared backbone. PgBouncer, HA data stores, object storage, and redundant workers remain necessary.

Its strongest case is failure and resource isolation. Socket memory, reconnect CPU, and release cadence no longer compete directly with HTTP mutations. We can autoscale on live connections and handshake queues, constrain the gateway's database capability, and expose a smaller event protocol. This becomes valuable if measurement shows realtime and API scaling curves diverge or if incident history demands separate blast radii.

The new trust boundary is also the principal concern. We introduce an internal protocol, service identity, replay/idempotency expectations, deployment ordering, compatibility matrix, and another way authorization context can drift. Redis Pub/Sub alone still lacks durable recovery. A richer event backbone could address durability but would expand migration and operational burden. Without measured need, the service split spends complexity before it buys a proven security outcome.

A credible migration would run the gateway in shadow/dual-observe mode, compare delivery and revocation decisions, move a synthetic tenant, then named pilots. Rollback routes sockets to the compatible in-process server while leaving API and data boundaries unchanged. This requires both implementations to coexist long enough to prove protocol compatibility, increasing temporary attack surface.

After diagram: [`../diagrams/mobile-production-state-boundaries-realtime-gateway-after.mmd`](../diagrams/mobile-production-state-boundaries-realtime-gateway-after.mmd)

| Change | Before | After | Security consequence | Cost |
|---|---|---|---|---|
| Process boundary | API and realtime combined | Dedicated least-capability gateway | Isolates reconnect/socket pressure | New authenticated internal protocol |
| Scaling | Replica scales all workloads | API and realtime scale independently | Narrows resource exhaustion blast radius | Higher baseline memory and deployment count |
| Authorization | One application boundary | API authority plus gateway enforcement | Gateway can hold less DB capability | Context/version drift must be prevented |
| Migration | No dual path | Shadow and cohort routing | Supports evidence comparison | Temporary dual implementation and rollback complexity |

## Comparison

No composite score is used because an availability budget or incident history could legitimately change the choice.

| Dimension | Option 1: single replica | Option 2: shared boundaries | Option 3: gateway |
|---|---|---|---|
| Security | Better caps/storage, but one process owns all live truth | Cross-replica controls and scoped shared state; Redis/pool become high-value boundaries | Strong capability/failure isolation; new service-auth/protocol surface |
| Performance | Fewest hops; unmeasured single ceiling | Redis and PgBouncer hops; horizontal headroom is plausible but unmeasured | Extra event hop/serialization; independent scale can help under proven divergence |
| Memory | Lowest fixed footprint | Multiple replicas, adapter state, pooler, HA stores | Highest baseline due to separate gateway fleet and dual path during migration |
| Reliability | Simple but single failure domain | Better process availability; partial Redis/pool failure needs explicit degradation | Best potential isolation; more components and deployment ordering |
| Operability | Easiest, but broad outage on process work | Moderate: HA Redis/pool/object store plus failover drills | Highest: service SLOs, protocol versions, routing, on-call ownership |
| Migration | Small, fast rollback | Phased and reversible if boundaries remain compatible | Longest dual-run and most complex rollback |

Performance and memory statements are mechanisms, not measurements. The validation plan compares fixed synthetic workloads, peak RSS/CPU, event-loop delay, connection establishment, API latency, DB connections, Redis ops/memory, queue lag, object-store latency, error/backpressure ratios, tenant fairness, duplicates, and cross-scope assertions against thresholds approved before the test.

## Recommendation

I recommend Option 2 because it addresses the observed replica-sensitive boundaries while preserving one application deployment unit. We pay for Redis/PgBouncer/object-store production ownership, but those are costs the target load already implies. I would keep Option 1 only for a capped internal pilot, with no capacity claim. I would promote Option 3 when a measured test shows realtime resource/failure isolation cannot meet the agreed target inside Option 2, or when independent realtime ownership becomes an explicit organizational requirement.

## Evidence Coverage And Residual Risk

| Evidence | Option 1 effect | Option 2 effect | Option 3 effect | Residual risk |
|---|---|---|---|---|
| E001 — process-local realtime state | Contains with one process/cap | Mitigates with shared delivery/global budgets | Mitigates with dedicated gateway ownership | Adapter/gateway partitions and connection-state recovery |
| E002 — direct Prisma pool | Tunes a single pool | Mitigates with transaction pool | Mitigates with transaction pool | Prisma 5.22 compatibility, DB HA not selected |
| E003 — storage fallback | Requires private store | Requires private store | Requires private store | Scanner, retention, region, restore not commissioned |
| E004 — revocation Pub/Sub | Keeps one live process | Extends cross-node propagation | Extends API-to-gateway propagation | Bounded revocation latency/fail-closed proof absent |
| E005 — queue dependency | Bounds one worker set | Adds redundant bounded workers | Same | Job idempotency and Redis failover rehearsal absent |
| E006 — target capacity | Does not meet claim | Candidate architecture | Candidate if Option 2 insufficient | No distributed measurement yet |
| E007/E008 — device/runtime external proof | Unchanged | Unchanged | Unchanged | Physical-device, store, privacy, signing proof remains external |

All options retain tactical protections: tenant/facility re-authorization at consumers, DB idempotency keys/unique constraints, bounded retries with jitter, `429` semantics, no local production attachment fallback, revocation version checks, secret redaction, and company-scoped kill switches. No option supplies a currently absent global operator switch by itself.

## Migration And Rollout

For Option 2, first freeze protocol/authorization invariants and instrument sanitized baselines. Commission private object storage and restore/malware-scan evidence before replicas. Rehearse PgBouncer against the exact Prisma version, including prepared statements, interactive transactions, migrations over a direct administrative connection, failover, and pool exhaustion. Commission HA Redis with network isolation, ACLs, TLS, eviction disabled for authoritative limits, memory alerts, and failure drills. Add adapter/global budgets, require WebSocket-only mobile or tested affinity, then introduce a second replica for synthetic tenants. Distributed load and failover precede named customer pilot.

Rollback drains the new cohort/replica, rejects new reconnects with explicit retry guidance, and returns traffic to the previously validated compatible path. Data/schema changes must remain backward compatible during the rollback window. Attachment bytes stay in durable object storage. A Redis or pool rollback may never bypass authorization or restore unlimited local retries.

## Validation Plan

- Source/contract: raw/global database use, tenant/facility filters, event envelope validation, revocation version, idempotency, and secret logging checks.
- Functional: cross-tenant/facility/socket-room attempts return 403/404/close; valid work applies once across retry/replica/worker failure.
- Capacity: run the guarded k6 harness from multiple load generators in an isolated environment using at least 25,000 synthetic credentials and 5,000 reconnect arrivals/minute. Local dry run proves only harness syntax/control flow.
- Fairness: compare per-tenant accepted/rejected connections and API latency; zero tenant may consume another's reserved budget.
- Backpressure: every overload rejection is bounded, carries valid `Retry-After` or socket reason, and produces no same-iteration retry.
- Failure: kill API replica, Redis primary, pooler instance, worker, object-store route, and network link separately; assert bounded recovery, revocation, no cross-scope, no duplicate apply, and no false server receipt.
- Security: Redis ACL/TLS denial, forged Pub/Sub envelope, stale authz version, replayed idempotency key, malicious attachment, and log-redaction tests.
- Resource: baseline/candidate CPU, RSS, event-loop delay, sockets, file descriptors, DB connections, Redis memory/ops, pool waits, queue lag, and object-store latency against approved thresholds.

## Implementation Work Packages

- WP1: Freeze shared authorization/event/backpressure/idempotency contracts and telemetry redaction.
- WP2: Commission private versioned object storage, scanning, retention, restore, and fail-closed production configuration.
- WP3: Add and rehearse PgBouncer transaction pooling with a direct migration/admin path.
- WP4: Commission HA Redis, ACL/TLS, memory policy, monitoring, backup/recovery, and failure semantics.
- WP5: Add Socket.IO Redis adapter, global/per-tenant atomic budgets, WebSocket-only or affinity contract, and adapter-health degradation.
- WP6: Make API/realtime/workers replica-safe and add cross-replica revocation/room/idempotency tests.
- WP7: Deploy redundant ingress/replicas/workers through approved infrastructure changes outside this task.
- WP8: Execute distributed capacity, failure, security, and per-tenant fairness gates; retain sanitized results and decision record.

## Open Questions

- Managed or self-operated HA Redis, PgBouncer, PostgreSQL HA, and object storage?
- Is WebSocket-only acceptable for every supported mobile network, or must polling fallback remain?
- What are the numeric SLOs and stop thresholds for reconnect, revocation, API latency, fairness, DB wait, queue lag, and evidence durability?
- Which event payload fields are authoritative, and where is authorization revalidated on receipt?
- Is a durable event log required for any notification, or is state reconciliation after reconnect sufficient?
- Who owns the fleet-wide kill-switch gap and operator recovery UI?

Official design references: [Socket.IO Redis adapter](https://socket.io/docs/v4/redis-adapter/), [Socket.IO multiple nodes](https://socket.io/docs/v4/using-multiple-nodes/), [Prisma PgBouncer](https://www.prisma.io/docs/orm/prisma-client/setup-and-configuration/databases-connections/pgbouncer), [BullMQ production guidance](https://docs.bullmq.io/guide/going-to-production), and [k6 large tests](https://grafana.com/docs/k6/latest/testing-guides/running-large-tests/).
