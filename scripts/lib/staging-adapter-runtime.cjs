#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');

const {
  ADAPTER_SCOPE,
  BlockedExternalInputError,
  CLEANUP_COUNT_KEYS,
  GATE_DEFINITIONS,
  GIT_ENVIRONMENT,
  GuardError,
  SCOPE,
  assertPathAbsent,
  assertPrivateDirectory,
  canonicalBytes,
  hasExactKeys,
  invariant,
  isPlainObject,
  loadExecutionContract,
  parseCanonicalJson,
  readBoundFile,
  reattestBoundFile,
  sha256,
  writeExclusivePrivateFile,
} = require('./staging-gate-contract.cjs');
const { validateStagingReceipt } = require('./verify-staging-receipt.cjs');
const {
  appendProcessGroup,
  createPendingJournal,
  readTransactionJournal,
  removeBoundPrivateFile,
  removeProcessGroup,
  replaceBoundPrivateJson,
} = require('./staging-transaction-journal.cjs');

const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_MANAGED_SERVICE_TIMEOUT_MS = 4 * 60 * 60 * 1000;
const MAX_PROCESS_OUTPUT_BYTES = 64 * 1024;
const PROCESS_GROUP_TERM_GRACE_MS = 500;
const PROCESS_GROUP_KILL_GRACE_MS = 2_000;
const PROCESS_GROUP_POLL_MS = 25;
const MINIMAL_ENVIRONMENT = Object.freeze({
  LANG: 'C',
  LC_ALL: 'C',
  PATH: '/usr/bin:/bin',
  TZ: 'UTC',
});
const RECEIPT_KEYS = [
  'schemaVersion', 'scope', 'runId', 'target', 'sourceSha', 'imageManifestSha256',
  'definitionsManifestSha256', 'credentialPolicySha256', 'rehearsalManifestSha256', 'approvalSha256',
  'startedAt', 'completedAt', 'gates', 'cleanupEvidenceSha256', 'journalSha256',
  'beforeInventorySha256', 'afterInventorySha256', 'cleanup', 'releaseAllowed',
  'externalGates', 'overall',
];
const EVIDENCE_KEYS = [
  'schemaVersion', 'scope', 'gate', 'runId', 'sourceSha', 'rehearsalManifestSha256',
  'imageManifestSha256', 'credentialPolicySha256', 'adapterExecutableSha256',
  'adapterConfigSha256', 'targetSha256', 'targetDescriptorVerified', 'status',
  'assertions', 'observations', 'cleanup',
];
const FORBIDDEN_FIELD_NAMES = new Set([
  'url', 'uri', 'hostname', 'host', 'ip', 'ipv4', 'ipv6', 'id', 'body', 'requestbody',
  'responsebody', 'token', 'accesstoken', 'refreshtoken', 'authorization', 'dsn',
  'secret', 'apikey', 'password', 'credential', 'credentials', 'database', 'databaseurl',
  'databasedsn', 'connectionstring', 'tenantid', 'companyid', 'facilityid', 'zoneid',
  'providerresponse', 'rawresponse', 'rawproviderresponse',
]);
const ACTIVE_ADAPTER_GROUPS = new Map();
let INTERRUPTED_SIGNAL = null;
const ACTIVE_RUNTIME_PATH = fs.realpathSync.native(__filename);
const ACTIVE_RUNTIME_BINDING = readBoundFile(ACTIVE_RUNTIME_PATH, {
  label: 'active staging adapter runtime', maxBytes: 1024 * 1024,
});
const ACTIVE_CORE_DEPENDENCY_PATHS = Object.freeze({
  contract: fs.realpathSync.native(require.resolve('./staging-gate-contract.cjs')),
  receiptVerifier: fs.realpathSync.native(require.resolve('./verify-staging-receipt.cjs')),
  journal: fs.realpathSync.native(require.resolve('./staging-transaction-journal.cjs')),
});

function wholeSecondUtc(nowMs = Date.now()) {
  return new Date(Math.floor(nowMs / 1000) * 1000).toISOString().replace('.000Z', 'Z');
}

function rejectForbiddenFields(value, location = '$') {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => rejectForbiddenFields(entry, `${location}[${index}]`));
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    const normalized = key.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
    invariant(!FORBIDDEN_FIELD_NAMES.has(normalized), `forbidden raw field at ${location}.${key}`);
    rejectForbiddenFields(child, `${location}.${key}`);
  }
}

function validateCleanupCounts(cleanup, label = 'cleanup') {
  invariant(hasExactKeys(cleanup, CLEANUP_COUNT_KEYS), `${label} must use the exact cleanup count schema`);
  for (const key of CLEANUP_COUNT_KEYS) {
    invariant(Number.isSafeInteger(cleanup[key]) && cleanup[key] >= 0, `${label} ${key} must be a nonnegative safe integer`);
    invariant(cleanup[key] === 0, `${label} ${key} must be zero for PASS`);
  }
  return cleanup;
}

function validateGateObservations(definition, observations, context) {
  invariant(hasExactKeys(observations, definition.observations), `${definition.slug} observations must use the exact exported schema`);
  for (const [key, value] of Object.entries(observations)) {
    if (key.endsWith('SourceSha') || key === 'releaseSha') invariant(typeof value === 'string' && /^[0-9a-f]{40}$/.test(value), `${definition.slug} observation ${key} must be lowercase 40-hex`);
    else if (key === 'scannerImageDigest' || key === 'scannerDefinitionsDigest') invariant(typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value), `${definition.slug} observation ${key} must be an image digest`);
    else if (key.endsWith('Sha256')) invariant(typeof value === 'string' && /^[0-9a-f]{64}$/.test(value), `${definition.slug} observation ${key} must be lowercase SHA-256`);
    else invariant(Number.isSafeInteger(value) && value >= 0, `${definition.slug} observation ${key} must be a nonnegative safe integer`);
  }
  invariant(context.expectations && isPlainObject(context.expectations), `${definition.slug} immutable observation expectations are missing`);
  const expected = context.expectations;
  switch (definition.key) {
    case 'backupRestore':
      invariant(observations.sourceInventorySha256 === observations.restoredInventorySha256, 'backup-restore source/restored inventories must match');
      invariant(observations.restoredFixtureCount > 0 && observations.residualFixtureCount === 0, 'backup-restore fixture counts are not semantic PASS');
      break;
    case 'failedDeploy':
      invariant(observations.baselineImageSetSha256 === observations.rollbackImageSetSha256
        && observations.baselineImageSetSha256 !== observations.candidateImageSetSha256
        && observations.baselineSourceSha === observations.rollbackSourceSha
        && observations.baselineSourceSha !== observations.candidateSourceSha
        && observations.candidateSourceSha === context.sourceSha
        && observations.baselineImageSetSha256 === expected.baselineImageSetSha256
        && observations.candidateImageSetSha256 === expected.candidateImageSetSha256
        && observations.baselineSourceSha === expected.baselineSourceSha
        && observations.failedTransactionCount === 1,
      'failed-deploy staging transaction only evidence has invalid rollback bindings');
      break;
    case 'forwardFix':
      invariant(observations.failedMigrationSha256 !== observations.repairMigrationSha256
        && observations.schemaBeforeSha256 !== observations.schemaAfterFailureSha256
        && observations.schemaAfterRepairSha256 !== observations.schemaAfterFailureSha256
        && observations.failedMigrationCount === 1 && observations.pendingMigrationCount === 0,
      'forward-fix migration observations are not semantic PASS');
      break;
    case 'redisOutage':
      invariant(observations.submittedCount > 0
        && observations.terminalCount === observations.submittedCount
        && observations.uniqueTerminalCount === observations.submittedCount
        && ['waitingCount', 'activeCount', 'delayedCount', 'failedCount', 'lostCount', 'duplicateCount'].every((key) => observations[key] === 0),
      'redis outage queue observations are not semantic PASS');
      break;
    case 'providerOutage':
      invariant(observations.mailOutageCount > 0 && observations.mailOutageCount === observations.mailRecoveryCount
        && observations.aiOutageCount > 0 && observations.aiOutageCount === observations.aiRecoveryCount
        && observations.storageOutageCount > 0 && observations.storageOutageCount === observations.storageRecoveryCount
        && observations.preexistingSignedUrlCount > 0
        && observations.signedUrlMaxTtlSeconds > 0 && observations.signedUrlMaxTtlSeconds <= 600
        && observations.signedUrlDrainDurationSeconds >= observations.signedUrlMaxTtlSeconds
        && observations.signedUrlDrainDurationSeconds <= 1_200
        && observations.signedUrlExpiredCount === observations.preexistingSignedUrlCount
        && observations.signedUrlPostExpiryDeniedCount === observations.preexistingSignedUrlCount
        && observations.scannerCleanCount > 0 && observations.scannerInfectedCount > 0
        && observations.scannerFailedCount > 0 && observations.scannerRagExcludedCount >= observations.scannerInfectedCount + observations.scannerFailedCount
        && ['mailResidualCount', 'aiResidualCount', 'storageResidualCount', 'scannerResidualCount', 'productionCredentialMatchCount'].every((key) => observations[key] === 0),
      'provider outage observations are not semantic PASS');
      invariant(observations.mailIdentitySha256 === expected.mailIdentitySha256
        && observations.aiIdentitySha256 === expected.aiIdentitySha256
        && observations.storageIdentitySha256 === expected.storageIdentitySha256
        && observations.scannerIdentitySha256 === expected.scannerIdentitySha256
        && observations.scannerImageDigest === expected.scannerImageDigest
        && observations.scannerDefinitionsDigest === expected.scannerDefinitionsDigest
        && observations.mailRestoredRouteReadbackSha256 === observations.mailRouteReadbackSha256,
      'provider observations do not bind the immutable target/image/definitions identities');
      break;
    case 'secretRotation':
      invariant(['preCurrentAcceptedCount', 'preReplacementRejectedCount', 'overlapCurrentAcceptedCount', 'overlapReplacementAcceptedCount', 'postCurrentRejectedCount', 'postReplacementAcceptedCount'].every((key) => observations[key] > 0)
        && observations.revokedFixtureResidualCount === 0, 'secret rotation observations are not semantic PASS');
      break;
    case 'sentry':
      invariant(observations.releaseSha === context.sourceSha
        && observations.sourceMapUploadSha256 === observations.sourceMapReadbackSha256
        && observations.sentryProjectSha256 === expected.sentryProjectSha256
        && observations.environmentSha256 === expected.environmentSha256
        && observations.sourceMapReadbackSha256 === expected.hiddenSourceMapSetSha256
        && observations.uploadedFileCount > 0
        && observations.deliveredEventCount > 0
        && observations.issueResidualCount === 0
        && observations.productionProjectMatchCount === 0,
      'Sentry observations are not semantic PASS');
      break;
    case 'cloudflareWaf':
      invariant(observations.baselineRulesetSha256 === observations.restoredRulesetSha256
        && observations.baselineRulesetSha256 !== observations.mutatedRulesetSha256
        && observations.productionRulesetBeforeSha256 === observations.productionRulesetAfterSha256
        && observations.challengeCount > 0 && observations.blockCount > 0 && observations.allowCount > 0
        && observations.tunnelRouteSha256 === expected.tunnelRouteSha256
        && observations.temporaryRuleCountAfter === 0, 'Cloudflare WAF observations are not semantic PASS');
      break;
    default: throw new GuardError('unknown gate observation schema');
  }
  return observations;
}

function buildContractExpectations(contract) {
  const target = contract.target;
  const baseline = contract.image.value.baseline;
  const definitions = parseCanonicalJson(contract.image.definitions, 'scanner definitions manifest');
  const sourceMaps = parseCanonicalJson(contract.image.sourceMaps, 'hidden source-map manifest');
  return Object.freeze({
    baselineImageSetSha256: sha256(canonicalBytes(baseline.images)),
    candidateImageSetSha256: sha256(canonicalBytes(contract.image.value.images)),
    baselineSourceSha: baseline.sourceSha,
    mailIdentitySha256: sha256(canonicalBytes(target.externalProviders.mail)),
    aiIdentitySha256: sha256(canonicalBytes(target.externalProviders.ai)),
    storageIdentitySha256: sha256(canonicalBytes(target.externalProviders.storage)),
    scannerIdentitySha256: sha256(canonicalBytes(target.externalProviders.scanner)),
    scannerImageDigest: contract.image.value.images.clamav,
    scannerDefinitionsDigest: definitions.definitionsDigest,
    sentryProjectSha256: sha256(canonicalBytes({
      organization: target.sentryOrganization,
      region: target.sentryRegion,
      project: target.sentryProject,
      projectId: target.sentryProjectId,
    })),
    environmentSha256: sha256(Buffer.from('staging', 'utf8')),
    hiddenSourceMapSetSha256: sourceMaps.hiddenSourceMapSetSha256,
    tunnelRouteSha256: sha256(canonicalBytes({
      hostname: target.hostname,
      targetIp: target.targetIp,
      cloudflareAccountId: target.cloudflareAccountId,
      cloudflareParentZone: target.cloudflareParentZone,
    })),
  });
}

function validateAdapterEvidence(evidence, context) {
  const {
    definition, runId, sourceSha, rehearsalManifestSha256, imageManifestSha256, credentialPolicySha256,
    adapterExecutableSha256, adapterConfigSha256, targetSha256,
  } = context;
  invariant(definition && GATE_DEFINITIONS.includes(definition), 'adapter evidence gate definition is invalid');
  rejectForbiddenFields(evidence);
  invariant(hasExactKeys(evidence, EVIDENCE_KEYS), `${definition.slug} evidence must use the exact semantic schema`);
  invariant(evidence.schemaVersion === 2 && evidence.scope === ADAPTER_SCOPE, `${definition.slug} evidence v2 schemaVersion or scope is invalid`);
  invariant(evidence.gate === definition.slug, `${definition.slug} evidence gate binding is invalid`);
  invariant(evidence.runId === runId && evidence.sourceSha === sourceSha, `${definition.slug} evidence run/source binding is invalid`);
  invariant(
    evidence.rehearsalManifestSha256 === rehearsalManifestSha256
      && evidence.imageManifestSha256 === imageManifestSha256
      && evidence.credentialPolicySha256 === credentialPolicySha256
      && evidence.adapterExecutableSha256 === adapterExecutableSha256
      && evidence.adapterConfigSha256 === adapterConfigSha256
      && evidence.targetSha256 === targetSha256,
    `${definition.slug} evidence manifest/adapter/target binding is invalid`,
  );
  invariant(
    evidence.targetDescriptorVerified === true,
    `${definition.slug} evidence did not independently verify the target descriptor`,
  );
  invariant(evidence.status === 'PASS', `${definition.slug} evidence semantic status must be PASS`);
  invariant(hasExactKeys(evidence.assertions, definition.assertions), `${definition.slug} evidence assertions must use the exact schema`);
  for (const assertion of definition.assertions) {
    invariant(evidence.assertions[assertion] === true, `${definition.slug} semantic assertion must be true: ${assertion}`);
  }
  validateGateObservations(definition, evidence.observations, context);
  validateCleanupCounts(evidence.cleanup, `${definition.slug} cleanup counts`);
  return evidence;
}

function readAndValidateEvidence(outputPath, context) {
  let binding;
  try {
    binding = readBoundFile(outputPath, {
      label: `${context.definition.slug} evidence`, maxBytes: 256 * 1024, mode: 0o600,
    });
  } catch (error) {
    if (error instanceof BlockedExternalInputError) {
      throw new GuardError(`${context.definition.slug} exited without canonical evidence`);
    }
    throw error;
  }
  const evidence = parseCanonicalJson(binding, `${context.definition.slug} evidence`);
  validateAdapterEvidence(evidence, context);
  return Object.freeze({ binding, value: evidence });
}

function fixedAdapterArguments({
  phase,
  gate,
  rehearsalManifestPath,
  configPath,
  outputPath,
  runId,
  sourceSha,
  rehearsalManifestSha256,
  imageManifestSha256,
  credentialPolicySha256,
  adapterExecutableSha256,
  adapterConfigSha256,
  targetSha256,
}) {
  invariant(phase === 'execute', 'adapter child phase must be execute');
  return [
    '--phase', phase,
    '--gate', gate,
    '--run-id', runId,
    '--source-sha', sourceSha,
    '--rehearsal-manifest-sha256', rehearsalManifestSha256,
    '--image-manifest-sha256', imageManifestSha256,
    '--credential-policy-sha256', credentialPolicySha256,
    '--adapter-executable-sha256', adapterExecutableSha256,
    '--adapter-config-sha256', adapterConfigSha256,
    '--target-sha256', targetSha256,
    '--rehearsal-manifest', rehearsalManifestPath,
    '--config', configPath,
    '--output', outputPath,
  ];
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function processGroupExists(pgid) {
  invariant(Number.isSafeInteger(pgid) && pgid > 1 && pgid !== process.pid, 'adapter process-group identity is invalid');
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    if (error?.code === 'ESRCH') return false;
    if (error?.code === 'EPERM') return true;
    throw new GuardError(`adapter process-group readback failed: ${error?.code || 'unknown'}`);
  }
}

function readProcessGroupLeaderIdentity(psBinding, pgid, {
  allowMissing = false,
  leaderUid = null,
  leaseNonce = null,
  bootstrapExecutableSha256 = null,
} = {}) {
  invariant(psBinding && Number.isSafeInteger(pgid) && pgid > 1, 'bound ps process identity request is invalid');
  reattestBoundFile(psBinding);
  const result = spawnSync(psBinding.path, [
    '-p', String(pgid), '-o', 'pid=', '-o', 'pgid=', '-o', 'uid=', '-o', 'lstart=', '-o', 'command=',
  ], {
    encoding: 'utf8',
    env: { ...MINIMAL_ENVIRONMENT },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 5_000,
  });
  reattestBoundFile(psBinding);
  if (allowMissing && result.status === 1 && result.stdout.trim() === '') return null;
  invariant(!result.error && result.status === 0 && result.stderr === '', 'bound ps process identity readback failed');
  const lines = result.stdout.trim().split('\n');
  invariant(lines.length === 1, 'bound ps process identity readback is ambiguous');
  const match = /^\s*([0-9]+)\s+([0-9]+)\s+([0-9]+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+[0-9]{1,2}\s+[0-9]{2}:[0-9]{2}:[0-9]{2}\s+[0-9]{4})\s+(.+?)\s*$/.exec(lines[0]);
  invariant(match, 'bound ps process identity readback is malformed');
  const pid = Number(match[1]);
  const observedPgid = Number(match[2]);
  const observedUid = Number(match[3]);
  const leaderStartedAt = match[4].replace(/\s+/g, ' ');
  const command = match[5];
  invariant(pid === pgid && observedPgid === pgid && leaderStartedAt.length >= 20 && leaderStartedAt.length <= 64,
    'bound ps process-group leader identity is invalid');
  if (leaderUid !== null) invariant(observedUid === leaderUid, 'process-group leader UID binding mismatch');
  if (leaseNonce !== null || bootstrapExecutableSha256 !== null) {
    invariant(typeof leaseNonce === 'string' && /^[0-9a-f]{64}$/.test(leaseNonce)
      && typeof bootstrapExecutableSha256 === 'string' && /^[0-9a-f]{64}$/.test(bootstrapExecutableSha256)
      && command.includes(` ${ACTIVE_RUNTIME_PATH} --process-group-bootstrap `)
      && command.includes(` --lease-nonce ${leaseNonce} `)
      && command.includes(` --bootstrap-sha256 ${bootstrapExecutableSha256} `),
    'process-group bootstrap executable or nonce binding mismatch');
  }
  return sha256(canonicalBytes({
    pid,
    pgid: observedPgid,
    leaderUid: observedUid,
    leaderStartedAt,
    leaseNonce,
    bootstrapExecutableSha256,
  }));
}

function assertProcessGroupLeaderIdentity(record, { allowMissing = false } = {}) {
  invariant(record && record.psBinding, 'bound process-group identity record is missing');
  const observed = readProcessGroupLeaderIdentity(record.psBinding, record.pgid, {
    allowMissing,
    leaderUid: record.leaderUid,
    leaseNonce: record.leaseNonce,
    bootstrapExecutableSha256: record.bootstrapExecutableSha256,
  });
  if (observed !== null) invariant(observed === record.leaderIdentitySha256, 'process-group leader identity mismatch');
  return observed;
}

function signalProcessGroup(record, signal) {
  invariant(
    record && !record.stableLeader && ACTIVE_ADAPTER_GROUPS.get(record.pgid) === record,
    'adapter process-group ownership is not active',
  );
  try {
    process.kill(-record.pgid, signal);
  } catch (error) {
    if (error?.code !== 'ESRCH') {
      throw new GuardError(`adapter process-group ${signal} failed: ${error?.code || 'unknown'}`);
    }
  }
}

function commandStableBootstrap(record, command) {
  invariant(record && record.stableLeader && ACTIVE_ADAPTER_GROUPS.get(record.pgid) === record,
    'stable process-group leader ownership is not active');
  invariant(['DRAIN', 'KILL', 'EXIT'].includes(command), 'stable process-group command is invalid');
  assertProcessGroupLeaderIdentity(record);
  invariant(record.child?.stdin?.writable, 'stable process-group control channel is unavailable');
  record.child.stdin.write(`${command}\n`, (error) => {
    if (error) {
      record.controlFailure ||= new GuardError(`stable process-group ${command} command failed: ${error.code || 'unknown'}`);
      record.child.stdin.destroy();
    }
  });
}

function readProcessGroupMembers(record) {
  invariant(record && record.stableLeader && record.psBinding, 'stable process-group member readback binding is invalid');
  assertProcessGroupLeaderIdentity(record);
  reattestBoundFile(record.psBinding);
  const result = spawnSync(record.psBinding.path, ['-axo', 'pid=', '-o', 'pgid=', '-o', 'uid=', '-o', 'command='], {
    encoding: 'utf8', env: { ...MINIMAL_ENVIRONMENT }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 5_000,
  });
  reattestBoundFile(record.psBinding);
  invariant(!result.error && result.status === 0 && result.stderr === '', 'bound ps process-group member readback failed');
  const members = [];
  for (const line of result.stdout.split('\n')) {
    if (!line.trim()) continue;
    const match = /^\s*([0-9]+)\s+([0-9]+)\s+([0-9]+)\s+(.+?)\s*$/.exec(line);
    invariant(match, 'bound ps process-group member readback is malformed');
    const member = { pid: Number(match[1]), pgid: Number(match[2]), uid: Number(match[3]), command: match[4] };
    if (member.pgid !== record.pgid || member.pid === record.pgid) continue;
    invariant(member.uid === record.leaderUid, 'process-group member UID binding mismatch');
    members.push(member);
  }
  return members;
}

async function waitForProcessGroupEmpty(record, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (processGroupExists(record.pgid)) {
    if (Date.now() >= deadline) return false;
    await delay(PROCESS_GROUP_POLL_MS);
  }
  return true;
}

async function drainProcessGroup(record) {
  if (record.stableLeader) {
    if (readProcessGroupMembers(record).length === 0) return;
    commandStableBootstrap(record, 'DRAIN');
    const termDeadline = Date.now() + PROCESS_GROUP_TERM_GRACE_MS;
    while (readProcessGroupMembers(record).length > 0 && Date.now() < termDeadline) await delay(PROCESS_GROUP_POLL_MS);
    if (readProcessGroupMembers(record).length === 0) return;
    commandStableBootstrap(record, 'KILL');
    const killDeadline = Date.now() + PROCESS_GROUP_KILL_GRACE_MS;
    while (processGroupExists(record.pgid) && Date.now() < killDeadline) await delay(PROCESS_GROUP_POLL_MS);
    invariant(!processGroupExists(record.pgid), 'adapter process group remained alive after bounded SIGKILL cleanup');
    return;
  }
  if (!processGroupExists(record.pgid)) return;
  signalProcessGroup(record, 'SIGTERM');
  if (await waitForProcessGroupEmpty(record, PROCESS_GROUP_TERM_GRACE_MS)) return;
  signalProcessGroup(record, 'SIGKILL');
  invariant(
    await waitForProcessGroupEmpty(record, PROCESS_GROUP_KILL_GRACE_MS),
    'adapter process group remained alive after bounded SIGKILL cleanup',
  );
}

function scheduleForcedProcessGroupKill(record) {
  if (record.forceTimer) return;
  record.forceTimer = setTimeout(() => {
    try {
      if (ACTIVE_ADAPTER_GROUPS.get(record.pgid) === record && processGroupExists(record.pgid)) {
        if (record.stableLeader) commandStableBootstrap(record, 'KILL');
        else signalProcessGroup(record, 'SIGKILL');
      }
    } catch {
      if (record.stableLeader) record.child?.stdin?.destroy();
    }
  }, PROCESS_GROUP_TERM_GRACE_MS);
}

function requestInterruption(signal) {
  const repeated = INTERRUPTED_SIGNAL !== null;
  INTERRUPTED_SIGNAL ||= signal;
  for (const record of ACTIVE_ADAPTER_GROUPS.values()) {
    try {
      if (record.stableLeader) commandStableBootstrap(record, repeated ? 'KILL' : 'DRAIN');
      else signalProcessGroup(record, repeated ? 'SIGKILL' : 'SIGTERM');
      if (!repeated) scheduleForcedProcessGroupKill(record);
    } catch {
      if (record.stableLeader) record.child?.stdin?.destroy();
    }
  }
}

function assertNotInterrupted() {
  invariant(INTERRUPTED_SIGNAL === null, `staging gate interrupted by ${INTERRUPTED_SIGNAL}`);
}

function installSignalGuards() {
  invariant(ACTIVE_ADAPTER_GROUPS.size === 0, 'adapter process-group registry is not empty at startup');
  INTERRUPTED_SIGNAL = null;
  const handlers = new Map();
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    const handler = () => requestInterruption(signal);
    handlers.set(signal, handler);
    process.on(signal, handler);
  }
  return () => {
    for (const [signal, handler] of handlers) process.removeListener(signal, handler);
    if (ACTIVE_ADAPTER_GROUPS.size === 0) INTERRUPTED_SIGNAL = null;
  };
}

function runProcessGroupBootstrap(argv) {
  const separator = argv.indexOf('--');
  invariant(separator === 8
    && argv[0] === '--node'
    && argv[2] === '--script'
    && argv[4] === '--lease-nonce'
    && argv[6] === '--bootstrap-sha256', 'process-group bootstrap argv is invalid');
  const nodePath = argv[1];
  const scriptPath = argv[3];
  const leaseNonce = argv[5];
  const bootstrapExecutableSha256 = argv[7];
  const childArguments = argv.slice(separator + 1);
  invariant(path.isAbsolute(nodePath) && path.isAbsolute(scriptPath)
    && /^[0-9a-f]{64}$/.test(leaseNonce)
    && /^[0-9a-f]{64}$/.test(bootstrapExecutableSha256)
    && childArguments.every((entry) => typeof entry === 'string' && !entry.includes('\0')),
  'process-group bootstrap execution binding is invalid');
  invariant(fs.realpathSync.native(process.execPath) === nodePath, 'process-group bootstrap Node binding is invalid');
  invariant(ACTIVE_RUNTIME_PATH === fs.realpathSync.native(__filename)
    && ACTIVE_RUNTIME_BINDING.sha256 === bootstrapExecutableSha256,
  'process-group bootstrap executable binding is invalid');
  let released = false;
  let adapter = null;
  let adapterTerminal = false;
  let control = '';
  const leaderUid = typeof process.getuid === 'function' ? process.getuid() : -1;
  invariant(Number.isSafeInteger(leaderUid) && leaderUid >= 0, 'process-group bootstrap UID is invalid');
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => {});
  const writeTerminal = (status, signal) => {
    if (adapterTerminal) return;
    adapterTerminal = true;
    fs.writeSync(4, canonicalBytes({
      schemaVersion: 1,
      scope: 'neryth-staging-process-group-terminal',
      status,
      signal,
    }));
    fs.closeSync(4);
  };
  const terminateOnLeaseLoss = () => {
    try { process.kill(-process.pid, 'SIGKILL'); } catch { process.exitCode = 70; }
  };
  const processCommand = (command) => {
    if (command === 'GO' && !released) {
      released = true;
      adapter = spawn(nodePath, [scriptPath, ...childArguments], {
        cwd: '/', detached: false, env: { ...MINIMAL_ENVIRONMENT }, shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      adapter.stdout.pipe(process.stdout, { end: false });
      adapter.stderr.pipe(process.stderr, { end: false });
      adapter.once('error', () => writeTerminal(70, null));
      adapter.once('close', (status, signal) => writeTerminal(status === null ? 70 : status, signal || null));
      return;
    }
    if (command === 'DRAIN' && released) {
      try { process.kill(-process.pid, 'SIGTERM'); } catch (error) {
        if (error?.code !== 'ESRCH') terminateOnLeaseLoss();
      }
      return;
    }
    if (command === 'KILL' && released) {
      terminateOnLeaseLoss();
      return;
    }
    if (command === 'EXIT' && adapterTerminal) {
      process.exit(0);
      return;
    }
    terminateOnLeaseLoss();
  };
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    control += chunk;
    if (control.length > 128) return terminateOnLeaseLoss();
    while (control.includes('\n')) {
      const newline = control.indexOf('\n');
      const command = control.slice(0, newline);
      control = control.slice(newline + 1);
      processCommand(command);
    }
  });
  process.stdin.once('end', terminateOnLeaseLoss);
  process.stdin.once('error', terminateOnLeaseLoss);
  process.stdin.resume();
  fs.writeSync(3, canonicalBytes({
    schemaVersion: 1,
    scope: 'neryth-staging-process-group-bootstrap',
    pgid: process.pid,
    leaderUid,
    leaseNonce,
    bootstrapExecutableSha256,
  }));
  fs.closeSync(3);
}

function spawnAdapter(options) {
  const {
    executablePath,
    runtimeExecutablePath = null,
    scriptPath = null,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = options;
  const timeoutLimit = options.managedService === true
    ? MAX_MANAGED_SERVICE_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
  invariant(Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= timeoutLimit,
    'adapter timeout is invalid');
  let args = options.arguments || fixedAdapterArguments(options);
  let spawnedExecutable = runtimeExecutablePath || executablePath;
  if (runtimeExecutablePath) {
    invariant(scriptPath === executablePath, 'bound script path must be the declared executable path');
    args = [scriptPath, ...args];
  }
  const mutationLease = options.mutationLease === true;
  let leaseNonce = null;
  let bootstrapExecutableSha256 = null;
  if (mutationLease) {
    invariant(runtimeExecutablePath && scriptPath, 'mutation lease requires a bound Node runtime and script');
    leaseNonce = randomBytes(32).toString('hex');
    bootstrapExecutableSha256 = options.bootstrapExecutableSha256 || ACTIVE_RUNTIME_BINDING.sha256;
    invariant(bootstrapExecutableSha256 === ACTIVE_RUNTIME_BINDING.sha256,
      'mutation lease bootstrap executable does not match the active runtime');
    spawnedExecutable = runtimeExecutablePath;
    args = [
      ACTIVE_RUNTIME_PATH,
      '--process-group-bootstrap',
      '--node', runtimeExecutablePath,
      '--script', scriptPath,
      '--lease-nonce', leaseNonce,
      '--bootstrap-sha256', bootstrapExecutableSha256,
      '--', ...args.slice(1),
    ];
  }
  invariant(Array.isArray(args) && args.every((entry) => typeof entry === 'string' && !entry.includes('\0')), 'fixed executable argv is invalid');
  let cancelAdapter = null;
  const completion = new Promise((resolve, reject) => {
    if (!options.allowDuringInterruption) assertNotInterrupted();
    const child = spawn(spawnedExecutable, args, {
      cwd: '/',
      detached: true,
      env: { ...MINIMAL_ENVIRONMENT },
      shell: false,
      stdio: mutationLease ? ['pipe', 'pipe', 'pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'],
    });
    if (!Number.isSafeInteger(child.pid) || child.pid <= 1 || child.pid === process.pid) {
      let reported = false;
      child.once('error', (error) => {
        reported = true;
        reject(new BlockedExternalInputError(`adapter executable could not start: ${error.code || 'spawn_failure'}`));
      });
      child.once('close', () => {
        if (!reported) reject(new GuardError('adapter did not acquire an owned process-group leader PID'));
      });
      return;
    }
    const record = {
      child,
      pgid: child.pid,
      forceTimer: undefined,
      journalRegistered: false,
      stableLeader: mutationLease,
      psBinding: options.psBinding || null,
      leaderUid: null,
      leaseNonce,
      bootstrapExecutableSha256,
      leaderIdentitySha256: null,
      controlFailure: null,
    };
    invariant(!ACTIVE_ADAPTER_GROUPS.has(record.pgid), 'adapter process-group identity was reused while active');
    ACTIVE_ADAPTER_GROUPS.set(record.pgid, record);
    let stdout = Buffer.alloc(0);
    let stderr = Buffer.alloc(0);
    let timedOut = false;
    let overflowed = false;
    let spawnFailure = null;
    let barrierPromise = Promise.resolve();
    let terminalPromise = Promise.resolve(null);
    let exitStatus = null;
    let exitSignal = null;
    let drainPromise;
    cancelAdapter = (reason = new GuardError('adapter execution was cancelled')) => {
      spawnFailure ||= reason instanceof Error ? reason : new GuardError('adapter execution was cancelled');
      try {
        if (record.stableLeader && record.leaderIdentitySha256) {
          commandStableBootstrap(record, 'DRAIN');
          scheduleForcedProcessGroupKill(record);
        } else if (record.stableLeader) {
          child.stdin.destroy();
        } else {
          signalProcessGroup(record, 'SIGTERM');
          scheduleForcedProcessGroupKill(record);
        }
      } catch {
        if (record.stableLeader) child.stdin.destroy();
      }
    };
    const assertMutationReleaseAllowed = () => {
      if (!options.allowDuringInterruption) assertNotInterrupted();
      invariant(!timedOut && !overflowed && !spawnFailure && !record.controlFailure,
        'process-group mutation lease was cancelled before release');
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      try {
        if (record.stableLeader && record.leaderIdentitySha256) commandStableBootstrap(record, 'DRAIN');
        else if (record.stableLeader) child.stdin.destroy();
        else signalProcessGroup(record, 'SIGTERM');
        if (!record.stableLeader || record.leaderIdentitySha256) scheduleForcedProcessGroupKill(record);
      } catch {
        if (record.stableLeader) child.stdin.destroy();
      }
    }, timeoutMs);
    timeout.unref?.();

    function collect(current, chunk) {
      const next = Buffer.concat([current, chunk]);
      if (next.length > MAX_PROCESS_OUTPUT_BYTES) {
        overflowed = true;
        try {
          if (record.stableLeader) commandStableBootstrap(record, 'DRAIN');
          else signalProcessGroup(record, 'SIGTERM');
          scheduleForcedProcessGroupKill(record);
        } catch {
          if (record.stableLeader) child.stdin.destroy();
        }
        return next.subarray(0, MAX_PROCESS_OUTPUT_BYTES);
      }
      return next;
    }
    child.stdout.on('data', (chunk) => { stdout = collect(stdout, chunk); });
    child.stderr.on('data', (chunk) => { stderr = collect(stderr, chunk); });
    if (mutationLease) {
      terminalPromise = new Promise((terminalResolve, terminalReject) => {
        let terminalBytes = Buffer.alloc(0);
        child.stdio[4].on('data', (chunk) => {
          terminalBytes = Buffer.concat([terminalBytes, chunk]);
          if (terminalBytes.length > 1024) terminalReject(new GuardError('process-group terminal output exceeded its byte bound'));
        });
        child.stdio[4].once('error', (error) => terminalReject(new GuardError(`process-group terminal output failed: ${error.code || 'unknown'}`)));
        child.stdio[4].once('close', () => {
          if (terminalBytes.length === 0) return terminalResolve(null);
          try {
            const terminal = JSON.parse(terminalBytes);
            invariant(terminalBytes.equals(canonicalBytes(terminal))
              && hasExactKeys(terminal, ['schemaVersion', 'scope', 'status', 'signal'])
              && terminal.schemaVersion === 1
              && terminal.scope === 'neryth-staging-process-group-terminal'
              && Number.isSafeInteger(terminal.status) && terminal.status >= 0 && terminal.status <= 255
              && (terminal.signal === null || /^SIG[A-Z0-9]+$/.test(terminal.signal)),
            'process-group terminal binding is invalid');
            terminalResolve(terminal);
          } catch (error) {
            terminalReject(error);
          }
        });
      });
      barrierPromise = new Promise((barrierResolve, barrierReject) => {
        let control = Buffer.alloc(0);
        child.stdio[3].on('data', (chunk) => {
          control = Buffer.concat([control, chunk]);
          if (control.length > 1024) barrierReject(new GuardError('process-group bootstrap control output exceeded its byte bound'));
        });
        child.stdio[3].once('error', (error) => barrierReject(new GuardError(`process-group bootstrap control failed: ${error.code || 'unknown'}`)));
        child.stdio[3].once('close', () => {
          try {
            const ready = JSON.parse(control);
            invariant(control.equals(canonicalBytes(ready))
              && hasExactKeys(ready, [
                'schemaVersion', 'scope', 'pgid', 'leaderUid', 'leaseNonce', 'bootstrapExecutableSha256',
              ])
              && ready.schemaVersion === 1
              && ready.scope === 'neryth-staging-process-group-bootstrap'
              && ready.pgid === record.pgid
              && Number.isSafeInteger(ready.leaderUid) && ready.leaderUid >= 0
              && ready.leaseNonce === record.leaseNonce
              && ready.bootstrapExecutableSha256 === record.bootstrapExecutableSha256,
            'process-group bootstrap READY binding is invalid');
            record.leaderUid = ready.leaderUid;
            record.leaderIdentitySha256 = readProcessGroupLeaderIdentity(options.psBinding, record.pgid, {
              leaderUid: record.leaderUid,
              leaseNonce: record.leaseNonce,
              bootstrapExecutableSha256: record.bootstrapExecutableSha256,
            });
            assertMutationReleaseAllowed();
            if (options.journalController) {
              options.journalController.binding = options.journalController.reload();
              record.journalEntry = {
                pgid: record.pgid,
                leaderUid: record.leaderUid,
                leaseNonce: record.leaseNonce,
                bootstrapExecutableSha256: record.bootstrapExecutableSha256,
                leaderIdentitySha256: record.leaderIdentitySha256,
                adapterExecutableSha256: options.adapterExecutableSha256,
              };
              options.journalController.binding = appendProcessGroup(options.journalController.binding, {
                ...record.journalEntry,
              });
              record.journalRegistered = true;
            }
            assertMutationReleaseAllowed();
            child.stdin.write('GO\n', (error) => {
              if (error) barrierReject(new GuardError(`process-group mutation lease release failed: ${error.code || 'unknown'}`));
              else barrierResolve();
            });
          } catch (error) {
            barrierReject(error);
          }
        });
      });
      barrierPromise.catch((error) => {
        spawnFailure ||= error;
        child.stdin.destroy();
      });
      terminalPromise.then((terminal) => {
        if (!terminal) return;
        exitStatus = terminal.status;
        exitSignal = terminal.signal;
        drainPromise = (async () => {
          await drainProcessGroup(record);
          if (processGroupExists(record.pgid)) commandStableBootstrap(record, 'EXIT');
        })();
        drainPromise.catch((error) => {
          spawnFailure ||= error;
          try { commandStableBootstrap(record, 'KILL'); } catch { child.stdin.destroy(); }
        });
      }).catch((error) => {
        spawnFailure ||= error;
        child.stdin.destroy();
      });
    }
    child.once('error', (error) => {
      clearTimeout(timeout);
      spawnFailure = new BlockedExternalInputError(`adapter executable could not start: ${error.code || 'spawn_failure'}`);
      try {
        if (record.stableLeader && record.leaderIdentitySha256) commandStableBootstrap(record, 'KILL');
        else if (!record.stableLeader) signalProcessGroup(record, 'SIGTERM');
        else child.stdin.destroy();
        scheduleForcedProcessGroupKill(record);
      } catch {
        if (record.stableLeader) child.stdin.destroy();
      }
    });
    child.once('exit', (status, signal) => {
      if (exitStatus === null) exitStatus = status;
      if (exitSignal === null) exitSignal = signal;
      if (!record.stableLeader) {
        drainPromise = drainProcessGroup(record);
        drainPromise.catch(() => {});
      }
    });
    child.once('close', async () => {
      clearTimeout(timeout);
      clearTimeout(record.forceTimer);
      try {
        await barrierPromise;
        await terminalPromise;
        await (drainPromise || drainProcessGroup(record));
        invariant(!processGroupExists(record.pgid), 'adapter process-group cleanup readback is not empty');
        if (record.journalRegistered) {
          options.journalController.binding = options.journalController.reload();
          const matches = options.journalController.binding.value.resources.processGroups.filter((entry) => entry.pgid === record.pgid);
          invariant(matches.length === 1
            && Object.keys(record.journalEntry).every((key) => matches[0][key] === record.journalEntry[key]),
          'adapter process-group journal entry changed before retirement');
          options.journalController.binding = removeProcessGroup(options.journalController.binding, record.pgid);
          record.journalRegistered = false;
        }
        if (!options.allowDuringInterruption) assertNotInterrupted();
        if (spawnFailure) throw spawnFailure;
        if (record.controlFailure) throw record.controlFailure;
        if (overflowed) throw new GuardError('adapter output exceeded its byte bound');
        resolve(Object.freeze({
          status: exitStatus,
          signal: exitSignal,
          timedOut,
          stdout: stdout.toString('utf8'),
          stderr: stderr.toString('utf8'),
        }));
      } catch (error) {
        reject(error);
      } finally {
        child.stdin?.destroy();
        ACTIVE_ADAPTER_GROUPS.delete(record.pgid);
      }
    });
  });
  Object.defineProperty(completion, 'cancel', {
    configurable: false,
    enumerable: false,
    writable: false,
    value: (reason) => {
      invariant(typeof cancelAdapter === 'function', 'adapter cancellation handle is unavailable');
      cancelAdapter(reason);
    },
  });
  return completion;
}

function fixedLifecycleArguments(contract, phase) {
  return [
    '--phase', phase,
    '--run-id', contract.manifest.value.run.id,
    '--source-sha', contract.manifest.value.source.sha,
    '--rehearsal-manifest-sha256', contract.manifest.sha256,
    '--target-sha256', contract.targetSha256,
    '--rehearsal-manifest', contract.manifest.path,
    '--journal', contract.lifecycle.journalPath,
    '--cleanup-evidence', contract.lifecycle.cleanupEvidencePath,
    '--config', contract.lifecycle.config.path,
    '--lifecycle-executable-sha256', contract.lifecycle.executable.sha256,
    '--lifecycle-config-sha256', contract.lifecycle.config.sha256,
  ];
}

function fixedConnectorArguments(contract) {
  return [
    '--run-id', contract.manifest.value.run.id,
    '--source-sha', contract.manifest.value.source.sha,
    '--rehearsal-manifest-sha256', contract.manifest.sha256,
    '--target-sha256', contract.targetSha256,
    '--rehearsal-manifest', contract.manifest.path,
    '--journal', contract.lifecycle.journalPath,
    '--supervisor-executable-sha256', contract.runtime.connectorSupervisor.sha256,
  ];
}

function validateConnectorReady(contract) {
  const connector = contract.runtime.executionConfig.value.cloudflaredConnector;
  const binding = readBoundFile(connector.readyFilePath, {
    label: 'cloudflared readiness artifact', maxBytes: 64 * 1024, mode: 0o600,
  });
  const value = parseCanonicalJson(binding, 'cloudflared readiness artifact');
  invariant(hasExactKeys(value, [
    'schemaVersion', 'scope', 'runId', 'sourceSha', 'targetSha256', 'tunnelId',
    'hostname', 'origin', 'metricsPort', 'metricsSha256', 'publicHealthSha256',
  ]) && value.schemaVersion === 1 && value.scope === 'neryth-cloudflared-connector-ready'
    && value.runId === contract.manifest.value.run.id
    && value.sourceSha === contract.manifest.value.source.sha
    && value.targetSha256 === contract.targetSha256
    && value.tunnelId === connector.tunnelId && value.hostname === connector.hostname
    && value.origin === connector.origin && value.metricsPort === connector.metricsPort
    && /^[0-9a-f]{64}$/.test(value.metricsSha256)
    && /^[0-9a-f]{64}$/.test(value.publicHealthSha256),
  'cloudflared readiness artifact binding is invalid');
  return Object.freeze({ ...binding, value });
}

function isPendingConnectorReadiness(error, readyFilePath) {
  return error instanceof BlockedExternalInputError
    && error.message === 'cloudflared readiness artifact is missing'
    && !fs.existsSync(readyFilePath);
}

function startCloudflaredConnector(contract, journalController) {
  const connector = contract.runtime.executionConfig.value.cloudflaredConnector;
  reattestBoundFile(contract.runtime.connectorSupervisor);
  reattestBoundFile(contract.runtime.tools.cloudflared);
  const terminalState = { settled: false, result: null, error: null };
  const terminalPromise = spawnAdapter({
    executablePath: contract.runtime.connectorSupervisor.path,
    runtimeExecutablePath: contract.runtime.node.path,
    scriptPath: contract.runtime.connectorSupervisor.path,
    arguments: fixedConnectorArguments(contract),
    timeoutMs: connector.maxLifetimeSeconds * 1_000,
    managedService: true,
    mutationLease: true,
    psBinding: contract.runtime.tools.ps,
    bootstrapExecutableSha256: contract.runtime.sharedCore.sha256,
    journalController,
    adapterExecutableSha256: contract.runtime.connectorSupervisor.sha256,
  });
  terminalPromise.then((result) => {
    terminalState.settled = true; terminalState.result = result;
  }, (error) => {
    terminalState.settled = true; terminalState.error = error;
  });
  const lease = {
    ready: null,
    terminalPromise,
    terminalState,
    pgid: null,
    startupError: null,
    readinessPromise: null,
  };
  lease.readinessPromise = (async () => {
    const deadline = Date.now() + 150_000;
    while (Date.now() <= deadline) {
      if (terminalState.error) throw terminalState.error;
      if (terminalState.result) {
        throw new GuardError(`cloudflared supervisor exited before readiness (status=${terminalState.result.status})`);
      }
      try {
        const ready = validateConnectorReady(contract);
        journalController.binding = journalController.reload();
        const groups = journalController.binding.value.resources.processGroups.filter((entry) => (
          entry.adapterExecutableSha256 === contract.runtime.connectorSupervisor.sha256
        ));
        invariant(groups.length === 1,
          `cloudflared supervisor process-group lease is not exact (count=${groups.length})`);
        reattestBoundFile(contract.runtime.connectorSupervisor);
        reattestBoundFile(contract.runtime.tools.cloudflared);
        lease.ready = ready;
        lease.pgid = groups[0].pgid;
        return lease;
      } catch (error) {
        if (!isPendingConnectorReadiness(error, connector.readyFilePath)) throw error;
      }
      await delay(250);
    }
    throw new GuardError('cloudflared supervisor readiness artifact was not published within its bound deadline');
  })().catch(async (error) => {
    lease.startupError = error;
    terminalPromise.cancel(error);
    await Promise.allSettled([terminalPromise]);
    throw error;
  });
  return Object.seal(lease);
}

function assertConnectorAlive(connector) {
  invariant(connector && !connector.terminalState.settled,
    'cloudflared connector exited while staging gates were active');
}

async function stopCloudflaredConnector(contract, connector) {
  if (!connector) return null;
  if (connector.startupError) {
    connector.terminalPromise.cancel(connector.startupError);
    await Promise.allSettled([connector.terminalPromise]);
    return null;
  }
  const record = ACTIVE_ADAPTER_GROUPS.get(connector.pgid);
  if (record) {
    invariant(record.journalEntry?.adapterExecutableSha256 === contract.runtime.connectorSupervisor.sha256,
      'cloudflared supervisor process-group identity changed before drain');
    commandStableBootstrap(record, 'DRAIN');
  }
  const result = await connector.terminalPromise;
  invariant(!result.timedOut && result.status === 0 && result.signal === null && result.stderr === '',
    'cloudflared supervisor did not shut down cleanly');
  let value;
  try { value = JSON.parse(result.stdout); } catch {
    throw new GuardError('cloudflared supervisor result JSON is invalid');
  }
  invariant(Buffer.from(result.stdout).equals(canonicalBytes(value))
    && hasExactKeys(value, [
      'schemaVersion', 'scope', 'status', 'runId', 'sourceSha', 'targetSha256',
      'metricsSha256', 'publicHealthSha256',
    ]) && value.schemaVersion === 1 && value.scope === 'neryth-cloudflared-supervisor-result'
    && value.status === 'PASS' && value.runId === contract.manifest.value.run.id
    && value.sourceSha === contract.manifest.value.source.sha
    && value.targetSha256 === contract.targetSha256
    && value.metricsSha256 === connector.ready.value.metricsSha256
    && value.publicHealthSha256 === connector.ready.value.publicHealthSha256,
  'cloudflared supervisor result binding is invalid');
  const runtimeConnector = contract.runtime.executionConfig.value.cloudflaredConnector;
  assertPathAbsent(runtimeConnector.tokenFilePath, 'retired cloudflared token');
  assertPathAbsent(runtimeConnector.readyFilePath, 'retired cloudflared readiness artifact');
  return value;
}

async function raceAdapterWithConnector(adapterPromise, connector, gate) {
  const connectorFailure = connector.terminalPromise.then((terminal) => {
    throw new GuardError(`cloudflared connector exited during ${gate} (status=${terminal.status})`);
  }, (error) => {
    throw new GuardError(`cloudflared connector failed during ${gate}: ${error.message}`);
  });
  try {
    return await Promise.race([adapterPromise, connectorFailure]);
  } catch (error) {
    adapterPromise.cancel(error);
    await Promise.allSettled([adapterPromise]);
    throw error;
  }
}

function lifecycleContext(contract, phase) {
  return {
    schemaVersion: 1,
    scope: 'neryth-production-like-staging-lifecycle-result',
    phase,
    runId: contract.manifest.value.run.id,
    sourceSha: contract.manifest.value.source.sha,
    rehearsalManifestSha256: contract.manifest.sha256,
    targetSha256: contract.targetSha256,
  };
}

function validateLifecycleResult(stdout, contract, phase, expectedStatus) {
  invariant(['provision', 'recover', 'finalize'].includes(phase), 'lifecycle child phase must be mutating');
  let value;
  try { value = JSON.parse(stdout); } catch { throw new GuardError(`lifecycle ${phase} result JSON is invalid`); }
  invariant(Buffer.from(stdout).equals(canonicalBytes(value)), `lifecycle ${phase} result must be canonical JSON`);
  const resultKeys = [
    'schemaVersion', 'scope', 'phase', 'runId', 'sourceSha',
    'rehearsalManifestSha256', 'targetSha256', 'status', 'mutationPerformed', 'counts',
  ];
  if (phase === 'recover' || phase === 'finalize') resultKeys.splice(resultKeys.length - 1, 0, 'beforeInventorySha256', 'afterInventorySha256');
  invariant(hasExactKeys(value, resultKeys), `lifecycle ${phase} result must use the exact schema`);
  const expected = lifecycleContext(contract, phase);
  for (const key of Object.keys(expected)) invariant(value[key] === expected[key], `lifecycle ${phase} ${key} binding is invalid`);
  invariant(value.status === expectedStatus, `lifecycle ${phase} status is invalid`);
  invariant(value.mutationPerformed === true, `lifecycle ${phase} mutation claim is invalid`);
  invariant(hasExactKeys(value.counts, CLEANUP_COUNT_KEYS), `lifecycle ${phase} counts must use the exact schema`);
  for (const key of CLEANUP_COUNT_KEYS) invariant(Number.isSafeInteger(value.counts[key]) && value.counts[key] >= 0, `lifecycle ${phase} ${key} count is invalid`);
  if (phase === 'recover' || phase === 'finalize') validateCleanupCounts(value.counts, `lifecycle ${phase} global counts`);
  if (phase === 'recover' || phase === 'finalize') invariant(/^[0-9a-f]{64}$/.test(value.beforeInventorySha256)
    && value.beforeInventorySha256 === value.afterInventorySha256, `lifecycle ${phase} inventory restoration is invalid`);
  return value;
}

async function runLifecyclePhase(contract, phase, { allowDuringInterruption = false, journalController = null } = {}) {
  invariant(['provision', 'recover', 'finalize'].includes(phase) && journalController, 'lifecycle child requires a mutating phase and durable journal controller');
  reattestBoundFile(contract.runtime.node);
  reattestBoundFile(contract.lifecycle.executable);
  reattestBoundFile(contract.lifecycle.config);
  for (const dependency of contract.lifecycle.dependencies) reattestBoundFile(dependency);
  const result = await spawnAdapter({
    executablePath: contract.lifecycle.executable.path,
    runtimeExecutablePath: contract.runtime.node.path,
    scriptPath: contract.lifecycle.executable.path,
    arguments: fixedLifecycleArguments(contract, phase),
    timeoutMs: DEFAULT_TIMEOUT_MS,
    allowDuringInterruption,
    mutationLease: true,
    psBinding: contract.runtime.tools.ps,
    bootstrapExecutableSha256: contract.runtime.sharedCore.sha256,
    journalController,
    adapterExecutableSha256: contract.lifecycle.executable.sha256,
  });
  reattestBoundFile(contract.lifecycle.executable);
  reattestBoundFile(contract.runtime.node);
  reattestBoundFile(contract.lifecycle.config);
  for (const dependency of contract.lifecycle.dependencies) reattestBoundFile(dependency);
  if (result.timedOut) throw new GuardError(`lifecycle ${phase} timed out and its process group was terminated`);
  if (result.status === 78) throw new BlockedExternalInputError(`lifecycle ${phase} reported BLOCKED_EXTERNAL_INPUT`);
  if (result.status !== 0 || result.stderr !== '') {
    throw new GuardError(`lifecycle ${phase} failed (status=${result.status} signal=${result.signal || 'none'} stderrSha256=${sha256(Buffer.from(result.stderr))})`);
  }
  return validateLifecycleResult(result.stdout, contract, phase, 'PASS');
}

function journalContext(contract) {
  return {
    runId: contract.manifest.value.run.id,
    sourceSha: contract.manifest.value.source.sha,
    rehearsalManifestSha256: contract.manifest.sha256,
    targetSha256: contract.targetSha256,
  };
}

function readCurrentTransactionJournal(contract) {
  try {
    return readTransactionJournal(contract.lifecycle.journalPath, journalContext(contract), { finalized: true });
  } catch {
    return readTransactionJournal(contract.lifecycle.journalPath, journalContext(contract));
  }
}

function createJournalController(contract, binding = null) {
  return {
    binding,
    reload: () => readCurrentTransactionJournal(contract),
  };
}

function assertJournalExcludesCredentials(journal, contract) {
  for (const input of (contract.adapters || []).flatMap((adapter) => adapter.inputs)) {
    const base64 = Buffer.from(input.binding.value.secretMaterialBase64, 'utf8');
    const decoded = Buffer.from(input.binding.value.secretMaterialBase64, 'base64');
    const escaped = Buffer.from(JSON.stringify(decoded.toString('utf8')).slice(1, -1), 'utf8');
    invariant(!journal.bytes.includes(base64) && !journal.bytes.includes(decoded) && !journal.bytes.includes(escaped), 'transaction journal contains bound credential material');
  }
}

async function recoverJournalProcessGroups(contract, journal) {
  let current = journal;
  for (const entry of [...current.value.resources.processGroups]) {
    const identityOptions = {
      allowMissing: true,
      leaderUid: entry.leaderUid,
      leaseNonce: entry.leaseNonce,
      bootstrapExecutableSha256: entry.bootstrapExecutableSha256,
    };
    let observedIdentity = readProcessGroupLeaderIdentity(contract.runtime.tools.ps, entry.pgid, identityOptions);
    if (observedIdentity === null) {
      invariant(!processGroupExists(entry.pgid), 'recovery found a live process group without its bound leader identity');
    } else {
      invariant(observedIdentity === entry.leaderIdentitySha256, 'recovery process-group leader identity mismatch');
      const deadline = Date.now() + PROCESS_GROUP_KILL_GRACE_MS;
      while (observedIdentity !== null && Date.now() < deadline) {
        await delay(PROCESS_GROUP_POLL_MS);
        observedIdentity = readProcessGroupLeaderIdentity(contract.runtime.tools.ps, entry.pgid, identityOptions);
        if (observedIdentity !== null) invariant(observedIdentity === entry.leaderIdentitySha256,
          'recovery process-group leader identity changed while waiting for lease EOF cleanup');
      }
      invariant(observedIdentity === null && !processGroupExists(entry.pgid),
        'owned process-group leader did not self-clean after parent lease EOF; manual recovery is required');
    }
    current = removeProcessGroup(current, entry.pgid);
  }
  return current;
}

async function recoverStagingTransaction(contract) {
  const hasJournal = contract.lifecycle.journalState === 'existing';
  const hasCleanup = contract.lifecycle.cleanupState === 'existing';
  if (!hasJournal && !hasCleanup) return null;
  if (!hasJournal && hasCleanup) {
    const cleanup = readBoundFile(contract.lifecycle.cleanupEvidencePath, { label: 'orphan recovery cleanup evidence', maxBytes: 256 * 1024, mode: 0o600 });
    const validated = validateCleanupEvidence(cleanup, contract, null);
    removeBoundPrivateFile(validated, 'orphan recovery cleanup evidence');
    assertPathAbsent(contract.lifecycle.journalPath, 'retired recovery journal');
    assertPathAbsent(contract.lifecycle.cleanupEvidencePath, 'retired recovery cleanup evidence');
    return true;
  }
  let finalJournal = null;
  try { finalJournal = readTransactionJournal(contract.lifecycle.journalPath, journalContext(contract), { finalized: true }); } catch { /* pending is validated below */ }
  if (finalJournal) {
    assertJournalExcludesCredentials(finalJournal, contract);
    if (!hasCleanup) {
      const controller = createJournalController(contract, finalJournal);
      const result = await runLifecyclePhase(contract, 'recover', { journalController: controller });
      finalJournal = publishFinalJournalAndCleanup(contract, controller.binding, result).journal;
      assertJournalExcludesCredentials(finalJournal, contract);
    }
    const cleanup = readBoundFile(contract.lifecycle.cleanupEvidencePath, { label: 'finalized recovery cleanup evidence', maxBytes: 256 * 1024, mode: 0o600 });
    const validated = validateCleanupEvidence(cleanup, contract, finalJournal.sha256);
    removeBoundPrivateFile(finalJournal, 'recovered final transaction journal');
    removeBoundPrivateFile(validated, 'finalized recovery cleanup evidence');
    assertPathAbsent(contract.lifecycle.journalPath, 'retired recovery journal');
    assertPathAbsent(contract.lifecycle.cleanupEvidencePath, 'retired recovery cleanup evidence');
    return true;
  }
  invariant(!hasCleanup, 'pending transaction journal must not have cleanup evidence');
  let pending = readTransactionJournal(contract.lifecycle.journalPath, journalContext(contract));
  assertJournalExcludesCredentials(pending, contract);
  pending = await recoverJournalProcessGroups(contract, pending);
  const controller = createJournalController(contract, pending);
  const result = await runLifecyclePhase(contract, 'recover', { journalController: controller });
  finalJournal = publishFinalJournalAndCleanup(contract, controller.binding, result).journal;
  assertJournalExcludesCredentials(finalJournal, contract);
  const cleanup = readBoundFile(contract.lifecycle.cleanupEvidencePath, { label: 'recovery cleanup evidence', maxBytes: 256 * 1024, mode: 0o600 });
  const validated = validateCleanupEvidence(cleanup, contract, finalJournal.sha256);
  removeBoundPrivateFile(finalJournal, 'recovered final transaction journal');
  removeBoundPrivateFile(validated, 'recovery cleanup evidence');
  assertPathAbsent(contract.lifecycle.journalPath, 'retired recovery journal');
  assertPathAbsent(contract.lifecycle.cleanupEvidencePath, 'retired recovery cleanup evidence');
  return true;
}

async function provisionStagingTransaction(contract, onJournalCreated = () => {}) {
  const created = createPendingJournal(contract, 'provisioning');
  onJournalCreated(created);
  await runLifecyclePhase(contract, 'provision', { journalController: createJournalController(contract, created) });
  const journal = readTransactionJournal(contract.lifecycle.journalPath, {
    runId: contract.manifest.value.run.id,
    sourceSha: contract.manifest.value.source.sha,
    rehearsalManifestSha256: contract.manifest.sha256,
    targetSha256: contract.targetSha256,
  });
  assertJournalExcludesCredentials(journal, contract);
  return journal;
}

function validateCleanupEvidence(binding, contract, journalSha256) {
  const value = parseCanonicalJson(binding, 'staging cleanup evidence');
  invariant(hasExactKeys(value, [
    'schemaVersion', 'scope', 'runId', 'sourceSha', 'rehearsalManifestSha256',
    'targetSha256', 'journalSha256', 'beforeInventorySha256', 'afterInventorySha256', 'counts',
  ]), 'cleanup evidence must use the exact v1 schema');
  invariant(value.schemaVersion === 1
    && value.scope === 'neryth-production-like-staging-cleanup-evidence'
    && value.runId === contract.manifest.value.run.id
    && value.sourceSha === contract.manifest.value.source.sha
    && value.rehearsalManifestSha256 === contract.manifest.sha256
    && value.targetSha256 === contract.targetSha256
    && /^[0-9a-f]{64}$/.test(value.journalSha256)
    && (journalSha256 === null || value.journalSha256 === journalSha256)
    && /^[0-9a-f]{64}$/.test(value.beforeInventorySha256)
    && /^[0-9a-f]{64}$/.test(value.afterInventorySha256)
    && value.beforeInventorySha256 === value.afterInventorySha256, 'cleanup evidence bindings or restored inventory equality are invalid');
  validateCleanupCounts(value.counts, 'cleanup evidence counts');
  return Object.freeze({ ...binding, value });
}

function publishFinalJournalAndCleanup(contract, journal, lifecycleResult) {
  invariant(Object.values(journal.value.resources).every((entries) => entries.length === 0),
    'lifecycle cleanup left durable journal resources before final publication');
  const finalValue = {
    ...journal.value,
    phase: 'finalized',
    status: 'cleanup-verified',
  };
  const finalJournal = replaceBoundPrivateJson(journal, finalValue, 'final staging transaction journal');
  const cleanupValue = {
    schemaVersion: 1,
    scope: 'neryth-production-like-staging-cleanup-evidence',
    runId: contract.manifest.value.run.id,
    sourceSha: contract.manifest.value.source.sha,
    rehearsalManifestSha256: contract.manifest.sha256,
    targetSha256: contract.targetSha256,
    journalSha256: finalJournal.sha256,
    beforeInventorySha256: lifecycleResult.beforeInventorySha256,
    afterInventorySha256: lifecycleResult.afterInventorySha256,
    counts: { ...lifecycleResult.counts },
  };
  const cleanup = writeExclusivePrivateFile(contract.lifecycle.cleanupEvidencePath, canonicalBytes(cleanupValue), 'staging cleanup evidence');
  return Object.freeze({
    journal: Object.freeze({ ...finalJournal, value: finalValue }),
    cleanup: Object.freeze({ ...cleanup, value: cleanupValue }),
  });
}

async function finalizeStagingTransaction(contract, { allowDuringInterruption = false } = {}) {
  const pending = readTransactionJournal(contract.lifecycle.journalPath, {
    runId: contract.manifest.value.run.id,
    sourceSha: contract.manifest.value.source.sha,
    rehearsalManifestSha256: contract.manifest.sha256,
    targetSha256: contract.targetSha256,
  });
  const controller = createJournalController(contract, pending);
  const result = await runLifecyclePhase(contract, 'finalize', {
    allowDuringInterruption,
    journalController: controller,
  });
  const published = publishFinalJournalAndCleanup(contract, controller.binding, result);
  const finalJournal = published.journal;
  assertJournalExcludesCredentials(finalJournal, contract);
  const validated = validateCleanupEvidence(published.cleanup, contract, finalJournal.sha256);
  removeBoundPrivateFile(finalJournal, 'finalized staging transaction journal');
  return validated;
}

function assertGlobalEphemeralResourcesZero(cleanupEvidence) {
  return validateCleanupCounts(cleanupEvidence.value.counts, 'global cleanup evidence counts');
}

function reattestFinalInputs(contract, evidence, cleanupEvidence) {
  for (const binding of contract.bindings) reattestBoundFile(binding);
  for (const item of evidence) reattestBoundFile(item.binding);
  reattestBoundFile(cleanupEvidence);
}

function assertGitState(projectRoot, expectedSha, gitBinding) {
  const canonicalRoot = fs.realpathSync.native(projectRoot);
  invariant(canonicalRoot === projectRoot, 'project root must be canonical');
  invariant(gitBinding, 'bound Git tool is required');
  const git = gitBinding.path;
  let top;
  let head;
  let status;
  try {
    reattestBoundFile(gitBinding);
    top = execFileSync(git, ['-C', projectRoot, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8', env: { ...GIT_ENVIRONMENT }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 5_000,
    }).trim();
    reattestBoundFile(gitBinding);
    head = execFileSync(git, ['-C', projectRoot, 'rev-parse', 'HEAD'], {
      encoding: 'utf8', env: { ...GIT_ENVIRONMENT }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 5_000,
    }).trim();
    reattestBoundFile(gitBinding);
    status = execFileSync(git, ['-C', projectRoot, 'status', '--porcelain=v1', '--untracked-files=all'], {
      encoding: 'utf8', env: { ...GIT_ENVIRONMENT }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000,
    });
  } catch {
    throw new GuardError('Git worktree attestation failed');
  }
  reattestBoundFile(gitBinding);
  invariant(fs.realpathSync.native(top) === canonicalRoot, 'project root must be the Git worktree top-level');
  invariant(head === expectedSha, 'current HEAD does not match the exact expected SHA');
  invariant(status === '', 'staging execution requires a clean tracked and untracked worktree');
  return Object.freeze({ git, head, root: canonicalRoot });
}

function assertTrustedSigningKey(binding, sshKeygenBinding) {
  invariant(sshKeygenBinding, 'bound ssh-keygen tool is required');
  reattestBoundFile(sshKeygenBinding);
  const keygen = sshKeygenBinding.path;
  const result = spawnSync(keygen, ['-y', '-f', binding.path], {
    encoding: 'utf8',
    env: { ...MINIMAL_ENVIRONMENT },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 5_000,
  });
  if (result.error || result.status !== 0 || !/^ssh-ed25519 [A-Za-z0-9+/]+={0,2}(?: [^\r\n]+)?\n?$/.test(result.stdout)) {
    throw new BlockedExternalInputError('trusted Ed25519 staging receipt signing key is unavailable');
  }
  reattestBoundFile(sshKeygenBinding);
  reattestBoundFile(binding);
  return keygen;
}

function buildReceipt({ contract, evidence, cleanupEvidence, startedAt, completedAt }) {
  invariant(Array.isArray(evidence) && evidence.length === GATE_DEFINITIONS.length, 'receipt requires all eight semantic gate results');
  invariant(cleanupEvidence && cleanupEvidence.value, 'receipt requires bound lifecycle cleanup evidence');
  const expectations = buildContractExpectations(contract);
  const gates = {};
  for (let index = 0; index < GATE_DEFINITIONS.length; index += 1) {
    const definition = GATE_DEFINITIONS[index];
    const adapter = contract.adapters[index];
    const item = evidence[index];
    validateAdapterEvidence(item.value, {
      definition,
      runId: contract.manifest.value.run.id,
      sourceSha: contract.manifest.value.source.sha,
      rehearsalManifestSha256: contract.manifest.sha256,
      imageManifestSha256: contract.image.sha256,
      credentialPolicySha256: contract.credentialPolicy.sha256,
      adapterExecutableSha256: adapter.executable.sha256,
      adapterConfigSha256: adapter.config.sha256,
      targetSha256: contract.targetSha256,
      expectations,
    });
    gates[definition.key] = { status: 'PASS', evidenceSha256: item.binding.sha256 };
  }
  const receipt = {
    schemaVersion: 2,
    scope: SCOPE,
    runId: contract.manifest.value.run.id,
    target: {
      environment: 'staging',
      hostnameSha256: sha256(Buffer.from(contract.target.hostname, 'utf8')),
      composeProject: contract.target.composeProject,
    },
    sourceSha: contract.manifest.value.source.sha,
    imageManifestSha256: contract.image.sha256,
    definitionsManifestSha256: contract.image.definitions.sha256,
    credentialPolicySha256: contract.credentialPolicy.sha256,
    rehearsalManifestSha256: contract.manifest.sha256,
    approvalSha256: contract.approval.sha256,
    startedAt,
    completedAt,
    gates,
    cleanupEvidenceSha256: cleanupEvidence.sha256,
    journalSha256: cleanupEvidence.value.journalSha256,
    beforeInventorySha256: cleanupEvidence.value.beforeInventorySha256,
    afterInventorySha256: cleanupEvidence.value.afterInventorySha256,
    cleanup: { ...cleanupEvidence.value.counts },
    releaseAllowed: false,
    externalGates: {
      ownerReleaseApproval: { status: 'REQUIRED' },
      mobileRelease: { status: 'FROZEN_EXTERNAL' },
    },
    overall: 'PASS',
  };
  invariant(hasExactKeys(receipt, RECEIPT_KEYS), 'assembled receipt schema is invalid');
  const bytes = canonicalBytes(receipt);
  validateStagingReceipt({
    receiptBytes: bytes,
    approvalBytes: contract.approval.bytes,
    rehearsalManifestBytes: contract.manifest.bytes,
    applicationConfigBytes: contract.runtime.applicationConfig.bytes,
    imageManifestBytes: contract.image.bytes,
    definitionsManifestBytes: contract.image.definitions.bytes,
    definitionsArtifactPath: contract.image.definitionsArtifact.path,
    definitionsArtifactBytes: contract.image.definitionsArtifact.bytes,
    cleanupEvidenceBytes: cleanupEvidence.bytes,
    executionContract: contract,
    expectedSha: receipt.sourceSha,
    nowMs: Date.parse(completedAt),
  });
  return Object.freeze({ value: receipt, bytes });
}

function verifyReceiptSignatureBytes(bytes, signature, signingBinding, sshKeygenBinding, {
  allowedSignersBinding,
  signerIdentity,
  verificationDirectory,
} = {}) {
  invariant(allowedSignersBinding && typeof signerIdentity === 'string'
    && typeof verificationDirectory === 'string',
  'receipt signature verification requires the bound trust root, identity and private directory');
  assertPrivateDirectory(verificationDirectory, 'receipt signature verification directory');
  const keygen = assertTrustedSigningKey(signingBinding, sshKeygenBinding);
  reattestBoundFile(allowedSignersBinding);
  const publicKeyResult = spawnSync(keygen, ['-y', '-f', signingBinding.path], {
    encoding: 'utf8',
    env: { ...MINIMAL_ENVIRONMENT },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 5_000,
  });
  invariant(!publicKeyResult.error && publicKeyResult.status === 0
    && /^ssh-ed25519 [A-Za-z0-9+/]+={0,2}(?: [^\r\n]+)?\n?$/.test(publicKeyResult.stdout),
  'bound staging receipt signing key public identity is unavailable');
  reattestBoundFile(sshKeygenBinding);
  reattestBoundFile(signingBinding);
  reattestBoundFile(allowedSignersBinding);

  const nonce = randomBytes(16).toString('hex');
  const exactSigner = writeExclusivePrivateFile(
    path.join(verificationDirectory, `.receipt-exact-signer-${nonce}`),
    Buffer.from(`${signerIdentity} ${publicKeyResult.stdout.trim()}\n`, 'ascii'),
    'exact receipt signer verification file',
  );
  const signatureFile = writeExclusivePrivateFile(
    path.join(verificationDirectory, `.receipt-signature-${nonce}`),
    signature,
    'receipt signature verification file',
  );
  try {
    for (const allowedSigners of [exactSigner, allowedSignersBinding]) {
      reattestBoundFile(sshKeygenBinding);
      reattestBoundFile(signingBinding);
      reattestBoundFile(allowedSigners);
      reattestBoundFile(signatureFile);
      const verified = spawnSync(keygen, [
        '-Y', 'verify', '-f', allowedSigners.path, '-I', signerIdentity,
        '-n', 'neryth-staging-gate', '-s', signatureFile.path,
      ], {
        input: bytes,
        encoding: 'buffer',
        env: { ...MINIMAL_ENVIRONMENT },
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 10_000,
      });
      invariant(!verified.error && verified.status === 0,
        'detached staging receipt signature does not match its exact bound signer and trust root');
    }
    reattestBoundFile(sshKeygenBinding);
    reattestBoundFile(signingBinding);
    reattestBoundFile(allowedSignersBinding);
  } finally {
    removeBoundPrivateFile(signatureFile, 'receipt signature verification file');
    removeBoundPrivateFile(exactSigner, 'exact receipt signer verification file');
  }
}

function signReceiptBytes(bytes, signingBinding, sshKeygenBinding, verification) {
  const keygen = assertTrustedSigningKey(signingBinding, sshKeygenBinding);
  reattestBoundFile(sshKeygenBinding);
  const result = spawnSync(keygen, ['-Y', 'sign', '-f', signingBinding.path, '-n', 'neryth-staging-gate'], {
    input: bytes,
    encoding: 'buffer',
    env: { ...MINIMAL_ENVIRONMENT },
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: 10_000,
  });
  if (result.error || result.status !== 0 || !Buffer.isBuffer(result.stdout) || result.stdout.length === 0) {
    throw new BlockedExternalInputError('trusted signing key could not produce the detached receipt signature');
  }
  reattestBoundFile(sshKeygenBinding);
  reattestBoundFile(signingBinding);
  const signature = Buffer.from(result.stdout);
  if (verification) {
    verifyReceiptSignatureBytes(bytes, signature, signingBinding, sshKeygenBinding, verification);
  }
  return signature;
}

function rollbackOwnedOutput(binding, label) {
  if (binding) removeBoundPrivateFile(binding, label);
}

async function preflightRun({
  projectRoot,
  approvalPath,
  rehearsalManifestPath,
  expectedSha,
  runId,
  evidenceDir,
  environment = process.env,
}) {
  assertNotInterrupted();
  const contract = loadExecutionContract({
    approvalPath,
    rehearsalManifestPath,
    expectedSha,
    runId,
    expectedSharedCorePath: fs.realpathSync.native(__filename),
    expectedCoreDependencyPaths: ACTIVE_CORE_DEPENDENCY_PATHS,
    expectedAllowedSignersPath: '/private/etc/neryth/staging-gate/allowed_signers',
    environment,
  });
  assertGitState(projectRoot, expectedSha, contract.runtime.tools.git);
  assertPrivateDirectory(evidenceDir, 'staging evidence directory');
  try {
    assertPrivateDirectory(contract.target.stateDirectory, 'staging state directory');
  } catch (error) {
    if (error instanceof BlockedExternalInputError || /missing|unavailable/i.test(error.message)) {
      throw new BlockedExternalInputError('staging state directory is unavailable');
    }
    throw error;
  }
  const evidencePaths = GATE_DEFINITIONS.map((definition) => path.join(evidenceDir, `${definition.slug}.json`));
  const receiptPath = path.join(evidenceDir, 'staging-gate.json');
  const signaturePath = `${receiptPath}.sig`;
  for (const [index, outputPath] of [...evidencePaths, receiptPath, signaturePath].entries()) {
    assertPathAbsent(outputPath, index < evidencePaths.length ? 'adapter evidence output' : 'staging receipt output');
  }
  assertTrustedSigningKey(contract.signing, contract.runtime.tools.sshKeygen);
  for (const binding of contract.bindings) reattestBoundFile(binding);
  assertGitState(projectRoot, expectedSha, contract.runtime.tools.git);
  assertNotInterrupted();
  return Object.freeze({ contract, evidencePaths, receiptPath, signaturePath });
}

async function executeRun(options) {
  assertNotInterrupted();
  const recoveryContract = loadExecutionContract({
    approvalPath: options.approvalPath,
    rehearsalManifestPath: options.rehearsalManifestPath,
    expectedSha: options.expectedSha,
    runId: options.runId,
    expectedSharedCorePath: fs.realpathSync.native(__filename),
    expectedCoreDependencyPaths: ACTIVE_CORE_DEPENDENCY_PATHS,
    expectedAllowedSignersPath: '/private/etc/neryth/staging-gate/allowed_signers',
    recoveryOnly: true,
    environment: options.environment,
  });
  await recoverStagingTransaction(recoveryContract);
  const preflight = await preflightRun(options);
  const { contract, evidencePaths, receiptPath, signaturePath } = preflight;
  const startedAt = wholeSecondUtc();
  const expectations = buildContractExpectations(contract);
  const evidence = [];
  assertNotInterrupted();
  assertGitState(options.projectRoot, options.expectedSha, contract.runtime.tools.git);
  for (const binding of contract.bindings) reattestBoundFile(binding);
  for (const outputPath of evidencePaths) assertPathAbsent(outputPath, 'adapter evidence output');

  let executionFailure = null;
  let transactionJournal = null;
  let connectorLease = null;
  const journalController = createJournalController(contract);
  try {
    journalController.binding = await provisionStagingTransaction(contract, (binding) => {
      transactionJournal = binding;
      journalController.binding = binding;
    });
    connectorLease = startCloudflaredConnector(contract, journalController);
    await connectorLease.readinessPromise;
    assertConnectorAlive(connectorLease);
    for (let index = 0; index < contract.adapters.length; index += 1) {
    assertNotInterrupted();
    const adapter = contract.adapters[index];
    const definition = adapter.definition;
    const outputPath = evidencePaths[index];
    reattestBoundFile(adapter.executable);
    reattestBoundFile(adapter.config);
    for (const dependency of adapter.dependencies) reattestBoundFile(dependency);
    reattestBoundFile(contract.runtime.node);
    assertConnectorAlive(connectorLease);
    const adapterPromise = spawnAdapter({
      executablePath: adapter.executable.path,
      runtimeExecutablePath: contract.runtime.node.path,
      scriptPath: adapter.executable.path,
      phase: 'execute',
      gate: definition.slug,
      rehearsalManifestPath: contract.manifest.path,
      configPath: adapter.config.path,
      outputPath,
      runId: contract.manifest.value.run.id,
      sourceSha: contract.manifest.value.source.sha,
      rehearsalManifestSha256: contract.manifest.sha256,
      imageManifestSha256: contract.image.sha256,
      credentialPolicySha256: contract.credentialPolicy.sha256,
      adapterExecutableSha256: adapter.executable.sha256,
      adapterConfigSha256: adapter.config.sha256,
      targetSha256: contract.targetSha256,
      expectations,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      mutationLease: true,
      psBinding: contract.runtime.tools.ps,
      bootstrapExecutableSha256: contract.runtime.sharedCore.sha256,
      journalController,
    });
    const result = await raceAdapterWithConnector(adapterPromise, connectorLease, definition.slug);
    assertConnectorAlive(connectorLease);
    reattestBoundFile(adapter.executable);
    reattestBoundFile(adapter.config);
    for (const dependency of adapter.dependencies) reattestBoundFile(dependency);
    reattestBoundFile(contract.runtime.node);
    if (result.timedOut) throw new GuardError(`${definition.slug} adapter timed out and its process group was terminated`);
    if (result.status === 78) throw new BlockedExternalInputError(`${definition.slug} adapter reported BLOCKED_EXTERNAL_INPUT`);
    if (result.status !== 0) throw new GuardError(`${definition.slug} adapter failed without semantic PASS evidence`);
    evidence.push(readAndValidateEvidence(outputPath, {
      definition,
      runId: contract.manifest.value.run.id,
      sourceSha: contract.manifest.value.source.sha,
      rehearsalManifestSha256: contract.manifest.sha256,
      imageManifestSha256: contract.image.sha256,
      credentialPolicySha256: contract.credentialPolicy.sha256,
      adapterExecutableSha256: adapter.executable.sha256,
      adapterConfigSha256: adapter.config.sha256,
      targetSha256: contract.targetSha256,
      expectations,
    }));
    }

    assertNotInterrupted();
    assertGitState(options.projectRoot, options.expectedSha, contract.runtime.tools.git);
    for (const binding of contract.bindings) reattestBoundFile(binding);
    for (const item of evidence) reattestBoundFile(item.binding);
  } catch (error) {
    executionFailure = error;
  }
  let cleanupEvidence;
  let connectorCleanupError = null;
  try {
    if (connectorLease) {
      try { await stopCloudflaredConnector(contract, connectorLease); } catch (error) {
        connectorCleanupError = error;
      }
      connectorLease = null;
    }
    if (transactionJournal) {
      cleanupEvidence = await finalizeStagingTransaction(contract, { allowDuringInterruption: executionFailure !== null || INTERRUPTED_SIGNAL !== null });
      assertGlobalEphemeralResourcesZero(cleanupEvidence);
    }
    if (connectorCleanupError) throw connectorCleanupError;
  } catch (cleanupError) {
    if (executionFailure) {
      throw new GuardError(`${executionFailure.message}; lifecycle cleanup also failed closed: ${cleanupError.message}`);
    }
    throw cleanupError;
  }
  if (executionFailure) throw executionFailure;
  reattestFinalInputs(contract, evidence, cleanupEvidence);
  const completedAt = wholeSecondUtc();
  const receipt = buildReceipt({ contract, evidence, cleanupEvidence, startedAt, completedAt });
  assertNotInterrupted();
  const signature = signReceiptBytes(receipt.bytes, contract.signing, contract.runtime.tools.sshKeygen, {
    allowedSignersBinding: contract.signing.allowedSigners,
    signerIdentity: contract.manifest.value.signing.signerIdentity,
    verificationDirectory: path.dirname(receiptPath),
  });
  reattestFinalInputs(contract, evidence, cleanupEvidence);
  assertGitState(options.projectRoot, options.expectedSha, contract.runtime.tools.git);
  assertNotInterrupted();

  let receiptBinding;
  try {
    receiptBinding = writeExclusivePrivateFile(receiptPath, receipt.bytes, 'staging receipt');
    reattestBoundFile(receiptBinding);
    reattestFinalInputs(contract, evidence, cleanupEvidence);
    assertGitState(options.projectRoot, options.expectedSha, contract.runtime.tools.git);
    assertNotInterrupted();
    writeExclusivePrivateFile(signaturePath, signature, 'staging receipt signature');
  } catch (error) {
    rollbackOwnedOutput(receiptBinding, 'uncommitted staging receipt');
    throw error;
  }
  return Object.freeze({ receiptPath, signaturePath, receipt: receipt.value });
}

function parseArguments(argv) {
  const result = { mode: null };
  const valueOptions = new Set([
    '--project-root', '--approval', '--rehearsal-manifest', '--expected-sha', '--run-id', '--evidence-dir', '--gates',
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--dry-run' || argument === '--execute') {
      invariant(result.mode === null, 'choose exactly one execution mode');
      result.mode = argument.slice(2);
      continue;
    }
    invariant(valueOptions.has(argument), `unknown argument: ${argument}`);
    invariant(argv[index + 1] && !argv[index + 1].startsWith('-'), `${argument} requires a value`);
    const key = argument.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    invariant(result[key] === undefined, `${argument} may be supplied only once`);
    result[key] = argv[++index];
  }
  invariant(result.mode !== null, 'execution mode is required');
  const required = ['projectRoot', 'approval', 'rehearsalManifest', 'expectedSha', 'runId', 'evidenceDir', 'gates'];
  for (const key of required) invariant(typeof result[key] === 'string' && result[key], `--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)} is required`);
  invariant(result.gates === GATE_DEFINITIONS.map((definition) => definition.slug).join(','), 'gate list must contain all eight canonical gates exactly once in order');
  return result;
}

async function main(argv = process.argv.slice(2)) {
  const uninstallSignalGuards = installSignalGuards();
  try {
    const args = parseArguments(argv);
    const options = {
      projectRoot: args.projectRoot,
      approvalPath: args.approval,
      rehearsalManifestPath: args.rehearsalManifest,
      expectedSha: args.expectedSha,
      runId: args.runId,
      evidenceDir: args.evidenceDir,
      environment: process.env,
    };
    if (args.mode === 'dry-run') {
      await preflightRun(options);
      assertNotInterrupted();
      process.stdout.write(`STAGING_GATE_PREFLIGHT mode=dry-run target=staging sourceSha=${args.expectedSha} runId=${args.runId} result=READY\n`);
      return 0;
    }
    const result = await executeRun(options);
    process.stdout.write(`STAGING_GATE_EXECUTION_COMPLETE sourceSha=${result.receipt.sourceSha} runId=${result.receipt.runId} receipt=${result.receiptPath}\n`);
    return 0;
  } catch (error) {
    const status = error?.exitCode === 78 ? 78 : error?.exitCode === 2 ? 2 : 1;
    const marker = status === 78 ? 'BLOCKED_EXTERNAL_INPUT' : 'STAGING_GATE_FAILED';
    process.stderr.write(`${marker}: ${error instanceof Error ? error.message : 'unknown failure'}\n`);
    return status;
  } finally {
    uninstallSignalGuards();
  }
}

if (require.main === module) {
  if (process.argv[2] === '--process-group-bootstrap') {
    try { runProcessGroupBootstrap(process.argv.slice(3)); } catch (error) {
      process.stderr.write(`STAGING_PROCESS_GROUP_BOOTSTRAP_FAILED: ${error instanceof Error ? error.message : 'unknown failure'}\n`);
      process.exitCode = 70;
    }
  } else {
    main().then((status) => { process.exitCode = status; });
  }
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  MINIMAL_ENVIRONMENT,
  buildReceipt,
  buildContractExpectations,
  executeRun,
  fixedAdapterArguments,
  fixedLifecycleArguments,
  finalizeStagingTransaction,
  installSignalGuards,
  isPendingConnectorReadiness,
  main,
  parseArguments,
  preflightRun,
  provisionStagingTransaction,
  readAndValidateEvidence,
  recoverJournalProcessGroups,
  rejectForbiddenFields,
  recoverStagingTransaction,
  requestInterruption,
  raceAdapterWithConnector,
  signReceiptBytes,
  verifyReceiptSignatureBytes,
  spawnAdapter,
  validateAdapterEvidence,
  validateCleanupEvidence,
  validateGateObservations,
  wholeSecondUtc,
};
