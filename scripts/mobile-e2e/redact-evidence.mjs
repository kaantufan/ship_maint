#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const SECRET_KEY = '(?:authorization|cookie|set-cookie|password|passphrase|token|access[_-]?token|refresh[_-]?token|challenge[_-]?token|workspace[_-]?token|lease[_-]?token|jwt|secret|signature|sig|cap(?:ability)?|api[_-]?key|uploadId)';
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const JWT_DETECTION_PATTERN = new RegExp(JWT_PATTERN.source, 'i');
const HEX_TOKEN_PATTERN = /(?<![0-9a-f])[0-9a-f]{40,128}(?![0-9a-f])/gi;
const ENTROPY_PATTERN = /\b[A-Za-z0-9+/_-]{40,512}\b/g;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/i;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;
const IMAGE_PATTERN = /^sha256:([0-9a-f]{64})$/i;
const ANDROID_TEMPLATE_PROVENANCE = Object.freeze({
  schemaVersion: 1,
  expoVersion: '57.0.31',
  unmodifiedBytes: 8192,
  unmodifiedSha256: 'a110a28b5fde94f5a971c5cf7bb8d10dabe80f0b909b1e6888e955f8e29ddbe4',
  patchedBytes: 8265,
  patchedSha256: '507b02cfe39324d99194ec4f1b2bff767419300d220857c6928c2b3e7688e136',
});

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
  const suffix = /^([A-Za-z0-9._()+/\[\]-]*)"/.exec(source.slice(offset + value.length));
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
          // Brackets are allowed for expo-router dynamic segments such as [recordId].tsx.
          || !/^(?:backend|mobile|scripts|shared)\/[A-Za-z0-9._()+/\[\]-]+$/.test(file.path)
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
      value.toolchain?.androidSdkInventorySha256, value.toolchain?.androidTemplateProvenanceSha256,
      value.debugTrust?.runCaResourceSha256,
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

  if (artifactName === 'android-build-template-provenance.json') {
    const value = parseJsonObject(input, 'Android template provenance');
    if (canonical(value) !== canonical(ANDROID_TEMPLATE_PROVENANCE)) {
      throw new Error('Android template provenance evidence failed its exact locked CNG boundary');
    }
    addSha256(context.identifiers, value.unmodifiedSha256, artifactName);
    addSha256(context.identifiers, value.patchedSha256, artifactName);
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

function knownSecretVariants(secret) {
  const raw = String(secret);
  const variants = new Set();
  if (raw.length >= 8) variants.add(raw);
  // Keep the original behaviour for callers that provide a large known secret,
  // while bounding every derived representation so a malformed fixture cannot
  // turn redaction into an unbounded expansion exercise.
  if (raw.length <= MAX_NESTED_VALUE_BYTES) {
    const addUrlLayers = (seed) => {
      let current = seed;
      for (let depth = 0; depth < MAX_NESTED_ENCODING_DEPTH; depth += 1) {
        try {
          current = encodeURIComponent(current);
        } catch {
          return;
        }
        if (current.length >= 8 && current.length <= MAX_NESTED_VALUE_BYTES) variants.add(current);
      }
    };

    addUrlLayers(raw);
    let jsonEscaped = raw;
    for (let depth = 0; depth < MAX_NESTED_ENCODING_DEPTH; depth += 1) {
      try {
        jsonEscaped = JSON.stringify(jsonEscaped).slice(1, -1);
      } catch {
        break;
      }
      if (jsonEscaped.length < 8 || jsonEscaped.length > MAX_NESTED_VALUE_BYTES) break;
      variants.add(jsonEscaped);
      addUrlLayers(jsonEscaped);
    }
  }

  try {
    const base64 = Buffer.from(raw, 'utf8').toString('base64');
    if (base64.length >= 8 && base64.length <= MAX_NESTED_VALUE_BYTES) {
      const unpadded = base64.replace(/=+$/, '');
      const base64Url = base64.replace(/\+/g, '-').replace(/\//g, '_');
      const base64UrlUnpadded = base64Url.replace(/=+$/, '');
      for (const variant of [base64, unpadded, base64Url, base64UrlUnpadded]) {
        if (variant.length >= 8) variants.add(variant);
      }
    }
  } catch {
    // A non-string-coercible value is not expected from evidence manifests, but
    // the redactor must stay fail-safe if a caller supplies one.
  }
  return [...variants].sort((left, right) => right.length - left.length);
}

function redactKnownSecretText(value, knownSecrets) {
  let output = value;
  for (const secret of knownSecrets) {
    let raw;
    try {
      raw = String(secret);
    } catch {
      continue;
    }
    if (raw.length === 0) continue;
    if (output === raw) {
      output = '[REDACTED_KNOWN_SECRET]';
      continue;
    }
    if (raw.length < 8) continue;
    output = output.replace(new RegExp(escapeRegExp(raw), 'g'), '[REDACTED_KNOWN_SECRET]');
  }
  return output;
}

const XML_QUALIFIED_SECRET_KEY = `(?:${SECRET_KEY}|[^\\s"'=<>/{},;\\[\\]]*:${SECRET_KEY})`;
const REDACTION_MARKER_BODY_SOURCE = '\\[REDACTED_[A-Z][A-Z0-9_]*(?::[A-Za-z0-9_-]+)?\\]';
const REDACTION_MARKER_SOURCE = `${REDACTION_MARKER_BODY_SOURCE}(?=$|[\\s,;}&#\\]])`;
const REDACTION_MARKER_TOKEN_SOURCE = `${REDACTION_MARKER_BODY_SOURCE}[^\\s,;}&#]*`;
const GENERIC_SECRET_PATTERN = new RegExp(
  `((?:^|[\\s,{])(${XML_QUALIFIED_SECRET_KEY})\\s*[=:]\\s*)(?:"((?:\\\\.|[^"\\\\])*)"|'((?:\\\\.|[^'\\\\])*)'|(${REDACTION_MARKER_SOURCE}|${REDACTION_MARKER_TOKEN_SOURCE}|[^\\s,;}&#\\]]+))`,
  'gim',
);
const SECRET_KEY_SUFFIX_PATTERN = new RegExp(`(?:^|:)${SECRET_KEY}$`, 'i');
const ESCAPED_JSON_STRING_MEMBER_PATTERN = /([,{]\s*\\")((?:\\[^"\\]|[^"\\])*)(\\")((?:\s*:\s*)\\")((?:\\[^"\\]|[^"\\])*)(\\")(?=\s*[,}])/g;
const QUERY_PARAMETER_PATTERN = /([?&#])([^&#\s=]*)(=)([^&#\s]*)/g;
const MAX_NESTED_ENCODING_DEPTH = 4;
const MAX_NESTED_VALUE_BYTES = 512 * 1024;
const REDACTED_NESTED_JSON = '[REDACTED_NESTED_JSON]';
const REDACTION_MARKER_PATTERN = new RegExp(`^${REDACTION_MARKER_BODY_SOURCE}$`);
const REDACTION_MARKER_PREFIX_PATTERN = new RegExp(`^${REDACTION_MARKER_BODY_SOURCE}`);
const AUTHORIZATION_HEADER_PATTERN = new RegExp(
  `(authorization\\s*:\\s*)(?:bearer\\s+)?(${REDACTION_MARKER_TOKEN_SOURCE}|[^\\s,;}\\]]+)`,
  'gi',
);
const MAX_XML_ATTRIBUTE_BYTES = 512 * 1024;
const MAX_XML_ENTITY_DEPTH = 4;
const MAX_XML_ELEMENTS = 50_000;
const MAX_XML_TEXT_SEGMENTS = 100_000;
const MAX_XML_COMMENTS = 50_000;
const XML_PARSE_LIMIT = Symbol('xml-parse-limit');
const XML_ENTITY_REFERENCE_PATTERN = /&(?:#(?:x[0-9A-Fa-f]+|[0-9]+)|[A-Za-z][A-Za-z0-9_.-]*);/;
const XML_SPACE_SOURCE = '[ \\t\\r\\n]';

const XML_NAME_PATTERN = '[A-Za-z_][A-Za-z0-9_.-]*';
const XML_NAME_START_PATTERN = /^[A-Za-z_:\p{ID_Start}]$/u;
const XML_NAME_CHARACTER_PATTERN = /^[A-Za-z0-9_.:\-\p{ID_Continue}]$/u;
const XML_LEXICAL_HEX_PATTERN = /(?<![0-9a-f])[0-9a-f]{40,128}(?![0-9a-f])/i;
const XML_LEXICAL_ENTROPY_PATTERN = /[A-Za-z0-9+/_-]{40,512}/;
function xmlLexicalNameNeedsRedaction(name) {
  // A long, low-entropy hexadecimal identifier is a valid and common XML
  // credential boundary even when its character diversity is low. Unlike an
  // attribute value, a name cannot be safely replaced while preserving XML
  // structure, so every universal hex-token match fails closed.
  if (JWT_DETECTION_PATTERN.test(name) || XML_LEXICAL_HEX_PATTERN.test(name)) return true;
  const entropyCandidate = XML_LEXICAL_ENTROPY_PATTERN.exec(name)?.[0];
  return Boolean(entropyCandidate && entropy(entropyCandidate) >= 4);
}

function isXmlSpace(character) {
  return character === ' ' || character === '\t' || character === '\r' || character === '\n';
}

function isOnlyXmlSpace(value) {
  for (const character of value) if (!isXmlSpace(character)) return false;
  return true;
}

function hasIllegalXmlCharacter(value) {
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined) continue;
    if (!(codePoint === 0x9 || codePoint === 0xa || codePoint === 0xd
      || (codePoint >= 0x20 && codePoint <= 0xd7ff)
      || (codePoint >= 0xe000 && codePoint <= 0xfffd)
      || (codePoint >= 0x10000 && codePoint <= 0x10ffff))) return true;
  }
  return false;
}

function findXmlTagEnd(source, start) {
  let quote = '';
  for (let index = start + 1; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === quote) quote = '';
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      return index;
    }
  }
  return -1;
}

function parseXmlStartTag(source, start, end) {
  const isNameStart = (character) => /[A-Za-z_]/.test(character || '');
  const isNameCharacter = (character) => /[A-Za-z0-9_.-]/.test(character || '');
  const selfClosing = source[end - 1] === '/';
  const contentEnd = selfClosing ? end - 1 : end;
  const attributes = [];
  const names = new Set();
  let index = start + 1;
  if (!isNameStart(source[index])) return undefined;
  index += 1;
  while (index < contentEnd && isNameCharacter(source[index])) index += 1;
  const nameEnd = index;
  if (index < contentEnd && !isXmlSpace(source[index])) return undefined;
  while (index < contentEnd) {
    while (index < contentEnd && isXmlSpace(source[index])) index += 1;
    if (index === contentEnd) break;
    if (!isNameStart(source[index])) return undefined;
    const attributeNameStart = index;
    index += 1;
    while (index < contentEnd && isNameCharacter(source[index])) index += 1;
    const attributeName = source.slice(attributeNameStart, index);
    // A default namespace changes the meaning of every descendant element.
    // The exemption is only for namespace-free Android UIAutomator XML.
    if (attributeName === 'xmlns') return undefined;
    if (names.has(attributeName)) return undefined;
    names.add(attributeName);
    while (index < contentEnd && isXmlSpace(source[index])) index += 1;
    if (index >= contentEnd || source[index] !== '=') return undefined;
    index += 1;
    while (index < contentEnd && isXmlSpace(source[index])) index += 1;
    const quote = source[index];
    if (quote !== '"' && quote !== "'") return undefined;
    const valueStart = index + 1;
    index += 1;
    while (index < contentEnd && source[index] !== quote) index += 1;
    if (index >= contentEnd) return undefined;
    const value = source.slice(valueStart, index);
    if (value.includes('<')) return undefined;
    attributes.push({
      name: attributeName,
      nameStart: attributeNameStart,
      value,
      quote,
    });
    index += 1;
    if (index < contentEnd && !isXmlSpace(source[index])) return undefined;
  }
  if (index !== contentEnd) return undefined;
  return { name: source.slice(start + 1, nameEnd), attributes, selfClosing };
}

function isValidXmlDeclaration(raw) {
  if (!raw.startsWith('<?xml') || !raw.endsWith('?>')) return false;
  const end = raw.length - 2;
  let index = 5;
  if (index >= end || !isXmlSpace(raw[index])) return false;
  const attributes = [];
  while (index < end) {
    while (index < end && isXmlSpace(raw[index])) index += 1;
    if (index === end) break;
    const nameStart = index;
    while (index < end && /[A-Za-z]/.test(raw[index])) index += 1;
    const name = raw.slice(nameStart, index);
    if (!name) return false;
    while (index < end && isXmlSpace(raw[index])) index += 1;
    if (raw[index] !== '=') return false;
    index += 1;
    while (index < end && isXmlSpace(raw[index])) index += 1;
    const quote = raw[index];
    if (quote !== '"' && quote !== "'") return false;
    const valueStart = index + 1;
    index = valueStart;
    while (index < end && raw[index] !== quote) index += 1;
    if (index >= end) return false;
    const value = raw.slice(valueStart, index);
    attributes.push({ name, value });
    index += 1;
    if (index < end && !isXmlSpace(raw[index])) return false;
  }
  if (attributes.length < 1 || attributes[0].name !== 'version'
      || !/^1\.[01]$/.test(attributes[0].value)) return false;
  if (attributes.length > 3 || new Set(attributes.map((attribute) => attribute.name)).size !== attributes.length) return false;
  if (attributes[1]) {
    const validEncoding = attributes[1].name === 'encoding'
      && /^[A-Za-z][A-Za-z0-9._-]*$/.test(attributes[1].value);
    const validStandalone = attributes[1].name === 'standalone'
      && /^(?:yes|no)$/.test(attributes[1].value);
    if (!validEncoding && !validStandalone) return false;
  }
  if (attributes[2]
      && (attributes[1]?.name !== 'encoding'
        || attributes[2].name !== 'standalone'
        || !/^(?:yes|no)$/.test(attributes[2].value))) return false;
  return true;
}

function readXmlToken(source, start) {
  if (source.startsWith('<?', start)) {
    const close = source.indexOf('?>', start + 2);
    if (close < 0) return undefined;
    const raw = source.slice(start, close + 2);
    return isValidXmlDeclaration(raw)
      ? { kind: 'declaration', end: close + 1 }
      : undefined;
  }
  if (source.startsWith('<!', start)) return undefined;

  const end = findXmlTagEnd(source, start);
  if (end < 0) return undefined;
  const raw = source.slice(start, end + 1);
  const closing = new RegExp(`^<\\/(${XML_NAME_PATTERN})${XML_SPACE_SOURCE}*>$`).exec(raw);
  if (closing) return { kind: 'closing', name: closing[1], end };
  const opening = parseXmlStartTag(source, start, end);
  if (!opening) return undefined;
  return { kind: 'opening', ...opening, start, end };
}

function inspectUiAutomatorXml(source) {
  const safeAttributes = new Map();
  let nodeDepth = 0;
  let declarationSeen = false;
  let rootSeen = false;
  let rootClosed = false;
  let scanOffset = 0;
  const invalid = () => ({ valid: false, safeAttributes: new Map() });
  while (scanOffset < source.length) {
    const start = source.indexOf('<', scanOffset);
    if (start < 0) {
      if (!isOnlyXmlSpace(source.slice(scanOffset))) return invalid();
      break;
    }
    if (!isOnlyXmlSpace(source.slice(scanOffset, start))) return invalid();
    const token = readXmlToken(source, start);
    // Any malformed or structurally ambiguous XML invalidates all exemptions in this input.
    if (!token) return invalid();
    if (token.kind === 'declaration') {
      if (declarationSeen || rootSeen || start !== 0) return invalid();
      declarationSeen = true;
    } else if (token.kind === 'opening') {
      if (!rootSeen) {
        if (rootClosed || token.name !== 'hierarchy' || token.selfClosing) return invalid();
        rootSeen = true;
      } else {
        if (rootClosed || token.name !== 'node') return invalid();
        for (const attribute of token.attributes) {
          if (attribute.name === 'password' && (attribute.value === 'true' || attribute.value === 'false')) {
            safeAttributes.set(attribute.nameStart, attribute);
          }
        }
        if (!token.selfClosing) nodeDepth += 1;
      }
    } else if (token.kind === 'closing') {
      if (token.name === 'node') {
        if (nodeDepth === 0 || rootClosed) return invalid();
        nodeDepth -= 1;
      } else if (token.name === 'hierarchy') {
        if (nodeDepth !== 0 || !rootSeen || rootClosed) return invalid();
        rootClosed = true;
      } else return invalid();
    }
    scanOffset = token.end + 1;
  }
  return rootSeen && rootClosed && nodeDepth === 0
    ? { valid: true, safeAttributes }
    : invalid();
}

function collectHarmlessXmlBooleanAttributes(source) {
  return inspectUiAutomatorXml(source).safeAttributes;
}

function parseXmlAttributeSpans(source, start, end) {
  if (source[start + 1] === '/' || source[start + 1] === '?' || source[start + 1] === '!') return [];
  const selfClosing = source[end - 1] === '/';
  const contentEnd = selfClosing ? end - 1 : end;
  let index = start + 1;
  if (!XML_NAME_START_PATTERN.test(source[index] || '')) return undefined;
  index += 1;
  while (index < contentEnd && XML_NAME_CHARACTER_PATTERN.test(source[index])) index += 1;
  if (index === start + 1) return undefined;
  if (index < contentEnd && !isXmlSpace(source[index])) return undefined;
  const attributes = [];
  const names = new Set();
  while (index < contentEnd) {
    while (index < contentEnd && isXmlSpace(source[index])) index += 1;
    if (index === contentEnd) break;
    if (!XML_NAME_START_PATTERN.test(source[index] || '')) return undefined;
    const nameStart = index;
    index += 1;
    while (index < contentEnd && XML_NAME_CHARACTER_PATTERN.test(source[index])) index += 1;
    const name = source.slice(nameStart, index);
    if (names.has(name)) return undefined;
    names.add(name);
    while (index < contentEnd && isXmlSpace(source[index])) index += 1;
    if (source[index] !== '=') return undefined;
    index += 1;
    while (index < contentEnd && isXmlSpace(source[index])) index += 1;
    const quote = source[index];
    if (quote !== '"' && quote !== "'") return undefined;
    const valueStart = index + 1;
    index += 1;
    while (index < contentEnd && source[index] !== quote) index += 1;
    if (index === contentEnd) return undefined;
    attributes.push({ name, nameStart, valueStart, valueEnd: index, quote });
    index += 1;
    if (index < contentEnd && !isXmlSpace(source[index])) return undefined;
  }
  return index === contentEnd ? attributes : undefined;
}

function decodeXmlEntitiesOnce(value) {
  let output = '';
  let copyFrom = 0;
  let changed = false;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== '&') continue;
    const end = value.indexOf(';', index + 1);
    if (end < 0) return { valid: false, value: '' };
    const entity = value.slice(index + 1, end);
    let decoded;
    if (entity === 'amp') decoded = '&';
    else if (entity === 'lt') decoded = '<';
    else if (entity === 'gt') decoded = '>';
    else if (entity === 'quot') decoded = '"';
    else if (entity === 'apos') decoded = "'";
    else {
      const numeric = /^#(?:x([0-9A-Fa-f]+)|([0-9]+))$/.exec(entity);
      if (!numeric) return { valid: false, value: '' };
      const codePoint = Number.parseInt(numeric[1] || numeric[2], numeric[1] ? 16 : 10);
      if (!Number.isSafeInteger(codePoint)
          || !(codePoint === 0x9 || codePoint === 0xa || codePoint === 0xd
            || (codePoint >= 0x20 && codePoint <= 0xd7ff)
            || (codePoint >= 0xe000 && codePoint <= 0x10ffff))) {
        return { valid: false, value: '' };
      }
      decoded = String.fromCodePoint(codePoint);
    }
    output += value.slice(copyFrom, index);
    output += decoded;
    copyFrom = end + 1;
    changed = true;
    index = end;
  }
  return changed ? { valid: true, value: output + value.slice(copyFrom) } : { valid: true, value };
}

function decodeXmlEntitiesBounded(value) {
  if (hasIllegalXmlCharacter(value)) return { valid: false, value: '' };
  if (!value.includes('&')) return { valid: true, value };
  if (Buffer.byteLength(value, 'utf8') > MAX_XML_ATTRIBUTE_BYTES) return { valid: false, value: '' };
  let current = value;
  for (let depth = 0; depth < MAX_XML_ENTITY_DEPTH; depth += 1) {
    const decoded = decodeXmlEntitiesOnce(current);
    if (!decoded.valid) return decoded;
    if (!decoded.value.includes('&') || !XML_ENTITY_REFERENCE_PATTERN.test(decoded.value)) {
      return decoded;
    }
    current = decoded.value;
  }
  return XML_ENTITY_REFERENCE_PATTERN.test(current)
    ? { valid: false, value: '' }
    : { valid: true, value: current };
}

function decodeXmlEntitiesSelectiveOnce(value) {
  let output = '';
  let copyFrom = 0;
  let changed = false;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== '&') continue;
    let end = index + 1;
    let decoded;
    if (value.startsWith('&amp;', index)) decoded = '&';
    else if (value.startsWith('&lt;', index)) decoded = '<';
    else if (value.startsWith('&gt;', index)) decoded = '>';
    else if (value.startsWith('&quot;', index)) decoded = '"';
    else if (value.startsWith('&apos;', index)) decoded = "'";
    else if (value[end] === '#') {
      end += 1;
      const base = value[end] === 'x' ? 16 : 10;
      if (base === 16) end += 1;
      const digitsStart = end;
      let codePoint = 0;
      let validDigits = true;
      while (end < value.length) {
        const character = value[end];
        const digit = base === 16
          ? Number.parseInt(character, 16)
          : character >= '0' && character <= '9' ? Number(character) : Number.NaN;
        if (!Number.isInteger(digit) || digit < 0 || digit >= base) break;
        if (codePoint <= 0x10ffff) {
          codePoint = codePoint * base + digit;
          if (codePoint > 0x10ffff) validDigits = false;
        }
        end += 1;
      }
      if (end === digitsStart || value[end] !== ';' || !validDigits
          || !(codePoint === 0x9 || codePoint === 0xa || codePoint === 0xd
            || (codePoint >= 0x20 && codePoint <= 0xd7ff)
            || (codePoint >= 0xe000 && codePoint <= 0x10ffff))) {
        // Consume a contiguous numeric run once. This preserves malformed
        // lexical data while preventing repeated scans of a long digit tail.
        index = Math.max(index, end - 1);
        continue;
      }
      decoded = String.fromCodePoint(codePoint);
    } else {
      continue;
    }
    if (decoded === undefined) continue;
    if (value.startsWith('&amp;', index)) end = index + 4;
    else if (value.startsWith('&lt;', index)) end = index + 3;
    else if (value.startsWith('&gt;', index)) end = index + 3;
    else if (value.startsWith('&quot;', index)) end = index + 5;
    else if (value.startsWith('&apos;', index)) end = index + 5;
    output += value.slice(copyFrom, index);
    output += decoded;
    copyFrom = end + 1;
    changed = true;
    index = end;
  }
  return changed ? { valid: true, value: output + value.slice(copyFrom) } : { valid: true, value };
}

function decodeXmlEntitiesSelective(value) {
  if (hasIllegalXmlCharacter(value)) return { valid: false, value: '' };
  let current = value;
  for (let depth = 0; depth < MAX_XML_ENTITY_DEPTH; depth += 1) {
    const decoded = decodeXmlEntitiesSelectiveOnce(current);
    if (!decoded.valid || decoded.value === current) return decoded;
    current = decoded.value;
  }
  // Do not call a value "safe" at the depth boundary when another
  // predefined/numeric entity is still decodable. The caller will replace the
  // complete lexical content rather than expose an unknown encoding depth.
  const residual = decodeXmlEntitiesSelectiveOnce(current);
  return residual.value === current
    ? { valid: true, value: current }
    : { valid: false, value: current };
}

function redactXmlAttributeContent(value, knownSecrets, validateResult = true) {
  let output = redactEmailAddresses(redactStructuredValue(value, knownSecrets))
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, (candidate) => (
      '[REDACTED_ID:' + crypto.createHash('sha256').update(candidate.toLowerCase()).digest('hex').slice(0, 12) + ']'
    ))
    .replace(/\b[A-Za-z0-9-]{1,63}\.local\b/gi, '[REDACTED_UPLOAD_HOSTNAME]');
  output = redactQueryParameters(output)
    .replace(AUTHORIZATION_HEADER_PATTERN, (match, prefix, headerValue) => (
      isRedactionMarker(headerValue) ? match : `${prefix}[REDACTED_AUTHORIZATION]`
    ))
    .replace(/(bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED_BEARER]')
    .replace(GENERIC_SECRET_PATTERN, (_match, prefix, _key, doubleQuoted, singleQuoted) => (
      doubleQuoted !== undefined ? prefix + '"[REDACTED_VALUE]"'
        : singleQuoted !== undefined ? prefix + "'[REDACTED_VALUE]'"
          : prefix + '[REDACTED_VALUE]'
    ))
    .replace(new RegExp(`([?&](?:${SECRET_KEY})=)[^&#\\s]*`, 'gi'), '$1[REDACTED_QUERY]')
    .replace(/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(JWT_PATTERN, '[REDACTED_JWT]')
    .replace(HEX_TOKEN_PATTERN, '[REDACTED_HIGH_ENTROPY]')
    .replace(ENTROPY_PATTERN, (candidate) => (
      /^[0-9a-f]{40,128}$/i.test(candidate) || entropy(candidate) >= 4
        ? '[REDACTED_HIGH_ENTROPY]' : candidate
    ));
  const known = redactKnownSecretText(output, knownSecrets);
  if (known !== output) output = known;
  if (knownSecrets.some((secret) => typeof secret === 'string' && secret.length >= 8 && output.includes(secret))) {
    return '[REDACTED_VALUE]';
  }
  if (validateResult) {
    try { validateRedactedEvidence(output, knownSecrets); } catch { return '[REDACTED_VALUE]'; }
  }
  return output;
}

function xmlLexicalContentNeedsRedaction(value, knownSecrets) {
  const rawRedacted = redactXmlAttributeContent(value, knownSecrets, false);
  if (rawRedacted !== value) return true;
  // Comments, CDATA and processing instructions do not expand XML entities,
  // but a bounded decoded shadow still catches credential-shaped copies that
  // an attacker may use to evade a lexical scan. Never mutate the raw copy
  // merely because it contains a benign/unknown ampersand.
  const decoded = decodeXmlEntitiesSelective(value);
  return !decoded.valid
    || redactXmlAttributeContent(decoded.value, knownSecrets, false) !== decoded.value;
}

function isUiAutomatorXmlCandidate(source, knownSecrets = []) {
  const rootPattern = /(?:^|[\r\n\s])<hierarchy(?:[\s/>]|$)/;
  if (rootPattern.test(source)) return true;
  const trimmed = source.trimStart();
  if (trimmed.startsWith('<?xml')) {
    const declarationEnd = trimmed.indexOf('?>', 5);
    if (declarationEnd >= 0 && /^<hierarchy(?:[\s/>]|$)/.test(trimmed.slice(declarationEnd + 2).trimStart())) {
      return true;
    }
  }
  if (!isXmlDocumentCandidate(source)
      && (source.includes('<!--') || source.includes('<![CDATA[')) && source.includes('&')) {
    const decoded = decodeXmlEntitiesSelective(source);
    // A literal ampersand is legal in comment/CDATA/PI data. Only classify a
    // standalone fragment as a native candidate when a bounded, valid decode
    // exposes a credential; otherwise preserve ordinary diagnostic text.
    // A bounded decoder that still exposes a decodable reference at the
    // boundary is itself unsafe.  Classify the fragment so the strict XML
    // path can replace it wholesale rather than preserving an opaque suffix.
    return !decoded.valid || redactXmlAttributeContent(decoded.value, knownSecrets, false) !== decoded.value;
  }
  // A standalone native node with canonical UIAutomator attributes is a
  // strong enough marker for fail-closed handling when the hierarchy wrapper
  // itself is truncated. Keep this check bounded and avoid a nested tag regex.
  return source.includes('<node')
    && /\b(?:password|class|bounds|resource-id)\s*=/.test(source);
}

function redactXmlEntityEncodedAttributes(source, knownSecrets) {
  const inspection = inspectUiAutomatorXml(source);
  // Entity-bearing XML that is not a complete, namespace-free UIAutomator
  // document cannot be interpreted safely. Remove the complete fragment so
  // malformed tags, comments, CDATA and element text cannot hide credentials.
  const uiCandidate = isUiAutomatorXmlCandidate(source, knownSecrets);
  if (!inspection.valid && uiCandidate && source.includes('&')) {
    return '[REDACTED_XML]';
  }
  const replacements = [];
  let scanOffset = 0;
  while (scanOffset < source.length) {
    const start = source.indexOf('<', scanOffset);
    if (start < 0) break;
    const end = findXmlTagEnd(source, start);
    if (end < 0) return uiCandidate && source.slice(start).includes('&') ? '[REDACTED_XML]' : source;
    const attributes = parseXmlAttributeSpans(source, start, end);
    if (!attributes && uiCandidate && source.slice(start, end + 1).includes('&')) return '[REDACTED_XML]';
    if (attributes) {
      for (const attribute of attributes) {
        const original = source.slice(attribute.valueStart, attribute.valueEnd);
        const exactHarmlessBoolean = inspection.valid
          && inspection.safeAttributes.has(attribute.nameStart)
          && attribute.name === 'password'
          && (original === 'true' || original === 'false');
        if (hasSecretKeySuffix(attribute.name) && !exactHarmlessBoolean) {
          replacements.push({ start: attribute.valueStart, end: attribute.valueEnd, value: '[REDACTED_VALUE]' });
          continue;
        }
        // A raw '<' is never legal in an XML attribute value.  Preserve the
        // surrounding tag while replacing only the unsafe value; the strict
        // document pass will still fail closed if the malformed tag cannot be
        // represented safely.
        if (original.includes('<')) {
          replacements.push({ start: attribute.valueStart, end: attribute.valueEnd, value: '[REDACTED_VALUE]' });
          continue;
        }
        const decoded = decodeXmlEntitiesBounded(original);
        if (!decoded.valid) {
          replacements.push({ start: attribute.valueStart, end: attribute.valueEnd, value: '[REDACTED_VALUE]' });
          continue;
        }
        const redacted = redactXmlAttributeContent(decoded.value, knownSecrets);
        if (redacted !== decoded.value) {
          replacements.push({ start: attribute.valueStart, end: attribute.valueEnd, value: '[REDACTED_VALUE]' });
        }
      }
    }
    scanOffset = end + 1;
  }
  if (replacements.length === 0) return source;
  let output = '';
  let copyFrom = 0;
  for (const replacement of replacements) {
    if (replacement.start < copyFrom) continue;
    output += source.slice(copyFrom, replacement.start);
    output += replacement.value;
    copyFrom = replacement.end;
  }
  return output + source.slice(copyFrom);
}

function validateXmlEntityEncodedAttributes(source, knownSecrets, safeAttributes) {
  const inspection = inspectUiAutomatorXml(source);
  if (!inspection.valid && isUiAutomatorXmlCandidate(source, knownSecrets) && source.includes('&')) {
    throw new Error('XML entity-bearing evidence is malformed or outside the UI hierarchy contract');
  }
  let scanOffset = 0;
  while (scanOffset < source.length) {
    const start = source.indexOf('<', scanOffset);
    if (start < 0) break;
    const end = findXmlTagEnd(source, start);
    if (end < 0) break;
    const attributes = parseXmlAttributeSpans(source, start, end);
    if (attributes) {
      for (const attribute of attributes) {
        const original = source.slice(attribute.valueStart, attribute.valueEnd);
        const decoded = decodeXmlEntitiesBounded(original);
        if (!decoded.valid) {
          if (original.includes('&') && !/^\[REDACTED_[A-Z_]+\]$/.test(original)) {
            throw new Error('XML attribute contains an invalid or unredacted entity');
          }
          continue;
        }
        if (attribute.name === 'password' && (decoded.value === 'true' || decoded.value === 'false')) {
          const exempt = original === decoded.value
            && safeAttributes.get(attribute.nameStart)?.value === original;
          if (!exempt) throw new Error('XML password metadata is outside the native hierarchy contract');
        }
        if (hasSecretKeySuffix(attribute.name)
            && !(safeAttributes.get(attribute.nameStart)?.name === 'password'
              && (decoded.value === 'true' || decoded.value === 'false')
              && original === decoded.value)) {
          if (!isRedactionMarker(decoded.value)) throw new Error('XML secret-key attribute value remained after redaction');
          continue;
        }
        if (redactXmlAttributeContent(decoded.value, knownSecrets, false) !== decoded.value) {
          throw new Error('XML attribute contains an unredacted credential');
        }
      }
    }
    scanOffset = end + 1;
  }
}

const XML_NCNAME_SOURCE = '[A-Za-z_\\p{ID_Start}][A-Za-z0-9_.\\-\\p{ID_Continue}]*';
const XML_QNAME_PATTERN = new RegExp(`^(?:${XML_NCNAME_SOURCE})(?::${XML_NCNAME_SOURCE})?$`, 'u');

function parseStrictXmlTag(source, start, end) {
  const raw = source.slice(start, end + 1);
  const closing = new RegExp(`^<\\/(${XML_QNAME_PATTERN.source.slice(1, -1)})${XML_SPACE_SOURCE}*>$`, 'u').exec(raw);
  if (closing) return { closing: true, name: closing[1], selfClosing: false, attributes: [] };
  const selfClosing = /\/\s*>$/.test(raw);
  const attributes = parseXmlAttributeSpans(source, start, end);
  if (!attributes) return undefined;
  let index = start + 1;
  while (index < end && XML_NAME_CHARACTER_PATTERN.test(source[index])) index += 1;
  const name = source.slice(start + 1, index);
  if (!XML_QNAME_PATTERN.test(name) || attributes.some((attribute) => (
    !XML_QNAME_PATTERN.test(attribute.name)
      || source.slice(attribute.valueStart, attribute.valueEnd).includes('<')
      || hasIllegalXmlCharacter(source.slice(attribute.valueStart, attribute.valueEnd))
  ))) {
    return undefined;
  }
  return { closing: false, name, selfClosing, attributes };
}

function parseStrictXmlDocument(source) {
  if (Buffer.byteLength(source, 'utf8') > MAX_INPUT_BYTES) return XML_PARSE_LIMIT;
  const firstMarkup = source.search(/<(?=[!?A-Za-z_:\p{ID_Start}])/u);
  if (firstMarkup < 0 || !isOnlyXmlSpace(source.slice(0, firstMarkup))) return undefined;
  if (source.startsWith('<?xml', firstMarkup) && firstMarkup !== 0) return undefined;
  const stack = [];
  const textSegments = [];
  const comments = [];
  const processingInstructions = [];
  let root;
  let declarationSeen = false;
  let nonDeclarationMarkupSeen = false;
  let rootClosed = false;
  let elementCount = 0;
  let unsafeLexicalName = false;
  let index = 0;
  const invalid = () => undefined;
  const addText = (start, end, kind) => {
    if (end <= start) return true;
    if (textSegments.length >= MAX_XML_TEXT_SEGMENTS) return XML_PARSE_LIMIT;
    const original = source.slice(start, end);
    if (kind === 'text' && original.includes(']]>')) return false;
    if (hasIllegalXmlCharacter(original)) return false;
    // CDATA is lexical content; unlike ordinary element text and attributes,
    // entity references are not expanded inside it.
    const decoded = kind === 'cdata'
      ? { valid: true, value: original }
      : decodeXmlEntitiesBounded(original);
    if (!decoded.valid) return false;
    const parent = stack.at(-1);
    if (!parent && !isOnlyXmlSpace(decoded.value)) return false;
    textSegments.push({ kind, start, end, contentStart: start, contentEnd: end, value: decoded.value, parent });
    return true;
  };
  while (index < source.length) {
    if (source[index] !== '<') {
      const next = source.indexOf('<', index);
      const end = next < 0 ? source.length : next;
      const textResult = addText(index, end, 'text');
      if (textResult === XML_PARSE_LIMIT) return XML_PARSE_LIMIT;
      if (!textResult) return invalid();
      index = end;
      continue;
    }
    if (source.startsWith('<!--', index)) {
      const close = source.indexOf('-->', index + 4);
      const original = close < 0 ? '' : source.slice(index + 4, close);
      if (close < 0 || original.includes('--') || original.endsWith('-')) return invalid();
      const parent = stack.at(-1);
      if (hasIllegalXmlCharacter(original)) return invalid();
      if (comments.length >= MAX_XML_COMMENTS) return XML_PARSE_LIMIT;
      nonDeclarationMarkupSeen = true;
      // XML comments are lexical data: character/entity references are not
      // expanded inside them.  Keep literal ampersands (including unknown
      // entity-looking text) intact and scan the raw content separately.
      comments.push({ kind: 'comment', start: index, end: close + 3, contentStart: index + 4, contentEnd: close, value: original, parent });
      index = close + 3;
      continue;
    }
    if (source.startsWith('<![CDATA[', index)) {
      const close = source.indexOf(']]>', index + 9);
      if (close < 0 || !stack.at(-1)) return invalid();
      const cdataResult = addText(index + 9, close, 'cdata');
      if (cdataResult === XML_PARSE_LIMIT) return XML_PARSE_LIMIT;
      if (!cdataResult) return invalid();
      nonDeclarationMarkupSeen = true;
      index = close + 3;
      continue;
    }
    if (source.startsWith('<?', index)) {
      const close = source.indexOf('?>', index + 2);
      if (close < 0) return invalid();
      const raw = source.slice(index, close + 2);
      if (raw.startsWith('<?xml')) {
        if (declarationSeen || nonDeclarationMarkupSeen || root || stack.length > 0 || !isValidXmlDeclaration(raw)) return invalid();
        declarationSeen = true;
      } else {
        const parent = stack.at(-1) || null;
        const body = source.slice(index + 2, close);
        const target = /^([A-Za-z_:\p{ID_Start}][A-Za-z0-9_.:\-\p{ID_Continue}]*)([ \t\r\n][\s\S]*)?$/u.exec(body);
        if (!target || !XML_QNAME_PATTERN.test(target[1]) || /^xml$/i.test(target[1])) return invalid();
        const dataOffset = index + 2 + target[1].length;
        let dataStart = dataOffset;
        while (dataStart < close && isXmlSpace(source[dataStart])) dataStart += 1;
        const rawData = source.slice(dataStart, close);
        if (hasIllegalXmlCharacter(rawData)) return invalid();
        unsafeLexicalName ||= xmlLexicalNameNeedsRedaction(target[1]);
        if (processingInstructions.length >= MAX_XML_COMMENTS) return XML_PARSE_LIMIT;
        nonDeclarationMarkupSeen = true;
        processingInstructions.push({
          start: index,
          end: close + 2,
          contentStart: dataStart,
          contentEnd: close,
          // Processing-instruction data is also lexical; '&' is ordinary
          // character data here rather than an entity reference.
          value: rawData,
          secret: hasSecretKeySuffix(target[1]),
          parent,
        });
      }
      index = close + 2;
      continue;
    }
    if (source.startsWith('<!', index)) return invalid();
    const end = findXmlTagEnd(source, index);
    if (end < 0) return invalid();
    const tag = parseStrictXmlTag(source, index, end);
    if (!tag) return invalid();
    if (tag.closing) {
      unsafeLexicalName ||= xmlLexicalNameNeedsRedaction(tag.name);
      const frame = stack.pop();
      if (!frame || frame.name !== tag.name) return invalid();
      frame.textEndIndex = textSegments.length;
      frame.closeStart = index;
      frame.closeEnd = end + 1;
      if (stack.length === 0) rootClosed = true;
    } else {
      if (rootClosed) return invalid();
      elementCount += 1;
      if (elementCount > MAX_XML_ELEMENTS) return XML_PARSE_LIMIT;
      if (!root && stack.length === 0) {
        root = { name: tag.name, start: index, openEnd: end + 1, textStartIndex: textSegments.length, textEndIndex: textSegments.length, parent: null, secret: hasSecretKeySuffix(tag.name), selfClosing: tag.selfClosing, children: [] };
      } else if (stack.length === 0) {
        return invalid();
      }
      unsafeLexicalName ||= xmlLexicalNameNeedsRedaction(tag.name);
      for (const attribute of tag.attributes) {
        unsafeLexicalName ||= xmlLexicalNameNeedsRedaction(attribute.name);
      }
      const parent = stack.at(-1) || null;
      const frame = root && root.start === index
        ? root
        : { name: tag.name, start: index, openEnd: end + 1, textStartIndex: textSegments.length, textEndIndex: textSegments.length, parent, secret: hasSecretKeySuffix(tag.name), selfClosing: tag.selfClosing, children: [] };
      if (parent) parent.children.push(frame);
      if (tag.selfClosing) {
        frame.closeStart = end;
        frame.closeEnd = end + 1;
        frame.textEndIndex = textSegments.length;
        if (!parent) rootClosed = true;
      } else {
        stack.push(frame);
      }
      nonDeclarationMarkupSeen = true;
    }
    index = end + 1;
  }
  if (!root || stack.length > 0 || !rootClosed) return undefined;
  return { root, textSegments, comments, processingInstructions, unsafeLexicalName };
}

function collectXmlFrames(document) {
  const frames = [];
  const pending = [document.root];
  while (pending.length > 0) {
    const frame = pending.pop();
    frames.push(frame);
    const children = frame.children ?? [];
    for (let index = children.length - 1; index >= 0; index -= 1) pending.push(children[index]);
  }
  for (const frame of frames) {
    frame.hasContent = false;
    frame.allContentMarkers = true;
    frame.hasDirectContent = false;
    frame.allDirectContentMarkers = true;
  }
  const addContent = (frame, value) => {
    if (!frame) return;
    const trimmed = value.trim();
    if (trimmed.length === 0) return;
    frame.hasContent = true;
    frame.hasDirectContent = true;
    if (!isRedactionMarker(trimmed)) frame.allContentMarkers = false;
    if (!isRedactionMarker(trimmed)) frame.allDirectContentMarkers = false;
  };
  for (const segment of document.textSegments) addContent(segment.parent, segment.value);
  for (const comment of document.comments) addContent(comment.parent, comment.value);
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const frame = frames[index];
    for (const child of frame.children ?? []) {
      frame.hasContent ||= child.hasContent;
      frame.allContentMarkers &&= child.allContentMarkers;
    }
  }
  return frames;
}

const POTENTIAL_XML_ELEMENT_PATTERN = /<([A-Za-z_:\p{ID_Start}][A-Za-z0-9_.:\-\p{ID_Continue}]*)(?=[\s/>])/gu;

function isXmlDocumentCandidate(source) {
  // Walk the XML prolog once. XML permits any number of comments and
  // processing instructions (Misc*) before the one document element; looking
  // at only the first comment lets a second legal comment hide a secret root.
  // Keep comment-only text as ordinary diagnostics, but classify malformed
  // prologs and PI/declaration fragments so they fail closed.
  let index = 0;
  while (index < source.length && isXmlSpace(source[index])) index += 1;
  let sawComment = false;
  let sawProcessingInstruction = false;
  while (index < source.length) {
    while (index < source.length && isXmlSpace(source[index])) index += 1;
    if (source.startsWith('<!--', index)) {
      sawComment = true;
      const close = source.indexOf('-->', index + 4);
      if (close < 0) return true;
      index = close + 3;
      continue;
    }
    if (source.startsWith('<?', index)) {
      sawProcessingInstruction = true;
      const close = source.indexOf('?>', index + 2);
      if (close < 0) return true;
      index = close + 2;
      continue;
    }
    break;
  }
  if (source[index] === '<' && /[A-Za-z_:\p{ID_Start}]/u.test(source[index + 1] || '')) return true;
  if (sawProcessingInstruction) return true;
  // A complete comment prolog without a root is still commonly used as a
  // human diagnostic line. Preserve it; any non-space suffix is malformed XML
  // and should instead take the fail-closed candidate path.
  if (sawComment && index < source.length) return true;
  return false;
}

function hasPotentialXmlSecretElement(source) {
  if (!isXmlDocumentCandidate(source)) return false;
  for (const match of source.matchAll(POTENTIAL_XML_ELEMENT_PATTERN)) {
    if (hasSecretKeySuffix(match[1])) return true;
  }
  return false;
}

function changedSourceRange(source, redacted) {
  let start = 0;
  while (start < source.length && start < redacted.length && source[start] === redacted[start]) start += 1;
  let sourceEnd = source.length;
  let redactedEnd = redacted.length;
  while (sourceEnd > start && redactedEnd > start && source[sourceEnd - 1] === redacted[redactedEnd - 1]) {
    sourceEnd -= 1;
    redactedEnd -= 1;
  }
  return { start, end: sourceEnd };
}

function redactStrictXmlTextTree(source, knownSecrets) {
  const document = parseStrictXmlDocument(source);
  if (document === XML_PARSE_LIMIT) return '[REDACTED_XML]';
  if (!document) return hasPotentialXmlSecretElement(source) ? '[REDACTED_XML]' : source;
  if (document.unsafeLexicalName) return '[REDACTED_XML]';
  const uiInspection = document.root.name === 'hierarchy' ? inspectUiAutomatorXml(source) : undefined;
  if (uiInspection && !uiInspection.valid
      && (document.comments.length > 0 || document.textSegments.some((segment) => !isOnlyXmlSpace(segment.value)))) {
    return '[REDACTED_XML]';
  }
  const frames = collectXmlFrames(document);
  const candidateFrames = new Set();
  const forceWholeFrames = new Set();
  for (const frame of frames) {
    if (frame.secret && frame.hasContent && !frame.allContentMarkers) {
      candidateFrames.add(frame);
      if (frame.hasDirectContent && !frame.allDirectContentMarkers) forceWholeFrames.add(frame);
    }
  }

  // Build one canonical descendant text stream. A frame's string-value is a
  // contiguous interval in this stream, so values split by child tags/CDATA
  // can be detected without rescanning or joining every frame separately.
  let canonicalText = '';
  for (const segment of document.textSegments) {
    segment.canonicalStart = canonicalText.length;
    canonicalText += segment.value;
    segment.canonicalEnd = canonicalText.length;
  }
  const redactedCanonical = redactXmlAttributeContent(canonicalText, knownSecrets, false);
  if (redactedCanonical !== canonicalText && document.textSegments.length > 0) {
    const changed = changedSourceRange(canonicalText, redactedCanonical);
    let firstIndex = -1;
    let lastIndex = -1;
    for (let index = 0; index < document.textSegments.length; index += 1) {
      const segment = document.textSegments[index];
      if (segment.canonicalEnd > changed.start && segment.canonicalStart < changed.end) {
        if (firstIndex < 0) firstIndex = index;
        lastIndex = index;
      }
    }
    if (firstIndex >= 0) {
      let containing = document.textSegments[firstIndex].parent;
      while (containing?.parent
          && !(containing.textStartIndex <= firstIndex && lastIndex < containing.textEndIndex)) {
        containing = containing.parent;
      }
      if (containing) candidateFrames.add(containing);
    }
  }

  const unsafeComments = new Set();
  for (const comment of document.comments) {
    if (xmlLexicalContentNeedsRedaction(comment.value, knownSecrets)) {
      unsafeComments.add(comment);
    }
  }
  const unsafeProcessingInstructions = new Set();
  for (const instruction of document.processingInstructions) {
    if ((instruction.secret
          && instruction.value.trim() !== ''
          && !isRedactionMarker(instruction.value.trim()))
        || xmlLexicalContentNeedsRedaction(instruction.value, knownSecrets)) {
      unsafeProcessingInstructions.add(instruction);
    }
  }
  const unsafeCdata = new Set();
  for (const segment of document.textSegments) {
    if (segment.kind === 'cdata' && xmlLexicalContentNeedsRedaction(segment.value, knownSecrets)) {
      unsafeCdata.add(segment);
    }
  }
  if (candidateFrames.size === 0 && unsafeComments.size === 0
      && unsafeProcessingInstructions.size === 0 && unsafeCdata.size === 0) return source;

  // The tree is in document order. Propagating candidate presence backwards
  // selects only the deepest unsafe frame and avoids an O(n²) descendant scan.
  const hasCandidateDescendant = new Set();
  const selectedFrames = new Set();
  const forceCoverage = new Set();
  for (const frame of frames) {
    if (forceWholeFrames.has(frame) || frame.parent && forceCoverage.has(frame.parent)) forceCoverage.add(frame);
  }
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    const frame = frames[index];
    let descendant = false;
    for (const child of frame.children ?? []) {
      if (candidateFrames.has(child) || hasCandidateDescendant.has(child)) {
        descendant = true;
        break;
      }
    }
    if (candidateFrames.has(frame) && (!descendant || forceWholeFrames.has(frame))
        && !forceCoverage.has(frame.parent)) selectedFrames.add(frame);
    frame.forceCoverage = forceCoverage.has(frame);
    if (candidateFrames.has(frame) || descendant) hasCandidateDescendant.add(frame);
  }

  const replacements = [];
  // `frames` is already a document-order traversal, so do not sort a set of
  // ranges here.  Keeping the ranges in parser order makes this pass linear
  // even for a large hostile hierarchy.
  const selectedRanges = [];
  for (const frame of frames) {
    if (selectedFrames.has(frame)) selectedRanges.push([frame.textStartIndex, frame.textEndIndex]);
  }
  let rangeIndex = 0;
  const coveredFrames = new Set();
  for (const frame of frames) {
    frame.coveredBySelected = selectedFrames.has(frame) || Boolean(frame.parent?.coveredBySelected);
    if (frame.coveredBySelected) coveredFrames.add(frame);
  }
  for (let index = 0; index < document.textSegments.length; index += 1) {
    while (rangeIndex < selectedRanges.length && index >= selectedRanges[rangeIndex][1]) rangeIndex += 1;
    if (rangeIndex < selectedRanges.length
        && index >= selectedRanges[rangeIndex][0] && index < selectedRanges[rangeIndex][1]) {
      const segment = document.textSegments[index];
      replacements.push({ start: segment.contentStart, end: segment.contentEnd, value: '[REDACTED_XML_TEXT]' });
    } else if (unsafeCdata.has(document.textSegments[index])) {
      const segment = document.textSegments[index];
      replacements.push({ start: segment.contentStart, end: segment.contentEnd, value: '[REDACTED_XML_TEXT]' });
    }
  }
  for (const comment of document.comments) {
    if (coveredFrames.has(comment.parent) || unsafeComments.has(comment)) {
      replacements.push({ start: comment.contentStart, end: comment.contentEnd, value: '[REDACTED_XML_TEXT]' });
    }
  }
  for (const instruction of document.processingInstructions) {
    if (coveredFrames.has(instruction.parent) || unsafeProcessingInstructions.has(instruction)) {
      replacements.push({ start: instruction.contentStart, end: instruction.contentEnd, value: '[REDACTED_XML_TEXT]' });
    }
  }
  if (replacements.length === 0) return source;
  replacements.sort((left, right) => left.start - right.start || left.end - right.end);
  let output = '';
  let copyFrom = 0;
  for (const replacement of replacements) {
    if (replacement.start < copyFrom) continue;
    output += source.slice(copyFrom, replacement.start);
    output += replacement.value;
    copyFrom = replacement.end;
  }
  return output + source.slice(copyFrom);
}

function validateStrictXmlTextTree(source, knownSecrets) {
  const document = parseStrictXmlDocument(source);
  if (document === XML_PARSE_LIMIT) throw new Error('XML evidence exceeds the bounded parser budget');
  if (!document) {
    if (isXmlDocumentCandidate(source)) throw new Error('XML evidence is malformed or structurally unsafe');
    return;
  }
  if (document.unsafeLexicalName) throw new Error('XML lexical name contains a credential-like token');
  if (redactStrictXmlTextTree(source, knownSecrets) !== source) {
    throw new Error('XML text or element contains an unredacted credential');
  }
}

function hasSecretKeySuffix(value) {
  return typeof value === 'string' && SECRET_KEY_SUFFIX_PATTERN.test(value);
}

function decodeJsonStringKey(raw) {
  try {
    const decoded = JSON.parse(`"${raw}"`);
    return typeof decoded === 'string' ? { value: decoded, valid: true } : { value: '', valid: false };
  } catch {
    return { value: '', valid: false };
  }
}

function jsonKeyNeedsRedaction(raw) {
  const decoded = decodeJsonStringKey(raw);
  // A valid key that still contains an escape marker has another encoding layer.
  // Do not recursively interpret it; redact the value instead of trusting it.
  return !decoded.valid || decoded.value.includes('\\') || hasSecretKeySuffix(decoded.value);
}

function singleQuotedKeyNeedsRedaction(raw) {
  // This is a debug/object log format, not JavaScript evaluation. Unknown escape
  // sequences are therefore fail-closed rather than interpreted unsafely.
  return raw.includes('\\') || hasSecretKeySuffix(raw);
}

function slashRunBeforeQuote(source, quoteOffset) {
  let count = 0;
  for (let index = quoteOffset - 1; index >= 0 && source[index] === '\\'; index -= 1) count += 1;
  return count;
}

function readEscapedJsonStringEnd(source, slashOffset) {
  if (source[slashOffset] !== '\\' || source[slashOffset + 1] !== '"') return undefined;
  for (let index = slashOffset + 2; index < source.length; index += 1) {
    if (index - slashOffset > MAX_NESTED_VALUE_BYTES) return undefined;
    if (source[index] === '"') {
      const slashCount = slashRunBeforeQuote(source, index);
      if (slashCount === 1) return index + 1;
      if (slashCount === 0) return undefined;
    }
  }
  return undefined;
}

function readEscapedJsonCompoundEnd(source, start) {
  const stack = [source[start]];
  let inString = false;
  for (let index = start + 1; index < source.length; index += 1) {
    if (index - start > MAX_NESTED_VALUE_BYTES) return undefined;
    const character = source[index];
    if (character === '"') {
      const slashCount = slashRunBeforeQuote(source, index);
      if (slashCount === 1) {
        inString = !inString;
      } else if (!inString || slashCount === 0) {
        return undefined;
      }
      continue;
    }
    if (inString) continue;
    if (character === '{' || character === '[') {
      stack.push(character);
    } else if (character === '}' || character === ']') {
      const expected = character === '}' ? '{' : '[';
      if (stack.pop() !== expected) return undefined;
      if (stack.length === 0) return index + 1;
    }
  }
  return undefined;
}

function readEscapedJsonMember(source, slashOffset) {
  const keyEnd = readEscapedJsonStringEnd(source, slashOffset);
  if (keyEnd === undefined) return undefined;
  const key = source.slice(slashOffset + 2, keyEnd - 2);
  const separatorStart = skipWhitespace(source, keyEnd);
  if (source[separatorStart] !== ':') return undefined;
  const valueStart = skipWhitespace(source, separatorStart + 1);
  const valueEnd = (source[valueStart] === '{' || source[valueStart] === '[')
    ? readEscapedJsonCompoundEnd(source, valueStart)
    : undefined;
  return { key, keyEnd, valueStart, valueEnd };
}

function redactEscapedJsonCompoundMembers(source) {
  let output = '';
  let copyFrom = 0;
  let scanOffset = 0;
  let changed = false;
  while (scanOffset < source.length) {
    const slashOffset = source.indexOf('\\"', scanOffset);
    if (slashOffset < 0) break;
    let context = slashOffset - 1;
    while (context >= 0 && /\s/.test(source[context])) context -= 1;
    if (source[context] !== '{' && source[context] !== ',') {
      scanOffset = slashOffset + 2;
      continue;
    }
    const member = readEscapedJsonMember(source, slashOffset);
    if (!member) {
      scanOffset = slashOffset + 2;
      continue;
    }
    if (!jsonKeyNeedsRedaction(member.key)
        || (source[member.valueStart] !== '{' && source[member.valueStart] !== '[')) {
      scanOffset = member.valueStart;
      continue;
    }
    if (member.valueEnd === undefined) {
      output += source.slice(copyFrom, member.valueStart);
      output += '\\"[REDACTED_JSON]\\"';
      copyFrom = source.length;
      changed = true;
      break;
    }
    output += source.slice(copyFrom, member.valueStart);
    output += '\\"[REDACTED_JSON]\\"';
    copyFrom = member.valueEnd;
    scanOffset = member.valueEnd;
    changed = true;
  }
  return changed ? output + source.slice(copyFrom) : source;
}

function redactEscapedJsonMembers(source) {
  return source.replace(
    ESCAPED_JSON_STRING_MEMBER_PATTERN,
    (match, prefix, key, keyClose, separator, _value, valueClose) => (
      jsonKeyNeedsRedaction(key)
        ? `${prefix}${key}${keyClose}${separator}[REDACTED_JSON]${valueClose}`
        : match
    ),
  );
}

function isEscapedQuote(source, offset) {
  let slashCount = 0;
  for (let index = offset - 1; index >= 0 && source[index] === '\\'; index -= 1) slashCount += 1;
  return slashCount % 2 === 1;
}

function readQuotedTokenEnd(source, start, quote) {
  let index = start + 1;
  while (index < source.length) {
    if (index - start > MAX_NESTED_VALUE_BYTES) return undefined;
    if (source[index] === '\\') {
      index += 2;
      continue;
    }
    if (source[index] === quote) return index + 1;
    index += 1;
  }
  return undefined;
}

function readJsonLikeValueEnd(source, start) {
  const marker = readRedactionMarkerValue(source, start, /[\s,}\]\r\n]/);
  if (marker) return marker.end;
  const first = source[start];
  if (first === '"' || first === "'") return readQuotedTokenEnd(source, start, first);
  if (first === '{' || first === '[') {
    const stack = [first];
    let quote = '';
    for (let index = start + 1; index < source.length; index += 1) {
      if (index - start > MAX_NESTED_VALUE_BYTES) return undefined;
      const character = source[index];
      if (quote) {
        if (character === '\\') {
          index += 1;
        } else if (character === quote) {
          quote = '';
        }
        continue;
      }
      if (character === '"' || character === "'") {
        quote = character;
      } else if (character === '{' || character === '[') {
        stack.push(character);
      } else if (character === '}' || character === ']') {
        const expected = character === '}' ? '{' : '[';
        if (stack.pop() !== expected) return undefined;
        if (stack.length === 0) return index + 1;
      }
    }
    return undefined;
  }
  let index = start;
  while (index < source.length && ![',', '}', ']', '\r', '\n'].includes(source[index])) {
    if (index - start > MAX_NESTED_VALUE_BYTES) return undefined;
    index += 1;
  }
  while (index > start && /\s/.test(source[index - 1])) index -= 1;
  return index > start ? index : undefined;
}

function redactQuotedMemberValues(source, quote, marker, keyNeedsRedaction) {
  let output = '';
  let copyFrom = 0;
  let scanOffset = 0;
  let changed = false;
  while (scanOffset < source.length) {
    const keyStart = source.indexOf(quote, scanOffset);
    if (keyStart < 0) break;
    if (isEscapedQuote(source, keyStart)) {
      scanOffset = keyStart + 1;
      continue;
    }
    const keyEnd = readQuotedTokenEnd(source, keyStart, quote);
    if (keyEnd === undefined) break;
    const keyClose = keyEnd - 1;
    const separatorStart = skipWhitespace(source, keyEnd);
    if (source[separatorStart] !== ':') {
      scanOffset = keyEnd;
      continue;
    }
    const valueStart = skipWhitespace(source, separatorStart + 1);
    if (!keyNeedsRedaction(source.slice(keyStart + 1, keyClose))) {
      scanOffset = keyEnd;
      continue;
    }
    const valueEnd = readJsonLikeValueEnd(source, valueStart);
    if (valueEnd === undefined) {
      // The value cannot be bounded or parsed safely. Replace the rest of this
      // evidence fragment so no unknown tail can survive as a secret.
      output += source.slice(copyFrom, valueStart);
      output += `${quote}${marker}${quote}`;
      copyFrom = source.length;
      changed = true;
      break;
    }
    if (isRedactedValueToken(source, valueStart, valueEnd)) {
      scanOffset = valueEnd;
      continue;
    }
    output += source.slice(copyFrom, valueStart);
    output += `${quote}${marker}${quote}`;
    copyFrom = valueEnd;
    changed = true;
    scanOffset = valueEnd;
  }
  return changed ? output + source.slice(copyFrom) : source;
}

const JSON_SCALAR_PATTERN = '(?:true|false|null|-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)';
const ESCAPED_JSON_SCALAR_MEMBER_PATTERN = new RegExp(
  `([,{]\\s*\\\\")((?:\\\\[^"\\\\]|[^"\\\\])*)(\\\\")((?:\\s*:\\s*))(${JSON_SCALAR_PATTERN})(?=\\s*[,}])`,
  'g',
);

function redactEscapedJsonScalarMembers(source) {
  return source.replace(
    ESCAPED_JSON_SCALAR_MEMBER_PATTERN,
    (match, prefix, key, keyClose, separator) => (
      jsonKeyNeedsRedaction(key)
        ? `${prefix}${key}${keyClose}${separator}\\"[REDACTED_JSON]\\"`
        : match
    ),
  );
}

function isPropertyIdentifierStart(character) {
  return /^[A-Za-z_$\p{ID_Start}]$/u.test(character || '');
}

function isPropertyIdentifierCharacter(character) {
  return /^[A-Za-z0-9_$\p{ID_Continue}]$/u.test(character || '');
}

function skipWhitespace(source, offset) {
  let index = offset;
  while (index < source.length && /\s/.test(source[index])) index += 1;
  return index;
}

function readPropertyIdentifierEscape(source, offset) {
  if (source[offset] !== '\\') return undefined;
  if (source[offset + 1] !== 'u') return { invalid: true, end: offset + 1 };
  let raw;
  let end;
  if (source[offset + 2] === '{') {
    const close = source.indexOf('}', offset + 3);
    if (close < 0 || close - (offset + 3) > 6) return { invalid: true, end: Math.min(source.length, offset + 3 + 6) };
    raw = source.slice(offset + 3, close);
    end = close + 1;
    if (!/^[0-9A-Fa-f]{1,6}$/.test(raw)) return { invalid: true, end };
  } else {
    raw = source.slice(offset + 2, offset + 6);
    end = Math.min(source.length, offset + 6);
    if (raw.length !== 4 || !/^[0-9A-Fa-f]{4}$/.test(raw)) return { invalid: true, end };
  }
  const codePoint = Number.parseInt(raw, 16);
  if (!Number.isSafeInteger(codePoint) || codePoint > 0x10ffff
      || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return { invalid: true, end };
  return { character: String.fromCodePoint(codePoint), end };
}

function readPropertyIdentifier(source, offset) {
  let end = offset;
  let value = '';
  let escaped = false;
  const firstEscape = readPropertyIdentifierEscape(source, end);
  if (firstEscape) {
    if (firstEscape.invalid || !isPropertyIdentifierStart(firstEscape.character)) {
      return { value, end: firstEscape.end, invalidEscape: true };
    }
    value += firstEscape.character;
    end = firstEscape.end;
    escaped = true;
  } else {
    if (!isPropertyIdentifierStart(source[end])) return undefined;
    value += source[end];
    end += 1;
  }
  while (end < source.length) {
    if (isPropertyIdentifierCharacter(source[end])) {
      value += source[end];
      end += 1;
      continue;
    }
    const escape = readPropertyIdentifierEscape(source, end);
    if (!escape) break;
    if (escape.invalid || !isPropertyIdentifierCharacter(escape.character)) {
      return { value, end: escape.end, escaped: true, invalidEscape: true };
    }
    value += escape.character;
    end = escape.end;
    escaped = true;
  }
  return { value, end, escaped };
}

function readMalformedPropertyAssignment(source, offset) {
  let index = offset;
  while (index < source.length && index - offset <= 4_096) {
    const character = source[index];
    if (character === '\r' || character === '\n' || character === ',' || character === ';'
        || character === '}' || character === ']') return undefined;
    if (character === '=' || character === ':') {
      const value = readPropertyValue(source, index + 1);
      if (!value) return undefined;
      return { end: value.end, value };
    }
    index += 1;
  }
  return undefined;
}

function readPropertyBracket(source, offset) {
  let index = offset + 1;
  let quote = '';
  while (index < source.length) {
    const character = source[index];
    if (index - offset > 4_096 || character === '\r' || character === '\n') return undefined;
    if (quote) {
      if (character === '\\') {
        index += 2;
        continue;
      }
      if (character === quote) quote = '';
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '=' || character === '[') {
      return undefined;
    } else if (character === ']') {
      const raw = source.slice(offset + 1, index).trim();
      if (raw.length === 0) return { end: index + 1, key: undefined };
      if (raw.startsWith('"') && raw.endsWith('"')) {
        const key = raw.slice(1, -1);
        return { end: index + 1, key, keyKind: 'json' };
      }
      if (raw.startsWith("'") && raw.endsWith("'")) {
        const key = raw.slice(1, -1);
        return { end: index + 1, key, keyKind: 'single' };
      }
      return { end: index + 1, key: raw, keyKind: 'bare' };
    }
    index += 1;
  }
  return undefined;
}

function readPropertyValue(source, offset) {
  const valueStart = skipWhitespace(source, offset);
  if (valueStart >= source.length) return undefined;
  const marker = readRedactionMarkerValue(source, valueStart);
  if (marker?.atomic) {
    return {
      start: valueStart,
      end: marker.end,
      quote: '',
      marker: source.slice(valueStart, marker.end),
    };
  }
  if (marker) return { start: valueStart, end: marker.end, quote: '' };
  if (source[valueStart] === '{' || source[valueStart] === '[') {
    const end = readJsonLikeValueEnd(source, valueStart) ?? readEscapedJsonCompoundEnd(source, valueStart);
    return end === undefined ? undefined : { start: valueStart, end, quote: '' };
  }
  if (source.startsWith('\\"', valueStart)) {
    const end = readEscapedJsonStringEnd(source, valueStart);
    if (end === undefined) return undefined;
    const inner = source.slice(valueStart + 2, end - 2);
    return {
      start: valueStart,
      end,
      quote: 'escaped-json',
      marker: isRedactionMarker(inner) ? inner : undefined,
    };
  }
  const quote = source[valueStart];
  if (quote === '"' || quote === "'") {
    let index = valueStart + 1;
    while (index < source.length) {
      if (source[index] === '\\') {
        index += 2;
        continue;
      }
      if (source[index] === quote) return { start: valueStart, end: index + 1, quote };
      index += 1;
    }
    return undefined;
  }
  let index = valueStart;
  while (index < source.length && !/[\s,;}\]&#]/.test(source[index])) index += 1;
  return index > valueStart ? { start: valueStart, end: index, quote: '' } : undefined;
}

function parsePropertyCandidate(source, offset) {
  const startsWithEscape = source[offset] === '\\';
  if (!isPropertyIdentifierStart(source[offset]) && !startsWithEscape) return undefined;
  if (offset > 0 && (isPropertyIdentifierCharacter(source[offset - 1]) || source[offset - 1] === '\\')) {
    return undefined;
  }
  // Bare `key=value` tokens immediately following a query/fragment delimiter
  // belong to the query scanner. Keeping them out of this property pass avoids
  // changing the query marker (and its delimiters) before query-specific
  // redaction gets a chance to handle nested targets.
  let contextOffset = offset - 1;
  while (contextOffset >= 0 && /\s/.test(source[contextOffset])) contextOffset -= 1;
  if (source[contextOffset] === '?' || source[contextOffset] === '&' || source[contextOffset] === '#') {
    return undefined;
  }
  const first = readPropertyIdentifier(source, offset);
  if (!first) return undefined;
  if (first.invalidEscape) {
    const malformed = readMalformedPropertyAssignment(source, first.end);
    if (!malformed) return { end: Math.max(first.end, offset + 1) };
    return {
      end: malformed.end,
      value: malformed.value,
      key: first.value,
      keyKind: 'bare',
      invalidEscape: true,
    };
  }
  let cursor = first.end;
  let finalKey = first.value;
  let finalKeyKind = 'bare';
  let hasDelimiter = false;
  while (cursor < source.length) {
    const componentStart = skipWhitespace(source, cursor);
    const optionalChain = source[componentStart] === '?' && source[componentStart + 1] === '.';
    const separatorStart = optionalChain ? componentStart + 2 : componentStart;
    const bracketStart = (optionalChain && source[separatorStart] === '[')
      ? separatorStart
      : source[componentStart] === '[' ? componentStart : -1;
    if (bracketStart >= 0) {
      const bracket = readPropertyBracket(source, bracketStart);
      if (!bracket) {
        return { end: bracketStart + 1 };
      }
      hasDelimiter = true;
      finalKey = bracket.key;
      finalKeyKind = bracket.keyKind;
      cursor = bracket.end;
      continue;
    }
    if (source[separatorStart] === '.' || optionalChain) {
      const next = readPropertyIdentifier(source, skipWhitespace(
        source, source[separatorStart] === '.' ? separatorStart + 1 : separatorStart,
      ));
      if (!next) {
        cursor = separatorStart + 1;
        break;
      }
      if (next.invalidEscape) {
        const malformed = readMalformedPropertyAssignment(source, next.end);
        if (!malformed) return { end: Math.max(next.end, offset + 1) };
        return {
          end: malformed.end,
          value: malformed.value,
          key: next.value,
          keyKind: 'bare',
          invalidEscape: true,
        };
      }
      hasDelimiter = true;
      finalKey = next.value;
      finalKeyKind = 'bare';
      cursor = next.end;
      continue;
    }
    cursor = componentStart;
    break;
  }
  const assignmentStart = skipWhitespace(source, cursor);
  if (source[assignmentStart] !== '=' && source[assignmentStart] !== ':') {
    return { end: Math.max(cursor, offset + 1) };
  }
  const value = readPropertyValue(source, assignmentStart + 1);
  if (!value) return { end: Math.max(assignmentStart + 1, offset + 1) };
  if (!hasDelimiter && !hasSecretKeySuffix(finalKey)) {
    return { end: value.end, value, key: finalKey, keyKind: finalKeyKind };
  }
  return {
    end: value.end,
    value,
    key: finalKey,
    keyKind: finalKeyKind,
  };
}

function propertyKeyNeedsRedaction(key, keyKind) {
  if (keyKind === 'json') return jsonKeyNeedsRedaction(key);
  if (keyKind === 'single') return singleQuotedKeyNeedsRedaction(key);
  return hasSecretKeySuffix(key);
}

function redactPropertyAssignments(source) {
  let output = '';
  let copyFrom = 0;
  let index = 0;
  let insideXmlTag = false;
  let xmlTagQuote = '';
  while (index < source.length) {
    const character = source[index];
    if (insideXmlTag) {
      if (xmlTagQuote) {
        if (character === xmlTagQuote) xmlTagQuote = '';
      } else if (character === '"' || character === "'") {
        xmlTagQuote = character;
      } else if (character === '>') {
        insideXmlTag = false;
      }
      index += 1;
      continue;
    }
    if (character === '<' && /^[A-Za-z_!?/]/.test(source[index + 1] || '')) {
      insideXmlTag = true;
      index += 1;
      continue;
    }
    if (source.startsWith('\\"', index)) {
      const escapedStringEnd = readEscapedJsonStringEnd(source, index);
      if (escapedStringEnd !== undefined) {
        index = escapedStringEnd;
        continue;
      }
    }
    const candidate = parsePropertyCandidate(source, index);
    if (!candidate) {
      index += 1;
      continue;
    }
    if (candidate.value
        && (candidate.value.marker
          || isRedactedValueToken(source, candidate.value.start, candidate.value.end))) {
      // Redaction stages intentionally use bracketed markers as values. Treat
      // one complete marker as an atomic, already-safe token; stopping at its
      // internal `]` would duplicate delimiters and make repeated redaction
      // non-idempotent.
      index = Math.max(candidate.end, index + 1);
      continue;
    }
    if (candidate.value
        && (candidate.invalidEscape || propertyKeyNeedsRedaction(candidate.key, candidate.keyKind))) {
      const { start, end, quote } = candidate.value;
      output += source.slice(copyFrom, start);
      output += quote === 'escaped-json'
        ? '\\"[REDACTED_PROPERTY]\\"'
        : quote ? `${quote}[REDACTED_PROPERTY]${quote}` : '[REDACTED_PROPERTY]';
      copyFrom = end;
    }
    index = Math.max(candidate.end, index + 1);
  }
  return copyFrom === 0 ? source : output + source.slice(copyFrom);
}

function redactEmbeddedJsonFragment(source) {
  let output = source;
  output = redactQuotedMemberValues(output, '"', '[REDACTED_JSON]', jsonKeyNeedsRedaction);
  output = redactQuotedMemberValues(output, "'", '[REDACTED_OBJECT]', singleQuotedKeyNeedsRedaction);
  output = redactEscapedJsonCompoundMembers(output);
  output = redactEscapedJsonScalarMembers(output);
  output = redactEscapedJsonMembers(output);
  return redactPropertyAssignments(output);
}

const POTENTIAL_SECRET_KEY_PATTERN = new RegExp(SECRET_KEY, 'i');
const ENCODED_STRUCTURED_VALUE_PATTERN = /%(?:22|27|3a|3d|3f|5b|5c|5d|7b|7d)/i;

function parseJsonStringLiteral(value) {
  if (typeof value !== 'string' || value.length < 2 || value[0] !== '"'
      || value[value.length - 1] !== '"') return undefined;
  try {
    const parsed = JSON.parse(value);
    return typeof parsed === 'string' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function encodeJsonStringContent(value) {
  return JSON.stringify(value).slice(1, -1);
}

function isRedactionMarker(value) {
  if (typeof value !== 'string') return false;
  const match = REDACTION_MARKER_PATTERN.exec(value);
  return match?.[0] === value;
}

function readRedactionMarkerValue(source, start, stopPattern = /[\s,;}&#\]]/) {
  const marker = REDACTION_MARKER_PREFIX_PATTERN.exec(source.slice(start));
  if (!marker) return undefined;
  const markerEnd = start + marker[0].length;
  const next = source[markerEnd];
  if (next === undefined || stopPattern.test(next)) return { end: markerEnd, atomic: true };
  let end = markerEnd;
  while (end < source.length && !stopPattern.test(source[end])) end += 1;
  return { end, atomic: false };
}

function isRedactedValueToken(source, start, end) {
  const token = source.slice(start, end).trim();
  if (isRedactionMarker(token)) return true;
  if (token.length >= 2 && (token[0] === '"' || token[0] === "'") && token.at(-1) === token[0]) {
    return isRedactionMarker(token.slice(1, -1));
  }
  return false;
}

function redactNestedJsonContent(value, knownSecrets = []) {
  let current = value;
  let changed = false;
  const wrappers = [];
  for (let depth = 0; depth < MAX_NESTED_ENCODING_DEPTH; depth += 1) {
    if (Buffer.byteLength(current, 'utf8') > MAX_NESTED_VALUE_BYTES) {
      if (POTENTIAL_SECRET_KEY_PATTERN.test(current)) {
        current = REDACTED_NESTED_JSON;
        changed = true;
      }
      break;
    }
    const direct = redactEmbeddedJsonFragment(current);
    if (direct !== current) {
      current = direct;
      changed = true;
    }
    const known = redactKnownSecretText(current, knownSecrets);
    if (known !== current) {
      current = known;
      changed = true;
    }
    const nested = parseJsonStringLiteral(current);
    if (nested === undefined || nested === current) break;
    wrappers.push(true);
    current = nested;
  }

  // If another stringification layer remains after the bounded walk, redact a
  // matching terminal fragment or the entire residual value. This is
  // deliberately fail-closed: an evidence log must never preserve an unknown
  // depth of escaped credential material merely because the bound was reached.
  if (wrappers.length >= MAX_NESTED_ENCODING_DEPTH) {
    if (Buffer.byteLength(current, 'utf8') <= MAX_NESTED_VALUE_BYTES) {
      const direct = redactEmbeddedJsonFragment(current);
      if (direct !== current) {
        current = direct;
        changed = true;
      }
    }
    const known = redactKnownSecretText(current, knownSecrets);
    if (known !== current) {
      current = known;
      changed = true;
    }
    if (POTENTIAL_SECRET_KEY_PATTERN.test(current)) {
      current = REDACTED_NESTED_JSON;
      changed = true;
    }
  }
  if (!changed) return { changed: false, value };
  for (let index = wrappers.length - 1; index >= 0; index -= 1) current = JSON.stringify(current);
  return { changed: true, value: current };
}

function redactStringifiedJsonLiterals(source, knownSecrets = []) {
  let output = '';
  let copyFrom = 0;
  let scanOffset = 0;
  let changed = false;
  while (scanOffset < source.length) {
    const start = source.indexOf('"', scanOffset);
    if (start < 0) break;
    let end = start + 1;
    while (end < source.length) {
      if (source[end] === '\\') {
        end += 2;
        continue;
      }
      if (source[end] === '"') break;
      end += 1;
    }
    if (end >= source.length) {
      // The quote scanner already skipped every escaped quote up to EOF; there
      // cannot be another complete token beginning inside this unterminated
      // one. Stop here to keep malformed input linear instead of retrying the
      // same suffix for every escaped quote.
      break;
    }
    const decoded = decodeJsonStringKey(source.slice(start + 1, end));
    if (decoded.valid) {
      const redacted = redactNestedJsonContent(decoded.value, knownSecrets);
      if (redacted.changed) {
        output += source.slice(copyFrom, start);
        output += `"${encodeJsonStringContent(redacted.value)}"`;
        copyFrom = end + 1;
        changed = true;
      }
    }
    scanOffset = end + 1;
  }
  return changed ? output + source.slice(copyFrom) : source;
}

function redactStructuredValue(source, knownSecrets = []) {
  const direct = redactEmbeddedJsonFragment(source);
  const known = redactKnownSecretText(direct, knownSecrets);
  return redactStringifiedJsonLiterals(known, knownSecrets);
}

function queryKeyNeedsRedaction(raw) {
  let decoded;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // An invalid percent sequence cannot be normalized safely. Redact its value
    // rather than guessing whether a hidden key is sensitive.
    return true;
  }
  // Decode exactly once. A residual percent marker means a second encoding layer
  // is present and must not be recursively interpreted or trusted.
  return decoded.includes('%') || hasSecretKeySuffix(decoded);
}

function looksLikeNestedQuery(source) {
  return typeof source === 'string' && /(?:^|[/?#])[^?#\s=]+=[^&#\s]*/.test(source);
}

function decodeFormQueryComponent(value) {
  return decodeURIComponent(value.replace(/\+/g, ' '));
}

function redactEncodedQueryValue(value, queryDepth = 0, knownSecrets = []) {
  const direct = redactStructuredValue(value, knownSecrets);
  if (direct !== value) return direct;
  const known = redactKnownSecretText(value, knownSecrets);
  if (known !== value) return known;
  if (!value.includes('%') && !value.includes('+')) {
    if (!looksLikeNestedQuery(value)) return value;
    if (queryDepth >= MAX_NESTED_ENCODING_DEPTH) {
      return POTENTIAL_SECRET_KEY_PATTERN.test(value) ? '[REDACTED_QUERY]' : value;
    }
    return redactQueryParameters(value, queryDepth + 1, knownSecrets);
  }

  let current = value;
  let decodedLayers = 0;
  while (decodedLayers < MAX_NESTED_ENCODING_DEPTH && /[%+]/.test(current)) {
    let decoded;
    try {
      decoded = decodeFormQueryComponent(current);
    } catch {
      // Invalid percent encoding cannot be normalized safely. Redact the
      // complete value while keeping the surrounding query delimiters intact.
      return '[REDACTED_QUERY]';
    }
    decodedLayers += 1;
    let redacted = redactStructuredValue(decoded, knownSecrets);
    redacted = redactKnownSecretText(redacted, knownSecrets);
    if (queryDepth < MAX_NESTED_ENCODING_DEPTH && looksLikeNestedQuery(decoded)) {
      redacted = redactQueryParameters(redacted, queryDepth + 1, knownSecrets);
    }
    if (redacted !== decoded) {
      let encoded = redacted;
      for (let layer = 0; layer < decodedLayers; layer += 1) encoded = encodeURIComponent(encoded);
      return encoded;
    }
    // A residual percent sign is not, by itself, evidence of another secret
    // layer (for example, a literal `%25`). Continue only when the decoded
    // value still resembles encoded structured data or names a secret key.
    if (current !== decoded && decoded.includes('%')
        && !POTENTIAL_SECRET_KEY_PATTERN.test(decoded)
        && !ENCODED_STRUCTURED_VALUE_PATTERN.test(decoded)
        && knownSecrets.length === 0) return value;
    current = decoded;
  }

  if (decodedLayers >= MAX_NESTED_ENCODING_DEPTH
      && POTENTIAL_SECRET_KEY_PATTERN.test(current)
      && !isAlreadyRedactedAtEncodingBoundary(current)) {
    return '[REDACTED_QUERY]';
  }
  return value;
}

function hasOnlyRedactedQueryParameters(source, depth = 0) {
  if (depth > MAX_NESTED_ENCODING_DEPTH) return false;
  for (const match of source.matchAll(QUERY_PARAMETER_PATTERN)) {
    const [, , key, , value] = match;
    if (queryKeyNeedsRedaction(key)) {
      if (!isRedactionMarker(value)) return false;
    } else if (looksLikeNestedQuery(value) && !hasOnlyRedactedQueryParameters(value, depth + 1)) {
      return false;
    }
  }
  return true;
}

function isAlreadyRedactedAtEncodingBoundary(value) {
  if (!value.includes('[REDACTED_') || value.includes('%')) return false;
  if (redactStructuredValue(value) !== value) return false;
  return hasOnlyRedactedQueryParameters(value);
}

function redactQueryParameters(source, queryDepth = 0, knownSecrets = []) {
  return source.replace(QUERY_PARAMETER_PATTERN, (match, prefix, key, equals, value) => {
    if (queryKeyNeedsRedaction(key)) return `${prefix}${key}${equals}[REDACTED_QUERY]`;
    const redactedValue = redactEncodedQueryValue(value, queryDepth, knownSecrets);
    return redactedValue === value ? match : `${prefix}${key}${equals}${redactedValue}`;
  });
}

function validateQuotedSecretMembers(source, quote, keyNeedsRedaction) {
  let scanOffset = 0;
  while (scanOffset < source.length) {
    const keyStart = source.indexOf(quote, scanOffset);
    if (keyStart < 0) break;
    if (isEscapedQuote(source, keyStart)) {
      scanOffset = keyStart + 1;
      continue;
    }
    const keyEnd = readQuotedTokenEnd(source, keyStart, quote);
    if (keyEnd === undefined) break;
    const separatorStart = skipWhitespace(source, keyEnd);
    if (source[separatorStart] !== ':') {
      scanOffset = keyEnd;
      continue;
    }
    const key = source.slice(keyStart + 1, keyEnd - 1);
    if (!keyNeedsRedaction(key)) {
      scanOffset = keyEnd;
      continue;
    }
    const valueStart = skipWhitespace(source, separatorStart + 1);
    const valueEnd = readJsonLikeValueEnd(source, valueStart);
    if (valueEnd === undefined || !isRedactedValueToken(source, valueStart, valueEnd)) {
      throw new Error('Secret-key value remained after redaction');
    }
    scanOffset = valueEnd;
  }
}

function validatePropertySecretAssignments(source) {
  let index = 0;
  let insideXmlTag = false;
  let xmlTagQuote = '';
  while (index < source.length) {
    const character = source[index];
    if (insideXmlTag) {
      if (xmlTagQuote) {
        if (character === xmlTagQuote) xmlTagQuote = '';
      } else if (character === '"' || character === "'") {
        xmlTagQuote = character;
      } else if (character === '>') {
        insideXmlTag = false;
      }
      index += 1;
      continue;
    }
    if (character === '<' && /^[A-Za-z_!?/]/.test(source[index + 1] || '')) {
      insideXmlTag = true;
      index += 1;
      continue;
    }
    if (source.startsWith('\\"', index)) {
      const escapedStringEnd = readEscapedJsonStringEnd(source, index);
      if (escapedStringEnd !== undefined) {
        index = escapedStringEnd;
        continue;
      }
    }
    const candidate = parsePropertyCandidate(source, index);
    if (!candidate) {
      index += 1;
      continue;
    }
    if (candidate.value
        && (candidate.invalidEscape || propertyKeyNeedsRedaction(candidate.key, candidate.keyKind))) {
      const { start, end } = candidate.value;
      if (!candidate.value.marker && !isRedactedValueToken(source, start, end)) {
        throw new Error('Secret property value remained after redaction');
      }
    }
    index = Math.max(candidate.end, index + 1);
  }
}

function validateGenericSecretKeyValues(source, safeXmlBooleanAttributes) {
  for (const match of source.matchAll(GENERIC_SECRET_PATTERN)) {
    const [full, prefix, key, doubleQuoted, singleQuoted, unquoted] = match;
    const value = doubleQuoted ?? singleQuoted ?? unquoted;
    if (isHarmlessXmlBooleanAttribute(match.index ?? 0, full, key, doubleQuoted, singleQuoted, safeXmlBooleanAttributes)) {
      continue;
    }
    if (!isRedactionMarker(value)) throw new Error('Secret-key value remained after redaction');
    // Keep this local assertion explicit: a marker is accepted only as the
    // complete value, never as a prefix whose original suffix could survive.
    if (prefix.length === 0 || value.length === 0) throw new Error('Malformed secret-key redaction');
  }
}

function validateQuerySecretValues(source, knownSecrets = []) {
  for (const match of source.matchAll(QUERY_PARAMETER_PATTERN)) {
    const [, , key, , value] = match;
    if (queryKeyNeedsRedaction(key)) {
      if (!isRedactionMarker(value)) throw new Error('Secret query value remained after redaction');
      continue;
    }
    const redactedValue = redactEncodedQueryValue(value, 0, knownSecrets);
    if (redactedValue !== value && !isRedactionMarker(value)) {
      throw new Error('Nested secret query value remained after redaction');
    }
  }
}

function isEmailLocalCharacter(character) {
  return /[A-Za-z0-9._%+-]/.test(character || '');
}

function isEmailDomainCharacter(character) {
  return /[A-Za-z0-9.-]/.test(character || '');
}

function isWordCharacter(character) {
  return /[A-Za-z0-9_]/.test(character || '');
}

function redactEmailAddresses(source) {
  let output = '';
  let copyFrom = 0;
  let scanOffset = 0;
  while (scanOffset < source.length) {
    const at = source.indexOf('@', scanOffset);
    if (at < 0) break;
    let localStart = at;
    while (localStart > scanOffset && isEmailLocalCharacter(source[localStart - 1])) localStart -= 1;
    let domainEnd = at + 1;
    while (domainEnd < source.length && isEmailDomainCharacter(source[domainEnd])) domainEnd += 1;
    const domain = source.slice(at + 1, domainEnd);
    const dot = domain.lastIndexOf('.');
    const suffix = dot >= 0 ? domain.slice(dot + 1) : '';
    const local = source.slice(localStart, at);
    const valid = local.length > 0 && dot > 0 && suffix.length >= 2 && /^[A-Za-z]{2,}$/.test(suffix)
      && isWordCharacter(local[0]) && !isWordCharacter(source[domainEnd]);
    if (valid) {
      output += source.slice(copyFrom, localStart);
      output += '[REDACTED_EMAIL]';
      copyFrom = domainEnd;
      scanOffset = domainEnd;
    } else {
      scanOffset = at + 1;
    }
  }
  return copyFrom === 0 ? source : output + source.slice(copyFrom);
}

function isHarmlessXmlBooleanAttribute(offset, match, key, doubleQuoted, singleQuoted, safeAttributes) {
  if (key !== 'password' || (doubleQuoted === undefined && singleQuoted === undefined)) return false;
  const value = doubleQuoted ?? singleQuoted;
  if (value !== 'true' && value !== 'false') return false;
  const attributeStart = offset + match.indexOf(key);
  const attribute = safeAttributes.get(attributeStart);
  return attribute?.name === key && attribute.value === value
    && attribute.quote === (doubleQuoted === undefined ? "'" : '"');
}

export function redactEvidence(input, knownSecrets = [], safeRepositoryPaths = new Set(), safeIdentifiers = new Set()) {
  // XML is a structured evidence format.  Redact its decoded attributes,
  // element string-values and PI data before any line-oriented scanners can
  // see it, then stop: a generic matcher must never consume `</tag>` or `?>`
  // while looking for a value.  The XML-specific pipeline covers the same
  // credential classes (including caller-provided secrets) on each bounded
  // semantic segment and fails closed for malformed candidates.
  if (isXmlDocumentCandidate(input)) {
    let xmlOutput = redactXmlEntityEncodedAttributes(input, knownSecrets);
    xmlOutput = redactStrictXmlTextTree(xmlOutput, knownSecrets);
    // A caller-provided value that crosses markup boundaries cannot be
    // replaced safely in-place.  Remove the whole XML artifact rather than
    // letting a raw known-secret fragment survive while preserving tags.
    if (xmlOutput !== '[REDACTED_XML]'
        && knownSecrets.some((secret) => knownSecretVariants(secret).some((variant) => xmlOutput.includes(variant)))) {
      return '[REDACTED_XML]';
    }
    if (xmlOutput !== '[REDACTED_XML]') {
      const parsed = parseStrictXmlDocument(xmlOutput);
      if (!parsed || parsed === XML_PARSE_LIMIT) return '[REDACTED_XML]';
    }
    return xmlOutput;
  }
  let output = input;
  for (const secret of knownSecrets) {
    for (const variant of knownSecretVariants(secret)) {
      output = output.replace(new RegExp(escapeRegExp(variant), 'g'), '[REDACTED_KNOWN_SECRET]');
    }
  }
  output = output
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, (candidate) => (
      `[REDACTED_ID:${crypto.createHash('sha256').update(candidate.toLowerCase()).digest('hex').slice(0, 12)}]`
    ))
    .replace(/\b[A-Za-z0-9-]{1,63}\.local\b/gi, '[REDACTED_UPLOAD_HOSTNAME]');
  output = redactEmailAddresses(output)
    .replace(AUTHORIZATION_HEADER_PATTERN, (match, prefix, headerValue) => (
      isRedactionMarker(headerValue) ? match : `${prefix}[REDACTED_AUTHORIZATION]`
    ))
    .replace(/(bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED_BEARER]');
  output = redactXmlEntityEncodedAttributes(output, knownSecrets);
  // A UIAutomator fragment may be embedded after a log prefix.  It is still
  // unsafe to let generic scanners cross its tag boundaries when the strict
  // hierarchy contract cannot be established.
  if (isUiAutomatorXmlCandidate(output, knownSecrets)) {
    output = redactStrictXmlTextTree(output, knownSecrets);
    if (output !== '[REDACTED_XML]' && !inspectUiAutomatorXml(output).valid) output = '[REDACTED_XML]';
  }
  output = redactStringifiedJsonLiterals(redactEmbeddedJsonFragment(output), knownSecrets);
  const safeXmlBooleanAttributes = collectHarmlessXmlBooleanAttributes(output);
  output = output
    .replace(GENERIC_SECRET_PATTERN, (match, prefix, key, doubleQuoted, singleQuoted, ...rest) => {
      const [, offset] = rest;
      if (isHarmlessXmlBooleanAttribute(offset, match, key, doubleQuoted, singleQuoted, safeXmlBooleanAttributes)) return match;
      if (doubleQuoted !== undefined) return `${prefix}"[REDACTED_VALUE]"`;
      if (singleQuoted !== undefined) return `${prefix}'[REDACTED_VALUE]'`;
      return `${prefix}[REDACTED_VALUE]`;
    })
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
  output = redactQueryParameters(output, 0, knownSecrets);
  return output;
}

export function validateRedactedEvidence(output, knownSecrets = [], safeRepositoryPaths = new Set(), safeIdentifiers = new Set()) {
  const safeXmlBooleanAttributes = collectHarmlessXmlBooleanAttributes(output);
  for (const secret of knownSecrets) {
    for (const variant of knownSecretVariants(secret)) {
      if (output.includes(variant)) throw new Error('Known secret remained after redaction');
    }
  }
  validateXmlEntityEncodedAttributes(output, knownSecrets, safeXmlBooleanAttributes);
  if (isXmlDocumentCandidate(output)) {
    validateStrictXmlTextTree(output, knownSecrets);
    return;
  }
  validateStrictXmlTextTree(output, knownSecrets);
  validateGenericSecretKeyValues(output, safeXmlBooleanAttributes);
  validateQuotedSecretMembers(output, '"', jsonKeyNeedsRedaction);
  validateQuotedSecretMembers(output, "'", singleQuotedKeyNeedsRedaction);
  validatePropertySecretAssignments(output);
  validateQuerySecretValues(output, knownSecrets);
  if (redactStringifiedJsonLiterals(redactEmbeddedJsonFragment(output), knownSecrets) !== output) {
    throw new Error('Nested JSON or property secret remained after redaction');
  }
  if (JWT_DETECTION_PATTERN.test(output)) throw new Error('JWT-like credential remained after redaction');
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

function canonicalizeRedactedNativeAuditSets(input, output, artifactName) {
  if (artifactName !== 'native-db-verification.json') return output;
  let original;
  let value;
  try { original = JSON.parse(input); value = JSON.parse(output); } catch { return output; }
  const source = original?.scenarios?.baseline?.audit;
  const audit = value?.scenarios?.baseline?.audit;
  const ids = source?.expectedOperationIds;
  const observed = source?.observedOperationIds;
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  // Do not repair malformed source evidence. Only re-sort an already canonical
  // exact UUID set whose pseudonyms changed its lexical order during redaction.
  if (original.schemaVersion !== 2 || !Array.isArray(ids) || ids.length === 0
      || ids.some((id) => typeof id !== 'string' || !uuid.test(id))
      || new Set(ids).size !== ids.length || !Array.isArray(observed)
      || JSON.stringify(ids) !== JSON.stringify([...ids].sort())
      || JSON.stringify(observed) !== JSON.stringify(ids)
      || source.applied !== ids.length || source.distinctChangeOperationIds !== ids.length
      || source.changeEvents !== ids.length * 3
      || !source.multiplicities || Array.isArray(source.multiplicities)
      || JSON.stringify(Object.keys(source.multiplicities).sort()) !== JSON.stringify(ids)
      || Object.values(source.multiplicities).some((count) => count !== 3)) return output;
  const expected = audit?.expectedOperationIds;
  const actual = audit?.observedOperationIds;
  const marker = /^\[REDACTED_ID:[0-9a-f]{12}\]$/;
  if (!Array.isArray(expected) || !Array.isArray(actual) || expected.length !== ids.length
      || new Set(expected).size !== ids.length || expected.some((id) => !marker.test(id))
      || JSON.stringify(expected) !== JSON.stringify(actual)
      || !audit.multiplicities || Array.isArray(audit.multiplicities)
      || JSON.stringify(Object.keys(audit.multiplicities).sort()) !== JSON.stringify([...expected].sort())
      || Object.values(audit.multiplicities).some((count) => count !== 3)) return output;
  expected.sort();
  actual.sort();
  audit.multiplicities = Object.fromEntries(expected.map((id) => [id, audit.multiplicities[id]]));
  return `${JSON.stringify(value)}\n`;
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
    : canonicalizeRedactedNativeAuditSets(input,
      redactEvidence(input, secrets, artifact.paths, artifact.identifiers), path.basename(inputPath));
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
