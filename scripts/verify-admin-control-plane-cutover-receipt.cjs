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
const SIGNER_PATH = '/usr/local/libexec/neryth-admin-control-plane-sign';
const PSQL_PATH = '/usr/bin/psql';
const GPG_PATH = '/usr/bin/gpg';
const DOCKER_PATH = '/usr/bin/docker';
const REDIS_CLI_PATH = '/usr/bin/redis-cli';
const RUNTIME_ACCEPTANCE_PATH = '/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json';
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
const JOURNAL_KEYS = Object.freeze(['phase', 'cleanupStatus', 'pendingObjects', 'path', 'sha256', 'bytes']);
const FIRST_WRITE_KEYS = Object.freeze(['state', 'appConnect', 'activeWriterSessions', 'dnsOnlyRollbackAllowed', 'evidenceDigest']);
const ARTIFACT_KEYS = Object.freeze(['kind', 'path', 'sha256', 'bytes']);
const SIGNING_KEYS = Object.freeze(['principal', 'namespace', 'signaturePath']);

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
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
    if (error?.code === 'EEXIST') throw new Error('output destination is occupied or already exists');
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

function newJournal({ mode, releaseSha, approvalTokenHash, ownedObjects }) {
  invariant(MODES.includes(mode) && HEX40.test(releaseSha || '') && HEX64.test(approvalTokenHash || ''),
    'journal binding is invalid');
  invariant(Array.isArray(ownedObjects) && ownedObjects.length > 0
    && ownedObjects.every((entry) => /^[a-z]+:[a-z0-9_./-]+$/.test(entry)), 'journal owned objects are invalid');
  return {
    schemaVersion: 1, kind: 'neryth-admin-control-plane-cutover-journal', mode,
    releaseSha, approvalTokenHash, phase: 'intent-durable', firstTargetWrite: false,
    ownedObjects: [...ownedObjects], cleanupStatus: 'PENDING',
  };
}

function readJournal(file, options = {}) {
  const value = parseCanonicalJson(readSecureFile(file, options), 'cutover journal', 128 * 1024);
  invariant(hasExactKeys(value, [
    'schemaVersion', 'kind', 'mode', 'releaseSha', 'approvalTokenHash', 'phase',
    'firstTargetWrite', 'ownedObjects', 'cleanupStatus',
  ]), 'cutover journal has extra, missing or reordered keys');
  invariant(value.schemaVersion === 1 && value.kind === 'neryth-admin-control-plane-cutover-journal'
    && MODES.includes(value.mode) && HEX40.test(value.releaseSha) && HEX64.test(value.approvalTokenHash)
    && ['intent-durable', 'mutating', 'verified', 'recovered'].includes(value.phase)
    && typeof value.firstTargetWrite === 'boolean' && Array.isArray(value.ownedObjects)
    && ['PENDING', 'VERIFIED'].includes(value.cleanupStatus), 'cutover journal is invalid');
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

function readControlConfig() {
  const value = parseCanonicalJson(readSecureFile(CONFIG_PATH, { expectedUid: 0, maxBytes: 64 * 1024 }), 'cutover configuration', 64 * 1024);
  invariant(hasExactKeys(value, CONFIG_KEYS) && value.schemaVersion === 1, 'cutover configuration must have exact keys');
  assertTargetDatabase(value.targetDatabase, value.sourceDatabaseNames);
  invariant(Array.isArray(value.sourceDatabaseNames) && value.sourceDatabaseNames.length === 2
    && value.sourceDatabaseNames.every((name) => /^[a-z_][a-z0-9_]{0,62}$/.test(name))
    && new Set(value.sourceDatabaseNames).size === 2, 'source database identity set is invalid');
  invariant(/^[a-z_][a-z0-9_]{0,62}$/.test(value.appRole) && value.appRole !== 'postgres'
    && !value.appRole.startsWith('pg_'), 'application role is invalid');
  assertConnection(value.hostinger, 'Hostinger');
  assertConnection(value.datahost, 'DataHost');
  assertConnection(value.target, 'target', true);
  invariant(hasExactKeys(value.migrationImage, MIGRATION_IMAGE_KEYS)
    && IMAGE_ID.test(value.migrationImage.id) && IMAGE_DIGEST.test(value.migrationImage.digest)
    && /^[1-9][0-9]{0,9}:[1-9][0-9]{0,9}$/.test(value.migrationImage.user),
  'immutable migration image binding is invalid');
  invariant(Array.isArray(value.allowedFunctionSignatures)
    && value.allowedFunctionSignatures.length <= 256
    && new Set(value.allowedFunctionSignatures).size === value.allowedFunctionSignatures.length
    && value.allowedFunctionSignatures.every((signature) =>
      /^(?:public|pgboss)\.[a-z_][a-z0-9_]*\([a-z0-9_, \[\]]*\)$/.test(signature)),
  'application function allowlist is invalid');
  invariant(value.sourceDatabaseNames[0] === value.hostinger.database
    && value.sourceDatabaseNames[1] === value.datahost.database, 'source database identity binding is invalid');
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
  invariant([PSQL_PATH, GPG_PATH, DOCKER_PATH, REDIS_CLI_PATH, SIGNER_PATH, '/usr/bin/ssh-keygen'].includes(command),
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
  invariant(/^[a-z_][a-z0-9_]{0,62}$/.test(value), 'SQL identifier is invalid');
  return `"${value}"`;
}

function rowEvidence(connection, table, dependencies = {}) {
  invariant(Object.hasOwn(CAPTURE_COLUMNS, table), 'row evidence table is not approved');
  const columns = CAPTURE_COLUMNS[table].map((column) => quoteIdentifier(column)).join(',');
  const sql = `SELECT json_build_object('count',count(*),'setDigest',encode(digest(COALESCE(string_agg(to_jsonb(r)::text,E'\\n' ORDER BY "id"),''),'sha256'),'hex'))::text FROM (SELECT ${columns} FROM ${quoteIdentifier(table)}) r;\n`;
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
  return {
    hostinger: clusterIdentityDigest(config.hostinger, dependencies),
    datahost: clusterIdentityDigest(config.datahost, dependencies),
    target: clusterIdentityDigest(connectionForTarget(config, config.target.adminDatabase), dependencies),
  };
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
  const sql = `SELECT encode(digest(COALESCE(string_agg(x,E'\\n' ORDER BY x),''),'sha256'),'hex') FROM (SELECT table_schema||'.'||table_name||'.'||ordinal_position||'.'||column_name||'.'||data_type||'.'||is_nullable AS x FROM information_schema.columns WHERE table_schema IN ('public','pgboss') UNION ALL SELECT 'extension.'||extname||'.'||extversion FROM pg_extension) q;\n`;
  const digest = runPsql(connection, sql, { label: 'schema digest query' }, dependencies).trim();
  invariant(HEX64.test(digest), 'schema digest query returned invalid evidence');
  return digest;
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

function signFile(file, dependencies = {}) {
  const signature = `${file}.sig`;
  invariant(!fs.existsSync(signature), 'signature output is occupied');
  fixedSpawn(SIGNER_PATH, ['--namespace', SIGNING_NAMESPACE, '--input', file, '--output', signature],
    { label: 'detached receipt signing' }, dependencies);
  readSecureFile(signature, { expectedUid: 0, maxBytes: 128 * 1024 });
  return signature;
}

function verifySignedFile(file) {
  readSecureFile(TRUST_ROOT_PATH, { expectedUid: 0, maxBytes: 128 * 1024 });
  const bytes = readSecureFile(file, { expectedUid: 0, maxBytes: MAX_RECEIPT_BYTES });
  const signature = `${file}.sig`;
  readSecureFile(signature, { expectedUid: 0, maxBytes: 128 * 1024 });
  verifyDetachedSignature({ receiptPath: file, signaturePath: signature, input: bytes });
  return { bytes, value: parseCanonicalJson(bytes, 'signed cutover artifact') };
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

function workflowPath() { return path.join(STATE_ROOT, 'workflow.json'); }

function loadWorkflow(releaseSha, manifestDigest) {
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
      try { fs.closeSync(descriptor); } catch {}
      try { fs.unlinkSync(output); } catch {}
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
        signFile(output, dependencies);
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
  runPsql(admin, `CREATE DATABASE ${quoteIdentifier(target)} WITH TEMPLATE template0 ENCODING 'UTF8' OWNER postgres;\nREVOKE ALL ON DATABASE ${quoteIdentifier(target)} FROM PUBLIC;\nREVOKE CONNECT ON DATABASE ${quoteIdentifier(target)} FROM ${quoteIdentifier(config.appRole)};\n`,
    { label: 'fresh target creation' }, dependencies);
  const connection = connectionForTarget(config);
  runPsql(connection, `REVOKE ALL ON SCHEMA public FROM PUBLIC;\nCREATE EXTENSION IF NOT EXISTS vector;\nCREATE EXTENSION IF NOT EXISTS pgcrypto;\nCREATE EXTENSION IF NOT EXISTS btree_gist;\n`, { label: 'target extension and PUBLIC revocation' }, dependencies);
  const migrationRuntime = runImmutableMigration(config, target, dependencies);
  provisionApplicationAcl(config, dependencies);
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
    runPsql(connectionForTarget(config), Buffer.concat(chunks), { label: 'serializable admin assembly', timeout: 300000,
      maxBuffer: 1024 * 1024 }, dependencies);
  } finally { plaintexts.forEach((plaintext) => plaintext.fill(0)); }
  const evidence = Object.fromEntries(Object.keys(CAPTURE_COLUMNS)
    .map((table) => [table, rowEvidence(connectionForTarget(config), table, dependencies)]));
  invariant(Object.entries(evidence).every(([table, value]) => JSON.stringify(value) === JSON.stringify(hostingerCapture.evidence[table])),
    'immediate target evidence does not match Hostinger');
  return { schemaVersion: 1, kind: 'neryth-admin-control-plane-cutover-mode-receipt', mode: 'assemble-target',
    releaseSha, targetDatabase: config.targetDatabase, migrationManifestDigest: manifest.digest,
    completedAt: utcNow(), evidence, datahostRowsImported: 0, firstTargetWrite: false };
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
  const assembled = verifySignedFile(modeReceiptPath('assemble-target')).value;
  // Final receipt authority is live source evidence, not a stale capture receipt.
  reattestCapturedSources(config, hostinger, datahost, dependencies);
  const runtimeSigned = verifySignedFile(RUNTIME_ACCEPTANCE_PATH);
  const runtime = validateRuntimeAcceptance(runtimeSigned.value, {
    releaseSha, targetDatabase: config.targetDatabase, envelope: true,
  });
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
  const receiptFiles = [`file:${modeReceiptPath(mode)}`, `file:${modeReceiptPath(mode)}.sig`,
    `file:${modePlanPath(mode)}`, `file:${modePlanPath(mode)}.sig`];
  if (mode === 'capture-hostinger') return [...Object.keys(CAPTURE_COLUMNS)
    .flatMap((table) => [`file:${path.join(STATE_ROOT, `${table}.jsonl.gpg`)}`, `file:${path.join(STATE_ROOT, `${table}.jsonl.gpg.sig`)}`]), ...receiptFiles];
  if (mode === 'capture-datahost') return receiptFiles;
  if (mode === 'prepare-target') return [`database:${config.targetDatabase}`, ...receiptFiles];
  if (mode === 'assemble-target') return [`schema:cutover_stage_${token.slice(0, 16)}`,
    `admintarget:${config.targetDatabase}`, ...receiptFiles];
  if (mode === 'verify-target') return receiptFiles;
  return receiptFiles;
}

function journalPathFor(mode, token) {
  invariant(MODES.includes(mode) && HEX64.test(token || ''), 'journal path binding is invalid');
  return path.join(STATE_ROOT,
    `${String(MODES.indexOf(mode) + 1).padStart(2, '0')}-${mode}.${sha256(Buffer.from(token))}.journal.json`);
}

function removeExactOwnedFile(file, { expectedUid = 0 } = {}) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file && path.dirname(file) === STATE_ROOT
    || path.isAbsolute(file) && path.normalize(file) === file,
  'journal-owned file path is invalid');
  assertSafeAncestors(file);
  if (!fs.existsSync(file)) return false;
  const stat = fs.lstatSync(file);
  invariant(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1
    && stat.uid === expectedUid && (stat.mode & 0o777) === 0o600,
  'journal-owned file was replaced by a foreign object');
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(descriptor);
    invariant(opened.dev === stat.dev && opened.ino === stat.ino && opened.nlink === 1,
      'journal-owned file changed while opening');
  } finally { fs.closeSync(descriptor); }
  fs.unlinkSync(file);
  const parentDescriptor = fs.openSync(path.dirname(file), fs.constants.O_RDONLY);
  try { fs.fsyncSync(parentDescriptor); } finally { fs.closeSync(parentDescriptor); }
  return true;
}

function recoverJournal(journal, journalPath, config, dependencies = {}) {
  if (journal.phase === 'recovered' && journal.cleanupStatus === 'VERIFIED') {
    throw new Error('prior action recovery is already terminal; obtain a fresh plan and approval token');
  }
  for (const object of journal.ownedObjects) {
    const separator = object.indexOf(':');
    const type = object.slice(0, separator); const value = object.slice(separator + 1);
    if (type === 'file') {
      invariant(path.dirname(value) === STATE_ROOT, 'journal file escaped the fixed state root');
      removeExactOwnedFile(value, { expectedUid: dependencies.expectedUid ?? 0 });
    } else if (type === 'database') {
      assertTargetDatabase(value, config.sourceDatabaseNames);
      const admin = connectionForTarget(config, config.target.adminDatabase);
      runPsql(admin, `DROP DATABASE IF EXISTS ${quoteIdentifier(value)} WITH (FORCE);\n`, { label: 'journal-owned target recovery' }, dependencies);
    } else if (type === 'schema') {
      invariant(/^cutover_stage_[a-f0-9]{16}$/.test(value), 'journal staging schema is invalid');
      runPsql(connectionForTarget(config), `DROP SCHEMA IF EXISTS ${quoteIdentifier(value)} CASCADE;\n`,
        { label: 'journal-owned staging recovery' }, dependencies);
    } else if (type === 'admintarget') {
      invariant(value === config.targetDatabase, 'journal admin target identity changed');
      runPsql(connectionForTarget(config), `TRUNCATE TABLE "admin_sessions","admin_webauthn_credentials","admin_recovery_codes","admin_audit_logs","god_audit_logs","admin_users";\n`,
        { label: 'journal-owned admin assembly recovery' }, dependencies);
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

function publishReceipt(mode, receipt, dependencies = {}) {
  const file = modeReceiptPath(mode);
  const bytes = canonicalBytes(receipt);
  writeExclusiveDurable(file, bytes, { expectedUid: 0 });
  signFile(file, dependencies);
  verifySignedFile(file);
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
  if (fs.existsSync(planFile) !== fs.existsSync(planSignature)) {
    invariant(fs.existsSync(planFile), 'detached plan signature exists without its journal-owned plan');
    const partialBytes = readSecureFile(planFile, { expectedUid: 0, maxBytes: 128 * 1024 });
    const partialPlan = parseCanonicalJson(partialBytes, 'partial action plan', 128 * 1024);
    invariant(hasExactKeys(partialPlan, ['schemaVersion', 'kind', 'mode', 'releaseSha', 'migrationManifestDigest',
      'targetDatabase', 'inputDigest', 'configDigest', 'recipientFingerprint', 'recipientDigest',
      'clusterIdentities', 'nonce']) && partialPlan.schemaVersion === 1
      && partialPlan.kind === 'neryth-admin-control-plane-cutover-plan'
      && partialPlan.mode === parsed.mode && partialPlan.releaseSha === parsed.expectedSha
      && partialPlan.migrationManifestDigest === manifest.digest
      && partialPlan.targetDatabase === config.targetDatabase && partialPlan.inputDigest === inputDigest
      && partialPlan.configDigest === authority.configDigest
      && partialPlan.recipientFingerprint === authority.recipientFingerprint
      && partialPlan.recipientDigest === authority.recipientDigest
      && JSON.stringify(partialPlan.clusterIdentities) === JSON.stringify(authority.clusterIdentities),
    'unsigned plan collision does not belong to the exact current action');
    makePlan(partialPlan);
    fs.unlinkSync(planFile);
    const stateDescriptor = fs.openSync(STATE_ROOT, fs.constants.O_RDONLY);
    try { fs.fsyncSync(stateDescriptor); } finally { fs.closeSync(stateDescriptor); }
  }
  let plan;
  if (fs.existsSync(planFile)) {
    plan = verifySignedFile(planFile).value;
    invariant(hasExactKeys(plan, ['schemaVersion', 'kind', 'mode', 'releaseSha', 'migrationManifestDigest',
      'targetDatabase', 'inputDigest', 'configDigest', 'recipientFingerprint', 'recipientDigest',
      'clusterIdentities', 'nonce']), 'signed action plan has extra, missing or reordered keys');
    invariant(plan.schemaVersion === 1 && plan.kind === 'neryth-admin-control-plane-cutover-plan',
      'signed action plan schema is invalid');
    makePlan(plan);
    invariant(plan.mode === parsed.mode && plan.releaseSha === parsed.expectedSha
      && plan.migrationManifestDigest === manifest.digest && plan.targetDatabase === config.targetDatabase
      && plan.inputDigest === inputDigest && plan.configDigest === authority.configDigest
      && plan.recipientFingerprint === authority.recipientFingerprint
      && plan.recipientDigest === authority.recipientDigest
      && JSON.stringify(plan.clusterIdentities) === JSON.stringify(authority.clusterIdentities),
    'signed action plan no longer matches current authority inputs');
  } else {
    invariant(parsed.applyToken === null, 'apply requires a previously signed read-only plan');
    plan = makePlan({ mode: parsed.mode, releaseSha: parsed.expectedSha,
      migrationManifestDigest: manifest.digest, targetDatabase: config.targetDatabase,
      inputDigest, ...authority, nonce: crypto.randomBytes(32).toString('hex') });
    try {
      writeExclusiveDurable(planFile, canonicalBytes(plan), { expectedUid: 0 });
      signFile(planFile, dependencies);
      verifySignedFile(planFile);
    } catch (error) {
      for (const file of [`${planFile}.sig`, planFile]) {
        if (fs.existsSync(file)) { readSecureFile(file, { expectedUid: 0, maxBytes: 128 * 1024 }); fs.unlinkSync(file); }
      }
      throw error;
    }
  }
  const token = approvalToken(plan);
  if (parsed.applyToken === null) {
    process.stdout.write(canonicalBytes({ schemaVersion: 1, kind: 'neryth-admin-control-plane-cutover-approval', plan, approvalToken: token }));
    return 0;
  }
  invariant(crypto.timingSafeEqual(Buffer.from(parsed.applyToken), Buffer.from(token)), 'approval token does not match the exact current plan');
  const journalPath = journalPathFor(parsed.mode, token);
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
  const mutatingJournal = { ...journal, phase: 'mutating' };
  replaceDurable(journalPath, canonicalBytes(mutatingJournal), { expectedUid: 0 });
  const finalJournal = markJournalVerified(mutatingJournal);
  const finalJournalBytes = canonicalBytes(finalJournal);
  const journalBinding = { path: journalPath, sha256: sha256(finalJournalBytes), bytes: finalJournalBytes.length };
  const receipt = await executeControlMode({ mode: parsed.mode, config, releaseSha: parsed.expectedSha,
    manifest, token, journalBinding, dependencies });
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
  const published = publishReceipt(parsed.mode, receipt, dependencies);
  const nextWorkflow = advanceWorkflow(workflow, parsed.mode, published.digest);
  if (fs.existsSync(workflowPath())) replaceDurable(workflowPath(), canonicalBytes(nextWorkflow), { expectedUid: 0 });
  else writeExclusiveDurable(workflowPath(), canonicalBytes(nextWorkflow), { expectedUid: 0 });
  process.stdout.write(`ADMIN_CONTROL_PLANE_CUTOVER mode=${parsed.mode} status=PASS sha=${parsed.expectedSha}\n`);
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

function parseCompletedAt(value, nowMs) {
  invariant(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value),
    'receipt completedAt must be whole-second UTC');
  const time = Date.parse(value);
  invariant(Number.isFinite(time), 'receipt completedAt is invalid');
  invariant(time <= nowMs + CLOCK_SKEW_MS, 'receipt is future-dated');
  invariant(nowMs - time <= MAX_AGE_MS, 'receipt is stale');
}

function validateRuntimeAcceptance(value, { releaseSha, targetDatabase, nowMs = Date.now(), envelope = false } = {}) {
  let runtime = value;
  if (envelope) {
    invariant(hasExactKeys(value, ['schemaVersion', 'kind', 'releaseSha', 'targetDatabase', 'completedAt', 'runtime'])
      && value.schemaVersion === 1 && value.kind === 'neryth-admin-control-plane-runtime-acceptance'
      && value.releaseSha === releaseSha && value.targetDatabase === targetDatabase,
    'runtime acceptance envelope is invalid');
    parseCompletedAt(value.completedAt, nowMs);
    runtime = value.runtime;
  }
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
        targetDatabase: receipt.target.databaseName, nowMs, envelope: true });
      invariant(JSON.stringify(runtime) === JSON.stringify(receipt.runtime),
        'runtime acceptance artifact does not match receipt evidence');
      runtimeArtifactMatched = true;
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
  invariant(journalArtifactMatched, 'verified journal artifact is missing');
  invariant(hasExactKeys(receipt.signing, SIGNING_KEYS)
    && receipt.signing.principal === SIGNING_PRINCIPAL
    && receipt.signing.namespace === SIGNING_NAMESPACE
    && path.isAbsolute(receipt.signing.signaturePath)
    && path.dirname(receipt.signing.signaturePath) === STATE_ROOT,
  'signing principal, namespace or signature path is invalid');
  return receipt;
}

function verifyDetachedSignature({ receiptPath, signaturePath, input, spawn = spawnSync }) {
  invariant(path.isAbsolute(receiptPath) && path.isAbsolute(signaturePath), 'signature inputs must use absolute paths');
  let trustBefore;
  let signatureBefore;
  if (spawn === spawnSync) {
    trustBefore = readSecureFile(TRUST_ROOT_PATH, { expectedUid: 0, maxBytes: 128 * 1024 });
    signatureBefore = readSecureFile(signaturePath, { expectedUid: 0, maxBytes: 128 * 1024 });
  }
  const result = spawn('/usr/bin/ssh-keygen', [
    '-Y', 'verify', '-f', TRUST_ROOT_PATH, '-I', SIGNING_PRINCIPAL,
    '-n', SIGNING_NAMESPACE, '-s', signaturePath,
  ], { input, encoding: 'utf8', env: minimalEnvironment(), shell: false, timeout: 10000,
    stdio: ['pipe', 'pipe', 'pipe'] });
  invariant(result.status === 0, 'receipt signature verification failed');
  if (spawn === spawnSync) {
    const trustAfter = readSecureFile(TRUST_ROOT_PATH, { expectedUid: 0, maxBytes: 128 * 1024 });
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
  advanceWorkflow, approvalToken, assertCleanRepositoryEvidence,
  assertSafeAmbientEnvironment, assertSourceReattestation, assertTargetDatabase,
  buildMigrationManifest, buildPreMutationRoleSafetySql, buildRoleEvidenceSql,
  canonicalBytes, initialWorkflowState, makePlan, minimalEnvironment, newJournal,
  markJournalRecovered, markJournalVerified, parseCanonicalJson, parseCli, parseRecipientFingerprint,
  readJournal, readSecureFile, removeExactOwnedFile, repositoryEvidence,
  provisionApplicationAcl, runControl, runImmutableMigration, sha256, validateReceipt, verifyDetachedSignature,
  validatePreMutationRoleSafety, validateRoleEvidence, verifyReceiptFiles,
  verifyRepositoryBinding, writeExclusiveDurable, replaceDurable,
};
