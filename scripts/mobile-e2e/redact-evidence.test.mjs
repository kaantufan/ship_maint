import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { redactEvidence, redactEvidenceFile, validateRedactedEvidence } from './redact-evidence.mjs';

test('structured redactor removes headers, JSON, query, Prisma and multiline credentials', () => {
  const secret = 'ExactSecretAa1!_0123456789';
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJtb2JpbGUtdGVzdCJ9.abcdefghijklmnopqrstuvwxyz0123456789ABCDE';
  const input = [
    `Authorization: Bearer ${jwt}`,
    `{"password" : "${secret}", "accessToken":"${jwt}"}`,
    `Prisma error data: { refresh_token = '${secret}' }`,
    `https://neryth.local/upload?cap=${encodeURIComponent(secret)}&expires=1`,
    `secret:\n  "${secret}"`,
    `Bearer ${jwt}`,
    'Authorization: Bearer= aaa.bbb.ccc',
    'password":"SecretAa1!',
    'accessToken":"aaa.bbb.ccc"',
    'PrismaClientKnownRequestError metadata={"refreshToken":"aaa.bbb.ccc"}',
    'https://neryth.local/upload?signature=aaa.bbb.ccc&token=SecretAa1!',
    `/private/tmp/neryth-mobile-e2e.${'a'.repeat(32)}/storage`,
    'backend/src/__tests__/integration/mobile-push-revocation.postgres.test.ts',
  ].join('\n');
  const output = redactEvidence(input, [secret, 'aaa.bbb.ccc', 'SecretAa1!']);
  validateRedactedEvidence(output, [secret, 'aaa.bbb.ccc', 'SecretAa1!']);
  assert.doesNotMatch(output, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(output, /eyJhbGci/);
  assert.doesNotMatch(output, /aaa\.bbb\.ccc|SecretAa1!/);
  assert.match(output, new RegExp(`${'a'.repeat(32)}/storage`));
  assert.doesNotMatch(output, /mobile-push-revocation\.postgres\.test\.ts/);
  assert.match(output, /REDACTED/);
});

test('redaction preserves hash-bound mobile and shared source inventory identifiers', () => {
  const identity = {
    commit: 'a'.repeat(40),
    tree: 'e'.repeat(40),
    pgImage: `sha256:${'f'.repeat(64)}`,
    redisImage: `sha256:${'1'.repeat(64)}`,
    files: [
      { path: 'mobile/scripts/verify-e2e-release-boundary.cjs', bytes: 1, mode: '644', sha256: 'b'.repeat(64) },
      { path: 'mobile/src/app/(tabs)/index.tsx', bytes: 2, mode: '644', sha256: 'c'.repeat(64) },
      { path: 'shared/types/mobile/contracts.ts', bytes: 3, mode: '755', sha256: 'd'.repeat(64) },
    ],
  };
  const canonical = (value) => JSON.stringify(value, (_key, nested) => {
    if (!nested || Array.isArray(nested) || typeof nested !== 'object') return nested;
    return Object.fromEntries(Object.entries(nested).sort(([left], [right]) => left.localeCompare(right)));
  });
  const sourceSha256 = crypto.createHash('sha256').update(canonical(identity)).digest('hex');
  const input = JSON.stringify({ ...identity, sourceSha256 });
  const safeIdentifiers = new Set([
    identity.commit, identity.tree, sourceSha256,
    ...identity.files.map((file) => file.sha256),
    identity.pgImage.slice('sha256:'.length), identity.redisImage.slice('sha256:'.length),
  ]);
  const output = redactEvidence(input, [], new Set(identity.files.map((file) => file.path)), safeIdentifiers);
  assert.equal(output, input);
  assert.doesNotMatch(output, /REDACTED/);
  const { sourceSha256: observedHash, ...observedIdentity } = JSON.parse(output);
  assert.equal(crypto.createHash('sha256').update(canonical(observedIdentity)).digest('hex'), observedHash);
});

test('redaction does not trust arbitrary path-shaped high entropy outside an inventory path field', () => {
  const secretPath = `mobile/${'AbCdEf0123456789'.repeat(4)}/credential`;
  const legitimatePath = 'mobile/scripts/verify-e2e-release-boundary.cjs';
  const output = redactEvidence(JSON.stringify({
    path: legitimatePath,
    diagnostic: secretPath,
  }), [], new Set([legitimatePath]));
  validateRedactedEvidence(output, [], new Set([legitimatePath]));
  assert.match(output, new RegExp(legitimatePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(output, new RegExp(secretPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(output, /REDACTED_HIGH_ENTROPY/);
});

test('redaction never trusts a hash-like field name without an artifact-bound value', () => {
  const unknown = crypto.randomBytes(32).toString('hex');
  const commit = crypto.randomBytes(20).toString('hex');
  const digest = crypto.randomBytes(32).toString('hex');
  const output = redactEvidence([
    unknown,
    JSON.stringify({ diagnostic: unknown, commit, sourceSha256: digest, pgImage: `postgres@sha256:${digest}` }),
  ].join('\n'));
  validateRedactedEvidence(output);
  assert.doesNotMatch(output, new RegExp(unknown, 'g'));
  assert.doesNotMatch(output, new RegExp(commit, 'g'));
  assert.doesNotMatch(output, new RegExp(digest, 'g'));
  assert.throws(() => validateRedactedEvidence(`unknown=${unknown}`), /hexadecimal|High-entropy/);
  assert.throws(
    () => validateRedactedEvidence(JSON.stringify({ sha256: unknown })),
    /hexadecimal|High-entropy/,
  );
});

test('unknown hexadecimal tokens are rejected across delimiters regardless of entropy', () => {
  const lowEntropy = 'a'.repeat(64);
  const highEntropy = '0123456789abcdef'.repeat(4);
  const boundary40 = 'b'.repeat(40);
  const boundary128 = 'c'.repeat(128);
  const cases = [
    `unknown=${lowEntropy}`,
    `unknown:${lowEntropy}`,
    `"${lowEntropy}"`,
    `["${lowEntropy}"]`,
    `?digest=${lowEntropy}&page=1`,
    `encoded=${lowEntropy}==`,
    `unknown=${highEntropy}`,
    `unknown=${boundary40}`,
    `unknown=${boundary128}`,
    `encoded=${'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'}==`,
  ];
  for (const value of cases) {
    assert.throws(
      () => validateRedactedEvidence(value),
      /hexadecimal credential-like|High-entropy credential-like/,
      value,
    );
    const redacted = redactEvidence(value);
    validateRedactedEvidence(redacted);
    assert.match(redacted, /REDACTED_HIGH_ENTROPY/, value);
  }

  const trusted = 'fedcba98765432100123456789abcdef'.repeat(2);
  const unknown = 'e'.repeat(64);
  const identifiers = new Set([trusted]);
  const trustedSyntaxes = [
    `trusted=${trusted}`,
    `trusted:${trusted}`,
    `"${trusted}"`,
    `["${trusted}"]`,
    `?digest=${trusted}&page=1`,
    `encoded=${trusted}==`,
  ];
  for (const value of trustedSyntaxes) {
    const redacted = redactEvidence(`${value}\nunknown=${unknown}`, [], new Set(), identifiers);
    validateRedactedEvidence(redacted, [], new Set(), identifiers);
    assert.match(redacted, new RegExp(trusted), value);
    assert.doesNotMatch(redacted, new RegExp(unknown), value);

    assert.throws(
      () => validateRedactedEvidence(value),
      /hexadecimal credential-like|High-entropy credential-like/,
      value,
    );
    const untrusted = redactEvidence(value);
    validateRedactedEvidence(untrusted);
    assert.doesNotMatch(untrusted, new RegExp(trusted), value);
  }
});

test('file redaction preserves only paths bound by a valid source inventory self-hash', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-inventory-'));
  try {
    const identity = {
      commit: 'a'.repeat(40),
      tree: 'b'.repeat(40),
      pgImage: 'sha256:' + 'c'.repeat(64),
      redisImage: 'sha256:' + 'd'.repeat(64),
      files: [{ path: 'mobile/scripts/verify-e2e-release-boundary.cjs', bytes: 10, mode: '644', sha256: 'e'.repeat(64) }],
    };
    const canonical = (value) => {
      if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
      if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
      return JSON.stringify(value);
    };
    const inventory = {
      schemaVersion: 1,
      ...identity,
      sourceSha256: crypto.createHash('sha256').update(canonical(identity)).digest('hex'),
    };
    const input = path.join(root, 'source-inventory.json');
    const output = path.join(root, 'redacted.json');
    fs.writeFileSync(input, JSON.stringify(inventory), { mode: 0o600 });
    redactEvidenceFile(input, output);
    assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')), inventory);

    const invalidInput = path.join(root, 'not-source-inventory.json');
    const invalidOutput = path.join(root, 'invalid-redacted.json');
    fs.writeFileSync(invalidInput, JSON.stringify(inventory), { mode: 0o600 });
    redactEvidenceFile(invalidInput, invalidOutput);
    assert.match(fs.readFileSync(invalidOutput, 'utf8'), /REDACTED_HIGH_ENTROPY/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('file redaction fails closed on oversized input and never leaves an output', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-'));
  try {
    const input = path.join(root, 'large.log');
    const output = path.join(root, 'redacted.log');
    fs.writeFileSync(input, Buffer.alloc((8 * 1024 * 1024) + 1, 65), { mode: 0o600 });
    assert.throws(() => redactEvidenceFile(input, output), /bounded size/);
    assert.equal(fs.existsSync(output), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('raw backend, gateway, build and Maestro logs redact spoofed hash fields', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-spoof-'));
  try {
    for (const name of ['backend.log', 'gateway.log', 'xcode-build-settings.log', 'maestro-offline.raw.log']) {
      const unknown = crypto.randomBytes(32).toString('hex');
      const input = path.join(root, name);
      const output = path.join(root, `${name}.redacted`);
      fs.writeFileSync(input, JSON.stringify({ sha256: unknown, sourceSha256: unknown, commit: unknown.slice(0, 40) }), { mode: 0o600 });
      redactEvidenceFile(input, output);
      const redacted = fs.readFileSync(output, 'utf8');
      assert.doesNotMatch(redacted, new RegExp(unknown));
      assert.match(redacted, /REDACTED_HIGH_ENTROPY/);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('known native summary preserves only hashes at its validated schema paths', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-native-'));
  try {
    const trusted = crypto.randomBytes(32).toString('hex');
    const spoofed = crypto.randomBytes(32).toString('hex');
    const summary = {
      schemaVersion: 2,
      status: 'PASS',
      sourceCommit: crypto.randomBytes(20).toString('hex'),
      platform: 'IOS_SIMULATOR',
      deviceProfile: 'phone',
      stages: Array.from({ length: 10 }, (_value, index) => ({ stage: String(index) })),
      application: {
        bundleIdentifier: 'com.neryth.cmms',
        binarySha256: trusted,
        jsBundleSha256: trusted,
        privacyManifestSha256: trusted,
      },
      cameraFixture: { sourceSha256: trusted, expectedSanitizedSha256: trusted, exifExpected: false },
      diagnostic: { sha256: spoofed },
    };
    const input = path.join(root, 'native-summary.json');
    const output = path.join(root, 'redacted.json');
    fs.writeFileSync(input, JSON.stringify(summary), { mode: 0o600 });
    redactEvidenceFile(input, output);
    const redacted = fs.readFileSync(output, 'utf8');
    assert.match(redacted, new RegExp(trusted));
    assert.doesNotMatch(redacted, new RegExp(spoofed));
    assert.match(redacted, /REDACTED_HIGH_ENTROPY/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('strict fixture manifest v2 redacts every identity and binds its raw source hash', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-config-'));
  try {
    const runNonce = crypto.randomBytes(16).toString('hex');
    const databaseFingerprint = crypto.randomBytes(32).toString('hex');
    const commit = crypto.randomBytes(20).toString('hex');
    const tree = crypto.randomBytes(20).toString('hex');
    const id = '00000000-0000-4000-8000-000000000001';
    const nativeScenario = {
      companyId: id, principalId: id, facilityId: id, workOrderId: id, assetId: id,
      checklistItemIds: [], completedBatchCount: 0, operationSet: [], receiptSet: { recovery: [], review: [] },
    };
    const paidAccess = { subscriptionId: id, status: 'ACTIVE', source: 'ADMIN' };
    const value = {
      schemaVersion: 2, runNonce, nativePlatform: 'ANDROID_EMULATOR', companyId: id, databaseFingerprint,
      uploadHostname: 'fixture.local', uploadOrigin: 'https://fixture.local/', storageRoot: '/private/tmp/fixture',
      accountAccess: paidAccess,
      fixture: {
        facilityId: id, systemId: id, assetId: id, workOrderId: id, checklistItemIds: [id],
        principalIds: {
          technician: id, requester: id, manager: id, otherTechnician: id, decoyTechnician: id,
        },
        emails: {
          technician: 'crew@example.com', requester: 'requester@example.com', manager: 'manager@example.com',
          otherTechnician: 'other@example.com', decoyTechnician: 'decoy@example.com',
          readOnlyTechnician: 'readonly@example.com', privacyTechnician: 'privacy@example.com',
        },
        meter: { baseReading: 100, expectedVersion: 1 },
        accounts: {
          readOnly: {
            companyId: id, facilityId: id, principalId: id, email: 'readonly@example.com',
            accountAccess: {
              subscriptionId: id, status: 'CANCELED', source: 'ADMIN', mode: 'READ_ONLY',
              readOnlyEndsAt: '2099-01-01T00:00:00.000Z',
            },
          },
          privacy: {
            companyId: id, facilityId: id, principalId: id, email: 'privacy@example.com',
            deviceId: id, deletionRequestId: id,
            accountAccess: {
              ...paidAccess, mode: 'PRIVACY_STATUS_ONLY', deletionRequestedAt: '2026-08-26T00:00:00.000Z',
            },
          },
        },
        scenarios: {
          baseline: { companyId: id, principalId: id, facilityId: id, workOrderIds: [id] },
          multiWork: {
            companyId: id, principalId: id, facilityId: id, workOrderIds: [id],
            workGraphs: [{
              workOrderId: id, checklistItemIds: [], assetId: id, workOrderVersion: 1, expectedVersion: 1,
            }],
          },
          multipartConflict: {
            companyId: id, principalId: id, facilityId: id, workOrderId: id,
            checklistItemIds: [id], assetId: id, expectedVersion: 1, injectedVersion: 2,
          },
          approval: {
            companyId: id, principalId: id, facilityId: id, workOrderId: id, maintenanceRecordId: id,
            expectedVersion: 7, expectedInitialReviewStatus: 'PENDING', command: 'APPROVE',
            expectedReviewStatus: 'APPROVED',
          },
          deviceRevocation: { companyId: id, principalId: id, targetDeviceId: id },
          nativeVerification: { baseline: nativeScenario, multipartConflict: nativeScenario, approval: nativeScenario },
        },
        scope: {
          decoyCompanyId: id, unauthorizedFacilityId: id, otherPrincipalWorkOrderId: id,
          unauthorizedFacilityWorkOrderId: id, decoyWorkOrderId: id, otherPrincipalId: id,
          otherDeviceId: id, decoyDeviceId: id, readOnlyCompanyId: id, readOnlyPrincipalId: id,
          privacyCompanyId: id, privacyPrincipalId: id, privacyDeletionRequestId: id,
        },
      },
    };
    const input = path.join(root, 'manifest.json');
    const output = path.join(root, 'manifest.redacted.json');
    const raw = JSON.stringify(value);
    fs.writeFileSync(input, raw, { mode: 0o600 });
    redactEvidenceFile(input, output);
    const redacted = fs.readFileSync(output, 'utf8');
    assert.doesNotMatch(redacted, new RegExp(runNonce));
    assert.doesNotMatch(redacted, /crew@example\.com|00000000-0000-4000-8000-000000000001/);
    assert.equal(JSON.parse(redacted).redaction.sourceSha256, crypto.createHash('sha256').update(raw).digest('hex'));
    assert.equal(JSON.parse(redacted).nativePlatform, 'ANDROID_EMULATOR');
    fs.rmSync(output);
    fs.writeFileSync(input, JSON.stringify({ ...value, unexpected: true }), { mode: 0o600 });
    assert.throws(() => redactEvidenceFile(input, output), /strict schema v2 boundary/);
    const hostileNested = structuredClone(value);
    hostileNested.fixture.scenarios.approval.unexpected = true;
    fs.writeFileSync(input, JSON.stringify(hostileNested), { mode: 0o600 });
    assert.throws(() => redactEvidenceFile(input, output), /strict schema v2 boundary/);

    for (const nativePlatform of ['NONE', 'IOS_SIMULATOR', 'ANDROID_EMULATOR']) {
      fs.rmSync(output, { force: true });
      fs.writeFileSync(input, JSON.stringify({ ...value, nativePlatform }), { mode: 0o600 });
      redactEvidenceFile(input, output);
      assert.equal(JSON.parse(fs.readFileSync(output, 'utf8')).nativePlatform, nativePlatform);
    }
    fs.rmSync(output, { force: true });
    fs.writeFileSync(input, JSON.stringify({ ...value, nativePlatform: 'DESKTOP' }), { mode: 0o600 });
    assert.throws(() => redactEvidenceFile(input, output), /strict schema v2 boundary/);
    fs.writeFileSync(input, JSON.stringify(Object.fromEntries(
      Object.entries(value).filter(([key]) => key !== 'nativePlatform'),
    )), { mode: 0o600 });
    assert.throws(() => redactEvidenceFile(input, output), /strict schema v2 boundary/);

    const configInput = path.join(root, 'config.json');
    const configOutput = path.join(root, 'config.redacted.json');
    fs.writeFileSync(configInput, JSON.stringify({
      schemaVersion: 1, runNonce, commit, tree, gatewayPort: 41001, backendPort: 41002,
      databaseName: `neryth_mobile_push_race_${runNonce.slice(0, 12)}`,
      uploadHostname: 'Kaans-Mac.local',
      apiOrigin: 'https://127.0.0.1:41001/',
      nativePlatform: null, deviceProfile: null,
    }), { mode: 0o600 });
    redactEvidenceFile(configInput, configOutput);
    const redactedConfig = fs.readFileSync(configOutput, 'utf8');
    assert.match(redactedConfig, new RegExp(commit));
    assert.doesNotMatch(redactedConfig, /Kaans-Mac\.local/);
    assert.equal(JSON.parse(redactedConfig).uploadHostname, '[REDACTED_UPLOAD_HOSTNAME]');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('conflict injection artifact is strict and redacts its exact work order identity', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-conflict-'));
  try {
    const workOrderId = '00000000-0000-4000-8000-000000000123';
    const input = path.join(root, 'conflict-injection.json');
    const output = path.join(root, 'redacted.json');
    const value = {
      schemaVersion: 1, status: 'INJECTED', scenario: 'multipartConflict',
      workOrderId, fromVersion: 1, toVersion: 2,
    };
    fs.writeFileSync(input, JSON.stringify(value), { mode: 0o600 });
    redactEvidenceFile(input, output);
    const redacted = fs.readFileSync(output, 'utf8');
    assert.doesNotMatch(redacted, new RegExp(workOrderId));
    assert.match(redacted, /REDACTED_ID/);
    fs.rmSync(output);
    fs.writeFileSync(input, JSON.stringify({ ...value, extra: true }), { mode: 0o600 });
    assert.throws(() => redactEvidenceFile(input, output), /Conflict injection evidence/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Android diagnostic evidence preserves only exact platform-bound artifact hashes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-android-'));
  try {
    const trusted = crypto.randomBytes(32).toString('hex');
    const debugPackageScan = crypto.randomBytes(32).toString('hex');
    const spoofed = crypto.randomBytes(32).toString('hex');
    const zero = '0'.repeat(64);
    const runNonce = crypto.randomBytes(16).toString('hex');
    const port = 5554 + ((Number.parseInt(runNonce.slice(0, 8), 16) % 16) * 2);
    const summary = {
      schemaVersion: 2,
      status: 'EXPECTED_HASH_UNPINNED',
      sourceCommit: crypto.randomBytes(20).toString('hex'),
      platform: 'ANDROID_EMULATOR',
      deviceProfile: 'phone',
      stages: Array.from({ length: 10 }, (_value, index) => ({ stage: String(index) })),
      application: {
        package: 'com.neryth.cmms', apkSha256: trusted, jsBundleSha256: trusted,
        jsBundleBytes: 4 * 1024 * 1024,
        manifestSha256: trusted, networkSecurityConfigSha256: trusted,
        debugPackageScanSha256: debugPackageScan,
        nativeLibrariesInventorySha256: trusted, nativeAbis: ['arm64-v8a'],
      },
      emulator: {
        name: `neryth_e2e_${runNonce}_phone`, serial: `emulator-${port}`, port,
        api: 36, abi: 'arm64-v8a', owned: true, deviceProfile: 'phone', configSha256: trusted,
      },
      toolchain: { androidSdkInventorySha256: trusted },
      debugTrust: { runCaResourceSha256: trusted, runCaFingerprintSha256: trusted },
      releaseBoundary: {
        manifestSha256: trusted, networkSecurityConfigSha256: trusted,
        aabManifestSha256: trusted, aabNetworkSecurityConfigSha256: trusted,
        releaseScanSha256: trusted, jsBundleSha256: trusted, apkSha256: trusted, aabSha256: trusted,
      },
      connectivity: { reverseReceiptSha256: trusted },
      cameraFixture: { sourceSha256: trusted, expectedSanitizedSha256: zero, exifExpected: false },
      boundaries: { finalScreenshotSha256: trusted },
      diagnostic: { sha256: spoofed },
    };
    const summaryInput = path.join(root, 'native-summary.json');
    const summaryOutput = path.join(root, 'native-summary.redacted.json');
    fs.writeFileSync(summaryInput, JSON.stringify(summary), { mode: 0o600 });
    redactEvidenceFile(summaryInput, summaryOutput);
    const redactedSummary = fs.readFileSync(summaryOutput, 'utf8');
    assert.match(redactedSummary, new RegExp(trusted));
    assert.match(redactedSummary, new RegExp(debugPackageScan));
    assert.doesNotMatch(redactedSummary, new RegExp(spoofed));

    for (const nativeAbis of [undefined, null, [], ['x86_64'], ['arm64-v8a', 'x86_64']]) {
      fs.writeFileSync(summaryInput, JSON.stringify({
        ...summary,
        application: { ...summary.application, nativeAbis },
      }), { mode: 0o600 });
      assert.throws(
        () => redactEvidenceFile(summaryInput, summaryOutput),
        /Native summary evidence failed its schema boundary/,
      );
    }

    const databaseInput = path.join(root, 'native-db-verification.json');
    const databaseOutput = path.join(root, 'native-db-verification.redacted.json');
    fs.writeFileSync(databaseInput, JSON.stringify({
      schemaVersion: 2,
      status: 'EXPECTED_HASH_UNPINNED',
      fixture: { schemaVersion: 2, manifestSha256: trusted },
      scenarios: {
        baseline: { attachment: { state: 'AVAILABLE', scannerStatus: 'CLEAN', exifPresent: false, sha256: trusted } },
        multipartConflict: { scenario: 'multipartConflict' }, approval: { scenario: 'approval' },
      },
      spoofedSha256: spoofed,
    }), { mode: 0o600 });
    redactEvidenceFile(databaseInput, databaseOutput);
    const redactedDatabase = fs.readFileSync(databaseOutput, 'utf8');
    assert.match(redactedDatabase, new RegExp(trusted));
    assert.doesNotMatch(redactedDatabase, new RegExp(spoofed));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Android native library inventory redaction requires exact sorted arm64 scan semantics', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-native-libs-'));
  try {
    const first = '1'.repeat(64);
    const second = '2'.repeat(64);
    const value = {
      schemaVersion: 1,
      libraries: [
        {
          path: 'lib/arm64-v8a/libdatastore_shared_counter.so', abi: 'arm64-v8a',
          uncompressedSize: 1_100_000, sha256: first,
        },
        {
          path: 'lib/arm64-v8a/libreact_codegen_safeareacontext.so', abi: 'arm64-v8a',
          uncompressedSize: 2_200_000, sha256: second,
        },
      ],
    };
    const input = path.join(root, 'android-native-libs-sha256.json');
    const output = path.join(root, 'redacted.json');
    fs.writeFileSync(input, JSON.stringify(value), { mode: 0o600 });
    redactEvidenceFile(input, output);
    const redacted = fs.readFileSync(output, 'utf8');
    assert.match(redacted, new RegExp(first));
    assert.match(redacted, new RegExp(second));
    assert.deepEqual(
      JSON.parse(redacted).libraries.map((entry) => entry.path),
      value.libraries.map((entry) => entry.path),
      'strictly validated native library paths must remain bound to the package-derived inventory',
    );

    for (const mutate of [
      (next) => { next.libraries[0].path = 'lib/x86_64/libalpha.so'; },
      (next) => { next.libraries[0].abi = 'x86_64'; },
      (next) => { next.libraries[0].uncompressedSize = 0; },
      (next) => { next.libraries[1].path = next.libraries[0].path; },
      (next) => { next.libraries[0].unexpected = true; },
    ]) {
      const next = globalThis.structuredClone(value);
      mutate(next);
      fs.writeFileSync(input, JSON.stringify(next), { mode: 0o600 });
      assert.throws(
        () => redactEvidenceFile(input, output),
        /native library inventory evidence failed/,
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Android identity redaction preserves exact random AVD semantics and rejects cleanup mismatch', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-redactor-android-identity-'));
  try {
    const runNonce = crypto.randomBytes(16).toString('hex');
    const port = 5554 + ((Number.parseInt(runNonce.slice(0, 8), 16) % 16) * 2);
    const serial = `emulator-${port}`;
    const avdName = `neryth_e2e_${runNonce}_phone`;
    const runRoot = `/private/tmp/neryth-mobile-e2e.${runNonce}`;
    const avdHome = `${runRoot}/android-avd`;
    const identity = {
      schemaVersion: 2, runNonce, deviceProfile: 'phone', runRoot, avdName, avdHome,
      avdPath: `${avdHome}/${avdName}.avd`, port, serial,
      sdkRoot: '/opt/homebrew/share/android-commandlinetools',
      adbBinary: '/opt/homebrew/share/android-commandlinetools/platform-tools/adb',
      emulatorBinary: '/opt/homebrew/share/android-commandlinetools/emulator/emulator',
      emulatorPid: 12345, emulatorProcessIdentity: crypto.randomBytes(32).toString('hex'),
      adbServerOwned: false,
    };
    const input = path.join(root, 'android-emulator.json');
    const output = path.join(root, 'identity.redacted.json');
    fs.writeFileSync(input, JSON.stringify(identity), { mode: 0o600 });
    redactEvidenceFile(input, output);
    const observed = JSON.parse(fs.readFileSync(output, 'utf8'));
    for (const key of [
      'runNonce', 'runRoot', 'avdName', 'avdHome', 'avdPath', 'serial',
      'sdkRoot', 'adbBinary', 'emulatorBinary',
    ]) {
      assert.equal(observed[key], identity[key]);
      assert.doesNotMatch(observed[key], /REDACTED/);
    }

    const cleanupInput = path.join(root, 'android-emulator-cleanup.json');
    fs.writeFileSync(cleanupInput, JSON.stringify({
      status: 'DELETED', runNonce, deviceProfile: 'phone', avdName, serial, adbServer: 'PRESERVED',
    }), { mode: 0o600 });
    redactEvidenceFile(cleanupInput, path.join(root, 'cleanup.redacted.json'));
    fs.writeFileSync(cleanupInput, JSON.stringify({
      status: 'ABSENT', runNonce, deviceProfile: 'phone', avdName, serial, adbServer: 'NOT_STARTED',
    }), { mode: 0o600 });
    const absentOutput = path.join(root, 'cleanup-absent.redacted.json');
    redactEvidenceFile(cleanupInput, absentOutput);
    assert.deepEqual(JSON.parse(fs.readFileSync(absentOutput, 'utf8')), {
      status: 'ABSENT', runNonce, deviceProfile: 'phone', avdName, serial, adbServer: 'NOT_STARTED',
    });
    fs.writeFileSync(cleanupInput, JSON.stringify({
      status: 'ABSENT', runNonce,
      deviceProfile: 'phone',
      avdName: `neryth_e2e_${crypto.randomBytes(16).toString('hex')}_phone`,
      serial, adbServer: 'NOT_STARTED',
    }), { mode: 0o600 });
    assert.throws(
      () => redactEvidenceFile(cleanupInput, path.join(root, 'hostile.redacted.json')),
      /cleanup evidence failed/,
    );

    const generatedCleanupInput = path.join(root, 'generated-android-cleanup.json');
    const generatedCleanupOutput = path.join(root, 'generated-cleanup.redacted.json');
    fs.writeFileSync(generatedCleanupInput, JSON.stringify({
      status: 'ABSENT', runNonce, relativePath: 'mobile/android',
    }), { mode: 0o600 });
    redactEvidenceFile(generatedCleanupInput, generatedCleanupOutput);
    assert.deepEqual(JSON.parse(fs.readFileSync(generatedCleanupOutput, 'utf8')), {
      status: 'ABSENT', runNonce, relativePath: 'mobile/android',
    });
    fs.writeFileSync(generatedCleanupInput, JSON.stringify({
      status: 'ABSENT', runNonce, relativePath: 'mobile/ios',
    }), { mode: 0o600 });
    assert.throws(
      () => redactEvidenceFile(generatedCleanupInput, generatedCleanupOutput),
      /cleanup evidence failed/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
