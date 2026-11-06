# Native development E2E evidence

## Authority boundary

This document defines the disposable native development evidence produced by `scripts/mobile-e2e/run-local.sh`. The harness runs an exact committed source tree against run-owned PostgreSQL, Redis, fixture, generated native project and simulator/emulator resources.

The strongest allowed outcome is `DEVELOPMENT_BUILD_PASS` for the exact platform and device profile named by a validated receipt. It is development evidence only:

```json
{"claims":{"physicalDevice":false,"storeRelease":false,"biometric":false,"airplaneMode":false}}
```

The platform-native summary separately retains `physicalDeviceClaimed: false`, `storeReleaseClaimed: false`, `biometricAuthenticationClaimed: false` and `airplaneModeClaimed: false`. No simulator or emulator receipt may be relabelled as production or store evidence. Expo Go, screenshots, bundle exports and thumbnails are not native E2E receipts.

## Preconditions and invocation

- Use Node 22.13.x, a clean worktree and one immutable 40-character Git SHA.
- Never point the harness at production or a shared database.
- Keep Docker, Xcode/Simulator, Android SDK/Emulator and Maestro versions within the runner's validated bounds.
- Run only one native platform and one explicit phone/tablet profile per receipt.

The canonical commands are:

```bash
scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile phone
scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile tablet
scripts/mobile-e2e/run-local.sh --android-emulator --device-profile phone
scripts/mobile-e2e/run-local.sh --android-emulator --device-profile tablet
```

Omitting `--device-profile` with a native platform remains backward-compatible with `phone`, but evidence runs should always state the profile explicitly. Supplying a profile without one native platform is rejected.

## Exact 01–09 scenario contract

Both native runners execute the same ordered set. Scenario 06 has two serial checkpoints because the first run must persist multipart state before the second relaunches and resolves the injected conflict.

| Order | Stage | Maestro file | Expected flow | Required evidence |
|---:|---|---|---|---|
| 01 | `offline` | `01-offline-submit.yaml` | P0 offline submit | Login, vault unlock, work execution, protected photo, offline queue and no false server acknowledgement |
| 02 | `relaunch` | `02-relaunch-recovery.yaml` | P0 durable relaunch recovery | Relaunch without clearing state and recover the pending evidence receipt |
| 03 | `reconnect` | `03-reconnect-applied.yaml` | P0 reconnect to immutable applied receipt | Reconnect and converge to the exact applied receipt |
| 04 | `account` | `04-account-read-only-privacy.yaml` | P1 account read-only privacy recovery | Read-only account boundary and privacy status/recovery without unauthorized mutations |
| 05 | `multi-work` | `05-multi-work-facility.yaml` | P1 multi work and facility isolation | Multiple work items, explicit facility selection and no cross-facility substitution |
| 06a | `multipart-checkpoint` | `06a-multipart-checkpoint.yaml` | P1 multipart checkpoint before relaunch | Bounded PDF fixture, multipart part-two fault and durable pending-evidence checkpoint |
| 06b | `multipart-conflict` | `06b-relaunch-conflict.yaml` | P1 multipart relaunch and conflict recovery | Relaunch, version-conflict injection, truthful Sync Center conflict/correction handling |
| 07 | `approval` | `07-supervisor-approval.yaml` | P1 supervisor operational approval | Manager sign-in, exact approval command and bounded durable review receipt |
| 08 | `device-delivery` | `08-device-deep-link-push.yaml` | P1 device deep link and push recovery | Development-only push/deep-link input, current-principal device revoke and locked recovery |
| 09 | `accessibility` | `09-a11y-rtl-tablet.yaml` | P1 accessibility RTL and responsive layout | Arabic locale, logical tab order, dark theme and exact phone/tablet profile checkpoints |

After 06a succeeds, the parent runner invokes the fixture's guarded version-conflict injection and verifies its exact run-owned target before 06b starts. That host action is receipt-bound but is not a substitute or an additional Maestro scenario.

Passing only 01–03 is not the MV2-23 scenario set. Each stage must have a clean Maestro JUnit testcase bound to the expected flow, plus the matching fixture-side scenario verification.

## Fixture schema v2 and development-only controls

Fixture schema v2 owns a disposable scenario graph: run-owned companies, facilities, principals, sessions, work orders, evidence expectations and exact recovery/review receipt sets. Creation requires the development sentinel conjunction and a private pre-created manifest. The fixture exposes bounded lifecycle modes for creation, scope-state capture, conflict injection, native verification, cleanup, zero-row verification and hostile foreign-cleanup rejection.

Development-only controls cover transport loss/reconnect, the sanitized camera fixture, the generated multipart PDF, the part-two upload fault and the Android direct-push seam. They are enabled only by the exact disposable development conjunction. Production Metro resolution uses the inert stub, and the production export boundary rejects every fixture/control marker.

The camera and PDF fixtures remain app-cache/runtime generated. Raw customer evidence, credentials, provider payloads and signing material are forbidden.

## Receipt, cleanup and source ownership

A development receipt is authoritative only when all of the following are bound to the same run nonce and source SHA:

1. **Source ownership:** clean committed `HEAD`, Git tree, reviewed source inventory and pinned PostgreSQL/Redis image identities remain unchanged through cleanup. Source verification is repeated after cleanup against the original commit/tree identity.
2. **Scenario verification:** every ordered stage has a clean JUnit summary and fixture-side exact operation, batch and receipt-set verification.
3. **Isolation:** the pre/post foreign-scope digest is unchanged and the hostile PostgreSQL race probe passes when included by the runner.
4. **Fixture cleanup:** run-owned fixture rows are removed, `verify-zero` passes and foreign rows survive the negative cleanup probe.
5. **Native cleanup:** only the run-owned simulator/emulator and marked ignored generated native tree are removed; process/container inventory is empty.
6. **Evidence hygiene:** bounded logs are redacted, required artifacts are hashed, the private run root is removed only after cleanup attestation and receipt validation succeeds.

Any primary-stage, cleanup, source, redaction or receipt validation failure keeps the outcome failed. A missing receipt is not a pass. Evidence copied from a different source SHA, platform or device profile is invalid.

Receipt schema v2 records `deviceProfile`, the exact ten-entry `stages` array, `scenarioVerification`, `fixtureCleanup` and `claims`. `scenarioVerification` binds the fixture schema version, raw verification digest, and exact baseline, multipart-conflict and approval results. `fixtureCleanup` separately records fixture cleanup and `verify-zero`; neither can be inferred from a successful UI flow. Its `physicalDevice`, `storeRelease`, `biometric` and `airplaneMode` claims remain false for this harness.

### Batch digest evidence boundary

The database verifier attests the server's stored immutable full-wire batch digest by requiring a valid non-zero digest shape and exact device, scope, operation membership and operation order. The database does not persist the offline lease token or `deviceSignature`, so it cannot independently recompute that full-wire digest from database rows. The native runner therefore must not claim an independent exact wire-digest recomputation; it proves the bounded server receipt/database invariants above.

## Evidence status for this repository revision

Source/contract convergence alone is not `DEVELOPMENT_BUILD_PASS`. The fixture
binding remediation is committed at
`8fedb36ce98864e6c88ea4d1c53e1a73a447b012`; its focused 42/42 tests,
TypeScript, fixture lint, backend build and diff checks passed without a live
PostgreSQL run. The final runner/receipt v2 implementation is committed at
`bd429d966df7c6aab631fb8fc45f43123d1ff970`; its final full Node suite passed
159/159, the profile/wave-3 subset passed 15/15, receipt tests passed 24/24,
redaction tests passed 13/13, the backend contract passed 4/4 and the ten YAML
flows passed validation. Certificate, lifecycle, syntax, diff and byte-equal
SQLCipher CNG template checks also passed.

Those results validate source contracts, not a complete native execution. A
later Android phone run at exact source SHA
`11f4760713123a311a676c954606f1faa3b6ca20` built the Debug APK and the
unsigned release APK/AAB, passed the package-derived release scan, booted the
run-owned emulator and started `01-offline-submit.yaml`. The operator then
requested an immediate stop before the first Maestro stage completed. The
runner exited with status 130; its emulator, Maestro, containers and generated
native tree were removed, and the source worktree remained clean. This
interrupted run produced no valid receipt and establishes no
`DEVELOPMENT_BUILD_PASS` claim.

The Android run also exposed and closed two pre-emulator harness defects before
the interruption: Android API 36 does not expose `O_DIRECTORY`, so the durable
session fence now uses `O_NOFOLLOW` plus descriptor `fstat`/`S_ISDIR`; and the
release evidence aggregate limits are now derived from the independently
enforced APK/AAB compressed and uncompressed limits. The exact retained
release package pair passed the corrected scanner, and the full runner source
suite passed 168/168. These are source and artifact-bound checks, not a
substitute for a completed native scenario receipt.

An iOS phone attempt at the earlier exact source snapshot was blocked before
native scenarios because Xcode 26.6 exposed the iOS 26.5 simulator SDK while
the installed simulator runtime was iOS 26.1. No platform component was
downloaded or installed, and no iOS native claim was made. That historical
record remains phone `BLOCKED_ENVIRONMENT` by SDK/runtime mismatch with tablet
`NOT_RUN` and no receipt.

After the iOS 26.5 runtime was installed, two iOS phone runs on 2026-10-28 at
exact source SHA `2018e58c93a7919e5147c40bc1abaa1bc5643ca4` failed and produced
no `DEVELOPMENT_BUILD_PASS` receipt:

- Run `9264ae845056b33a930071db8472ad19` passed the startup probes, 01 and 02,
  and failed 03 at its iOS actor-boundary sign-out. The server held the exact
  applied baseline (3 completed batches, 7 applied operations), but the
  settings journal recorded only `MOUNT` (no `LOGOUT_PRESS_IN`) and the failure
  screenshot shows the account-deletion form armed. The sign-out tap landed on
  the adjacent deletion arm control: while the realtime channel kept failing,
  every reconnect attempt briefly reported an error-free `connecting` status,
  so the delivery card's needs-action label disappeared and reappeared and
  reflowed every control below it between Maestro locating sign-out and
  tapping it. The realtime client now keeps an unrecovered failure through
  reconnect attempts until the channel is ready again
  (`85719a3b2365d480b8d036ca4b665ac195822476`).
- Run `575d595d3fd6b92ed0f44bfab2cb9017` stopped before the application at
  `IOS_AUTOFILL_SETUP_REJECTED:flow-open` after a 3,634,876 ms command record.
  The host entered clamshell sleep during that stage (pmset: 14:40 to 15:42
  local). AutoFill setup commands now carry a hard per-command bound that
  closes inherited pipes, read-only probes and idempotent Settings navigation
  retry once after a recorded command failure, and all attempts share a
  660-second budget (`aca2c60d96daa36e4bc96f5da91c8e8a837dc641`).

At exact source SHA `86f0685f3359fae76d65a133c9ca8a358d708b7b` both iOS
Simulator profiles produced validated receipts with all ten ordered stages
passing, fixture cleanup and `verify-zero` passing, the hostile PostgreSQL race
probe passing 6/6, and every claim (`physicalDevice`, `storeRelease`,
`biometric`, `airplaneMode`) false. The phone run's AutoFill `flow-open` failed
once (status 1) and passed on its bounded retry. Both receipts were revalidated
with `--require-pass` against the retained redacted evidence.

The Expo SDK 57.0.31 patch set (expo 57.0.31 with the matching module
patches) was re-proven on 2026-10-29. Three iOS runs at that source preceded
the passes:

- Run `4f2a9d6a12de0405874fde1e121fcc08` at
  `7ca0822836d2e457d82e3a6ad35c5927d569e30e` (phone) passed all ten UI flows.
  The final verifier then rejected the attachment at the pinned sanitized
  camera hash. The cause is upstream: expo-image-manipulator 57.0.21 no longer
  redraws an already-up image through `CGContext`. An independent simulator
  oracle reproduced the old pin through the 57.0.20 path and gave the new
  641-byte pin through the 57.0.21 path. The repin is recorded in
  [the camera pin provenance](../../mobile-uiux/2026-09-22/ios-camera-pin-provenance.md)
  (`0dafe756893fe20483e46f8fc1356dbf497cef67`). No verifier check changed.
- Tablet run `59bcece6c046bd63d254f42716f68398` at `0dafe756` passed 01–03
  and failed 04 `account`: `production-sign-in` was not visible after the
  sign-out tap. The settings journal recorded only `MOUNT`, so the tap
  reached no control (no `LOGOUT_PRESS_IN`, and the deletion form was not
  armed). The same step had passed in that run's stage 03. An unchanged
  rerun passed. This is retained as an intermittent tap with no receipt; it
  is not counted as a pass.

At exact source SHA `0dafe756893fe20483e46f8fc1356dbf497cef67` both iOS
Simulator profiles produced validated receipts. All ten ordered stages passed,
the unchanged attachment verifier accepted the new camera pin, fixture cleanup
and `verify-zero` passed, the hostile PostgreSQL race probe passed 6/6, and
every claim was false. Both receipts were revalidated with `--require-pass`
against the retained redacted evidence.

The Android Emulator could not be attempted on this host: the Android SDK has
build-tools, platform-tools and platforms but no emulator binary or system
image, and no SDK component was downloaded or installed.

| Evidence | Current status |
|---|---|
| Fixture binding contract | `8fedb36ce98864e6c88ea4d1c53e1a73a447b012`; focused source gates passed; live PostgreSQL `NOT_RUN` |
| Runner/receipt v2 contract | Hardened through `11f4760713123a311a676c954606f1faa3b6ca20`; full source suite 168/168 and retained Android release package scan passed |
| iOS Simulator phone (earlier) | `2018e58c93a7919e5147c40bc1abaa1bc5643ca4`: run `9264ae845056b33a930071db8472ad19` `FAILED` at 03 `reconnect` (displaced sign-out tap); run `575d595d3fd6b92ed0f44bfab2cb9017` `FAILED` at AutoFill `flow-open` during host sleep; no receipt |
| iOS Simulator phone | `DEVELOPMENT_BUILD_PASS` at `86f0685f3359fae76d65a133c9ca8a358d708b7b`, run `cc3bb6ff51931cc6c5508a51a84fac06`, receipt SHA-256 `8ddfee2bb233c1b0ee6b6349c9654751c7bab651662903d530c43922eb942dc2`; stages 01–09 (10/10) `PASS` |
| iOS Simulator tablet | `DEVELOPMENT_BUILD_PASS` at `86f0685f3359fae76d65a133c9ca8a358d708b7b`, run `f0471b2dc3c36793c8a09dbf0c3ded27`, receipt SHA-256 `21ce0d18352a3ef9bc5f033f8962814e6ca650b9f3624a0ab8bb08ea852fca58`; stages 01–09 (10/10) `PASS` |
| iOS Simulator (Expo 57.0.31, failed attempts) | `7ca0822836d2e457d82e3a6ad35c5927d569e30e` phone run `4f2a9d6a12de0405874fde1e121fcc08` `FAILED` at the pinned sanitized camera hash after 10/10 UI flows (upstream image-manipulator 57.0.21 encoding change; repinned from an independent oracle); `0dafe756893fe20483e46f8fc1356dbf497cef67` tablet run `59bcece6c046bd63d254f42716f68398` `FAILED` at 04 `account` (sign-out tap reached no control); no receipt |
| iOS Simulator phone (Expo 57.0.31) | `DEVELOPMENT_BUILD_PASS` at `0dafe756893fe20483e46f8fc1356dbf497cef67`, run `68a3ce45901ffaf3e99220d8d00efc4c`, receipt SHA-256 `e096f0a33424b346e23dac75595403392504342b2a17ac9ae73531b4d1765a68`; stages 01–09 (10/10) `PASS` |
| iOS Simulator tablet (Expo 57.0.31) | `DEVELOPMENT_BUILD_PASS` at `0dafe756893fe20483e46f8fc1356dbf497cef67`, run `2732993415cfd0349566111a496b7515`, receipt SHA-256 `ed22ca6fbfb5cf71affa3a62abaa8086810ab517e5ab4801a84050017d4843b2`; stages 01–09 (10/10) `PASS` |
| Backend protocol + shared-schema parse (QA 2026-11-06) | `PASS` at `420182015bdf9498264037608f43235325f3004f`, run `1661055880bfff1e6260bedae9f5fce8`, receipt SHA-256 `f1c4eab92cd5a74f413cdd7e06f526948dc481b671341df83c293d40abe105e1`; `contractParse` 25/25 real-backend responses parsed with the mobile client's shared schemas |
| iOS Simulator phone (QA 2026-11-06) | `DEVELOPMENT_BUILD_PASS` at `420182015bdf9498264037608f43235325f3004f`, run `6a644a84150fab0631693ca3ad27edb1`, receipt SHA-256 `f12b753b5714acdc0df8d68d3b1f40b37917b7a335a69c56e0f3328901a8086c`; stages 01–09 (10/10) `PASS`; backend log records 20 `/mobile` realtime connections and 19 accepted subscriptions |
| iOS Simulator tablet (QA 2026-11-06) | `DEVELOPMENT_BUILD_PASS` at `420182015bdf9498264037608f43235325f3004f`, run `430b278fc75a968c8a496c3d1880abef`, receipt SHA-256 `6d945b2d6cbf82ef5de4fcbd1d87877e42badd003b82b6cef6b2288ac22208ce`; stages 01–09 (10/10) `PASS`; 17 `/mobile` realtime connections logged |
| Android Emulator phone/tablet | Phone `INTERRUPTED_NO_RECEIPT` after release scan, emulator boot and Maestro 01 start; tablet `NOT_RUN`; on the 2026-10-28 host `BLOCKED_ENVIRONMENT` (no emulator or system image installed) |
| Overall development-build claim | iOS Simulator phone and tablet `DEVELOPMENT_BUILD_PASS` (development evidence only), latest at Expo 57.0.31 source `0dafe756893fe20483e46f8fc1356dbf497cef67`; Android `NOT_ESTABLISHED`, no Android `DEVELOPMENT_BUILD_PASS` receipt was produced |

## External residuals

The following remain external even after all development profiles pass:

- physical iOS and physical Android device runs, including real biometric invalidation and hardware camera behavior;
- real APNs and FCM provider delivery, token rotation and revoke behavior;
- VoiceOver and TalkBack review on physical devices;
- signed IPA and signed AAB artifacts, protected signing provenance and final effective-manifest inspection;
- Apple App Store and Google Play listing, privacy, reviewer-access, rollout and rollback readiness; and
- live hostile PostgreSQL under Node 22 when that exact run was not executed and retained by the receipt.

These gates are tracked by the [device, signing and store runbook](../../runbooks/mobile-device-signing-store-gates.md) and the [external release receipt](README.md). Until they pass, there is no production-ready, store-ready, release-approved or full-offline claim.
