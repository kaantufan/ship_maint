#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const HEX40 = /^[a-f0-9]{40}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const NONCE = /^[a-f0-9]{32}$/;
const WHOLE_SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const ORIGIN_GUARD = '/usr/local/libexec/neryth-gate/server-switch-origin-guard';
const REMOTE_STATE_ROOT = '/var/lib/neryth/server-switch-origin';
const CLOUDFLARE_API_HOST = 'api.cloudflare.com';
const CLOUDFLARE_RECORDS = Object.freeze(['neryth.com', 'www.neryth.com', 'app.neryth.com', 'admin.neryth.com']);

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function canonicalBytes(value) {
  return Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
}

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).join('\0') === keys.join('\0');
}

function validateCommissionAuthority(value, expectedSha) {
  invariant(exactKeys(value, ['sourceTree', 'installReceiptSha256', 'commissionId', 'commissionReceiptSha256'])
    && HEX40.test(value.sourceTree || '') && HEX64.test(value.installReceiptSha256 || '')
    && HEX64.test(value.commissionId || '') && HEX64.test(value.commissionReceiptSha256 || ''),
  'origin commission authority binding is invalid');
  if (expectedSha) invariant(HEX40.test(expectedSha), 'origin commission release SHA is invalid');
  return value;
}

function readCommissionPreflight(file, expectedSha) {
  const bytes = fs.readFileSync(file);
  const value = readJson(file);
  invariant(canonicalBytes(value).equals(bytes)
    && exactKeys(value, ['schemaVersion', 'kind', 'tool', 'releaseSha', 'sourceTree',
      'installReceiptSha256', 'commissionId', 'commissionReceiptSha256', 'artifactCount', 'artifacts', 'ready'])
    && value.schemaVersion === 1 && value.kind === 'neryth-runtime-authority-preflight'
    && value.tool === 'evidence-exporter' && value.releaseSha === expectedSha
    && value.artifactCount === 32 && Array.isArray(value.artifacts) && value.artifacts.length === 32
    && value.ready === true, 'origin commission preflight is invalid');
  return validateCommissionAuthority({ sourceTree: value.sourceTree,
    installReceiptSha256: value.installReceiptSha256, commissionId: value.commissionId,
    commissionReceiptSha256: value.commissionReceiptSha256 }, expectedSha);
}

function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function isPublicOwnerIpv4(ip) {
  if (!net.isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168));
}

function buildAppOnlyOverride(source, ownerIpv4) {
  invariant(typeof source === 'string' && source.length > 0, 'Caddy source is empty');
  invariant(isPublicOwnerIpv4(ownerIpv4), 'owner address must be a public owner IPv4');
  invariant(!source.includes('(candidate_owner_origin_only)'), 'candidate origin snippet already exists');
  const blockPattern = /(\(cloudflare_origin_only\) \{\n[\s\S]*?\n\})\n\n/;
  const match = source.match(blockPattern);
  invariant(match, 'cloudflare origin-only snippet is missing or ambiguous');
  const candidate = match[1]
    .replace('(cloudflare_origin_only)', '(candidate_owner_origin_only)')
    .replace(/(\n\s+)(abort @direct_origin)/, ` ${ownerIpv4}/32$1$2`);
  invariant(candidate.includes(`${ownerIpv4}/32`), 'owner IPv4 insertion failed');
  let output = source.replace(match[0], `${match[1]}\n\n${candidate}\n\n`);
  const appImport = 'app.{$APP_DOMAIN:localhost} {\n    import cloudflare_origin_only';
  invariant(output.split(appImport).length === 2, 'canonical app origin import is missing or ambiguous');
  output = output.replace(appImport, 'app.{$APP_DOMAIN:localhost} {\n    import candidate_owner_origin_only');
  invariant((output.match(new RegExp(ownerIpv4.replaceAll('.', '\\.') + '/32', 'g')) || []).length === 1,
    'owner IPv4 must occur exactly once');
  const trustedProxySection = output.slice(0, output.indexOf('(cloudflare_origin_only)'));
  invariant(!trustedProxySection.includes(ownerIpv4), 'owner IPv4 must never become a trusted proxy');
  return output;
}

function analyzeOverride(source, override, ownerIpv4) {
  invariant(override === buildAppOnlyOverride(source, ownerIpv4),
    'origin override contains a broader or non-canonical delta');
  const candidatePattern = /\n\(candidate_owner_origin_only\) \{\n[\s\S]*?\n\}\n/;
  const reconstructed = override.replace(candidatePattern, '')
    .replace('app.{$APP_DOMAIN:localhost} {\n    import candidate_owner_origin_only',
      'app.{$APP_DOMAIN:localhost} {\n    import cloudflare_origin_only');
  const trustedMaterial = (source.match(/trusted_proxies static[\s\S]*?trusted_proxies_strict/) || [''])[0];
  const overrideTrustedMaterial = (override.match(/trusted_proxies static[\s\S]*?trusted_proxies_strict/) || [''])[0];
  return {
    originalConfigSha256: sha256(Buffer.from(source)), overrideConfigSha256: sha256(Buffer.from(override)),
    reconstructedOriginalConfigSha256: sha256(Buffer.from(reconstructed)),
    trustedProxyBeforeSha256: sha256(Buffer.from(trustedMaterial)),
    trustedProxyAfterSha256: sha256(Buffer.from(overrideTrustedMaterial)),
  };
}

function validateApplyReceipt(value, expectedSha) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-origin-exception-apply'
    && value.expectedSha === expectedSha && value.result === 'ACTIVE', 'origin apply receipt identity is invalid');
  invariant(NONCE.test(value.runNonce || '') && HEX64.test(value.requestSha256 || ''),
    'origin apply request binding is invalid');
  invariant(net.isIPv4(value.targetIp) && net.isIPv4(value.sourceOriginIp)
    && value.sourceOriginIp !== value.targetIp && isPublicOwnerIpv4(value.ownerIpv4), 'origin apply addresses are invalid');
  invariant(HEX64.test(value.originalConfigSha256 || '') && HEX64.test(value.overrideConfigSha256 || '')
    && value.originalConfigSha256 !== value.overrideConfigSha256, 'origin apply config hashes are invalid');
  invariant(new RegExp(`^neryth-candidate-origin-${expectedSha.slice(0, 12)}-[a-f0-9]{8}$`).test(value.watchdogUnit || '')
    && value.watchdogArmed === true && value.watchdogLoadState === 'loaded'
    && value.watchdogActiveState === 'active', 'origin restore watchdog is not armed');
  invariant(value.appOnly === true && value.trustedProxyUnchanged === true,
    'origin exception is broader than the app-only boundary');
  invariant(value.reconstructedOriginalConfigSha256 === value.originalConfigSha256
    && value.trustedProxyBeforeSha256 === value.trustedProxyAfterSha256,
  'origin apply cryptographic delta proof is invalid');
  invariant(HEX64.test(value.expectedActiveConfigSha256 || '')
    && value.activeConfigSha256 === value.expectedActiveConfigSha256,
  'origin apply active config proof is invalid');
  invariant(value.directTlsVerified === true && value.directHealthStatus === 200,
    'origin exception direct TLS/health proof is invalid');
  invariant(value.publicDnsStillSource === true && HEX64.test(value.cloudflareReadbackSha256 || ''),
    'origin exception Cloudflare source proof is invalid');
  validateCommissionAuthority(value.authority, expectedSha);
  return value;
}

function validateActiveObservation(value, expectedSha, nowMs = Date.now()) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-origin-exception-active-observation'
    && value.expectedSha === expectedSha && value.result === 'ACTIVE_OBSERVED',
  'origin active observation identity is invalid');
  invariant(NONCE.test(value.runNonce || '') && HEX64.test(value.requestSha256 || ''),
    'origin active request binding is invalid');
  const observedMs = Date.parse(value.observedAt);
  invariant(WHOLE_SECOND.test(value.observedAt || '')
    && Number.isFinite(observedMs) && observedMs <= nowMs + 5000 && nowMs - observedMs <= 120000,
    'origin active observation is not fresh');
  invariant(value.reconstructedOriginalConfigSha256 === value.originalConfigSha256,
    'origin active observation has a broader config delta');
  invariant(value.trustedProxyBeforeSha256 === value.trustedProxyAfterSha256,
    'origin active observation trusted proxy hash changed');
  invariant(HEX64.test(value.expectedActiveConfigSha256 || '')
    && value.activeConfigSha256 === value.expectedActiveConfigSha256,
  'origin active config digest mismatch');
  invariant(value.watchdogUnit === `neryth-candidate-origin-${expectedSha.slice(0, 12)}-${value.runNonce.slice(0, 8)}`
    && value.watchdogActive === true && value.watchdogLoadState === 'loaded'
    && value.watchdogActiveState === 'active', 'origin active watchdog proof is invalid');
  invariant(value.directTlsVerified === true && value.directHealthStatus === 200,
    'origin active direct health proof is invalid');
  validateCommissionAuthority(value.authority, expectedSha);
  return value;
}

function validateRestoreReceipt(value, expected) {
  const apply = expected.apply;
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-origin-exception-restore'
    && value.expectedSha === expected.expectedSha && value.result === 'RESTORED', 'origin restore receipt identity is invalid');
  invariant(value.targetIp === apply.targetIp && value.ownerIpv4 === apply.ownerIpv4
    && value.runNonce === apply.runNonce && value.requestSha256 === apply.requestSha256
    && value.applyReceiptSha256 === expected.applyReceiptSha256
    && value.originalConfigSha256 === apply.originalConfigSha256
    && value.overrideConfigSha256 === apply.overrideConfigSha256,
  'origin restore receipt does not bind the apply state');
  invariant(net.isIP(value.restoreSourceIp) !== 0, 'origin restore SSH source proof is invalid');
  invariant(value.directTlsVerified === true && value.directOriginAborted === true,
    'origin restore direct-origin abort proof is missing');
  invariant(HEX64.test(value.restoredExpectedActiveConfigSha256 || '')
    && value.restoredActiveConfigSha256 === value.restoredExpectedActiveConfigSha256,
  'origin restore active production config proof is invalid');
  invariant(value.publicDnsStillSource === true && HEX64.test(value.cloudflareReadbackSha256 || ''),
    'origin restore Cloudflare source proof is missing');
  invariant(JSON.stringify(value.authority) === JSON.stringify(apply.authority),
    'origin restore commission authority differs from apply');
  validateCommissionAuthority(value.authority, expected.expectedSha);
  return value;
}

function validateState(value, expectedSha) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-origin-exception-state'
    && value.expectedSha === expectedSha && net.isIPv4(value.targetIp) && net.isIPv4(value.sourceOriginIp)
    && value.sourceOriginIp !== value.targetIp && isPublicOwnerIpv4(value.ownerIpv4),
  'origin exception state identity is invalid');
  invariant(NONCE.test(value.runNonce || '') && HEX64.test(value.requestSha256 || ''),
    'origin exception state request binding is invalid');
  invariant(/^[A-Za-z0-9._-]+$/.test(value.sshAlias || '') && path.isAbsolute(value.knownHostsFile || ''),
    'origin exception state SSH authority is invalid');
  invariant(HEX64.test(value.originalConfigSha256 || '') && HEX64.test(value.overrideConfigSha256 || '')
    && value.originalConfigSha256 !== value.overrideConfigSha256,
  'origin exception state config hashes are invalid');
  invariant(value.reconstructedOriginalConfigSha256 === value.originalConfigSha256
    && HEX64.test(value.trustedProxyBeforeSha256 || '')
    && value.trustedProxyBeforeSha256 === value.trustedProxyAfterSha256,
  'origin exception state delta proof is invalid');
  const stem = `${expectedSha}-${value.runNonce}`;
  invariant(value.watchdogUnit === `neryth-candidate-origin-${expectedSha.slice(0, 12)}-${value.runNonce.slice(0, 8)}`
    && value.remoteOverridePath === `${REMOTE_STATE_ROOT}/${stem}.Caddyfile`
    && value.remoteJournalPath === `${REMOTE_STATE_ROOT}/${stem}.journal.json`,
  'origin exception state recovery paths are invalid');
  validateCommissionAuthority(value.authority, expectedSha);
  return value;
}

function assertOwnerOnly(file, kind) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file, `${kind} path must be canonical and absolute`);
  const stat = fs.lstatSync(file);
  invariant(!stat.isSymbolicLink() && (kind === 'directory' ? stat.isDirectory() : stat.isFile()), `${kind} path is unsafe`);
  invariant(stat.uid === process.getuid() && (stat.mode & 0o077) === 0, `${kind} path must be owner-only`);
}

function writeExclusive(file, bytes) {
  assertOwnerOnly(path.dirname(file), 'directory');
  let descriptor;
  try {
    descriptor = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
  } finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
}

function readJson(file) {
  assertOwnerOnly(file, 'file');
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

function sshArgs(state, command) {
  return ['-F', '/dev/null', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${state.knownHostsFile}`,
    '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none',
    '-o', 'PermitLocalCommand=no', '-o', 'ProxyCommand=none', '-o', 'ProxyJump=none',
    '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'ControlPersist=no',
    '-o', 'ClearAllForwardings=yes', '-o', 'RequestTTY=no',
    '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no',
    '-o', 'PreferredAuthentications=publickey', '-i', '/Users/kaantufan/.ssh/neryth',
    '-p', '22', '-l', 'nerythdeploy', '--', state.targetIp, command];
}

function sshEnvironment() {
  return { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' };
}

function runSsh(state, command, input) {
  const result = spawnSync(immutableRootExecutable('/usr/bin/ssh'), sshArgs(state, command), {
    input, encoding: 'utf8', timeout: 120000,
    env: sshEnvironment(),
  });
  invariant(result.status === 0, `origin exception remote command failed: ${String(result.stderr).trim().slice(0, 300)}`);
  return String(result.stdout).trim();
}

function buildOriginGuardCommand(state, mode) {
  validateState(state, state.expectedSha);
  invariant(['arm', 'apply', 'status', 'recover'].includes(mode), 'origin guard mode is invalid');
  const identity = `--expected-sha ${state.expectedSha} --run-nonce ${state.runNonce} --request-sha256 ${state.requestSha256} --original-sha256 ${state.originalConfigSha256} --override-sha256 ${state.overrideConfigSha256}`;
  const owner = mode === 'arm' ? ` --owner-ipv4 ${state.ownerIpv4}` : '';
  return `/usr/bin/sudo -n ${ORIGIN_GUARD} ${mode} ${identity}${owner}`;
}

function buildRemoteRestoreCommand(state) {
  return buildOriginGuardCommand(state, 'recover');
}

function validateGuardRemote(value, state, mode) {
  invariant(value && value.schemaVersion === 1 && value.kind === 'neryth-server-switch-origin-guard'
    && value.mode === mode && value.releaseSha === state.expectedSha
    && value.runNonce === state.runNonce && value.requestSha256 === state.requestSha256
    && value.sourceIp === state.ownerIpv4 && value.originalConfigSha256 === state.originalConfigSha256
    && value.overrideConfigSha256 === state.overrideConfigSha256,
  'origin guard identity or source binding is invalid');
  invariant(value.sourceTree === state.authority.sourceTree
    && value.installReceiptSha256 === state.authority.installReceiptSha256
    && value.commissionId === state.authority.commissionId
    && value.commissionReceiptSha256 === state.authority.commissionReceiptSha256,
  'origin guard commission authority binding is invalid');
  invariant(value.journalPath === state.remoteJournalPath && value.overridePath === state.remoteOverridePath,
    'origin guard durable path binding is invalid');
  if (mode === 'arm' || mode === 'apply' || mode === 'status') {
    invariant(value.watchdogUnit === state.watchdogUnit && value.watchdogArmed === true
      && value.watchdogLoadState === 'loaded' && value.watchdogActiveState === 'active',
    'origin guard watchdog proof is invalid');
  }
  if (mode === 'apply' || mode === 'status') {
    invariant(HEX64.test(value.expectedActiveConfigSha256 || '')
      && value.activeConfigSha256 === value.expectedActiveConfigSha256
      && value.appOnly === true && value.trustedProxyUnchanged === true,
    'origin guard active config or scope proof is invalid');
  }
  if (mode === 'recover') {
    invariant(HEX64.test(value.expectedActiveConfigSha256 || '')
      && value.activeConfigSha256 === value.expectedActiveConfigSha256
      && value.overrideRemoved === true && value.watchdogActive === false
      && value.productionConfigRestored === true,
    'origin guard recovery proof is invalid');
  }
  return value;
}

function validateCloudflareReadback(file, expectedSha, targetIp, sourceOriginIp,
  expectedRunNonce, expectedRequestSha256, nowMs = Date.now()) {
  const bytes = fs.readFileSync(file);
  const value = readJson(file);
  invariant(value?.schemaVersion === 2 && value.kind === 'server-switch-cloudflare-source-origin-readback'
    && value.expectedSha === expectedSha && value.result === 'SOURCE_STILL_ACTIVE'
    && value.runNonce === expectedRunNonce && value.requestSha256 === expectedRequestSha256
    && value.hostingerTargetIp === targetIp && value.sourceOriginIp === sourceOriginIp
    && value.publicDnsStillSource === true, 'Cloudflare source-origin readback is invalid');
  const observedMs = Date.parse(value.observedAt);
  invariant(WHOLE_SECOND.test(value.observedAt || '')
    && Number.isFinite(observedMs) && observedMs <= nowMs + 5000 && nowMs - observedMs <= 120000,
    'Cloudflare source-origin readback is stale or future-dated');
  invariant(Array.isArray(value.records) && value.records.length === CLOUDFLARE_RECORDS.length
    && value.records.every((record, index) => record?.name === CLOUDFLARE_RECORDS[index]
      && record.type === 'A' && record.content === sourceOriginIp && record.proxied === true
      && /^[a-f0-9]{32}$/.test(record.id || '') && Number.isFinite(Date.parse(record.modifiedOn))),
  'Cloudflare source-origin readback is invalid');
  return { sha256: sha256(bytes), value };
}

function cloudflareRequest(pathname, token, request = https.request) {
  return new Promise((resolve, reject) => {
    const operation = request({ hostname: CLOUDFLARE_API_HOST, port: 443, method: 'GET', path: pathname,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, timeout: 10000 }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        if (response.statusCode !== 200) return reject(new Error('Cloudflare API readback failed'));
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch { reject(new Error('Cloudflare API readback returned invalid JSON')); }
      });
    });
    operation.once('timeout', () => operation.destroy(new Error('Cloudflare API readback timed out')));
    operation.once('error', reject);
    operation.end();
  });
}

async function produceCloudflareReadback(args, dependencies = {}) {
  const tokenFile = args.tokenFile || path.join(process.env.HOME || '', '.config/neryth/cloudflare-candidate-api-token');
  assertOwnerOnly(tokenFile, 'file');
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  invariant(/^[A-Za-z0-9_-]{20,128}$/.test(token), 'pinned Cloudflare token file is invalid');
  const request = dependencies.request;
  const zoneEnvelope = await cloudflareRequest('/client/v4/zones?name=neryth.com&status=active&per_page=2', token, request);
  invariant(zoneEnvelope?.success === true && Array.isArray(zoneEnvelope.result) && zoneEnvelope.result.length === 1
    && /^[a-f0-9]{32}$/.test(zoneEnvelope.result[0].id || ''), 'Cloudflare zone authority is ambiguous');
  const zoneId = zoneEnvelope.result[0].id;
  const records = [];
  for (const name of CLOUDFLARE_RECORDS) {
    const envelope = await cloudflareRequest(`/client/v4/zones/${zoneId}/dns_records?type=A&name=${encodeURIComponent(name)}&per_page=2`, token, request);
    invariant(envelope?.success === true && Array.isArray(envelope.result) && envelope.result.length === 1,
      'Cloudflare A-record authority is ambiguous');
    const record = envelope.result[0];
    records.push({ id: record.id, name: record.name, type: record.type, content: record.content,
      proxied: record.proxied, modifiedOn: record.modified_on });
  }
  const value = { schemaVersion: 2, kind: 'server-switch-cloudflare-source-origin-readback',
    expectedSha: args.expectedSha, result: 'SOURCE_STILL_ACTIVE', runNonce: args.runNonce,
    requestSha256: args.requestSha256, observedAt: nowIso(),
    hostingerTargetIp: args.targetIp, sourceOriginIp: args.sourceIp, publicDnsStillSource: true, records };
  const outputDirectory = path.dirname(args.receiptOut);
  assertOwnerOnly(outputDirectory, 'directory');
  invariant(!fs.existsSync(args.receiptOut), 'Cloudflare readback output is occupied');
  writeExclusive(args.receiptOut, canonicalBytes(value));
  validateCloudflareReadback(args.receiptOut, args.expectedSha, args.targetIp, args.sourceIp,
    args.runNonce, args.requestSha256);
  return value;
}

function probeDirect(targetIp, expected) {
  return new Promise((resolve, reject) => {
    let tlsVerified = false;
    let certificate = null;
    const request = https.request({ hostname: 'app.neryth.com', servername: 'app.neryth.com', path: '/api/v1/health',
      method: 'GET', timeout: 5000, lookup: (_host, _options, callback) => callback(null, targetIp, 4) }, (response) => {
      response.resume();
      response.once('end', () => {
        if (expected === 'abort') return reject(new Error('direct origin returned HTTP after restore'));
        if (!tlsVerified || response.statusCode !== 200) return reject(new Error('direct candidate health is not 200'));
        resolve({ directTlsVerified: true, directHealthStatus: 200, certificate });
      });
    });
    request.once('socket', (socket) => socket.once('secureConnect', () => {
      tlsVerified = socket.authorized;
      const peer = socket.getPeerCertificate();
      certificate = { fingerprint256: peer.fingerprint256, subjectaltname: peer.subjectaltname, validTo: peer.valid_to };
    }));
    request.once('timeout', () => request.destroy(new Error('direct origin probe timed out')));
    request.once('error', (error) => {
      if (expected === 'abort' && tlsVerified && ['ECONNRESET', 'EPIPE', 'ECONNABORTED'].includes(error.code)) {
        resolve({ directTlsVerified: true, directOriginAborted: true, certificate });
      } else reject(error);
    });
    request.end();
  });
}

async function applyException(args) {
  assertOwnerOnly(args.knownHostsFile, 'file');
  assertOwnerOnly(path.dirname(args.stateOut), 'directory');
  assertOwnerOnly(path.dirname(args.receiptOut), 'directory');
  invariant(args.stateOut !== args.receiptOut && !fs.existsSync(args.stateOut) && !fs.existsSync(args.receiptOut),
    'origin apply output paths must be distinct and absent');
  const source = fs.readFileSync(args.caddyfile, 'utf8');
  const override = buildAppOnlyOverride(source, args.ownerIpv4);
  const analysis = analyzeOverride(source, override, args.ownerIpv4);
  const originalHash = analysis.originalConfigSha256;
  const overrideHash = analysis.overrideConfigSha256;
  const cf = validateCloudflareReadback(args.cloudflareReadback, args.expectedSha, args.targetIp, args.sourceIp,
    args.runNonce, args.requestSha256);
  const authority = readCommissionPreflight(args.commissionPreflight, args.expectedSha);
  await probeDirect(args.targetIp, 'abort');
  const state = { schemaVersion: 1, kind: 'server-switch-origin-exception-state', expectedSha: args.expectedSha,
    runNonce: args.runNonce, requestSha256: args.requestSha256,
    targetIp: args.targetIp, sourceOriginIp: args.sourceIp, ownerIpv4: args.ownerIpv4,
    sshAlias: args.sshAlias, knownHostsFile: args.knownHostsFile,
    originalConfigSha256: originalHash, overrideConfigSha256: overrideHash,
    reconstructedOriginalConfigSha256: analysis.reconstructedOriginalConfigSha256,
    trustedProxyBeforeSha256: analysis.trustedProxyBeforeSha256,
    trustedProxyAfterSha256: analysis.trustedProxyAfterSha256,
    watchdogUnit: `neryth-candidate-origin-${args.expectedSha.slice(0, 12)}-${args.runNonce.slice(0, 8)}`,
    remoteOverridePath: `${REMOTE_STATE_ROOT}/${args.expectedSha}-${args.runNonce}.Caddyfile`,
    remoteJournalPath: `${REMOTE_STATE_ROOT}/${args.expectedSha}-${args.runNonce}.journal.json`, authority };
  validateState(state, args.expectedSha);
  // Publish deterministic recovery authority before the first remote mutation.
  writeExclusive(args.stateOut, canonicalBytes(state));
  try {
    const armed = JSON.parse(runSsh(state, buildOriginGuardCommand(state, 'arm'), override));
    validateGuardRemote(armed, state, 'arm');
    const remote = validateGuardRemote(
      JSON.parse(runSsh(state, buildOriginGuardCommand(state, 'apply'))), state, 'apply');
    const probe = await probeDirect(args.targetIp, 'health');
    const receipt = { schemaVersion: 1, kind: 'server-switch-origin-exception-apply', expectedSha: args.expectedSha,
      result: 'ACTIVE', runNonce: state.runNonce, requestSha256: state.requestSha256,
      targetIp: args.targetIp, sourceOriginIp: args.sourceIp, ownerIpv4: remote.sourceIp,
      originalConfigSha256: originalHash, overrideConfigSha256: overrideHash,
      reconstructedOriginalConfigSha256: analysis.reconstructedOriginalConfigSha256,
      trustedProxyBeforeSha256: analysis.trustedProxyBeforeSha256,
      trustedProxyAfterSha256: analysis.trustedProxyAfterSha256,
      expectedActiveConfigSha256: remote.expectedActiveConfigSha256,
      activeConfigSha256: remote.activeConfigSha256,
      watchdogUnit: state.watchdogUnit, watchdogArmed: remote.watchdogArmed,
      watchdogLoadState: remote.watchdogLoadState, watchdogActiveState: remote.watchdogActiveState,
      appOnly: true, trustedProxyUnchanged: true, directTlsVerified: probe.directTlsVerified,
      directHealthStatus: probe.directHealthStatus, tls: probe.certificate,
      publicDnsStillSource: true, cloudflareReadbackSha256: cf.sha256, authority };
    validateApplyReceipt(receipt, args.expectedSha);
    writeExclusive(args.receiptOut, canonicalBytes(receipt));
    return receipt;
  } catch (error) {
    try {
      validateGuardRemote(JSON.parse(runSsh(state, buildRemoteRestoreCommand(state))), state, 'recover');
      await probeDirect(state.targetIp, 'abort');
    } catch (rollbackError) {
      throw new Error(`${error.message}; immediate origin rollback failed: ${rollbackError.message}`, { cause: rollbackError });
    }
    throw new Error(`${error.message}; immediate origin rollback completed and direct-origin abort was verified`,
      { cause: error });
  }
}

async function restoreException(args) {
  const state = validateState(readJson(args.state), args.expectedSha);
  invariant(state.runNonce === args.runNonce && state.requestSha256 === args.requestSha256,
    'origin restore request binding changed');
  assertOwnerOnly(state.knownHostsFile, 'file');
  assertOwnerOnly(path.dirname(args.receiptOut), 'directory');
  invariant(!fs.existsSync(args.receiptOut), 'origin restore receipt must be absent');
  const applyBytes = fs.readFileSync(args.applyReceipt);
  const apply = readJson(args.applyReceipt);
  validateApplyReceipt(apply, args.expectedSha);
  invariant(apply.runNonce === state.runNonce && apply.requestSha256 === state.requestSha256,
    'origin restore apply request binding changed');
  invariant(state.expectedSha === args.expectedSha && state.targetIp === apply.targetIp
    && state.runNonce === apply.runNonce && state.requestSha256 === apply.requestSha256
    && state.originalConfigSha256 === apply.originalConfigSha256, 'origin state does not bind apply receipt');
  const remote = validateGuardRemote(
    JSON.parse(runSsh(state, buildRemoteRestoreCommand(state))), state, 'recover');
  const probe = await probeDirect(state.targetIp, 'abort');
  const cfValue = await produceCloudflareReadback({ expectedSha: args.expectedSha, targetIp: state.targetIp,
    sourceIp: state.sourceOriginIp, runNonce: state.runNonce, requestSha256: state.requestSha256,
    receiptOut: args.cloudflareReadbackOut, tokenFile: args.tokenFile });
  const cfBytes = fs.readFileSync(args.cloudflareReadbackOut);
  const receipt = { schemaVersion: 1, kind: 'server-switch-origin-exception-restore', expectedSha: args.expectedSha,
    result: 'RESTORED', runNonce: state.runNonce, requestSha256: state.requestSha256,
    targetIp: state.targetIp, ownerIpv4: state.ownerIpv4,
    restoreSourceIp: remote.sourceIp,
    applyReceiptSha256: sha256(applyBytes), originalConfigSha256: remote.originalConfigSha256,
    overrideConfigSha256: state.overrideConfigSha256, directTlsVerified: probe.directTlsVerified,
    directOriginAborted: probe.directOriginAborted, tls: probe.certificate,
    restoredExpectedActiveConfigSha256: remote.expectedActiveConfigSha256,
    restoredActiveConfigSha256: remote.activeConfigSha256,
    publicDnsStillSource: cfValue.publicDnsStillSource, cloudflareReadbackSha256: sha256(cfBytes),
    authority: state.authority };
  validateRestoreReceipt(receipt, { expectedSha: args.expectedSha, applyReceiptSha256: sha256(applyBytes), apply });
  writeExclusive(args.receiptOut, canonicalBytes(receipt));
  return receipt;
}

async function recoverException(args) {
  const state = validateState(readJson(args.state), args.expectedSha);
  invariant(state.runNonce === args.runNonce && state.requestSha256 === args.requestSha256,
    'origin recovery request binding changed');
  assertOwnerOnly(state.knownHostsFile, 'file');
  assertOwnerOnly(path.dirname(args.receiptOut), 'directory');
  invariant(!fs.existsSync(args.receiptOut), 'origin recovery receipt must be absent');
  const remote = validateGuardRemote(
    JSON.parse(runSsh(state, buildRemoteRestoreCommand(state))), state, 'recover');
  const probe = await probeDirect(state.targetIp, 'abort');
  const cfValue = await produceCloudflareReadback({ expectedSha: args.expectedSha, targetIp: state.targetIp,
    sourceIp: state.sourceOriginIp, runNonce: state.runNonce, requestSha256: state.requestSha256,
    receiptOut: args.cloudflareReadbackOut, tokenFile: args.tokenFile });
  const value = { schemaVersion: 1, kind: 'server-switch-origin-exception-recovery',
    expectedSha: args.expectedSha, result: 'RECOVERED', runNonce: state.runNonce,
    requestSha256: state.requestSha256, targetIp: state.targetIp, ownerIpv4: state.ownerIpv4,
    restoreSourceIp: remote.sourceIp, originalConfigSha256: remote.originalConfigSha256,
    overrideConfigSha256: remote.overrideConfigSha256, remoteJournalPath: state.remoteJournalPath,
    remoteOverridePath: state.remoteOverridePath, overrideRemoved: remote.overrideRemoved,
    productionConfigRestored: remote.productionConfigRestored,
    restoredExpectedActiveConfigSha256: remote.expectedActiveConfigSha256,
    restoredActiveConfigSha256: remote.activeConfigSha256,
    directTlsVerified: probe.directTlsVerified, directOriginAborted: probe.directOriginAborted,
    publicDnsStillSource: cfValue.publicDnsStillSource,
    cloudflareReadbackSha256: sha256(fs.readFileSync(args.cloudflareReadbackOut)),
    authority: state.authority };
  invariant(value.overrideRemoved === true && value.productionConfigRestored === true
    && value.directTlsVerified === true && value.directOriginAborted === true
    && value.publicDnsStillSource === true && value.restoredActiveConfigSha256 === value.restoredExpectedActiveConfigSha256,
  'origin recovery proof is incomplete');
  writeExclusive(args.receiptOut, canonicalBytes(value));
  return value;
}

async function verifyActiveException(args) {
  const state = validateState(readJson(args.state), args.expectedSha);
  invariant(state.runNonce === args.runNonce && state.requestSha256 === args.requestSha256,
    'origin active request binding changed');
  const apply = readJson(args.applyReceipt);
  validateApplyReceipt(apply, args.expectedSha);
  invariant(apply.runNonce === state.runNonce && apply.requestSha256 === state.requestSha256,
    'origin active apply request binding changed');
  const source = fs.readFileSync(args.caddyfile, 'utf8');
  const override = buildAppOnlyOverride(source, state.ownerIpv4);
  const analysis = analyzeOverride(source, override, state.ownerIpv4);
  invariant(analysis.originalConfigSha256 === state.originalConfigSha256
    && analysis.overrideConfigSha256 === state.overrideConfigSha256
    && analysis.reconstructedOriginalConfigSha256 === state.reconstructedOriginalConfigSha256
    && analysis.trustedProxyBeforeSha256 === state.trustedProxyBeforeSha256,
  'origin active local delta proof mismatch');
  const remote = validateGuardRemote(
    JSON.parse(runSsh(state, buildOriginGuardCommand(state, 'status'))), state, 'status');
  const probe = await probeDirect(state.targetIp, 'health');
  const value = { schemaVersion: 1, kind: 'server-switch-origin-exception-active-observation',
    expectedSha: args.expectedSha, result: 'ACTIVE_OBSERVED', runNonce: state.runNonce,
    requestSha256: state.requestSha256, observedAt: nowIso(),
    originalConfigSha256: analysis.originalConfigSha256,
    overrideConfigSha256: analysis.overrideConfigSha256,
    reconstructedOriginalConfigSha256: analysis.reconstructedOriginalConfigSha256,
    trustedProxyBeforeSha256: analysis.trustedProxyBeforeSha256,
    trustedProxyAfterSha256: analysis.trustedProxyAfterSha256,
    expectedActiveConfigSha256: remote.expectedActiveConfigSha256,
    activeConfigSha256: remote.activeConfigSha256, watchdogUnit: state.watchdogUnit,
    watchdogActive: remote.watchdogActive, watchdogLoadState: remote.watchdogLoadState,
    watchdogActiveState: remote.watchdogActiveState, directTlsVerified: probe.directTlsVerified,
    directHealthStatus: probe.directHealthStatus, authority: state.authority };
  validateActiveObservation(value, args.expectedSha);
  writeExclusive(args.observedOut, canonicalBytes(value));
  return value;
}

function parseCli(argv) {
  const values = {};
  let mode;
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (key === '--apply' || key === '--verify-active' || key === '--restore'
      || key === '--recover' || key === '--read-cloudflare') {
      invariant(!mode, 'choose one origin mode'); mode = key.slice(2); continue;
    }
    invariant(key.startsWith('--') && index + 1 < argv.length, 'origin argument is invalid');
    values[key.slice(2).replace(/-([a-z])/g, (_m, c) => c.toUpperCase())] = argv[++index];
  }
  invariant(mode && HEX40.test(values.expectedSha || '') && NONCE.test(values.runNonce || '')
    && HEX64.test(values.requestSha256 || ''), 'origin mode, expected SHA, nonce or request digest is invalid');
  if (mode === 'apply') {
    invariant(isPublicOwnerIpv4(values.targetIp) && isPublicOwnerIpv4(values.sourceIp)
      && values.sourceIp !== values.targetIp && isPublicOwnerIpv4(values.ownerIpv4)
      && /^[A-Za-z0-9._-]+$/.test(values.sshAlias || '') && path.isAbsolute(values.knownHostsFile || '')
      && path.isAbsolute(values.caddyfile || '') && path.isAbsolute(values.cloudflareReadback || '')
      && path.isAbsolute(values.commissionPreflight || '')
      && path.isAbsolute(values.stateOut || '') && path.isAbsolute(values.receiptOut || ''), 'origin apply arguments are invalid');
  } else if (mode === 'verify-active') {
    invariant(path.isAbsolute(values.state || '') && path.isAbsolute(values.applyReceipt || '')
      && path.isAbsolute(values.caddyfile || '') && path.isAbsolute(values.observedOut || ''),
    'origin active verification arguments are invalid');
  } else if (mode === 'restore') {
    invariant(path.isAbsolute(values.state || '') && path.isAbsolute(values.applyReceipt || '')
      && path.isAbsolute(values.cloudflareReadbackOut || '') && path.isAbsolute(values.receiptOut || ''),
    'origin restore arguments are invalid');
  } else if (mode === 'recover') {
    invariant(path.isAbsolute(values.state || '') && path.isAbsolute(values.cloudflareReadbackOut || '')
      && path.isAbsolute(values.receiptOut || ''), 'origin recovery arguments are invalid');
  } else invariant(isPublicOwnerIpv4(values.targetIp) && isPublicOwnerIpv4(values.sourceIp)
    && values.sourceIp !== values.targetIp && path.isAbsolute(values.receiptOut || ''),
  'Cloudflare readback arguments are invalid');
  return { mode, ...values };
}

async function main() {
  try {
    const args = parseCli(process.argv.slice(2));
    if (args.mode === 'apply') await applyException(args);
    else if (args.mode === 'verify-active') await verifyActiveException(args);
    else if (args.mode === 'restore') await restoreException(args);
    else if (args.mode === 'recover') await recoverException(args);
    else await produceCloudflareReadback(args);
    process.stdout.write(`SERVER_SWITCH_ORIGIN_EXCEPTION mode=${args.mode} result=PASS sha=${args.expectedSha}\n`);
  } catch (error) {
    process.stderr.write(`ERROR: ${String(error.message).replace(/[\r\n]/g, ' ')}\n`);
    process.exitCode = 1;
  }
}

if (require.main === module) void main();

module.exports = { ORIGIN_GUARD, REMOTE_STATE_ROOT, analyzeOverride, applyException, buildAppOnlyOverride,
  buildOriginGuardCommand, buildRemoteRestoreCommand, cloudflareRequest, isPublicOwnerIpv4,
  produceCloudflareReadback, readCommissionPreflight, recoverException, restoreException, sha256,
  validateActiveObservation, validateApplyReceipt, validateCloudflareReadback, validateRestoreReceipt,
  sshArgs, sshEnvironment, validateGuardRemote, validateState, verifyActiveException };
