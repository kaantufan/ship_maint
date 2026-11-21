# Mobile external release receipt

This directory documents the receipt consumed by
`scripts/verify-mobile-release-receipt.cjs`. It intentionally contains no real
device, signing or store evidence.

## Status

```text
BLOCKED_EXTERNAL_INPUT
NOT RELEASE APPROVED
```

Local source and test convergence cannot prove physical-device behavior,
hardware-backed storage, signing identity, final binary policy or store
readiness. Those are external evidence gates.

The repository's disposable simulator/emulator evidence has a different
authority boundary. See [Native development E2E evidence](native-development-e2e.md).

## Evidence classes

| Evidence class | What it can establish | What it cannot establish |
|---|---|---|
| Repository/static gates | Source, contract, localization, asset and export checks for the tested tree | Native runtime or hardware behavior |
| `DEVELOPMENT_BUILD_PASS` | Exact-source development build, fixture schema v2 scenarios, source ownership and cleanup for one simulator/emulator profile | Physical devices, real provider delivery, signed store artifacts or store readiness |
| External receipt `PASS` | Complete exact-SHA external evidence matching the schema below | Release approval; `releaseAllowed` remains `false` |

A successful development receipt cannot be copied into the external receipt.
The normal external verifier result remains `BLOCKED_EXTERNAL_INPUT` until an
authorized owner supplies all required evidence.

## File security

The verifier accepts one absolute receipt path whose final directory is owned
by the verifier user with no group/other permissions and whose file is a
regular, non-symlink, owner-owned `0600` file. It opens the file with
`O_NOFOLLOW`, bounds it to one MiB and checks device/inode stability before and
after the read.

Receipt JSON must be compact canonical JSON with exactly one trailing newline.
Objects use the exact key order below; unknown or reordered fields fail closed.

## Canonical top-level order

1. `schemaVersion`: exactly `1`
2. `kind`: exactly `neryth-mobile-device-signing-store-receipt`
3. `productSha`: exact lowercase 40-hex Git SHA being verified
4. `completedAt`: whole-second UTC time, no more than seven days old
5. `releaseAllowed`: exactly `false`
6. `platforms`
7. `artifacts`
8. `scenarios`
9. `environment`
10. `store`
11. `cleanup`
12. `overall`: exactly `PASS`

All `evidenceSha256`, artifact, identity, configuration and endpoint hashes are
lowercase 64-hex SHA-256 values. A hash is evidence binding, not proof by
itself; the referenced sanitized evidence must remain in the owner-controlled
external record.

## Exact nested schemas

`platforms` has exactly `android`, then `ios`. Each platform has:

```json
{"virtualDevice":{"status":"PASS","evidenceSha256":"<sha256>"},"physicalDevice":{"status":"PASS","evidenceSha256":"<sha256>","deviceAliasSha256":"<sha256>"}}
```

The alias is a run-scoped opaque label hash. Raw names, serial numbers, UDIDs,
device IDs and push tokens are forbidden.

`artifacts` has exactly `android`, then `ios`. Android kind is `AAB`; iOS kind
is `IPA`. Each value uses this order:

```json
{"kind":"AAB","sha256":"<sha256>","signatureVerified":true,"signingProvenanceId":"protected-ci-aab-run","signingProvenanceSha256":"<sha256>","signingIdentitySha256":"<sha256>","sbomSha256":"<sha256>","effectiveManifest":{"status":"PASS","evidenceSha256":"<sha256>","cleartextAllowed":false,"debuggable":false}}
```

`signingProvenanceId` is a bounded opaque identifier, not a key or credential;
`signingProvenanceSha256` binds its retained sanitized provenance record. The
effective-manifest digest must refer to inspection of the final signed artifact.

`scenarios` uses this exact order:

1. `loginRefreshRevoke`
2. `biometricSuccessFallback`
3. `encryptedLocalStorage`
4. `qrCameraAllowDeny`
5. `offlineWorkCommentEvidence`
6. `airplaneModeReconnect`
7. `duplicateReplayConflict`
8. `lateAttachmentResult`
9. `deviceRemoval`
10. `deepLinkPush`
11. `arabicRtl`
12. `accessibility`
13. `logoutWipe`
14. `attachmentReplay`

Every scenario is:

```json
{"status":"PASS","evidenceSha256":"<sha256>","platforms":["ANDROID","IOS"]}
```

`environment` uses:

```json
{"productionApiOriginSha256":"<sha256>","privacyUrlSha256":"<sha256>","configurationEvidenceSha256":"<sha256>","signedArtifactEnvironmentVerified":true}
```

URLs are hashed because a receipt must not disclose internal routes,
credentials or tenant paths. The retained external evidence must show the
actual commissioned values and final-binary configuration.

`store` has exactly `android`, then `ios`. Each platform is:

```json
{"build":{"status":"PASS","evidenceSha256":"<sha256>"},"submission":{"status":"NOT_SUBMITTED","evidenceSha256":"<sha256>"},"readiness":{"status":"PASS","evidenceSha256":"<sha256>"}}
```

Submission status may be `NOT_SUBMITTED`, `SUBMITTED` or `PROCESSED`.
Regardless of submission status, `readiness.status` must independently be
`PASS`. Uploading a binary is not store readiness.

`cleanup` uses this exact order, with every value shaped as
`{"status":"PASS","evidenceSha256":"<sha256>"}`:

1. `simulatorsRemoved`
2. `testAccountsRevoked`
3. `testDataRemoved`
4. `deviceRegistrationsRevoked`
5. `localEvidenceSanitized`

## Forbidden content

Unknown fields fail schema validation. The verifier additionally rejects raw
identifier/secret-shaped field names including serial, UDID, device ID, tokens,
passwords, secrets, API keys, credentials, private/signing keys, key material,
raw provider responses, raw API URLs and connection strings.

The receipt must never contain:

- signing private keys, `.p8` contents, keystores or service-account JSON;
- access/refresh/push tokens or reviewer credentials;
- raw device identifiers, customer/tenant/facility identifiers or personal data;
- raw provider/store responses, internal URLs or database connection data;
- screenshots, logs, artifact bytes or absolute evidence paths.

## Verifier outcomes

| Exit | Status | Meaning |
|---:|---|---|
| `0` | `PASS` | External receipt is complete and exact-SHA-bound; approval still required and `releaseAllowed` remains false |
| `2` | `FAILED_GUARD` | Receipt, path security, schema or evidence contract failed |
| `3` | `BLOCKED_EXTERNAL_INPUT` | No receipt was supplied or the requested receipt does not exist |

Verification is read-only:

```bash
node scripts/verify-mobile-release-receipt.cjs

MOBILE_RECEIPT=/owner-only/mobile-release/receipt.json
node scripts/verify-mobile-release-receipt.cjs --receipt "$MOBILE_RECEIPT"
```

The first invocation is expected to remain `BLOCKED_EXTERNAL_INPUT` until an
authorized owner completes the external device/signing/store run.
