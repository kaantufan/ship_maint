#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const RECEIPT_KIND = 'neryth-admin-control-plane-cutover-receipt';
const SIGNING_PRINCIPAL = 'neryth-admin-cutover-v1';
const SIGNING_NAMESPACE = 'neryth-admin-control-plane-cutover';
const TRUST_ROOT_PATH = '/etc/neryth/admin-control-plane.allowed_signers';
const CONFIG_PATH = '/etc/neryth/admin-control-plane-cutover.json';
const STATE_ROOT = '/var/lib/neryth/admin-control-plane-cutover';
const SIGNATURE_STAGING_ROOT = path.join(STATE_ROOT, 'signature-staging');
const PSQL_PATH = '/usr/bin/psql';
const GPG_PATH = '/usr/bin/gpg';
const DOCKER_PATH = '/usr/bin/docker';
const REDIS_CLI_PATH = '/usr/bin/redis-cli';
const RUNTIME_ACCEPTANCE_PATH = '/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json';
const RUNTIME_ACCEPTANCE_SIGNATURE_PATH = `${RUNTIME_ACCEPTANCE_PATH}.sig`;
const RUNTIME_TRUST_ROOT_PATH = '/etc/neryth/admin-runtime-acceptance.allowed_signers';
const RUNTIME_SIGNING_PRINCIPAL = 'neryth-admin-runtime-acceptance-v1';
const RUNTIME_SIGNING_NAMESPACE = 'neryth-admin-runtime-acceptance';
const RUNTIME_OBSERVER_PATH = '/usr/local/libexec/neryth-gate/neryth-admin-runtime-observer.cjs';
const RUNTIME_PRODUCER_PATH = '/usr/local/libexec/neryth-gate/produce-admin-control-plane-runtime-acceptance.cjs';
const RUNTIME_SAMPLER_PATH = '/usr/local/libexec/neryth-gate/sample-server-switch-candidate-resources.sh';
const RUNTIME_INSTALL_RECEIPT_PATH = '/var/lib/neryth/gate-install/runtime-acceptance-install.json';
const RUNTIME_INSTALL_SIGNATURE_PATH = `${RUNTIME_INSTALL_RECEIPT_PATH}.sig`;
const RUNTIME_INSTALL_TRUST_ROOT_PATH = '/etc/neryth/runtime-acceptance-install.allowed_signers';
const RUNTIME_INSTALL_SIGNING_PRINCIPAL = 'neryth-runtime-acceptance-installer-v1';
const RUNTIME_INSTALL_SIGNING_NAMESPACE = 'neryth-runtime-acceptance-install';
const RUNTIME_BILLING_RECEIPT_PATH = path.join(STATE_ROOT, 'openai-billing-readback.json');
const RUNTIME_BILLING_SIGNATURE_PATH = `${RUNTIME_BILLING_RECEIPT_PATH}.sig`;
const RUNTIME_BILLING_TRUST_ROOT_PATH = '/etc/neryth/openai-billing.allowed_signers';
const RUNTIME_BILLING_SIGNING_PRINCIPAL = 'neryth-openai-billing-readback-v1';
const RUNTIME_BILLING_SIGNING_NAMESPACE = 'neryth-openai-billing-readback';
const RUNTIME_BACKUP_RECEIPT_PATH = path.join(STATE_ROOT, 'owner-mac-backup-restore.json');
const RUNTIME_BACKUP_SIGNATURE_PATH = `${RUNTIME_BACKUP_RECEIPT_PATH}.sig`;
const RUNTIME_BACKUP_TRUST_ROOT_PATH = '/etc/neryth/owner-mac-recovery.allowed_signers';
const RUNTIME_BACKUP_SIGNING_PRINCIPAL = 'neryth-owner-mac-recovery-v1';
const RUNTIME_BACKUP_SIGNING_NAMESPACE = 'neryth-owner-mac-recovery';
const MAX_RECEIPT_BYTES = 1024 * 1024;
const MAX_ARTIFACT_BYTES = 512 * 1024 * 1024;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const HEX40 = /^[a-f0-9]{40}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const IMAGE_ID = /^sha256:[a-f0-9]{64}$/;
const IMAGE_DIGEST = /^[a-z0-9][a-z0-9._/-]{0,127}@sha256:[a-f0-9]{64}$/;
const SAFE_IDENTITY = /^[a-z0-9][a-z0-9._-]{2,127}$/;
const TARGET_DATABASES = Object.freeze([
  'neryth_cutover_rehearsal', 'neryth_cutover_final',
  'neryth_reverse_rehearsal', 'neryth_reverse_final',
]);
const MODES = Object.freeze([
  'capture-hostinger', 'capture-datahost', 'prepare-target',
  'assemble-target', 'verify-target', 'prepare-reverse-rollback',
]);
const REQUIRED_EXTENSIONS = Object.freeze(['btree_gist', 'pgcrypto', 'plpgsql', 'vector']);
const CAPTURE_COLUMNS = Object.freeze({
  admin_users: Object.freeze([
    'id', 'email', 'passwordHash', 'name', 'role', 'isActive', 'lastLoginAt',
    'securityVersion', 'passwordChangedAt', 'totpSecret', 'totpEnabled', 'createdAt', 'updatedAt',
  ]),
  admin_webauthn_credentials: Object.freeze([
    'id', 'adminUserId', 'credentialId', 'publicKey', 'counter', 'transports',
    'deviceType', 'backedUp', 'name', 'lastUsedAt', 'createdAt', 'updatedAt',
  ]),
  admin_recovery_codes: Object.freeze(['id', 'adminUserId', 'codeHash', 'usedAt', 'createdAt']),
  admin_audit_logs: Object.freeze([
    'id', 'action', 'targetCompanyId', 'targetUserId', 'description', 'metadata',
    'requestId', 'sessionId', 'userAgent', 'authLevel', 'result', 'beforeAfter',
    'ipAddress', 'createdAt', 'adminUserId',
  ]),
  god_audit_logs: Object.freeze([
    'id', 'action', 'adminUserId', 'targetCompanyId', 'targetUserId', 'description',
    'metadata', 'ipAddress', 'userAgent', 'sessionId', 'createdAt',
  ]),
});

const TOP_KEYS = Object.freeze([
  'schemaVersion', 'kind', 'releaseSha', 'mode', 'completedAt', 'source', 'target',
  'migration', 'database', 'schema', 'extensions', 'tables', 'auditAuthority',
  'orphans', 'roles', 'provider', 'zeros', 'queues', 'uploads', 'journal',
  'runtime', 'firstTargetWrite', 'artifacts', 'signing',
]);
const SOURCE_KEYS = Object.freeze(['hostinger', 'datahostParity']);
const HOSTINGER_KEYS = Object.freeze([
  'identity', 'clusterIdentityDigest', 'releaseSha', 'schemaDigest', 'freezeEvidenceDigest', 'adminUsers', 'webauthn',
  'recoveryCodes', 'adminAuditLogs', 'godAuditLogs',
]);
const DATAHOST_KEYS = Object.freeze(['identity', 'clusterIdentityDigest', 'releaseSha', 'schemaDigest', 'freezeEvidenceDigest', 'adminUsers', 'webauthn']);
const TARGET_KEYS = Object.freeze(['identity', 'clusterIdentityDigest', 'databaseName']);
const MIGRATION_KEYS = Object.freeze([
  'manifestDigest', 'ledgerDigest', 'rowCount', 'failedRows', 'rolledBackRows',
  'duplicateRows', 'extraRows', 'missingRows', 'secondDeploySchemaDigest',
  'secondDeployLedgerDigest', 'backendImageId', 'backendImageDigest', 'daemonDigest',
]);
const TABLE_KEYS = Object.freeze(['adminUsers', 'webauthn', 'recoveryCodes', 'adminAuditLogs', 'godAuditLogs']);
const EVIDENCE_KEYS = Object.freeze(['count', 'setDigest']);
const AUDIT_KEYS = Object.freeze(['source', 'adminAuditLogs', 'godAuditLogs', 'datahostRowsImported']);
const ORPHAN_KEYS = Object.freeze(['webauthn', 'recoveryCodes', 'adminAuditLogs', 'godAuditLogs']);
const ROLE_KEYS = Object.freeze([
  'applicationRole', 'ownerRole', 'leastPrivilege', 'publicSchemaRevoked',
  'connectRevoked', 'writersBlocked', 'recursiveMembershipSafe',
  'noUnexpectedOwnership', 'exactAclAllowlist', 'pgbossProvisioned', 'privilegeDigest',
]);
const ROLE_EVIDENCE_KEYS = Object.freeze(ROLE_KEYS.slice(2));
const PRE_MUTATION_ROLE_KEYS = Object.freeze([
  'exactMembership', 'safeAttributes', 'dangerousPredefinedRoles',
]);
const DANGEROUS_PREDEFINED_ROLES = Object.freeze([
  'pg_execute_server_program', 'pg_read_all_data', 'pg_read_all_settings',
  'pg_read_all_stats', 'pg_read_server_files', 'pg_signal_autovacuum_worker',
  'pg_signal_backend', 'pg_stat_scan_tables', 'pg_use_reserved_connections',
  'pg_write_all_data', 'pg_write_server_files',
]);
const REQUIRED_TENANT_ROLE = 'app_tenant_role';
const PROVIDER_KEYS = Object.freeze([
  'transferRows', 'stateRows', 'senderDisabled', 'monitorReady', 'activeIncidentRows',
  'incidentRows', 'signalRows',
]);
const ZERO_KEYS = Object.freeze([
  'adminSessionsTotal', 'adminSessionsActive', 'companies', 'users', 'facilities',
  'tenantRows', 'documents', 'embeddings', 'ragRows', 'mobileSequenceRows',
]);
const QUEUE_KEYS = Object.freeze(['bullRunnable', 'pgbossRunnable', 'redisEmpty']);
const UPLOAD_KEYS = Object.freeze(['empty', 'policyDigest']);
const RUNTIME_KEYS = Object.freeze(['provenance', 'ai', 'emailTransport', 'malware', 'monitor', 'backupRestore']);
const RUNTIME_ENVELOPE_KEYS = Object.freeze([
  'schemaVersion', 'kind', 'releaseSha', 'targetDatabase', 'targetContextSha256',
  'completedAt', 'observer', 'artifacts', 'runtime', 'signing',
]);
const RUNTIME_ARTIFACT_SPEC = Object.freeze([
  Object.freeze({ key: 'provenance', receiptKind: 'runtime-provenance', file: 'runtime-provenance.evidence.json',
    kind: 'neryth-admin-runtime-provenance-evidence' }),
  Object.freeze({ key: 'ai', receiptKind: 'runtime-ai', file: 'runtime-ai.evidence.json', kind: 'neryth-admin-runtime-ai-evidence' }),
  Object.freeze({ key: 'emailStorage', receiptKind: 'runtime-email-storage', file: 'runtime-email-storage.evidence.json',
    kind: 'neryth-admin-runtime-email-storage-evidence' }),
  Object.freeze({ key: 'malware', receiptKind: 'runtime-malware', file: 'runtime-malware.evidence.json',
    kind: 'neryth-admin-runtime-malware-evidence' }),
  Object.freeze({ key: 'monitor', receiptKind: 'runtime-monitor', file: 'runtime-monitor-zero-incidents.evidence.json',
    kind: 'neryth-admin-runtime-monitor-zero-incidents-evidence' }),
  Object.freeze({ key: 'backupRestore', receiptKind: 'runtime-backup-restore', file: 'runtime-backup-restore.evidence.json',
    kind: 'neryth-admin-runtime-backup-restore-evidence' }),
]);
const JOURNAL_KEYS = Object.freeze(['phase', 'cleanupStatus', 'pendingObjects', 'path', 'sha256', 'bytes']);
const FIRST_WRITE_KEYS = Object.freeze(['state', 'appConnect', 'activeWriterSessions', 'dnsOnlyRollbackAllowed', 'evidenceDigest']);
const ARTIFACT_KEYS = Object.freeze(['kind', 'path', 'sha256', 'bytes']);
const SIGNING_KEYS = Object.freeze(['principal', 'namespace', 'signaturePath']);

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function atomicMoveAuthorityForPlatform(platform = process.platform) {
  if (platform === 'linux') return Object.freeze({ platform, path: '/usr/bin/mv' });
  if (platform === 'darwin') return Object.freeze({ platform, path: '/bin/mv' });
  throw new Error(`unsupported atomic move platform: ${platform}`);
}

function commissionedAtomicMoveAuthority(platform = process.platform,
  receiptPath = '/var/lib/neryth/gate-install/runtime-authority-commission.json') {
  const expected = atomicMoveAuthorityForPlatform(platform);
  const receiptStat = fs.lstatSync(receiptPath);
  invariant(receiptStat.isFile() && !receiptStat.isSymbolicLink() && receiptStat.uid === 0
    && receiptStat.nlink === 1 && (receiptStat.mode & 0o777) === 0o600,
  'atomic move commission receipt is unsafe');
  const receipt = JSON.parse(fs.readFileSync(receiptPath)); const binding = receipt.moveAuthority;
  invariant(hasExactKeys(binding, ['platform', 'path', 'realPath', 'sha256', 'bytes', 'mode', 'uid',
    'gid', 'dev', 'ino', 'nlink', 'noReplaceMechanism', 'noReplaceProbe']) && binding.platform === platform
    && binding.path === expected.path && binding.realPath === expected.path
    && binding.noReplaceMechanism === (platform === 'linux'
      ? 'gnu-mv-n-renameat2-noreplace' : 'bsd-mv-n-exclusive-rename')
    && binding.noReplaceProbe === 'PASS_DESTINATION_INSERTION_RACE',
  'atomic move authority is not commission-bound');
  const bytes = fs.readFileSync(binding.path);
  const stat = fs.lstatSync(binding.path, { bigint: true });
  invariant(fs.realpathSync(binding.path) === binding.realPath && sha256(bytes) === binding.sha256
    && bytes.length === binding.bytes && Number(stat.mode & 0o777n) === binding.mode
    && Number(stat.uid) === binding.uid && Number(stat.gid) === binding.gid
    && stat.dev.toString() === binding.dev && stat.ino.toString() === binding.ino
    && Number(stat.nlink) === binding.nlink,
  'commissioned atomic move authority drifted');
  return Object.freeze({ platform, path: binding.path });
}

function atomicNoReplaceMove(sourcePath, destinationPath, binding, { expectedUid,
  spawnCommand = spawnSync, platform = process.platform, afterDestinationPrecheck = () => {} } = {}) {
  const authority = require.main === module
    ? commissionedAtomicMoveAuthority(platform) : atomicMoveAuthorityForPlatform(platform);
  const tool = fs.lstatSync(authority.path);
  invariant(tool.isFile() && !tool.isSymbolicLink() && fs.realpathSync(authority.path) === authority.path
    && tool.uid === 0 && tool.nlink === 1 && (tool.mode & 0o022) === 0 && (tool.mode & 0o111) !== 0,
  'fixed atomic move authority is unsafe');
  invariant(!fs.existsSync(destinationPath), 'atomic no-replace destination is occupied');
  afterDestinationPrecheck({ sourcePath, destinationPath });
  const result = spawnCommand(authority.path, ['-n', sourcePath, destinationPath], {
    shell: false, encoding: 'buffer', timeout: 10000, cwd: '/',
    env: { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' },
  });
  invariant(result && result.status === 0, 'atomic no-replace source preservation failed');
  invariant(!fs.existsSync(sourcePath) && fs.existsSync(destinationPath),
    'atomic no-replace move preserved an occupied destination');
  const moved = fs.lstatSync(destinationPath);
  invariant(moved.isFile() && !moved.isSymbolicLink() && moved.uid === expectedUid
    && moved.dev === binding.dev && moved.ino === binding.ino && moved.size === binding.bytes
    && (moved.mode & 0o777) === binding.mode,
  'foreign source entry was preserved instead of journal-owned inode');
  return moved;
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function compareUtf8Text(left, right) {
  return Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'));
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value, keys) {
  return isPlainObject(value) && Object.keys(value).join('\0') === keys.join('\0');
}

function canonicalBytes(value) {
  invariant(isPlainObject(value), 'canonical JSON root must be an object');
  return Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
}

function parseCanonicalJson(bytes, label = 'JSON', maxBytes = MAX_RECEIPT_BYTES) {
  invariant(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= maxBytes,
    `${label} is empty or exceeds its size bound`);
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); } catch { throw new Error(`${label} is not valid JSON`); }
  invariant(canonicalBytes(value).equals(bytes), `${label} is not canonical JSON with one trailing newline`);
  return value;
}

function assertSafeAncestors(file) {
  const absolute = path.resolve(file);
  invariant(absolute === file, 'external file path must be canonical and absolute');
  const parent = path.dirname(absolute);
  const parsed = path.parse(parent);
  let current = parsed.root;
  for (const component of parent.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    const stat = fs.lstatSync(current);
    invariant(stat.isDirectory() && !stat.isSymbolicLink(), 'external file ancestor is a symlink or not a directory');
  }
}

function readSecureFile(file, { expectedUid = 0, maxBytes = MAX_RECEIPT_BYTES, exactMode } = {}) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file, 'external file must use a canonical absolute path');
  assertSafeAncestors(file);
  const before = fs.lstatSync(file);
  invariant(before.isFile() && !before.isSymbolicLink(), 'external file must be a regular non-symlink file');
  invariant(before.nlink === 1, 'external file must be single-link');
  invariant(before.uid === expectedUid, 'external file owner is not trusted');
  invariant((before.mode & 0o077) === 0, 'external file must be owner-only');
  if (exactMode !== undefined) invariant((before.mode & 0o777) === exactMode, 'external file mode is not exact');
  invariant(before.size > 0 && before.size <= maxBytes, 'external file is empty or exceeds its size bound');
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let opened;
  let bytes;
  try {
    opened = fs.fstatSync(descriptor);
    invariant(opened.isFile() && opened.dev === before.dev && opened.ino === before.ino,
      'external file changed while opening');
    invariant(opened.nlink === 1 && opened.size === before.size, 'external file link or size changed while opening');
    bytes = fs.readFileSync(descriptor);
    invariant(bytes.length === opened.size, 'external file changed while reading');
  } finally { fs.closeSync(descriptor); }
  const after = fs.lstatSync(file);
  invariant(!after.isSymbolicLink() && after.dev === opened.dev && after.ino === opened.ino
    && after.size === opened.size && after.nlink === 1, 'external file changed after reading');
  return bytes;
}

function writeExclusiveDurable(file, bytes, { expectedUid = process.getuid?.() ?? 0 } = {}) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file, 'output path must be canonical and absolute');
  assertSafeAncestors(file);
  const parent = path.dirname(file);
  const beforeParent = fs.lstatSync(parent);
  invariant(beforeParent.isDirectory() && !beforeParent.isSymbolicLink()
    && beforeParent.uid === expectedUid && (beforeParent.mode & 0o077) === 0,
  'output parent must be owner-only and trusted');
  let descriptor;
  try {
    descriptor = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT
      | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  } catch (error) {
    if (error?.code === 'EEXIST') {
      throw new Error('output destination is occupied or already exists', { cause: error });
    }
    throw error;
  }
  let opened;
  try {
    opened = fs.fstatSync(descriptor);
    invariant(opened.isFile() && opened.nlink === 1 && (opened.mode & 0o777) === 0o600,
      'new output inode is unsafe');
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
  } finally { fs.closeSync(descriptor); }
  const after = fs.lstatSync(file);
  const afterParent = fs.lstatSync(parent);
  invariant(after.dev === opened.dev && after.ino === opened.ino && after.nlink === 1,
    'output inode changed during publication');
  invariant(afterParent.dev === beforeParent.dev && afterParent.ino === beforeParent.ino,
    'output parent changed during publication');
  const parentFd = fs.openSync(parent, fs.constants.O_RDONLY);
  try { fs.fsyncSync(parentFd); } finally { fs.closeSync(parentFd); }
  return Object.freeze({ path: file, sha256: sha256(bytes), bytes: bytes.length });
}

const OFFHOST_REQUEST_KEYS = Object.freeze([
  'schemaVersion', 'kind', 'releaseSha', 'mode', 'purpose', 'namespace', 'principal',
  'createdAt', 'expiresAt', 'authorityDigest', 'journalPath', 'payloads', 'requestId',
]);
const OFFHOST_PAYLOAD_KEYS = Object.freeze(['kind', 'path', 'sha256', 'bytes', 'signaturePath']);
const OFFHOST_JOURNAL_KEYS = Object.freeze([
  'schemaVersion', 'kind', 'requestId', 'releaseSha', 'mode', 'purpose', 'requestPath',
  'requestSha256', 'payloadSetDigest', 'phase',
]);
const OFFHOST_ABANDON_KEYS = Object.freeze([
  'schemaVersion', 'kind', 'requestId', 'releaseSha', 'mode', 'purpose',
  'actionApprovalTokenHash', 'requestPath', 'requestSha256', 'signingJournalPath',
  'signingJournalSha256', 'stagingPath', 'request', 'phase',
]);

function signingRequestId(body) {
  invariant(isPlainObject(body) && !Object.hasOwn(body, 'requestId'), 'sign request body is invalid');
  return sha256(Buffer.concat([Buffer.from('neryth-admin-off-host-signing-v1\0'), canonicalBytes(body)]));
}

function validateOffHostSigningRequest(value, { expectedRequestId = null, nowMs = Date.now(), allowExpired = false } = {}) {
  invariant(hasExactKeys(value, OFFHOST_REQUEST_KEYS), 'off-host sign request has extra, missing or reordered keys');
  const body = Object.fromEntries(OFFHOST_REQUEST_KEYS.slice(0, -1).map((key) => [key, value[key]]));
  invariant(value.schemaVersion === 1 && value.kind === 'neryth-admin-control-plane-sign-request'
    && HEX40.test(value.releaseSha || '') && MODES.includes(value.mode)
    && ['plan', 'receipt'].includes(value.purpose)
    && value.namespace === SIGNING_NAMESPACE && value.principal === SIGNING_PRINCIPAL
    && HEX64.test(value.authorityDigest || '') && path.isAbsolute(value.journalPath)
    && path.normalize(value.journalPath) === value.journalPath
    && Array.isArray(value.payloads) && value.payloads.length >= 1 && value.payloads.length <= 16,
  'off-host sign request identity or binding is invalid');
  const createdAt = Date.parse(value.createdAt); const expiresAt = Date.parse(value.expiresAt);
  invariant(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value.createdAt || '')
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value.expiresAt || '')
    && Number.isFinite(createdAt) && Number.isFinite(expiresAt) && expiresAt > createdAt
    && expiresAt - createdAt <= MAX_AGE_MS && nowMs >= createdAt - CLOCK_SKEW_MS
    && (allowExpired || nowMs <= expiresAt + CLOCK_SKEW_MS),
  'off-host sign request is stale, expired or from the future');
  const paths = new Set();
  const requestRoot = path.dirname(value.journalPath);
  for (const payload of value.payloads) {
    const relative = path.relative(requestRoot, payload.path);
    invariant(hasExactKeys(payload, OFFHOST_PAYLOAD_KEYS)
      && /^[a-z][a-z0-9-]{2,63}$/.test(payload.kind || '')
      && path.isAbsolute(payload.path) && path.normalize(payload.path) === payload.path
      && HEX64.test(payload.sha256 || '') && Number.isSafeInteger(payload.bytes)
      && payload.bytes > 0 && payload.bytes <= MAX_ARTIFACT_BYTES
      && payload.signaturePath === `${payload.path}.sig` && !paths.has(payload.path)
      && relative !== '' && !relative.startsWith(`..${path.sep}`) && relative !== '..'
      && !path.isAbsolute(relative),
    'off-host sign request payload binding is invalid');
    paths.add(payload.path);
  }
  invariant(HEX64.test(value.requestId || '') && value.requestId === signingRequestId(body)
    && (expectedRequestId === null || value.requestId === expectedRequestId),
  'off-host sign request id binding is invalid');
  rejectSensitiveContent(value);
  return value;
}

function makeOffHostSigningRequest({ releaseSha, mode, purpose, authorityDigest, createdAt = utcNow(),
  expiresAt = new Date(Date.parse(createdAt) + MAX_AGE_MS).toISOString().replace(/\.\d{3}Z$/, 'Z'),
  journalPath, payloads }) {
  invariant(Array.isArray(payloads), 'off-host sign request payloads are invalid');
  const bindings = payloads.map(({ kind, path: payloadPath, bytes }) => {
    invariant(Buffer.isBuffer(bytes), 'off-host sign request payload bytes are invalid');
    return { kind, path: payloadPath, sha256: sha256(bytes), bytes: bytes.length,
      signaturePath: `${payloadPath}.sig` };
  });
  const body = {
    schemaVersion: 1, kind: 'neryth-admin-control-plane-sign-request', releaseSha, mode, purpose,
    namespace: SIGNING_NAMESPACE, principal: SIGNING_PRINCIPAL, createdAt, expiresAt,
    authorityDigest, journalPath, payloads: bindings,
  };
  const request = { ...body, requestId: signingRequestId(body) };
  return validateOffHostSigningRequest(request, { nowMs: Date.parse(createdAt) });
}

function readOffHostSigningRequest(requestPath, { expectedUid = 0, nowMs = Date.now(), allowExpired = false } = {}) {
  const bytes = readSecureFile(requestPath, { expectedUid, maxBytes: 256 * 1024, exactMode: 0o600 });
  return { bytes, value: validateOffHostSigningRequest(parseCanonicalJson(bytes, 'off-host sign request', 256 * 1024),
    { nowMs, allowExpired }) };
}

function publishSameOrExclusive(file, bytes, { expectedUid = 0 } = {}) {
  if (!fs.existsSync(file)) return writeExclusiveDurable(file, bytes, { expectedUid });
  const existing = readSecureFile(file, { expectedUid, maxBytes: Math.max(bytes.length, 128 * 1024), exactMode: 0o600 });
  invariant(existing.equals(bytes), 'durable publication collision does not match the exact pending action');
  return Object.freeze({ path: file, sha256: sha256(existing), bytes: existing.length });
}

function signingPayloadSetDigest(payloads) {
  return sha256(canonicalBytes({ schemaVersion: 1, payloads }));
}

function publishOffHostSigningRequest({ request, requestPath, expectedUid = 0 }) {
  validateOffHostSigningRequest(request, { nowMs: Date.parse(request.createdAt) });
  invariant(path.isAbsolute(requestPath) && path.normalize(requestPath) === requestPath,
    'off-host sign request path is invalid');
  for (const payload of request.payloads) {
    const bytes = readSecureFile(payload.path, { expectedUid, maxBytes: MAX_ARTIFACT_BYTES, exactMode: 0o600 });
    invariant(bytes.length === payload.bytes && sha256(bytes) === payload.sha256,
      'pending off-host signing payload changed before request publication');
  }
  const requestBytes = canonicalBytes(request);
  publishSameOrExclusive(requestPath, requestBytes, { expectedUid });
  const journal = {
    schemaVersion: 1, kind: 'neryth-admin-control-plane-signing-journal', requestId: request.requestId,
    releaseSha: request.releaseSha, mode: request.mode, purpose: request.purpose, requestPath,
    requestSha256: sha256(requestBytes), payloadSetDigest: signingPayloadSetDigest(request.payloads),
    phase: 'awaiting-signatures',
  };
  publishSameOrExclusive(request.journalPath, canonicalBytes(journal), { expectedUid });
  return journal;
}

function readSigningJournal(file, { expectedUid = 0 } = {}) {
  const value = parseCanonicalJson(readSecureFile(file,
    { expectedUid, maxBytes: 128 * 1024, exactMode: 0o600 }), 'off-host signing journal', 128 * 1024);
  invariant(hasExactKeys(value, OFFHOST_JOURNAL_KEYS)
    && value.schemaVersion === 1 && value.kind === 'neryth-admin-control-plane-signing-journal'
    && HEX64.test(value.requestId || '') && HEX40.test(value.releaseSha || '')
    && MODES.includes(value.mode) && ['plan', 'receipt'].includes(value.purpose)
    && path.isAbsolute(value.requestPath) && HEX64.test(value.requestSha256 || '')
    && HEX64.test(value.payloadSetDigest || '')
    && ['awaiting-signatures', 'verified', 'published'].includes(value.phase),
  'off-host signing journal is invalid');
  return value;
}

function assertPrivateDirectory(directory, expectedUid) {
  assertSafeAncestors(directory);
  const stat = fs.lstatSync(directory);
  invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === expectedUid
    && stat.nlink >= 1 && (stat.mode & 0o777) === 0o700,
  'signature staging directory must be trusted mode 0700');
  return stat;
}

function verifyPublishedOffHostSignatures(request, { expectedUid = 0,
  verifySignature = verifyDetachedSignature } = {}) {
  for (const payload of request.payloads) {
    const payloadBytes = readSecureFile(payload.path,
      { expectedUid, maxBytes: MAX_ARTIFACT_BYTES, exactMode: 0o600 });
    invariant(payloadBytes.length === payload.bytes && sha256(payloadBytes) === payload.sha256,
      'published off-host signing payload changed');
    readSecureFile(payload.signaturePath, { expectedUid, maxBytes: 128 * 1024, exactMode: 0o600 });
    invariant(verifySignature({ receiptPath: payload.path, signaturePath: payload.signaturePath,
      input: payloadBytes, trustRootPath: TRUST_ROOT_PATH, principal: request.principal,
      namespace: request.namespace }) === true,
    'published detached off-host signature verification failed');
  }
}

function cleanupOffHostSignatureStaging(request, { stagingRoot = SIGNATURE_STAGING_ROOT,
  expectedUid = 0 } = {}) {
  assertPrivateDirectory(stagingRoot, expectedUid);
  const requestStaging = path.join(stagingRoot, request.requestId);
  if (!fs.existsSync(requestStaging)) return false;
  assertPrivateDirectory(requestStaging, expectedUid);
  const expectedNames = request.payloads.map((_, index) => `${String(index).padStart(3, '0')}.sig`);
  const actualNames = fs.readdirSync(requestStaging).sort();
  invariant(JSON.stringify(actualNames) === JSON.stringify(expectedNames),
    'published signature staging contains a foreign, missing or extra object');
  request.payloads.forEach((payload, index) => {
    const stagedPath = path.join(requestStaging, expectedNames[index]);
    const staged = readSecureFile(stagedPath, { expectedUid, maxBytes: 128 * 1024, exactMode: 0o600 });
    const published = readSecureFile(payload.signaturePath,
      { expectedUid, maxBytes: 128 * 1024, exactMode: 0o600 });
    invariant(staged.equals(published), 'staged signature differs from its durable published signature');
    removeExactOwnedFile(stagedPath, { expectedUid,
      quarantineRoot: path.join(path.dirname(stagingRoot), '.owned-file-quarantine') });
  });
  fs.rmdirSync(requestStaging);
  const stagingFd = fs.openSync(stagingRoot, fs.constants.O_RDONLY);
  try { fs.fsyncSync(stagingFd); } finally { fs.closeSync(stagingFd); }
  return true;
}

function finalizeOffHostSigningRequest({ requestPath, stagingRoot = SIGNATURE_STAGING_ROOT,
  expectedUid = 0, nowMs = Date.now(), verifySignature = verifyDetachedSignature }) {
  const requestRead = readOffHostSigningRequest(requestPath, { expectedUid, nowMs, allowExpired: true });
  const request = requestRead.value;
  const journal = readSigningJournal(request.journalPath, { expectedUid });
  invariant(journal.requestId === request.requestId && journal.releaseSha === request.releaseSha
    && journal.mode === request.mode && journal.purpose === request.purpose
    && journal.requestPath === requestPath && journal.requestSha256 === sha256(requestRead.bytes)
    && journal.payloadSetDigest === signingPayloadSetDigest(request.payloads),
  'off-host signing journal no longer matches its request');
  if (journal.phase === 'published') {
    verifyPublishedOffHostSignatures(request, { expectedUid, verifySignature });
    cleanupOffHostSignatureStaging(request, { stagingRoot, expectedUid });
    return journal;
  }
  const expired = nowMs > Date.parse(request.expiresAt) + CLOCK_SKEW_MS;
  invariant(!expired || request.payloads.some((payload) => fs.existsSync(payload.signaturePath)),
    'off-host sign request is stale or expired before signature publication began');
  assertPrivateDirectory(stagingRoot, expectedUid);
  const requestStaging = path.join(stagingRoot, request.requestId);
  assertPrivateDirectory(requestStaging, expectedUid);
  const expectedNames = request.payloads.map((_, index) => `${String(index).padStart(3, '0')}.sig`);
  const actualNames = fs.readdirSync(requestStaging).sort();
  invariant(JSON.stringify(actualNames) === JSON.stringify(expectedNames),
    'signature staging must contain the exact signature set with no missing or extra files');
  request.payloads.forEach((payload, index) => {
    const payloadBytes = readSecureFile(payload.path,
      { expectedUid, maxBytes: MAX_ARTIFACT_BYTES, exactMode: 0o600 });
    invariant(payloadBytes.length === payload.bytes && sha256(payloadBytes) === payload.sha256,
      'pending signed payload changed before finalization');
    const stagedPath = path.join(requestStaging, expectedNames[index]);
    const stagedBytes = readSecureFile(stagedPath, { expectedUid, maxBytes: 128 * 1024, exactMode: 0o600 });
    const verification = verifySignature({ receiptPath: payload.path, signaturePath: stagedPath,
      input: payloadBytes, trustRootPath: TRUST_ROOT_PATH, principal: request.principal,
      namespace: request.namespace });
    invariant(verification === true, 'detached off-host signature verification failed');
    if (fs.existsSync(payload.signaturePath)) {
      const existing = readSecureFile(payload.signaturePath,
        { expectedUid, maxBytes: 128 * 1024, exactMode: 0o600 });
      invariant(existing.equals(stagedBytes), 'published signature replay or overwrite is forbidden');
    } else {
      writeExclusiveDurable(payload.signaturePath, stagedBytes, { expectedUid });
    }
    invariant(verifySignature({ receiptPath: payload.path, signaturePath: payload.signaturePath,
      input: payloadBytes, trustRootPath: TRUST_ROOT_PATH, principal: request.principal,
      namespace: request.namespace }) === true,
    'published detached off-host signature verification failed');
  });
  if (journal.phase === 'awaiting-signatures') {
    const verified = { ...journal, phase: 'verified' };
    replaceDurable(request.journalPath, canonicalBytes(verified), { expectedUid });
    return verified;
  }
  return journal;
}

function markOffHostSigningPublished(requestPath, { expectedUid = 0,
  stagingRoot = SIGNATURE_STAGING_ROOT, verifySignature = verifyDetachedSignature } = {}) {
  const request = readOffHostSigningRequest(requestPath, { expectedUid, allowExpired: true }).value;
  const journal = readSigningJournal(request.journalPath, { expectedUid });
  let published = journal;
  if (journal.phase !== 'published') {
    invariant(journal.phase === 'verified', 'off-host signing journal cannot advance before verification');
    published = { ...journal, phase: 'published' };
    replaceDurable(request.journalPath, canonicalBytes(published), { expectedUid });
  }
  verifyPublishedOffHostSignatures(request, { expectedUid, verifySignature });
  cleanupOffHostSignatureStaging(request, { stagingRoot, expectedUid });
  return published;
}

function readOffHostAbandonTombstone(file, { expectedUid = 0 } = {}) {
  const value = parseCanonicalJson(readSecureFile(file,
    { expectedUid, maxBytes: 512 * 1024, exactMode: 0o600 }), 'off-host signing abandon tombstone', 512 * 1024);
  invariant(hasExactKeys(value, OFFHOST_ABANDON_KEYS) && value.schemaVersion === 1
    && value.kind === 'neryth-admin-control-plane-signing-abandon'
    && HEX64.test(value.requestId || '') && HEX40.test(value.releaseSha || '')
    && MODES.includes(value.mode) && ['plan', 'receipt'].includes(value.purpose)
    && HEX64.test(value.actionApprovalTokenHash || '')
    && path.isAbsolute(value.requestPath) && HEX64.test(value.requestSha256 || '')
    && path.isAbsolute(value.signingJournalPath) && HEX64.test(value.signingJournalSha256 || '')
    && path.isAbsolute(value.stagingPath) && ['abandoning', 'abandoned'].includes(value.phase),
  'off-host signing abandon tombstone is invalid');
  validateOffHostSigningRequest(value.request, { expectedRequestId: value.requestId, allowExpired: true });
  invariant(value.request.releaseSha === value.releaseSha && value.request.mode === value.mode
    && value.request.purpose === value.purpose && value.request.journalPath === value.signingJournalPath,
  'off-host signing abandon request binding is invalid');
  return value;
}

function abandonTombstonePath(request) {
  return path.join(path.dirname(request.journalPath),
    `${String(MODES.indexOf(request.mode) + 1).padStart(2, '0')}-${request.mode}.${request.purpose}.${request.requestId}.abandon.json`);
}

function findAbandonTombstone({ requestPath, actionJournal, expectedUid }) {
  const directory = path.dirname(requestPath);
  assertPrivateDirectory(directory, expectedUid);
  const candidates = fs.readdirSync(directory)
    .filter((name) => /^[0-9]{2}-[a-z-]+\.(?:plan|receipt)\.[a-f0-9]{64}\.abandon\.json$/.test(name));
  const matches = [];
  for (const name of candidates) {
    const file = path.join(directory, name);
    const value = readOffHostAbandonTombstone(file, { expectedUid });
    if (value.requestPath === requestPath && value.releaseSha === actionJournal.releaseSha
      && value.mode === actionJournal.mode
      && value.actionApprovalTokenHash === actionJournal.approvalTokenHash) matches.push({ file, value });
  }
  invariant(matches.length <= 1, 'multiple abandon tombstones match one interrupted action');
  return matches[0] || null;
}

function abandonOffHostSigningRequest({ requestPath, actionJournal,
  stagingRoot = SIGNATURE_STAGING_ROOT, expectedUid = 0,
  verifySignature = verifyDetachedSignature, onBoundary = () => {} }) {
  invariant(isPlainObject(actionJournal) && MODES.includes(actionJournal.mode)
    && HEX40.test(actionJournal.releaseSha || '') && HEX64.test(actionJournal.approvalTokenHash || ''),
  'interrupted action journal cannot authorize signing abandonment');
  let requestRead = null;
  let tombstoneRecord = null;
  if (fs.existsSync(requestPath)) {
    requestRead = readOffHostSigningRequest(requestPath, { expectedUid, allowExpired: true });
    const existingTombstonePath = abandonTombstonePath(requestRead.value);
    if (fs.existsSync(existingTombstonePath)) {
      tombstoneRecord = { file: existingTombstonePath,
        value: readOffHostAbandonTombstone(existingTombstonePath, { expectedUid }) };
      invariant(tombstoneRecord.value.requestPath === requestPath
        && tombstoneRecord.value.actionApprovalTokenHash === actionJournal.approvalTokenHash,
      'existing abandon tombstone belongs to another interrupted action');
    }
  } else {
    tombstoneRecord = findAbandonTombstone({ requestPath, actionJournal, expectedUid });
    if (!tombstoneRecord) return null;
  }
  const request = requestRead?.value || tombstoneRecord.value.request;
  invariant(request.releaseSha === actionJournal.releaseSha && request.mode === actionJournal.mode,
    'interrupted signing request does not match its action journal');
  const embeddedRequestBytes = canonicalBytes(request);
  if (path.dirname(requestPath) === STATE_ROOT) {
    invariant(requestPath === modeSigningRequestPath(request.mode, request.purpose)
      && request.journalPath === modeSigningJournalPath(request.mode, request.purpose)
      && stagingRoot === SIGNATURE_STAGING_ROOT,
    'interrupted signing request escaped its fixed production authority');
  }
  if (request.purpose === 'plan') {
    const planPayload = request.payloads[0];
    invariant(request.payloads.length === 1 && planPayload.kind === 'action-plan',
      'interrupted plan signing request payload set is invalid');
    const planBytes = readSecureFile(planPayload.path,
      { expectedUid, maxBytes: 128 * 1024, exactMode: 0o600 });
    const plan = parseCanonicalJson(planBytes, 'interrupted action plan', 128 * 1024);
    invariant(sha256(Buffer.from(approvalToken(plan))) === actionJournal.approvalTokenHash,
      'interrupted plan signing request approval binding changed');
  }
  let signingJournalBytes;
  if (fs.existsSync(request.journalPath)) {
    const signingJournal = readSigningJournal(request.journalPath, { expectedUid });
    invariant(signingJournal.requestId === request.requestId
      && signingJournal.releaseSha === request.releaseSha && signingJournal.mode === request.mode
      && signingJournal.purpose === request.purpose && signingJournal.requestPath === requestPath
      && signingJournal.requestSha256 === sha256(embeddedRequestBytes)
      && signingJournal.payloadSetDigest === signingPayloadSetDigest(request.payloads),
    'interrupted signing journal request binding changed');
    signingJournalBytes = canonicalBytes(signingJournal);
  } else {
    invariant(tombstoneRecord, 'interrupted signing journal disappeared before abandonment');
    signingJournalBytes = Buffer.alloc(0);
  }
  const tombstonePath = tombstoneRecord?.file || abandonTombstonePath(request);
  let tombstone = tombstoneRecord?.value || {
    schemaVersion: 1, kind: 'neryth-admin-control-plane-signing-abandon',
    requestId: request.requestId, releaseSha: request.releaseSha, mode: request.mode,
    purpose: request.purpose, actionApprovalTokenHash: actionJournal.approvalTokenHash,
    requestPath, requestSha256: sha256(requestRead.bytes), signingJournalPath: request.journalPath,
    signingJournalSha256: sha256(signingJournalBytes),
    stagingPath: path.join(stagingRoot, request.requestId), request, phase: 'abandoning',
  };
  if (!tombstoneRecord) writeExclusiveDurable(tombstonePath, canonicalBytes(tombstone), { expectedUid });
  invariant(tombstonePath === abandonTombstonePath(request)
    && tombstone.requestPath === requestPath
    && tombstone.requestSha256 === sha256(embeddedRequestBytes)
    && tombstone.signingJournalPath === request.journalPath
    && tombstone.stagingPath === path.join(stagingRoot, request.requestId)
    && JSON.stringify(tombstone.request) === JSON.stringify(request),
  'interrupted signing abandon root, path or request binding changed');
  if (requestRead) invariant(requestRead.bytes.equals(embeddedRequestBytes),
    'interrupted signing request bytes changed from the abandon authority');
  if (fs.existsSync(request.journalPath)) invariant(tombstone.signingJournalSha256 === sha256(signingJournalBytes),
    'interrupted signing journal digest changed from the abandon authority');
  if (tombstone.phase === 'abandoned') return tombstone;
  onBoundary('after-tombstone-durable');
  assertPrivateDirectory(stagingRoot, expectedUid);
  if (fs.existsSync(tombstone.stagingPath)) {
    assertPrivateDirectory(tombstone.stagingPath, expectedUid);
    const expectedNames = new Set(request.payloads.map((_, index) => `${String(index).padStart(3, '0')}.sig`));
    const names = fs.readdirSync(tombstone.stagingPath).sort();
    invariant(names.every((name) => expectedNames.has(name)),
      'interrupted signature staging contains a foreign or extra object');
    for (const name of names) removeExactOwnedFile(path.join(tombstone.stagingPath, name), {
      expectedUid, quarantineRoot: path.join(path.dirname(stagingRoot), '.owned-file-quarantine'),
    });
    fs.rmdirSync(tombstone.stagingPath);
    const stagingFd = fs.openSync(stagingRoot, fs.constants.O_RDONLY);
    try { fs.fsyncSync(stagingFd); } finally { fs.closeSync(stagingFd); }
  }
  onBoundary('after-staging-cleanup');
  for (const payload of request.payloads) {
    if (!fs.existsSync(payload.signaturePath)) continue;
    const payloadBytes = readSecureFile(payload.path,
      { expectedUid, maxBytes: MAX_ARTIFACT_BYTES, exactMode: 0o600 });
    invariant(payloadBytes.length === payload.bytes && sha256(payloadBytes) === payload.sha256
      && verifySignature({ receiptPath: payload.path, signaturePath: payload.signaturePath,
        input: payloadBytes, trustRootPath: TRUST_ROOT_PATH, principal: request.principal,
        namespace: request.namespace }) === true,
    'interrupted published signature is not request-bound');
    removeExactOwnedFile(payload.signaturePath, { expectedUid });
  }
  onBoundary('after-signature-cleanup');
  if (fs.existsSync(request.journalPath)) removeExactOwnedFile(request.journalPath, { expectedUid });
  if (fs.existsSync(requestPath)) removeExactOwnedFile(requestPath, { expectedUid });
  onBoundary('after-request-cleanup');
  tombstone = { ...tombstone, phase: 'abandoned' };
  replaceDurable(tombstonePath, canonicalBytes(tombstone), { expectedUid });
  onBoundary('after-abandoned-durable');
  return tombstone;
}

function assertOffHostSigningPublished({ mode, purpose, expectedPayloadPath,
  expectedPayloadSha256, expectedUid = 0 }) {
  const requestPath = modeSigningRequestPath(mode, purpose);
  const request = readOffHostSigningRequest(requestPath, { expectedUid, allowExpired: true }).value;
  const journal = readSigningJournal(request.journalPath, { expectedUid });
  invariant(request.mode === mode && request.purpose === purpose && journal.phase === 'published'
    && journal.requestId === request.requestId && journal.requestPath === requestPath,
  'off-host signing finalizer journal is not published');
  const payload = request.payloads.find((entry) => entry.path === expectedPayloadPath);
  invariant(payload && payload.sha256 === expectedPayloadSha256,
    'published off-host signing request does not bind the expected payload');
  return { request, journal };
}

function replaceDurable(file, bytes, { expectedUid = process.getuid?.() ?? 0 } = {}) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file, 'replacement path must be canonical and absolute');
  assertSafeAncestors(file);
  const current = fs.lstatSync(file);
  invariant(current.isFile() && !current.isSymbolicLink() && current.nlink === 1
    && current.uid === expectedUid && (current.mode & 0o777) === 0o600,
  'replacement target is not a trusted owner-only file');
  const parent = path.dirname(file);
  const temporary = path.join(parent, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(12).toString('hex')}.tmp`);
  writeExclusiveDurable(temporary, bytes, { expectedUid });
  const beforeParent = fs.lstatSync(parent);
  fs.renameSync(temporary, file);
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
  const parentDescriptor = fs.openSync(parent, fs.constants.O_RDONLY);
  try { fs.fsyncSync(parentDescriptor); } finally { fs.closeSync(parentDescriptor); }
  const afterParent = fs.lstatSync(parent);
  invariant(afterParent.dev === beforeParent.dev && afterParent.ino === beforeParent.ino,
    'replacement parent changed during publication');
}

function assertSafeAmbientEnvironment(environment = process.env) {
  const forbidden = new Set([
    'NODE_OPTIONS', 'NODE_PATH', 'BASH_ENV', 'ENV', 'CDPATH', 'GLOBIGNORE',
    'LD_PRELOAD', 'LD_LIBRARY_PATH', 'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH',
    'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG',
  ]);
  for (const [key, value] of Object.entries(environment)) {
    if (value && (forbidden.has(key) || key.startsWith('BASH_FUNC_'))) {
      throw new Error(`unsafe ambient environment variable is forbidden: ${key}`);
    }
  }
}

function minimalEnvironment(extra = {}) {
  return { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', TZ: 'UTC', ...extra };
}

function assertCleanRepositoryEvidence(evidence, expectedSha) {
  invariant(HEX40.test(expectedSha || ''), 'expected SHA must be lowercase 40-hex');
  invariant(evidence?.head === expectedSha, 'repository HEAD does not match expected SHA');
  invariant(evidence.status === '', 'repository is dirty');
  return true;
}

function repositoryEvidence(root = ROOT, dependencies = {}) {
  const exec = dependencies.execFileSync || execFileSync;
  const options = { cwd: root, encoding: 'utf8', env: minimalEnvironment(), stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000 };
  return {
    head: exec('/usr/bin/git', ['rev-parse', 'HEAD'], options).trim(),
    status: exec('/usr/bin/git', ['status', '--porcelain=v1', '--untracked-files=all'], options).trim(),
  };
}

function verifyRepositoryBinding({ root = ROOT, expectedSha, expectedManifestDigest, dependencies = {} }) {
  assertCleanRepositoryEvidence(repositoryEvidence(root, dependencies), expectedSha);
  invariant(buildMigrationManifest(root, expectedSha).digest === expectedManifestDigest,
    'repository migration manifest changed');
  return true;
}

function buildMigrationManifest(root, releaseSha) {
  invariant(HEX40.test(releaseSha || ''), 'release SHA must be lowercase 40-hex');
  const migrationRoot = path.join(root, 'backend/prisma/migrations');
  const entries = fs.readdirSync(migrationRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
    .map((entry) => entry.name).sort()
    .map((migrationName) => {
      invariant(/^[0-9]{14}_[a-z0-9_]+$/.test(migrationName), 'migration directory name is unsafe');
      const file = path.join(migrationRoot, migrationName, 'migration.sql');
      const stat = fs.lstatSync(file);
      invariant(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, 'migration SQL must be a single-link regular file');
      return { migrationName, sha256: sha256(fs.readFileSync(file)) };
    });
  invariant(entries.length > 0, 'migration manifest is empty');
  const body = { schemaVersion: 1, releaseSha, entries };
  return Object.freeze({ ...body, digest: sha256(canonicalBytes(body)) });
}

function assertTargetDatabase(databaseName, sourceNames = []) {
  invariant(TARGET_DATABASES.includes(databaseName), 'target database is outside the fixed allowlist');
  invariant(!sourceNames.includes(databaseName), 'target database must not equal a source database');
  return databaseName;
}

function makePlan({ mode, releaseSha, migrationManifestDigest, targetDatabase = null, inputDigest,
  configDigest, recipientFingerprint, recipientDigest, clusterIdentities, nonce }) {
  invariant(MODES.includes(mode), 'plan mode is invalid');
  invariant(HEX40.test(releaseSha || '') && HEX64.test(migrationManifestDigest || '')
    && HEX64.test(inputDigest || '') && HEX64.test(configDigest || '')
    && /^[a-f0-9]{40,64}$/.test(recipientFingerprint || '') && HEX64.test(recipientDigest || '')
    && hasExactKeys(clusterIdentities, ['hostinger', 'datahost', 'target'])
    && Object.values(clusterIdentities).every((value) => HEX64.test(value))
    && HEX64.test(nonce || ''), 'plan binding is invalid');
  validateMeasuredClusterIdentities(clusterIdentities);
  if (targetDatabase !== null) assertTargetDatabase(targetDatabase);
  return {
    schemaVersion: 1, kind: 'neryth-admin-control-plane-cutover-plan', mode,
    releaseSha, migrationManifestDigest, targetDatabase, inputDigest, configDigest,
    recipientFingerprint, recipientDigest, clusterIdentities: { ...clusterIdentities }, nonce,
  };
}

function approvalToken(plan) {
  return sha256(Buffer.concat([Buffer.from('neryth-admin-cutover-approval-v1\0'), canonicalBytes(plan)]));
}

const OWNED_OBJECT_KEYS = Object.freeze([
  'type', 'path', 'sha256', 'bytes', 'mode', 'dev', 'ino', 'nlink', 'state',
]);

function validateOwnedObject(value) {
  invariant(hasExactKeys(value, OWNED_OBJECT_KEYS)
    && ['file', 'database', 'schema', 'admintarget', 'role'].includes(value.type)
    && typeof value.path === 'string' && value.path.length > 0
    && ['intended', 'published'].includes(value.state),
  'journal owned object record is invalid');
  if (value.type === 'file') {
    invariant(path.isAbsolute(value.path) && path.normalize(value.path) === value.path
      && value.mode === 0o600
      && (value.state === 'published'
        ? HEX64.test(value.sha256 || '') && Number.isSafeInteger(value.bytes) && value.bytes >= 0
          && Number.isSafeInteger(value.dev) && Number.isSafeInteger(value.ino)
          && value.dev >= 0 && value.ino > 0 && value.nlink === 1
        : value.sha256 === null && value.bytes === 0 && value.dev === null
          && value.ino === null && value.nlink === 0),
    'journal owned file record is invalid');
  } else {
    invariant(value.sha256 === null && value.bytes === 0 && value.mode === 0
      && value.dev === null && value.ino === null && value.nlink === 0
      && value.state === 'intended' && /^[a-z0-9_./-]+$/.test(value.path),
    'journal owned logical-object record is invalid');
  }
  return value;
}

function intendedOwnedObject(type, objectPath) {
  return validateOwnedObject({ type, path: objectPath, sha256: null, bytes: 0,
    mode: type === 'file' ? 0o600 : 0, dev: null, ino: null, nlink: 0, state: 'intended' });
}

function bindOwnedFileRecord(file, { expectedUid = 0 } = {}) {
  const bytes = readSecureFile(file, { expectedUid, maxBytes: MAX_ARTIFACT_BYTES, exactMode: 0o600 });
  const stat = fs.lstatSync(file);
  invariant(stat.isFile() && !stat.isSymbolicLink() && stat.uid === expectedUid
    && stat.nlink === 1 && stat.size === bytes.length,
  'journal-owned file changed before inode binding');
  return validateOwnedObject({ type: 'file', path: file, sha256: sha256(bytes), bytes: bytes.length,
    mode: 0o600, dev: stat.dev, ino: stat.ino, nlink: stat.nlink, state: 'published' });
}

function newJournal({ mode, releaseSha, approvalTokenHash, ownedObjects, recoveryState = null }) {
  invariant(MODES.includes(mode) && HEX40.test(releaseSha || '') && HEX64.test(approvalTokenHash || ''),
    'journal binding is invalid');
  invariant(Array.isArray(ownedObjects) && ownedObjects.length > 0,
    'journal owned objects are invalid');
  ownedObjects.forEach(validateOwnedObject);
  return {
    schemaVersion: 1, kind: 'neryth-admin-control-plane-cutover-journal', mode,
    releaseSha, approvalTokenHash, phase: 'intent-durable', firstTargetWrite: false,
    ownedObjects: [...ownedObjects], recoveryState, cleanupStatus: 'PENDING',
  };
}

function readJournal(file, options = {}) {
  const value = parseCanonicalJson(readSecureFile(file, options), 'cutover journal', 128 * 1024);
  invariant(hasExactKeys(value, [
    'schemaVersion', 'kind', 'mode', 'releaseSha', 'approvalTokenHash', 'phase',
    'firstTargetWrite', 'ownedObjects', 'recoveryState', 'cleanupStatus',
  ]), 'cutover journal has extra, missing or reordered keys');
  invariant(value.schemaVersion === 1 && value.kind === 'neryth-admin-control-plane-cutover-journal'
    && MODES.includes(value.mode) && HEX40.test(value.releaseSha) && HEX64.test(value.approvalTokenHash)
    && ['intent-durable', 'mutating', 'verified', 'recovered'].includes(value.phase)
    && typeof value.firstTargetWrite === 'boolean' && Array.isArray(value.ownedObjects)
    && (value.recoveryState === null || isPlainObject(value.recoveryState))
    && ['PENDING', 'VERIFIED'].includes(value.cleanupStatus), 'cutover journal is invalid');
  value.ownedObjects.forEach(validateOwnedObject);
  return value;
}

function markJournalRecovered(journal) {
  invariant(isPlainObject(journal), 'recovery journal is invalid');
  if (journal.phase === 'recovered' && journal.cleanupStatus === 'VERIFIED') return journal;
  invariant(['intent-durable', 'mutating', 'verified'].includes(journal.phase), 'journal is not recoverable');
  return { ...journal, phase: 'recovered', cleanupStatus: 'VERIFIED' };
}

function markJournalVerified(journal) {
  invariant(isPlainObject(journal) && ['intent-durable', 'mutating'].includes(journal.phase)
    && journal.cleanupStatus === 'PENDING', 'journal cannot transition to verified');
  return { ...journal, phase: 'verified', cleanupStatus: 'VERIFIED' };
}

function initialWorkflowState(releaseSha, migrationManifestDigest) {
  invariant(HEX40.test(releaseSha || '') && HEX64.test(migrationManifestDigest || ''), 'workflow binding is invalid');
  return { schemaVersion: 1, releaseSha, migrationManifestDigest, completedModes: [], receiptDigests: [] };
}

function advanceWorkflow(state, mode, receiptDigest) {
  invariant(MODES.includes(mode) && HEX64.test(receiptDigest || ''), 'workflow transition is invalid');
  const expected = MODES[state.completedModes.length];
  invariant(mode === expected, state.completedModes.includes(mode)
    ? 'workflow replay is forbidden' : 'workflow mode order is invalid');
  return { ...state, completedModes: [...state.completedModes, mode], receiptDigests: [...state.receiptDigests, receiptDigest] };
}

const CONNECTION_KEYS = Object.freeze(['host', 'port', 'database', 'user', 'passwordPath']);
const TARGET_CONNECTION_KEYS = Object.freeze(['host', 'port', 'adminDatabase', 'user', 'passwordPath']);
const REDIS_KEYS = Object.freeze(['host', 'port', 'user', 'passwordPath']);
const MIGRATION_IMAGE_KEYS = Object.freeze(['id', 'digest', 'user']);
const CONFIG_KEYS = Object.freeze([
  'schemaVersion', 'targetDatabase', 'sourceDatabaseNames', 'appRole', 'hostinger',
  'datahost', 'target', 'migrationImage', 'allowedFunctionSignatures',
  'encryptionRecipientPath', 'uploadsPath', 'redis',
]);

function assertHost(value, label) {
  invariant(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(value), `${label} host is invalid`);
}

function assertConnection(value, label, target = false) {
  const keys = target ? TARGET_CONNECTION_KEYS : CONNECTION_KEYS;
  invariant(hasExactKeys(value, keys), `${label} connection must have exact keys`);
  assertHost(value.host, label);
  invariant(Number.isInteger(value.port) && value.port >= 1 && value.port <= 65535, `${label} port is invalid`);
  const database = target ? value.adminDatabase : value.database;
  invariant(/^[a-z_][a-z0-9_]{0,62}$/.test(database) && /^[a-z_][a-z0-9_]{0,62}$/.test(value.user),
    `${label} database or user is invalid`);
  invariant(path.isAbsolute(value.passwordPath) && path.normalize(value.passwordPath) === value.passwordPath,
    `${label} password path is invalid`);
}

function validateSourceDatabaseBinding(sourceDatabaseNames, hostinger, datahost) {
  invariant(Array.isArray(sourceDatabaseNames) && sourceDatabaseNames.length === 2
    && sourceDatabaseNames.every((name) => /^[a-z_][a-z0-9_]{0,62}$/.test(name)),
  'source database identity set is invalid');
  invariant(sourceDatabaseNames[0] === hostinger.database
    && sourceDatabaseNames[1] === datahost.database,
  'source database identity binding is invalid');
  const normalizedEndpoint = ({ host, port }) => `${host.toLowerCase().replace(/\.$/, '')}\0${port}`;
  invariant(normalizedEndpoint(hostinger) !== normalizedEndpoint(datahost),
    'source database endpoints must be distinct');
  return true;
}

function validateMeasuredClusterIdentities(clusterIdentities) {
  invariant(hasExactKeys(clusterIdentities, ['hostinger', 'datahost', 'target'])
    && Object.values(clusterIdentities).every((digest) => HEX64.test(digest || '')),
  'measured PostgreSQL cluster identities are invalid');
  invariant(clusterIdentities.hostinger !== clusterIdentities.datahost,
    'independent source PostgreSQL clusters must have distinct measured identities');
  return clusterIdentities;
}

function readControlConfig() {
  const value = parseCanonicalJson(readSecureFile(CONFIG_PATH, { expectedUid: 0, maxBytes: 64 * 1024 }), 'cutover configuration', 64 * 1024);
  invariant(hasExactKeys(value, CONFIG_KEYS) && value.schemaVersion === 1, 'cutover configuration must have exact keys');
  assertTargetDatabase(value.targetDatabase, value.sourceDatabaseNames);
  invariant(Array.isArray(value.sourceDatabaseNames) && value.sourceDatabaseNames.length === 2
    && value.sourceDatabaseNames.every((name) => /^[a-z_][a-z0-9_]{0,62}$/.test(name)),
  'source database identity set is invalid');
  invariant(/^[a-z_][a-z0-9_]{0,62}$/.test(value.appRole) && value.appRole !== 'postgres'
    && !value.appRole.startsWith('pg_'), 'application role is invalid');
  assertConnection(value.hostinger, 'Hostinger');
  assertConnection(value.datahost, 'DataHost');
  assertConnection(value.target, 'target', true);
  validateSourceDatabaseBinding(value.sourceDatabaseNames, value.hostinger, value.datahost);
  invariant(hasExactKeys(value.migrationImage, MIGRATION_IMAGE_KEYS)
    && IMAGE_ID.test(value.migrationImage.id) && IMAGE_DIGEST.test(value.migrationImage.digest)
    && /^[1-9][0-9]{0,9}:[1-9][0-9]{0,9}$/.test(value.migrationImage.user),
  'immutable migration image binding is invalid');
  invariant(Array.isArray(value.allowedFunctionSignatures)
    && value.allowedFunctionSignatures.length <= 256
    && new Set(value.allowedFunctionSignatures).size === value.allowedFunctionSignatures.length
    && value.allowedFunctionSignatures.every((signature) =>
      /^(?:public|pgboss)\.[a-z_][a-z0-9_]*\([a-z0-9_, [\]]*\)$/.test(signature)),
  'application function allowlist is invalid');
  invariant(value.encryptionRecipientPath === '/etc/neryth/admin-control-plane-recipient.asc',
    'encryption recipient path is not pinned');
  invariant(path.isAbsolute(value.uploadsPath) && path.normalize(value.uploadsPath) === value.uploadsPath,
    'uploads path is invalid');
  invariant(hasExactKeys(value.redis, REDIS_KEYS), 'Redis configuration must have exact keys');
  assertHost(value.redis.host, 'Redis');
  invariant(Number.isInteger(value.redis.port) && value.redis.port >= 1 && value.redis.port <= 65535
    && /^[a-z_][a-z0-9_]{0,62}$/.test(value.redis.user)
    && path.isAbsolute(value.redis.passwordPath), 'Redis authority is invalid');
  for (const secretPath of [value.hostinger.passwordPath, value.datahost.passwordPath,
    value.target.passwordPath, value.redis.passwordPath, value.encryptionRecipientPath]) {
    readSecureFile(secretPath, { expectedUid: 0, maxBytes: 64 * 1024 });
  }
  return value;
}

function readSecretText(file, dependencies = {}) {
  const bytes = readSecureFile(file, { expectedUid: dependencies.expectedUid ?? 0, maxBytes: 64 * 1024 });
  const value = bytes.toString('utf8').trim();
  invariant(value.length >= 16 && !/[\r\n\0]/.test(value), 'runtime credential file is malformed');
  bytes.fill(0);
  return value;
}

function fixedSpawn(command, argv, options = {}, dependencies = {}) {
  const spawn = dependencies.spawnSync || spawnSync;
  invariant([PSQL_PATH, GPG_PATH, DOCKER_PATH, REDIS_CLI_PATH, '/usr/bin/ssh-keygen'].includes(command),
    'subprocess executable is not fixed');
  invariant(Array.isArray(argv) && argv.every((item) => typeof item === 'string' && !item.includes('\0')),
    'subprocess argv is invalid');
  const result = spawn(command, argv, {
    encoding: Object.hasOwn(options, 'encoding') ? options.encoding : 'utf8', input: options.input, cwd: options.cwd,
    env: minimalEnvironment(options.env), shell: false, timeout: options.timeout ?? 300000,
    maxBuffer: options.maxBuffer ?? 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
  });
  invariant(result.status === 0, `${options.label || 'fixed subprocess'} failed`);
  return result.stdout;
}

function connectionForTarget(config, database = config.targetDatabase) {
  return { host: config.target.host, port: config.target.port, database,
    user: config.target.user, passwordPath: config.target.passwordPath };
}

function runPsql(connection, sql, options = {}, dependencies = {}) {
  const password = readSecretText(connection.passwordPath, dependencies);
  try {
    return fixedSpawn(PSQL_PATH, [
      '--no-psqlrc', '-X', '-v', 'ON_ERROR_STOP=1', '-qAt', '-h', connection.host,
      '-p', String(connection.port), '-U', connection.user, '-d', connection.database,
    ], { input: sql, env: { PGPASSWORD: password }, timeout: options.timeout ?? 300000,
      maxBuffer: options.maxBuffer, label: options.label || 'PostgreSQL operation' }, dependencies);
  } finally {
    // The credential is runtime-only, never included in argv, output, receipts or errors.
  }
}

function immutableRuntimeAttestation(config, dependencies = {}) {
  let image;
  let daemon;
  try {
    image = JSON.parse(fixedSpawn(DOCKER_PATH,
      ['image', 'inspect', config.migrationImage.id, '--format', '{{json .}}'],
      { label: 'immutable backend image attestation', timeout: 30000, maxBuffer: 4 * 1024 * 1024 }, dependencies).trim());
    daemon = JSON.parse(fixedSpawn(DOCKER_PATH, ['info', '--format', '{{json .}}'],
      { label: 'container daemon attestation', timeout: 30000, maxBuffer: 4 * 1024 * 1024 }, dependencies).trim());
  } catch { throw new Error('immutable migration image or daemon attestation is invalid'); }
  invariant(image.Id === config.migrationImage.id && Array.isArray(image.RepoDigests)
    && image.RepoDigests.includes(config.migrationImage.digest), 'immutable backend image ID/digest changed');
  invariant(typeof daemon.ID === 'string' && daemon.ID.length > 0
    && typeof daemon.ServerVersion === 'string' && daemon.ServerVersion.length > 0
    && typeof daemon.DockerRootDir === 'string' && path.isAbsolute(daemon.DockerRootDir),
  'container daemon identity is invalid');
  return {
    backendImageId: image.Id,
    backendImageDigest: config.migrationImage.digest,
    daemonDigest: sha256(canonicalBytes({ schemaVersion: 1, id: daemon.ID,
      serverVersion: daemon.ServerVersion, dockerRootDigest: sha256(Buffer.from(daemon.DockerRootDir)) })),
  };
}

const IMMUTABLE_MIGRATION_PROGRAM = `'use strict';const fs=require('node:fs');const{spawnSync}=require('node:child_process');const s=fs.readFileSync(0,'utf8').trim();if(s.length<16||/[\\r\\n\\0]/.test(s))process.exit(70);const[h,port,u,d]=process.argv.slice(1);const url='postgresql://'+encodeURIComponent(u)+':'+encodeURIComponent(s)+'@'+encodeURIComponent(h)+':'+port+'/'+encodeURIComponent(d)+'?schema=public';const r=spawnSync('/app/backend/node_modules/.bin/prisma',['migrate','deploy'],{cwd:'/app/backend',env:{PATH:'/usr/local/bin:/usr/bin:/bin',LANG:'C',LC_ALL:'C',TZ:'UTC',NODE_ENV:'production',DATABASE_URL:url,DIRECT_URL:url},stdio:['ignore','ignore','ignore'],shell:false,timeout:900000});process.exit(r.status===0?0:71);`;

function runImmutableMigration(config, targetDatabase, dependencies = {}) {
  assertTargetDatabase(targetDatabase);
  const expectedUid = dependencies.expectedUid ?? 0;
  const secretBefore = readSecureFile(config.target.passwordPath, { expectedUid, maxBytes: 64 * 1024 });
  const pre = immutableRuntimeAttestation(config, dependencies);
  let secretAfter;
  try {
    fixedSpawn(DOCKER_PATH, ['run', '--rm', '-i', '--pull', 'never', '--network', 'host',
      '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=16777216',
      '--security-opt', 'no-new-privileges', '--cap-drop', 'ALL', '--user', config.migrationImage.user,
      '--entrypoint', '/usr/local/bin/node', config.migrationImage.id,
      '-e', IMMUTABLE_MIGRATION_PROGRAM, config.target.host, String(config.target.port),
      config.target.user, targetDatabase], { input: secretBefore,
        label: 'immutable backend image prisma migrate deploy', timeout: 900000 }, dependencies);
    secretAfter = readSecureFile(config.target.passwordPath, { expectedUid, maxBytes: 64 * 1024 });
    invariant(sha256(secretBefore) === sha256(secretAfter), 'database owner credential changed during migration');
  } finally {
    secretBefore.fill(0);
    secretAfter?.fill(0);
  }
  const post = immutableRuntimeAttestation(config, dependencies);
  invariant(JSON.stringify(pre) === JSON.stringify(post), 'migration image or daemon changed during execution');
  return post;
}

function quoteIdentifier(value) {
  invariant(/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(value), 'SQL identifier is invalid');
  return `"${value}"`;
}

function buildRowEvidenceSql(table) {
  invariant(Object.hasOwn(CAPTURE_COLUMNS, table), 'row evidence table is not approved');
  const columns = CAPTURE_COLUMNS[table].map((column) => quoteIdentifier(column)).join(',');
  // Source capture is deliberately read-only and must not require installing
  // pgcrypto into a pre-existing admin database. PostgreSQL 16 exposes the
  // same SHA-256 primitive in pg_catalog for bytea input.
  return `SELECT json_build_object('count',count(*),'setDigest',encode(pg_catalog.sha256(pg_catalog.convert_to(COALESCE(string_agg(to_jsonb(r)::text,E'\\n' ORDER BY "id"),''),'UTF8')),'hex'))::text FROM (SELECT ${columns} FROM ${quoteIdentifier(table)}) r;\n`;
}

function rowEvidence(connection, table, dependencies = {}) {
  const sql = buildRowEvidenceSql(table);
  let value;
  try { value = JSON.parse(runPsql(connection, sql, { label: 'admin digest query' }, dependencies).trim()); }
  catch { throw new Error('admin digest query returned invalid evidence'); }
  assertEvidence(value, `${table} evidence`);
  return value;
}

function clusterIdentityDigest(connection, dependencies = {}) {
  const sql = `SELECT json_build_object('systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),'serverVersionNum',current_setting('server_version_num'),'serverAddress',COALESCE(inet_server_addr()::text,'local'),'serverPort',inet_server_port())::text;\n`;
  let identity;
  try { identity = JSON.parse(runPsql(connection, sql, { label: 'PostgreSQL cluster identity attestation' }, dependencies).trim()); }
  catch { throw new Error('PostgreSQL cluster identity attestation is invalid'); }
  invariant(hasExactKeys(identity, ['systemIdentifier', 'serverVersionNum', 'serverAddress', 'serverPort'])
    && /^[0-9]+$/.test(identity.systemIdentifier) && /^16[0-9]{4}$/.test(identity.serverVersionNum)
    && typeof identity.serverAddress === 'string' && identity.serverAddress.length > 0
    && Number.isInteger(identity.serverPort) && identity.serverPort >= 1 && identity.serverPort <= 65535,
  'PostgreSQL cluster identity is invalid');
  return sha256(canonicalBytes({ schemaVersion: 1, ...identity }));
}

function measuredClusterIdentities(config, dependencies = {}) {
  return validateMeasuredClusterIdentities({
    hostinger: clusterIdentityDigest(config.hostinger, dependencies),
    datahost: clusterIdentityDigest(config.datahost, dependencies),
    target: clusterIdentityDigest(connectionForTarget(config, config.target.adminDatabase), dependencies),
  });
}

function parseRecipientFingerprint(output) {
  invariant(typeof output === 'string', 'encryption recipient inspection output is invalid');
  let primaryKeys = 0;
  let awaitingPrimaryFingerprint = false;
  const primaryFingerprints = [];
  for (const line of output.split(/\r?\n/)) {
    const fields = line.split(':');
    if (fields[0] === 'pub') { primaryKeys += 1; awaitingPrimaryFingerprint = true; }
    else if (fields[0] === 'sub') awaitingPrimaryFingerprint = false;
    else if (fields[0] === 'fpr' && awaitingPrimaryFingerprint) {
      const fingerprint = fields[9]?.toLowerCase();
      invariant(/^[a-f0-9]{40,64}$/.test(fingerprint || ''), 'primary encryption recipient fingerprint is invalid');
      primaryFingerprints.push(fingerprint);
      awaitingPrimaryFingerprint = false;
    }
  }
  invariant(primaryKeys === 1 && primaryFingerprints.length === 1,
    'encryption recipient must contain exactly one primary key fingerprint');
  return primaryFingerprints[0];
}

function recipientBinding(recipientPath, dependencies = {}) {
  const expectedUid = dependencies.expectedUid ?? 0;
  const before = readSecureFile(recipientPath, { expectedUid, maxBytes: 64 * 1024 });
  const output = fixedSpawn(GPG_PATH, ['--batch', '--no-tty', '--with-colons',
    '--import-options', 'show-only', '--show-keys', recipientPath],
  { label: 'encryption recipient fingerprint', timeout: 10000, maxBuffer: 1024 * 1024 }, dependencies);
  const fingerprint = parseRecipientFingerprint(output);
  const after = readSecureFile(recipientPath, { expectedUid, maxBytes: 64 * 1024 });
  invariant(sha256(before) === sha256(after), 'encryption recipient changed during fingerprinting');
  return { recipientFingerprint: fingerprint, recipientDigest: sha256(before) };
}

function sourceSnapshot(connection, tables, config, dependencies = {}) {
  const freezeRaw = runPsql(connection, `SELECT json_build_object('connectRevoked',NOT has_database_privilege('${config.appRole}',current_database(),'CONNECT'),'otherClientSessions',(SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend'))::text;\n`,
    { label: 'source write-freeze evidence' }, dependencies).trim();
  let freeze;
  try { freeze = JSON.parse(freezeRaw); } catch { throw new Error('source write-freeze evidence is invalid'); }
  invariant(hasExactKeys(freeze, ['connectRevoked', 'otherClientSessions'])
    && freeze.connectRevoked === true && freeze.otherClientSessions === 0,
  'source write freeze requires revoked application CONNECT and zero other client sessions');
  return {
    clusterIdentityDigest: clusterIdentityDigest(connection, dependencies),
    schemaDigest: schemaDigest(connection, dependencies),
    freezeEvidenceDigest: sha256(canonicalBytes({ schemaVersion: 1, ...freeze })),
    evidence: Object.fromEntries(tables.map((table) => [table, rowEvidence(connection, table, dependencies)])),
  };
}

function assertSourceReattestation(captured, current, label) {
  invariant(isPlainObject(captured) && isPlainObject(current), `${label} source reattestation is invalid`);
  invariant(captured.clusterIdentityDigest === current.clusterIdentityDigest,
    `${label} source identity changed during reattestation`);
  invariant(captured.schemaDigest === current.schemaDigest
    && captured.freezeEvidenceDigest === current.freezeEvidenceDigest,
  `${label} source freeze or schema changed during reattestation`);
  invariant(JSON.stringify(captured.evidence) === JSON.stringify(current.evidence),
    `${label} source admin rows changed during reattestation`);
  return true;
}

function reattestCapturedSources(config, hostingerCapture, datahostCapture, dependencies = {}) {
  const hostingerTables = Object.keys(CAPTURE_COLUMNS);
  const datahostTables = ['admin_users', 'admin_webauthn_credentials'];
  assertSourceReattestation(hostingerCapture,
    sourceSnapshot(config.hostinger, hostingerTables, config, dependencies), 'Hostinger');
  assertSourceReattestation(datahostCapture,
    sourceSnapshot(config.datahost, datahostTables, config, dependencies), 'DataHost');
}

function schemaDigest(connection, dependencies = {}) {
  return prepareRecoveryCatalogDigest(runPsql(connection, buildPrepareRecoveryCatalogSql(),
    { label: 'full non-system schema catalog query' }, dependencies).trim());
}

function ledgerEvidence(connection, migrationManifest, dependencies = {}) {
  const sql = `SELECT COALESCE(json_agg(json_build_object('migrationName',migration_name,'sha256',checksum,'finished',finished_at IS NOT NULL,'rolledBack',rolled_back_at IS NOT NULL) ORDER BY migration_name),'[]'::json)::text FROM "_prisma_migrations";\n`;
  let rows;
  try { rows = JSON.parse(runPsql(connection, sql, { label: 'migration ledger query' }, dependencies).trim()); }
  catch { throw new Error('migration ledger query returned invalid evidence'); }
  invariant(Array.isArray(rows), 'migration ledger is invalid');
  const names = new Set();
  let failedRows = 0; let rolledBackRows = 0; let duplicateRows = 0; let extraRows = 0;
  const expected = new Map(migrationManifest.entries.map((entry) => [entry.migrationName, entry.sha256]));
  for (const row of rows) {
    if (names.has(row.migrationName)) duplicateRows += 1;
    names.add(row.migrationName);
    if (!row.finished) failedRows += 1;
    if (row.rolledBack) rolledBackRows += 1;
    if (expected.get(row.migrationName) !== row.sha256) extraRows += 1;
  }
  const missingRows = migrationManifest.entries.filter((entry) => !names.has(entry.migrationName)).length;
  const canonical = rows.map(({ migrationName, sha256: checksum }) => ({ migrationName, sha256: checksum }));
  return { ledgerDigest: sha256(canonicalBytes({ schemaVersion: 1, rows: canonical })), rowCount: rows.length,
    failedRows, rolledBackRows, duplicateRows, extraRows, missingRows };
}

function utcNow() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function verifySignedFile(file) {
  readSecureFile(TRUST_ROOT_PATH, { expectedUid: 0, maxBytes: 128 * 1024 });
  const bytes = readSecureFile(file, { expectedUid: 0, maxBytes: MAX_RECEIPT_BYTES });
  const signature = `${file}.sig`;
  readSecureFile(signature, { expectedUid: 0, maxBytes: 128 * 1024 });
  verifyDetachedSignature({ receiptPath: file, signaturePath: signature, input: bytes });
  return { bytes, value: parseCanonicalJson(bytes, 'signed cutover artifact') };
}

function verifyRuntimeInstallReceipt({ releaseSha, expectedReceiptSha256, nowMs = Date.now(),
  readFile = readSecureFile, verifySignature = verifyDetachedSignature, statFile = null } = {}) {
  invariant(HEX40.test(releaseSha || '') && HEX64.test(expectedReceiptSha256 || ''),
    'runtime install release or receipt digest is invalid');
  const trustBytes = readFile(RUNTIME_INSTALL_TRUST_ROOT_PATH, { expectedUid: 0, maxBytes: 128 * 1024 });
  const receiptBytes = readFile(RUNTIME_INSTALL_RECEIPT_PATH, { expectedUid: 0, maxBytes: MAX_RECEIPT_BYTES });
  const signatureBytes = readFile(RUNTIME_INSTALL_SIGNATURE_PATH, { expectedUid: 0, maxBytes: 128 * 1024 });
  invariant(sha256(receiptBytes) === expectedReceiptSha256,
    'runtime install receipt does not match measured provenance');
  verifySignature({ receiptPath: RUNTIME_INSTALL_RECEIPT_PATH, signaturePath: RUNTIME_INSTALL_SIGNATURE_PATH,
    input: receiptBytes, trustRootPath: RUNTIME_INSTALL_TRUST_ROOT_PATH,
    principal: RUNTIME_INSTALL_SIGNING_PRINCIPAL, namespace: RUNTIME_INSTALL_SIGNING_NAMESPACE });
  invariant(readFile(RUNTIME_INSTALL_RECEIPT_PATH, { expectedUid: 0, maxBytes: MAX_RECEIPT_BYTES }).equals(receiptBytes)
    && readFile(RUNTIME_INSTALL_SIGNATURE_PATH, { expectedUid: 0, maxBytes: 128 * 1024 }).equals(signatureBytes)
    && readFile(RUNTIME_INSTALL_TRUST_ROOT_PATH, { expectedUid: 0, maxBytes: 128 * 1024 }).equals(trustBytes),
  'runtime install receipt, signature or trust root changed during verification');
  const value = parseCanonicalJson(receiptBytes, 'runtime install receipt');
  invariant(hasExactKeys(value, ['schemaVersion', 'kind', 'releaseSha', 'sourceRoot', 'sourceTree',
    'installedAt', 'files']) && value.schemaVersion === 1
    && value.kind === 'neryth-runtime-acceptance-install' && value.releaseSha === releaseSha
    && value.sourceRoot === `/srv/neryth-rehearsals/${releaseSha}/source`
    && /^[a-f0-9]{40,64}$/.test(value.sourceTree || ''),
  'runtime install receipt identity or source authority is invalid');
  parseCompletedAt(value.installedAt, nowMs, 7 * 24 * 60 * 60 * 1000, 'runtime install receipt');
  invariant(hasExactKeys(value.files, ['producer', 'observer', 'sampler']),
    'runtime install file set is invalid');
  const expectedFiles = [
    ['producer', RUNTIME_PRODUCER_PATH],
    ['observer', RUNTIME_OBSERVER_PATH],
    ['sampler', RUNTIME_SAMPLER_PATH],
  ];
  for (const [key, expectedPath] of expectedFiles) {
    const binding = value.files[key];
    invariant(hasExactKeys(binding, ['path', 'sha256', 'bytes'])
      && binding.path === expectedPath && HEX64.test(binding.sha256 || '')
      && Number.isSafeInteger(binding.bytes) && binding.bytes > 0 && binding.bytes <= 4 * 1024 * 1024,
    `runtime installed ${key} binding is invalid`);
    const installedBytes = readFile(binding.path, { expectedUid: 0, maxBytes: 4 * 1024 * 1024 });
    invariant(installedBytes.length === binding.bytes && sha256(installedBytes) === binding.sha256,
      `runtime installed ${key} bytes drifted`);
    const inspectStat = statFile || (readFile === readSecureFile ? fs.lstatSync : null);
    if (key === 'sampler' && inspectStat) {
      const stat = inspectStat(binding.path);
      invariant(stat.isFile() && !stat.isSymbolicLink() && stat.uid === 0 && stat.nlink === 1
        && (stat.mode & 0o077) === 0 && (stat.mode & 0o100) !== 0,
      'runtime installed sampler is not root-owned, owner-only and executable');
    }
  }
  invariant(value.files.producer.sha256 === value.files.observer.sha256
    && value.files.producer.bytes === value.files.observer.bytes,
  'runtime producer and observer source authority diverged');
  rejectSensitiveContent(value);
  return { bytes: receiptBytes, signatureBytes, value };
}

function validateRuntimeOwnerEvidenceBinding(value, expectedPath) {
  invariant(hasExactKeys(value, ['path', 'sha256', 'bytes', 'mode', 'dev', 'ino', 'nlink'])
    && value.path === expectedPath && HEX64.test(value.sha256 || '')
    && Number.isSafeInteger(value.bytes) && value.bytes > 0 && value.mode === 0o600
    && Number.isSafeInteger(value.dev) && value.dev >= 0
    && Number.isSafeInteger(value.ino) && value.ino > 0 && value.nlink === 1,
  'runtime owner evidence file binding is invalid');
}

function runtimeDerivedAttestationProjection(value) {
  const root = { ...value }; delete root.evidenceBundleSha256;
  const bundle = { ...value.evidenceBundle }; delete bundle.derivedJournal;
  root.evidenceBundle = bundle;
  return root;
}

function validateRuntimeDerivedJournalBinding(value, releaseSha, requestNonce, mode, root, receipt) {
  invariant(hasExactKeys(value, ['path', 'sha256', 'bytes', 'mode', 'dev', 'ino', 'nlink', 'state', 'value'])
    && value.path === `${root}/derived-${releaseSha}-${requestNonce}/derived-evidence.journal.json`
    && HEX64.test(value.sha256 || '') && Number.isSafeInteger(value.bytes) && value.bytes > 0
    && value.mode === 0o600 && Number.isSafeInteger(value.dev) && Number.isSafeInteger(value.ino)
    && value.nlink === 1 && value.state === 'terminal'
    && sha256(canonicalBytes(value.value)) === value.sha256
    && hasExactKeys(value.value, ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'mode',
      'derivedRoot', 'state', 'outputs', 'terminalPlanSha256', 'attestation'])
    && value.value.kind === 'neryth-owner-derived-evidence-journal'
    && value.value.releaseSha === releaseSha && value.value.requestNonce === requestNonce
    && value.value.mode === mode && value.value.state === 'terminal'
    && value.value.derivedRoot === `${root}/derived-${releaseSha}-${requestNonce}`
    && HEX64.test(value.value.terminalPlanSha256 || '') && Array.isArray(value.value.outputs)
    && isPlainObject(value.value.attestation)
    && value.value.terminalPlanSha256 === sha256(canonicalBytes(
      runtimeDerivedAttestationProjection(receipt)))
    && canonicalBytes(runtimeDerivedAttestationProjection(value.value.attestation))
      .equals(canonicalBytes(runtimeDerivedAttestationProjection(receipt)))
    && value.value.outputs.every((output) => hasExactKeys(output,
      ['kind', 'path', 'sha256', 'bytes', 'mode', 'dev', 'ino', 'nlink', 'state'])
      && output.state === 'published' && output.nlink === 1),
  'runtime terminal derived journal binding is invalid');
  const expected = mode === 'billing' ? [receipt.evidenceBundle.capture]
    : [receipt.evidenceBundle.files.disposableDatabaseIdentity, receipt.evidenceBundle.files.restoreLog];
  invariant(value.value.outputs.length === expected.length
    && value.value.outputs.every((output, index) => ['path', 'sha256', 'bytes', 'mode',
      'dev', 'ino', 'nlink'].every((key) => output[key] === expected[index][key])),
  'runtime terminal derived journal outputs contradict the signed receipt');
}

function validateRuntimeOwnerEvidenceBundle(value) {
  invariant(HEX64.test(value.evidenceBundleSha256 || '') && isPlainObject(value.evidenceBundle)
    && sha256(canonicalBytes(value.evidenceBundle)) === value.evidenceBundleSha256,
  'runtime owner immutable evidence bundle digest is invalid');
  const bundle = value.evidenceBundle;
  const root = '/Users/kaantufan/.neryth/runtime-acceptance';
  if (value.kind === 'neryth-openai-billing-readback') {
    invariant(hasExactKeys(bundle, ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'observedAt', 'capture',
      'captureValue', 'providerTranscript', 'exportRoot', 'derivedJournal'])
      && bundle.schemaVersion === 1 && bundle.kind === 'neryth-openai-billing-evidence-bundle'
      && bundle.releaseSha === value.releaseSha && bundle.requestNonce === value.requestNonce
      && HEX64.test(bundle.requestNonce || '') && bundle.observedAt === value.observedAt,
    'runtime billing evidence bundle identity is invalid');
    validateRuntimeOwnerEvidenceBinding(bundle.capture,
      `${root}/derived-${value.releaseSha}-${value.requestNonce}/openai-billing-capture.json`);
    invariant(path.isAbsolute(bundle.exportRoot || '')
      && path.basename(bundle.exportRoot) === `billing-${value.requestNonce}`,
    'runtime billing export root is not nonce scoped');
    validateRuntimeDerivedJournalBinding(bundle.derivedJournal, value.releaseSha,
      value.requestNonce, 'billing', root, value);
    invariant(bundle.capture.sha256 === value.captureSha256
      && bundle.captureValue?.kind === 'neryth-authenticated-openai-billing-capture'
      && bundle.captureValue.releaseSha === value.releaseSha
      && bundle.captureValue.sessionState === 'authenticated'
      && bundle.captureValue.autoRechargeState === 'disabled'
      && hasExactKeys(bundle.providerTranscript, ['schemaVersion', 'kind', 'command', 'argvSha256',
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
    'runtime billing evidence bundle contradicts the signed receipt');
  } else {
    invariant(hasExactKeys(bundle, ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'observedAt', 'targetDatabase',
      'files', 'manifest', 'disposableDatabaseIdentity', 'restoreLog',
      'restoreDatabaseLifecycle', 'execution', 'exportRoot', 'derivedJournal'])
      && bundle.schemaVersion === 1 && bundle.kind === 'neryth-owner-mac-backup-evidence-bundle'
      && bundle.releaseSha === value.releaseSha && bundle.requestNonce === value.requestNonce
      && HEX64.test(bundle.requestNonce || '') && bundle.observedAt === value.observedAt
      && bundle.targetDatabase === value.targetDatabase
      && hasExactKeys(bundle.files, ['manifest', 'manifestSignature', 'backupTrustRoot',
        'restoreAuthority', 'pgpass', 'databaseCiphertext', 'uploadsCiphertext',
        'disposableDatabaseIdentity', 'restoreLog', 'restoreDatabaseJournal']),
    'runtime backup evidence bundle identity is invalid');
    const expected = { manifest: `${root}/backup-manifest.json`,
      manifestSignature: `${root}/backup-manifest.json.sig`, databaseCiphertext: `${root}/database.tar.zst.gpg`,
      backupTrustRoot: `${root}/backup-manifest.allowed_signers`,
      restoreAuthority: `${root}/restore-authority.json`, pgpass: `${root}/restore.pgpass`,
      uploadsCiphertext: `${root}/uploads.tar.zst.gpg`,
      disposableDatabaseIdentity: `${root}/derived-${value.releaseSha}-${value.requestNonce}/disposable-database-identity.json`,
      restoreLog: `${root}/derived-${value.releaseSha}-${value.requestNonce}/restore-log.json`,
      restoreDatabaseJournal: `${root}/derived-${value.releaseSha}-${value.requestNonce}/restore-database-lifecycle.journal.json` };
    for (const [name, fixedPath] of Object.entries(expected)) {
      validateRuntimeOwnerEvidenceBinding(bundle.files[name], fixedPath);
    }
    invariant(path.isAbsolute(bundle.exportRoot || '')
      && path.basename(bundle.exportRoot) === `recovery-${value.requestNonce}`,
    'runtime backup export root is not nonce scoped');
    validateRuntimeDerivedJournalBinding(bundle.derivedJournal, value.releaseSha,
      value.requestNonce, 'recovery', root, value);
    invariant(hasExactKeys(bundle.restoreDatabaseLifecycle, ['schemaVersion', 'kind', 'releaseSha',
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
      && sha256(canonicalBytes(bundle.restoreDatabaseLifecycle))
        === bundle.files.restoreDatabaseJournal.sha256,
    'runtime backup restore database lifecycle is not exact and terminal');
    invariant(bundle.files.manifest.sha256 === value.backupManifestSha256
      && bundle.files.databaseCiphertext.sha256 === value.databaseCiphertextSha256
      && bundle.files.uploadsCiphertext.sha256 === value.uploadsCiphertextSha256
      && bundle.files.disposableDatabaseIdentity.sha256 === value.disposableDatabaseIdentitySha256
      && bundle.files.restoreLog.sha256 === value.restoreLogSha256
      && hasExactKeys(bundle.execution, ['schemaVersion', 'kind', 'databaseIdentitySha256',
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
        return hasExactKeys(entry, ['kind', 'command', 'argvSha256', 'status', 'stdinSha256',
          'stdoutSha256', 'stdoutBytes', 'stderrSha256'])
          && entry.kind === expected[0] && entry.command === expected[1] && entry.status === 0
          && Number.isSafeInteger(entry.stdoutBytes) && entry.stdoutBytes >= 0
          && ['argvSha256', 'stdinSha256', 'stdoutSha256', 'stderrSha256']
            .every((name) => HEX64.test(entry[name] || ''));
      })
      && bundle.manifest.sourceAdminDigest === value.sourceAdminDigest
      && bundle.disposableDatabaseIdentity.restoredAdminDigest === value.restoredAdminDigest,
    'runtime backup evidence bundle contradicts the signed receipt');
  }
  return bundle;
}

function verifyRuntimeExternalAttestation({ releaseSha, targetDatabase, runtimeCompletedAt,
  expectedReceiptSha256, kind, receiptPath, signaturePath, trustRootPath, principal, namespace,
  readFile = readSecureFile, verifySignature = verifyDetachedSignature } = {}) {
  invariant(HEX40.test(releaseSha || '') && HEX64.test(expectedReceiptSha256 || ''),
    'runtime external attestation release or digest is invalid');
  const trustBytes = readFile(trustRootPath, { expectedUid: 0, maxBytes: 128 * 1024 });
  const receiptBytes = readFile(receiptPath, { expectedUid: 0, maxBytes: MAX_RECEIPT_BYTES });
  const signatureBytes = readFile(signaturePath, { expectedUid: 0, maxBytes: 128 * 1024 });
  invariant(sha256(receiptBytes) === expectedReceiptSha256,
    `${kind} does not match runtime evidence`);
  verifySignature({ receiptPath, signaturePath, input: receiptBytes, trustRootPath, principal, namespace });
  invariant(readFile(receiptPath, { expectedUid: 0, maxBytes: MAX_RECEIPT_BYTES }).equals(receiptBytes)
    && readFile(signaturePath, { expectedUid: 0, maxBytes: 128 * 1024 }).equals(signatureBytes)
    && readFile(trustRootPath, { expectedUid: 0, maxBytes: 128 * 1024 }).equals(trustBytes),
  `${kind} receipt, signature or trust root changed during verification`);
  const value = parseCanonicalJson(receiptBytes, kind);
  invariant(value.schemaVersion === 1 && value.kind === kind && value.releaseSha === releaseSha,
    `${kind} identity or release SHA is invalid`);
  const observedAt = Date.parse(value.observedAt);
  const runtimeAt = Date.parse(runtimeCompletedAt);
  invariant(typeof value.observedAt === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value.observedAt)
    && Number.isFinite(observedAt) && Number.isFinite(runtimeAt)
    && Math.abs(runtimeAt - observedAt) <= 2 * 60 * 1000,
  `${kind} is stale or detached from runtime observation`);
  if (kind === 'neryth-openai-billing-readback') {
    invariant(hasExactKeys(value, ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'observedAt',
      'provider', 'accountScope', 'authenticated', 'settingsSurface', 'autoRechargeEnabled',
      'captureSha256', 'evidenceBundleSha256', 'evidenceBundle'])
      && value.provider === 'openai' && value.accountScope === 'authenticated-owner-account'
      && HEX64.test(value.requestNonce || '')
      && value.authenticated === true && value.settingsSurface === 'billing-overview'
      && value.autoRechargeEnabled === false && HEX64.test(value.captureSha256 || ''),
    'OpenAI billing attestation is invalid or auto-recharge is enabled');
  } else {
    invariant(kind === 'neryth-owner-mac-backup-restore'
      && hasExactKeys(value, ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'observedAt', 'targetDatabase',
        'backupKind', 'backupManifestSha256', 'manifestSignatureVerified',
        'databaseCiphertextSha256', 'databaseCiphertextVerified', 'uploadsCiphertextSha256',
        'uploadsCiphertextVerified', 'disposableDatabaseCreated', 'disposableDatabaseIdentitySha256',
        'sourceAdminDigest', 'restoredAdminDigest', 'disposableDatabaseDropped', 'restoreLogSha256',
        'evidenceBundleSha256', 'evidenceBundle'])
      && value.targetDatabase === targetDatabase && value.backupKind === 'runtime-acceptance'
      && HEX64.test(value.requestNonce || '')
      && value.manifestSignatureVerified === true && value.databaseCiphertextVerified === true
      && value.uploadsCiphertextVerified === true && value.disposableDatabaseCreated === true
      && ['backupManifestSha256', 'databaseCiphertextSha256', 'uploadsCiphertextSha256',
        'disposableDatabaseIdentitySha256', 'sourceAdminDigest', 'restoreLogSha256']
        .every((key) => HEX64.test(value[key] || ''))
      && value.restoredAdminDigest === value.sourceAdminDigest
      && value.disposableDatabaseDropped === true,
    'owner-Mac signed backup or disposable restore attestation is invalid');
  }
  validateRuntimeOwnerEvidenceBundle(value);
  rejectSensitiveContent(value);
  return { bytes: receiptBytes, signatureBytes, value };
}

function verifyRuntimeAcceptanceFiles({ releaseSha, targetDatabase, nowMs = Date.now(),
  readFile = readSecureFile, verifySignature = verifyDetachedSignature,
  readObserver = null, targetContext = null } = {}) {
  invariant(HEX40.test(releaseSha || ''), 'runtime release SHA is invalid');
  assertTargetDatabase(targetDatabase);
  const trustBytes = readFile(RUNTIME_TRUST_ROOT_PATH, { expectedUid: 0, maxBytes: 128 * 1024 });
  const receiptBytes = readFile(RUNTIME_ACCEPTANCE_PATH, { expectedUid: 0, maxBytes: MAX_RECEIPT_BYTES });
  const signatureBytes = readFile(RUNTIME_ACCEPTANCE_SIGNATURE_PATH, { expectedUid: 0, maxBytes: 128 * 1024 });
  verifySignature({ receiptPath: RUNTIME_ACCEPTANCE_PATH, signaturePath: RUNTIME_ACCEPTANCE_SIGNATURE_PATH,
    input: receiptBytes, trustRootPath: RUNTIME_TRUST_ROOT_PATH, principal: RUNTIME_SIGNING_PRINCIPAL,
    namespace: RUNTIME_SIGNING_NAMESPACE });
  invariant(readFile(RUNTIME_ACCEPTANCE_PATH, { expectedUid: 0, maxBytes: MAX_RECEIPT_BYTES }).equals(receiptBytes)
    && readFile(RUNTIME_ACCEPTANCE_SIGNATURE_PATH, { expectedUid: 0, maxBytes: 128 * 1024 }).equals(signatureBytes)
    && readFile(RUNTIME_TRUST_ROOT_PATH, { expectedUid: 0, maxBytes: 128 * 1024 }).equals(trustBytes),
  'runtime receipt, signature or trust root changed during verification');
  const value = parseCanonicalJson(receiptBytes, 'signed runtime acceptance');
  const context = targetContext || verifySignedFile(modeReceiptPath('assemble-target'));
  invariant(context.value.schemaVersion === 1
    && context.value.kind === 'neryth-admin-control-plane-cutover-mode-receipt'
    && context.value.mode === 'assemble-target'
    && context.value.releaseSha === releaseSha && context.value.targetDatabase === targetDatabase
    && sha256(context.bytes) === value.targetContextSha256,
  'runtime signed target context binding changed');
  parseCompletedAt(context.value.completedAt, nowMs);
  let installReceiptSha256;
  const externalEvidence = Object.create(null);
  const runtime = validateRuntimeAcceptanceEnvelope(value, { releaseSha, targetDatabase, nowMs,
    readArtifact: readFile,
    readObserver: readObserver || readFile,
    onProvenance: (provenance) => { installReceiptSha256 = provenance.installReceiptSha256; },
    onExternalEvidence: (kind, evidence) => { externalEvidence[kind] = evidence; } });
  const install = verifyRuntimeInstallReceipt({ releaseSha, expectedReceiptSha256: installReceiptSha256,
    nowMs, readFile, verifySignature });
  const billing = verifyRuntimeExternalAttestation({ releaseSha, targetDatabase,
    runtimeCompletedAt: value.completedAt,
    expectedReceiptSha256: externalEvidence.billing.attestationSha256,
    kind: 'neryth-openai-billing-readback', receiptPath: RUNTIME_BILLING_RECEIPT_PATH,
    signaturePath: RUNTIME_BILLING_SIGNATURE_PATH, trustRootPath: RUNTIME_BILLING_TRUST_ROOT_PATH,
    principal: RUNTIME_BILLING_SIGNING_PRINCIPAL, namespace: RUNTIME_BILLING_SIGNING_NAMESPACE,
    readFile, verifySignature });
  const backup = verifyRuntimeExternalAttestation({ releaseSha, targetDatabase,
    runtimeCompletedAt: value.completedAt,
    expectedReceiptSha256: externalEvidence.backup.attestationSha256,
    kind: 'neryth-owner-mac-backup-restore', receiptPath: RUNTIME_BACKUP_RECEIPT_PATH,
    signaturePath: RUNTIME_BACKUP_SIGNATURE_PATH, trustRootPath: RUNTIME_BACKUP_TRUST_ROOT_PATH,
    principal: RUNTIME_BACKUP_SIGNING_PRINCIPAL, namespace: RUNTIME_BACKUP_SIGNING_NAMESPACE,
    readFile, verifySignature });
  const targetAdminDigest = adminAggregateDigest(context.value.evidence);
  invariant(context.value.adminAggregateDigest === targetAdminDigest
    && backup.value.sourceAdminDigest === targetAdminDigest
    && backup.value.restoredAdminDigest === targetAdminDigest,
  'owner backup restore is not bound to the independently measured target five-table admin aggregate');
  invariant(externalEvidence.billing.provider === billing.value.provider
    && externalEvidence.billing.accountScope === billing.value.accountScope
    && externalEvidence.billing.autoRechargeEnabled === billing.value.autoRechargeEnabled
    && externalEvidence.billing.observedAt === billing.value.observedAt
    && externalEvidence.billing.captureSha256 === billing.value.captureSha256,
  'runtime billing evidence contradicts the owner-signed billing attestation');
  invariant(externalEvidence.backup.backupKind === backup.value.backupKind
    && externalEvidence.backup.backupManifestSha256 === backup.value.backupManifestSha256
    && externalEvidence.backup.manifestSignatureVerified === backup.value.manifestSignatureVerified
    && externalEvidence.backup.databaseCiphertextSha256 === backup.value.databaseCiphertextSha256
    && externalEvidence.backup.databaseCiphertextVerified === backup.value.databaseCiphertextVerified
    && externalEvidence.backup.uploadsCiphertextSha256 === backup.value.uploadsCiphertextSha256
    && externalEvidence.backup.uploadsCiphertextVerified === backup.value.uploadsCiphertextVerified
    && externalEvidence.backup.disposableDatabaseCreated === backup.value.disposableDatabaseCreated
    && externalEvidence.backup.disposableDatabaseIdentitySha256 === backup.value.disposableDatabaseIdentitySha256
    && externalEvidence.backup.sourceAdminDigest === backup.value.sourceAdminDigest
    && externalEvidence.backup.restoredAdminDigest === backup.value.restoredAdminDigest
    && externalEvidence.backup.disposableDatabaseDropped === backup.value.disposableDatabaseDropped
    && externalEvidence.backup.restoreLogSha256 === backup.value.restoreLogSha256,
  'runtime backup evidence contradicts the owner-signed restore attestation');
  return { bytes: receiptBytes, signatureBytes, value, runtime, install, billing, backup };
}

function verifyDetachedArtifact(file, maxBytes = MAX_ARTIFACT_BYTES) {
  readSecureFile(TRUST_ROOT_PATH, { expectedUid: 0, maxBytes: 128 * 1024 });
  const bytes = readSecureFile(file, { expectedUid: 0, maxBytes });
  const signature = `${file}.sig`;
  readSecureFile(signature, { expectedUid: 0, maxBytes: 128 * 1024 });
  verifyDetachedSignature({ receiptPath: file, signaturePath: signature, input: bytes });
  return bytes;
}

function modeReceiptPath(mode) {
  return path.join(STATE_ROOT, `${String(MODES.indexOf(mode) + 1).padStart(2, '0')}-${mode}.receipt.json`);
}

function modePlanPath(mode) {
  return path.join(STATE_ROOT, `${String(MODES.indexOf(mode) + 1).padStart(2, '0')}-${mode}.plan.json`);
}

function modeSigningRequestPath(mode, purpose) {
  invariant(MODES.includes(mode) && ['plan', 'receipt'].includes(purpose), 'signing request mode or purpose is invalid');
  return path.join(STATE_ROOT,
    `${String(MODES.indexOf(mode) + 1).padStart(2, '0')}-${mode}.${purpose}.sign-request.json`);
}

function modeSigningJournalPath(mode, purpose) {
  invariant(MODES.includes(mode) && ['plan', 'receipt'].includes(purpose), 'signing journal mode or purpose is invalid');
  return path.join(STATE_ROOT,
    `${String(MODES.indexOf(mode) + 1).padStart(2, '0')}-${mode}.${purpose}.signing-journal.json`);
}

function actionAuthorityDigest({ mode, releaseSha, migrationManifestDigest, inputDigest,
  configDigest, recipientFingerprint, recipientDigest, clusterIdentities, targetDatabase,
  actionJournalDigest = null }) {
  const value = { schemaVersion: 1, kind: 'neryth-admin-control-plane-action-authority', mode,
    releaseSha, migrationManifestDigest, inputDigest, configDigest, recipientFingerprint,
    recipientDigest, clusterIdentities, targetDatabase, actionJournalDigest };
  invariant(MODES.includes(mode) && HEX40.test(releaseSha || '')
    && [migrationManifestDigest, inputDigest, configDigest, recipientDigest].every((digest) => HEX64.test(digest || ''))
    && /^[a-f0-9]{40,64}$/.test(recipientFingerprint || '')
    && hasExactKeys(clusterIdentities, ['hostinger', 'datahost', 'target'])
    && Object.values(clusterIdentities).every((digest) => HEX64.test(digest || ''))
    && (targetDatabase === null || TARGET_DATABASES.includes(targetDatabase))
    && (actionJournalDigest === null || HEX64.test(actionJournalDigest)),
  'action authority digest input is invalid');
  validateMeasuredClusterIdentities(clusterIdentities);
  return sha256(canonicalBytes(value));
}

function pendingSigningPayloads(receipt, receiptBytes,
  readArtifact = (file) => readSecureFile(file,
    { expectedUid: 0, maxBytes: MAX_ARTIFACT_BYTES, exactMode: 0o600 })) {
  invariant(isPlainObject(receipt) && MODES.includes(receipt.mode) && Buffer.isBuffer(receiptBytes),
    'off-host receipt signing payload set is invalid');
  const artifacts = Array.isArray(receipt.artifacts) ? receipt.artifacts : [];
  const receiptPayload = { kind: 'mode-receipt', path: modeReceiptPath(receipt.mode), bytes: receiptBytes };
  if (receipt.mode !== 'capture-hostinger') {
    invariant(!artifacts.some((artifact) => typeof artifact?.path === 'string' && artifact.path.endsWith('.gpg')
      || typeof artifact?.kind === 'string' && artifact.kind.endsWith('-ciphertext')),
    'non-capture receipt cannot add encrypted ciphertext to the admin signing payload set');
    return [receiptPayload];
  }
  const expected = Object.keys(CAPTURE_COLUMNS).map((table) => ({
    kind: `${table.replaceAll('_', '-')}-ciphertext`, path: path.join(STATE_ROOT, `${table}.jsonl.gpg`),
  }));
  invariant(artifacts.length === expected.length,
    'Hostinger capture signing requires exactly five encrypted artifacts');
  const payloads = artifacts.map((artifact, index) => {
    invariant(hasExactKeys(artifact, ARTIFACT_KEYS) && artifact.kind === expected[index].kind
      && artifact.path === expected[index].path && HEX64.test(artifact.sha256 || '')
      && Number.isSafeInteger(artifact.bytes) && artifact.bytes > 0,
    'Hostinger capture encrypted artifact payload set is invalid');
    const bytes = readArtifact(artifact.path);
    invariant(Buffer.isBuffer(bytes) && bytes.length === artifact.bytes && sha256(bytes) === artifact.sha256,
      'encrypted artifact changed before off-host signing request');
    return { kind: artifact.kind, path: artifact.path, bytes };
  });
  return [...payloads, receiptPayload];
}

function publishPendingSigning({ mode, purpose, releaseSha, authorityDigest, payloads,
  now = utcNow(), expectedUid = 0 }) {
  const requestPath = modeSigningRequestPath(mode, purpose);
  const request = makeOffHostSigningRequest({ releaseSha, mode, purpose, authorityDigest,
    createdAt: now, expiresAt: new Date(Date.parse(now) + MAX_AGE_MS).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    journalPath: modeSigningJournalPath(mode, purpose), payloads });
  publishOffHostSigningRequest({ request, requestPath, expectedUid });
  return { request, requestPath };
}

function ensurePendingSigning({ mode, purpose, releaseSha, authorityDigest, payloads,
  nowMs = Date.now(), expectedUid = 0 }) {
  const requestPath = modeSigningRequestPath(mode, purpose);
  if (!fs.existsSync(requestPath)) return publishPendingSigning({ mode, purpose, releaseSha,
    authorityDigest, payloads, now: new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, 'Z'), expectedUid });
  const existing = readOffHostSigningRequest(requestPath, { expectedUid, nowMs }).value;
  invariant(existing.releaseSha === releaseSha && existing.mode === mode && existing.purpose === purpose
    && existing.authorityDigest === authorityDigest && existing.payloads.length === payloads.length,
  'existing off-host sign request belongs to another action');
  payloads.forEach((payload, index) => {
    invariant(Buffer.isBuffer(payload.bytes) && existing.payloads[index].kind === payload.kind
      && existing.payloads[index].path === payload.path
      && existing.payloads[index].sha256 === sha256(payload.bytes)
      && existing.payloads[index].bytes === payload.bytes.length,
    'existing off-host sign request payload changed');
  });
  publishOffHostSigningRequest({ request: existing, requestPath, expectedUid });
  return { request: existing, requestPath };
}

function writeSignatureRequired({ mode, purpose, request }) {
  process.stdout.write(canonicalBytes({ schemaVersion: 1,
    kind: 'neryth-admin-control-plane-signature-required', status: 'SIGNATURE_REQUIRED',
    mode, purpose, requestId: request.requestId }));
}

function workflowPath() { return path.join(STATE_ROOT, 'workflow.json'); }

function loadWorkflow(releaseSha, manifestDigest, { allowPendingPublicationMode = null } = {}) {
  const file = workflowPath();
  if (!fs.existsSync(file)) return initialWorkflowState(releaseSha, manifestDigest);
  const state = parseCanonicalJson(readSecureFile(file, { expectedUid: 0, maxBytes: 128 * 1024 }), 'workflow state', 128 * 1024);
  invariant(hasExactKeys(state, ['schemaVersion', 'releaseSha', 'migrationManifestDigest', 'completedModes', 'receiptDigests'])
    && state.schemaVersion === 1 && state.releaseSha === releaseSha
    && state.migrationManifestDigest === manifestDigest && Array.isArray(state.completedModes)
    && Array.isArray(state.receiptDigests) && state.completedModes.length === state.receiptDigests.length,
  'workflow state is invalid or belongs to another release');
  state.completedModes.forEach((mode, index) => {
    invariant(mode === MODES[index] && HEX64.test(state.receiptDigests[index]), 'workflow mode order or receipt digest is invalid');
    const signed = verifySignedFile(modeReceiptPath(mode));
    invariant(sha256(signed.bytes) === state.receiptDigests[index]
      && signed.value.releaseSha === releaseSha && signed.value.mode === mode,
    'workflow signed receipt binding is invalid');
    if (mode !== allowPendingPublicationMode) {
      assertOffHostSigningPublished({ mode, purpose: 'receipt',
        expectedPayloadPath: modeReceiptPath(mode), expectedPayloadSha256: state.receiptDigests[index],
        expectedUid: 0 });
    }
  });
  return state;
}

function captureRowCipher(connection, table, output, recipientPath, dependencies = {}) {
  const columns = CAPTURE_COLUMNS[table].map((column) => quoteIdentifier(column)).join(',');
  const sql = `COPY (SELECT to_jsonb(r)::text FROM (SELECT ${columns} FROM ${quoteIdentifier(table)} ORDER BY "id") r) TO STDOUT WITH (FORMAT csv);\n`;
  assertSafeAncestors(output);
  const parent = path.dirname(output);
  const parentBefore = fs.lstatSync(parent);
  invariant(parentBefore.isDirectory() && !parentBefore.isSymbolicLink() && parentBefore.uid === 0
    && (parentBefore.mode & 0o777) === 0o700, 'ciphertext parent is not root-owned mode 0700');
  const descriptor = fs.openSync(output, fs.constants.O_WRONLY | fs.constants.O_CREAT
    | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  const created = fs.fstatSync(descriptor);
  const password = readSecretText(connection.passwordPath);
  const processSpawn = dependencies.spawn || spawn;
  const psqlArgs = ['--no-psqlrc', '-X', '-v', 'ON_ERROR_STOP=1', '-qAt', '-h', connection.host,
    '-p', String(connection.port), '-U', connection.user, '-d', connection.database];
  const gpgArgs = ['--batch', '--no-tty', '--trust-model', 'always', '--recipient-file', recipientPath,
    '--encrypt', '--output', '-'];
  return new Promise((resolve, reject) => {
    const psql = processSpawn(PSQL_PATH, psqlArgs,
      { env: minimalEnvironment({ PGPASSWORD: password }), shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    const gpg = processSpawn(GPG_PATH, gpgArgs,
      { env: minimalEnvironment(), shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    let psqlClosed = false; let gpgClosed = false; let failed = false; let bytes = 0;
    const digest = crypto.createHash('sha256');
    const fail = (message) => {
      if (failed) return;
      failed = true;
      psql.kill('SIGKILL'); gpg.kill('SIGKILL');
      try { fs.closeSync(descriptor); } catch { /* descriptor may already be closed */ }
      try {
        if (fs.existsSync(output)) {
          const current = fs.lstatSync(output);
          invariant(current.isFile() && !current.isSymbolicLink() && current.uid === 0
            && current.dev === created.dev && current.ino === created.ino && current.nlink === 1
            && (current.mode & 0o777) === 0o600,
          'failed ciphertext was replaced before identity-safe quarantine');
          const readDescriptor = fs.openSync(output,
            fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
          let partialBytes;
          try { partialBytes = fs.readFileSync(readDescriptor); }
          finally { fs.closeSync(readDescriptor); }
          quarantineExactOwnedFile({ type: 'file', path: output,
            sha256: sha256(partialBytes), bytes: partialBytes.length, mode: 0o600,
            dev: current.dev, ino: current.ino, nlink: 1, state: 'published' },
          { expectedUid: 0,
            beforeQuarantineRename: dependencies.beforeCaptureQuarantineRename || (() => {}) });
        }
      } catch { /* preserve uncertain partial or quarantined evidence for manual recovery */ }
      reject(new Error(message));
    };
    const timer = setTimeout(() => fail('bounded capture/encryption timed out'), 300000);
    psql.stderr.on('data', () => {}); gpg.stderr.on('data', () => {});
    psql.stdout.on('error', () => fail('fixed PostgreSQL capture stream failed'));
    gpg.stdin.on('error', () => fail('fixed encryption input stream failed'));
    gpg.stdout.on('error', () => fail('fixed encryption output stream failed'));
    psql.on('error', () => fail('fixed PostgreSQL capture failed'));
    gpg.on('error', () => fail('fixed encryption process failed'));
    psql.stdin.end(sql);
    psql.stdout.pipe(gpg.stdin);
    gpg.stdout.on('data', (chunk) => {
      if (failed) return;
      bytes += chunk.length;
      if (bytes > MAX_ARTIFACT_BYTES) { fail('ciphertext exceeded its size bound'); return; }
      digest.update(chunk);
      fs.writeSync(descriptor, chunk);
    });
    const complete = () => {
      if (failed || !psqlClosed || !gpgClosed) return;
      clearTimeout(timer);
      try {
        invariant(bytes > 0, 'capture encryption produced no ciphertext');
        fs.fsyncSync(descriptor); fs.closeSync(descriptor);
        const after = fs.lstatSync(output);
        invariant(after.isFile() && !after.isSymbolicLink() && after.nlink === 1
          && after.uid === 0 && (after.mode & 0o777) === 0o600 && after.size === bytes,
        'published ciphertext inode is unsafe');
        const parentDescriptor = fs.openSync(parent, fs.constants.O_RDONLY);
        try { fs.fsyncSync(parentDescriptor); } finally { fs.closeSync(parentDescriptor); }
        const parentAfter = fs.lstatSync(parent);
        invariant(parentAfter.dev === parentBefore.dev && parentAfter.ino === parentBefore.ino,
          'ciphertext parent changed during publication');
        if (dependencies.recordOwnedFile) dependencies.recordOwnedFile(output);
        resolve({ kind: `${table.replaceAll('_', '-')}-ciphertext`, path: output,
          sha256: digest.digest('hex'), bytes });
      } catch { fail('ciphertext publication failed'); }
    };
    psql.on('close', (code) => { if (code !== 0) fail('fixed PostgreSQL capture failed'); else { psqlClosed = true; complete(); } });
    gpg.on('close', (code) => { if (code !== 0) fail('approved-recipient encryption failed'); else { gpgClosed = true; complete(); } });
  });
}

async function captureSource(mode, config, releaseSha, manifest, dependencies = {}) {
  const hostinger = mode === 'capture-hostinger';
  const connection = hostinger ? config.hostinger : config.datahost;
  const approvedTables = hostinger
    ? Object.keys(CAPTURE_COLUMNS) : ['admin_users', 'admin_webauthn_credentials'];
  const before = sourceSnapshot(connection, approvedTables, config, dependencies);
  const artifacts = [];
  if (hostinger) {
    for (const table of approvedTables) {
      artifacts.push(await captureRowCipher(connection, table, path.join(STATE_ROOT, `${table}.jsonl.gpg`),
        config.encryptionRecipientPath, dependencies));
    }
  }
  const after = sourceSnapshot(connection, approvedTables, config, dependencies);
  assertSourceReattestation(before, after, hostinger ? 'Hostinger' : 'DataHost');
  return {
    schemaVersion: 1, kind: 'neryth-admin-control-plane-cutover-mode-receipt', mode,
    releaseSha, targetDatabase: config.targetDatabase, migrationManifestDigest: manifest.digest,
    completedAt: utcNow(), clusterIdentityDigest: before.clusterIdentityDigest,
    schemaDigest: before.schemaDigest, freezeEvidenceDigest: before.freezeEvidenceDigest,
    columnListDigests: Object.fromEntries(approvedTables.map((table) => [table,
      sha256(canonicalBytes({ schemaVersion: 1, table, columns: CAPTURE_COLUMNS[table] }))])),
    evidence: before.evidence,
    artifacts, firstTargetWrite: false,
  };
}

function buildPreMutationRoleSafetySql(config) {
  invariant(isPlainObject(config) && /^[a-z_][a-z0-9_]{0,62}$/.test(config.appRole)
    && config.appRole !== 'postgres' && !config.appRole.startsWith('pg_'),
  'application role is invalid');
  const dangerousRoles = DANGEROUS_PREDEFINED_ROLES.map((role) => `'${role}'`).join(',');
  return `WITH RECURSIVE role_memberships(role_oid) AS (
  SELECT oid FROM pg_roles WHERE rolname='${config.appRole}'
  UNION SELECT m.roleid FROM pg_auth_members m JOIN role_memberships x ON m.member=x.role_oid
), membership_edge AS (
  SELECT count(*)=1 AND COALESCE(bool_and(NOT m.admin_option AND m.inherit_option
      AND member_role.rolname='${config.appRole}' AND granted_role.rolname='${REQUIRED_TENANT_ROLE}'),false) ok
  FROM pg_auth_members m JOIN pg_roles member_role ON member_role.oid=m.member
    JOIN pg_roles granted_role ON granted_role.oid=m.roleid
  WHERE m.member IN (SELECT role_oid FROM role_memberships)
), measured AS (
  SELECT count(*)=2 AND bool_and(r.rolname IN ('${config.appRole}','${REQUIRED_TENANT_ROLE}'))
      AND count(*) FILTER (WHERE r.rolname='${config.appRole}')=1
      AND count(*) FILTER (WHERE r.rolname='${REQUIRED_TENANT_ROLE}')=1
      AND (SELECT ok FROM membership_edge) exact_membership,
    COALESCE(bool_and(NOT r.rolsuper AND NOT r.rolcreatedb AND NOT r.rolcreaterole
      AND NOT r.rolreplication AND NOT r.rolbypassrls
      AND (r.rolname='${config.appRole}')=r.rolcanlogin
      AND (r.rolname='${config.appRole}')=r.rolinherit
      AND r.rolname<>'postgres' AND r.rolname!~'^pg_'),false) safe_attributes,
    count(*) FILTER (WHERE r.rolname IN (${dangerousRoles})) dangerous_predefined_roles
  FROM pg_roles r JOIN role_memberships m ON m.role_oid=r.oid
) SELECT json_build_object('exactMembership',exact_membership,'safeAttributes',safe_attributes,
  'dangerousPredefinedRoles',dangerous_predefined_roles)::text FROM measured;\n`;
}

function validatePreMutationRoleSafety(value) {
  invariant(hasExactKeys(value, PRE_MUTATION_ROLE_KEYS), 'pre-mutation role evidence must have exact keys');
  invariant(value.exactMembership === true && value.safeAttributes === true
    && value.dangerousPredefinedRoles === 0,
  'application role membership or predefined-role safety gate failed');
  return value;
}

function assertPreMutationRoleSafety(config, dependencies = {}) {
  const admin = connectionForTarget(config, config.target.adminDatabase);
  let value;
  try {
    value = JSON.parse(runPsql(admin, buildPreMutationRoleSafetySql(config),
      { label: 'pre-mutation application role safety' }, dependencies).trim());
  } catch { throw new Error('pre-mutation application role evidence is invalid'); }
  return validatePreMutationRoleSafety(value);
}

function prepareTarget(config, releaseSha, manifest, dependencies = {}) {
  const target = config.targetDatabase;
  assertTargetDatabase(target, config.sourceDatabaseNames);
  const admin = connectionForTarget(config, config.target.adminDatabase);
  assertPreMutationRoleSafety(config, dependencies);
  const exists = runPsql(admin, `SELECT count(*) FROM pg_database WHERE datname='${target}';\n`,
    { label: 'target identity preflight' }, dependencies).trim();
  invariant(exists === '0', 'fresh target database already exists or target state is ambiguous');
  const ownershipMarker = crypto.randomBytes(32).toString('hex');
  let recoveryState = { ownershipMarker, allowedStates: [] };
  if (dependencies.recordRecoveryState) dependencies.recordRecoveryState(recoveryState);
  runPsql(admin, `CREATE DATABASE ${quoteIdentifier(target)} WITH TEMPLATE template0 ENCODING 'UTF8' OWNER postgres;\nREVOKE ALL ON DATABASE ${quoteIdentifier(target)} FROM PUBLIC;\nREVOKE CONNECT ON DATABASE ${quoteIdentifier(target)} FROM ${quoteIdentifier(config.appRole)};\n`,
    { label: 'fresh target creation' }, dependencies);
  runPsql(admin, `COMMENT ON DATABASE ${quoteIdentifier(target)} IS 'neryth-cutover-owner:${ownershipMarker}';\n`,
    { label: 'fresh target ownership marker' }, dependencies);
  const createdDatabaseIdentity = measureDatabaseRecoveryIdentity(config, dependencies);
  const recordAllowedState = () => {
    const measured = measurePrepareRecoveryState(config, dependencies);
    invariant(measured.ownershipMarker === ownershipMarker
      && canonicalBytes(measured.databaseIdentity).equals(canonicalBytes(createdDatabaseIdentity)),
    'prepare recovery measurement lost exact database ownership');
    recoveryState = { ownershipMarker, allowedStates: [...recoveryState.allowedStates, measured] };
    if (dependencies.recordRecoveryState) dependencies.recordRecoveryState(recoveryState);
  };
  recordAllowedState();
  const connection = connectionForTarget(config);
  runPsql(connection, `REVOKE ALL ON SCHEMA public FROM PUBLIC;\nCREATE EXTENSION IF NOT EXISTS vector;\nCREATE EXTENSION IF NOT EXISTS pgcrypto;\nCREATE EXTENSION IF NOT EXISTS btree_gist;\n`, { label: 'target extension and PUBLIC revocation' }, dependencies);
  recordAllowedState();
  const migrationRuntime = runImmutableMigration(config, target, dependencies);
  provisionApplicationAcl(config, dependencies);
  recordAllowedState();
  const firstSchemaDigest = schemaDigest(connection, dependencies);
  const firstLedger = ledgerEvidence(connection, manifest, dependencies);
  invariant(firstLedger.failedRows === 0 && firstLedger.rolledBackRows === 0 && firstLedger.duplicateRows === 0
    && firstLedger.extraRows === 0 && firstLedger.missingRows === 0, 'first target migration ledger does not exactly match repository manifest');
  const secondMigrationRuntime = runImmutableMigration(config, target, dependencies);
  invariant(JSON.stringify(migrationRuntime) === JSON.stringify(secondMigrationRuntime),
    'immutable migration runtime changed between deploys');
  const secondSchemaDigest = schemaDigest(connection, dependencies);
  const secondLedger = ledgerEvidence(connection, manifest, dependencies);
  invariant(firstSchemaDigest === secondSchemaDigest && firstLedger.ledgerDigest === secondLedger.ledgerDigest,
    'second prisma migrate deploy changed schema or migration ledger');
  recordAllowedState();
  return {
    schemaVersion: 1, kind: 'neryth-admin-control-plane-cutover-mode-receipt', mode: 'prepare-target',
    releaseSha, targetDatabase: target, migrationManifestDigest: manifest.digest, completedAt: utcNow(),
    schemaDigest: secondSchemaDigest, migration: { ...secondLedger,
      secondDeploySchemaDigest: secondSchemaDigest, secondDeployLedgerDigest: secondLedger.ledgerDigest,
      ...migrationRuntime },
    firstTargetWrite: false,
  };
}

function decryptCapture(file, dependencies = {}) {
  const ciphertext = readSecureFile(file, { expectedUid: 0, maxBytes: MAX_ARTIFACT_BYTES });
  const plaintext = fixedSpawn(GPG_PATH, ['--batch', '--no-tty', '--decrypt'],
    { input: ciphertext, encoding: null, label: 'bounded capture decryption', maxBuffer: 256 * 1024 * 1024 }, dependencies);
  return Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext);
}

function insertFromStagingSql(schemaName, table) {
  const quotedTable = quoteIdentifier(table);
  const columns = CAPTURE_COLUMNS[table].map((column) => quoteIdentifier(column));
  const select = columns.map((column) => `r.${column}`).join(',');
  return `INSERT INTO public.${quotedTable} (${columns.join(',')}) SELECT ${select} FROM ${quoteIdentifier(schemaName)}.${quotedTable} s CROSS JOIN LATERAL jsonb_populate_record(NULL::public.${quotedTable},s.payload) r;\n`;
}

function assembleTarget(config, releaseSha, manifest, token, dependencies = {}) {
  const hostingerCapture = verifySignedFile(modeReceiptPath('capture-hostinger')).value;
  const datahostCapture = verifySignedFile(modeReceiptPath('capture-datahost')).value;
  invariant(hostingerCapture.migrationManifestDigest === manifest.digest
    && datahostCapture.migrationManifestDigest === manifest.digest, 'capture migration binding changed');
  invariant(JSON.stringify(hostingerCapture.evidence.admin_users) === JSON.stringify(datahostCapture.evidence.admin_users)
    && JSON.stringify(hostingerCapture.evidence.admin_webauthn_credentials)
      === JSON.stringify(datahostCapture.evidence.admin_webauthn_credentials),
  'final DataHost admin/WebAuthn parity does not match Hostinger');
  // This is intentionally the final source operation immediately before the target transaction.
  reattestCapturedSources(config, hostingerCapture, datahostCapture, dependencies);
  const targetConnection = connectionForTarget(config);
  const beforeEvidence = Object.fromEntries(Object.keys(CAPTURE_COLUMNS)
    .map((table) => [table, rowEvidence(targetConnection, table, dependencies)]));
  invariant(Object.values(beforeEvidence).every((value) => value.count === 0),
    'admin assembly target is not empty before durable recovery binding');
  const tenantRows = exactTenantRows(targetConnection, dependencies);
  invariant(tenantRows === 0, 'admin assembly target has foreign tenant rows before mutation');
  if (dependencies.recordRecoveryState) dependencies.recordRecoveryState({
    databaseIdentity: measureDatabaseRecoveryIdentity(config, dependencies),
    adminEvidenceBefore: beforeEvidence, adminEvidenceAfter: hostingerCapture.evidence, tenantRows,
  });
  const stage = `cutover_stage_${token.slice(0, 16)}`;
  const chunks = [Buffer.from(`BEGIN ISOLATION LEVEL SERIALIZABLE;\nSET LOCAL lock_timeout='10s';\nSET LOCAL statement_timeout='5min';\nLOCK TABLE public."admin_users",public."admin_webauthn_credentials",public."admin_recovery_codes",public."admin_sessions",public."admin_audit_logs",public."god_audit_logs" IN ACCESS EXCLUSIVE MODE;\nDO $$ BEGIN IF EXISTS(SELECT 1 FROM public."admin_users") OR EXISTS(SELECT 1 FROM public."admin_webauthn_credentials") OR EXISTS(SELECT 1 FROM public."admin_recovery_codes") OR EXISTS(SELECT 1 FROM public."admin_sessions") OR EXISTS(SELECT 1 FROM public."admin_audit_logs") OR EXISTS(SELECT 1 FROM public."god_audit_logs") THEN RAISE EXCEPTION 'ADMIN_TARGET_NOT_EMPTY'; END IF; END $$;\nCREATE SCHEMA ${quoteIdentifier(stage)} AUTHORIZATION postgres;\nREVOKE ALL ON SCHEMA ${quoteIdentifier(stage)} FROM PUBLIC;\nREVOKE ALL ON SCHEMA ${quoteIdentifier(stage)} FROM ${quoteIdentifier(config.appRole)};\n`)];
  const plaintexts = [];
  try {
    for (const table of Object.keys(CAPTURE_COLUMNS)) {
      const file = path.join(STATE_ROOT, `${table}.jsonl.gpg`);
      const binding = hostingerCapture.artifacts.find((artifact) => artifact.path === file);
      invariant(binding && sha256(readSecureFile(file, { expectedUid: 0, maxBytes: MAX_ARTIFACT_BYTES })) === binding.sha256,
        'capture ciphertext binding changed');
      verifyDetachedArtifact(file);
      const plaintext = decryptCapture(file, dependencies);
      plaintexts.push(plaintext);
      chunks.push(Buffer.from(`CREATE TABLE ${quoteIdentifier(stage)}.${quoteIdentifier(table)}(payload jsonb NOT NULL);\nCOPY ${quoteIdentifier(stage)}.${quoteIdentifier(table)}(payload) FROM STDIN WITH(FORMAT csv);\n`));
      chunks.push(plaintext);
      if (plaintext.length > 0 && plaintext[plaintext.length - 1] !== 0x0a) chunks.push(Buffer.from('\n'));
      chunks.push(Buffer.from('\\.\n'));
    }
    for (const table of Object.keys(CAPTURE_COLUMNS)) chunks.push(Buffer.from(insertFromStagingSql(stage, table)));
    for (const [table, expected] of Object.entries(hostingerCapture.evidence)) {
      const columns = CAPTURE_COLUMNS[table].map((column) => quoteIdentifier(column)).join(',');
      chunks.push(Buffer.from(`DO $$ DECLARE c bigint; d text; BEGIN SELECT count(*),encode(digest(COALESCE(string_agg(to_jsonb(r)::text,E'\\n' ORDER BY "id"),''),'sha256'),'hex') INTO c,d FROM (SELECT ${columns} FROM ${quoteIdentifier(table)}) r; IF c<>${expected.count} OR d<>'${expected.setDigest}' THEN RAISE EXCEPTION 'ADMIN_DIGEST_MISMATCH'; END IF; END $$;\n`));
    }
    chunks.push(Buffer.from(`CREATE TABLE ${quoteIdentifier(stage)}.application_counts(n bigint NOT NULL);\nSELECT format('INSERT INTO ${quoteIdentifier(stage)}.application_counts SELECT count(*) FROM public.%I',tablename) FROM pg_tables WHERE schemaname='public' AND tablename NOT IN ('_prisma_migrations','admin_users','admin_webauthn_credentials','admin_recovery_codes','admin_sessions','admin_audit_logs','god_audit_logs','platform_provider_states','platform_provider_incidents','platform_provider_signals') ORDER BY tablename \\gexec\nDO $$ BEGIN IF EXISTS(SELECT 1 FROM public."admin_webauthn_credentials" w LEFT JOIN public."admin_users" a ON a.id=w."adminUserId" WHERE a.id IS NULL) OR EXISTS(SELECT 1 FROM public."admin_recovery_codes" r LEFT JOIN public."admin_users" a ON a.id=r."adminUserId" WHERE a.id IS NULL) OR EXISTS(SELECT 1 FROM public."admin_audit_logs" l LEFT JOIN public."admin_users" a ON a.id=l."adminUserId" WHERE a.id IS NULL) OR EXISTS(SELECT 1 FROM public."god_audit_logs" l LEFT JOIN public."admin_users" a ON a.id=l."adminUserId" WHERE a.id IS NULL) THEN RAISE EXCEPTION 'ADMIN_ORPHAN'; END IF; IF EXISTS(SELECT 1 FROM public."admin_sessions") THEN RAISE EXCEPTION 'ADMIN_SESSION_NONZERO'; END IF; IF EXISTS(SELECT 1 FROM ${quoteIdentifier(stage)}.application_counts WHERE n<>0) THEN RAISE EXCEPTION 'TARGET_APPLICATION_DATA_NONZERO'; END IF; IF (SELECT count(*) FROM public."platform_provider_states")<>1 OR EXISTS(SELECT 1 FROM public."platform_provider_states" WHERE "senderDisabled" IS NOT TRUE OR "monitorReady" IS NOT FALSE OR "activeIncidentId" IS NOT NULL) OR EXISTS(SELECT 1 FROM public."platform_provider_incidents") OR EXISTS(SELECT 1 FROM public."platform_provider_signals") THEN RAISE EXCEPTION 'PROVIDER_NOT_FAIL_CLOSED'; END IF; END $$;\nDROP SCHEMA ${quoteIdentifier(stage)} CASCADE;\nCOMMIT;\n`));
    reattestCapturedSources(config, hostingerCapture, datahostCapture, dependencies);
    runPsql(targetConnection, Buffer.concat(chunks), { label: 'serializable admin assembly', timeout: 300000,
      maxBuffer: 1024 * 1024 }, dependencies);
  } finally { plaintexts.forEach((plaintext) => plaintext.fill(0)); }
  const evidence = Object.fromEntries(Object.keys(CAPTURE_COLUMNS)
    .map((table) => [table, rowEvidence(targetConnection, table, dependencies)]));
  invariant(Object.entries(evidence).every(([table, value]) => JSON.stringify(value) === JSON.stringify(hostingerCapture.evidence[table])),
    'immediate target evidence does not match Hostinger');
  return { schemaVersion: 1, kind: 'neryth-admin-control-plane-cutover-mode-receipt', mode: 'assemble-target',
    releaseSha, targetDatabase: config.targetDatabase, migrationManifestDigest: manifest.digest,
    completedAt: utcNow(), evidence, adminAggregateDigest: adminAggregateDigest(evidence),
    datahostRowsImported: 0, firstTargetWrite: false };
}

function adminAggregateDigest(evidence) {
  const tables = Object.keys(CAPTURE_COLUMNS);
  invariant(hasExactKeys(evidence, tables), 'target admin evidence must contain the exact five tables');
  const records = tables.map((table) => {
    const value = evidence[table];
    invariant(hasExactKeys(value, ['count', 'setDigest']) && Number.isSafeInteger(value.count)
      && value.count >= 0 && HEX64.test(value.setDigest || ''),
    `target admin evidence is invalid: ${table}`);
    return { table, count: value.count, setDigest: value.setDigest };
  });
  return sha256(canonicalBytes({ schemaVersion: 1, kind: 'neryth-target-admin-five-table-aggregate', records }));
}

function assertExactDatabaseRecoveryIdentity(expected, observed) {
  const keys = ['clusterSystemIdentifier', 'databaseOid', 'databaseName', 'fingerprint'];
  invariant(hasExactKeys(expected, keys) && hasExactKeys(observed, keys)
    && /^[0-9]{10,24}$/.test(expected.clusterSystemIdentifier || '')
    && Number.isSafeInteger(expected.databaseOid) && expected.databaseOid > 0
    && TARGET_DATABASES.includes(expected.databaseName) && HEX64.test(expected.fingerprint || '')
    && expected.fingerprint === databaseIdentityFingerprint({ clusterSystemIdentifier: expected.clusterSystemIdentifier,
      databaseOid: expected.databaseOid, databaseName: expected.databaseName })
    && canonicalBytes(expected).equals(canonicalBytes(observed)),
  'journal-owned database identity was replaced or is foreign');
  return expected;
}

function assertExactPrepareRecoveryState(allowedStates, observed) {
  invariant(Array.isArray(allowedStates) && allowedStates.length > 0
    && allowedStates.every(isPlainObject) && isPlainObject(observed),
  'prepare recovery has no recorded ownership/content state and is fail-safe');
  const observedBytes = canonicalBytes(observed);
  const match = allowedStates.find((state) => canonicalBytes(state).equals(observedBytes));
  invariant(match, 'foreign database content does not match any recorded prepare recovery state');
  return match;
}

function databaseIdentityFingerprint(value) {
  invariant(hasExactKeys(value, ['clusterSystemIdentifier', 'databaseOid', 'databaseName'])
    && /^[0-9]{10,24}$/.test(value.clusterSystemIdentifier || '')
    && Number.isSafeInteger(value.databaseOid) && value.databaseOid > 0
    && TARGET_DATABASES.includes(value.databaseName), 'database recovery identity fields are invalid');
  return sha256(canonicalBytes(value));
}

function measureDatabaseRecoveryIdentity(config, dependencies = {}) {
  if (dependencies.measureDatabaseRecoveryIdentity) return dependencies.measureDatabaseRecoveryIdentity(config);
  const admin = connectionForTarget(config, config.target.adminDatabase);
  const raw = runPsql(admin, `SELECT json_build_object('clusterSystemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),'databaseOid',oid::int,'databaseName',datname)::text FROM pg_database WHERE datname='${config.targetDatabase}';\n`,
    { label: 'journal-owned database identity' }, dependencies).trim();
  let body;
  try { body = JSON.parse(raw); } catch { throw new Error('journal-owned database identity is absent or invalid'); }
  return { ...body, fingerprint: databaseIdentityFingerprint(body) };
}

function recoveryQueryDigest(connection, sql, label, dependencies = {}) {
  const value = runPsql(connection, sql, { label }, dependencies);
  return sha256(Buffer.from(value));
}

function recoveryTableSetDigest(connection, whereSql, label, dependencies = {}) {
  invariant(typeof whereSql === 'string' && whereSql.length > 0, 'recovery table predicate is invalid');
  const sql = `CREATE TEMP TABLE neryth_recovery_rows(table_name text,row_count bigint,row_digest text);
SELECT format('INSERT INTO neryth_recovery_rows SELECT %L,count(*),md5(COALESCE(string_agg(to_jsonb(t)::text,E''\\n'' ORDER BY to_jsonb(t)::text),'''')) FROM %I.%I t',schemaname||'.'||tablename,schemaname,tablename) FROM pg_tables WHERE ${whereSql} ORDER BY schemaname,tablename \\gexec
SELECT COALESCE(json_agg(json_build_object('table',table_name,'count',row_count,'rowDigest',row_digest) ORDER BY table_name),'[]'::json)::text FROM neryth_recovery_rows;
`;
  const raw = runPsql(connection, sql, { label }, dependencies).trim().split(/\r?\n/).at(-1);
  let value;
  try { value = JSON.parse(raw); } catch { throw new Error(`${label} is invalid`); }
  invariant(Array.isArray(value), `${label} is invalid`);
  const rows = value.reduce((sum, entry) => sum + Number(entry.count), 0);
  invariant(Number.isSafeInteger(rows) && rows >= 0, `${label} row count is invalid`);
  return { digest: sha256(canonicalBytes({ schemaVersion: 1, rows: value })), rows };
}

function buildPrepareRecoveryCatalogSql(outputPrefix = '') {
  invariant(typeof outputPrefix === 'string' && !/[\r\n]/.test(outputPrefix),
    'prepare recovery catalog output prefix is invalid');
  const prefixSql = outputPrefix.length > 0 ? `'${outputPrefix.replaceAll("'", "''")}'||` : '';
  return `CREATE TEMP TABLE neryth_recovery_catalog(kind text,identity text,definition text);
INSERT INTO neryth_recovery_catalog
SELECT 'catalog-policy','postgresql-16-destructive-state-v1',json_build_object(
  'serverVersionNum',current_setting('server_version_num'),
  'temporaryFenceNormalization','pg_database.datallowconn=true',
  'transactionIdNormalization','pg_database.datfrozenxid/datminmxid are PostgreSQL-managed',
  'inventoryVersion','postgresql-16-destructive-state-v1')::text;
INSERT INTO neryth_recovery_catalog
SELECT 'database-definition',d.datname,json_build_object('owner',d.datdba,
  'encoding',d.encoding,'localeProvider',d.datlocprovider,'isTemplate',d.datistemplate,
  'connectionLimit',d.datconnlimit,'tablespace',d.dattablespace,
  'collate',d.datcollate,'ctype',d.datctype,'icuLocale',COALESCE(d.daticulocale,''),
  'icuRules',COALESCE(d.daticurules,''),'collationVersion',COALESCE(d.datcollversion,''),
  'acl',COALESCE(d.datacl,'{}'::aclitem[]),
  'allowConnectionsPolicy','datallowconn-normalized-for-fence',
  'transactionIdPolicy','postgres-managed-ephemeral')::text
FROM pg_database d WHERE d.datname=current_database();
INSERT INTO neryth_recovery_catalog
SELECT 'database-role-setting',d.datname||'.'||COALESCE(r.rolname,'ALL'),
  json_build_object('setdatabase',s.setdatabase,'setrole',s.setrole,
    'role',COALESCE(r.rolname,'ALL'),'setconfig',COALESCE(s.setconfig,'{}'::text[]))::text
FROM pg_db_role_setting s JOIN pg_database d ON d.oid=s.setdatabase
LEFT JOIN pg_roles r ON r.oid=s.setrole
WHERE d.datname=current_database();
INSERT INTO neryth_recovery_catalog
SELECT 'schema',n.nspname,json_build_object('owner',n.nspowner,'acl',COALESCE(n.nspacl,'{}'::aclitem[]))::text
FROM pg_namespace n WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema';
INSERT INTO neryth_recovery_catalog
SELECT 'relation',n.nspname||'.'||c.relname,json_build_object('kind',c.relkind,'persistence',c.relpersistence,
  'owner',c.relowner,'acl',COALESCE(c.relacl,'{}'::aclitem[]),'options',COALESCE(c.reloptions,'{}'::text[]),
  'rowSecurity',c.relrowsecurity,'forceRowSecurity',c.relforcerowsecurity,
  'partitionKey',COALESCE(pg_get_partkeydef(c.oid),''),'partitionBound',COALESCE(pg_get_expr(c.relpartbound,c.oid),''))::text
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema';
INSERT INTO neryth_recovery_catalog
SELECT 'column',n.nspname||'.'||c.relname||'.'||a.attnum||'.'||a.attname,
  json_build_object('type',format_type(a.atttypid,a.atttypmod),'notNull',a.attnotnull,
    'identity',a.attidentity,'generated',a.attgenerated,'collation',a.attcollation,
    'default',COALESCE(pg_get_expr(d.adbin,d.adrelid),''),'storage',a.attstorage,
    'compression',a.attcompression,'acl',COALESCE(a.attacl,'{}'::aclitem[]))::text
FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
WHERE a.attnum>0 AND NOT a.attisdropped AND n.nspname!~'^pg_' AND n.nspname<>'information_schema';
INSERT INTO neryth_recovery_catalog
SELECT 'column-acl',n.nspname||'.'||c.relname||'.'||a.attnum||'.'||a.attname||'.'
    ||acl.grantor||'.'||acl.grantee||'.'||acl.privilege_type,
  json_build_object('grantor',acl.grantor,'grantorName',grantor.rolname,
    'grantee',acl.grantee,'granteeName',CASE WHEN acl.grantee=0 THEN 'PUBLIC' ELSE grantee.rolname END,
    'privilege',acl.privilege_type,'grantable',acl.is_grantable)::text
FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
CROSS JOIN LATERAL aclexplode(a.attacl) acl
LEFT JOIN pg_roles grantor ON grantor.oid=acl.grantor
LEFT JOIN pg_roles grantee ON grantee.oid=acl.grantee
WHERE a.attnum>0 AND NOT a.attisdropped AND n.nspname!~'^pg_' AND n.nspname<>'information_schema';
INSERT INTO neryth_recovery_catalog
SELECT 'constraint',n.nspname||'.'||COALESCE(c.relname,'')||'.'||con.conname,
  json_build_object('type',con.contype,'validated',con.convalidated,'deferrable',con.condeferrable,
    'deferred',con.condeferred,'definition',pg_get_constraintdef(con.oid,true))::text
FROM pg_constraint con JOIN pg_namespace n ON n.oid=con.connamespace
LEFT JOIN pg_class c ON c.oid=con.conrelid
WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema';
INSERT INTO neryth_recovery_catalog
SELECT 'index',n.nspname||'.'||i.relname,json_build_object('definition',pg_get_indexdef(i.oid),
  'unique',x.indisunique,'primary',x.indisprimary,'valid',x.indisvalid,'ready',x.indisready,
  'clustered',x.indisclustered,'replident',x.indisreplident)::text
FROM pg_index x JOIN pg_class i ON i.oid=x.indexrelid JOIN pg_namespace n ON n.oid=i.relnamespace
WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema';
INSERT INTO neryth_recovery_catalog
SELECT 'trigger',n.nspname||'.'||c.relname||'.'||t.tgname,
  json_build_object('enabled',t.tgenabled,'internal',t.tgisinternal,'definition',pg_get_triggerdef(t.oid,true))::text
FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema';
INSERT INTO neryth_recovery_catalog
SELECT 'policy',n.nspname||'.'||c.relname||'.'||p.polname,
  json_build_object('command',p.polcmd,'permissive',p.polpermissive,'roles',p.polroles,
    'using',COALESCE(pg_get_expr(p.polqual,p.polrelid),''),'check',COALESCE(pg_get_expr(p.polwithcheck,p.polrelid),''),
    'relrowsecurity',c.relrowsecurity,'relforcerowsecurity',c.relforcerowsecurity)::text
FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema';
INSERT INTO neryth_recovery_catalog
SELECT CASE WHEN c.relkind='m' THEN 'materialized-view' ELSE 'view' END,n.nspname||'.'||c.relname,
  pg_get_viewdef(c.oid,true) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE c.relkind IN ('v','m') AND n.nspname!~'^pg_' AND n.nspname<>'information_schema';
INSERT INTO neryth_recovery_catalog
SELECT 'type',n.nspname||'.'||t.typname,json_build_object('kind',t.typtype,'category',t.typcategory,
  'owner',t.typowner,'acl',COALESCE(t.typacl,'{}'::aclitem[]),'baseType',t.typbasetype,
  'notNull',t.typnotnull,'default',COALESCE(t.typdefault,''),'element',t.typelem,'delimiter',t.typdelim)::text
FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema';
INSERT INTO neryth_recovery_catalog
SELECT 'enum',n.nspname||'.'||t.typname||'.'||e.enumsortorder,e.enumlabel
FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid JOIN pg_namespace n ON n.oid=t.typnamespace
WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema';
INSERT INTO neryth_recovery_catalog
SELECT 'range',n.nspname||'.'||t.typname,json_build_object('subtype',r.rngsubtype,'collation',r.rngcollation,
  'opclass',r.rngsubopc,'canonical',r.rngcanonical,'difference',r.rngsubdiff,'multirange',r.rngmultitypid)::text
FROM pg_range r JOIN pg_type t ON t.oid=r.rngtypid JOIN pg_namespace n ON n.oid=t.typnamespace
WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema';
INSERT INTO neryth_recovery_catalog
SELECT 'function',n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')',
  json_build_object('owner',p.proowner,'acl',COALESCE(p.proacl,'{}'::aclitem[]),
    'config',COALESCE(p.proconfig,'{}'::text[]),'kind',p.prokind,
    'language',p.prolang,'cost',p.procost,'rows',p.prorows,'variadic',p.provariadic,
    'support',p.prosupport,'securityDefiner',p.prosecdef,
    'leakproof',p.proleakproof,'strict',p.proisstrict,'returnsSet',p.proretset,
    'volatility',p.provolatile,'parallel',p.proparallel,'argumentCount',p.pronargs,
    'defaultArgumentCount',p.pronargdefaults,'returnType',p.prorettype,
    'argumentTypes',p.proargtypes,'allArgumentTypes',COALESCE(p.proallargtypes,'{}'::oid[]),
    'argumentModes',COALESCE(p.proargmodes,'{}'::"char"[]),'argumentNames',COALESCE(p.proargnames,'{}'::text[]),
    'argumentDefaults',COALESCE(pg_get_expr(p.proargdefaults,0),''),
    'transformTypes',COALESCE(p.protrftypes,'{}'::oid[]),'source',p.prosrc,'binary',COALESCE(p.probin,''),
    'sqlBody',COALESCE(pg_get_expr(p.prosqlbody,0),''),
    'definition',CASE WHEN p.prokind<>'a' THEN pg_get_functiondef(p.oid) ELSE '' END,
    'aggregate',CASE WHEN a.aggfnoid IS NULL THEN '{}'::json ELSE json_build_object(
      'kind',a.aggkind,'directArguments',a.aggnumdirectargs,
      'transition',a.aggtransfn,'final',a.aggfinalfn,'combine',a.aggcombinefn,
      'serial',a.aggserialfn,'deserial',a.aggdeserialfn,'movingTransition',a.aggmtransfn,
      'movingInverse',a.aggminvtransfn,'movingFinal',a.aggmfinalfn,'sortOperator',a.aggsortop,
      'finalExtra',a.aggfinalextra,'movingFinalExtra',a.aggmfinalextra,
      'finalModify',a.aggfinalmodify,'movingFinalModify',a.aggmfinalmodify,
      'transitionType',a.aggtranstype,'transitionSpace',a.aggtransspace,
      'movingTransitionType',a.aggmtranstype,'movingTransitionSpace',a.aggmtransspace,
      'initial',COALESCE(a.agginitval,''),'movingInitial',COALESCE(a.aggminitval,'')) END)::text
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
LEFT JOIN pg_aggregate a ON a.aggfnoid=p.oid
WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema';
INSERT INTO neryth_recovery_catalog
SELECT 'owner-role',r.oid||'.'||r.rolname,json_build_object('superuser',r.rolsuper,
  'inherit',r.rolinherit,'createRole',r.rolcreaterole,'createDb',r.rolcreatedb,
  'canLogin',r.rolcanlogin,'replication',r.rolreplication,'bypassRls',r.rolbypassrls)::text
FROM pg_roles r WHERE r.oid IN (
  SELECT nspowner FROM pg_namespace WHERE nspname!~'^pg_' AND nspname<>'information_schema'
  UNION SELECT c.relowner FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema'
  UNION SELECT t.typowner FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
    WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema'
  UNION SELECT p.proowner FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema'
  UNION SELECT extowner FROM pg_extension);
WITH temp_dependency_namespaces(oid) AS (
  SELECT pg_my_temp_schema()
  UNION
  SELECT toast.relnamespace FROM pg_class source
  JOIN pg_class toast ON toast.oid=source.reltoastrelid
  WHERE source.oid='pg_temp.neryth_recovery_catalog'::regclass
), temp_dependency_objects(classid,objid) AS (
  SELECT 'pg_namespace'::regclass::oid,oid FROM temp_dependency_namespaces
  UNION ALL
  SELECT 'pg_class'::regclass::oid,c.oid FROM pg_class c
  JOIN temp_dependency_namespaces n ON n.oid=c.relnamespace
  UNION ALL
  SELECT 'pg_type'::regclass::oid,t.oid FROM pg_type t
  JOIN temp_dependency_namespaces n ON n.oid=t.typnamespace
)
INSERT INTO neryth_recovery_catalog
SELECT 'object-dependency',d.classid||'.'||d.objid||'.'||d.objsubid||'.'
    ||d.refclassid||'.'||d.refobjid||'.'||d.refobjsubid||'.'||d.deptype::text,
  json_build_object('dependent',pg_describe_object(d.classid,d.objid,d.objsubid),
    'referenced',pg_describe_object(d.refclassid,d.refobjid,d.refobjsubid),
    'type',d.deptype)::text
FROM pg_depend d WHERE d.deptype<>'p'
  AND (pg_describe_object(d.classid,d.objid,d.objsubid)!~'(^| )pg_|information_schema'
    OR pg_describe_object(d.refclassid,d.refobjid,d.refobjsubid)!~'(^| )pg_|information_schema')
  AND NOT EXISTS (SELECT 1 FROM temp_dependency_objects temporary
    WHERE (temporary.classid=d.classid AND temporary.objid=d.objid)
      OR (temporary.classid=d.refclassid AND temporary.objid=d.refobjid));
INSERT INTO neryth_recovery_catalog
SELECT 'comment',d.classoid||'.'||d.objoid||'.'||d.objsubid,
  json_build_object('object',pg_describe_object(d.classoid,d.objoid,d.objsubid),
    'description',d.description)::text
FROM pg_description d
WHERE pg_describe_object(d.classoid,d.objoid,d.objsubid)!~'(^| )pg_|information_schema';
INSERT INTO neryth_recovery_catalog
SELECT 'shared-comment',d.classoid||'.'||d.objoid,
  json_build_object('object',pg_describe_object(d.classoid,d.objoid,0),
    'description',d.description)::text
FROM pg_shdescription d
WHERE pg_describe_object(d.classoid,d.objoid,0)!~'(^| )pg_|template[01]';
INSERT INTO neryth_recovery_catalog
SELECT 'security-label',s.classoid||'.'||s.objoid||'.'||s.objsubid||'.'||s.provider,
  json_build_object('object',pg_describe_object(s.classoid,s.objoid,s.objsubid),
    'provider',s.provider,'label',s.label)::text
FROM pg_seclabel s
WHERE pg_describe_object(s.classoid,s.objoid,s.objsubid)!~'(^| )pg_|information_schema';
INSERT INTO neryth_recovery_catalog
SELECT 'shared-security-label',s.classoid||'.'||s.objoid||'.'||s.provider,
  json_build_object('object',pg_describe_object(s.classoid,s.objoid,0),
    'provider',s.provider,'label',s.label)::text
FROM pg_shseclabel s
WHERE pg_describe_object(s.classoid,s.objoid,0)!~'(^| )pg_|template[01]';
INSERT INTO neryth_recovery_catalog
SELECT 'rewrite-rule',n.nspname||'.'||c.relname||'.'||r.rulename,
  json_build_object('event',r.ev_type,'enabled',r.ev_enabled,'instead',r.is_instead,
    'definition',pg_get_ruledef(r.oid,true))::text
FROM pg_rewrite r JOIN pg_class c ON c.oid=r.ev_class
JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema';
INSERT INTO neryth_recovery_catalog
SELECT 'publication',p.pubname,json_build_object('owner',p.pubowner,'allTables',p.puballtables,
  'insert',p.pubinsert,'update',p.pubupdate,'delete',p.pubdelete,'truncate',p.pubtruncate,
  'viaRoot',p.pubviaroot)::text FROM pg_publication p;
INSERT INTO neryth_recovery_catalog
SELECT 'publication-relation',p.pubname||'.'||n.nspname||'.'||c.relname,
  json_build_object('attributes',COALESCE(pr.prattrs::text,''),
    'qualifier',COALESCE(pg_get_expr(pr.prqual,pr.prrelid),''))::text
FROM pg_publication_rel pr JOIN pg_publication p ON p.oid=pr.prpubid
JOIN pg_class c ON c.oid=pr.prrelid JOIN pg_namespace n ON n.oid=c.relnamespace;
INSERT INTO neryth_recovery_catalog
SELECT 'publication-schema',p.pubname||'.'||n.nspname,'{}'
FROM pg_publication_namespace pn JOIN pg_publication p ON p.oid=pn.pnpubid
JOIN pg_namespace n ON n.oid=pn.pnnspid;
INSERT INTO neryth_recovery_catalog
SELECT 'foreign-data-wrapper',f.fdwname,json_build_object('owner',f.fdwowner,
  'handler',f.fdwhandler,'validator',f.fdwvalidator,'acl',COALESCE(f.fdwacl,'{}'::aclitem[]),
  'options',COALESCE(f.fdwoptions,'{}'::text[]))::text FROM pg_foreign_data_wrapper f;
INSERT INTO neryth_recovery_catalog
SELECT 'foreign-server',s.srvname,json_build_object('owner',s.srvowner,'fdw',s.srvfdw,
  'type',COALESCE(s.srvtype,''),'version',COALESCE(s.srvversion,''),
  'acl',COALESCE(s.srvacl,'{}'::aclitem[]),'options',COALESCE(s.srvoptions,'{}'::text[]))::text
FROM pg_foreign_server s;
INSERT INTO neryth_recovery_catalog
SELECT 'user-mapping',u.umserver||'.'||u.umuser,
  json_build_object('server',u.umserver,'user',u.umuser,
    'options',COALESCE(u.umoptions,'{}'::text[]))::text FROM pg_user_mapping u;
INSERT INTO neryth_recovery_catalog
SELECT 'foreign-table',n.nspname||'.'||c.relname,
  json_build_object('server',f.ftserver,'options',COALESCE(f.ftoptions,'{}'::text[]))::text
FROM pg_foreign_table f JOIN pg_class c ON c.oid=f.ftrelid
JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema';
INSERT INTO neryth_recovery_catalog
SELECT 'event-trigger',e.evtname,json_build_object('event',e.evtevent,'owner',e.evtowner,
  'function',e.evtfoid,'enabled',e.evtenabled,'tags',COALESCE(e.evttags,'{}'::text[]))::text
FROM pg_event_trigger e;
INSERT INTO neryth_recovery_catalog
SELECT 'extension',e.extname,json_build_object('version',e.extversion,'owner',e.extowner,
  'schema',n.nspname,'relocatable',e.extrelocatable,'config',COALESCE(e.extconfig,'{}'::oid[]),
  'condition',COALESCE(e.extcondition,'{}'::text[]))::text
FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace;
INSERT INTO neryth_recovery_catalog
SELECT 'default-acl',d.defaclrole||'.'||d.defaclnamespace||'.'||d.defaclobjtype::text,
  COALESCE(array_to_string(d.defaclacl,','),'') FROM pg_default_acl d;
INSERT INTO neryth_recovery_catalog
SELECT 'sequence-definition',n.nspname||'.'||c.relname,json_build_object('type',s.seqtypid,
  'start',s.seqstart,'increment',s.seqincrement,'max',s.seqmax,'min',s.seqmin,
  'cache',s.seqcache,'cycle',s.seqcycle)::text
FROM pg_sequence s JOIN pg_class c ON c.oid=s.seqrelid JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema';
SELECT format('INSERT INTO neryth_recovery_catalog SELECT %L,%L,json_build_object(''last_value'',last_value,''is_called'',is_called)::text FROM %I.%I',
  'sequence-state',n.nspname||'.'||c.relname,n.nspname,c.relname)
FROM pg_sequence s JOIN pg_class c ON c.oid=s.seqrelid JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname!~'^pg_' AND n.nspname<>'information_schema' ORDER BY n.nspname,c.relname \\gexec
SELECT ${prefixSql}COALESCE(json_agg(json_build_object('kind',kind,'identity',identity,'definition',definition)
  ORDER BY kind COLLATE "C",identity COLLATE "C",definition COLLATE "C"),'[]'::json)::text FROM neryth_recovery_catalog;
`;
}

function buildPrepareRecoveryContentSql(outputPrefix = '') {
  invariant(typeof outputPrefix === 'string' && !/[\r\n]/.test(outputPrefix),
    'prepare recovery content output prefix is invalid');
  const prefixSql = outputPrefix.length > 0 ? `'${outputPrefix.replaceAll("'", "''")}'||` : '';
  return `CREATE TEMP TABLE neryth_recovery_content(kind text,identity text,row_count bigint,row_digest text);
SELECT format('INSERT INTO neryth_recovery_content SELECT %L,%L,count(*),md5(COALESCE(string_agg(row_bytes,E''\\n'' ORDER BY row_bytes),'''')) FROM (SELECT to_jsonb(t)::text AS row_bytes FROM %I.%I t) rows',
  CASE WHEN c.relkind='m' THEN 'materialized-view' ELSE 'table' END,n.nspname||'.'||c.relname,n.nspname,c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE c.relkind IN ('r','p','m') AND n.nspname !~ '^pg_' AND n.nspname<>'information_schema'
ORDER BY n.nspname,c.relname \\gexec
INSERT INTO neryth_recovery_content
SELECT 'large-object','pg_largeobject',count(*),md5(COALESCE(string_agg(
  json_build_object('loid',l.loid,'page',l.pageno,'data',encode(l.data,'hex'))::text,E'\\n'
  ORDER BY l.loid,l.pageno),'')) FROM pg_largeobject l;
INSERT INTO neryth_recovery_content
SELECT 'large-object-metadata','pg_largeobject_metadata',count(*),md5(COALESCE(string_agg(
  json_build_object('oid',m.oid,'owner',m.lomowner,'acl',COALESCE(m.lomacl,'{}'::aclitem[]))::text,E'\\n'
  ORDER BY m.oid),'')) FROM pg_largeobject_metadata m;
SELECT ${prefixSql}COALESCE(json_agg(json_build_object('kind',kind,'identity',identity,'count',row_count,'rowDigest',row_digest)
  ORDER BY kind COLLATE "C",identity COLLATE "C"),'[]'::json)::text FROM neryth_recovery_content;
`;
}

function prepareRecoveryContentDigest(raw) {
  let rows;
  try { rows = JSON.parse(raw); } catch { throw new Error('prepare recovery content is invalid JSON'); }
  invariant(Array.isArray(rows) && rows.every((row) => hasExactKeys(row,
    ['kind', 'identity', 'count', 'rowDigest']) && typeof row.kind === 'string'
    && typeof row.identity === 'string' && Number.isSafeInteger(Number(row.count))
    && Number(row.count) >= 0 && /^[a-f0-9]{32}$/.test(row.rowDigest || '')),
  'prepare recovery content has invalid rows');
  const sorted = [...rows].sort((left, right) => compareUtf8Text(left.kind, right.kind)
    || compareUtf8Text(left.identity, right.identity));
  invariant(canonicalBytes(rows).equals(canonicalBytes(sorted)),
    'prepare recovery content rows are not canonical and sorted');
  return { digest: sha256(canonicalBytes({ schemaVersion: 1, rows })),
    rows: rows.reduce((sum, row) => sum + Number(row.count), 0) };
}

function prepareRecoveryCatalogDigest(raw) {
  let rows;
  try { rows = JSON.parse(raw); } catch { throw new Error('prepare recovery catalog is invalid JSON'); }
  invariant(Array.isArray(rows) && rows.every((row) => hasExactKeys(row,
    ['kind', 'identity', 'definition']) && typeof row.kind === 'string'
    && typeof row.identity === 'string' && typeof row.definition === 'string'),
  'prepare recovery catalog has invalid rows');
  const sorted = [...rows].sort((left, right) => compareUtf8Text(left.kind, right.kind)
    || compareUtf8Text(left.identity, right.identity)
    || compareUtf8Text(left.definition, right.definition));
  invariant(canonicalBytes({ schemaVersion: 1, rows }).equals(canonicalBytes({ schemaVersion: 1, rows: sorted })),
    'prepare recovery catalog rows are not canonical and sorted');
  return sha256(canonicalBytes({ schemaVersion: 1, rows }));
}

function buildPrepareOwnershipMarkerSql(targetDatabase) {
  assertTargetDatabase(targetDatabase);
  return `SELECT COALESCE(shobj_description(oid,'pg_database'),'') FROM pg_database WHERE datname='${targetDatabase}';\n`;
}

function measurePrepareRecoveryState(config, dependencies = {}) {
  if (dependencies.measurePrepareRecoveryState) {
    const observed = dependencies.measurePrepareRecoveryState(config);
    invariant(isPlainObject(observed), 'measured prepare recovery state is invalid');
    return observed;
  }
  const databaseIdentity = measureDatabaseRecoveryIdentity(config, dependencies);
  const admin = connectionForTarget(config, config.target.adminDatabase);
  const markerRaw = runPsql(admin,
    buildPrepareOwnershipMarkerSql(config.targetDatabase),
    { label: 'prepare ownership marker' }, dependencies).trim();
  invariant(/^neryth-cutover-owner:[a-f0-9]{64}$/.test(markerRaw),
    'prepare database ownership marker is absent or foreign');
  const ownershipMarker = markerRaw.slice('neryth-cutover-owner:'.length);
  const connection = connectionForTarget(config);
  const catalogRaw = runPsql(connection, buildPrepareRecoveryCatalogSql(),
    { label: 'prepare recovery full non-system catalog evidence' }, dependencies).trim();
  const catalogDigest = prepareRecoveryCatalogDigest(catalogRaw);
  const contentRaw = runPsql(connection, buildPrepareRecoveryContentSql(),
    { label: 'prepare recovery full non-system row and large-object evidence' }, dependencies)
    .trim().split(/\r?\n/).at(-1);
  const content = prepareRecoveryContentDigest(contentRaw);
  const ledger = recoveryTableSetDigest(connection,
    "schemaname='public' AND tablename='_prisma_migrations'",
    'prepare recovery migration ledger', dependencies);
  const extensionsDigest = recoveryQueryDigest(connection,
    `SELECT extname||'.'||extversion FROM pg_extension ORDER BY extname;\n`,
    'prepare recovery extension evidence', dependencies);
  const clusterRolesDigest = recoveryQueryDigest(admin,
    `SELECT rolname||'.'||rolsuper||'.'||rolinherit||'.'||rolcreaterole||'.'||rolcreatedb||'.'||rolcanlogin||'.'||rolreplication||'.'||rolbypassrls FROM pg_roles WHERE rolname IN ('${config.appRole}','${REQUIRED_TENANT_ROLE}','postgres') ORDER BY rolname;\nSELECT roleid||'.'||member||'.'||admin_option FROM pg_auth_members WHERE roleid IN (SELECT oid FROM pg_roles WHERE rolname IN ('${config.appRole}','${REQUIRED_TENANT_ROLE}')) OR member IN (SELECT oid FROM pg_roles WHERE rolname IN ('${config.appRole}','${REQUIRED_TENANT_ROLE}')) ORDER BY 1;\nSELECT 'database.'||datname||'.'||datdba||'.'||COALESCE(array_to_string(datacl,','),'') FROM pg_database WHERE datname='${config.targetDatabase}';\n`,
    'prepare recovery cluster role evidence', dependencies);
  const targetAclDigest = recoveryQueryDigest(connection,
    `SELECT 'schema.'||nspname||'.'||nspowner||'.'||COALESCE(array_to_string(nspacl,','),'') FROM pg_namespace WHERE nspname IN ('public','pgboss') UNION ALL SELECT 'relation.'||n.nspname||'.'||c.relname||'.'||c.relowner||'.'||COALESCE(array_to_string(c.relacl,','),'') FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','pgboss') UNION ALL SELECT 'function.'||n.nspname||'.'||p.proname||'.'||p.proowner||'.'||COALESCE(array_to_string(p.proacl,','),'') FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','pgboss') UNION ALL SELECT 'default.'||defaclrole||'.'||defaclnamespace||'.'||defaclobjtype::text||'.'||COALESCE(array_to_string(defaclacl,','),'') FROM pg_default_acl ORDER BY 1;\n`,
    'prepare recovery target ACL evidence', dependencies);
  const rolesDigest = sha256(canonicalBytes({ schemaVersion: 1, clusterRolesDigest, targetAclDigest }));
  const adminEvidence = {};
  const emptyDigest = sha256(Buffer.alloc(0));
  for (const table of Object.keys(CAPTURE_COLUMNS)) {
    const exists = runPsql(connection,
      `SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename='${table}';\n`,
      { label: `prepare recovery ${table} existence` }, dependencies).trim();
    invariant(['0', '1'].includes(exists), 'prepare recovery admin table identity is ambiguous');
    adminEvidence[table] = exists === '1' ? rowEvidence(connection, table, dependencies)
      : { count: 0, setDigest: emptyDigest };
  }
  const application = recoveryTableSetDigest(connection,
    "schemaname='public' AND tablename NOT IN ('_prisma_migrations','admin_users','admin_webauthn_credentials','admin_recovery_codes','admin_sessions','admin_audit_logs','god_audit_logs','platform_provider_states','platform_provider_incidents','platform_provider_signals')",
    'prepare recovery tenant/application evidence', dependencies);
  const provider = recoveryTableSetDigest(connection,
    "schemaname='public' AND tablename IN ('platform_provider_states','platform_provider_incidents','platform_provider_signals')",
    'prepare recovery provider evidence', dependencies);
  const sessions = recoveryTableSetDigest(connection,
    "schemaname='public' AND tablename='admin_sessions'",
    'prepare recovery session evidence', dependencies);
  const stagingDigest = recoveryQueryDigest(connection,
    `SELECT 'schema.'||nspname FROM pg_namespace WHERE nspname LIKE 'cutover_stage_%' UNION ALL SELECT 'relation.'||n.nspname||'.'||c.relname||'.'||c.relkind::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname LIKE 'cutover_stage_%' UNION ALL SELECT 'function.'||n.nspname||'.'||p.proname||'.'||pg_get_function_identity_arguments(p.oid) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname LIKE 'cutover_stage_%' ORDER BY 1;\n`,
    'prepare recovery staging evidence', dependencies);
  const stagingObjects = queryScalar(connection,
    `SELECT count(*) FROM pg_namespace WHERE nspname LIKE 'cutover_stage_%';`,
    'prepare recovery staging object count', dependencies);
  return { databaseIdentity, ownershipMarker, catalogDigest,
    contentDigest: content.digest, contentRows: content.rows,
    ledgerDigest: ledger.digest, extensionsDigest, rolesDigest,
    adminAggregateDigest: adminAggregateDigest(adminEvidence), adminEvidence,
    tenantApplicationDigest: application.digest, tenantApplicationRows: application.rows,
    providerDigest: provider.digest, sessionDigest: sessions.digest,
    stagingDigest, stagingObjects };
}

function runPrepareRecoveryFence({ fence, restore }) {
  invariant(typeof fence === 'function' && typeof restore === 'function',
    'prepare recovery fence authority is invalid');
  try { return fence(); } catch (error) {
    const restored = restore();
    invariant(restored === true, 'prepare recovery fence access restoration failed');
    throw error;
  }
}

function fencePrepareRecoveryDatabase(config, expectedState, dependencies = {}) {
  if (dependencies.fencePrepareRecoveryDatabase) {
    const remeasured = dependencies.fencePrepareRecoveryDatabase(config, expectedState);
    assertExactPrepareRecoveryState([expectedState], remeasured);
    return remeasured;
  }
  const connection = connectionForTarget(config);
  return runPrepareRecoveryFence({ fence: () => {
    const sql = `ALTER DATABASE ${quoteIdentifier(config.targetDatabase)} WITH ALLOW_CONNECTIONS false;
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${config.targetDatabase}' AND pid<>pg_backend_pid();
${buildPrepareRecoveryCatalogSql('NERYTH_FENCED_CATALOG:')}
${buildPrepareRecoveryContentSql('NERYTH_FENCED_CONTENT:')}`;
    const raw = runPsql(connection, sql,
      { label: 'fence and remeasure prepare recovery database' }, dependencies);
    const lines = raw.trim().split(/\r?\n/);
    const catalogLine = lines.find((line) => line.startsWith('NERYTH_FENCED_CATALOG:'));
    const contentLine = lines.find((line) => line.startsWith('NERYTH_FENCED_CONTENT:'));
    invariant(catalogLine && contentLine, 'fenced prepare recovery remeasurement is incomplete');
    invariant(prepareRecoveryCatalogDigest(catalogLine.slice('NERYTH_FENCED_CATALOG:'.length))
      === expectedState.catalogDigest,
    'fenced prepare recovery catalog changed before destructive drop');
    const content = prepareRecoveryContentDigest(contentLine.slice('NERYTH_FENCED_CONTENT:'.length));
    invariant(content.digest === expectedState.contentDigest && content.rows === expectedState.contentRows,
      'fenced prepare recovery row content changed before destructive drop');
    return expectedState;
  }, restore: () => {
    unfencePrepareRecoveryDatabase(config, dependencies);
    return true;
  } });
}

function unfencePrepareRecoveryDatabase(config, dependencies = {}) {
  const admin = connectionForTarget(config, config.target.adminDatabase);
  const restored = runPsql(admin,
    `ALTER DATABASE ${quoteIdentifier(config.targetDatabase)} WITH ALLOW_CONNECTIONS true;\nSELECT datallowconn FROM pg_database WHERE datname='${config.targetDatabase}';\n`,
    { label: 'restore prepare recovery database connections after blocked drop' }, dependencies)
    .trim().split(/\r?\n/).at(-1);
  invariant(restored === 't', 'prepare recovery database connections were not restored');
}

function buildExactAdminRecoverySql(expectedEvidence) {
  adminAggregateDigest(expectedEvidence);
  const checks = Object.entries(expectedEvidence).map(([table, expected]) => {
    const columns = CAPTURE_COLUMNS[table].map((column) => quoteIdentifier(column)).join(',');
    return `SELECT count(*),encode(digest(COALESCE(string_agg(to_jsonb(r)::text,E'\\n' ORDER BY "id"),''),'sha256'),'hex') INTO c,d FROM (SELECT ${columns} FROM ${quoteIdentifier(table)}) r; IF c<>${expected.count} OR d<>'${expected.setDigest}' THEN RAISE EXCEPTION 'ADMIN_RECOVERY_FOREIGN_STATE'; END IF;`;
  }).join(' ');
  const deletes = ['admin_sessions', 'admin_webauthn_credentials', 'admin_recovery_codes',
    'admin_audit_logs', 'god_audit_logs', 'admin_users']
    .map((table) => `DELETE FROM ${quoteIdentifier(table)};`).join('\n');
  return `BEGIN ISOLATION LEVEL SERIALIZABLE;\nLOCK TABLE "admin_sessions","admin_webauthn_credentials","admin_recovery_codes","admin_audit_logs","god_audit_logs","admin_users" IN ACCESS EXCLUSIVE MODE;\nDO $$ DECLARE c bigint; d text; BEGIN IF EXISTS(SELECT 1 FROM "admin_sessions") THEN RAISE EXCEPTION 'ADMIN_RECOVERY_FOREIGN_STATE'; END IF; ${checks} END $$;\n${deletes}\nCOMMIT;\n`;
}

function assertNoStagingRecoveryObject(count) {
  invariant(count === '0', 'foreign or unjournaled staging object blocks recovery');
  return true;
}

function queryScalar(connection, sql, label, dependencies = {}) {
  const value = runPsql(connection, `${sql}\n`, { label }, dependencies).trim();
  invariant(/^\d+$/.test(value), `${label} returned invalid evidence`);
  const number = Number(value);
  invariant(Number.isSafeInteger(number), `${label} exceeded its bound`);
  return number;
}

function exactTenantRows(connection, dependencies = {}) {
  const sql = `CREATE TEMP TABLE cutover_counts(n bigint);\nSELECT format('INSERT INTO cutover_counts SELECT count(*) FROM public.%I',tablename) FROM pg_tables WHERE schemaname='public' AND tablename NOT IN ('_prisma_migrations','admin_users','admin_webauthn_credentials','admin_recovery_codes','admin_sessions','admin_audit_logs','god_audit_logs','platform_provider_states','platform_provider_incidents','platform_provider_signals') ORDER BY tablename \\gexec\nSELECT COALESCE(sum(n),0) FROM cutover_counts;\n`;
  const lines = runPsql(connection, sql, { label: 'tenant/application zero scan' }, dependencies).trim().split(/\r?\n/);
  const value = lines.at(-1);
  invariant(/^\d+$/.test(value || ''), 'tenant/application zero scan returned invalid evidence');
  return Number(value);
}

function exactMatchingRows(connection, pattern, label, dependencies = {}) {
  invariant(/^[a-z0-9_%]+$/.test(pattern), 'table pattern is invalid');
  const sql = `CREATE TEMP TABLE cutover_matching_counts(n bigint);\nSELECT format('INSERT INTO cutover_matching_counts SELECT count(*) FROM public.%I',tablename) FROM pg_tables WHERE schemaname='public' AND tablename LIKE '${pattern}' ORDER BY tablename \\gexec\nSELECT COALESCE(sum(n),0) FROM cutover_matching_counts;\n`;
  const lines = runPsql(connection, sql, { label }, dependencies).trim().split(/\r?\n/);
  const value = lines.at(-1);
  invariant(/^\d+$/.test(value || ''), `${label} returned invalid evidence`);
  return Number(value);
}

function buildRoleEvidenceSql(config) {
  invariant(isPlainObject(config) && /^[a-z_][a-z0-9_]{0,62}$/.test(config.appRole)
    && config.appRole !== 'postgres' && !config.appRole.startsWith('pg_')
    && Array.isArray(config.allowedFunctionSignatures), 'role evidence configuration is invalid');
  const publicRevoked = `NOT EXISTS(SELECT 1 FROM pg_namespace n CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a WHERE n.nspname='public' AND a.grantee=0 AND a.privilege_type IN ('CREATE','USAGE'))`;
  const allowedFunctions = config.allowedFunctionSignatures.length === 0 ? 'ARRAY[]::text[]'
    : `ARRAY[${config.allowedFunctionSignatures.map((signature) => `'${signature}'`).join(',')}]::text[]`;
  return `WITH RECURSIVE role_memberships(role_oid) AS (
  SELECT oid FROM pg_roles WHERE rolname='${config.appRole}'
  UNION SELECT m.roleid FROM pg_auth_members m JOIN role_memberships x ON m.member=x.role_oid
), app_role AS (
  SELECT oid FROM pg_roles WHERE rolname='${config.appRole}'
), membership_edge AS (
  SELECT count(*)=1 AND COALESCE(bool_and(NOT m.admin_option AND m.inherit_option
      AND member_role.rolname='${config.appRole}' AND granted_role.rolname='${REQUIRED_TENANT_ROLE}'),false) ok
  FROM pg_auth_members m JOIN pg_roles member_role ON member_role.oid=m.member
    JOIN pg_roles granted_role ON granted_role.oid=m.roleid
  WHERE m.member IN (SELECT role_oid FROM role_memberships)
), role_safety AS (
  SELECT count(*)=2 AND bool_and(r.rolname IN ('${config.appRole}','${REQUIRED_TENANT_ROLE}'))
    AND count(*) FILTER (WHERE r.rolname='${config.appRole}')=1
    AND count(*) FILTER (WHERE r.rolname='${REQUIRED_TENANT_ROLE}')=1
    AND (SELECT ok FROM membership_edge)
    AND COALESCE(bool_and(NOT r.rolsuper AND NOT r.rolcreatedb AND NOT r.rolcreaterole
      AND NOT r.rolreplication AND NOT r.rolbypassrls
      AND (r.rolname='${config.appRole}')=r.rolcanlogin
      AND (r.rolname='${config.appRole}')=r.rolinherit
      AND r.rolname<>'postgres' AND r.rolname!~'^pg_'),false) ok
  FROM pg_roles r JOIN role_memberships m ON m.role_oid=r.oid
), non_system_namespaces AS (
  SELECT oid,nspname,nspowner,nspacl FROM pg_namespace
  WHERE nspname NOT IN ('pg_catalog','information_schema')
    AND nspname NOT LIKE 'pg_toast%' AND nspname NOT LIKE 'pg_temp%'
), owned_objects AS (
  SELECT datdba owner FROM pg_database WHERE datname=current_database()
  UNION ALL SELECT nspowner FROM non_system_namespaces
  UNION ALL SELECT c.relowner FROM pg_class c JOIN non_system_namespaces n ON n.oid=c.relnamespace
  UNION ALL SELECT p.proowner FROM pg_proc p JOIN non_system_namespaces n ON n.oid=p.pronamespace
  UNION ALL SELECT t.typowner FROM pg_type t JOIN non_system_namespaces n ON n.oid=t.typnamespace
), ownership AS (
  SELECT NOT EXISTS(SELECT 1 FROM owned_objects o JOIN role_memberships m ON m.role_oid=o.owner) ok
), database_acl AS (
  SELECT NOT has_database_privilege('${config.appRole}',current_database(),'CONNECT')
    AND NOT has_database_privilege('${config.appRole}',current_database(),'CREATE')
    AND NOT has_database_privilege('${config.appRole}',current_database(),'TEMPORARY')
    AND NOT EXISTS(SELECT 1 FROM pg_database d
      CROSS JOIN LATERAL aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) a
      WHERE d.datname=current_database()
        AND (a.grantee<>d.datdba OR a.grantor<>d.datdba OR a.is_grantable)) ok
), schema_acl AS (
  SELECT NOT EXISTS(SELECT 1 FROM non_system_namespaces n CROSS JOIN app_role ar
      CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a
      WHERE a.grantor<>n.nspowner OR a.is_grantable
        OR a.grantee NOT IN (n.nspowner,ar.oid)
        OR (a.grantee=ar.oid AND NOT (
          (n.nspname='public' AND a.privilege_type='USAGE')
          OR (n.nspname='pgboss' AND a.privilege_type IN ('USAGE','CREATE')))))
    AND NOT EXISTS(SELECT 1 FROM non_system_namespaces n WHERE
      (n.nspname='public' AND (NOT has_schema_privilege('${config.appRole}',n.oid,'USAGE')
        OR has_schema_privilege('${config.appRole}',n.oid,'CREATE')))
      OR (n.nspname='pgboss' AND (NOT has_schema_privilege('${config.appRole}',n.oid,'USAGE')
        OR NOT has_schema_privilege('${config.appRole}',n.oid,'CREATE')))
      OR (n.nspname NOT IN ('public','pgboss') AND
        (has_schema_privilege('${config.appRole}',n.oid,'USAGE') OR has_schema_privilege('${config.appRole}',n.oid,'CREATE')))) ok
), relation_acl AS (
  SELECT NOT EXISTS(SELECT 1 FROM pg_class c JOIN non_system_namespaces n ON n.oid=c.relnamespace
      CROSS JOIN app_role ar CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,
        acldefault(CASE WHEN c.relkind='S' THEN 'S'::"char" ELSE 'r'::"char" END,c.relowner))) a
      WHERE a.grantor<>c.relowner OR a.is_grantable
        OR a.grantee NOT IN (c.relowner,ar.oid)
        OR (a.grantee=ar.oid AND NOT (n.nspname IN ('public','pgboss') AND (
          (c.relkind IN ('r','p','v','m','f') AND a.privilege_type IN ('SELECT','INSERT','UPDATE','DELETE'))
          OR (c.relkind='S' AND a.privilege_type IN ('USAGE','SELECT','UPDATE'))))))
    AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN non_system_namespaces n ON n.oid=c.relnamespace
      WHERE n.nspname IN ('public','pgboss') AND c.relkind IN ('r','p','v','m','f')
        AND (NOT has_table_privilege('${config.appRole}',c.oid,'SELECT')
          OR NOT has_table_privilege('${config.appRole}',c.oid,'INSERT')
          OR NOT has_table_privilege('${config.appRole}',c.oid,'UPDATE')
          OR NOT has_table_privilege('${config.appRole}',c.oid,'DELETE')
          OR has_table_privilege('${config.appRole}',c.oid,'TRUNCATE')
          OR has_table_privilege('${config.appRole}',c.oid,'REFERENCES')
          OR has_table_privilege('${config.appRole}',c.oid,'TRIGGER')))
    AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN non_system_namespaces n ON n.oid=c.relnamespace
      WHERE n.nspname IN ('public','pgboss') AND c.relkind='S'
        AND (NOT has_sequence_privilege('${config.appRole}',c.oid,'USAGE')
          OR NOT has_sequence_privilege('${config.appRole}',c.oid,'SELECT')
          OR NOT has_sequence_privilege('${config.appRole}',c.oid,'UPDATE')))
    AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN non_system_namespaces n ON n.oid=c.relnamespace
      WHERE n.nspname NOT IN ('public','pgboss') AND (
        (c.relkind IN ('r','p','v','m','f') AND (has_table_privilege('${config.appRole}',c.oid,'SELECT')
          OR has_table_privilege('${config.appRole}',c.oid,'INSERT') OR has_table_privilege('${config.appRole}',c.oid,'UPDATE')
          OR has_table_privilege('${config.appRole}',c.oid,'DELETE') OR has_table_privilege('${config.appRole}',c.oid,'TRUNCATE')
          OR has_table_privilege('${config.appRole}',c.oid,'REFERENCES') OR has_table_privilege('${config.appRole}',c.oid,'TRIGGER')))
        OR (c.relkind='S' AND (has_sequence_privilege('${config.appRole}',c.oid,'USAGE')
          OR has_sequence_privilege('${config.appRole}',c.oid,'SELECT') OR has_sequence_privilege('${config.appRole}',c.oid,'UPDATE')))))
    AND NOT EXISTS(SELECT 1 FROM pg_attribute at JOIN pg_class c ON c.oid=at.attrelid
      JOIN non_system_namespaces n ON n.oid=c.relnamespace
      CROSS JOIN LATERAL aclexplode(at.attacl) a
      WHERE at.attnum>0 AND NOT at.attisdropped
        AND (a.grantee<>c.relowner OR a.grantor<>c.relowner OR a.is_grantable)) ok
), function_acl AS (
  SELECT NOT EXISTS(SELECT 1 FROM pg_proc p JOIN non_system_namespaces n ON n.oid=p.pronamespace
      CROSS JOIN app_role ar CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
      WHERE a.grantor<>p.proowner OR a.is_grantable
        OR a.grantee NOT IN (p.proowner,ar.oid)
        OR (a.grantee=ar.oid AND NOT (a.privilege_type='EXECUTE'
          AND (n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')')=ANY(${allowedFunctions}))))
    AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN non_system_namespaces n ON n.oid=p.pronamespace
      WHERE has_function_privilege('${config.appRole}',p.oid,'EXECUTE')
        AND (n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')')<>ALL(${allowedFunctions}))
    AND NOT EXISTS(SELECT 1 FROM unnest(${allowedFunctions}) signature
      WHERE to_regprocedure(signature) IS NULL
        OR NOT has_function_privilege('${config.appRole}',to_regprocedure(signature),'EXECUTE')) ok
), type_acl AS (
  SELECT NOT EXISTS(SELECT 1 FROM pg_type t JOIN non_system_namespaces n ON n.oid=t.typnamespace
      CROSS JOIN app_role ar CROSS JOIN LATERAL aclexplode(COALESCE(t.typacl,acldefault('T',t.typowner))) a
      WHERE t.typrelid=0 AND t.typelem=0 AND t.typisdefined
        AND (a.grantor<>t.typowner OR a.is_grantable
          OR a.grantee NOT IN (t.typowner,ar.oid)
          OR (a.grantee=ar.oid AND NOT (n.nspname IN ('public','pgboss') AND a.privilege_type='USAGE'))))
    AND NOT EXISTS(SELECT 1 FROM pg_type t JOIN non_system_namespaces n ON n.oid=t.typnamespace
      WHERE t.typrelid=0 AND t.typelem=0 AND t.typisdefined AND (
        (n.nspname IN ('public','pgboss') AND NOT has_type_privilege('${config.appRole}',t.oid,'USAGE'))
        OR (n.nspname NOT IN ('public','pgboss') AND has_type_privilege('${config.appRole}',t.oid,'USAGE')))) ok
), default_acl AS (
  SELECT NOT EXISTS(SELECT 1 FROM pg_default_acl d CROSS JOIN app_role ar
      CROSS JOIN LATERAL aclexplode(d.defaclacl) a
      LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace
      WHERE d.defaclrole NOT IN ((SELECT oid FROM pg_roles WHERE rolname='postgres'),ar.oid)
        OR a.grantor<>d.defaclrole OR a.is_grantable
        OR (a.grantee<>d.defaclrole AND NOT (d.defaclrole=(SELECT oid FROM pg_roles WHERE rolname='postgres')
          AND a.grantee=ar.oid AND n.nspname IN ('public','pgboss') AND (
            (d.defaclobjtype='r' AND a.privilege_type IN ('SELECT','INSERT','UPDATE','DELETE'))
            OR (d.defaclobjtype='S' AND a.privilege_type IN ('USAGE','SELECT','UPDATE'))
            OR (d.defaclobjtype='T' AND a.privilege_type='USAGE')))))
    AND NOT EXISTS(SELECT 1 FROM (VALUES
        ('r','SELECT'),('r','INSERT'),('r','UPDATE'),('r','DELETE'),
        ('S','USAGE'),('S','SELECT'),('S','UPDATE'),('T','USAGE')) expected(objtype,privilege)
      CROSS JOIN (VALUES ('public'),('pgboss')) wanted_schema(nspname)
      WHERE NOT EXISTS(SELECT 1 FROM pg_default_acl d JOIN pg_namespace n ON n.oid=d.defaclnamespace
        CROSS JOIN app_role ar CROSS JOIN LATERAL aclexplode(d.defaclacl) a
        WHERE d.defaclrole=(SELECT oid FROM pg_roles WHERE rolname='postgres')
          AND n.nspname=wanted_schema.nspname AND d.defaclobjtype::text=expected.objtype
          AND a.grantee=ar.oid AND a.privilege_type=expected.privilege AND NOT a.is_grantable))
    AND NOT EXISTS(SELECT 1 FROM (VALUES
        ('postgres','f'),('postgres','T'),
        ('${config.appRole}','f'),('${config.appRole}','T')) required(role_name,objtype)
      WHERE NOT EXISTS(SELECT 1 FROM pg_default_acl d JOIN pg_roles r ON r.oid=d.defaclrole
        WHERE r.rolname=required.role_name AND d.defaclnamespace=0
          AND d.defaclobjtype::text=required.objtype)) ok
), exact_acl AS (
  SELECT d.ok AND s.ok AND r.ok AND f.ok AND t.ok AND a.ok ok
  FROM database_acl d CROSS JOIN schema_acl s CROSS JOIN relation_acl r
    CROSS JOIN function_acl f CROSS JOIN type_acl t CROSS JOIN default_acl a
), acl_digest AS (
  SELECT encode(digest(COALESCE(string_agg(x,E'\\n' ORDER BY x),''),'sha256'),'hex') value FROM (
    SELECT 'membership.'||r.rolname x FROM role_memberships m JOIN pg_roles r ON r.oid=m.role_oid
    UNION ALL SELECT 'membership-edge.'||member_role.rolname||'.'||granted_role.rolname||'.'||m.admin_option||'.'||m.inherit_option||'.'||m.set_option||'.'||m.grantor
      FROM pg_auth_members m JOIN pg_roles member_role ON member_role.oid=m.member
      JOIN pg_roles granted_role ON granted_role.oid=m.roleid WHERE m.member IN (SELECT role_oid FROM role_memberships)
    UNION ALL SELECT 'db.'||datname||'.'||datdba||'.'||COALESCE(datacl::text,'') FROM pg_database WHERE datname=current_database()
    UNION ALL SELECT 'schema.'||nspname||'.'||nspowner||'.'||COALESCE(nspacl::text,'') FROM non_system_namespaces
    UNION ALL SELECT 'class.'||n.nspname||'.'||c.oid||'.'||c.relowner||'.'||COALESCE(c.relacl::text,'') FROM pg_class c JOIN non_system_namespaces n ON n.oid=c.relnamespace
    UNION ALL SELECT 'column.'||n.nspname||'.'||c.oid||'.'||at.attnum||'.'||COALESCE(at.attacl::text,'') FROM pg_attribute at JOIN pg_class c ON c.oid=at.attrelid JOIN non_system_namespaces n ON n.oid=c.relnamespace WHERE at.attnum>0 AND NOT at.attisdropped
    UNION ALL SELECT 'proc.'||n.nspname||'.'||p.oid||'.'||p.proowner||'.'||COALESCE(p.proacl::text,'') FROM pg_proc p JOIN non_system_namespaces n ON n.oid=p.pronamespace
    UNION ALL SELECT 'type.'||n.nspname||'.'||t.oid||'.'||t.typowner||'.'||COALESCE(t.typacl::text,'') FROM pg_type t JOIN non_system_namespaces n ON n.oid=t.typnamespace WHERE t.typrelid=0 AND t.typelem=0 AND t.typisdefined
    UNION ALL SELECT 'default.'||d.defaclrole||'.'||d.defaclnamespace||'.'||d.defaclobjtype::text||'.'||COALESCE(d.defaclacl::text,'') FROM pg_default_acl d
  ) q
) SELECT json_build_object('leastPrivilege',s.ok AND o.ok AND a.ok,
  'publicSchemaRevoked',${publicRevoked},
  'connectRevoked',NOT has_database_privilege('${config.appRole}',current_database(),'CONNECT'),
  'writersBlocked',NOT has_database_privilege('${config.appRole}',current_database(),'CONNECT')
    AND NOT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND usename='${config.appRole}'),
  'recursiveMembershipSafe',s.ok,'noUnexpectedOwnership',o.ok,'exactAclAllowlist',a.ok,
  'pgbossProvisioned',to_regnamespace('pgboss') IS NOT NULL,'privilegeDigest',d.value)::text
FROM role_safety s CROSS JOIN ownership o CROSS JOIN exact_acl a CROSS JOIN acl_digest d;\n`;
}

function validateRoleEvidence(value) {
  invariant(hasExactKeys(value, ROLE_EVIDENCE_KEYS), 'role and privilege evidence must have exact keys');
  invariant(value.leastPrivilege === true && value.publicSchemaRevoked === true
    && value.connectRevoked === true && value.writersBlocked === true
    && value.recursiveMembershipSafe === true && value.noUnexpectedOwnership === true
    && value.exactAclAllowlist === true && value.pgbossProvisioned === true
    && HEX64.test(value.privilegeDigest || ''),
  'role membership, ownership or exact ACL privilege evidence is unsafe');
  return value;
}

function roleEvidence(connection, config, dependencies = {}) {
  let value;
  try {
    value = JSON.parse(runPsql(connection, buildRoleEvidenceSql(config),
      { label: 'role and privilege evidence' }, dependencies).trim());
  } catch { throw new Error('role and privilege evidence is invalid'); }
  return validateRoleEvidence(value);
}

function provisionApplicationAcl(config, dependencies = {}) {
  const connection = connectionForTarget(config);
  const functionGrants = config.allowedFunctionSignatures
    .map((signature) => `GRANT EXECUTE ON FUNCTION ${signature} TO ${quoteIdentifier(config.appRole)};`)
    .join('\n');
  runPsql(connection, `REVOKE ALL ON DATABASE ${quoteIdentifier(config.targetDatabase)} FROM PUBLIC;\nREVOKE ALL ON DATABASE ${quoteIdentifier(config.targetDatabase)} FROM ${quoteIdentifier(config.appRole)};\nREVOKE ALL ON SCHEMA public FROM PUBLIC;\nREVOKE ALL ON SCHEMA public FROM ${quoteIdentifier(config.appRole)};\nGRANT USAGE ON SCHEMA public TO ${quoteIdentifier(config.appRole)};\nREVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM PUBLIC;\nREVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM ${quoteIdentifier(config.appRole)};\nGRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ${quoteIdentifier(config.appRole)};\nREVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;\nREVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM ${quoteIdentifier(config.appRole)};\nGRANT USAGE,SELECT,UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${quoteIdentifier(config.appRole)};\nREVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;\nREVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public FROM ${quoteIdentifier(config.appRole)};\nCREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION postgres;\nREVOKE ALL ON SCHEMA pgboss FROM PUBLIC;\nREVOKE ALL ON SCHEMA pgboss FROM ${quoteIdentifier(config.appRole)};\nGRANT USAGE,CREATE ON SCHEMA pgboss TO ${quoteIdentifier(config.appRole)};\nREVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA pgboss FROM PUBLIC;\nGRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA pgboss TO ${quoteIdentifier(config.appRole)};\nREVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA pgboss FROM PUBLIC;\nGRANT USAGE,SELECT,UPDATE ON ALL SEQUENCES IN SCHEMA pgboss TO ${quoteIdentifier(config.appRole)};\nREVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA pgboss FROM PUBLIC;\nREVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA pgboss FROM ${quoteIdentifier(config.appRole)};\nSELECT format('REVOKE ALL PRIVILEGES ON TYPE %I.%I FROM PUBLIC, %I; GRANT USAGE ON TYPE %I.%I TO %I;',n.nspname,t.typname,'${config.appRole}',n.nspname,t.typname,'${config.appRole}') FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname IN ('public','pgboss') AND t.typrelid=0 AND t.typelem=0 AND t.typisdefined ORDER BY n.nspname,t.typname \\gexec\nALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;\nALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE USAGE ON TYPES FROM PUBLIC;\nALTER DEFAULT PRIVILEGES FOR ROLE ${quoteIdentifier(config.appRole)} REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;\nALTER DEFAULT PRIVILEGES FOR ROLE ${quoteIdentifier(config.appRole)} REVOKE USAGE ON TYPES FROM PUBLIC;\nALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC;\nALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT,INSERT,UPDATE,DELETE ON TABLES TO ${quoteIdentifier(config.appRole)};\nALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC;\nALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT USAGE,SELECT,UPDATE ON SEQUENCES TO ${quoteIdentifier(config.appRole)};\nALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT USAGE ON TYPES TO ${quoteIdentifier(config.appRole)};\nALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA pgboss REVOKE ALL ON TABLES FROM PUBLIC;\nALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA pgboss GRANT SELECT,INSERT,UPDATE,DELETE ON TABLES TO ${quoteIdentifier(config.appRole)};\nALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA pgboss REVOKE ALL ON SEQUENCES FROM PUBLIC;\nALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA pgboss GRANT USAGE,SELECT,UPDATE ON SEQUENCES TO ${quoteIdentifier(config.appRole)};\nALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA pgboss GRANT USAGE ON TYPES TO ${quoteIdentifier(config.appRole)};\n`,
  { label: 'exact least-privilege application ACL provisioning' }, dependencies);
  if (functionGrants.length > 0) {
    runPsql(connection, `${functionGrants}\n`,
      { label: 'exact application function allowlist provisioning' }, dependencies);
  }
}

function redisEmpty(config, dependencies = {}) {
  const password = readSecretText(config.redis.passwordPath);
  const output = fixedSpawn(REDIS_CLI_PATH, ['--no-auth-warning', '--raw', '-h', config.redis.host,
    '-p', String(config.redis.port), '--user', config.redis.user, 'DBSIZE'],
  { env: { REDISCLI_AUTH: password }, label: 'fresh Redis evidence', timeout: 10000, maxBuffer: 1024 }, dependencies).trim();
  invariant(/^\d+$/.test(output), 'fresh Redis evidence is invalid');
  return Number(output) === 0;
}

function pgbossRunnableCount(connection, dependencies = {}) {
  const sql = `CREATE TEMP TABLE cutover_pgboss_count(n bigint);\nSELECT 'INSERT INTO cutover_pgboss_count SELECT count(*) FROM pgboss.job WHERE state IN (''created'',''retry'',''active'')' WHERE to_regclass('pgboss.job') IS NOT NULL \\gexec\nSELECT COALESCE(sum(n),0) FROM cutover_pgboss_count;\n`;
  const lines = runPsql(connection, sql, { label: 'pg-boss runnable evidence' }, dependencies).trim().split(/\r?\n/);
  const value = lines.at(-1);
  invariant(/^\d+$/.test(value || ''), 'pg-boss runnable evidence is invalid');
  return Number(value);
}

function verifyUploadsEmpty(config) {
  const stat = fs.lstatSync(config.uploadsPath);
  invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === 0 && (stat.mode & 0o077) === 0,
    'candidate uploads directory is unsafe');
  invariant(fs.readdirSync(config.uploadsPath).length === 0, 'candidate uploads directory is not empty');
  return sha256(canonicalBytes({ schemaVersion: 1, pathDigest: sha256(Buffer.from(config.uploadsPath)), empty: true }));
}

function verifyTarget(config, releaseSha, manifest, journalBinding, signaturePath, dependencies = {}) {
  const hostinger = verifySignedFile(modeReceiptPath('capture-hostinger')).value;
  const datahost = verifySignedFile(modeReceiptPath('capture-datahost')).value;
  const prepared = verifySignedFile(modeReceiptPath('prepare-target')).value;
  const assembledSigned = verifySignedFile(modeReceiptPath('assemble-target'));
  const assembled = assembledSigned.value;
  // Final receipt authority is live source evidence, not a stale capture receipt.
  reattestCapturedSources(config, hostinger, datahost, dependencies);
  const runtimeSigned = verifyRuntimeAcceptanceFiles({
    releaseSha, targetDatabase: config.targetDatabase,
    targetContext: assembledSigned,
  });
  const runtime = runtimeSigned.runtime;
  const connection = connectionForTarget(config);
  const tables = {
    adminUsers: rowEvidence(connection, 'admin_users', dependencies),
    webauthn: rowEvidence(connection, 'admin_webauthn_credentials', dependencies),
    recoveryCodes: rowEvidence(connection, 'admin_recovery_codes', dependencies),
    adminAuditLogs: rowEvidence(connection, 'admin_audit_logs', dependencies),
    godAuditLogs: rowEvidence(connection, 'god_audit_logs', dependencies),
  };
  const sourceHostinger = {
    identity: 'hostinger-existing-postgresql16-v1', clusterIdentityDigest: hostinger.clusterIdentityDigest,
    releaseSha, schemaDigest: hostinger.schemaDigest, freezeEvidenceDigest: hostinger.freezeEvidenceDigest,
    adminUsers: hostinger.evidence.admin_users, webauthn: hostinger.evidence.admin_webauthn_credentials,
    recoveryCodes: hostinger.evidence.admin_recovery_codes, adminAuditLogs: hostinger.evidence.admin_audit_logs,
    godAuditLogs: hostinger.evidence.god_audit_logs,
  };
  const datahostParity = { identity: 'datahost-rollback-postgresql16-v1',
    clusterIdentityDigest: datahost.clusterIdentityDigest, releaseSha,
    schemaDigest: datahost.schemaDigest, freezeEvidenceDigest: datahost.freezeEvidenceDigest,
    adminUsers: datahost.evidence.admin_users,
    webauthn: datahost.evidence.admin_webauthn_credentials };
  invariant(JSON.stringify(assembled.evidence.admin_users) === JSON.stringify(sourceHostinger.adminUsers),
    'assembled admin evidence changed');
  const ledger = ledgerEvidence(connection, manifest, dependencies);
  const currentSchema = schemaDigest(connection, dependencies);
  const extensions = runPsql(connection, `SELECT string_agg(extname,',' ORDER BY extname) FROM pg_extension WHERE extname IN ('btree_gist','pgcrypto','plpgsql','vector');\n`,
    { label: 'extension evidence' }, dependencies).trim().split(',');
  invariant(JSON.stringify(extensions) === JSON.stringify(REQUIRED_EXTENSIONS), 'required extension set is incomplete');
  const orphans = {
    webauthn: queryScalar(connection, `SELECT count(*) FROM "admin_webauthn_credentials" w LEFT JOIN "admin_users" a ON a.id=w."adminUserId" WHERE a.id IS NULL;`, 'WebAuthn orphan evidence', dependencies),
    recoveryCodes: queryScalar(connection, `SELECT count(*) FROM "admin_recovery_codes" r LEFT JOIN "admin_users" a ON a.id=r."adminUserId" WHERE a.id IS NULL;`, 'recovery-code orphan evidence', dependencies),
    adminAuditLogs: queryScalar(connection, `SELECT count(*) FROM "admin_audit_logs" l LEFT JOIN "admin_users" a ON a.id=l."adminUserId" WHERE a.id IS NULL;`, 'admin-audit orphan evidence', dependencies),
    godAuditLogs: queryScalar(connection, `SELECT count(*) FROM "god_audit_logs" l LEFT JOIN "admin_users" a ON a.id=l."adminUserId" WHERE a.id IS NULL;`, 'god-audit orphan evidence', dependencies),
  };
  const providerRaw = runPsql(connection, `SELECT json_build_object('transferRows',0,'stateRows',(SELECT count(*) FROM "platform_provider_states"),'senderDisabled',COALESCE((SELECT bool_and("senderDisabled") FROM "platform_provider_states"),false),'monitorReady',COALESCE((SELECT bool_or("monitorReady") FROM "platform_provider_states"),true),'activeIncidentRows',(SELECT count(*) FROM "platform_provider_states" WHERE "activeIncidentId" IS NOT NULL),'incidentRows',(SELECT count(*) FROM "platform_provider_incidents"),'signalRows',(SELECT count(*) FROM "platform_provider_signals"))::text;\n`,
    { label: 'fresh provider evidence' }, dependencies).trim();
  let provider; try { provider = JSON.parse(providerRaw); } catch { throw new Error('fresh provider evidence is invalid'); }
  const zeros = {
    adminSessionsTotal: queryScalar(connection, `SELECT count(*) FROM "admin_sessions";`, 'admin session total', dependencies),
    adminSessionsActive: queryScalar(connection, `SELECT count(*) FROM "admin_sessions" WHERE "revokedAt" IS NULL AND "idleExpiresAt">now() AND "absoluteExpiresAt">now();`, 'active admin session total', dependencies),
    companies: queryScalar(connection, `SELECT count(*) FROM companies;`, 'company zero evidence', dependencies),
    users: queryScalar(connection, `SELECT count(*) FROM users;`, 'user zero evidence', dependencies),
    facilities: queryScalar(connection, `SELECT count(*) FROM facilities;`, 'facility zero evidence', dependencies),
    tenantRows: exactTenantRows(connection, dependencies),
    documents: queryScalar(connection, `SELECT count(*) FROM documents;`, 'document zero evidence', dependencies),
    embeddings: queryScalar(connection, `SELECT count(*) FROM document_embeddings;`, 'embedding zero evidence', dependencies),
    ragRows: exactMatchingRows(connection, 'system_kb_%', 'RAG zero evidence', dependencies),
    mobileSequenceRows: exactMatchingRows(connection, 'mobile_%', 'mobile sequence zero evidence', dependencies),
  };
  const pgbossRunnable = pgbossRunnableCount(connection, dependencies);
  const redisIsEmpty = redisEmpty(config, dependencies);
  const uploadsPolicyDigest = verifyUploadsEmpty(config);
  for (const value of Object.values(orphans)) invariant(value === 0, 'orphan evidence is nonzero before CONNECT grant');
  for (const value of Object.values(zeros)) invariant(value === 0, 'zero-data evidence is nonzero before CONNECT grant');
  invariant(provider.transferRows === 0 && provider.stateRows === 1 && provider.senderDisabled === true
    && provider.monitorReady === false && provider.activeIncidentRows === 0 && provider.incidentRows === 0
    && provider.signalRows === 0,
  'provider state is not fail closed before final receipt');
  invariant(pgbossRunnable === 0 && redisIsEmpty, 'queue state is not empty before final receipt');
  invariant(ledger.failedRows === 0 && ledger.rolledBackRows === 0 && ledger.duplicateRows === 0
    && ledger.extraRows === 0 && ledger.missingRows === 0, 'migration ledger is invalid before CONNECT grant');
  invariant(JSON.stringify(tables.adminUsers) === JSON.stringify(sourceHostinger.adminUsers)
    && JSON.stringify(tables.webauthn) === JSON.stringify(sourceHostinger.webauthn)
    && JSON.stringify(tables.recoveryCodes) === JSON.stringify(sourceHostinger.recoveryCodes)
    && JSON.stringify(tables.adminAuditLogs) === JSON.stringify(sourceHostinger.adminAuditLogs)
    && JSON.stringify(tables.godAuditLogs) === JSON.stringify(sourceHostinger.godAuditLogs),
  'target admin evidence changed before final receipt');
  const connectBefore = queryScalar(connection,
    `SELECT has_database_privilege('${config.appRole}',current_database(),'CONNECT')::int;`,
    'pre-verification CONNECT evidence', dependencies);
  invariant(connectBefore === 0, 'application CONNECT was granted before verification completed');
  const rolesRaw = roleEvidence(connection, config, dependencies);
  const roles = { applicationRole: config.appRole, ownerRole: 'postgres', ...rolesRaw };
  validateRoleEvidence(rolesRaw);
  const writerRaw = runPsql(connection, `SELECT json_build_object('appConnect',has_database_privilege('${config.appRole}',current_database(),'CONNECT'),'activeWriterSessions',(SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND usename='${config.appRole}'))::text;\n`,
    { label: 'target writer-block evidence' }, dependencies).trim();
  let writerEvidence;
  try { writerEvidence = JSON.parse(writerRaw); } catch { throw new Error('target writer-block evidence is invalid'); }
  const writersBlocked = writerEvidence.appConnect === false && writerEvidence.activeWriterSessions === 0;
  invariant(writersBlocked,
    'target writers are not blocked before final receipt');
  reattestCapturedSources(config, hostinger, datahost, dependencies);
  const receipt = {
    schemaVersion: 1, kind: RECEIPT_KIND, releaseSha, mode: 'verify-target', completedAt: utcNow(),
    source: { hostinger: sourceHostinger, datahostParity },
    target: { identity: 'hostinger-fresh-postgresql16-v1',
      clusterIdentityDigest: clusterIdentityDigest(connection, dependencies), databaseName: config.targetDatabase },
    migration: { manifestDigest: manifest.digest, ...ledger,
      secondDeploySchemaDigest: prepared.migration.secondDeploySchemaDigest,
      secondDeployLedgerDigest: prepared.migration.secondDeployLedgerDigest,
      backendImageId: prepared.migration.backendImageId,
      backendImageDigest: prepared.migration.backendImageDigest,
      daemonDigest: prepared.migration.daemonDigest },
    database: { digest: sha256(canonicalBytes({ schemaVersion: 1, tables, provider, zeros })) },
    schema: { digest: currentSchema },
    extensions: { digest: sha256(canonicalBytes({ schemaVersion: 1, required: extensions })), required: extensions },
    tables,
    auditAuthority: { source: 'HOSTINGER_EXACT', adminAuditLogs: sourceHostinger.adminAuditLogs,
      godAuditLogs: sourceHostinger.godAuditLogs, datahostRowsImported: 0 },
    orphans,
    roles,
    provider,
    zeros,
    queues: { bullRunnable: redisIsEmpty ? 0 : 1, pgbossRunnable, redisEmpty: redisIsEmpty },
    uploads: { empty: true, policyDigest: uploadsPolicyDigest },
    journal: { phase: 'verified', cleanupStatus: 'VERIFIED', pendingObjects: 0, ...journalBinding },
    runtime,
    firstTargetWrite: { state: writersBlocked ? 'WRITERS_BLOCKED' : 'UNSAFE', appConnect: writerEvidence.appConnect,
      activeWriterSessions: writerEvidence.activeWriterSessions, dnsOnlyRollbackAllowed: writersBlocked,
      evidenceDigest: sha256(canonicalBytes({ schemaVersion: 1, ...writerEvidence })) },
    artifacts: [...hostinger.artifacts, { kind: 'runtime-acceptance', path: RUNTIME_ACCEPTANCE_PATH,
      sha256: sha256(runtimeSigned.bytes), bytes: runtimeSigned.bytes.length },
    { kind: 'runtime-acceptance-signature', path: RUNTIME_ACCEPTANCE_SIGNATURE_PATH,
      sha256: sha256(runtimeSigned.signatureBytes), bytes: runtimeSigned.signatureBytes.length },
    ...runtimeSigned.value.artifacts.map((artifact, index) => ({ kind: RUNTIME_ARTIFACT_SPEC[index].receiptKind,
      path: artifact.path, sha256: artifact.sha256, bytes: artifact.bytes })),
    { kind: 'verified-journal', ...journalBinding }],
    signing: { principal: SIGNING_PRINCIPAL, namespace: SIGNING_NAMESPACE, signaturePath },
  };
  return receipt;
}

function controlArguments(argv) {
  invariant(argv.length >= 4 && argv[0] === '--control' && MODES.includes(argv[1])
    && argv[2] === '--expected-sha' && HEX40.test(argv[3]), 'control arguments are invalid');
  const parsed = { mode: argv[1], expectedSha: argv[3], target: null, applyToken: null };
  for (let index = 4; index < argv.length; index += 2) {
    invariant(index + 1 < argv.length, 'control arguments are incomplete');
    if (argv[index] === '--target' && parsed.target === null) parsed.target = argv[index + 1];
    else if (argv[index] === '--apply' && parsed.applyToken === null) parsed.applyToken = argv[index + 1];
    else throw new Error('control arguments are invalid');
  }
  if (['capture-hostinger', 'capture-datahost'].includes(parsed.mode)) invariant(parsed.target === null, 'capture modes do not accept a target');
  else assertTargetDatabase(parsed.target || '');
  if (parsed.applyToken !== null) invariant(HEX64.test(parsed.applyToken), 'approval token is invalid');
  return parsed;
}

function journalOwnedObjects(mode, config, token) {
  const receiptFiles = [modeReceiptPath(mode), `${modeReceiptPath(mode)}.sig`,
    modePlanPath(mode), `${modePlanPath(mode)}.sig`];
  let objects;
  if (mode === 'capture-hostinger') return [...Object.keys(CAPTURE_COLUMNS)
    .flatMap((table) => [path.join(STATE_ROOT, `${table}.jsonl.gpg`),
      path.join(STATE_ROOT, `${table}.jsonl.gpg.sig`)]), ...receiptFiles]
    .map((file) => fs.existsSync(file) ? bindOwnedFileRecord(file, { expectedUid: 0 })
      : intendedOwnedObject('file', file));
  if (mode === 'capture-datahost' || mode === 'verify-target'
    || mode === 'prepare-reverse-rollback') objects = receiptFiles.map((file) => intendedOwnedObject('file', file));
  else if (mode === 'prepare-target') objects = [intendedOwnedObject('database', config.targetDatabase),
    ...receiptFiles.map((file) => intendedOwnedObject('file', file))];
  else objects = [intendedOwnedObject('schema', `cutover_stage_${token.slice(0, 16)}`),
    intendedOwnedObject('admintarget', config.targetDatabase),
    ...receiptFiles.map((file) => intendedOwnedObject('file', file))];
  return objects.map((record) => record.type === 'file' && fs.existsSync(record.path)
    ? bindOwnedFileRecord(record.path, { expectedUid: 0 }) : record);
}

function journalPathFor(mode, token) {
  invariant(MODES.includes(mode) && HEX64.test(token || ''), 'journal path binding is invalid');
  return path.join(STATE_ROOT,
    `${String(MODES.indexOf(mode) + 1).padStart(2, '0')}-${mode}.${sha256(Buffer.from(token))}.journal.json`);
}

function assertOwnedFileRecord(record, { expectedUid = 0 } = {}) {
  validateOwnedObject(record);
  invariant(record.type === 'file' && record.state === 'published',
    'present journal file was never durably bound and is foreign');
  const bytes = readSecureFile(record.path,
    { expectedUid, maxBytes: MAX_ARTIFACT_BYTES, exactMode: record.mode });
  const stat = fs.lstatSync(record.path);
  invariant(stat.dev === record.dev && stat.ino === record.ino && stat.nlink === record.nlink
    && stat.size === record.bytes && bytes.length === record.bytes
    && sha256(bytes) === record.sha256,
  'journal-owned file was replaced by a foreign inode or digest');
  return record;
}

function quarantineExactOwnedFile(recordOrFile, { expectedUid = 0, beforeUnlink = () => {},
  beforeQuarantineRename = () => {}, afterQuarantineLink = () => {},
  beforeReplaySourceRemoval = () => {}, atomicMove = atomicNoReplaceMove,
  quarantineRoot: requestedQuarantineRoot = null } = {}) {
  const record = typeof recordOrFile === 'string'
    ? bindOwnedFileRecord(recordOrFile, { expectedUid }) : validateOwnedObject(recordOrFile);
  invariant(record.type === 'file' && record.state === 'published',
    'only an exact published file record can authorize deletion');
  const file = record.path;
  invariant(path.isAbsolute(file) && path.normalize(file) === file && path.dirname(file) === STATE_ROOT
    || path.isAbsolute(file) && path.normalize(file) === file,
  'journal-owned file path is invalid');
  assertSafeAncestors(file);
  const insideStateRoot = file.startsWith(`${STATE_ROOT}${path.sep}`);
  const quarantineRoot = requestedQuarantineRoot || (insideStateRoot
    ? path.join(STATE_ROOT, '.owned-file-quarantine') : path.dirname(file));
  invariant(path.isAbsolute(quarantineRoot) && path.normalize(quarantineRoot) === quarantineRoot,
    'owned-file quarantine root is invalid');
  if (!fs.existsSync(quarantineRoot)) {
    fs.mkdirSync(quarantineRoot, { mode: 0o700 });
    const createdRoot = fs.lstatSync(quarantineRoot);
    invariant(createdRoot.isDirectory() && !createdRoot.isSymbolicLink()
      && createdRoot.uid === expectedUid && (createdRoot.mode & 0o777) === 0o700,
    'owned-file quarantine root is unsafe');
    const quarantineParentDescriptor = fs.openSync(path.dirname(quarantineRoot), fs.constants.O_RDONLY);
    try { fs.fsyncSync(quarantineParentDescriptor); }
    finally { fs.closeSync(quarantineParentDescriptor); }
  }
  const quarantinePath = path.join(quarantineRoot,
    `.neryth-owned-quarantine-${record.dev}-${record.ino}-${record.sha256}-${path.basename(file)}`);
  const displacedSourcePath = `${quarantinePath}.source-entry`;
  const assertQuarantined = ({ allowLinkedSource = false } = {}) => {
    const moved = fs.lstatSync(quarantinePath);
    invariant(moved.isFile() && !moved.isSymbolicLink() && moved.uid === expectedUid
      && moved.dev === record.dev && moved.ino === record.ino
      && moved.nlink === (allowLinkedSource ? 2 : record.nlink)
      && moved.size === record.bytes && (moved.mode & 0o777) === record.mode,
    'foreign owned-file replacement was preserved in quarantine');
    const descriptor = fs.openSync(quarantinePath,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const opened = fs.fstatSync(descriptor);
      const bytes = fs.readFileSync(descriptor);
      invariant(opened.dev === record.dev && opened.ino === record.ino
        && bytes.length === record.bytes && sha256(bytes) === record.sha256,
      'foreign owned-file replacement was preserved in quarantine');
    } finally { fs.closeSync(descriptor); }
  };
  if (!fs.existsSync(file)) {
    if (fs.existsSync(quarantinePath)) {
      assertQuarantined({ allowLinkedSource: fs.existsSync(displacedSourcePath) });
      if (fs.existsSync(displacedSourcePath)) {
        const displaced = fs.lstatSync(displacedSourcePath);
        invariant(displaced.dev === record.dev && displaced.ino === record.ino,
          'owned-file displaced source contains a foreign inode');
      }
    }
    return false;
  }
  if (fs.existsSync(quarantinePath)) {
    assertQuarantined({ allowLinkedSource: true });
    const source = fs.lstatSync(file);
    const destination = fs.lstatSync(quarantinePath);
    invariant(source.isFile() && !source.isSymbolicLink() && source.uid === expectedUid
      && source.dev === record.dev && source.ino === record.ino && source.nlink === 2
      && destination.dev === source.dev && destination.ino === source.ino,
    'owned-file quarantine destination is occupied by a foreign inode');
    beforeReplaySourceRemoval({ path: file, quarantinePath, displacedSourcePath, binding: record });
    atomicMove(file, displacedSourcePath, record, { expectedUid });
    for (const directory of new Set([path.dirname(file), quarantineRoot])) {
      const parentDescriptor = fs.openSync(directory, fs.constants.O_RDONLY);
      try { fs.fsyncSync(parentDescriptor); } finally { fs.closeSync(parentDescriptor); }
    }
    assertQuarantined({ allowLinkedSource: true });
    return true;
  }
  const stat = fs.lstatSync(file);
  invariant(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1
    && stat.uid === expectedUid && (stat.mode & 0o777) === record.mode
    && stat.dev === record.dev && stat.ino === record.ino && stat.size === record.bytes,
  'journal-owned file was replaced by a foreign object');
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(descriptor);
    invariant(opened.dev === record.dev && opened.ino === record.ino && opened.nlink === record.nlink
      && opened.size === record.bytes && (opened.mode & 0o777) === record.mode,
      'journal-owned file changed while opening');
    const bytes = fs.readFileSync(descriptor);
    invariant(bytes.length === record.bytes && sha256(bytes) === record.sha256,
      'journal-owned file digest changed before deletion');
    beforeUnlink(record);
    const rebound = fs.lstatSync(file);
    invariant(rebound.isFile() && !rebound.isSymbolicLink() && rebound.dev === opened.dev
      && rebound.ino === opened.ino && rebound.nlink === 1 && rebound.size === opened.size,
    'journal-owned file path changed before unlink');
    beforeQuarantineRename(record);
    try { fs.linkSync(file, quarantinePath); }
    catch (error) {
      throw new Error(`owned-file quarantine no-replace move failed: ${error.message}`,
        { cause: error });
    }
    const linkedSource = fs.lstatSync(file);
    const linkedDestination = fs.lstatSync(quarantinePath);
    invariant(linkedSource.dev === record.dev && linkedSource.ino === record.ino
      && linkedDestination.dev === record.dev && linkedDestination.ino === record.ino
      && linkedSource.nlink === 2 && linkedDestination.nlink === 2,
    'owned-file quarantine link was replaced by a foreign inode');
    afterQuarantineLink(record);
    atomicMove(file, displacedSourcePath, record, { expectedUid });
    assertQuarantined({ allowLinkedSource: true });
  } finally { fs.closeSync(descriptor); }
  for (const directory of new Set([path.dirname(file), quarantineRoot])) {
    const parentDescriptor = fs.openSync(directory, fs.constants.O_RDONLY);
    try { fs.fsyncSync(parentDescriptor); } finally { fs.closeSync(parentDescriptor); }
  }
  return true;
}

function removeExactOwnedFile(recordOrFile, options = {}) {
  return quarantineExactOwnedFile(recordOrFile, options);
}

function recoverJournal(journal, journalPath, config, dependencies = {}) {
  if (journal.phase === 'recovered' && journal.cleanupStatus === 'VERIFIED') {
    throw new Error('prior action recovery is already terminal; obtain a fresh plan and approval token');
  }
  const expectedUid = dependencies.expectedUid ?? 0;
  // Complete validation is deliberately mutation-free. No signing state, file, row, schema or
  // database is touched until every present object has proved its exact durable identity.
  for (const object of journal.ownedObjects) {
    const { type, path: value } = validateOwnedObject(object);
    if (type === 'file') {
      if (fs.existsSync(value)) assertOwnedFileRecord(object, { expectedUid });
    } else if (type === 'database') {
      assertTargetDatabase(value, config.sourceDatabaseNames);
      const admin = connectionForTarget(config, config.target.adminDatabase);
      const exists = runPsql(admin, `SELECT count(*) FROM pg_database WHERE datname='${value}';\n`,
        { label: 'journal-owned database recovery preflight' }, dependencies).trim();
      invariant(['0', '1'].includes(exists), 'journal-owned database recovery is ambiguous');
      if (exists === '1') {
        invariant(Array.isArray(journal.recoveryState?.allowedStates)
          && HEX64.test(journal.recoveryState?.ownershipMarker || ''),
        'journal-owned database has no exact durable recovery content state');
        const observed = measurePrepareRecoveryState(config, dependencies);
        invariant(observed.ownershipMarker === journal.recoveryState.ownershipMarker,
          'journal-owned database ownership marker is foreign');
        assertExactPrepareRecoveryState(journal.recoveryState.allowedStates, observed);
      }
    } else if (type === 'schema') {
      invariant(/^cutover_stage_[a-f0-9]{16}$/.test(value), 'journal staging schema is invalid');
      assertNoStagingRecoveryObject(runPsql(connectionForTarget(config),
        `SELECT count(*) FROM pg_namespace WHERE nspname='${value}';\n`,
        { label: 'journal staging recovery preflight' }, dependencies).trim());
    } else if (type === 'admintarget') {
      invariant(value === config.targetDatabase && journal.recoveryState?.adminEvidenceBefore
        && journal.recoveryState?.adminEvidenceAfter && journal.recoveryState?.databaseIdentity,
      'journal admin recovery state is not durably bound');
      assertExactDatabaseRecoveryIdentity(journal.recoveryState.databaseIdentity,
        measureDatabaseRecoveryIdentity(config, dependencies));
      const connection = connectionForTarget(config);
      const observed = Object.fromEntries(Object.keys(CAPTURE_COLUMNS)
        .map((table) => [table, rowEvidence(connection, table, dependencies)]));
      invariant([adminAggregateDigest(journal.recoveryState.adminEvidenceBefore),
        adminAggregateDigest(journal.recoveryState.adminEvidenceAfter)].includes(adminAggregateDigest(observed))
        && exactTenantRows(connection, dependencies) === journal.recoveryState.tenantRows,
      'foreign or same-count different-row admin state blocks recovery');
    }
  }
  for (const purpose of ['plan', 'receipt']) {
    abandonOffHostSigningRequest({ requestPath: modeSigningRequestPath(journal.mode, purpose),
      actionJournal: journal, stagingRoot: SIGNATURE_STAGING_ROOT,
      expectedUid,
      verifySignature: dependencies.verifySignature || verifyDetachedSignature });
  }
  for (const object of journal.ownedObjects) {
    const { type, path: value } = validateOwnedObject(object);
    if (type === 'file') {
      invariant(path.dirname(value) === STATE_ROOT, 'journal file escaped the fixed state root');
      if (!fs.existsSync(value)) continue;
      removeExactOwnedFile(object, { expectedUid,
        beforeUnlink: dependencies.beforeOwnedFileUnlink || (() => {}),
        beforeQuarantineRename: dependencies.beforeOwnedFileQuarantineRename || (() => {}) });
    } else if (type === 'database') {
      assertTargetDatabase(value, config.sourceDatabaseNames);
      const admin = connectionForTarget(config, config.target.adminDatabase);
      const exists = runPsql(admin, `SELECT count(*) FROM pg_database WHERE datname='${value}';\n`,
        { label: 'journal-owned database recovery existence' }, dependencies).trim();
      if (exists === '0') continue;
      invariant(exists === '1' && Array.isArray(journal.recoveryState?.allowedStates)
        && HEX64.test(journal.recoveryState?.ownershipMarker || ''),
      'journal-owned database has no exact durable recovery content state');
      const observed = measurePrepareRecoveryState(config, dependencies);
      invariant(observed.ownershipMarker === journal.recoveryState.ownershipMarker,
        'journal-owned database ownership marker is foreign');
      const expectedState = assertExactPrepareRecoveryState(journal.recoveryState.allowedStates, observed);
      let fenced = false;
      try {
        fencePrepareRecoveryDatabase(config, expectedState, dependencies);
        fenced = true;
        runPsql(admin, `DROP DATABASE ${quoteIdentifier(value)} WITH (FORCE);\n`,
          { label: 'journal-owned target recovery' }, dependencies);
      } catch (error) {
        if (fenced) unfencePrepareRecoveryDatabase(config, dependencies);
        throw error;
      }
    } else if (type === 'schema') {
      invariant(/^cutover_stage_[a-f0-9]{16}$/.test(value), 'journal staging schema is invalid');
      const exists = runPsql(connectionForTarget(config),
        `SELECT count(*) FROM pg_namespace WHERE nspname='${value}';\n`,
        { label: 'journal staging recovery identity' }, dependencies).trim();
      assertNoStagingRecoveryObject(exists);
    } else if (type === 'admintarget') {
      invariant(value === config.targetDatabase, 'journal admin target identity changed');
      invariant(journal.recoveryState?.adminEvidenceBefore && journal.recoveryState?.adminEvidenceAfter
        && journal.recoveryState?.databaseIdentity,
        'journal admin recovery state is not durably bound');
      assertExactDatabaseRecoveryIdentity(journal.recoveryState.databaseIdentity,
        measureDatabaseRecoveryIdentity(config, dependencies));
      const connection = connectionForTarget(config);
      const observed = Object.fromEntries(Object.keys(CAPTURE_COLUMNS)
        .map((table) => [table, rowEvidence(connection, table, dependencies)]));
      const observedDigest = adminAggregateDigest(observed);
      const beforeDigest = adminAggregateDigest(journal.recoveryState.adminEvidenceBefore);
      const afterDigest = adminAggregateDigest(journal.recoveryState.adminEvidenceAfter);
      invariant([beforeDigest, afterDigest].includes(observedDigest)
        && exactTenantRows(connection, dependencies) === journal.recoveryState.tenantRows,
      'foreign or same-count different-row admin state blocks recovery');
      if (observedDigest === afterDigest) {
        runPsql(connection, buildExactAdminRecoverySql(journal.recoveryState.adminEvidenceAfter),
          { label: 'journal-owned admin assembly recovery' }, dependencies);
      }
    } else if (type === 'role') {
      invariant(value === config.appRole, 'journal application role identity changed');
      const connection = connectionForTarget(config);
      runPsql(connection, `REVOKE CONNECT ON DATABASE ${quoteIdentifier(config.targetDatabase)} FROM ${quoteIdentifier(config.appRole)};\nREVOKE ALL ON SCHEMA public FROM ${quoteIdentifier(config.appRole)};\nREVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM ${quoteIdentifier(config.appRole)};\nREVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM ${quoteIdentifier(config.appRole)};\nREVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public FROM ${quoteIdentifier(config.appRole)};\nALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM ${quoteIdentifier(config.appRole)};\nALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM ${quoteIdentifier(config.appRole)};\nALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM ${quoteIdentifier(config.appRole)};\nREVOKE ALL ON SCHEMA pgboss FROM ${quoteIdentifier(config.appRole)};\nREVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA pgboss FROM ${quoteIdentifier(config.appRole)};\nREVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA pgboss FROM ${quoteIdentifier(config.appRole)};\nREVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA pgboss FROM ${quoteIdentifier(config.appRole)};\nALTER DEFAULT PRIVILEGES IN SCHEMA pgboss REVOKE ALL ON TABLES FROM ${quoteIdentifier(config.appRole)};\nALTER DEFAULT PRIVILEGES IN SCHEMA pgboss REVOKE ALL ON SEQUENCES FROM ${quoteIdentifier(config.appRole)};\nALTER DEFAULT PRIVILEGES IN SCHEMA pgboss REVOKE ALL ON FUNCTIONS FROM ${quoteIdentifier(config.appRole)};\n`,
        { label: 'journal-owned application grant recovery' }, dependencies);
    } else throw new Error('journal contains an unknown owned-object type');
  }
  const cleaned = markJournalRecovered(journal);
  replaceDurable(journalPath, canonicalBytes(cleaned), { expectedUid: dependencies.expectedUid ?? 0 });
  readJournal(journalPath, { expectedUid: dependencies.expectedUid ?? 0 });
  throw new Error('prior interrupted action was recovered; obtain a fresh plan and approval token');
}

function publishUnsignedReceipt(mode, receipt) {
  const file = modeReceiptPath(mode);
  const bytes = canonicalBytes(receipt);
  publishSameOrExclusive(file, bytes, { expectedUid: 0 });
  return { file, bytes, digest: sha256(bytes) };
}

async function executeControlMode({ mode, config, releaseSha, manifest, token, journalBinding, dependencies = {} }) {
  if (mode === 'capture-hostinger' || mode === 'capture-datahost') return captureSource(mode, config, releaseSha, manifest, dependencies);
  if (mode === 'prepare-target') return prepareTarget(config, releaseSha, manifest, dependencies);
  if (mode === 'assemble-target') return assembleTarget(config, releaseSha, manifest, token, dependencies);
  if (mode === 'verify-target') {
    const signaturePath = `${modeReceiptPath(mode)}.sig`;
    return verifyTarget(config, releaseSha, manifest, journalBinding, signaturePath, dependencies);
  }
  invariant(mode === 'prepare-reverse-rollback', 'control mode is not implemented');
  throw new Error('NOT_IMPLEMENTED: reverse rollback requires a separately reviewed fresh-destination preflight');
}

function actionAuthorityBindings(config, dependencies = {}) {
  const configBytes = readSecureFile(CONFIG_PATH,
    { expectedUid: dependencies.expectedUid ?? 0, maxBytes: 64 * 1024 });
  const parsed = parseCanonicalJson(configBytes, 'cutover configuration', 64 * 1024);
  invariant(JSON.stringify(parsed) === JSON.stringify(config), 'canonical cutover configuration changed');
  return {
    configDigest: sha256(configBytes),
    ...recipientBinding(config.encryptionRecipientPath, dependencies),
    clusterIdentities: measuredClusterIdentities(config, dependencies),
  };
}

async function runControl(argv, dependencies = {}) {
  invariant(typeof process.getuid === 'function' && process.getuid() === 0, 'control modes require root authority');
  assertSafeAmbientEnvironment();
  const parsed = controlArguments(argv);
  assertCleanRepositoryEvidence(repositoryEvidence(ROOT, dependencies), parsed.expectedSha);
  const manifest = buildMigrationManifest(ROOT, parsed.expectedSha);
  const config = readControlConfig();
  const authority = actionAuthorityBindings(config, dependencies);
  if (parsed.target !== null) invariant(parsed.target === config.targetDatabase, 'target does not match the pinned configuration');
  const stateStat = fs.lstatSync(STATE_ROOT);
  invariant(stateStat.isDirectory() && !stateStat.isSymbolicLink() && stateStat.uid === 0
    && (stateStat.mode & 0o777) === 0o700, 'fixed cutover state root must be root-owned mode 0700');
  const workflow = loadWorkflow(parsed.expectedSha, manifest.digest);
  invariant(MODES[workflow.completedModes.length] === parsed.mode,
    workflow.completedModes.includes(parsed.mode) ? 'approval token replay is forbidden' : 'control mode order is invalid');
  const inputDigest = workflow.receiptDigests.at(-1) || sha256(canonicalBytes(config));
  const planFile = modePlanPath(parsed.mode);
  const planSignature = `${planFile}.sig`;
  invariant(!fs.existsSync(planSignature) || fs.existsSync(planFile),
    'detached plan signature exists without its journal-owned plan');
  let plan;
  if (fs.existsSync(planFile)) {
    const planBytes = readSecureFile(planFile, { expectedUid: 0, maxBytes: 128 * 1024, exactMode: 0o600 });
    plan = parseCanonicalJson(planBytes, 'pending action plan', 128 * 1024);
    invariant(hasExactKeys(plan, ['schemaVersion', 'kind', 'mode', 'releaseSha', 'migrationManifestDigest',
      'targetDatabase', 'inputDigest', 'configDigest', 'recipientFingerprint', 'recipientDigest',
      'clusterIdentities', 'nonce']), 'action plan has extra, missing or reordered keys');
    invariant(plan.schemaVersion === 1 && plan.kind === 'neryth-admin-control-plane-cutover-plan',
      'action plan schema is invalid');
    makePlan(plan);
    invariant(plan.mode === parsed.mode && plan.releaseSha === parsed.expectedSha
      && plan.migrationManifestDigest === manifest.digest && plan.targetDatabase === config.targetDatabase
      && plan.inputDigest === inputDigest && plan.configDigest === authority.configDigest
      && plan.recipientFingerprint === authority.recipientFingerprint
      && plan.recipientDigest === authority.recipientDigest
      && JSON.stringify(plan.clusterIdentities) === JSON.stringify(authority.clusterIdentities),
    'action plan no longer matches current authority inputs');
  } else {
    invariant(parsed.applyToken === null, 'apply requires a previously signed read-only plan');
    plan = makePlan({ mode: parsed.mode, releaseSha: parsed.expectedSha,
      migrationManifestDigest: manifest.digest, targetDatabase: config.targetDatabase,
      inputDigest, ...authority, nonce: crypto.randomBytes(32).toString('hex') });
    writeExclusiveDurable(planFile, canonicalBytes(plan), { expectedUid: 0 });
  }
  const planAuthorityDigest = actionAuthorityDigest({ mode: parsed.mode, releaseSha: parsed.expectedSha,
    migrationManifestDigest: manifest.digest, inputDigest, ...authority,
    targetDatabase: config.targetDatabase, actionJournalDigest: null });
  if (!fs.existsSync(planSignature)) {
    invariant(parsed.applyToken === null, 'apply requires a previously owner-Mac signed plan');
    const pending = ensurePendingSigning({ mode: parsed.mode, purpose: 'plan', releaseSha: parsed.expectedSha,
      authorityDigest: planAuthorityDigest,
      payloads: [{ kind: 'action-plan', path: planFile, bytes: canonicalBytes(plan) }], expectedUid: 0 });
    writeSignatureRequired({ mode: parsed.mode, purpose: 'plan', request: pending.request });
    return 0;
  }
  verifySignedFile(planFile);
  assertOffHostSigningPublished({ mode: parsed.mode, purpose: 'plan', expectedPayloadPath: planFile,
    expectedPayloadSha256: sha256(canonicalBytes(plan)), expectedUid: 0 });
  const token = approvalToken(plan);
  if (parsed.applyToken === null) {
    process.stdout.write(canonicalBytes({ schemaVersion: 1, kind: 'neryth-admin-control-plane-cutover-approval', plan, approvalToken: token }));
    return 0;
  }
  invariant(crypto.timingSafeEqual(Buffer.from(parsed.applyToken), Buffer.from(token)), 'approval token does not match the exact current plan');
  const journalPath = journalPathFor(parsed.mode, token);
  const receiptFile = modeReceiptPath(parsed.mode);
  if (fs.existsSync(receiptFile)) {
    invariant(fs.existsSync(journalPath), 'pending receipt exists without its durable action journal');
    const completedJournal = readJournal(journalPath, { expectedUid: 0 });
    invariant(completedJournal.phase === 'verified' && completedJournal.cleanupStatus === 'VERIFIED',
      'pending receipt action journal is not terminal');
    const receiptBytes = readSecureFile(receiptFile, { expectedUid: 0, maxBytes: MAX_RECEIPT_BYTES, exactMode: 0o600 });
    const receipt = parseCanonicalJson(receiptBytes, 'pending mode receipt');
    invariant(receipt.releaseSha === parsed.expectedSha && receipt.mode === parsed.mode,
      'pending receipt belongs to another action');
    const completedJournalBytes = canonicalBytes(completedJournal);
    const receiptAuthorityDigest = actionAuthorityDigest({ mode: parsed.mode,
      releaseSha: parsed.expectedSha, migrationManifestDigest: manifest.digest, inputDigest,
      ...authority, targetDatabase: config.targetDatabase,
      actionJournalDigest: sha256(completedJournalBytes) });
    const pending = ensurePendingSigning({ mode: parsed.mode, purpose: 'receipt',
      releaseSha: parsed.expectedSha, authorityDigest: receiptAuthorityDigest,
      payloads: pendingSigningPayloads(receipt, receiptBytes), expectedUid: 0 });
    writeSignatureRequired({ mode: parsed.mode, purpose: 'receipt', request: pending.request });
    return 0;
  }
  if (fs.existsSync(journalPath)) recoverJournal(readJournal(journalPath, { expectedUid: 0 }), journalPath, config, dependencies);
  const journal = newJournal({ mode: parsed.mode, releaseSha: parsed.expectedSha,
    approvalTokenHash: sha256(Buffer.from(token)), ownedObjects: journalOwnedObjects(parsed.mode, config, token) });
  writeExclusiveDurable(journalPath, canonicalBytes(journal), { expectedUid: 0 });
  // Action-time revalidation occurs after the durable intent and immediately before mutation.
  verifyRepositoryBinding({ root: ROOT, expectedSha: parsed.expectedSha,
    expectedManifestDigest: manifest.digest, dependencies });
  const currentConfig = readControlConfig();
  const currentAuthority = actionAuthorityBindings(currentConfig, dependencies);
  invariant(JSON.stringify(currentConfig) === JSON.stringify(config)
    && currentAuthority.configDigest === plan.configDigest
    && currentAuthority.recipientFingerprint === plan.recipientFingerprint
    && currentAuthority.recipientDigest === plan.recipientDigest
    && JSON.stringify(currentAuthority.clusterIdentities) === JSON.stringify(plan.clusterIdentities),
  'action-time configuration, recipient or measured cluster identity changed');
  let mutatingJournal = { ...journal, phase: 'mutating' };
  replaceDurable(journalPath, canonicalBytes(mutatingJournal), { expectedUid: 0 });
  const actionDependencies = { ...dependencies, recordRecoveryState: (recoveryState) => {
    invariant(isPlainObject(recoveryState), 'recorded action recovery state is invalid');
    mutatingJournal = { ...mutatingJournal, recoveryState };
    replaceDurable(journalPath, canonicalBytes(mutatingJournal), { expectedUid: 0 });
  }, recordOwnedFile: (file) => {
    const index = mutatingJournal.ownedObjects.findIndex((object) => object.type === 'file'
      && object.path === file);
    invariant(index >= 0 && mutatingJournal.ownedObjects[index].state === 'intended',
      'created action file is not an intended journal object');
    const record = bindOwnedFileRecord(file, { expectedUid: 0 });
    mutatingJournal = { ...mutatingJournal,
      ownedObjects: mutatingJournal.ownedObjects.map((object, objectIndex) => objectIndex === index
        ? record : object) };
    replaceDurable(journalPath, canonicalBytes(mutatingJournal), { expectedUid: 0 });
  } };
  let finalJournal = markJournalVerified(mutatingJournal);
  let finalJournalBytes = canonicalBytes(finalJournal);
  const journalBinding = { path: journalPath, sha256: sha256(finalJournalBytes), bytes: finalJournalBytes.length };
  const receipt = await executeControlMode({ mode: parsed.mode, config, releaseSha: parsed.expectedSha,
    manifest, token, journalBinding, dependencies: actionDependencies });
  finalJournal = markJournalVerified(mutatingJournal);
  finalJournalBytes = canonicalBytes(finalJournal);
  receipt.journal = { path: journalPath, sha256: sha256(finalJournalBytes), bytes: finalJournalBytes.length };
  const postConfig = readControlConfig();
  const postAuthority = actionAuthorityBindings(postConfig, dependencies);
  invariant(JSON.stringify(postConfig) === JSON.stringify(config)
    && postAuthority.configDigest === plan.configDigest
    && postAuthority.recipientFingerprint === plan.recipientFingerprint
    && postAuthority.recipientDigest === plan.recipientDigest
    && JSON.stringify(postAuthority.clusterIdentities) === JSON.stringify(plan.clusterIdentities),
  'configuration, recipient or measured cluster identity changed during action');
  replaceDurable(journalPath, finalJournalBytes, { expectedUid: 0 });
  const durableJournal = readSecureFile(journalPath, { expectedUid: 0, maxBytes: 128 * 1024 });
  invariant(durableJournal.equals(finalJournalBytes), 'verified journal changed before receipt publication');
  if (parsed.mode === 'verify-target') {
    validateReceipt({ receiptBytes: canonicalBytes(receipt), expectedSha: parsed.expectedSha,
      readArtifact: (file, options) => readSecureFile(file, { ...options, expectedUid: 0 }) });
  }
  const published = publishUnsignedReceipt(parsed.mode, receipt);
  const receiptAuthorityDigest = actionAuthorityDigest({ mode: parsed.mode,
    releaseSha: parsed.expectedSha, migrationManifestDigest: manifest.digest, inputDigest,
    ...authority, targetDatabase: config.targetDatabase,
    actionJournalDigest: sha256(finalJournalBytes) });
  const pending = ensurePendingSigning({ mode: parsed.mode, purpose: 'receipt',
    releaseSha: parsed.expectedSha, authorityDigest: receiptAuthorityDigest,
    payloads: pendingSigningPayloads(receipt, published.bytes), expectedUid: 0 });
  writeSignatureRequired({ mode: parsed.mode, purpose: 'receipt', request: pending.request });
  return 0;
}

function controlFinalizeArguments(argv) {
  invariant(argv.length >= 6 && argv[0] === '--control-finalize' && MODES.includes(argv[1])
    && argv[2] === '--expected-sha' && HEX40.test(argv[3]), 'signature finalizer arguments are invalid');
  const parsed = { mode: argv[1], expectedSha: argv[3], requestId: null, target: null };
  for (let index = 4; index < argv.length; index += 2) {
    invariant(index + 1 < argv.length, 'signature finalizer arguments are incomplete');
    if (argv[index] === '--request-id' && parsed.requestId === null) parsed.requestId = argv[index + 1];
    else if (argv[index] === '--target' && parsed.target === null) parsed.target = argv[index + 1];
    else throw new Error('signature finalizer arguments are invalid');
  }
  invariant(HEX64.test(parsed.requestId || ''), 'signature finalizer request id is invalid');
  if (['capture-hostinger', 'capture-datahost'].includes(parsed.mode)) invariant(parsed.target === null,
    'capture signature finalization does not accept a target');
  else assertTargetDatabase(parsed.target || '');
  return parsed;
}

function findSigningRequest(requestId, { expectedUid = 0, nowMs = Date.now(), allowExpired = false } = {}) {
  invariant(HEX64.test(requestId || ''), 'sign request id is invalid');
  const matches = [];
  for (const mode of MODES) {
    for (const purpose of ['plan', 'receipt']) {
      const requestPath = modeSigningRequestPath(mode, purpose);
      if (!fs.existsSync(requestPath)) continue;
      const read = readOffHostSigningRequest(requestPath, { expectedUid, nowMs, allowExpired });
      invariant(read.value.mode === mode && read.value.purpose === purpose
        && read.value.journalPath === modeSigningJournalPath(mode, purpose),
      'off-host sign request escaped its fixed mode authority');
      if (read.value.requestId === requestId) matches.push({ ...read, requestPath });
    }
  }
  invariant(matches.length === 1, matches.length === 0
    ? 'requested off-host sign request is missing' : 'off-host sign request id is ambiguous');
  return matches[0];
}

function exportSigningRequest(argv) {
  invariant(argv.length === 2 && argv[0] === '--export-sign-request' && HEX64.test(argv[1] || ''),
    'signature export arguments are invalid');
  invariant(typeof process.getuid === 'function' && process.getuid() === 0,
    'signature request export requires root authority');
  assertSafeAmbientEnvironment();
  const found = findSigningRequest(argv[1], { expectedUid: 0 });
  const journal = readSigningJournal(found.value.journalPath, { expectedUid: 0 });
  invariant(journal.phase === 'awaiting-signatures' && journal.requestId === found.value.requestId
    && journal.requestPath === found.requestPath && journal.requestSha256 === sha256(found.bytes),
  'signature request is not an exact pending export authority');
  assertCleanRepositoryEvidence(repositoryEvidence(ROOT), found.value.releaseSha);
  process.stdout.write(found.bytes);
  return 0;
}

function exportSigningPayload(argv) {
  invariant(argv.length === 3 && argv[0] === '--export-sign-payload'
    && HEX64.test(argv[1] || '') && /^(?:0|[1-9]|1[0-5])$/.test(argv[2] || ''),
  'signature payload export arguments are invalid');
  invariant(typeof process.getuid === 'function' && process.getuid() === 0,
    'signature payload export requires root authority');
  assertSafeAmbientEnvironment();
  const found = findSigningRequest(argv[1], { expectedUid: 0 });
  const journal = readSigningJournal(found.value.journalPath, { expectedUid: 0 });
  invariant(journal.phase === 'awaiting-signatures' && journal.requestId === found.value.requestId
    && journal.requestPath === found.requestPath && journal.requestSha256 === sha256(found.bytes)
    && journal.payloadSetDigest === signingPayloadSetDigest(found.value.payloads),
  'signature payload is not controlled by the exact pending request authority');
  assertCleanRepositoryEvidence(repositoryEvidence(ROOT), found.value.releaseSha);
  const payload = found.value.payloads[Number(argv[2])];
  invariant(payload, 'signature payload index is outside the exact request set');
  const bytes = readSecureFile(payload.path, { expectedUid: 0,
    maxBytes: MAX_ARTIFACT_BYTES, exactMode: 0o600 });
  invariant(bytes.length === payload.bytes && sha256(bytes) === payload.sha256,
    'signature payload changed after request publication');
  process.stdout.write(bytes);
  return 0;
}

function stageOffHostSignature({ requestId, payloadIndex, input,
  expectedUid = 0, verifySignature = verifyDetachedSignature }) {
  invariant(HEX64.test(requestId || '') && Number.isSafeInteger(payloadIndex)
    && payloadIndex >= 0 && payloadIndex <= 15 && Buffer.isBuffer(input)
    && input.length > 0 && input.length <= 128 * 1024,
  'staged off-host signature input is invalid');
  const found = findSigningRequest(requestId, { expectedUid });
  const request = found.value;
  const journal = readSigningJournal(request.journalPath, { expectedUid });
  invariant(journal.phase === 'awaiting-signatures' && journal.requestId === requestId
    && journal.requestPath === found.requestPath && journal.requestSha256 === sha256(found.bytes)
    && journal.payloadSetDigest === signingPayloadSetDigest(request.payloads),
  'staged signature is not controlled by the exact pending request authority');
  const payload = request.payloads[payloadIndex];
  invariant(payload, 'staged signature payload index is outside the exact request set');
  const payloadBytes = readSecureFile(payload.path,
    { expectedUid, maxBytes: MAX_ARTIFACT_BYTES, exactMode: 0o600 });
  invariant(payloadBytes.length === payload.bytes && sha256(payloadBytes) === payload.sha256,
    'staged signature payload changed after request publication');
  assertPrivateDirectory(SIGNATURE_STAGING_ROOT, expectedUid);
  const requestStaging = path.join(SIGNATURE_STAGING_ROOT, requestId);
  if (!fs.existsSync(requestStaging)) {
    fs.mkdirSync(requestStaging, { mode: 0o700 });
    const parentFd = fs.openSync(SIGNATURE_STAGING_ROOT, fs.constants.O_RDONLY);
    try { fs.fsyncSync(parentFd); } finally { fs.closeSync(parentFd); }
  }
  assertPrivateDirectory(requestStaging, expectedUid);
  const expectedNames = new Set(request.payloads.map((_, index) => `${String(index).padStart(3, '0')}.sig`));
  invariant(fs.readdirSync(requestStaging).every((name) => expectedNames.has(name)),
    'signature staging contains an extra or replayed object');
  const stagedPath = path.join(requestStaging, `${String(payloadIndex).padStart(3, '0')}.sig`);
  publishSameOrExclusive(stagedPath, input, { expectedUid });
  try {
    invariant(verifySignature({ receiptPath: payload.path, signaturePath: stagedPath,
      input: payloadBytes, trustRootPath: TRUST_ROOT_PATH, principal: request.principal,
      namespace: request.namespace }) === true,
    'staged detached signature verification failed');
  } catch (error) {
    removeExactOwnedFile(stagedPath, { expectedUid });
    throw error;
  }
  return { schemaVersion: 1, kind: 'neryth-admin-control-plane-signature-staged', requestId,
    payloadIndex, signatureSha256: sha256(input) };
}

async function readBoundedStdin(maxBytes = 128 * 1024) {
  const chunks = []; let total = 0;
  for await (const chunk of process.stdin) {
    total += chunk.length;
    invariant(total <= maxBytes, 'signature input exceeds its size bound');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  invariant(bytes.length > 0, 'signature input is empty');
  return bytes;
}

async function stageSigningSignature(argv) {
  invariant(argv.length === 3 && argv[0] === '--stage-signature'
    && HEX64.test(argv[1] || '') && /^(?:0|[1-9]|1[0-5])$/.test(argv[2] || ''),
  'signature staging arguments are invalid');
  invariant(typeof process.getuid === 'function' && process.getuid() === 0,
    'signature staging requires root authority');
  assertSafeAmbientEnvironment();
  const result = stageOffHostSignature({ requestId: argv[1], payloadIndex: Number(argv[2]),
    input: await readBoundedStdin() });
  process.stdout.write(canonicalBytes(result));
  return 0;
}

function validatePendingModeReceipt({ receiptBytes, mode, expectedSha, journalBytes }) {
  const receipt = parseCanonicalJson(receiptBytes, 'pending mode receipt');
  invariant(receipt.schemaVersion === 1
    && receipt.kind === (mode === 'verify-target' ? RECEIPT_KIND : 'neryth-admin-control-plane-cutover-mode-receipt')
    && receipt.mode === mode && receipt.releaseSha === expectedSha,
  'pending mode receipt identity is invalid');
  if (mode === 'verify-target') validateReceipt({ receiptBytes, expectedSha,
    readArtifact: (file, options) => readSecureFile(file, { ...options, expectedUid: 0 }) });
  if (isPlainObject(receipt.journal)) {
    invariant(receipt.journal.sha256 === sha256(journalBytes) && receipt.journal.bytes === journalBytes.length,
      'pending mode receipt action journal binding changed');
  }
  rejectSensitiveContent(receipt);
  return receipt;
}

async function runControlFinalize(argv, dependencies = {}) {
  invariant(typeof process.getuid === 'function' && process.getuid() === 0,
    'signature finalization requires root authority');
  assertSafeAmbientEnvironment();
  const parsed = controlFinalizeArguments(argv);
  assertCleanRepositoryEvidence(repositoryEvidence(ROOT, dependencies), parsed.expectedSha);
  const manifest = buildMigrationManifest(ROOT, parsed.expectedSha);
  const config = readControlConfig();
  if (parsed.target !== null) invariant(parsed.target === config.targetDatabase,
    'signature finalizer target does not match pinned configuration');
  assertPrivateDirectory(STATE_ROOT, 0);
  assertPrivateDirectory(SIGNATURE_STAGING_ROOT, 0);
  const workflow = loadWorkflow(parsed.expectedSha, manifest.digest, { allowPendingPublicationMode: parsed.mode });
  const modeIndex = MODES.indexOf(parsed.mode);
  invariant(workflow.completedModes.length === modeIndex
    || (workflow.completedModes.length > modeIndex && workflow.completedModes[modeIndex] === parsed.mode),
  'signature finalizer mode is outside the current workflow boundary');
  const inputDigest = modeIndex === 0 ? sha256(canonicalBytes(config)) : workflow.receiptDigests[modeIndex - 1];
  invariant(HEX64.test(inputDigest || ''), 'signature finalizer workflow input is unavailable');
  const found = findSigningRequest(parsed.requestId, { expectedUid: 0, allowExpired: true });
  const request = found.value;
  invariant(request.mode === parsed.mode && request.releaseSha === parsed.expectedSha,
    'signature request mode or release binding changed');
  const authority = actionAuthorityBindings(config, dependencies);
  let actionJournalBytes = null;
  let receipt = null;
  if (request.purpose === 'receipt') {
    const signedPlan = verifySignedFile(modePlanPath(parsed.mode)).value;
    const token = approvalToken(signedPlan);
    const actionJournal = readJournal(journalPathFor(parsed.mode, token), { expectedUid: 0 });
    invariant(actionJournal.phase === 'verified' && actionJournal.cleanupStatus === 'VERIFIED',
      'receipt signatures cannot finalize before the action journal is verified');
    actionJournalBytes = canonicalBytes(actionJournal);
  }
  const expectedAuthorityDigest = actionAuthorityDigest({ mode: parsed.mode,
    releaseSha: parsed.expectedSha, migrationManifestDigest: manifest.digest, inputDigest,
    ...authority, targetDatabase: config.targetDatabase,
    actionJournalDigest: actionJournalBytes === null ? null : sha256(actionJournalBytes) });
  invariant(request.authorityDigest === expectedAuthorityDigest,
    'signature request authority no longer matches repository, config, recipient or cluster evidence');
  const finalized = finalizeOffHostSigningRequest({ requestPath: found.requestPath,
    stagingRoot: SIGNATURE_STAGING_ROOT, expectedUid: 0,
    verifySignature: (options) => {
      verifyRepositoryBinding({ root: ROOT, expectedSha: parsed.expectedSha,
        expectedManifestDigest: manifest.digest, dependencies });
      const currentConfig = readControlConfig();
      const currentAuthority = actionAuthorityBindings(currentConfig, dependencies);
      invariant(JSON.stringify(currentConfig) === JSON.stringify(config)
        && currentAuthority.configDigest === authority.configDigest
        && currentAuthority.recipientFingerprint === authority.recipientFingerprint
        && currentAuthority.recipientDigest === authority.recipientDigest
        && JSON.stringify(currentAuthority.clusterIdentities) === JSON.stringify(authority.clusterIdentities),
      'signature finalizer authority changed before publication');
      if (request.purpose === 'receipt') {
        const receiptPayload = request.payloads.at(-1);
        const receiptBytes = readSecureFile(receiptPayload.path,
          { expectedUid: 0, maxBytes: MAX_RECEIPT_BYTES, exactMode: 0o600 });
        const signedPlan = verifySignedFile(modePlanPath(parsed.mode)).value;
        const liveJournal = readJournal(journalPathFor(parsed.mode, approvalToken(signedPlan)), { expectedUid: 0 });
        const liveJournalBytes = canonicalBytes(liveJournal);
        invariant(liveJournalBytes.equals(actionJournalBytes),
          'action journal changed during signature finalization');
        receipt = validatePendingModeReceipt({ receiptBytes, mode: parsed.mode,
          expectedSha: parsed.expectedSha, journalBytes: liveJournalBytes });
      }
      return verifyDetachedSignature(options);
    },
  });
  invariant(finalized.phase === 'verified' || finalized.phase === 'published',
    'off-host signatures did not reach a verified state');
  if (request.purpose === 'plan') {
    verifySignedFile(modePlanPath(parsed.mode));
    markOffHostSigningPublished(found.requestPath, { expectedUid: 0 });
    process.stdout.write(canonicalBytes({ schemaVersion: 1,
      kind: 'neryth-admin-control-plane-plan-signature-finalization',
      releaseSha: parsed.expectedSha, mode: parsed.mode, purpose: 'plan',
      requestId: request.requestId, status: 'PASS' }));
    return 0;
  }
  for (const payload of request.payloads.slice(0, -1)) verifyDetachedArtifact(payload.path);
  const signedReceipt = verifySignedFile(modeReceiptPath(parsed.mode));
  if (!receipt) validatePendingModeReceipt({ receiptBytes: signedReceipt.bytes, mode: parsed.mode,
    expectedSha: parsed.expectedSha, journalBytes: actionJournalBytes });
  const digest = sha256(signedReceipt.bytes);
  let nextWorkflow = workflow;
  if (workflow.completedModes.length === modeIndex) {
    nextWorkflow = advanceWorkflow(workflow, parsed.mode, digest);
    if (fs.existsSync(workflowPath())) replaceDurable(workflowPath(), canonicalBytes(nextWorkflow), { expectedUid: 0 });
    else writeExclusiveDurable(workflowPath(), canonicalBytes(nextWorkflow), { expectedUid: 0 });
  } else {
    invariant(workflow.receiptDigests[modeIndex] === digest,
      'signature finalizer replay conflicts with the published workflow receipt');
  }
  markOffHostSigningPublished(found.requestPath, { expectedUid: 0 });
  process.stdout.write(canonicalBytes({ schemaVersion: 1,
    kind: 'neryth-admin-control-plane-receipt-signature-finalization',
    releaseSha: parsed.expectedSha, mode: parsed.mode, purpose: 'receipt',
    requestId: request.requestId, receiptSha256: digest,
    workflowSha256: sha256(canonicalBytes(nextWorkflow)), status: 'PASS' }));
  return 0;
}

function assertEvidence(value, label) {
  invariant(hasExactKeys(value, EVIDENCE_KEYS), `${label} must have exact evidence keys`);
  invariant(Number.isSafeInteger(value.count) && value.count >= 0 && HEX64.test(value.setDigest || ''),
    `${label} count or set digest is invalid`);
}

function rejectSensitiveContent(value, location = '$') {
  const forbiddenNames = /^(email|name|ip|ipaddress|token|password|passwordhash|secret|totpsecret|codehash|credentialid|publickey|privatekey|rowid|userid|adminuserid|databaseurl|auditbody)$/i;
  if (Array.isArray(value)) return value.forEach((item, index) => rejectSensitiveContent(item, `${location}[${index}]`));
  if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      invariant(!forbiddenNames.test(key), `forbidden sensitive field at ${location}.${key}`);
      rejectSensitiveContent(child, `${location}.${key}`);
    }
  } else if (typeof value === 'string') {
    invariant(!/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|postgres(?:ql)?:\/\/|-----BEGIN |\bsk-[A-Za-z0-9_-]+|[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/i.test(value),
      `sensitive value is forbidden at ${location}`);
  }
}

function assertZeroMap(value, keys, label) {
  invariant(hasExactKeys(value, keys), `${label} must have exact keys`);
  for (const key of keys) invariant(value[key] === 0, `${label} ${key} must be zero`);
}

function parseCompletedAt(value, nowMs, maxAgeMs = MAX_AGE_MS, label = 'receipt') {
  invariant(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value),
    `${label} timestamp must be whole-second UTC`);
  const time = Date.parse(value);
  invariant(Number.isFinite(time), `${label} timestamp is invalid`);
  invariant(time <= nowMs + CLOCK_SKEW_MS, `${label} is future-dated`);
  invariant(nowMs - time <= maxAgeMs, `${label} is stale`);
}

function validateRuntimeBody(runtime) {
  invariant(hasExactKeys(runtime, RUNTIME_KEYS), 'runtime acceptance must have exact keys');
  invariant(hasExactKeys(runtime.provenance,
    ['backendImageId', 'backendImageDigest', 'daemonDigest', 'environmentDigest'])
    && IMAGE_ID.test(runtime.provenance.backendImageId)
    && IMAGE_DIGEST.test(runtime.provenance.backendImageDigest)
    && HEX64.test(runtime.provenance.daemonDigest)
    && HEX64.test(runtime.provenance.environmentDigest),
  'runtime environment/image provenance is invalid');
  invariant(hasExactKeys(runtime.ai, ['provider', 'chatModel', 'embeddingModel', 'embeddingDimensions', 'autoRechargeEnabled', 'evidenceDigest'])
    && runtime.ai.provider === 'openai' && runtime.ai.chatModel === 'gpt-4o-mini'
    && runtime.ai.embeddingModel === 'text-embedding-3-small' && runtime.ai.embeddingDimensions === 1536
    && runtime.ai.autoRechargeEnabled === false && HEX64.test(runtime.ai.evidenceDigest),
  'AI runtime acceptance is invalid');
  invariant(hasExactKeys(runtime.emailTransport, ['invitationTransport', 'sendgridEnabled', 'sendgridWebhookEnabled', 'evidenceDigest'])
    && runtime.emailTransport.invitationTransport === 'gmail-smtp' && runtime.emailTransport.sendgridEnabled === false
    && runtime.emailTransport.sendgridWebhookEnabled === false && HEX64.test(runtime.emailTransport.evidenceDigest),
  'email runtime acceptance is invalid');
  invariant(hasExactKeys(runtime.malware, ['clamavHealthy', 'signaturesFresh', 'safeFilePassed', 'eicarBlocked', 'evidenceDigest'])
    && runtime.malware.clamavHealthy === true && runtime.malware.signaturesFresh === true
    && runtime.malware.safeFilePassed === true && runtime.malware.eicarBlocked === true
    && HEX64.test(runtime.malware.evidenceDigest), 'malware runtime acceptance is invalid');
  invariant(hasExactKeys(runtime.monitor, ['exactShaAndImages', 'database', 'redis', 'backend', 'worker', 'frontend',
    'queues', 'resources', 'originPolicy', 'backupFresh', 'evidenceDigest'])
    && Object.entries(runtime.monitor).every(([key, item]) => key === 'evidenceDigest' ? HEX64.test(item) : item === true),
  'monitor runtime acceptance is invalid');
  invariant(hasExactKeys(runtime.backupRestore, ['signedEncrypted', 'disposableRestore', 'adminDigestsMatch', 'evidenceDigest'])
    && runtime.backupRestore.signedEncrypted === true && runtime.backupRestore.disposableRestore === true
    && runtime.backupRestore.adminDigestsMatch === true && HEX64.test(runtime.backupRestore.evidenceDigest),
  'backup restore runtime acceptance is invalid');
  return runtime;
}

function validateRuntimeAiEvidence(evidence, releaseSha, observedAt) {
  invariant(hasExactKeys(evidence, ['schemaVersion', 'releaseSha', 'observedAt', 'kind',
    'configuration', 'billing', 'activeProbes'])
    && evidence.schemaVersion === 1 && evidence.releaseSha === releaseSha
    && evidence.observedAt === observedAt && evidence.kind === 'neryth-admin-runtime-ai-evidence',
  'runtime AI evidence identity is invalid');
  invariant(hasExactKeys(evidence.configuration,
    ['enabled', 'provider', 'chatModel', 'embeddingModel', 'embeddingDimensions'])
    && evidence.configuration.enabled === 'true' && evidence.configuration.provider === 'openai'
    && evidence.configuration.chatModel === 'gpt-4o-mini'
    && evidence.configuration.embeddingModel === 'text-embedding-3-small'
    && evidence.configuration.embeddingDimensions === '1536',
  'runtime AI configuration evidence is invalid');
  invariant(hasExactKeys(evidence.billing,
    ['provider', 'accountScope', 'autoRechargeEnabled', 'observedAt', 'captureSha256', 'attestationSha256'])
    && evidence.billing.provider === 'openai'
    && evidence.billing.accountScope === 'authenticated-owner-account'
    && evidence.billing.autoRechargeEnabled === false
    && HEX64.test(evidence.billing.captureSha256 || '')
    && HEX64.test(evidence.billing.attestationSha256 || ''),
  'runtime OpenAI billing evidence is invalid');
  invariant(hasExactKeys(evidence.activeProbes, ['chat', 'embedding']),
    'runtime OpenAI active probe set is invalid');
  const chat = evidence.activeProbes.chat;
  const embedding = evidence.activeProbes.embedding;
  invariant(hasExactKeys(chat,
    ['provider', 'requestedModel', 'observedModel', 'responseIdSha256', 'completedAt'])
    && chat.provider === 'openai' && chat.requestedModel === 'gpt-4o-mini'
    && /^gpt-4o-mini(?:-\d{4}-\d{2}-\d{2})?$/.test(chat.observedModel || '')
    && HEX64.test(chat.responseIdSha256 || ''),
  'runtime OpenAI chat probe is invalid');
  invariant(hasExactKeys(embedding,
    ['provider', 'requestedModel', 'observedModel', 'vectorDimensions', 'responseIdSha256', 'completedAt'])
    && embedding.provider === 'openai' && embedding.requestedModel === 'text-embedding-3-small'
    && embedding.observedModel === 'text-embedding-3-small'
    && embedding.vectorDimensions === 1536 && HEX64.test(embedding.responseIdSha256 || ''),
  'runtime OpenAI embedding probe is invalid');
  const receiptTime = Date.parse(observedAt);
  for (const item of [evidence.billing, chat, embedding]) {
    const text = item.observedAt || item.completedAt;
    invariant(typeof text === 'string'
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(text),
    'runtime OpenAI evidence timestamp is missing or noncanonical');
    const timestamp = Date.parse(text);
    invariant(Number.isFinite(timestamp) && Math.abs(receiptTime - timestamp) <= 2 * 60 * 1000,
      'runtime OpenAI evidence is stale or detached from the observation');
  }
  return evidence;
}

function validateRuntimeSupportingEvidence(key, evidence) {
  if (key === 'emailStorage') {
    invariant(hasExactKeys(evidence, ['schemaVersion', 'releaseSha', 'observedAt', 'kind', 'email', 'storage'])
      && hasExactKeys(evidence.email,
        ['smtpHost', 'smtpPort', 'smtpSecure', 'sendgridEnabled', 'sendgridWebhookEnabled'])
      && evidence.email.smtpHost === 'smtp.gmail.com' && evidence.email.smtpPort === '587'
      && evidence.email.smtpSecure === 'false' && evidence.email.sendgridEnabled === 'false'
      && evidence.email.sendgridWebhookEnabled === 'false'
      && hasExactKeys(evidence.storage, ['provider', 'localProductionEnabled'])
      && evidence.storage.provider === 'local' && evidence.storage.localProductionEnabled === 'true',
    'runtime email or local-storage evidence is invalid');
  }
  if (key === 'malware') {
    invariant(hasExactKeys(evidence, ['schemaVersion', 'releaseSha', 'observedAt', 'kind', 'malware'])
      && hasExactKeys(evidence.malware, ['containerHealth', 'engineVersion', 'signatureVersion',
        'signatureAgeSeconds', 'safeScanResult', 'eicarScanResult'])
      && evidence.malware.containerHealth === 'healthy'
      && /^\d+(?:\.\d+){1,3}$/.test(evidence.malware.engineVersion || '')
      && /^\d+$/.test(evidence.malware.signatureVersion || '')
      && Number.isSafeInteger(evidence.malware.signatureAgeSeconds)
      && evidence.malware.signatureAgeSeconds >= 0 && evidence.malware.signatureAgeSeconds <= 72 * 60 * 60
      && evidence.malware.safeScanResult === 'OK' && evidence.malware.eicarScanResult === 'FOUND',
    'runtime malware active-probe evidence is invalid');
  }
  if (key === 'monitor') {
    const monitorKeys = ['exactShaAndImages', 'database', 'redis', 'backend', 'worker', 'frontend',
      'queues', 'resources', 'originPolicy', 'backupFresh'];
    const zeroKeys = ['bullRunnable', 'pgbossRunnable', 'redisKeys', 'uploadFiles',
      'providerActiveIncidents', 'providerIncidents', 'providerSignals'];
    invariant(hasExactKeys(evidence,
      ['schemaVersion', 'releaseSha', 'observedAt', 'kind', 'monitor', 'zeros'])
      && hasExactKeys(evidence.monitor, monitorKeys)
      && monitorKeys.every((field) => evidence.monitor[field] === true)
      && hasExactKeys(evidence.zeros, zeroKeys)
      && zeroKeys.every((field) => evidence.zeros[field] === 0),
    'runtime monitor, queue, upload or provider-zero evidence is invalid');
  }
  if (key === 'backupRestore') {
    invariant(hasExactKeys(evidence,
      ['schemaVersion', 'releaseSha', 'observedAt', 'kind', 'backupRestore'])
      && hasExactKeys(evidence.backupRestore, ['backupKind', 'backupManifestSha256',
        'manifestSignatureVerified', 'databaseCiphertextSha256', 'databaseCiphertextVerified',
        'uploadsCiphertextSha256', 'uploadsCiphertextVerified', 'disposableDatabaseCreated',
        'disposableDatabaseIdentitySha256', 'sourceAdminDigest', 'restoredAdminDigest',
        'disposableDatabaseDropped', 'restoreLogSha256', 'attestationSha256'])
      && evidence.backupRestore.backupKind === 'runtime-acceptance'
      && HEX64.test(evidence.backupRestore.backupManifestSha256 || '')
      && evidence.backupRestore.manifestSignatureVerified === true
      && HEX64.test(evidence.backupRestore.databaseCiphertextSha256 || '')
      && evidence.backupRestore.databaseCiphertextVerified === true
      && HEX64.test(evidence.backupRestore.uploadsCiphertextSha256 || '')
      && evidence.backupRestore.uploadsCiphertextVerified === true
      && evidence.backupRestore.disposableDatabaseCreated === true
      && HEX64.test(evidence.backupRestore.disposableDatabaseIdentitySha256 || '')
      && HEX64.test(evidence.backupRestore.sourceAdminDigest || '')
      && evidence.backupRestore.restoredAdminDigest === evidence.backupRestore.sourceAdminDigest
      && evidence.backupRestore.disposableDatabaseDropped === true
      && HEX64.test(evidence.backupRestore.restoreLogSha256 || '')
      && HEX64.test(evidence.backupRestore.attestationSha256 || ''),
    'runtime signed encrypted backup or disposable-restore evidence is invalid');
  }
  return evidence;
}

function validateRuntimeAcceptanceEnvelope(value, { releaseSha, targetDatabase, nowMs = Date.now(),
  readArtifact = readSecureFile, readObserver = readSecureFile, onProvenance = null,
  onExternalEvidence = null } = {}) {
  invariant(hasExactKeys(value, RUNTIME_ENVELOPE_KEYS)
    && value.schemaVersion === 2 && value.kind === 'neryth-admin-control-plane-runtime-acceptance'
    && value.releaseSha === releaseSha && value.targetDatabase === targetDatabase
    && HEX64.test(value.targetContextSha256 || ''),
  'runtime acceptance envelope is invalid');
  parseCompletedAt(value.completedAt, nowMs);
  invariant(hasExactKeys(value.observer, ['path', 'sourceSha256', 'installedSha256', 'bytes'])
    && value.observer.path === RUNTIME_OBSERVER_PATH
    && HEX64.test(value.observer.sourceSha256 || '')
    && value.observer.installedSha256 === value.observer.sourceSha256
    && Number.isSafeInteger(value.observer.bytes) && value.observer.bytes > 0
    && value.observer.bytes <= 4 * 1024 * 1024,
  'runtime observer authority is invalid');
  const observerBytes = readObserver(value.observer.path, { expectedUid: 0, maxBytes: 4 * 1024 * 1024 });
  invariant(observerBytes.length === value.observer.bytes
    && sha256(observerBytes) === value.observer.installedSha256,
  'runtime observer bytes changed');

  invariant(Array.isArray(value.artifacts) && value.artifacts.length === RUNTIME_ARTIFACT_SPEC.length,
    'runtime evidence artifact set is incomplete');
  const artifactDigests = Object.create(null);
  let measuredProvenance;
  for (let index = 0; index < RUNTIME_ARTIFACT_SPEC.length; index += 1) {
    const spec = RUNTIME_ARTIFACT_SPEC[index];
    const binding = value.artifacts[index];
    const expectedPath = path.join(STATE_ROOT, spec.file);
    invariant(hasExactKeys(binding, ['kind', 'path', 'sha256', 'bytes'])
      && binding.kind === spec.key && binding.path === expectedPath
      && HEX64.test(binding.sha256 || '') && Number.isSafeInteger(binding.bytes)
      && binding.bytes > 0 && binding.bytes <= MAX_RECEIPT_BYTES,
    'runtime evidence artifact binding is invalid');
    const bytes = readArtifact(binding.path, { expectedUid: 0, maxBytes: MAX_RECEIPT_BYTES });
    invariant(bytes.length === binding.bytes && sha256(bytes) === binding.sha256,
      'runtime evidence artifact size or digest changed');
    const evidence = parseCanonicalJson(bytes, `runtime ${spec.key} evidence`, MAX_RECEIPT_BYTES);
    invariant(evidence.schemaVersion === 1 && evidence.kind === spec.kind
      && evidence.releaseSha === releaseSha && evidence.observedAt === value.completedAt,
    'runtime evidence artifact identity is invalid');
    if (spec.key === 'provenance') {
      invariant(hasExactKeys(evidence, ['schemaVersion', 'releaseSha', 'observedAt', 'kind',
        'provenance', 'runtimeEnvironment'])
        && hasExactKeys(evidence.provenance, ['repoHead', 'repoClean', 'installReceiptSha256',
          'backendImageId', 'backendImageDigest', 'frontendImageId', 'frontendSourceRevision',
          'daemonId', 'daemonServerVersion', 'daemonRootDigest', 'backendImageIdAfter',
          'backendImageDigestAfter', 'frontendImageIdAfter', 'frontendSourceRevisionAfter', 'daemonIdAfter'])
        && evidence.provenance.repoHead === releaseSha && evidence.provenance.repoClean === true
        && HEX64.test(evidence.provenance.installReceiptSha256 || '')
        && IMAGE_ID.test(evidence.provenance.backendImageId || '')
        && IMAGE_DIGEST.test(evidence.provenance.backendImageDigest || '')
        && IMAGE_ID.test(evidence.provenance.frontendImageId || '')
        && evidence.provenance.frontendSourceRevision === releaseSha
        && evidence.provenance.backendImageIdAfter === evidence.provenance.backendImageId
        && evidence.provenance.backendImageDigestAfter === evidence.provenance.backendImageDigest
        && evidence.provenance.frontendImageIdAfter === evidence.provenance.frontendImageId
        && evidence.provenance.frontendSourceRevisionAfter === evidence.provenance.frontendSourceRevision
        && typeof evidence.provenance.daemonId === 'string'
        && evidence.provenance.daemonIdAfter === evidence.provenance.daemonId
        && /^\d+\.\d+(?:\.\d+)?(?:[-+._A-Za-z0-9]*)$/.test(evidence.provenance.daemonServerVersion || '')
        && HEX64.test(evidence.provenance.daemonRootDigest || ''),
      'runtime provenance evidence or install authority binding is invalid');
      invariant(hasExactKeys(evidence.runtimeEnvironment, ['aiEnabled', 'aiProvider', 'chatModel',
        'embeddingModel', 'embeddingDimensions', 'openaiBaseUrl', 'smtpHost', 'smtpPort',
        'smtpSecure', 'sendgridEnabled', 'sendgridWebhookEnabled', 'storageProvider',
        'localStorageProductionEnabled'])
        && evidence.runtimeEnvironment.aiEnabled === 'true'
        && evidence.runtimeEnvironment.aiProvider === 'openai'
        && evidence.runtimeEnvironment.chatModel === 'gpt-4o-mini'
        && evidence.runtimeEnvironment.embeddingModel === 'text-embedding-3-small'
        && evidence.runtimeEnvironment.embeddingDimensions === '1536'
        && evidence.runtimeEnvironment.openaiBaseUrl === ''
        && evidence.runtimeEnvironment.smtpHost === 'smtp.gmail.com'
        && evidence.runtimeEnvironment.smtpPort === '587'
        && evidence.runtimeEnvironment.smtpSecure === 'false'
        && evidence.runtimeEnvironment.sendgridEnabled === 'false'
        && evidence.runtimeEnvironment.sendgridWebhookEnabled === 'false'
        && evidence.runtimeEnvironment.storageProvider === 'local'
        && evidence.runtimeEnvironment.localStorageProductionEnabled === 'true',
      'runtime environment evidence is invalid');
      measuredProvenance = evidence.provenance;
      if (onProvenance) onProvenance(evidence.provenance);
    }
    if (spec.key === 'ai') {
      validateRuntimeAiEvidence(evidence, releaseSha, value.completedAt);
      if (onExternalEvidence) onExternalEvidence('billing', evidence.billing);
    }
    if (spec.key === 'backupRestore' && onExternalEvidence) {
      onExternalEvidence('backup', evidence.backupRestore);
    }
    validateRuntimeSupportingEvidence(spec.key, evidence);
    artifactDigests[spec.key] = binding.sha256;
  }
  const runtime = validateRuntimeBody(value.runtime);
  invariant(measuredProvenance
    && runtime.provenance.backendImageId === measuredProvenance.backendImageId
    && runtime.provenance.backendImageDigest === measuredProvenance.backendImageDigest
    && runtime.provenance.daemonDigest === sha256(canonicalBytes({ schemaVersion: 1,
      id: measuredProvenance.daemonId,
      serverVersion: measuredProvenance.daemonServerVersion,
      dockerRootDigest: measuredProvenance.daemonRootDigest }))
    && runtime.provenance.environmentDigest === artifactDigests.provenance
    && runtime.ai.evidenceDigest === artifactDigests.ai
    && runtime.emailTransport.evidenceDigest === artifactDigests.emailStorage
    && runtime.malware.evidenceDigest === artifactDigests.malware
    && runtime.monitor.evidenceDigest === artifactDigests.monitor
    && runtime.backupRestore.evidenceDigest === artifactDigests.backupRestore,
  'runtime evidence digests do not match signed artifacts');
  invariant(hasExactKeys(value.signing, ['principal', 'namespace', 'signaturePath'])
    && value.signing.principal === RUNTIME_SIGNING_PRINCIPAL
    && value.signing.namespace === RUNTIME_SIGNING_NAMESPACE
    && value.signing.signaturePath === RUNTIME_ACCEPTANCE_SIGNATURE_PATH,
  'runtime signing principal, namespace or signature path is invalid');
  rejectSensitiveContent(value);
  return runtime;
}

function validateRuntimeAcceptance(value, { releaseSha, targetDatabase, nowMs = Date.now(), envelope = false,
  readArtifact = readSecureFile, readObserver = readSecureFile } = {}) {
  if (envelope) return validateRuntimeAcceptanceEnvelope(value, {
    releaseSha, targetDatabase, nowMs, readArtifact, readObserver,
  });
  return validateRuntimeBody(value);
}

function validateReceipt({ receiptBytes, expectedSha, nowMs = Date.now(), readArtifact = readSecureFile }) {
  invariant(HEX40.test(expectedSha || ''), 'expected SHA must be lowercase 40-hex');
  const receipt = parseCanonicalJson(receiptBytes, 'cutover receipt');
  invariant(hasExactKeys(receipt, TOP_KEYS), 'receipt must have the exact key set and order');
  invariant(receipt.schemaVersion === 1 && receipt.kind === RECEIPT_KIND
    && receipt.releaseSha === expectedSha && receipt.mode === 'verify-target', 'receipt schema, mode or SHA is invalid');
  parseCompletedAt(receipt.completedAt, nowMs);
  rejectSensitiveContent(receipt);

  invariant(hasExactKeys(receipt.source, SOURCE_KEYS), 'source evidence must have exact keys');
  invariant(hasExactKeys(receipt.source.hostinger, HOSTINGER_KEYS), 'Hostinger source evidence must have exact keys');
  invariant(hasExactKeys(receipt.source.datahostParity, DATAHOST_KEYS), 'DataHost parity evidence must have exact keys');
  for (const source of [receipt.source.hostinger, receipt.source.datahostParity]) {
    invariant(SAFE_IDENTITY.test(source.identity) && HEX64.test(source.clusterIdentityDigest)
      && source.releaseSha === expectedSha && HEX64.test(source.schemaDigest)
      && HEX64.test(source.freezeEvidenceDigest),
      'source identity, SHA or schema digest is invalid');
    assertEvidence(source.adminUsers, 'source admin users');
    assertEvidence(source.webauthn, 'source WebAuthn');
  }
  for (const key of ['recoveryCodes', 'adminAuditLogs', 'godAuditLogs']) assertEvidence(receipt.source.hostinger[key], `Hostinger ${key}`);
  invariant(JSON.stringify(receipt.source.hostinger.adminUsers) === JSON.stringify(receipt.source.datahostParity.adminUsers)
    && JSON.stringify(receipt.source.hostinger.webauthn) === JSON.stringify(receipt.source.datahostParity.webauthn),
  'DataHost final admin identity/WebAuthn parity does not match Hostinger');

  invariant(hasExactKeys(receipt.target, TARGET_KEYS) && receipt.target.identity === 'hostinger-fresh-postgresql16-v1'
    && HEX64.test(receipt.target.clusterIdentityDigest),
    'target identity is invalid');
  assertTargetDatabase(receipt.target.databaseName);
  invariant(hasExactKeys(receipt.migration, MIGRATION_KEYS), 'migration evidence must have exact keys');
  invariant(HEX64.test(receipt.migration.manifestDigest) && HEX64.test(receipt.migration.ledgerDigest)
    && Number.isSafeInteger(receipt.migration.rowCount) && receipt.migration.rowCount > 0,
  'migration manifest, ledger or row count is invalid');
  for (const key of ['failedRows', 'rolledBackRows', 'duplicateRows', 'extraRows', 'missingRows']) {
    invariant(receipt.migration[key] === 0, `migration ${key} must be zero`);
  }
  invariant(receipt.migration.secondDeployLedgerDigest === receipt.migration.ledgerDigest,
    'second migration deploy ledger digest changed');
  invariant(IMAGE_ID.test(receipt.migration.backendImageId)
    && IMAGE_DIGEST.test(receipt.migration.backendImageDigest)
    && HEX64.test(receipt.migration.daemonDigest), 'immutable migration runtime evidence is invalid');
  invariant(hasExactKeys(receipt.database, ['digest']) && HEX64.test(receipt.database.digest), 'database digest is invalid');
  invariant(hasExactKeys(receipt.schema, ['digest']) && HEX64.test(receipt.schema.digest)
    && receipt.migration.secondDeploySchemaDigest === receipt.schema.digest,
  'second migration deploy schema digest changed');
  invariant(hasExactKeys(receipt.extensions, ['digest', 'required']) && HEX64.test(receipt.extensions.digest)
    && JSON.stringify(receipt.extensions.required) === JSON.stringify(REQUIRED_EXTENSIONS), 'required extension set is invalid');

  invariant(hasExactKeys(receipt.tables, TABLE_KEYS), 'table evidence must have the exact key order');
  for (const key of TABLE_KEYS) assertEvidence(receipt.tables[key], `target ${key}`);
  for (const [targetKey, hostingerKey] of [
    ['adminUsers', 'adminUsers'], ['webauthn', 'webauthn'], ['recoveryCodes', 'recoveryCodes'],
    ['adminAuditLogs', 'adminAuditLogs'], ['godAuditLogs', 'godAuditLogs'],
  ]) invariant(JSON.stringify(receipt.tables[targetKey]) === JSON.stringify(receipt.source.hostinger[hostingerKey]),
    `target ${targetKey} does not exactly match Hostinger authority`);
  invariant(hasExactKeys(receipt.auditAuthority, AUDIT_KEYS) && receipt.auditAuthority.source === 'HOSTINGER_EXACT'
    && receipt.auditAuthority.datahostRowsImported === 0
    && JSON.stringify(receipt.auditAuthority.adminAuditLogs) === JSON.stringify(receipt.source.hostinger.adminAuditLogs)
    && JSON.stringify(receipt.auditAuthority.godAuditLogs) === JSON.stringify(receipt.source.hostinger.godAuditLogs),
  'audit authority is not exact Hostinger-only data');

  assertZeroMap(receipt.orphans, ORPHAN_KEYS, 'orphan evidence');
  invariant(hasExactKeys(receipt.roles, ROLE_KEYS) && /^[a-z_][a-z0-9_]{0,62}$/.test(receipt.roles.applicationRole)
    && receipt.roles.ownerRole === 'postgres' && receipt.roles.leastPrivilege === true
    && receipt.roles.publicSchemaRevoked === true && receipt.roles.connectRevoked === true
    && receipt.roles.writersBlocked === true && receipt.roles.recursiveMembershipSafe === true
    && receipt.roles.noUnexpectedOwnership === true && receipt.roles.exactAclAllowlist === true
    && receipt.roles.pgbossProvisioned === true && HEX64.test(receipt.roles.privilegeDigest),
  'application role, privilege, CONNECT timing or pgboss evidence is invalid');
  invariant(hasExactKeys(receipt.provider, PROVIDER_KEYS) && receipt.provider.transferRows === 0
    && receipt.provider.stateRows === 1 && receipt.provider.senderDisabled === true
    && receipt.provider.monitorReady === false && receipt.provider.activeIncidentRows === 0
    && receipt.provider.incidentRows === 0 && receipt.provider.signalRows === 0,
  'fresh provider fail-closed evidence is invalid');
  assertZeroMap(receipt.zeros, ZERO_KEYS, 'zero-data evidence');
  invariant(hasExactKeys(receipt.queues, QUEUE_KEYS) && receipt.queues.bullRunnable === 0
    && receipt.queues.pgbossRunnable === 0 && receipt.queues.redisEmpty === true,
  'queue or Redis empty evidence is invalid');
  invariant(hasExactKeys(receipt.uploads, UPLOAD_KEYS) && receipt.uploads.empty === true
    && HEX64.test(receipt.uploads.policyDigest), 'upload empty-policy evidence is invalid');
  invariant(hasExactKeys(receipt.journal, JOURNAL_KEYS) && receipt.journal.phase === 'verified'
    && receipt.journal.cleanupStatus === 'VERIFIED' && receipt.journal.pendingObjects === 0
    && path.isAbsolute(receipt.journal.path) && path.dirname(receipt.journal.path) === STATE_ROOT
    && HEX64.test(receipt.journal.sha256) && Number.isSafeInteger(receipt.journal.bytes)
    && receipt.journal.bytes > 0 && receipt.journal.bytes <= 128 * 1024,
  'journal cleanup evidence is invalid');
  validateRuntimeAcceptance(receipt.runtime, { releaseSha: expectedSha, targetDatabase: receipt.target.databaseName, nowMs });
  invariant(receipt.runtime.provenance.backendImageId === receipt.migration.backendImageId
    && receipt.runtime.provenance.backendImageDigest === receipt.migration.backendImageDigest
    && receipt.runtime.provenance.daemonDigest === receipt.migration.daemonDigest,
  'runtime environment/image does not match immutable migration authority');
  invariant(hasExactKeys(receipt.firstTargetWrite, FIRST_WRITE_KEYS)
    && receipt.firstTargetWrite.state === 'WRITERS_BLOCKED'
    && receipt.firstTargetWrite.appConnect === false
    && receipt.firstTargetWrite.activeWriterSessions === 0
    && receipt.firstTargetWrite.dnsOnlyRollbackAllowed === true
    && HEX64.test(receipt.firstTargetWrite.evidenceDigest),
  'first application write or DNS rollback boundary is unsafe');

  invariant(Array.isArray(receipt.artifacts), 'receipt artifacts must be an array');
  const seenPaths = new Set();
  let runtimeArtifactMatched = false;
  let runtimeSignatureMatched = false;
  const runtimeEvidenceMatched = new Set();
  let journalArtifactMatched = false;
  for (const artifact of receipt.artifacts) {
    invariant(hasExactKeys(artifact, ARTIFACT_KEYS) && /^[a-z][a-z0-9-]{2,63}$/.test(artifact.kind)
      && path.isAbsolute(artifact.path) && path.normalize(artifact.path) === artifact.path
      && path.dirname(artifact.path) === STATE_ROOT
      && HEX64.test(artifact.sha256) && Number.isSafeInteger(artifact.bytes)
      && artifact.bytes > 0 && artifact.bytes <= MAX_ARTIFACT_BYTES && !seenPaths.has(artifact.path),
    'artifact contract is invalid');
    seenPaths.add(artifact.path);
    const bytes = readArtifact(artifact.path, { expectedUid: 0, maxBytes: MAX_ARTIFACT_BYTES });
    invariant(bytes.length === artifact.bytes && sha256(bytes) === artifact.sha256,
      'artifact size or digest changed');
    if (artifact.kind === 'runtime-acceptance') {
      const envelope = parseCanonicalJson(bytes, 'runtime acceptance artifact', MAX_RECEIPT_BYTES);
      const runtime = validateRuntimeAcceptance(envelope, { releaseSha: expectedSha,
        targetDatabase: receipt.target.databaseName, nowMs, envelope: true,
        readArtifact, readObserver: readArtifact });
      invariant(JSON.stringify(runtime) === JSON.stringify(receipt.runtime),
        'runtime acceptance artifact does not match receipt evidence');
      runtimeArtifactMatched = true;
    } else if (artifact.kind === 'runtime-acceptance-signature') {
      invariant(artifact.path === RUNTIME_ACCEPTANCE_SIGNATURE_PATH,
        'runtime acceptance signature artifact path changed');
      runtimeSignatureMatched = true;
    } else if (artifact.kind.startsWith('runtime-')) {
      const spec = RUNTIME_ARTIFACT_SPEC.find((item) => item.receiptKind === artifact.kind);
      invariant(spec && artifact.path === path.join(STATE_ROOT, spec.file),
        'runtime evidence artifact path or kind changed');
      runtimeEvidenceMatched.add(spec.key);
    } else if (artifact.kind === 'verified-journal') {
      invariant(artifact.path === receipt.journal.path && artifact.sha256 === receipt.journal.sha256
        && artifact.bytes === receipt.journal.bytes, 'verified journal artifact binding changed');
      const journal = parseCanonicalJson(bytes, 'verified journal artifact', 128 * 1024);
      invariant(journal.phase === 'verified' && journal.cleanupStatus === 'VERIFIED'
        && journal.mode === 'verify-target' && journal.releaseSha === expectedSha,
      'verified journal artifact is pending or belongs to another action');
      journalArtifactMatched = true;
    }
  }
  invariant(runtimeArtifactMatched, 'runtime acceptance artifact is missing');
  invariant(runtimeSignatureMatched, 'runtime acceptance signature artifact is missing');
  invariant(runtimeEvidenceMatched.size === RUNTIME_ARTIFACT_SPEC.length
    && RUNTIME_ARTIFACT_SPEC.every((item) => runtimeEvidenceMatched.has(item.key)),
  'runtime evidence artifact set is missing');
  invariant(journalArtifactMatched, 'verified journal artifact is missing');
  invariant(hasExactKeys(receipt.signing, SIGNING_KEYS)
    && receipt.signing.principal === SIGNING_PRINCIPAL
    && receipt.signing.namespace === SIGNING_NAMESPACE
    && path.isAbsolute(receipt.signing.signaturePath)
    && path.dirname(receipt.signing.signaturePath) === STATE_ROOT,
  'signing principal, namespace or signature path is invalid');
  return receipt;
}

function verifyDetachedSignature({ receiptPath, signaturePath, input, spawn = spawnSync,
  trustRootPath = TRUST_ROOT_PATH, principal = SIGNING_PRINCIPAL, namespace = SIGNING_NAMESPACE }) {
  invariant(path.isAbsolute(receiptPath) && path.isAbsolute(signaturePath), 'signature inputs must use absolute paths');
  let trustBefore;
  let signatureBefore;
  if (spawn === spawnSync) {
    trustBefore = readSecureFile(trustRootPath, { expectedUid: 0, maxBytes: 128 * 1024 });
    signatureBefore = readSecureFile(signaturePath, { expectedUid: 0, maxBytes: 128 * 1024 });
  }
  const result = spawn('/usr/bin/ssh-keygen', [
    '-Y', 'verify', '-f', trustRootPath, '-I', principal,
    '-n', namespace, '-s', signaturePath,
  ], { input, encoding: 'utf8', env: minimalEnvironment(), shell: false, timeout: 10000,
    stdio: ['pipe', 'pipe', 'pipe'] });
  invariant(result.status === 0, 'receipt signature verification failed');
  if (spawn === spawnSync) {
    const trustAfter = readSecureFile(trustRootPath, { expectedUid: 0, maxBytes: 128 * 1024 });
    const signatureAfter = readSecureFile(signaturePath, { expectedUid: 0, maxBytes: 128 * 1024 });
    invariant(sha256(trustBefore) === sha256(trustAfter) && sha256(signatureBefore) === sha256(signatureAfter),
      'signature trust root or detached signature changed during verification');
  }
  return true;
}

function verifyReceiptFiles({ receiptPath, expectedSha, nowMs = Date.now() }) {
  assertSafeAmbientEnvironment();
  const receiptBytes = readSecureFile(receiptPath, { expectedUid: 0, maxBytes: MAX_RECEIPT_BYTES });
  const untrusted = parseCanonicalJson(receiptBytes, 'cutover receipt');
  invariant(isPlainObject(untrusted.signing) && path.isAbsolute(untrusted.signing.signaturePath)
    && path.dirname(untrusted.signing.signaturePath) === STATE_ROOT,
    'receipt signature path is absent');
  readSecureFile(TRUST_ROOT_PATH, { expectedUid: 0, maxBytes: 128 * 1024 });
  readSecureFile(untrusted.signing.signaturePath, { expectedUid: 0, maxBytes: 128 * 1024 });
  verifyDetachedSignature({ receiptPath, signaturePath: untrusted.signing.signaturePath, input: receiptBytes });
  invariant(readSecureFile(receiptPath, { expectedUid: 0, maxBytes: MAX_RECEIPT_BYTES }).equals(receiptBytes),
    'receipt changed during signature verification');
  const receipt = validateReceipt({ receiptBytes, expectedSha, nowMs });
  const runtimeFiles = verifyRuntimeAcceptanceFiles({ releaseSha: expectedSha,
    targetDatabase: receipt.target.databaseName, nowMs });
  invariant(JSON.stringify(runtimeFiles.runtime) === JSON.stringify(receipt.runtime),
    'standalone runtime acceptance does not match the cutover receipt');
  verifyRepositoryBinding({ root: ROOT, expectedSha,
    expectedManifestDigest: receipt.migration.manifestDigest });
  return receipt;
}

function parseCli(argv) {
  if (argv.length === 4 && argv[0] === '--receipt' && path.isAbsolute(argv[1])
    && argv[2] === '--expected-sha' && HEX40.test(argv[3])) {
    return { receiptPath: path.normalize(argv[1]), expectedSha: argv[3] };
  }
  throw new Error('Usage: verify-admin-control-plane-cutover-receipt.cjs --receipt ABSOLUTE_PATH --expected-sha FULL_SHA');
}

async function main(argv = process.argv.slice(2)) {
  try {
    if (argv[0] === '--control') return await runControl(argv);
    if (argv[0] === '--control-finalize') return await runControlFinalize(argv);
    if (argv[0] === '--export-sign-request') return exportSigningRequest(argv);
    if (argv[0] === '--export-sign-payload') return exportSigningPayload(argv);
    if (argv[0] === '--stage-signature') return await stageSigningSignature(argv);
    const parsed = parseCli(argv);
    verifyReceiptFiles(parsed);
    process.stdout.write(`ADMIN_CONTROL_PLANE_CUTOVER_RECEIPT status=PASS sha=${parsed.expectedSha}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`ERROR: ${String(error.message).replace(/[\r\n]/g, ' ')}\n`);
    return 1;
  }
}

if (require.main === module) main().then((code) => { process.exitCode = code; });

module.exports = {
  CAPTURE_COLUMNS, CONFIG_PATH, MODES, REQUIRED_EXTENSIONS, SIGNING_NAMESPACE,
  SIGNING_PRINCIPAL, STATE_ROOT, TARGET_DATABASES, TRUST_ROOT_PATH,
  RUNTIME_ACCEPTANCE_PATH, RUNTIME_ACCEPTANCE_SIGNATURE_PATH, RUNTIME_ARTIFACT_SPEC,
  RUNTIME_SIGNING_NAMESPACE, RUNTIME_SIGNING_PRINCIPAL, RUNTIME_TRUST_ROOT_PATH,
  RUNTIME_INSTALL_RECEIPT_PATH, RUNTIME_INSTALL_SIGNATURE_PATH, RUNTIME_INSTALL_TRUST_ROOT_PATH,
  RUNTIME_INSTALL_SIGNING_NAMESPACE, RUNTIME_INSTALL_SIGNING_PRINCIPAL,
  RUNTIME_PRODUCER_PATH, RUNTIME_OBSERVER_PATH, RUNTIME_SAMPLER_PATH,
  RUNTIME_BILLING_RECEIPT_PATH, RUNTIME_BILLING_SIGNATURE_PATH, RUNTIME_BILLING_TRUST_ROOT_PATH,
  RUNTIME_BILLING_SIGNING_NAMESPACE, RUNTIME_BILLING_SIGNING_PRINCIPAL,
  RUNTIME_BACKUP_RECEIPT_PATH, RUNTIME_BACKUP_SIGNATURE_PATH, RUNTIME_BACKUP_TRUST_ROOT_PATH,
  RUNTIME_BACKUP_SIGNING_NAMESPACE, RUNTIME_BACKUP_SIGNING_PRINCIPAL,
  advanceWorkflow, adminAggregateDigest, approvalToken, assertCleanRepositoryEvidence,
  atomicMoveAuthorityForPlatform, commissionedAtomicMoveAuthority,
  assertNoStagingRecoveryObject,
  assertExactDatabaseRecoveryIdentity, assertExactPrepareRecoveryState,
  bindOwnedFileRecord, buildExactAdminRecoverySql, buildPrepareOwnershipMarkerSql,
  buildPrepareRecoveryCatalogSql,
  buildRowEvidenceSql,
  buildPrepareRecoveryContentSql, prepareRecoveryCatalogDigest, prepareRecoveryContentDigest,
  fencePrepareRecoveryDatabase, runPrepareRecoveryFence, databaseIdentityFingerprint,
  assertSafeAmbientEnvironment, assertSourceReattestation, assertTargetDatabase,
  buildMigrationManifest, buildPreMutationRoleSafetySql, buildRoleEvidenceSql,
  canonicalBytes, initialWorkflowState, makePlan, minimalEnvironment, newJournal,
  finalizeOffHostSigningRequest, makeOffHostSigningRequest, publishOffHostSigningRequest,
  abandonOffHostSigningRequest, actionAuthorityDigest, assertOffHostSigningPublished,
  exportSigningPayload, exportSigningRequest,
  markOffHostSigningPublished, stageOffHostSignature,
  markJournalRecovered, markJournalVerified, parseCanonicalJson, parseCli, parseRecipientFingerprint,
  measurePrepareRecoveryState, readJournal, readSecureFile, readSigningJournal,
  quarantineExactOwnedFile, removeExactOwnedFile, repositoryEvidence,
  pendingSigningPayloads, provisionApplicationAcl, runControl, runControlFinalize, runImmutableMigration,
  sha256, validateReceipt,
  validateRuntimeAcceptance, validateRuntimeAcceptanceEnvelope, verifyDetachedSignature,
  validatePreMutationRoleSafety, validateRoleEvidence, verifyReceiptFiles, verifyRuntimeAcceptanceFiles,
  validateMeasuredClusterIdentities, validateSourceDatabaseBinding,
  verifyRuntimeExternalAttestation, verifyRuntimeInstallReceipt,
  verifyRepositoryBinding, writeExclusiveDurable, replaceDurable,
};
