const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../..');
const app = require(path.join(root, 'app.json')).expo;
const plugin = require(path.join(root, 'plugins/withNerythVaultBackupExclusion.cjs'));

test('registers SQLCipher backup exclusion after SecureStore', () => {
  const names = app.plugins.map((entry) => Array.isArray(entry) ? entry[0] : entry);
  assert.ok(names.indexOf('expo-secure-store') < names.indexOf('./plugins/withNerythVaultBackupExclusion.cjs'));
  const nerythBackupPlugin = app.plugins.find(
    (entry) => Array.isArray(entry) && entry[0] === './plugins/withNerythVaultBackupExclusion.cjs',
  );
  assert.equal(nerythBackupPlugin[1].evidenceRootDirectoryName, 'NerythEvidence');
  const secureStore = app.plugins.find((entry) => Array.isArray(entry) && entry[0] === 'expo-secure-store');
  assert.equal(secureStore[1].configureAndroidBackup, false, 'Neryth owns the stricter root-wide Android backup policy');
  assert.equal(app.ios.infoPlist.UIFileSharingEnabled, false);
  assert.equal(app.ios.infoPlist.LSSupportsOpeningDocumentsInPlace, false);
});

test('patches only the exact AppDelegate class before any vault can open', () => {
  const source = `import Expo
class AppDelegateHelper {
  func didFinishLaunchingWithOptions() -> Bool { true }
}

class AppDelegate: ExpoAppDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}

final class LaterClass {
  func keepMeSeparate() {}
}
`;
  const patched = plugin.patchSwiftAppDelegate(source, { evidenceRootDirectoryName: 'NerythEvidence' });
  const appDelegateStart = patched.indexOf('class AppDelegate:');
  const laterClassStart = patched.indexOf('final class LaterClass');
  const helperStart = patched.indexOf('private func excludeNerythVaultFromBackup() throws');
  assert.ok(appDelegateStart >= 0 && helperStart > appDelegateStart && helperStart < laterClassStart);
  assert.match(patched, /^import Foundation$/m);
  assert.equal((patched.match(/try excludeNerythVaultFromBackup\(\)/g) ?? []).length, 1);
  assert.match(patched, /values\.isExcludedFromBackup = true/);
  assert.ok(patched.indexOf('try excludeNerythVaultFromBackup()') < patched.indexOf('return super.application'));
  assert.doesNotMatch(patched, /try\?/);
  assert.match(patched, /fatalError\("Neryth protected data backup exclusion failed"\)/);
});

test('excludes SQLite DB/WAL/SHM and the exact Paths.document evidence root', () => {
  const source = `class AppDelegate: ExpoAppDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    true
  }
}
`;
  const patched = plugin.patchSwiftAppDelegate(source, { evidenceRootDirectoryName: 'NerythEvidence' });
  assert.match(patched, /\.documentDirectory, relativePath: "SQLite"/);
  assert.match(patched, /\.documentDirectory, relativePath: "NerythEvidence"/);
  assert.match(patched, /SQLite database, WAL, and SHM files inherit this directory exclusion/);
  const evidenceAdapter = fs.readFileSync(path.join(root, 'src/evidence/native.ts'), 'utf8');
  assert.match(evidenceAdapter, /new Directory\(Paths\.document, 'NerythEvidence'/);
  assert.doesNotMatch(evidenceAdapter, /Paths\.cache|applicationSupport/i);
});

test('fails config generation when the exact AppDelegate launch injection point is absent', () => {
  assert.throws(
    () => plugin.patchSwiftAppDelegate('final class NotAppDelegate {}'),
    /could not locate exact Swift AppDelegate class/,
  );
  assert.throws(
    () => plugin.patchSwiftAppDelegate('class AppDelegate: ExpoAppDelegate {}'),
    /could not locate AppDelegate launch hook/,
  );
  assert.throws(
    () => plugin.patchSwiftAppDelegate('class AppDelegate: ExpoAppDelegate {}', {
      evidenceRootDirectoryName: '../unsafe',
    }),
    /safe directory name/,
  );
});

test('is idempotent without duplicating imports, guards, or helpers', () => {
  const source = `class AppDelegate: ExpoAppDelegate {
  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool { true }
}`;
  const patched = plugin.patchSwiftAppDelegate(source);
  const patchedAgain = plugin.patchSwiftAppDelegate(patched);
  assert.equal(patchedAgain, patched);
  assert.equal((patchedAgain.match(/import Foundation/g) ?? []).length, 1);
  assert.equal((patchedAgain.match(/try excludeNerythVaultFromBackup\(\)/g) ?? []).length, 1);
  assert.equal((patchedAgain.match(/private func excludeNerythVaultFromBackup\(\) throws/g) ?? []).length, 1);
});

test('produces Swift that passes the installed compiler parser', (t) => {
  const result = childProcess.spawnSync('swiftc', ['-frontend', '-parse', '-'], {
    encoding: 'utf8',
    input: plugin.patchSwiftAppDelegate(`
class ExpoAppDelegate {}
class UIApplication { struct LaunchOptionsKey: Hashable {} }
class AppDelegate: ExpoAppDelegate {
  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    true
  }
}
`),
  });
  if (result.error?.code === 'ENOENT') {
    t.skip('Swift compiler is unavailable on this runner');
    return;
  }
  assert.equal(result.status, 0, result.stderr);
});

test('keeps Android cloud backup and device transfer fail-closed', () => {
  const source = fs.readFileSync(path.join(root, 'plugins/withNerythVaultBackupExclusion.cjs'), 'utf8');
  assert.match(source, /android:allowBackup'\] = 'false'/);
  assert.match(source, /<cloud-backup><exclude domain="root" path="\."/);
  assert.match(source, /<device-transfer><exclude domain="root" path="\."/);
});
