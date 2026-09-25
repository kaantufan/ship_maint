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

- [ ] Add `scripts/mobile-e2e/ios-camera-fixture.test.mjs` to bind the unchanged source and independently obtained post-strip pin; reproduce failure on the old manifest.
- [ ] Change only `mobile/e2e/fixtures/ios-camera-v1.json`'s expected sanitized hash to the independently reproduced output above.
- [ ] Run the focused test and complete mobile-E2E harness tests; inspect and commit the candidate.
- [ ] Start a new clean canonical iOS run. Require all10UI flows, the unchanged authoritative attachment/hash/audit verifier, push-race tests and independent PASS-receipt validation. If the app's actual output differs from the oracle, retain failure and investigate the divergence rather than blindly repinning again.

The source fixture and Android expectations remain unchanged. Publishing still requires complete ancestry and secret review.
