# Integration review and sequential platform acceptance

## Decision

**PARTIAL / general release NO-GO.** No confirmed integration blocker was found by static review, and the focused source checks passed. Android phone and iOS phone canonical attempts both failed at the boundaries below. Physical-device acceptance is **BLOCKED / NOT RUN**: the owner explicitly reported that no test device is ready.

Both new runs used clean source `2a895a93d434706109f1865c75966399e465f0d4`, tree `34a63715a23976d880f1cc59249abac186c57e28`, on `codex/mobile-sync-exact-json-20260923`. Only documentation differs from the earlier tablet-tested source `45c8871a3ff520c179713f7430ce2e30ee26e675`. No application, harness, dependency, migration or configuration changes were made for this acceptance round. Subsequent report-only commits are not the native-tested SHA.

## Integration review and repeated checks

- Reviewed `72053c5..2a895a9`: persistence parameterization, authenticated scope, same-transaction invocation, immutable initial row/defaults, raw unique-error mapping, and receipt/redaction contracts. Independent read-only review found no confirmed blocker. This is not production acceptance or a guarantee that no defect exists.
- Primary re-read the helper and service diff; replay/authority/signature/lineage ordering remains unchanged around the replaced INSERT loop.
- Node22.13.0 `vitest run src/services/mobileSyncPersistence.test.ts src/services/mobileSyncService.test.ts --silent`: **46 passed**.
- `tsc --noEmit`: **exit 0**.
- `npm run check:raw-sql`: **PASS**, 73 callsites /12 exempted.
- `npm run check:upsert`: **PASS**, nine callsites /zero exempted.
- Previous tablet `receipt.json` independently revalidated with its own expected source and `--require-pass`: **exit 0**. This does not promote the phone runs to PASS.

## 1. Android emulator phone — FAILED

```sh
scripts/mobile-e2e/run-local.sh --android-emulator --device-profile phone
```

Run nonce: `7f5f9cc836c195db3399a3533b3faeb1`.

Evidence directory:
`/private/tmp/neryth-mobile-e2e-reports/2a895a93d434706109f1865c75966399e465f0d4/7f5f9cc836c195db3399a3533b3faeb1/`

- Actual PostgreSQL persistence probe passed: **nine types /three negative controls /four verified rollback transactions** (`backend.redacted.log:253–254`).
- First eight ordered Maestro stages passed: offline, relaunch, reconnect, account, multi-work, multipart-checkpoint, multipart-conflict, approval.
- Ninth stage `device-delivery` failed: **`Assertion is false: id: device-recovery-sign-out is visible`** (`maestro-device-delivery.redacted.log:3`; failure summary has one test /one failure).
- Final accessibility stage did not run. Final native DB convergence and push-race tests were not reached; metadata's default push failure counter is not an executed PostgreSQL test failure.
- Crash attestation is `AMBIGUOUS`, with `PID_LIFECYCLE_UNBOUND`; tombstone unavailable and logcat empty. Do not infer a confirmed application crash or root cause from a missing control.
- Failed `receipt.json` is retained and independently validated without `--require-pass`: **exit 0**. It remains a failed acceptance result.

## 2. iOS simulator phone — FAILED before application build

Prerequisites observed: Xcode26.6 (`17F113`), available iOS26.1/26.5 runtimes, CocoaPods1.16.2, OpenJDK17.0.20, direct Maestro version output2.8.0.

```sh
JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home \
  scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile phone
```

Run nonce: `76717d314cf02ce0755005c1d1402eef`.

Evidence directory:
`/private/tmp/neryth-mobile-e2e-reports/2a895a93d434706109f1865c75966399e465f0d4/76717d314cf02ce0755005c1d1402eef/`

- Actual PostgreSQL persistence probe passed: **nine types /three negative controls /four verified rollback transactions** (`backend.redacted.log:253–254`).
- AutoFill setup stopped with **`IOS_AUTOFILL_SETUP_REJECTED:maestro-version`** (`ios-autofill-setup.redacted.log:1`).
- The failure is in the harness-context preflight despite direct version output2.8.0. The discrepancy's cause remains unproven. No version, ownership, TLS or signing guard was bypassed.
- No CNG/application build, install, native scenario or final DB/push-race acceptance was reached. This attempt says nothing about whether the older CocoaPods/TLS or meter-input blockers are resolved. No iPad run is claimed.
- Failed `receipt.json` is retained and independently validated without `--require-pass`: **exit 0**.

## Cleanup and evidence verification

Both runs have `cleanupPhase=complete`, source/redaction verification true, and **all13 cleanup status codes zero**. `git status --short` was empty after each run; `docker ps` showed only the two pre-existing unrelated containers. No existing device, user data, protected checkout, shared container or private fixture was modified for diagnosis.

For each run directory above, the independently executed validator was:

```sh
node scripts/mobile-e2e/evidence-receipt.mjs validate-receipt \
  --receipt "$RUN_DIRECTORY/receipt.json" --artifact-dir "$RUN_DIRECTORY" \
  --expected-commit 2a895a93d434706109f1865c75966399e465f0d4
```

Node22.13.0 was used. Exit0 validates a truthful **FAILED** receipt, not functional acceptance; `--require-pass` was deliberately not asserted for these failed runs.

## 3. Physical devices — BLOCKED / NOT RUN

The owner selected **“Henüz hazır değil”** when asked for a dedicated device, model/OS, synthetic-build installation permission and approved test environment. No physical-device installation, trust/profile change, wipe, signing, provider delivery or store action was attempted. Simulator/emulator receipts cannot fill this gate.

## Next actions

1. Diagnose Android phone device-recovery visibility using the retained exact-stage evidence, separating lifecycle/navigation state from layout/selector behavior. Preserve the sign-out assertion and security boundary.
2. Diagnose the iOS AutoFill helper's Maestro invocation/environment and bounded version output before rerunning. A direct CLI version response alone is insufficient.
3. When a dedicated physical device and authorized test build/environment are ready, use `docs/runbooks/mobile-device-signing-store-gates.md`; keep existing application/user data intact and obtain explicit authority for device changes.

No production deployment or push occurred. The prior Android tablet PASS remains valid only for its recorded source/platform/profile.
