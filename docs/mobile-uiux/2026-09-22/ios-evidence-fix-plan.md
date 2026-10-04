# iOS screenshot and failure-receipt correction

**Goal:** Correct the two demonstrated harness failures without changing application behavior or weakening acceptance.
**Base:** `a80ab05`, branch `codex/mobile-sync-exact-json-20260923`.
**Constraints:** Node22.13.0, Maestro2.8.0, JDK17, run-owned simulator/fixtures only. No production, physical-device, signing-provider, dependency or schema changes. Previously authorized local commits only; no push/deploy.

## Evidence

Run7f9705b654edd4d5dec1e675143171a2 on6d3a27c passed setup/build, then rejected the absolute meter screenshot path and could not produce a failed iOS receipt. New targeted tests reproduced both failures before implementation. Installed `maestro test --help` confirms `--test-output-dir` owns a `takeScreenshot/` subdirectory.

## Bounded changes and acceptance

- [x] `01-offline-submit.yaml`: use `takeScreenshot: ios-meter-checkpoint`; keep the iOS-only branch, post-input position and exact meter-value assertion.
- [x] `run-ios-simulator.sh`: pass `--test-output-dir "$native_dir/maestro-debug/$stage"`; remove the obsolete capture-root environment variable. Keep private per-stage output and existing debug logs.
- [x] `run-local.sh`: retain only the fixed `maestro-debug/offline/P0 offline submit/takeScreenshot/ios-meter-checkpoint.png`, with existing non-symlink/size/permission controls; do not publish the entire raw output directory.
- [x] `evidence-receipt.mjs`: distinguish IOS_SIMULATOR failure metadata from Android crash evidence. For iOS require exact keys `schemaVersion,stage,exitCode`, schema1, an existing stage, integer exit1–255, failed run/native status, and no Android crash artifacts. Return null Android crash attestation. Preserve Android validation and orphan/mixed-platform rejection.
- [x] Extend `ios-failure-evidence.test.mjs` with relative-path/retention contracts and real extracted-shell argv capture; extend `evidence-receipt.test.mjs` with failed iOS create/validate and malformed/mixed/PASS negative controls.
- [x] Run focused tests, complete harness tests, mobile contract tests and shell syntax. Review diff; commit the clean candidate.
- [x] Run `JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile phone`. Inspect actual screenshot retention and truthful receipt/cleanup. A later workflow failure is not full iOS acceptance; preserve that evidence and report it separately.

## Source checkpoint

Both targeted regressions failed before the fixes. After implementation,46 focused tests and354 complete harness tests passed on Node22.13.0, including extracted-shell argv checks for two stages and malformed/cross-platform/PASS negative controls. Mobile182 contract tests, typecheck/lint, shell syntax and `git diff --check` passed. The guided-meter source contract was updated only for the exact new relative screenshot filename. Independent static review found no confirmed blocker; native behavior remains unproven until the next run.

## First native check and retention correction

Source4b3bd744faebad02e66ee4df90298f1787b91449, runa6726a6d706ad4e2bc211f3896341726, advanced past screenshot capture and produced an independently validated FAILED iOS receipt. It failed at the later exact101 meter assertion. The checkpoint image was not retained because the first lookup omitted Maestro's display-name directory. Installed Maestro2.8 bytecode (`maestro.cli.report.TestDebugReporter.resolveFlowDir`) and a read-only reflection probe confirmed the `P0 offline submit` directory component, not the YAML filename stem. An extracted-shell retention test failed before adding that exact component; symlink, oversized and unrelated-path cases remain excluded. A fresh immutable run must confirm the corrected image retention.

## Completion

The scoped corrections are complete on `834af18d455d12e9e08da65fece8740e0744e012`, run `9c732b750cf97524baffc4765aaaeb6e`. Screenshot capture/retention and its explicit iOS-only8MiB receipt registration were exercised; failed-iOS receipt validation succeeded. Final source gates:359 harness tests,182 mobile contracts, clean typecheck/lint/shell syntax. Full iOS acceptance remains FAILED at the later reconnect/applied-receipt stage. See [results and preserved attempt history](ios-evidence-fix-results.md).
