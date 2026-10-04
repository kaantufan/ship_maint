# Neryth Mobile Redesign and Release Implementation Plan

> **For agentic workers:** Use subagent-driven-development for bounded implementation and independent review. Steps use checkboxes for tracking. Preserve the recovery source and all user-owned work.

**Goal:** Make Neryth's native mobile experience easy to understand and prepare verifiable Android APK, Google Play and App Store release candidates.

**Architecture:** Continue from the independently verified Mobile V2 commit `92b74f3a9baa13034fe39d329e95ec0bb539e6e6` and tree `b76d981d59e60c5d5875ede7491dfab18a4dd23b` in a cloud-independent repository. Change presentation and build preparation without weakening the tenant/facility/role/session/offline authority kernel. Separate source checks, native receipts, physical-device evidence and publication.

**Tech Stack:** Existing Expo 57, React Native 0.86, React 19, TypeScript, Expo Router, Jest, Node contract tests and Maestro.

## Global Constraints

- All conversations are Turkish; code and comments are English; visible copy uses all 11 existing mobile locales.
- No production, store publication, real-user fixture mutation, production distribution signing-key creation/use or infrastructure change without a concrete final approval. Disposable native test builds may use the existing standard Debug certificate.
- Preserve the original root checkout and Mobile V2 worktree, including dirty/untracked files and cloud placeholders.
- No security runtime refactor or speculative selector changes to hide a missing native receipt.
- Preserve `com.neryth.cmms`, SQLCipher, private evidence, deny-by-default roles and facility-bound data.
- Use Neryth navy/petroleum/cyan identity. Light text accent `#0A5A70`, navy text `#142438`, light background `#F3F6F9`, white surface; dark background `#0B1220`, surface `#111C2E`, cyan action `#22D3EE`.
- Body text at least 16; primary controls at least 56 high; other interactive controls at least 48; support 200% scaling, RTL and reduced motion.
- Visual mockups are design proposals with synthetic data; they are not device screenshots or tested app behavior.
- Android phone must pass before Android tablet; iOS phone must pass before iOS tablet.
- Final release remains NO-GO until native, physical, signing and store evidence are complete.

## Task 1: Recover a trustworthy isolated source

**Files:** `.git/recovery-evidence/`, recovery-only inventory and report; no original files modified.

- [x] Identify cloud `dataless` Git pack behavior and stop only this task's stalled readers.
- [x] Independently verify loose commit, root tree and the active index checksum.
- [x] Rebuild complete object closure from matching tracked blobs, preserving mode and SHA.
- [x] Run `git fsck --full` and confirm exact HEAD/tree and source working tree before editing.
- [x] Create branch `codex/mobile-redesign-release-20260905` and record recovery limitations.

## Task 2: Production build commissioning gate and APK profile

**Files:** Create `mobile/app.config.js`, `mobile/scripts/verify-release-config.cjs`, `mobile/tests/contracts/release-config.test.cjs`; modify `mobile/eas.json`, `mobile/package.json`, `mobile/.env.example`; add `docs/mobile-v2/release/2026-09-05-store-readiness.md`.

**Interfaces:** A pure `validateReleaseConfig(env, { platform, root })` returns redacted error codes. Dynamic Expo config preserves the complete static config and sets only supplied validated EAS project ID and Android Firebase client file. Offline tests use synthetic temporary configs and do not provision providers.

- [x] Add a `production-apk` EAS profile with `extends: production`, `environment: production`, `distribution: internal`, `developmentClient: false` and Android `buildType: apk`. Production AAB remains unchanged except explicit production environment and development-client prohibition.
- [x] Reject missing/placeholder/non-HTTPS/credential-bearing/private-local release API and legal URLs; require origin-only API. Never log input values.
- [x] Reject enabled development preview and known disposable E2E controls in production builds. Keep the existing deliberate E2E-boundary export test usable outside production EAS profiles.
- [x] Validate supplied EAS project UUID. On production Android, require an existing parseable Firebase client file with a client for `com.neryth.cmms`; report only a redacted code on failure.
- [x] Wire production-only verification into dynamic config and EAS build hooks before native work. Generic local developer/source tests must remain offline and usable.
- [x] Exercise negative cases including omitted production profile, inheritance, `.invalid`, localhost, credentials, URL path/query, malformed provider JSON and wrong package. Exercise development with absent provider inputs and correctly configured synthetic production.

Verification:

```sh
node --test mobile/tests/contracts/release-config.test.cjs
node --test mobile/tests/contracts/*.test.cjs
npm --prefix mobile run typecheck
npm --prefix mobile run lint
```

**Exit:** Configuration defects fail before paid/native builds; no readiness assertion or remote provisioning is implied.

## Task 3: Selected visual direction and accessible task flow

**Files:** `mobile/src/design/tokens.json`, `mobile/src/components/AppScaffold.tsx`, `OperationalContext.tsx`, `MobileSignIn.tsx`, `AssignedWorkList.tsx`, `WorkExecutionRunner.tsx`, `mobile/src/app/(tabs)/_layout.tsx`, `mobile/src/i18n/locales/*.json`, relevant component tests.

- [x] Inspect existing UI source, official icon and authenticated product colors; distinguish landing-page colors from product identity.
- [x] Inspect Dribbble field-service reference and consult primary accessibility and field-work guidance.
- [x] Generate three separate brand-grounded visual alternatives and show them inline.
- [x] Obtain the user's visual selection before UI implementation as required by Product Design ideation.
- [x] Preserve five familiar route destinations and all role/facility gates; make icons and labels meaningful.
- [x] Remove duplicated sign-in headings and technical context from the unauthenticated form; keep visible field labels, password manager semantics, predictable keyboard advancement and first-error focus.
- [x] Prioritize assigned work and one clear next action. Reveal identity/sync detail on demand while facility, connection and unsent/error state stay truthful and visible.
- [x] Make task completion instructions concise; distinguish saved locally, queued for sending, server accepted and corrective action required. Never map pending to success.
- [x] Preserve required safety/checklist/photo/signature steps; a simplified visual flow must not silently pre-answer or omit them.
- [ ] Complete native 320px/large-font/RTL/tablet/keyboard/assistive-technology validation. Browser phone/light-dark/tablet presentation and component unauthorized/no-cache/stale-cache/duplicate-tap/persistence-error checks are documented in `design-qa.md`; they do not close native coverage.

**Exit:** Selected visual direction implemented in existing native components, with relevant component and contract tests plus rendered native inspection. Screenshots must come from the real candidate app.

## Task 4: Native host and receipt recovery

**Files:** `scripts/mobile-e2e/run-ios-simulator.sh`, `run-android-emulator.sh`, focused harness tests and run-owned evidence outside temporary storage.

- [x] Attempt the unchanged source baseline in a clean run-owned environment. It stopped before native build on a verified Expo patch defect; this is a FAILED baseline receipt, not an emulator pass.
- [ ] If Android account flow fails, capture before/after sign-out hierarchy, runtime/route and process generation before teardown. Do not insert retries/relaunches as a substitute.
- [ ] If Gradle disappears, retain daemon/crash log and stage timing; isolate Gradle home and cap worker concurrency before another bounded attempt.
- [x] Isolate SwiftPM package cache/clones and bound resolve/build commands. Fix deadline cleanup of TERM-resistant descendants and test it. The first candidate iOS build completed, but its missing embedded bundle correctly stopped the run before Maestro.
- [x] Reproduce the pinned Expo Debug phase's unconditional SKIP_BUNDLING behavior. Add an exclusive, run-owned generated override after CocoaPods; retain Debug behavior and reject missing or empty embedded bundles. Focused bundle/bounds tests: 18/18 PASS; native contracts: 30/30 PASS. A new native run remains required.
- [x] Prove that the second Android candidate embedded the first run's API port in its actual APK. Add distinct private Metro temporary/cache directories for Android Debug, Android Release and iOS Debug, including an explicit export at the iOS bundler boundary.
- [x] Verify actual packaged API and attachment bindings against authenticated run inputs before installation. Support the pinned Android inline and iOS Debug Expo/Hermes representations; reject stale, ambiguous, unsupported and dotenv-overlaid representations. Keep existing package/source/CA/receipt checks. Full independent iOS JS bundle probes accept A/A and B/B and reject A/B and B/A; these probes are not native device evidence.
- [x] Canonicalize the validated ASCII local hostname before exporting origins, allowlists or certificate inputs. The aa07 iOS build produced the real bundle with the current API and isolated Metro cache, then stopped because the raw mixed-case hostname differed from canonical metadata. Exercise the actual shell setup with mixed-case, lowercase, missing, failed and malformed hostname inputs; preserve strict package comparison and historical FAILED evidence.
- [x] Emit non-development JavaScript for the embedded iOS simulator test while preserving native Debug configuration and its pinned Hermes optimization. The 0428526 package passed both origin checks and installed, but Expo's development WebSocket setup threw before sign-in. Verified the pinned CLI's final-argument precedence; exact run-owned bundler arguments reject inherited arguments without changing dependencies or native build configuration. A real JS-only comparison removes the eager devtools error code; native startup remains to be demonstrated.
- [x] Extend the existing disposable embedded-test boundary with separate iOS public and private build sentinels, in addition to the common mode, unlock and platform checks. Preserve the Android-only push control. Both production profiles reject the new flags; actual iOS/Android production exports exclude the adapter and fixtures with poisoned ambient platform flags. The narrow Hermes -Og reader now binds the captured environment and rejects captured-slot writes and aliases, closing two independently reproduced false-accept cases. APK/AAB scanning also rejects the new iOS markers and Release setup clears their flags.
- [x] Restore normal ad-hoc signing for the Debug Simulator lane. The 0c77539 app installed but securityd rejected its own Keychain query with -34018. A disposable own-app comparison reproduced this with signing disabled and passed add/read/delete with normal simulator ad-hoc signing. The runner now explicitly uses identity `-`, empty team/profile and simulator SDK; it verifies the actual executable simulator platform and embedded application identifier plus valid ad-hoc bundle signature before installation. Focused tests 56/56 and root runner contracts 37/37 PASS; retained red/green/wrong-ID probes 3/3 PASS. The generated prefix is not hardcoded; both comparison build-settings still display ENTITLEMENTS_ALLOWED=NO. No developer account, production identity, shared Keychain group or runtime Keychain replacement was introduced. A fresh full Neryth phone run remains required.
- [x] Rebind the Android release-config CNG input after comparing actual old/current Expo prebuild output in two disposable trees. The Gradle outputs are byte-identical; only the stale input hash changed. Add the real native guard to routine mobile contracts with nine input-mutation negatives (172/172 mobile contracts PASS). The prior 56-second FAILED run and its redaction failure remain historical evidence.
- [x] Prepare a newly owned iPhone 17 Pro/iOS 26.5 with system AutoFill disabled through observed Settings controls before fixture credential use. A real disposable Settings probe verified ON → OFF and OFF after reopening; the center-tap failure is retained separately. The integrated helper binds run/device identity, limits subprocesses, preserves HOME, omits fixture environment, and requires three native state readbacks. Receipt evidence explicitly records AutoFillOFF and PasswordManagerON_UNVERIFIED. Source tests pass; a fresh integrated Neryth phone run is still required.
- [ ] Verify the integrated iOS AutoFillOFF lane against the real Neryth sign-in/unlock/facility and complete product flows. Password-manager-on, other Settings locales/runtimes, tablet and physical-device coverage remain open.
- [ ] Run phones serially; run tablets only after their respective phone passes.
- [x] Retain the baseline FAILED receipt, source inventory, cleanup and checksums in durable owner-only storage.
- [x] Rebuild the Expo screen-capture patch with context; prove clean npm ci reproduces all 38 reviewed installed file hashes.
- [x] Overwrite Maestro's copiedText buffer with a fixed sentinel immediately after every credential paste; retain keyboard and viewport behavior. The pinned Maestro implementation does not establish that the OS pasteboard was cleared.

Canonical commands (only after inspecting fixture isolation and mutation scope):

```sh
scripts/mobile-e2e/run-local.sh --android-emulator --device-profile phone
scripts/mobile-e2e/run-local.sh --ios-simulator --device-profile phone
```

## Task 5: Distribution and review packet

**Files:** `docs/mobile-v2/release/2026-09-05-store-readiness.md`, privacy/data-flow draft and final work report.

- [x] Update disclosures for uploaded photos, signatures and PDF/files; retain encryption/export-compliance review as an owner gate.
- [x] Record public privacy URL availability and missing mobile/deletion explanations without modifying production.
- [x] Provide App Store reviewer flow, account/facility setup requirements, permission purposes and truthful offline limitations.
- [x] Specify official HTTPS APK distribution with versionCode, SHA-256 and signing certificate; require signing-key continuity for later Play migration.
- [ ] Verify final signed native manifests, 16 KB page alignment, physical permissions/biometrics/airplane mode/accessibility and APNs/FCM delivery.
- [ ] Bind final commit/tree/source hash to all native and signed artifacts, then request exact publication approval.

## Evidence and decisions

- Source baseline report: `/Users/kaantufan/Desktop/neryth/05-09DURUMRAPOR.md`.
- The three report-linked `/private/tmp` receipts no longer exist on this host. Historical report results cannot be represented as newly verified artifact evidence.
- GitHub no longer advertises the old Mobile V2 branch and rejected the exact SHA fetch. Source recovery must be evidenced independently.
- Existing production privacy page is reachable; mobile-specific disclosure and account deletion content need owner review.
- Apple developer membership is awaiting approval per user. It blocks signing/submission but not local preparation.
- Visual reference: https://dribbble.com/shots/26378456-Field-Service-Mobile-App-UI-UX-Design
- Accessibility reference: https://developer.apple.com/design/human-interface-guidelines/accessibility
- Field workflow reference: https://learn.microsoft.com/en-us/dynamics365/field-service/mobile/get-work-done-mobile-app

## Newly verified release blockers

- A fresh baseline npm install applied the old zero-context Expo patch to the wrong Kotlin blocks. The contextual patch fix now reproduces the original reviewed output exactly and compiled in candidate Android Debug and Release builds. Complete phone flow evidence is still required.
- The b625428 Android APK reused a JavaScript bundle containing the earlier run's port. The exact package mismatch is proven; a specific shared Metro cache read was not traced. Run-owned caches and pre-install binding checks address the observed failure and prevent the same stale package from reaching a device. Fresh native runs remain required.
- The aa07c12 iOS build completed in 685 seconds with a nonempty embedded bundle and the correct current API origin. Its attachment-origin guard stopped before installation because only hostname case differed. This is an input canonicalization defect, not a newly observed stale bundle. No iOS Maestro flow ran; a new immutable native phone attempt remains required after the producer fix.
- The 0428526 iOS build passed actual packaged API and attachment checks and installed. The first Maestro sign-in visibility assertion failed on Expo's embedded-environment development WebSocket error. The app process remained alive after the assertion, so this is not evidence of an OS crash. A narrowly scoped embedded-JavaScript/test-boundary fix and a fresh immutable phone attempt are required; this run supplies no usable UX or store evidence.
- The bounded process helper could return while a TERM-resistant grandchild remained alive. The helper now freezes and inventories the owned process tree, then uses direct KILL on timeout/cancellation so TERM handlers cannot create uncaptured shutdown children. The parent native harness retains responsibility for fixture and artifact cleanup. Graceful child shutdown on deadline is intentionally unavailable.
- Mobile account deletion initiation exists, but the inspected backend/job/worker paths do not demonstrate a completion executor or external fulfillment process. Retention, fulfillment ownership, completed synthetic evidence and accurate copy remain release blockers.
- Corrected the Turkish account-deletion warning to describe pseudonymization without claiming anonymization. Existing locale/account contracts: 15/15 PASS. This copy change does not implement the completion executor or establish retention policy.
- A bounded 11-locale review found the Arabic deletion warning used ambiguous identity-hiding terminology while adjacent status text explicitly describes pseudonymous identifiers. Corrected only that warning to match the English meaning and existing Arabic terminology. No retention period, completion guarantee or runtime behavior was added. Full mobile contracts: 170/170 PASS; components: 314/314 PASS.
- The embedded iOS fix passed 63/63 focused tests, the 18/18 E2E kernel target, typecheck, lint and both real production exports on the project's Node 22.13.1. Android marker/runner tests passed 38/38, receipt/wave3 contracts 42/42. Reviewer JS-only probes used Node 24.6.0 and are labelled separately; the next canonical native harness uses Node 22.13.0. Independent review found no remaining blocker within this delta, conditional on the exact source freeze and fresh native evidence.

## Approved design implementation — 2026-09-05

The user approved the light DailyWork direction combined with GuidedFocus. The design-selection gate is closed. Implemented in the existing React Native product: shared accessible action palette, real brand/icon assets, compact scope/status context, clear assigned work, retained-draft list navigation, one checklist question per step, explicit details/evidence/review, and sign-in autofill/visibility/connectivity handling. All new user-facing keys are translated in all 11 mobile locales.

The local React Native Web presentation harness lives in `mobile/design-preview/`, outside the native entry graph. It is synthetic and does not provide native/runtime/store proof. Native flows must follow the new Continue steps while preserving fixture answers, scope and durable evidence assertions. Production distribution remains gated on fresh exact-source native receipts, physical device coverage, provider/signing evidence and account-deletion fulfillment policy.
