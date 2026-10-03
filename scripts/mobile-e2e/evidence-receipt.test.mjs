import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { redactEvidenceFile, redactEvidence } from './redact-evidence.mjs';

import {
  assertCleanRepository,
  CLEANUP_STATUS_KEYS,
  captureSourceInventory,
  isConsumedSourcePath,
  createReceipt,
  finalizeScopeVerification,
  validateReceipt,
  validateConflictInjection,
  verifySourceInventory,
  writePostgresRaceSummary,
  writeMaestroJunitSummary,
  writeMaestroJunitCleanupSummary,
  NATIVE_MAESTRO_STAGES,
  FIXTURE_ZERO_COUNT_KEYS,
  ANDROID_PACKAGE_PROVENANCE,
  captureAndroidPackageProvenance,
  verifyAndroidPackageProvenance,
  validateAndroidTemplateProvenance,
} from './evidence-receipt.mjs';

test('current locked CNG producer round-trips through redaction and receipt validation', () => {
  const repository = fs.realpathSync(new URL('../..', import.meta.url));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-cng-roundtrip-'));
  try {
    const produced = execFileSync(process.execPath, [
      path.join(repository, 'scripts/mobile-e2e/android-build-template-provenance.mjs'), repository,
    ]);
    const raw = path.join(root, 'android-build-template-provenance.json');
    const redacted = path.join(root, 'redacted.json');
    fs.writeFileSync(raw, produced, { flag: 'wx', mode: 0o600 });
    assert.doesNotThrow(() => redactEvidenceFile(raw, redacted));
    assert.deepEqual(validateAndroidTemplateProvenance(redacted), JSON.parse(produced));
    const stale = { ...JSON.parse(produced), expoVersion: '57.0.19' };
    fs.writeFileSync(raw, JSON.stringify(stale));
    assert.throws(() => redactEvidenceFile(raw, path.join(root, 'stale.json')), /exact locked CNG boundary/u);
    assert.throws(() => validateAndroidTemplateProvenance(raw), /exact locked CNG result/u);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('source registry covers complete Task8C inputs and excludes generated or secret-bearing trees', () => {
  for (const required of [
    'backend/src/__tests__/integration/mobile-sync-hostile.postgres.test.ts',
    'backend/src/__tests__/integration/mobileSyncHostileTestSupport.ts',
    'backend/src/services/mobileSyncProcessor.ts',
    'backend/src/services/mobileSyncProcessor.test.ts',
    'backend/vitest.config.ts',
    'mobile/src/sync/trustedClock.ts',
    'mobile/tests/kernel/trusted-clock.test.ts',
    'mobile/app.config.js',
    'mobile/patches/expo-screen-capture+57.0.3.patch',
    'scripts/lib/run-bounded-command.sh',
  ]) assert.equal(isConsumedSourcePath(required), true, `missing consumed source: ${required}`);
  for (const excluded of [
    'backend/.env', 'backend/security-verification-results.json', 'backend/dist/index.js',
    'mobile/.env', 'mobile/README.md', 'mobile/ios/Neryth/AppDelegate.swift',
    'mobile/node_modules/expo/package.json', 'reports/native-e2e.json',
  ]) assert.equal(isConsumedSourcePath(excluded), false, `unsafe source registry entry: ${excluded}`);
});

test('Android package provenance binds lock, installed manifest/native bytes and patch bytes', () => {
  const repository = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-package-provenance-'));
  try {
    for (const relativePath of [
      'mobile/package-lock.json',
      'mobile/patches/expo-screen-capture+57.0.3.patch',
      ...ANDROID_PACKAGE_PROVENANCE.package.installed.map(({ relativePath: file }) => file),
    ]) {
      const target = path.join(root, relativePath);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      fs.copyFileSync(path.join(repository, relativePath), target);
    }
    const output = path.join(root, 'android-package-provenance.json');
    const captured = captureAndroidPackageProvenance({ repository: root, output });
    assert.deepEqual(captured, ANDROID_PACKAGE_PROVENANCE);
    assert.deepEqual(
      verifyAndroidPackageProvenance({ repository: root, provenance: output }),
      ANDROID_PACKAGE_PROVENANCE,
    );
    for (const required of [
      'mobile/node_modules/expo-screen-capture/android/build.gradle',
      'mobile/node_modules/expo-screen-capture/android/src/main/AndroidManifest.xml',
      'mobile/node_modules/expo-screen-capture/android/src/main/java/expo/modules/screencapture/ScreenCaptureModule.kt',
      'mobile/node_modules/expo-screen-capture/expo-module.config.json',
      'mobile/node_modules/expo-screen-capture/build/ScreenCapture.js',
      'mobile/node_modules/expo-screen-capture/src/ScreenCapture.ts',
      'mobile/node_modules/expo-screen-capture/local-maven-repo/host/exp/exponent/expo.modules.screencapture/57.0.3/expo.modules.screencapture-57.0.3.aar',
    ]) assert.ok(captured.package.installed.some(({ relativePath }) => relativePath === required), `missing package input: ${required}`);
    const rootExecutable = path.join(root, 'mobile/node_modules/expo-screen-capture/react-native.config.js');
    fs.writeFileSync(rootExecutable, 'module.exports = {}\n');
    assert.throws(
      () => verifyAndroidPackageProvenance({ repository: root, provenance: output }),
      /root executable input is not allowed/,
    );
    fs.rmSync(rootExecutable);
    const extra = path.join(root, 'mobile/node_modules/expo-screen-capture/android/src/main/Unexpected.kt');
    fs.writeFileSync(extra, 'package drift\n');
    assert.throws(
      () => captureAndroidPackageProvenance({ repository: root, output: path.join(root, 'extra.json') }),
      /exact patched result/,
    );
    fs.rmSync(extra);
    const symlink = path.join(root, 'mobile/node_modules/expo-screen-capture/android/src/main/UnexpectedLink.kt');
    fs.symlinkSync('AndroidManifest.xml', symlink);
    assert.throws(
      () => captureAndroidPackageProvenance({ repository: root, output: path.join(root, 'symlink.json') }),
      /unsafe/,
    );
    fs.rmSync(symlink);
    fs.appendFileSync(path.join(root, ANDROID_PACKAGE_PROVENANCE.package.installed[1].relativePath), '\n');
    assert.throws(
      () => verifyAndroidPackageProvenance({ repository: root, provenance: output }),
      /changed after provenance capture/,
    );
    assert.throws(
      () => captureAndroidPackageProvenance({ repository: root, output: path.join(root, 'drift.json') }),
      /exact patched result/,
    );
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(value) { return crypto.createHash('sha256').update(value).digest('hex'); }

const fixtureSourceHash = 'e'.repeat(64);
const runConfig = (nativePlatform = null, deviceProfile = null) => ({
  schemaVersion: 1,
  runNonce: 'a'.repeat(32),
  commit: 'b'.repeat(40),
  tree: 'c'.repeat(40),
  databaseName: 'neryth_mobile_push_race_aaaaaaaaaaaa',
  uploadHostname: '[REDACTED_UPLOAD_HOSTNAME]',
  gatewayPort: 43001,
  backendPort: 43002,
  apiOrigin: 'https://127.0.0.1:43001/',
  nativePlatform,
  deviceProfile,
});
const expectedScenario = (operations, batches, recovery = 0, review = 0) => ({
  companyId: '[REDACTED_ID:company]', principalId: '[REDACTED_ID:principal]',
  facilityId: '[REDACTED_ID:facility]', workOrderId: '[REDACTED_ID:work]',
  assetId: '[REDACTED_ID:asset]', checklistItemIds: [], completedBatchCount: batches,
  operationSet: Array.from({ length: operations }, (_value, index) => ({
    entityId: `[REDACTED_ID:entity-${index}]`, operationType: `OP_${index}`, status: 'APPLIED', errorCode: null,
  })),
  receiptSet: {
    recovery: Array.from({ length: recovery }, (_value, index) => ({
      originalOperationId: `original-${index}`, successorOperationId: null, action: 'RETRY', outcome: 'RECOVERED',
    })),
    review: Array.from({ length: review }, () => ({
      workOrderId: '[REDACTED_ID:work]', maintenanceRecordId: '[REDACTED_ID:record]',
      command: 'APPROVE', reviewStatus: 'APPROVED', expectedVersion: 7,
    })),
  },
});

function receiptManifest() {
  return {
    schemaVersion: 2,
    redaction: { policy: 'FIXTURE_MANIFEST_V2', sourceSha256: fixtureSourceHash },
    fixture: { scenarios: {
      multipartConflict: {
        workOrderId: '[REDACTED_ID:work]', expectedVersion: 1, injectedVersion: 2,
      },
      nativeVerification: {
        baseline: expectedScenario(7, 3),
        multipartConflict: expectedScenario(1, 1),
        approval: expectedScenario(0, 0, 0, 1),
      },
    } },
  };
}

function nativeDatabase(status = 'PASS', digest = 'd'.repeat(64)) {
  const operationIds = Array.from({ length: 7 }, (_value, index) => `durable-operation-${index + 1}`);
  return {
    schemaVersion: 2, status,
    fixture: { schemaVersion: 2, manifestSha256: fixtureSourceHash },
    scenarios: {
      baseline: {
        schemaVersion: 1, status, batches: { completed: 3 },
        operations: { applied: 7, uniqueMutations: 7 }, checklist: { revisions: 3 },
        meter: { reading: 101, appendCount: 1 },
        attachment: { state: 'AVAILABLE', scannerStatus: 'CLEAN', exifPresent: false, sha256: digest },
        audit: {
          applied: 7, changeEvents: 21, distinctChangeOperationIds: 7,
          expectedOperationIds: operationIds, observedOperationIds: operationIds,
          multiplicities: Object.fromEntries(operationIds.map((operationId) => [operationId, 3])),
        },
      },
      multipartConflict: {
        schemaVersion: 1, status: 'PASS', scenario: 'multipartConflict',
        batches: { completed: 1 }, operations: { observed: 1 }, receipts: { recovery: 0, review: 0 },
      },
      approval: {
        schemaVersion: 1, status: 'PASS', scenario: 'approval',
        batches: { completed: 0 }, operations: { observed: 0 }, receipts: { recovery: 0, review: 1 },
      },
    },
  };
}

test('real UUID audit sets survive file redaction and strict receipt creation', () => {
  const state = fixture();
  const rawRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-raw-audit-test-'));
  try {
    addNativeEvidence(state);
    const database = nativeDatabase();
    const ids = Array.from({ length: 7 }, (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`);
    Object.assign(database.scenarios.baseline.audit, {
      expectedOperationIds: ids, observedOperationIds: [...ids],
      multiplicities: Object.fromEntries(ids.map((id) => [id, 3])),
    });
    database.orderedIds = [...ids];
    const unsorted = JSON.parse(redactEvidence(JSON.stringify(database))).scenarios.baseline.audit.expectedOperationIds;
    assert.notDeepEqual(unsorted, [...unsorted].sort(), 'pseudonyms must reproduce the real ordering failure');
    const input = path.join(rawRoot, 'native-db-verification.json');
    const output = path.join(state.root, 'native-db-verification.json');
    fs.writeFileSync(input, JSON.stringify(database), { mode: 0o600 });
    fs.unlinkSync(output);
    redactEvidenceFile(input, output);
    assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')).orderedIds, unsorted);
    assert.equal(createReceipt(state.metadata, state.root, state.receipt).status, 'PASS');
    assert.equal(validateReceipt(state.receipt, state.root, 'b'.repeat(40), true).status, 'PASS');
    for (const mutate of [
      (audit) => { audit.observedOperationIds[0] = audit.observedOperationIds[1]; },
      (audit) => { audit.multiplicities[ids[0]] = 2; },
      (audit) => { delete audit.multiplicities[ids[0]]; },
    ]) {
      const hostile = globalThis.structuredClone(database);
      mutate(hostile.scenarios.baseline.audit);
      fs.writeFileSync(input, JSON.stringify(hostile));
      fs.unlinkSync(output);
      redactEvidenceFile(input, output);
      assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /scenario verification is not exact/);
    }
  } finally {
    fs.rmSync(rawRoot, { recursive: true, force: true });
    fs.rmSync(state.root, { recursive: true, force: true });
  }
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-receipt-'));
  fs.chmodSync(root, 0o700);
  const metadata = path.join(root, 'run-metadata.json');
  const commit = 'b'.repeat(40);
  const tree = 'c'.repeat(40);
  const pgImage = `sha256:${'1'.repeat(64)}`;
  const redisImage = `sha256:${'2'.repeat(64)}`;
  const manifest = path.join(root, 'manifest.json');
  const config = path.join(root, 'config.json');
  fs.writeFileSync(manifest, JSON.stringify(receiptManifest()), { mode: 0o600 });
  fs.writeFileSync(config, JSON.stringify(runConfig()), { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'cleanup.json'), JSON.stringify(Object.fromEntries(
    FIXTURE_ZERO_COUNT_KEYS.map((key) => [key, 0]),
  )), { mode: 0o600 });
  const sourceIdentity = { commit, tree, pgImage, redisImage, files: [] };
  const sourceSha256 = sha256(canonical(sourceIdentity));
  fs.writeFileSync(path.join(root, 'source-inventory.json'), JSON.stringify({
    schemaVersion: 1, ...sourceIdentity, sourceSha256,
  }), { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'postgres-race.json'), JSON.stringify({
    schemaVersion: 1, passed: 6, total: 6, failed: 0, status: 'PASS',
  }), { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'scope-before.json'), '{"decoy":"unchanged"}\n', { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'scope-after.json'), '{"decoy":"unchanged"}\n', { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'verification.json'), JSON.stringify({
    isolation: { unchangedScopeDigest: 'PASS' },
  }), { mode: 0o600 });
  fs.writeFileSync(metadata, JSON.stringify({
    runNonce: 'a'.repeat(32), status: 'PASS', primaryPhase: 'complete', cleanupPhase: 'complete',
    commit, tree, sourceSha256,
    manifestSha256: sha256(fs.readFileSync(manifest)), configSha256: sha256(fs.readFileSync(config)),
    scopeDigestSha256: sha256(fs.readFileSync(path.join(root, 'scope-before.json'))),
    pgImage, redisImage, sourceVerified: true,
    native: { requested: false, platform: null, deviceProfile: null, status: 'NOT_REQUESTED' },
    redactionValidated: true, postgresRace: { passed: 6, total: 6, failed: 0 },
    cleanupStatuses: Object.fromEntries(CLEANUP_STATUS_KEYS.map((key) => [key, 0])),
  }), { mode: 0o600 });
  return { root, metadata, receipt: path.join(root, 'receipt.json') };
}

function addNativeEvidence(state, deviceProfile = 'phone') {
  const simulator = {
    schemaVersion: 2, runNonce: 'a'.repeat(32), deviceProfile: 'phone',
    deviceType: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro',
    udid: 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE',
    name: 'Neryth-Mobile-E2E-phone-aaaaaaaaaaaa', runtime: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
  };
  if (deviceProfile === 'tablet') {
    simulator.deviceProfile = deviceProfile;
    simulator.name = 'Neryth-Mobile-E2E-tablet-aaaaaaaaaaaa';
    simulator.deviceType = 'com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M5-12GB';
  }
  const digest = 'd'.repeat(64);
  fs.writeFileSync(path.join(state.root, 'native-summary.json'), JSON.stringify({
    schemaVersion: 2, status: 'PASS', sourceCommit: 'b'.repeat(40), platform: 'IOS_SIMULATOR', deviceProfile,
    application: { bundleIdentifier: 'com.neryth.cmms', configuration: 'Debug', embeddedBundle: true, binarySha256: digest, jsBundleSha256: digest, privacyManifestSha256: digest },
    simulator, stages: NATIVE_MAESTRO_STAGES.map(([stage, flow]) => ({ stage, flow, status: 'PASS' })),
    accessibility: { fontScale: 2, locales: ['en', 'tr', 'ar'], rtl: true, lightDark: true },
    boundaries: { airplaneModeClaimed: false, biometricAuthenticationClaimed: false, physicalDeviceClaimed: false, storeReleaseClaimed: false, plaintextCameraCacheEmpty: true, transportMarkerCleared: true },
    cameraFixture: { sourceSha256: digest, expectedSanitizedSha256: digest, exifExpected: false },
  }));
  fs.writeFileSync(path.join(state.root, 'native-db-verification.json'), JSON.stringify(nativeDatabase()));
  fs.writeFileSync(path.join(state.root, 'simulator.json'), JSON.stringify(simulator));
  const off = { value: '0', checked: false };
  fs.writeFileSync(path.join(state.root, 'ios-autofill-setup.json'), JSON.stringify({
    schemaVersion: 1, status: 'VERIFIED',
    simulator: Object.fromEntries(['udid', 'name', 'runtime', 'deviceType', 'deviceProfile'].map((key) => [key, simulator[key]])),
    resourceId: 'AutoFillToggle', action: 'ALREADY_OFF', before: off, after: off, afterReopen: off,
    coverage: 'AutoFillOFF', integration: 'PasswordManagerON_UNVERIFIED',
  }));
  for (const stage of ['before', 'after', 'after-reopen']) {
    fs.writeFileSync(path.join(state.root, `ios-autofill-${stage}.json`), JSON.stringify({
      attributes: { 'resource-id': 'AutoFillToggle', value: '0', checked: 'false', enabled: 'true',
        accessibilityText: 'Parolaları ve Geçiş Anahtarlarını Otomatik Doldur',
        bounds: deviceProfile === 'tablet' ? '[350,121][1012,173]' : '[16,151][386,223]' },
      checked: false, enabled: true, children: [],
    }));
  }
  fs.writeFileSync(path.join(state.root, 'ios-autofill-after-reopen.png'), 'png\n');
  fs.writeFileSync(path.join(state.root, 'simulator-cleanup.json'), JSON.stringify({ ...simulator, status: 'DELETED' }));
  fs.writeFileSync(path.join(state.root, 'generated-ios-cleanup.json'), JSON.stringify({ status: 'DELETED' }));
  fs.writeFileSync(path.join(state.root, 'conflict-injection.json'), JSON.stringify({
    schemaVersion: 1, status: 'INJECTED', scenario: 'multipartConflict',
    workOrderId: '[REDACTED_ID:work]', fromVersion: 1, toVersion: 2,
  }));
  fs.writeFileSync(path.join(state.root, 'xcode-build-settings.redacted.log'), 'settings\n');
  fs.writeFileSync(path.join(state.root, 'ios-final.png'), 'png\n');
  for (const [stage, flow] of NATIVE_MAESTRO_STAGES) {
    const xml = path.join(state.root, `maestro-${stage}.xml`);
    fs.writeFileSync(xml, `<testsuites><testsuite name="${flow}" tests="1" failures="0" errors="0" skipped="0"><testcase name="${flow}"/></testsuite></testsuites>\n`);
    writeMaestroJunitSummary(xml, path.join(state.root, `maestro-${stage}-summary.json`), flow);
  }
  const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
  const config = path.join(state.root, 'config.json');
  fs.writeFileSync(config, JSON.stringify(runConfig('IOS_SIMULATOR', deviceProfile)));
  metadata.configSha256 = sha256(fs.readFileSync(config));
  metadata.native = { requested: true, platform: 'IOS_SIMULATOR', deviceProfile, status: 'PASS' };
  fs.writeFileSync(state.metadata, JSON.stringify(metadata));
}

function addAndroidNativeEvidence(state) {
  const digest = 'd'.repeat(64);
  const runNonce = 'a'.repeat(32);
  const port = 5554 + ((Number.parseInt(runNonce.slice(0, 8), 16) % 16) * 2);
  const serial = `emulator-${port}`;
  const avdName = `neryth_e2e_${runNonce}_phone`;
  const runRoot = `/private/tmp/neryth-mobile-e2e.${runNonce}`;
  const avdHome = `${runRoot}/android-avd`;
  const write = (name, value) => fs.writeFileSync(
    path.join(state.root, name),
    typeof value === 'string' ? value : JSON.stringify(value),
    { mode: 0o600 },
  );
  const config = path.join(state.root, 'config.json');
  fs.writeFileSync(config, JSON.stringify(runConfig('ANDROID_EMULATOR', 'phone')));
  write('conflict-injection.json', {
    schemaVersion: 1, status: 'INJECTED', scenario: 'multipartConflict',
    workOrderId: '[REDACTED_ID:work]', fromVersion: 1, toVersion: 2,
  });
  write('android-emulator.json', {
    schemaVersion: 2, runNonce, deviceProfile: 'phone', runRoot, serial, port, avdName, avdHome,
    avdPath: `${avdHome}/${avdName}.avd`,
    sdkRoot: '/opt/homebrew/share/android-commandlinetools',
    adbBinary: '/opt/homebrew/share/android-commandlinetools/platform-tools/adb',
    emulatorBinary: '/opt/homebrew/share/android-commandlinetools/emulator/emulator',
    emulatorPid: 12345, emulatorProcessIdentity: digest, adbServerOwned: false,
  });
  write('android-emulator-cleanup.json', {
    status: 'DELETED', runNonce, deviceProfile: 'phone', serial, avdName, adbServer: 'PRESERVED',
  });
  write('generated-android-cleanup.json', {
    status: 'DELETED', runNonce, relativePath: 'mobile/android',
  });
  write('android-build-template-provenance.json', {
    schemaVersion: 1,
    expoVersion: '57.0.26',
    unmodifiedBytes: 8192,
    unmodifiedSha256: 'a110a28b5fde94f5a971c5cf7bb8d10dabe80f0b909b1e6888e955f8e29ddbe4',
    patchedBytes: 8265,
    patchedSha256: '507b02cfe39324d99194ec4f1b2bff767419300d220857c6928c2b3e7688e136',
  });
  write('android-package-provenance.json', ANDROID_PACKAGE_PROVENANCE);
  write('android-sdk-inventory.json', {
    schemaVersion: 1,
    sdkRoot: '/opt/homebrew/share/android-commandlinetools',
    entries: [
      ['platforms;android-36', '2'],
      ['build-tools;36.0.0', '36.0.0'],
      ['system-images;android-36;google_apis;arm64-v8a', '7'],
      ['ndk;27.1.12297006', '27.1.12297006'],
      ['cmake;3.30.5', '3.30.5'],
    ].map(([packageId, revision]) => ({ packageId, revision, sourcePropertiesSha256: digest })),
  });
  write('android-native-libs-sha256.json', {
    schemaVersion: 1,
    libraries: [{
      path: 'lib/arm64-v8a/libneryth.so', abi: 'arm64-v8a',
      uncompressedSize: 4096, sha256: digest,
    }],
  });
  write('android-debug-manifest.xml', '<manifest package="com.neryth.cmms"><application android:debuggable="true" android:usesCleartextTraffic="false" /></manifest>\n');
  write('android-release-manifest.xml', '<manifest package="com.neryth.cmms"><application android:debuggable="false" android:usesCleartextTraffic="false" /></manifest>\n');
  write('android-debug-network-security.xml', '<network-security-config><base-config cleartextTrafficPermitted="false"><trust-anchors><certificates src="system" /></trust-anchors></base-config><debug-overrides><trust-anchors><certificates src="@raw/neryth_e2e_ca" /></trust-anchors></debug-overrides></network-security-config>\n');
  write('android-release-network-security.xml', '<network-security-config><base-config cleartextTrafficPermitted="false"><trust-anchors><certificates src="system" /></trust-anchors></base-config></network-security-config>\n');
  write('android-adb-reverse.txt', 'tcp:43001 tcp:43001\n');
  write('android-avd-config.ini', 'hw.device.name=pixel_8\n');
  write('android-final.png', 'png\n');
  const caKey = path.join(state.root, 'android-debug-ca.key');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '1',
    '-subj', '/CN=Neryth receipt test CA', '-addext', 'basicConstraints=critical,CA:TRUE',
    '-keyout', caKey, '-out', path.join(state.root, 'android-debug-ca.crt'),
  ], { stdio: 'ignore' });
  fs.rmSync(caKey);
  const caBytes = fs.readFileSync(path.join(state.root, 'android-debug-ca.crt'));
  const caFingerprint = new crypto.X509Certificate(caBytes).fingerprint256.replaceAll(':', '').toLowerCase();
  for (const [stage, flow] of NATIVE_MAESTRO_STAGES) {
    const xml = path.join(state.root, `maestro-${stage}.xml`);
    fs.writeFileSync(xml, `<testsuites><testsuite name="${flow}" tests="1" failures="0" errors="0" skipped="0"><testcase name="${flow}"/></testsuite></testsuites>\n`);
    writeMaestroJunitSummary(xml, path.join(state.root, `maestro-${stage}-summary.json`), flow);
  }
  write('native-db-verification.json', nativeDatabase());
  write('native-summary.json', {
    schemaVersion: 2, status: 'PASS', sourceCommit: 'b'.repeat(40), platform: 'ANDROID_EMULATOR', deviceProfile: 'phone',
    application: {
      package: 'com.neryth.cmms', configuration: 'Debug', embeddedBundle: true,
      nativeAbis: ['arm64-v8a'],
      apkSha256: digest, jsBundleSha256: digest, jsBundleBytes: 4 * 1024 * 1024,
      manifestSha256: sha256(fs.readFileSync(path.join(state.root, 'android-debug-manifest.xml'))),
      networkSecurityConfigSha256: sha256(fs.readFileSync(path.join(state.root, 'android-debug-network-security.xml'))),
      nativeLibrariesInventorySha256: sha256(fs.readFileSync(path.join(state.root, 'android-native-libs-sha256.json'))),
    },
    emulator: {
      serial, name: avdName, port, api: 36, abi: 'arm64-v8a', owned: true, deviceProfile: 'phone',
      configSha256: sha256(fs.readFileSync(path.join(state.root, 'android-avd-config.ini'))),
    },
    toolchain: {
      androidSdkRoot: '/opt/homebrew/share/android-commandlinetools',
      androidSdkInventorySha256: sha256(fs.readFileSync(path.join(state.root, 'android-sdk-inventory.json'))),
      maestro: '2.8.0', javaMajor: 17, node: '22.13.0',
      androidAdbTimeoutSeconds: 30, androidBootTimeoutSeconds: 180, maestroTimeoutSeconds: 900,
      androidTemplateProvenanceSha256: sha256(fs.readFileSync(path.join(state.root, 'android-build-template-provenance.json'))),
    },
    debugTrust: {
      cleartext: false, userCaTrusted: false,
      runCaResourceSha256: sha256(caBytes), runCaFingerprintSha256: caFingerprint,
    },
    releaseBoundary: {
      nonStoreBoundaryOnly: true, releaseCredentialClaimed: false, cleartext: false, debugCaPresent: false,
      manifestSha256: sha256(fs.readFileSync(path.join(state.root, 'android-release-manifest.xml'))),
      networkSecurityConfigSha256: sha256(fs.readFileSync(path.join(state.root, 'android-release-network-security.xml'))),
      jsBundleSha256: digest, apkSha256: digest, aabSha256: digest,
    },
    connectivity: {
      gatewayHost: '127.0.0.1',
      reverseReceiptSha256: sha256(fs.readFileSync(path.join(state.root, 'android-adb-reverse.txt'))),
    },
    cameraFixture: { sourceSha256: digest, expectedSanitizedSha256: digest, exifExpected: false },
    stages: NATIVE_MAESTRO_STAGES.map(([stage, flow]) => ({ stage, flow, status: 'PASS' })),
    accessibility: { fontScale: 2, locales: ['en', 'tr', 'ar'], rtl: true, lightDark: true },
    boundaries: {
      airplaneModeClaimed: false, biometricAuthenticationClaimed: false, physicalCameraClaimed: false,
      physicalDeviceClaimed: false, storeReleaseClaimed: false,
      plaintextCameraCacheEmpty: true, transportMarkerCleared: true,
      finalScreenshotSha256: sha256(fs.readFileSync(path.join(state.root, 'android-final.png'))),
    },
  });
  const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
  metadata.configSha256 = sha256(fs.readFileSync(config));
  metadata.native = { requested: true, platform: 'ANDROID_EMULATOR', deviceProfile: 'phone', status: 'PASS' };
  fs.writeFileSync(state.metadata, JSON.stringify(metadata));
}

function addAndroidCrashAttestation(state) {
  const write = (name, value) => fs.writeFileSync(
    path.join(state.root, name), value, { mode: 0o600 },
  );
  write('maestro-failure-stage.json', JSON.stringify({
    schemaVersion: 1,
    stage: 'offline',
    crashAttestation: {
      schemaVersion: 1,
      status: 'PARTIAL',
      redacted: true,
      applicationPid: 111,
      postFailureApplicationPid: 111,
      pidAttribution: 'PID_BOUND',
      sources: {
        tombstone: { status: 'UNAVAILABLE', artifact: 'android-failure-tombstone.redacted.log' },
        applicationExitInfo: { status: 'CAPTURED', artifact: 'android-failure-application-exit-info.redacted.log' },
        logcat: { status: 'CAPTURED', artifact: 'android-failure-logcat.redacted.log' },
      },
    },
  }));
  write('android-failure-tombstone.redacted.log', 'NERYTH_MOBILE_TOMBSTONE_UNAVAILABLE\n');
  write('android-failure-application-exit-info.redacted.log', 'ApplicationExitInfo: pid=111 package=com.neryth.cmms neryth-test-crash-marker\n');
  write('android-failure-logcat.redacted.log', '111 F DEBUG neryth-test-crash-marker\n');
}

test('Maestro JUnit parser rejects zero-test, errored and text-decoy false greens', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-maestro-junit-'));
  try {
    for (const [name, xml] of [
      ['zero', '<testsuite name="flow" tests="0" failures="0" errors="0" skipped="0"></testsuite>'],
      ['error', '<testsuite name="flow" tests="1" failures="0" errors="1" skipped="0"><testcase name="flow"/></testsuite>'],
      ['decoy', '<testsuite name="flow" tests="1" failures="1" errors="0" skipped="0"><testcase name="flow">failures="0"</testcase></testsuite>'],
      ['failure-node-zero-counter', '<testsuite name="flow" tests="1" failures="0" errors="0" skipped="0"><testcase name="flow"><failure message="boom"/></testcase></testsuite>'],
      ['skipped-node-zero-counter', '<testsuite name="flow" tests="1" failures="0" errors="0" skipped="0"><testcase name="flow"><skipped/></testcase></testsuite>'],
      ['error-node-zero-counter', '<testsuite name="flow" tests="1" failures="0" errors="0" skipped="0"><testcase name="flow"><error>boom</error></testcase></testsuite>'],
      ['suite-name-only', '<testsuite name="flow" tests="1" failures="0" errors="0" skipped="0"><testcase name="different executed testcase"/></testsuite>'],
      ['counter-without-node', '<testsuite name="flow" tests="1" failures="1" errors="0" skipped="0"><testcase name="flow"/></testsuite>'],
    ]) {
      const input = path.join(root, `${name}.xml`);
      fs.writeFileSync(input, xml);
      assert.throws(() => writeMaestroJunitSummary(input, path.join(root, `${name}.json`), 'flow'));
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Maestro JUnit parser binds the expected flow to an actual clean testcase', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-maestro-structural-'));
  try {
    const input = path.join(root, 'pass.xml');
    const output = path.join(root, 'summary.json');
    fs.writeFileSync(input, '<testsuites><testsuite name="container" tests="1" failures="0" errors="0" skipped="0"><testcase name="P0 offline submit"></testcase></testsuite></testsuites>');
    const result = writeMaestroJunitSummary(input, output, 'P0 offline submit');
    assert.equal(result.tests, 1);
    assert.equal(result.status, 'PASS');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('cleanup Maestro JUnit capture records a structurally valid failed flow without a redaction failure', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-maestro-cleanup-'));
  try {
    const cases = [
      ['failure', '<failure message="offline assertion failed"/>'],
      ['error', '<error message="runner error"/>'],
      ['skipped', '<skipped/>'],
    ];
    for (const [kind, resultNode] of cases) {
      const input = path.join(root, `${kind}.xml`);
      const output = path.join(root, `${kind}.json`);
      fs.writeFileSync(input, `<testsuites><testsuite name="container" tests="1" failures="${kind === 'failure' ? 1 : 0}" errors="${kind === 'error' ? 1 : 0}" skipped="${kind === 'skipped' ? 1 : 0}"><testcase name="P0 offline submit">${resultNode}</testcase></testsuite></testsuites>`);
      const result = writeMaestroJunitCleanupSummary(input, output, 'P0 offline submit');
      assert.deepEqual(
        { status: result.status, tests: result.tests, failures: result.failures, errors: result.errors, skipped: result.skipped },
        { status: 'FAILED', tests: 1, failures: kind === 'failure' ? 1 : 0, errors: kind === 'error' ? 1 : 0, skipped: kind === 'skipped' ? 1 : 0 },
      );
      assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')), result);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('cleanup Maestro JUnit capture remains fail-closed for malformed XML and an unbound expected flow', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-maestro-cleanup-invalid-'));
  try {
    const malformed = path.join(root, 'malformed.xml');
    fs.writeFileSync(malformed, '<!DOCTYPE testsuite><testsuite name="container" tests="1" failures="0"><testcase name="P0 offline submit"/></testsuite>');
    assert.throws(
      () => writeMaestroJunitCleanupSummary(malformed, path.join(root, 'malformed.json'), 'P0 offline submit'),
      /declarations or entities/,
    );

    const mismatched = path.join(root, 'mismatched.xml');
    fs.writeFileSync(mismatched, '<testsuites><testsuite name="container" tests="1" failures="1" errors="0" skipped="0"><testcase name="different flow"><failure/></testcase></testsuite></testsuites>');
    assert.throws(
      () => writeMaestroJunitCleanupSummary(mismatched, path.join(root, 'mismatched.json'), 'P0 offline submit'),
      /does not bind the expected executed flow/,
    );
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Maestro JUnit CLI keeps strict PASS mode separate from cleanup diagnostics', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-maestro-cli-'));
  try {
    const input = path.join(root, 'failed.xml');
    const output = path.join(root, 'failed-summary.json');
    fs.writeFileSync(input, '<testsuites><testsuite name="container" tests="1" failures="1" errors="0" skipped="0"><testcase name="P0 offline submit"><failure/></testcase></testsuite></testsuites>');
    const script = path.join(path.dirname(new URL(import.meta.url).pathname), 'evidence-receipt.mjs');
    execFileSync(process.execPath, [
      script, 'maestro-junit-cleanup', '--input', input, '--output', output, '--expected-flow', 'P0 offline submit',
    ], { stdio: 'pipe' });
    assert.equal(JSON.parse(fs.readFileSync(output, 'utf8')).status, 'FAILED');
    assert.throws(
      () => execFileSync(process.execPath, [
        script, 'maestro-junit', '--input', input, '--output', path.join(root, 'strict-summary.json'), '--expected-flow', 'P0 offline submit',
      ], { stdio: 'pipe' }),
      /status|failed|errored|skipped/i,
    );
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Maestro JUnit parser accepts Maestro 2.8 omitted zero errors and skipped counters', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-maestro-v28-'));
  try {
    const input = path.join(root, 'pass.xml');
    const output = path.join(root, 'summary.json');
    fs.writeFileSync(input, '<testsuites><testsuite name="Test Suite" tests="1" failures="0"><testcase name="P0 offline submit"></testcase></testsuite></testsuites>');
    const result = writeMaestroJunitSummary(input, output, 'P0 offline submit');
    assert.deepEqual(
      { tests: result.tests, failures: result.failures, errors: result.errors, skipped: result.skipped },
      { tests: 1, failures: 0, errors: 0, skipped: 0 },
    );
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('canonical receipt binds all artifacts and exact source commit', () => {
  const state = fixture();
  try {
    createReceipt(state.metadata, state.root, state.receipt);
    assert.equal(validateReceipt(state.receipt, state.root, 'b'.repeat(40), true).status, 'PASS');
    fs.appendFileSync(path.join(state.root, 'verification.json'), 'tampered');
    assert.throws(() => validateReceipt(state.receipt, state.root, 'b'.repeat(40), true), /hashes/);
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('receipt accepts the bounded diagnostic lane but rejects an unknown artifact name', () => {
  const state = fixture();
  const diagnosticArtifacts = [
    'backend.redacted.log', 'gateway.redacted.log', 'cleanup.json', 'process-identity.json',
    'simulator.json', 'simulator-cleanup.json', 'generated-ios-cleanup.json',
    'xcode-build-settings.redacted.log', 'xcode-package-resolution.redacted.log', 'xcodebuild-tail.redacted.log',
    'simulator-signing.redacted.log',
    'ios-autofill-setup.redacted.log', 'ios-autofill-setup.json',
    'ios-autofill-before.json', 'ios-autofill-after.json',
    'ios-autofill-after-reopen.json', 'ios-autofill-after-reopen.png',
    'maestro-offline.xml', 'maestro-relaunch.xml', 'maestro-reconnect.xml',
    'maestro-offline-summary.json', 'maestro-relaunch-summary.json', 'maestro-reconnect-summary.json',
    'maestro-offline.redacted.log', 'maestro-relaunch.redacted.log', 'maestro-reconnect.redacted.log',
    'prebuild.redacted.log', 'pods.redacted.log', 'ios-final.png',
    'android-emulator.json', 'android-emulator-cleanup.json', 'generated-android-cleanup.json',
    'android-build-template-provenance.json', 'android-sdk-inventory.json',
    'android-debug-manifest.xml', 'android-native-libs-sha256.json',
    'android-adb-reverse.txt', 'android-debug-network-security.xml',
  ];
  try {
    for (const name of diagnosticArtifacts) {
      if (name !== 'cleanup.json') fs.writeFileSync(path.join(state.root, name), 'bounded evidence\n');
    }
    assert.equal(fs.readdirSync(state.root).length, 46);
    createReceipt(state.metadata, state.root, state.receipt);
    fs.rmSync(state.receipt);
    fs.writeFileSync(path.join(state.root, 'unexpected-runner-output.log'), 'not registered\n');
    assert.throws(
      () => createReceipt(state.metadata, state.root, state.receipt),
      /not registered|unsafe|too large/,
    );
    fs.rmSync(path.join(state.root, 'unexpected-runner-output.log'));
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('native receipt binds app, simulator, Maestro, database convergence and owned cleanup evidence', () => {
  const state = fixture();
  try {
    addNativeEvidence(state);
    createReceipt(state.metadata, state.root, state.receipt);
    assert.equal(validateReceipt(state.receipt, state.root, 'b'.repeat(40), true).native.status, 'PASS');
    const database = JSON.parse(fs.readFileSync(path.join(state.root, 'native-db-verification.json'), 'utf8'));
    database.scenarios.baseline.operations.uniqueMutations = 6;
    fs.writeFileSync(path.join(state.root, 'native-db-verification.json'), JSON.stringify(database));
    assert.throws(() => validateReceipt(state.receipt, state.root, 'b'.repeat(40), true), /hashes|Native receipt/);
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('tablet native receipt round-trips exact Settings evidence without claiming password-manager integration', () => {
  const state = fixture();
  try {
    addNativeEvidence(state, 'tablet');
    for (const name of ['native-summary.json', 'simulator.json', 'simulator-cleanup.json',
      'ios-autofill-setup.json', 'ios-autofill-before.json',
      'ios-autofill-after.json', 'ios-autofill-after-reopen.json']) {
      const file = path.join(state.root, name);
      const redacted = `${file}.redacted.tmp`;
      redactEvidenceFile(file, redacted);
      fs.renameSync(redacted, file);
    }
    createReceipt(state.metadata, state.root, state.receipt);
    const receipt = validateReceipt(state.receipt, state.root, 'b'.repeat(40), true);
    assert.equal(receipt.deviceProfile, 'tablet');
    assert.equal(receipt.native.status, 'PASS');
    const setup = JSON.parse(fs.readFileSync(path.join(state.root, 'ios-autofill-setup.json'), 'utf8'));
    assert.equal(setup.coverage, 'AutoFillOFF');
    assert.equal(setup.integration, 'PasswordManagerON_UNVERIFIED');
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('iOS PASS cannot rehash missing or inconsistent AutoFill setup into valid coverage', () => {
  for (const deviceProfile of ['phone', 'tablet']) {
    for (const mutate of [
      (state) => fs.rmSync(path.join(state.root, 'ios-autofill-after-reopen.json')),
      (state) => {
        const file = path.join(state.root, 'ios-autofill-setup.json');
        const value = JSON.parse(fs.readFileSync(file, 'utf8'));
        value.integration = 'PasswordManagerON_VERIFIED';
        fs.writeFileSync(file, JSON.stringify(value));
      },
      (state) => {
        const file = path.join(state.root, 'ios-autofill-setup.json');
        const value = JSON.parse(fs.readFileSync(file, 'utf8'));
        value.simulator.udid = 'BBBBBBBB-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
        fs.writeFileSync(file, JSON.stringify(value));
      },
      (state) => {
        const file = path.join(state.root, 'ios-autofill-after-reopen.json');
        const value = JSON.parse(fs.readFileSync(file, 'utf8'));
        value.attributes.value = '1'; value.attributes.checked = 'true'; value.checked = true;
        fs.writeFileSync(file, JSON.stringify(value));
      },
    ]) {
      const state = fixture();
      try {
        addNativeEvidence(state, deviceProfile); mutate(state);
        // Receipt creation would hash these current bytes; semantic validation
        // must still reject missing evidence, another device or reopened ON.
        assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /AUTOFILL|missing required/i);
      } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
    }
  }
});

test('native receipt rejects self-consistent profile, stage, scenario, cleanup and claim tampering', () => {
  const state = fixture();
  try {
    addNativeEvidence(state);
    createReceipt(state.metadata, state.root, state.receipt);
    const original = JSON.parse(fs.readFileSync(state.receipt, 'utf8'));
    for (const mutate of [
      (hostile) => { hostile.deviceProfile = 'tablet'; },
      (hostile) => { hostile.stages.reverse(); },
      (hostile) => { hostile.scenarioVerification.expected.baseline.operations += 1; },
      (hostile) => { hostile.fixtureCleanup.cleanup = 'FAILED'; },
      (hostile) => { hostile.claims.physicalDevice = true; },
      (hostile) => { hostile.postgresRace.shadow = true; },
    ]) {
      const hostile = globalThis.structuredClone(original);
      mutate(hostile);
      const body = { ...hostile };
      delete body.receiptSha256;
      hostile.receiptSha256 = sha256(canonical(body));
      fs.writeFileSync(state.receipt, JSON.stringify(hostile));
      assert.throws(
        () => validateReceipt(state.receipt, state.root, 'b'.repeat(40), true),
        /profile|stage|scenario|cleanup|claim|PostgreSQL/i,
      );
    }
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('native receipt rejects nonce drift, arbitrary cleanup projections and shadow claim fields', () => {
  for (const mutate of [
    (state) => {
      const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
      metadata.runNonce = 'f'.repeat(32);
      fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    },
    (state) => {
      fs.writeFileSync(path.join(state.root, 'cleanup.json'), JSON.stringify(Object.fromEntries(
        Array.from({ length: 24 }, (_value, index) => [`model${index}`, 0]),
      )));
    },
    (state) => {
      const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
      metadata.physicalDeviceClaimed = true;
      fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    },
    (state) => {
      const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
      metadata.postgresRace.shadow = true;
      fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    },
  ]) {
    const state = fixture();
    try {
      addNativeEvidence(state);
      mutate(state);
      assert.throws(() => createReceipt(state.metadata, state.root, state.receipt));
    } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
  }

  const state = fixture();
  try {
    addNativeEvidence(state);
    createReceipt(state.metadata, state.root, state.receipt);
    const hostile = JSON.parse(fs.readFileSync(state.receipt, 'utf8'));
    hostile.storeReleaseClaimed = true;
    const body = { ...hostile };
    delete body.receiptSha256;
    hostile.receiptSha256 = sha256(canonical(body));
    fs.writeFileSync(state.receipt, JSON.stringify(hostile));
    assert.throws(() => validateReceipt(state.receipt, state.root, 'b'.repeat(40), true));
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('fixture cleanup accepts only the exact zero-count model projection', () => {
  const mutations = [
    ...FIXTURE_ZERO_COUNT_KEYS.map((missingKey) => (counts) => { delete counts[missingKey]; }),
    (counts) => { counts.unknownModel = 0; },
    (counts) => { counts.companies = 1; },
  ];
  for (const mutate of mutations) {
    const state = fixture();
    try {
      const cleanupPath = path.join(state.root, 'cleanup.json');
      const counts = JSON.parse(fs.readFileSync(cleanupPath, 'utf8'));
      mutate(counts);
      fs.writeFileSync(cleanupPath, JSON.stringify(counts));
      assert.throws(
        () => createReceipt(state.metadata, state.root, state.receipt),
        /authoritative release contract/,
      );
    } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
  }
});

test('conflict injection binds exact scenario identity, versions and key set', () => {
  const state = fixture();
  try {
    const manifestPath = path.join(state.root, 'manifest.json');
    const inputPath = path.join(state.root, 'conflict-injection.json');
    const valid = {
      schemaVersion: 1, status: 'INJECTED', scenario: 'multipartConflict',
      workOrderId: '[REDACTED_ID:work]', fromVersion: 1, toVersion: 2,
    };
    fs.writeFileSync(inputPath, JSON.stringify(valid));
    assert.deepEqual(validateConflictInjection(inputPath, manifestPath), valid);
    for (const mutate of [
      (value) => { value.workOrderId = '[REDACTED_ID:foreign]'; },
      (value) => { value.fromVersion = 9; },
      (value) => { value.toVersion = 9; },
      (value) => { value.extra = true; },
    ]) {
      const hostile = globalThis.structuredClone(valid);
      mutate(hostile);
      fs.writeFileSync(inputPath, JSON.stringify(hostile));
      assert.throws(() => validateConflictInjection(inputPath, manifestPath));
    }
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('Android receipt rejects arbitrary package hashes without retained package-derived scan evidence', () => {
  const state = fixture();
  try {
    addAndroidNativeEvidence(state);
    assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /android-(?:debug|release)-scan|package/i);
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('receipt rejects missing AAB evidence and preserves the full bounded release pair for validation', () => {
  const state = fixture();
  try {
    fs.writeFileSync(path.join(state.root, 'android-release-scan.json'), '{}');
    fs.writeFileSync(path.join(state.root, 'neryth-release-boundary.apk'), 'PK');
    assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /incomplete/);
    fs.writeFileSync(path.join(state.root, 'neryth-release-boundary.aab'), 'PK');
    fs.truncateSync(path.join(state.root, 'neryth-release-boundary.apk'), (192 * 1024 * 1024) + 1);
    assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /bounded size/);
    fs.truncateSync(path.join(state.root, 'neryth-release-boundary.apk'), 192 * 1024 * 1024);
    fs.truncateSync(path.join(state.root, 'neryth-release-boundary.aab'), 112 * 1024 * 1024);
    assert.throws(
      () => createReceipt(state.metadata, state.root, state.receipt),
      (error) => {
        assert.doesNotMatch(error.message, /aggregate size/);
        return true;
      },
    );
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('receipt requires complete bounded Debug bundle evidence before native validation', () => {
  const state = fixture();
  try {
    fs.writeFileSync(path.join(state.root, 'android-debug-scan.json'), '{}');
    fs.writeFileSync(path.join(state.root, 'neryth-debug.apk'), 'PK');
    assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /incomplete/);
    fs.writeFileSync(path.join(state.root, 'index.android.bundle'), 'bundle');
    fs.truncateSync(path.join(state.root, 'index.android.bundle'), (32 * 1024 * 1024) + 1);
    assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /bounded size/);
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('failed Android receipt binds pre-AVD ABSENT cleanup and forbids it for PASS', () => {
  const state = fixture();
  try {
    const runNonce = 'a'.repeat(32);
    const port = 5554 + ((Number.parseInt(runNonce.slice(0, 8), 16) % 16) * 2);
    const config = path.join(state.root, 'config.json');
    fs.writeFileSync(config, JSON.stringify(runConfig('ANDROID_EMULATOR', 'phone')));
    fs.writeFileSync(path.join(state.root, 'android-emulator-cleanup.json'), JSON.stringify({
      status: 'ABSENT', runNonce,
      deviceProfile: 'phone',
      avdName: `neryth_e2e_${runNonce}_phone`, serial: `emulator-${port}`,
      adbServer: 'NOT_STARTED',
    }));
    const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
    metadata.status = 'FAILED';
    metadata.primaryPhase = 'native-device';
    metadata.configSha256 = sha256(fs.readFileSync(config));
    metadata.native = { requested: true, platform: 'ANDROID_EMULATOR', deviceProfile: 'phone', status: 'FAILED' };
    fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    createReceipt(state.metadata, state.root, state.receipt);
    assert.equal(validateReceipt(state.receipt, state.root, 'b'.repeat(40)).status, 'FAILED');

    fs.rmSync(state.receipt);
    metadata.status = 'PASS';
    metadata.primaryPhase = 'complete';
    metadata.native.status = 'PASS';
    fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    assert.throws(
      () => createReceipt(state.metadata, state.root, state.receipt),
      /ABSENT Android cleanup evidence is forbidden/,
    );
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('FAILED Android Maestro receipt binds redacted tombstone, ApplicationExitInfo and logcat attestation', () => {
  const state = fixture();
  try {
    addAndroidNativeEvidence(state);
    addAndroidCrashAttestation(state);
    const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
    metadata.status = 'FAILED';
    metadata.primaryPhase = 'native-maestro';
    metadata.native.status = 'FAILED';
    fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    createReceipt(state.metadata, state.root, state.receipt);
    const receipt = validateReceipt(state.receipt, state.root, 'b'.repeat(40));
    assert.equal(receipt.crashAttestation.status, 'PARTIAL');
    assert.equal(receipt.crashAttestation.sources.tombstone.status, 'UNAVAILABLE');
    assert.equal(receipt.crashAttestation.sources.applicationExitInfo.status, 'CAPTURED');
    assert.equal(receipt.crashAttestation.sources.logcat.status, 'CAPTURED');

    fs.rmSync(path.join(state.root, 'android-failure-application-exit-info.redacted.log'));
    assert.throws(
      () => validateReceipt(state.receipt, state.root, 'b'.repeat(40)),
      /Required native receipt artifact|crash attestation|hashes/,
    );
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('late Android failure retains all ten flow artifacts without becoming a PASS receipt', () => {
  const state = fixture();
  try {
    addAndroidNativeEvidence(state);
    for (const [stage] of NATIVE_MAESTRO_STAGES) {
      fs.writeFileSync(path.join(state.root, `maestro-${stage}.redacted.log`), 'Bounded test output\n');
    }
    for (const name of ['backend.redacted.log', 'gateway.redacted.log', 'prebuild.redacted.log']) {
      fs.writeFileSync(path.join(state.root, name), 'Bounded test output\n');
    }
    const [stage, flow] = NATIVE_MAESTRO_STAGES.at(-1);
    const junit = path.join(state.root, `maestro-${stage}.xml`);
    fs.writeFileSync(junit, `<testsuites><testsuite name="${flow}" tests="1" failures="1" errors="0" skipped="0"><testcase name="${flow}"><failure message="Target absent"/></testcase></testsuite></testsuites>\n`);
    fs.rmSync(path.join(state.root, `maestro-${stage}-summary.json`));
    writeMaestroJunitCleanupSummary(junit, path.join(state.root, `maestro-${stage}-summary.json`), flow);
    const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
    metadata.status = 'FAILED';
    metadata.primaryPhase = 'native-device';
    metadata.native.status = 'FAILED';
    fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    fs.rmSync(path.join(state.root, 'native-summary.json'));
    fs.rmSync(path.join(state.root, 'native-db-verification.json'));
    addAndroidCrashAttestation(state);
    const failurePath = path.join(state.root, 'maestro-failure-stage.json');
    const failure = JSON.parse(fs.readFileSync(failurePath, 'utf8'));
    failure.stage = stage;
    fs.writeFileSync(failurePath, JSON.stringify(failure));
    fs.writeFileSync(path.join(state.root, 'maestro-failure.png'), 'png\n');
    fs.writeFileSync(path.join(state.root, 'maestro-failure-ui.xml'), '<hierarchy/>\n');
    fs.writeFileSync(path.join(state.root, 'sync-state.json'), JSON.stringify({
      schemaVersion: 1, status: 'CAPTURED', scope: 'BASELINE', batches: [], operations: [], operationOutcomes: [],
    }));
    const artifactCount = fs.readdirSync(state.root).length;
    assert.equal(artifactCount, 65);
    createReceipt(state.metadata, state.root, state.receipt);
    const receipt = validateReceipt(state.receipt, state.root, 'b'.repeat(40));
    assert.equal(receipt.status, 'FAILED');
    assert.equal(Object.keys(receipt.artifacts).length, artifactCount);
    assert.throws(() => validateReceipt(state.receipt, state.root, 'b'.repeat(40), true), /PASS/);
    fs.writeFileSync(path.join(state.root, 'unexpected-output.log'), 'Unregistered\n');
    assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /name is not registered/);
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('FAILED Android receipt validates package provenance when the artifact is present', () => {
  const state = fixture();
  try {
    addAndroidNativeEvidence(state);
    const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
    metadata.status = 'FAILED';
    metadata.primaryPhase = 'native-maestro';
    metadata.native.status = 'FAILED';
    fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    createReceipt(state.metadata, state.root, state.receipt);
    const provenancePath = path.join(state.root, 'android-package-provenance.json');
    const provenance = JSON.parse(fs.readFileSync(provenancePath, 'utf8'));
    provenance.package.version = '57.0.2';
    fs.writeFileSync(provenancePath, JSON.stringify(provenance));
    const receipt = JSON.parse(fs.readFileSync(state.receipt, 'utf8'));
    const provenanceStat = fs.statSync(provenancePath);
    receipt.artifacts['android-package-provenance.json'] = {
      bytes: provenanceStat.size, sha256: sha256(fs.readFileSync(provenancePath)),
    };
    const receiptBody = { ...receipt };
    delete receiptBody.receiptSha256;
    receipt.receiptSha256 = sha256(canonical(receiptBody));
    fs.writeFileSync(state.receipt, JSON.stringify(receipt));
    assert.throws(
      () => validateReceipt(state.receipt, state.root, 'b'.repeat(40)),
     /exact locked and patched result/,
   );
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('Android crash receipt rejects captured evidence without exact PID attribution', () => {
  const state = fixture();
  try {
    addAndroidNativeEvidence(state);
    addAndroidCrashAttestation(state);
    const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
    metadata.status = 'FAILED';
    metadata.primaryPhase = 'native-maestro';
    metadata.native.status = 'FAILED';
    fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    const stagePath = path.join(state.root, 'maestro-failure-stage.json');
    const original = JSON.parse(fs.readFileSync(stagePath, 'utf8'));

    const unbound = globalThis.structuredClone(original);
    unbound.crashAttestation.applicationPid = null;
    unbound.crashAttestation.postFailureApplicationPid = null;
    unbound.crashAttestation.pidAttribution = 'PID_UNAVAILABLE';
    fs.writeFileSync(stagePath, JSON.stringify(unbound));
    assert.throws(
      () => createReceipt(state.metadata, state.root, state.receipt),
      /exact PID attribution|crash attestation/i,
    );

    const mismatched = globalThis.structuredClone(original);
    mismatched.crashAttestation.postFailureApplicationPid = 222;
    mismatched.crashAttestation.pidAttribution = 'PID_MISMATCH';
    fs.writeFileSync(stagePath, JSON.stringify(mismatched));
    assert.throws(
      () => createReceipt(state.metadata, state.root, state.receipt),
      /exact PID attribution|crash attestation/i,
    );

    const ambiguous = globalThis.structuredClone(original);
    ambiguous.crashAttestation.status = 'AMBIGUOUS';
    for (const source of Object.values(ambiguous.crashAttestation.sources)) source.status = 'AMBIGUOUS';
    fs.writeFileSync(stagePath, JSON.stringify(ambiguous));
    createReceipt(state.metadata, state.root, state.receipt);
    assert.equal(validateReceipt(state.receipt, state.root, 'b'.repeat(40)).crashAttestation.status, 'AMBIGUOUS');

    for (const pidAttribution of ['PID_LIFECYCLE_UNBOUND', 'PID_POST_UNAVAILABLE']) {
      const unboundProcess = globalThis.structuredClone(ambiguous);
      unboundProcess.crashAttestation.pidAttribution = pidAttribution;
      unboundProcess.crashAttestation.postFailureApplicationPid = null;
      fs.rmSync(state.receipt, { force: true });
      fs.writeFileSync(stagePath, JSON.stringify(unboundProcess));
      createReceipt(state.metadata, state.root, state.receipt);
      assert.equal(
        validateReceipt(state.receipt, state.root, 'b'.repeat(40)).crashAttestation.pidAttribution,
        pidAttribution,
      );
    }
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('FAILED iOS receipt retains its bounded Maestro stage without Android crash attestation', () => {
  const state = fixture();
  try {
    addNativeEvidence(state);
    const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
    Object.assign(metadata, { status: 'FAILED', primaryPhase: 'native-device' });
    metadata.native.status = 'FAILED';
    fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    fs.rmSync(path.join(state.root, 'native-summary.json'));
    fs.rmSync(path.join(state.root, 'native-db-verification.json'));
    const stagePath = path.join(state.root, 'maestro-failure-stage.json');
    const valid = { schemaVersion: 1, stage: 'offline', exitCode: 1 };
    fs.writeFileSync(stagePath, JSON.stringify(valid));
    fs.writeFileSync(path.join(state.root, 'ios-meter-checkpoint.png'), 'png\n');
    const created = createReceipt(state.metadata, state.root, state.receipt);
    assert.equal(created.status, 'FAILED');
    assert.equal(created.crashAttestation, null);
    assert.equal(validateReceipt(state.receipt, state.root, 'b'.repeat(40)).status, 'FAILED');
    assert.throws(() => validateReceipt(state.receipt, state.root, 'b'.repeat(40), true), /not PASS/);

    for (const hostile of [
      { ...valid, schemaVersion: 2 }, { ...valid, stage: 'unknown' },
      ...[0, -1, 256, 1.5, '1', null].map((exitCode) => ({ ...valid, exitCode })),
      { ...valid, extra: true }, { ...valid, crashAttestation: null },
    ]) {
      fs.writeFileSync(stagePath, JSON.stringify(hostile));
      assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /iOS Maestro failure stage/);
    }
    fs.writeFileSync(stagePath, JSON.stringify(valid));
    fs.writeFileSync(path.join(state.root, 'android-failure-logcat.redacted.log'), 'Unavailable\n');
    assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /Android crash/);
    fs.rmSync(path.join(state.root, 'android-failure-logcat.redacted.log'));
    fs.writeFileSync(stagePath, `${JSON.stringify(valid)}${' '.repeat(1024)}`);
    assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /iOS Maestro failure stage/);
    fs.writeFileSync(stagePath, JSON.stringify(valid));
    fs.writeFileSync(path.join(state.root, 'native-db-verification.json'), JSON.stringify(nativeDatabase()));
    for (const nativeStatus of ['PASS', 'FAILED']) {
      metadata.status = nativeStatus === 'PASS' ? 'FAILED' : 'PASS';
      metadata.native.status = nativeStatus;
      fs.writeFileSync(state.metadata, JSON.stringify(metadata));
      assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /iOS Maestro failure stage/);
    }
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('iOS meter checkpoint artifacts are lane-bound, size-bounded and never symlinks', () => {
  const state = fixture();
  try {
    const image = path.join(state.root, 'ios-meter-checkpoint.png');
    fs.writeFileSync(image, 'png\n');
    assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /iOS meter checkpoint/);
    addNativeEvidence(state);
    createReceipt(state.metadata, state.root, state.receipt);
    assert.equal(validateReceipt(state.receipt, state.root, 'b'.repeat(40), true).status, 'PASS');
    fs.truncateSync(image, 8388609);
    assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /bounded size/);
    fs.rmSync(image);
    fs.symlinkSync(path.join(state.root, 'missing-image.png'), image);
    assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /unsafe/);
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('PASS receipts reject orphaned Android crash attestation artifacts', () => {
  const state = fixture();
  try {
    addAndroidCrashAttestation(state);
    assert.throws(
      () => createReceipt(state.metadata, state.root, state.receipt),
      /Android crash evidence is orphaned|Android native lane/,
    );
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('FAILED Android camera discovery receipt binds a nonzero CLEAN EXIF-free DB hash and never passes', () => {
  const state = fixture();
  try {
    addAndroidNativeEvidence(state);
    const summaryPath = path.join(state.root, 'native-summary.json');
    const databasePath = path.join(state.root, 'native-db-verification.json');
    const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
    summary.status = 'EXPECTED_HASH_UNPINNED';
    summary.cameraFixture.expectedSanitizedSha256 = '0'.repeat(64);
    fs.writeFileSync(summaryPath, JSON.stringify(summary));
    const database = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
    database.status = 'EXPECTED_HASH_UNPINNED';
    database.scenarios.baseline.status = 'EXPECTED_HASH_UNPINNED';
    fs.writeFileSync(databasePath, JSON.stringify(database));
    const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
    metadata.status = 'FAILED';
    metadata.primaryPhase = 'native-camera-hash-unpinned';
    metadata.native.status = 'FAILED';
    fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    createReceipt(state.metadata, state.root, state.receipt);
    const receipt = validateReceipt(state.receipt, state.root, 'b'.repeat(40));
    assert.equal(receipt.status, 'FAILED');
    assert.equal(database.scenarios.baseline.attachment.sha256, 'd'.repeat(64));
    assert.throws(() => validateReceipt(state.receipt, state.root, 'b'.repeat(40), true), /not PASS/);

    for (const mutate of [
      (hostile) => { hostile.postgresRace = { passed: 0, total: 0, failed: 1 }; },
      (hostile) => { hostile.cleanupStatuses.nativeDevice = 1; },
      (hostile) => { hostile.redactionValidated = false; },
    ]) {
      fs.rmSync(state.receipt, { force: true });
      const hostile = globalThis.structuredClone(metadata);
      mutate(hostile);
      fs.writeFileSync(state.metadata, JSON.stringify(hostile));
      assert.throws(
        () => createReceipt(state.metadata, state.root, state.receipt),
        /camera hash diagnostic evidence is not exact|PostgreSQL proof is not the authoritative/,
      );
    }
    fs.rmSync(state.receipt, { force: true });
    fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    fs.rmSync(path.join(state.root, 'postgres-race.json'));
    assert.throws(
      () => createReceipt(state.metadata, state.root, state.receipt),
      /Required native receipt artifact is unsafe: postgres-race\.json/,
    );
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('Android camera discovery status is rejected outside its exact FAILED phase', () => {
  const state = fixture();
  try {
    addAndroidNativeEvidence(state);
    const summaryPath = path.join(state.root, 'native-summary.json');
    const databasePath = path.join(state.root, 'native-db-verification.json');
    const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
    summary.status = 'EXPECTED_HASH_UNPINNED';
    summary.cameraFixture.expectedSanitizedSha256 = '0'.repeat(64);
    fs.writeFileSync(summaryPath, JSON.stringify(summary));
    const database = JSON.parse(fs.readFileSync(databasePath, 'utf8'));
    database.status = 'EXPECTED_HASH_UNPINNED';
    database.scenarios.baseline.status = 'EXPECTED_HASH_UNPINNED';
    fs.writeFileSync(databasePath, JSON.stringify(database));
    const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
    metadata.status = 'FAILED';
    metadata.primaryPhase = 'native-database-verified';
    metadata.native.status = 'FAILED';
    fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /lacks its exact FAILED receipt phase/);
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('native receipt rejects incomplete or duplicate operation-to-change-event coverage', () => {
  for (const mutate of [
    (audit) => { audit.observedOperationIds = audit.observedOperationIds.slice(0, 6); audit.distinctChangeOperationIds = 6; },
    (audit) => { audit.observedOperationIds[6] = audit.observedOperationIds[0]; },
    (audit) => { audit.multiplicities[audit.expectedOperationIds[0]] = 2; audit.changeEvents = 20; },
  ]) {
    const state = fixture();
    try {
      addNativeEvidence(state);
      const file = path.join(state.root, 'native-db-verification.json');
      const database = JSON.parse(fs.readFileSync(file, 'utf8'));
      mutate(database.scenarios.baseline.audit);
      fs.writeFileSync(file, JSON.stringify(database));
      assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /Native receipt/);
    } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
  }
});

test('receipt refuses PASS without exact PostgreSQL 6/6 and rejects a dirty metadata mutation', () => {
  const state = fixture();
  try {
    const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
    metadata.postgresRace = { passed: 1, total: 6, failed: 5 };
    fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /release contract|authoritative exact 6\/6/);
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('receipt can never claim PASS for any owned cleanup failure class', () => {
  for (const cleanupKey of CLEANUP_STATUS_KEYS) {
    const state = fixture();
    try {
      const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
      metadata.cleanupStatuses[cleanupKey] = 1;
      fs.writeFileSync(state.metadata, JSON.stringify(metadata));
      assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /release contract/);
      assert.equal(fs.existsSync(state.receipt), false);
    } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
  }
});

test('receipt creation rejects every missing cleanup key plus extra and non-integer statuses', () => {
  for (const cleanupKey of CLEANUP_STATUS_KEYS) {
    const state = fixture();
    try {
      const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
      delete metadata.cleanupStatuses[cleanupKey];
      fs.writeFileSync(state.metadata, JSON.stringify(metadata));
      assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /cleanup status schema/);
    } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
  }
  for (const mutation of [
    (statuses) => { statuses.unexpected = 0; },
    (statuses) => { statuses.process = 0.5; },
  ]) {
    const state = fixture();
    try {
      const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
      mutation(metadata.cleanupStatuses);
      fs.writeFileSync(state.metadata, JSON.stringify(metadata));
      assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /cleanup status schema/);
    } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
  }
});

test('receipt validation rejects self-consistently tampered missing and extra cleanup keys', () => {
  for (const mutation of [
    (statuses) => { delete statuses.scope; },
    (statuses) => { statuses.unexpected = 0; },
  ]) {
    const state = fixture();
    try {
      createReceipt(state.metadata, state.root, state.receipt);
      const receipt = JSON.parse(fs.readFileSync(state.receipt, 'utf8'));
      mutation(receipt.cleanupStatuses);
      const body = { ...receipt };
      delete body.receiptSha256;
      receipt.receiptSha256 = sha256(canonical(body));
      fs.writeFileSync(state.receipt, JSON.stringify(receipt));
      assert.throws(
        () => validateReceipt(state.receipt, state.root, 'b'.repeat(40), true),
        /cleanup status schema/,
      );
    } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
  }
});

test('mutating either protected device sentinel breaks the receipt scope proof', () => {
  for (const deviceKey of ['otherDevice', 'decoyDevice']) {
    const state = fixture();
    try {
      const protectedState = {
        otherDevice: { id: 'other-device', isActive: true, revokedAt: null },
        decoyDevice: { id: 'decoy-device', isActive: true, revokedAt: null },
      };
      fs.writeFileSync(path.join(state.root, 'scope-before.json'), `${JSON.stringify(protectedState)}\n`);
      const mutated = globalThis.structuredClone(protectedState);
      mutated[deviceKey].isActive = false;
      mutated[deviceKey].revokedAt = '2026-08-10T00:00:00.000Z';
      fs.writeFileSync(path.join(state.root, 'scope-after.json'), `${JSON.stringify(mutated)}\n`);
      const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
      metadata.scopeDigestSha256 = sha256(fs.readFileSync(path.join(state.root, 'scope-before.json')));
      fs.writeFileSync(state.metadata, JSON.stringify(metadata));
      assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /cross-scope state digest/);
    } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
  }
});

test('self-hashed FAILED receipt preserves primary and cleanup diagnosis before PostgreSQL proof', () => {
  const state = fixture();
  try {
    fs.rmSync(path.join(state.root, 'postgres-race.json'));
    fs.rmSync(path.join(state.root, 'verification.json'));
    const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
    metadata.status = 'FAILED';
    metadata.primaryPhase = 'runtime-ready';
    metadata.cleanupPhase = 'complete';
    metadata.postgresRace = { passed: 0, total: 0, failed: 1 };
    fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    createReceipt(state.metadata, state.root, state.receipt);
    const receipt = validateReceipt(state.receipt, state.root, 'b'.repeat(40));
    assert.equal(receipt.status, 'FAILED');
    assert.equal(receipt.primaryPhase, 'runtime-ready');
    assert.equal(receipt.cleanupPhase, 'complete');
    assert.equal(receipt.artifacts['verification.json'], undefined);
    assert.throws(() => validateReceipt(state.receipt, state.root, 'b'.repeat(40), true), /not PASS/);
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('receipt binds a redacted fixture manifest through its retained raw source hash', () => {
  const state = fixture();
  try {
    const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
    metadata.manifestSha256 = fixtureSourceHash;
    fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    createReceipt(state.metadata, state.root, state.receipt);
    assert.equal(
      validateReceipt(state.receipt, state.root, 'b'.repeat(40)).manifestSha256,
      fixtureSourceHash,
    );
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('PostgreSQL summary accepts exact six named PASS results and fails closed otherwise', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-pg-receipt-'));
  try {
    const input = path.join(root, 'vitest.json');
    const names = [
      'lists only safe current-principal devices and hides foreign principal or tenant targets as not found',
      'leaves no active token when revocation races after registration acquires the device row lock',
      'rejects registration after revocation commits first and never recreates an active token',
      'serializes live authority revocation before device effects and leaves the target untouched',
      'serializes opposite-device revocations without deadlock and emits one audit',
      'rolls back device and push revocation when the audit sink fails',
    ];
    const inputReport = (assertionResults = names.map((name) => ({ fullName: `mobile push registration and revocation serialization on PostgreSQL ${name}`, status: 'passed' }))) => ({
      success: true, numTotalTests: 6, numPassedTests: 6, numFailedTests: 0,
      testResults: [{ assertionResults }],
    });
    fs.writeFileSync(input, JSON.stringify(inputReport()));
    const output = path.join(root, 'summary.json');
    assert.deepEqual(writePostgresRaceSummary(input, output), {
      schemaVersion: 1, passed: 6, total: 6, failed: 0, status: 'PASS',
    });
    const failed = path.join(root, 'failed.json');
    for (const hostile of [
      { ...inputReport(), numTotalTests: 5 },
      { ...inputReport(), testResults: [{ assertionResults: inputReport().testResults[0].assertionResults.slice(1) }] },
      { ...inputReport(), testResults: [{ assertionResults: [...inputReport().testResults[0].assertionResults, inputReport().testResults[0].assertionResults[0]] }] },
      { ...inputReport(), testResults: [{ assertionResults: inputReport().testResults[0].assertionResults.map((item, index) => index ? item : { ...item, status: 'skipped', pending: true }) }] },
      { ...inputReport(), testResults: [{ assertionResults: inputReport().testResults[0].assertionResults.map((item, index) => index ? item : { ...item, fullName: 'unexpected test' }) }] },
    ]) {
      fs.writeFileSync(failed, JSON.stringify(hostile));
      assert.throws(() => writePostgresRaceSummary(failed, path.join(root, 'bad.json')), /exact six-test PASS set/);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('scope verification finalizes exactly once after the runner proof', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-scope-finalize-'));
  try {
    const file = path.join(root, 'verification.json');
    fs.writeFileSync(file, JSON.stringify({ isolation: { unchangedScopeDigest: 'PENDING_RUNNER' } }), { mode: 0o600 });
    assert.equal(finalizeScopeVerification(file).isolation.unchangedScopeDigest, 'PASS');
    assert.throws(() => finalizeScopeVerification(file), /not pending/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('source inventory refuses a dirty tree and detects committed source mutation', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-source-receipt-'));
  const sourceFiles = [
    'backend/package.json', 'backend/prisma/mobile-e2e-fixture.ts',
    'backend/src/__tests__/integration/mobile-push-revocation.postgres.test.ts',
    'backend/src/__tests__/mobileE2eFixtureContract.test.ts',
    'backend/src/services/mobileAttachmentRuntime.ts', 'backend/src/services/mobileAttachmentRuntime.test.ts',
    'backend/src/services/mobileAttachmentService.ts', 'backend/src/services/mobileE2eAttachmentProvider.ts',
    'backend/src/services/mobileE2eAttachmentProvider.test.ts', 'scripts/mobile-e2e/test.sh',
  ];
  try {
    for (const relativePath of sourceFiles) {
      const absolute = path.join(root, relativePath);
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, `${relativePath}\n`);
    }
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['-c', 'user.name=Neryth E2E', '-c', 'user.email=e2e@neryth.test', 'commit', '-qm', 'fixture'], { cwd: root });
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: root, encoding: 'utf8' }).trim();
    const inventory = `${root}.inventory.json`;
    captureSourceInventory({
      repository: root, output: inventory, commit, tree,
      pgImage: `sha256:${'1'.repeat(64)}`, redisImage: `sha256:${'2'.repeat(64)}`,
    });
    const target = path.join(root, sourceFiles[0]);
    const committedBytes = fs.readFileSync(target);
    execFileSync('git', ['update-index', '--assume-unchanged', sourceFiles[0]], { cwd: root });
    fs.writeFileSync(target, Buffer.from(committedBytes.toString().replace('backend', 'BACKEND')));
    assert.equal(execFileSync('git', ['status', '--porcelain=v1'], { cwd: root, encoding: 'utf8' }), '');
    assert.throws(() => verifySourceInventory({
      repository: root, inventory, commit, tree,
      pgImage: `sha256:${'1'.repeat(64)}`, redisImage: `sha256:${'2'.repeat(64)}`,
    }), /assume-unchanged|committed HEAD blob/);
    execFileSync('git', ['update-index', '--no-assume-unchanged', sourceFiles[0]], { cwd: root });
    fs.writeFileSync(target, committedBytes);

    execFileSync('git', ['update-index', '--skip-worktree', sourceFiles[0]], { cwd: root });
    fs.appendFileSync(target, 'hidden-skip-worktree\n');
    assert.equal(execFileSync('git', ['status', '--porcelain=v1'], { cwd: root, encoding: 'utf8' }), '');
    assert.throws(() => assertCleanRepository(root), /skip-worktree/);
    execFileSync('git', ['update-index', '--no-skip-worktree', sourceFiles[0]], { cwd: root });
    fs.writeFileSync(target, committedBytes);

    fs.appendFileSync(target, 'staged-tree-drift\n');
    execFileSync('git', ['add', sourceFiles[0]], { cwd: root });
    assert.throws(() => assertCleanRepository(root), /staged index tree drift/);
    execFileSync('git', ['reset', '-q', 'HEAD', '--', sourceFiles[0]], { cwd: root });
    fs.writeFileSync(target, committedBytes);

    fs.appendFileSync(target, 'mutation\n');
    assert.throws(() => assertCleanRepository(root), /clean committed worktree/);
    assert.throws(() => verifySourceInventory({
      repository: root, inventory, commit, tree,
      pgImage: `sha256:${'1'.repeat(64)}`, redisImage: `sha256:${'2'.repeat(64)}`,
    }), /clean committed worktree/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(`${root}.inventory.json`, { force: true });
  }
});
