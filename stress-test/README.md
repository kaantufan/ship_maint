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

Production load is intentionally double-gated and should only be used after an
operational review:

```bash
NERYTH_STRESS_PROFILE=load \
NERYTH_RATE_LIMIT_MODE=isolated \
NERYTH_ALLOW_PRODUCTION_LOAD=I_UNDERSTAND \
stress-test/scripts/run-all.sh
```

Generated reports stay under `stress-test/reports/` and are gitignored. Curated
benchmark conclusions belong in `docs/audits/`.

## Harness validation

```bash
node --test stress-test/tests/*.test.mjs
bash stress-test/tests/run-all.test.sh
```
