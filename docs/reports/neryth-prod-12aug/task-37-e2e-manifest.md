# Task 37 — browser/mobile/integration evidence manifest

- Current tested non-mobile code: `926fff0b46e306a6ffb474c4de908d664b663669`
- Status: `LOCAL_TEST_PASS / EXTERNAL_RUNTIME_BLOCKED`

Current exact-code evidence:

- backend: 1,133/1,133 suites; 5,332 passed, 0 failed;
- frontend: 389/389 suites; 2,685/2,685 passed;
- disposable PostgreSQL changed lifecycle: 7/7, all 67 migrations applied;
- staging contract/runtime/orchestrator/verifier/adapters: 150/150;
- operational security: 176/176; server-switch contracts: 57/57.

Earlier browser, hostile-isolation and local-load receipts remain historical
regression evidence; they are not relabeled as exact-`926fff0` live E2E.
Real staging/provider E2E was not executed because the required staging-only
host trust, credentials and provider identities are absent.

Mobile is deliberately `FROZEN_EXTERNAL`. This manifest makes no device,
signed artifact or store claim.
