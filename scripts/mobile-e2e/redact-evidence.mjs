#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const SECRET_KEY = '(?:authorization|cookie|set-cookie|password|passphrase|token|access[_-]?token|refresh[_-]?token|challenge[_-]?token|workspace[_-]?token|lease[_-]?token|jwt|secret|signature|sig|cap(?:ability)?|api[_-]?key|uploadId)';
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const HEX_TOKEN_PATTERN = /(?<![0-9a-f])[0-9a-f]{40,128}(?![0-9a-f])/gi;
const ENTROPY_PATTERN = /\b[A-Za-z0-9+/_-]{40,512}\b/g;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;
const IMAGE_PATTERN = /^sha256:([0-9a-f]{64})$/i;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function entropy(value) {
  const counts = new Map();
  for (const character of value) counts.set(character, (counts.get(character) || 0) + 1);
  let result = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    result -= probability * Math.log2(probability);
  }
  return result;
}

function isSafeEvidenceIdentifier(value, offset, source, safeRepositoryPaths, safeIdentifiers) {
  if (safeIdentifiers.has(value)) return true;
  const before = source.slice(Math.max(0, offset - 96), offset);
  const suffix = /^([A-Za-z0-9._()/-]*)"/.exec(source.slice(offset + value.length));
  const completePath = suffix ? `${value}${suffix[1]}` : '';
  if (/"path"\s*:\s*"$/.test(before) && safeRepositoryPaths.has(completePath)) return true;
  return /^[0-9a-f]{32,64}\/storage$/i.test(value)
    && /\/(?:private\/)?tmp\/neryth-mobile-e2e\.$/.test(before);
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function parseJsonObject(input, artifactName) {
  let value;
  try { value = JSON.parse(input); } catch {
    throw new Error(`${artifactName} evidence is not valid JSON`);
  }
  if (!value || Array.isArray(value) || typeof value !== 'object') {
    throw new Error(`${artifactName} evidence is not an object`);
  }
  return value;
}

function exactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && canonical(Object.keys(value).sort()) === canonical([...keys].sort());
}

function validateFixtureManifestV2(value) {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!exactKeys(value, [
    'schemaVersion', 'runNonce', 'nativePlatform', 'companyId', 'databaseFingerprint', 'uploadHostname',
    'uploadOrigin', 'storageRoot', 'accountAccess', 'fixture',
  ]) || value.schemaVersion !== 2 || !/^[0-9a-f]{32,64}$/.test(value.runNonce ?? '')
      || !['NONE', 'IOS_SIMULATOR', 'ANDROID_EMULATOR'].includes(value.nativePlatform)
      || !uuid.test(value.companyId ?? '') || !SHA256_PATTERN.test(value.databaseFingerprint ?? '')
      || typeof value.uploadHostname !== 'string' || typeof value.uploadOrigin !== 'string'
      || typeof value.storageRoot !== 'string'
      || !exactKeys(value.fixture, [
        'facilityId', 'systemId', 'assetId', 'workOrderId', 'checklistItemIds', 'principalIds',
        'emails', 'meter', 'accounts', 'scenarios', 'scope',
      ])
      || !exactKeys(value.fixture.accounts, ['readOnly', 'privacy'])
      || !exactKeys(value.accountAccess, ['subscriptionId', 'status', 'source'])
      || !exactKeys(value.fixture.principalIds, [
        'technician', 'requester', 'manager', 'otherTechnician', 'decoyTechnician',
      ])
      || !exactKeys(value.fixture.emails, [
        'technician', 'requester', 'manager', 'otherTechnician', 'decoyTechnician',
        'readOnlyTechnician', 'privacyTechnician',
      ])
      || !exactKeys(value.fixture.meter, ['baseReading', 'expectedVersion'])
      || !exactKeys(value.fixture.accounts.readOnly, [
        'companyId', 'facilityId', 'principalId', 'email', 'accountAccess',
      ])
      || !exactKeys(value.fixture.accounts.readOnly.accountAccess, [
        'subscriptionId', 'status', 'source', 'mode', 'readOnlyEndsAt',
      ])
      || !exactKeys(value.fixture.accounts.privacy, [
        'companyId', 'facilityId', 'principalId', 'email', 'deviceId', 'deletionRequestId', 'accountAccess',
      ])
      || !exactKeys(value.fixture.accounts.privacy.accountAccess, [
        'subscriptionId', 'status', 'source', 'mode', 'deletionRequestedAt',
      ])
      || !exactKeys(value.fixture.scenarios, [
        'baseline', 'multiWork', 'multipartConflict', 'approval', 'deviceRevocation', 'nativeVerification',
      ])
      || !exactKeys(value.fixture.scenarios.baseline, [
        'companyId', 'principalId', 'facilityId', 'workOrderIds',
      ])
      || !exactKeys(value.fixture.scenarios.multiWork, [
        'companyId', 'principalId', 'facilityId', 'workOrderIds', 'workGraphs',
      ])
      || !Array.isArray(value.fixture.scenarios.multiWork.workGraphs)
      || value.fixture.scenarios.multiWork.workGraphs.some((graph) => !exactKeys(graph, [
        'workOrderId', 'checklistItemIds', 'assetId', 'workOrderVersion', 'expectedVersion',
      ]))
      || !exactKeys(value.fixture.scenarios.multipartConflict, [
        'companyId', 'principalId', 'facilityId', 'workOrderId', 'checklistItemIds',
        'assetId', 'expectedVersion', 'injectedVersion',
      ])
      || !exactKeys(value.fixture.scenarios.approval, [
        'companyId', 'principalId', 'facilityId', 'workOrderId', 'maintenanceRecordId',
        'expectedVersion', 'expectedInitialReviewStatus', 'command', 'expectedReviewStatus',
      ])
      || !exactKeys(value.fixture.scenarios.deviceRevocation, [
        'companyId', 'principalId', 'targetDeviceId',
      ])
      || !exactKeys(value.fixture.scenarios.nativeVerification, ['baseline', 'multipartConflict', 'approval'])) {
    throw new Error('Fixture manifest evidence failed its strict schema v2 boundary');
  }
  if (!exactKeys(value.fixture.scope, [
    'decoyCompanyId', 'unauthorizedFacilityId', 'otherPrincipalWorkOrderId',
    'unauthorizedFacilityWorkOrderId', 'decoyWorkOrderId', 'otherPrincipalId',
    'otherDeviceId', 'decoyDeviceId', 'readOnlyCompanyId', 'readOnlyPrincipalId',
    'privacyCompanyId', 'privacyPrincipalId', 'privacyDeletionRequestId',
  ])) {
    throw new Error('Fixture manifest scope is not strict');
  }
  for (const [name, scenario] of Object.entries(value.fixture.scenarios.nativeVerification)) {
    if (!exactKeys(scenario, [
      'companyId', 'principalId', 'facilityId', 'workOrderId', 'assetId', 'checklistItemIds',
      'completedBatchCount', 'operationSet', 'receiptSet',
    ]) || !Array.isArray(scenario.checklistItemIds) || !Array.isArray(scenario.operationSet)
        || !Number.isSafeInteger(scenario.completedBatchCount) || scenario.completedBatchCount < 0
        || !exactKeys(scenario.receiptSet, ['recovery', 'review'])
        || !Array.isArray(scenario.receiptSet.recovery) || !Array.isArray(scenario.receiptSet.review)
        || scenario.operationSet.some((entry) => !exactKeys(entry, [
          'entityId', 'operationType', 'status', 'errorCode',
        ]))
        || scenario.receiptSet.recovery.some((entry) => !exactKeys(entry, [
          'originalOperationId', 'successorOperationId', 'action', 'outcome',
        ]))
        || scenario.receiptSet.review.some((entry) => !exactKeys(entry, [
          'workOrderId', 'maintenanceRecordId', 'command', 'reviewStatus', 'expectedVersion',
        ]))) {
      throw new Error(`Fixture manifest nativeVerification.${name} is not strict`);
    }
  }
  const visit = (nested, key = '') => {
    if (Array.isArray(nested)) {
      if (/(?:Id|Ids)$/.test(key) && nested.some((entry) => !uuid.test(entry ?? ''))) {
        throw new Error(`Fixture manifest ${key} identity is invalid`);
      }
      nested.forEach((entry) => visit(entry, key));
      return;
    }
    if (!nested || typeof nested !== 'object') {
      if (/Id$/.test(key) && nested !== null && !uuid.test(nested ?? '')) {
        throw new Error(`Fixture manifest ${key} identity is invalid`);
      }
      if (/email/i.test(key) && typeof nested !== 'string') {
        throw new Error(`Fixture manifest ${key} email is invalid`);
      }
      return;
    }
    for (const [nestedKey, nestedValue] of Object.entries(nested)) visit(nestedValue, nestedKey);
  };
  visit(value.fixture);
  return value;
}

function redactFixtureManifestV2(input) {
  const value = validateFixtureManifestV2(parseJsonObject(input, 'Fixture manifest'));
  const sourceSha256 = crypto.createHash('sha256').update(input).digest('hex');
  const transform = (nested, key = '', parentKey = '') => {
    if (Array.isArray(nested)) return nested.map((entry) => transform(entry, key, parentKey));
    if (nested && typeof nested === 'object') {
      return Object.fromEntries(Object.entries(nested).map(([nestedKey, nestedValue]) => [
        nestedKey, transform(nestedValue, nestedKey, key),
      ]));
    }
    if ((/(?:Id|Ids)$/.test(key) || parentKey === 'principalIds') && nested !== null) {
      return `[REDACTED_ID:${crypto.createHash('sha256').update(String(nested)).digest('hex').slice(0, 12)}]`;
    }
    if ((/email/i.test(key) || parentKey === 'emails') && typeof nested === 'string') return '[REDACTED_EMAIL]';
    if (key === 'runNonce') return '[REDACTED_RUN_NONCE]';
    if (key === 'databaseFingerprint') return '[REDACTED_DATABASE_FINGERPRINT]';
    if (key === 'uploadHostname') return '[REDACTED_UPLOAD_HOSTNAME]';
    if (key === 'uploadOrigin') return '[REDACTED_UPLOAD_ORIGIN]';
    if (key === 'storageRoot') return '[REDACTED_STORAGE_ROOT]';
    return nested;
  };
  const redacted = transform(value);
  redacted.redaction = { policy: 'FIXTURE_MANIFEST_V2', sourceSha256 };
  return `${JSON.stringify(redacted)}\n`;
}

function addCommit(identifiers, value, artifactName) {
  if (!COMMIT_PATTERN.test(value ?? '')) throw new Error(`${artifactName} evidence has an invalid commit identity`);
  identifiers.add(value);
}

function addSha256(identifiers, value, artifactName) {
  if (!SHA256_PATTERN.test(value ?? '')) throw new Error(`${artifactName} evidence has an invalid SHA-256 identity`);
  identifiers.add(value);
}

function androidPort(runNonce) {
  return 5554 + ((Number.parseInt(runNonce.slice(0, 8), 16) % 16) * 2);
}

function addSemanticIdentifier(identifiers, value, artifactName) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) {
    throw new Error(`${artifactName} evidence has an invalid semantic identity`);
  }
  identifiers.add(value);
  for (const fragment of value.match(/[A-Za-z0-9+/_=-]{40,512}/g) ?? []) {
    identifiers.add(fragment);
    const wordBoundedFragment = fragment.replace(/^[^A-Za-z0-9]+/, '');
    if (wordBoundedFragment) identifiers.add(wordBoundedFragment);
  }
}

function validatedArtifactContext(inputPath, input) {
  const artifactName = path.basename(inputPath);
  const context = { paths: new Set(), identifiers: new Set() };
  if (artifactName === 'source-inventory.json') {
    const inventory = parseJsonObject(input, 'Source inventory');
    const { schemaVersion, sourceSha256, ...identity } = inventory;
    if (schemaVersion !== 1 || !SHA256_PATTERN.test(sourceSha256 ?? '')
        || crypto.createHash('sha256').update(canonical(identity)).digest('hex') !== sourceSha256
        || !Array.isArray(identity.files)) {
      throw new Error('Source inventory evidence failed its self-hash boundary');
    }
    addCommit(context.identifiers, identity.commit, artifactName);
    addCommit(context.identifiers, identity.tree, artifactName);
    addSha256(context.identifiers, sourceSha256, artifactName);
    for (const image of [identity.pgImage, identity.redisImage]) {
      const match = IMAGE_PATTERN.exec(image ?? '');
      if (!match) throw new Error('Source inventory evidence has an invalid image identity');
      context.identifiers.add(match[1]);
    }
    for (const file of identity.files) {
      if (!file || typeof file.path !== 'string'
          || !/^(?:backend|mobile|scripts|shared)\/[A-Za-z0-9._()/-]+$/.test(file.path)
          || path.posix.normalize(file.path) !== file.path
          || !Number.isSafeInteger(file.bytes) || file.bytes < 0
          || !/^(?:644|755)$/.test(file.mode ?? '')) {
        throw new Error('Source inventory evidence contains an unsafe file entry');
      }
      addSha256(context.identifiers, file.sha256, artifactName);
      context.paths.add(file.path);
    }
    return context;
  }

  if (artifactName === 'manifest.json') {
    const value = parseJsonObject(input, 'Fixture manifest');
    validateFixtureManifestV2(value);
    context.identifiers.add(crypto.createHash('sha256').update(input).digest('hex'));
    return context;
  }

  if (artifactName === 'config.json') {
    const value = parseJsonObject(input, 'Run configuration');
    if (!exactKeys(value, [
      'schemaVersion', 'runNonce', 'commit', 'tree', 'databaseName', 'uploadHostname',
      'gatewayPort', 'backendPort', 'apiOrigin', 'nativePlatform', 'deviceProfile',
    ]) || value.schemaVersion !== 1 || !/^[0-9a-f]{32,64}$/.test(value.runNonce ?? '')
        || typeof value.gatewayPort !== 'number' || typeof value.backendPort !== 'number'
        || !/^neryth_mobile_push_race_[0-9a-f]{12}$/.test(value.databaseName ?? '')
        || !/^[A-Za-z0-9-]{1,63}\.local$/.test(value.uploadHostname ?? '')
        || value.apiOrigin !== `https://127.0.0.1:${value.gatewayPort}/`
        || ![null, 'IOS_SIMULATOR', 'ANDROID_EMULATOR'].includes(value.nativePlatform)
        || ![null, 'phone', 'tablet'].includes(value.deviceProfile)
        || (value.nativePlatform === null) !== (value.deviceProfile === null)) {
      throw new Error('Run configuration evidence failed its schema boundary');
    }
    context.identifiers.add(value.runNonce);
    addCommit(context.identifiers, value.commit, artifactName);
    addCommit(context.identifiers, value.tree, artifactName);
    return context;
  }

  if (artifactName === 'native-summary.json') {
    const value = parseJsonObject(input, 'Native summary');
    const ios = value.platform === 'IOS_SIMULATOR' && value.status === 'PASS'
      && value.application?.bundleIdentifier === 'com.neryth.cmms';
    const android = value.platform === 'ANDROID_EMULATOR'
      && ['PASS', 'EXPECTED_HASH_UNPINNED'].includes(value.status)
      && value.application?.package === 'com.neryth.cmms'
      && Array.isArray(value.application?.nativeAbis)
      && value.application.nativeAbis.length === 1
      && value.application.nativeAbis[0] === 'arm64-v8a'
      && Number.isSafeInteger(value.application?.jsBundleBytes)
      && value.application.jsBundleBytes > 0
      && value.application.jsBundleBytes <= 32 * 1024 * 1024
      && (value.status === 'PASS'
        ? value.cameraFixture?.expectedSanitizedSha256 !== '0'.repeat(64)
        : value.cameraFixture?.expectedSanitizedSha256 === '0'.repeat(64));
    if (value.schemaVersion !== 2 || !['phone', 'tablet'].includes(value.deviceProfile)
        || !Array.isArray(value.stages) || value.stages.length !== 10
        || (!ios && !android) || value.cameraFixture?.exifExpected !== false) {
      throw new Error('Native summary evidence failed its schema boundary');
    }
    addCommit(context.identifiers, value.sourceCommit, artifactName);
    const digests = ios ? [
      value.application.binarySha256, value.application.jsBundleSha256,
      value.application.privacyManifestSha256,
    ] : [
      value.application.apkSha256, value.application.jsBundleSha256,
      value.application.manifestSha256, value.application.networkSecurityConfigSha256,
      value.application.debugPackageScanSha256,
      value.application.nativeLibrariesInventorySha256, value.emulator?.configSha256,
      value.toolchain?.androidSdkInventorySha256, value.debugTrust?.runCaResourceSha256,
      value.debugTrust?.runCaFingerprintSha256, value.releaseBoundary?.manifestSha256,
      value.releaseBoundary?.networkSecurityConfigSha256, value.releaseBoundary?.jsBundleSha256,
      value.releaseBoundary?.apkSha256, value.releaseBoundary?.aabSha256,
      value.releaseBoundary?.releaseScanSha256, value.releaseBoundary?.aabManifestSha256,
      value.releaseBoundary?.aabNetworkSecurityConfigSha256,
      value.connectivity?.reverseReceiptSha256, value.boundaries?.finalScreenshotSha256,
    ];
    for (const digest of [...digests, value.cameraFixture.sourceSha256,
      value.cameraFixture.expectedSanitizedSha256]) addSha256(context.identifiers, digest, artifactName);
    if (android) {
      const match = /^neryth_e2e_([0-9a-f]{32,64})_(phone|tablet)$/.exec(value.emulator?.name ?? '');
      const runNonce = match?.[1] ?? '';
      const expectedPort = /^[0-9a-f]{32,64}$/.test(runNonce) ? androidPort(runNonce) : -1;
      if (value.emulator?.port !== expectedPort || value.emulator?.serial !== `emulator-${expectedPort}`
          || value.emulator?.api !== 36 || value.emulator?.abi !== 'arm64-v8a'
          || match?.[2] !== value.deviceProfile || value.emulator?.deviceProfile !== value.deviceProfile
          || value.emulator?.owned !== true) {
        throw new Error('Native summary Android emulator identity failed its schema boundary');
      }
      addSemanticIdentifier(context.identifiers, runNonce, artifactName);
      addSemanticIdentifier(context.identifiers, value.emulator.name, artifactName);
      addSemanticIdentifier(context.identifiers, value.emulator.serial, artifactName);
    }
    return context;
  }

  if (artifactName === 'native-db-verification.json') {
    const value = parseJsonObject(input, 'Native database verification');
    const baseline = value.scenarios?.baseline;
    if (value.schemaVersion !== 2 || !['PASS', 'EXPECTED_HASH_UNPINNED'].includes(value.status)
        || value.fixture?.schemaVersion !== 2 || !SHA256_PATTERN.test(value.fixture?.manifestSha256 ?? '')
        || baseline?.attachment?.state !== 'AVAILABLE'
        || baseline?.attachment?.scannerStatus !== 'CLEAN' || baseline?.attachment?.exifPresent !== false
        || value.scenarios?.multipartConflict?.scenario !== 'multipartConflict'
        || value.scenarios?.approval?.scenario !== 'approval') {
      throw new Error('Native database verification evidence failed its schema boundary');
    }
    addSha256(context.identifiers, value.fixture.manifestSha256, artifactName);
    addSha256(context.identifiers, baseline.attachment.sha256, artifactName);
    return context;
  }

  if (artifactName === 'android-emulator.json') {
    const value = parseJsonObject(input, 'Android emulator identity');
    const expectedRoot = `/private/tmp/neryth-mobile-e2e.${value.runNonce}`;
    const expectedName = `neryth_e2e_${value.runNonce}_${value.deviceProfile}`;
    const expectedHome = `${expectedRoot}/android-avd`;
    const expectedPort = /^[0-9a-f]{32,64}$/.test(value.runNonce ?? '') ? androidPort(value.runNonce) : -1;
    const processIdentityValid = (value.emulatorPid === null && value.emulatorProcessIdentity === null)
      || (Number.isInteger(value.emulatorPid) && value.emulatorPid > 0
        && SHA256_PATTERN.test(value.emulatorProcessIdentity ?? ''));
    if (value.schemaVersion !== 2 || !/^[0-9a-f]{32,64}$/.test(value.runNonce ?? '')
        || !['phone', 'tablet'].includes(value.deviceProfile)
        || value.runRoot !== expectedRoot || value.avdName !== expectedName
        || value.avdHome !== expectedHome || value.avdPath !== `${expectedHome}/${expectedName}.avd`
        || value.port !== expectedPort || value.serial !== `emulator-${expectedPort}`
        || value.sdkRoot !== '/opt/homebrew/share/android-commandlinetools'
        || value.adbBinary !== '/opt/homebrew/share/android-commandlinetools/platform-tools/adb'
        || value.emulatorBinary !== '/opt/homebrew/share/android-commandlinetools/emulator/emulator'
        || !processIdentityValid
        || typeof value.adbServerOwned !== 'boolean') {
      throw new Error('Android emulator identity evidence failed its schema boundary');
    }
    for (const semantic of [value.runNonce, value.runRoot, value.avdName, value.avdHome, value.avdPath,
      value.serial, value.sdkRoot, value.adbBinary, value.emulatorBinary]) {
      addSemanticIdentifier(context.identifiers, semantic, artifactName);
    }
    if (value.emulatorProcessIdentity !== null) {
      addSha256(context.identifiers, value.emulatorProcessIdentity, artifactName);
    }
    return context;
  }

  if (['android-emulator-cleanup.json', 'generated-android-cleanup.json'].includes(artifactName)) {
    const value = parseJsonObject(input, 'Android cleanup');
    const expectedName = `neryth_e2e_${value.runNonce}_${value.deviceProfile}`;
    const expectedSerial = `emulator-${/^[0-9a-f]{32,64}$/.test(value.runNonce ?? '') ? androidPort(value.runNonce) : -1}`;
    const exactEmulatorKeys = JSON.stringify(Object.keys(value).sort())
      === JSON.stringify(['adbServer', 'avdName', 'deviceProfile', 'runNonce', 'serial', 'status']);
    const emulatorDeleted = artifactName === 'android-emulator-cleanup.json'
      && value.status === 'DELETED' && exactEmulatorKeys
      && ['phone', 'tablet'].includes(value.deviceProfile)
      && value.avdName === expectedName && value.serial === expectedSerial
      && ['PRESERVED', 'STOPPED'].includes(value.adbServer);
    const emulatorAbsent = artifactName === 'android-emulator-cleanup.json'
      && value.status === 'ABSENT' && exactEmulatorKeys
      && ['phone', 'tablet'].includes(value.deviceProfile)
      && value.avdName === expectedName && value.serial === expectedSerial
      && value.adbServer === 'NOT_STARTED';
    const treeKeysExact = JSON.stringify(Object.keys(value).sort())
      === JSON.stringify(['relativePath', 'runNonce', 'status']);
    const treeValid = artifactName === 'generated-android-cleanup.json'
      && ['ABSENT', 'DELETED'].includes(value.status) && value.relativePath === 'mobile/android'
      && treeKeysExact;
    if (!/^[0-9a-f]{32,64}$/.test(value.runNonce ?? '')
        || (!emulatorDeleted && !emulatorAbsent && !treeValid)) {
      throw new Error('Android cleanup evidence failed its schema boundary');
    }
    addSemanticIdentifier(context.identifiers, value.runNonce, artifactName);
    if (emulatorDeleted || emulatorAbsent) {
      addSemanticIdentifier(context.identifiers, value.avdName, artifactName);
      addSemanticIdentifier(context.identifiers, value.serial, artifactName);
    }
    return context;
  }

  if (artifactName === 'android-sdk-inventory.json') {
    const value = parseJsonObject(input, 'Android SDK inventory');
    if (value.schemaVersion !== 1 || value.sdkRoot !== '/opt/homebrew/share/android-commandlinetools'
        || !Array.isArray(value.entries) || value.entries.length !== 5) {
      throw new Error('Android SDK inventory evidence failed its schema boundary');
    }
    for (const entry of value.entries) addSha256(context.identifiers, entry.sourcePropertiesSha256, artifactName);
    return context;
  }

  if (artifactName === 'android-native-libs-sha256.json') {
    const value = parseJsonObject(input, 'Android native library inventory');
    if (value.schemaVersion !== 1 || canonical(Object.keys(value).sort()) !== '["libraries","schemaVersion"]'
        || !Array.isArray(value.libraries) || value.libraries.length === 0
        || value.libraries.some((entry, index) =>
          canonical(Object.keys(entry ?? {}).sort()) !== '["abi","path","sha256","uncompressedSize"]'
          || !/^lib\/arm64-v8a\/lib[A-Za-z0-9._+-]{1,124}\.so$/.test(entry.path ?? '')
          || entry.abi !== 'arm64-v8a' || !Number.isSafeInteger(entry.uncompressedSize)
          || entry.uncompressedSize < 1 || entry.uncompressedSize > 32 * 1024 * 1024
          || (index > 0 && entry.path <= value.libraries[index - 1].path))) {
      throw new Error('Android native library inventory evidence failed its schema boundary');
    }
    for (const entry of value.libraries) {
      addSemanticIdentifier(context.identifiers, entry.path, artifactName);
      addSha256(context.identifiers, entry.sha256, artifactName);
    }
    return context;
  }

  if (artifactName === 'conflict-injection.json') {
    const value = parseJsonObject(input, 'Conflict injection');
    if (!exactKeys(value, [
      'schemaVersion', 'status', 'scenario', 'workOrderId', 'fromVersion', 'toVersion',
    ]) || value.schemaVersion !== 1 || value.status !== 'INJECTED'
        || value.scenario !== 'multipartConflict'
        || typeof value.workOrderId !== 'string'
        || !Number.isSafeInteger(value.fromVersion) || value.fromVersion < 1
        || !Number.isSafeInteger(value.toVersion) || value.toVersion !== value.fromVersion + 1) {
      throw new Error('Conflict injection evidence failed its schema boundary');
    }
    addSemanticIdentifier(context.identifiers, value.workOrderId, artifactName);
    return context;
  }

  const maestro = /^maestro-(offline|relaunch|reconnect|account|multi-work|multipart-checkpoint|multipart-conflict|approval|device-delivery|accessibility)-summary\.json$/.exec(artifactName);
  if (maestro) {
    const value = parseJsonObject(input, 'Maestro summary');
    const flows = {
      offline: 'P0 offline submit',
      relaunch: 'P0 durable relaunch recovery',
      reconnect: 'P0 reconnect to immutable applied receipt',
      account: 'P1 account read-only privacy recovery',
      'multi-work': 'P1 multi work and facility isolation',
      'multipart-checkpoint': 'P1 multipart checkpoint before relaunch',
      'multipart-conflict': 'P1 multipart relaunch and conflict recovery',
      approval: 'P1 supervisor operational approval',
      'device-delivery': 'P1 device deep link and push recovery',
      accessibility: 'P1 accessibility RTL and responsive layout',
    };
    if (value.schemaVersion !== 1 || value.status !== 'PASS' || value.expectedFlow !== flows[maestro[1]]
        || !Number.isSafeInteger(value.tests) || value.tests < 1
        || value.failures !== 0 || value.errors !== 0 || value.skipped !== 0) {
      throw new Error('Maestro summary evidence failed its schema boundary');
    }
    addSha256(context.identifiers, value.junitSha256, artifactName);
  }
  return context;
}

function secretValues(secretFiles) {
  const values = new Set();
  for (const file of secretFiles) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) throw new Error('Secret source file is unsafe');
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const value = line.trim();
      if (value.length >= 8) values.add(value);
    }
  }
  return [...values].sort((left, right) => right.length - left.length);
}

export function redactEvidence(input, knownSecrets = [], safeRepositoryPaths = new Set(), safeIdentifiers = new Set()) {
  let output = input;
  for (const secret of knownSecrets) {
    const variants = new Set([secret, encodeURIComponent(secret), Buffer.from(secret).toString('base64')]);
    for (const variant of variants) {
      if (variant.length >= 8) output = output.replace(new RegExp(escapeRegExp(variant), 'g'), '[REDACTED_KNOWN_SECRET]');
    }
  }
  output = output
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, (candidate) => (
      `[REDACTED_ID:${crypto.createHash('sha256').update(candidate.toLowerCase()).digest('hex').slice(0, 12)}]`
    ))
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED_EMAIL]')
    .replace(/\b[A-Za-z0-9-]{1,63}\.local\b/gi, '[REDACTED_UPLOAD_HOSTNAME]')
    .replace(/(authorization\s*:\s*)(?:bearer\s+)?[^\s,;}\]]+/gi, '$1[REDACTED_AUTHORIZATION]')
    .replace(/(bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED_BEARER]')
    .replace(new RegExp(`("${SECRET_KEY}"\\s*:\\s*)"(?:\\\\.|[^"\\\\])*"`, 'gis'), '$1"[REDACTED_JSON]"')
    .replace(new RegExp(`('(?:${SECRET_KEY})'\\s*:\\s*)'(?:\\\\.|[^'\\\\])*'`, 'gis'), '$1\'[REDACTED_OBJECT]\'')
    .replace(new RegExp(`((?:^|[\\s,{])${SECRET_KEY}\\s*[=:]\\s*)(?:"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|[^\\s,;}\\]]+)`, 'gim'), '$1[REDACTED_VALUE]')
    .replace(new RegExp(`([?&](?:${SECRET_KEY})=)[^&#\\s]*`, 'gi'), '$1[REDACTED_QUERY]')
    .replace(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(JWT_PATTERN, '[REDACTED_JWT]')
    .replace(HEX_TOKEN_PATTERN, (candidate, offset, source) => (
      isSafeEvidenceIdentifier(candidate, offset, source, safeRepositoryPaths, safeIdentifiers)
        ? candidate
        : '[REDACTED_HIGH_ENTROPY]'
    ))
    .replace(ENTROPY_PATTERN, (candidate, offset, source) => {
      if (isSafeEvidenceIdentifier(candidate, offset, source, safeRepositoryPaths, safeIdentifiers) || /^\[REDACTED_[A-Z_]+\]$/.test(candidate)) return candidate;
      return /^[0-9a-f]{40,128}$/i.test(candidate) || entropy(candidate) >= 4
        ? '[REDACTED_HIGH_ENTROPY]'
        : candidate;
    });
  return output;
}

export function validateRedactedEvidence(output, knownSecrets = [], safeRepositoryPaths = new Set(), safeIdentifiers = new Set()) {
  for (const secret of knownSecrets) {
    for (const variant of [secret, encodeURIComponent(secret), Buffer.from(secret).toString('base64')]) {
      if (variant.length >= 8 && output.includes(variant)) throw new Error('Known secret remained after redaction');
    }
  }
  if (JWT_PATTERN.test(output)) throw new Error('JWT-like credential remained after redaction');
  JWT_PATTERN.lastIndex = 0;
  for (const line of output.split(/\r?\n/)) {
    const authorization = /authorization\s*:\s*(.*)$/i.exec(line);
    if (authorization?.[1] && !authorization[1].trim().startsWith('[REDACTED_')) {
      throw new Error('Authorization value remained after redaction');
    }
  }
  for (const match of output.matchAll(HEX_TOKEN_PATTERN)) {
    const candidate = match[0];
    if (!isSafeEvidenceIdentifier(
      candidate,
      match.index ?? 0,
      output,
      safeRepositoryPaths,
      safeIdentifiers,
    )) throw new Error('Unknown hexadecimal credential-like value remained after redaction');
  }
  for (const match of output.matchAll(ENTROPY_PATTERN)) {
    const candidate = match[0];
    if (isSafeEvidenceIdentifier(candidate, match.index ?? 0, output, safeRepositoryPaths, safeIdentifiers) || candidate.startsWith('REDACTED_')) continue;
    if (/^[0-9a-f]{40,128}$/i.test(candidate) || entropy(candidate) >= 4) {
      throw new Error('High-entropy credential-like value remained after redaction');
    }
  }
}

export function redactEvidenceFile(inputPath, outputPath, secretFiles = []) {
  const inputStat = fs.lstatSync(inputPath);
  if (!inputStat.isFile() || inputStat.isSymbolicLink() || inputStat.size > MAX_INPUT_BYTES) {
    throw new Error('Evidence input is unsafe or exceeds the bounded size');
  }
  const outputParent = fs.lstatSync(path.dirname(outputPath));
  if (!outputParent.isDirectory() || outputParent.isSymbolicLink()) throw new Error('Evidence output directory is unsafe');
  const secrets = secretValues(secretFiles);
  const input = fs.readFileSync(inputPath, 'utf8');
  const artifact = validatedArtifactContext(inputPath, input);
  const redacted = path.basename(inputPath) === 'manifest.json'
    ? redactFixtureManifestV2(input)
    : redactEvidence(input, secrets, artifact.paths, artifact.identifiers);
  validateRedactedEvidence(redacted, secrets, artifact.paths, artifact.identifiers);
  const descriptor = fs.openSync(outputPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try {
    fs.writeFileSync(descriptor, redacted, 'utf8');
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
  return crypto.createHash('sha256').update(redacted).digest('hex');
}

function optionValues(arguments_, name) {
  const values = [];
  for (let index = 0; index < arguments_.length; index += 1) {
    if (arguments_[index] === name) values.push(arguments_[index + 1]);
  }
  return values;
}

function requiredOption(arguments_, name) {
  const index = arguments_.indexOf(name);
  const value = index >= 0 ? arguments_[index + 1] : '';
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  try {
    const arguments_ = process.argv.slice(2);
    redactEvidenceFile(
      requiredOption(arguments_, '--input'),
      requiredOption(arguments_, '--output'),
      optionValues(arguments_, '--secret-file'),
    );
  } catch (error) {
    process.stderr.write(`mobile E2E evidence redaction failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
    process.exitCode = 1;
  }
}
