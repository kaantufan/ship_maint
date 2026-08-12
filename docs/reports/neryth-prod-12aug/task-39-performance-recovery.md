# Task 39 — Performance, capacity and recovery boundary

- Candidate SHA: `6c423db7af124986560ed8f62983bde99fb4b2f6`
- Status: `STATIC_CONTRACT_ONLY`

The locked k6 profiles were checked with their Node contract suites:

- `stress-test/scripts/07-release-100vu.test.cjs`: 8/8 passed.
- `stress-test/scripts/08-server-switch-candidate-100vu.test.cjs`: 5/5 passed.
- Combined contract command: **13/13 passed**.

The contracts enforce 100 VU/30-minute scenarios, p95/error/429/drop gates,
tenant/facility/RBAC hostile probes, external token inputs and redacted receipts.
No k6 run was pointed at a live or staging target; therefore there is no measured
p95/p99, DB-pool, queue-lag, memory/CPU, provider-outage or recovery evidence.
Telemetry/sensor/OCR/payment load remains out of scope.
