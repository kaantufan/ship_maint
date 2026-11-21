# Neryth Mobile

Expo SDK 57 development-build implementation of the Neryth CMMS field application.

## Current implementation boundary

The production runtime is implemented; it is no longer a UI-only foundation. It includes:

- workspace login, refresh-token rotation/revocation, bounded session recovery and a native logout intent fence;
- a SQLCipher vault, device-bound authorization, biometric unlock/password fallback and protected background state;
- explicit facility selection and facility/device/role/capability-scoped projections;
- My Work selection, multiple durable drafts, checklists, meter readings, comments, inventory consumption, pause/resume and completion review;
- an offline queue for authorized work execution, durable relaunch recovery, immutable server receipts and distinct pending, partial, conflict, rejected and recovered states;
- encrypted photo, PDF and signature evidence with bounded ownership, sanitization, multipart upload, retry and cleanup;
- Sync Center recovery actions and receipts;
- role-gated request creation/tracking, scoped assets and contextual QR, Inbox items, supervisor approval/correction and current-principal device revocation;
- account access, subscription presentation, privacy/deletion status and durable locale/theme/reduced-motion settings; and
- 11 locales, logical RTL, responsive phone layouts (tablet layouts exist but are not shipped: iOS is iPhone-only for 1.0, `supportsTablet: false`), 200% text support, non-color state presentation and deterministic accessibility focus/live-region behavior.

## Honest offline boundary

Offline support is deliberately scoped. Verified cached My Work data and authorized work drafts can be used while disconnected when the current device/facility lease permits it. Local queue states never imply that the server has received or applied a mutation.

Requests, QR authorization, supervisor approval, device revocation and privacy mutations remain online-only. Assets, requests and Inbox projections may present previously verified stale data, but an empty cache is shown as offline-no-cache rather than fabricated content. This is not a claim that every product operation works offline.

## Runtime

- Node.js 22.13 or newer
- Expo SDK 57, React Native 0.86, React 19.2
- Development Build / CNG only; Expo Go is not validation evidence
- iOS 16.4 or newer
- Android API 29 or newer, target/compile API 36

## Repository gates

Run from `mobile/` unless stated otherwise:

```bash
npm ci
npm run typecheck
npm run lint
npm test
npm run test:contract
npm run verify:assets
npm run verify:e2e-release-boundary
npx expo-doctor
npx expo config --type public
npx expo prebuild --clean --no-install
```

The prebuild command creates ignored `ios/` and `android/` trees for native configuration inspection. They are generated evidence, not maintained source, and must not be committed.

## Development builds and native E2E

```bash
npm start
npm run ios
npm run android
```

`npm start` targets an installed development client. The disposable simulator/emulator runner and its exact 01–09 scenario contract are documented in [Native development E2E evidence](../docs/reports/mobile-release/native-development-e2e.md).

`DEVELOPMENT_BUILD_PASS` is allowed only for an exact-source, exact-fixture, cleanup-verified development receipt. It does not mean production-ready, store-ready or release-approved. Expo Go, screenshots, a JavaScript export or a simulator thumbnail cannot replace that receipt.

## External release boundary

Physical iOS and Android devices, APNs/FCM provider delivery, VoiceOver/TalkBack, signed IPA/AAB artifacts, final effective-manifest inspection, store configuration/review and live hostile PostgreSQL/Node 22 validation remain separate evidence gates. See the [device, signing and store runbook](../docs/runbooks/mobile-device-signing-store-gates.md).

Store credentials, EAS project IDs, API secrets, signing material, device identifiers and raw provider responses do not belong in the repository.
