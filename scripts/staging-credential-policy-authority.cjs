#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const contract = require('./lib/staging-gate-contract.cjs');

const AUTHORITY_SCOPE = 'neryth-production-credential-policy-authority';
const SIGNATURE_NAMESPACE = 'neryth-staging-credential-policy';
const PRODUCTION_SIGNER_IDENTITY = 'neryth-staging-credential-policy-authority';
const PRODUCTION_SOURCE_IDENTITY = 'neryth-production-credential-digest-inventory-v1';
const PRODUCTION_RECEIPT_PATH = '/private/etc/neryth/staging-gate/production-credential-policy.authority.json';
const PRODUCTION_SIGNATURE_PATH = '/private/etc/neryth/staging-gate/production-credential-policy.authority.sig';
const PRODUCTION_SIGNING_KEY_PATH = '/private/etc/neryth/staging-gate/credential-policy-authority-signing-key';
const SSH_KEYGEN_PATH = '/opt/neryth/bin/ssh-keygen';
const SNAPSHOT_VERSION = 1;
const DEFAULT_VALID_FOR_SECONDS = 900;
const MAX_VALID_FOR_SECONDS = 3600;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const MAX_POLICY_BYTES = 64 * 1024;
const MAX_RECEIPT_BYTES = 32 * 1024;
const MAX_SIGNATURE_BYTES = 64 * 1024;
const MAX_ALLOWED_SIGNERS_BYTES = 64 * 1024;
const SHA40 = /^[0-9a-f]{40}$/;
const SNAPSHOT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const SAFE_IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._:@/+~-]{7,255}$/;

function invariant(condition, message) {
  if (!condition) throw new contract.GuardError(message);
}

function exactTimestamp(value, label) {
  invariant(typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value), `${label} must use UTC whole-second form`);
  const milliseconds = Date.parse(value);
  invariant(Number.isFinite(milliseconds)
    && new Date(milliseconds).toISOString().replace('.000Z', 'Z') === value,
  `${label} is not a real canonical timestamp`);
  return milliseconds;
}

function rejectRawSecretFields(value, label = 'credential policy') {
  const forbidden = new Set([
    'raw', 'secret', 'password', 'token', 'privateKey', 'value', 'material',
    'secretMaterial', 'secretMaterialBase64', 'credentialMaterial',
  ]);
  const visit = (item, depth) => {
    invariant(depth <= 8, `${label} nesting is outside the safe bound`);
    if (Array.isArray(item)) {
      invariant(item.length <= 128, `${label} array is outside the safe bound`);
      for (const child of item) visit(child, depth + 1);
      return;
    }
    if (!contract.isPlainObject(item)) return;
    const keys = Object.keys(item);
    invariant(keys.length <= 128, `${label} object is outside the safe bound`);
    invariant(keys.every((key) => !forbidden.has(key)), `${label} contains a forbidden raw-secret field`);
    for (const child of Object.values(item)) visit(child, depth + 1);
  };
  visit(value, 0);
}

function parseCanonicalPolicyBytes(bytes) {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= MAX_POLICY_BYTES,
    'hashed credential policy bytes are outside the safe bound');
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); }
  catch { throw new contract.GuardError('hashed credential policy JSON is invalid'); }
  invariant(bytes.equals(contract.canonicalBytes(value)),
    'hashed credential policy must be canonical JSON with one trailing newline');
  rejectRawSecretFields(value);
  const policy = contract.validateCredentialPolicy(value);
  invariant(Object.keys(policy.roles).join('\0') === contract.CREDENTIAL_ROLE_KEYS.join('\0'),
    'hashed credential policy role order is invalid');
  return Object.freeze({ value, bytes: Buffer.from(bytes), sha256: contract.sha256(bytes) });
}

function buildAuthorityReceipt({
  policyBytes,
  allowedSignersBytes,
  sourceIdentity = PRODUCTION_SOURCE_IDENTITY,
  snapshotId,
  snapshotVersion = SNAPSHOT_VERSION,
  capturedAt,
  validForSeconds = DEFAULT_VALID_FOR_SECONDS,
  signerIdentity = PRODUCTION_SIGNER_IDENTITY,
}) {
  const policy = parseCanonicalPolicyBytes(policyBytes);
  invariant(Buffer.isBuffer(allowedSignersBytes)
    && allowedSignersBytes.length > 0 && allowedSignersBytes.length <= MAX_ALLOWED_SIGNERS_BYTES,
  'allowed-signers bytes are outside the safe bound');
  invariant(typeof sourceIdentity === 'string' && SAFE_IDENTITY.test(sourceIdentity),
    'authority source identity is invalid');
  invariant(typeof signerIdentity === 'string' && SAFE_IDENTITY.test(signerIdentity),
    'authority signer identity is invalid');
  invariant(typeof snapshotId === 'string' && SNAPSHOT_ID.test(snapshotId),
    'authority snapshot ID is invalid');
  invariant(Number.isSafeInteger(snapshotVersion) && snapshotVersion >= 1 && snapshotVersion <= 0x7fffffff,
    'authority snapshot version is invalid');
  exactTimestamp(capturedAt, 'authority capturedAt');
  invariant(Number.isSafeInteger(validForSeconds)
    && validForSeconds >= 60 && validForSeconds <= MAX_VALID_FOR_SECONDS,
  'authority validity window is invalid');

  const value = {
    schemaVersion: 1,
    scope: AUTHORITY_SCOPE,
    policy: {
      schemaVersion: 4,
      scope: contract.CREDENTIAL_POLICY_SCOPE,
      sha256: policy.sha256,
    },
    credentialRoles: [...contract.CREDENTIAL_ROLE_KEYS],
    source: {
      identity: sourceIdentity,
      identitySha256: contract.sha256(Buffer.from(sourceIdentity, 'utf8')),
    },
    snapshot: {
      id: snapshotId,
      version: snapshotVersion,
      capturedAt,
      validForSeconds,
    },
    signing: {
      namespace: SIGNATURE_NAMESPACE,
      identity: signerIdentity,
      allowedSignersSha256: contract.sha256(allowedSignersBytes),
    },
  };
  return Object.freeze({ value, bytes: contract.canonicalBytes(value), policy });
}

function validateAuthorityReceipt(value, context) {
  invariant(contract.hasExactKeys(value, [
    'schemaVersion', 'scope', 'policy', 'credentialRoles', 'source', 'snapshot', 'signing',
  ]) && value.schemaVersion === 1 && value.scope === AUTHORITY_SCOPE,
  'credential policy authority receipt must use the exact v1 schema');
  invariant(contract.hasExactKeys(value.policy, ['schemaVersion', 'scope', 'sha256'])
    && value.policy.schemaVersion === 4
    && value.policy.scope === contract.CREDENTIAL_POLICY_SCOPE
    && value.policy.sha256 === context.policySha256,
  'credential policy authority receipt policy binding is invalid');
  invariant(Array.isArray(value.credentialRoles)
    && value.credentialRoles.join('\0') === contract.CREDENTIAL_ROLE_KEYS.join('\0'),
  'credential policy authority receipt role order is invalid');
  invariant(contract.hasExactKeys(value.source, ['identity', 'identitySha256'])
    && value.source.identity === context.expectedSourceIdentity
    && value.source.identitySha256 === contract.sha256(Buffer.from(value.source.identity, 'utf8')),
  'credential policy authority receipt source binding is invalid');
  invariant(contract.hasExactKeys(value.snapshot, ['id', 'version', 'capturedAt', 'validForSeconds'])
    && typeof value.snapshot.id === 'string' && SNAPSHOT_ID.test(value.snapshot.id)
    && value.snapshot.version === context.expectedSnapshotVersion
    && Number.isSafeInteger(value.snapshot.validForSeconds)
    && value.snapshot.validForSeconds >= 60
    && value.snapshot.validForSeconds <= MAX_VALID_FOR_SECONDS,
  'credential policy authority receipt snapshot binding is invalid');
  invariant(contract.hasExactKeys(value.signing, ['namespace', 'identity', 'allowedSignersSha256'])
    && value.signing.namespace === SIGNATURE_NAMESPACE
    && value.signing.identity === context.expectedSignerIdentity
    && value.signing.allowedSignersSha256 === context.allowedSignersSha256,
  'credential policy authority receipt signer binding is invalid');

  const capturedAt = exactTimestamp(value.snapshot.capturedAt, 'authority receipt capturedAt');
  invariant(capturedAt <= context.nowMs + MAX_FUTURE_SKEW_MS,
    'credential policy authority snapshot is too far in the future');
  const effectiveLifetimeSeconds = Math.min(value.snapshot.validForSeconds, context.maxAgeSeconds);
  invariant(context.nowMs - capturedAt <= effectiveLifetimeSeconds * 1000,
    'credential policy authority snapshot is stale');
  return Object.freeze({ ...value });
}

function trustedOptions(overrides = {}) {
  const selected = (name, fallback) => Object.prototype.hasOwnProperty.call(overrides, name)
    ? overrides[name] : fallback;
  return Object.freeze({
    ownerUid: selected('ownerUid', 0),
    ancestorOwnerUid: selected('ancestorOwnerUid', 0),
    policyMode: selected('policyMode', 0o644),
    receiptMode: selected('receiptMode', 0o644),
    signatureMode: selected('signatureMode', 0o644),
    allowedSignersMode: selected('allowedSignersMode', 0o644),
    signingKeyMode: selected('signingKeyMode', 0o600),
  });
}

function readTrusted(file, label, maxBytes, mode, trust) {
  return contract.readBoundFile(file, {
    label, maxBytes, mode, ownerUid: trust.ownerUid, ancestorOwnerUid: trust.ancestorOwnerUid,
  });
}

function attestSshKeygen(file, trust) {
  invariant(file === SSH_KEYGEN_PATH || trust.sshKeygenPathOverride === file,
    'SSH signature verifier path is not the reviewed executable');
  return contract.readBoundFile(file, {
    label: 'SSH signature verifier', maxBytes: 16 * 1024 * 1024, mode: null,
    executable: true, ownerUid: 0, ancestorOwnerUid: 0,
  });
}

function verifyDetachedSignature({ receipt, signature, allowedSigners, signerIdentity, sshKeygenPath, trust }) {
  const sshKeygen = attestSshKeygen(sshKeygenPath, trust);
  for (const binding of [receipt, signature, allowedSigners, sshKeygen]) contract.reattestBoundFile(binding);
  const result = spawnSync(sshKeygen.path, [
    '-Y', 'verify', '-f', allowedSigners.path, '-I', signerIdentity,
    '-n', SIGNATURE_NAMESPACE, '-s', signature.path,
  ], {
    input: receipt.bytes,
    encoding: null,
    env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' },
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 15_000,
    maxBuffer: 1024 * 1024,
  });
  invariant(!result.error && result.status === 0,
    'credential policy authority detached signature is invalid');
  for (const binding of [receipt, signature, allowedSigners, sshKeygen]) contract.reattestBoundFile(binding);
}

function verifyAuthorityReceipt({
  policyPath = contract.PRODUCTION_CREDENTIAL_POLICY_PATH,
  receiptPath = PRODUCTION_RECEIPT_PATH,
  signaturePath = PRODUCTION_SIGNATURE_PATH,
  allowedSignersPath = contract.PRODUCTION_ALLOWED_SIGNERS_PATH,
  expectedSourceIdentity = PRODUCTION_SOURCE_IDENTITY,
  expectedSignerIdentity = PRODUCTION_SIGNER_IDENTITY,
  expectedSnapshotVersion = SNAPSHOT_VERSION,
  maxAgeSeconds = DEFAULT_VALID_FOR_SECONDS,
  nowMs = Date.now(),
  sshKeygenPath = SSH_KEYGEN_PATH,
}, dependencies = {}) {
  const expectedPaths = dependencies.expectedPaths || {
    policyPath: contract.PRODUCTION_CREDENTIAL_POLICY_PATH,
    receiptPath: PRODUCTION_RECEIPT_PATH,
    signaturePath: PRODUCTION_SIGNATURE_PATH,
    allowedSignersPath: contract.PRODUCTION_ALLOWED_SIGNERS_PATH,
  };
  invariant(policyPath === expectedPaths.policyPath && receiptPath === expectedPaths.receiptPath
    && signaturePath === expectedPaths.signaturePath && allowedSignersPath === expectedPaths.allowedSignersPath,
  'credential policy authority must use the exact trusted paths');
  invariant(typeof expectedSourceIdentity === 'string' && SAFE_IDENTITY.test(expectedSourceIdentity),
    'expected authority source identity is invalid');
  invariant(typeof expectedSignerIdentity === 'string' && SAFE_IDENTITY.test(expectedSignerIdentity),
    'expected authority signer identity is invalid');
  invariant(Number.isSafeInteger(expectedSnapshotVersion) && expectedSnapshotVersion >= 1,
    'expected authority snapshot version is invalid');
  invariant(Number.isSafeInteger(maxAgeSeconds) && maxAgeSeconds >= 60
    && maxAgeSeconds <= MAX_VALID_FOR_SECONDS, 'authority maximum age is invalid');
  invariant(Number.isFinite(nowMs), 'authority verification clock is invalid');

  const trust = Object.assign({}, trustedOptions(dependencies.trust), {
    sshKeygenPathOverride: dependencies.trust?.sshKeygenPathOverride,
  });
  const policy = readTrusted(policyPath, 'root-authoritative credential policy', MAX_POLICY_BYTES, trust.policyMode, trust);
  const parsedPolicy = parseCanonicalPolicyBytes(policy.bytes);
  const receipt = readTrusted(receiptPath, 'credential policy authority receipt', MAX_RECEIPT_BYTES, trust.receiptMode, trust);
  const signature = readTrusted(signaturePath, 'credential policy authority signature', MAX_SIGNATURE_BYTES, trust.signatureMode, trust);
  const allowedSigners = readTrusted(allowedSignersPath, 'credential policy authority allowed-signers', MAX_ALLOWED_SIGNERS_BYTES, trust.allowedSignersMode, trust);
  let receiptValue;
  try { receiptValue = JSON.parse(receipt.bytes.toString('utf8')); }
  catch { throw new contract.GuardError('credential policy authority receipt JSON is invalid'); }
  invariant(receipt.bytes.equals(contract.canonicalBytes(receiptValue)),
    'credential policy authority receipt must be canonical JSON with one trailing newline');
  const authority = validateAuthorityReceipt(receiptValue, {
    policySha256: parsedPolicy.sha256,
    expectedSourceIdentity,
    expectedSignerIdentity,
    expectedSnapshotVersion,
    allowedSignersSha256: allowedSigners.sha256,
    maxAgeSeconds,
    nowMs,
  });
  verifyDetachedSignature({
    receipt, signature, allowedSigners, signerIdentity: expectedSignerIdentity, sshKeygenPath, trust,
  });
  for (const binding of [policy, receipt, signature, allowedSigners]) contract.reattestBoundFile(binding);
  return Object.freeze({
    policy: parsedPolicy.value,
    policySha256: parsedPolicy.sha256,
    receipt: authority,
    bindings: Object.freeze({ policy, receipt, signature, allowedSigners }),
  });
}

function signReceipt(receiptBytes, signingKey, sshKeygenPath, trust) {
  const sshKeygen = attestSshKeygen(sshKeygenPath, trust);
  for (const binding of [signingKey, sshKeygen]) contract.reattestBoundFile(binding);
  const result = spawnSync(sshKeygen.path, [
    '-Y', 'sign', '-f', signingKey.path, '-n', SIGNATURE_NAMESPACE,
  ], {
    input: receiptBytes,
    encoding: null,
    env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' },
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 15_000,
    maxBuffer: 1024 * 1024,
  });
  invariant(!result.error && result.status === 0 && Buffer.isBuffer(result.stdout)
    && result.stdout.length > 0 && result.stdout.length <= MAX_SIGNATURE_BYTES
    && result.stdout.includes(Buffer.from('BEGIN SSH SIGNATURE')),
  'credential policy authority receipt could not be signed');
  for (const binding of [signingKey, sshKeygen]) contract.reattestBoundFile(binding);
  return Buffer.from(result.stdout);
}

function produceAuthorityArtifacts({
  policyBytes,
  snapshotId,
  capturedAt,
  policyPath = contract.PRODUCTION_CREDENTIAL_POLICY_PATH,
  receiptPath = PRODUCTION_RECEIPT_PATH,
  signaturePath = PRODUCTION_SIGNATURE_PATH,
  signingKeyPath = PRODUCTION_SIGNING_KEY_PATH,
  allowedSignersPath = contract.PRODUCTION_ALLOWED_SIGNERS_PATH,
  sourceIdentity = PRODUCTION_SOURCE_IDENTITY,
  signerIdentity = PRODUCTION_SIGNER_IDENTITY,
  snapshotVersion = SNAPSHOT_VERSION,
  validForSeconds = DEFAULT_VALID_FOR_SECONDS,
  sshKeygenPath = SSH_KEYGEN_PATH,
}, dependencies = {}) {
  const trust = Object.assign({}, trustedOptions(dependencies.trust), {
    sshKeygenPathOverride: dependencies.trust?.sshKeygenPathOverride,
  });
  const expectedPaths = dependencies.expectedPaths || {
    policyPath: contract.PRODUCTION_CREDENTIAL_POLICY_PATH,
    receiptPath: PRODUCTION_RECEIPT_PATH,
    signaturePath: PRODUCTION_SIGNATURE_PATH,
    signingKeyPath: PRODUCTION_SIGNING_KEY_PATH,
    allowedSignersPath: contract.PRODUCTION_ALLOWED_SIGNERS_PATH,
  };
  invariant(policyPath === expectedPaths.policyPath && receiptPath === expectedPaths.receiptPath
    && signaturePath === expectedPaths.signaturePath && signingKeyPath === expectedPaths.signingKeyPath
    && allowedSignersPath === expectedPaths.allowedSignersPath,
  'credential policy authority producer must use the exact trusted paths');
  const parsedPolicy = parseCanonicalPolicyBytes(policyBytes);
  const allowedSigners = readTrusted(allowedSignersPath, 'credential policy authority allowed-signers', MAX_ALLOWED_SIGNERS_BYTES, trust.allowedSignersMode, trust);
  const signingKey = readTrusted(signingKeyPath, 'credential policy authority signing key', 64 * 1024, trust.signingKeyMode, trust);
  const authority = buildAuthorityReceipt({
    policyBytes: parsedPolicy.bytes,
    allowedSignersBytes: allowedSigners.bytes,
    sourceIdentity,
    snapshotId,
    snapshotVersion,
    capturedAt,
    validForSeconds,
    signerIdentity,
  });
  const signatureBytes = signReceipt(authority.bytes, signingKey, sshKeygenPath, trust);
  const created = [];
  const publishAuthorityFile = (file, bytes, label, mode) => {
    contract.writeExclusivePrivateFile(file, bytes, label);
    fs.chmodSync(file, mode);
    contract.fsyncPrivateDirectory(path.dirname(file), `${label} parent`);
    return readTrusted(file, label, Math.max(bytes.length, 1), mode, trust);
  };
  try {
    created.push(publishAuthorityFile(policyPath, parsedPolicy.bytes,
      'root-authoritative credential policy', trust.policyMode));
    created.push(publishAuthorityFile(receiptPath, authority.bytes,
      'credential policy authority receipt', trust.receiptMode));
    created.push(publishAuthorityFile(signaturePath, signatureBytes,
      'credential policy authority signature', trust.signatureMode));
    const verified = verifyAuthorityReceipt({
      policyPath, receiptPath, signaturePath, allowedSignersPath,
      expectedSourceIdentity: sourceIdentity,
      expectedSignerIdentity: signerIdentity,
      expectedSnapshotVersion: snapshotVersion,
      maxAgeSeconds: validForSeconds,
      nowMs: Date.parse(capturedAt),
      sshKeygenPath,
    }, { expectedPaths: { policyPath, receiptPath, signaturePath, allowedSignersPath }, trust });
    return Object.freeze({ ...verified, receiptPath, signaturePath, policyPath });
  } catch (error) {
    let rollbackError = null;
    for (const binding of [...created].reverse()) {
      try {
        const current = fs.lstatSync(binding.path, { bigint: true });
        invariant(contract.sameMetadata(current, binding.metadata), 'authority output changed before rollback');
        fs.unlinkSync(binding.path);
        contract.fsyncPrivateDirectory(path.dirname(binding.path), 'authority rollback parent');
      } catch (cleanupError) { rollbackError ||= cleanupError; }
    }
    if (rollbackError) throw new contract.GuardError('credential policy authority production and exact rollback failed closed');
    throw error;
  }
}

function readStdinBounded(read = fs.readSync) {
  const bytes = Buffer.alloc(MAX_POLICY_BYTES + 1);
  let offset = 0;
  while (offset < bytes.length) {
    const count = read(0, bytes, offset, bytes.length - offset, null);
    if (count === 0) break;
    invariant(Number.isSafeInteger(count) && count > 0 && count <= bytes.length - offset,
      'hashed credential inventory reader returned an invalid byte count');
    offset += count;
  }
  invariant(offset > 0 && offset <= MAX_POLICY_BYTES,
    'hashed credential inventory stdin is empty or exceeds the safe bound');
  return Buffer.from(bytes.subarray(0, offset));
}

function collectAndProduceProductionAuthority(expectedSourceSha, dependencies = {}) {
  invariant(typeof expectedSourceSha === 'string' && SHA40.test(expectedSourceSha),
    'production source SHA must be exact lowercase 40-hex');
  const collect = dependencies.collectProductionSecretInventory
    || require('./staging-production-secret-inventory.cjs').collectProductionSecretInventory;
  invariant(typeof collect === 'function', 'production credential inventory collector is unavailable');
  const inventory = collect(
    { expectedSourceSha },
    dependencies.inventoryDependencies || {},
  );
  invariant(inventory?.sourceIdentity === PRODUCTION_SOURCE_IDENTITY
    && typeof inventory.snapshotId === 'string'
    && typeof inventory.capturedAt === 'string'
    && Buffer.isBuffer(inventory.policyBytes),
  'production credential inventory result is incomplete or uses the wrong source authority');
  const pathOverrides = dependencies.expectedPaths ? {
    policyPath: dependencies.expectedPaths.policyPath,
    receiptPath: dependencies.expectedPaths.receiptPath,
    signaturePath: dependencies.expectedPaths.signaturePath,
    signingKeyPath: dependencies.expectedPaths.signingKeyPath,
    allowedSignersPath: dependencies.expectedPaths.allowedSignersPath,
  } : {};
  return produceAuthorityArtifacts({
    policyBytes: inventory.policyBytes,
    snapshotId: inventory.snapshotId,
    capturedAt: inventory.capturedAt,
    sourceIdentity: inventory.sourceIdentity,
    sshKeygenPath: dependencies.sshKeygenPath || SSH_KEYGEN_PATH,
    ...pathOverrides,
  }, dependencies);
}

function runCli(argv = process.argv.slice(2), dependencies = {}) {
  invariant(argv.length >= 1, 'credential policy authority command is required');
  if (argv[0] === 'collect-production') {
    invariant(argv.length === 2 && SHA40.test(argv[1]),
      'collect-production requires exactly one lowercase 40-hex production SHA');
    collectAndProduceProductionAuthority(argv[1], dependencies);
    process.stdout.write('CREDENTIAL_POLICY_AUTHORITY_CREATED\n');
    return;
  }
  if (argv[0] === 'verify') {
    invariant(argv.length === 1, 'verify accepts no arguments');
    verifyAuthorityReceipt({}, dependencies);
    process.stdout.write('CREDENTIAL_POLICY_AUTHORITY_VALID\n');
    return;
  }
  throw new contract.GuardError('credential policy authority command is invalid');
}

if (require.main === module) {
  try { runCli(); }
  catch (error) {
    process.stderr.write(`CREDENTIAL_POLICY_AUTHORITY_INVALID: ${error instanceof Error ? error.message : 'unknown failure'}\n`);
    process.exit(error?.exitCode || 1);
  }
}

module.exports = {
  AUTHORITY_SCOPE,
  DEFAULT_VALID_FOR_SECONDS,
  MAX_VALID_FOR_SECONDS,
  PRODUCTION_RECEIPT_PATH,
  PRODUCTION_SIGNATURE_PATH,
  PRODUCTION_SIGNER_IDENTITY,
  PRODUCTION_SIGNING_KEY_PATH,
  PRODUCTION_SOURCE_IDENTITY,
  SIGNATURE_NAMESPACE,
  SNAPSHOT_VERSION,
  buildAuthorityReceipt,
  collectAndProduceProductionAuthority,
  parseCanonicalPolicyBytes,
  produceAuthorityArtifacts,
  readStdinBounded,
  runCli,
  validateAuthorityReceipt,
  verifyAuthorityReceipt,
};
