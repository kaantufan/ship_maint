# Mobile Production Infrastructure Change Set

Status: **PLANNING ONLY — NOT DEPLOYED**
Selected candidate: [Redundant shared state boundaries](../security/hardening/implementation/redundant-shared-boundaries.md)

## Boundary map

| Boundary | Current source evidence | Planned production boundary | Release evidence |
|---|---|---|---|
| API/realtime | One process owns socket indexes; backend uses `/ws` while committed Caddy proxies only `/socket.io/*` | Approved `/ws` WebSocket upgrade route and ≥2 stateless replicas behind redundant ingress | Production-like Caddy/Cloudflare handshake plus cross-node auth/revocation/room/failover tests |
| Socket delivery/limits | Process-local state; Redis invalidation only | Socket.IO Redis adapter plus atomic global/company/principal/device budgets | Redis partition, ACL/TLS, fairness, degradation tests |
| Database connections | Direct Prisma pool | PgBouncer transaction pool; direct migration/admin path | Prisma 5.22 transaction/prepared-statement/failover/pool tests |
| Redis | Existing cache/queue dependency; HA not proven | Network-isolated HA Redis with ACL/TLS, memory/failover policy | Restore/failover, eviction, credential rotation, split/partition drill |
| Workers | Queue code exists | Redundant bounded workers with idempotent job IDs | Duplicate/stall/failover/poison-job tests |
| Attachments | S3-compatible plus local fallback | Private versioned durable object storage; no production local fallback | Checksum, quarantine/scan, retention/delete, backup/restore, region/access review |

## Configuration contract

Exact variable names must follow the implementation review rather than being invented in deployment files here. The approved contract must separate application database URL (PgBouncer), direct migration URL, Redis adapter/queue/cache credentials or least-privilege namespaces, object-store endpoint/bucket/region/role, storage-local-fallback policy, socket transport/adapter health policy, global and per-tenant budgets, worker concurrency, and observability endpoints. Secrets come from the production secret manager and are never logged or embedded in images.

Package changes are expected for the reviewed Socket.IO Redis adapter and possibly its compatible Redis client. Pin through the lockfile, generate an SBOM, audit licenses/vulnerabilities, and test the exact Node 22/Socket.IO 4/Redis/Prisma 5.22 combination. Do not treat current upstream Prisma 7 defaults as proof for Prisma 5.22.

## Availability and integrity semantics

- Socket.IO adapter Pub/Sub coordinates live delivery; it is not durable storage or connection-state recovery. If Redis is unavailable, cross-node packets can become node-local, so integrity-sensitive operations reject/degrade explicitly and clients reconcile authoritative state after reconnect.
- Sticky sessions are required if Socket.IO polling remains. WebSocket-only mobile avoids that specific affinity requirement but must pass hostile carrier/proxy/network tests.
- The mobile engine path is `/ws`. It is currently not routed by the protected Caddy configuration. No pilot may enable realtime until a separate approved ops change proxies that exact upgrade path consistently through Caddy/Cloudflare and the resulting route passes handshake, authorization, reconnect, revocation and bounded-backpressure tests.
- Admission must begin before cryptographic token verification: add a bounded global concurrency semaphore plus trusted-proxy-aware source budget for token-shaped/invalid handshakes, then retain the post-verification company/principal/device fairness budget. An invalid-signature storm must not monopolize CPU or starve valid tenants.
- PgBouncer uses transaction pooling only after exact-version proof; migrations and administrative operations use a separate direct URL with tightly controlled credentials.
- Redis authoritative connection budgets must not use an eviction mode that silently removes counters. Use atomic operations, TTL cleanup, namespaced keys, bounded timeouts, and fail-closed behavior.
- "Server received" follows the durable mobile sync contract; ingress receipt, Redis publish, queue enqueue, or socket ACK alone is insufficient.
- Object storage is private by default. Access is time-bound and authorization-scoped; object keys do not carry raw tenant-identifying labels when an opaque mapping works.

## Phased delivery

| Phase | Change | Gate | Rollback boundary |
|---|---|---|---|
| P0 | Freeze contracts/metrics and cap pilot | Existing security/contract suites plus sanitized baseline | Remove new telemetry only; keep caps |
| P1 | Commission private object storage | Integrity/scan/retention/restore/access tests | Keep objects durable; route reads to validated object store version |
| P2 | Add PgBouncer non-production canary | Exact Prisma transaction/migration/pool/failure suite | Return app traffic to bounded direct pool; direct migration path unchanged |
| P3 | Commission HA Redis and adapter shadowing | ACL/TLS/failover/partition/fairness/revocation suite | Disable adapter authority, drain cohort, keep existing revocation protections |
| P4 | Add second replica/workers for synthetic tenants | Cross-node no-leak/no-duplicate/failure tests | Drain second replica/workers |
| P5 | Distributed load/failure rehearsal | Approved SLO/resource/fairness and zero-scope/duplicate thresholds | Stop load, preserve artifacts, return to P4 capped cohort |
| P6 | Named pilot then staged production | Store/privacy/device/support/incident/attestation gates | Halt store rollout and apply compatible server containment |

## Required observability

Use opaque stable tenant aliases for per-tenant fairness metrics, never raw IDs, email, tokens, request bodies, filenames, or attachment content. Dashboard connection attempts/accept/reject by reason, concurrent sockets, handshake queue, reconnect arrival rate, adapter/pubsub health, revocation delay, HTTP/socket latency, `429` and close reasons, DB pool wait/connections, transaction retry, Redis ops/memory/eviction/failover, queue lag/stall/duplicate, storage latency/checksum/scan, event-loop delay, CPU/RSS/file descriptors, and generator saturation. Alert on missing telemetry as well as bad values.

## Capacity evidence rule

The target is not met until distributed, non-production, synthetic execution proves the approved thresholds and independent reviewers confirm load generators were not saturated. A local k6 run, source inspection, expected VU calculation, or infrastructure sizing spreadsheet is **not** capacity proof.

## Explicit blockers

- No approved infra provider/topology, RPO/RTO, SLOs, pool sizes, Redis memory/failover policy, storage region/retention, or fleet-wide kill switch.
- No infrastructure edit, deployment, distributed load result, failover/restore drill, signed candidate, or store pilot occurred in Task 7.
- Protected compose/Caddy files require explicit human approval and a separate reviewed implementation change.
- The current `/ws` versus `/socket.io/*` ingress mismatch and pre-verification JWT CPU admission gap are release blockers, not deferred polish.

Official references: [Socket.IO Redis adapter](https://socket.io/docs/v4/redis-adapter/), [Socket.IO multiple nodes](https://socket.io/docs/v4/using-multiple-nodes/), [Prisma PgBouncer](https://www.prisma.io/docs/orm/prisma-client/setup-and-configuration/databases-connections/pgbouncer), [BullMQ production](https://docs.bullmq.io/guide/going-to-production), and [k6 distributed testing](https://grafana.com/docs/k6/latest/set-up/set-up-distributed-k6/).
