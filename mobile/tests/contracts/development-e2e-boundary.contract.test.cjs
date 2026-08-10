const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const crypto = require('node:crypto');
const { Buffer } = require('node:buffer');

const root = path.resolve(__dirname, '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('disposable controls require development and both exact sentinels', () => {
  const source = read('src/e2e/developmentE2e.ts');
  assert.match(source, /development && sentinel === MODE_SENTINEL/);
  assert.match(source, /development && mode === MODE_SENTINEL && unlock === UNLOCK_SENTINEL/);
  assert.match(source, /requireAuthentication: false/);
  assert.match(source, /MOBILE_E2E_CONTROL_DISABLED/);
});

test('transport fault is persistent and exact-origin rewrite stays loopback-only', () => {
  const source = read('src/e2e/developmentE2e.ts');
  assert.match(source, /Paths\.document, FAULT_FILE/);
  assert.match(source, /throw new MobileTransportError/);
  assert.match(source, /apiOrigin\.hostname !== '127\.0\.0\.1'/);
  assert.match(source, /original\.origin !== attachmentOrigin\.origin/);
  assert.match(source, /original\.hostname = '127\.0\.0\.1'/);
  assert.doesNotMatch(source, /0\.0\.0\.0/);
});

test('fixture stays cache-owned and production camera path keeps sanitization enabled', () => {
  const seam = read('src/e2e/developmentE2e.ts');
  const camera = read('src/components/EvidenceCamera.tsx');
  assert.match(seam, /new File\(Paths\.cache, FIXTURE_FILE\)/);
  assert.match(camera, /developmentFixture \?\? await camera\.current!/);
  assert.match(camera, /exif: false/);
  assert.match(camera, /skipProcessing: false/);
  assert.doesNotMatch(camera, /saveToLibrary|MediaLibrary/);
  const encoded = seam.match(/FIXTURE_JPEG_BASE64 = '([^']+)'/)?.[1];
  const fixture = JSON.parse(read('e2e/fixtures/ios-camera-v1.json'));
  assert.equal(crypto.createHash('sha256').update(Buffer.from(encoded, 'base64')).digest('hex'), fixture.sourceSha256);
  assert.match(fixture.expectedSanitizedSha256, /^[0-9a-f]{64}$/);
  assert.equal(fixture.exifExpected, false);
});

test('tracked store configuration never weakens ATS for the simulator lane', () => {
  const app = JSON.parse(read('app.json')).expo;
  assert.equal(app.ios.infoPlist.NSAppTransportSecurity.NSAllowsArbitraryLoads, false);
  assert.equal(app.ios.infoPlist.NSAppTransportSecurity.NSAllowsLocalNetworking, false);
});

test('Metro resolves the inert E2E stub for a non-development bundle and the release proof inspects real export bytes', () => {
  const metro = read('metro.config.cjs');
  const disabled = read('src/e2e/developmentE2e.disabled.ts');
  const verifier = read('scripts/verify-e2e-release-boundary.cjs');
  assert.match(metro, /!context\.dev && moduleName === '@\/e2e\/developmentE2e'/);
  assert.match(metro, /developmentE2e\.disabled\.ts/);
  assert.doesNotMatch(disabled, /NERYTH_DISPOSABLE|FIXTURE_JPEG_BASE64|Paths\.document|Paths\.cache/);
  assert.match(verifier, /expo.*export/s);
  assert.match(verifier, /bytes\.includes\(Buffer\.from\(marker\)\)/);
});
