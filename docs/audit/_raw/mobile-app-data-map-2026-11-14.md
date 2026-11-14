# Mobile app data map (evidence id `mobile-app-data-map-2026-11-14`)

Scope: the Neryth CMMS mobile app (iOS and Android, bundle id `com.neryth.cmms`, version 1.0.0). Derived from the code on
branch `mobile/store-readiness-ui-20261114`; it records what the code does, not a legal opinion. Backs the "Mobile app"
section of the Privacy Notice (`scripts/landing/content/legal/en.mjs`, `tr.mjs`) and the mobile page claims.

## Sent to the Neryth server (the only network destination)

The app talks to one origin, the Neryth API (`EXPO_PUBLIC_NERYTH_API_ORIGIN`, `https://app.neryth.com/` in the store builds;
read in `mobile/src/runtime/context.tsx`, client in `mobile/src/api/client.ts`). No other host is contacted by app code.

| Data | When | Where in code |
| --- | --- | --- |
| Account identity: workspace, e-mail, password (sign-in only), role, display name | sign-in, session refresh | `mobile/src/runtime/authGateway.ts`; server `backend/src/services/mobileAuthService.ts` |
| App device identifier (random installation id), device name, platform, OS version, app version, device public key | device enrollment at sign-in | `shared/types/mobile/index.ts` (device schemas), `mobile/src/security/deviceSigning.ts`, `backend/prisma/schema.prisma` `MobileDevice` |
| Work orders, checklist answers, status changes, comments, requests | synced from the offline queue | `mobile/src/sync/engine.ts`, `backend/src/services/mobileSyncService.ts` |
| Signatures (drawn on screen) | when a work step is signed | `mobile/src/evidence/signature.ts` |
| Evidence photos (JPEG/PNG) and PDFs the user attaches | uploaded to the Neryth storage via the attachment API | `mobile/src/evidence/upload.ts`, `backend/src/services/mobileAttachmentService.ts` |
| Push token (APNs on iOS, FCM on Android) | only after the user taps the notification control and grants the OS permission | `mobile/src/delivery/notifications.ts`; stored encrypted by `backend/src/services/mobileAuthService.ts` `registerPushToken` |
| Account deletion request (reason optional, current password) | only when the user files it | `mobile/src/components/AccountPrivacyControls.tsx`; see `account-deletion-flow-2026-11-14.md` |

Server side the request IP address and user agent are recorded in security and audit logs (login attempts, activity log:
`backend/src/services/mobileAuthService.ts` `RequestContext`, `backend/src/services/mobileDeletionService.ts`).

## Stays on the device

- Local database: SQLite with SQLCipher encryption (`mobile/app.json` `expo-sqlite` `useSQLCipher: true`;
  `mobile/src/db/vault.ts` opens it with `PRAGMA key`). It holds the offline copy of assigned work and the sync queue.
- Keys and tokens: iOS Keychain / Android Keystore through `expo-secure-store`, `WHEN_UNLOCKED_THIS_DEVICE_ONLY`
  (`mobile/src/security/secureStore.ts`): database key, device signing key, refresh token.
- Biometric unlock (Face ID / fingerprint) is checked locally by the OS (`mobile/src/security/biometricVault.ts`,
  `expo-local-authentication`); no biometric data leaves the device.
- Evidence files are staged in an app-private folder excluded from backup (`mobile/plugins/withNerythVaultBackupExclusion.cjs`).
- Screen capture is blocked on sensitive screens (`mobile/src/security/screenProtection.ts`).

## Not present

- No analytics, advertising, attribution, crash-reporting or tracking SDK: none in `mobile/package.json` dependencies.
- Declared in `mobile/app.json`: `NSPrivacyTracking: false`, no tracking domains, no location, contacts, microphone or
  advertising-id permission (Android `com.google.android.gms.permission.AD_ID` and location are blocked).
- Camera is used only to capture evidence and scan QR codes.

## Push delivery through Apple and Google

- Notifications are optional and off by default; nothing is sent until the user taps the control in More, Security and
  grants the OS permission. The user can turn them off in the app's system settings.
- Android: the build includes the Firebase config (`google-services.json` through `GOOGLE_SERVICES_JSON`, read by
  `mobile/app.config.js`) so the device can obtain an FCM token. iOS uses the APNs device token.
- The device sends the token to Neryth (`PUT /v1/mobile/devices/:deviceId/push-token`, stored encrypted, one per device).
- Neryth's server delivers through Apple APNs (`backend/src/services/mobilePushProvidersApns.ts`) and Google FCM
  (`backend/src/services/mobilePushProvidersFcm.ts`), configured by the `MOBILE_PUSH_*` environment variables
  (`backend/src/config/mobilePushConfig.ts`). The push payload is opaque and PII-free (`validateMobilePushPayload`).
- Apple and Google therefore receive the device push token and the opaque payload. Revoking the device or filing a deletion
  request revokes the stored token.
- The Firebase SDK in the Android app is the messaging component only; no analytics SDK is declared in `mobile/package.json`.
  (Checked against the built APK: see `BUILD-INFO.md`.)
