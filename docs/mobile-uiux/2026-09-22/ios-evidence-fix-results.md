# iOS screenshot and failure-receipt results

Date: 2026-09-25

## Decision

The requested screenshot-path and failure-receipt platform defects are **fixed and exercised in the canonical simulator lane**. Full iOS acceptance remains **FAILED / release NO-GO**: the final run passed offline submission and durable relaunch, then failed at reconnect's `receipt-applied-work` assertion. No application synchronization fix is claimed.

Final tested source: `834af18d455d12e9e08da65fece8740e0744e012`, tree `977ba49dbc7e89431b6decbbb3c65948778a4dda`, branch `codex/mobile-sync-exact-json-20260923`. Subsequent documentation-only commits are not the native-tested SHA. No production, physical-device, signing-provider or store operations occurred; no push/deploy.

## Changes

- `mobile/e2e/maestro/01-offline-submit.yaml`: relative `takeScreenshot: ios-meter-checkpoint` in the existing iOS-only post-input branch; exact meter readback remains mandatory.
- `scripts/mobile-e2e/run-ios-simulator.sh`: explicit per-stage `--test-output-dir`, inside the private run-owned directory; obsolete absolute capture-root variable removed.
- `scripts/mobile-e2e/run-local.sh`: retain exactly `maestro-debug/offline/P0 offline submit/takeScreenshot/ios-meter-checkpoint.png`. Existing regular-file/non-symlink/8MiB/0600 controls remain; no directory-wide capture.
- `scripts/mobile-e2e/evidence-receipt.mjs`: exact bounded iOS failure metadata is no longer treated as Android crash attestation. iOS accepts only schema1, an allowlisted stage, integer exit1–255, exact keys, failed run/native statuses and no Android crash artifacts. The checkpoint PNG is explicitly registered, iOS-lane-bound and capped at8MiB. Android checks and rejection of failed evidence on PASS remain intact.
- Receipt, iOS failure-evidence and guided-meter source tests cover the corrected contracts.

## Reproduced regressions and validation

Initial targeted tests failed with the actual `Android crash attestation is forbidden outside the Android native lane` error and the absolute screenshot-path contract. After the first native run, an extracted-shell retention test additionally failed because the display-name directory was omitted. Adding the actual captured PNG to the receipt test then reproduced `Receipt artifact name is not registered`; explicit registration and lane/size tests resolved it.

Installed Maestro2.8.0 `test --help` confirmed `--test-output-dir`. `javap` inspection of `maestro.orchestra.debug.ArtifactCollector` confirmed screenshot confinement; `maestro.cli.report.TestDebugReporter.resolveFlowDir` plus a read-only reflection probe confirmed the literal `P0 offline submit` directory. An initial worker suggestion of `01-offline-submit` was corrected before implementation; the configured display name, not the YAML filename stem, is authoritative.

Node22.13.0 validation:

| Command | Outcome |
|---|---|
| `node --test --test-reporter=dot scripts/mobile-e2e/*.test.mjs` | **359 passed** |
| `node --test --test-reporter=spec scripts/mobile-e2e/ios-failure-evidence.test.mjs` | **10 passed** |
| Focused failed-iOS receipt and checkpoint lane/size tests | **2 passed**, including negative controls |
| `node --test --test-reporter=dot tests/contracts/*.test.cjs` from mobile | **182 passed** |
| `npm run typecheck` and `npm run lint` from mobile | **exit0** |
| `bash -n scripts/mobile-e2e/run-ios-simulator.sh scripts/mobile-e2e/run-local.sh` | **exit0** |
| `git diff --check` | **exit0** |

Tests exercise actual extracted shell argv/retention logic with synthetic files, but do not pretend to emulate Maestro's native rendering. Independent static review found no confirmed blocker. Runtime proof is below.

## Canonical attempts, preserved unchanged

Each attempt used:

```sh
JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home \
  scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile phone
```

Evidence prefix: `/private/tmp/neryth-mobile-e2e-reports/<source>/<run>/`.

| Source | Run | Observed outcome |
|---|---|---|
| `4b3bd744faebad02e66ee4df90298f1787b91449` | `a6726a6d706ad4e2bc211f3896341726` | Screenshot command no longer rejected; later exact101 assertion failed. FAILED receipt independently validated. Image retention missed Maestro's display-name directory. |
| `4af55409299501b91ad0044298d816b42eb854ae` | `e237388b1a2a0e10d28797f49c868daa` | PNG retained at the corrected location; offline and relaunch passed, reconnect failed. Receipt rejected unregistered checkpoint filename; no final receipt. |
| `834af18d455d12e9e08da65fece8740e0744e012` | `9c732b750cf97524baffc4765aaaeb6e` | PNG retained and hash-bound in valid FAILED receipt. Offline/relaunch passed; reconnect failed. Independent receipt validation succeeded, cleanup complete. |

No earlier report was rewritten or promoted retrospectively.

## Final evidence and remaining failure

Final directory:
`/private/tmp/neryth-mobile-e2e-reports/834af18d455d12e9e08da65fece8740e0744e012/9c732b750cf97524baffc4765aaaeb6e/`

- `ios-meter-checkpoint.png` exists and is bound by the validated receipt. Visual inspection shows protected/black application content with the keyboard; this cannot prove the meter value or layout. Screen protection was not disabled.
- `maestro-offline.redacted.log:3`: passed offline submit.
- `maestro-relaunch.redacted.log:3`: passed durable relaunch.
- `maestro-reconnect.redacted.log:3`: failed, `No visible element found: id: receipt-applied-work`.
- `maestro-failure-stage.json`: schema1, stage`reconnect`, exitCode1.
- `sync-state.json`: baseline has one COMPLETED batch and one APPLIED `WORK_ORDER_START`; no other operation outcomes were observed in that captured scope. This narrows a follow-up investigation but does not establish why completion/reconnect stalled.
- Final DB convergence/push-race gates were not reached. Metadata's default push failure counter is not an executed PostgreSQL failure.
- `run-metadata.json`: FAILED, source/redaction verified, cleanup complete with all13 codes zero. Git was clean and Docker showed only the two pre-existing unrelated containers.

Independent validator, Node22.13.0:

```sh
node scripts/mobile-e2e/evidence-receipt.mjs validate-receipt \
  --receipt /private/tmp/neryth-mobile-e2e-reports/834af18d455d12e9e08da65fece8740e0744e012/9c732b750cf97524baffc4765aaaeb6e/receipt.json \
  --artifact-dir /private/tmp/neryth-mobile-e2e-reports/834af18d455d12e9e08da65fece8740e0744e012/9c732b750cf97524baffc4765aaaeb6e \
  --expected-commit 834af18d455d12e9e08da65fece8740e0744e012
```

Result: **exit0**, validating truthful failure evidence. `--require-pass` is not claimed for this failed workflow.

## Next action

Investigate iOS reconnect/submission/evidence progress after the preserved offline queue and relaunch. Keep the immutable applied-receipt assertion, current security guards and run-owned cleanup. The previous intermittent meter/version issues are not declared permanently fixed, and Android's earlier PASS remains tied to its recorded source. Physical-device and release acceptance remain separate.
