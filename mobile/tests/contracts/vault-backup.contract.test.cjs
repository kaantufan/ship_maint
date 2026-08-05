const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const app = require(path.join(root, 'app.json')).expo;
const plugin = require(path.join(root, 'plugins/withNerythVaultBackupExclusion.cjs'));

test('registers SQLCipher backup exclusion after SecureStore', () => {
  const names = app.plugins.map((entry) => Array.isArray(entry) ? entry[0] : entry);
  assert.ok(names.indexOf('expo-secure-store') < names.indexOf('./plugins/withNerythVaultBackupExclusion.cjs'));
  const secureStore = app.plugins.find((entry) => Array.isArray(entry) && entry[0] === 'expo-secure-store');
  assert.equal(secureStore[1].configureAndroidBackup, false, 'Neryth owns the stricter root-wide Android backup policy');
  assert.equal(app.ios.infoPlist.UIFileSharingEnabled, false);
  assert.equal(app.ios.infoPlist.LSSupportsOpeningDocumentsInPlace, false);
});

test('patches Swift launch before any vault can open and excludes the whole SQLite directory', () => {
  const source = `import Expo\nclass AppDelegate: ExpoAppDelegate {\n  override func application(\n    _ application: UIApplication,\n    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil\n  ) -> Bool {\n    return super.application(application, didFinishLaunchingWithOptions: launchOptions)\n  }\n}\n`;
  const patched = plugin.patchSwiftAppDelegate(source);
  assert.match(patched, /excludeNerythVaultFromBackup\(\)/);
  assert.match(patched, /values\.isExcludedFromBackup = true/);
  assert.ok(patched.indexOf('excludeNerythVaultFromBackup()') < patched.indexOf('return super.application'));
});

test('keeps Android cloud backup and device transfer fail-closed', () => {
  const source = fs.readFileSync(path.join(root, 'plugins/withNerythVaultBackupExclusion.cjs'), 'utf8');
  assert.match(source, /android:allowBackup'\] = 'false'/);
  assert.match(source, /<cloud-backup><exclude domain="root" path="\."/);
  assert.match(source, /<device-transfer><exclude domain="root" path="\."/);
});
