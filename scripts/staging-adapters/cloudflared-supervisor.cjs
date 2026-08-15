#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const { spawn } = require('node:child_process');

const {
  BlockedExternalInputError,
  GuardError,
  GATE_DEFINITIONS,
  canonicalBytes,
  invariant,
  parseCanonicalJson,
  readBoundFile,
  sameMetadata,
  sha256,
  validateAdapterConfig,
  validateApplicationConfig,
  validateCredentialSecret,
  validateExecutionConfig,
  validateTarget,
  writeExclusivePrivateFile,
} = require('../lib/staging-gate-contract.cjs');
const {
  appendResource,
  readTransactionJournal,
  removeResource,
} = require('../lib/staging-transaction-journal.cjs');

const ARGUMENTS = Object.freeze([
  '--run-id', '--source-sha', '--rehearsal-manifest-sha256', '--target-sha256',
  '--rehearsal-manifest', '--journal', '--supervisor-executable-sha256',
]);

function parseArguments(argv) {
  invariant(Array.isArray(argv) && argv.length === ARGUMENTS.length * 2,
    'cloudflared supervisor requires the exact fixed argument vector');
  const value = {};
  for (let index = 0; index < ARGUMENTS.length; index += 1) {
    invariant(argv[index * 2] === ARGUMENTS[index],
      'cloudflared supervisor requires the exact fixed argument vector');
    value[ARGUMENTS[index].slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = argv[(index * 2) + 1];
  }
  return Object.freeze(value);
}

function loadContext(args) {
  const executable = readBoundFile(fs.realpathSync.native(__filename), {
    label: 'active cloudflared supervisor', maxBytes: 16 * 1024 * 1024, executable: true,
  });
  invariant(executable.sha256 === args.supervisorExecutableSha256,
    'active cloudflared supervisor hash changed');
  const manifestBinding = readBoundFile(args.rehearsalManifest, {
    label: 'cloudflared rehearsal manifest', maxBytes: 1024 * 1024, mode: 0o600,
  });
  invariant(manifestBinding.sha256 === args.rehearsalManifestSha256,
    'cloudflared rehearsal manifest hash changed');
  const manifest = parseCanonicalJson(manifestBinding, 'cloudflared rehearsal manifest');
  invariant(manifest.schemaVersion === 6 && manifest.run.id === args.runId
    && manifest.source.sha === args.sourceSha,
  'cloudflared supervisor requires exact rehearsal v6 run/source binding');
  const target = validateTarget(manifest.target);
  invariant(sha256(canonicalBytes(target)) === args.targetSha256,
    'cloudflared target binding changed');
  const infrastructureBinding = readBoundFile(manifest.runtime.infrastructure.path, {
    label: 'cloudflared infrastructure', maxBytes: 1024 * 1024, mode: 0o600,
  });
  invariant(infrastructureBinding.sha256 === manifest.runtime.infrastructure.sha256,
    'cloudflared infrastructure hash changed');
  const infrastructure = parseCanonicalJson(infrastructureBinding, 'cloudflared infrastructure');
  const applicationBinding = readBoundFile(manifest.runtime.applicationConfig.path, {
    label: 'cloudflared application config', maxBytes: 1024 * 1024, mode: 0o600,
  });
  invariant(applicationBinding.sha256 === manifest.runtime.applicationConfig.sha256,
    'cloudflared application config hash changed');
  const applicationConfig = validateApplicationConfig(
    parseCanonicalJson(applicationBinding, 'cloudflared application config'),
    { runId: args.runId, sourceSha: args.sourceSha, targetSha256: args.targetSha256, target, infrastructure },
  );
  const executionBinding = readBoundFile(manifest.runtime.executionConfig.path, {
    label: 'cloudflared execution config', maxBytes: 1024 * 1024, mode: 0o600,
  });
  invariant(executionBinding.sha256 === manifest.runtime.executionConfig.sha256,
    'cloudflared execution config hash changed');
  const executionConfig = validateExecutionConfig(
    parseCanonicalJson(executionBinding, 'cloudflared execution config'),
    {
      runId: args.runId, sourceSha: args.sourceSha, targetSha256: args.targetSha256,
      target, isolation: manifest.runtime.isolation, infrastructure,
    },
  );
  invariant(executionConfig.cloudflaredConnector.supervisor.path === executable.path
    && executionConfig.cloudflaredConnector.supervisor.sha256 === executable.sha256,
  'cloudflared supervisor does not match its execution binding');
  const definition = GATE_DEFINITIONS.find(({ slug }) => slug === 'cloudflare-waf');
  const declaration = manifest.adapters.cloudflareWaf;
  const adapterBinding = readBoundFile(declaration.configPath, {
    label: 'cloudflared adapter config', maxBytes: 1024 * 1024, mode: 0o600,
  });
  invariant(adapterBinding.sha256 === declaration.configSha256,
    'cloudflared adapter config hash changed');
  const adapterConfig = validateAdapterConfig(
    parseCanonicalJson(adapterBinding, 'cloudflared adapter config'), definition, target,
  );
  const declaredCredential = adapterConfig.inputs.cloudflareTunnelConnectorCredential;
  const credentialBinding = readBoundFile(declaredCredential.path, {
    label: 'cloudflared connector credential', maxBytes: 256 * 1024, mode: 0o600,
  });
  invariant(credentialBinding.sha256 === declaredCredential.sha256,
    'cloudflared connector credential hash changed');
  const credential = validateCredentialSecret(
    parseCanonicalJson(credentialBinding, 'cloudflared connector credential'),
    { definition, inputKey: 'cloudflareTunnelConnectorCredential', targetSha256: args.targetSha256, runId: args.runId },
  );
  const cloudflared = readBoundFile(manifest.runtime.tools.cloudflared.path, {
    label: 'cloudflared tool', maxBytes: 256 * 1024 * 1024, executable: true, allowRootOwner: true,
  });
  invariant(cloudflared.sha256 === manifest.runtime.tools.cloudflared.sha256,
    'cloudflared tool hash changed');
  return Object.freeze({
    args, executable, manifestBinding, manifest, target, infrastructureBinding, infrastructure,
    applicationBinding, applicationConfig, executionBinding, executionConfig,
    adapterBinding, credentialBinding, credential,
    token: Buffer.from(credential.secretMaterialBase64, 'base64'), cloudflared,
  });
}

function journalContext(context) {
  return {
    runId: context.args.runId, sourceSha: context.args.sourceSha,
    rehearsalManifestSha256: context.args.rehearsalManifestSha256,
    targetSha256: context.args.targetSha256,
  };
}

function resourceEntry(context, kind, identity) {
  return Object.freeze({
    kind, identity,
    ownershipSha256: sha256(canonicalBytes({
      runId: context.args.runId, targetSha256: context.args.targetSha256, kind, identity,
    })),
  });
}

function registerFile(context, kind, identity) {
  const entry = resourceEntry(context, kind, identity);
  appendResource(readTransactionJournal(context.args.journal, journalContext(context)), 'localObjects', entry);
  return entry;
}

function unregisterFile(context, entry) {
  removeResource(readTransactionJournal(context.args.journal, journalContext(context)), 'localObjects', entry);
}

function safeRemove(binding, label) {
  if (!binding) return;
  const current = readBoundFile(binding.path, binding.options);
  invariant(current.sha256 === binding.sha256 && current.bytes.equals(binding.bytes)
    && sameMetadata(current.metadata, binding.metadata), `${label} changed before cleanup`);
  fs.unlinkSync(binding.path);
  invariant(!fs.existsSync(binding.path), `${label} remained after cleanup`);
}

function request(url, timeoutMs = 10_000) {
  const parsed = new URL(url);
  invariant((parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1')
    || (parsed.protocol === 'https:' && !parsed.username && !parsed.password),
  'cloudflared supervisor request origin is invalid');
  const client = parsed.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const call = client.get(parsed, { timeout: timeoutMs, headers: { accept: 'application/json,text/plain' } }, (response) => {
      const chunks = [];
      let length = 0;
      response.on('data', (chunk) => {
        length += chunk.length;
        if (length > 256 * 1024) call.destroy(new GuardError('cloudflared readiness response exceeded its byte bound'));
        else chunks.push(chunk);
      });
      response.once('end', () => resolve({ status: response.statusCode, bytes: Buffer.concat(chunks) }));
    });
    call.once('timeout', () => call.destroy(new GuardError('cloudflared readiness request timed out')));
    call.once('error', reject);
  });
}

async function waitForReadiness(context, child, dependencies = {}) {
  const connector = context.executionConfig.cloudflaredConnector;
  const call = dependencies.request || request;
  const sleep = dependencies.sleep || ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const deadline = Date.now() + 120_000;
  while (Date.now() <= deadline) {
    invariant(child.exitCode === null && child.signalCode === null,
      'cloudflared exited before readiness');
    try {
      const metrics = await call(`http://127.0.0.1:${connector.metricsPort}/metrics`);
      const health = await call(`https://${connector.hostname}/api/health/live`);
      const metricsText = metrics.bytes.toString('utf8');
      let healthValue;
      try { healthValue = JSON.parse(health.bytes.toString('utf8')); } catch { healthValue = null; }
      if (metrics.status === 200
        && /^cloudflared_tunnel_ha_connections(?:\{[^\n]*\})? [1-9][0-9]*(?:\.0+)?$/m.test(metricsText)
        && health.status === 200 && healthValue?.status === 'alive') {
        return Object.freeze({
          metricsSha256: sha256(metrics.bytes), publicHealthSha256: sha256(health.bytes),
        });
      }
    } catch { /* bounded retry */ }
    await sleep(1_000);
  }
  throw new GuardError('cloudflared connector did not reach bounded metrics and public-health readiness');
}

function observeChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ status: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (status, signal) => resolve({ status, signal }));
  });
}

async function terminateChild(child, terminalPromise, dependencies = {}) {
  const sleep = dependencies.sleep || ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  const graceMilliseconds = dependencies.terminationGraceMilliseconds ?? 10_000;
  invariant(Number.isSafeInteger(child.pid) && child.pid > 1,
    'cloudflared child identity is unavailable before termination');
  invariant(Number.isSafeInteger(graceMilliseconds) && graceMilliseconds > 0
    && graceMilliseconds <= 30_000, 'cloudflared termination grace is invalid');
  const pid = child.pid;
  const identityIsLive = () => child.pid === pid && child.exitCode === null && child.signalCode === null;
  const send = (signal) => {
    invariant(identityIsLive(), `cloudflared child identity changed before ${signal}`);
    invariant(child.kill(signal) !== false, `cloudflared ${signal} delivery failed`);
  };
  send('SIGTERM');
  let terminal = await Promise.race([
    terminalPromise.then((value) => ({ value })),
    sleep(graceMilliseconds).then(() => null),
  ]);
  let escalated = false;
  if (terminal === null) {
    send('SIGKILL');
    escalated = true;
    terminal = await Promise.race([
      terminalPromise.then((value) => ({ value })),
      sleep(graceMilliseconds).then(() => null),
    ]);
  }
  invariant(terminal !== null, 'cloudflared did not terminate within the bounded TERM/KILL grace');
  invariant(terminal.value.status === 0
    || terminal.value.signal === 'SIGTERM'
    || (escalated && terminal.value.signal === 'SIGKILL'),
  `cloudflared termination readback changed (${terminal.value.status ?? terminal.value.signal})`);
  return Object.freeze({ terminal: terminal.value, escalated, pid });
}

async function supervise(context, dependencies = {}) {
  const connector = context.executionConfig.cloudflaredConnector;
  invariant(!fs.existsSync(connector.tokenFilePath) && !fs.existsSync(connector.readyFilePath),
    'cloudflared token or readiness path is occupied');
  const tokenEntry = registerFile(context, 'cloudflared-token', connector.tokenFilePath);
  let tokenBinding;
  let readyEntry;
  let readyBinding;
  let child;
  let childTerminated = false;
  let onSignal;
  let lifetime;
  try {
    tokenBinding = writeExclusivePrivateFile(connector.tokenFilePath, context.token,
      'cloudflared connector token');
    const spawnProcess = dependencies.spawn || spawn;
    child = spawnProcess(context.cloudflared.path, [
      'tunnel', '--no-autoupdate', '--metrics', `127.0.0.1:${connector.metricsPort}`,
      'run', '--token-file', connector.tokenFilePath, connector.tunnelId,
    ], {
      detached: false,
      env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' },
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    const terminalPromise = observeChild(child);
    const startup = await Promise.race([
      waitForReadiness(context, child, dependencies).then((readiness) => ({ kind: 'ready', readiness })),
      terminalPromise.then((terminal) => ({ kind: 'terminal', terminal })),
    ]);
    if (startup.kind === 'terminal') throw new BlockedExternalInputError(
      `cloudflared exited before readiness: ${startup.terminal.status ?? startup.terminal.signal ?? 'unknown'}`,
    );
    const readiness = startup.readiness;
    readyEntry = registerFile(context, 'cloudflared-ready', connector.readyFilePath);
    readyBinding = writeExclusivePrivateFile(connector.readyFilePath, canonicalBytes({
      schemaVersion: 1, scope: 'neryth-cloudflared-connector-ready',
      runId: context.args.runId, sourceSha: context.args.sourceSha,
      targetSha256: context.args.targetSha256, tunnelId: connector.tunnelId,
      hostname: connector.hostname, origin: connector.origin, metricsPort: connector.metricsPort,
      metricsSha256: readiness.metricsSha256,
      publicHealthSha256: readiness.publicHealthSha256,
    }), 'cloudflared readiness artifact');
    let requestStop;
    const stopRequested = new Promise((resolve) => { requestStop = resolve; });
    onSignal = () => requestStop('signal');
    process.once('SIGTERM', onSignal);
    process.once('SIGINT', onSignal);
    lifetime = setTimeout(() => requestStop('max-lifetime'), connector.maxLifetimeSeconds * 1_000);
    lifetime.unref?.();
    const first = await Promise.race([
      stopRequested.then((reason) => ({ kind: 'stop', reason })),
      terminalPromise.then((terminal) => ({ kind: 'terminal', terminal })),
    ]);
    invariant(first.kind === 'stop',
      `cloudflared connector terminated unexpectedly (${first.terminal?.status ?? first.terminal?.signal})`);
    const termination = await terminateChild(child, terminalPromise, dependencies);
    childTerminated = true;
    return Object.freeze({ readiness, terminal: termination.terminal, escalated: termination.escalated });
  } finally {
    if (lifetime) clearTimeout(lifetime);
    if (onSignal) {
      process.removeListener('SIGTERM', onSignal);
      process.removeListener('SIGINT', onSignal);
    }
    const alreadyTerminal = child
      && (child.exitCode !== null || child.signalCode !== null);
    if (child && !childTerminated && !alreadyTerminal) child.kill('SIGKILL');
    const cleanupSafe = !child || childTerminated || alreadyTerminal
      || child.exitCode !== null || child.signalCode !== null;
    if (cleanupSafe) {
      if (readyBinding) {
        safeRemove(readyBinding, 'cloudflared readiness artifact');
        unregisterFile(context, readyEntry);
      }
      if (tokenBinding) safeRemove(tokenBinding, 'cloudflared connector token');
      unregisterFile(context, tokenEntry);
    }
  }
}

async function main(argv = process.argv.slice(2)) {
  try {
    const context = loadContext(parseArguments(argv));
    const result = await supervise(context);
    process.stdout.write(canonicalBytes({
      schemaVersion: 1, scope: 'neryth-cloudflared-supervisor-result', status: 'PASS',
      runId: context.args.runId, sourceSha: context.args.sourceSha,
      targetSha256: context.args.targetSha256,
      metricsSha256: result.readiness.metricsSha256,
      publicHealthSha256: result.readiness.publicHealthSha256,
    }));
    return 0;
  } catch (error) {
    const code = error instanceof BlockedExternalInputError ? 78 : 1;
    process.stderr.write(`${code === 78 ? 'EXTERNAL_PREREQUISITE_UNAVAILABLE' : 'CLOUDFLARED_SUPERVISOR_FAILED'}: ${error?.message || 'unknown failure'}\n`);
    return code;
  }
}

if (require.main === module) main().then((code) => { process.exitCode = code; });

module.exports = {
  ARGUMENTS,
  loadContext,
  observeChild,
  parseArguments,
  supervise,
  terminateChild,
  waitForReadiness,
};
