# Canonical native runs — Android phone/tablet evidence, overall release NO-GO

Run root prefix for retained **redacted** evidence: `/private/tmp/neryth-mobile-e2e-reports/<sourceSha>/<runNonce>/`. Do not inspect private credential manifests. Every historical row in the table below has a retained failed `receipt.json`, `run-metadata.json`, source verification, redaction verification and complete cleanup with all status codes0. A passing UI stage is not DB/receipt or physical-device evidence. The later exact-JSON continuation is recorded separately at the end.

| Source SHA prefix | Run nonce | Profile | Observed outcome |
|---|---|---|---|
| a8a8e8f | 57c7b9bb5a08fad73410af2a976c6d3b | Android emulator phone | Offline+relaunch2/10 passed; reconnect reached applied receipt ID but old copy assertion failed. Fixed exact copy, not weakened identity. |
| 3643859 | 1b6adf682556a39e35549a97f4a88619 | Android emulator phone | Offline/relaunch/reconnect/account/multi-work/multipart-checkpoint6/10 passed. Multipart relaunch first unlock assertion failed; launcher-only hierarchy, PID-unbound diagnostics. Cause unknown. |
| 3643859 | e393cbf4851e48541cfa5b4ed7cf3668 | iOS simulator phone, Desktop | CodeSign rejected ExpoModulesJSI framework resource-fork/Finder metadata; no native scenarios. No metadata clearing attempted. |
| 3643859 | d1dd6c9f0f97e2c1126a516c33ff90a5 | iOS simulator phone, temporary checkout | Build succeeded, AD_HOC simulator app identifier verified. Offline flow failed exact101 meter input assertion. Failure-time screenshot was not retained by the old harness. |
| 3643859 | 466943defc4d7c7fde62bff1588dbff5 | Android emulator tablet | Camera fixture reached; capture action absent from visible hierarchy. Added bounded scroll to exact action, no camera/security bypass. |
| 43ca9ae | 8b8d8ee91b71e09a386aa6e30cdeacd7 | iOS simulator phone | Diagnostic retry blocked by CocoaPods/Hermes: TLS self-signed chain and source fallback missing cmake. No101 diagnostic screenshot produced; TLS verification retained. |
| 43ca9ae | 0d7cace17aede2eb98afe9faf04e41cf | Android emulator tablet | **10/10 UI stages passed** including supervisor, device/deep-link, large-text/RTL settings. Final native DB verification failed `OPERATION_PAYLOAD_HASH`; no overall PASS. |
| 43ca9ae | 5ee89750dd4e7d6be04f85475d1e624c | iOS simulator tablet | `IOS_AUTOFILL_SETUP_REJECTED:ownership`; setup deliberately supports only the probed phone/runtime layout (`ios-autofill-setup.mjs:19–30`). No ownership guard relaxed. |
| 8c21000 | 98bc22eb338af6b0862e03a80bba542e | Android emulator tablet |10/10 UI; hash diagnosis distinguishes actual mismatch from malformed hash/canonicalization failure. Overall failed. |
| 8c21000 | d5d904796f4ca022af49fba82898ac50 | iOS simulator phone | Strict AutoFill `maestro-version` preflight rejected. Direct later normal/sanitized `maestro --version` both returned2.8.0; failure-context cause unproven, no version guard relaxed. |
| 5627b8f | 0349d22703e0d4935643617d2e6c6f73 | Android emulator tablet |10/10 UI; exact hash mismatch isolated to `WORK_ORDER_COMPLETION_SUBMIT`. |
| e85e6ad | f3fd620175fc90de90f1107a85be03ec | Android emulator tablet |10/10 UI; raw stored JSONB text also mismatches the hash (`STORED_PAYLOAD_MISMATCH`). Read-projection-only explanation ruled out; overall NO-GO. |

Full source identifiers: `a8a8e8f9034efe26abd7c3128cb9c54fdafeb36d`, `364385901dfae74edf97e8702abd841cebdafaec`, `43ca9ae3ed3790fc40dc2a764a602f0a5cf8d0b6`, `8c21000c6b79638f28710aae6b93e34b8988e311`, `5627b8ff24d7a95108421c85feb8d487554c5896`, `e85e6ad0b6688a5b55325abef0e3c0eab073451b`.

Commands, run sequentially from clean detached worktrees:
```bash
scripts/mobile-e2e/run-local.sh --android-emulator --device-profile phone
JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile phone
scripts/mobile-e2e/run-local.sh --android-emulator --device-profile tablet
JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile tablet
```

## Expert review and limits
- All12 canonical runs have ended with verified cleanup; no run from this task is active. Unrelated existing containers were not touched.
- The last iOS phone attempt supplied RN's existing test-only local-tarball hooks (`RCT_TESTONLY_RNCORE_TARBALL_PATH`, `RCT_USE_LOCAL_RN_DEP`, `HERMES_ENGINE_TARBALL_PATH`) pointing to the pre-existing pinned debug cache. It stopped before CocoaPods, so this attempt does not prove that workaround. TLS verification was never disabled. Cache SHA256: RNCore0.86.3 `95283572f0d46919c8e208811d7470eca174d47b6152505f205d805867f99e1f`; RNDependencies0.86.3 `fa019419384f6f859655fec80b2d20736bb0441bb911cb1944b91719322ae512`; Hermes250829098.0.17 `01ff9328903b2d8e4184b6efd9003eb33959ba1c1913c13258fefc42e16c20c2`.
- Tablet camera failure reproduced a missing visible action; the exact-scroll follow-up let the entire UI suite finish. This is automation/visibility evidence, not proof of optimal one-handed ergonomics.
- Android captures are black under the existing privacy protection. Protection was not disabled; these images cannot validate layout or animation.
- A separate unsigned iOS Release screenshot shows the real fail-closed recovery screen only. It is not authenticated-work or store-signing proof.
- No successful native workflow video, physical VoiceOver/TalkBack session or release profiler trace was obtained. No such evidence is claimed.
- PostgreSQL accepted/applied UI state did not substitute for the historical exact operation hash failures. The verifier recomputes canonical payload hashes; the later exact-JSON integration below closes this blocker without weakening payload/hash/security checks.

## Exact-JSON integration continuation — 2026-09-23

Five additional canonical attempts are documented in [the exact-JSON validation report](exact-json-integration-validation.md), including early probe/receipt failures and their retained limitations. Final source `45c8871a3ff520c179713f7430ce2e30ee26e675`, run `93bbd12c1dd75dfc8bdd39b51932cb94`, produced a full **Android emulator tablet PASS**: actual migrated-schema probe9types/3negative/4rollback, UI10/10, native DB/hash/audit, PostgreSQL push6/6, source/redaction verification and cleanup. `receipt.json` was independently validated with `--require-pass`. This is not iOS, physical-device, signing, store or production approval.

## Sequential platform acceptance — 2026-09-24

See [integration review and sequential acceptance](sequential-acceptance-2026-09-24.md) for two additional runs on `2a895a93d434706109f1865c75966399e465f0d4` (only documentation differs from the passed tablet source):

- Android phone `7f5f9cc836c195db3399a3533b3faeb1`: eight UI stages passed; `device-delivery` failed the `device-recovery-sign-out` visibility assertion. Crash attribution is ambiguous, not confirmed.
- iOS phone `76717d314cf02ce0755005c1d1402eef`: stopped before application build at `IOS_AUTOFILL_SETUP_REJECTED:maestro-version`, despite direct CLI version2.8.0.

Both actual-schema persistence probes passed and both failed receipts were independently validated; cleanup completed with all13 status codes zero. Neither is platform acceptance. The owner confirmed that no physical test device is ready, so that stage is BLOCKED and was not run. No acceptance guard was weakened.

## Android recovery fix and iOS preflight rerun — 2026-09-24

[Diagnosis and results](device-recovery-fix-results.md) bind source `6d3a27cac86504b17adc422c4b8d516a0c792d19` to:

- Android phone run `c820be7c056a707f02327110a6618d37`: full canonical **PASS**, including device-delivery, all10 UI stages, DB/hash/audit, push6/6, receipt and cleanup. The only behavioral change was a bounded exact-selector scroll to the existing recovery footer; production/session code was unchanged.
- iOS phone run `7f9705b654edd4d5dec1e675143171a2`: Maestro/AutoFill setup **VERIFIED**, followed by a later offline-flow screenshot-path failure and failure-receipt platform-classification rejection. No valid final receipt, full iOS acceptance or permanent resolution of the intermittent version check is claimed. Cleanup metadata is all-zero and retained separately from receipt validity.

## iOS screenshot and failure-receipt correction — 2026-09-25

[Correction results](ios-evidence-fix-results.md) record three additional immutable attempts. Final source `834af18d455d12e9e08da65fece8740e0744e012`, run `9c732b750cf97524baffc4765aaaeb6e`, now retains the meter checkpoint and produces an independently validated **FAILED** iOS receipt without the Android platform-classification error. Offline and relaunch passed; reconnect failed at `receipt-applied-work`. Cleanup completed with all13 codes zero. The captured baseline contains only one APPLIED `WORK_ORDER_START`; root cause of the remaining reconnect failure is unproven. Screenshot protection remains enabled, so the retained image is not layout/meter-value proof. Overall iOS and release acceptance remain NO-GO.

## iOS reconnect correction — 2026-09-25

[Reconnect results](ios-reconnect-fix-results.md) identify the previously unhandled TLS reset that terminated the disposable gateway, add connection-local containment and preserve the rejected-upgrade policy. After two retained meter-input prerequisite failures, source `75d285878f50a4c92e2735167a4f4d4cd2453625`, run `5e47a8d24c557c21e4cea95c2b42e579`, passed offline/relaunch/reconnect with3 COMPLETED baseline batches and7 APPLIED operations, including evidence and completion. The later account flow failed at `sign-in-workspace`; its FAILED receipt independently validated and all13 cleanup codes are zero. Reconnect is verified for this run, not full iOS or release acceptance.

## Remaining acceptance / push hold — 2026-09-25

[Latest checkpoint](ios-final-acceptance-results.md) records five further FAILED runs and source-tested iOS actor/vault-pair preservation. The original missing sign-in field advanced to an integrity failure; the latest preservation candidate22e01f0b has not reached that account stage because setup/embedded launch failed. All retained failure receipts independently validated. No full iOS PASS or push is claimed; incomplete shallow history and inherited secret-scan candidate review are publication blockers.
