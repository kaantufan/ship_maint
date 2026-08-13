# Mobile V1 Distributed Capacity Harness

This harness models 25,000 authenticated sessions and 5,000 true reconnect arrivals per minute while checking company/facility scope, duplicate event IDs, bounded `429 Retry-After`, Socket.IO subscribe acknowledgements, expected opaque realtime delivery, generator drops, read/connect latency, and per-tenant fairness. It is designed for synthetic, isolated, non-production environments only.

## What it proves

- `validate-harness.mjs` proves the committed script retains the required guards and assertions.
- A local `dry-run` proves credential parsing, endpoint/socket compatibility, metrics, and summary analysis against the selected local target.
- A distributed run can provide capacity evidence only when multiple generators, the full target topology, a controlled event publisher and external delivery collector, synthetic credentials, failure stages, generator saturation metrics, immutable code/config identities, approved thresholds, and final digest-bound reconciliation are retained and independently reviewed.

It never proves production capacity from source inspection, `k6 inspect`, a local run, or exit code alone.

## Credential file

Generate at least one session account plus one distinct reconnect account for dry-run. Distributed mode requires 25,000 unique long-lived session principal/device tuples plus a disjoint pool of at least 5,000 reconnect principal/device tuples across at least ten balanced synthetic tenants. Reconnect credentials are reused only after their prior short socket has closed; they never overlap the 25,000 held sessions. The file must validate against `credentials.schema.json` and live outside the repository. Tokens must be short-lived, least-privilege mobile access tokens; revoke them after the test. Do not reuse demo, staff, customer, or production credentials.

Store the credential file as an owner-only regular file (`0400` or `0600`). The runner rejects symlink credentials, group/world-readable modes, existing/symlink summary targets, credential/result aliasing and canonical paths that resolve back into the repository.

The runtime file contains `schemaVersion`, an environment label containing both “synthetic” and “non-production”, `targetBaseUrl`, `syntheticOnly: true`, `sessionAccounts`, and `reconnectAccounts`. Each account contains an opaque `tenantAlias`, scoped IDs, one or more `allowedFacilityIds`, `accessToken`, and an `INBOX` `realtimeProbe` with connection-ordered opaque UUID event IDs. Event IDs must be globally unique across every tenant/principal. Session accounts need one event; a 15-minute distributed reconnect pool of 5,000 accounts needs 15 ordered IDs per account. A separate controlled publisher emits exactly the next ID after each subscription; the payload remains PII-free. Do not commit an example token: even a fake one trains the wrong reflex.

## Static validation

```bash
node stress-test/mobile-v1/validate-harness.mjs
bash -n stress-test/mobile-v1/run.sh
```

If k6 is installed, syntax/option inspection can be run without network traffic:

```bash
k6 inspect stress-test/mobile-v1/mobile-capacity.js
```

`k6 inspect` is not a dry run and not capacity evidence.

## Local dry run

Start the isolated local API with synthetic data, then:

```bash
export NERYTH_MOBILE_CREDENTIALS_FILE=/secure/ephemeral/mobile-load-local.json
stress-test/mobile-v1/run.sh dry-run
```

The dry profile performs one scoped `/me` and `/sync/changes` flow, one short authenticated Socket.IO session, and two reconnect arrivals over one minute. The isolated fixture must acknowledge the `INBOX` subscription and publish at least one credential-declared event. It does not write mobile mutations. A valid `429` is counted as backpressure but an all-`429` or acceptance-below-99% run fails.

## Distributed execution

The release owner must approve the target, topology, duration, thresholds, synthetic population, on-call window, stop procedure, and cost before setting both acknowledgements:

```bash
export NERYTH_MOBILE_LOAD_PROFILE=distributed
export NERYTH_LOAD_RUN_ID=mobile-capacity-20260805
export NERYTH_LOAD_SEGMENT_ID=segment-one
export NERYTH_MOBILE_CREDENTIALS_FILE=/secure/ephemeral/mobile-load-25k.json
export NERYTH_ALLOW_REMOTE_LOAD=I_ACKNOWLEDGE_SYNTHETIC_NON_PRODUCTION_ONLY
export NERYTH_ALLOW_DISTRIBUTED_LOAD=I_ACKNOWLEDGE_25K_SYNTHETIC_SESSIONS
export NERYTH_APPROVED_NON_PRODUCTION_ORIGIN=https://mobile-load.staging.example.net
export NERYTH_MOBILE_SUMMARY_PATH=/secure/results/mobile-segment-1.json
export NERYTH_EXECUTION_SEGMENT='0:1/4'
export NERYTH_EXECUTION_SEGMENT_SEQUENCE='0,1/4,1/2,3/4,1'
export NERYTH_MIN_WS_ACCEPTED=25000
export NERYTH_MIN_SUBSCRIBE_ACKS=25000
export NERYTH_MIN_REALTIME_DELIVERIES=25000
export NERYTH_MIN_RECONNECT_ATTEMPTS=18750
export NERYTH_MIN_RUN_DURATION_MINUTES=15
stress-test/mobile-v1/run.sh distributed
```

The approved origin must be a canonical exact origin, not a suffix or free-form environment label. The harness strips one terminal DNS root dot, rejects malformed dotted labels, normalizes alternate textual IPv4 and IPv4-mapped IPv6 forms, and denies known production domains and addresses after normalization. Credential and result containment checks resolve symlinks and `..` before comparing paths. Remote DNS execution also requires a fresh external resolution receipt that binds the canonical name, CNAME chain, final addresses, receipt bytes, owner and independent manual review to the run identity; missing or changed provenance fails closed.

Run one non-overlapping segment per load generator. The explicit per-segment minima must sum to at least 100,000 accepted/subscribed/event deliveries (25,000 held sessions plus 75,000 reconnects) and 75,000 reconnect attempts for the default 15-minute run. The wrapper analyzes each segment. It computes the contract digest from `git show <sourceCommit>:<contract file>` for the immutable runner/script/schema set, while k6 independently hashes the bytes it actually opened; distributed setup fails if those values differ. The controlled publisher/collector must key deliveries by company, principal, device, connection sequence, and event ID across every generator and reconnect, then produce a closed `reconciliation.schema.json` record. Each retained segment entry also records its four analyzer minima so final validation can replay the exact raw-summary gate.

After every generator finishes, bind the retained raw summaries by filename and SHA-256 and validate the aggregate record:

```bash
node stress-test/mobile-v1/validate-reconciliation.mjs \
  /secure/results/reconciliation.json \
  /secure/results/collector-evidence.json \
  /secure/results/mobile-segment-1.json \
  /secure/results/mobile-segment-2.json \
  /secure/results/mobile-segment-3.json \
  /secure/results/mobile-segment-4.json
```

The collector evidence is a closed, digest-bound JSON document for the same `runId`. It contains globally unique SHA-256 composite keys for expected and observed session/reconnect deliveries; raw tokens and tenant IDs do not enter the retained file. The validator recomputes missing, duplicate and unexpected/cross-scope sets rather than trusting declared zeroes.

Collector output is not trusted merely because it is well-formed. The evidence directory must also retain a deployment receipt binding the collector artifact digest, collector source commit and deployment identity, plus an independent verification receipt binding that deployment receipt, the exact collector-evidence digest, target and run. The verification receipt must name the accountable owner and explicitly cover collector artifact/source, deployment identity, access scope, clock/log retention and independent review. This is an **external-manual gate**: the local validator checks closed structure and digest bindings, but it cannot establish that an operator truthfully inspected the collector deployment. Missing or unreviewed provenance fails closed; no distributed PASS may be reported.

The distributed profile is immutable at exactly 15 minutes: the 25,000 session sockets are held for the full 900 seconds, duration/hold overrides fail closed, and every segment must show session-duration p95 above 899 seconds. Reconnect duration is measured separately and cannot mask a dropped session. The final gate therefore requires exactly 5,000 reconnect arrivals per minute for 15 minutes and at least 100,000 accepted sockets, subscriptions and deliveries (25,000 held sessions plus 75,000 reconnects), including 75,000 reconnect-specific accept/subscribe/event results, with zero duplicates, cross-scope delivery and dropped iterations. Digest-bound collector evidence must include raw 10-second `activeSessionSockets` and `activeReconnectSockets` samples from offset 0 through 900 seconds; every approved 30–890 second steady sample must report exactly 25,000 active session sockets. Accepted-count arithmetic and reconnect concurrency are not session-concurrency proof. The validator verifies every raw summary's duration, exact run/segment marker and digest, rejects duplicate segment SHA values, requires complete non-overlapping execution-segment coverage, replays the full summary analyzer and recomputes aggregate tenant fairness. Stop immediately on any scope/duplicate assertion, dependency instability, generator saturation, unexpected production routing, or unbounded retry/backpressure behavior.

## Evidence bundle

Retain the commit, artifact/config digests, k6 version, generator topology/resources, credentials population counts (never tokens/IDs), environment topology, exact options/thresholds, start/end time, raw sanitized metrics, segment allocation, failure injections, server/database/Redis/queue/storage metrics, all stop decisions, and an independent review. Delete/revoke ephemeral credentials after the retention-approved evidence extraction.

Official references: [constant arrival rate](https://grafana.com/docs/k6/latest/using-k6/scenarios/executors/constant-arrival-rate/), [running large tests](https://grafana.com/docs/k6/latest/testing-guides/running-large-tests/), and [distributed k6](https://grafana.com/docs/k6/latest/set-up/set-up-distributed-k6/).
