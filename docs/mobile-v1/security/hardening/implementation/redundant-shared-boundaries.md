# Implementation Plan: Redundant Shared State Boundaries

## Selected Design And Constraints

This handoff implements Option 2 from the bound hardening portfolio: redundant stateless API/realtime replicas, scoped Socket.IO Redis coordination, transaction-pooling PgBouncer, HA Redis, private object storage, and redundant bounded workers. It is a plan, not authorization to modify protected infrastructure. Company/facility isolation, global and per-tenant backpressure, idempotent mutation, and truthful server acknowledgement are non-negotiable.

## Source Revision And Drift Check

Evidence collection SHA-256: `53bfb6356c0aa2b323f8a02deef547540a6542861fe7bf4c30820141d492574e`
Inspected revision: `6f71179960bc596d4813c8be1217688943f249b1`
Recorded drift: `present`

Before implementation, recompute every E001–E008 digest in [`../context.md`](../context.md), review diffs affecting socket auth, mobile sync, database transactions, storage, revocation, queues, and infrastructure, then issue a refreshed decision record. Do not silently adapt this design to drifted security boundaries.

## Affected Components

- `backend/src/socket/socketServer.ts`: adapter initialization, shared budgets, explicit degradation, WebSocket/affinity contract, event authorization.
- `backend/src/services/cacheInvalidator.ts`: revocation version and cross-replica propagation semantics.
- `backend/src/config/database.ts`: PgBouncer application URL and bounded Prisma pool behavior.
- `backend/src/services/storageService.ts`: production fail-closed private object-store behavior, checksums, versioning/scanner/recovery integration.
- `backend/src/queues/index.ts` and workers: HA Redis, bounded concurrency, idempotent jobs, failure handling.
- Mobile realtime client/runtime: WebSocket-only negotiation or polling-affinity compatibility, jitter, `429`/close handling, reconciliation.
- Package manifests: reviewed adapter dependency and lockfile update.
- Approved infrastructure configuration: redundant ingress/replicas, PgBouncer, HA Redis, object storage, secrets, probes, alerts, and backups. Protected files require explicit human approval.

## Ordered Work Packages

1. **Contract freeze.** Define a versioned event envelope carrying event ID, event type, company ID, facility ID when scoped, principal/session/authz version, occurred-at, and correlation ID. Consumers re-fetch or re-authorize sensitive state; an envelope is not authority.
2. **Telemetry and tactical caps.** Add sanitized global/tenant-alias connection, handshake, rejection, adapter health, pool wait, queue lag, and evidence latency metrics. Keep raw company IDs and tokens out of labels/logs. Enforce current caps during migration.
3. **Object storage.** Require a private bucket in production; disable local fallback; require server-side encryption, least-privilege role, versioning/object lock as policy permits, checksum verification, quarantine scan, retention/deletion, restore drills, and region/legal approval.
4. **PgBouncer rehearsal.** Stand up a non-production transaction pool. Validate Prisma 5.22 prepared statements, interactive transactions, timeouts, session-state assumptions, retry behavior, pool exhaustion, failover, and a direct administrative/migration URL. Set a total connection budget across API/workers/migrations/emergency operations.
5. **HA Redis.** Choose a managed or reviewed Sentinel/cluster topology. Isolate network access; use TLS/ACLs and separate least-privilege credentials/db/key namespaces where supported; forbid secret logging; define eviction/persistence/backup/failover policy. BullMQ workers use the production-recommended retry behavior for blocking connections.
6. **Socket.IO adapter and budgets.** Add the reviewed Redis adapter using duplicated pub/sub clients. Prefix channels/keys by environment and protocol, never by attacker-provided raw strings. Enforce global, per-company, per-principal, per-device, and handshake budgets atomically with TTLs. On Redis/adapter uncertainty, reject new sessions or restrict behavior according to the approved degraded-mode matrix; do not pretend cross-node delivery is intact.
7. **Transport and ingress.** Prefer WebSocket-only for mobile after hostile-network testing. If polling remains, configure and test session affinity because Socket.IO requires it across nodes. Make readiness dependent on authorization, DB/pool, and integrity-critical shared-state health; keep liveness from causing restart storms.
8. **Replica/idempotency validation.** Add a second replica and redundant worker only for synthetic tenants. Revoke across nodes, move connections, replay writes, fail workers, and assert DB unique/idempotency enforcement. Acknowledgement is sent only after the sync contract's durable point.
9. **Distributed rehearsal.** Execute the guarded harness from multiple generators with synthetic credentials. Capture sanitized raw metrics, topology/config digest, artifact commit, dependency/SBOM, and all failure injections. Independent reviewers compare results with pre-approved thresholds.
10. **Pilot and production.** Use named pilot cohorts, observation windows, store/server halt controls, on-call coverage, and compatible rollback. Expand only after security, mobile, backend, privacy, operations, and release owners approve the evidence.

## Compatibility And Migration

Keep event/API schemas additive through the installed-client compatibility window. Publish supported/minimum protocol versions and reject obsolete clients with an actionable, non-sensitive response. Database migrations remain backward compatible and run through the verified direct administrative URL rather than transaction pooling. Dual-read/write is permitted only with explicit idempotency and reconciliation proof; never mirror tenant data without both company and facility scope.

Redis channel/key versioning lets old and new nodes coexist briefly, but dual delivery must not double-apply. Introduce adapter delivery behind a synthetic-cohort gate and compare node-local versus shared decisions before making the shared path authoritative. Object storage migration needs checksum inventory, legal retention handling, read-after-write verification, and no destructive deletion until restore is independently proven.

## Tactical Protections During Migration

- Keep single-replica audience/concurrency caps until distributed gates pass.
- Preserve company-scoped access/offline-write/push switches and revocation-version checks.
- Require DB idempotency/unique constraints before retrying across replica or worker boundaries.
- Keep bounded exponential backoff with jitter and honor `Retry-After`; no reconnect loop may be immediate or infinite.
- Reject production local attachment fallback.
- Deny new realtime sessions when global authorization/limit state cannot be trusted.
- Redact tokens, connection strings, proof files, tenant IDs in metric labels, and attachment bodies.

## Tests And Security Validation

- Unit/contract: event schema, key namespace, atomic budgets, TTL cleanup, stale authz/lease, revoked session/device, 429/close contract, idempotency, attachment checksum/quarantine.
- Cross-scope: client A cannot subscribe, receive, read, or mutate company/facility B through guessed rooms, forged event envelopes, reconnect, stale cache, worker replay, or object keys.
- Replica: connect to A, broadcast/revoke on B, restart A/B, partition Redis, and assert bounded fail-closed behavior.
- Pool: prepared statements, interactive transactions, transaction isolation, timeout/cancel, failover, exhaustion, direct migration path, and connection budget.
- Queue/storage: Redis failover, stalled job, duplicate job ID, scanner outage, object-store timeout, checksum mismatch, restore, retention/delete.
- Secrets/supply chain: lockfile integrity, SBOM, high/critical dependency gate, secret scan, signed artifact/provenance verification.
- Full existing backend/mobile/contract/i18n/scope gates remain mandatory.

## Performance And Resource Benchmarks

Define thresholds before running. Compare a stable baseline and candidate using identical synthetic tenants, accounts, workload, duration, regions, and load-generator versions. Required measurements include authenticated sessions, reconnect arrival/accept/reject, HTTP/socket latency, error/backpressure ratio, per-tenant fairness, CPU, RSS, event-loop delay, file descriptors, network, Redis ops/memory/failover, pool wait/DB connections, queue lag, storage latency/errors, cross-scope counter, and duplicate-apply counter.

Run steady state, spike, soak, and independent failure stages. 25,000 sessions and 5,000 reconnect arrivals/minute are acceptance workload inputs, not pass criteria by themselves. A local dry run validates harness behavior only. Distributed generators must demonstrate they are not the bottleneck through generator CPU/memory/network and dropped-iteration evidence.

## Rollout And Rollback

Roll out object storage, pool, Redis topology, adapter, second replica, workers, then capacity cohorts. At every boundary, preserve a compatible previous path and define an automatic stop trigger. Rollback drains connections, rejects new reconnects with bounded guidance, waits for accepted transactions/jobs or reconciles them, and routes to the last validated compatible topology. Never roll back to local attachment storage, unlimited retries, skipped authorization, or an incompatible schema.

## Acceptance Criteria

- Evidence hashes are refreshed and no relevant source drift is unexplained.
- Two or more replicas and workers pass cross-node authorization, revocation, idempotency, and failover tests.
- Exact Prisma/PgBouncer and Redis/adapter versions pass compatibility and failure rehearsals.
- Production configuration has no local attachment fallback; checksum, scan, restore, retention, and access-review evidence passes.
- The distributed target workload meets pre-approved SLO/resource/fairness thresholds with zero cross-scope observations and zero duplicate apply.
- Every valid overload response uses bounded documented backpressure and no same-iteration retry.
- Signed artifact/provenance, SBOM, privacy, store, device, support, and rollback gates pass for the same immutable commit.

## Open Decisions

- Vendor/topology, region, RPO/RTO, retention, and ownership for Redis, PgBouncer/PostgreSQL, and object storage.
- WebSocket-only versus tested polling affinity.
- Numeric resource/SLO/fairness/stop thresholds.
- Durable event recovery versus reconnect reconciliation.
- Fleet-wide kill-switch ownership and operator UI.
