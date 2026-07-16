# Security protection performance report — 2026-07

Verdict: **HOLD — harness verified, active staging measurements skipped**

No latency or throughput number is reported because the signed `security-staging.neryth.com` deployment, equivalent control/candidate rulesets, same synthetic dataset snapshot, and server telemetry were not available. Inventing a p95 here would be security theatre with nicer typography.

| Gate | Current result | Evidence / blocker |
|---|---|---|
| G8 Availability | **HOLD** | Bounded bot/auth/resource scripts exist and fail closed, but no signed staging corpus result or trustworthy edge-vs-origin attribution header exists. Direct-origin exposure remains unresolved. |
| G9 False positive | **HOLD** | Read-only golden traffic harness exists; full login, mutation, upload, Socket.IO, and quota-safe AI golden-flow replay has not run. |
| G10 Performance | **HOLD** | Comparator requires five control plus five candidate summaries, one immutable SHA, one synthetic dataset, fixed requested RPS, distinct stable protection revisions, and CPU/RSS telemetry. No qualifying run set exists. |

## Implemented measurement controls

- `run-all.sh` refuses every non-smoke profile on production.
- Security profiles accept only the exact security-staging hostname and verify a short-lived signed Ed25519 attestation before invoking k6.
- Attack scripts never attach the authenticated golden-flow token and use synthetic nonexistent identities.
- Bot/scan, synthetic login abuse, bounded oversized/pagination probes, and protection-overhead traffic are separate scenarios.
- Raw run output is ignored under `reports/security/raw/`; curated conclusions contain no tokens or payload bodies.
- `performance-compare.mjs` refuses fewer than five samples per cohort and emits `HOLD` for missing attack, full golden-flow, CPU/RSS, build, dataset, or ruleset evidence.
- G10 budgets are p95 added latency `<= max(5%, 25 ms)`, p99 `<= max(10%, 75 ms)`, throughput loss `<= 3%`, CPU/RSS delta `<= 5%`, and uncontrolled 5xx `< 0.5%`.

## Required execution set

After staging provisioning, run alternating `control-1`, `candidate-1`, …, `control-5`, `candidate-5` samples against the same immutable application SHA and dataset. Capture backend CPU/RSS, Redis latency/ops, database connection/query p95, worker queue depth, and Cloudflare origin requests alongside k6. Then generate this report with:

```bash
node scripts/security/performance-compare.mjs reports/security/raw \
  --out docs/audits/SECURITY_PERFORMANCE_REPORT_2026-07.md
```

Any `HOLD` or `FAIL` result exits non-zero. Security controls are tuned narrowly; they are not disabled to make the benchmark green.
