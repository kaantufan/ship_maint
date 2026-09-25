# iOS CLI Analytics Opt-out Implementation Plan

**Goal:** Remove optional Maestro analytics from disposable iOS invocations without changing acceptance criteria.

**Architecture:** Pin `MAESTRO_CLI_NO_ANALYTICS=1` in the iOS runner and the AutoFill helper's explicit child-environment allowlist. Leave update checks unchanged so this experiment changes one variable. No persistent user configuration is modified.

**Tech stack:** Node 22.13.0, Bash, Maestro 2.8.0, Java 17, owned iPhone 17 Pro / iOS 26.5 Simulator.

## Constraints and evidence

- Preserve exact version matching, ownership checks, all readbacks, and 60/90/180/720-second bounds.
- Preserve credential exclusion and fixed metadata-only diagnostics.
- Installed `Analytics.getAnalyticsDisabledWithEnvVar()` checks whether this environment variable is present.
- Bounded real version ABBA experiment: ordinary 4566 ms, disabled 2227 ms, disabled 2178 ms, ordinary 3395 ms; all returned exact 2.8.0.
- This is not proof that analytics caused the previous 180-second `flow-disable` timeout. Full native acceptance remains required.

## Implementation and validation

Files: `scripts/mobile-e2e/ios-autofill-setup.mjs`, `ios-autofill-setup.test.mjs`, `run-ios-simulator.sh`.

- [x] Add a failing test through `setupIosAutoFill` asserting every Maestro invocation has `options.env.MAESTRO_CLI_NO_ANALYTICS === '1'`, while fixture credentials and update-check overrides remain absent. Check the runner exports the same fixed setting before AutoFill setup.
- [x] Run `node --test scripts/mobile-e2e/ios-autofill-setup.test.mjs`; new test failed with `undefined !== '1'` (24 passed, 1 failed).
- [x] Add `MAESTRO_CLI_NO_ANALYTICS: '1'` to the explicit helper environment and `export MAESTRO_CLI_NO_ANALYTICS=1` to the runner before setup.
- [x] Rerun focused tests (25/25), `bash -n scripts/mobile-e2e/run-ios-simulator.sh` (exit 0), and `node --test --test-reporter=dot scripts/mobile-e2e/*.test.mjs` (376 passing dots, exit 0). `git diff --check` also exited 0.
- [x] Inspect intended diff and commit the candidate under the existing authorization: `749649d826bfa50f2e2bf760de3a045933d51b28`. No push.
- [x] Run `npm_config_offline=true JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile phone` with pinned Node on PATH: run `50eed7346ef97de204acce3db4d9dba4`.
- [x] Independently validate the new FAILED receipt (exit 0 without `--require-pass`) and all 13 zero cleanup codes. AutoFill setup and nine UI flows passed; the final accessibility flow failed at the English checked-state assertion. Full native acceptance remains unestablished.

Full Git-history closure and outbound secret review remain separate unresolved publishing gates.
