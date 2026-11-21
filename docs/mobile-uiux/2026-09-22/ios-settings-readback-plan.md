# iOS Settings Readback Implementation Plan

**Goal:** Reacquire settings controls after layout-changing choices without weakening selected-state checks.

**Architecture:** The iOS branch of each existing settings readback re-centers its exact enabled control before the unchanged checked-text assertion. This changes test navigation only; production locale/theme behavior and Android assertions are unchanged.

**Tech stack:** Maestro 2.8.0 YAML, Node 22.13.0 contract tests, owned iOS 26.5 phone Simulator.

## Evidence and limits

Source `749649d826bfa50f2e2bf760de3a045933d51b28`, run `50eed7346ef97de204acce3db4d9dba4`: AutoFill setup and nine UI flows passed; English selected-state assertion failed in the final accessibility flow. The retained failure image shows account/SyncCenter content above the settings choices. The test scrolled before tapping but not after the locale-triggered layout change.

The screenshot supports loss of target visibility at failure; it does not prove the cause of scrolling or the actual checked representation. Re-centering is a bounded experiment, not a claim that a production scrolling defect is fixed. Preserve the existing checked-text assertion so an incorrect native representation or failed setting still fails.

## Changes and acceptance

Files: `mobile/e2e/maestro/09-a11y-rtl-tablet.yaml`, `scripts/mobile-e2e/wave3-runner-contract.test.mjs`.

- [x] Change the readback contract test to require an iOS-only `scrollUntilVisible` before each unchanged `extendedWaitUntil`: exact target ID, `enabled: true`, DOWN, timeout 30000, visibility 100%, center true. Previous flow failed the selected/enabled ordering assertion (19 passed, 1 failed).
- [x] Add that same bounded navigation to the five iOS radio readbacks; no additional taps, retries, optional assertions, session resets, or checked-state changes.
- [x] Run `node --test scripts/mobile-e2e/wave3-runner-contract.test.mjs` (20 passed) and `node --test --test-reporter=dot scripts/mobile-e2e/*.test.mjs` (376 passing dots, exit 0), inspect diff, and commit candidate `1d67093df36530d8e30c55a9cda554cf5bc0c542`.
- [x] Rerun the canonical iOS phone command: run `bc2ad814f37bf3d1004c52bf10134eb1` passed AutoFill setup but failed the first flow's unchanged exact101 meter assertion. Settings change was not exercised. Independent FAILED-receipt validation exited 0; all 13 cleanup codes were zero.
- [ ] Establish native acceptance. Only ten successful UI flows plus authoritative verification and independent `validate-receipt --require-pass` establish acceptance.

History recovery and secret review remain separate publishing gates. No push until all required gates are complete.

## Follow-up: native tab overlap

Run `000ab751/8bc8a707e5b76b9af321bd0cae756016` passed all10UI flows, including the unchanged checked-text assertions. A later run `2dbfc799/d54b85c7fa09f1ca534505040df07eaa` passed English/light readbacks but failed reacquiring the enabled Turkish control. Its screenshot shows the Inbox tab active while English remains selected, not merely a settings control below the viewport. This establishes unintended navigation; the precise touch/layout race remains inferred.

Next bounded experiment: after each existing full-visibility radio scroll, wait for animation completion at most2000ms, require the exact control enabled, and tap its upper interior point (`50%,20%`) rather than its center near native tab chrome. Both platforms keep the same mandatory selected-state readbacks; Android interaction coordinates change and need native regression validation. No retries, optional assertions, session reset, or automatic navigation recovery is added. Source contract tests first failed for the missing targeting/stability requirements. Native proof remains required.

That targeting candidate `dfd50329`, run `d943d0dbac67d8624d32ac2a11152f62`, still failed: the safe projection showed Turkish checked and English unchecked, all controls enabled. Its screenshot shows large glyphs clipped into compact control/header frames after the runner changed the OS content size while the app remained running. Targeting alone is not a confirmed fix.

Next isolation step: define the existing large-font acceptance as a **cold launch at the already selected accessibility text size**, not as live OS-font-transition coverage. At the start of09, iOS stops and relaunches the same app with `clearState: false`, opens its embedded bundle, then passes through the unchanged secure-unlock/device-recovery/authorized-screen guards. No sign-in, fixture credentials, clearing files/Keychain, or lost-session bypass is permitted. The exact once-only iOS startup block is allowed by the contract; the rest of the flow still rejects launch/reset/sign-in commands. This distinguishes cached live-font measurement from cold-layout behavior but cannot clear a potential production live-font-transition defect; that limitation must remain explicit.

Candidate `8894bd50`, run `fe41561a1bcf93487baa5f4ccd09c032`, passed offline meter synchronization and the first9UI stages. The cold-launch startup then missed `Load embedded bundle`: the failure image shows the Expo development client's Updates tab, not any application auth/recovery screen. At large text that startup target now requires its own bounded100%-visible centered scroll and enabled upper-interior tap before unchanged runtime ownership assertions. No Expo account login or alternate bundle/deep link is introduced.
