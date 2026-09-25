# iOS Settings Readback Implementation Plan

**Goal:** Reacquire settings controls after layout-changing choices without weakening selected-state checks.

**Architecture:** The iOS branch of each existing settings readback re-centers its exact enabled control before the unchanged checked-text assertion. This changes test navigation only; production locale/theme behavior and Android assertions are unchanged.

**Tech stack:** Maestro 2.8.0 YAML, Node 22.13.0 contract tests, owned iOS 26.5 phone Simulator.

## Evidence and limits

Source `749649d826bfa50f2e2bf760de3a045933d51b28`, run `50eed7346ef97de204acce3db4d9dba4`: AutoFill setup and nine UI flows passed; English selected-state assertion failed in the final accessibility flow. The retained failure image shows account/SyncCenter content above the settings choices. The test scrolled before tapping but not after the locale-triggered layout change.

The screenshot supports loss of target visibility at failure; it does not prove the cause of scrolling or the actual checked representation. Re-centering is a bounded experiment, not a claim that a production scrolling defect is fixed. Preserve the existing checked-text assertion so an incorrect native representation or failed setting still fails.

## Changes and acceptance

Files: `mobile/e2e/maestro/09-a11y-rtl-tablet.yaml`, `scripts/mobile-e2e/wave3-runner-contract.test.mjs`.

- [ ] Change the readback contract test to require an iOS-only `scrollUntilVisible` before each unchanged `extendedWaitUntil`: exact target ID, `enabled: true`, DOWN, timeout 30000, visibility 100%, center true. Confirm the test fails against the previous flow.
- [ ] Add that same bounded navigation to the five iOS radio readbacks; no additional taps, retries, optional assertions, session resets, or checked-state changes.
- [ ] Run `node --test scripts/mobile-e2e/wave3-runner-contract.test.mjs` and `node --test --test-reporter=dot scripts/mobile-e2e/*.test.mjs`, inspect diff, and commit the isolated candidate.
- [ ] Rerun the canonical iOS phone command. Only ten successful UI flows plus authoritative verification and independent `validate-receipt --require-pass` establish acceptance.

History recovery and secret review remain separate publishing gates. No push until all required gates are complete.
