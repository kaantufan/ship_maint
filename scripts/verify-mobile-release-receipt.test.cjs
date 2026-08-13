'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const verifier = require('./verify-mobile-release-receipt.cjs');

const root = path.resolve(__dirname, '..');
const script = path.join(__dirname, 'verify-mobile-release-receipt.cjs');
const expectedSha = execFileSync('git', ['rev-parse', 'HEAD'], {
  cwd: root,
  encoding: 'utf8',
}).trim();

function evidence(seed) {
  return seed.toString(16).padStart(2, '0').repeat(32);
}

function passEvidence(seed) {
  return { status: 'PASS', evidenceSha256: evidence(seed) };
}

function platformEvidence(seed) {
  return {
    virtualDevice: passEvidence(seed),
    physicalDevice: {
      ...passEvidence(seed + 1),
      deviceAliasSha256: evidence(seed + 2),
    },
  };
}

function artifactEvidence(kind, seed) {
  return {
    kind,
    sha256: evidence(seed),
    signatureVerified: true,
    signingProvenanceId: `protected-ci-${kind.toLowerCase()}-20260813`,
    signingProvenanceSha256: evidence(seed + 1),
    signingIdentitySha256: evidence(seed + 2),
    sbomSha256: evidence(seed + 3),
    effectiveManifest: {
      status: 'PASS',
      evidenceSha256: evidence(seed + 4),
      cleartextAllowed: false,
      debuggable: false,
    },
  };
}

function canonicalReceipt(now = Date.now()) {
  const scenarios = {};
  for (const [index, name] of verifier.SCENARIO_KEYS.entries()) {
    scenarios[name] = {
      ...passEvidence(40 + index),
      platforms: ['ANDROID', 'IOS'],
    };
  }
  const cleanup = {};
  for (const [index, name] of verifier.CLEANUP_KEYS.entries()) {
    cleanup[name] = passEvidence(80 + index);
  }
  return {
    schemaVersion: 1,
    kind: 'neryth-mobile-device-signing-store-receipt',
    productSha: expectedSha,
    completedAt: new Date(Math.floor((now - 60_000) / 1000) * 1000)
      .toISOString().replace('.000Z', 'Z'),
    releaseAllowed: false,
    platforms: {
      android: platformEvidence(1),
      ios: platformEvidence(4),
    },
    artifacts: {
      android: artifactEvidence('AAB', 7),
      ios: artifactEvidence('IPA', 12),
    },
    scenarios,
    environment: {
      productionApiOriginSha256: evidence(20),
      privacyUrlSha256: evidence(21),
      configurationEvidenceSha256: evidence(22),
      signedArtifactEnvironmentVerified: true,
    },
    store: {
      android: {
        build: passEvidence(23),
        submission: { status: 'NOT_SUBMITTED', evidenceSha256: evidence(24) },
        readiness: passEvidence(25),
      },
      ios: {
        build: passEvidence(26),
        submission: { status: 'SUBMITTED', evidenceSha256: evidence(27) },
        readiness: passEvidence(28),
      },
    },
    cleanup,
    overall: 'PASS',
  };
}

function canonicalBytes(receipt) {
  return Buffer.from(`${JSON.stringify(receipt)}\n`, 'utf8');
}

function validate(receipt, options = {}) {
  return verifier.validateMobileReleaseReceipt({
    receiptBytes: options.receiptBytes ?? canonicalBytes(receipt),
    expectedSha: options.expectedSha ?? expectedSha,
    nowMs: options.nowMs,
  });
}

function fixture(t, receipt = canonicalReceipt()) {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'neryth-mobile-external-receipt-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const receiptPath = path.join(directory, 'receipt.json');
  fs.writeFileSync(receiptPath, canonicalBytes(receipt), { mode: 0o600, flag: 'wx' });
  fs.chmodSync(receiptPath, 0o600);
  return { directory, receiptPath, receipt };
}

test('accepts complete Android, iOS, device, artifact, scenario, store and cleanup evidence', () => {
  const receipt = canonicalReceipt();
  assert.deepEqual(validate(receipt), {
    productSha: expectedSha,
    completedAt: receipt.completedAt,
    externalEvidence: 'PASS',
    releaseAllowed: false,
    approval: 'REQUIRED',
  });
});

test('CLI defaults to machine-readable BLOCKED_EXTERNAL_INPUT without a receipt', () => {
  const absent = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });
  assert.equal(absent.status, 3);
  assert.deepEqual(JSON.parse(absent.stdout), {
    schemaVersion: 1,
    kind: 'neryth-mobile-release-verification',
    status: 'BLOCKED_EXTERNAL_INPUT',
    releaseAllowed: false,
    reason: 'MOBILE_RELEASE_RECEIPT_REQUIRED',
  });

  const missing = spawnSync(process.execPath, [script, '--receipt', '/private/tmp/absent-mobile-receipt.json'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(missing.status, 3);
  assert.equal(JSON.parse(missing.stdout).status, 'BLOCKED_EXTERNAL_INPUT');
});

test('rejects missing platform, simulator-only evidence and absent physical-device proof', () => {
  const missingIos = canonicalReceipt();
  delete missingIos.platforms.ios;
  assert.throws(() => validate(missingIos), /platforms.*exact|ios/i);

  const simulatorOnly = canonicalReceipt();
  simulatorOnly.platforms.android.physicalDevice.status = 'NOT_RUN';
  assert.throws(() => validate(simulatorOnly), /android physical device.*PASS/i);

  const missingVirtual = canonicalReceipt();
  delete missingVirtual.platforms.ios.virtualDevice;
  assert.throws(() => validate(missingVirtual), /ios platform.*exact|virtual/i);
});

test('rejects raw device identifiers, secrets, extra fields and non-canonical receipt bytes', () => {
  const rawDevice = canonicalReceipt();
  rawDevice.platforms.android.physicalDevice.serial = 'R58M123456X';
  assert.throws(() => validate(rawDevice), /forbidden raw field|physical device.*exact/i);

  const rawUdid = canonicalReceipt();
  rawUdid.platforms.ios.physicalDevice.udid = '00008110-001234567890001E';
  assert.throws(() => validate(rawUdid), /forbidden raw field|physical device.*exact/i);

  const secret = canonicalReceipt();
  secret.artifacts.android.signingKey = 'not-real-but-still-forbidden';
  assert.throws(() => validate(secret), /forbidden raw field|artifact.*exact/i);

  const receipt = canonicalReceipt();
  assert.throws(
    () => validate(receipt, { receiptBytes: Buffer.from(JSON.stringify(receipt)) }),
    /canonical JSON.*trailing newline/i,
  );
});

test('rejects unsigned artifacts, malformed provenance and mismatched exact product SHA', () => {
  const unsigned = canonicalReceipt();
  unsigned.artifacts.android.signatureVerified = false;
  assert.throws(() => validate(unsigned), /android.*signature.*verified/i);

  const malformedProvenance = canonicalReceipt();
  malformedProvenance.artifacts.ios.signingProvenanceId = 'key material: abc';
  assert.throws(() => validate(malformedProvenance), /signing provenance/i);

  const missingProvenanceBinding = canonicalReceipt();
  missingProvenanceBinding.artifacts.android.signingProvenanceSha256 = 'not-a-digest';
  assert.throws(() => validate(missingProvenanceBinding), /provenance evidence hash/i);

  const wrongSha = canonicalReceipt();
  wrongSha.productSha = '0'.repeat(40);
  assert.throws(() => validate(wrongSha), /productSha.*expected SHA|product SHA/i);
});

test('requires signed-artifact environment and manifest proof; submission never substitutes readiness', () => {
  const environment = canonicalReceipt();
  environment.environment.signedArtifactEnvironmentVerified = false;
  assert.throws(() => validate(environment), /signed artifact environment/i);

  const manifest = canonicalReceipt();
  manifest.artifacts.android.effectiveManifest.cleartextAllowed = true;
  assert.throws(() => validate(manifest), /android.*manifest.*cleartext/i);

  const submitted = canonicalReceipt();
  submitted.store.ios.readiness.status = 'SUBMITTED';
  assert.throws(() => validate(submitted), /ios store readiness.*PASS/i);

  const selfApproved = canonicalReceipt();
  selfApproved.releaseAllowed = true;
  assert.throws(() => validate(selfApproved), /may not grant release approval/i);
});

test('requires every device workflow scenario to PASS on Android and iOS', () => {
  for (const scenario of verifier.SCENARIO_KEYS) {
    const missing = canonicalReceipt();
    delete missing.scenarios[scenario];
    assert.throws(() => validate(missing), /scenario set|scenario.*exact/i, scenario);

    const skipped = canonicalReceipt();
    skipped.scenarios[scenario].status = 'SKIPPED';
    assert.throws(() => validate(skipped), new RegExp(`${scenario}.*PASS`, 'i'), scenario);

    const singlePlatform = canonicalReceipt();
    singlePlatform.scenarios[scenario].platforms = ['ANDROID'];
    assert.throws(() => validate(singlePlatform), new RegExp(`${scenario}.*Android.*iOS`, 'i'), scenario);
  }
});

test('requires logout wipe, attachment replay and all cleanup evidence', () => {
  for (const scenario of ['logoutWipe', 'attachmentReplay']) {
    const receipt = canonicalReceipt();
    receipt.scenarios[scenario].status = 'NOT_RUN';
    assert.throws(() => validate(receipt), new RegExp(`${scenario}.*PASS`, 'i'));
  }
  for (const cleanup of verifier.CLEANUP_KEYS) {
    const receipt = canonicalReceipt();
    receipt.cleanup[cleanup].status = 'FAILED';
    assert.throws(() => validate(receipt), new RegExp(`${cleanup}.*PASS`, 'i'));
  }
});

test('safe reader rejects relative paths, symlinks, permissive modes and unsafe ancestors', (t) => {
  const valid = fixture(t);
  assert.deepEqual(verifier.readPrivateReceipt(valid.receiptPath), canonicalBytes(valid.receipt));
  assert.throws(() => verifier.readPrivateReceipt('receipt.json'), /absolute/i);

  const link = path.join(valid.directory, 'receipt-link.json');
  fs.symlinkSync(valid.receiptPath, link);
  assert.throws(() => verifier.readPrivateReceipt(link), /regular|symlink|unsafe/i);

  fs.chmodSync(valid.receiptPath, 0o640);
  assert.throws(() => verifier.readPrivateReceipt(valid.receiptPath), /0600/i);

  const parentFixture = fixture(t);
  fs.chmodSync(parentFixture.directory, 0o750);
  assert.throws(() => verifier.readPrivateReceipt(parentFixture.receiptPath), /0700|directory/i);

  const ancestorFixture = fixture(t);
  const alias = path.join(path.dirname(ancestorFixture.directory), `neryth-mobile-receipt-alias-${Date.now()}`);
  fs.symlinkSync(ancestorFixture.directory, alias, 'dir');
  t.after(() => fs.rmSync(alias, { force: true }));
  assert.throws(
    () => verifier.readPrivateReceipt(path.join(alias, 'receipt.json')),
    /traverse a symlink|directory.*unsafe/i,
  );
});

test('safe reader rejects an owner-only receipt with a second hard link', (t) => {
  const item = fixture(t);
  const secondLink = path.join(item.directory, 'receipt-second-link.json');
  fs.linkSync(item.receiptPath, secondLink);
  assert.throws(
    () => verifier.readPrivateReceipt(item.receiptPath),
    /link count|single link|nlink/i,
  );
});

test('safe reader detects an in-place pathname mutation after descriptor readback', (t) => {
  const item = fixture(t);
  const originalReadFileSync = fs.readFileSync.bind(fs);
  const originalWriteFileSync = fs.writeFileSync.bind(fs);
  let injected = false;
  t.mock.method(fs, 'readFileSync', (target, ...args) => {
    const bytes = originalReadFileSync(target, ...args);
    if (!injected && typeof target === 'number') {
      injected = true;
      const changed = Buffer.from(bytes);
      changed[0] ^= 1;
      originalWriteFileSync(item.receiptPath, changed, { mode: 0o600 });
    }
    return bytes;
  });

  assert.throws(
    () => verifier.readPrivateReceipt(item.receiptPath),
    /metadata changed|pathname changed|descriptor.*changed/i,
  );
  assert.equal(injected, true);
});

test('CLI returns PASS evidence without granting release or performing external mutations', (t) => {
  const item = fixture(t);
  const result = spawnSync(process.execPath, [script, '--receipt', item.receiptPath], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.deepEqual(JSON.parse(result.stdout), {
    schemaVersion: 1,
    kind: 'neryth-mobile-release-verification',
    status: 'PASS',
    releaseAllowed: false,
    productSha: expectedSha,
    completedAt: item.receipt.completedAt,
    approval: 'REQUIRED',
  });
});
