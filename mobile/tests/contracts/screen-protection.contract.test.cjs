const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const mobileRoot = path.resolve(__dirname, '../..');
const read = (relativePath) => fs.readFileSync(path.join(mobileRoot, relativePath), 'utf8');

test('pins the SDK 57 screen-capture module without adding capture-detection permissions', () => {
  const pkg = require(path.join(mobileRoot, 'package.json'));
  const lock = require(path.join(mobileRoot, 'package-lock.json'));
  const app = require(path.join(mobileRoot, 'app.json')).expo;
  const dependencyManifest = read('node_modules/expo-screen-capture/android/src/main/AndroidManifest.xml');
  const dependencySource = read(
    'node_modules/expo-screen-capture/android/src/main/java/expo/modules/screencapture/ScreenCaptureModule.kt',
  );
  const patchPath = path.join(mobileRoot, 'patches/expo-screen-capture+57.0.4.patch');

  assert.equal(pkg.dependencies['expo-screen-capture'], '~57.0.4');
  assert.equal(lock.packages['node_modules/expo-screen-capture'].version, '57.0.4');
  assert.deepEqual(pkg.expo?.autolinking?.android?.buildFromSource, ['expo-screen-capture']);
  assert.equal(pkg.devDependencies['patch-package'], '8.0.1');
  assert.equal(pkg.scripts.postinstall, 'patch-package --error-on-fail');
  assert.ok(fs.existsSync(patchPath), 'the pinned native remediation patch is missing');
  const patch = fs.readFileSync(patchPath, 'utf8');
  assert.match(patch, /node_modules\/expo-screen-capture\/android\/src\/main\/java\/expo\/modules\/screencapture\/ScreenCaptureModule\.kt/);
  assert.match(patch, /hasScreenCaptureDetectionPermission/);
  assert.match(patch, /hasMediaScreenshotPermission/);
  assert.match(patch, /registerScreenCaptureCallback/);
  assert.match(patch, /unregisterScreenCaptureCallback/);
  assert.deepEqual(app.android.permissions, []);
  assert.ok(app.android.blockedPermissions.includes('android.permission.READ_MEDIA_IMAGES'));
  assert.match(dependencyManifest, /android\.permission\.DETECT_SCREEN_CAPTURE/);
  assert.ok(app.android.blockedPermissions.includes('android.permission.DETECT_SCREEN_CAPTURE'));
  assert.ok(!app.plugins.some((entry) => (Array.isArray(entry) ? entry[0] : entry) === 'expo-screen-capture'));

  assert.match(dependencySource, /hasScreenCaptureDetectionPermission\(\)/);
  assert.match(dependencySource, /Manifest\.permission\.DETECT_SCREEN_CAPTURE/);
  assert.match(dependencySource, /PackageManager\.PERMISSION_GRANTED/);
  assert.match(dependencySource, /hasMediaScreenshotPermission\(\)/);
  assert.match(dependencySource, /checkSelfPermission\(Manifest\.permission\.DETECT_SCREEN_CAPTURE\) == PackageManager\.PERMISSION_GRANTED/);
  assert.match(dependencySource, /Manifest\.permission\.READ_MEDIA_IMAGES/);
  assert.match(dependencySource, /Manifest\.permission\.READ_EXTERNAL_STORAGE/);
  assert.match(dependencySource, /checkSelfPermission\(permission\) == PackageManager\.PERMISSION_GRANTED/);
  assert.match(dependencySource, /if \(hasScreenCaptureDetectionPermission\(\)\)/);
  assert.match(dependencySource, /if \(Build\.VERSION\.SDK_INT < Build\.VERSION_CODES\.UPSIDE_DOWN_CAKE && hasMediaScreenshotPermission\(\)\)/);
  assert.match(dependencySource, /if \(isRegistered \|\| !hasScreenCaptureDetectionPermission\(\)\)/);
  assert.match(dependencySource, /if \(hasScreenCaptureDetectionPermission\(\)\) \{[\s\S]*unregisterScreenCaptureCallback/);
  assert.match(dependencySource, /AsyncFunction<Unit>\("preventScreenCapture"\) \{\n      currentActivity\.window\.addFlags\(WindowManager\.LayoutParams\.FLAG_SECURE\)\n    \}\.runOnQueue\(Queues\.MAIN\)/);
  assert.match(dependencySource, /AsyncFunction<Unit>\("allowScreenCapture"\) \{\n      currentActivity\.window\.clearFlags\(WindowManager\.LayoutParams\.FLAG_SECURE\)\n    \}\.runOnQueue\(Queues\.MAIN\)/);
});

test('owns one private fixed-key bounded native arm with iOS app-switcher protection', () => {
  const source = read('src/security/screenProtection.ts');

  assert.match(source, /const SCREEN_PROTECTION_KEY = ['"]neryth\.[^'"]+['"]/);
  assert.doesNotMatch(source, /export const SCREEN_PROTECTION_KEY/);
  assert.match(source, /SCREEN_PROTECTION_ARM_TIMEOUT_MS = 5_000/);
  assert.match(source, /import\(['"]expo-screen-capture['"]\)/);
  assert.doesNotMatch(source, /^import .* from ['"]expo-screen-capture['"];$/m);
  assert.match(source, /preventScreenCaptureAsync\(SCREEN_PROTECTION_KEY\)/);
  assert.match(source, /enableAppSwitcherProtectionAsync\(1\)/);
  assert.doesNotMatch(source, /allowScreenCaptureAsync|disableAppSwitcherProtectionAsync/);
  assert.doesNotMatch(source, /__DEV__|EXPO_PUBLIC|E2E|console\./);
});

test('wraps the production runtime at root and keeps background content out of the accessibility tree', () => {
  const layout = read('src/app/_layout.tsx');
  const boundary = read('src/components/ScreenProtectionBoundary.tsx');

  assert.match(layout, /<ScreenProtectionBoundary>[\s\S]*<MobileRuntimeProvider>/);
  assert.match(layout, /<\/MobileRuntimeProvider>[\s\S]*<\/ScreenProtectionBoundary>/);
  assert.match(boundary, /accessibilityElementsHidden=\{shielded\}/);
  assert.match(boundary, /importantForAccessibility=\{shielded \? 'no-hide-descendants' : 'auto'\}/);
  assert.match(boundary, /testID="screen-protection-shield"/);
  assert.doesNotMatch(boundary, /__DEV__|EXPO_PUBLIC|E2E/);
});

test('ships reviewed screen-protection guidance in every supported locale', () => {
  const localeDirectory = path.join(mobileRoot, 'src/i18n/locales');
  const localeFiles = fs.readdirSync(localeDirectory).filter((file) => file.endsWith('.json')).sort();
  assert.deepEqual(localeFiles, ['ar.json', 'de.json', 'en.json', 'es.json', 'fr.json', 'ja.json', 'ko.json', 'pt.json', 'ru.json', 'tr.json', 'zh.json']);

  for (const file of localeFiles) {
    const locale = JSON.parse(read(`src/i18n/locales/${file}`));
    const copy = locale.screenProtection;
    assert.equal(typeof copy?.armingTitle, 'string', file);
    assert.equal(typeof copy?.armingDescription, 'string', file);
    assert.equal(typeof copy?.failureTitle, 'string', file);
    assert.equal(typeof copy?.failureDescription, 'string', file);
    assert.equal(typeof copy?.timeoutTitle, 'string', file);
    assert.equal(typeof copy?.timeoutDescription, 'string', file);
    assert.equal(typeof copy?.retry, 'string', file);
    assert.ok(Object.values(copy).every((value) => typeof value === 'string' && value.trim().length > 0), file);
  }
});
