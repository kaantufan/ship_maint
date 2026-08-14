const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const crypto = require('node:crypto');
const { Buffer } = require('node:buffer');

const root = path.resolve(__dirname, '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('disposable controls require development or the exact Android embedded conjunction', () => {
  const source = read('src/e2e/developmentE2e.ts');
  assert.match(source, /platform === 'android'/);
  assert.match(source, /androidEmbedded === ANDROID_EMBEDDED_SENTINEL/);
  assert.match(source, /sentinel === MODE_SENTINEL && \(development \|\| embeddedAndroidDebug\)/);
  assert.match(source, /mode === MODE_SENTINEL && unlock === UNLOCK_SENTINEL/);
  assert.match(source, /requireAuthentication: false/);
  assert.match(source, /MOBILE_E2E_CONTROL_DISABLED/);
});

test('transport fault is persistent and exact-origin rewrite stays loopback-only', () => {
  const source = read('src/e2e/developmentE2e.ts');
  const context = read('src/runtime/context.tsx');
  assert.match(source, /Paths\.document, FAULT_FILE/);
  assert.match(source, /throw new MobileTransportError/);
  assert.match(source, /origin\.hostname !== '127\.0\.0\.1'/);
  assert.match(source, /original\.origin !== attachmentOrigin\.origin/);
  assert.match(source, /original\.hostname = '127\.0\.0\.1'/);
  assert.match(source, /\/api\/health\/live/);
  assert.match(context, /probeDevelopmentE2eApi\(e2eControlFetch, apiOrigin\)/);
  assert.match(context, /if \(disposableE2e\)[\s\S]*else \{[\s\S]*NetInfo\.addEventListener/);
  assert.doesNotMatch(context, /releaseTransportFault\(\(\) => NetInfo\.fetch\(\)\)/);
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
  assert.equal(
    fixture.expectedSanitizedSha256,
    'dc68513cf2ef5acd2c87909abf229c2604c60483029598ecb6aa62a77ba2bd77',
  );
  assert.equal(fixture.exifExpected, false);
});

test('tracked store configuration never weakens ATS for the simulator lane', () => {
  const app = JSON.parse(read('app.json')).expo;
  assert.equal(app.ios.infoPlist.NSAppTransportSecurity.NSAllowsArbitraryLoads, false);
  assert.equal(app.ios.infoPlist.NSAppTransportSecurity.NSAllowsLocalNetworking, false);
});

test('Metro resolves the inert E2E stub unless an exact Android embedded build conjunction is present', () => {
  const metro = read('metro.config.cjs');
  const disabled = read('src/e2e/developmentE2e.disabled.ts');
  const verifier = read('scripts/verify-e2e-release-boundary.cjs');
  assert.match(metro, /input\.platform === 'android'/);
  assert.match(metro, /NERYTH_MOBILE_E2E_ANDROID_BUNDLE_SENTINEL/);
  assert.match(metro, /EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG/);
  assert.match(metro, /developmentE2e\.disabled\.ts/);
  assert.doesNotMatch(disabled, /NERYTH_DISPOSABLE|FIXTURE_JPEG_BASE64|Paths\.document|Paths\.cache/);
  assert.match(verifier, /expo.*export/s);
  assert.match(verifier, /bytes\.includes\(Buffer\.from\(marker\)\)/);
});

test('Metro hostile matrix enables only exact Android release-context E2E bundling', () => {
  const config = require(path.join(root, 'metro.config.cjs'));
  const decide = config.__nerythShouldResolveDisposableE2e;
  const exact = {
    EXPO_PUBLIC_NERYTH_E2E_SENTINEL: 'NERYTH_DISPOSABLE_MOBILE_E2E',
    EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK: 'NERYTH_DISPOSABLE_SIMULATOR_UNLOCK',
    EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG: 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG',
    NERYTH_MOBILE_E2E_ANDROID_BUNDLE_SENTINEL: 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE_BUILD',
  };
  const decideE2e = (overrides = {}) => decide({
    dev: false,
    moduleName: '@/e2e/developmentE2e',
    platform: 'android',
    env: exact,
    ...overrides,
  });
  assert.equal(decideE2e(), true);
  assert.equal(decideE2e({ platform: 'ios' }), false);
  for (const key of Object.keys(exact)) {
    assert.equal(decideE2e({ env: { ...exact, [key]: 'wrong' } }), false, key);
    const missing = { ...exact };
    delete missing[key];
    assert.equal(decideE2e({ env: missing }), false, `missing ${key}`);
  }
  assert.equal(decideE2e({ dev: true, platform: 'ios', env: {} }), true);
});
