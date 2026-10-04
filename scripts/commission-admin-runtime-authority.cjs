#!/usr/local/libexec/neryth-gate/node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const HEX40 = /^[a-f0-9]{40}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const SSH_KEYGEN = '/usr/bin/ssh-keygen';
const GIT = '/usr/bin/git';
const GPG = '/usr/bin/gpg';
const COMMISSIONER_PATH = '/usr/local/libexec/neryth-gate/commission-admin-runtime-authority.cjs';
const OWNER_ATTESTATION_SOURCE = 'owner-attestations';
const ORIGIN_DIRECT_ABORT_PROBE = `'use strict';
const https=require('node:https');
const started=Date.now();let tlsVerified=false,settled=false;
const finish=(ok,error=null)=>{if(settled)return;settled=true;clearTimeout(deadline);if(!ok){process.stderr.write(String(error&&error.message||error||'direct abort failed')+'\\n');process.exit(1);}process.stdout.write(JSON.stringify({schemaVersion:1,kind:'neryth-origin-direct-abort-proof',observedAt:new Date().toISOString().replace(/\\.\\d{3}Z$/,'Z'),directTlsVerified:true,directOriginAborted:true,durationMs:Date.now()-started})+'\\n');};
const request=https.request({hostname:'app.neryth.com',servername:'app.neryth.com',path:'/api/v1/health',method:'GET',timeout:5000,lookup:(_h,_o,cb)=>cb(null,'127.0.0.1',4)},response=>{response.resume();response.once('end',()=>finish(false,new Error('direct origin returned HTTP')));});
request.once('socket',socket=>socket.once('secureConnect',()=>{tlsVerified=socket.authorized;}));
request.once('timeout',()=>request.destroy(Object.assign(new Error('direct origin probe timed out'),{code:'ETIMEDOUT'})));
request.once('error',error=>{if(tlsVerified&&['ECONNRESET','EPIPE','ECONNABORTED'].includes(error.code))finish(true);else finish(false,error);});
const deadline=setTimeout(()=>request.destroy(Object.assign(new Error('direct origin probe deadline exceeded'),{code:'ETIMEDOUT'})),7000);request.end();`;

// This bootstrap contract is intentionally data-only. The root commissioner must never require or
// execute the not-yet-verified producer that it is responsible for installing. The focused contract
// test compares every exported path/principal/namespace with the release producer and fails on drift.
const RUNTIME_CONTRACT = Object.freeze({
  PRODUCER_PATH: '/usr/local/libexec/neryth-gate/produce-admin-control-plane-runtime-acceptance.cjs',
  OBSERVER_PATH: '/usr/local/libexec/neryth-gate/neryth-admin-runtime-observer.cjs',
  SAMPLER_PATH: '/usr/local/libexec/neryth-gate/sample-server-switch-candidate-resources.sh',
  INSTALL_RECEIPT_PATH: '/var/lib/neryth/gate-install/runtime-acceptance-install.json',
  BILLING_RECEIPT_PATH: '/var/lib/neryth/admin-control-plane-cutover/openai-billing-readback.json',
  BACKUP_RECEIPT_PATH: '/var/lib/neryth/admin-control-plane-cutover/owner-mac-backup-restore.json',
  RECEIPT_PATH: '/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json',
  SIGNATURE_PATH: '/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json.sig',
  SIGNING_REQUEST_PATH: '/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json.signing-request.json',
  SIGNATURE_FINALIZER_PATH: '/usr/local/libexec/neryth-gate/finalize-admin-runtime-acceptance-signature',
  CUTOVER_CONFIG_PATH: '/etc/neryth/admin-control-plane-cutover.json',
  CUTOVER_TRUST_ROOT_PATH: '/etc/neryth/admin-control-plane.allowed_signers',
  CUTOVER_RECIPIENT_PATH: '/etc/neryth/admin-control-plane-recipient.asc',
  SIGNING_PRINCIPAL: 'neryth-admin-runtime-acceptance-v1',
  SIGNING_NAMESPACE: 'neryth-admin-runtime-acceptance',
  TRUST_ROOT_PATH: '/etc/neryth/admin-runtime-acceptance.allowed_signers',
  BILLING_TRUST_ROOT_PATH: '/etc/neryth/openai-billing.allowed_signers',
  BACKUP_TRUST_ROOT_PATH: '/etc/neryth/owner-mac-recovery.allowed_signers',
});

function canonicalBytes(value) {
  invariant(isPlainObject(value), 'canonical JSON root must be an object');
  return Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function rejectSensitive(value, location = '$') {
  const names = /(?:secret|password|token|credential|api.?key|private.?key|database.?url|smtp.?user|email|person|ipaddress)$|^name$/i;
  if (Array.isArray(value)) return value.forEach((child, index) => rejectSensitive(child, `${location}[${index}]`));
  if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      invariant(!names.test(key), `sensitive field is forbidden at ${location}.${key}`);
      rejectSensitive(child, `${location}.${key}`);
    }
  } else if (typeof value === 'string') {
    invariant(!/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|postgres(?:ql)?:\/\/|-----BEGIN |\bsk-[A-Za-z0-9_-]+|[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/i.test(value),
      `sensitive value is forbidden at ${location}`);
  }
}

const runtime = Object.freeze({ ...RUNTIME_CONTRACT, canonicalBytes, sha256, rejectSensitive });

function atomicMovePathForPlatform(platform = process.platform) {
  if (platform === 'linux') return '/usr/bin/mv';
  if (platform === 'darwin') return '/bin/mv';
  throw new Error(`unsupported atomic move platform: ${platform}`);
}

function atomicMoveNoReplaceMechanism(platform = process.platform) {
  if (platform === 'linux') return 'gnu-mv-n-renameat2-noreplace';
  if (platform === 'darwin') return 'bsd-mv-n-exclusive-rename';
  throw new Error(`unsupported atomic move platform: ${platform}`);
}

function probeAtomicMoveDestinationInsertionRace(toolPath, spawn = spawnSync) {
  const probeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-mv-race-probe-'));
  try {
    const source = path.join(probeRoot, 'source');
    const destination = path.join(probeRoot, 'destination');
    const sourceBytes = Buffer.from('journal-owned\n');
    const foreignBytes = Buffer.from('foreign-inserted-after-precheck\n');
    fs.writeFileSync(source, sourceBytes, { mode: 0o600 });
    invariant(!fs.existsSync(destination),
      'commission atomic move destination precheck is not empty');
    // This is the exact caller race: the foreign inode appears after the
    // destination precheck and immediately before the commissioned mv executes.
    fs.writeFileSync(destination, foreignBytes, { mode: 0o600 });
    const foreign = fs.lstatSync(destination);
    const result = spawn(toolPath, ['-n', source, destination], { shell: false,
      encoding: 'buffer', timeout: 10000, cwd: '/', env: { PATH: '/usr/bin:/bin',
        HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' } });
    const after = fs.lstatSync(destination);
    invariant(result && [0, 1].includes(result.status) && fs.readFileSync(source).equals(sourceBytes)
      && fs.readFileSync(destination).equals(foreignBytes)
      && after.dev === foreign.dev && after.ino === foreign.ino,
    'commission atomic move destination-insertion race probe failed');
    return 'PASS_DESTINATION_INSERTION_RACE';
  } finally { fs.rmSync(probeRoot, { recursive: true, force: true }); }
}

function measureAtomicMoveAuthority(platform = process.platform, spawn = spawnSync) {
  const toolPath = atomicMovePathForPlatform(platform);
  const before = fs.lstatSync(toolPath, { bigint: true });
  invariant(before.isFile() && !before.isSymbolicLink() && fs.realpathSync(toolPath) === toolPath
    && before.uid === 0n && before.nlink === 1n && (before.mode & 0o022n) === 0n
    && (before.mode & 0o111n) !== 0n, 'commission atomic move authority is unsafe');
  const descriptor = fs.openSync(toolPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let bytes;
  try {
    const opened = fs.fstatSync(descriptor, { bigint: true });
    invariant(opened.dev === before.dev && opened.ino === before.ino && opened.size === before.size,
      'commission atomic move authority changed while opening');
    bytes = fs.readFileSync(descriptor);
  } finally { fs.closeSync(descriptor); }
  const noReplaceProbe = probeAtomicMoveDestinationInsertionRace(toolPath, spawn);
  const after = fs.lstatSync(toolPath, { bigint: true });
  invariant(after.dev === before.dev && after.ino === before.ino && after.size === before.size,
    'commission atomic move authority changed during probe');
  return { platform, path: toolPath, realPath: toolPath, sha256: sha256(bytes), bytes: bytes.length,
    mode: Number(before.mode & 0o777n), uid: Number(before.uid), gid: Number(before.gid),
    dev: before.dev.toString(), ino: before.ino.toString(), nlink: Number(before.nlink),
    noReplaceMechanism: atomicMoveNoReplaceMechanism(platform), noReplaceProbe };
}

function validateAtomicMoveAuthority(value, expected = measureAtomicMoveAuthority(value?.platform)) {
  invariant(exactKeys(value, ['platform', 'path', 'realPath', 'sha256', 'bytes', 'mode', 'uid',
    'gid', 'dev', 'ino', 'nlink', 'noReplaceMechanism', 'noReplaceProbe'])
    && ['linux', 'darwin'].includes(value.platform)
    && value.path === atomicMovePathForPlatform(value.platform) && value.realPath === value.path
    && HEX64.test(value.sha256 || '') && Number.isSafeInteger(value.bytes) && value.bytes > 0
    && value.uid === 0 && Number.isSafeInteger(value.gid) && /^\d+$/.test(value.dev || '')
    && /^\d+$/.test(value.ino || '') && value.nlink === 1
    && value.noReplaceMechanism === atomicMoveNoReplaceMechanism(value.platform)
    && value.noReplaceProbe === 'PASS_DESTINATION_INSERTION_RACE'
    && canonicalBytes(value).equals(canonicalBytes(expected)),
  'commission atomic move authority binding drifted');
  return value;
}

const LAYOUT = Object.freeze({
  commissioner: COMMISSIONER_PATH,
  producer: runtime.PRODUCER_PATH,
  observer: runtime.OBSERVER_PATH,
  sampler: runtime.SAMPLER_PATH,
  installReceipt: runtime.INSTALL_RECEIPT_PATH,
  installSignature: `${runtime.INSTALL_RECEIPT_PATH}.sig`,
  commissionReceipt: '/var/lib/neryth/gate-install/runtime-authority-commission.json',
  commissionSignature: '/var/lib/neryth/gate-install/runtime-authority-commission.json.sig',
  billingReceipt: runtime.BILLING_RECEIPT_PATH,
  recoveryReceipt: runtime.BACKUP_RECEIPT_PATH,
  cutoverConfig: runtime.CUTOVER_CONFIG_PATH,
  cutoverRecipient: runtime.CUTOVER_RECIPIENT_PATH,
  samplerWrapper: '/usr/local/libexec/neryth-gate/run-server-switch-candidate-resource-sample',
  samplerWrapperInternal: '/usr/local/libexec/neryth-gate/run-server-switch-candidate-resource-sample.cjs',
  originGuard: '/usr/local/libexec/neryth-gate/server-switch-origin-guard',
  originGuardInternal: '/usr/local/libexec/neryth-gate/server-switch-origin-guard.cjs',
  evidenceExporter: '/usr/local/libexec/neryth-gate/export-server-switch-candidate-evidence',
  evidenceExporterInternal: '/usr/local/libexec/neryth-gate/export-server-switch-candidate-evidence.cjs',
  runtimeFinalizer: runtime.SIGNATURE_FINALIZER_PATH,
  runtimeFinalizerInternal: '/usr/local/libexec/neryth-gate/finalize-admin-runtime-acceptance-signature.cjs',
  adminTransfer: '/usr/local/libexec/neryth-admin-control-plane-transfer',
  adminTransferInternal: '/usr/local/libexec/neryth-gate/neryth-admin-control-plane-transfer.cjs',
  fixtureWrapper: '/usr/local/libexec/neryth-gate/run-server-switch-candidate-fixture',
  fixtureWrapperInternal: '/usr/local/libexec/neryth-gate/run-server-switch-candidate-fixture.cjs',
  fixtureContract: '/usr/local/libexec/neryth-gate/server-switch-candidate-fixture-contract.cjs',
  composeConfig: '/usr/local/libexec/neryth-gate/docker-compose.prod.yml',
  dockerConfig: '/etc/neryth/docker-cli/config.json',
  sudoers: '/etc/sudoers.d/neryth-server-switch-candidate',
  adminSudoers: '/etc/sudoers.d/neryth-admin-control-plane-transfer',
  originStateRoot: '/var/lib/neryth/server-switch-origin',
  fixtureStateRoot: '/var/lib/neryth/server-switch-candidate-fixture',
  dockerConfigRoot: '/etc/neryth/docker-cli',
  stagingRoot: '/var/lib/neryth/runtime-authority-staging',
  journalRoot: '/var/lib/neryth/gate-install/runtime-authority-journal',
  ownerStagingRoot: '/var/lib/neryth/runtime-owner-attestation-staging',
  ownerJournalRoot: '/var/lib/neryth/gate-install/runtime-owner-attestation-import-journal',
  sourceRoot: (sha) => `/srv/neryth-rehearsals/${sha}/source`,
});

const AUTHORITIES = Object.freeze({
  install: Object.freeze({ principal: 'neryth-runtime-acceptance-installer-v1',
    namespace: 'neryth-runtime-acceptance-install',
    trustRoot: '/etc/neryth/runtime-acceptance-install.allowed_signers',
    stagingName: 'runtime-acceptance-install.allowed_signers' }),
  commission: Object.freeze({ principal: 'neryth-runtime-authority-commission-v1',
    namespace: 'neryth-runtime-authority-commission',
    trustRoot: '/etc/neryth/runtime-authority-commission.allowed_signers',
    stagingName: 'runtime-authority-commission.allowed_signers' }),
  runtime: Object.freeze({ principal: runtime.SIGNING_PRINCIPAL, namespace: runtime.SIGNING_NAMESPACE,
    trustRoot: runtime.TRUST_ROOT_PATH, stagingName: 'admin-runtime-acceptance.allowed_signers' }),
  billing: Object.freeze({ principal: 'neryth-openai-billing-readback-v1',
    namespace: 'neryth-openai-billing-readback', trustRoot: runtime.BILLING_TRUST_ROOT_PATH,
    stagingName: 'openai-billing.allowed_signers' }),
  recovery: Object.freeze({ principal: 'neryth-owner-mac-recovery-v1',
    namespace: 'neryth-owner-mac-recovery', trustRoot: runtime.BACKUP_TRUST_ROOT_PATH,
    stagingName: 'owner-mac-recovery.allowed_signers' }),
  cutover: Object.freeze({ principal: 'neryth-admin-cutover-v1',
    namespace: 'neryth-admin-control-plane-cutover', trustRoot: runtime.CUTOVER_TRUST_ROOT_PATH,
    stagingName: 'admin-control-plane.allowed_signers' }),
});

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function assertOriginAbsentRecoveryState({ journalExists, overrideExists, stateResidues,
  containerTempExists, watchdogTimerLoadState, watchdogServiceLoadState }) {
  invariant(journalExists === false && overrideExists === false,
    'origin absent recovery contains partial durable state');
  invariant(Array.isArray(stateResidues) && stateResidues.length === 0,
    'origin absent recovery contains foreign state residue');
  invariant(containerTempExists === false,
    'origin absent recovery contains container override residue');
  invariant(watchdogTimerLoadState === 'not-found' && watchdogServiceLoadState === 'not-found',
    'origin absent recovery contains watchdog residue');
  return true;
}

function assertFrontendSampleProvenance({ sample, expectedSha, before, after }) {
  invariant(/^[0-9a-f]{40}$/.test(expectedSha || ''), 'frontend expected release is invalid');
  for (const [label, proof] of [['before', before], ['after', after]]) {
    invariant(exactKeys(proof, ['containerId', 'imageId', 'sourceRevision'])
      && /^[0-9a-f]{64}$/.test(proof.containerId || '')
      && /^sha256:[0-9a-f]{64}$/.test(proof.imageId || '')
      && proof.sourceRevision === expectedSha,
    'frontend ' + label + ' image authority is invalid');
  }
  invariant(before.containerId === after.containerId && before.imageId === after.imageId
    && before.sourceRevision === after.sourceRevision,
  'frontend image authority changed during sample');
  invariant(isPlainObject(sample) && sample.releaseSha === expectedSha
    && exactKeys(sample.images, ['backend', 'worker', 'frontend'])
    && sample.images.frontend === after.imageId
    && exactKeys(sample.containers, ['backend', 'worker', 'frontend']),
  'resource sample identity is invalid');
  const frontend = sample.containers.frontend;
  invariant(exactKeys(frontend, ['imageId', 'sourceRevision', 'memoryUsedPercent', 'running',
    'healthy', 'restartCount'])
    && frontend.imageId === after.imageId && frontend.sourceRevision === after.sourceRevision
    && Number.isFinite(frontend.memoryUsedPercent) && frontend.memoryUsedPercent >= 0
    && frontend.running === true && frontend.healthy === true && frontend.restartCount === 0,
  'resource sample frontend provenance mismatch');
  return true;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function exactKeys(value, keys) {
  return isPlainObject(value) && Object.keys(value).join('\0') === keys.join('\0');
}

function assertSafeDirectory(directory, expectedUid, ownerOnly = true) {
  invariant(path.isAbsolute(directory) && path.normalize(directory) === directory,
    'authority directory must be canonical and absolute');
  const stat = fs.lstatSync(directory);
  invariant(stat.isDirectory() && !stat.isSymbolicLink() && fs.realpathSync(directory) === directory
    && stat.uid === expectedUid && (stat.mode & 0o022) === 0
    && (!ownerOnly || (stat.mode & 0o077) === 0),
  `authority directory is unsafe: ${directory}`);
  return stat;
}

function assertRootTool(file) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file, 'system tool path is invalid');
  const stat = fs.lstatSync(file);
  invariant(stat.isFile() && !stat.isSymbolicLink() && fs.realpathSync(file) === file
    && stat.uid === 0 && stat.nlink === 1 && (stat.mode & 0o022) === 0
    && (stat.mode & 0o111) !== 0, `system tool authority is unsafe: ${file}`);
}

function readSecureFile(file, expectedUid, { exactMode = 0o600, maxBytes = 4 * 1024 * 1024,
  parentOwnerOnly = true } = {}) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file, 'authority file path is invalid');
  const parent = path.dirname(file);
  const parentBefore = assertSafeDirectory(parent, expectedUid, parentOwnerOnly);
  const before = fs.lstatSync(file);
  invariant(before.isFile() && !before.isSymbolicLink() && fs.realpathSync(file) === file
    && before.uid === expectedUid && before.nlink === 1 && (before.mode & 0o777) === exactMode
    && before.size > 0 && before.size <= maxBytes, `authority file is unsafe: ${file}`);
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let opened;
  let bytes;
  try {
    opened = fs.fstatSync(descriptor);
    invariant(opened.dev === before.dev && opened.ino === before.ino && opened.size === before.size
      && opened.nlink === 1, `authority file changed while opening: ${file}`);
    bytes = fs.readFileSync(descriptor);
  } finally { fs.closeSync(descriptor); }
  const after = fs.lstatSync(file);
  invariant(after.dev === opened.dev && after.ino === opened.ino && after.size === opened.size
    && after.nlink === 1, `authority file changed while reading: ${file}`);
  const parentAfter = fs.lstatSync(parent);
  invariant(parentAfter.dev === parentBefore.dev && parentAfter.ino === parentBefore.ino,
    `authority parent changed while reading: ${parent}`);
  return bytes;
}

function readImmutableSource(file, expectedUid, maxBytes = 4 * 1024 * 1024) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file, 'source file path is invalid');
  const parent = path.dirname(file);
  const parentBefore = assertSafeDirectory(parent, expectedUid, false);
  const before = fs.lstatSync(file);
  invariant(before.isFile() && !before.isSymbolicLink() && fs.realpathSync(file) === file
    && before.uid === expectedUid && before.nlink === 1 && (before.mode & 0o022) === 0
    && before.size > 0 && before.size <= maxBytes, `source authority is unsafe: ${file}`);
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(descriptor);
    invariant(opened.dev === before.dev && opened.ino === before.ino && opened.size === before.size
      && opened.uid === expectedUid && opened.nlink === 1 && (opened.mode & 0o022) === 0,
      `source changed while opening: ${file}`);
    const bytes = fs.readFileSync(descriptor);
    const after = fs.lstatSync(file);
    invariant(after.dev === opened.dev && after.ino === opened.ino && after.size === opened.size
      && after.uid === expectedUid && after.nlink === 1 && (after.mode & 0o022) === 0,
    `source changed while reading: ${file}`);
    const parentAfter = fs.lstatSync(parent);
    invariant(parentAfter.dev === parentBefore.dev && parentAfter.ino === parentBefore.ino,
      `source parent changed while reading: ${parent}`);
    return bytes;
  } finally { fs.closeSync(descriptor); }
}

function assertImmutableTree(root, expectedUid) {
  assertSafeDirectory(root, expectedUid);
  const visit = (entry) => {
    const stat = fs.lstatSync(entry);
    invariant(!stat.isSymbolicLink() && stat.uid === expectedUid && (stat.mode & 0o022) === 0,
      `source tree authority is unsafe: ${entry}`);
    if (stat.isDirectory()) {
      invariant(fs.realpathSync(entry) === entry, `source tree path is redirected: ${entry}`);
      for (const name of fs.readdirSync(entry).sort()) visit(path.join(entry, name));
    } else invariant(stat.isFile() && stat.nlink === 1, `source tree file is not single-link: ${entry}`);
  };
  visit(root);
}

function parseAllowedSigner(bytes) {
  const text = Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes);
  invariant(!/PRIVATE KEY|BEGIN [A-Z ]+KEY/i.test(text), 'private-key material is forbidden in trust staging');
  invariant(/^[^\s]+ ssh-ed25519 [A-Za-z0-9+/]+={0,2}\n$/.test(text),
    'allowed signer must contain exactly one SSH Ed25519 public key');
  const [principal, algorithm, publicKey] = text.trim().split(' ');
  return { principal, algorithm, publicKey, publicKeySha256: runtime.sha256(Buffer.from(`${algorithm} ${publicKey}`)) };
}

function parseCanonical(bytes, label) {
  let value;
  try { value = JSON.parse(bytes); } catch { throw new Error(`${label} is not JSON`); }
  invariant(runtime.canonicalBytes(value).equals(bytes), `${label} is not canonical JSON`);
  return value;
}

function validateConnection(value, target = false) {
  const keys = target ? ['host', 'port', 'adminDatabase', 'user', 'passwordPath']
    : ['host', 'port', 'database', 'user', 'passwordPath'];
  invariant(exactKeys(value, keys), 'cutover connection must have exact keys');
  invariant(/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(value.host || '')
    && Number.isInteger(value.port) && value.port >= 1 && value.port <= 65535,
  'cutover connection host or port is invalid');
  const database = target ? value.adminDatabase : value.database;
  invariant(/^[a-z_][a-z0-9_]{0,62}$/.test(database || '')
    && /^[a-z_][a-z0-9_]{0,62}$/.test(value.user || '')
    && path.isAbsolute(value.passwordPath || '') && path.normalize(value.passwordPath) === value.passwordPath,
  'cutover connection database, user or password path is invalid');
}

function validateSourceDatabaseBinding(sourceDatabaseNames, hostinger, datahost) {
  invariant(Array.isArray(sourceDatabaseNames) && sourceDatabaseNames.length === 2
    && sourceDatabaseNames.every((name) => /^[a-z_][a-z0-9_]{0,62}$/.test(name)),
  'source database identity set is invalid');
  invariant(sourceDatabaseNames[0] === hostinger.database
    && sourceDatabaseNames[1] === datahost.database,
  'cutover source database binding is invalid');
  const normalizedEndpoint = ({ host, port }) => `${host.toLowerCase().replace(/\.$/, '')}\0${port}`;
  invariant(normalizedEndpoint(hostinger) !== normalizedEndpoint(datahost),
    'cutover source database endpoints must be distinct');
  return true;
}

function validateCutoverConfig(value, layout = LAYOUT) {
  const keys = ['schemaVersion', 'targetDatabase', 'sourceDatabaseNames', 'appRole', 'hostinger',
    'datahost', 'target', 'migrationImage', 'allowedFunctionSignatures',
    'encryptionRecipientPath', 'uploadsPath', 'redis'];
  invariant(exactKeys(value, keys) && value.schemaVersion === 1,
    'cutover configuration must have exact keys');
  invariant(/^neryth_(?:cutover|reverse)_(?:rehearsal|final)$/.test(value.targetDatabase || '')
    && Array.isArray(value.sourceDatabaseNames) && value.sourceDatabaseNames.length === 2
    && value.sourceDatabaseNames.every((name) => /^[a-z_][a-z0-9_]{0,62}$/.test(name))
    && !value.sourceDatabaseNames.includes(value.targetDatabase),
  'cutover database identities are invalid');
  invariant(/^[a-z_][a-z0-9_]{0,62}$/.test(value.appRole || '')
    && value.appRole !== 'postgres' && !value.appRole.startsWith('pg_'),
  'cutover application role is invalid');
  validateConnection(value.hostinger);
  validateConnection(value.datahost);
  validateConnection(value.target, true);
  validateSourceDatabaseBinding(value.sourceDatabaseNames, value.hostinger, value.datahost);
  invariant(exactKeys(value.migrationImage, ['id', 'digest', 'user'])
    && /^sha256:[a-f0-9]{64}$/.test(value.migrationImage.id || '')
    && /^[a-z0-9][a-z0-9._/-]{0,127}@sha256:[a-f0-9]{64}$/.test(value.migrationImage.digest || '')
    && /^[1-9][0-9]{0,9}:[1-9][0-9]{0,9}$/.test(value.migrationImage.user || ''),
  'cutover migration image binding is invalid');
  invariant(Array.isArray(value.allowedFunctionSignatures)
    && value.allowedFunctionSignatures.length <= 256
    && new Set(value.allowedFunctionSignatures).size === value.allowedFunctionSignatures.length
    && value.allowedFunctionSignatures.every((signature) =>
      /^(?:public|pgboss)\.[a-z_][a-z0-9_]*\([a-z0-9_, [\]]*\)$/.test(signature)),
  'cutover function allowlist is invalid');
  invariant(value.encryptionRecipientPath === layout.cutoverRecipient
    && path.isAbsolute(value.uploadsPath || '') && path.normalize(value.uploadsPath) === value.uploadsPath,
  'cutover public recipient or uploads path is invalid');
  invariant(exactKeys(value.redis, ['host', 'port', 'user', 'passwordPath'])
    && /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(value.redis.host || '')
    && Number.isInteger(value.redis.port) && value.redis.port >= 1 && value.redis.port <= 65535
    && /^[a-z_][a-z0-9_]{0,62}$/.test(value.redis.user || '')
    && path.isAbsolute(value.redis.passwordPath || '')
    && path.normalize(value.redis.passwordPath) === value.redis.passwordPath,
  'cutover Redis authority is invalid');
  runtime.rejectSensitive(value);
  return value;
}

function validatePublicRecipient(bytes, spawn = spawnSync) {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 64 * 1024,
    'encryption recipient is empty or oversized');
  const text = bytes.toString('utf8');
  invariant(!/PRIVATE KEY|SECRET KEY|BEGIN [A-Z ]*PRIVATE/i.test(text)
    && /^-----BEGIN PGP PUBLIC KEY BLOCK-----\r?\n[\s\S]+\r?\n-----END PGP PUBLIC KEY BLOCK-----\r?\n$/.test(text)
    && (text.match(/-----BEGIN PGP PUBLIC KEY BLOCK-----/g) || []).length === 1,
  'encryption recipient must be exactly one armored public key');
  assertRootTool(GPG);
  const result = spawn(GPG, ['--batch', '--no-tty', '--no-options', '--with-colons',
    '--import-options', 'show-only', '--show-keys'], { input: bytes, encoding: 'utf8', shell: false,
    timeout: 10000, env: { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' } });
  invariant(result.status === 0, 'encryption recipient public-key inspection failed');
  let primaryKeys = 0;
  let awaitingFingerprint = false;
  const fingerprints = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    const fields = line.split(':');
    if (fields[0] === 'pub') { primaryKeys += 1; awaitingFingerprint = true; }
    else if (fields[0] === 'sub') awaitingFingerprint = false;
    else if (fields[0] === 'fpr' && awaitingFingerprint) {
      invariant(/^[A-Fa-f0-9]{40,64}$/.test(fields[9] || ''),
        'encryption recipient primary fingerprint is invalid');
      fingerprints.push(fields[9].toLowerCase());
      awaitingFingerprint = false;
    }
  }
  invariant(primaryKeys === 1 && fingerprints.length === 1,
    'encryption recipient must contain exactly one primary key');
  return { fingerprint: fingerprints[0], sha256: runtime.sha256(bytes) };
}

function trampolineBytes(internalPath) {
  return Buffer.from(`#!/bin/sh
set -eu
unset ENV BASH_ENV CDPATH GLOBIGNORE NODE_OPTIONS NODE_PATH LD_PRELOAD LD_LIBRARY_PATH
[ "$(/usr/bin/id -u)" = 0 ] || exit 70
[ "\${SUDO_USER-}" = nerythdeploy ] || exit 71
[ "\${SUDO_UID-}" = "$(/usr/bin/id -u nerythdeploy)" ] || exit 72
exec /usr/bin/env -i PATH=/usr/local/libexec/neryth-gate:/usr/bin:/bin LANG=C LC_ALL=C TZ=UTC \
  NERYTH_SUDO_USER=nerythdeploy /usr/local/libexec/neryth-gate/node ${internalPath} "$@"
`, 'utf8');
}

function adminTransferTrampolineBytes(layout = LAYOUT) {
  return Buffer.from(`#!/bin/sh
set -eu
unset ENV BASH_ENV CDPATH GLOBIGNORE NODE_OPTIONS NODE_PATH LD_PRELOAD LD_LIBRARY_PATH
[ "$(/usr/bin/id -u)" = 0 ] || exit 70
caller=root
if [ "\${SUDO_USER-}" = nerythdeploy ]; then
  [ "\${SUDO_UID-}" = "$(/usr/bin/id -u nerythdeploy)" ] || exit 71
  caller=nerythdeploy
elif [ -n "\${SUDO_USER-}" ]; then
  exit 72
fi
exec /usr/bin/env -i PATH=/usr/local/libexec/neryth-gate:/usr/bin:/bin LANG=C LC_ALL=C TZ=UTC \
  NERYTH_TRANSFER_CALLER="$caller" /usr/local/libexec/neryth-gate/node ${layout.adminTransferInternal} "$@"
`, 'utf8');
}

function adminTransferSudoersBytes(layout = LAYOUT) {
  const hex64 = '[0-9a-f]{64}';
  const index = '(0|[1-9]|1[0-5])';
  const commands = [
    `${layout.adminTransfer} ^--export-sign-request --request-id ${hex64}$`,
    `${layout.adminTransfer} ^--export-sign-payload --request-id ${hex64} --payload-index ${index}$`,
    `${layout.adminTransfer} ^--stage-signature --request-id ${hex64} --payload-index ${index}$`,
  ];
  return Buffer.from(`Defaults!${layout.adminTransfer} env_reset,secure_path=/usr/local/libexec/neryth-gate:/usr/bin:/bin
${commands.map((command) => `nerythdeploy ALL=(root) NOPASSWD: NOSETENV: ${command}`).join('\n')}
`, 'utf8');
}

function sudoersBytes(layout = LAYOUT) {
  const hex40 = '[0-9a-f]{40}';
  const hex64 = '[0-9a-f]{64}';
  const nonce = '[0-9a-f]{32}';
  const originTail = `--expected-sha ${hex40} --run-nonce ${nonce} --request-sha256 ${hex64} --original-sha256 ${hex64} --override-sha256 ${hex64}`;
  const evidence = '(runtime-receipt|runtime-signing-request|runtime-trust|runtime-provenance|runtime-ai|runtime-email-storage|runtime-malware|runtime-monitor-zero-incidents|runtime-backup-restore|commission-receipt|commission-signature|commission-trust|install-receipt|install-signature|install-trust|runtime-signature|runtime-finalization-journal)';
  const commands = [
    `${layout.samplerWrapper} ^--expected-sha ${hex40}$`,
    `${layout.originGuard} ^preflight --expected-sha ${hex40}$`,
    `${layout.originGuard} ^arm ${originTail} --owner-ipv4 [0-9.]{7,15}$`,
    ...['apply', 'status', 'recover'].map((mode) => `${layout.originGuard} ^${mode} ${originTail}$`),
    `${layout.evidenceExporter} ^--preflight --expected-sha ${hex40}$`,
    `${layout.evidenceExporter} ^--expected-sha ${hex40} --name ${evidence}$`,
    `${layout.runtimeFinalizer} ^--preflight --expected-sha ${hex40}$`,
    `${layout.runtimeFinalizer} ^--expected-sha ${hex40} --receipt-sha256 ${hex64} --challenge-sha256 ${hex64}$`,
    ...['preflight', 'create', 'observe', 'cleanup', 'recover'].map((mode) =>
      `${layout.fixtureWrapper} ^${mode} --expected-sha ${hex40} --run-nonce ${nonce} --request-sha256 ${hex64}$`),
  ];
  return Buffer.from(`Defaults!${layout.samplerWrapper} env_reset,secure_path=/usr/local/libexec/neryth-gate:/usr/bin:/bin
Defaults!${layout.originGuard} env_reset,secure_path=/usr/local/libexec/neryth-gate:/usr/bin:/bin
Defaults!${layout.evidenceExporter} env_reset,secure_path=/usr/local/libexec/neryth-gate:/usr/bin:/bin
Defaults!${layout.runtimeFinalizer} env_reset,secure_path=/usr/local/libexec/neryth-gate:/usr/bin:/bin
Defaults!${layout.fixtureWrapper} env_reset,secure_path=/usr/local/libexec/neryth-gate:/usr/bin:/bin
${commands.map((command) => `nerythdeploy ALL=(root) NOPASSWD: NOSETENV: ${command}`).join('\n')}
`, 'utf8');
}

function requiredCommissionBindings(layout = LAYOUT, authorities = AUTHORITIES) {
  return [
    ['producer', layout.producer, 0o500],
    ['observer', layout.observer, 0o500],
    ['sampler', layout.sampler, 0o500],
    ['samplerWrapper', layout.samplerWrapper, 0o500],
    ['samplerWrapperInternal', layout.samplerWrapperInternal, 0o500],
    ['originGuard', layout.originGuard, 0o500],
    ['originGuardInternal', layout.originGuardInternal, 0o500],
    ['evidenceExporter', layout.evidenceExporter, 0o500],
    ['evidenceExporterInternal', layout.evidenceExporterInternal, 0o500],
    ['runtimeFinalizer', layout.runtimeFinalizer, 0o500],
    ['runtimeFinalizerInternal', layout.runtimeFinalizerInternal, 0o500],
    ['adminTransfer', layout.adminTransfer, 0o500],
    ['adminTransferInternal', layout.adminTransferInternal, 0o500],
    ['fixtureWrapper', layout.fixtureWrapper, 0o500],
    ['fixtureWrapperInternal', layout.fixtureWrapperInternal, 0o500],
    ['fixtureContract', layout.fixtureContract, 0o500],
    ['sudoers', layout.sudoers, 0o440],
    ['adminSudoers', layout.adminSudoers, 0o440],
    ['composeConfig', layout.composeConfig, 0o600],
    ['dockerConfig', layout.dockerConfig, 0o600],
    ['install-receipt', layout.installReceipt, 0o600],
    ['install-signature', layout.installSignature, 0o600],
    ...Object.entries(authorities).map(([kind, authority]) =>
      [`${kind}-trust`, authority.trustRoot, 0o600]),
    ['cutover-config', layout.cutoverConfig, 0o600],
    ['cutover-config-signature', `${layout.cutoverConfig}.sig`, 0o600],
    ['cutover-recipient', layout.cutoverRecipient, 0o600],
    ['cutover-recipient-signature', `${layout.cutoverRecipient}.sig`, 0o600],
  ];
}

function parseFixtureComposeBindings(bytes) {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0, 'fixture compose source is empty');
  const services = Object.create(null);
  let current = null;
  for (const line of bytes.toString('utf8').split(/\r?\n/)) {
    const service = /^ {2}([a-z][a-z0-9-]{0,62}):\s*$/.exec(line);
    if (service) {
      current = Object.hasOwn(services, service[1]) ? null : service[1];
      if (current) services[current] = { image: null, restart: null, healthcheck: false };
      continue;
    }
    if (!current) continue;
    const image = /^ {4}image:\s+([^#\s][^#]*?)\s*$/.exec(line);
    if (image) services[current].image = image[1].replace(/^(["'])(.*)\1$/, '$2');
    const restart = /^ {4}restart:\s+(["']?)([a-z-]+)\1\s*$/.exec(line);
    if (restart) services[current].restart = restart[2];
    if (/^ {4}healthcheck:\s*(?:\{\})?\s*$/.test(line)) services[current].healthcheck = true;
  }
  const bindings = {};
  for (const name of ['db', 'backend', 'redis']) {
    const value = services[name];
    invariant(value && /^[A-Za-z0-9][A-Za-z0-9._/@:-]{0,255}$/.test(value.image || '')
      && value.restart === 'always' && value.healthcheck === true,
    `fixture compose ${name} image/restart/health binding is invalid`);
    bindings[name] = value;
  }
  return bindings;
}

function commissionVerificationSource(layout = LAYOUT) {
  const required = requiredCommissionBindings(layout);
  return `
const COMMISSION_RECEIPT=${JSON.stringify(layout.commissionReceipt)},COMMISSION_RECEIPT_SIGNATURE=${JSON.stringify(layout.commissionSignature)},COMMISSION_RECEIPT_TRUST=${JSON.stringify(AUTHORITIES.commission.trustRoot)},COMMISSION_RECEIPT_PRINCIPAL=${JSON.stringify(AUTHORITIES.commission.principal)},COMMISSION_RECEIPT_NAMESPACE=${JSON.stringify(AUTHORITIES.commission.namespace)},COMMISSION_INSTALL=${JSON.stringify(layout.installReceipt)},COMMISSION_INSTALL_SIGNATURE=${JSON.stringify(layout.installSignature)},COMMISSION_INSTALL_TRUST=${JSON.stringify(AUTHORITIES.install.trustRoot)},COMMISSION_INSTALL_PRINCIPAL=${JSON.stringify(AUTHORITIES.install.principal)},COMMISSION_INSTALL_NAMESPACE=${JSON.stringify(AUTHORITIES.install.namespace)},COMMISSION_REQUIRED=Object.freeze(${JSON.stringify(required)});
function cCanonical(v){return Buffer.from(JSON.stringify(v)+'\\n');}
function cKeys(v,k){return v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).join('\\0')===k.join('\\0');}
function cAncestors(p){let d=path.dirname(p);for(;;){const s=fs.lstatSync(d);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(d)!==d||s.uid!==0||(s.mode&0o022)!==0)throw Error('unsafe commission ancestor: '+d);if(d==='/')break;d=path.dirname(d);}}
function cRead(p,m,max=8388608,size=null){if(!path.isAbsolute(p)||path.normalize(p)!==p)throw Error('noncanonical commission path');cAncestors(p);const s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||fs.realpathSync(p)!==p||s.uid!==0||s.nlink!==1||(s.mode&0o777)!==m||s.size<1||s.size>max||(size!==null&&s.size!==size))throw Error('unsafe commissioned artifact: '+p);const f=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const o=fs.fstatSync(f);if(o.dev!==s.dev||o.ino!==s.ino||o.uid!==0||o.nlink!==1||o.size!==s.size||(o.mode&0o777)!==m)throw Error('commissioned artifact raced: '+p);const b=fs.readFileSync(f),a=fs.lstatSync(p);if(a.dev!==o.dev||a.ino!==o.ino||a.size!==o.size||a.nlink!==1)throw Error('commissioned artifact changed: '+p);return b;}finally{fs.closeSync(f);}}
function cHash(b){return crypto.createHash('sha256').update(b).digest('hex');}
function cSshsig(bytes,signature,trust,principal,namespace,label){cRead(signature,0o600,131072);cRead(trust,0o600,131072);const z=spawnSync('/usr/bin/ssh-keygen',['-Y','verify','-f',trust,'-I',principal,'-n',namespace,'-s',signature],{input:bytes,encoding:'utf8',shell:false,timeout:10000,env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C',TZ:'UTC'}});if(z.status!==0)throw Error(label+' SSHSIG verification failed');}
function cVerify(sha){const cb=cRead(COMMISSION_RECEIPT,0o600),r=JSON.parse(cb);if(cCanonical(r).compare(cb)!==0||!cKeys(r,['schemaVersion','kind','releaseSha','sourceTree','installReceiptSha256','commissionId','installedAt','moveAuthority','artifacts'])||r.schemaVersion!==1||r.kind!=='neryth-runtime-authority-commission'||r.releaseSha!==sha||!/^[0-9a-f]{40}$/.test(r.sourceTree)||!/^[0-9a-f]{64}$/.test(r.installReceiptSha256)||!/^[0-9a-f]{64}$/.test(r.commissionId)||!/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z$/.test(r.installedAt)||!r.moveAuthority||r.moveAuthority.platform!=='linux'||r.moveAuthority.path!=='/usr/bin/mv'||r.moveAuthority.realPath!=='/usr/bin/mv'||!/^[0-9a-f]{64}$/.test(r.moveAuthority.sha256||'')||r.moveAuthority.uid!==0||r.moveAuthority.nlink!==1||r.moveAuthority.noReplaceMechanism!=='gnu-mv-n-renameat2-noreplace'||r.moveAuthority.noReplaceProbe!=='PASS_DESTINATION_INSERTION_RACE'||!Array.isArray(r.artifacts)||r.artifacts.length!==32)throw Error('commission receipt identity invalid');cSshsig(cb,COMMISSION_RECEIPT_SIGNATURE,COMMISSION_RECEIPT_TRUST,COMMISSION_RECEIPT_PRINCIPAL,COMMISSION_RECEIPT_NAMESPACE,'commission receipt');const kinds=new Set(),paths=new Set(),byKind=new Map();for(const a of r.artifacts){if(!cKeys(a,['kind','path','sha256','bytes','mode'])||typeof a.kind!=='string'||!path.isAbsolute(a.path)||path.normalize(a.path)!==a.path||!/^[0-9a-f]{64}$/.test(a.sha256)||!Number.isInteger(a.bytes)||a.bytes<1||a.bytes>8388608||![0o440,0o500,0o600].includes(a.mode)||kinds.has(a.kind)||paths.has(a.path))throw Error('commission artifact binding invalid');kinds.add(a.kind);paths.add(a.path);byKind.set(a.kind,a);const b=cRead(a.path,a.mode,8388608,a.bytes);if(cHash(b)!==a.sha256)throw Error('commissioned artifact digest drifted: '+a.kind);}for(const [kind,p,m] of COMMISSION_REQUIRED){const a=byKind.get(kind);if(!a||a.path!==p||a.mode!==m)throw Error('required commissioned authority missing: '+kind);}const mv=cRead('/usr/bin/mv',r.moveAuthority.mode,8388608,r.moveAuthority.bytes);if(cHash(mv)!==r.moveAuthority.sha256)throw Error('commissioned atomic move authority drifted');const ib=cRead(COMMISSION_INSTALL,0o600);if(cHash(ib)!==r.installReceiptSha256)throw Error('signed install receipt digest drifted');let install;try{install=JSON.parse(ib);}catch{throw Error('signed install receipt is not JSON');}if(cCanonical(install).compare(ib)!==0||install.releaseSha!==sha||install.sourceTree!==r.sourceTree)throw Error('signed install receipt identity drifted');const plan={schemaVersion:1,kind:'neryth-runtime-authority-commission-plan',releaseSha:r.releaseSha,sourceTree:r.sourceTree,installReceiptSha256:r.installReceiptSha256,moveAuthority:r.moveAuthority,artifacts:r.artifacts};if(cHash(cCanonical(plan))!==r.commissionId)throw Error('commission id mismatch');cSshsig(ib,COMMISSION_INSTALL_SIGNATURE,COMMISSION_INSTALL_TRUST,COMMISSION_INSTALL_PRINCIPAL,COMMISSION_INSTALL_NAMESPACE,'install receipt');return {bytes:cb,receipt:r};}
function cPreflight(v,tool){return cCanonical({schemaVersion:1,kind:'neryth-runtime-authority-preflight',tool,releaseSha:v.receipt.releaseSha,sourceTree:v.receipt.sourceTree,installReceiptSha256:v.receipt.installReceiptSha256,commissionId:v.receipt.commissionId,commissionReceiptSha256:cHash(v.bytes),artifactCount:v.receipt.artifacts.length,artifacts:v.receipt.artifacts,ready:true});}
`;
}

function samplerInternalBytes({ layout = LAYOUT, samplerSha256, composeSha256, dockerConfigSha256 }) {
  return Buffer.from(`#!/usr/local/libexec/neryth-gate/node
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const S=${JSON.stringify(layout.sampler)},C=${JSON.stringify(layout.composeConfig)},D=${JSON.stringify(layout.dockerConfig)};
const DOCKER='/usr/bin/docker',DOCKER_ROOT=path.dirname(D),H=x=>crypto.createHash('sha256').update(x).digest('hex');
${commissionVerificationSource(layout)}
function safe(p,m){const s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||fs.realpathSync(p)!==p||s.uid!==0||s.nlink!==1||(s.mode&0o777)!==m)throw Error('unsafe root authority: '+p);const f=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{return fs.readFileSync(f);}finally{fs.closeSync(f);}}
function inv(v,m){if(!v)throw Error(m);}
const invariant=inv,exactKeys=cKeys,isPlainObject=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
${assertFrontendSampleProvenance.toString()}
function docker(args,max=4194304){const r=spawnSync(DOCKER,['--config',DOCKER_ROOT,...args],{encoding:'utf8',shell:false,timeout:30000,maxBuffer:max,env:{PATH:'/usr/bin:/bin',HOME:'/var/empty',DOCKER_CONFIG:DOCKER_ROOT,LANG:'C',LC_ALL:'C',TZ:'UTC'}});inv(r.status===0&&typeof r.stdout==='string'&&Buffer.byteLength(r.stdout)<=max,'fixed Docker provenance command failed');return r.stdout;}
function frontend(sha){const raw=docker(['ps','--no-trunc','--filter','label=com.docker.compose.project=neryth','--filter','label=com.docker.compose.service=frontend','--filter','status=running','--format','{{.ID}}']).trim(),ids=raw.split(/\\s+/).filter(Boolean);inv(ids.length===1&&/^[0-9a-f]{64}$/.test(ids[0]),'frontend container authority is ambiguous');const rows=JSON.parse(docker(['inspect',ids[0]]));inv(Array.isArray(rows)&&rows.length===1&&rows[0]&&/^[0-9a-f]{64}$/.test(rows[0].Id||'')&&rows[0].State&&rows[0].State.Running===true&&/^sha256:[0-9a-f]{64}$/.test(rows[0].Image||''),'frontend running image authority is invalid');const imageRows=JSON.parse(docker(['image','inspect',rows[0].Image]));inv(Array.isArray(imageRows)&&imageRows.length===1&&imageRows[0]&&imageRows[0].Id===rows[0].Image,'frontend image inspect authority is ambiguous');const labels=imageRows[0].Config&&imageRows[0].Config.Labels||{},revision=labels['org.opencontainers.image.revision'];inv(revision===sha,'frontend OCI revision does not match expected release');return {containerId:rows[0].Id,imageId:rows[0].Image,sourceRevision:revision};}
function validateSample(bytes,sha,before,after){inv(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=262144,'resource sample output is empty or oversized');let v;try{v=JSON.parse(bytes);}catch{throw Error('resource sample is not JSON');}inv(cCanonical(v).compare(bytes)===0,'resource sample is not canonical');assertFrontendSampleProvenance({sample:v,expectedSha:sha,before,after});return bytes;}
try{if(process.getuid()!==0||process.env.NERYTH_SUDO_USER!=='nerythdeploy'||process.argv.length!==4||process.argv[2]!=='--expected-sha'||!/^[0-9a-f]{40}$/.test(process.argv[3]))throw Error('invalid sampler wrapper invocation');
cVerify(process.argv[3]);if(H(safe(S,0o500))!==${JSON.stringify(samplerSha256)}||H(safe(C,0o600))!==${JSON.stringify(composeSha256)}||H(safe(D,0o600))!==${JSON.stringify(dockerConfigSha256)})throw Error('sampler authority drifted');
const before=frontend(process.argv[3]),r=spawnSync('/usr/bin/env',['-i','PATH=/usr/bin:/bin','HOME=/var/empty','DOCKER_CONFIG='+DOCKER_ROOT,'LANG=C','LC_ALL=C','TZ=UTC','/bin/bash',S,'--expected-sha',process.argv[3]],{encoding:null,shell:false,timeout:120000,maxBuffer:262144,env:{PATH:'/usr/bin:/bin',HOME:'/var/empty',DOCKER_CONFIG:DOCKER_ROOT,LANG:'C',LC_ALL:'C',TZ:'UTC'}});if(r.status!==0||!Buffer.isBuffer(r.stdout))throw Error('read-only sampler failed');const after=frontend(process.argv[3]);process.stdout.write(validateSample(r.stdout,process.argv[3],before,after));
}catch(e){process.stderr.write('ERROR: '+String(e.message).replace(/[\\r\\n]/g,' ')+'\\n');process.exitCode=1;}
`, 'utf8');
}

function fixtureInternalBytes({ layout = LAYOUT, contractSha256, composeSha256, serviceBindings }) {
  return Buffer.from(`#!/usr/local/libexec/neryth-gate/node
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),Module=require('node:module'),{spawnSync}=require('node:child_process');
const CONTRACT=${JSON.stringify(layout.fixtureContract)},COMPOSE=${JSON.stringify(layout.composeConfig)},DOCKER_CONFIG=${JSON.stringify(layout.dockerConfig)},DOCKER_CONFIG_ROOT=${JSON.stringify(layout.dockerConfigRoot)},STATE_ROOT=${JSON.stringify(layout.fixtureStateRoot)},SOURCE_ROOT=${JSON.stringify('/srv/neryth-rehearsals/')},DOCKER='/usr/bin/docker',GIT='/usr/bin/git',NODE='/usr/local/libexec/neryth-gate/node';
const CONTRACT_SHA=${JSON.stringify(contractSha256)},COMPOSE_SHA=${JSON.stringify(composeSha256)},SERVICE_BINDINGS=Object.freeze(${JSON.stringify(serviceBindings)}),HEX40=/^[0-9a-f]{40}$/,HEX64=/^[0-9a-f]{64}$/,NONCE=/^[0-9a-f]{32}$/,JWT=/^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$/;
${commissionVerificationSource(layout)}
function inv(v,m){if(!v)throw Error(m);}
function exact(v,k){return v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).join('\\0')===k.join('\\0');}
function syncDir(d){const f=fs.openSync(d,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(f);}finally{fs.closeSync(f);}}
function safeDir(d,mode=null){cAncestors(d);const s=fs.lstatSync(d);inv(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(d)===d&&s.uid===0&&(s.mode&0o022)===0&&(mode===null||(s.mode&0o777)===mode),'unsafe fixture directory: '+d);return s;}
function ensureDir(d){if(fs.existsSync(d)){safeDir(d,0o700);return;}const p=path.dirname(d);safeDir(p);fs.mkdirSync(d,{mode:0o700});safeDir(d,0o700);syncDir(p);}
function tool(p){cAncestors(p);const s=fs.lstatSync(p);inv(s.isFile()&&!s.isSymbolicLink()&&fs.realpathSync(p)===p&&s.uid===0&&s.nlink===1&&(s.mode&0o022)===0&&(s.mode&0o111)!==0,'unsafe fixed fixture tool: '+p);}
function run(command,args,{input=null,timeout=120000,max=4194304}={}){const r=spawnSync(command,args,{input,encoding:'utf8',shell:false,timeout,maxBuffer:max,env:{PATH:'/usr/bin:/bin',HOME:'/var/empty',DOCKER_CONFIG:DOCKER_CONFIG_ROOT,LANG:'C',LC_ALL:'C',TZ:'UTC',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ATTR_NOSYSTEM:'1',GIT_OPTIONAL_LOCKS:'0',GIT_PAGER:'cat'}});inv(r.status===0&&typeof r.stdout==='string'&&Buffer.byteLength(r.stdout)<=max,'fixed fixture subprocess failed');return r.stdout;}
function docker(args,options){return run(DOCKER,['--config',DOCKER_CONFIG_ROOT,...args],options);}
function sourceTree(sha,tree){const root=SOURCE_ROOT+sha+'/source';safeDir(root);const visit=p=>{const s=fs.lstatSync(p);inv(!s.isSymbolicLink()&&s.uid===0&&(s.mode&0o022)===0,'fixture source tree is mutable');if(s.isDirectory()){inv(fs.realpathSync(p)===p,'fixture source tree is redirected');for(const n of fs.readdirSync(p).sort())visit(path.join(p,n));}else inv(s.isFile()&&s.nlink===1,'fixture source file is not single-link');};visit(root);const git=(a,l)=>{const out=run(GIT,['-c','core.fsmonitor=false','-c','core.untrackedCache=false','-c','core.hooksPath=/dev/null','-c','pager.status=false','-C',root,...a],{timeout:10000});inv(out!==null,l);return out;};inv(git(['rev-parse','--verify','HEAD^{commit}'],'HEAD').trim()===sha,'fixture source HEAD drifted');inv(git(['status','--porcelain=v1','--untracked-files=all'],'status')==='','fixture source is dirty');inv(git(['rev-parse','--verify','HEAD^{tree}'],'tree').trim()===tree,'fixture source tree drifted');return root;}
function contract(){const bytes=cRead(CONTRACT,0o500,1048576);inv(cHash(bytes)===CONTRACT_SHA,'fixture contract digest drifted');const loaded=new Module(CONTRACT);loaded.filename=CONTRACT;loaded.paths=[];loaded._compile(bytes.toString('utf8'),CONTRACT);const value=loaded.exports,keys=['buildCleanupSql','buildCreateSql','buildFixture','buildPostAuthorizedDeleteSql','buildTokenScript','buildVerifySql','canonicalBytes','sha256'];inv(Object.keys(value).sort().join('\\0')===keys.join('\\0'),'fixture contract exports drifted');return value;}
function oneContainer(service,sha){const ids=docker(['ps','--no-trunc','--filter','label=com.docker.compose.project=neryth','--filter','label=com.docker.compose.service='+service,'--filter','status=running','--format','{{.ID}}']).trim().split(/\\s+/).filter(Boolean);inv(ids.length===1&&/^[0-9a-f]{64}$/.test(ids[0]),'fixture '+service+' container authority is ambiguous');const rows=JSON.parse(docker(['inspect',ids[0]]));inv(Array.isArray(rows)&&rows.length===1&&rows[0]&&rows[0].Id===ids[0],'fixture '+service+' inspect is ambiguous');const x=rows[0],labels=x.Config&&x.Config.Labels||{},binding=SERVICE_BINDINGS[service];inv(labels['com.docker.compose.project']==='neryth'&&labels['com.docker.compose.service']===service&&/^[0-9a-f]{64}$/.test(labels['com.docker.compose.config-hash']||'')&&x.Config.Image===binding.image&&x.HostConfig&&x.HostConfig.RestartPolicy&&x.HostConfig.RestartPolicy.Name===binding.restart&&x.State&&x.State.Running===true&&x.State.Health&&x.State.Health.Status==='healthy'&&x.RestartCount===0&&/^sha256:[0-9a-f]{64}$/.test(x.Image||''),'fixture '+service+' image/restart/health binding failed');const images=JSON.parse(docker(['image','inspect',x.Image]));inv(Array.isArray(images)&&images.length===1&&images[0]&&images[0].Id===x.Image,'fixture '+service+' image authority is ambiguous');if(service==='backend')inv(images[0].Config&&images[0].Config.Labels&&images[0].Config.Labels['org.opencontainers.image.revision']===sha,'fixture backend image release binding failed');return {id:ids[0],proof:{containerIdSha256:cHash(Buffer.from(ids[0])),imageId:x.Image,running:true,healthy:true,restartCount:0}};}
function containers(sha){const raw={};for(const n of ['db','backend','redis'])raw[n]=oneContainer(n,sha);return {ids:{db:raw.db.id,backend:raw.backend.id,redis:raw.redis.id},proof:{db:raw.db.proof,backend:raw.backend.proof,redis:raw.redis.proof}};}
function stateNames(sha,nonce){const dir=STATE_ROOT+'/'+sha;return {dir,file:dir+'/'+nonce+'.json',lock:dir+'/'+nonce+'.lock'};}
function readJsonFile(file,mode=0o600,max=262144){const b=cRead(file,mode,max),v=JSON.parse(b);inv(cCanonical(v).compare(b)===0,'fixture state is not canonical');return {bytes:b,value:v};}
function writeNew(file,bytes,mode=0o600){const parent=path.dirname(file);safeDir(parent,0o700);let f;try{f=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,mode);const s=fs.fstatSync(f);inv(s.isFile()&&s.uid===0&&s.nlink===1&&(s.mode&0o777)===mode,'new fixture state inode is unsafe');fs.writeFileSync(f,bytes);fs.fsyncSync(f);}finally{if(f!==undefined)fs.closeSync(f);}syncDir(parent);}
function replace(file,bytes){const current=cRead(file,0o600,262144),tmp=file+'.transition-'+cHash(bytes);if(fs.existsSync(tmp)){const staged=cRead(tmp,0o600,262144);inv(staged.equals(bytes),'fixture transition temp drifted');}else writeNew(tmp,bytes);const before=fs.lstatSync(file);inv(before.nlink===1&&current.length===before.size,'fixture state changed before transition');fs.renameSync(tmp,file);syncDir(path.dirname(file));inv(cRead(file,0o600,262144).equals(bytes),'fixture state transition drifted');}
function processStart(pid){try{const text=fs.readFileSync('/proc/'+pid+'/stat','utf8'),tail=text.slice(text.lastIndexOf(')')+2).trim().split(/\\s+/);return tail[19]||null;}catch{return null;}}
function withLock(names,identity,fn){ensureDir(STATE_ROOT);ensureDir(names.dir);const acquire=()=>{const value={schemaVersion:1,kind:'neryth-server-switch-candidate-fixture-lock',releaseSha:identity.releaseSha,runNonce:identity.runNonce,requestSha256:identity.requestSha256,pid:process.pid,startTime:processStart(process.pid)};inv(value.startTime,'fixture process start authority unavailable');try{writeNew(names.lock,cCanonical(value));return;}catch(e){if(e.code!=='EEXIST')throw e;}const old=readJsonFile(names.lock).value;inv(exact(old,['schemaVersion','kind','releaseSha','runNonce','requestSha256','pid','startTime'])&&old.kind===value.kind&&old.releaseSha===identity.releaseSha&&old.runNonce===identity.runNonce&&old.requestSha256===identity.requestSha256&&Number.isInteger(old.pid)&&/^[0-9]+$/.test(old.startTime||''),'fixture lock identity invalid');inv(processStart(old.pid)!==old.startTime,'fixture lifecycle is already active');const s=fs.lstatSync(names.lock);inv(s.isFile()&&!s.isSymbolicLink()&&s.uid===0&&s.nlink===1&&(s.mode&0o777)===0o600,'stale fixture lock is unsafe');fs.unlinkSync(names.lock);syncDir(names.dir);writeNew(names.lock,cCanonical(value));};acquire();try{return fn();}finally{if(fs.existsSync(names.lock)){const s=fs.lstatSync(names.lock);inv(s.isFile()&&!s.isSymbolicLink()&&s.uid===0&&s.nlink===1&&(s.mode&0o777)===0o600,'fixture lock cleanup is unsafe');fs.unlinkSync(names.lock);syncDir(names.dir);}}}
function db(id,sql){inv(typeof sql==='string'&&sql.length>0&&sql.length<=262144,'fixture SQL contract is invalid');const out=docker(['exec','-i',id,'/bin/sh','-ceu','exec /usr/local/bin/psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],{input:sql,timeout:120000,max:1048576}).trim();inv(out.length>0&&out.length<=262144,'fixture DB output is invalid');return JSON.parse(out);}
const DB_KEYS=['companies','users','facilities','assignments','workOrders','refreshTokens','foreignTenantWorkOrderExists','foreignFacilityWorkOrderExists','viewerAssignedOnlyPrimaryFacility','technicianAssignedOnlyPrimaryFacility','adminDeleteAuthorized','postAuthorizedDeleteForeignTenantRowExists'],ZERO_KEYS=['companies','users','facilities','assignments','workOrders','refreshTokens'];
function validDb(v){inv(exact(v,DB_KEYS)&&v.companies===2&&v.users===3&&v.facilities===3&&v.assignments===2&&v.workOrders===2&&v.refreshTokens===0&&DB_KEYS.slice(6).every(k=>v[k]===true),'fixture DB proof is invalid');return v;}
function validZeros(v){inv(exact(v,ZERO_KEYS)&&ZERO_KEYS.every(k=>v[k]===0),'fixture zero proof is invalid');return v;}
function publish(redisId,userId){inv(/^[0-9a-f-]{36}$/.test(userId),'fixture cache identity is invalid');const out=docker(['exec','-i',redisId,'/bin/sh','-ceu','exec /usr/local/bin/redis-cli -a "$REDIS_PASSWORD" --no-auth-warning PUBLISH user-cache:invalidate "$1"','neryth-fixture',userId],{timeout:30000,max:4096}).trim();inv(/^[0-9]+$/.test(out),'fixture cache invalidation output is invalid');return Number(out);}
function cache(ids,redisId){return {viewerInvalidations:publish(redisId,ids.viewerId),technicianInvalidations:publish(redisId,ids.technicianId),adminInvalidations:publish(redisId,ids.adminId)};}
const VERIFY_TOKEN="'use strict';const fs=require('fs'),jwt=require('jsonwebtoken');try{const token=fs.readFileSync(0,'utf8').trim(),c=jwt.verify(token,process.env.JWT_SECRET,{algorithms:['HS256']});process.stdout.write(JSON.stringify({userId:c.userId,role:c.role,companyId:c.companyId,iat:c.iat,exp:c.exp})+'\\n');}catch{process.exit(1);}";
function issue(contractValue,backendId,userId){const out=docker(['exec','-i',backendId,'/usr/local/bin/node','-e',contractValue.buildTokenScript(),'neryth-fixture',userId],{timeout:60000,max:16384}).trim();inv(JWT.test(out)&&out.length<=8192,'fixture JWT issuance failed');return out;}
function jwtProof(backendId,token,identity,includeToken){inv(JWT.test(token)&&token.length<=8192,'fixture token state is invalid');const claims=JSON.parse(docker(['exec','-i',backendId,'/usr/local/bin/node','-e',VERIFY_TOKEN],{input:token+'\\n',timeout:30000,max:16384}));inv(exact(claims,['userId','role','companyId','iat','exp'])&&claims.userId===identity.userId&&claims.role===identity.role&&claims.companyId===identity.companyId&&Number.isInteger(claims.iat)&&Number.isInteger(claims.exp)&&claims.exp-claims.iat===2700,'fixture JWT verified claims invalid');const remaining=claims.exp-Math.floor(Date.now()/1000);inv(remaining>=2100&&remaining<=2700,'fixture JWT remaining lifetime invalid');const value={role:identity.role,userId:identity.userId,companyId:identity.companyId};if(includeToken)value.accessToken=token;value.tokenSha256=cHash(Buffer.from(token));value.expiresInSeconds=2700;value.remainingSeconds=remaining;return value;}
function tokenSet(contractValue,containerIds,fixture,stored=null,includeToken=true){const identities={viewer:{role:'VIEWER',userId:fixture.viewerId,companyId:fixture.companyAId},technician:{role:'TECHNICIAN',userId:fixture.technicianId,companyId:fixture.companyAId},admin:{role:'ADMIN',userId:fixture.adminId,companyId:fixture.companyAId}},out={};for(const name of ['viewer','technician','admin']){const token=stored?stored[name].accessToken:issue(contractValue,containerIds.backend,identities[name].userId);out[name]=jwtProof(containerIds.backend,token,identities[name],includeToken);}return out;}
function fixtureValue(contractValue,sha,nonce,request){const value=contractValue.buildFixture({expectedSha:sha,runNonce:nonce,requestSha256:request}),keys=['expectedSha','runNonce','requestSha256','viewerRole','companyAId','companyBId','viewerId','technicianId','adminId','facilityAId','facilityBId','facilityCId','assignmentId','technicianAssignmentId','foreignFacilityWorkOrderId','foreignTenantWorkOrderId','stateDigest'];inv(exact(value,keys)&&value.expectedSha===sha&&value.runNonce===nonce&&value.requestSha256===request&&value.viewerRole==='VIEWER'&&keys.slice(4,-1).every(k=>/^[0-9a-f-]{36}$/.test(value[k]))&&HEX64.test(value.stateDigest||''),'fixture deterministic identity invalid');return value;}
const STATE_COMMON=['schemaVersion','kind','releaseSha','sourceTree','installReceiptSha256','commissionId','commissionReceiptSha256','runNonce','requestSha256','stateDigest','phase','containers','fixture'];
function validState(v,identity,fixture){const withTokens=['CREATING','ACTIVE','CLEANING'].includes(v&&v.phase),keys=withTokens?[...STATE_COMMON,'tokens']:STATE_COMMON;inv(exact(v,keys)&&v.schemaVersion===1&&v.kind==='neryth-server-switch-candidate-fixture-state'&&v.releaseSha===identity.releaseSha&&v.sourceTree===identity.sourceTree&&v.installReceiptSha256===identity.installReceiptSha256&&v.commissionId===identity.commissionId&&v.commissionReceiptSha256===identity.commissionReceiptSha256&&v.runNonce===identity.runNonce&&v.requestSha256===identity.requestSha256&&v.stateDigest===fixture.stateDigest&&['CREATING','ACTIVE','CLEANING','CLEAN','RECOVERING','RECOVERED'].includes(v.phase)&&JSON.stringify(v.fixture)===JSON.stringify(fixture)&&exact(v.containers,['db','backend','redis']),'fixture durable state invalid');if(withTokens&&v.phase==='CREATING')inv(v.tokens===null,'fixture creating token state invalid');if(withTokens&&v.phase!=='CREATING')inv(exact(v.tokens,['viewer','technician','admin']),'fixture token state shape invalid');return v;}
function state(identity,fixture,phase,containerProof,tokens){const v={schemaVersion:1,kind:'neryth-server-switch-candidate-fixture-state',releaseSha:identity.releaseSha,sourceTree:identity.sourceTree,installReceiptSha256:identity.installReceiptSha256,commissionId:identity.commissionId,commissionReceiptSha256:identity.commissionReceiptSha256,runNonce:identity.runNonce,requestSha256:identity.requestSha256,stateDigest:fixture.stateDigest,phase,containers:containerProof,fixture};if(['CREATING','ACTIVE','CLEANING'].includes(phase))v.tokens=tokens;return validState(v,identity,fixture);}
function common(identity,mode,names,extra){return {schemaVersion:1,kind:'neryth-server-switch-candidate-fixture-authority',mode,releaseSha:identity.releaseSha,sourceTree:identity.sourceTree,installReceiptSha256:identity.installReceiptSha256,commissionId:identity.commissionId,commissionReceiptSha256:identity.commissionReceiptSha256,runNonce:identity.runNonce,requestSha256:identity.requestSha256,statePath:names.file,...extra};}
function output(v){const b=cCanonical(v);inv(b.length>0&&b.length<=65536,'fixture authority response is oversized');process.stdout.write(b);}
function observedAt(){return new Date(Math.floor(Date.now()/1000)*1000).toISOString().replace('.000Z','Z');}
try{tool(DOCKER);tool(GIT);tool(NODE);inv(process.getuid()===0&&process.env.NERYTH_SUDO_USER==='nerythdeploy','fixture wrapper caller invalid');inv(process.argv.length===9&&['preflight','create','observe','cleanup','recover'].includes(process.argv[2])&&process.argv[3]==='--expected-sha'&&HEX40.test(process.argv[4])&&process.argv[5]==='--run-nonce'&&NONCE.test(process.argv[6])&&process.argv[7]==='--request-sha256'&&HEX64.test(process.argv[8]),'fixture wrapper argv invalid');const probe=Buffer.alloc(1);inv(fs.readSync(0,probe,0,1,null)===0,'fixture wrapper stdin is forbidden');const mode=process.argv[2],sha=process.argv[4],nonce=process.argv[6],request=process.argv[8],verified=cVerify(sha),identity={releaseSha:sha,sourceTree:verified.receipt.sourceTree,installReceiptSha256:verified.receipt.installReceiptSha256,commissionId:verified.receipt.commissionId,commissionReceiptSha256:cHash(verified.bytes),runNonce:nonce,requestSha256:request};sourceTree(sha,identity.sourceTree);inv(cHash(cRead(COMPOSE,0o600,1048576))===COMPOSE_SHA&&cHash(cRead(DOCKER_CONFIG,0o600,131072))===cHash(cCanonical({})),'fixture Docker authority drifted');const cv=contract(),fixture=fixtureValue(cv,sha,nonce,request),names=stateNames(sha,nonce),live=containers(sha);if(mode==='preflight'){output(common(identity,mode,names,{containers:live.proof,ready:true}));}
else if(mode==='create'){withLock(names,identity,()=>{inv(!fs.existsSync(names.file),'fixture state already exists');writeNew(names.file,cCanonical(state(identity,fixture,'CREATING',live.proof,null)));const database=validDb(db(live.ids.db,cv.buildCreateSql(fixture))),tokenBundle=tokenSet(cv,live.ids,fixture,null,true),published=cache(fixture,live.ids.redis),active=state(identity,fixture,'ACTIVE',live.proof,tokenBundle);replace(names.file,cCanonical(active));output(common(identity,mode,names,{stateDigest:fixture.stateDigest,phase:'ACTIVE',containers:live.proof,database,cache:published,tokenBundle}));});}
else if(mode==='observe'){const first=readJsonFile(names.file),s=validState(first.value,identity,fixture);inv(s.phase==='ACTIVE'&&JSON.stringify(s.containers)===JSON.stringify(live.proof),'fixture active/container state drifted');const database=validDb(db(live.ids.db,cv.buildVerifySql(fixture))),jwt=tokenSet(cv,live.ids,fixture,s.tokens,false),published={viewerInvalidations:0,technicianInvalidations:0,adminInvalidations:0},after=readJsonFile(names.file);inv(first.bytes.equals(after.bytes),'fixture state changed during observation');output(common(identity,mode,names,{observedAt:observedAt(),stateDigest:fixture.stateDigest,phase:'ACTIVE',containers:live.proof,database,cache:published,jwt}));}
else if(mode==='cleanup'){withLock(names,identity,()=>{const s=validState(readJsonFile(names.file).value,identity,fixture);inv(s.phase==='ACTIVE'&&JSON.stringify(s.containers)===JSON.stringify(live.proof),'fixture cleanup state drifted');replace(names.file,cCanonical(state(identity,fixture,'CLEANING',live.proof,s.tokens)));const post=db(live.ids.db,cv.buildPostAuthorizedDeleteSql(fixture)),when=observedAt();inv(exact(post,['postAuthorizedDeleteForeignTenantRowExists','adminDeleteAuthorized'])&&post.postAuthorizedDeleteForeignTenantRowExists===true&&post.adminDeleteAuthorized===true,'fixture authorized-delete observation invalid');const zeros=validZeros(db(live.ids.db,cv.buildCleanupSql(fixture))),published=cache(fixture,live.ids.redis);inv(Object.values(published).every(n=>Number.isInteger(n)&&n>=1),'fixture cache invalidation delivery failed');replace(names.file,cCanonical(state(identity,fixture,'CLEAN',live.proof)));output(common(identity,mode,names,{observedAt:observedAt(),stateDigest:fixture.stateDigest,phase:'CLEAN',containers:live.proof,postAuthorizedDeleteObservation:{observedAt:when,foreignWorkOrderIdSha256:cHash(Buffer.from(fixture.foreignTenantWorkOrderId)),postAuthorizedDeleteForeignTenantRowExists:true,adminDeleteAuthorized:true},zeros,cache:published,tokenArtifactRemoved:true}));});}
else withLock(names,identity,()=>{let prior=null;if(fs.existsSync(names.file))prior=validState(readJsonFile(names.file).value,identity,fixture);const recovering=state(identity,fixture,'RECOVERING',live.proof);if(prior)replace(names.file,cCanonical(recovering));else writeNew(names.file,cCanonical(recovering));const zeros=validZeros(db(live.ids.db,cv.buildCleanupSql(fixture))),published=cache(fixture,live.ids.redis);replace(names.file,cCanonical(state(identity,fixture,'RECOVERED',live.proof)));output(common(identity,mode,names,{observedAt:observedAt(),stateDigest:fixture.stateDigest,phase:'RECOVERED',containers:live.proof,postAuthorizedDeleteObservation:null,zeros,cache:published,tokenArtifactRemoved:true}));});
}catch(e){process.stderr.write('ERROR: '+String(e.message).replace(/[\\r\\n]/g,' ')+'\\n');process.exitCode=1;}
`, 'utf8');
}

function adminTransferInternalBytes({ layout = LAYOUT, transferSha256, verifierSha256 }) {
  return Buffer.from(`#!/usr/local/libexec/neryth-gate/node
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawn,spawnSync}=require('node:child_process');
${commissionVerificationSource(layout)}
const NODE='/usr/local/libexec/neryth-gate/node',HEX40=/^[0-9a-f]{40}$/,HEX64=/^[0-9a-f]{64}$/,INDEX=/^(?:0|[1-9]|1[0-5])$/,DB=/^neryth_(?:cutover|reverse)_(?:rehearsal|final)$/;
function inv(x,m){if(!x)throw Error(m);}
function source(p,digest){cAncestors(p);const s=fs.lstatSync(p);inv(s.isFile()&&!s.isSymbolicLink()&&fs.realpathSync(p)===p&&s.uid===0&&s.nlink===1&&(s.mode&0o022)===0&&s.size>0&&s.size<=4194304,'unsafe admin source authority');const f=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const o=fs.fstatSync(f),b=fs.readFileSync(f);inv(o.dev===s.dev&&o.ino===s.ino&&o.uid===0&&o.nlink===1&&o.size===s.size&&cHash(b)===digest,'admin source authority drifted');return b;}finally{fs.closeSync(f);}}
function stdin(max){const chunks=[];let n=0;for(;;){const b=Buffer.alloc(8192),r=fs.readSync(0,b,0,b.length,null);if(!r)break;n+=r;inv(n<=max,'admin transfer stdin oversized');chunks.push(b.subarray(0,r));}return Buffer.concat(chunks);}
function exact(v,k){return v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).join('\\0')===k.join('\\0');}
function small(verifier,args,input,max,kind,request,index){const r=spawnSync(NODE,[verifier,...args],{input,encoding:null,shell:false,timeout:120000,maxBuffer:max,env:{PATH:'/usr/local/libexec/neryth-gate:/usr/bin:/bin',LANG:'C',LC_ALL:'C',TZ:'UTC',HOME:'/var/empty'}});inv(r.status===0&&Buffer.isBuffer(r.stdout)&&r.stdout.length>0&&r.stdout.length<=max,'fixed admin transfer command failed');if(kind==='json'){let v;try{v=JSON.parse(r.stdout);}catch{throw Error('admin transfer output is not JSON');}inv(cCanonical(v).compare(r.stdout)===0,'admin transfer output is not canonical');}else if(kind==='staged'){let v;try{v=JSON.parse(r.stdout);}catch{throw Error('signature stage output is not JSON');}inv(cCanonical(v).compare(r.stdout)===0&&exact(v,['schemaVersion','kind','requestId','payloadIndex','signatureSha256'])&&v.schemaVersion===1&&v.kind==='neryth-admin-control-plane-signature-staged'&&v.requestId===request&&v.payloadIndex===Number(index)&&HEX64.test(v.signatureSha256),'signature stage output binding failed');}fs.writeSync(1,r.stdout);}
function payload(verifier,args){return new Promise((resolve,reject)=>{const child=spawn(NODE,[verifier,...args],{stdio:['ignore','pipe','pipe'],shell:false,env:{PATH:'/usr/local/libexec/neryth-gate:/usr/bin:/bin',LANG:'C',LC_ALL:'C',TZ:'UTC',HOME:'/var/empty'}});let count=0,failed=false;child.stdout.on('data',b=>{count+=b.length;if(count>536870912){failed=true;child.kill('SIGKILL');return;}fs.writeSync(1,b);});child.stderr.on('data',()=>{});child.on('error',()=>reject(Error('admin payload export failed')));child.on('close',code=>{if(code===0&&!failed&&count>0)resolve();else reject(Error('admin payload export failed'));});});}
function route(a,caller,sha){if(caller==='nerythdeploy'){if(a.length===3&&a[0]==='--export-sign-request'&&a[1]==='--request-id'&&HEX64.test(a[2]))return {args:['--export-sign-request',a[2]],kind:'json',request:a[2]};if(a.length===5&&['--export-sign-payload','--stage-signature'].includes(a[0])&&a[1]==='--request-id'&&HEX64.test(a[2])&&a[3]==='--payload-index'&&INDEX.test(a[4]))return {args:[a[0],a[2],a[4]],kind:a[0]==='--stage-signature'?'staged':'payload',request:a[2],index:a[4]};throw Error('admin transfer sudo argv invalid');}inv(caller==='root'&&a.length>=3,'admin root transfer argv invalid');const mode=a[0],captures=['--capture-hostinger','--capture-datahost'],targets=['--prepare-target','--assemble-target','--verify-target','--prepare-reverse-rollback'];inv([...captures,...targets].includes(mode)&&a[1]==='--expected-sha'&&a[2]===sha&&HEX40.test(a[2]),'admin root mode identity invalid');let i=3,target='';if(targets.includes(mode)){inv(a[i]==='--target'&&DB.test(a[i+1]||''),'admin root target invalid');target=a[i+1];i+=2;}let args;if(i===a.length)args=['--control',mode.slice(2),'--expected-sha',sha];else if(a.length===i+2&&a[i]==='--apply'&&HEX64.test(a[i+1]))args=['--control',mode.slice(2),'--expected-sha',sha,'--apply',a[i+1]];else if(a.length===i+3&&a[i]==='--finalize-signatures'&&a[i+1]==='--request-id'&&HEX64.test(a[i+2]))args=['--control-finalize',mode.slice(2),'--expected-sha',sha,'--request-id',a[i+2]];else throw Error('admin root action argv invalid');if(target)args.push('--target',target);return {args,kind:'json'};}
(async()=>{try{inv(process.getuid()===0&&['root','nerythdeploy'].includes(process.env.NERYTH_TRANSFER_CALLER),'invalid admin transfer authority');const seed=JSON.parse(cRead(COMMISSION_RECEIPT,0o600)),authority=cVerify(seed.releaseSha),sha=authority.receipt.releaseSha,root='/srv/neryth-rehearsals/'+sha+'/source',transfer=root+'/scripts/server-switch-admin-control-plane-transfer.sh',verifier=root+'/scripts/verify-admin-control-plane-cutover-receipt.cjs';source(transfer,${JSON.stringify(transferSha256)});source(verifier,${JSON.stringify(verifierSha256)});const operation=route(process.argv.slice(2),process.env.NERYTH_TRANSFER_CALLER,sha);if(operation.kind==='payload')await payload(verifier,operation.args);else{const input=operation.kind==='staged'?stdin(131072):undefined;if(input&&(!/^-----BEGIN SSH SIGNATURE-----\\n[\\s\\S]+\\n-----END SSH SIGNATURE-----\\n?$/.test(input.toString('utf8'))||input.length<1))throw Error('detached SSHSIG input invalid');small(verifier,operation.args,input,operation.kind==='staged'?262144:8388608,operation.kind,operation.request,operation.index);}}catch(e){process.stderr.write('ERROR: '+String(e.message).replace(/[\\r\\n]/g,' ')+'\\n');process.exitCode=1;}})();
`, 'utf8');
}

function exporterInternalBytes({ layout = LAYOUT }) {
  const mappings = {
    'runtime-receipt': runtime.RECEIPT_PATH,
    'runtime-signing-request': runtime.SIGNING_REQUEST_PATH,
    'runtime-trust': runtime.TRUST_ROOT_PATH,
    'runtime-provenance': '/var/lib/neryth/admin-control-plane-cutover/runtime-provenance.evidence.json',
    'runtime-ai': '/var/lib/neryth/admin-control-plane-cutover/runtime-ai.evidence.json',
    'runtime-email-storage': '/var/lib/neryth/admin-control-plane-cutover/runtime-email-storage.evidence.json',
    'runtime-malware': '/var/lib/neryth/admin-control-plane-cutover/runtime-malware.evidence.json',
    'runtime-monitor-zero-incidents': '/var/lib/neryth/admin-control-plane-cutover/runtime-monitor-zero-incidents.evidence.json',
    'runtime-backup-restore': '/var/lib/neryth/admin-control-plane-cutover/runtime-backup-restore.evidence.json',
    'commission-receipt': layout.commissionReceipt,
    'commission-signature': layout.commissionSignature,
    'commission-trust': AUTHORITIES.commission.trustRoot,
    'install-receipt': layout.installReceipt,
    'install-signature': layout.installSignature,
    'install-trust': AUTHORITIES.install.trustRoot,
    'runtime-signature': runtime.SIGNATURE_PATH,
    'runtime-finalization-journal': `${runtime.SIGNATURE_PATH}.finalization-journal.json`,
  };
  return Buffer.from(`#!/usr/local/libexec/neryth-gate/node
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');const M=Object.freeze(${JSON.stringify(mappings)}),ROOT='/var/lib/neryth/admin-control-plane-cutover';
${commissionVerificationSource(layout)}
function dir(p,m){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(p)!==p||s.uid!==0||(s.mode&0o777)!==m)throw Error('unsafe evidence directory');}
function read(p,max){const b=fs.lstatSync(p);if(!b.isFile()||b.isSymbolicLink()||fs.realpathSync(p)!==p||b.uid!==0||b.nlink!==1||(b.mode&0o777)!==0o600||b.size<1||b.size>max)throw Error('unsafe evidence file');const f=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const o=fs.fstatSync(f);if(o.dev!==b.dev||o.ino!==b.ino||o.size!==b.size||o.nlink!==1)throw Error('evidence raced');return fs.readFileSync(f);}finally{fs.closeSync(f);}}
try{if(process.getuid()!==0||process.env.NERYTH_SUDO_USER!=='nerythdeploy'||!process.argv[2])throw Error('invalid evidence exporter invocation');const a=process.argv.slice(2);if(a.length===3&&a[0]==='--preflight'&&a[1]==='--expected-sha'&&/^[0-9a-f]{40}$/.test(a[2])){dir(ROOT,0o700);const commissioned=cVerify(a[2]);process.stdout.write(cPreflight(commissioned,'evidence-exporter'));}
else if(a.length===4&&a[0]==='--expected-sha'&&/^[0-9a-f]{40}$/.test(a[1])&&a[2]==='--name'&&Object.hasOwn(M,a[3])){cVerify(a[1]);const raw=new Set(['runtime-trust','commission-signature','commission-trust','install-signature','install-trust','runtime-signature']),b=read(M[a[3]],raw.has(a[3])?131072:1048576);if(!raw.has(a[3])){let v;try{v=JSON.parse(b);}catch{throw Error('evidence is not JSON');}if(Buffer.from(JSON.stringify(v)+'\\n').compare(b)!==0||v.releaseSha!==a[1])throw Error('evidence release/canonical binding failed');}process.stdout.write(b);}else throw Error('invalid evidence exporter argv');
}catch(e){process.stderr.write('ERROR: '+String(e.message).replace(/[\\r\\n]/g,' ')+'\\n');process.exitCode=1;}
`, 'utf8');
}

function finalizerInternalBytes({ layout = LAYOUT }) {
  return Buffer.from(`#!/usr/local/libexec/neryth-gate/node
'use strict';
const fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path'),{spawnSync}=require('node:child_process');
const R=${JSON.stringify(runtime.RECEIPT_PATH)},Q=${JSON.stringify(runtime.SIGNING_REQUEST_PATH)},S=${JSON.stringify(runtime.SIGNATURE_PATH)},T=${JSON.stringify(runtime.TRUST_ROOT_PATH)},P=${JSON.stringify(runtime.SIGNING_PRINCIPAL)},N=${JSON.stringify(runtime.SIGNING_NAMESPACE)};
const H=b=>crypto.createHash('sha256').update(b).digest('hex'),C=v=>Buffer.from(JSON.stringify(v)+'\\n');
${commissionVerificationSource(layout)}
function read(p,max=1048576){const b=fs.lstatSync(p);if(!b.isFile()||b.isSymbolicLink()||fs.realpathSync(p)!==p||b.uid!==0||b.nlink!==1||(b.mode&0o777)!==0o600||b.size<1||b.size>max)throw Error('unsafe finalizer authority');const f=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{return fs.readFileSync(f);}finally{fs.closeSync(f);}}
function inode(p,links){const s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||fs.realpathSync(p)!==p||s.uid!==0||!links.includes(s.nlink)||(s.mode&0o777)!==0o600)throw Error('unsafe publication inode');const f=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{return {s:fs.fstatSync(f),b:fs.readFileSync(f)}}finally{fs.closeSync(f);}}
function atomic(p,b){const d=path.dirname(p),tmp=p+'.neryth-'+H(b)+'.tmp',sync=()=>{const q=fs.openSync(d,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(q);}finally{fs.closeSync(q);}};if(fs.existsSync(p)){if(fs.existsSync(tmp)){const x=inode(p,[2]),y=inode(tmp,[2]);if(x.s.dev!==y.s.dev||x.s.ino!==y.s.ino||x.b.compare(b)!==0)throw Error('publication recovery pair drifted');fs.unlinkSync(tmp);sync();}if(inode(p,[1]).b.compare(b)!==0)throw Error('no-replace destination drifted');return;}if(fs.existsSync(tmp)){const x=inode(tmp,[1]);if(x.b.compare(b)!==0){fs.unlinkSync(tmp);sync();}}if(!fs.existsSync(tmp)){let f=fs.openSync(tmp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(f,b);fs.fsyncSync(f);}finally{fs.closeSync(f);}}fs.linkSync(tmp,p);sync();const x=inode(p,[2]),y=inode(tmp,[2]);if(x.s.ino!==y.s.ino||x.b.compare(b)!==0)throw Error('publication link drifted');fs.unlinkSync(tmp);sync();if(inode(p,[1]).b.compare(b)!==0)throw Error('publication final drifted');}
function verify(sha,rh,ch,sig){const rb=read(R),qb=read(Q);read(T,131072);if(H(rb)!==rh)throw Error('receipt digest mismatch');let r,q;try{r=JSON.parse(rb);q=JSON.parse(qb);}catch{throw Error('runtime signing material is not JSON');}if(C(r).compare(rb)!==0||C(q).compare(qb)!==0||r.releaseSha!==sha||q.releaseSha!==sha||q.receiptSha256!==rh||q.challengeSha256!==ch||q.receiptPath!==R||q.signaturePath!==S||q.principal!==P||q.namespace!==N)throw Error('runtime signing request binding failed');const m={schemaVersion:q.schemaVersion,kind:q.kind,releaseSha:q.releaseSha,targetDatabase:q.targetDatabase,targetContextSha256:q.targetContextSha256,receiptPath:q.receiptPath,signaturePath:q.signaturePath,receiptSha256:q.receiptSha256,principal:q.principal,namespace:q.namespace,createdAt:q.createdAt};if(H(C(m))!==ch)throw Error('runtime signing challenge mismatch');
const tmp=S+'.verify-'+process.pid;let f=fs.openSync(tmp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(f,sig);fs.fsyncSync(f);}finally{fs.closeSync(f);}const z=spawnSync('/usr/bin/ssh-keygen',['-Y','verify','-f',T,'-I',P,'-n',N,'-s',tmp],{input:rb,encoding:'utf8',shell:false,env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C',TZ:'UTC'}});fs.unlinkSync(tmp);if(z.status!==0)throw Error('runtime detached signature verification failed');return rb;}
try{if(process.getuid()!==0||process.env.NERYTH_SUDO_USER!=='nerythdeploy')throw Error('invalid finalizer authority');const a=process.argv.slice(2);if(a.length===3&&a[0]==='--preflight'&&a[1]==='--expected-sha'&&/^[0-9a-f]{40}$/.test(a[2])){read(T,131072);const commissioned=cVerify(a[2]);process.stdout.write(cPreflight(commissioned,'runtime-signature-finalizer'));}else if(a.length===6&&a[0]==='--expected-sha'&&/^[0-9a-f]{40}$/.test(a[1])&&a[2]==='--receipt-sha256'&&/^[0-9a-f]{64}$/.test(a[3])&&a[4]==='--challenge-sha256'&&/^[0-9a-f]{64}$/.test(a[5])){cVerify(a[1]);const chunks=[];let n=0;for(;;){const b=Buffer.alloc(8192),r=fs.readSync(0,b,0,b.length,null);if(!r)break;n+=r;if(n>131072)throw Error('signature input oversized');chunks.push(b.subarray(0,r));}const sig=Buffer.concat(chunks);if(!/^-----BEGIN SSH SIGNATURE-----\\n[\\s\\S]+\\n-----END SSH SIGNATURE-----\\n?$/.test(sig.toString('utf8')))throw Error('signature input malformed');verify(a[1],a[3],a[5],sig);const journal=S+'.finalization-journal.json',jb=C({schemaVersion:1,kind:'neryth-runtime-signature-finalization-journal',releaseSha:a[1],receiptSha256:a[3],challengeSha256:a[5],signatureSha256:H(sig)});atomic(journal,jb);atomic(S,sig);const out={schemaVersion:1,kind:'neryth-admin-runtime-acceptance-signature-finalization',releaseSha:a[1],receiptSha256:a[3],challengeSha256:a[5],principal:P,namespace:N,signatureSha256:H(sig),signatureVerified:true,noPrivateKeyOnHost:true};process.stdout.write(C(out));}else throw Error('invalid finalizer argv');
}catch(e){process.stderr.write('ERROR: '+String(e.message).replace(/[\\r\\n]/g,' ')+'\\n');process.exitCode=1;}
`, 'utf8');
}

function originInternalBytes({ layout = LAYOUT, composeSha256, dockerConfigSha256 }) {
  return Buffer.from(`#!/usr/local/libexec/neryth-gate/node
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),net=require('node:net'),{spawnSync}=require('node:child_process');
const ROOT=${JSON.stringify(layout.originStateRoot)},SELF=${JSON.stringify(layout.originGuardInternal)},NODE='/usr/local/libexec/neryth-gate/node',DOCKER='/usr/bin/docker',DC=${JSON.stringify(layout.dockerConfigRoot)},DC_FILE=${JSON.stringify(layout.dockerConfig)},COMPOSE=${JSON.stringify(layout.composeConfig)},DIRECT_ABORT=${JSON.stringify(ORIGIN_DIRECT_ABORT_PROBE)};
const H=b=>crypto.createHash('sha256').update(b).digest('hex'),C=v=>Buffer.from(JSON.stringify(v)+'\\n'),HEX40=/^[0-9a-f]{40}$/,HEX64=/^[0-9a-f]{64}$/,NONCE=/^[0-9a-f]{32}$/;
${commissionVerificationSource(layout)}
function inv(x,m){if(!x)throw Error(m)}
function safeFile(p,m,max=2097152){const s=fs.lstatSync(p);inv(s.isFile()&&!s.isSymbolicLink()&&fs.realpathSync(p)===p&&s.uid===0&&s.nlink===1&&(s.mode&0o777)===m&&s.size>0&&s.size<=max,'unsafe root file: '+p);const f=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const o=fs.fstatSync(f);inv(o.dev===s.dev&&o.ino===s.ino&&o.size===s.size&&o.nlink===1,'root file raced');return fs.readFileSync(f);}finally{fs.closeSync(f);}}
function safeDir(p,m){cAncestors(p);const s=fs.lstatSync(p);inv(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(p)===p&&s.uid===0&&(s.mode&0o777)===m,'unsafe root directory: '+p);}
function run(cmd,args,input,max=4194304){const r=spawnSync(cmd,args,{input,encoding:'utf8',shell:false,timeout:120000,maxBuffer:max,env:{PATH:'/usr/bin:/bin',HOME:'/var/empty',DOCKER_CONFIG:DC,LANG:'C',LC_ALL:'C',TZ:'UTC'}});inv(r.status===0,'fixed root command failed: '+path.basename(cmd));return String(r.stdout).trim();}
function docker(args,input){return run(DOCKER,['--config',DC,...args],input,16777216)}
function container(){const id=docker(['ps','--no-trunc','--filter','label=com.docker.compose.project=neryth','--filter','label=com.docker.compose.service=frontend','--filter','status=running','--format','{{.ID}}']);inv(/^[a-f0-9]{12,64}$/.test(id),'frontend container identity invalid');return id;}
function containerSource(id){return docker(['exec',id,'/bin/cat','/etc/caddy/Caddyfile'])+'\\n';}
function appOverride(source,ip){inv(net.isIPv4(ip)&&publicIp(ip),'owner IPv4 invalid');const p=/(\\(cloudflare_origin_only\\) \\{\\n[\\s\\S]*?\\n\\})\\n\\n/;const m=source.match(p);inv(m&&source.indexOf(m[0])===source.lastIndexOf(m[0]),'origin snippet ambiguous');const c=m[1].replace('(cloudflare_origin_only)','(candidate_owner_origin_only)').replace(/(\\n\\s+)(abort @direct_origin)/,' '+ip+'/32$1$2');let out=source.replace(m[0],m[1]+'\\n\\n'+c+'\\n\\n');const a='app.{$APP_DOMAIN:localhost} {\\n    import cloudflare_origin_only';inv(out.split(a).length===2,'app import ambiguous');out=out.replace(a,'app.{$APP_DOMAIN:localhost} {\\n    import candidate_owner_origin_only');inv((out.match(new RegExp(ip.replaceAll('.','\\\\.')+'/32','g'))||[]).length===1,'owner scope invalid');return out;}
function publicIp(ip){const x=ip.split('.').map(Number);return x.length===4&&x.every(n=>Number.isInteger(n)&&n>=0&&n<=255)&&!(x[0]===0||x[0]===10||x[0]===127||x[0]>=224||(x[0]===169&&x[1]===254)||(x[0]===172&&x[1]>=16&&x[1]<=31)||(x[0]===192&&x[1]===168));}
function parent(pid){const s=fs.readFileSync('/proc/'+pid+'/stat','utf8'),i=s.lastIndexOf(')');inv(i>0,'process stat invalid');const p=Number(s.slice(i+2).split(/\\s+/)[1]);inv(Number.isInteger(p)&&p>=0,'parent pid invalid');return p;}
function sockets(pid){const root='/proc/'+pid+'/fd',s=fs.lstatSync(root);inv(s.isDirectory()&&!s.isSymbolicLink(),'sshd fd authority missing');const found=new Set();for(const name of fs.readdirSync(root)){if(!/^\\d+$/.test(name))continue;let target='';try{target=fs.readlinkSync(root+'/'+name);}catch{}const m=target.match(/^socket:\\[(\\d+)\\]$/);if(m)found.add(m[1]);}inv(found.size>0,'sshd socket authority missing');return found;}
function peer(){let pid=process.pid,child=0;for(let i=0;i<32&&pid>1;i++){let exe='';try{exe=fs.realpathSync('/proc/'+pid+'/exe');}catch{}if(exe==='/usr/sbin/sshd'){child=pid;break;}pid=parent(pid);}inv(child>1,'exact sshd child ancestor missing');const inodes=sockets(child),out=run('/usr/bin/ss',['-Htnpe']),records=new Map();for(const line of out.split(/\\r?\\n/)){const f=line.trim().split(/\\s+/),im=line.match(/(?:^|\\s)ino:(\\d+)(?:\\s|$)/);if(f[0]!=='ESTAB'||f.length<6||!im||!inodes.has(im[1])||!new RegExp('pid='+child+'(?:,|\\\\))').test(line))continue;const endpoint=f[4],m=endpoint.match(/^\\[([^\\]]+)\\]:(\\d+)$/)||endpoint.match(/^(.+):(\\d+)$/);if(m&&net.isIPv4(m[1])&&publicIp(m[1]))records.set(im[1]+'@'+m[1],m[1]);}inv(records.size===1,'SSH kernel socket peer is missing or ambiguous');return [...records.values()][0];}
function ids(a,ownerRequired){const expected=['--expected-sha','--run-nonce','--request-sha256','--original-sha256','--override-sha256'];inv(a.length===(ownerRequired?12:10),'origin guard argv count invalid');const v={};for(let i=0;i<expected.length;i++){inv(a[i*2]===expected[i],'origin guard argv order invalid');v[expected[i].slice(2).replaceAll('-','')]=a[i*2+1];}inv(HEX40.test(v.expectedsha)&&NONCE.test(v.runnonce)&&HEX64.test(v.requestsha256)&&HEX64.test(v.originalsha256)&&HEX64.test(v.overridesha256),'origin identity invalid');if(ownerRequired){inv(a[10]==='--owner-ipv4'&&net.isIPv4(a[11])&&publicIp(a[11]),'owner IPv4 argv invalid');v.owner=a[11];}return v;}
function names(v){const base=v.expectedsha+'-'+v.runnonce;return {base,journal:ROOT+'/'+base+'.journal.json',override:ROOT+'/'+base+'.Caddyfile',unit:'neryth-candidate-origin-'+v.expectedsha.slice(0,12)+'-'+v.runnonce.slice(0,8),tmp:'/tmp/neryth-candidate-'+base+'.Caddyfile'};}
function publication(p,links,m){const s=fs.lstatSync(p);inv(s.isFile()&&!s.isSymbolicLink()&&fs.realpathSync(p)===p&&s.uid===0&&links.includes(s.nlink)&&(s.mode&0o777)===m,'unsafe publication inode');const f=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{return {s:fs.fstatSync(f),b:fs.readFileSync(f)}}finally{fs.closeSync(f);}}
function durableNew(p,b,m=0o600){const d=path.dirname(p),tmp=p+'.new-'+H(b),sync=()=>{const q=fs.openSync(d,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(q);}finally{fs.closeSync(q);}};if(fs.existsSync(p)){if(fs.existsSync(tmp)){const x=publication(p,[2],m),y=publication(tmp,[2],m);inv(x.s.ino===y.s.ino&&x.b.compare(b)===0,'origin publication pair drifted');fs.unlinkSync(tmp);sync();}inv(publication(p,[1],m).b.compare(b)===0,'origin no-replace drifted');return;}if(fs.existsSync(tmp)){const x=publication(tmp,[1],m);if(x.b.compare(b)!==0){fs.unlinkSync(tmp);sync();}}if(!fs.existsSync(tmp)){let f=fs.openSync(tmp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,m);try{fs.writeFileSync(f,b);fs.fsyncSync(f);}finally{fs.closeSync(f);}}fs.linkSync(tmp,p);sync();inv(publication(p,[2],m).b.compare(b)===0,'origin publication link drifted');fs.unlinkSync(tmp);sync();inv(publication(p,[1],m).b.compare(b)===0,'origin publication final drifted');}
function replace(p,b){const d=path.dirname(p),tmp=p+'.next',sync=()=>{const q=fs.openSync(d,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(q);}finally{fs.closeSync(q);}};if(fs.existsSync(tmp)){const x=publication(tmp,[1],0o600);if(x.b.compare(b)!==0){fs.unlinkSync(tmp);sync();}}if(!fs.existsSync(tmp)){let f=fs.openSync(tmp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(f,b);fs.fsyncSync(f);}finally{fs.closeSync(f);}}fs.renameSync(tmp,p);sync();inv(publication(p,[1],0o600).b.compare(b)===0,'origin journal replace drifted');}
function load(n,v,authority){const b=safeFile(n.journal,0o600,262144);let s;try{s=JSON.parse(b);}catch{throw Error('origin journal invalid');}inv(C(s).compare(b)===0&&s.releaseSha===v.expectedsha&&s.sourceTree===authority.receipt.sourceTree&&s.installReceiptSha256===authority.receipt.installReceiptSha256&&s.commissionId===authority.receipt.commissionId&&s.commissionReceiptSha256===cHash(authority.bytes)&&s.runNonce===v.runnonce&&s.requestSha256===v.requestsha256&&s.originalConfigSha256===v.originalsha256&&s.overrideConfigSha256===v.overridesha256&&s.journalPath===n.journal&&s.overridePath===n.override,'origin journal binding invalid');return s;}
function watchdog(n,v){run('/usr/bin/systemd-run',['--unit='+n.unit,'--on-active=40m','--timer-property=AccuracySec=1s','--property=NoNewPrivileges=yes','--property=PrivateTmp=yes',NODE,SELF,'watchdog','--expected-sha',v.expectedsha,'--run-nonce',v.runnonce,'--request-sha256',v.requestsha256,'--original-sha256',v.originalsha256,'--override-sha256',v.overridesha256]);}
function unitState(n){const load=run('/usr/bin/systemctl',['show',n.unit+'.timer','-p','LoadState','--value']),active=run('/usr/bin/systemctl',['show',n.unit+'.timer','-p','ActiveState','--value']);inv(load==='loaded'&&active==='active','origin watchdog is not active');return {load,active};}
function unitLoad(name){const r=spawnSync('/usr/bin/systemctl',['show',name,'-p','LoadState','--value'],{encoding:'utf8',shell:false,timeout:10000,maxBuffer:4096,env:{PATH:'/usr/bin:/bin',HOME:'/var/empty',LANG:'C',LC_ALL:'C',TZ:'UTC'}});inv(r.status===0&&typeof r.stdout==='string'&&Buffer.byteLength(r.stdout)<=4096,'watchdog load-state readback failed');const value=r.stdout.trim();inv(value==='loaded'||value==='not-found','watchdog load-state readback invalid');return value;}
function containerPathExists(id,file){const r=spawnSync(DOCKER,['--config',DC,'exec',id,'/usr/bin/test','-e',file],{encoding:'utf8',shell:false,timeout:10000,maxBuffer:4096,env:{PATH:'/usr/bin:/bin',HOME:'/var/empty',DOCKER_CONFIG:DC,LANG:'C',LC_ALL:'C',TZ:'UTC'}});inv((r.status===0||r.status===1)&&!r.signal,'container residue readback failed');return r.status===0;}
function absentDecision(x){inv(x.journalExists===false&&x.overrideExists===false,'origin absent recovery contains partial durable state');inv(Array.isArray(x.stateResidues)&&x.stateResidues.length===0,'origin absent recovery contains foreign state residue');inv(x.containerTempExists===false,'origin absent recovery contains container override residue');inv(x.watchdogTimerLoadState==='not-found'&&x.watchdogServiceLoadState==='not-found','origin absent recovery contains watchdog residue');}
function directAbort(){const started=Date.now(),r=spawnSync(NODE,['-e',DIRECT_ABORT],{encoding:'utf8',shell:false,timeout:10000,maxBuffer:16384,env:{PATH:'/usr/bin:/bin',HOME:'/var/empty',LANG:'C',LC_ALL:'C',TZ:'UTC'}});inv(r.status===0&&typeof r.stdout==='string'&&Buffer.byteLength(r.stdout)<=16384,'fresh direct-abort probe failed');let v;try{v=JSON.parse(r.stdout);}catch{throw Error('direct-abort proof is not JSON');}const observed=Date.parse(v.observedAt);inv(cCanonical(v).compare(Buffer.from(r.stdout))===0&&cKeys(v,['schemaVersion','kind','observedAt','directTlsVerified','directOriginAborted','durationMs'])&&v.schemaVersion===1&&v.kind==='neryth-origin-direct-abort-proof'&&v.directTlsVerified===true&&v.directOriginAborted===true&&Number.isInteger(v.durationMs)&&v.durationMs>=0&&v.durationMs<=7000&&Number.isFinite(observed)&&observed>=started-1000&&Date.now()-observed<=15000,'direct-abort proof is invalid or stale');}
function adapted(id,file){const raw=docker(['exec',id,'/usr/bin/caddy','adapt','--config',file]);let v;try{v=JSON.parse(raw);}catch{throw Error('Caddy adapted config invalid');}return H(Buffer.from(JSON.stringify(v)));}
function active(id){const raw=docker(['exec',id,'/usr/bin/wget','-qO-','http://127.0.0.1:2019/config/']);let v;try{v=JSON.parse(raw);}catch{throw Error('Caddy active config invalid');}return H(Buffer.from(JSON.stringify(v)));}
function common(s,mode,authority,extra){return {schemaVersion:1,kind:'neryth-server-switch-origin-guard',mode,releaseSha:s.releaseSha,sourceTree:authority.receipt.sourceTree,installReceiptSha256:authority.receipt.installReceiptSha256,commissionId:authority.receipt.commissionId,commissionReceiptSha256:cHash(authority.bytes),runNonce:s.runNonce,requestSha256:s.requestSha256,sourceIp:s.sourceIp,originalConfigSha256:s.originalConfigSha256,overrideConfigSha256:s.overrideConfigSha256,journalPath:s.journalPath,overridePath:s.overridePath,...extra};}
function absentSnapshot(n,id){return {journalExists:fs.existsSync(n.journal),overrideExists:fs.existsSync(n.override),stateResidues:fs.readdirSync(ROOT).filter(name=>name.startsWith(n.base+'.')).sort(),containerTempExists:containerPathExists(id,n.tmp),watchdogTimerLoadState:unitLoad(n.unit+'.timer'),watchdogServiceLoadState:unitLoad(n.unit+'.service')};}
function recoverAbsent(v,n,authority,sourceIp){const id=container();absentDecision(absentSnapshot(n,id));const source=containerSource(id);inv(H(Buffer.from(source))===v.originalsha256,'production Caddy source drifted');const expected=adapted(id,'/etc/caddy/Caddyfile'),observed=active(id);inv(expected===observed,'production Caddy active digest mismatch');directAbort();const afterId=container(),afterSource=containerSource(afterId),afterExpected=adapted(afterId,'/etc/caddy/Caddyfile'),afterObserved=active(afterId);absentDecision(absentSnapshot(n,afterId));inv(afterId===id&&H(Buffer.from(afterSource))===v.originalsha256&&afterExpected===expected&&afterObserved===observed,'production Caddy authority changed during absent recovery');const s={releaseSha:v.expectedsha,runNonce:v.runnonce,requestSha256:v.requestsha256,sourceIp,originalConfigSha256:v.originalsha256,overrideConfigSha256:v.overridesha256,journalPath:n.journal,overridePath:n.override};return common(s,'recover',authority,{expectedActiveConfigSha256:expected,activeConfigSha256:observed,overrideRemoved:true,watchdogActive:false,productionConfigRestored:true});}
function recover(v,n,authority,watchdogRun=false,sourceIp=null){if(!fs.existsSync(n.journal)){inv(!watchdogRun&&sourceIp,'watchdog recovery journal is absent');return recoverAbsent(v,n,authority,sourceIp);}const s=load(n,v,authority);if(!watchdogRun)inv(sourceIp===s.ownerIpv4,'SSH kernel peer changed');const id=container(),source=containerSource(id);inv(H(Buffer.from(source))===s.originalConfigSha256,'production Caddy source drifted');docker(['exec',id,'/usr/bin/caddy','reload','--config','/etc/caddy/Caddyfile']);const expected=adapted(id,'/etc/caddy/Caddyfile'),observed=active(id);inv(expected===observed,'production Caddy active digest mismatch');if(fs.existsSync(n.override)){safeFile(n.override,0o600);fs.unlinkSync(n.override);const d=fs.openSync(ROOT,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(d);}finally{fs.closeSync(d);}}try{docker(['exec',id,'/bin/rm','-f',n.tmp]);}catch{}try{run('/usr/bin/systemctl',['stop',n.unit+'.timer']);}catch{}if(!watchdogRun){try{run('/usr/bin/systemctl',['stop',n.unit+'.service']);}catch{}}try{run('/usr/bin/systemctl',['reset-failed',n.unit+'.service']);}catch{}directAbort();const done={...s,phase:'RESTORED',restoredAt:new Date().toISOString().replace(/\\.\\d{3}Z$/,'Z'),expectedActiveConfigSha256:expected,activeConfigSha256:observed};replace(n.journal,C(done));return common(done,'recover',authority,{expectedActiveConfigSha256:expected,activeConfigSha256:observed,overrideRemoved:!fs.existsSync(n.override),watchdogActive:false,productionConfigRestored:true});}
try{inv(process.getuid()===0,'origin guard requires root');safeDir(ROOT,0o700);inv(H(safeFile(COMPOSE,0o600))===${JSON.stringify(composeSha256)}&&H(safeFile(DC_FILE,0o600))===${JSON.stringify(dockerConfigSha256)},'origin Docker authority drifted');const a=process.argv.slice(2),mode=a.shift();if(mode==='preflight'){inv(a.length===2&&a[0]==='--expected-sha'&&HEX40.test(a[1])&&process.env.NERYTH_SUDO_USER==='nerythdeploy','origin preflight invalid');const commissioned=cVerify(a[1]);container();process.stdout.write(cPreflight(commissioned,'origin-guard'));}
else if(mode==='watchdog'){const v=ids(a,false),n=names(v),authority=cVerify(v.expectedsha);process.stdout.write(C(recover(v,n,authority,true)));}
else{inv(process.env.NERYTH_SUDO_USER==='nerythdeploy','origin guard sudo authority invalid');const v=ids(a,mode==='arm'),n=names(v),sourceIp=peer(),authority=cVerify(v.expectedsha);if(mode==='arm'){inv(sourceIp===v.owner,'SSH kernel peer differs from owner IPv4');let chunks=[],size=0;for(;;){const b=Buffer.alloc(65536),r=fs.readSync(0,b,0,b.length,null);if(!r)break;size+=r;inv(size<=1048576,'origin override oversized');chunks.push(b.subarray(0,r));}const override=Buffer.concat(chunks),id=container(),source=containerSource(id),canonical=Buffer.from(appOverride(source,v.owner));inv(H(Buffer.from(source))===v.originalsha256&&H(override)===v.overridesha256&&override.compare(canonical)===0,'origin override is not canonical app-only delta');inv(!fs.existsSync(n.journal)&&!fs.existsSync(n.override),'origin state collision');durableNew(n.override,override);const s={schemaVersion:1,kind:'neryth-server-switch-origin-guard-journal',phase:'ARMING',releaseSha:v.expectedsha,sourceTree:authority.receipt.sourceTree,installReceiptSha256:authority.receipt.installReceiptSha256,commissionId:authority.receipt.commissionId,commissionReceiptSha256:cHash(authority.bytes),runNonce:v.runnonce,requestSha256:v.requestsha256,sourceIp,ownerIpv4:v.owner,originalConfigSha256:v.originalsha256,overrideConfigSha256:v.overridesha256,journalPath:n.journal,overridePath:n.override,watchdogUnit:n.unit};durableNew(n.journal,C(s));watchdog(n,v);const u=unitState(n),armed={...s,phase:'ARMED'};replace(n.journal,C(armed));process.stdout.write(C(common(armed,'arm',authority,{watchdogUnit:n.unit,watchdogArmed:true,watchdogLoadState:u.load,watchdogActiveState:u.active})));}
else if(mode==='recover')process.stdout.write(C(recover(v,n,authority,false,sourceIp)));
else{const s=load(n,v,authority);inv(sourceIp===s.ownerIpv4,'SSH kernel peer changed');if(mode==='apply'){const u=unitState(n),id=container(),source=containerSource(id),override=safeFile(n.override,0o600);inv(H(Buffer.from(source))===s.originalConfigSha256&&H(override)===s.overrideConfigSha256&&override.compare(Buffer.from(appOverride(source,s.ownerIpv4)))===0,'origin apply authority drifted');docker(['cp',n.override,id+':'+n.tmp]);docker(['exec',id,'/usr/bin/caddy','validate','--config',n.tmp]);const expected=adapted(id,n.tmp);docker(['exec',id,'/usr/bin/caddy','reload','--config',n.tmp]);const observed=active(id);inv(expected===observed,'candidate Caddy active digest mismatch');const live={...s,phase:'ACTIVE',expectedActiveConfigSha256:expected,activeConfigSha256:observed};replace(n.journal,C(live));process.stdout.write(C(common(live,'apply',authority,{watchdogUnit:n.unit,watchdogArmed:true,watchdogLoadState:u.load,watchdogActiveState:u.active,expectedActiveConfigSha256:expected,activeConfigSha256:observed,appOnly:true,trustedProxyUnchanged:true})));}
else if(mode==='status'){const u=unitState(n),id=container(),expected=adapted(id,n.tmp),observed=active(id);inv(expected===observed&&s.phase==='ACTIVE','candidate active state mismatch');process.stdout.write(C(common(s,'status',authority,{watchdogUnit:n.unit,watchdogArmed:true,watchdogLoadState:u.load,watchdogActiveState:u.active,expectedActiveConfigSha256:expected,activeConfigSha256:observed,appOnly:true,trustedProxyUnchanged:true})));}
else throw Error('origin guard mode invalid');}}
}catch(e){process.stderr.write('ERROR: '+String(e.message).replace(/[\\r\\n]/g,' ')+'\\n');process.exitCode=1;}
`, 'utf8');
}

function repositoryBinding(expectedSha, root, spawn = spawnSync) {
  assertRootTool(GIT);
  const run = (argv, label) => {
    const result = spawn(GIT, ['-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false',
      '-c', 'core.hooksPath=/dev/null', '-c', 'pager.status=false', '-C', root, ...argv],
    { encoding: 'utf8', shell: false, timeout: 10000,
      env: { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC',
        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1',
        GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat' } });
    invariant(result.status === 0, `${label} failed`);
    return result.stdout;
  };
  invariant(run(['rev-parse', '--verify', 'HEAD^{commit}'], 'source HEAD').trim() === expectedSha,
    'source HEAD does not match the exact release SHA');
  invariant(run(['status', '--porcelain=v1', '--untracked-files=all'], 'source status') === '',
    'source repository is dirty');
  const tree = run(['rev-parse', '--verify', 'HEAD^{tree}'], 'source tree').trim();
  invariant(HEX40.test(tree), 'source tree identity is invalid');
  return tree;
}

function verifyInstallSignature({ bytes, signaturePath, trustRootPath, authority = AUTHORITIES.install,
  expectedUid = 0, spawn = spawnSync }) {
  assertRootTool(SSH_KEYGEN);
  readSecureFile(signaturePath, expectedUid, { maxBytes: 128 * 1024 });
  readSecureFile(trustRootPath, expectedUid, { maxBytes: 128 * 1024 });
  const result = spawn(SSH_KEYGEN, ['-Y', 'verify', '-f', trustRootPath, '-I', authority.principal,
    '-n', authority.namespace, '-s', signaturePath], { input: bytes, encoding: 'utf8', shell: false,
    timeout: 10000, env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' } });
  invariant(result.status === 0, 'runtime install SSHSIG verification failed');
}

function verifyAuthoritySignature({ bytes, signaturePath, trustRootPath, authority,
  expectedUid = 0, spawn = spawnSync }) {
  assertRootTool(SSH_KEYGEN);
  readSecureFile(signaturePath, expectedUid, { maxBytes: 128 * 1024 });
  readSecureFile(trustRootPath, expectedUid, { maxBytes: 128 * 1024, parentOwnerOnly: false });
  const result = spawn(SSH_KEYGEN, ['-Y', 'verify', '-f', trustRootPath, '-I', authority.principal,
    '-n', authority.namespace, '-s', signaturePath], { input: bytes, encoding: 'utf8', shell: false,
    timeout: 10000, env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' } });
  invariant(result.status === 0, `${authority.namespace} SSHSIG verification failed`);
}

function verifyInstalledCommission({ expectedSha, layout = LAYOUT, authorities = AUTHORITIES,
  expectedUid = 0, verifyCommissionSignature = verifyAuthoritySignature,
  verifyInstall = verifyInstallSignature }) {
  invariant(HEX40.test(expectedSha || ''), 'installed commission expected SHA is invalid');
  const receiptBytes = readSecureFile(layout.commissionReceipt, expectedUid,
    { parentOwnerOnly: false });
  const receipt = parseCanonical(receiptBytes, 'installed runtime authority commission receipt');
  invariant(exactKeys(receipt, ['schemaVersion', 'kind', 'releaseSha', 'sourceTree',
    'installReceiptSha256', 'commissionId', 'installedAt', 'moveAuthority', 'artifacts'])
    && receipt.schemaVersion === 1 && receipt.kind === 'neryth-runtime-authority-commission'
    && receipt.releaseSha === expectedSha && HEX40.test(receipt.sourceTree || '')
    && HEX64.test(receipt.installReceiptSha256 || '') && HEX64.test(receipt.commissionId || '')
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(receipt.installedAt || '')
    && Array.isArray(receipt.artifacts) && receipt.artifacts.length === 32,
  'installed runtime authority commission identity is invalid');
  validateAtomicMoveAuthority(receipt.moveAuthority);
  verifyCommissionSignature({ bytes: receiptBytes, signaturePath: layout.commissionSignature,
    trustRootPath: authorities.commission.trustRoot, authority: authorities.commission, expectedUid });

  const required = requiredCommissionBindings(layout, authorities);
  invariant(required.length === receipt.artifacts.length,
    'installed commission required authority cardinality drifted');
  const expectedByKind = new Map(required.map((item) => [item[0], item]));
  const kinds = new Set();
  const paths = new Set();
  for (const artifact of receipt.artifacts) {
    invariant(exactKeys(artifact, ['kind', 'path', 'sha256', 'bytes', 'mode'])
      && typeof artifact.kind === 'string' && path.isAbsolute(artifact.path)
      && path.normalize(artifact.path) === artifact.path && HEX64.test(artifact.sha256 || '')
      && Number.isInteger(artifact.bytes) && artifact.bytes > 0 && artifact.bytes <= 8 * 1024 * 1024
      && [0o440, 0o500, 0o600].includes(artifact.mode)
      && !kinds.has(artifact.kind) && !paths.has(artifact.path),
    'installed runtime authority artifact binding is invalid');
    kinds.add(artifact.kind);
    paths.add(artifact.path);
    const expected = expectedByKind.get(artifact.kind);
    invariant(expected && expected[1] === artifact.path && expected[2] === artifact.mode,
      `installed runtime authority path drifted: ${artifact.kind}`);
    const bytes = readSecureFile(artifact.path, expectedUid, { exactMode: artifact.mode,
      maxBytes: 8 * 1024 * 1024, parentOwnerOnly: false });
    invariant(bytes.length === artifact.bytes && runtime.sha256(bytes) === artifact.sha256,
      `installed runtime authority bytes drifted: ${artifact.kind}`);
  }
  invariant(kinds.size === required.length, 'installed runtime authority set is incomplete');

  const installBytes = readSecureFile(layout.installReceipt, expectedUid, { parentOwnerOnly: false });
  invariant(runtime.sha256(installBytes) === receipt.installReceiptSha256,
    'installed signed install receipt digest drifted');
  const install = parseCanonical(installBytes, 'installed signed install receipt');
  invariant(install.releaseSha === expectedSha && install.sourceTree === receipt.sourceTree,
    'installed signed install receipt identity drifted');
  verifyInstall({ bytes: installBytes, signaturePath: layout.installSignature,
    trustRootPath: authorities.install.trustRoot, authority: authorities.install, expectedUid });
  const plan = { schemaVersion: 1, kind: 'neryth-runtime-authority-commission-plan',
    releaseSha: receipt.releaseSha, sourceTree: receipt.sourceTree,
    installReceiptSha256: receipt.installReceiptSha256,
    moveAuthority: receipt.moveAuthority, artifacts: receipt.artifacts };
  invariant(runtime.sha256(runtime.canonicalBytes(plan)) === receipt.commissionId,
    'installed runtime authority commission id drifted');
  return { receipt, receiptBytes };
}

function stagedPaths(stagingRoot, authorities = AUTHORITIES) {
  return {
    receipt: path.join(stagingRoot, 'runtime-acceptance-install.json'),
    signature: path.join(stagingRoot, 'runtime-acceptance-install.json.sig'),
    commissionReceipt: path.join(stagingRoot, 'runtime-authority-commission.json'),
    commissionSignature: path.join(stagingRoot, 'runtime-authority-commission.json.sig'),
    cutoverConfig: path.join(stagingRoot, 'admin-control-plane-cutover.json'),
    cutoverConfigSignature: path.join(stagingRoot, 'admin-control-plane-cutover.json.sig'),
    cutoverRecipient: path.join(stagingRoot, 'admin-control-plane-recipient.asc'),
    cutoverRecipientSignature: path.join(stagingRoot, 'admin-control-plane-recipient.asc.sig'),
    trust: Object.fromEntries(Object.entries(authorities)
      .map(([kind, authority]) => [kind, path.join(stagingRoot, authority.stagingName)])),
  };
}

function validateStagingInventory(stagingRoot, authorities = AUTHORITIES, requireSignedCommission = false) {
  const allowed = new Set(['runtime-acceptance-install.json', 'runtime-acceptance-install.json.sig',
    'admin-control-plane-cutover.json', 'admin-control-plane-cutover.json.sig',
    'admin-control-plane-recipient.asc', 'admin-control-plane-recipient.asc.sig',
    ...Object.values(authorities).map((value) => value.stagingName)]);
  if (requireSignedCommission) {
    allowed.add('runtime-authority-commission.json');
    allowed.add('runtime-authority-commission.json.sig');
  }
  const actual = fs.readdirSync(stagingRoot).sort();
  invariant(actual.length === allowed.size && actual.every((name) => allowed.has(name)),
    'staging inventory is not exact or contains forbidden material');
}

function preflightCommission({ expectedSha, stagingRoot, layout = LAYOUT, expectedUid = 0,
  nowMs = Date.now(), repository = repositoryBinding, verifySignature = verifyInstallSignature,
  verifyCommissionSignature = verifyAuthoritySignature,
  validateRecipient = validatePublicRecipient, authorities = AUTHORITIES,
  requireSignedCommission = false, moveAuthority = measureAtomicMoveAuthority() }) {
  invariant(HEX40.test(expectedSha || ''), 'expected SHA is invalid');
  invariant(stagingRoot === layout.stagingRoot, 'staging root is not fixed authority');
  validateAtomicMoveAuthority(moveAuthority, moveAuthority);
  assertSafeDirectory(stagingRoot, expectedUid);
  validateStagingInventory(stagingRoot, authorities, requireSignedCommission);
  const staged = stagedPaths(stagingRoot, authorities);
  const trust = {};
  const seenKeys = new Set();
  for (const [kind, authority] of Object.entries(authorities)) {
    const bytes = readSecureFile(staged.trust[kind], expectedUid, { maxBytes: 128 * 1024 });
    const parsed = parseAllowedSigner(bytes);
    invariant(parsed.principal === authority.principal, `${kind} allowed-signer principal is invalid`);
    if (kind === 'install' || kind === 'commission') {
      const anchored = readSecureFile(authority.trustRoot, expectedUid,
        { maxBytes: 128 * 1024, parentOwnerOnly: false });
      invariant(anchored.equals(bytes),
        `staged ${kind} trust must equal the pre-provisioned root trust anchor`);
    }
    invariant(!seenKeys.has(parsed.publicKeySha256), 'authority public keys must be distinct');
    seenKeys.add(parsed.publicKeySha256);
    trust[kind] = { bytes, parsed };
  }
  const receiptBytes = readSecureFile(staged.receipt, expectedUid);
  const signatureBytes = readSecureFile(staged.signature, expectedUid, { maxBytes: 128 * 1024 });
  verifySignature({ bytes: receiptBytes, signaturePath: staged.signature,
    trustRootPath: staged.trust.install, authority: authorities.install, expectedUid });
  const receipt = parseCanonical(receiptBytes, 'runtime install receipt');
  const cutoverConfigBytes = readSecureFile(staged.cutoverConfig, expectedUid, { maxBytes: 64 * 1024 });
  const cutoverConfigSignatureBytes = readSecureFile(staged.cutoverConfigSignature, expectedUid,
    { maxBytes: 128 * 1024 });
  verifySignature({ bytes: cutoverConfigBytes, signaturePath: staged.cutoverConfigSignature,
    trustRootPath: staged.trust.install, authority: authorities.install, expectedUid });
  validateCutoverConfig(parseCanonical(cutoverConfigBytes, 'cutover configuration'), layout);
  const cutoverRecipientBytes = readSecureFile(staged.cutoverRecipient, expectedUid,
    { maxBytes: 64 * 1024 });
  const cutoverRecipientSignatureBytes = readSecureFile(staged.cutoverRecipientSignature, expectedUid,
    { maxBytes: 128 * 1024 });
  verifySignature({ bytes: cutoverRecipientBytes, signaturePath: staged.cutoverRecipientSignature,
    trustRootPath: staged.trust.install, authority: authorities.install, expectedUid });
  const recipientBinding = validateRecipient(cutoverRecipientBytes);
  const sourceRoot = layout.sourceRoot(expectedSha);
  invariant(exactKeys(receipt, ['schemaVersion', 'kind', 'releaseSha', 'sourceRoot', 'sourceTree',
    'installedAt', 'files']) && receipt.schemaVersion === 1
    && receipt.kind === 'neryth-runtime-acceptance-install' && receipt.releaseSha === expectedSha
    && receipt.sourceRoot === sourceRoot && HEX40.test(receipt.sourceTree || ''),
  'runtime install receipt identity is invalid');
  const installedMs = Date.parse(receipt.installedAt);
  invariant(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(receipt.installedAt || '')
    && installedMs <= nowMs + 300000 && nowMs - installedMs <= 7 * 24 * 60 * 60 * 1000,
  'runtime install receipt is stale or future-dated');
  assertImmutableTree(sourceRoot, expectedUid);
  invariant(repository(expectedSha, sourceRoot) === receipt.sourceTree, 'exact source tree drifted');
  const producerSource = readImmutableSource(path.join(sourceRoot,
    'scripts/produce-admin-control-plane-runtime-acceptance.cjs'), expectedUid);
  const samplerSource = readImmutableSource(path.join(sourceRoot,
    'scripts/sample-server-switch-candidate-resources.sh'), expectedUid);
  const adminTransferSource = readImmutableSource(path.join(sourceRoot,
    'scripts/server-switch-admin-control-plane-transfer.sh'), expectedUid);
  const adminVerifierSource = readImmutableSource(path.join(sourceRoot,
    'scripts/verify-admin-control-plane-cutover-receipt.cjs'), expectedUid);
  const fixtureContractSource = readImmutableSource(path.join(sourceRoot,
    'scripts/server-switch-candidate-fixture-contract.cjs'), expectedUid);
  const composeSource = readImmutableSource(path.join(sourceRoot, 'docker-compose.prod.yml'), expectedUid);
  invariant(exactKeys(receipt.files, ['producer', 'observer', 'sampler']), 'runtime install file set is invalid');
  const expectedFiles = {
    producer: { path: layout.producer, bytes: producerSource, mode: 0o500 },
    observer: { path: layout.observer, bytes: producerSource, mode: 0o500 },
    sampler: { path: layout.sampler, bytes: samplerSource, mode: 0o500 },
  };
  for (const [kind, expected] of Object.entries(expectedFiles)) {
    const binding = receipt.files[kind];
    invariant(exactKeys(binding, ['path', 'sha256', 'bytes']) && binding.path === expected.path
      && binding.sha256 === runtime.sha256(expected.bytes) && binding.bytes === expected.bytes.length,
    `runtime ${kind} source/install byte binding is invalid`);
  }
  const dockerConfigBytes = runtime.canonicalBytes({});
  const serviceBindings = parseFixtureComposeBindings(composeSource);
  const generated = {
    samplerWrapper: trampolineBytes(layout.samplerWrapperInternal),
    samplerWrapperInternal: samplerInternalBytes({ layout, samplerSha256: runtime.sha256(samplerSource),
      composeSha256: runtime.sha256(composeSource), dockerConfigSha256: runtime.sha256(dockerConfigBytes) }),
    originGuard: trampolineBytes(layout.originGuardInternal),
    originGuardInternal: originInternalBytes({ layout, composeSha256: runtime.sha256(composeSource),
      dockerConfigSha256: runtime.sha256(dockerConfigBytes) }),
    evidenceExporter: trampolineBytes(layout.evidenceExporterInternal),
    evidenceExporterInternal: exporterInternalBytes({ layout }),
    runtimeFinalizer: trampolineBytes(layout.runtimeFinalizerInternal),
    runtimeFinalizerInternal: finalizerInternalBytes({ layout }),
    adminTransfer: adminTransferTrampolineBytes(layout),
    adminTransferInternal: adminTransferInternalBytes({ layout,
      transferSha256: runtime.sha256(adminTransferSource),
      verifierSha256: runtime.sha256(adminVerifierSource) }),
    fixtureWrapper: trampolineBytes(layout.fixtureWrapperInternal),
    fixtureWrapperInternal: fixtureInternalBytes({ layout,
      contractSha256: runtime.sha256(fixtureContractSource),
      composeSha256: runtime.sha256(composeSource), serviceBindings }),
    sudoers: sudoersBytes(layout),
    adminSudoers: adminTransferSudoersBytes(layout),
  };
  const operatorArtifacts = [
    ...Object.entries(generated).map(([kind, bytes]) => ({ kind, path: layout[kind], bytes,
      mode: kind === 'sudoers' || kind === 'adminSudoers' ? 0o440 : 0o500 })),
    { kind: 'composeConfig', path: layout.composeConfig, bytes: composeSource, mode: 0o600 },
    { kind: 'dockerConfig', path: layout.dockerConfig, bytes: dockerConfigBytes, mode: 0o600 },
    { kind: 'fixtureContract', path: layout.fixtureContract, bytes: fixtureContractSource, mode: 0o500 },
  ];
  const artifacts = [
    ...Object.entries(expectedFiles).map(([kind, value]) => ({ kind, ...value })),
    ...operatorArtifacts,
    ...Object.entries(authorities).map(([kind, authority]) => ({ kind: `${kind}-trust`,
      path: authority.trustRoot, bytes: trust[kind].bytes, mode: 0o600 })),
    { kind: 'cutover-config', path: layout.cutoverConfig, bytes: cutoverConfigBytes, mode: 0o600 },
    { kind: 'cutover-config-signature', path: `${layout.cutoverConfig}.sig`,
      bytes: cutoverConfigSignatureBytes, mode: 0o600 },
    { kind: 'cutover-recipient', path: layout.cutoverRecipient, bytes: cutoverRecipientBytes, mode: 0o600 },
    { kind: 'cutover-recipient-signature', path: `${layout.cutoverRecipient}.sig`,
      bytes: cutoverRecipientSignatureBytes, mode: 0o600 },
    { kind: 'install-receipt', path: layout.installReceipt, bytes: receiptBytes, mode: 0o600 },
    { kind: 'install-signature', path: layout.installSignature, bytes: signatureBytes, mode: 0o600 },
  ];
  const installReceiptSha256 = runtime.sha256(receiptBytes);
  const commissionId = runtime.sha256(runtime.canonicalBytes({ schemaVersion: 1,
    kind: 'neryth-runtime-authority-commission-plan', releaseSha: expectedSha,
    sourceTree: receipt.sourceTree, installReceiptSha256, moveAuthority,
    artifacts: artifacts.map(({ kind, path: target, bytes, mode }) => ({ kind, path: target,
      sha256: runtime.sha256(bytes), bytes: bytes.length, mode })) }));
  const authorityReceipt = { schemaVersion: 1, kind: 'neryth-runtime-authority-commission',
    releaseSha: expectedSha, sourceTree: receipt.sourceTree, installReceiptSha256,
    commissionId, installedAt: receipt.installedAt, moveAuthority,
    artifacts: artifacts.map((artifact) => ({ kind: artifact.kind, path: artifact.path,
      sha256: runtime.sha256(artifact.bytes), bytes: artifact.bytes.length, mode: artifact.mode })) };
  const authorityReceiptBytes = runtime.canonicalBytes(authorityReceipt);
  let commissionSignatureBytes = null;
  if (requireSignedCommission) {
    const stagedReceiptBytes = readSecureFile(staged.commissionReceipt, expectedUid);
    invariant(stagedReceiptBytes.equals(authorityReceiptBytes),
      'staged runtime authority commission receipt differs from the exact plan');
    commissionSignatureBytes = readSecureFile(staged.commissionSignature, expectedUid,
      { maxBytes: 128 * 1024 });
    verifyCommissionSignature({ bytes: authorityReceiptBytes,
      signaturePath: staged.commissionSignature, trustRootPath: staged.trust.commission,
      authority: authorities.commission, expectedUid });
  }
  return { expectedSha, sourceRoot, sourceTree: receipt.sourceTree, receipt, receiptBytes,
    recipientFingerprint: recipientBinding.fingerprint, generated, commissionId, artifacts,
    authorityReceipt, authorityReceiptBytes, commissionSignatureBytes };
}

function fsyncDirectory(directory) {
  const descriptor = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
}

function ensurePrivateDirectory(directory, expectedUid, parentOwnerOnly = true) {
  if (fs.existsSync(directory)) return assertSafeDirectory(directory, expectedUid);
  const parent = path.dirname(directory);
  assertSafeDirectory(parent, expectedUid, parentOwnerOnly);
  fs.mkdirSync(directory, { mode: 0o700 });
  const stat = assertSafeDirectory(directory, expectedUid);
  fsyncDirectory(parent);
  return stat;
}

function publicationTempPath(file, bytes, mode) {
  const identity = runtime.sha256(runtime.canonicalBytes({ schemaVersion: 1,
    kind: 'neryth-no-replace-publication', path: file, sha256: runtime.sha256(bytes),
    bytes: bytes.length, mode }));
  return path.join(path.dirname(file), `.${path.basename(file)}.neryth-${identity}.tmp`);
}

function readPublicationInode(file, expectedUid, mode, allowedLinks) {
  const before = fs.lstatSync(file);
  invariant(before.isFile() && !before.isSymbolicLink() && fs.realpathSync(file) === file
    && before.uid === expectedUid && allowedLinks.includes(before.nlink)
    && (before.mode & 0o777) === mode, `publication inode is unsafe: ${file}`);
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(descriptor);
    invariant(opened.dev === before.dev && opened.ino === before.ino
      && opened.size === before.size && opened.uid === expectedUid
      && allowedLinks.includes(opened.nlink) && (opened.mode & 0o777) === mode,
    `publication inode changed while opening: ${file}`);
    const bytes = fs.readFileSync(descriptor);
    const after = fs.lstatSync(file);
    invariant(after.dev === opened.dev && after.ino === opened.ino
      && after.size === opened.size && allowedLinks.includes(after.nlink),
    `publication inode changed while reading: ${file}`);
    return { bytes, stat: opened };
  } finally { fs.closeSync(descriptor); }
}

function discardIncompleteTemp(temp, expectedUid, mode, parent) {
  const stat = fs.lstatSync(temp);
  invariant(stat.isFile() && !stat.isSymbolicLink() && fs.realpathSync(temp) === temp
    && stat.uid === expectedUid && stat.nlink === 1 && (stat.mode & 0o777) === mode,
  `incomplete publication temp is unsafe: ${temp}`);
  fs.unlinkSync(temp);
  fsyncDirectory(parent);
}

function writeExclusiveDurable(file, bytes, mode, expectedUid, parentOwnerOnly = true) {
  const parent = path.dirname(file);
  const parentBefore = assertSafeDirectory(parent, expectedUid, parentOwnerOnly);
  const temp = publicationTempPath(file, bytes, mode);

  if (fs.existsSync(file)) {
    if (!fs.existsSync(temp)) throw new Error(`no-replace collision: ${file}`);
    const finalInode = readPublicationInode(file, expectedUid, mode, [2]);
    const tempInode = readPublicationInode(temp, expectedUid, mode, [2]);
    invariant(finalInode.stat.dev === tempInode.stat.dev
      && finalInode.stat.ino === tempInode.stat.ino && finalInode.bytes.equals(bytes)
      && tempInode.bytes.equals(bytes), `no-replace recovery pair drifted: ${file}`);
    fs.unlinkSync(temp);
    fsyncDirectory(parent);
    const recovered = readPublicationInode(file, expectedUid, mode, [1]);
    invariant(recovered.bytes.equals(bytes), `recovered publication bytes drifted: ${file}`);
    return;
  }

  if (fs.existsSync(temp)) {
    const staged = readPublicationInode(temp, expectedUid, mode, [1]);
    if (!staged.bytes.equals(bytes)) discardIncompleteTemp(temp, expectedUid, mode, parent);
  }
  if (!fs.existsSync(temp)) {
    let descriptor;
    try {
      descriptor = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL
        | fs.constants.O_NOFOLLOW, mode);
    } catch (error) {
      if (error?.code === 'EEXIST') throw new Error(`publication temp collision: ${temp}`, { cause: error });
      throw error;
    }
    try {
      const opened = fs.fstatSync(descriptor);
      invariant(opened.isFile() && opened.uid === expectedUid && opened.nlink === 1
        && (opened.mode & 0o777) === mode, `new publication temp inode is unsafe: ${temp}`);
      fs.writeFileSync(descriptor, bytes);
      fs.fsyncSync(descriptor);
    } finally { fs.closeSync(descriptor); }
  }
  const staged = readPublicationInode(temp, expectedUid, mode, [1]);
  invariant(staged.bytes.equals(bytes), `publication temp bytes drifted: ${temp}`);
  try {
    fs.linkSync(temp, file);
  } catch (error) {
    if (error?.code === 'EEXIST') throw new Error(`no-replace collision: ${file}`, { cause: error });
    throw error;
  }
  fsyncDirectory(parent);
  const linked = readPublicationInode(file, expectedUid, mode, [2]);
  invariant(linked.stat.dev === staged.stat.dev && linked.stat.ino === staged.stat.ino
    && linked.bytes.equals(bytes), `published authority link drifted: ${file}`);
  fs.unlinkSync(temp);
  fsyncDirectory(parent);
  const after = readPublicationInode(file, expectedUid, mode, [1]);
  invariant(after.bytes.equals(bytes), `authority bytes drifted during publication: ${file}`);
  const parentAfter = fs.lstatSync(parent);
  invariant(parentAfter.dev === parentBefore.dev && parentAfter.ino === parentBefore.ino,
    `authority parent changed during publication: ${parent}`);
}

function finishInterruptedPublication(file, bytes, mode, expectedUid, parentOwnerOnly = true) {
  if (fs.existsSync(publicationTempPath(file, bytes, mode))) {
    writeExclusiveDurable(file, bytes, mode, expectedUid, parentOwnerOnly);
  }
}

function eventValue(plan, index, artifact) {
  return { schemaVersion: 1, kind: 'neryth-runtime-authority-commission-event',
    commissionId: plan.commissionId, releaseSha: plan.expectedSha, sequence: index,
    artifact: artifact.kind, path: artifact.path, sha256: runtime.sha256(artifact.bytes),
    bytes: artifact.bytes.length, mode: artifact.mode };
}

function assertArtifact(artifact, expectedUid) {
  const bytes = readSecureFile(artifact.path, expectedUid, { exactMode: artifact.mode,
    maxBytes: Math.max(artifact.bytes.length, 128 * 1024), parentOwnerOnly: false });
  invariant(bytes.equals(artifact.bytes), `installed authority bytes drifted: ${artifact.kind}`);
}

function applyArtifact({ plan, artifact, index, journalDirectory, expectedUid, checkpoint }) {
  const eventPath = path.join(journalDirectory, `${String(index).padStart(2, '0')}-${artifact.kind}.json`);
  const expectedEvent = eventValue(plan, index, artifact);
  const expectedEventBytes = runtime.canonicalBytes(expectedEvent);
  finishInterruptedPublication(eventPath, expectedEventBytes, 0o600, expectedUid);
  if (fs.existsSync(eventPath)) {
    const event = parseCanonical(readSecureFile(eventPath, expectedUid), 'commission journal event');
    invariant(JSON.stringify(event) === JSON.stringify(expectedEvent), 'commission journal event drifted');
    finishInterruptedPublication(artifact.path, artifact.bytes, artifact.mode, expectedUid, false);
    assertArtifact(artifact, expectedUid);
    return 'replayed';
  }
  let result;
  finishInterruptedPublication(artifact.path, artifact.bytes, artifact.mode, expectedUid, false);
  if (fs.existsSync(artifact.path)) {
    assertArtifact(artifact, expectedUid);
    result = ['install-trust', 'commission-trust'].includes(artifact.kind) ? 'anchored' : 'adopted';
  } else {
    writeExclusiveDurable(artifact.path, artifact.bytes, artifact.mode, expectedUid, false);
    result = 'installed';
  }
  if (checkpoint) checkpoint({ phase: 'after-artifact-before-journal', artifact: artifact.kind });
  writeExclusiveDurable(eventPath, expectedEventBytes, 0o600, expectedUid);
  return result;
}

function commissionAuthority({ expectedSha, stagingRoot, layout = LAYOUT, expectedUid = 0,
  nowMs = Date.now(), repository = repositoryBinding, verifySignature = verifyInstallSignature,
  verifyCommissionSignature = verifyAuthoritySignature,
  validateRecipient = validatePublicRecipient, checkpoint, authorities = AUTHORITIES }) {
  const plan = preflightCommission({ expectedSha, stagingRoot, layout, expectedUid,
    nowMs, repository, verifySignature, verifyCommissionSignature, validateRecipient, authorities,
    requireSignedCommission: true });
  ensurePrivateDirectory(layout.originStateRoot, expectedUid, false);
  ensurePrivateDirectory(layout.fixtureStateRoot, expectedUid, false);
  ensurePrivateDirectory(layout.dockerConfigRoot, expectedUid, false);
  ensurePrivateDirectory(layout.journalRoot, expectedUid);
  const journalDirectory = path.join(layout.journalRoot, plan.commissionId);
  ensurePrivateDirectory(journalDirectory, expectedUid);
  const results = [];
  for (const [index, artifact] of plan.artifacts.entries()) {
    assertSafeDirectory(path.dirname(artifact.path), expectedUid, false);
    results.push(applyArtifact({ plan, artifact, index, journalDirectory, expectedUid, checkpoint }));
  }
  finishInterruptedPublication(layout.commissionReceipt, plan.authorityReceiptBytes, 0o600,
    expectedUid, false);
  if (fs.existsSync(layout.commissionReceipt)) {
    invariant(readSecureFile(layout.commissionReceipt, expectedUid, { parentOwnerOnly: false })
      .equals(plan.authorityReceiptBytes), 'runtime authority commission receipt drifted');
  } else writeExclusiveDurable(layout.commissionReceipt, plan.authorityReceiptBytes, 0o600,
    expectedUid, false);
  finishInterruptedPublication(layout.commissionSignature, plan.commissionSignatureBytes, 0o600,
    expectedUid, false);
  if (fs.existsSync(layout.commissionSignature)) {
    invariant(readSecureFile(layout.commissionSignature, expectedUid, { parentOwnerOnly: false,
      maxBytes: 128 * 1024 }).equals(plan.commissionSignatureBytes),
    'runtime authority commission signature drifted');
  } else writeExclusiveDurable(layout.commissionSignature, plan.commissionSignatureBytes, 0o600,
    expectedUid, false);
  const completePath = path.join(journalDirectory, '99-complete.json');
  const complete = { schemaVersion: 1, kind: 'neryth-runtime-authority-commission-complete',
    commissionId: plan.commissionId, releaseSha: plan.expectedSha, sourceTree: plan.sourceTree,
    artifactCount: plan.artifacts.length };
  const completeBytes = runtime.canonicalBytes(complete);
  finishInterruptedPublication(completePath, completeBytes, 0o600, expectedUid);
  if (fs.existsSync(completePath)) {
    invariant(JSON.stringify(parseCanonical(readSecureFile(completePath, expectedUid), 'commission completion'))
      === JSON.stringify(complete), 'commission completion drifted');
  } else writeExclusiveDurable(completePath, completeBytes, 0o600, expectedUid);
  return { status: 'PASS', commissionId: plan.commissionId, sourceTree: plan.sourceTree,
    recovered: results.includes('replayed') || results.includes('adopted'),
    artifactCount: plan.artifacts.length, commissionReceipt: layout.commissionReceipt,
    commissionSignature: layout.commissionSignature,
    commissionReceiptSha256: runtime.sha256(plan.authorityReceiptBytes), journalDirectory };
}

function validateOwnerEvidenceBinding(value, expectedPath) {
  invariant(exactKeys(value, ['path', 'sha256', 'bytes', 'mode', 'dev', 'ino', 'nlink'])
    && value.path === expectedPath && HEX64.test(value.sha256 || '')
    && Number.isSafeInteger(value.bytes) && value.bytes > 0 && value.mode === 0o600
    && Number.isSafeInteger(value.dev) && value.dev >= 0
    && Number.isSafeInteger(value.ino) && value.ino > 0 && value.nlink === 1,
  'owner evidence file binding is invalid');
}

function derivedAttestationProjection(value) {
  const root = { ...value }; delete root.evidenceBundleSha256;
  const bundle = { ...value.evidenceBundle }; delete bundle.derivedJournal;
  root.evidenceBundle = bundle;
  return root;
}

function validateDerivedJournalBinding(value, releaseSha, requestNonce, mode, root, receipt) {
  invariant(exactKeys(value, ['path', 'sha256', 'bytes', 'mode', 'dev', 'ino', 'nlink', 'state', 'value'])
    && value.path === `${root}/derived-${releaseSha}-${requestNonce}/derived-evidence.journal.json`
    && HEX64.test(value.sha256 || '') && Number.isSafeInteger(value.bytes) && value.bytes > 0
    && value.mode === 0o600 && Number.isSafeInteger(value.dev) && Number.isSafeInteger(value.ino)
    && value.nlink === 1 && value.state === 'terminal'
    && runtime.sha256(runtime.canonicalBytes(value.value)) === value.sha256
    && exactKeys(value.value, ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'mode',
      'derivedRoot', 'state', 'outputs', 'terminalPlanSha256', 'attestation'])
    && value.value.kind === 'neryth-owner-derived-evidence-journal'
    && value.value.releaseSha === releaseSha && value.value.requestNonce === requestNonce
    && value.value.mode === mode && value.value.state === 'terminal'
    && value.value.derivedRoot === `${root}/derived-${releaseSha}-${requestNonce}`
    && HEX64.test(value.value.terminalPlanSha256 || '') && Array.isArray(value.value.outputs)
    && isPlainObject(value.value.attestation)
    && value.value.terminalPlanSha256 === runtime.sha256(runtime.canonicalBytes(
      derivedAttestationProjection(receipt)))
    && runtime.canonicalBytes(derivedAttestationProjection(value.value.attestation))
      .equals(runtime.canonicalBytes(derivedAttestationProjection(receipt)))
    && value.value.outputs.every((output) => exactKeys(output,
      ['kind', 'path', 'sha256', 'bytes', 'mode', 'dev', 'ino', 'nlink', 'state'])
      && output.state === 'published' && output.nlink === 1),
  'owner terminal derived journal binding is invalid');
  const expected = mode === 'billing' ? [receipt.evidenceBundle.capture]
    : [receipt.evidenceBundle.files.disposableDatabaseIdentity, receipt.evidenceBundle.files.restoreLog];
  invariant(value.value.outputs.length === expected.length
    && value.value.outputs.every((output, index) => ['path', 'sha256', 'bytes', 'mode',
      'dev', 'ino', 'nlink'].every((key) => output[key] === expected[index][key])),
  'owner terminal derived journal outputs contradict the signed receipt');
}

function validateOwnerEvidenceBundle(value, kind) {
  invariant(HEX64.test(value.evidenceBundleSha256 || '') && isPlainObject(value.evidenceBundle)
    && runtime.sha256(runtime.canonicalBytes(value.evidenceBundle)) === value.evidenceBundleSha256,
  `${kind} immutable evidence bundle digest is invalid`);
  const bundle = value.evidenceBundle;
  const root = '/Users/kaantufan/.neryth/runtime-acceptance';
  if (kind === 'billing') {
    invariant(exactKeys(bundle, ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'observedAt', 'capture',
      'captureValue', 'providerTranscript', 'exportRoot', 'derivedJournal'])
      && bundle.schemaVersion === 1 && bundle.kind === 'neryth-openai-billing-evidence-bundle'
      && bundle.releaseSha === value.releaseSha && bundle.requestNonce === value.requestNonce
      && HEX64.test(bundle.requestNonce || '') && bundle.observedAt === value.observedAt,
    'billing immutable evidence bundle identity is invalid');
    validateOwnerEvidenceBinding(bundle.capture,
      `${root}/derived-${value.releaseSha}-${value.requestNonce}/openai-billing-capture.json`);
    invariant(path.isAbsolute(bundle.exportRoot || '')
      && path.basename(bundle.exportRoot) === `billing-${value.requestNonce}`,
    'billing export root is not nonce scoped');
    validateDerivedJournalBinding(bundle.derivedJournal, value.releaseSha,
      value.requestNonce, 'billing', root, value);
    invariant(bundle.capture.sha256 === value.captureSha256
      && bundle.captureValue?.kind === 'neryth-authenticated-openai-billing-capture'
      && bundle.captureValue.releaseSha === value.releaseSha
      && bundle.captureValue.sessionState === 'authenticated'
      && bundle.captureValue.autoRechargeState === 'disabled'
      && exactKeys(bundle.providerTranscript, ['schemaVersion', 'kind', 'command', 'argvSha256',
        'responseSha256', 'responseBytes', 'credentialConfigSha256', 'organizationIdSha256',
        'requestIdSha256', 'status'])
      && bundle.providerTranscript.schemaVersion === 1
      && bundle.providerTranscript.kind === 'neryth-openai-provider-command-transcript'
      && bundle.providerTranscript.command === '/usr/bin/curl'
      && bundle.providerTranscript.status === 0
      && Number.isSafeInteger(bundle.providerTranscript.responseBytes)
      && bundle.providerTranscript.responseBytes > 0
      && ['argvSha256', 'responseSha256', 'credentialConfigSha256',
        'organizationIdSha256', 'requestIdSha256']
        .every((name) => HEX64.test(bundle.providerTranscript[name] || '')),
    'billing immutable evidence contradicts the signed receipt');
  } else {
    invariant(exactKeys(bundle, ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'observedAt', 'targetDatabase',
      'files', 'manifest', 'disposableDatabaseIdentity', 'restoreLog',
      'restoreDatabaseLifecycle', 'execution', 'exportRoot', 'derivedJournal'])
      && bundle.schemaVersion === 1 && bundle.kind === 'neryth-owner-mac-backup-evidence-bundle'
      && bundle.releaseSha === value.releaseSha && bundle.requestNonce === value.requestNonce
      && HEX64.test(bundle.requestNonce || '') && bundle.targetDatabase === value.targetDatabase
      && exactKeys(bundle.files, ['manifest', 'manifestSignature', 'backupTrustRoot',
        'restoreAuthority', 'pgpass', 'databaseCiphertext', 'uploadsCiphertext',
        'disposableDatabaseIdentity', 'restoreLog', 'restoreDatabaseJournal']),
    'backup immutable evidence bundle identity is invalid');
    const expected = { manifest: `${root}/backup-manifest.json`,
      manifestSignature: `${root}/backup-manifest.json.sig`,
      backupTrustRoot: `${root}/backup-manifest.allowed_signers`,
      restoreAuthority: `${root}/restore-authority.json`, pgpass: `${root}/restore.pgpass`,
      databaseCiphertext: `${root}/database.tar.zst.gpg`,
      uploadsCiphertext: `${root}/uploads.tar.zst.gpg`,
      disposableDatabaseIdentity: `${root}/derived-${value.releaseSha}-${value.requestNonce}/disposable-database-identity.json`,
      restoreLog: `${root}/derived-${value.releaseSha}-${value.requestNonce}/restore-log.json`,
      restoreDatabaseJournal: `${root}/derived-${value.releaseSha}-${value.requestNonce}/restore-database-lifecycle.journal.json` };
    for (const [name, fixedPath] of Object.entries(expected)) {
      validateOwnerEvidenceBinding(bundle.files[name], fixedPath);
    }
    invariant(path.isAbsolute(bundle.exportRoot || '')
      && path.basename(bundle.exportRoot) === `recovery-${value.requestNonce}`,
    'backup export root is not nonce scoped');
    validateDerivedJournalBinding(bundle.derivedJournal, value.releaseSha,
      value.requestNonce, 'recovery', root, value);
    invariant(exactKeys(bundle.restoreDatabaseLifecycle, ['schemaVersion', 'kind', 'releaseSha',
      'requestNonce', 'clusterSystemIdentifier', 'databaseName', 'databaseOwner',
      'ownershipMarker', 'preexisting', 'databaseOid', 'state'])
      && bundle.restoreDatabaseLifecycle.schemaVersion === 1
      && bundle.restoreDatabaseLifecycle.kind === 'neryth-owner-restore-database-lifecycle'
      && bundle.restoreDatabaseLifecycle.releaseSha === value.releaseSha
      && bundle.restoreDatabaseLifecycle.requestNonce === value.requestNonce
      && bundle.restoreDatabaseLifecycle.databaseName
        === `${value.targetDatabase}_${value.requestNonce.slice(0, 16)}`
      && bundle.restoreDatabaseLifecycle.ownershipMarker
        === `neryth-owner-restore:${value.releaseSha}:${value.requestNonce}`
      && /^[0-9]+$/.test(bundle.restoreDatabaseLifecycle.clusterSystemIdentifier || '')
      && /^[a-z_][a-z0-9_]{0,62}$/.test(bundle.restoreDatabaseLifecycle.databaseOwner || '')
      && bundle.restoreDatabaseLifecycle.preexisting === 'absent'
      && Number.isSafeInteger(bundle.restoreDatabaseLifecycle.databaseOid)
      && bundle.restoreDatabaseLifecycle.databaseOid > 0
      && bundle.restoreDatabaseLifecycle.state === 'dropped'
      && runtime.sha256(runtime.canonicalBytes(bundle.restoreDatabaseLifecycle))
        === bundle.files.restoreDatabaseJournal.sha256,
    'backup restore database lifecycle is not exact and terminal');
    invariant(bundle.files.manifest.sha256 === value.backupManifestSha256
      && bundle.files.databaseCiphertext.sha256 === value.databaseCiphertextSha256
      && bundle.files.uploadsCiphertext.sha256 === value.uploadsCiphertextSha256
      && bundle.files.disposableDatabaseIdentity.sha256 === value.disposableDatabaseIdentitySha256
      && bundle.files.restoreLog.sha256 === value.restoreLogSha256
      && exactKeys(bundle.execution, ['schemaVersion', 'kind', 'databaseIdentitySha256',
        'adminAggregateSha256', 'restoreAuthoritySha256', 'pgpassSha256',
        'trustRootSha256', 'manifestSignatureSha256',
        'databaseDropped', 'steps'])
      && bundle.execution.schemaVersion === 1
      && bundle.execution.kind === 'neryth-owner-mac-fixed-restore-transcript'
      && bundle.execution.databaseDropped === true
      && bundle.execution.adminAggregateSha256 === value.restoredAdminDigest
      && bundle.execution.restoreAuthoritySha256 === bundle.files.restoreAuthority.sha256
      && bundle.execution.pgpassSha256 === bundle.files.pgpass.sha256
      && bundle.execution.trustRootSha256 === bundle.files.backupTrustRoot.sha256
      && bundle.execution.manifestSignatureSha256 === bundle.files.manifestSignature.sha256
      && bundle.execution.databaseIdentitySha256
        === bundle.disposableDatabaseIdentity.identityDigest
      && HEX64.test(bundle.execution.databaseIdentitySha256 || '')
      && Array.isArray(bundle.execution.steps) && bundle.execution.steps.length === 16
      && bundle.execution.steps.every((entry, index) => {
        const expected = [['manifest-signature-verified', '/usr/bin/ssh-keygen'],
          ['gpg-secret-key-receipt-measured', '/opt/neryth/bin/gpg'],
          ['database-ciphertext-decrypted', '/opt/neryth/bin/gpg'],
          ['database-archive-verified', '/opt/neryth/bin/pg_restore'],
          ['uploads-ciphertext-decrypted', '/opt/neryth/bin/gpg'],
          ['uploads-archive-verified', '/usr/bin/tar'],
          ['before-database-create', '/opt/neryth/bin/psql'],
          ['database-created', '/opt/neryth/bin/createdb'],
          ['database-ownership-marker-written', '/opt/neryth/bin/psql'],
          ['database-created-identity-measured', '/opt/neryth/bin/psql'],
          ['database-restored', '/opt/neryth/bin/pg_restore'],
          ['database-identity-measured', '/opt/neryth/bin/psql'],
          ['admin-five-table-aggregate-measured', '/opt/neryth/bin/psql'],
          ['before-database-drop', '/opt/neryth/bin/psql'],
          ['database-dropped', '/opt/neryth/bin/dropdb'],
          ['database-drop-confirmed', '/opt/neryth/bin/psql']][index];
        return exactKeys(entry, ['kind', 'command', 'argvSha256', 'status', 'stdinSha256',
          'stdoutSha256', 'stdoutBytes', 'stderrSha256'])
          && entry.kind === expected[0] && entry.command === expected[1] && entry.status === 0
          && Number.isSafeInteger(entry.stdoutBytes) && entry.stdoutBytes >= 0
          && ['argvSha256', 'stdinSha256', 'stdoutSha256', 'stderrSha256']
            .every((name) => HEX64.test(entry[name] || ''));
      })
      && bundle.manifest.sourceAdminDigest === value.sourceAdminDigest
      && bundle.disposableDatabaseIdentity.restoredAdminDigest === value.restoredAdminDigest,
    'backup immutable evidence contradicts the signed receipt');
  }
}

function validateOwnerReceipt(value, kind, expectedSha, nowMs) {
  const observed = Date.parse(value?.observedAt);
  invariant(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value?.observedAt || '')
    && observed <= nowMs + 5000 && nowMs - observed <= 2 * 60 * 1000,
  `${kind} owner attestation is stale or future-dated`);
  if (kind === 'billing') {
    invariant(exactKeys(value, ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'observedAt', 'provider',
      'accountScope', 'authenticated', 'settingsSurface', 'autoRechargeEnabled', 'captureSha256',
      'evidenceBundleSha256', 'evidenceBundle'])
      && value.schemaVersion === 1
      && value.kind === 'neryth-openai-billing-readback' && value.releaseSha === expectedSha
      && HEX64.test(value.requestNonce || '')
      && value.provider === 'openai' && value.accountScope === 'authenticated-owner-account'
      && value.authenticated === true && value.settingsSurface === 'billing-overview'
      && value.autoRechargeEnabled === false && HEX64.test(value.captureSha256 || ''),
    'OpenAI billing owner attestation is invalid');
  } else {
    invariant(exactKeys(value, ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'observedAt', 'targetDatabase',
      'backupKind', 'backupManifestSha256', 'manifestSignatureVerified',
      'databaseCiphertextSha256', 'databaseCiphertextVerified', 'uploadsCiphertextSha256',
      'uploadsCiphertextVerified', 'disposableDatabaseCreated', 'disposableDatabaseIdentitySha256',
      'sourceAdminDigest', 'restoredAdminDigest', 'disposableDatabaseDropped', 'restoreLogSha256',
      'evidenceBundleSha256', 'evidenceBundle'])
      && value.schemaVersion === 1
      && value.kind === 'neryth-owner-mac-backup-restore' && value.releaseSha === expectedSha
      && HEX64.test(value.requestNonce || '')
      && /^neryth_(?:cutover|reverse)_(?:rehearsal|final)$/.test(value.targetDatabase || '')
      && value.backupKind === 'runtime-acceptance' && HEX64.test(value.backupManifestSha256 || '')
      && value.manifestSignatureVerified === true && HEX64.test(value.databaseCiphertextSha256 || '')
      && value.databaseCiphertextVerified === true && HEX64.test(value.uploadsCiphertextSha256 || '')
      && value.uploadsCiphertextVerified === true && value.disposableDatabaseCreated === true
      && HEX64.test(value.disposableDatabaseIdentitySha256 || '') && HEX64.test(value.sourceAdminDigest || '')
      && value.restoredAdminDigest === value.sourceAdminDigest
      && value.disposableDatabaseDropped === true && HEX64.test(value.restoreLogSha256 || ''),
    'owner-Mac recovery attestation is invalid');
  }
  validateOwnerEvidenceBundle(value, kind);
  runtime.rejectSensitive(value);
  return value;
}

function ownerStagedPaths(stagingRoot) {
  return {
    billing: { receipt: path.join(stagingRoot, 'openai-billing-readback.json'),
      signature: path.join(stagingRoot, 'openai-billing-readback.json.sig') },
    recovery: { receipt: path.join(stagingRoot, 'owner-mac-backup-restore.json'),
      signature: path.join(stagingRoot, 'owner-mac-backup-restore.json.sig') },
  };
}

function preflightOwnerAttestations({ expectedSha, stagingRoot, layout = LAYOUT, authorities = AUTHORITIES,
  expectedUid = 0, nowMs = Date.now(), verifySignature = verifyAuthoritySignature,
  verifyCommissionSignature = verifyAuthoritySignature, verifyInstall = verifyInstallSignature }) {
  invariant(HEX40.test(expectedSha || '') && stagingRoot === layout.ownerStagingRoot,
    'owner attestation import identity is invalid');
  assertSafeDirectory(stagingRoot, expectedUid);
  const expectedNames = ['openai-billing-readback.json', 'openai-billing-readback.json.sig',
    'owner-mac-backup-restore.json', 'owner-mac-backup-restore.json.sig'];
  invariant(JSON.stringify(fs.readdirSync(stagingRoot).sort()) === JSON.stringify(expectedNames.sort()),
    'owner attestation staging inventory is not exact');
  verifyInstalledCommission({ expectedSha, layout, authorities, expectedUid,
    verifyCommissionSignature, verifyInstall });
  const staged = ownerStagedPaths(stagingRoot);
  const values = {};
  const artifacts = [];
  for (const kind of ['billing', 'recovery']) {
    const receiptBytes = readSecureFile(staged[kind].receipt, expectedUid);
    const signatureBytes = readSecureFile(staged[kind].signature, expectedUid, { maxBytes: 128 * 1024 });
    verifySignature({ bytes: receiptBytes, signaturePath: staged[kind].signature,
      trustRootPath: authorities[kind].trustRoot, authority: authorities[kind], expectedUid });
    values[kind] = validateOwnerReceipt(parseCanonical(receiptBytes, `${kind} owner attestation`),
      kind, expectedSha, nowMs);
    const destination = kind === 'billing' ? layout.billingReceipt : layout.recoveryReceipt;
    artifacts.push({ kind: `${kind}-receipt`, path: destination, bytes: receiptBytes, mode: 0o600 },
      { kind: `${kind}-signature`, path: `${destination}.sig`, bytes: signatureBytes, mode: 0o600 });
  }
  const commissionId = runtime.sha256(runtime.canonicalBytes({ schemaVersion: 1,
    kind: 'neryth-runtime-owner-attestation-import-plan', releaseSha: expectedSha,
    targetDatabase: values.recovery.targetDatabase,
    artifacts: artifacts.map((artifact) => ({ kind: artifact.kind, path: artifact.path,
      sha256: runtime.sha256(artifact.bytes), bytes: artifact.bytes.length, mode: artifact.mode })) }));
  return { expectedSha, sourceTree: OWNER_ATTESTATION_SOURCE, commissionId, artifacts,
    targetDatabase: values.recovery.targetDatabase };
}

function importOwnerAttestations({ expectedSha, stagingRoot, layout = LAYOUT, authorities = AUTHORITIES,
  expectedUid = 0, nowMs = Date.now(), verifySignature = verifyAuthoritySignature,
  verifyCommissionSignature = verifyAuthoritySignature, verifyInstall = verifyInstallSignature,
  checkpoint }) {
  const plan = preflightOwnerAttestations({ expectedSha, stagingRoot, layout, authorities,
    expectedUid, nowMs, verifySignature, verifyCommissionSignature, verifyInstall });
  ensurePrivateDirectory(layout.ownerJournalRoot, expectedUid);
  const journalDirectory = path.join(layout.ownerJournalRoot, plan.commissionId);
  ensurePrivateDirectory(journalDirectory, expectedUid);
  const results = [];
  for (const [index, artifact] of plan.artifacts.entries()) {
    assertSafeDirectory(path.dirname(artifact.path), expectedUid, false);
    results.push(applyArtifact({ plan, artifact, index, journalDirectory, expectedUid, checkpoint }));
  }
  const completePath = path.join(journalDirectory, '99-complete.json');
  const complete = { schemaVersion: 1, kind: 'neryth-runtime-owner-attestation-import-complete',
    commissionId: plan.commissionId, releaseSha: expectedSha, targetDatabase: plan.targetDatabase,
    artifactCount: plan.artifacts.length };
  const completeBytes = runtime.canonicalBytes(complete);
  finishInterruptedPublication(completePath, completeBytes, 0o600, expectedUid);
  if (fs.existsSync(completePath)) {
    invariant(JSON.stringify(parseCanonical(readSecureFile(completePath, expectedUid), 'owner import completion'))
      === JSON.stringify(complete), 'owner import completion drifted');
  } else writeExclusiveDurable(completePath, completeBytes, 0o600, expectedUid);
  return { status: 'PASS', commissionId: plan.commissionId, targetDatabase: plan.targetDatabase,
    recovered: results.includes('replayed') || results.includes('adopted'),
    artifactCount: plan.artifacts.length, journalDirectory };
}

function parseCli(argv) {
  const usage = 'Usage: commission-admin-runtime-authority.cjs (--preflight|--apply|--preflight-owner-attestations|--import-owner-attestations) --expected-sha <40-hex> --staging-root <fixed-root>';
  invariant(!argv.some((value) => /private.?key|secret|password/i.test(value)), `${usage}; private material is forbidden`);
  const modes = { '--preflight': 'preflight', '--apply': 'apply',
    '--preflight-owner-attestations': 'preflight-owner-attestations',
    '--import-owner-attestations': 'import-owner-attestations' };
  const mode = modes[argv[0]] || null;
  const expectedStaging = mode?.includes('owner-attestations') ? LAYOUT.ownerStagingRoot : LAYOUT.stagingRoot;
  invariant(mode && argv.length === 5 && argv[1] === '--expected-sha' && HEX40.test(argv[2] || '')
    && argv[3] === '--staging-root' && argv[4] === expectedStaging, usage);
  return { mode, expectedSha: argv[2], stagingRoot: argv[4] };
}

function assertInstalledCommissioner(expectedSha, layout = LAYOUT, expectedUid = 0,
  executablePath = __filename) {
  invariant(HEX40.test(expectedSha || '') && executablePath === layout.commissioner
    && process.getuid() === expectedUid,
  'commissioner must execute as the fixed root-owned installed authority');
  const installed = readSecureFile(layout.commissioner, expectedUid,
    { exactMode: 0o500, parentOwnerOnly: false });
  const source = readImmutableSource(path.join(layout.sourceRoot(expectedSha),
    'scripts/commission-admin-runtime-authority.cjs'), expectedUid);
  invariant(installed.equals(source), 'installed commissioner differs from the exact release source');
}

function main(argv = process.argv.slice(2)) {
  const parsed = parseCli(argv);
  assertInstalledCommissioner(parsed.expectedSha);
  const operation = parsed.mode === 'preflight' ? preflightCommission
    : parsed.mode === 'apply' ? commissionAuthority
      : parsed.mode === 'preflight-owner-attestations' ? preflightOwnerAttestations
        : importOwnerAttestations;
  const result = operation({ expectedSha: parsed.expectedSha, stagingRoot: parsed.stagingRoot });
  if (parsed.mode === 'preflight') process.stdout.write(result.authorityReceiptBytes);
  else process.stdout.write(`RUNTIME_AUTHORITY_COMMISSION status=${parsed.mode === 'preflight-owner-attestations' ? 'READY' : result.status} sha=${parsed.expectedSha}\n`);
}

if (require.main === module) {
  try { main(); } catch (error) {
    process.stderr.write(`ERROR: ${String(error.message).replace(/[\r\n]/g, ' ')}\n`);
    process.exitCode = 1;
  }
}

module.exports = { AUTHORITIES, LAYOUT, commissionAuthority, importOwnerAttestations,
  atomicMoveNoReplaceMechanism, atomicMovePathForPlatform, measureAtomicMoveAuthority,
  probeAtomicMoveDestinationInsertionRace, validateAtomicMoveAuthority,
  assertFrontendSampleProvenance, assertInstalledCommissioner, assertOriginAbsentRecoveryState,
  parseAllowedSigner, parseCli, parseFixtureComposeBindings,
  preflightCommission, preflightOwnerAttestations,
  publicationTempPath, repositoryBinding, validateCutoverConfig, validatePublicRecipient,
  validateSourceDatabaseBinding };
