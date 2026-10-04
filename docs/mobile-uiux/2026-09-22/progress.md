# Native UI/UX progress — resumable checkpoint (2026-09-22)

## Authority / resume
- Original plan: `/Users/kaantufan/Desktop/Projects/Neryth/00-source/neryth-main/22-09UI/UXPlan.md` (T00–T12, M01–M14, Q01–Q50). Plan defines work; checkboxes are not evidence of completion.
- Implementation and documentation checkout: `/Users/kaantufan/Desktop/Projects/Neryth/00-source/mobile-uiux-20260922`, branch `codex/mobile-uiux-20260922`. Protected recovery source remains at `ef0b2b5a4fbbf19f3a3ded49337e2e0b1b49de29`; never implement in that recovery checkout or main's obsolete mobile directory.
- Presentation commit: `a8a8e8f9034efe26abd7c3128cb9c54fdafeb36d`. Native copy/capture fixes: `3643859`, `43ca9ae`; backend test-clock-only fix: `b124f40`. Latest code/native-tested source: `e85e6ad0b6688a5b55325abef0e3c0eab073451b`, following test-only hash diagnostic commits `8c21000` and `5627b8f`. Mobile application sources remain byte-identical to a8a8e8f.
- Retained Desktop gates worktree: `/Users/kaantufan/Desktop/Projects/Neryth/00-source/mobile-uiux-20260922-native-gates` at `3643859`. Preferred clean, iCloud-free gates worktree: `/var/folders/d9/0g3636pj6wg3ttjg31qwvxbm0000gn/T/opencode/neryth-uiux-native-gates-3643859`, detached at `e85e6ad`. Its directory suffix is historical, not its current SHA.
- Source implementation was presentation-only (38 files); no backend/runtime/schema/query changes. Never infer a source SHA for pre-commit binaries: mark dirty/unbound.
- User expressly authorized ONLY canonical harness-owned isolated local PostgreSQL migrations/synthetic fixtures and authenticated cleanup of its own rows/containers/sims/generated directories. Production/existing sims/user data/store remain forbidden. No unrelated cleanup or external actions.
- Preserve logs/failures, screenshots, YAML/XML, original simulators and user data. All12 canonical runs listed in native-runs.md have ended; no canonical run from this task is active. Earlier worker instructions to wait for a running run are superseded.

## Current checkpoint
- `quality-43ca9ae.log`: Node22 full `npm run quality:mobile` passed typecheck/lint, 6 unit, 1,375 kernel, 443 component, 182 contract tests. Only documentation was untracked at this source check. Native harness source suite: 347/347 passed, `harness-source-final.log`. These are source checks, not native acceptance.
- Eight focused locale/native-copy contracts passed at `3643859`. Frontend: 2,785 passed/1 skipped; lint/build, web i18n parity/leak and tenant-scope checks passed; Astra reproduced frontend lint/scope checks.
- Backend historical full run failed an expired fixed-date fixture and a worker timeout. The fixture now freezes/restores only the test Date at its intended August12 baseline; API behavior is unchanged. New Node22 full run: 341 files passed/23 skipped, 6,117 tests passed/139 skipped, exit0; no worker error. Project lint/typecheck/build passed. Old failed logs remain failed. Live integrations excluded from this unit-suite result.
- iOS Debug and unsigned Release builds succeeded. Initial Debug timeout; three sign-in smoke failures. Real Release screenshot shows fail-closed logout recovery only; no credentials/API origin supplied, root cause unknown. No device signing/native task PASS.
- Android phone canonical run at `a8a8e8f` FAILED overall: offline and relaunch 2/10 passed; reconnect found `receipt-applied-work`, but old exact copy assertion `Applied/Uygulandı` failed. All cleanup statuses 0; sourceVerified and redactionValidated true. Redacted receipt: `/private/tmp/neryth-mobile-e2e-reports/a8a8e8f9034efe26abd7c3128cb9c54fdafeb36d/57c7b9bb5a08fad73410af2a976c6d3b`. Black screenshot under protected capture is not visual evidence.
- Android phone retry at `3643859`: 6/10 UI stages passed, multipart relaunch failed before the unlock gate; retained hierarchy was the launcher, so root cause remains unknown. Android tablet at `43ca9ae`: all10 UI stages passed, then exact PostgreSQL operation payload hash verification failed. Overall native result stays NO-GO.
- iOS canonical phone: Desktop CodeSign resource-fork failure was avoided by the clean temporary checkout. At `3643859`, build/ad-hoc simulator signing succeeded and the actual work flow reached meter input, but the exact101 assertion failed. The diagnostic retry at `43ca9ae` stopped earlier in CocoaPods/Hermes with TLS certificate validation/source-toolchain errors, so no meter checkpoint image was produced. iOS tablet setup rejects tablet ownership because its AutoFill interaction is explicitly phone-only; guard not relaxed.
- Every canonical run recorded `cleanupPhase: complete`, all cleanup status codes0, sourceVerified/redactionValidated true. Fixture/backend receipt correctness did not pass and is not inferred from cleanup.
- New simulator owned by this task: `Neryth UIUX 20260922 Phone`, UDID `33277302-E128-4EF5-ADA0-84CA9067CD45`; original sims untouched.
- Review decisions: theme toggle intentionally settings-only (`MorePanel`104 / `AccountSettingsCard` theme controls 53–56 unchanged); global toggle retained unauthenticated. Existing card-list/runner is same-screen radius+opacity, NOT measured geometry morph; no overlay, exit retention, or domain callbacks. Preview camera/queue disabled; native sources are deliverable. i18n has all 11 precise receipt labels and operational-safety warning. Unknown states fail closed; busy merge/provider event races/no-replay tests.
- T02 includes browser A/B/C presentation studies, not native research or participant research.

## Latest diagnostic continuation
- **2026-09-23:** isolated roundtrip task completed at probe commit `b9c65f32eb20ea99383b69244d74aceefdc077a4`. Four separate synthetic-only PostgreSQL containers were created and cleaned; no migration or production data accessed. Final two repetitions:10 cases/3 reproducible mismatches, all controls and cleanup verified. The first observed change is native engine JSON-object input → emitted SQL parameter, not PostgreSQL normalization/readback/hook. See jsonb-roundtrip-report.md; production persistence remains unfixed.
- Native mismatch is now proven to concern `WORK_ORDER_COMPLETION_SUBMIT` and the actual stored JSONB text, not merely the ORM read projection. See payload-hash-investigation.md. The precise write/serialization cause remains unproven; hash/signature/receipt invariants were not changed.
- Targeted fixture diagnostics24/24; full backend at e85e6ad6,119 passed/139 skipped. Astra independently reran frontend under Node22:2,785 passed/1 skipped. Final independent document-review delegation failed on a TLS certificate error and is not claimed as a passed review.
- Local RN cache hooks were attempted for iOS without changing versions or TLS policy; strict Maestro-version setup failed before CocoaPods. Direct version probes still returned2.8.0. Keep the environment failure separate from application behavior.

## T00–T12 status (authoritative plan IDs)
| Task | State | Evidence / remaining gate |
|---|---|---|
| T00 | PARTIAL | Isolated source and baseline; current implementation checkpoint above; native baseline not complete. |
| T01 | PARTIAL | Desk-based task model only; no participant contact/field observation. |
| T02 | PARTIAL | A/B/C browser studies; no native/user comparative study. |
| T03 | PARTIAL | Android guard retained; not a measured geometric morph or native 100-transition proof. |
| T04 | PARTIAL | Motion primitives/provider and source regressions; physical cancellation/fluency open. |
| T05 | PARTIAL | Presentation updates; comprehensive role/navigation redesign not established. |
| T06 | PARTIAL | Card/runner selection; no 500-row profile or verified scroll retention. |
| T07 | PARTIAL | Runner/status presentation; real native/device interaction gate remains. |
| T08 | PARTIAL | Receipt presentation and locale contracts; canonical DB/native completion open. |
| T09 | PARTIAL | Surface controls; end-to-end QR/request/supervisor native/API verification open. |
| T10 | PARTIAL | Source gates pass with documented skips; Android tablet UI10/10 but DB hash fails; iOS native flow/setup gates unresolved. |
| T11 | BLOCKED | No participants, field study, or pilot; no contact authorized. |
| T12 | NO-GO | Signing/store/release and required native, physical, pilot evidence absent. |

## Resume protocol
1. Inspect current Git states before resuming. Do not reset main/recovery or delete any of the retained worktrees, simulator, logs or data. No canonical run is currently active.
2. The synthetic JSONB roundtrip is now complete; do not repeat the full UI suite to rediscover it. Evaluate a supported engine or exact-JSON initial-persistence correction in a separate candidate, preserving tenant/facility/transaction/immutability and hash/signature contracts. Re-run the strict probe and native DB gate after the fix. No hash-shape, post-write rehash, implicit string conversion or rounding workaround.
3. Restore a valid pinned iOS dependency toolchain without disabling TLS verification. Run the exact meter checkpoint diagnostic on a clean source cut; distinguish entry/keyboard/accessibility from persistence before modifying runtime.
4. Provide native evidence before extending the phone-only AutoFill setup to iPad. No blanket ownership exception, no disabled assertions. Re-run Android phone after resolving the unbound relaunch failure. Required physical/a11y/performance/pilot gates remain separate.
5. Resume unfinished presentation tasks in the ledger (full geometric card morph, panels, focused navigation, field surfaces, measured lists) independently when safe. Do not claim T00–T12 complete from this checkpoint. Rollback is presentation-only on the existing runtime, never a data wipe/downgrade shortcut.
