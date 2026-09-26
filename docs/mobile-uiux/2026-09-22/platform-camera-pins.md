# Platform-bound native camera expectations

The former `ios-camera-v1.json` was used by both native runners. Its original `dc6851…2bd77` pin was proven by Android's762-byte output, not by current iOS encoding. iOS now has an independently reproduced and canonically verified642-byte `750440…ac291` output. Continuing to share one expected hash would incorrectly reject Android after the iOS correction.

Keep the same public source fixture SHA on both platforms, but use separate expected-output manifests. The parent chooses only from the two fixed platform filenames, rejects unknown platforms, and exports the selected expected hash. The Android child reads `android-camera-v1.json` and still requires equality with the parent contract. The iOS path remains unchanged. No codec, image bytes, metadata protection, backend hash check, or zero-hash discovery condition is relaxed.

Android pin provenance: independently retained PASS reports from phone source `6d3a27cac86504b17adc422c4b8d516a0c792d19`, run `c820be7c056a707f02327110a6618d37`, and tablet source `45c8871a3ff520c179713f7430ce2e30ee26e675`, run `93bbd12c1dd75dfc8bdd39b51932cb94`. Both native database verifications contain the same762-byte, EXIF-free, CLEAN/AVAILABLE attachment SHA. Current-source Android regression is still required; historical PASS is not current acceptance.

The new platform contract test first failed because a separate Android manifest did not exist. It now binds the source equality, differing platform pins, fixed parent selection, and child/parent equality guard. iOS canonical PASS remains bound to `d9444fc5` / `894114eddb6f5c0fe6a79e7ea8fe975e`; later source commits need their own applicable validation.

Primary source gates:393 harness tests passed; both historical Android receipts independently revalidated with `--require-pass`. Pinned Node22.13.0 `npm test -- --maxWorkers=2 --minWorkers=1` in backend passed6147 tests with139 explicitly skipped (342 passing files,23 skipped). Skipped integration cases are not claimed as executed. Current-source native regression remains pending.
