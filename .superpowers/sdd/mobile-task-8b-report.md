# Mobile Task 8B — Native iOS P0 convergence implementation and blocked evidence

Date: 2026-08-10
Branch: `codex/mobile-app-v1`
Implementation commits: `b828217ebbc5f2472fa05511e03739e7019063d4`, `4172c1a22b930ca9ce69b8991b2288e374c44ad8`
Last native source cut: `4172c1a22b930ca9ce69b8991b2288e374c44ad8`
Verdict: **IMPLEMENTED; REAL NATIVE ACCEPTANCE BLOCKED**

## Outcome

Task 8B implements the production foreground sync progress scheduler, development-only simulator seams, deterministic camera fixture path, persistent transport fault, native Maestro lane, final database verifier and hash-bound cleanup receipt. The mobile unit/kernel/component/contract gates and the real production export boundary pass.

The real iOS Simulator P0 acceptance is not passed. A clean committed run reached the native ExpoModulesJSI build and failed under the host's Xcode 26.1.1 / Swift 6.2.1 toolchain. Expo's official [SDK reference](https://docs.expo.dev/versions/latest/) lists Xcode 26.4+ for SDK 57; the official [EAS infrastructure inventory](https://docs.expo.dev/build-reference/infrastructure/) provides an SDK 57 image newer than that floor. The run emitted a standalone-valid `FAILED` receipt and removed every owned simulator, generated native tree, process, container, fixture row and run root. No upstream `weak let` source patch, Swift-language downgrade, ATS relaxation, fake sanitized hash or PASS substitution was applied.

The deterministic fixture manifest also intentionally retains an all-zero `expectedSanitizedSha256`. Even on a compatible toolchain, a diagnostic native run must first observe the output of the real re-encode path; that exact hash must then be committed before a completely new clean run can be authoritative. The source fixture hash is already pinned; the sanitized output hash is not guessed.

## Implemented production behavior

- `ProductionMobileRuntime` now keeps durable `ACCEPTED` and `RETRYABLE` batches moving after the initial submit. The scheduler is bounded, retry-at aware, non-hot-looping and single-flight.
- Progress is allowed only while the authenticated vault is unlocked, the app is foregrounded, the selected principal/facility scope is stable and connectivity is online. Lock, logout, background, scope change and offline transitions invalidate timers and in-flight continuations.
- A process relaunch resumes the durable queue from SQLCipher state. Focused tests cover async `ACCEPTED -> APPLIED`, relaunch recovery, retry timing, stop conditions and duplicate-submit prevention.
- NetInfo and the disposable persistent transport marker are arbitrated by one generation-guarded connectivity controller. Startup no longer manufactures an online state when no marker exists; an online control re-reads NetInfo, and a later offline control or disposal invalidates stale online callbacks.

## Disposable native boundary

- Simulator controls require `__DEV__` plus the exact `NERYTH_DISPOSABLE_MOBILE_E2E` sentinel. Secret-store relaxation additionally requires the exact `NERYTH_DISPOSABLE_SIMULATOR_UNLOCK` sentinel. Biometric authentication is not claimed.
- Metro resolves an inert stub for non-development builds. A real iOS production export was scanned and contains neither the disposable sentinel behavior nor the deterministic JPEG payload.
- The deterministic camera source is created only in the app cache, enters the normal re-encode, EXIF inspection, SHA-256, AES-GCM evidence vault and upload path, and must be absent as plaintext after capture. Nothing is saved to the photo library.
- The transport fault is an app-sandbox marker controlled only by an exact development deep link. It is enforced across auth, API and attachment fetch paths with `MobileTransportError`, survives kill/relaunch and cannot be overwritten by a late NetInfo callback. This is a transport-fault proof, not an iOS airplane-mode claim.
- TLS remains bound to `127.0.0.1`. The disposable leaf certificate includes exact DNS and IP SANs; the approved `.local` attachment origin is rewritten only under the exact development conjunction and exact scheme/host/port match. Tracked ATS settings remain closed.

## Native harness and evidence controls

- The runner requires a clean committed source cut, Node 22.13.0, pinned disposable PostgreSQL/Redis images, loopback ports and an absent generated `mobile/ios` tree.
- It creates one newly named `Neryth-Mobile-E2E-*` simulator, installs its CA only in that simulator keychain, runs clean CNG prebuild/Pods, builds a Debug Simulator app with an embedded bundle and prepares three strict Maestro stages.
- Maestro receives the password through the `MAESTRO_` environment namespace, never a CLI argument. JUnit validation requires the expected flow, at least one test, and exactly zero errors, failures and skips; zero-test, error and decoy-text XML fixtures are rejected.
- Parent cleanup owns the exact simulator identity and generated CNG marker before run-root deletion. Native build output is retained only as a bounded, redacted four-MiB tail on failure.
- The final PostgreSQL verifier requires exact operation/batch counts, FSM finals, three checklist revisions, meter `101` at version `2`, one clean JPEG attachment with the committed sanitized hash and no EXIF/GPS, expected activity/change evidence, and unchanged cross-tenant/facility/principal/device sentinels.

## Real native diagnostic evidence

Evidence directory:

`/private/tmp/neryth-mobile-e2e-reports/4172c1a22b930ca9ce69b8991b2288e374c44ad8/d808589204da57433a77ed135b05e646`

- Run ID: `d808589204da57433a77ed135b05e646`
- Source commit: `4172c1a22b930ca9ce69b8991b2288e374c44ad8`
- Source inventory: 72 files; embedded source hash `f8d528499b5660b04e706438791145a069b86d50047ca9d653cb9ab351144a58`
- Result: `FAILED`, primary phase `native-simulator`, cleanup phase `complete`
- Exact compiler failure: ExpoModulesJSI is invoked with `-swift-version 6`; sixteen `weak let runtime` declarations are rejected with `weak must be a mutable variable, because it may change at runtime`.
- Host toolchain: Xcode `26.1.1` build `17B100`; Apple Swift `6.2.1`.
- Canonical receipt-body self-hash: `81fcd4daacc7475c126992f4eb9cad481de37711d663defd706abab2f9671d6a`
- Raw `receipt.json` SHA-256: `656596e9ac0d899005fa166a6bc17bedf2d476ef26baaa3a9c890cbfadcd45f4`
- Redacted bounded Xcode tail SHA-256: `d0aa6c745e5ff0d6de4795b8757cc002312c2e86d765451599795b5c69b2d74a`
- Distributed source-inventory file SHA-256: `203c741c0bc3c880aa13f8e65ad8143e2adb5fdb16a2ee74e9afccc244709cf4`
- Owned simulator `88E47A03-6892-4A27-978E-252352438884`: `DELETED`
- Generated `mobile/ios`: `DELETED`
- All thirteen recorded cleanup status classes: `0`
- Final database counters: all `0`; owned simulator count `0`; owned container count `0`; generated `mobile/ios` absent.

The preceding diagnostic run `36c3691895b3858c19da4c945963e3d5` also failed before Maestro/database convergence. It exposed that evidence redaction could mutate `mobile/` and `shared/` source paths and break the inventory self-hash, and that the Xcode failure log was not retained. Commit `4172c1a` fixes both harness defects and adds the NetInfo race correction. The `d808...` receipt proves those changes fail closed; it does not supersede the missing native PASS.

## Verification completed

- Mobile typecheck: PASS.
- Mobile lint: PASS.
- Mobile unit: 2/2 PASS.
- Mobile kernel: 204/204 PASS.
- Mobile component: 54/54 PASS.
- Mobile contract: 52/52 PASS.
- Receipt/redactor/native-runner focused Node tests: 18/18 PASS.
- Production iOS export boundary: PASS; disposable E2E controls absent from the real exported bundle.
- Expo Doctor: 20/20 PASS.
- Clean CNG iOS prebuild and generated privacy/ATS/SQLCipher contract checks: PASS; generated tree removed.
- Backend build and focused native fixture contract: PASS (8/8).
- `git diff --check`: PASS.

## Boundaries and required continuation

1. Run the lane on Xcode 26.4+ using a separately authorized host upgrade or a controlled CI/EAS macOS image. Do not patch Expo's installed Swift sources and do not lower its Swift language mode.
2. Keep the first compatible-toolchain native run diagnostic-only. Let the normal re-encode path produce the sanitized JPEG, record its exact non-secret SHA-256, confirm EXIF/GPS absence and cleanup, then commit that value to `mobile/e2e/fixtures/ios-camera-v1.json`.
3. Start a completely new clean committed run. Never reuse the diagnostic database, simulator, app binary, run ID or receipt.
4. Require all three Maestro stages, the exact final PostgreSQL convergence verifier, strict JUnit semantics, artifact hashes and all cleanup status classes to pass before changing this report's verdict.
5. This work is Simulator-only. It proves neither physical biometrics nor airplane mode, signed IPA/AAB, App Store submission, physical-device behavior, production infrastructure, attachment provider commissioning or the 25,000-session capacity target.
