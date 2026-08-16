'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { after, test } = require('node:test');

const authority = require('./staging-credential-policy-authority.cjs');
const contract = require('./lib/staging-gate-contract.cjs');

const SSH_KEYGEN = '/usr/bin/ssh-keygen';
const SIGNER = authority.PRODUCTION_SIGNER_IDENTITY;
const SOURCE = authority.PRODUCTION_SOURCE_IDENTITY;
const CAPTURED_AT = '2026-08-16T10:00:00Z';
const NOW = Date.parse(CAPTURED_AT);
const roots = [];

after(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

function digest(label) {
  return crypto.createHash('sha256').update(label).digest('hex');
}

function privateRoot() {
  const base = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(base, 'neryth-credential-authority.'));
  fs.chmodSync(root, 0o700);
  roots.push(root);
  return root;
}

function writePrivate(file, bytes) {
  fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

function policyValue(suffix = '') {
  return {
    schemaVersion: 4,
    scope: contract.CREDENTIAL_POLICY_SCOPE,
    roles: Object.fromEntries(contract.CREDENTIAL_ROLE_KEYS.map((role) => [role, {
      active: [digest(`active-${role}${suffix}`)],
      previous: [digest(`previous-${role}${suffix}`)],
      overlap: [],
    }])),
  };
}

function keyFixture(root, signer = SIGNER) {
  const keyPath = path.join(root, 'authority-key');
  const generated = spawnSync(SSH_KEYGEN, ['-q', '-t', 'ed25519', '-N', '', '-f', keyPath], {
    env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin' },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 15_000,
  });
  assert.equal(generated.status, 0, generated.stderr?.toString());
  fs.chmodSync(keyPath, 0o600);
  const publicKey = fs.readFileSync(`${keyPath}.pub`, 'utf8').trim().split(/\s+/).slice(0, 2).join(' ');
  const allowedSignersPath = path.join(root, 'allowed_signers');
  writePrivate(allowedSignersPath, Buffer.from(`${signer} ${publicKey}\n`));
  return { keyPath, allowedSignersPath };
}

function paths(root, keyFixtureValue) {
  return {
    policyPath: path.join(root, 'policy.json'),
    receiptPath: path.join(root, 'authority.json'),
    signaturePath: path.join(root, 'authority.sig'),
    signingKeyPath: keyFixtureValue.keyPath,
    allowedSignersPath: keyFixtureValue.allowedSignersPath,
  };
}

function dependencies(item) {
  return {
    expectedPaths: { ...item },
    sshKeygenPath: SSH_KEYGEN,
    trust: {
      ownerUid: process.getuid(),
      ancestorOwnerUid: null,
      policyMode: 0o600,
      receiptMode: 0o600,
      signatureMode: 0o600,
      allowedSignersMode: 0o600,
      sshKeygenPathOverride: SSH_KEYGEN,
    },
  };
}

function verifierArgs(item, overrides = {}) {
  return {
    policyPath: item.policyPath,
    receiptPath: item.receiptPath,
    signaturePath: item.signaturePath,
    allowedSignersPath: item.allowedSignersPath,
    expectedSourceIdentity: SOURCE,
    expectedSignerIdentity: SIGNER,
    expectedSnapshotVersion: 1,
    maxAgeSeconds: 900,
    nowMs: NOW,
    sshKeygenPath: SSH_KEYGEN,
    ...overrides,
  };
}

function sign(bytes, keyPath) {
  const result = spawnSync(SSH_KEYGEN, [
    '-Y', 'sign', '-f', keyPath, '-n', authority.SIGNATURE_NAMESPACE,
  ], {
    input: bytes,
    encoding: null,
    env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' },
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 15_000,
  });
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}

function installSignedFixture({
  sourceIdentity = SOURCE,
  signerIdentity = SIGNER,
  snapshotId = 'production-20260816T100000Z',
  snapshotVersion = 1,
  capturedAt = CAPTURED_AT,
  validForSeconds = 900,
  mutateReceipt = (value) => value,
} = {}) {
  const root = privateRoot();
  const key = keyFixture(root, signerIdentity);
  const item = paths(root, key);
  const policyBytes = contract.canonicalBytes(policyValue());
  const allowedSignersBytes = fs.readFileSync(item.allowedSignersPath);
  const receipt = authority.buildAuthorityReceipt({
    policyBytes,
    allowedSignersBytes,
    sourceIdentity,
    snapshotId,
    snapshotVersion,
    capturedAt,
    validForSeconds,
    signerIdentity,
  });
  const receiptValue = JSON.parse(JSON.stringify(receipt.value));
  mutateReceipt(receiptValue);
  const receiptBytes = contract.canonicalBytes(receiptValue);
  writePrivate(item.policyPath, policyBytes);
  writePrivate(item.receiptPath, receiptBytes);
  writePrivate(item.signaturePath, sign(receiptBytes, item.signingKeyPath));
  return { root, item, receiptValue };
}

test('producer publishes a signed root-authority receipt and verifier binds all 25 ordered roles', () => {
  const root = privateRoot();
  const key = keyFixture(root);
  const item = paths(root, key);
  const policyBytes = contract.canonicalBytes(policyValue());
  const result = authority.produceAuthorityArtifacts({
    policyBytes,
    snapshotId: 'production-20260816T100000Z',
    capturedAt: CAPTURED_AT,
    policyPath: item.policyPath,
    receiptPath: item.receiptPath,
    signaturePath: item.signaturePath,
    signingKeyPath: item.signingKeyPath,
    allowedSignersPath: item.allowedSignersPath,
    sshKeygenPath: SSH_KEYGEN,
  }, dependencies(item));

  assert.equal(result.policySha256, digest(policyBytes));
  assert.deepEqual(result.receipt.credentialRoles, contract.CREDENTIAL_ROLE_KEYS);
  assert.equal(result.receipt.credentialRoles.length, 25);
  assert.equal(result.receipt.source.identity, SOURCE);
  assert.equal(result.receipt.snapshot.id, 'production-20260816T100000Z');
  assert.equal(result.receipt.snapshot.version, 1);
  assert.equal(result.receipt.snapshot.capturedAt, CAPTURED_AT);
  assert.equal(result.receipt.signing.identity, SIGNER);

  const verified = authority.verifyAuthorityReceipt(
    verifierArgs(item),
    { expectedPaths: item, trust: dependencies(item).trust },
  );
  assert.equal(verified.policySha256, result.policySha256);
});

test('production authority can be produced only from the exact live inventory collector result', () => {
  const root = privateRoot();
  const key = keyFixture(root);
  const item = paths(root, key);
  const expectedSourceSha = 'a'.repeat(40);
  let collectedSha = null;
  const result = authority.collectAndProduceProductionAuthority(expectedSourceSha, {
    ...dependencies(item),
    collectProductionSecretInventory({ expectedSourceSha: receivedSha }) {
      collectedSha = receivedSha;
      return {
        sourceIdentity: SOURCE,
        snapshotId: 'production-20260816T100000Z-live-inventory',
        capturedAt: CAPTURED_AT,
        policyBytes: contract.canonicalBytes(policyValue('-live')),
      };
    },
  });
  assert.equal(collectedSha, expectedSourceSha);
  assert.equal(result.receipt.source.identity, SOURCE);
  assert.equal(result.receipt.snapshot.id, 'production-20260816T100000Z-live-inventory');

  const wrong = privateRoot();
  const wrongKey = keyFixture(wrong);
  const wrongItem = paths(wrong, wrongKey);
  assert.throws(() => authority.collectAndProduceProductionAuthority(expectedSourceSha, {
    ...dependencies(wrongItem),
    collectProductionSecretInventory() {
      return {
        sourceIdentity: 'caller-authored-production-policy',
        snapshotId: 'production-20260816T100000Z-caller',
        capturedAt: CAPTURED_AT,
        policyBytes: contract.canonicalBytes(policyValue('-caller')),
      };
    },
  }), /wrong source authority/i);
});

test('caller-authored policy is rejected without a receipt signed over its exact canonical hash', () => {
  const fixture = installSignedFixture();
  fs.unlinkSync(fixture.item.policyPath);
  writePrivate(fixture.item.policyPath, contract.canonicalBytes(policyValue('-caller')));
  assert.throws(() => authority.verifyAuthorityReceipt(
    verifierArgs(fixture.item),
    { expectedPaths: fixture.item, trust: dependencies(fixture.item).trust },
  ), /policy binding is invalid/i);
});

test('signed stale and far-future snapshots fail closed', () => {
  const stale = installSignedFixture({ capturedAt: '2026-08-16T09:00:00Z' });
  assert.throws(() => authority.verifyAuthorityReceipt(
    verifierArgs(stale.item),
    { expectedPaths: stale.item, trust: dependencies(stale.item).trust },
  ), /snapshot is stale/i);

  const future = installSignedFixture({ capturedAt: '2026-08-16T10:06:00Z' });
  assert.throws(() => authority.verifyAuthorityReceipt(
    verifierArgs(future.item),
    { expectedPaths: future.item, trust: dependencies(future.item).trust },
  ), /too far in the future/i);
});

test('wrong source identity, signer identity, and snapshot version are rejected before trust is granted', () => {
  const wrongSource = installSignedFixture({ sourceIdentity: 'wrong-production-source-v1' });
  assert.throws(() => authority.verifyAuthorityReceipt(
    verifierArgs(wrongSource.item),
    { expectedPaths: wrongSource.item, trust: dependencies(wrongSource.item).trust },
  ), /source binding is invalid/i);

  const wrongSigner = installSignedFixture({ signerIdentity: 'wrong-authority-signer-v1' });
  assert.throws(() => authority.verifyAuthorityReceipt(
    verifierArgs(wrongSigner.item),
    { expectedPaths: wrongSigner.item, trust: dependencies(wrongSigner.item).trust },
  ), /signer binding is invalid/i);

  const wrongVersion = installSignedFixture({ snapshotVersion: 2 });
  assert.throws(() => authority.verifyAuthorityReceipt(
    verifierArgs(wrongVersion.item),
    { expectedPaths: wrongVersion.item, trust: dependencies(wrongVersion.item).trust },
  ), /snapshot binding is invalid/i);
});

test('wrong policy hash and wrong credential-role order are rejected even with a valid detached signature', () => {
  const wrongHash = installSignedFixture({
    mutateReceipt(value) { value.policy.sha256 = digest('caller-policy'); return value; },
  });
  assert.throws(() => authority.verifyAuthorityReceipt(
    verifierArgs(wrongHash.item),
    { expectedPaths: wrongHash.item, trust: dependencies(wrongHash.item).trust },
  ), /policy binding is invalid/i);

  const wrongOrder = installSignedFixture({
    mutateReceipt(value) {
      [value.credentialRoles[0], value.credentialRoles[1]] = [value.credentialRoles[1], value.credentialRoles[0]];
      return value;
    },
  });
  assert.throws(() => authority.verifyAuthorityReceipt(
    verifierArgs(wrongOrder.item),
    { expectedPaths: wrongOrder.item, trust: dependencies(wrongOrder.item).trust },
  ), /role order is invalid/i);
});

test('detached signature tampering is rejected against the exact allowed-signers file', () => {
  const fixture = installSignedFixture();
  const signature = fs.readFileSync(fixture.item.signaturePath);
  signature[signature.length - 2] ^= 1;
  fs.unlinkSync(fixture.item.signaturePath);
  writePrivate(fixture.item.signaturePath, signature);
  assert.throws(() => authority.verifyAuthorityReceipt(
    verifierArgs(fixture.item),
    { expectedPaths: fixture.item, trust: dependencies(fixture.item).trust },
  ), /detached signature is invalid/i);
});

test('symlink, hard-link, mode, and writable-ancestor substitutions are rejected before parsing', () => {
  const hardLinked = installSignedFixture();
  fs.linkSync(hardLinked.item.receiptPath, path.join(hardLinked.root, 'receipt-second-link'));
  assert.throws(() => authority.verifyAuthorityReceipt(
    verifierArgs(hardLinked.item),
    { expectedPaths: hardLinked.item, trust: dependencies(hardLinked.item).trust },
  ), /exactly one link/i);

  const wrongMode = installSignedFixture();
  fs.chmodSync(wrongMode.item.signaturePath, 0o644);
  assert.throws(() => authority.verifyAuthorityReceipt(
    verifierArgs(wrongMode.item),
    { expectedPaths: wrongMode.item, trust: dependencies(wrongMode.item).trust },
  ), /exact mode 0600/i);

  const symlinked = installSignedFixture();
  const realReceipt = path.join(symlinked.root, 'real-authority.json');
  fs.renameSync(symlinked.item.receiptPath, realReceipt);
  fs.symlinkSync(realReceipt, symlinked.item.receiptPath);
  assert.throws(() => authority.verifyAuthorityReceipt(
    verifierArgs(symlinked.item),
    { expectedPaths: symlinked.item, trust: dependencies(symlinked.item).trust },
  ), /canonical.*symlink|regular non-symlink/i);

  const writableAncestor = installSignedFixture();
  fs.chmodSync(writableAncestor.root, 0o777);
  assert.throws(() => authority.verifyAuthorityReceipt(
    verifierArgs(writableAncestor.item),
    { expectedPaths: writableAncestor.item, trust: dependencies(writableAncestor.item).trust },
  ), /ancestor must not permit an untrusted rename or replacement/i);
  fs.chmodSync(writableAncestor.root, 0o700);
});

test('raw secret-shaped fields and non-canonical role maps never enter the authority receipt', () => {
  const rawSecret = 'do-not-leak-this-production-secret';
  const policy = policyValue();
  policy.secretMaterialBase64 = rawSecret;
  assert.throws(
    () => authority.parseCanonicalPolicyBytes(contract.canonicalBytes(policy)),
    (error) => {
      assert.match(error.message, /forbidden raw-secret field/i);
      assert.doesNotMatch(error.message, new RegExp(rawSecret));
      return true;
    },
  );

  const wrongOrder = policyValue();
  const entries = Object.entries(wrongOrder.roles);
  [entries[0], entries[1]] = [entries[1], entries[0]];
  wrongOrder.roles = Object.fromEntries(entries);
  assert.throws(
    () => authority.parseCanonicalPolicyBytes(contract.canonicalBytes(wrongOrder)),
    /exact canonical credential role map in order/i,
  );
});

test('stdin reader is bounded and CLI surface has fixed argument cardinality', () => {
  let delivered = false;
  const bytes = contract.canonicalBytes(policyValue());
  const read = (_fd, buffer, offset, length) => {
    if (delivered) return 0;
    delivered = true;
    const count = Math.min(length, bytes.length);
    bytes.copy(buffer, offset, 0, count);
    return count;
  };
  assert.deepEqual(authority.readStdinBounded(read), bytes);
  assert.throws(() => authority.runCli(['produce', 'production-20260816T100000Z', CAPTURED_AT]), /command is invalid/i);
  assert.throws(() => authority.runCli(['collect-production', 'not-a-sha']), /lowercase 40-hex production SHA/i);
  assert.throws(() => authority.runCli(['verify', 'unexpected']), /verify accepts no arguments/i);
});
