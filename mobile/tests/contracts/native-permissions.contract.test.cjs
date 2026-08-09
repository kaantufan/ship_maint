const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const app = require(path.join(mobileRoot, 'app.json')).expo;
const localeCodes = ['ar', 'de', 'en', 'es', 'fr', 'ja', 'ko', 'pt', 'ru', 'tr', 'zh'];
const iosKeys = ['NSCameraUsageDescription', 'NSFaceIDUsageDescription'];
const androidKeys = ['neryth_camera_permission_reason', 'neryth_biometric_permission_reason'];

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
  const secureStore = app.plugins.find((entry) => Array.isArray(entry) && entry[0] === 'expo-secure-store')[1];
  assert.equal(camera.cameraPermission, english.ios.NSCameraUsageDescription);
  assert.equal(secureStore.faceIDPermission, english.ios.NSFaceIDUsageDescription);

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

test('Expo CNG prebuild emits localized iOS and Android native permission resources', (t) => {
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
