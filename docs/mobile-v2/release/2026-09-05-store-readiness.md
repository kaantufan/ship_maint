# Mobile V2 distribution commissioning status — 2026-09-05

**Status: NO-GO.** This document records source-level commissioning and external gates. It is not evidence of a native build, signed artifact, physical-device pass, store acceptance, or publication readiness.

## Source-level commissioning

- `production` remains the Google Play AAB profile and now explicitly uses the EAS `production` environment with `developmentClient: false`.
- `production-apk` inherits `production`, explicitly uses the production environment, disables the development client, selects internal distribution, and overrides Android output to APK.
- Dynamic Expo configuration preserves the static `app.json` contract. It injects only a validated EAS project UUID and a supplied Android `google-services.json` path.
- The production profiles fail before native build work when the API or privacy URL is unsafe, a development/E2E control is enabled, the platform or EAS project UUID is invalid, or Android Firebase registration is absent/malformed/package-mismatched.
- Local development and the deliberate local production E2E-boundary export remain provider-free because commissioning is selected by the actual EAS production profile, not by `NODE_ENV`.

Expo documents that an AAB is the normal Play-oriented output while an installable device artifact requires APK configuration; `android.buildType: apk` is one supported mechanism: <https://docs.expo.dev/build-reference/apk/>. Expo also requires `google-services.json` to register the Android app with FCM and configures it through `expo.android.googleServicesFile`: <https://docs.expo.dev/push-notifications/fcm-credentials/>.

## External owner and provider gates

| Gate | Current evidence | Required evidence before status can change |
|---|---|---|
| EAS project | No real project provisioned or queried in this task | Owner-approved project, protected production environment variables, project-ID readback |
| Android Firebase/FCM | Structural validator only; no real provider file used | Correct `com.neryth.cmms` client file, FCM V1 service credential, signed-device token and delivery receipts |
| Android signing | Retained test APKs use the standard Android Debug certificate; no production distribution key was commissioned | Owner-approved signing plan, continuity decision, signed AAB/APK certificate fingerprints and verification |
| Google Play | No console mutation or upload | Listing/disclosure review, Play App Signing decision, internal-track install and review results |
| Apple signing/APNs | Developer membership and signing remain external | Approved membership, identifiers/profiles, APNs credential, signed IPA/TestFlight and physical-device delivery receipts |
| Native/device quality | Source and contract checks are not native evidence | Android phone before tablet; iPhone before iPad; physical permissions, biometrics, airplane-mode, accessibility and notification tests |
| Artifact identity | Retained native test artifacts exist; no distributable production artifact is verified | Exact commit/tree/source hash, version/build numbers, SHA-256, signing certificate and retained build receipt |

Android requires installable APKs to be signed, and Play distribution of AABs uses an upload key plus Play App Signing. Signing continuity affects future updates, so key selection remains an owner gate: <https://developer.android.com/studio/publish/app-signing>. Apple currently requires App Store Connect uploads to use Xcode 26 or later with the iOS 26 SDK; this must be checked again against the final builder at submission time: <https://developer.apple.com/news/upcoming-requirements/>.

## Privacy and store disclosure gaps

The public English privacy notice was reachable at <https://neryth.com/en/privacy/> on 2026-09-05. It describes customer-submitted document and photo content, retention/deletion at a general level, and user request channels. Before submission, owner/legal review must make the mobile behavior explicit, including:

- uploaded maintenance photos, signatures, PDFs and other selected files/documents;
- encrypted local/offline storage, queued uploads, retention after server acceptance, backup behavior and deletion boundaries;
- camera, notification and biometric permission purposes, including which data stays on-device and which is uploaded;
- account deletion initiation, verification, pending/restricted states, organisation-admin boundaries and backup rotation limits;
- FCM/APNs and other mobile-specific processors/data flows;
- Apple privacy labels, Google Play Data safety answers, export-compliance/encryption answers and reviewer notes aligned with the final signed binaries.

The repository already declares photos/videos and other user content in the iOS privacy manifest, but manifest declarations alone do not prove complete store disclosures. The app includes PDF/file upload behavior, so Google Play disclosures must include Files and docs handling where the final flow permits selection or upload.

## Release-candidate acceptance packet

Before requesting publication approval, retain one packet that binds the exact commit and tree to the final native outputs. It must include resolved Expo/EAS config with secrets redacted, native manifests/entitlements, package and bundle identifiers, versions/build numbers, artifact SHA-256 values, signing certificate fingerprints, 16 KB Android page-alignment evidence, provider-delivery receipts, physical-device matrices and store validation results. APK distribution outside Play must use an owner-controlled HTTPS location and publish the matching versionCode, SHA-256 and signing certificate fingerprint.

## Native evidence boundary

The retained b625428 Android test APK and AAB have package ID `com.neryth.cmms`, version `1.0.0 (1)`, minimum API 29 and target API 36. Their Release JavaScript still binds the disposable test API origin from an earlier run. The APK signature verifies, but its certificate is `CN=Android Debug`; the AAB contains the same certificate identity. These files must not be offered as the website download or uploaded as production candidates. A successful native Release build does not establish production configuration or distribution signing.

The retained aa07c12 iOS main Info.plist and PrivacyInfo manifest match the inspected source declarations. This is a Debug Simulator build and the retained observer copy contains selected files, not the entire application. It cannot establish signed archive entitlements, embedded SDK privacy completeness, physical permissions, or App Store readiness. The later 0428526 iOS candidate passed actual API/attachment bundle checks and installed, then failed before sign-in on Expo's development WebSocket startup error. There is still no passing iOS phone receipt.

The 0c77539 iOS candidate removed the previous devtools startup error, built and installed, then failed before sign-in when expo-notifications could not read its own Keychain registration information (-34018). Its test runner disabled code signing. A separate disposable own-app experiment reproduced the error with signing disabled and verified Keychain add/read/delete with normal simulator ad-hoc signing. The runner now selects only simulator ad-hoc identity `-` with no team/profile, and a bounded preinstall guard verifies the actual executable's simulator platform and embedded application identifier together with its valid ad-hoc bundle signature. The generated identifier prefix is not hardcoded. This correction and the small experiment are not a passing Neryth phone receipt, physical-device signing or distribution evidence.

The 3b0582a iOS candidate passed its actual application signing guard and reached sign-in and secure unlock. Its first full flow then failed at facility selection while an iOS save-password sheet was visible; the pinned Maestro hierarchy did not expose that system sheet. The app PID was still alive after the assertion. This is a failed native integration result, not a demonstrated app crash or passing phone receipt.

A subsequent disposable Settings-only probe verified that AutoFill can be disabled and remains disabled after leaving and reopening the page. The iOS test runner now performs a bounded, owned-device setup before credentials are read, restricted to the observed iPhone 17 Pro/iOS 26.5/Turkish Settings profile. The three state readbacks and screenshot are separately bound to the receipt; coverage is explicitly AutoFillOFF with PasswordManagerON_UNVERIFIED. It changes no application password field, Keychain or session behavior. Fresh integrated Neryth evidence is required before claiming that it resolves the observed sheet. Tablet, other runtimes/locales and password-manager-on integration are not covered by this setup.

The 3b0582a Android attempt stopped before Gradle because an earlier release-config change left its CNG input hash stale; the empty provenance output also caused redaction failure. The b8ca4cc correction changes only that input hash after real old/current CNG outputs proved byte-identical, and adds early contract coverage. It does not reclassify the failed run or constitute native phone proof.

Detailed run receipts and supplemental inspections are linked in the owner-local `2026-09-05-mobile-redesign-progress.md` report outside the source checkout. None of the historical FAILED receipts is reclassified by a later fix.

No production distribution signing, provider provisioning, store upload, or live-user mutation was performed. Native test builds used disposable fixtures and standard development signing where applicable.

The 23c3fa7 integrated setup verified native AutoFill ON → OFF → reopened OFF, but stopped before CNG on screenshot permissions. CoreSimulator independently reproduced mode 0644 despite the caller umask. The helper now normalizes only its owned, non-symlink, single-link regular screenshot through a no-follow descriptor before retaining the existing strict private-file checks. Focused tests cover the observed mode, invalid/oversized bytes and symbolic/hard links. No full phone flow passed in that failed run.

A real coordinator regression reproduced an offline cold-start defect: the restored AccessSession had no API client, so a later online unlock failed with MOBILE_RUNTIME_NOT_BOOTSTRAPPED before reconciliation. Offline startup now constructs the normal passive client with that same session. It dispatches no offline request, preserves the configure guard, and still requires authoritative reconciliation before FULL. Three public-lifecycle tests were RED before the patch and GREEN after it; background/disconnect retain the pending marker and stale denial. Full mobile kernel 34 suites / 1218 tests (canonical forceExit invocation), components 24 / 314, contracts 172, typecheck and lint passed. Independent review found no blocker in this delta. The retained native 06b exception itself was not captured; the separate pending-upload handoff defect remains open, so no native release improvement is inferred until a fresh run.

The 3f250c1 iOS attempt stopped at Settings navigation before screenshot validation or native build: General reported tapped, but the retained screen stayed at Settings root. A single disposable probe verified bounded visibility/animation waits and a selector-relative tap on the observed General label area, followed by explicit AUTOFILL and AutoFillToggle assertions. The same flow bytes are now used by setup; the probe did not change AutoFill. Root visually inspected its screenshot, verified flow byte equality and ran 65 focused helper/receipt/bounds tests plus lint. Timing versus hit-area causality remains unseparated; this is navigation proof, not a passing integrated app lane.

The separate pending-upload handoff correction now gives each exact private authority owner one bounded inline retry (maximum30seconds). Persistent pending remains FROZEN with a durable authority marker and a closed vault; only a fully validated failure handoff can produce the typed recoverable error. The unlock gate uses existing translated pending/retry copy and keeps protected content hidden. Actual multipart pipeline coverage against SQLite preserves part1 and later retries part2 ([1,2,2]); native storage and ciphertext remain external boundaries. Root full checks: kernel34/1226 (forceExit), components24/318 natural exit, contracts172, flow contracts7, typecheck and mobile/script lint PASS. Independent review covered the unchanged core; root additionally reviewed the typed state identifier and bounded06b recovery path.06b allows at most two exact typed retries, followed by every original mandatory conflict assertion; actual0/1/2 execution count must be retained. This source correction does not establish native or distribution PASS.

After the00e623e9 setup failed on an ineffective toggle tap, a single full-helper Settings probe verified an external candidate with at most three taps, each guarded by the exact visible ON control, bounded animation settling and a required final OFF assertion. The unchanged helper still requires three independent native readbacks and a private PNG. It passed ON→OFF→reopenedOFF; only one tap was used, so recovery on taps two/three and repeated-run reliability remain unproven. Root inspected the PNG, verified candidate flow SHAee40f3c43d25ad5925b2cce92102f35da3eeab9a4ea91c50239f867cc0fbd40e, and ran65focused tests plus lint. Only owned temporary resources were removed after a full25-file byte/hash-verified evidence copy. This is Settings-only proof, not product/password-manager integration.


## Natural kernel shutdown and native Retry accessibility

The d273e602 test-only cleanup closes seven traced runtime fixtures in finally blocks using the existing public foreground/online helper. All original assertions and subscriptions remain. Root ran the full kernel on Node22.13.1 without observer, forceExit or detectOpenHandles:34 suites/1226 tests PASS, natural exit0 in21.074s. The original full diagnostic had five live timers; the focused diagnostic traced seven. That count difference is retained, not retroactively normalized.

Android ac9bf5ca finished1828s FAILED with6/10 flows PASS. Debug14m28s and Release5m29s passed; the new typed Evidence pending state was reached. The strict Retry assertion failed before any retry tap: the native button was enabled but its content description remained busy, while its child text was Retry. Pinned RN0.86.3 source explains this stale description when an unlabeled busy button becomes non-busy. The primary unlock action now shares one existing localized actionLabel between its visible text and explicit accessibilityLabel; busy/disabled and strict06b checks remain unchanged. Three pre-fix focused cases failed;38/38 focused component tests, typecheck and targeted lint passed. Root full components24/320 passed with natural exit. Jest verifies the explicit native-label prop contract, not native accessibility-node behavior; a new native run is required.

The separate iOS998e4eb phone run finished145s FAILED in Settings navigation before build: the General tap reported completion but AUTOFILL was not found.16 canonical artifacts and a validated FAILED receipt were retained; source/redaction true, owned cleanup and the three preexisting Booted device states passed. Android retained56 canonical artifacts with source/redaction and all owned cleanup checks passing; its actual completed typed retry count was0. Neither run is a phone or store release PASS.

## Bounded iOS Settings navigation follow-up

A full owned-device helper probe verified bounded General and Back navigation with the same mandatory destination assertions and independent ON → OFF → reopened OFF readbacks. The source open/reopen flows exactly match the retained probe bytes. Actual taps were General 1, disable 2 and BackButton 1; the second disable attempt was exercised, but navigation attempts two/three and repeat-run reliability remain unproven. The previous failed probe remains FAILED. Root inspected the final OFF PNG and reviewed the source delta; 71 focused helper/receipt/bounds tests and targeted script lint passed with natural exit.

The successful probe retained all 25 files (38,699,024 bytes) with byte/hash verification. Its own simulator was shut down and deleted; all three preexisting Booted devices were preserved. Two still-running owned helper processes required identity-verified SIGTERM; final owned-process readback was empty. This is AutoFillOFF / PasswordManagerON_UNVERIFIED Settings preparation, not a Neryth application flow, phone release receipt or store approval. A fresh integrated iOS candidate is required.

## iOS work-start viewport follow-up

The96af09fa integrated run passed owned AutoFill setup, native build, simulator ad-hoc signing, installation, sign-in and facility/work selection, then failed the first checklist assertion. It did not complete a phone flow. The retained start-work button center was at y756 while its ScrollView ended at y754; the tap reported completed without establishing a work draft. The subsequent hierarchy still showed the enabled start button and no work runner. This supports a partially clipped hit target, not a proven persistent product accessibility defect or crash. The last bound application PID sample precedes the failed assertion end by about two seconds; that gap remains explicit.

Pinned Maestro2.8 computes visibility against device dimensions rather than parent ScrollView clipping. Both existing start-work flows now use a bounded20s centered scroll before the unchanged tap and require the actual work-runner view afterward. Centering makes at most five passes before falling back to the visibility threshold; this is not guaranteed native success. All existing checklist/fixture assertions remain byte-identical after removing the added blocks. Two new contracts were RED before the flow patch;40 focused native-runner/wave3 tests and targeted lint passed naturally. The pinned parser accepted the exact final flows (72/55 commands). A fresh native run is required.


## Approved mobile redesign implementation

The owner approved the Daily Work and Guided Focus direction. The actual React Native shell, assigned-work list, tab presentation, sign-in form and work runner now implement that direction using the existing brand asset, teal action tokens and all eleven locale resources. Work execution shows one checklist question at a time, waits for persisted answers before advancing, and retains the existing detail/evidence/domain validation and explicit start/submit boundaries. The local design-preview harness renders those real components with synthetic in-memory examples; it is excluded from production exports and is not a native distribution package. See the project-root design-qa.md for visual evidence and device limitations.

The updated native flows follow the real guided stages while preserving original fixture values and scope/evidence assertions. The iOS Settings helper now retains only bounded private command status, signal, safe error code and elapsed time; it continues to reject nonzero or unknown results. This diagnostic change does not establish a shutdown fix. Fresh Android CNG reproduced the unchanged frozen Gradle template exactly after dependency changes. No existing lockfile package changed version.

Current source checks include full components, kernel, contracts, unit tests, typecheck, lint, asset integrity, locale parity and production preview-marker exclusion. Their detailed counts and immutable source identity are recorded in the external delivery report after the final review. Previous native FAILED receipts keep their original source identities. Native phone/tablet, physical device, real push delivery, deletion fulfillment/retention, production signing and store gates remain separate and cannot be closed by browser or source tests.


## iOS keyboard and decoder security follow-up

The065b9727 phone lane passed AutoFill setup, native build, simulator signing, origin checks and installation, then failed the first flow's hideKeyboard command after identifier input. No native sign-in submission or work step was reached. Its FAILED0/10 receipt,788-second duration and30canonical files are preserved externally, with source/redaction and independent owned cleanup passing. The protected image is not a usable redesign screenshot.

The shared ScrollView now enables on-drag keyboard dismissal and automatic iOS keyboard insets, retaining handled taps and Next/Go field semantics. Pinned RN defaults had disabled both behaviors. This is a real form UX improvement; source review found no double safe-area inset, but native success must be demonstrated by the next exact candidate. No test assertion or timeout was relaxed.

The production dependency audit identified [GHSA-vcc3-ghjq-m6fr](https://github.com/advisories/GHSA-vcc3-ghjq-m6fr) through query-string7.1.3 and expo-router57. The nested decoder override pins the upstream patched0.5.0 without downgrading Expo Router. Since0.5 is ESM, the existing patch-package mechanism adapts query-string's CommonJS require to the default export. A bare override is incompatible and was rejected in the isolated comparison. The contract tests exercise Unicode, malformed/partial UTF-8, query options, URL fragments, stringify and bounded adversarial input in a separate child. Upstream code uses standard JavaScript, with no Node/TextDecoder/Buffer requirement. Clean-install reproduction, production audit/export and CNG provenance results are recorded with the final source evidence; this change does not create a native receipt.
