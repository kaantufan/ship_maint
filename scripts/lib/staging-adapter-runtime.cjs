#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');

const {
  ADAPTER_SCOPE,
  BlockedExternalInputError,
  GATE_DEFINITIONS,
  GIT_ENVIRONMENT,
  GuardError,
  SCOPE,
  assertPathAbsent,
  assertPrivateDirectory,
  canonicalBytes,
  findGitExecutable,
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

const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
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
  'rehearsalManifestSha256', 'approvalSha256', 'startedAt', 'completedAt', 'gates',
  'cleanup', 'overall',
];
const EVIDENCE_KEYS = [
  'schemaVersion', 'scope', 'gate', 'runId', 'sourceSha', 'rehearsalManifestSha256',
  'imageManifestSha256', 'adapterExecutableSha256', 'adapterConfigSha256',
  'targetSha256', 'targetDescriptorVerified', 'status', 'assertions', 'cleanupVerified',
];
const PREFLIGHT_KEYS = [
  'schemaVersion', 'scope', 'gate', 'runId', 'sourceSha', 'rehearsalManifestSha256',
  'imageManifestSha256', 'adapterExecutableSha256', 'adapterConfigSha256',
  'targetSha256', 'targetDescriptorVerified', 'status', 'mutationPerformed',
];
const PREFLIGHT_SCOPE = 'neryth-production-like-staging-adapter-preflight';
const FORBIDDEN_FIELD_NAMES = new Set([
  'url', 'uri', 'hostname', 'host', 'ip', 'ipv4', 'ipv6', 'id', 'body', 'requestbody',
  'responsebody', 'token', 'accesstoken', 'refreshtoken', 'authorization', 'dsn',
  'secret', 'apikey', 'password', 'credential', 'credentials', 'database', 'databaseurl',
  'databasedsn', 'connectionstring', 'tenantid', 'companyid', 'facilityid', 'zoneid',
  'providerresponse', 'rawresponse', 'rawproviderresponse',
]);
const ACTIVE_ADAPTER_GROUPS = new Map();
let INTERRUPTED_SIGNAL = null;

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

function validateAdapterEvidence(evidence, context) {
  const {
    definition, runId, sourceSha, rehearsalManifestSha256, imageManifestSha256,
    adapterExecutableSha256, adapterConfigSha256, targetSha256,
  } = context;
  invariant(definition && GATE_DEFINITIONS.includes(definition), 'adapter evidence gate definition is invalid');
  rejectForbiddenFields(evidence);
  invariant(hasExactKeys(evidence, EVIDENCE_KEYS), `${definition.slug} evidence must use the exact semantic schema`);
  invariant(evidence.schemaVersion === 1 && evidence.scope === ADAPTER_SCOPE, `${definition.slug} evidence schemaVersion or scope is invalid`);
  invariant(evidence.gate === definition.slug, `${definition.slug} evidence gate binding is invalid`);
  invariant(evidence.runId === runId && evidence.sourceSha === sourceSha, `${definition.slug} evidence run/source binding is invalid`);
  invariant(
    evidence.rehearsalManifestSha256 === rehearsalManifestSha256
      && evidence.imageManifestSha256 === imageManifestSha256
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
  invariant(evidence.cleanupVerified === true, `${definition.slug} cleanup must be verified`);
  return evidence;
}

function validateAdapterPreflight(evidence, context) {
  const {
    definition, runId, sourceSha, rehearsalManifestSha256, imageManifestSha256,
    adapterExecutableSha256, adapterConfigSha256, targetSha256,
  } = context;
  rejectForbiddenFields(evidence);
  invariant(hasExactKeys(evidence, PREFLIGHT_KEYS), `${definition.slug} preflight must use the exact readiness schema`);
  invariant(evidence.schemaVersion === 1 && evidence.scope === PREFLIGHT_SCOPE, `${definition.slug} preflight schemaVersion or scope is invalid`);
  invariant(evidence.gate === definition.slug, `${definition.slug} preflight gate binding is invalid`);
  invariant(evidence.runId === runId && evidence.sourceSha === sourceSha, `${definition.slug} preflight run/source binding is invalid`);
  invariant(
    evidence.rehearsalManifestSha256 === rehearsalManifestSha256
      && evidence.imageManifestSha256 === imageManifestSha256
      && evidence.adapterExecutableSha256 === adapterExecutableSha256
      && evidence.adapterConfigSha256 === adapterConfigSha256
      && evidence.targetSha256 === targetSha256,
    `${definition.slug} preflight manifest/adapter/target binding is invalid`,
  );
  invariant(
    evidence.targetDescriptorVerified === true,
    `${definition.slug} preflight did not independently verify the target descriptor`,
  );
  invariant(evidence.status === 'READY' && evidence.mutationPerformed === false, `${definition.slug} preflight did not prove read-only readiness`);
  return evidence;
}

function parseAdapterPreflight(stdout, context) {
  const bytes = Buffer.from(stdout, 'utf8');
  let evidence;
  try { evidence = JSON.parse(stdout); }
  catch { throw new GuardError(`${context.definition.slug} preflight readiness JSON is invalid`); }
  invariant(bytes.equals(canonicalBytes(evidence)), `${context.definition.slug} preflight readiness must be canonical JSON`);
  return validateAdapterPreflight(evidence, context);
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
  adapterExecutableSha256,
  adapterConfigSha256,
  targetSha256,
}) {
  return [
    '--phase', phase,
    '--gate', gate,
    '--run-id', runId,
    '--source-sha', sourceSha,
    '--rehearsal-manifest-sha256', rehearsalManifestSha256,
    '--image-manifest-sha256', imageManifestSha256,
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

function signalProcessGroup(record, signal) {
  invariant(
    record && ACTIVE_ADAPTER_GROUPS.get(record.pgid) === record,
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

async function waitForProcessGroupEmpty(record, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (processGroupExists(record.pgid)) {
    if (Date.now() >= deadline) return false;
    await delay(PROCESS_GROUP_POLL_MS);
  }
  return true;
}

async function drainProcessGroup(record) {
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
        signalProcessGroup(record, 'SIGKILL');
      }
    } catch { /* close path reports cleanup readback failure */ }
  }, PROCESS_GROUP_TERM_GRACE_MS);
}

function requestInterruption(signal) {
  const repeated = INTERRUPTED_SIGNAL !== null;
  INTERRUPTED_SIGNAL ||= signal;
  for (const record of ACTIVE_ADAPTER_GROUPS.values()) {
    try {
      signalProcessGroup(record, repeated ? 'SIGKILL' : 'SIGTERM');
      if (!repeated) scheduleForcedProcessGroupKill(record);
    } catch { /* adapter close path fails closed on process-group readback */ }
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
  };
}

function spawnAdapter(options) {
  const {
    executablePath,
    timeoutMs = DEFAULT_TIMEOUT_MS,
  } = options;
  invariant(Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= DEFAULT_TIMEOUT_MS, 'adapter timeout is invalid');
  const args = fixedAdapterArguments(options);
  return new Promise((resolve, reject) => {
    assertNotInterrupted();
    const child = spawn(executablePath, args, {
      cwd: '/',
      detached: true,
      env: { ...MINIMAL_ENVIRONMENT },
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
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
    const record = { child, pgid: child.pid, forceTimer: undefined };
    invariant(!ACTIVE_ADAPTER_GROUPS.has(record.pgid), 'adapter process-group identity was reused while active');
    ACTIVE_ADAPTER_GROUPS.set(record.pgid, record);
    let stdout = Buffer.alloc(0);
    let stderr = Buffer.alloc(0);
    let timedOut = false;
    let overflowed = false;
    let spawnFailure = null;
    const timeout = setTimeout(() => {
      timedOut = true;
      try {
        signalProcessGroup(record, 'SIGTERM');
        scheduleForcedProcessGroupKill(record);
      } catch { /* close path performs the authoritative cleanup readback */ }
    }, timeoutMs);
    timeout.unref?.();

    function collect(current, chunk) {
      const next = Buffer.concat([current, chunk]);
      if (next.length > MAX_PROCESS_OUTPUT_BYTES) {
        overflowed = true;
        try {
          signalProcessGroup(record, 'SIGTERM');
          scheduleForcedProcessGroupKill(record);
        } catch { /* close path performs the authoritative cleanup readback */ }
        return next.subarray(0, MAX_PROCESS_OUTPUT_BYTES);
      }
      return next;
    }
    child.stdout.on('data', (chunk) => { stdout = collect(stdout, chunk); });
    child.stderr.on('data', (chunk) => { stderr = collect(stderr, chunk); });
    child.once('error', (error) => {
      clearTimeout(timeout);
      spawnFailure = new BlockedExternalInputError(`adapter executable could not start: ${error.code || 'spawn_failure'}`);
      try {
        signalProcessGroup(record, 'SIGTERM');
        scheduleForcedProcessGroupKill(record);
      } catch { /* close path performs the authoritative cleanup readback */ }
    });
    let exitStatus = null;
    let exitSignal = null;
    let drainPromise;
    child.once('exit', (status, signal) => {
      exitStatus = status;
      exitSignal = signal;
      drainPromise = drainProcessGroup(record);
      drainPromise.catch(() => {});
    });
    child.once('close', async () => {
      clearTimeout(timeout);
      clearTimeout(record.forceTimer);
      try {
        await (drainPromise || drainProcessGroup(record));
        invariant(!processGroupExists(record.pgid), 'adapter process-group cleanup readback is not empty');
        assertNotInterrupted();
        if (spawnFailure) throw spawnFailure;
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
        ACTIVE_ADAPTER_GROUPS.delete(record.pgid);
      }
    });
  });
}

function assertGitState(projectRoot, expectedSha) {
  const canonicalRoot = fs.realpathSync.native(projectRoot);
  invariant(canonicalRoot === projectRoot, 'project root must be canonical');
  const git = findGitExecutable();
  let top;
  let head;
  let status;
  try {
    top = execFileSync(git, ['-C', projectRoot, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8', env: { ...GIT_ENVIRONMENT }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 5_000,
    }).trim();
    head = execFileSync(git, ['-C', projectRoot, 'rev-parse', 'HEAD'], {
      encoding: 'utf8', env: { ...GIT_ENVIRONMENT }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 5_000,
    }).trim();
    status = execFileSync(git, ['-C', projectRoot, 'status', '--porcelain=v1', '--untracked-files=all'], {
      encoding: 'utf8', env: { ...GIT_ENVIRONMENT }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 10_000,
    });
  } catch {
    throw new GuardError('Git worktree attestation failed');
  }
  invariant(fs.realpathSync.native(top) === canonicalRoot, 'project root must be the Git worktree top-level');
  invariant(head === expectedSha, 'current HEAD does not match the exact expected SHA');
  invariant(status === '', 'staging execution requires a clean tracked and untracked worktree');
  return Object.freeze({ git, head, root: canonicalRoot });
}

function findSshKeygen() {
  for (const candidate of ['/usr/bin/ssh-keygen', '/bin/ssh-keygen']) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch { /* continue */ }
  }
  throw new BlockedExternalInputError('trusted receipt signing tool is unavailable');
}

function assertTrustedSigningKey(binding) {
  const keygen = findSshKeygen();
  const result = spawnSync(keygen, ['-y', '-f', binding.path], {
    encoding: 'utf8',
    env: { ...MINIMAL_ENVIRONMENT },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 5_000,
  });
  if (result.error || result.status !== 0 || !/^ssh-ed25519 [A-Za-z0-9+/]+={0,2}(?: [^\r\n]+)?\n?$/.test(result.stdout)) {
    throw new BlockedExternalInputError('trusted Ed25519 staging receipt signing key is unavailable');
  }
  reattestBoundFile(binding);
  return keygen;
}

function buildReceipt({ contract, evidence, startedAt, completedAt }) {
  invariant(Array.isArray(evidence) && evidence.length === GATE_DEFINITIONS.length, 'receipt requires all eight semantic gate results');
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
      adapterExecutableSha256: adapter.executable.sha256,
      adapterConfigSha256: adapter.config.sha256,
      targetSha256: contract.targetSha256,
    });
    invariant(item.value.cleanupVerified === true, `${definition.slug} cleanup is not verified`);
    gates[definition.key] = { status: 'PASS', evidenceSha256: item.binding.sha256 };
  }
  const receipt = {
    schemaVersion: 1,
    scope: SCOPE,
    runId: contract.manifest.value.run.id,
    target: {
      environment: 'staging',
      hostnameSha256: sha256(Buffer.from(contract.target.hostname, 'utf8')),
      composeProject: contract.target.composeProject,
    },
    sourceSha: contract.manifest.value.source.sha,
    imageManifestSha256: contract.image.sha256,
    rehearsalManifestSha256: contract.manifest.sha256,
    approvalSha256: contract.approval.sha256,
    startedAt,
    completedAt,
    gates,
    cleanup: {
      ephemeralResourcesZero: true,
      stagingTestDataRemoved: true,
      providerFixturesRevoked: true,
    },
    overall: 'PASS',
  };
  invariant(hasExactKeys(receipt, RECEIPT_KEYS), 'assembled receipt schema is invalid');
  const bytes = canonicalBytes(receipt);
  validateStagingReceipt({
    receiptBytes: bytes,
    approvalBytes: contract.approval.bytes,
    rehearsalManifestBytes: contract.manifest.bytes,
    imageManifestBytes: contract.image.bytes,
    expectedSha: receipt.sourceSha,
    nowMs: Date.parse(completedAt),
  });
  return Object.freeze({ value: receipt, bytes });
}

function signReceiptBytes(bytes, signingBinding) {
  const keygen = assertTrustedSigningKey(signingBinding);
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
  reattestBoundFile(signingBinding);
  return Buffer.from(result.stdout);
}

function removeOwnedOutput(file, binding) {
  try {
    const current = fs.lstatSync(file, { bigint: true });
    if (binding && current.dev === binding.metadata.dev && current.ino === binding.metadata.ino) fs.unlinkSync(file);
  } catch { /* fail path retains no false success marker */ }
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
  assertGitState(projectRoot, expectedSha);
  const contract = loadExecutionContract({
    approvalPath,
    rehearsalManifestPath,
    expectedSha,
    runId,
    environment,
  });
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
  assertTrustedSigningKey(contract.signing);
  for (const binding of contract.bindings) reattestBoundFile(binding);
  assertGitState(projectRoot, expectedSha);
  assertNotInterrupted();
  return Object.freeze({ contract, evidencePaths, receiptPath, signaturePath });
}

async function executeRun(options) {
  assertNotInterrupted();
  const preflight = await preflightRun(options);
  const { contract, evidencePaths, receiptPath, signaturePath } = preflight;
  const startedAt = wholeSecondUtc();
  const evidence = [];
  for (let index = 0; index < contract.adapters.length; index += 1) {
    assertNotInterrupted();
    const adapter = contract.adapters[index];
    const definition = adapter.definition;
    const outputPath = evidencePaths[index];
    const context = {
      definition,
      runId: contract.manifest.value.run.id,
      sourceSha: contract.manifest.value.source.sha,
      rehearsalManifestSha256: contract.manifest.sha256,
      imageManifestSha256: contract.image.sha256,
      adapterExecutableSha256: adapter.executable.sha256,
      adapterConfigSha256: adapter.config.sha256,
      targetSha256: contract.targetSha256,
    };
    reattestBoundFile(adapter.executable);
    const result = await spawnAdapter({
      executablePath: adapter.executable.path,
      phase: 'preflight',
      gate: definition.slug,
      rehearsalManifestPath: contract.manifest.path,
      configPath: adapter.config.path,
      outputPath,
      runId: context.runId,
      sourceSha: context.sourceSha,
      rehearsalManifestSha256: context.rehearsalManifestSha256,
      imageManifestSha256: context.imageManifestSha256,
      adapterExecutableSha256: context.adapterExecutableSha256,
      adapterConfigSha256: context.adapterConfigSha256,
      targetSha256: context.targetSha256,
      timeoutMs: DEFAULT_TIMEOUT_MS,
    });
    reattestBoundFile(adapter.executable);
    if (result.timedOut) throw new GuardError(`${definition.slug} adapter preflight timed out and its process group was terminated`);
    if (result.status === 78) throw new BlockedExternalInputError(`${definition.slug} adapter preflight reported BLOCKED_EXTERNAL_INPUT`);
    if (result.status !== 0) throw new GuardError(`${definition.slug} adapter preflight failed`);
    invariant(result.stderr === '', `${definition.slug} adapter preflight wrote unexpected stderr`);
    parseAdapterPreflight(result.stdout, context);
    assertPathAbsent(outputPath, `${definition.slug} preflight evidence output`);
  }
  assertNotInterrupted();
  assertGitState(options.projectRoot, options.expectedSha);
  for (const binding of contract.bindings) reattestBoundFile(binding);
  for (const outputPath of evidencePaths) assertPathAbsent(outputPath, 'adapter evidence output');

  for (let index = 0; index < contract.adapters.length; index += 1) {
    assertNotInterrupted();
    const adapter = contract.adapters[index];
    const definition = adapter.definition;
    const outputPath = evidencePaths[index];
    reattestBoundFile(adapter.executable);
    const result = await spawnAdapter({
      executablePath: adapter.executable.path,
      phase: 'execute',
      gate: definition.slug,
      rehearsalManifestPath: contract.manifest.path,
      configPath: adapter.config.path,
      outputPath,
      runId: contract.manifest.value.run.id,
      sourceSha: contract.manifest.value.source.sha,
      rehearsalManifestSha256: contract.manifest.sha256,
      imageManifestSha256: contract.image.sha256,
      adapterExecutableSha256: adapter.executable.sha256,
      adapterConfigSha256: adapter.config.sha256,
      targetSha256: contract.targetSha256,
      timeoutMs: DEFAULT_TIMEOUT_MS,
    });
    reattestBoundFile(adapter.executable);
    if (result.timedOut) throw new GuardError(`${definition.slug} adapter timed out and its process group was terminated`);
    if (result.status === 78) throw new BlockedExternalInputError(`${definition.slug} adapter reported BLOCKED_EXTERNAL_INPUT`);
    if (result.status !== 0) throw new GuardError(`${definition.slug} adapter failed without semantic PASS evidence`);
    evidence.push(readAndValidateEvidence(outputPath, {
      definition,
      runId: contract.manifest.value.run.id,
      sourceSha: contract.manifest.value.source.sha,
      rehearsalManifestSha256: contract.manifest.sha256,
      imageManifestSha256: contract.image.sha256,
      adapterExecutableSha256: adapter.executable.sha256,
      adapterConfigSha256: adapter.config.sha256,
      targetSha256: contract.targetSha256,
    }));
  }

  assertNotInterrupted();
  assertGitState(options.projectRoot, options.expectedSha);
  for (const binding of contract.bindings) reattestBoundFile(binding);
  for (const item of evidence) reattestBoundFile(item.binding);
  const completedAt = wholeSecondUtc();
  const receipt = buildReceipt({ contract, evidence, startedAt, completedAt });
  assertNotInterrupted();
  const signature = signReceiptBytes(receipt.bytes, contract.signing);
  for (const binding of contract.bindings) reattestBoundFile(binding);
  assertGitState(options.projectRoot, options.expectedSha);
  assertNotInterrupted();

  let receiptBinding;
  let signatureBinding;
  try {
    receiptBinding = writeExclusivePrivateFile(receiptPath, receipt.bytes, 'staging receipt');
    signatureBinding = writeExclusivePrivateFile(signaturePath, signature, 'staging receipt signature');
    reattestBoundFile(receiptBinding);
    reattestBoundFile(signatureBinding);
  } catch (error) {
    removeOwnedOutput(signaturePath, signatureBinding);
    removeOwnedOutput(receiptPath, receiptBinding);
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
    assertNotInterrupted();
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
  main().then((status) => { process.exitCode = status; });
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  MINIMAL_ENVIRONMENT,
  buildReceipt,
  executeRun,
  fixedAdapterArguments,
  main,
  parseArguments,
  parseAdapterPreflight,
  preflightRun,
  readAndValidateEvidence,
  rejectForbiddenFields,
  signReceiptBytes,
  spawnAdapter,
  validateAdapterEvidence,
  validateAdapterPreflight,
  wholeSecondUtc,
};
