const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { XML } = require('expo/config-plugins');

const mobileRoot = path.resolve(__dirname, '../..');
const app = require(path.join(mobileRoot, 'app.json')).expo;
const defaultAndroidStringsPlugin = require(path.join(
  mobileRoot,
  'plugins/withNerythDefaultAndroidStrings.cjs'
));
const localeCodes = ['ar', 'de', 'en', 'es', 'fr', 'ja', 'ko', 'pt', 'ru', 'tr', 'zh'];
const iosKeys = ['NSCameraUsageDescription', 'NSFaceIDUsageDescription'];
const androidKeys = ['neryth_camera_permission_reason', 'neryth_biometric_permission_reason'];
const forbiddenAndroidPermissionGrants = new Set([
  'android.permission.DETECT_SCREEN_CAPTURE',
  'android.permission.FOREGROUND_SERVICE',
  'android.permission.READ_EXTERNAL_STORAGE',
  'android.permission.READ_MEDIA_IMAGES',
  'android.permission.READ_MEDIA_VIDEO',
  'android.permission.RECEIVE_BOOT_COMPLETED',
  'android.permission.RECORD_AUDIO',
  'android.permission.WRITE_EXTERNAL_STORAGE',
]);

const assertNoForbiddenAndroidPermissionGrants = async (manifest) => {
  const parsed = await XML.parseXMLAsync(manifest);
  const permissions = [
    ...(parsed.manifest?.['uses-permission'] ?? []),
    ...(parsed.manifest?.['uses-permission-sdk-23'] ?? []),
  ];
  for (const permission of permissions) {
    const name = permission.$?.['android:name'];
    const mergerDirective = permission.$?.['tools:node'];
    if (forbiddenAndroidPermissionGrants.has(name) && mergerDirective !== 'remove') {
      assert.fail(`${name} is granted instead of removal-only`);
    }
  }
};

const assertAndroidPermissionRemoval = async (manifest, permissionName) => {
  const parsed = await XML.parseXMLAsync(manifest);
  const permissions = [
    ...(parsed.manifest?.['uses-permission'] ?? []),
    ...(parsed.manifest?.['uses-permission-sdk-23'] ?? []),
  ];
  const entry = permissions.find((permission) => permission.$?.['android:name'] === permissionName);
  assert.ok(entry, `${permissionName} removal directive is missing`);
  assert.equal(entry.$?.['tools:node'], 'remove', `${permissionName} is not removal-only`);
};

test('native permission policy rejects grants but accepts manifest-merger removals', async () => {
  const safeManifest = `<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:tools="http://schemas.android.com/tools">
    <uses-permission android:name="android.permission.DETECT_SCREEN_CAPTURE" tools:node="remove" />
    <uses-permission android:name="android.permission.RECORD_AUDIO" tools:node="remove" />
    <uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED" tools:node="remove" />
  </manifest>`;
  const unsafeManifest = `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
  </manifest>`;
  const unsafeSdk23Manifest = `<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission-sdk-23 android:name="android.permission.READ_EXTERNAL_STORAGE" />
  </manifest>`;

  await assert.doesNotReject(assertNoForbiddenAndroidPermissionGrants(safeManifest));
  await assert.doesNotReject(assertAndroidPermissionRemoval(
    safeManifest,
    'android.permission.DETECT_SCREEN_CAPTURE',
  ));
  await assert.rejects(
    assertNoForbiddenAndroidPermissionGrants(unsafeManifest),
    /android\.permission\.FOREGROUND_SERVICE is granted/,
  );
  await assert.rejects(
    assertNoForbiddenAndroidPermissionGrants(unsafeSdk23Manifest),
    /android\.permission\.READ_EXTERNAL_STORAGE is granted/,
  );
});

const readLocale = (locale) => JSON.parse(
  fs.readFileSync(path.join(mobileRoot, 'native-locales', `${locale}.json`), 'utf8')
);

const findFile = (root, predicate) => {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const target = path.join(root, entry.name);
    if (entry.isDirectory()) {
      const nested = findFile(target, predicate);
      if (nested) return nested;
    } else if (predicate(target)) {
      return target;
    }
  }
  return null;
};

test('native permission locale sources have strict 11-locale parity and English fallbacks', () => {
  assert.deepEqual(Object.keys(app.locales).sort(), localeCodes);
  const english = readLocale('en');
  assert.deepEqual(Object.keys(english.ios).sort(), iosKeys.slice().sort());
  assert.deepEqual(Object.keys(english.android).sort(), androidKeys.slice().sort());
  assert.equal(app.ios.infoPlist.NSCameraUsageDescription, english.ios.NSCameraUsageDescription);
  assert.equal(app.ios.infoPlist.NSFaceIDUsageDescription, english.ios.NSFaceIDUsageDescription);

  const camera = app.plugins.find((entry) => Array.isArray(entry) && entry[0] === 'expo-camera')[1];
  const localAuthentication = app.plugins.find((entry) =>
    Array.isArray(entry) && entry[0] === 'expo-local-authentication'
  )[1];
  const secureStore = app.plugins.find((entry) => Array.isArray(entry) && entry[0] === 'expo-secure-store')[1];
  assert.equal(camera.cameraPermission, english.ios.NSCameraUsageDescription);
  assert.equal(localAuthentication.faceIDPermission, english.ios.NSFaceIDUsageDescription);
  assert.equal(secureStore.faceIDPermission, english.ios.NSFaceIDUsageDescription);
  assert.equal(app.plugins.filter((entry) =>
    (Array.isArray(entry) ? entry[0] : entry) === './plugins/withNerythDefaultAndroidStrings.cjs'
  ).length, 1);
  assert.deepEqual(defaultAndroidStringsPlugin.readEnglishAndroidStrings(mobileRoot), english.android);

  for (const locale of localeCodes) {
    const value = readLocale(locale);
    assert.deepEqual(Object.keys(value.ios).sort(), iosKeys.slice().sort(), `${locale} iOS keys`);
    assert.deepEqual(Object.keys(value.android).sort(), androidKeys.slice().sort(), `${locale} Android keys`);
    for (const permission of [...Object.values(value.ios), ...Object.values(value.android)]) {
      assert.equal(typeof permission, 'string');
      assert.ok(permission.trim().length > 20, `${locale} native permission copy is not substantive`);
    }
    if (locale !== 'en') {
      assert.notEqual(value.ios.NSCameraUsageDescription, english.ios.NSCameraUsageDescription);
      assert.notEqual(value.ios.NSFaceIDUsageDescription, english.ios.NSFaceIDUsageDescription);
      assert.notEqual(value.android.neryth_camera_permission_reason,
        english.android.neryth_camera_permission_reason);
      assert.notEqual(value.android.neryth_biometric_permission_reason,
        english.android.neryth_biometric_permission_reason);
    }
  }

  assert.match(readLocale('tr').ios.NSCameraUsageDescription, /bakım kanıtlarını/);
  assert.match(readLocale('ar').ios.NSFaceIDUsageDescription, /العمل المشفّر/);
});

test('default Android permission strings merge idempotently and reject conflicts', () => {
  const english = readLocale('en').android;
  const document = {
    resources: {
      string: [{ $: { name: 'app_name' }, _: 'Neryth CMMS' }],
    },
  };
  const merged = defaultAndroidStringsPlugin.mergeDefaultAndroidStrings(document, english);
  const mergedAgain = defaultAndroidStringsPlugin.mergeDefaultAndroidStrings(merged, english);
  assert.deepEqual(mergedAgain.resources.string, [
    { $: { name: 'app_name' }, _: 'Neryth CMMS' },
    { $: { name: 'neryth_biometric_permission_reason' }, _: english.neryth_biometric_permission_reason },
    { $: { name: 'neryth_camera_permission_reason' }, _: english.neryth_camera_permission_reason },
  ]);

  assert.throws(() => defaultAndroidStringsPlugin.mergeDefaultAndroidStrings({
    resources: {
      string: [{
        $: { name: 'neryth_camera_permission_reason' },
        _: 'A conflicting generated value that must never be overwritten.',
      }],
    },
  }, english), /conflicts with generated resources/);
  assert.throws(() => defaultAndroidStringsPlugin.mergeDefaultAndroidStrings({
    resources: {
      string: [
        { $: { name: 'neryth_camera_permission_reason' }, _: english.neryth_camera_permission_reason },
        { $: { name: 'neryth_camera_permission_reason' }, _: english.neryth_camera_permission_reason },
      ],
    },
  }, english), /duplicated/);

  const escaped = XML.format(defaultAndroidStringsPlugin.mergeDefaultAndroidStrings({
    resources: { string: [] },
  }, {
    neryth_biometric_permission_reason: 'Biometric\'s & <locked> "safe" @ vault.',
    neryth_camera_permission_reason: 'Camera\'s & <private> "safe" @ capture.',
  }));
  assert.match(escaped, /Biometric\\'s &amp; &lt;locked&gt; \\"safe\\" \\@ vault\./);
  assert.match(escaped, /Camera\\'s &amp; &lt;private&gt; \\"safe\\" \\@ capture\./);
});

test('Expo CNG prebuild emits localized iOS and Android native permission resources', async (t) => {
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-native-locales-'));
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
  for (const item of ['app.json', 'package.json', 'assets', 'native-locales', 'plugins']) {
    fs.cpSync(path.join(mobileRoot, item), path.join(projectRoot, item), { recursive: true });
  }
  fs.symlinkSync(path.join(mobileRoot, 'node_modules'), path.join(projectRoot, 'node_modules'), 'dir');

  const expoCli = path.join(mobileRoot, 'node_modules', 'expo', 'bin', 'cli');
  const result = spawnSync(process.execPath, [expoCli, 'prebuild', '--no-install', '--platform', 'all'], {
    cwd: projectRoot,
    encoding: 'utf8',
    env: { ...process.env, CI: '1' },
    timeout: 180_000,
  });
  assert.equal(result.status, 0, [result.stdout, result.stderr].filter(Boolean).join('\n'));

  const english = readLocale('en');
  const defaultAndroidStrings = path.join(
    projectRoot,
    'android/app/src/main/res/values/strings.xml'
  );
  assert.ok(fs.existsSync(defaultAndroidStrings), 'default Android strings.xml was not generated');
  const defaultAndroidOutput = fs.readFileSync(defaultAndroidStrings, 'utf8');
  const androidManifest = fs.readFileSync(
    path.join(projectRoot, 'android/app/src/main/AndroidManifest.xml'),
    'utf8',
  );
  await assert.doesNotReject(assertNoForbiddenAndroidPermissionGrants(androidManifest));
  await assert.doesNotReject(assertAndroidPermissionRemoval(
    androidManifest,
    'android.permission.DETECT_SCREEN_CAPTURE',
  ));
  for (const [key, value] of Object.entries(english.android)) {
    assert.match(defaultAndroidOutput, new RegExp(`name="${key}"[^>]*>[^<]*${value
      .replace(/&/g, '&amp;')
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  }

  for (const locale of localeCodes) {
    const source = readLocale(locale);
    const iosStrings = findFile(path.join(projectRoot, 'ios'), (file) =>
      file.endsWith(path.join(`${locale}.lproj`, 'InfoPlist.strings'))
    );
    const androidStrings = path.join(
      projectRoot,
      'android/app/src/main/res',
      `values-b+${locale}`,
      'strings.xml'
    );
    assert.ok(iosStrings, `${locale} InfoPlist.strings was not generated`);
    assert.ok(fs.existsSync(androidStrings), `${locale} Android strings.xml was not generated`);
    const iosOutput = fs.readFileSync(iosStrings, 'utf8');
    const androidOutput = fs.readFileSync(androidStrings, 'utf8');
    for (const [key, value] of Object.entries(source.ios)) {
      assert.match(iosOutput, new RegExp(`${key} = "${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}";`));
    }
    for (const [key, value] of Object.entries(source.android)) {
      assert.match(androidOutput, new RegExp(`name="${key}"[^>]*>[^<]*${value
        .replace(/&/g, '&amp;')
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    }
  }
});
