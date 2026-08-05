# Mobile V1 Distributed Capacity Harness

This harness models 25,000 authenticated sessions and 5,000 reconnect arrivals per minute while checking company/facility scope, duplicate event IDs, bounded `429 Retry-After`, Socket.IO backpressure, and per-tenant attempt/acceptance fairness. It is designed for synthetic, isolated, non-production environments only.

## What it proves

- `validate-harness.mjs` proves the committed script retains the required guards and assertions.
- A local `dry-run` proves credential parsing, endpoint/socket compatibility, metrics, and summary analysis against the selected local target.
- A distributed run can provide capacity evidence only when multiple generators, the full target topology, synthetic credentials, failure stages, generator saturation metrics, immutable code/config identities, and approved thresholds are retained and independently reviewed.

It never proves production capacity from source inspection, `k6 inspect`, a local run, or exit code alone.

## Credential file

Generate at least one ephemeral synthetic account for dry-run or 25,000 unique principal/device tuples across at least ten balanced synthetic tenants for distributed mode. The file must validate conceptually against `credentials.schema.json` and live outside the repository for distributed execution. Tokens must be short-lived, least-privilege mobile access tokens; revoke them after the test. Do not reuse demo, staff, customer, or production credentials.

The runtime file contains `schemaVersion`, an environment label containing both “synthetic” and “non-production”, `targetBaseUrl`, `syntheticOnly: true`, and `accounts`. Each account contains an opaque `tenantAlias`, `companyId`, `principalId`, `deviceId`, one or more `allowedFacilityIds`, and `accessToken`. Do not commit an example token: even a fake one trains the wrong reflex.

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

The dry profile performs one scoped `/me` and `/sync/changes` flow, one short authenticated Socket.IO session, and two reconnect arrivals over one minute. It does not write mobile mutations. A valid `429` is accepted only with bounded `Retry-After` and is not retried in the same iteration.

## Distributed execution

The release owner must approve the target, topology, duration, thresholds, synthetic population, on-call window, stop procedure, and cost before setting both acknowledgements:

```bash
export NERYTH_MOBILE_LOAD_PROFILE=distributed
export NERYTH_MOBILE_CREDENTIALS_FILE=/secure/ephemeral/mobile-load-25k.json
export NERYTH_ALLOW_REMOTE_LOAD=I_ACKNOWLEDGE_SYNTHETIC_NON_PRODUCTION_ONLY
export NERYTH_ALLOW_DISTRIBUTED_LOAD=I_ACKNOWLEDGE_25K_SYNTHETIC_SESSIONS
export NERYTH_MOBILE_SUMMARY_PATH=/secure/results/mobile-segment-1.json
export NERYTH_EXECUTION_SEGMENT='0:1/4'
export NERYTH_EXECUTION_SEGMENT_SEQUENCE='0,1/4,1/2,3/4,1'
stress-test/mobile-v1/run.sh distributed
```

Run one non-overlapping segment per load generator and aggregate the raw outputs before the final fairness/SLO decision. The wrapper analyzes each segment; final per-tenant fairness must also be computed across the aggregated population. Stop immediately on any scope/duplicate assertion, dependency instability, generator saturation, unexpected production routing, or unbounded retry/backpressure behavior.

## Evidence bundle

Retain the commit, artifact/config digests, k6 version, generator topology/resources, credentials population counts (never tokens/IDs), environment topology, exact options/thresholds, start/end time, raw sanitized metrics, segment allocation, failure injections, server/database/Redis/queue/storage metrics, all stop decisions, and an independent review. Delete/revoke ephemeral credentials after the retention-approved evidence extraction.

Official references: [constant arrival rate](https://grafana.com/docs/k6/latest/using-k6/scenarios/executors/constant-arrival-rate/), [running large tests](https://grafana.com/docs/k6/latest/testing-guides/running-large-tests/), and [distributed k6](https://grafana.com/docs/k6/latest/set-up/set-up-distributed-k6/).
