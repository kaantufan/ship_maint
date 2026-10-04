# Mobile device, signing and store gates

## Purpose and authority boundary

This runbook prepares the external evidence needed by
`scripts/verify-mobile-release-receipt.cjs`. The verifier is read-only. It does
not boot a simulator, install an application, call EAS, sign an artifact,
submit to a store, approve a release or alter a device.

Passing the verifier means only that a complete external evidence receipt is
structurally valid and bound to the checked-out commit. Its output deliberately
keeps `releaseAllowed: false` and `approval: REQUIRED`. Product approval remains
an owner decision after the repository gates and operational gates pass.

No receipt is currently supplied by this repository. Therefore the normal
result is:

```json
{"schemaVersion":1,"kind":"neryth-mobile-release-verification","status":"BLOCKED_EXTERNAL_INPUT","releaseAllowed":false,"reason":"MOBILE_RELEASE_RECEIPT_REQUIRED"}
```

## Development evidence is a separate gate

The disposable iOS Simulator and Android Emulator harness is documented in
[Native development E2E evidence](../reports/mobile-release/native-development-e2e.md).
Its exact-source receipt may support `DEVELOPMENT_BUILD_PASS` for one recorded
platform/profile run. It cannot populate this external release receipt and it
never changes `releaseAllowed: false`.

Development controls, fixture data, simulator/emulator identities and generated
native trees are run-owned and must be absent from production exports. A
development receipt always keeps `physicalDeviceClaimed: false` and
`storeReleaseClaimed: false`. No simulator or emulator receipt may substitute
for physical-device, provider-delivery, signing or store evidence.

## Preconditions

1. Select one immutable, reviewed 40-character product SHA. Do not build a
   moving branch or a dirty checkout.
2. Run all repository and mobile static gates on that SHA with Node 22.13.x.
3. Commission production API, public privacy URL, APNs/FCM, Apple and Google
   store accounts, protected signing identities and test accounts outside Git.
4. Use only synthetic tenant/facility/device records approved for the run.
5. Create an owner-only evidence directory. Keep signing keys, store tokens,
   credentials, raw device identifiers and provider responses outside it.

```bash
install -d -m 0700 "$MOBILE_RELEASE_EVIDENCE_DIR"
```

`MOBILE_RELEASE_EVIDENCE_DIR` must resolve to a dedicated directory. Do not use
the repository, a shared drive or a world-readable temporary directory.

## Build, signing and submission are distinct gates

The following operations may be executed only by the authorized owner in the
commissioned external environment. They are examples, not commands run by this
task:

```bash
eas build --platform android --profile production --non-interactive
eas build --platform ios --profile production --non-interactive

# Submission is optional at the readiness checkpoint and never proves readiness.
eas submit --platform android --profile production --non-interactive
eas submit --platform ios --profile production --non-interactive
```

EAS project/account association, credentials and signing material must come
from the protected provider or secret manager. Do not add project IDs,
keystores, `.p8` files, service-account JSON or credential paths to Git merely
to make a build start.

Record independent evidence for each gate:

- **Build:** the protected build completed for the exact product SHA.
- **Signature:** the retained AAB/IPA signature and signing identity were
  verified; receipt stores only a provenance ID and SHA-256 identity digest.
- **Effective manifest:** inspect the final signed artifact, not only
  `app.json` or a generated source manifest. Android must be non-debuggable and
  must forbid cleartext; iOS transport policy must not permit arbitrary loads.
- **Store submission:** `NOT_SUBMITTED`, `SUBMITTED` or `PROCESSED` is
  informational. It cannot replace the readiness gate.
- **Store readiness:** listing, privacy, export/compliance, age rating,
  screenshots, support/privacy links, reviewer access, rollout and rollback
  have an independent `PASS` receipt.

Typical artifact inspection commands in the controlled build environment are:

```bash
bundletool validate --bundle "$NERYTH_SIGNED_AAB"
apksigner verify --verbose --print-certs "$NERYTH_UNIVERSAL_APK"
codesign --verify --deep --strict "$NERYTH_SIGNED_APP"
```

Hash the retained AAB, IPA, SBOM, final effective-manifest report, signature
report and store/readiness evidence with SHA-256. Sanitize reports before
retention. Paths and raw command output are not receipt fields.

## Required device matrix

Every row must pass on both Android and iOS unless the row explicitly describes
the platform-specific half of the same behavior. Simulator/emulator evidence
does not substitute for a physical device.

| Receipt scenario | Required external proof |
|---|---|
| `loginRefreshRevoke` | Login, refresh rotation, logout/revoke and rejected reuse |
| `biometricSuccessFallback` | Biometric success, denial/unavailable fallback and locked-vault behavior |
| `encryptedLocalStorage` | SQLCipher DB and private evidence files are unreadable without keys; backup exclusion is effective |
| `qrCameraAllowDeny` | QR and evidence camera with permission allowed and denied; no gallery/microphone fallback |
| `offlineWorkCommentEvidence` | Offline work, comment and evidence survive restart without false server acknowledgement |
| `airplaneModeReconnect` | Airplane-mode loss and reconnect converge without cross-scope data |
| `duplicateReplayConflict` | Duplicate replay remains idempotent and server conflict stays explicit |
| `lateAttachmentResult` | Late scan/availability result cannot attach to a revoked or foreign scope |
| `deviceRemoval` | Removed device/session cannot refresh, sync, receive push or reopen protected data |
| `deepLinkPush` | Forged/foreign links and payloads are denied; valid navigation reauthorizes scope |
| `arabicRtl` | Arabic RTL navigation, layout and native permission flows are usable |
| `accessibility` | Screen reader, focus order, touch size, scaling and contrast checks pass |
| `logoutWipe` | Tokens, query cache, push/realtime state, vault access and owned plaintext are removed or cryptographically inaccessible |
| `attachmentReplay` | Multipart replay, retry, cleanup, scanner state and durable receipt behavior pass |

Use distinct synthetic companies and facilities for negative isolation probes.
Do not place company IDs, facility IDs, emails, filenames, equipment details,
push tokens, raw device names, serials or UDIDs in retained receipts.

## Cleanup gates

Before finalizing the receipt, separately prove all of these:

- `simulatorsRemoved`
- `testAccountsRevoked`
- `testDataRemoved`
- `deviceRegistrationsRevoked`
- `localEvidenceSanitized`

A cleanup failure keeps the run failed even if every functional flow passed.
Never delete an unowned simulator, account, device registration or file to make
this gate green.

## Receipt creation and verification

The canonical schema and field order are documented in
`docs/reports/mobile-release/README.md`. Produce one compact JSON object plus one
trailing newline, then restrict it before verification:

```bash
chmod 0600 "$MOBILE_RECEIPT"
node scripts/verify-mobile-release-receipt.cjs --receipt "$MOBILE_RECEIPT"
```

The verifier binds `productSha` to the current Git `HEAD`. A missing receipt
returns exit `3` and `BLOCKED_EXTERNAL_INPUT`; an unsafe or invalid receipt
returns exit `2` and `FAILED_GUARD`; a complete receipt returns exit `0` and
`PASS` while retaining `releaseAllowed: false`.

## Rollback and evidence retention

- Build failure: do not submit; revoke ephemeral credentials and clean only
  run-owned resources.
- Device failure: retain sanitized failure evidence, revoke sessions/device
  registrations and repeat on a new immutable SHA only after remediation.
- Store failure: halt submission/rollout; do not label a successful build or
  submission as store readiness.
- Receipt failure: preserve the original receipt read-only for diagnosis;
  create a new receipt rather than editing history.
- Retain signed artifacts and sanitized evidence according to the approved
  legal/security retention policy. Never retain signing private keys or raw
  device/provider material with the receipt.

## External residuals after development convergence

Even if both development platforms and both phone/tablet profiles pass, the
following remain external and independently blocking:

- physical iOS and Android device runs, including real biometric invalidation;
- real APNs and FCM provider delivery;
- VoiceOver and TalkBack review on physical devices;
- signed IPA and AAB artifacts plus their effective manifest/signature reports;
- store listing, privacy, reviewer-access, rollout and rollback readiness; and
- live hostile PostgreSQL/Node 22 validation when it was not part of the exact
  recorded development run.
