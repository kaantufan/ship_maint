# Ephemeral privacy-status exit

**Goal:** Let the privacy-only screen leave its scoped, in-memory status capability without inventing a normal device-session logout. Preserve every normal/durable logout guard.
**Base:** e162f58a, isolated mobile integration branch. No production deployment or existing-data mutation.

## Evidence and design

Native account/privacy checks complete, but privacy-exit stays in local logout recovery. A production-shaped auth gateway regression independently reproduced ordinary logout ending SERVER_REVOKE_UNCONFIRMED after PRIVACY_ONLY, because no normal session access token exists. That test is not proof of the exact native local-error path.

Add a dedicated `exitPrivacyStatus()` used only by the privacy screen. A proven EPHEMERAL projection with frozen authority, no normal session/API/vault/bootstrap/signer/write engine, no pending normal/durable cleanup, and an allowlisted request state may synchronously cancel its volatile privacy capability and publish signed-out/frozen state. No normal credential owner, secure-store value, native logout intent, vault file or durable deletion receipt is read or mutated on this path. This matches the existing ephemeral-expiry boundary. Non-proven privacy states retain ordinary logout; stale callbacks outside privacy mode are no-ops/coalesce an already active logout rather than closing a replacement account.

## Checks

- [ ] Reproduce existing privacy-exit failure with a real public auth gateway and controlled responses.
- [ ] Verify normal SESSION logout still dispatches its required revoke, ephemeral exit makes no further revoke/storage mutation, and a foreign credential publication remains owned and intact.
- [ ] Verify normal/durable pending states fall back to ordinary logout, and listener reentry/stale callbacks cannot close a replacement actor.
- [ ] Wire privacy UI only; keep account-action and normal sign-out unchanged.
- [ ] Run mobile typecheck/lint and complete unit/kernel/component/contract tests, plus harness tests and independent review.
- [ ] Commit a clean candidate and rerun owned canonical iOS acceptance; preserve failures and do not infer native PASS from unit results.

## Source validation checkpoint

The original production-shaped gateway regression failed with ordinary privacy logout ending SERVER_REVOKE_UNCONFIRMED. The dedicated exit now passes, including a foreign refresh publication that stays intact/owned, stale callback protection, pending-cleanup fallback matrix and synchronous listener reentry. Normal logout implementation is unchanged. Full Node22.13.0 validation:1377 kernel tests,444 component tests,182 contract tests, clean typecheck/lint, and372 harness tests passed. Independent read-only review found no confirmed blocker; native acceptance is still required.

The harness's mocked Maestro success/failure cases also received startup headroom (5s rather than1s) after repeated artificial timeouts under load. The dedicated timeout witness stays1s and asserts124; the asserted production Maestro deadline remains900s. No production deadline was widened.

## Native checkpoint

Source4a823c75b6e86da92903e705cef50c10f0a9b935, rundb5016354e9c60aa95b20969ba3ecb40: offline/relaunch/reconnect and the entire read-only/privacy account scenario (including enabled sign-in after privacy exit) passed. The next multi-work stage failed because an authorized prior facility selection was restored instead of displaying the first-run picker. Full iOS acceptance is not claimed. The next flow correction uses the existing atomic More-panel facility switch for the restored iOS case, retains the original picker path, and preserves all common target-work and foreign-scope assertions.
