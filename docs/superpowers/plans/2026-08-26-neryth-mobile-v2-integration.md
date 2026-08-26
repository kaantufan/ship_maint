# Neryth Mobile V2 Integration Implementation Plan

> **For Codex:** Use `subagent-driven-development` task-by-task. Every task starts with RED tests, ends with a focused GREEN run, one conventional commit, a generated review package, independent spec/code review, and a clean re-review after every finding.

**Goal:** Bring the existing Neryth field application into production-backend contract alignment with safe account/session behavior, complete offline work execution and recovery, scoped operational surfaces, accessible localized UI, and honest native evidence.

**Architecture:** Extend the existing Expo Router runtime, SQLCipher vault, signed durable journal, evidence pipeline, and `/api/v1/mobile` backend. Shared Zod schemas remain the single wire authority. Auth/account contract evolution is additive and independently negotiated from the signed sync protocol. Local data remains partitioned by `companyId + principalId + facilityId + authzVersion`; no migration may silently delete or reseal pending data.

**Tech Stack:** TypeScript 5.9, Express, Prisma/PostgreSQL, Redis, Zod shared contracts, Expo/React Native, expo-sqlite SQLCipher, SecureStore, Vitest, Node test contracts, Maestro, Xcode/iOS Simulator, Android Emulator.

## Global constraints

- Exact base: `b1cccd6486baff51f65cc6fc82576ce939625cc6`; active branch: `codex/mobile-v2-integration-20260826`.
- Only `/Users/kaantufan/Desktop/neryth/workspace/worktrees/active/mobile-v2-integration-20260826` may be edited.
- Main checkout, release worktree, legacy mobile worktree, and protected `android-build-control 2.mjs` remain untouched.
- Never change the Prisma baseline migration, `migration_lock.toml`, protected infra, `tenantResolver.ts`, test infrastructure, or `god-dashboard/`.
- No production mutation, deploy, provider activation, store submission, signing-secret change, or real-user mutation without fresh human approval.
- The paid checkout stays disabled. No price or purchase CTA is invented.
- Do not render backend error codes/messages. UI receives typed presentation IDs only.
- Existing v1 signed sync wire is immutable and drain-only; new operations use v2. No automatic reseal or payload mutation.
- Every backend write decision is enforced at route, service/transaction, and worker consumption boundaries where applicable.

## Binding protocol decisions

1. `x-neryth-mobile-protocol-version` remains the signed sync wire version. Versions 1 and 2 are accepted; v1 is drain-only.
2. `x-neryth-mobile-contract-version` negotiates additive auth/account response contracts. Legacy strict clients are never forced to parse new fields or union variants.
3. Account access derives from one backend policy:
   - `ACTIVE`, `TRIAL` -> `FULL_ACCESS`.
   - `READ_ONLY_GRACE` -> authenticated reads/self-service, no domain mutation or offline lease.
   - `EMAIL_UNVERIFIED`, `PENDING_ADMIN_APPROVAL`, `TRIAL_ENDED`, `SUSPENDED`, `USER_INACTIVE` -> typed restricted result only after valid password; no session/token/lease.
   - facility, role, device, or offline authorization revocation -> runtime fail-closed transition.
4. Failed facility switch atomically restores the prior facility view. Old facility partitions become invisible but are not silently deleted.
5. Server compatibility ships before the mobile typed contract is activated. This ordering is not production deploy authorization.

## Completed prerequisite

### MV2-0: Shared test-runner alignment

**Files:** `shared/commercial/catalog.test.ts`

**Result:** Commits `d911867` and `91e491f`; independent re-review clean. Shared 29/29, shared typecheck, mobile contract 69/69, and diff check passed.

## Wave 1: Foundation, account contract, and session safety

### MV2-1: Centralize shared mobile response contracts

**Files:** `shared/types/mobile/index.ts`, `shared/types/mobile/contracts.test.ts`, `shared/types/mobile/field-contracts.test.ts`, `shared/types/mobile/sync-requests.test.ts`, `backend/src/services/mobileSyncProtocol.ts`, `mobile/src/api/client.ts`, `mobile/src/runtime/authGateway.ts`, `mobile/tests/contracts/shared-build.contract.test.cjs`.

**RED:** Prove that workspace, challenge, login/refresh, me/bootstrap, lease, device, attachment/multipart, and batch-receipt response schemas and operation entity mapping cannot be locally redefined.

**GREEN:** Export the schemas/types and `mobileExpectedEntityType` from `@neryth/shared/mobile`; consume them without changing serialized wire fixtures.

**Verify:** `npm --prefix shared exec vitest run types/mobile/contracts.test.ts types/mobile/field-contracts.test.ts types/mobile/sync-requests.test.ts`; `node --test mobile/tests/contracts/shared-build.contract.test.cjs`; shared typecheck/build; mobile contract tests.

**Commit:** `refactor(mobile): centralize mobile protocol contracts`

### MV2-2: Preserve durable v1 sync drain while producing v2

**Files:** `backend/src/routes/mobile.ts`, `backend/src/services/mobileSyncProtocol.ts`, `mobileSyncService.ts` and tests; `mobile/src/api/client.ts`, `mobile/src/sync/engine.ts`, `mobile/src/sync/journal.ts`, kernel API/sync tests.

**RED:** v1 batch submit/poll rejected by global middleware; body/header mismatch; unsupported 0/3; v1 attachment ambiguity.

**GREEN:** Implement `mobileProtocolPolicy(version): CURRENT | DRAIN_ONLY | UNSUPPORTED`; v1 submit/poll drains existing bytes, new journal entries are v2, v1 attachment returns explicit upgrade-required behavior.

**Verify:** Focused backend sync/route tests and mobile API/sync kernel tests.

**Commit:** `fix(mobile): preserve durable protocol v1 sync`

### MV2-3: Define the typed account-access policy

**Files:** `shared/types/mobile/index.ts`, new `backend/src/services/mobileAccountAccessService.ts` and test; existing subscription lifecycle authority and tests.

**RED:** State table, trial beginning at admin approval, grace boundaries, suspension/inactive behavior, unknown lifecycle values fail closed.

**GREEN:** Add `classifyMobileAccountAccess` returning typed state/mode/dates/support and `checkoutEnabled: false`.

**Verify:** Account policy and subscription lifecycle focused tests.

**Commit:** `feat(mobile): define typed account access policy`

### MV2-4: Add anti-enumeration restricted login outcomes

**Files:** `backend/src/services/mobileAuthService.ts` and hardening tests; `backend/src/routes/mobile.ts` and contract tests.

**RED:** Unknown user and wrong password must retain the same padded generic shape; valid password yields typed pending/suspended/trial-ended result without token/session/lease.

**GREEN:** Shared discriminated login union: full access, account action required, privacy status only. Negotiate with contract header.

**Verify:** Mobile auth service, hardening, and route contract suites.

**Commit:** `feat(mobile): return safe account access outcomes`

### MV2-5: Enforce read-only grace server-side

**Files:** `backend/src/middleware/mobileAuth.ts`, `backend/src/routes/mobile.ts`, authorization/sync processor/sync service/attachment/field-operation services and focused tests.

**RED:** Bypass through route, direct service call, queued worker, attachment init/complete, recovery, and stale cached lease.

**GREEN:** `requireMobileDomainWrite` plus transaction/worker `assertMobileDomainMutationAllowed`; reads, logout, device revoke, and deletion remain available.

**Verify:** Focused middleware/service/route suites plus hostile disposable PostgreSQL coverage.

**Commit:** `feat(mobile): enforce read only account access`

### MV2-6: Present account states without technical leakage

**Files:** `mobile/src/runtime/authGateway.ts`, `mobile/src/runtime/composition.ts`, `mobile/src/runtime/types.ts`, `mobile/src/components/MobileSignIn.tsx`, new `AccountStateGate.tsx`, `AccountAccessPanel.tsx`, `SubscriptionStatusCard.tsx`, `presentation/errorPresentation.ts`, routes, 11 locales and tests.

**RED:** Every account state has safe EN/TR copy and CTA; technical codes/messages never enter rendered trees; live-region and focus behavior; grace disables writes.

**GREEN:** UI consumes only `ErrorPresentationId` and typed account access.

**Verify:** Runtime composition and component suites; locale parity/leak contracts.

**Commit:** `feat(mobile): present safe account access states`

### MV2-7: Support privacy-only authentication and status

**Files:** Shared deletion-current schema; mobile gateway/API/runtime; new privacy-status route/card; locales; backend route contract tests.

**RED:** Privacy union must not become generic 403; current status, expiry, tab/deep-link isolation, memory-only token.

**GREEN:** Add `PRIVACY_STATUS_ONLY` phase and `currentDeletionRequest`; never open normal vault/bootstrap.

**Verify:** Backend route contract, mobile API/runtime/component tests.

**Commit:** `feat(mobile): support privacy only account access`

### MV2-8: Bound auth response-body deadlines and refresh ambiguity

**Files:** `mobile/src/runtime/authGateway.ts`, `mobile/src/auth/session.ts`, `mobile/src/runtime/composition.ts`, API/session/runtime tests.

**RED:** `fetch()` resolves but `response.json()` hangs; `REFRESH_AMBIGUOUS` foreground/reconnect tries the same secret again.

**GREEN:** Deadline covers body parsing; ambiguity advances to explicit `REAUTHENTICATION_REQUIRED` without auto retry.

**Verify:** Focused API/session/runtime kernel tests.

**Commit:** `fix(mobile): harden refresh ambiguity and deadlines`

### MV2-9: Preserve fail-closed logout recovery

**Files:** `mobile/src/auth/logoutCoordinator.ts`, `mobile/src/runtime/composition.ts`, runtime types, `SecureUnlockGate.tsx`, tests.

**RED:** `localClosed:false`, vault/query/evidence purge failures, quiescence timeout, and server revoke uncertainty.

**GREEN:** Publish recovery states; retain handles needed to retry local closure; never emit ordinary `SIGNED_OUT` when local closure failed.

**Verify:** Session/runtime/vault kernel and runtime component suites.

**Commit:** `fix(mobile): preserve logout recovery state`

### MV2-10: Bind authorization fingerprints to securityVersion

**Files:** `backend/src/utils/userAuthorizationVersion.ts` and test; mobile auth/sync service/processor and tests.

**RED:** securityVersion-only change leaves fingerprint stable; legacy pending queue crosses the bump.

**GREEN:** Prefix authz fingerprint v2 and dual-read only for safe drain; bumped legacy records enter explicit recovery and are never resealed.

**Verify:** Fingerprint, auth, sync service, and processor suites.

**Commit:** `fix(mobile): bind authorization fingerprint to security version`

### MV2-11: Add opt-in biometrics with password fallback

**Files:** Mobile dependencies/config, `security/secureStore.ts`, new `security/biometricVault.ts`, runtime, unlock/settings UI, vault/signing/component/native contracts.

**RED:** Default OFF, opt-in prerequisite, cancel/invalidation, password fallback, legacy alias migration, interrupted migration.

**GREEN:** Install compatible `expo-local-authentication`; add `OFF | ENABLED | INVALIDATED`; only delete legacy aliases after verified new-alias read-back.

**Verify:** Vault/signing/runtime kernel, component, and native permission contracts.

**Commit:** `feat(mobile): add optional biometric vault unlock`

### MV2-12: Protect screenshots and app-switcher previews

**Files:** Mobile dependencies/config, app layout, new `PrivacyShield.tsx`, `security/screenProtection.ts`, component/native/release-boundary tests.

**RED:** Authenticated, locked, privacy-only, background, foreground, and production fixture-bypass cases.

**GREEN:** Install compatible `expo-screen-capture`; fail closed for sensitive screens and keep fixture bypass development-only.

**Verify:** Runtime component, native permissions, runtime-production contracts.

**Commit:** `feat(mobile): protect sensitive mobile screens`

**Wave 1 gate:** fixer-control 14/14; cybersec review of anti-enumeration/read-only/refresh/logout/fingerprint/privacy/screen capture; UX review of every state/no raw code/focus/live region; disposable lifecycle/read-only/facility PostgreSQL tests.

## Wave 2: Work execution and durable recovery

### MV2-13: Make facility selection explicit and atomic

**Files:** Runtime composition/assigned work/context, new persisted settings store, facility UI, operational context, DB types/migration, tests.

**RED:** Multiple facilities silently choose first, double tap, late prior-facility query, bootstrap failure, revoke.

**GREEN:** `switchFacility(): FacilitySwitchReceipt`; single facility may auto-select; multiple require confirmation; failure restores prior view.

**Commit:** `feat(mobile): add atomic facility switching`

### MV2-14: Add multi-work selection and per-item drafts

**Files:** Assigned-work/runtime/repository/types/DB, My Work production UI and tests.

**RED:** Second/third work unreachable, per-work draft collision, relaunch, facility switch.

**GREEN:** `workItems[]`, selected local ID, scoped draft lookup; remove `work[0]` authority.

**Commit:** `feat(mobile): support scoped multi work execution`

### MV2-15: Add multiple photo, file, and signature evidence

**Files:** Evidence types/native/pipeline/lifecycle, new document/signature modules and UI, work coordinator/runner, tests; compatible document picker/view-shot/SVG dependencies.

**RED:** Multi evidence, PDF/signature, MIME/magic/hash mismatch, metadata removal, relaunch ownership, wrong facility.

**GREEN:** `EvidenceKind` and `evidenceItems[]`; read-migrate legacy single evidence; one descriptor operation per item.

**Commit:** `feat(mobile): add file and signature evidence`

### MV2-16: Persist multipart checkpoints and resume exact ranges

**Files:** Evidence upload/attachment transport/DB migration and mobile/backend attachment tests.

**RED:** >5 MB, disconnect on part 2, kill/relaunch, replay, bad ranges, complete replay.

**GREEN:** Durable part checkpoint with byte range and ETag; completion idempotent; descriptor waits for available scan.

**Commit:** `fix(mobile): resume multipart evidence uploads`

### MV2-17: Complete review, immutable receipt, and correction flow

**Files:** Work coordinator/runner, new review/correction/receipt presentation, Sync Center, recovery actions, journal/engine/queries, tests.

**RED:** Incorrect sync labels, only first attention, disconnected edit-rehash-reseal, missing elapsed/evidence summary, corrupt/low storage.

**GREEN:** Full filtered inventory with retryAt/conflict/rejected/quarantined/recovered; stable retry wire and explicit corrected operation.

**Commit:** `feat(mobile): expose complete sync recovery`

**Wave 2 gate:** fixer-control; cybersec cross-facility/draft/cache/evidence/range/replay review; UX work/review/evidence/partial/conflict states; phone/tablet matrix and disposable hostile/conflict tests.

## Wave 3: Scoped operations

### MV2-18: Cache requests, assets, and inbox by authorization partition

**Files:** Field queries, new offline projection/presentation state, DB migration, boards/composer/state UI/routes/tests.

**RED:** Offline none/stale, request availability for every non-VIEWER role, requester redaction, facility/role change.

**GREEN:** `FieldProjectionCache` with `FRESH | STALE | NONE | FORBIDDEN`; forbidden fields never enter local cache.

**Commit:** `feat(mobile): cache scoped field projections`

### MV2-19: Add idempotent supervisor approval

**Files:** Shared command contracts; backend field operations and domain service; additive Prisma schema/migration/PG tests; mobile runtime, role navigation, approval UI/tests.

**RED:** Exact replay, same key different body, double tap/race, version conflict, manager projection, unauthorized roles, cross-facility.

**GREEN:** Bind review command to idempotency key and expected version; immutable request-hash/response receipt; remove disabled constant only after backend support.

**Commit:** `feat(mobile): add idempotent supervisor review`

### MV2-20: Add device, offline lease, and delivery recovery

**Files:** Shared device schemas; backend device list/revoke and tests; mobile API/runtime/new lease manager/device routes and UI; deep-link/delivery/a11y helpers/tests.

**RED:** Foreign-principal device, current revoke, lost device, expired lease, ambiguous auth, silent deep-link denial, sensitive push payload.

**GREEN:** Current-principal device projection, online revoke, foreground/reconnect lease state machine; current revoke locks vault/freezes queue; localized delivery denial.

**Commit:** `feat(mobile): add device and lease recovery controls`

**Wave 3 gate:** fixer-control; cybersec device isolation/approval race/cache redaction/QR/deep-link/push; UX operational states/role navigation/devices; cross-tenant/facility PostgreSQL tests.

## Wave 4: Settings, accessibility, and native evidence

### MV2-21: Add profile, subscription, privacy receipt, and persisted settings

**Files:** New profile/subscription/privacy routes, More panel, settings store, theme/a11y UI, i18n config, locales/tests.

**RED:** Relaunch locale/theme, RTL restart notice, deletion receipt, trial/grace dates, no checkout CTA.

**GREEN:** Persist non-sensitive locale/theme/reduced-motion/biometric preference and present honest account/privacy details.

**Commit:** `feat(mobile): add account and settings controls`

### MV2-22: Complete localization, accessibility, responsive, and state matrices

**Files:** New locale formatters/responsive helpers/accessibility primitives; tokens/screens; all 11 app/native locales and contracts.

**RED:** Key/placeholder parity, localized date/size/plural, 200% text, first-error focus, live regions, non-color error, reduced motion, Arabic RTL navigation, 360x800 through 1280x800, tablet camera bounds, contrast.

**GREEN:** Every critical production screen supports loading, empty, offline none/stale, forbidden, interrupted, queued, partial, conflict, rejected, recovered, server error, and rate limit.

**Commit:** `fix(mobile): complete accessible localized field states`

### MV2-23: Expand native E2E and align documentation with evidence

**Files:** Maestro flows 04-09, safe runner tests, `mobile/README.md`, mobile runbooks/design evidence docs and contracts.

**RED scenarios:** Account/read-only/privacy; multi-work/facility; multipart/relaunch/conflict; approval; device revoke/deep-link/push; a11y/RTL/tablet.

**GREEN:** Development-build receipts with exact source/fixture ownership/cleanup. Expo Go and screenshots alone do not count.

**Commit:** `docs(mobile): align native release evidence`

## Regression commands per wave

```bash
npm ci --prefix shared
npm ci --prefix mobile
npm run typecheck --prefix shared
npm test --prefix shared
npm run build --prefix shared
npm run quality:mobile
npm run test:contract --prefix mobile
npm run verify:assets --prefix mobile
npm run verify:e2e-release-boundary --prefix mobile
npm run check:i18n-leak
node scripts/check-i18n-parity.js --strict
npm run check:raw-sql
npm run check:upsert
npm run check:api-contract
git diff --check
```

Run relevant backend typecheck/build/lint/full tests and mobile service/route/contract/PostgreSQL suites at each boundary. Use only sentinel-validated disposable PostgreSQL/Redis for mutations. Never run these against production.

Native configuration checks run from `mobile/`:

```bash
npx expo-doctor
npx expo config --type public
npx expo prebuild --clean --no-install
```

Run clean native verification with `scripts/mobile-e2e/run-local.sh`, `run-ios-simulator.sh`, `run-android-emulator.sh`, and Maestro. Generated native projects are evidence only unless an intentional reviewed source/config change requires them.

## Final ship gate

1. fixer-control 14/14.
2. Independent neryth-cybersec final diff review.
3. Independent neryth-ux production-state/WCAG/RTL/device-size review.
4. neryth-tester zero-tolerance production gate.
5. Full backend/frontend/shared/mobile regressions, cross-tenant/facility PostgreSQL, i18n parity/leak, raw SQL/upsert/API contract.
6. iOS Simulator and Android Emulator development builds; phone/tablet, light/dark, EN/TR/AR RTL, offline/relaunch/reconnect, attachment/conflict/revoke/logout/deep-link/push/a11y.
7. 100-concurrent-user release load: p95 <500 ms and error rate <0.1%, including sync replay and multipart.
8. Re-read live deployed marker, server HEAD, exact branch SHA, and health before any compatibility/release claim.

## External gates

- Physical iPhone and Android, rugged tablet or equivalent, real biometric invalidation, VoiceOver/TalkBack.
- Real APNs/FCM delivery, signed IPA/AAB, release credentials/provisioning, store scanners/listing/privacy/account-deletion review and submission.
- Production exact-SHA rollout, v1 queue telemetry, and distributed storage/worker/load evidence.

These remain external even after source and simulator work. No `SHIP` or `store-ready` claim is allowed until they pass.
