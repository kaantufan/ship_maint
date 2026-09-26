# Remaining iOS acceptance and publication checkpoint

Date: 2026-09-25

## Latest continuation checkpoint

### Confirmed canonical iOS phone acceptance

**Native run PASS**, source `d9444fc5f0d71588d2a6048cb4c94b3b42caa45e`, run `894114eddb6f5c0fe6a79e7ea8fe975e`. This is a scoped native acceptance result, not publication or production readiness.

The exact canonical command used pinned Node22.13.0 with `npm_config_offline=true JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile phone`. All10UI scenarios, four public startup transitions, baseline/conflict/approval authoritative database checks, and all six PostgreSQL race cases passed. All13 cleanup status codes were zero, source/redaction verified, and both primary/cleanup phases completed.

Primary independently ran `node scripts/mobile-e2e/evidence-receipt.mjs validate-receipt --receipt <report>/receipt.json --artifact-dir <report> --expected-commit d9444fc5f0d71588d2a6048cb4c94b3b42caa45e --require-pass` against `/private/tmp/neryth-mobile-e2e-reports/d9444fc5f0d71588d2a6048cb4c94b3b42caa45e/894114eddb6f5c0fe6a79e7ea8fe975e`: exit0.

The final blocker was confirmed as multipartConflict's intentional LOGOUT. Verification now requires the exact post-scenario logout proof only for iOS conflict/approval, including chronology, full-identity audit and cleared credential/push state; baseline and Android remain active-device gated. See [lifecycle proof](native-post-logout-verification-plan.md). The current642-byte iOS camera pin is also proven against actual application upload and stored-object bytes. Earlier failed reports remain unchanged.

Limits: large-text acceptance uses a retained-session cold launch, not proof that the earlier live OS-font-change clipping is resolved. Physical-device, provider/store and production release evidence remain outside this run. Later executable changes need applicable regression evidence; the source SHA above is the tested cut.

### Publication remains incomplete

The integration checkout is a linked worktree whose Git object store is shared with the recovery repository. A proposed direct-copy mode refused that non-private target before writing. Recovery now stages only hash-verified original objects in a separate private bare repository, without writing source refs or shallow metadata. The private pool held7009 objects at the latest staging checkpoint but still lacked full ancestry; it has no publication ref yet. Unresolved secret review and current-source Android regressions still block push. No push or deploy occurred.

## Earlier continuation checkpoint (preserved)

**PARTIAL: the complete session goal remains open.** Latest native-tested candidate: `45987eb67c67cc8d0b3c75da99d47a0d6487b0a4`. No remote write or deployment occurred.

### Confirmed progress

- Source `000ab751` completed all10UI scenarios, including English/Turkish/Arabic, light/dark selected-state assertions, device recovery and account flows. The subsequent authoritative verifier rejected the old pinned camera hash; this was not a full native PASS.
- Independent iOS26.5 UIKit/Expo byte reproduction established a current post-strip camera hash, rather than accepting whatever the failing app produced. Two fresh owned simulators with two encodes each produced the same642-byte result. See [camera pin provenance](ios-camera-pin-provenance.md). The pin was updated in `2dbfc799`; native uploaded-object equality against this new pin has **not yet been reached**, so it remains unproven end-to-end.
- Failure-only hierarchy diagnostics now classify known fields individually using finite enums; actual text, input values and unknown IDs are never emitted. Tests distinguish native attribute strings from node booleans, malformed values and duplicate IDs.
- Meter targeting now requires full visibility and enabled state. Its public synthetic paste must be consumed before clipboard clearing, and the final post-dismissal exact101 assertion is still mandatory. Credential clipboard clearing remains immediate. `8894bd50` passed this meter flow; deterministic reliability is not claimed.
- Large-text UI failures exposed clipped frames and unintended native-tab navigation. Coordinate stabilization alone did not establish a fix. The current candidate attempts cold launch at the configured large text size while preserving session/files/Keychain and all recovery guards. It does not prove live font-transition behavior; that possible production defect remains open.

### Exact native attempts in this continuation

All used pinned Node22.13.0 and the canonical command documented below. Reports remain under `/private/tmp/neryth-mobile-e2e-reports/<full-source>/<run>/`.

| Source | Run | Confirmed outcome |
|---|---|---|
| `000ab751` | `8bc8a707e5b76b9af321bd0cae756016` |10/10UI passed; final old camera-pin mismatch.|
| `2dbfc799` | `d54b85c7fa09f1ca534505040df07eaa` |9/10UI passed; Turkish readback missing; screenshot shows unintended Inbox navigation.|
| `dfd50329` | `d943d0dbac67d8624d32ac2a11152f62` |9/10UI passed; English remained unchecked, Turkish checked; large glyphs clipped into compact frames.|
| `34ebd48a` | `6989ad9da216505decdf23b0c2a2d4f4` |Offline exact101 readback failed; safe diagnostics reported OTHER, not the actual value.|
| `8894bd50` | `fe41561a1bcf93487baa5f4ccd09c032` |9/10UI passed; large-text relaunch missed embedded-bundle control and entered Expo Updates.|
| `45987eb6` | `23257245a3bc49488039ac40a1c9d927` |Offline startup failed waiting for Load embedded bundle, before the new accessibility startup was exercised.|

Each FAILED receipt independently revalidated against its full source SHA with `evidence-receipt.mjs validate-receipt` (exit0 without `--require-pass`). Metadata/source/redaction were verified and all13 cleanup status codes were zero for all six runs. The scoped helper `T/opencode/neryth-continuation-evidence.mjs` reproduced these results. None is a full native PASS.

### Source validation and remaining gates

- `npm_config_offline=true npm run quality:mobile`: typecheck/lint,6 unit,1377 kernel and445 component tests succeeded; initially failed one contract still asserting the previous camera hash (181/182). That stale exact expectation was updated to the independently reproduced pin. `node --test --test-reporter=dot mobile/tests/contracts/*.test.cjs` then passed182/182. The entire compound command was not rerun after that final contract-only edit.
- `node --test --test-reporter=dot scripts/mobile-e2e/*.test.mjs`:382 passing dots, exit0 on the latest candidate. Focused meter/diagnostic/native-safety tests:61 passed. Source contracts are not native geometry evidence. Jest emitted existing React Icon `act(...)` warnings; they were not suppressed or declared fixed.
- History hydration reached1408 verified materialized source objects in the latest bounded round, with12 current DATALESS dependencies. Further ancestry can reveal more; the integration repository remains shallow. A refreshed probe at an earlier1108-object checkpoint found none of its31 then-missing OIDs in7 materialized pack indexes. No unrelated pack hydration, recovery-copy mode, shallow-boundary removal or original worktree/ref mutation was performed.
- Inherited secret classification is still incomplete; five candidates remain unclassified and heuristic categories do not constitute clearance. No blanket exclusions were added. Full recovered outbound history still needs scanning/review.
- Latest host check:66% memory free,43GiB disk free; load averages3.10/8.89/16.32. These observations do not prove a cause for startup or interaction failures; no host cleanup/configuration changes were made.

Next: get a tight startup/large-text native failure loop without weakening guards; finish the current camera expectation's actual app→upload→stored-object proof; validate live font-transition behavior separately, rerun Android interaction regressions, complete ancestry/secret review, then perform the authorized test-branch push and remote-SHA readback. The objective has not been reduced to UI-only or source-only success.

## Previous continuation checkpoint (preserved)

**PARTIAL / native acceptance NO-GO / publication BLOCKED.** The sections below this checkpoint retain historical evidence and are not current verdicts for newer commits.

Latest native-tested source: `1d67093df36530d8e30c55a9cda554cf5bc0c542`. Subsequent documentation-only commits are not native-tested source.

Changes in this continuation:

- `749649d8`: disable optional Maestro analytics in the disposable iOS runner and AutoFill helper's allowlisted child environment. No persistent tooling configuration or timeouts changed. The installed 2.8.0 method confirms the supported environment switch. Real bounded CLI ABBA timings were 4566/2227/2178/3395 ms (analytics disabled in the middle two); all returned exact 2.8.0. This small sample does not prove the earlier 180-second timeout's cause.
- `1d67093d`: after iOS settings choices, re-center the exact enabled control before retaining the existing checked-text assertion. Android flow and production application code are unchanged. This remains native-unproven: its run failed before reaching settings.
- Focused tests went red before each change, then passed: AutoFill 25/25, Wave3 contract 20/20. `node --test --test-reporter=dot scripts/mobile-e2e/*.test.mjs` on pinned Node22.13.0 produced 376 passing dots and exit0 on each candidate. Shell syntax and `git diff --check` exited0. These are harness/source checks, not full application or native acceptance.

Canonical command, with pinned Node22.13.0 on PATH:

```sh
npm_config_offline=true JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home \
  scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile phone
```

| Source | Run | Actual result |
|---|---|---|
| `749649d826bfa50f2e2bf760de3a045933d51b28` | `50eed7346ef97de204acce3db4d9dba4` | AutoFill setup and first9 UI flows passed. Accessibility reached settings, proving the earlier Devices-to-More return progressed. Failed English selected-state assertion; screenshot shows content above the settings controls. This does not prove the native checked-text representation. |
| `1d67093df36530d8e30c55a9cda554cf5bc0c542` | `bc2ad814f37bf3d1004c52bf10134eb1` | AutoFill setup passed; first offline flow failed exact101 meter readback. Settings candidate was not exercised. Privacy-black checkpoint image cannot establish the actual field value. |

Both FAILED receipts independently validated with `node scripts/mobile-e2e/evidence-receipt.mjs validate-receipt --receipt <report>/receipt.json --artifact-dir <report> --expected-commit <source>` (exit0, no `--require-pass`); both recorded all13 cleanup status codes zero and `cleanupPhase: complete`. Authoritative final acceptance/push-race gates were not reached. No failure was converted into a PASS.

### Corrected history and publication status

The boundary's real parent was subsequently found in the original checkout's loose object store. Under explicit owner approval, only objects required by raw HEAD-ancestry traversal are being requested from iCloud; original working files/refs are untouched. Object type, decompression bounds, lengths and original SHA1 are checked. This supersedes the older missing-source diagnosis below.

The latest bounded read-only closure probe found **1091 verified materialized source objects**,189 reachable commits so far, and17 currently missing DATALESS objects. Further objects may be revealed after hydration. This is incomplete ancestry, not seventeen guaranteed remaining objects. No recovery-copy mode, shallow-boundary removal, synthetic history or force push was performed; the integration repository is still shallow.

Inherited secret review is also incomplete. The 68 redacted findings are not 68 confirmed secrets; the value-safe classifier now leaves five unclassified candidates, while its other categories remain audit leads rather than publication clearance. No blanket allowlist was introduced. Recovered full outbound history must be scanned/reviewed before push.

Next actions: obtain bounded, value-safe evidence for intermittent exact101 readback; exercise the settings readback candidate without weakening checked-state validation; finish authorized object hydration/closure and secret review. No remote branch write, production deployment, store action or physical-device claim was made.

## Historical checkpoint (preserved)

## Result

**PARTIAL / native acceptance NO-GO / push BLOCKED.** Local changes are committed and source-tested. Full iOS acceptance is not established. No push, main merge, force push, history rewrite, production deployment, store operation or physical-device action was performed.

Latest native-tested candidate: `22e01f0b5c49c314f16e10958b209fe38d206f41`, tree `eedec999c5c531bdcb40d3d38ce20ffacb9c0727`, branch `codex/mobile-sync-exact-json-20260923`. Subsequent documentation-only commits are not the tested source.

## Local changes

- Explicit supported UI logout at iOS actor boundaries after scenarios03,05,06b and07, with an enabled sign-in field required afterwards. The same-actor offline/relaunch chain and08–09 settings chain remain authenticated. Android behavior is unchanged.
- Actor launches04,05,06a,07,08 preserve iOS application data instead of deleting paired vault files while Keychain keys remain. Android retains clearState. No key, integrity, tenant or account-access guard was relaxed.
- The meter check dismisses the iOS keyboard and brings the field fully into view before the unchanged exact101 assertion.
- A failure-only read-only diagnostic verifies run-owned simulator identity and emits only a fixed allowlist of UI-state identifiers. It never retains raw hierarchy text, field values or identifiers. It cannot infer a screen from an empty allowlist result.
- Source regressions cover actor boundaries, vault-pair preservation, same-actor settings continuation, keyboard/readback ordering and safe diagnostic projection/ownership/bounds.

## Native findings and limits

The initial missing-workspace symptom disappeared after supported logout; account sign-in advanced to unlock. A retained screenshot then showed the bounded error `NERYTH_MOBILE_VAULT_UNLOCK_FAILED INTEGRITY_FAILED`. This must not be suppressed. Vault code intentionally rejects a stored key without its database, so deleting app files independently of Keychain is an unsafe harness precondition. The subsequent preservation change is source-tested but not yet native-proven: both latest attempts stopped before the account stage.

All reports remain at `/private/tmp/neryth-mobile-e2e-reports/<source>/<run>/`; none was rewritten.

| Source | Run | Outcome |
|---|---|---|
| `73af7985130995d1d6d22b9fa3a8269ae8181fd1` | `11a63f79bb8c4c7a23242ab7b08c723d` | Baseline/relaunch/reconnect and logout passed; account failed waiting for More after unlock. |
| `51906685b569a736ab497515438a79e937501b35` | `20dc109411f3f7ecb7323aae8f316fd3` | Failed before account at exact101 meter readback. |
| `f32b51c7cf8066e496064f15d905cdd3248859dd` | `17de33a6de435f07f7292fa1478b93c8` | Baseline/relaunch/reconnect passed; account failure screenshot exposed INTEGRITY_FAILED. Safe hierarchy projection was CAPTURED with no matching allowlisted IDs, consistent with the error overlay but not a diagnosis by itself. |
| `22e01f0b5c49c314f16e10958b209fe38d206f41` | `1088006968dc25232bbe5207ff253729` | Stopped in AutoFill setup at `flow-open`; application flow not reached. |
| `22e01f0b5c49c314f16e10958b209fe38d206f41` | `ed838411e26d1c0539dede57ac6c7f5b` | One explicit same-source retry stopped at `Load embedded bundle`; account preservation fix not exercised. |

Command for each attempt:

```sh
JAVA_HOME=/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home \
  scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile phone
```

Each retained FAILED receipt was independently validated against its exact source with `evidence-receipt.mjs validate-receipt` (without `--require-pass`), exit0. Cleanup/source/redaction remained attested by those receipts. The last run has all13 cleanup codes zero. No whole-suite iOS PASS is claimed.

## Source checks

- Node22.13.0 `node --test --test-concurrency=1 --test-reporter=dot scripts/mobile-e2e/*.test.mjs`: **370 passed**.
- Parallel harness execution once hit the existing one-second mocked Maestro-success deadline; the serial rerun used the same assertions. This scheduling sensitivity is not declared fixed.
- Mobile `npm run typecheck`, `npm run lint`: **exit0**.
- Mobile `node --test --test-reporter=dot tests/contracts/*.test.cjs`: **182 passed**.
- Shell syntax/diff checks: **exit0**.
- No production application TypeScript or database schema was changed; historical full-suite counts are not presented as new runs.

## Publication authority and blockers

The owner approved GitHub `KaanTufan/ship_maint`, branch `codex/mobile-sync-exact-json-20260923`, and separately approved an independent test-branch publication. Main/default branch and repository ownership were verified with GitHub CLI; no test-branch write occurred.

Initial absence of a common ancestor was described as independent snapshot history. Deeper inspection corrected that diagnosis: **the local repository is shallow**, and its boundary commit has an unavailable parent. This is not a proven independent root commit.

- Boundary: `92b74f3a9baa13034fe39d329e95ec0bb539e6e6`.
- Missing parent: `4e2888b05b618f53941199ad86e823742717f71d`.
- Read-only fetch of remote main succeeded. Unshallow did not resolve the local boundary; direct fetches of boundary and parent returned `not our ref`.
- The protected source recovery repository is also shallow and lacks that parent. Its history/files were not altered.
- No Git config update, graft, replacement ref or reconstructed publication history was used to conceal this gap.

Secret review, with candidate values redacted or kept solely in local diagnostic memory:

- Full available-history `gitleaks git --redact=100 --log-opts=HEAD` scanned82 commits at the initial checkpoint and reported **68 candidates**, all attributed to the shallow boundary snapshot (63 generic-key,4 JWT,1 curl-header rules).
- These candidates are **not proof of68 genuine secrets**; test fixtures, enum/idempotency values and dependency digests are among the matches. Full benign classification was not established, and no broad allowlist was added.
- `gitleaks git --redact=100 --log-opts='92b74f3a9baa13034fe39d329e95ec0bb539e6e6..HEAD'` at22e01f0b scanned85 subsequent commits/1.40MB and found **no leaks**. This does not clear the excluded boundary snapshot or missing history.

Publishing is therefore held: recover/review complete ancestry (or explicitly design a separate reviewed export without rewriting the protected branch), complete boundary-candidate triage, and obtain the missing native acceptance proof. A clean recent-commit scan is not authority to publish uncertain inherited material.

## Next required actions

1. Supply or identify a complete Git source/bundle containing the missing parent, or separately approve and review a clean export strategy; retain the current branch and evidence.
2. Finish value-safe review of inherited scan candidates; remediate any genuine secret before publication.
3. Resolve the owned iOS setup/embedded-launch prerequisite and rerun the latest actor/vault-preservation candidate. Do not skip authentication, integrity or account-access checks.

The earlier Android/reconnect successes remain bound to their own recorded commits. General release and unavailable physical-device acceptance remain separate.
