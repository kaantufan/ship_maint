'use strict';

const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REMOTE_TRANSFER = '/usr/local/libexec/neryth-admin-control-plane-transfer';
const REMOTE_HOST = '186.240.150.172';
const REMOTE_USER = 'nerythdeploy';
const REMOTE_PORT = '22';
const SSH_IDENTITY = '/Users/kaantufan/.ssh/neryth';
const SSH_KNOWN_HOSTS = '/Users/kaantufan/.ssh/neryth-hostinger-186.240.150.172.known_hosts';
const NAMESPACE = 'neryth-admin-control-plane-cutover';
const PRINCIPAL = 'neryth-admin-cutover-v1';
const MODES = Object.freeze(['capture-hostinger', 'capture-datahost', 'prepare-target',
  'assemble-target', 'verify-target', 'prepare-reverse-rollback']);
const REQUEST_KEYS = Object.freeze(['schemaVersion', 'kind', 'releaseSha', 'mode', 'purpose',
  'namespace', 'principal', 'createdAt', 'expiresAt', 'authorityDigest', 'journalPath',
  'payloads', 'requestId']);
const PAYLOAD_KEYS = Object.freeze(['kind', 'path', 'sha256', 'bytes', 'signaturePath']);
const HEX40 = /^[a-f0-9]{40}$/;
const HEX64 = /^[a-f0-9]{64}$/;

function invariant(condition, message) { if (!condition) throw new Error(message); }
function sha256(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function canonicalBytes(value) { return Buffer.from(`${JSON.stringify(value)}\n`, 'utf8'); }
function hasExactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).join('\0') === keys.join('\0');
}
function signingRequestId(body) {
  return sha256(Buffer.concat([Buffer.from('neryth-admin-off-host-signing-v1\0'), canonicalBytes(body)]));
}
function withRequestId(body) { return { ...body, requestId: signingRequestId(body) }; }

function validateRequest(value, { expectedRequestId, expectedSha, nowMs = Date.now() } = {}) {
  invariant(hasExactKeys(value, REQUEST_KEYS), 'sign request has extra, missing or reordered keys');
  const body = Object.fromEntries(REQUEST_KEYS.slice(0, -1).map((key) => [key, value[key]]));
  invariant(value.schemaVersion === 1 && value.kind === 'neryth-admin-control-plane-sign-request'
    && HEX40.test(value.releaseSha || '') && MODES.includes(value.mode)
    && ['plan', 'receipt'].includes(value.purpose) && value.namespace === NAMESPACE
    && value.principal === PRINCIPAL && HEX64.test(value.authorityDigest || '')
    && /^\/var\/lib\/neryth\/admin-control-plane-cutover\/[0-9]{2}-[a-z-]+\.(?:plan|receipt)\.signing-journal\.json$/.test(value.journalPath || '')
    && Array.isArray(value.payloads)
    && value.payloads.length >= 1 && value.payloads.length <= 16,
  'sign request binding is invalid');
  const createdAt = Date.parse(value.createdAt); const expiresAt = Date.parse(value.expiresAt);
  invariant(Number.isFinite(createdAt) && Number.isFinite(expiresAt) && expiresAt > createdAt
    && expiresAt - createdAt <= 24 * 60 * 60 * 1000 && nowMs >= createdAt - 5 * 60 * 1000
    && nowMs <= expiresAt + 5 * 60 * 1000,
  'sign request is stale or expired');
  const paths = new Set();
  for (const payload of value.payloads) {
    invariant(hasExactKeys(payload, PAYLOAD_KEYS) && /^[a-z][a-z0-9-]{2,63}$/.test(payload.kind || '')
      && path.isAbsolute(payload.path) && path.normalize(payload.path) === payload.path
      && /^\/var\/lib\/neryth\/admin-control-plane-cutover\/[a-z0-9][a-z0-9._/-]{0,511}$/.test(payload.path)
      && !payload.path.split('/').includes('..')
      && HEX64.test(payload.sha256 || '') && Number.isSafeInteger(payload.bytes)
      && payload.bytes > 0 && payload.bytes <= 512 * 1024 * 1024
      && payload.signaturePath === `${payload.path}.sig` && !paths.has(payload.path),
    'sign request payload binding is invalid');
    paths.add(payload.path);
  }
  const prefix = `${String(MODES.indexOf(value.mode) + 1).padStart(2, '0')}-${value.mode}`;
  const fixedRoot = '/var/lib/neryth/admin-control-plane-cutover';
  invariant(value.journalPath === `${fixedRoot}/${prefix}.${value.purpose}.signing-journal.json`,
    'sign request journal is outside the fixed mode authority');
  const finalPayload = value.payloads.at(-1);
  if (value.purpose === 'plan') {
    invariant(value.payloads.length === 1 && finalPayload.kind === 'action-plan'
      && finalPayload.path === `${fixedRoot}/${prefix}.plan.json`,
    'plan sign request payload set is invalid');
  } else {
    invariant(finalPayload.kind === 'mode-receipt'
      && finalPayload.path === `${fixedRoot}/${prefix}.receipt.json`,
    'receipt sign request payload set is invalid');
    const artifacts = value.payloads.slice(0, -1);
    const allowedCiphertexts = new Map([
      ['admin-users-ciphertext', 'admin_users.jsonl.gpg'],
      ['admin-webauthn-credentials-ciphertext', 'admin_webauthn_credentials.jsonl.gpg'],
      ['admin-recovery-codes-ciphertext', 'admin_recovery_codes.jsonl.gpg'],
      ['admin-audit-logs-ciphertext', 'admin_audit_logs.jsonl.gpg'],
      ['god-audit-logs-ciphertext', 'god_audit_logs.jsonl.gpg'],
    ]);
    invariant((value.mode === 'capture-hostinger' && artifacts.length === allowedCiphertexts.size)
      || (value.mode !== 'capture-hostinger' && artifacts.length === 0),
    'receipt sign request encrypted artifact count is invalid');
    for (const [index, [kind, file]] of [...allowedCiphertexts].entries()) {
      if (value.mode === 'capture-hostinger') invariant(artifacts[index].kind === kind
        && artifacts[index].path === `${fixedRoot}/${file}`,
      'receipt sign request encrypted artifact authority is invalid');
    }
  }
  invariant(value.requestId === signingRequestId(body)
    && (expectedRequestId === undefined || value.requestId === expectedRequestId)
    && (expectedSha === undefined || value.releaseSha === expectedSha),
  'sign request id or expected release SHA binding is invalid');
  return value;
}

function parseCanonicalRequest(bytes, options) {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 256 * 1024,
    'remote sign request is empty or too large');
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('remote sign request is invalid JSON'); }
  invariant(canonicalBytes(value).equals(bytes), 'remote sign request is not canonical');
  return validateRequest(value, options);
}

function parseArguments(argv) {
  const parsed = { requestId: '', keyPath: '', outputRoot: '' };
  for (let index = 0; index < argv.length; index += 2) {
    invariant(index + 1 < argv.length, 'Usage: owner signer requires paired arguments');
    const value = argv[index + 1];
    if (argv[index] === '--request-id' && !parsed.requestId) parsed.requestId = value;
    else if (argv[index] === '--key' && !parsed.keyPath) parsed.keyPath = value;
    else if (argv[index] === '--output-root' && !parsed.outputRoot) parsed.outputRoot = value;
    else throw new Error('Usage: owner signer arguments are invalid');
  }
  invariant(HEX64.test(parsed.requestId)
    && path.isAbsolute(parsed.keyPath) && path.normalize(parsed.keyPath) === parsed.keyPath
    && path.isAbsolute(parsed.outputRoot) && path.normalize(parsed.outputRoot) === parsed.outputRoot,
  'Usage: owner signer request id, key or output path is invalid');
  return parsed;
}

function assertPrivateKey(file) {
  const stat = fs.lstatSync(file);
  invariant(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1
    && stat.uid === (process.getuid?.() ?? stat.uid) && (stat.mode & 0o077) === 0,
  'owner signing key is not a private single-link file');
}

function assertSafeAncestors(file) {
  const absolute = path.resolve(file);
  invariant(absolute === file, 'owner output path must be canonical and absolute');
  const parent = path.dirname(absolute);
  const parsed = path.parse(parent);
  let current = parsed.root;
  for (const component of parent.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    const stat = fs.lstatSync(current);
    invariant(stat.isDirectory() && !stat.isSymbolicLink(), 'owner output ancestor is unsafe');
  }
}

function defaultRun(command, argv, { input = null } = {}) {
  return spawnSync(command, argv, { encoding: null, env: { PATH: '/usr/bin:/bin', LANG: 'C',
    LC_ALL: 'C', TZ: 'UTC' }, shell: false, timeout: 5 * 60 * 1000,
  input, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 513 * 1024 * 1024 });
}

function fixedSshArguments(remoteArguments) {
  invariant(Array.isArray(remoteArguments) && remoteArguments.every((argument) => /^[a-z0-9._/-]+$/.test(argument)),
    'fixed remote signing arguments are invalid');
  return ['-F', '/dev/null',
    '-o', 'BatchMode=yes', '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none',
    '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'ControlPersist=no',
    '-o', 'StrictHostKeyChecking=yes', '-o', `UserKnownHostsFile=${SSH_KNOWN_HOSTS}`,
    '-o', 'ProxyCommand=none', '-o', 'ProxyJump=none', '-o', 'PermitLocalCommand=no',
    '-o', 'LocalCommand=none', '-o', 'ClearAllForwardings=yes', '-o', 'RequestTTY=no',
    '-o', 'PasswordAuthentication=no', '-o', 'KbdInteractiveAuthentication=no',
    '-o', 'PreferredAuthentications=publickey', '-i', SSH_IDENTITY,
    '-p', REMOTE_PORT, '-l', REMOTE_USER, '--', REMOTE_HOST,
    '/usr/bin/sudo', '-n', REMOTE_TRANSFER, ...remoteArguments];
}

function assertFixedSshAuthority() {
  assertPrivateKey(SSH_IDENTITY);
  const knownHostsStat = fs.lstatSync(SSH_KNOWN_HOSTS);
  invariant(knownHostsStat.isFile() && !knownHostsStat.isSymbolicLink()
    && knownHostsStat.nlink === 1
    && knownHostsStat.uid === (process.getuid?.() ?? knownHostsStat.uid)
    && (knownHostsStat.mode & 0o022) === 0,
  'fixed Hostinger known-hosts authority is unsafe');
}

function fetchAndSign({ requestId, expectedSha, keyPath, outputRoot, nowMs = Date.now() }, dependencies = {}) {
  parseArguments(['--request-id', requestId, '--key', keyPath, '--output-root', outputRoot]);
  invariant(HEX40.test(expectedSha || ''), 'installed owner signer expected SHA is invalid');
  const assertAuthority = dependencies.assertFixedSshAuthority || assertFixedSshAuthority;
  invariant(typeof assertAuthority === 'function', 'fixed SSH authority verifier is invalid');
  assertAuthority();
  const run = dependencies.run || defaultRun;
  let outputCreated = false;
  let work = null;
  try {
    const exported = run('/usr/bin/ssh', fixedSshArguments([
      '--export-sign-request', '--request-id', requestId]));
    invariant(exported?.status === 0 && Buffer.isBuffer(exported.stdout), 'remote sign request fetch failed');
    const request = parseCanonicalRequest(exported.stdout,
      { expectedRequestId: requestId, expectedSha, nowMs });
    assertPrivateKey(keyPath);
    assertSafeAncestors(outputRoot);
    invariant(!fs.existsSync(outputRoot), 'owner signature output already exists or is occupied');
    fs.mkdirSync(outputRoot, { mode: 0o700 });
    outputCreated = true;
    const outputStat = fs.lstatSync(outputRoot);
    invariant(outputStat.isDirectory() && !outputStat.isSymbolicLink() && outputStat.nlink >= 1
      && outputStat.uid === (process.getuid?.() ?? outputStat.uid) && (outputStat.mode & 0o777) === 0o700,
    'owner signature output directory is unsafe');
    work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-owner-signing-')));
    fs.chmodSync(work, 0o700);
    const stagingDirectory = path.join(outputRoot, request.requestId);
    fs.mkdirSync(stagingDirectory, { mode: 0o700 });
    request.payloads.forEach((payload, index) => {
      validateRequest(request, { expectedRequestId: requestId, expectedSha, nowMs });
      const fetched = path.join(work, `${String(index).padStart(3, '0')}.payload`);
      const copied = run('/usr/bin/ssh', fixedSshArguments([
        '--export-sign-payload', '--request-id', requestId, '--payload-index', String(index)]));
      invariant(copied?.status === 0 && Buffer.isBuffer(copied.stdout),
        'remote signing payload fetch failed');
      const bytes = copied.stdout;
      invariant(bytes.length === payload.bytes && sha256(bytes) === payload.sha256,
        'fetched signing payload digest does not match the request');
      const fetchedDescriptor = fs.openSync(fetched, fs.constants.O_WRONLY | fs.constants.O_CREAT
        | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      try { fs.writeFileSync(fetchedDescriptor, bytes); fs.fsyncSync(fetchedDescriptor); }
      finally { fs.closeSync(fetchedDescriptor); }
      const signed = run('/usr/bin/ssh-keygen', ['-Y', 'sign', '-f', keyPath,
        '-n', request.namespace, fetched]);
      invariant(signed?.status === 0, 'local detached signing failed');
      const generated = `${fetched}.sig`;
      const signature = fs.readFileSync(generated);
      invariant(signature.length > 0 && signature.length <= 128 * 1024,
        'local detached signature is empty or too large');
      const destination = path.join(stagingDirectory, `${String(index).padStart(3, '0')}.sig`);
      const descriptor = fs.openSync(destination, fs.constants.O_WRONLY | fs.constants.O_CREAT
        | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      let opened;
      try {
        opened = fs.fstatSync(descriptor);
        invariant(opened.isFile() && opened.nlink === 1 && (opened.mode & 0o777) === 0o600,
          'owner detached signature inode is unsafe');
        fs.writeFileSync(descriptor, signature); fs.fsyncSync(descriptor);
      } finally { fs.closeSync(descriptor); }
      const published = fs.lstatSync(destination);
      invariant(published.dev === opened.dev && published.ino === opened.ino && published.nlink === 1
        && published.size === signature.length,
      'owner detached signature changed during publication');
    });
    const directoryDescriptor = fs.openSync(stagingDirectory, fs.constants.O_RDONLY);
    try { fs.fsyncSync(directoryDescriptor); } finally { fs.closeSync(directoryDescriptor); }
      const rootDescriptor = fs.openSync(outputRoot, fs.constants.O_RDONLY);
    try { fs.fsyncSync(rootDescriptor); } finally { fs.closeSync(rootDescriptor); }
    request.payloads.forEach((_, index) => {
      validateRequest(request, { expectedRequestId: requestId, expectedSha, nowMs });
      const signature = fs.readFileSync(path.join(stagingDirectory, `${String(index).padStart(3, '0')}.sig`));
      const staged = run('/usr/bin/ssh', fixedSshArguments([
        '--stage-signature', '--request-id', requestId, '--payload-index', String(index)]),
      { input: signature });
      invariant(staged?.status === 0 && Buffer.isBuffer(staged.stdout),
        'remote detached signature staging failed');
      let acknowledgement;
      try { acknowledgement = JSON.parse(staged.stdout.toString('utf8')); }
      catch { throw new Error('remote detached signature staging acknowledgement is invalid'); }
      invariant(canonicalBytes(acknowledgement).equals(staged.stdout)
        && hasExactKeys(acknowledgement, ['schemaVersion', 'kind', 'requestId', 'payloadIndex', 'signatureSha256'])
        && acknowledgement.schemaVersion === 1
        && acknowledgement.kind === 'neryth-admin-control-plane-signature-staged'
        && acknowledgement.requestId === requestId && acknowledgement.payloadIndex === index
        && acknowledgement.signatureSha256 === sha256(signature),
      'remote detached signature staging acknowledgement changed');
    });
    return { requestId: request.requestId, stagingDirectory };
  } catch (error) {
    if (outputCreated) fs.rmSync(outputRoot, { recursive: true, force: true });
    throw error;
  } finally {
    if (work !== null) fs.rmSync(work, { recursive: true, force: true });
  }
}

if (require.main === module) {
  process.stderr.write('ERROR: owner admin signing requires the fixed root-owned launcher\n');
  process.exitCode = 1;
}

module.exports = { canonicalBytes, fetchAndSign, fixedSshArguments, parseArguments, sha256,
  validateRequest, withRequestId };
