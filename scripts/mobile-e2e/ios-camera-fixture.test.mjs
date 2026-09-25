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
  assert.equal(manifest.expectedSanitizedSha256, '7504403c4ddd969e3b062ba8f4830ddc527ec589fc213de37c381a1067bac291');
  assert.notEqual(manifest.expectedSanitizedSha256, '374d713448a6358d0e6f63dc2c0c6b2aa4b383ecd968175c41bea7c3bdb6b830');
  assert.match(read('mobile/src/evidence/native.ts'), /manipulateAsync\(uri, \[\], \{\s*base64: false,\s*compress: 0\.9,\s*format: SaveFormat.JPEG,/);
  assert.match(read('mobile/src/evidence/pipeline.ts'), /stripReencodedJpegMetadata\(preparedBytes\)/);
});
