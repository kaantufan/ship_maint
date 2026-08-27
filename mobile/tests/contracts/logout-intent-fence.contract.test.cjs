const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const mobileRoot = path.resolve(__dirname, '../..');
const read = (relative) => fs.readFileSync(path.join(mobileRoot, relative), 'utf8');

test('logout intent fence is a real autolinked local Expo module', () => {
  const packageJson = JSON.parse(read('package.json'));
  const moduleConfig = JSON.parse(read('modules/neryth-session-fence/expo-module.config.json'));

  assert.equal(packageJson.dependencies['neryth-session-fence'], 'file:modules/neryth-session-fence');
  assert.deepEqual(moduleConfig.platforms, ['apple', 'android']);
  assert.deepEqual(moduleConfig.apple.modules, ['NerythSessionFenceModule']);
  assert.deepEqual(moduleConfig.android.modules, ['com.neryth.sessionfence.NerythSessionFenceModule']);
});

test('Android fence uses an atomic synced no-backup file outside SecureStore', () => {
  const source = read('modules/neryth-session-fence/android/src/main/java/com/neryth/sessionfence/NerythSessionFenceModule.kt');
  const storage = source.slice(source.indexOf('private fun storageDirectory'), source.indexOf('private fun atomicFile'));

  assert.match(source, /noBackupFilesDir/);
  assert.match(source, /AtomicFile/);
  assert.match(source, /stream\.fd\.sync\(\)/);
  assert.match(source, /Os\.fsync\(descriptor\)/);
  assert.match(source, /OsConstants\.O_RDONLY or OsConstants\.O_NOFOLLOW/);
  assert.match(source, /OsConstants\.S_ISDIR\(Os\.fstat\(descriptor\)\.st_mode\)/);
  assert.doesNotMatch(source, /OsConstants\.O_DIRECTORY/);
  assert.match(source, /UUID\.randomUUID\(\)/);
  assert.match(source, /val existing = readIntent\(file\)\s+if \(existing != null\) return existing/);
  assert.match(storage, /syncDirectory\(parent\)[\s\S]*syncDirectory\(directory\)/);
  assert.doesNotMatch(source, /val existing = try\s*\{/);
  assert.doesNotMatch(source, /SecureStore|KeyStore|SharedPreferences|refresh-token|active-vault-slot/i);
});

test('iOS fence atomically syncs a no-backup Application Support file outside Keychain', () => {
  const source = read('modules/neryth-session-fence/ios/NerythSessionFenceModule.swift');
  const storage = source.slice(source.indexOf('private func storageDirectory'), source.indexOf('private func intentURL'));
  const atomicWrite = source.slice(source.indexOf('private func atomicWriteAndSync'), source.indexOf('private func syncDirectory'));

  assert.match(source, /applicationSupportDirectory/);
  assert.match(source, /isExcludedFromBackup = true/);
  assert.match(source, /fsync\(descriptor\)/);
  assert.match(source, /rename\(temporary\.path, target\.path\)/);
  assert.match(source, /unlink\(target\.path\)/);
  assert.match(source, /completeUntilFirstUserAuthentication/);
  assert.match(source, /if let existing = try readIntent\(\) \{\s+return existing/);
  assert.match(storage, /syncDirectory\(applicationSupport\)[\s\S]*syncDirectory\(directory\)/);
  assert.ok(atomicWrite.indexOf('setAttributes(') < atomicWrite.indexOf('syncFile(temporary)'));
  assert.ok(atomicWrite.indexOf('syncFile(temporary)') < atomicWrite.indexOf('rename(temporary.path, target.path)'));
  assert.doesNotMatch(source, /try\? readIntent\(\)/);
  assert.doesNotMatch(source, /Keychain|SecItem|SecureStore|refresh-token|active-vault-slot/i);
});

test('runtime reads the native intent before credential bootstrap and commits it before logout effects', () => {
  const source = read('src/runtime/composition.ts');
  const readHelper = source.slice(
    source.indexOf('private async readLogoutIntentFence'),
    source.indexOf('private enterColdStartLogoutRecovery'),
  );
  const start = source.indexOf('private async executeStart(): Promise<void>');
  const logout = source.indexOf('private async executeLogout(');
  assert.ok(start >= 0 && logout > start);
  const startBody = source.slice(start, logout);
  assert.match(readHelper, /logoutIntentFence\.read\(\)/);
  assert.match(readHelper, /boundedLogoutOperation\(this\.logoutIntentReadAttempt\)/);
  assert.ok(startBody.indexOf('readLogoutIntentFence()') >= 0);
  assert.ok(startBody.indexOf('readLogoutIntentFence()') < startBody.indexOf('loadActiveVaultSlot(this.secrets)'));
  assert.ok(startBody.indexOf('readLogoutIntentFence()') < startBody.indexOf("this.secrets.get(ACTIVE_REFRESH_TOKEN_KEY"));

  const logoutBody = source.slice(logout, source.indexOf('private async completeScopedLogout', logout));
  assert.ok(logoutBody.indexOf('ensureLogoutIntentFence()') >= 0);
  assert.match(logoutBody, /pendingDurableLogoutContinuation = \(\) => this\.executeLogout\(serverRevocation\)/);
  assert.ok(logoutBody.indexOf('ensureLogoutIntentFence()') < logoutBody.indexOf('serverLogoutTask()'));
  assert.ok(logoutBody.indexOf('ensureLogoutIntentFence()') < logoutBody.indexOf('this.session = null'));

  const currentRevoke = source.slice(
    source.indexOf('private revokeCurrentDeviceAndClose('),
    source.indexOf('private async executeLogout(', source.indexOf('private revokeCurrentDeviceAndClose(')),
  );
  assert.ok(currentRevoke.indexOf('beginLogoutFence()') >= 0);
  assert.ok(currentRevoke.indexOf('beginLogoutFence()') < currentRevoke.indexOf('executeLogout(revokeCurrent)'));
  assert.doesNotMatch(currentRevoke, /\.logout\(/);
});

test('native begin never overwrites a corrupt or unreadable existing intent', () => {
  const android = read('modules/neryth-session-fence/android/src/main/java/com/neryth/sessionfence/NerythSessionFenceModule.kt');
  const ios = read('modules/neryth-session-fence/ios/NerythSessionFenceModule.swift');
  const androidBegin = android.slice(android.indexOf('private fun beginIntent'), android.indexOf('private fun readIntent()'));
  const iosBegin = ios.slice(ios.indexOf('private func beginIntent'), ios.indexOf('private func readIntent()'));

  assert.ok(androidBegin.indexOf('readIntent(file)') < androidBegin.indexOf('UUID.randomUUID()'));
  assert.doesNotMatch(androidBegin, /catch|runCatching|getOrNull/);
  assert.ok(iosBegin.indexOf('try readIntent()') < iosBegin.indexOf('UUID().uuidString'));
  assert.doesNotMatch(iosBegin, /try\?|catch/);
});
