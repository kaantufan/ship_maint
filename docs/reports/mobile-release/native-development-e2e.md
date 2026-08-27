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
downloaded or installed, and no iOS native claim was made.

| Evidence | Current status |
|---|---|
| Fixture binding contract | `8fedb36ce98864e6c88ea4d1c53e1a73a447b012`; focused source gates passed; live PostgreSQL `NOT_RUN` |
| Runner/receipt v2 contract | Hardened through `11f4760713123a311a676c954606f1faa3b6ca20`; full source suite 168/168 and retained Android release package scan passed |
| iOS Simulator phone/tablet | Phone `BLOCKED_ENVIRONMENT` by SDK/runtime mismatch; tablet `NOT_RUN`; no receipt |
| Android Emulator phone/tablet | Phone `INTERRUPTED_NO_RECEIPT` after release scan, emulator boot and Maestro 01 start; tablet `NOT_RUN` |
| Overall development-build claim | `NOT_ESTABLISHED`; no `DEVELOPMENT_BUILD_PASS` receipt was produced |

## External residuals

The following remain external even after all development profiles pass:

- physical iOS and physical Android device runs, including real biometric invalidation and hardware camera behavior;
- real APNs and FCM provider delivery, token rotation and revoke behavior;
- VoiceOver and TalkBack review on physical devices;
- signed IPA and signed AAB artifacts, protected signing provenance and final effective-manifest inspection;
- Apple App Store and Google Play listing, privacy, reviewer-access, rollout and rollback readiness; and
- live hostile PostgreSQL under Node 22 when that exact run was not executed and retained by the receipt.

These gates are tracked by the [device, signing and store runbook](../../runbooks/mobile-device-signing-store-gates.md) and the [external release receipt](README.md). Until they pass, there is no production-ready, store-ready, release-approved or full-offline claim.
