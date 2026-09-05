const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const test = require('node:test');
const { PNG } = require('pngjs');
const plistModule = require('@expo/plist');

const mobileRoot = path.resolve(__dirname, '../..');
const app = require(path.join(mobileRoot, 'app.json')).expo;
const eas = require(path.join(mobileRoot, 'eas.json'));
const pkg = require(path.join(mobileRoot, 'package.json'));
const plist = plistModule.default ?? plistModule;

const canonicalize = (value) => {
  if (Array.isArray(value)) {
    return value
      .map(canonicalize)
      .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalize(value[key])])
    );
  }
  return value;
};

const pluginOptions = (name) => {
  const entry = app.plugins.find((plugin) =>
    Array.isArray(plugin) ? plugin[0] === name : plugin === name
  );
  return Array.isArray(entry) ? entry[1] : undefined;
};

test('pins the Expo 57 store identity and development-build runtime', () => {
  assert.equal(app.name, 'Neryth CMMS');
  assert.equal(app.ios.bundleIdentifier, 'com.neryth.cmms');
  assert.equal(app.android.package, 'com.neryth.cmms');
  assert.equal(app.scheme, 'neryth');
  assert.equal(app.ios.deploymentTarget, '16.4');
  assert.equal(pkg.dependencies.expo, '~57.0.19');
  assert.equal(pkg.dependencies['expo-dev-client'], '~57.0.18');
  assert.equal(pkg.dependencies['expo-router'], '~57.0.18');
  assert.equal(pkg.dependencies['react-native'], '0.86.3');
  assert.equal(pkg.dependencies['react-native-reanimated'], '4.5.1');
  assert.equal(pkg.dependencies['react-native-worklets'], '0.10.1');
  assert.equal(pkg.dependencies.react, '19.2.3');
  assert.equal(pkg.main, 'expo-router/entry');
  assert.deepEqual(pluginOptions('expo-dev-client'), {
    addGeneratedScheme: false,
    embeddedBundle: true,
    showMenuAtLaunch: false,
    skipOnboarding: true,
  });
});

test('disables Android native-stack transitions for the RN 0.86 Fabric mount boundary', () => {
  const rootLayout = fs.readFileSync(path.join(mobileRoot, 'src/app/_layout.tsx'), 'utf8');

  assert.match(rootLayout, /import \{ Platform \} from 'react-native';/);
  assert.match(rootLayout, /animation:\s*Platform\.OS === 'android' \? 'none' : 'default'/);
});

test('enables SQLCipher for both CNG platforms and pins native targets', () => {
  const sqlite = pluginOptions('expo-sqlite');
  const build = pluginOptions('expo-build-properties');

  assert.equal(sqlite.useSQLCipher, true);
  assert.equal(sqlite.android.useSQLCipher, true);
  assert.equal(sqlite.ios.useSQLCipher, true);
  assert.deepEqual(build.android, {
    minSdkVersion: 29,
    compileSdkVersion: 36,
    targetSdkVersion: 36,
    usesCleartextTraffic: false,
  });
  assert.equal(build.ios.deploymentTarget, '16.4');
});

test('disables OTA and carries no project IDs, credentials, or placeholder values', () => {
  assert.equal(app.updates.enabled, false);
  assert.equal(app.runtimeVersion, undefined);
  assert.equal(app.extra?.eas?.projectId, undefined);
  assert.equal(app.updates.url, undefined);

  const serialized = JSON.stringify({ app, eas }).toLowerCase();
  assert.doesNotMatch(serialized, /projectid|serviceaccountkeypath|ascapikey|your-|placeholder/);
  assert.deepEqual(Object.keys(eas.build).sort(), [
    'development', 'preview', 'production', 'production-apk',
  ]);
  assert.equal(eas.build.development.developmentClient, true);
  assert.equal(eas.build.production.environment, 'production');
  assert.equal(eas.build.production.developmentClient, false);
  assert.equal(eas.build.production.distribution, 'store');
  assert.equal(eas.build.production.android.buildType, 'app-bundle');
  assert.equal(eas.build['production-apk'].extends, 'production');
  assert.equal(eas.build['production-apk'].environment, 'production');
  assert.equal(eas.build['production-apk'].developmentClient, false);
  assert.equal(eas.build['production-apk'].distribution, 'internal');
  assert.equal(eas.build['production-apk'].android.buildType, 'apk');
  assert.equal(eas.submit, undefined);
});

test('uses HTTPS-only transport and an explicit minimal permission allowlist', () => {
  const forbidden = [
    'android.permission.RECORD_AUDIO',
    'android.permission.READ_MEDIA_IMAGES',
    'android.permission.READ_MEDIA_VIDEO',
    'android.permission.READ_EXTERNAL_STORAGE',
    'android.permission.WRITE_EXTERNAL_STORAGE',
    'android.permission.ACCESS_FINE_LOCATION',
    'android.permission.ACCESS_COARSE_LOCATION',
    'android.permission.READ_CONTACTS',
    'android.permission.WRITE_CONTACTS',
    'android.permission.SYSTEM_ALERT_WINDOW',
    'android.permission.RECEIVE_BOOT_COMPLETED',
    'android.permission.VIBRATE',
    'com.google.android.gms.permission.AD_ID',
  ];
  const permissions = app.android.permissions ?? [];
  const camera = pluginOptions('expo-camera');

  assert.deepEqual(permissions, []);
  assert.equal(camera.recordAudioAndroid, false);
  assert.equal(camera.microphonePermission, false);
  assert.equal(camera.barcodeScannerEnabled, true);
  assert.match(camera.cameraPermission, /private maintenance evidence/i);
  for (const permission of forbidden) {
    assert.ok(app.android.blockedPermissions.includes(permission));
  }
  assert.equal(app.ios.infoPlist.NSAppTransportSecurity.NSAllowsArbitraryLoads, false);
  assert.equal(app.ios.infoPlist.NSAppTransportSecurity.NSAllowsLocalNetworking, false);
  assert.equal(app.ios.infoPlist.NSPhotoLibraryUsageDescription, undefined);
  assert.equal(app.ios.infoPlist.NSLocationWhenInUseUsageDescription, undefined);
  assert.equal(app.ios.infoPlist.NSMicrophoneUsageDescription, undefined);
  assert.equal(app.ios.infoPlist.NSUserTrackingUsageDescription, undefined);
  assert.match(app.ios.infoPlist.NSCameraUsageDescription, /private maintenance evidence/i);
});

test('keeps the reviewed Apple privacy inventory authoritative in Expo config', () => {
  const expectedManifestPath = path.resolve(
    mobileRoot,
    '../docs/mobile-v1/privacy/PrivacyInfo.expected.xcprivacy'
  );
  const expectedManifest = plist.parse(fs.readFileSync(expectedManifestPath, 'utf8'));
  const build = pluginOptions('expo-build-properties');

  assert.equal(app.ios.privacyManifests.NSPrivacyTracking, false);
  assert.deepEqual(app.ios.privacyManifests.NSPrivacyTrackingDomains, []);
  assert.ok(app.ios.privacyManifests.NSPrivacyCollectedDataTypes.length > 0);
  assert.deepEqual(
    canonicalize(app.ios.privacyManifests),
    canonicalize(expectedManifest),
    'Expo privacy config must match the reviewed store inventory'
  );
  assert.equal(build.ios.privacyManifestAggregationEnabled, true);
});

test('removes the legacy prototype dependency surface', () => {
  const names = Object.keys(pkg.dependencies);
  for (const dependency of [
    '@nozbe/watermelondb',
    '@notifee/react-native',
    'expo-media-library',
    'expo-image-picker',
    '@react-navigation/native',
  ]) {
    assert.ok(!names.includes(dependency), `${dependency} must not remain`);
  }
});

test('references valid store artwork', () => {
  const artwork = [
    app.icon,
    app.android.adaptiveIcon.foregroundImage,
    app.android.adaptiveIcon.monochromeImage,
    pluginOptions('expo-splash-screen').image,
    pluginOptions('expo-splash-screen').dark.image,
  ];
  const expected = new Map([
    [app.icon, { width: 1024, height: 1024, hasAlpha: false }],
    [app.android.adaptiveIcon.foregroundImage, { width: 1024, height: 1024, hasAlpha: true }],
    [app.android.adaptiveIcon.monochromeImage, { width: 432, height: 432, hasAlpha: true }],
    [pluginOptions('expo-splash-screen').image, { width: 2048, height: 2048, hasAlpha: false }],
    [pluginOptions('expo-splash-screen').dark.image, { width: 2048, height: 2048, hasAlpha: false }],
  ]);
  const hashes = new Set();

  for (const relativePath of artwork) {
    const absolutePath = path.resolve(mobileRoot, relativePath);
    const image = fs.readFileSync(absolutePath);
    assert.ok(image.length > 1024, `${relativePath} is not production artwork`);
    assert.equal(image.subarray(1, 4).toString(), 'PNG');

    const width = image.readUInt32BE(16);
    const height = image.readUInt32BE(20);
    const colorType = image.readUInt8(25);
    assert.deepEqual(
      { width, height, hasAlpha: colorType === 4 || colorType === 6 },
      expected.get(relativePath),
      `${relativePath} dimensions/alpha`
    );
    hashes.add(crypto.createHash('sha256').update(image).digest('hex'));
  }
  assert.equal(hashes.size, artwork.length, 'artwork files must be unique');
});

test('uses genuinely different light and dark splash pixels', () => {
  const splash = pluginOptions('expo-splash-screen');
  const light = PNG.sync.read(fs.readFileSync(path.resolve(mobileRoot, splash.image)));
  const dark = PNG.sync.read(fs.readFileSync(path.resolve(mobileRoot, splash.dark.image)));

  const inspect = (image) => {
    let luminanceTotal = 0;
    let alphaMinimum = 255;
    let samples = 0;
    for (let pixel = 0; pixel < image.width * image.height; pixel += 257) {
      const offset = pixel * 4;
      const red = image.data[offset] / 255;
      const green = image.data[offset + 1] / 255;
      const blue = image.data[offset + 2] / 255;
      const alpha = image.data[offset + 3];
      luminanceTotal += (0.2126 * red) + (0.7152 * green) + (0.0722 * blue);
      alphaMinimum = Math.min(alphaMinimum, alpha);
      samples += 1;
    }
    return { averageLuminance: luminanceTotal / samples, alphaMinimum };
  };

  const lightMetrics = inspect(light);
  const darkMetrics = inspect(dark);
  assert.equal(lightMetrics.alphaMinimum, 255);
  assert.equal(darkMetrics.alphaMinimum, 255);
  assert.ok(lightMetrics.averageLuminance > 0.7, JSON.stringify(lightMetrics));
  assert.ok(darkMetrics.averageLuminance < 0.25, JSON.stringify(darkMetrics));
  assert.ok(lightMetrics.averageLuminance - darkMetrics.averageLuminance > 0.5);
});
