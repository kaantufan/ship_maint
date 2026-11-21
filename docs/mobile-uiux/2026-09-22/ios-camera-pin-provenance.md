# iOS camera pin: independent byte provenance and implementation plan

## Goal and unchanged constraints

Bind the iOS fixture expectation to the current production pixel-normalization, JPEG-encoding and metadata-removal boundary. Do not alter source pixels, production image handling, tenant scope, declared/observed/stored-byte equality, malware scan, EXIF checks, or acceptance status. No observed failure is converted into PASS.

## Evidence

Source `000ab7515647340fdfc2d274bc482401cc5be12f`, canonical run `8bc8a707e5b76b9af321bd0cae756016`: all10 UI flows passed. The final verifier rejected the attachment at the pinned-hash comparison, after independently checking declared/observed/stored-byte hash equality and metadata absence. Its actual object hash was not retained; it must not be guessed from this failure.

The old pin `dc68513cf2ef5acd2c87909abf229c2604c60483029598ecb6aa62a77ba2bd77` predates `2076cd04`'s metadata removal. Merely blaming metadata removal is insufficient: independent current-runtime output matches neither that pin before stripping nor after stripping. Original pin/toolchain provenance remains unknown.

An independent UIKit probe used a fresh identity-checked iPhone17Pro simulator on iOS26.5, Xcode26.6/17F113. It compiled the installed Expo57.0.15 `ImageFixOrientationTransformer.swift` unchanged (apart from its UIKit import) with source SHA256 `392f1d93f602220665b130a6dda9ecf876a03ec6695f63201546d4eabd541690`, then used `UIImage.jpegData(compressionQuality: 0.9)`. The current production `stripReencodedJpegMetadata` and `inspectSanitizedJpeg` TypeScript functions were transpiled in memory and run against those bytes.

Two fresh simulators each encoded the original source twice. All four normalized/encoded and sanitized outputs agreed:

| Boundary | Bytes | SHA256 |
|---|---:|---|
| Original public 16x16, up-oriented fixture |270|`97ca3107fde12c3a8625e3d4386cd262111950b33988a6e9e0281ed1b50e9b74`|
| Expo orientation-normalized UIKit JPEG at0.9 |842|`374d713448a6358d0e6f63dc2c0c6b2aa4b383ecd968175c41bea7c3bdb6b830`|
| Production metadata-stripped, inspected JPEG |642|`7504403c4ddd969e3b062ba8f4830ddc527ec589fc213de37c381a1067bac291`|

The initial direct-UIKit experiment omitted Expo's always-applied CGContext normalization and produced different bytes. It was rejected as an oracle for the production path. UIKit-only encoding is not interchangeable with Expo's normalized encoding, even when orientation is already up.

Local reproducible probe artifacts are preserved under the approved `T/opencode` directory: `neryth-jpeg-oracle.mjs`, `neryth-jpeg-oracle.swift`, and private output directories `neryth-jpeg-oracle-61dC15` and `neryth-jpeg-oracle-Z3E3K7`. Both identity-bound simulator removals were verified. No user simulator, app data, account or certificate was accessed. Probe success is byte provenance only, not application/backend acceptance.

## Implementation and validation plan

- [x] Add `scripts/mobile-e2e/ios-camera-fixture.test.mjs` to bind the unchanged source and independently obtained post-strip pin; reproduced failure on the old manifest.
- [x] Change only `mobile/e2e/fixtures/ios-camera-v1.json`'s expected sanitized hash to the independently reproduced output above. A stale mobile contract expectation was subsequently updated to the same independently measured hash; metadata/camera guards remain unchanged.
- [x] Run the focused test (1 passed) and complete mobile-E2E harness tests (381 at the pin commit); inspect and commit candidate `2dbfc799c77f2d88be04e74c9ddd7227b86a7b76`.
- [ ] Start a new clean canonical iOS run. Require all10UI flows, the unchanged authoritative attachment/hash/audit verifier, push-race tests and independent PASS-receipt validation. If the app's actual output differs from the oracle, retain failure and investigate the divergence rather than blindly repinning again.

The source fixture and Android expectations remain unchanged. Publishing still requires complete ancestry and secret review.

## 2026-10-29 addendum: expo-image-manipulator 57.0.21 repin

The Expo SDK 57.0.31 patch set (`7ca0822836d2e457d82e3a6ad35c5927d569e30e`) moved `expo-image-manipulator` from 57.0.20 to 57.0.21. Canonical iOS phone run `4f2a9d6a12de0405874fde1e121fcc08` at that commit passed all ten UI flows, and the final verifier then rejected the attachment at the pinned-hash comparison after upload, scan (`CLEAN`) and completion had passed. The actual object hash was not retained, so it was not guessed from the failure.

The divergence is in upstream source, not in Neryth code. 57.0.21 rewrote `ios/Transformers/ImageFixOrientationTransformer.swift` (expo/expo#50011): an image that is already `.up` is now returned as decoded (`image.scale == 1 ? image : UIImage(cgImage:)`) instead of always being redrawn through a `CGContext`. The original pin above was derived explicitly from that always-applied CGContext normalization. `loadImage` (a readable local file goes through `UIImage(data:)`) and `saveImage` (`jpegData(compressionQuality: 0.9)`) are byte-identical between 57.0.20 and 57.0.21; the only other iOS source change removes now-unused exception classes.

An independent oracle compiled both transformer variants verbatim, apart from inlining the renderer helper, into one iOS 26.5 simulator binary (Xcode 26.6/17F113, `arm64-apple-ios26.5-simulator`). It loaded the unchanged 270-byte source with `UIImage(data:)`, which reported orientation `.up`, scale 1 and a 16x16 size, and encoded at 0.9. Two fresh identity-owned iPhone 17 Pro simulators each ran it twice, and both were deleted afterwards. The current production `stripReencodedJpegMetadata` (`mobile/src/evidence/jpegMetadata.ts`) and `inspectSanitizedJpeg` (`mobile/src/evidence/jpeg.ts`) were transpiled unchanged and run on every output. All four runs agreed:

| Boundary | Bytes | SHA256 |
|---|---:|---|
| 57.0.20 control: CGContext-normalized UIKit JPEG at 0.9 |842|`374d713448a6358d0e6f63dc2c0c6b2aa4b383ecd968175c41bea7c3bdb6b830`|
| 57.0.20 control: production metadata-stripped, inspected JPEG |642|`7504403c4ddd969e3b062ba8f4830ddc527ec589fc213de37c381a1067bac291`|
| 57.0.21: up-oriented pass-through UIKit JPEG at 0.9 |783|`0dac6492f90a1cfc44dc794fcfe847ed36355efa1c3ecb47d7bc6cc4e21201fd`|
| 57.0.21: production metadata-stripped, inspected JPEG |641|`9c6c1e70712880196c23cffb2e6e541888a60ca07fc29a64ccaba19e49442cef`|

The control rows reproduce the earlier independent pre-strip and post-strip pins byte for byte, which validates the oracle. `inspectSanitizedJpeg` classifies the 57.0.21 output as `PHOTO_REENCODED_METADATA_REMOVED`. Only `expectedSanitizedSha256` in `mobile/e2e/fixtures/ios-camera-v1.json` and its two regression pins change. The source fixture, the Android pin, production image handling and every verifier check stay as they were. The repin counts only once a new canonical iOS run passes the unchanged attachment verifier against it.
