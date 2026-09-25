const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const crypto = require('node:crypto');
const { Buffer } = require('node:buffer');
const os = require('node:os');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '../..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('disposable controls require development or an exact platform-bound embedded conjunction', () => {
  const source = read('src/e2e/developmentE2e.ts');
  assert.match(source, /platform === 'android'/);
  assert.match(source, /androidEmbedded === ANDROID_EMBEDDED_SENTINEL/);
  assert.match(source, /sentinel === MODE_SENTINEL && \(development \|\| embeddedAndroidDebug \|\| embeddedIosDebug\)/);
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
    '7504403c4ddd969e3b062ba8f4830ddc527ec589fc213de37c381a1067bac291',
  );
  assert.equal(fixture.exifExpected, false);
});

test('multipart PDF fixture is metadata-only and runtime generation is exact and picker-bounded', () => {
  const seam = read('src/e2e/developmentE2e.ts');
  const context = read('src/runtime/context.tsx');
  const composition = read('src/runtime/composition.ts');
  const raw = read('e2e/fixtures/multipart-pdf-v1.json');
  const fixture = JSON.parse(raw);
  const expectedSize = 5 * 1024 * 1024 + 1024;
  const bytes = Buffer.alloc(expectedSize, 0x20);
  Buffer.from('%PDF-1.7\n%Neryth disposable multipart fixture\n', 'ascii').copy(bytes);
  Buffer.from('\n%%EOF\n', 'ascii').copy(bytes, bytes.length - 7);

  assert.deepEqual(Object.keys(fixture).sort(), [
    'byteSize', 'displayName', 'mimeType', 'multipartPartSize', 'partCount',
    'schemaVersion', 'sha256', 'terminalEofWindowBytes',
  ]);
  assert.equal(fixture.byteSize, expectedSize);
  assert.equal(fixture.multipartPartSize, 5 * 1024 * 1024);
  assert.equal(fixture.partCount, 2);
  assert.equal(fixture.terminalEofWindowBytes, 1024);
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), fixture.sha256);
  assert.doesNotMatch(raw, /base64|data:application\/pdf|"(?:bytes|content|payload)"/i);
  assert.match(seam, /new File\(Paths\.cache, PDF_FIXTURE_FILE\)/);
  assert.match(context, /pickOwnedPdfDocument: createDevelopmentE2ePdfDocumentFixture/);
  assert.match(composition, /this\.dependencies\.pickOwnedPdfDocument \?\? pickOwnedPdfDocument/);
  assert.doesNotMatch(composition, /createDevelopmentE2ePdfDocumentFixture/);

  const tracked = execFileSync('git', ['ls-files', 'e2e/fixtures'], { cwd: root, encoding: 'utf8' })
    .trim().split('\n').filter(Boolean);
  assert.ok(tracked.every((entry) => entry.endsWith('.json')), tracked.join(','));
  const fixtures = fs.readdirSync(path.join(root, 'e2e/fixtures'));
  assert.ok(fixtures.includes('multipart-pdf-v1.json'));
  assert.ok(fixtures.every((entry) => entry.endsWith('.json')), fixtures.join(','));
});

test('part-two fault and Android push control stay exact, persistent and production-validated', () => {
  const seam = read('src/e2e/developmentE2e.ts');
  const delivery = read('src/delivery/DeliveryBridge.tsx');
  assert.match(seam, /Paths\.document, MULTIPART_PART_TWO_FAULT_FILE/);
  assert.match(seam, /original\.origin !== attachmentOrigin\.origin/);
  assert.match(seam, /original\.searchParams\.get\('part'\) !== '2'/);
  assert.match(seam, /requestMethod\(input, init\) !== 'PUT'/);
  assert.match(seam, /content-type.*application\/pdf/s);
  assert.match(seam, /platform !== 'android'/);
  assert.match(seam, /NERYTH_DISPOSABLE_ANDROID_PUSH_CONTROL/);
  assert.match(delivery, /parseDevelopmentE2ePushControl/);
  assert.match(delivery, /dispatchDirectPushPayload\(control\.payload, onDirectPushPayload\)/);
  assert.doesNotMatch(seam, /globalThis\.fetch\s*=/);
});

test('tracked store configuration never weakens ATS for the simulator lane', () => {
  const app = JSON.parse(read('app.json')).expo;
  assert.equal(app.ios.infoPlist.NSAppTransportSecurity.NSAllowsArbitraryLoads, false);
  assert.equal(app.ios.infoPlist.NSAppTransportSecurity.NSAllowsLocalNetworking, false);
});

test('Metro resolves the inert E2E stub unless an exact platform-bound embedded build conjunction is present', () => {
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
  assert.match(verifier, /\['ios', 'android'\]/);
});

test('production export verifier rejects every development control or fixture marker', () => {
  const verifier = require(path.join(root, 'scripts/verify-e2e-release-boundary.cjs'));
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-e2e-boundary-contract-'));
  try {
    fs.writeFileSync(path.join(output, 'bundle.js'), 'production');
    assert.doesNotThrow(() => verifier.verifyProductionExportArtifacts(output));
    for (const marker of verifier.PROHIBITED_E2E_MARKERS) {
      fs.writeFileSync(path.join(output, 'bundle.js'), `production:${marker}`);
      assert.throws(() => verifier.verifyProductionExportArtifacts(output), /disabled E2E marker/);
    }
    fs.writeFileSync(path.join(output, 'bundle.js'), 'production');
    fs.writeFileSync(path.join(output, 'multipart-pdf-v1.json'), '{}');
    assert.throws(() => verifier.verifyProductionExportArtifacts(output), /disabled E2E marker/);
  } finally {
    fs.rmSync(output, { recursive: true, force: true });
  }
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


test('Metro iOS embedded boundary rejects missing controls and cross-platform private sentinels', () => {
  const decide = require(path.join(root, 'metro.config.cjs')).__nerythShouldResolveDisposableE2e;
  const shared = {
    EXPO_PUBLIC_NERYTH_E2E_SENTINEL: 'NERYTH_DISPOSABLE_MOBILE_E2E',
    EXPO_PUBLIC_NERYTH_E2E_SIMULATOR_UNLOCK: 'NERYTH_DISPOSABLE_SIMULATOR_UNLOCK',
  };
  const controls = {
    android: {
      EXPO_PUBLIC_NERYTH_ANDROID_E2E_EMBEDDED_DEBUG: 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_DEBUG',
      NERYTH_MOBILE_E2E_ANDROID_BUNDLE_SENTINEL: 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE_BUILD',
    },
    ios: {
      EXPO_PUBLIC_NERYTH_IOS_E2E_EMBEDDED_DEBUG: 'NERYTH_DISPOSABLE_IOS_EMBEDDED_DEBUG',
      NERYTH_MOBILE_E2E_IOS_BUNDLE_SENTINEL: 'NERYTH_DISPOSABLE_IOS_EMBEDDED_BUNDLE_BUILD',
    },
  };
  for (const platform of ['ios', 'android']) {
    const other = platform === 'ios' ? 'android' : 'ios';
    const check = (env, target = platform) => decide({ dev: false, moduleName: '@/e2e/developmentE2e', platform: target, env });
    const exact = { ...shared, ...controls[platform] };
    assert.equal(check(exact), true);
    assert.equal(check(exact, other), false);
    assert.equal(check(exact, 'web'), false);
    for (const key of Object.keys(exact)) {
      for (const invalid of ['', 'wrong', undefined]) {
        assert.equal(check({ ...exact, ...controls[other], [key]: invalid }), false, `${platform}:${key}`);
      }
    }
  }
});

test('production export environment defeats ambient own-platform build permission', () => {
  const verifier = require(path.join(root, 'scripts/verify-e2e-release-boundary.cjs'));
  const decide = require(path.join(root, 'metro.config.cjs')).__nerythShouldResolveDisposableE2e;
  const ambient = {
    NERYTH_MOBILE_E2E_ANDROID_BUNDLE_SENTINEL: 'NERYTH_DISPOSABLE_ANDROID_EMBEDDED_BUNDLE_BUILD',
    NERYTH_MOBILE_E2E_IOS_BUNDLE_SENTINEL: 'NERYTH_DISPOSABLE_IOS_EMBEDDED_BUNDLE_BUILD',
  };
  for (const platform of ['ios', 'android']) {
    const env = verifier.productionExportEnvironment(platform, ambient);
    const own = `NERYTH_MOBILE_E2E_${platform.toUpperCase()}_BUNDLE_SENTINEL`;
    const other = `NERYTH_MOBILE_E2E_${platform === 'ios' ? 'ANDROID' : 'IOS'}_BUNDLE_SENTINEL`;
    assert.equal(env[own], 'NERYTH_PRODUCTION_E2E_MUST_REMAIN_DISABLED');
    assert.equal(env[other], ambient[other]);
    assert.equal(decide({ dev: false, platform, moduleName: '@/e2e/developmentE2e', env }), false);
  }
  assert.throws(() => verifier.productionExportEnvironment('web', ambient), /platform is invalid/);
});


test('production artifact scanner rejects the private disposable evidence journal marker', () => {
  const verifier = require(path.join(root, 'scripts/verify-e2e-release-boundary.cjs'));
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-evidence-boundary-'));
  try {
    fs.writeFileSync(path.join(output, 'bundle.js'), 'neryth-disposable-evidence-diagnostics-v1.json');
    assert.throws(() => verifier.verifyProductionExportArtifacts(output), /disabled E2E marker/);
    assert.doesNotMatch(read('src/e2e/developmentE2e.disabled.ts'), /neryth-disposable-evidence-diagnostics-v1/);
    assert.match(read('src/e2e/developmentE2e.disabled.ts'), /recordDevelopmentE2eEvidenceDiagnostic/);
  } finally { fs.rmSync(output, { recursive: true, force: true }); }
});


test('production artifact scanner rejects the disposable sync journal marker', () => {
  const verifier = require(path.join(root, 'scripts/verify-e2e-release-boundary.cjs'));
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-sync-boundary-'));
  try {
    fs.writeFileSync(path.join(output, 'bundle.js'), 'neryth-disposable-sync-progress-v1.json');
    assert.throws(() => verifier.verifyProductionExportArtifacts(output), /disabled E2E marker/);
    assert.doesNotMatch(read('src/e2e/developmentE2e.disabled.ts'), /neryth-disposable-sync-progress-v1/);
    assert.match(read('src/e2e/developmentE2e.disabled.ts'), /recordDevelopmentE2eSyncProgress/);
  } finally { fs.rmSync(output, { recursive: true, force: true }); }
});

test('production artifact scanner rejects the disposable fetch journal marker', () => {
  const verifier = require(path.join(root, 'scripts/verify-e2e-release-boundary.cjs'));
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-sync-boundary-'));
  try {
    fs.writeFileSync(path.join(output, 'bundle.js'), 'neryth-disposable-fetch-diagnostics-v1.json');
    assert.throws(() => verifier.verifyProductionExportArtifacts(output), /disabled E2E marker/);
    assert.doesNotMatch(read('src/e2e/developmentE2e.disabled.ts'), /neryth-disposable-fetch-diagnostics-v1/);
    assert.match(read('src/e2e/developmentE2e.disabled.ts'), /recordDevelopmentE2eSyncProgress/);
  } finally { fs.rmSync(output, { recursive: true, force: true }); }
});

test('production artifact scanner rejects the disposable settings journal marker', () => {
  const verifier = require(path.join(root, 'scripts/verify-e2e-release-boundary.cjs'));
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-settings-boundary-'));
  try {
    fs.writeFileSync(path.join(output, 'bundle.js'), 'neryth-disposable-settings-diagnostics-v1.json');
    assert.throws(() => verifier.verifyProductionExportArtifacts(output), /disabled E2E marker/);
    assert.doesNotMatch(read('src/e2e/developmentE2e.disabled.ts'), /neryth-disposable-settings-diagnostics-v1/);
  } finally { fs.rmSync(output, { recursive: true, force: true }); }
});
