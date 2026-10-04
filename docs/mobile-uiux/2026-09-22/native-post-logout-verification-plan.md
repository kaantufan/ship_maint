# Explicit iOS post-scenario logout verification

## Confirmed evidence

Source `c9d784fc`, run `b8f23d42d1c2c24910e652f791652d9d`: baseline verifier PASS, then multipartConflict FAILED with `DEVICE_LOGGED_OUT`. The baseline success also establishes the independently calibrated camera hash against actual uploaded/stored bytes. All10 UI scenarios and four public startup transitions passed; full acceptance did not.

`mobileAuthService.revokeDevice` atomically marks logout's current device inactive with reason LOGOUT, clears refresh credentials, revokes push tokens and writes a successful MOBILE_LOGOUT / USER_SESSION / LOGOUT audit for that exact principal/device. The iOS flows explicitly perform that supported logout after conflict and approval receipts. Requiring those devices to remain active after the flows contradicts the intended lifecycle.

## Required verification contract

- Preserve exact-one device identity derived from scenario evidence, tenant/principal/run-created lookup, platform identity, operation/batch/receipt scope, hashes and immutable-state checks.
- Baseline and every Android scenario continue to require an active, unrevoked device. No generic inactive-device allowance.
- Only iOS multipartConflict and approval require the explicit post-scenario LOGOUT state: inactive, finite revocation time, exact LOGOUT reason, no remaining refresh credentials and no active push tokens.
- Require exactly one successful, same-company/principal/device MOBILE_LOGOUT audit in the run window. Both audit and revocation must follow all scenario operation/batch/review/recovery evidence timestamps and cannot be in the future. Do not assume audit timestamp equals revocation timestamp: database transaction defaults and runtime timestamps may differ.
- Reject missing/duplicate/foreign/malformed audits, earlier or future logout, post-logout scenario changes, user/admin revocation, unexplained inactive state, active devices where logout is required, and residual credentials/tokens.
- Do not change production authentication/revocation behavior, schemas, fixture rows or existing acceptance outcomes. Old FAILED reports remain FAILED.

## Implementation and acceptance steps

1. Add failing tests for the two platform/scenario lifecycle policies and every negative boundary above.
2. Add fixture-only lifecycle validation and narrowly scoped metadata queries; never output token hashes, IDs, dates or audit payloads.
3. Run pinned Node22.13 fixture tests, backend typecheck/lint, SQL/upsert scope gates and harness tests; review diff independently.
4. Run a fresh clean canonical iOS phone candidate. Require baseline/conflict/approval verifiers, six PostgreSQL race cases, strict receipt validation with `--require-pass` and all cleanup evidence.

Publication still requires complete Git ancestry, secret review and final regression gates. This plan fixes a contradictory final-state expectation, not an application authority bypass.

## Pre-native validation

Primary reran on Node22.13.0:31 fixture-contract tests, backend typecheck/lint,392 harness tests, raw-SQL scope and upsert scope checks all succeeded. An independent read-only review found no blanket inactive-device allowance or scope bypass. Refresh proof uses counts only (current hash, previous hash and expiry), never selecting credential values; the audit query is limited to two timestamp-only rows so duplicates fail. Native validation of the new lifecycle expectation is still pending.

## Native result

Fresh candidate `d9444fc5f0d71588d2a6048cb4c94b3b42caa45e`, run `894114eddb6f5c0fe6a79e7ea8fe975e`: baseline, multipartConflict and approval verifiers all passed, as did10UI scenarios, four public startup transitions and6/6PostgreSQL races. Independent `validate-receipt --require-pass` exited0. All13 cleanup status codes were zero. The full session goal remains open for history/security and remaining regression/publication gates.
