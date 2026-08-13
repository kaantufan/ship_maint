const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const plugin = require(path.join(mobileRoot, 'plugins/withNerythAndroidNetworkSecurity.cjs'));
const app = require(path.join(mobileRoot, 'app.json')).expo;
const expoCli = path.join(mobileRoot, 'node_modules/expo/bin/cli');

function makeProject() {
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-cng-'));
  for (const item of ['app.json', 'package.json', 'assets', 'native-locales', 'plugins']) {
    fs.cpSync(path.join(mobileRoot, item), path.join(projectRoot, item), { recursive: true });
  }
  fs.symlinkSync(path.join(mobileRoot, 'node_modules'), path.join(projectRoot, 'node_modules'), 'dir');
  return projectRoot;
}

function prebuild(projectRoot, env = {}) {
  return spawnSync(process.execPath, [
    expoCli, 'prebuild', '--clean', '--no-install', '--platform', 'android',
  ], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      CI: '1',
      EXPO_PUBLIC_NERYTH_E2E_SENTINEL: '',
      NERYTH_MOBILE_E2E_ANDROID_CA_SENTINEL: '',
      NERYTH_MOBILE_E2E_RUN_NONCE: '',
      NERYTH_MOBILE_E2E_RUN_ROOT: '',
      NERYTH_MOBILE_E2E_CA_CERT_FILE: '',
      ...env,
    },
    timeout: 180_000,
  });
}

function read(projectRoot, relative) {
  return fs.readFileSync(path.join(projectRoot, relative), 'utf8');
}

function assertDebugManifestOverlay(projectRoot, buildType, androidRoot = 'android') {
  const manifest = read(
    projectRoot,
    path.join(androidRoot, `app/src/${buildType}/AndroidManifest.xml`),
  );
  assert.match(manifest, /android:usesCleartextTraffic="false"/);
  assert.match(
    manifest,
    /android:networkSecurityConfig="@xml\/neryth_network_security_config"/,
  );
  assert.match(
    manifest,
    /tools:replace="android:usesCleartextTraffic,android:networkSecurityConfig"/,
  );
  assert.doesNotMatch(manifest, /android:usesCleartextTraffic="true"/);
  return manifest;
}

function debugManifestTemplate(applicationAttributes = '') {
  return `<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:tools="http://schemas.android.com/tools">
    <uses-permission android:name="android.permission.SYSTEM_ALERT_WINDOW" />
    <application android:usesCleartextTraffic="true"
      tools:targetApi="28" tools:ignore="GoogleAppIndexingWarning"
      tools:replace="android:usesCleartextTraffic" ${applicationAttributes} />
</manifest>\n`;
}

function createRunCa() {
  const nonce = crypto.randomBytes(16).toString('hex');
  const runRoot = path.join(fs.realpathSync(os.tmpdir()), `neryth-mobile-e2e.${nonce}`);
  const certDirectory = path.join(runRoot, 'certs');
  const caFile = path.join(certDirectory, 'ca-cert.pem');
  const keyFile = path.join(certDirectory, 'ca-key.pem');
  fs.mkdirSync(certDirectory, { recursive: true, mode: 0o700 });
  fs.chmodSync(runRoot, 0o700);
  fs.chmodSync(certDirectory, 0o700);
  const generated = spawnSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '1',
    '-subj', '/CN=Neryth disposable Android E2E CA',
    '-addext', 'basicConstraints=critical,CA:TRUE',
    '-keyout', keyFile, '-out', caFile,
  ], { encoding: 'utf8' });
  assert.equal(generated.status, 0, generated.stderr);
  fs.chmodSync(caFile, 0o600);
  fs.chmodSync(keyFile, 0o600);
  return { nonce, runRoot, caFile };
}

test('registers the fail-closed network plugin after build properties', () => {
  const names = app.plugins.map((entry) => Array.isArray(entry) ? entry[0] : entry);
  assert.ok(names.indexOf('expo-build-properties') < names.indexOf('./plugins/withNerythAndroidNetworkSecurity.cjs'));
  assert.equal(app.plugins.filter((entry) =>
    (Array.isArray(entry) ? entry[0] : entry) === './plugins/withNerythAndroidNetworkSecurity.cjs').length, 1);
});

test('clean release CNG trusts system roots only and forbids cleartext', (t) => {
  const projectRoot = makeProject();
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
  const result = prebuild(projectRoot);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const manifest = read(projectRoot, 'android/app/src/main/AndroidManifest.xml');
  const mainConfig = read(projectRoot, 'android/app/src/main/res/xml/neryth_network_security_config.xml');
  assert.match(manifest, /android:usesCleartextTraffic="false"/);
  assert.match(manifest, /android:networkSecurityConfig="@xml\/neryth_network_security_config"/);
  assert.match(mainConfig, /cleartextTrafficPermitted="false"/);
  assert.match(mainConfig, /certificates src="system"/);
  assert.doesNotMatch(mainConfig, /debug-overrides|src="user"|@raw\//);
  assert.equal(fs.existsSync(path.join(projectRoot, 'android/app/src/debug/res/raw/neryth_e2e_ca.crt')), false);
  assert.equal(fs.existsSync(path.join(projectRoot, 'android/app/src/debug/res/xml/neryth_network_security_config.xml')), false);
  for (const buildType of plugin.DEBUG_BUILD_TYPES) {
    assertDebugManifestOverlay(projectRoot, buildType);
  }
});

test('clean debug CNG embeds only the exact run CA as an additional debug anchor', (t) => {
  const projectRoot = makeProject();
  const fixture = createRunCa();
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
  t.after(() => fs.rmSync(fixture.runRoot, { recursive: true, force: true }));
  const result = prebuild(projectRoot, {
    EXPO_PUBLIC_NERYTH_E2E_SENTINEL: plugin.MODE_SENTINEL,
    NERYTH_MOBILE_E2E_ANDROID_CA_SENTINEL: plugin.ANDROID_CA_SENTINEL,
    NERYTH_MOBILE_E2E_RUN_NONCE: fixture.nonce,
    NERYTH_MOBILE_E2E_RUN_ROOT: fixture.runRoot,
    NERYTH_MOBILE_E2E_CA_CERT_FILE: fixture.caFile,
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const debugConfig = read(projectRoot, 'android/app/src/debug/res/xml/neryth_network_security_config.xml');
  const embeddedCa = path.join(projectRoot, 'android/app/src/debug/res/raw/neryth_e2e_ca.crt');
  assert.match(debugConfig, /<debug-overrides>/);
  assert.match(debugConfig, /certificates src="@raw\/neryth_e2e_ca"/);
  assert.doesNotMatch(debugConfig, /src="user"|cleartextTrafficPermitted="true"/);
  assert.deepEqual(fs.readFileSync(embeddedCa), fs.readFileSync(fixture.caFile));
  assert.equal(fs.lstatSync(embeddedCa).isSymbolicLink(), false);
  for (const buildType of plugin.DEBUG_BUILD_TYPES) {
    const manifest = assertDebugManifestOverlay(projectRoot, buildType);
    assert.match(manifest, /android\.permission\.SYSTEM_ALERT_WINDOW/);
  }
});

test('partial sentinels and unsafe CA paths fail closed', (t) => {
  const projectRoot = makeProject();
  const fixture = createRunCa();
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
  t.after(() => fs.rmSync(fixture.runRoot, { recursive: true, force: true }));
  const partial = prebuild(projectRoot, {
    EXPO_PUBLIC_NERYTH_E2E_SENTINEL: plugin.MODE_SENTINEL,
  });
  assert.notEqual(partial.status, 0);
  assert.match(`${partial.stdout}\n${partial.stderr}`, /requires both exact sentinels/);
  assert.throws(() => plugin.resolveDebugTrustEnvironment({
    EXPO_PUBLIC_NERYTH_E2E_SENTINEL: plugin.MODE_SENTINEL,
    NERYTH_MOBILE_E2E_ANDROID_CA_SENTINEL: plugin.ANDROID_CA_SENTINEL,
    NERYTH_MOBILE_E2E_RUN_NONCE: fixture.nonce,
    NERYTH_MOBILE_E2E_RUN_ROOT: fixture.runRoot,
    NERYTH_MOBILE_E2E_CA_CERT_FILE: '/tmp/outside.pem',
  }), /outside the exact run root/);
  assert.deepEqual(plugin.resolveDebugTrustEnvironment({
    NERYTH_MOBILE_E2E_RUN_NONCE: fixture.nonce,
    NERYTH_MOBILE_E2E_RUN_ROOT: fixture.runRoot,
  }), { enabled: false }, 'parent run identity alone must keep release CNG on the system-only policy');
});

test('debug trust rejects an otherwise valid CA under an unapproved temporary root', (t) => {
  const fixture = createRunCa();
  const unsafeRoot = path.join(os.tmpdir(), `neryth-unapproved-e2e.${fixture.nonce}`);
  fs.renameSync(fixture.runRoot, unsafeRoot);
  t.after(() => fs.rmSync(unsafeRoot, { recursive: true, force: true }));

  assert.throws(() => plugin.resolveDebugTrustEnvironment({
    EXPO_PUBLIC_NERYTH_E2E_SENTINEL: plugin.MODE_SENTINEL,
    NERYTH_MOBILE_E2E_ANDROID_CA_SENTINEL: plugin.ANDROID_CA_SENTINEL,
    NERYTH_MOBILE_E2E_RUN_NONCE: fixture.nonce,
    NERYTH_MOBILE_E2E_RUN_ROOT: unsafeRoot,
    NERYTH_MOBILE_E2E_CA_CERT_FILE: path.join(unsafeRoot, 'certs', 'ca-cert.pem'),
  }), /run root is not run-owned/);
});

test('resource generation refuses a symlink escape from the generated Android tree', (t) => {
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-resource-root-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-resource-outside-'));
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.mkdirSync(path.join(projectRoot, 'app/src/main/res'), { recursive: true });
  fs.symlinkSync(outside, path.join(projectRoot, 'app/src/main/res/xml'), 'dir');
  assert.throws(
    () => plugin.writeNetworkSecurityResources(projectRoot, { enabled: false }),
    /escaped the generated project|directory is unsafe/,
  );
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('debug manifest overlay fails closed on drift and never follows a replaced manifest', async (t) => {
  const projectRoot = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-android-manifest-root-')),
  );
  const victim = path.join(os.tmpdir(), `neryth-android-manifest-victim-${crypto.randomBytes(8).toString('hex')}`);
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
  t.after(() => fs.rmSync(victim, { force: true }));
  for (const buildType of plugin.DEBUG_BUILD_TYPES) {
    const directory = path.join(projectRoot, 'app/src', buildType);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'AndroidManifest.xml'), debugManifestTemplate());
  }
  await plugin.writeDebugManifestOverlays(projectRoot);
  for (const buildType of plugin.DEBUG_BUILD_TYPES) {
    assertDebugManifestOverlay(projectRoot, buildType, '');
  }

  const debugManifest = path.join(projectRoot, 'app/src/debug/AndroidManifest.xml');
  fs.writeFileSync(
    debugManifest,
    debugManifestTemplate('tools:node="replace"'),
  );
  await assert.rejects(
    plugin.writeDebugManifestOverlays(projectRoot),
    /unsupported tools directive/,
  );

  fs.writeFileSync(victim, 'victim-bytes\n');
  fs.rmSync(debugManifest);
  fs.symlinkSync(victim, debugManifest);
  await assert.rejects(plugin.writeDebugManifestOverlays(projectRoot), /overlay is unsafe/);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'victim-bytes\n');
});
