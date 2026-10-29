import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
const read = (name) => fs.readFileSync(new URL(name, root), 'utf8');

test('iOS camera pin binds the unchanged public source and independently observed post-strip output', () => {
  const manifest = JSON.parse(read('mobile/e2e/fixtures/ios-camera-v1.json'));
  const matches = [...read('mobile/src/e2e/developmentE2e.ts').matchAll(/^const FIXTURE_JPEG_BASE64 = '([A-Za-z0-9+/=]+)';$/gm)];
  assert.equal(matches.length, 1);
  const bytes = Buffer.from(matches[0][1], 'base64');
  assert.equal(bytes.length, 270);
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), manifest.sourceSha256);
  assert.equal(manifest.sourceSha256, '97ca3107fde12c3a8625e3d4386cd262111950b33988a6e9e0281ed1b50e9b74');
  assert.equal(manifest.exifExpected, false);
  // This is a pin regression, not a substitute for the independent native oracle
  // or the canonical verifier's declared/observed/stored-object hash equality.
  // expo-image-manipulator 57.0.21 no longer redraws up-oriented images through
  // CGContext, so the pre-strip encoding and this post-strip pin moved together.
  assert.equal(manifest.expectedSanitizedSha256, '9c6c1e70712880196c23cffb2e6e541888a60ca07fc29a64ccaba19e49442cef');
  assert.notEqual(manifest.expectedSanitizedSha256, '0dac6492f90a1cfc44dc794fcfe847ed36355efa1c3ecb47d7bc6cc4e21201fd');
  assert.notEqual(manifest.expectedSanitizedSha256, '7504403c4ddd969e3b062ba8f4830ddc527ec589fc213de37c381a1067bac291');
  assert.match(read('mobile/src/evidence/native.ts'), /manipulateAsync\(uri, \[\], \{\s*base64: false,\s*compress: 0\.9,\s*format: SaveFormat.JPEG,/);
  assert.match(read('mobile/src/evidence/pipeline.ts'), /stripReencodedJpegMetadata\(preparedBytes\)/);
});

test('native camera pins are platform-specific while retaining the same synthetic source', () => {
  const ios = JSON.parse(read('mobile/e2e/fixtures/ios-camera-v1.json'));
  const android = JSON.parse(read('mobile/e2e/fixtures/android-camera-v1.json'));
  assert.equal(android.schemaVersion, 1);
  assert.equal(android.sourceSha256, ios.sourceSha256);
  assert.equal(android.exifExpected, false);
  assert.equal(android.expectedSanitizedSha256, 'dc68513cf2ef5acd2c87909abf229c2604c60483029598ecb6aa62a77ba2bd77');
  assert.notEqual(android.expectedSanitizedSha256, ios.expectedSanitizedSha256);
  const parent = read('scripts/mobile-e2e/run-local.sh');
  assert.match(parent, /case "\$native_platform" in\n\s+IOS_SIMULATOR\) camera_fixture_name='ios-camera-v1.json' ;;/);
  assert.match(parent, /ANDROID_EMULATOR\) camera_fixture_name='android-camera-v1.json' ;;/);
  assert.match(parent, /\*\) mobile_e2e_die 'native camera fixture platform is unsupported' ;;/);
  assert.ok(parent.includes('"$repository_root/mobile/e2e/fixtures/$camera_fixture_name"'));
  const runner = read('scripts/mobile-e2e/run-android-emulator.sh');
  assert.ok(runner.includes('fixture_path="$repository_root/mobile/e2e/fixtures/android-camera-v1.json"'));
  assert.ok(runner.includes('[[ "$fixture_expected_sha" == "$NERYTH_MOBILE_E2E_EXPECTED_ATTACHMENT_SHA256" ]]'));
});
