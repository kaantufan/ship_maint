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
  assert.match(source, /val existing = readIntent\(file\)[\s\S]*?if \(existing != null\) \{[\s\S]*?return existing/);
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
  assert.match(source, /if let existing = try readIntent\(\) \{[\s\S]*?return existing/);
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
  const credentialHelperStart = source.indexOf('private trackCredentialPublication');
  const credentialHelperEnd = source.indexOf('private async removeRefreshCredentialThroughFence', credentialHelperStart);
  assert.ok(credentialHelperStart >= 0 && credentialHelperEnd > credentialHelperStart);
  const credentialHelper = source.slice(credentialHelperStart, credentialHelperEnd);
  const nativeIntentRead = startBody.indexOf('readLogoutIntentFence()');
  const vaultLocatorRead = startBody.indexOf('loadActiveVaultSlot(this.secrets)');
  const credentialReads = startBody.match(
    /this\.credentialSecretStore\.get\(ACTIVE_REFRESH_TOKEN_KEY, 'REFRESH_TOKEN'\)/g,
  ) ?? [];
  const protectedCredentialReads = startBody.match(
    /this\.trackCredentialPublication\(\s*\(\) => this\.credentialSecretStore\.get\(ACTIVE_REFRESH_TOKEN_KEY, 'REFRESH_TOKEN'\),?\s*\)/g,
  ) ?? [];
  assert.match(readHelper, /logoutIntentFence\.read\(\)/);
  assert.match(readHelper, /boundedLogoutOperation\(this\.logoutIntentReadAttempt\)/);
  assert.match(credentialHelper, /credentialPublicationCoordinator\.runExclusive\(operation\)/);
  assert.ok(nativeIntentRead >= 0);
  assert.ok(vaultLocatorRead > nativeIntentRead);
  assert.ok(credentialReads.length > 0);
  assert.equal(protectedCredentialReads.length, credentialReads.length);
  assert.ok(startBody.indexOf("this.credentialSecretStore.get(ACTIVE_REFRESH_TOKEN_KEY, 'REFRESH_TOKEN')") > nativeIntentRead);
  assert.doesNotMatch(startBody, /this\.secrets\.get\(ACTIVE_REFRESH_TOKEN_KEY/);

  const logoutBody = source.slice(logout, source.indexOf('private async completeScopedLogout', logout));
  assert.match(logoutBody, /ensureLogoutIntentFence\([^)]*\)/);
  assert.match(
    logoutBody,
    /pendingDurableLogoutContinuation = \(\) => this\.executeLogout\(\s*serverLogoutTaskAtIntent \?\? undefined,\s*accessTokenAtIntent,\s*\)/,
  );
  const nativeIntentReservation = logoutBody.search(/ensureLogoutIntentFence\([^)]*\)/);
  assert.ok(nativeIntentReservation >= 0);
  assert.ok(nativeIntentReservation < logoutBody.indexOf('serverLogoutTask()'));
  assert.ok(nativeIntentReservation < logoutBody.indexOf('this.session = null'));

  const lateRecoveryStart = source.indexOf('private async publishLateSessionRevocationRecovery(');
  const lateRecoveryEnd = source.indexOf('private async quiesceAuthorityFlights', lateRecoveryStart);
  assert.ok(lateRecoveryStart >= 0 && lateRecoveryEnd > lateRecoveryStart);
  const lateRecovery = source.slice(lateRecoveryStart, lateRecoveryEnd);
  assert.match(lateRecovery, /ensureLogoutIntentFenceReadback\(\)/);
  assert.ok(lateRecovery.indexOf('ensureLogoutIntentFenceReadback()')
    < lateRecovery.indexOf("sparseLogoutSteps.set('SERVER'"));

  const currentRevoke = source.slice(
    source.indexOf('private revokeCurrentDeviceAndClose('),
    source.indexOf('private async executeLogout(', source.indexOf('private revokeCurrentDeviceAndClose(')),
  );
  assert.ok(currentRevoke.indexOf('beginLogoutFence()') >= 0);
  assert.ok(currentRevoke.indexOf('beginLogoutFence()') < currentRevoke.indexOf('executeLogout(revokeCurrent)'));
  assert.doesNotMatch(currentRevoke, /\.logout\(/);
});

test('production factory shares credential authority while direct composition remains isolated', () => {
  const source = read('src/runtime/composition.ts');
  const sharedStart = source.indexOf('const PROCESS_SHARED_ACTIVE_REFRESH_COORDINATOR_KEY');
  const sharedCommentStart = source.lastIndexOf('// The active refresh credential', sharedStart);
  const sharedEnd = source.indexOf('type BoundedLogoutOperation', sharedStart);
  const sharedTopology = source.slice(sharedCommentStart, sharedEnd);
  const constructorStart = source.indexOf('constructor(private readonly dependencies: MobileRuntimeDependencies)');
  const constructorEnd = source.indexOf('this.credentialOwner =', constructorStart);
  const directComposition = source.slice(constructorStart, constructorEnd);
  const factoryStart = source.indexOf('export function createProductionMobileRuntime(');
  const productionFactory = source.slice(factoryStart);

  assert.ok(sharedCommentStart >= 0 && sharedStart > sharedCommentStart && sharedEnd > sharedStart);
  assert.ok(constructorStart >= 0 && constructorEnd > constructorStart);
  assert.ok(factoryStart >= 0);
  assert.match(
    sharedTopology,
    /Symbol\.for\(\s*'neryth\.mobile\.active-refresh-credential-coordinator\.v1',?\s*\)/,
  );
  assert.match(sharedTopology, /v1.*versions this coordinator method\/invariant contract/);
  const coordinatorMethods = [
    'createOwner',
    'pendingFlights',
    'fence',
    'runExclusive',
    'publish',
    'publishThroughFence',
    'readAndClaim',
    'rotateIfOwner',
    'commitIfOwner',
    'removePublication',
    'removeIfOwner',
    'removeThroughFence',
  ];
  assert.match(sharedTopology, /const ACTIVE_REFRESH_COORDINATOR_METHODS = \[/);
  for (const method of coordinatorMethods) {
    assert.match(sharedTopology, new RegExp(`['"]${method}['"]`));
  }
  assert.match(
    sharedTopology,
    /ACTIVE_REFRESH_COORDINATOR_METHODS\.every\(\s*\(method\) => typeof Reflect\.get\(value, method\) === 'function'/,
  );
  assert.match(sharedTopology, /Reflect\.get\(host, PROCESS_SHARED_ACTIVE_REFRESH_COORDINATOR_KEY\)/);
  assert.match(sharedTopology, /Reflect\.has\(host, PROCESS_SHARED_ACTIVE_REFRESH_COORDINATOR_KEY\)/);
  assert.match(
    sharedTopology,
    /const ACTIVE_REFRESH_COORDINATOR_CONFLICT\s*=\s*'MOBILE_ACTIVE_REFRESH_COORDINATOR_CONFLICT'/,
  );
  assert.match(sharedTopology, /if \(hasSlot\) \{[\s\S]*throw new Error\(ACTIVE_REFRESH_COORDINATOR_CONFLICT\)/);
  assert.match(
    sharedTopology,
    /const coordinator = new ActiveRefreshCredentialCoordinator\(ACTIVE_REFRESH_TOKEN_KEY\)/,
  );
  assert.match(
    sharedTopology,
    /const installed = Reflect\.defineProperty\(host, PROCESS_SHARED_ACTIVE_REFRESH_COORDINATOR_KEY, \{\s*configurable: false,\s*enumerable: false,\s*value: coordinator,\s*writable: false,\s*\}\)/,
  );
  assert.match(
    sharedTopology,
    /if \(!installed \|\| Reflect\.get\(host, PROCESS_SHARED_ACTIVE_REFRESH_COORDINATOR_KEY\) !== coordinator\s*\|\| !hasActiveRefreshCoordinatorSurface\(coordinator\)\)/,
  );
  assert.match(
    sharedTopology,
    /throw new Error\(ACTIVE_REFRESH_COORDINATOR_CONFLICT\)/,
  );
  assert.match(
    directComposition,
    /this\.credentialPublicationCoordinator = dependencies\.credentialPublicationCoordinator[\s\S]*\?\? new ActiveRefreshCredentialCoordinator\(ACTIVE_REFRESH_TOKEN_KEY\)/,
  );
  assert.doesNotMatch(directComposition, /processSharedActiveRefreshCredentialCoordinator/);
  assert.equal(
    (productionFactory.match(/processSharedActiveRefreshCredentialCoordinator\(\)/g) ?? []).length,
    1,
  );
  assert.match(
    productionFactory,
    /const credentialPublicationCoordinator = processSharedActiveRefreshCredentialCoordinator\(\)[\s\S]*return new ProductionMobileRuntime\(\{[\s\S]*credentialPublicationCoordinator,/,
  );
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
