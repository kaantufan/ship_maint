# Dedicated rate-limit Redis runbook

## Purpose and current gate

Authentication, refresh, API-key and AI counters must not share BullMQ/cache Redis and must not use an evicting memory policy. Source support exists on `security_test_16_tem`; production provisioning remains `SKIPPED_PROTECTED` until an operator explicitly approves the infrastructure and secret changes.

Production must not receive this source revision until the dedicated service and `REDIS_RATE_LIMIT_URL` secret are ready. The application intentionally refuses to listen when the endpoint is missing, resolves to a configured shared Redis endpoint, cannot be reached, or reports a policy other than `noeviction`.

## Protected prerequisites

1. Capture the current app SHA, image digests, Redis endpoints, health state and rollback command without printing credentials.
2. Provision a separate Redis deployment with a distinct resolved network endpoint. A different logical database on the BullMQ Redis is not separation.
3. Require TLS where the network is not private, a dedicated ACL/user, strong authentication, and network access only from application instances and approved operations hosts.
4. Set `maxmemory-policy noeviction`. Size memory for peak fixed-window counters plus at least 2x headroom; alert before 70%, 80% and 90% utilization.
5. Allow only the commands required by the limiter and startup probe: `PING`, `GET`, `PTTL`, `DEL`, `EVAL` for the reviewed scripts; read-only `CONFIG GET maxmemory-policy`; and `INFO server`, `INFO cluster`, `INFO replication` for deployment identity/topology attestation. If the provider forbids any required probe, deployment remains HOLD rather than trusting an environment claim.
6. Store `REDIS_RATE_LIMIT_URL` in the production secret store. Never put it in Git, shell history, process arguments, tickets or reports.

## Canary procedure

1. Test DNS and TCP/TLS reachability from the canary application network without displaying the URL.
2. Start one canary instance on the exact candidate SHA. Require the `Dedicated rate-limit Redis ready` event and no degraded/not-ready event. The actual peer, Redis `run_id` and topology must differ from every shared Redis target; require standalone mode, master role and cluster disabled.
3. Prove negative startup gates in an isolated environment: missing URL, shared endpoint alias, DNS alias to the shared endpoint, connection failure and `allkeys-lru` must all refuse production startup.
4. Send bounded synthetic auth/API-key/AI requests from two application instances. Verify one shared counter window and exact 429 behavior without using real accounts or tokens.
5. Disconnect the dedicated Redis in the isolated canary only. Critical limiters must return normalized 503 and must not queue commands for reconnect; general traffic must use the process-global emergency ceiling.
6. Reconnect and verify that timed-out commands are not replayed and counters do not jump.
7. Run five alternating control/candidate performance samples on the same SHA/dataset. Record p50/p95/p99, error rate, Redis command latency, application CPU/RSS and protection effectiveness. Do not claim an overhead result from a single run.

## Rollback

- Roll back the application to the previously recorded immutable SHA/image set if the canary fails.
- Keep the dedicated Redis isolated and preserve aggregate metrics for diagnosis; do not copy production credentials or key contents into reports.
- Do not silently point `REDIS_RATE_LIMIT_URL` at BullMQ Redis to restore service. That reintroduces eviction and offline-queue risks and is not an acceptable rollback.

## Acceptance evidence

- Dedicated endpoint, actual peer, `run_id`, topology and actual `noeviction` probe: PASS.
- Cross-instance counter and restart continuity: PASS.
- Offline-queue/ghost increment negative test: PASS.
- Critical outage 503 and general emergency-ceiling tests: PASS.
- Memory alerts, owner and on-call response documented.
- Five-run performance comparator within the security performance budget.
