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
const REPO = '/home/nerythdeploy/neryth';

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function canonicalBytes(value) {
  return Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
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

function validateApplyReceipt(value, expectedSha) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-origin-exception-apply'
    && value.expectedSha === expectedSha && value.result === 'ACTIVE', 'origin apply receipt identity is invalid');
  invariant(net.isIPv4(value.targetIp) && isPublicOwnerIpv4(value.ownerIpv4), 'origin apply addresses are invalid');
  invariant(HEX64.test(value.originalConfigSha256 || '') && HEX64.test(value.overrideConfigSha256 || '')
    && value.originalConfigSha256 !== value.overrideConfigSha256, 'origin apply config hashes are invalid');
  invariant(new RegExp(`^neryth-candidate-origin-${expectedSha.slice(0, 12)}$`).test(value.watchdogUnit || '')
    && value.watchdogArmed === true, 'origin restore watchdog is not armed');
  invariant(value.appOnly === true && value.trustedProxyUnchanged === true,
    'origin exception is broader than the app-only boundary');
  invariant(value.directTlsVerified === true && value.directHealthStatus === 200,
    'origin exception direct TLS/health proof is invalid');
  invariant(value.publicDnsStillSource === true && HEX64.test(value.cloudflareReadbackSha256 || ''),
    'origin exception Cloudflare source proof is invalid');
  return value;
}

function validateRestoreReceipt(value, expected) {
  const apply = expected.apply;
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-origin-exception-restore'
    && value.expectedSha === expected.expectedSha && value.result === 'RESTORED', 'origin restore receipt identity is invalid');
  invariant(value.targetIp === apply.targetIp && value.ownerIpv4 === apply.ownerIpv4
    && value.applyReceiptSha256 === expected.applyReceiptSha256
    && value.originalConfigSha256 === apply.originalConfigSha256
    && value.overrideConfigSha256 === apply.overrideConfigSha256,
  'origin restore receipt does not bind the apply state');
  invariant(net.isIP(value.restoreSourceIp) !== 0, 'origin restore SSH source proof is invalid');
  invariant(value.directTlsVerified === true && value.directOriginAborted === true,
    'origin restore direct-origin abort proof is missing');
  invariant(value.publicDnsStillSource === true && HEX64.test(value.cloudflareReadbackSha256 || ''),
    'origin restore Cloudflare source proof is missing');
  return value;
}

function validateState(value, expectedSha) {
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-origin-exception-state'
    && value.expectedSha === expectedSha && net.isIPv4(value.targetIp) && isPublicOwnerIpv4(value.ownerIpv4),
  'origin exception state identity is invalid');
  invariant(/^[A-Za-z0-9._-]+$/.test(value.sshAlias || '') && path.isAbsolute(value.knownHostsFile || ''),
    'origin exception state SSH authority is invalid');
  invariant(HEX64.test(value.originalConfigSha256 || '') && HEX64.test(value.overrideConfigSha256 || '')
    && value.originalConfigSha256 !== value.overrideConfigSha256,
  'origin exception state config hashes are invalid');
  invariant(value.watchdogUnit === `neryth-candidate-origin-${expectedSha.slice(0, 12)}`
    && value.remoteOverridePath === `/home/nerythdeploy/.local/state/neryth/candidate-origin-${expectedSha}.Caddyfile`,
  'origin exception state recovery paths are invalid');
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

function trustedExecutable(name) {
  for (const directory of String(process.env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(directory)) continue;
    try {
      const resolved = fs.realpathSync(path.join(directory, name));
      const stat = fs.statSync(resolved);
      if (stat.isFile() && (stat.mode & 0o111) !== 0 && (stat.mode & 0o022) === 0
        && (stat.uid === 0 || stat.uid === process.getuid())) return resolved;
    } catch { /* keep searching */ }
  }
  throw new Error(`trusted executable is unavailable: ${name}`);
}

function sshArgs(state, command) {
  return ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${state.knownHostsFile}`,
    '-o', 'PermitLocalCommand=no', '-o', 'ProxyCommand=none', '-o', 'ProxyJump=none', state.sshAlias, command];
}

function runSsh(state, command, input) {
  const result = spawnSync(trustedExecutable('ssh'), sshArgs(state, command), {
    input, encoding: 'utf8', timeout: 120000, env: { PATH: process.env.PATH, HOME: process.env.HOME || '' },
  });
  invariant(result.status === 0, `origin exception remote command failed: ${String(result.stderr).trim().slice(0, 300)}`);
  return String(result.stdout).trim();
}

function buildRemoteRestoreCommand(state) {
  validateState(state, state.expectedSha);
  return `set -eu; cd ${REPO}; source_ip=$(printf '%s' "$SSH_CONNECTION" | awk '{print $1}'); test -n "$source_ip"; c=$(/usr/bin/docker compose -f docker-compose.prod.yml ps -q frontend); test -n "$c"; test "$(/usr/bin/docker exec "$c" sha256sum /etc/caddy/Caddyfile | awk '{print $1}')" = ${state.originalConfigSha256}; /usr/bin/docker exec "$c" caddy reload --config /etc/caddy/Caddyfile >/dev/null; rm -f ${state.remoteOverridePath}; sudo -n /usr/bin/systemctl stop ${state.watchdogUnit}.timer ${state.watchdogUnit}.service >/dev/null 2>&1 || true; sudo -n /usr/bin/systemctl reset-failed ${state.watchdogUnit}.service >/dev/null 2>&1 || true; printf '{"sourceIp":"%s","originalConfigSha256":"%s"}' "$source_ip" ${state.originalConfigSha256}`;
}

function validateCloudflareReadback(file, expectedSha, targetIp) {
  const bytes = fs.readFileSync(file);
  const value = readJson(file);
  invariant(value?.schemaVersion === 1 && value.kind === 'server-switch-cloudflare-source-origin-readback'
    && value.expectedSha === expectedSha && value.result === 'SOURCE_STILL_ACTIVE'
    && value.hostingerTargetIp === targetIp && value.publicDnsStillSource === true,
  'Cloudflare source-origin readback is invalid');
  return { sha256: sha256(bytes), value };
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
  const originalHash = sha256(Buffer.from(source));
  const override = buildAppOnlyOverride(source, args.ownerIpv4);
  const overrideHash = sha256(Buffer.from(override));
  const cf = validateCloudflareReadback(args.cloudflareReadback, args.expectedSha, args.targetIp);
  await probeDirect(args.targetIp, 'abort');
  const state = { schemaVersion: 1, kind: 'server-switch-origin-exception-state', expectedSha: args.expectedSha,
    targetIp: args.targetIp, ownerIpv4: args.ownerIpv4, sshAlias: args.sshAlias, knownHostsFile: args.knownHostsFile,
    originalConfigSha256: originalHash, overrideConfigSha256: overrideHash,
    watchdogUnit: `neryth-candidate-origin-${args.expectedSha.slice(0, 12)}`,
    remoteOverridePath: `/home/nerythdeploy/.local/state/neryth/candidate-origin-${args.expectedSha}.Caddyfile` };
  validateState(state, args.expectedSha);
  try {
    const upload = `umask 077; test ! -e ${state.remoteOverridePath}; cat > ${state.remoteOverridePath}`;
    runSsh(state, upload, override);
    const applyCommand = `set -eu; cd ${REPO}; test "$(printf '%s' "$SSH_CONNECTION" | awk '{print $1}')" = ${args.ownerIpv4}; c=$(/usr/bin/docker compose -f docker-compose.prod.yml ps -q frontend); test -n "$c"; test "$(/usr/bin/docker exec "$c" sha256sum /etc/caddy/Caddyfile | awk '{print $1}')" = ${originalHash}; test "$(sha256sum ${state.remoteOverridePath} | awk '{print $1}')" = ${overrideHash}; /usr/bin/docker cp ${state.remoteOverridePath} "$c":/tmp/neryth-candidate.Caddyfile; /usr/bin/docker exec "$c" caddy validate --config /tmp/neryth-candidate.Caddyfile >/dev/null; sudo -n /usr/bin/systemd-run --unit=${state.watchdogUnit} --on-active=40m /usr/bin/docker exec "$c" caddy reload --config /etc/caddy/Caddyfile >/dev/null; /usr/bin/docker exec "$c" caddy reload --config /tmp/neryth-candidate.Caddyfile >/dev/null; printf '{"sourceIp":"%s","watchdogArmed":true}' ${args.ownerIpv4}`;
    const remote = JSON.parse(runSsh(state, applyCommand));
    const probe = await probeDirect(args.targetIp, 'health');
    const receipt = { schemaVersion: 1, kind: 'server-switch-origin-exception-apply', expectedSha: args.expectedSha,
      result: 'ACTIVE', targetIp: args.targetIp, ownerIpv4: remote.sourceIp,
      originalConfigSha256: originalHash, overrideConfigSha256: overrideHash,
      watchdogUnit: state.watchdogUnit, watchdogArmed: remote.watchdogArmed,
      appOnly: true, trustedProxyUnchanged: true, directTlsVerified: probe.directTlsVerified,
      directHealthStatus: probe.directHealthStatus, tls: probe.certificate,
      publicDnsStillSource: true, cloudflareReadbackSha256: cf.sha256 };
    validateApplyReceipt(receipt, args.expectedSha);
    writeExclusive(args.stateOut, canonicalBytes(state));
    writeExclusive(args.receiptOut, canonicalBytes(receipt));
    return receipt;
  } catch (error) {
    try { runSsh(state, buildRemoteRestoreCommand(state)); } catch (rollbackError) {
      throw new Error(`${error.message}; immediate origin rollback failed: ${rollbackError.message}`, { cause: rollbackError });
    }
    throw error;
  }
}

async function restoreException(args) {
  const state = validateState(readJson(args.state), args.expectedSha);
  assertOwnerOnly(state.knownHostsFile, 'file');
  assertOwnerOnly(path.dirname(args.receiptOut), 'directory');
  invariant(!fs.existsSync(args.receiptOut), 'origin restore receipt must be absent');
  const applyBytes = fs.readFileSync(args.applyReceipt);
  const apply = readJson(args.applyReceipt);
  validateApplyReceipt(apply, args.expectedSha);
  invariant(state.expectedSha === args.expectedSha && state.targetIp === apply.targetIp
    && state.originalConfigSha256 === apply.originalConfigSha256, 'origin state does not bind apply receipt');
  const cf = validateCloudflareReadback(args.cloudflareReadback, args.expectedSha, state.targetIp);
  const remote = JSON.parse(runSsh(state, buildRemoteRestoreCommand(state)));
  const probe = await probeDirect(state.targetIp, 'abort');
  const receipt = { schemaVersion: 1, kind: 'server-switch-origin-exception-restore', expectedSha: args.expectedSha,
    result: 'RESTORED', targetIp: state.targetIp, ownerIpv4: state.ownerIpv4,
    restoreSourceIp: remote.sourceIp,
    applyReceiptSha256: sha256(applyBytes), originalConfigSha256: remote.originalConfigSha256,
    overrideConfigSha256: state.overrideConfigSha256, directTlsVerified: probe.directTlsVerified,
    directOriginAborted: probe.directOriginAborted, tls: probe.certificate,
    publicDnsStillSource: true, cloudflareReadbackSha256: cf.sha256 };
  validateRestoreReceipt(receipt, { expectedSha: args.expectedSha, applyReceiptSha256: sha256(applyBytes), apply });
  writeExclusive(args.receiptOut, canonicalBytes(receipt));
  return receipt;
}

function parseCli(argv) {
  const values = {};
  let mode;
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index];
    if (key === '--apply' || key === '--restore') { invariant(!mode, 'choose one origin mode'); mode = key.slice(2); continue; }
    invariant(key.startsWith('--') && index + 1 < argv.length, 'origin argument is invalid');
    values[key.slice(2).replace(/-([a-z])/g, (_m, c) => c.toUpperCase())] = argv[++index];
  }
  invariant(mode && HEX40.test(values.expectedSha || ''), 'origin mode or expected SHA is invalid');
  if (mode === 'apply') {
    invariant(isPublicOwnerIpv4(values.targetIp) && isPublicOwnerIpv4(values.ownerIpv4)
      && /^[A-Za-z0-9._-]+$/.test(values.sshAlias || '') && path.isAbsolute(values.knownHostsFile || '')
      && path.isAbsolute(values.caddyfile || '') && path.isAbsolute(values.cloudflareReadback || '')
      && path.isAbsolute(values.stateOut || '') && path.isAbsolute(values.receiptOut || ''), 'origin apply arguments are invalid');
  } else {
    invariant(path.isAbsolute(values.state || '') && path.isAbsolute(values.applyReceipt || '')
      && path.isAbsolute(values.cloudflareReadback || '') && path.isAbsolute(values.receiptOut || ''), 'origin restore arguments are invalid');
  }
  return { mode, ...values };
}

async function main() {
  try {
    const args = parseCli(process.argv.slice(2));
    if (args.mode === 'apply') await applyException(args); else await restoreException(args);
    process.stdout.write(`SERVER_SWITCH_ORIGIN_EXCEPTION mode=${args.mode} result=PASS sha=${args.expectedSha}\n`);
  } catch (error) {
    process.stderr.write(`ERROR: ${String(error.message).replace(/[\r\n]/g, ' ')}\n`);
    process.exitCode = 1;
  }
}

if (require.main === module) void main();

module.exports = { applyException, buildAppOnlyOverride, buildRemoteRestoreCommand, isPublicOwnerIpv4,
  restoreException, sha256, validateApplyReceipt, validateRestoreReceipt, validateState };
