#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildCleanupSql, buildCreateSql, buildFixture, buildPostAuthorizedDeleteSql,
  buildTokenScript, buildVerifySql, canonicalBytes, sha256 } =
  require('./server-switch-candidate-fixture-contract.cjs');

const HEX40 = /^[a-f0-9]{40}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const NONCE = /^[a-f0-9]{32}$/;
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const WHOLE_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const REMOTE_FIXTURE_WRAPPER = '/usr/local/libexec/neryth-gate/run-server-switch-candidate-fixture';
const REMOTE_FIXTURE_STATE_ROOT = '/var/lib/neryth/server-switch-candidate-fixture';
const FIXTURE_COMMISSION_ARTIFACTS = [
  ['fixtureWrapper', REMOTE_FIXTURE_WRAPPER, 0o500],
  ['fixtureWrapperInternal', `${REMOTE_FIXTURE_WRAPPER}.cjs`, 0o500],
  ['fixtureContract', '/usr/local/libexec/neryth-gate/server-switch-candidate-fixture-contract.cjs', 0o500],
];
const AUTHORITY_KEYS = ['sourceTree', 'installReceiptSha256', 'commissionId', 'commissionReceiptSha256'];
const CANDIDATE_SIGNING_PRINCIPAL = 'neryth-server-switch-candidate-v1';
const CANDIDATE_SIGNING_NAMESPACE = 'neryth-server-switch-candidate';
const SSH_KEYGEN = '/usr/bin/ssh-keygen';
const CANDIDATE_KEYS = ['schemaVersion', 'kind', 'profile', 'result', 'expectedSha',
  'createdAt', 'target', 'images', 'workload', 'schedule', 'metrics', 'hostile',
  'network', 'resources', 'evidence', 'inputs'];
const CANDIDATE_TARGET_KEYS = ['origin', 'hostname', 'ip', 'sourceIp', 'sshAlias',
  'deployUser', 'repoPath', 'stateDir', 'knownHostsFile', 'hostKeyFingerprint'];
const CANDIDATE_EVIDENCE_KEYS = ['fixtureAttestationSha256', 'fixtureObservationSha256',
  'fixtureObservedAt', 'fixtureStateDigest', 'fixtureRunNonce', 'requestSha256',
  'fixtureCleanupReceiptSha256', 'fixtureCleanupIntentSha256', 'fixtureJournalSha256',
  'fixtureTerminalRequired', 'originApplyReceiptSha256', 'originActiveObservationSha256',
  'originActiveObservedAt', 'originOriginalConfigSha256', 'originOverrideConfigSha256',
  'originAuthority', 'originRestoreReceiptSha256', 'commissionPreflightSha256',
  'commissionReceiptSha256', 'commissionReceiptSignatureSha256', 'commissionTrustSha256',
  'commissionId', 'installReceiptSha256', 'installReceiptSignatureSha256',
  'installTrustSha256', 'commissionedAuthorities', 'runtimeAcceptanceReceiptSha256',
  'runtimeAcceptanceSignatureSha256', 'runtimeAcceptanceSigningRequestSha256',
  'runtimeAcceptanceSignatureFinalizationSha256',
  'runtimeAcceptanceFinalizationJournalSha256', 'runtimeAcceptanceArtifacts', 'ownerIpv4'];
const CANDIDATE_INPUT_KEYS = ['manifestSha256', 'loadResultSha256',
  'resourceEvidenceSha256', 'ownerIpv4EvidenceSha256'];

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).join('\0') === keys.join('\0');
}

function validateAuthority(value) {
  invariant(exactKeys(value, AUTHORITY_KEYS) && HEX40.test(value.sourceTree || '')
    && [value.installReceiptSha256, value.commissionId, value.commissionReceiptSha256]
      .every((item) => HEX64.test(item || '')), 'fixture commission authority is invalid');
  return value;
}

function authorityFromReceipt(value) {
  return validateAuthority({ sourceTree: value.sourceTree,
    installReceiptSha256: value.installReceiptSha256, commissionId: value.commissionId,
    commissionReceiptSha256: value.commissionReceiptSha256 });
}

function validateCommissionPreflight(value, expectedSha) {
  invariant(value?.schemaVersion === 1 && value.kind === 'neryth-runtime-authority-preflight'
    && value.tool === 'evidence-exporter' && value.releaseSha === expectedSha && value.ready === true
    && value.artifactCount === 32 && Array.isArray(value.artifacts) && value.artifacts.length === 32,
  'fixture commission preflight identity is invalid');
  const authority = authorityFromReceipt(value);
  const localContractPath = require.resolve('./server-switch-candidate-fixture-contract.cjs');
  const localContractBytes = fs.readFileSync(localContractPath);
  for (const [kind, artifactPath, mode] of FIXTURE_COMMISSION_ARTIFACTS) {
    const matches = value.artifacts.filter((item) => item?.kind === kind);
    invariant(matches.length === 1 && exactKeys(matches[0], ['kind', 'path', 'sha256', 'bytes', 'mode'])
      && matches[0].path === artifactPath && HEX64.test(matches[0].sha256 || '')
      && Number.isInteger(matches[0].bytes) && matches[0].bytes > 0 && matches[0].mode === mode,
    `fixture commissioned artifact is invalid: ${kind}`);
    if (kind === 'fixtureContract') invariant(matches[0].sha256 === sha256(localContractBytes)
      && matches[0].bytes === localContractBytes.length,
    'fixture commissioned pure contract differs from the exact release source bytes');
  }
  return authority;
}

function buildFixtureJournal(fixture, target, authority) {
  validateAuthority(authority);
  const value = { schemaVersion: 1, kind: 'server-switch-candidate-fixture-journal',
    expectedSha: fixture.expectedSha, runNonce: fixture.runNonce, requestSha256: fixture.requestSha256,
    stateDigest: fixture.stateDigest, targetIp: target.targetIp, sshAlias: target.sshAlias,
    knownHostsFile: target.knownHostsFile, authority, fixture };
  value.journalDigest = sha256(canonicalBytes(value));
  return value;
}

function validateFixtureJournal(value, expectedSha) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-candidate-fixture-journal'
    && value.expectedSha === expectedSha && NONCE.test(value.runNonce || '')
    && HEX64.test(value.requestSha256 || '') && HEX64.test(value.stateDigest || '')
    && isPublicIpv4(value.targetIp) && /^[A-Za-z0-9._-]+$/.test(value.sshAlias || '')
    && path.isAbsolute(value.knownHostsFile || '') && HEX64.test(value.journalDigest || ''),
  'fixture recovery journal identity is invalid');
  const fixture = buildFixture({ expectedSha, runNonce: value.runNonce, requestSha256: value.requestSha256 });
  validateAuthority(value.authority);
  const unsigned = { ...value }; delete unsigned.journalDigest;
  invariant(JSON.stringify(value.fixture) === JSON.stringify(fixture)
    && value.stateDigest === fixture.stateDigest
    && value.journalDigest === sha256(canonicalBytes(unsigned)),
  'fixture recovery journal binding is invalid');
  assertOwnerOnlyPath(value.knownHostsFile, true);
  return value;
}

function validateAttestation(value, fixture, expectedAuthority) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-candidate-fixture-attestation'
    && value.result === 'READY' && value.expectedSha === fixture.expectedSha
    && value.runNonce === fixture.runNonce && value.stateDigest === fixture.stateDigest
    && HEX64.test(value.rootReceiptSha256 || ''),
  'fixture attestation identity is invalid');
  const authority = validateAuthority(value.authority);
  if (expectedAuthority) invariant(JSON.stringify(authority) === JSON.stringify(validateAuthority(expectedAuthority)),
    'fixture attestation commission authority mismatch');
  validateContainers(value.containers);
  validateCache(value.cache, false);
  const expected = { companies: 2, users: 3, facilities: 3, assignments: 2, workOrders: 2, refreshTokens: 0 };
  invariant(Object.entries(expected).every(([key, count]) => value.counts?.[key] === count),
    'fixture attestation counts are invalid');
  invariant(value.relations?.foreignTenantWorkOrderExists === true
    && value.relations?.foreignFacilityWorkOrderExists === true
    && value.relations?.viewerAssignedOnlyPrimaryFacility === true
    && value.relations?.technicianAssignedOnlyPrimaryFacility === true
    && value.relations?.adminDeleteAuthorized === true,
  'fixture attestation relation proof is invalid');
  return value;
}

function validateObservedAttestation(value, fixture, nowMs = Date.now(), expectedAuthority) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-candidate-fixture-observation'
    && value.result === 'OBSERVED' && value.expectedSha === fixture.expectedSha
    && value.runNonce === fixture.runNonce && value.stateDigest === fixture.stateDigest
    && HEX64.test(value.rootReceiptSha256 || ''),
  'fixture observation identity is invalid');
  const authority = validateAuthority(value.authority);
  if (expectedAuthority) invariant(JSON.stringify(authority) === JSON.stringify(validateAuthority(expectedAuthority)),
    'fixture observation commission authority mismatch');
  validateContainers(value.containers);
  validateCache(value.cache, false);
  const observedMs = Date.parse(value.observedAt);
  invariant(WHOLE_SECOND.test(value.observedAt || '')
    && Number.isFinite(observedMs) && observedMs <= nowMs + 5000 && nowMs - observedMs <= 120000,
    'fixture observation is not fresh');
  validateAttestation({ ...value, kind: 'server-switch-candidate-fixture-attestation', result: 'READY' }, fixture,
    expectedAuthority);
  for (const [name, expected] of Object.entries({
    viewer: { userId: fixture.viewerId, role: 'VIEWER' },
    technician: { userId: fixture.technicianId, role: 'TECHNICIAN' },
    admin: { userId: fixture.adminId, role: 'ADMIN' },
  })) {
    const claims = value.jwt?.[name];
    invariant(claims?.userId === expected.userId && claims.companyId === fixture.companyAId
      && claims.role === expected.role && HEX64.test(claims.tokenSha256 || '') && claims.expiresInSeconds === 2700
      && Number.isFinite(claims.remainingSeconds) && claims.remainingSeconds >= 2100,
    'fixture JWT claims or expiry are invalid');
  }
  return value;
}

function validateCleanupReceipt(value, expected) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-candidate-fixture-cleanup'
    && value.result === 'CLEAN' && value.expectedSha === expected.expectedSha
    && value.runNonce === expected.runNonce && value.stateDigest === expected.stateDigest
    && value.attestationSha256 === expected.attestationSha256
    && value.requestSha256 === expected.requestSha256
    && value.loadResultSha256 === expected.loadResultSha256
    && HEX64.test(value.rootCleanupReceiptSha256 || ''),
  'fixture cleanup receipt identity is invalid');
  invariant(JSON.stringify(validateAuthority(value.authority)) === JSON.stringify(validateAuthority(expected.authority)),
    'fixture cleanup commission authority mismatch');
  const post = value.postAuthorizedDeleteObservation;
  const observedAt = Date.parse(post?.observedAt);
  invariant(exactKeys(post, ['observedAt', 'foreignWorkOrderIdSha256',
    'postAuthorizedDeleteForeignTenantRowExists', 'adminDeleteAuthorized',
    'authorizedTenantDeleteAttempts', 'authorizedTenantDeleteFailures'])
    && Number.isFinite(observedAt)
    && (expected.allowHistorical === true
      || observedAt <= Date.now() + 5000 && Date.now() - observedAt <= 120000)
    && post.foreignWorkOrderIdSha256 === expected.foreignWorkOrderIdSha256
    && post.postAuthorizedDeleteForeignTenantRowExists === true && post.adminDeleteAuthorized === true
    && post.authorizedTenantDeleteAttempts === 1 && post.authorizedTenantDeleteFailures === 0,
  'fixture cleanup authorized-delete row observation is invalid');
  invariant(['companies', 'users', 'facilities', 'assignments', 'workOrders', 'refreshTokens']
    .every((key) => value.zeros?.[key] === 0), 'fixture cleanup zero proof is invalid');
  invariant(value.tokenDenied === true, 'fixture cleanup token denial proof is missing');
  invariant(value.cacheInvalidationPublished === true, 'fixture cleanup cache invalidation proof is missing');
  invariant(value.tokenArtifactRemoved === true, 'fixture cleanup token artifact removal proof is missing');
  invariant(value.foreignTenantDeletePreserved === true,
    'fixture cleanup does not prove the foreign-tenant delete was rejected');
  invariant(value.authorizedForeignTenantDeletePreserved === true,
    'fixture cleanup does not prove the delete-authorized foreign-tenant mutation was rejected');
  return value;
}

function cleanupIntentPath(journalPath) {
  return `${journalPath}.cleanup-intent.json`;
}

function fsyncDirectory(directory) {
  const descriptor = fs.openSync(directory, fs.constants.O_RDONLY);
  try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
}

function readBoundOwnerOnlyFile(file, maxBytes = 8 * 1024 * 1024) {
  assertOwnerOnlyPath(file, true);
  const before = fs.lstatSync(file);
  invariant(before.nlink === 1 && before.size > 0 && before.size <= maxBytes,
    'terminal bundle artifact is not a bounded single-link file');
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let bytes;
  try {
    const opened = fs.fstatSync(descriptor);
    invariant(opened.dev === before.dev && opened.ino === before.ino
      && opened.size === before.size && opened.nlink === 1,
    'terminal bundle artifact changed while opening');
    bytes = fs.readFileSync(descriptor);
  } finally { fs.closeSync(descriptor); }
  const after = fs.lstatSync(file);
  invariant(after.dev === before.dev && after.ino === before.ino
    && after.size === before.size && after.nlink === 1,
  'terminal bundle artifact changed while reading');
  return { bytes, binding: { path: file, sha256: sha256(bytes), bytes: bytes.length,
    mode: before.mode & 0o777, dev: String(before.dev), ino: String(before.ino), nlink: before.nlink } };
}

function bindOwnerOnlyFile(file, maxBytes = 8 * 1024 * 1024) {
  return readBoundOwnerOnlyFile(file, maxBytes).binding;
}

function verifyCandidateSignature(args, candidateBytes, { spawn = spawnSync,
  assertTool = immutableRootExecutable } = {}) {
  assertTool(SSH_KEYGEN);
  const signature = readBoundOwnerOnlyFile(args.candidateSignature, 128 * 1024);
  const trust = readBoundOwnerOnlyFile(args.candidateTrust, 128 * 1024);
  const trustLines = trust.bytes.toString('utf8').trim().split(/\r?\n/);
  const trustFields = trustLines.length === 1 ? trustLines[0].trim().split(/\s+/) : [];
  invariant(trustFields.length === 3 && trustFields[0] === CANDIDATE_SIGNING_PRINCIPAL
    && trustFields[1] === 'ssh-ed25519', 'candidate trust root is not the exact fixed authority');
  const signatureDescriptor = fs.openSync(args.candidateSignature,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  const trustDescriptor = fs.openSync(args.candidateTrust,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let result;
  try {
    const signatureOpened = fs.fstatSync(signatureDescriptor);
    const trustOpened = fs.fstatSync(trustDescriptor);
    invariant(String(signatureOpened.dev) === signature.binding.dev
      && String(signatureOpened.ino) === signature.binding.ino
      && String(trustOpened.dev) === trust.binding.dev && String(trustOpened.ino) === trust.binding.ino,
    'candidate signature or trust changed before verification');
    result = spawn(SSH_KEYGEN, ['-Y', 'verify', '-f', '/dev/fd/4',
    '-I', CANDIDATE_SIGNING_PRINCIPAL, '-n', CANDIDATE_SIGNING_NAMESPACE,
    '-s', '/dev/fd/3'], { input: candidateBytes, shell: false,
    encoding: 'utf8', timeout: 10000,
    env: { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' },
    stdio: ['pipe', 'pipe', 'pipe', signatureDescriptor, trustDescriptor] });
  } finally {
    fs.closeSync(signatureDescriptor); fs.closeSync(trustDescriptor);
  }
  invariant(result?.status === 0, 'final candidate SSH signature verification failed');
  invariant(JSON.stringify(bindOwnerOnlyFile(args.candidateSignature, 128 * 1024))
    === JSON.stringify(signature.binding)
    && JSON.stringify(bindOwnerOnlyFile(args.candidateTrust, 128 * 1024))
      === JSON.stringify(trust.binding),
  'candidate signature or trust changed after verification');
  return { signature: signature.binding, trust: trust.binding };
}

function classifyFixturePublicationState(paths) {
  const present = Object.fromEntries(Object.entries(paths)
    .map(([name, file]) => [name, fs.existsSync(file)]));
  if (!present.journal && Object.values(present).every((value) => value === false)) return 'fresh';
  invariant(present.journal, 'fixture publication artifacts exist without retained journal authority');
  if (present.terminal) {
    invariant(present.cleanupIntent && present.cleanupReceipt && present.candidateReceipt
      && present.candidateSignature, 'terminal fixture publication bundle is incomplete');
    return 'terminal';
  }
  if (present.candidateReceipt || present.candidateSignature) {
    invariant(present.cleanupIntent && present.cleanupReceipt && present.candidateReceipt
      && present.candidateSignature, 'signed candidate fixture publication is partial');
    return 'terminal-resume';
  }
  if (present.cleanupIntent || present.cleanupReceipt) {
    invariant(present.cleanupIntent, 'cleanup receipt exists without durable cleanup intent');
    return present.cleanupReceipt ? 'post-cleanup' : 'cleanup-resume';
  }
  return 'recover';
}

function buildCleanupIntent(journal, receipt) {
  const value = { schemaVersion: 1, kind: 'server-switch-candidate-fixture-cleanup-intent',
    expectedSha: journal.expectedSha, runNonce: journal.runNonce,
    requestSha256: journal.requestSha256, stateDigest: journal.stateDigest,
    journalDigest: journal.journalDigest, cleanupReceiptSha256: sha256(canonicalBytes(receipt)),
    cleanupReceipt: receipt, state: 'cleanup-proven' };
  value.intentDigest = sha256(canonicalBytes(value));
  return value;
}

function validateCleanupIntent(value, journal) {
  invariant(exactKeys(value, ['schemaVersion', 'kind', 'expectedSha', 'runNonce', 'requestSha256',
    'stateDigest', 'journalDigest', 'cleanupReceiptSha256', 'cleanupReceipt', 'state', 'intentDigest'])
    && value.schemaVersion === 1 && value.kind === 'server-switch-candidate-fixture-cleanup-intent'
    && value.expectedSha === journal.expectedSha && value.runNonce === journal.runNonce
    && value.requestSha256 === journal.requestSha256 && value.stateDigest === journal.stateDigest
    && value.journalDigest === journal.journalDigest && value.state === 'cleanup-proven'
    && HEX64.test(value.cleanupReceiptSha256 || '') && HEX64.test(value.intentDigest || ''),
  'fixture cleanup intent identity is invalid');
  const unsigned = { ...value }; delete unsigned.intentDigest;
  invariant(value.intentDigest === sha256(canonicalBytes(unsigned))
    && value.cleanupReceiptSha256 === sha256(canonicalBytes(value.cleanupReceipt)),
  'fixture cleanup intent binding is invalid');
  validateCleanupReceipt(value.cleanupReceipt, { expectedSha: journal.expectedSha,
    runNonce: journal.runNonce, stateDigest: journal.stateDigest,
    attestationSha256: value.cleanupReceipt.attestationSha256,
    requestSha256: journal.requestSha256, loadResultSha256: value.cleanupReceipt.loadResultSha256,
    foreignWorkOrderIdSha256: sha256(journal.fixture.foreignTenantWorkOrderId),
    authority: journal.authority, allowHistorical: true });
  return value;
}

function recoverPublishedCleanupIntent(args, journal, attestationSha256, loadResultSha256) {
  const intent = validateCleanupIntent(readOwnerOnlyJson(cleanupIntentPath(args.journal)), journal);
  invariant(intent.cleanupReceipt.attestationSha256 === attestationSha256
    && intent.cleanupReceipt.loadResultSha256 === loadResultSha256,
  'fixture cleanup intent evidence changed across replay');
  if (fs.existsSync(args.secret)) {
    const secret = validateSecret(readOwnerOnlyJson(args.secret), args.expectedSha);
    invariant(JSON.stringify(secret.fixture) === JSON.stringify(journal.fixture)
      && JSON.stringify(secret.authority) === JSON.stringify(journal.authority),
    'fixture cleanup replay secret is foreign');
    fs.unlinkSync(args.secret);
  }
  invariant(!fs.existsSync(args.secret), 'fixture cleanup replay did not remove token authority');
  if (fs.existsSync(args.receiptOut)) {
    invariant(canonicalBytes(readOwnerOnlyJson(args.receiptOut))
      .equals(canonicalBytes(intent.cleanupReceipt)),
    'published fixture cleanup receipt differs from durable intent');
  } else writeOwnerOnlyExclusive(args.receiptOut, canonicalBytes(intent.cleanupReceipt));
  return intent.cleanupReceipt;
}

function adoptPublishedCleanupReceipt(args, journal) {
  invariant(fs.existsSync(args.receiptOut) && !fs.existsSync(args.secret),
    'published fixture cleanup receipt is not replayable');
  assertOwnerOnlyPath(args.attestation, true);
  assertOwnerOnlyPath(args.loadResult, true);
  const attestationSha256 = sha256(fs.readFileSync(args.attestation));
  const loadResultSha256 = sha256(fs.readFileSync(args.loadResult));
  const intent = validateCleanupIntent(readOwnerOnlyJson(cleanupIntentPath(args.journal)), journal);
  const receipt = readOwnerOnlyJson(args.receiptOut);
  invariant(canonicalBytes(receipt).equals(canonicalBytes(intent.cleanupReceipt)),
    'published fixture cleanup receipt differs from durable intent');
  return validateCleanupReceipt(receipt, { expectedSha: journal.expectedSha,
    runNonce: journal.runNonce, stateDigest: journal.stateDigest, attestationSha256,
    requestSha256: journal.requestSha256, loadResultSha256,
    foreignWorkOrderIdSha256: sha256(journal.fixture.foreignTenantWorkOrderId),
    authority: journal.authority, allowHistorical: true });
}

function validateTerminalCandidate(candidate, args, journal, nowMs) {
  invariant(HEX64.test(args.requestSha256 || '') && NONCE.test(args.runNonce || '')
    && isPublicIpv4(args.targetIp), 'current candidate request identity is invalid');
  invariant(args.expectedSha === journal.expectedSha
    && args.requestSha256 === journal.requestSha256 && args.runNonce === journal.runNonce,
  'current candidate request digest or run nonce differs from the retained journal');
  invariant(args.targetIp === journal.targetIp,
    'current candidate target differs from the retained journal');
  invariant(exactKeys(candidate, CANDIDATE_KEYS)
    && candidate.schemaVersion === 1 && candidate.kind === 'server-switch-candidate-gate'
    && candidate.profile === 'server-switch-candidate-100vu' && candidate.result === 'PASS'
    && candidate.expectedSha === args.expectedSha
    && exactKeys(candidate.target, CANDIDATE_TARGET_KEYS)
    && candidate.target.origin === 'https://app.neryth.com'
    && candidate.target.hostname === 'app.neryth.com' && candidate.target.ip === args.targetIp
    && candidate.target.sshAlias === journal.sshAlias && candidate.target.deployUser === 'nerythdeploy'
    && candidate.target.repoPath === `/srv/neryth-rehearsals/${args.expectedSha}/source`
    && candidate.target.stateDir === '/home/nerythdeploy/.local/state/neryth'
    && candidate.target.knownHostsFile === journal.knownHostsFile
    && /^SHA256:[A-Za-z0-9+/]{43}$/.test(candidate.target.hostKeyFingerprint || '')
    && ['images', 'workload', 'schedule', 'metrics', 'hostile', 'network', 'resources']
      .every((key) => candidate[key] !== null && typeof candidate[key] === 'object')
    && exactKeys(candidate.evidence, CANDIDATE_EVIDENCE_KEYS)
    && exactKeys(candidate.inputs, CANDIDATE_INPUT_KEYS)
    && Object.values(candidate.inputs).every((value) => HEX64.test(value || '')),
  'final candidate receipt is not the exact production shape or current target');
  const createdMs = Date.parse(candidate.createdAt);
  invariant(WHOLE_SECOND.test(candidate.createdAt || '') && Number.isFinite(createdMs)
    && new Date(createdMs).toISOString().replace(/\.\d{3}Z$/, 'Z') === candidate.createdAt,
  'final candidate receipt createdAt is invalid');
  invariant(Number.isFinite(nowMs) && createdMs <= nowMs,
    'final candidate receipt is future-dated');
  invariant(nowMs - createdMs <= 900000,
    'final candidate receipt is stale');
  invariant(candidate.evidence.fixtureRunNonce === args.runNonce
    && candidate.evidence.requestSha256 === args.requestSha256,
  'final candidate receipt does not bind the current request and run nonce');
  return candidate;
}

function buildFixtureTerminal(args, options = {}) {
  const journal = validateFixtureJournal(readOwnerOnlyJson(args.journal), args.expectedSha);
  const intentPath = cleanupIntentPath(args.journal);
  assertOwnerOnlyPath(intentPath, true);
  const cleanupIntentBytes = fs.readFileSync(intentPath);
  validateCleanupIntent(JSON.parse(cleanupIntentBytes), journal);
  const cleanup = readOwnerOnlyJson(args.cleanupReceipt);
  validateCleanupReceipt(cleanup, { expectedSha: journal.expectedSha, runNonce: journal.runNonce,
    stateDigest: journal.stateDigest, attestationSha256: cleanup.attestationSha256,
    requestSha256: journal.requestSha256, loadResultSha256: cleanup.loadResultSha256,
    foreignWorkOrderIdSha256: sha256(journal.fixture.foreignTenantWorkOrderId),
    authority: journal.authority, allowHistorical: true });
  const candidateEvidence = readBoundOwnerOnlyFile(args.candidateReceipt);
  const candidateBytes = candidateEvidence.bytes;
  const candidate = JSON.parse(candidateBytes);
  invariant(canonicalBytes(candidate).equals(candidateBytes),
    'final candidate receipt is not canonical');
  validateTerminalCandidate(candidate, args, journal, options.nowMs ?? Date.now());
  invariant(candidate.expectedSha === journal.expectedSha
    && candidate.evidence?.fixtureRunNonce === journal.runNonce
    && candidate.evidence?.fixtureStateDigest === journal.stateDigest
    && candidate.evidence?.requestSha256 === journal.requestSha256
    && candidate.evidence?.fixtureCleanupReceiptSha256 === sha256(fs.readFileSync(args.cleanupReceipt)),
  'final candidate receipt does not bind the retained cleanup journal');
  invariant(candidate.evidence.fixtureTerminalRequired === true
    && candidate.evidence.fixtureJournalSha256 === sha256(fs.readFileSync(args.journal))
    && candidate.evidence.fixtureCleanupIntentSha256 === sha256(cleanupIntentBytes),
  'final candidate receipt does not bind the retained cleanup journal');
  assertOwnerOnlyPath(args.candidateSignature, true);
  const signatureBytes = fs.readFileSync(args.candidateSignature);
  invariant(signatureBytes.length > 0, 'final candidate signature is empty');
  const verifiedCandidate = verifyCandidateSignature(args, candidateBytes, options);
  invariant(JSON.stringify(bindOwnerOnlyFile(args.candidateReceipt))
    === JSON.stringify(candidateEvidence.binding),
  'candidate receipt changed after signature verification');
  if (options.checkpoint) options.checkpoint('after-candidate-signature-readback');
  const artifacts = {
    journal: bindOwnerOnlyFile(args.journal), cleanupIntent: bindOwnerOnlyFile(intentPath),
    cleanupReceipt: bindOwnerOnlyFile(args.cleanupReceipt),
    candidateReceipt: candidateEvidence.binding,
    candidateSignature: verifiedCandidate.signature,
    candidateTrust: verifiedCandidate.trust,
  };
  const terminal = { schemaVersion: 3, kind: 'server-switch-candidate-fixture-terminal',
    expectedSha: journal.expectedSha, runNonce: journal.runNonce,
    requestSha256: journal.requestSha256, targetIp: journal.targetIp,
    candidateCreatedAt: candidate.createdAt, stateDigest: journal.stateDigest,
    journalDigest: journal.journalDigest,
    cleanupIntentSha256: sha256(cleanupIntentBytes),
    cleanupReceiptSha256: sha256(fs.readFileSync(args.cleanupReceipt)),
    candidateReceiptSha256: sha256(candidateBytes), candidateSignatureSha256: sha256(signatureBytes),
    candidatePrincipal: CANDIDATE_SIGNING_PRINCIPAL,
    candidateNamespace: CANDIDATE_SIGNING_NAMESPACE, artifacts,
    state: 'candidate-published' };
  return { terminal, journal };
}

function finalizeCleanupJournal(args, options = {}) {
  const { terminal } = buildFixtureTerminal(args, options);
  if (fs.existsSync(args.terminalOut)) {
    invariant(canonicalBytes(readOwnerOnlyJson(args.terminalOut)).equals(canonicalBytes(terminal)),
      'fixture terminal journal changed across replay');
  } else {
    writeOwnerOnlyExclusive(args.terminalOut, canonicalBytes(terminal), { fsyncParent: false });
    if (options.checkpoint) options.checkpoint('after-terminal-file');
    fsyncDirectory(path.dirname(args.terminalOut));
    if (options.checkpoint) options.checkpoint('after-terminal-directory-fsync');
  }
  // The original cleanup journal is intentionally retained as the immutable
  // recovery authority; the terminal tombstone binds its digest to publication.
  invariant(fs.existsSync(args.journal), 'fixture cleanup journal disappeared before terminal publication');
  return terminal;
}

function validateFixtureTerminalBundle(args, options = {}) {
  const { terminal } = buildFixtureTerminal(args, options);
  const observed = readOwnerOnlyJson(args.terminalOut);
  invariant(canonicalBytes(observed).equals(canonicalBytes(terminal)),
    'fixture terminal bundle differs from exact retained publication state');
  return { terminal: observed, terminalArtifact: bindOwnerOnlyFile(args.terminalOut) };
}

function validateDeleteProbeLoadResult(value, fixture, targetIp) {
  invariant(value?.schemaVersion === 1 && value.profile === 'server-switch-candidate-100vu'
    && value.expectedSha === fixture.expectedSha
    && value.target?.origin === 'https://app.neryth.com'
    && value.target?.hostname === 'app.neryth.com' && value.target?.ip === targetIp,
  'delete-probe load result target or release identity is invalid');
  invariant(exactKeys(value.evidence, ['requestSha256', 'fixtureRunNonce', 'fixtureStateDigest'])
    && value.evidence.requestSha256 === fixture.requestSha256
    && value.evidence.fixtureRunNonce === fixture.runNonce
    && value.evidence.fixtureStateDigest === fixture.stateDigest,
  'delete-probe load result request/fixture evidence is invalid');
  invariant(value.hostile?.tenantDeleteAttempts === 1 && value.hostile?.tenantDeleteFailures === 0,
    'technician foreign-delete probe evidence is invalid');
  invariant(value.hostile?.authorizedTenantDeleteAttempts === 1
    && value.hostile?.authorizedTenantDeleteFailures === 0,
  'authorized foreign-delete probe evidence is invalid');
  return value;
}

function isPublicIpv4(ip) {
  if (!net.isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168));
}

function validateSecret(value, expectedSha) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-candidate-fixture-secret'
    && value.expectedSha === expectedSha && JWT.test(value.viewerAccessToken || '')
    && JWT.test(value.technicianAccessToken || '') && JWT.test(value.adminAccessToken || '')
    && value.remoteStatePath === expectedRemoteStatePath(value.fixture || {}),
  'fixture secret identity is invalid');
  const rebuilt = buildFixture({ expectedSha, runNonce: value.fixture?.runNonce,
    requestSha256: value.fixture?.requestSha256 });
  invariant(JSON.stringify(value.fixture) === JSON.stringify(rebuilt), 'fixture secret state is not canonical');
  validateAuthority(value.authority);
  invariant(exactKeys(value.tokenSha256, ['viewer', 'technician', 'admin'])
    && value.tokenSha256.viewer === sha256(value.viewerAccessToken)
    && value.tokenSha256.technician === sha256(value.technicianAccessToken)
    && value.tokenSha256.admin === sha256(value.adminAccessToken), 'fixture secret token hashes are invalid');
  invariant(/^[A-Za-z0-9._-]+$/.test(value.sshAlias || '') && path.isAbsolute(value.knownHostsFile || '')
    && isPublicIpv4(value.targetIp), 'fixture secret target authority is invalid');
  assertOwnerOnlyPath(value.knownHostsFile, true);
  return value;
}

function assertOwnerOnlyPath(file, mustExist = true) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file, 'artifact path must be canonical and absolute');
  const target = mustExist ? file : path.dirname(file);
  const stat = fs.lstatSync(target);
  invariant((mustExist ? stat.isFile() : stat.isDirectory()) && !stat.isSymbolicLink(), 'artifact path is unsafe');
  invariant(stat.uid === process.getuid() && (stat.mode & 0o077) === 0, 'artifact path must be owner-only');
}

function writeOwnerOnlyExclusive(file, bytes, { fsyncParent = true } = {}) {
  assertOwnerOnlyPath(file, false);
  let descriptor;
  try {
    descriptor = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
  if (fsyncParent) fsyncDirectory(path.dirname(file));
}

function readOwnerOnlyJson(file) {
  assertOwnerOnlyPath(file, true);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function immutableRootExecutable(file) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file, 'immutable tool path is invalid');
  const resolved = fs.realpathSync(file);
  invariant(resolved === file, 'immutable tool must not be a symlink');
  let current = path.parse(file).root;
  for (const component of file.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    const stat = fs.lstatSync(current);
    invariant(!stat.isSymbolicLink() && stat.uid === 0 && (stat.mode & 0o022) === 0,
      'immutable tool or ancestor is not root-owned and non-writable');
  }
  const stat = fs.statSync(file);
  invariant(stat.isFile() && (stat.mode & 0o111) !== 0, 'immutable tool is not executable');
  return file;
}

function sshArguments(config, command) {
  return [
    '-F', '/dev/null',
    '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${config.knownHostsFile}`,
    '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none',
    '-o', 'PermitLocalCommand=no', '-o', 'ProxyCommand=none', '-o', 'ProxyJump=none',
    '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'ControlPersist=no',
    '-o', 'ClearAllForwardings=yes', '-o', 'RequestTTY=no',
    '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no',
    '-o', 'PreferredAuthentications=publickey', '-i', '/Users/kaantufan/.ssh/neryth',
    '-p', '22', '-l', 'nerythdeploy', '--', config.targetIp, command,
  ];
}

function sshEnvironment() {
  return { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' };
}

function runRemote(config, command) {
  const ssh = immutableRootExecutable('/usr/bin/ssh');
  const result = spawnSync(ssh, sshArguments(config, command), {
    encoding: 'utf8', timeout: 120000,
    env: sshEnvironment(),
  });
  invariant(result.status === 0, `candidate fixture remote command failed: ${String(result.stderr).trim().slice(0, 300)}`);
  return result.stdout;
}

function expectedRemoteStatePath(fixture) {
  return `${REMOTE_FIXTURE_STATE_ROOT}/${fixture.expectedSha}/${fixture.runNonce}.json`;
}

function validateContainers(value) {
  invariant(exactKeys(value, ['db', 'backend', 'redis']), 'fixture container proof shape is invalid');
  for (const name of ['db', 'backend', 'redis']) {
    const item = value[name];
    invariant(exactKeys(item, ['containerIdSha256', 'imageId', 'running', 'healthy', 'restartCount'])
      && HEX64.test(item.containerIdSha256 || '') && /^sha256:[a-f0-9]{64}$/.test(item.imageId || '')
      && item.running === true && item.healthy === true && item.restartCount === 0,
    `fixture ${name} container health/restart authority is invalid`);
  }
}

function validateDatabase(value) {
  invariant(exactKeys(value, ['companies', 'users', 'facilities', 'assignments', 'workOrders',
    'refreshTokens', 'foreignTenantWorkOrderExists', 'foreignFacilityWorkOrderExists',
    'viewerAssignedOnlyPrimaryFacility', 'technicianAssignedOnlyPrimaryFacility',
    'adminDeleteAuthorized', 'postAuthorizedDeleteForeignTenantRowExists']),
  'fixture database proof shape is invalid');
  const expected = { companies: 2, users: 3, facilities: 3, assignments: 2, workOrders: 2, refreshTokens: 0 };
  invariant(Object.entries(expected).every(([key, count]) => value[key] === count)
    && ['foreignTenantWorkOrderExists', 'foreignFacilityWorkOrderExists',
      'viewerAssignedOnlyPrimaryFacility', 'technicianAssignedOnlyPrimaryFacility',
      'adminDeleteAuthorized', 'postAuthorizedDeleteForeignTenantRowExists']
      .every((key) => value[key] === true), 'fixture database relation/count proof is invalid');
}

function validateCache(value, requireDelivery) {
  invariant(exactKeys(value, ['viewerInvalidations', 'technicianInvalidations', 'adminInvalidations'])
    && Object.values(value).every((count) => Number.isInteger(count) && count >= (requireDelivery ? 1 : 0)),
  'fixture cache invalidation proof is invalid');
}

function expectedIdentity(fixture) {
  return {
    viewer: { role: 'VIEWER', userId: fixture.viewerId },
    technician: { role: 'TECHNICIAN', userId: fixture.technicianId },
    admin: { role: 'ADMIN', userId: fixture.adminId },
  };
}

function validateJwt(value, fixture, includesToken) {
  invariant(exactKeys(value, ['viewer', 'technician', 'admin']), 'fixture JWT proof shape is invalid');
  for (const [name, identity] of Object.entries(expectedIdentity(fixture))) {
    const item = value[name];
    const keys = includesToken
      ? ['role', 'userId', 'companyId', 'accessToken', 'tokenSha256', 'expiresInSeconds', 'remainingSeconds']
      : ['role', 'userId', 'companyId', 'tokenSha256', 'expiresInSeconds', 'remainingSeconds'];
    invariant(exactKeys(item, keys) && item.role === identity.role && item.userId === identity.userId
      && item.companyId === fixture.companyAId && HEX64.test(item.tokenSha256 || '')
      && item.expiresInSeconds === 2700 && Number.isInteger(item.remainingSeconds)
      && item.remainingSeconds >= 2100 && item.remainingSeconds <= 2700,
    `fixture ${name} JWT claims or expiry are invalid`);
    if (includesToken) invariant(JWT.test(item.accessToken || '')
      && sha256(item.accessToken) === item.tokenSha256, `fixture ${name} token hash is invalid`);
  }
}

function validateFreshObservedAt(value, nowMs = Date.now()) {
  const observedMs = Date.parse(value);
  invariant(WHOLE_SECOND.test(value || '') && Number.isFinite(observedMs)
    && observedMs <= nowMs + 5000 && nowMs - observedMs <= 120000,
  'fixture root observation is not fresh');
}

function validateRemoteAuthorityReceipt(value, mode, fixture, authority, nowMs = Date.now()) {
  const commonKeys = ['schemaVersion', 'kind', 'mode', 'releaseSha', 'sourceTree',
    'installReceiptSha256', 'commissionId', 'commissionReceiptSha256', 'runNonce',
    'requestSha256', 'statePath'];
  const suffixKeys = {
    preflight: ['containers', 'ready'],
    create: ['stateDigest', 'phase', 'containers', 'database', 'cache', 'tokenBundle'],
    observe: ['observedAt', 'stateDigest', 'phase', 'containers', 'database', 'cache', 'jwt'],
    cleanup: ['observedAt', 'stateDigest', 'phase', 'containers', 'postAuthorizedDeleteObservation',
      'zeros', 'cache', 'tokenArtifactRemoved'],
    recover: ['observedAt', 'stateDigest', 'phase', 'containers', 'postAuthorizedDeleteObservation',
      'zeros', 'cache', 'tokenArtifactRemoved'],
  };
  invariant(suffixKeys[mode] && exactKeys(value, [...commonKeys, ...suffixKeys[mode]])
    && value.schemaVersion === 1 && value.kind === 'neryth-server-switch-candidate-fixture-authority'
    && value.mode === mode && value.releaseSha === fixture.expectedSha
    && value.runNonce === fixture.runNonce && value.requestSha256 === fixture.requestSha256
    && value.statePath === expectedRemoteStatePath(fixture), 'fixture root receipt identity or state path is invalid');
  const observedAuthority = authorityFromReceipt(value);
  invariant(JSON.stringify(observedAuthority) === JSON.stringify(validateAuthority(authority)),
    'fixture root receipt commission authority mismatch');
  validateContainers(value.containers);
  if (mode === 'preflight') {
    invariant(value.ready === true, 'fixture root preflight is not ready');
    return value;
  }
  invariant(value.stateDigest === fixture.stateDigest, 'fixture root receipt state digest mismatch');
  if (mode === 'create' || mode === 'observe') {
    invariant(value.phase === 'ACTIVE', 'fixture root receipt phase is invalid');
    validateDatabase(value.database);
    validateCache(value.cache, false);
    if (mode === 'create') validateJwt(value.tokenBundle, fixture, true);
    else {
      validateFreshObservedAt(value.observedAt, nowMs);
      validateJwt(value.jwt, fixture, false);
    }
    return value;
  }
  validateFreshObservedAt(value.observedAt, nowMs);
  invariant(value.phase === (mode === 'cleanup' ? 'CLEAN' : 'RECOVERED'),
    'fixture root cleanup/recovery phase is invalid');
  invariant(exactKeys(value.zeros, ['companies', 'users', 'facilities', 'assignments', 'workOrders', 'refreshTokens'])
    && Object.values(value.zeros).every((count) => count === 0), 'fixture root cleanup/recovery zero proof is invalid');
  validateCache(value.cache, mode === 'cleanup');
  invariant(value.tokenArtifactRemoved === true, 'fixture root token authority was not removed');
  if (mode === 'cleanup') {
    const post = value.postAuthorizedDeleteObservation;
    invariant(exactKeys(post, ['observedAt', 'foreignWorkOrderIdSha256',
      'postAuthorizedDeleteForeignTenantRowExists', 'adminDeleteAuthorized']),
    'fixture root authorized-delete observation shape is invalid');
    validateFreshObservedAt(post.observedAt, nowMs);
    invariant(post.foreignWorkOrderIdSha256 === sha256(fixture.foreignTenantWorkOrderId)
      && post.postAuthorizedDeleteForeignTenantRowExists === true && post.adminDeleteAuthorized === true,
    'fixture root authorized-delete row preservation proof is invalid');
  } else invariant(value.postAuthorizedDeleteObservation === null,
    'fixture recovery must not claim a successful load delete probe');
  return value;
}

function parseCanonicalRemoteReceipt(output) {
  const bytes = Buffer.from(String(output), 'utf8');
  invariant(bytes.length > 0 && bytes.length <= 65536, 'fixture root response size is invalid');
  const value = JSON.parse(bytes);
  invariant(canonicalBytes(value).equals(bytes), 'fixture root response is not exact canonical JSON');
  return value;
}

function runFixtureAuthority(config, mode, fixture, authority) {
  const command = `/usr/bin/sudo -n ${REMOTE_FIXTURE_WRAPPER} ${mode} --expected-sha ${fixture.expectedSha} --run-nonce ${fixture.runNonce} --request-sha256 ${fixture.requestSha256}`;
  return validateRemoteAuthorityReceipt(parseCanonicalRemoteReceipt(runRemote(config, command)),
    mode, fixture, authority);
}

function preflightFixture(args) {
  const fixture = buildFixture(args);
  const authority = validateCommissionPreflight(readOwnerOnlyJson(args.commissionPreflight), args.expectedSha);
  return runFixtureAuthority(args, 'preflight', fixture, authority);
}

function createFixture(args) {
  const fixture = buildFixture(args);
  const authority = validateCommissionPreflight(readOwnerOnlyJson(args.commissionPreflight), args.expectedSha);
  assertOwnerOnlyPath(args.secretOut, false);
  assertOwnerOnlyPath(args.attestationOut, false);
  assertOwnerOnlyPath(args.journalOut, false);
  invariant(new Set([args.secretOut, args.attestationOut, args.journalOut]).size === 3
    && !fs.existsSync(args.secretOut) && !fs.existsSync(args.attestationOut) && !fs.existsSync(args.journalOut),
    'fixture output paths must be distinct and absent');
  const journal = buildFixtureJournal(fixture, args, authority);
  writeOwnerOnlyExclusive(args.journalOut, canonicalBytes(journal));
  try {
    const proof = runFixtureAuthority(args, 'create', fixture, authority);
    const attestation = {
      schemaVersion: 1, kind: 'server-switch-candidate-fixture-attestation', expectedSha: fixture.expectedSha,
      result: 'READY', runNonce: fixture.runNonce, stateDigest: fixture.stateDigest,
      authority, rootReceiptSha256: sha256(canonicalBytes(proof)), containers: proof.containers,
      counts: { companies: proof.database.companies, users: proof.database.users,
        facilities: proof.database.facilities, assignments: proof.database.assignments,
        workOrders: proof.database.workOrders, refreshTokens: proof.database.refreshTokens },
      relations: { foreignTenantWorkOrderExists: proof.database.foreignTenantWorkOrderExists,
        foreignFacilityWorkOrderExists: proof.database.foreignFacilityWorkOrderExists,
        viewerAssignedOnlyPrimaryFacility: proof.database.viewerAssignedOnlyPrimaryFacility,
        technicianAssignedOnlyPrimaryFacility: proof.database.technicianAssignedOnlyPrimaryFacility,
        adminDeleteAuthorized: proof.database.adminDeleteAuthorized },
      cache: proof.cache,
    };
    validateAttestation(attestation, fixture, authority);
    const viewerAccessToken = proof.tokenBundle.viewer.accessToken;
    const technicianAccessToken = proof.tokenBundle.technician.accessToken;
    const adminAccessToken = proof.tokenBundle.admin.accessToken;
    const secret = { schemaVersion: 1, kind: 'server-switch-candidate-fixture-secret', expectedSha: fixture.expectedSha,
      fixture, authority, remoteStatePath: proof.statePath,
      viewerAccessToken, technicianAccessToken, adminAccessToken,
      tokenSha256: { viewer: proof.tokenBundle.viewer.tokenSha256,
        technician: proof.tokenBundle.technician.tokenSha256, admin: proof.tokenBundle.admin.tokenSha256 },
      sshAlias: args.sshAlias, knownHostsFile: args.knownHostsFile, targetIp: args.targetIp };
    validateSecret(secret, fixture.expectedSha);
    writeOwnerOnlyExclusive(args.attestationOut, canonicalBytes(attestation));
    writeOwnerOnlyExclusive(args.secretOut, canonicalBytes(secret));
    return attestation;
  } catch (error) {
    try {
      runFixtureAuthority(args, 'recover', fixture, authority);
      fs.unlinkSync(args.journalOut);
    } catch (rollbackError) {
      throw new Error(`${error.message}; fixture create rollback failed: ${rollbackError.message}`, { cause: rollbackError });
    }
    throw error;
  }
}

function verifyFixture(args) {
  const secret = validateSecret(readOwnerOnlyJson(args.secret), args.expectedSha);
  const proof = runFixtureAuthority(secret, 'observe', secret.fixture, secret.authority);
  const observed = {
    schemaVersion: 1, kind: 'server-switch-candidate-fixture-observation', expectedSha: args.expectedSha,
    result: 'OBSERVED', runNonce: secret.fixture.runNonce, stateDigest: secret.fixture.stateDigest,
    observedAt: proof.observedAt, authority: secret.authority,
    rootReceiptSha256: sha256(canonicalBytes(proof)), containers: proof.containers,
    counts: { companies: proof.database.companies, users: proof.database.users,
      facilities: proof.database.facilities, assignments: proof.database.assignments,
      workOrders: proof.database.workOrders, refreshTokens: proof.database.refreshTokens },
    relations: { foreignTenantWorkOrderExists: proof.database.foreignTenantWorkOrderExists,
      foreignFacilityWorkOrderExists: proof.database.foreignFacilityWorkOrderExists,
      viewerAssignedOnlyPrimaryFacility: proof.database.viewerAssignedOnlyPrimaryFacility,
      technicianAssignedOnlyPrimaryFacility: proof.database.technicianAssignedOnlyPrimaryFacility,
      adminDeleteAuthorized: proof.database.adminDeleteAuthorized },
    cache: proof.cache, jwt: proof.jwt,
  };
  validateObservedAttestation(observed, secret.fixture, Date.now(), secret.authority);
  writeOwnerOnlyExclusive(args.observedOut, canonicalBytes(observed));
  return observed;
}

function probeTokenDenied(targetIp, token) {
  return new Promise((resolve, reject) => {
    let tlsVerified = false;
    const request = https.request({ hostname: 'app.neryth.com', servername: 'app.neryth.com', path: '/api/v1/api-keys',
      method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, timeout: 5000,
      lookup: (_host, _options, callback) => callback(null, targetIp, 4) }, (response) => {
      response.resume();
      response.once('end', () => resolve(tlsVerified && response.statusCode === 401));
    });
    request.once('socket', (socket) => socket.once('secureConnect', () => { tlsVerified = socket.authorized; }));
    request.once('timeout', () => request.destroy(new Error('token denial probe timed out')));
    request.once('error', reject);
    request.end();
  });
}

async function cleanupFixture(args) {
  const journal = validateFixtureJournal(readOwnerOnlyJson(args.journal), args.expectedSha);
  assertOwnerOnlyPath(args.attestation, true);
  const attestationBytes = fs.readFileSync(args.attestation);
  const attestationSha256 = sha256(attestationBytes);
  assertOwnerOnlyPath(args.loadResult, true);
  const loadResultBytes = fs.readFileSync(args.loadResult);
  const loadResultSha256 = sha256(loadResultBytes);
  if (fs.existsSync(args.receiptOut)) return adoptPublishedCleanupReceipt(args, journal);
  if (fs.existsSync(cleanupIntentPath(args.journal))) {
    return recoverPublishedCleanupIntent(args, journal, attestationSha256, loadResultSha256);
  }
  const secret = validateSecret(readOwnerOnlyJson(args.secret), args.expectedSha);
  invariant(JSON.stringify(journal.fixture) === JSON.stringify(secret.fixture),
    'fixture cleanup journal does not bind secret state');
  validateAttestation(JSON.parse(attestationBytes), secret.fixture, secret.authority);
  const loadResult = validateDeleteProbeLoadResult(JSON.parse(loadResultBytes), secret.fixture, secret.targetIp);
  const rootCleanup = runFixtureAuthority(secret, 'cleanup', secret.fixture, secret.authority);
  const postAuthorizedDelete = rootCleanup.postAuthorizedDeleteObservation;
  const foreignTenantDeletePreserved = postAuthorizedDelete.postAuthorizedDeleteForeignTenantRowExists === true;
  const postAuthorizedDeleteObservation = {
    observedAt: postAuthorizedDelete.observedAt,
    foreignWorkOrderIdSha256: postAuthorizedDelete.foreignWorkOrderIdSha256,
    postAuthorizedDeleteForeignTenantRowExists: postAuthorizedDelete.postAuthorizedDeleteForeignTenantRowExists,
    adminDeleteAuthorized: postAuthorizedDelete.adminDeleteAuthorized,
    authorizedTenantDeleteAttempts: loadResult.hostile.authorizedTenantDeleteAttempts,
    authorizedTenantDeleteFailures: loadResult.hostile.authorizedTenantDeleteFailures,
  };
  const published = Object.values(rootCleanup.cache).every((value) => value >= 1);
  await new Promise((resolve) => setTimeout(resolve, 11000));
  const tokenDenied = (await Promise.all([
    probeTokenDenied(secret.targetIp, secret.viewerAccessToken),
    probeTokenDenied(secret.targetIp, secret.technicianAccessToken),
    probeTokenDenied(secret.targetIp, secret.adminAccessToken),
  ])).every(Boolean);
  const receipt = {
    schemaVersion: 1, kind: 'server-switch-candidate-fixture-cleanup', expectedSha: args.expectedSha,
    result: 'CLEAN', runNonce: secret.fixture.runNonce, stateDigest: secret.fixture.stateDigest,
    authority: secret.authority, rootCleanupReceiptSha256: sha256(canonicalBytes(rootCleanup)),
    attestationSha256, requestSha256: secret.fixture.requestSha256, loadResultSha256,
    postAuthorizedDeleteObservation,
    zeros: rootCleanup.zeros,
    tokenDenied, cacheInvalidationPublished: published, tokenArtifactRemoved: true,
    foreignTenantDeletePreserved,
    authorizedForeignTenantDeletePreserved: postAuthorizedDeleteObservation.postAuthorizedDeleteForeignTenantRowExists,
  };
  validateCleanupReceipt(receipt, { expectedSha: args.expectedSha, runNonce: secret.fixture.runNonce,
    stateDigest: secret.fixture.stateDigest, attestationSha256,
    requestSha256: secret.fixture.requestSha256, loadResultSha256,
    foreignWorkOrderIdSha256: sha256(secret.fixture.foreignTenantWorkOrderId), authority: secret.authority });
  const cleanupIntent = buildCleanupIntent(journal, receipt);
  writeOwnerOnlyExclusive(cleanupIntentPath(args.journal), canonicalBytes(cleanupIntent));
  args.checkpoint?.('after-fixture-cleanup-intent-publication');
  fs.unlinkSync(args.secret);
  invariant(!fs.existsSync(args.secret), 'fixture secret token artifact was not removed');
  args.checkpoint?.('after-fixture-secret-deletion');
  writeOwnerOnlyExclusive(args.receiptOut, canonicalBytes(receipt));
  args.checkpoint?.('after-fixture-cleanup-receipt-publication');
  invariant(fs.existsSync(args.journal),
    'fixture recovery journal must survive cleanup receipt publication');
  return receipt;
}

function validateRecoveryReceipt(value, journal) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-candidate-fixture-recovery'
    && value.result === 'RECOVERED' && value.expectedSha === journal.expectedSha
    && value.runNonce === journal.runNonce && value.requestSha256 === journal.requestSha256
    && value.stateDigest === journal.stateDigest && value.journalDigest === journal.journalDigest
    && HEX64.test(value.rootRecoveryReceiptSha256 || '')
    && ['companies', 'users', 'facilities', 'assignments', 'workOrders', 'refreshTokens']
      .every((key) => value.zeros?.[key] === 0)
    && value.tokenArtifactRemoved === true,
  'fixture recovery receipt is invalid');
  invariant(JSON.stringify(validateAuthority(value.authority)) === JSON.stringify(validateAuthority(journal.authority)),
    'fixture recovery commission authority mismatch');
  return value;
}

function recoverFixture(args) {
  const journal = validateFixtureJournal(readOwnerOnlyJson(args.journal), args.expectedSha);
  if (fs.existsSync(args.receiptOut)) {
    validateRecoveryReceipt(readOwnerOnlyJson(args.receiptOut), journal);
  } else {
    const remote = { targetIp: journal.targetIp, sshAlias: journal.sshAlias,
      knownHostsFile: journal.knownHostsFile };
    const proof = runFixtureAuthority(remote, 'recover', journal.fixture, journal.authority);
    const secretExists = fs.existsSync(args.secret);
    if (secretExists) {
      assertOwnerOnlyPath(args.secret, true);
      fs.unlinkSync(args.secret);
    }
    const receipt = { schemaVersion: 1, kind: 'server-switch-candidate-fixture-recovery',
      expectedSha: journal.expectedSha, result: 'RECOVERED', runNonce: journal.runNonce,
      requestSha256: journal.requestSha256, stateDigest: journal.stateDigest,
      journalDigest: journal.journalDigest, authority: journal.authority,
      rootRecoveryReceiptSha256: sha256(canonicalBytes(proof)), zeros: proof.zeros,
      tokenArtifactRemoved: !fs.existsSync(args.secret) };
    validateRecoveryReceipt(receipt, journal);
    writeOwnerOnlyExclusive(args.receiptOut, canonicalBytes(receipt));
  }
  fs.unlinkSync(args.journal);
  invariant(!fs.existsSync(args.journal) && !fs.existsSync(args.secret),
    'fixture recovery did not remove journal/token authority');
}

function validateArtifactLayout(values, mode) {
  if (mode === 'preflight') return;
  const sha = values.expectedSha;
  const expected = {
    secret: `candidate-fixture-secret-${sha}.json`,
    attestation: `candidate-fixture-attestation-${sha}.json`,
    observed: `candidate-fixture-observation-${sha}.json`,
    journal: `candidate-fixture-journal-${sha}.json`,
    loadResult: `candidate-load-${sha}.json`,
    cleanupReceipt: `candidate-fixture-cleanup-receipt-${sha}.json`,
    recoveryReceipt: `candidate-fixture-recovery-${sha}.json`,
    terminal: `candidate-fixture-journal-${sha}.json.terminal.json`,
  };
  const entries = mode === 'create'
    ? [[values.secretOut, expected.secret], [values.attestationOut, expected.attestation], [values.journalOut, expected.journal]]
    : mode === 'verify'
      ? [[values.secret, expected.secret], [values.observedOut, expected.observed]]
      : mode === 'cleanup'
        ? [[values.secret, expected.secret], [values.attestation, expected.attestation], [values.journal, expected.journal],
          [values.loadResult, expected.loadResult], [values.receiptOut, expected.cleanupReceipt]]
        : mode === 'finalizeCleanupJournal' || mode === 'validateFixtureTerminalBundle'
          ? [[values.journal, expected.journal], [values.cleanupReceipt, expected.cleanupReceipt],
            [values.candidateReceipt, `candidate-gate-${sha}.json`],
            [values.candidateSignature, `candidate-gate-${sha}.json.sig`], [values.terminalOut, expected.terminal]]
        : [[values.secret, expected.secret], [values.journal, expected.journal], [values.receiptOut, expected.recoveryReceipt]];
  const roots = new Set(entries.map(([file]) => path.dirname(file)));
  invariant(roots.size === 1 && entries.every(([file, basename]) => path.basename(file) === basename),
    'fixture artifact layout is not the exact result-directory contract');
}

function parseCli(argv) {
  const values = {};
  let mode;
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (key === '--preflight' || key === '--create' || key === '--verify' || key === '--cleanup'
      || key === '--recover' || key === '--finalize-cleanup-journal'
      || key === '--validate-fixture-terminal-bundle') {
      invariant(!mode, 'choose one fixture mode');
      mode = key === '--finalize-cleanup-journal' ? 'finalizeCleanupJournal'
        : key === '--validate-fixture-terminal-bundle' ? 'validateFixtureTerminalBundle' : key.slice(2);
      continue;
    }
    invariant(key.startsWith('--') && index + 1 < argv.length, 'fixture argument is invalid');
    values[key.slice(2).replace(/-([a-z])/g, (_m, c) => c.toUpperCase())] = argv[++index];
  }
  invariant(mode && HEX40.test(values.expectedSha || ''), 'fixture mode or expected SHA is invalid');
  if (mode === 'preflight' || mode === 'create') {
    invariant(NONCE.test(values.runNonce || '') && HEX64.test(values.requestSha256 || '')
      && /^[A-Za-z0-9._-]+$/.test(values.sshAlias || '')
      && isPublicIpv4(values.targetIp) && path.isAbsolute(values.knownHostsFile || '')
      && path.isAbsolute(values.commissionPreflight || ''), 'fixture preflight/create authority arguments are invalid');
    if (mode === 'create') invariant(path.isAbsolute(values.secretOut || '')
      && path.isAbsolute(values.attestationOut || '') && path.isAbsolute(values.journalOut || ''),
    'fixture create output arguments are invalid');
  } else if (mode === 'verify') {
    invariant(path.isAbsolute(values.secret || '') && path.isAbsolute(values.observedOut || ''),
      'fixture verify arguments are invalid');
  } else if (mode === 'cleanup') {
    invariant(path.isAbsolute(values.secret || '') && path.isAbsolute(values.attestation || '')
      && path.isAbsolute(values.journal || '') && path.isAbsolute(values.loadResult || '')
      && path.isAbsolute(values.receiptOut || ''),
    'fixture cleanup arguments are invalid');
  } else if (mode === 'finalizeCleanupJournal' || mode === 'validateFixtureTerminalBundle') {
    invariant(HEX64.test(values.requestSha256 || '') && NONCE.test(values.runNonce || '')
      && isPublicIpv4(values.targetIp)
      && path.isAbsolute(values.journal || '') && path.isAbsolute(values.cleanupReceipt || '')
      && path.isAbsolute(values.candidateReceipt || '') && path.isAbsolute(values.candidateSignature || '')
      && path.isAbsolute(values.candidateTrust || '') && path.isAbsolute(values.terminalOut || ''),
    'fixture cleanup finalization current request, nonce, target, or artifact arguments are invalid');
  } else {
    invariant(path.isAbsolute(values.journal || '') && path.isAbsolute(values.secret || '')
      && path.isAbsolute(values.receiptOut || ''), 'fixture recovery arguments are invalid');
  }
  validateArtifactLayout(values, mode);
  return { mode, ...values };
}

async function main() {
  try {
    const args = parseCli(process.argv.slice(2));
    if (args.mode === 'preflight') preflightFixture(args);
    else if (args.mode === 'create') createFixture(args);
    else if (args.mode === 'verify') verifyFixture(args);
    else if (args.mode === 'cleanup') await cleanupFixture(args);
    else if (args.mode === 'finalizeCleanupJournal') finalizeCleanupJournal(args);
    else if (args.mode === 'validateFixtureTerminalBundle') validateFixtureTerminalBundle(args);
    else recoverFixture(args);
    process.stdout.write(`SERVER_SWITCH_CANDIDATE_FIXTURE mode=${args.mode} result=PASS sha=${args.expectedSha}\n`);
  } catch (error) {
    process.stderr.write(`ERROR: ${String(error.message).replace(/[\r\n]/g, ' ')}\n`);
    process.exitCode = 1;
  }
}

if (require.main === module) void main();

module.exports = { buildCleanupSql, buildCreateSql, buildFixture, buildFixtureJournal, buildTokenScript,
  buildPostAuthorizedDeleteSql, buildVerifySql,
  adoptPublishedCleanupReceipt, bindOwnerOnlyFile, buildCleanupIntent, canonicalBytes, cleanupFixture,
  cleanupIntentPath,
  classifyFixturePublicationState, createFixture, finalizeCleanupJournal, preflightFixture,
  probeTokenDenied,
  recoverFixture, recoverPublishedCleanupIntent, sha256,
  validateAttestation, validateCleanupReceipt,
  validateCleanupIntent, validateFixtureTerminalBundle,
  validateCommissionPreflight, validateRemoteAuthorityReceipt,
  validateDeleteProbeLoadResult, validateFixtureJournal, validateObservedAttestation,
  validateRecoveryReceipt, validateSecret, validateArtifactLayout, parseCli, verifyFixture,
  sshArguments, sshEnvironment, writeOwnerOnlyExclusive };
