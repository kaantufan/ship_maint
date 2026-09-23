# Android recovery visibility fix and iOS preflight rerun

Date: 2026-09-24

## Result

**Android emulator phone canonical acceptance: PASS.** The visibility failure was a native automation viewport assumption, not a demonstrated session/authorization defect. **iOS Maestro/AutoFill preflight: VERIFIED in this rerun**, without changing the iOS guard. The later iOS offline flow and final receipt generation failed independently; full iOS acceptance and general release remain **NO-GO**.

Tested immutable source: `6d3a27cac86504b17adc422c4b8d516a0c792d19`, tree `94a3e4304f1eef09f7c731f28c6965f93ba82f03`, branch `codex/mobile-sync-exact-json-20260923`. Any subsequent report-only commit is not the tested native SHA. No push, production deployment or physical-device action occurred.

## Diagnosis and narrow correction

The prior phone run `7f5f9cc836c195db3399a3533b3faeb1` on source2a895a9 reached the recovery panel and revoked the target, then failed the single final `device-recovery-sign-out` visibility assertion. Its sanitized hierarchy exposed a scroll container and successive device-card-like nodes filling the viewport. The production panel renders sign-out after all device cards. The flow never scrolled to that footer after revocation.

The change is **seven YAML lines** in `mobile/e2e/maestro/08-device-deep-link-push.yaml`: after the unchanged target-absence assertion, scroll DOWN to the exact sign-out testID, bounded by30000ms, with100% visibility and centering. The original final visibility assertion remains mandatory. No sleeps, coordinate taps, optional assertions, fallback login, automatic logout, security-state changes, or production component changes were added.

Two regressions protect the boundary:

- `scripts/mobile-e2e/wave3-runner-contract.test.mjs`: new exact-sequence contract failed before the change, then passed. The existing arm/confirm/removal/sign-out contract permits only the exact additional bounded scroll, not arbitrary intervening commands.
- `mobile/tests/components/device-delivery-recovery.test.tsx`: controlled post-revoke list replacement preserves the current device and enabled sign-out action without invoking logout. This is mocked component coverage, not native geometry proof.

The unchanged production code plus successful corrected native flow supports the viewport diagnosis. The prior ambiguous PID attestation was not treated as a confirmed crash.

## Source validation

Node22.13.0 was used for final green checks.

| Command / working directory | Outcome |
|---|---|
| `node --test --test-name-pattern="device recovery" scripts/mobile-e2e/wave3-runner-contract.test.mjs` /root | Red before fix, green after fix |
| `node --test --test-reporter=dot scripts/mobile-e2e/*.test.mjs` /root | **350 passed** |
| `node node_modules/jest/bin/jest.js --runInBand tests/components/device-delivery-recovery.test.tsx --silent` /mobile | **12 passed** |
| `npm run test:component -- --silent` /mobile | **444 passed** |
| `node --test --test-reporter=dot tests/contracts/*.test.cjs` /mobile | **182 passed** |
| `npm run typecheck` and `npm run lint` /mobile | **exit0** |
| `git diff --check` /root | **exit0** |

The first complete harness run exposed an old contiguous-sequence expectation; it was updated only to accommodate the exact new scroll and the complete suite was rerun successfully. Backend/kernel production sources were unchanged; old full-suite counts are not presented as new executions here.

## Android phone native proof

```sh
scripts/mobile-e2e/run-local.sh --android-emulator --device-profile phone
```

Output: **`mobile E2E PASS`**.

Evidence directory:
`/private/tmp/neryth-mobile-e2e-reports/6d3a27cac86504b17adc422c4b8d516a0c792d19/c820be7c056a707f02327110a6618d37/`

- All10 UI stages passed, including device-delivery and the subsequent accessibility stage.
- Real PostgreSQL persistence probe, native DB/hash/audit/scenario verification and push-race6/6 passed.
- `receipt.json` independently validated with the exact source and `--require-pass`: **exit0**.
- `run-metadata.json`: source/redaction verified, cleanup complete, all13 cleanup status codes zero.

Independent command:

```sh
node scripts/mobile-e2e/evidence-receipt.mjs validate-receipt \
  --receipt /private/tmp/neryth-mobile-e2e-reports/6d3a27cac86504b17adc422c4b8d516a0c792d19/c820be7c056a707f02327110a6618d37/receipt.json \
  --artifact-dir /private/tmp/neryth-mobile-e2e-reports/6d3a27cac86504b17adc422c4b8d516a0c792d19/c820be7c056a707f02327110a6618d37 \
  --expected-commit 6d3a27cac86504b17adc422c4b8d516a0c792d19 --require-pass
```

## Subsequent iOS preflight rerun

```sh
JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home maestro --version
JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home \
  scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile phone
```

Direct version output:2.8.0. Evidence directory:
`/private/tmp/neryth-mobile-e2e-reports/6d3a27cac86504b17adc422c4b8d516a0c792d19/7f9705b654edd4d5dec1e675143171a2/`

- `ios-autofill-setup.json`: **VERIFIED**, actionDISABLED; initial ON became OFF and remained OFF after reopening. Coverage is AutoFillOFF; PasswordManagerON remains unverified.
- `ios-autofill-setup.redacted.log`: `AutoFillOFF setup VERIFIED; PasswordManagerON_UNVERIFIED`.
- The runner advanced through native build/install. `simulator-signing.redacted.log`: simulator **AD_HOC VERIFIED**, embedded application identifier matched. This is not physical-device/store signing.
- The first offline scenario failed because a `takeScreenshot` path resolved outside Maestro's permitted screenshot output folder (`maestro-offline.redacted.log:3`). This is distinct from the earlier Maestro-version preflight failure; no full iOS UI PASS is claimed.
- Final receipt generation then rejected the generic iOS failure-stage artifact with `Android crash attestation is forbidden outside the Android native lane`. **No valid final `receipt.json` was produced**. The existing evidence was not repaired or rewritten retrospectively.
- Metadata reports cleanup complete with all13 codes zero, and `cleanup.json` contains zero fixture counts. Git was clean and no run-owned containers remained. These observations do not substitute for a valid final iOS receipt.

No iOS source or guard was changed. A successful retry does not explain or permanently fix the previous intermittent `maestro-version` rejection.

## Remaining work

The requested Android failure is resolved and native-proven; the requested iOS preflight was rerun and passed in this attempt. Separate follow-up should correct the iOS screenshot destination and failure-receipt platform classification with regression tests before repeating full iOS acceptance. Physical-device, provider delivery, store and production acceptance remain outside this result.
