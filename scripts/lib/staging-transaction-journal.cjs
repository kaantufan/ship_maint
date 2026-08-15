'use strict';

const fs = require('node:fs');
const path = require('node:path');

const {
  GuardError,
  canonicalBytes,
  hasExactKeys,
  invariant,
  fsyncPrivateDirectory,
  parseCanonicalJson,
  readBoundFile,
  sameMetadata,
  writeExclusivePrivateFile,
} = require('./staging-gate-contract.cjs');

function validateResourceEntries(resources) {
  invariant(hasExactKeys(resources, ['localObjects', 'remoteObjects', 'productFixtures', 'processGroups']), 'transaction journal resources must use the exact schema');
  for (const key of ['localObjects', 'remoteObjects', 'productFixtures']) {
    const entries = resources[key];
    invariant(Array.isArray(entries) && entries.length <= 4096, `transaction journal ${key} must be bounded`);
    for (const entry of entries) {
      invariant(hasExactKeys(entry, ['kind', 'identity', 'ownershipSha256'])
        && typeof entry.kind === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(entry.kind)
        && typeof entry.identity === 'string' && /^[\x20-\x7e]{1,512}$/.test(entry.identity)
        && typeof entry.ownershipSha256 === 'string' && /^[0-9a-f]{64}$/.test(entry.ownershipSha256),
      `transaction journal ${key} entry is invalid`);
    }
    invariant(new Set(entries.map((entry) => `${entry.kind}\0${entry.identity}`)).size === entries.length, `transaction journal ${key} entries must be unique`);
  }
  invariant(Array.isArray(resources.processGroups) && resources.processGroups.length <= 4096, 'transaction journal processGroups must be bounded');
  for (const entry of resources.processGroups) {
    invariant(hasExactKeys(entry, [
      'pgid', 'leaderUid', 'leaseNonce', 'bootstrapExecutableSha256',
      'leaderIdentitySha256', 'adapterExecutableSha256',
    ])
      && Number.isSafeInteger(entry.pgid) && entry.pgid > 1
      && Number.isSafeInteger(entry.leaderUid) && entry.leaderUid >= 0
      && typeof entry.leaseNonce === 'string' && /^[0-9a-f]{64}$/.test(entry.leaseNonce)
      && typeof entry.bootstrapExecutableSha256 === 'string' && /^[0-9a-f]{64}$/.test(entry.bootstrapExecutableSha256)
      && typeof entry.leaderIdentitySha256 === 'string' && /^[0-9a-f]{64}$/.test(entry.leaderIdentitySha256)
      && typeof entry.adapterExecutableSha256 === 'string' && /^[0-9a-f]{64}$/.test(entry.adapterExecutableSha256),
    'transaction journal process-group entry is invalid');
  }
  invariant(new Set(resources.processGroups.map((entry) => entry.pgid)).size === resources.processGroups.length, 'transaction journal process groups must be unique');
}

function readTransactionJournal(file, context, { finalized = false } = {}) {
  const binding = readBoundFile(file, { label: finalized ? 'final staging transaction journal' : 'pending staging transaction journal', maxBytes: 256 * 1024, mode: 0o600 });
  const value = parseCanonicalJson(binding, 'staging transaction journal');
  invariant(hasExactKeys(value, [
    'schemaVersion', 'scope', 'runId', 'sourceSha', 'rehearsalManifestSha256',
    'targetSha256', 'phase', 'status', 'resources',
  ]), 'transaction journal must use the exact v1 schema');
  invariant(value.schemaVersion === 1
    && value.scope === 'neryth-production-like-staging-transaction-journal'
    && value.runId === context.runId
    && value.sourceSha === context.sourceSha
    && value.rehearsalManifestSha256 === context.rehearsalManifestSha256
    && value.targetSha256 === context.targetSha256, 'transaction journal run/source/manifest/target binding is invalid');
  if (finalized) invariant(value.phase === 'finalized' && value.status === 'cleanup-verified', 'final transaction journal state is invalid');
  else invariant(['provisioning', 'provisioned', 'executing', 'finalizing'].includes(value.phase) && value.status === 'pending-recovery', 'pending transaction journal phase/status is invalid');
  validateResourceEntries(value.resources);
  if (finalized) invariant(Object.values(value.resources).every((entries) => entries.length === 0), 'final transaction journal resources must be empty');
  return Object.freeze({ ...binding, value });
}

function removeBoundPrivateFile(binding, label = 'owned private file') {
  if (!binding) throw new GuardError(`${label} binding is required`);
  const current = fs.lstatSync(binding.path, { bigint: true });
  if (!sameMetadata(current, binding.metadata)) throw new GuardError(`${label} identity changed before removal`);
  fs.unlinkSync(binding.path);
  fsyncPrivateDirectory(path.dirname(binding.path), `${label} parent`);
}

function replaceBoundPrivateJson(binding, value, label = 'owned private JSON') {
  const bytes = canonicalBytes(value);
  const directory = path.dirname(binding.path);
  const temporaryPath = path.join(directory, `.${path.basename(binding.path)}.${process.pid}.${Date.now()}.tmp`);
  let temporaryBinding;
  try {
    temporaryBinding = writeExclusivePrivateFile(temporaryPath, bytes, `${label} replacement`);
    const current = fs.lstatSync(binding.path, { bigint: true });
    if (!sameMetadata(current, binding.metadata)) throw new GuardError(`${label} identity changed before replacement`);
    fs.renameSync(temporaryPath, binding.path);
    fsyncPrivateDirectory(directory, `${label} parent`);
    return readBoundFile(binding.path, { label, maxBytes: 256 * 1024, mode: 0o600 });
  } catch (error) {
    if (temporaryBinding) {
      try { removeBoundPrivateFile(temporaryBinding, `${label} temporary`); } catch { /* retain an unrelated replacement */ }
    }
    throw error;
  }
}

function createPendingJournal(contract, phase = 'provisioning') {
  const value = {
    schemaVersion: 1,
    scope: 'neryth-production-like-staging-transaction-journal',
    runId: contract.manifest.value.run.id,
    sourceSha: contract.manifest.value.source.sha,
    rehearsalManifestSha256: contract.manifest.sha256,
    targetSha256: contract.targetSha256,
    phase,
    status: 'pending-recovery',
    resources: {
      localObjects: [],
      remoteObjects: [],
      productFixtures: [],
      processGroups: [],
    },
  };
  const binding = writeExclusivePrivateFile(contract.lifecycle.journalPath, canonicalBytes(value), 'staging transaction journal');
  return Object.freeze({ ...binding, value });
}

function appendProcessGroup(binding, entry) {
  validateResourceEntries({ localObjects: [], remoteObjects: [], productFixtures: [], processGroups: [entry] });
  if (binding.value.resources.processGroups.some((candidate) => candidate.pgid === entry.pgid)) {
    throw new GuardError('transaction journal process-group identity is already registered');
  }
  const value = {
    ...binding.value,
    phase: 'executing',
    status: 'pending-recovery',
    resources: {
      ...binding.value.resources,
      processGroups: [...binding.value.resources.processGroups, entry],
    },
  };
  validateResourceEntries(value.resources);
  const next = replaceBoundPrivateJson(binding, value, 'staging transaction journal');
  return Object.freeze({ ...next, value });
}

function removeProcessGroup(binding, pgid) {
  const matches = binding.value.resources.processGroups.filter((entry) => entry.pgid === pgid);
  if (matches.length !== 1) throw new GuardError('transaction journal process-group identity is not registered exactly once');
  const value = {
    ...binding.value,
    resources: {
      ...binding.value.resources,
      processGroups: binding.value.resources.processGroups.filter((entry) => entry.pgid !== pgid),
    },
  };
  validateResourceEntries(value.resources);
  const next = replaceBoundPrivateJson(binding, value, 'staging transaction journal');
  return Object.freeze({ ...next, value });
}

function appendResource(binding, collection, entry, phase = binding.value.phase) {
  invariant(['localObjects', 'remoteObjects', 'productFixtures'].includes(collection),
    'transaction journal resource collection is invalid');
  validateResourceEntries({ localObjects: [], remoteObjects: [], productFixtures: [], processGroups: [], [collection]: [entry] });
  invariant(!binding.value.resources[collection]
    .some((candidate) => candidate.kind === entry.kind && candidate.identity === entry.identity),
  'transaction journal resource identity is already registered');
  const value = {
    ...binding.value,
    phase,
    status: 'pending-recovery',
    resources: {
      ...binding.value.resources,
      [collection]: [...binding.value.resources[collection], entry],
    },
  };
  validateResourceEntries(value.resources);
  const next = replaceBoundPrivateJson(binding, value, 'staging transaction journal');
  return Object.freeze({ ...next, value });
}

function removeResource(binding, collection, entry) {
  invariant(['localObjects', 'remoteObjects', 'productFixtures'].includes(collection),
    'transaction journal resource collection is invalid');
  const matches = binding.value.resources[collection].filter((candidate) => (
    candidate.kind === entry.kind
    && candidate.identity === entry.identity
    && candidate.ownershipSha256 === entry.ownershipSha256
  ));
  invariant(matches.length === 1, 'transaction journal resource identity is not registered exactly once');
  const value = {
    ...binding.value,
    resources: {
      ...binding.value.resources,
      [collection]: binding.value.resources[collection].filter((candidate) => candidate !== matches[0]),
    },
  };
  validateResourceEntries(value.resources);
  const next = replaceBoundPrivateJson(binding, value, 'staging transaction journal');
  return Object.freeze({ ...next, value });
}

function transitionJournal(binding, phase, status = binding.value.status) {
  invariant(['provisioning', 'provisioned', 'executing', 'finalizing', 'finalized'].includes(phase),
    'transaction journal phase transition is invalid');
  invariant(['pending-recovery', 'cleanup-verified'].includes(status),
    'transaction journal status transition is invalid');
  if (status === 'cleanup-verified') {
    invariant(phase === 'finalized' && Object.values(binding.value.resources).every((entries) => entries.length === 0),
      'transaction journal cannot finalize while owned resources remain');
  }
  const value = { ...binding.value, phase, status };
  const next = replaceBoundPrivateJson(binding, value, 'staging transaction journal');
  return Object.freeze({ ...next, value });
}

module.exports = {
  appendResource,
  appendProcessGroup,
  createPendingJournal,
  readTransactionJournal,
  removeProcessGroup,
  removeResource,
  removeBoundPrivateFile,
  replaceBoundPrivateJson,
  transitionJournal,
};
