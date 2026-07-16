# Neryth load tests

The orchestrator is safe by default:

```bash
stress-test/scripts/run-all.sh
```

That command runs only a bounded smoke test (10 seconds on production) and
Lighthouse when available. It fails immediately on an unexpected HTTP status,
a rate-limit response, or a threshold breach.

Capacity tests must target an environment with a dedicated or raised limiter.
The explicit `isolated` declaration prevents a shared `500 requests / 15 min`
bucket from being mistaken for backend capacity:

```bash
NERYTH_BASE_URL=https://staging.example.com \
NERYTH_STRESS_PROFILE=load \
NERYTH_RATE_LIMIT_MODE=isolated \
stress-test/scripts/run-all.sh
```

Use `NERYTH_STRESS_PROFILE=full` for load, spike, stress, and optional
authenticated scenarios. `NERYTH_TEST_TOKEN` enables authenticated reads and
RAG; `NERYTH_TENANT_TOKENS` enables the multi-tenant scenario.

Non-smoke profiles never run against production. The old opt-in production-load
escape hatch has been removed; use a deliberately provisioned staging target.

Security and protection-overhead profiles are stricter than ordinary load tests.
They accept only `https://security-staging.neryth.com`, require an isolated rate
limiter, and verify a short-lived Ed25519 staging attestation before k6 starts.
Attack scenarios use synthetic identities and deliberately omit the authenticated
golden-flow token.

```bash
NERYTH_BASE_URL=https://security-staging.neryth.com \
NERYTH_STRESS_PROFILE=security \
NERYTH_RATE_LIMIT_MODE=isolated \
NERYTH_SECURITY_RUN_ID=security-<signed-run-id> \
stress-test/scripts/run-all.sh
```

For performance, alternate five `control-N` and five `candidate-N` runs on the
same immutable build and synthetic dataset. Supply same-RPS backend CPU/RSS and
origin-request telemetry, then compute the gate:

```bash
NERYTH_STRESS_PROFILE=protection-overhead \
NERYTH_BENCHMARK_RUN=control-1 \
NERYTH_BENCHMARK_COHORT=control \
NERYTH_BUILD_SHA=<full-immutable-sha> \
NERYTH_SECURITY_DATASET_ID=security-dataset-<snapshot-id> \
NERYTH_PROTECTION_REVISION=protection-control-v1 \
stress-test/scripts/run-all.sh

node scripts/security/performance-compare.mjs reports/security/raw \
  --out docs/audits/SECURITY_PERFORMANCE_REPORT_2026-07.md
```

The comparator refuses fewer than five samples per cohort. Missing attack,
CPU, or RSS evidence is reported as `HOLD`, never silently promoted to `PASS`.

Generated reports stay under `stress-test/reports/` and are gitignored. Curated
benchmark conclusions belong in `docs/audits/`.

## Harness validation

```bash
node --test stress-test/tests/*.test.mjs
bash stress-test/tests/run-all.test.sh
```
