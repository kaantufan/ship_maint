#!/opt/neryth/bin/node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const HEX40 = /^[a-f0-9]{40}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const TARGET_DATABASE = /^neryth_(?:cutover|reverse)_(?:rehearsal|final)(?:_[a-f0-9]{16})?$/;
const MAX_AGE_MS = 2 * 60 * 1000;
const SSH_KEYGEN = '/usr/bin/ssh-keygen';
const INSTALLED_PRODUCER_PATH = '/opt/neryth/libexec/produce-owner-runtime-attestations.cjs';
const INSTALLED_ADMIN_SIGNER_PATH = '/opt/neryth/libexec/owner-mac-sign-admin-control-plane-request.cjs';
const OWNER_EVIDENCE_PATHS = Object.freeze({
  billingCapture: '/Users/kaantufan/.neryth/runtime-acceptance/openai-billing-capture.json',
  billingCredentialConfig: '/Users/kaantufan/.neryth/runtime-acceptance/openai-billing.curl-config',
  backupManifest: '/Users/kaantufan/.neryth/runtime-acceptance/backup-manifest.json',
  backupManifestSignature: '/Users/kaantufan/.neryth/runtime-acceptance/backup-manifest.json.sig',
  databaseCiphertext: '/Users/kaantufan/.neryth/runtime-acceptance/database.tar.zst.gpg',
  uploadsCiphertext: '/Users/kaantufan/.neryth/runtime-acceptance/uploads.tar.zst.gpg',
  disposableDatabaseIdentity: '/Users/kaantufan/.neryth/runtime-acceptance/disposable-database-identity.json',
  restoreLog: '/Users/kaantufan/.neryth/runtime-acceptance/restore-log.json',
  backupTrustRoot: '/Users/kaantufan/.neryth/runtime-acceptance/backup-manifest.allowed_signers',
  restoreAuthority: '/Users/kaantufan/.neryth/runtime-acceptance/restore-authority.json',
  pgpass: '/Users/kaantufan/.neryth/runtime-acceptance/restore.pgpass',
});
const BACKUP_MANIFEST_PRINCIPAL = 'neryth-owner-mac-backup-manifest-v1';
const BACKUP_MANIFEST_NAMESPACE = 'neryth-owner-mac-backup-manifest';
const FIXED_COMMANDS = Object.freeze({
  curl: '/usr/bin/curl',
  sshKeygen: SSH_KEYGEN,
  gpg: '/opt/neryth/bin/gpg',
  tar: '/usr/bin/tar',
  createdb: '/opt/neryth/bin/createdb',
  pgRestore: '/opt/neryth/bin/pg_restore',
  psql: '/opt/neryth/bin/psql',
  dropdb: '/opt/neryth/bin/dropdb',
});
const BILLING_ENDPOINT = 'https://platform.openai.com/api/billing/settings';
const ADMIN_CAPTURE_COLUMNS = Object.freeze({
  admin_users: ['id', 'email', 'passwordHash', 'name', 'role', 'isActive', 'lastLoginAt',
    'securityVersion', 'passwordChangedAt', 'totpSecret', 'totpEnabled', 'createdAt', 'updatedAt'],
  admin_webauthn_credentials: ['id', 'adminUserId', 'credentialId', 'publicKey', 'counter',
    'transports', 'deviceType', 'backedUp', 'name', 'lastUsedAt', 'createdAt', 'updatedAt'],
  admin_recovery_codes: ['id', 'adminUserId', 'codeHash', 'usedAt', 'createdAt'],
  admin_audit_logs: ['id', 'action', 'targetCompanyId', 'targetUserId', 'description', 'metadata',
    'requestId', 'sessionId', 'userAgent', 'authLevel', 'result', 'beforeAfter', 'ipAddress',
    'createdAt', 'adminUserId'],
  god_audit_logs: ['id', 'action', 'adminUserId', 'targetCompanyId', 'targetUserId', 'description',
    'metadata', 'ipAddress', 'userAgent', 'sessionId', 'createdAt'],
});
const quoteSqlIdentifier = (value) => `"${value.replace(/"/g, '""')}"`;
const ADMIN_AGGREGATE_SQL = `SELECT json_build_object(${Object.entries(ADMIN_CAPTURE_COLUMNS)
  .map(([table, columns]) => `'${table}',(SELECT json_build_object('count',count(*),'setDigest',encode(digest(COALESCE(string_agg(to_jsonb(r)::text,E'\\n' ORDER BY "id"),''),'sha256'),'hex')) FROM (SELECT ${columns.map(quoteSqlIdentifier).join(',')} FROM public.${quoteSqlIdentifier(table)}) r)`)
  .join(',')})::text;`;
// This owner-Mac signer must never execute the candidate runtime producer while private signing
// authority is present. Focused tests compare these data-only paths and schemas with the candidate.
const RUNTIME_CONTRACT = Object.freeze({
  BILLING_RECEIPT_PATH: '/var/lib/neryth/admin-control-plane-cutover/openai-billing-readback.json',
  BILLING_SIGNATURE_PATH: '/var/lib/neryth/admin-control-plane-cutover/openai-billing-readback.json.sig',
  BACKUP_RECEIPT_PATH: '/var/lib/neryth/admin-control-plane-cutover/owner-mac-backup-restore.json',
  BACKUP_SIGNATURE_PATH: '/var/lib/neryth/admin-control-plane-cutover/owner-mac-backup-restore.json.sig',
  COMMISSION_RECEIPT_PATH: '/var/lib/neryth/gate-install/runtime-authority-commission.json',
  COMMISSION_SIGNATURE_PATH: '/var/lib/neryth/gate-install/runtime-authority-commission.json.sig',
});

function canonicalBytes(value) {
  invariant(isPlainObject(value), 'canonical JSON root must be an object');
  return Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function adminFiveTableDigest(evidence) {
  const tables = Object.keys(ADMIN_CAPTURE_COLUMNS);
  invariant(exactKeys(evidence, tables), 'measured admin aggregate must contain the exact five tables');
  const records = tables.map((table) => {
    const value = evidence[table];
    invariant(exactKeys(value, ['count', 'setDigest']) && Number.isSafeInteger(value.count)
      && value.count >= 0 && HEX64.test(value.setDigest || ''),
    `measured admin aggregate is invalid: ${table}`);
    return { table, count: value.count, setDigest: value.setDigest };
  });
  return sha256(canonicalBytes({ schemaVersion: 1,
    kind: 'neryth-target-admin-five-table-aggregate', records }));
}

function rejectSensitive(value, location = '$') {
  const names = /(?:secret|password|token|credential|api.?key|private.?key|database.?url|smtp.?user|email|person|name|ipaddress)$/i;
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
const OUTPUTS = Object.freeze({
  commission: Object.freeze({
    receiptPath: runtime.COMMISSION_RECEIPT_PATH,
    signaturePath: runtime.COMMISSION_SIGNATURE_PATH,
    principal: 'neryth-runtime-authority-commission-v1',
    namespace: 'neryth-runtime-authority-commission',
  }),
  billing: Object.freeze({
    receiptPath: runtime.BILLING_RECEIPT_PATH,
    signaturePath: runtime.BILLING_SIGNATURE_PATH,
    principal: 'neryth-openai-billing-readback-v1',
    namespace: 'neryth-openai-billing-readback',
  }),
  recovery: Object.freeze({
    receiptPath: runtime.BACKUP_RECEIPT_PATH,
    signaturePath: runtime.BACKUP_SIGNATURE_PATH,
    principal: 'neryth-owner-mac-recovery-v1',
    namespace: 'neryth-owner-mac-recovery',
  }),
});

function derivedEvidencePaths(expectedSha, requestNonce, basePaths = OWNER_EVIDENCE_PATHS) {
  invariant(HEX40.test(expectedSha || '') && HEX64.test(requestNonce || ''),
    'derived evidence release or request nonce is invalid');
  const root = path.dirname(basePaths.billingCapture);
  const derivedRoot = path.join(root, `derived-${expectedSha}-${requestNonce}`);
  return Object.freeze({ ...basePaths, derivedRoot, requestNonce,
    billingCapture: path.join(derivedRoot, 'openai-billing-capture.json'),
    disposableDatabaseIdentity: path.join(derivedRoot, 'disposable-database-identity.json'),
    restoreLog: path.join(derivedRoot, 'restore-log.json'),
    restoreDatabaseJournal: path.join(derivedRoot, 'restore-database-lifecycle.journal.json'),
    journal: path.join(derivedRoot, 'derived-evidence.journal.json') });
}

function attestationPublicationPaths(outputRoot, kind, requestNonce) {
  invariant(path.isAbsolute(outputRoot || '') && path.normalize(outputRoot) === outputRoot
    && ['billing', 'recovery'].includes(kind) && HEX64.test(requestNonce || ''),
  'nonce-scoped attestation publication request is invalid');
  const publicationRoot = path.join(outputRoot, `${kind}-${requestNonce}`);
  const outputName = kind === 'billing' ? 'openai-billing-readback.json'
    : 'owner-mac-backup-restore.json';
  const receiptPath = path.join(publicationRoot, outputName);
  return Object.freeze({ publicationRoot, receiptPath, signaturePath: `${receiptPath}.sig`,
    journalPath: `${receiptPath}.publication-journal.json` });
}

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function exactKeys(value, keys) {
  return isPlainObject(value) && Object.keys(value).join('\0') === keys.join('\0');
}

function assertFresh(value, nowMs) {
  invariant(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value),
    'observation timestamp is invalid');
  const observedMs = Date.parse(value);
  invariant(Number.isFinite(observedMs) && observedMs <= nowMs + 5000 && nowMs - observedMs <= MAX_AGE_MS,
    'observation is stale or future-dated');
}

function parseCanonicalEvidence(bytes, label) {
  let value;
  try { value = JSON.parse(bytes); } catch { throw new Error(`${label} is not JSON`); }
  invariant(canonicalBytes(value).equals(bytes), `${label} is not canonical JSON`);
  return value;
}

function readStableEvidence(file, expectedUid, maxBytes = 512 * 1024 * 1024,
  { afterOpen = () => {} } = {}) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file,
    'owner evidence path is not fixed and canonical');
  const before = fs.lstatSync(file);
  invariant(before.isFile() && !before.isSymbolicLink() && fs.realpathSync(file) === file
    && before.uid === expectedUid && before.nlink === 1 && (before.mode & 0o777) === 0o600
    && before.size > 0 && before.size <= maxBytes,
  'owner evidence file is missing, unsafe, or unbounded');
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(descriptor);
    invariant(opened.dev === before.dev && opened.ino === before.ino && opened.size === before.size
      && opened.uid === expectedUid && opened.nlink === 1 && (opened.mode & 0o777) === 0o600,
    'owner evidence inode changed while opening');
    afterOpen({ file, descriptor, stat: opened });
    const bytes = fs.readFileSync(descriptor);
    const after = fs.lstatSync(file);
    invariant(after.dev === opened.dev && after.ino === opened.ino && after.size === opened.size
      && after.nlink === 1 && (after.mode & 0o777) === 0o600,
    'owner evidence path changed to a foreign replacement while reading');
    invariant(bytes.length === opened.size, 'owner evidence bytes changed while reading');
    return { bytes, binding: { path: file, sha256: sha256(bytes), bytes: bytes.length,
      mode: opened.mode & 0o777, dev: opened.dev, ino: opened.ino, nlink: opened.nlink } };
  } finally { fs.closeSync(descriptor); }
}

function fixedCommandResult(run, command, argv, options, label) {
  const invocation = { encoding: null, shell: false, timeout: 10 * 60 * 1000,
    maxBuffer: 512 * 1024 * 1024,
    env: { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' },
    ...options };
  const evidence = invocation.stdioEvidence;
  delete invocation.stdioEvidence;
  const descriptors = [];
  let anonymousRoot;
  if (evidence) {
    anonymousRoot = fs.mkdtempSync('/tmp/neryth-owner-evidence-fd-');
    fs.chmodSync(anonymousRoot, 0o700);
    invocation.stdio = ['pipe', 'pipe', 'pipe'];
    for (const number of Object.keys(evidence).map(Number).sort((left, right) => left - right)) {
      invariant(Number.isSafeInteger(number) && number >= 3 && number <= 9,
        `${label} descriptor number is invalid`);
      const file = path.join(anonymousRoot, String(number));
      const bytes = evidence[number];
      invariant(Buffer.isBuffer(bytes) && bytes.length > 0, `${label} descriptor evidence is invalid`);
      const writeDescriptor = fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_EXCL
        | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW, 0o600);
      fs.writeFileSync(writeDescriptor, bytes); fs.fsyncSync(writeDescriptor); fs.closeSync(writeDescriptor);
      const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      descriptors.push(descriptor); invocation.stdio[number] = descriptor;
      fs.unlinkSync(file);
    }
    fs.rmdirSync(anonymousRoot); anonymousRoot = undefined;
  }
  let result;
  try { result = run(command, argv, invocation); }
  finally {
    for (const descriptor of descriptors) fs.closeSync(descriptor);
    if (anonymousRoot && fs.existsSync(anonymousRoot)) fs.rmdirSync(anonymousRoot);
  }
  invariant(result && result.status === 0 && Buffer.isBuffer(result.stdout || Buffer.alloc(0)),
    `${label} fixed command failed`);
  return { command, argv, status: result.status, stdout: result.stdout || Buffer.alloc(0),
    stderrSha256: sha256(result.stderr || Buffer.alloc(0)) };
}

function validateRestoreAuthority(expectedSha, { paths = OWNER_EVIDENCE_PATHS,
  expectedUid = process.getuid(), readEvidence = readStableEvidence,
  launchAuthority = null } = {}) {
  const measured = readEvidence(paths.restoreAuthority, expectedUid, 128 * 1024);
  const authority = parseCanonicalEvidence(measured.bytes, 'fixed restore authority');
  invariant(exactKeys(authority, ['schemaVersion', 'kind', 'releaseSha', 'gpgHome',
    'gpgFingerprint', 'databaseHost', 'databasePort', 'databaseUser', 'maintenanceDatabase',
    'clusterSystemIdentifier', 'pgpassPath'])
    && authority.schemaVersion === 1 && authority.kind === 'neryth-owner-mac-restore-authority'
    && authority.releaseSha === expectedSha && path.isAbsolute(authority.gpgHome || '')
    && path.normalize(authority.gpgHome) === authority.gpgHome
    && /^[A-F0-9]{40}$/.test(authority.gpgFingerprint || '')
    && ['127.0.0.1', '::1'].includes(authority.databaseHost)
    && Number.isSafeInteger(authority.databasePort) && authority.databasePort >= 1024
    && authority.databasePort <= 65535 && /^[a-z_][a-z0-9_]{0,62}$/.test(authority.databaseUser || '')
    && authority.maintenanceDatabase === 'postgres'
    && /^[0-9]+$/.test(authority.clusterSystemIdentifier || '')
    && authority.pgpassPath === paths.pgpass,
  'fixed restore authority identity is invalid');
  const gpgHome = fs.lstatSync(authority.gpgHome);
  invariant(gpgHome.isDirectory() && !gpgHome.isSymbolicLink()
    && fs.realpathSync(authority.gpgHome) === authority.gpgHome && gpgHome.uid === expectedUid
    && (gpgHome.mode & 0o777) === 0o700,
  'fixed GNUPGHOME authority is unsafe');
  const pgpass = readEvidence(paths.pgpass, expectedUid, 128 * 1024);
  const pgpassText = pgpass.bytes.toString('utf8');
  invariant(!pgpassText.includes('\r') && pgpassText.endsWith('\n'),
    'fixed PGPASSFILE must contain exactly one non-comment PGPASSFILE record');
  const pgpassLines = pgpassText.slice(0, -1).split('\n');
  invariant(pgpassLines.length === 1 && pgpassLines[0].length > 0
    && !pgpassLines[0].startsWith('#'),
  'fixed PGPASSFILE must contain exactly one non-comment PGPASSFILE record');
  const pgpassFields = pgpassLines[0].split(':');
  invariant(pgpassFields.length === 5 && pgpassFields[0] === authority.databaseHost
    && pgpassFields[1] === String(authority.databasePort)
    && pgpassFields[2] === authority.maintenanceDatabase
    && pgpassFields[3] === authority.databaseUser && pgpassFields[4].length > 0
    && !pgpassFields.slice(0, 4).includes('*'),
  'fixed PGPASSFILE does not bind the exact restore endpoint, database, and user');
  if (launchAuthority !== null) {
    invariant(exactKeys(launchAuthority.toolSha256, ['gpg', 'createdb', 'pgRestore', 'psql', 'dropdb']),
      'installed restore tool receipt binding is absent');
    for (const [kind, command] of Object.entries({ gpg: FIXED_COMMANDS.gpg,
      createdb: FIXED_COMMANDS.createdb, pgRestore: FIXED_COMMANDS.pgRestore,
      psql: FIXED_COMMANDS.psql, dropdb: FIXED_COMMANDS.dropdb })) {
      const before = fs.lstatSync(command);
      invariant(before.isFile() && !before.isSymbolicLink() && fs.realpathSync(command) === command
        && before.uid === 0 && before.nlink === 1 && (before.mode & 0o777) === 0o555,
      `installed restore tool authority is unsafe: ${kind}`);
      const descriptor = fs.openSync(command, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const opened = fs.fstatSync(descriptor);
        const bytes = fs.readFileSync(descriptor);
        const after = fs.lstatSync(command);
        invariant(opened.dev === before.dev && opened.ino === before.ino
          && after.dev === opened.dev && after.ino === opened.ino && opened.nlink === 1
          && after.nlink === 1 && bytes.length === opened.size
          && sha256(bytes) === launchAuthority.toolSha256[kind],
        `installed restore tool changed after receipt verification: ${kind}`);
      } finally { fs.closeSync(descriptor); }
    }
  }
  return { authority, authorityBinding: measured.binding, pgpass,
    pgpassPassword: pgpassFields[4] };
}

function executeAuthenticatedBillingReadback(expectedSha, { run = spawnSync, nowMs = Date.now(),
  paths = OWNER_EVIDENCE_PATHS, expectedUid = process.getuid(),
  requestNonce, checkpoint = () => {}, publishCapture = null,
  readEvidence = readStableEvidence } = {}) {
  invariant(HEX40.test(expectedSha || '') && HEX64.test(requestNonce || ''),
    'expected SHA or billing request nonce is invalid');
  const credentialConfig = readEvidence(paths.billingCredentialConfig, expectedUid, 128 * 1024);
  invariant(/^(?:header = "(?:Authorization: Bearer|Cookie:) [^"\r\n]+"\n)+$/.test(
    credentialConfig.bytes.toString('utf8')),
  'authenticated billing credential config has non-header curl authority');
  const argv = ['--disable', '--config', '/dev/fd/3', '--fail-with-body', '--silent', '--show-error',
    '--proto', '=https', '--tlsv1.2', '--request', 'GET', BILLING_ENDPOINT];
  const observed = fixedCommandResult(run, FIXED_COMMANDS.curl, argv,
    { stdioEvidence: { 3: credentialConfig.bytes } },
    'authenticated provider billing observer');
  const provider = parseCanonicalEvidence(observed.stdout, 'authenticated provider billing response');
  invariant(exactKeys(provider, ['object', 'authenticated', 'organizationId', 'requestId',
    'autoRechargeEnabled']) && provider.object === 'organization.billing.settings'
    && provider.authenticated === true && typeof provider.organizationId === 'string'
    && provider.organizationId.length >= 8 && typeof provider.requestId === 'string'
    && provider.requestId.length >= 8 && provider.autoRechargeEnabled === false,
  'authenticated provider billing response is invalid or auto-recharge is enabled');
  const observedAt = new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const value = { schemaVersion: 1, kind: 'neryth-authenticated-openai-billing-capture',
    releaseSha: expectedSha, observedAt, provider: 'openai',
    accountScope: 'authenticated-owner-account', sessionState: 'authenticated',
    settingsSurface: 'billing-overview', autoRechargeState: 'disabled' };
  const captureBytes = canonicalBytes(value);
  if (publishCapture) publishCapture(captureBytes);
  else if (paths.journal) publishDerivedEvidence({ expectedSha, requestNonce, mode: 'billing',
    paths, expectedUid, kind: 'billingCapture', bytes: captureBytes, checkpoint });
  else writeExclusiveDurable(paths.billingCapture, captureBytes, expectedUid);
  const capture = readEvidence(paths.billingCapture, expectedUid, 1024 * 1024);
  invariant(capture.bytes.equals(captureBytes), 'measured billing capture publication drifted');
  return { value, capture, providerTranscript: {
    schemaVersion: 1, kind: 'neryth-openai-provider-command-transcript',
    command: FIXED_COMMANDS.curl, argvSha256: sha256(canonicalBytes({ argv })),
    responseSha256: sha256(observed.stdout), responseBytes: observed.stdout.length,
    credentialConfigSha256: credentialConfig.binding.sha256,
    organizationIdSha256: sha256(Buffer.from(provider.organizationId)),
    requestIdSha256: sha256(Buffer.from(provider.requestId)), status: observed.status,
  } };
}

function deriveBillingAttestation(expectedSha, { paths = OWNER_EVIDENCE_PATHS,
  requestNonce, expectedUid = process.getuid(), nowMs = Date.now(), readEvidence = readStableEvidence,
  executeBilling = executeAuthenticatedBillingReadback, ...executeOptions } = {}) {
  invariant(HEX40.test(expectedSha || ''), 'expected SHA is invalid');
  invariant(HEX64.test(requestNonce || ''), 'billing request nonce is invalid');
  const measured = executeBilling(expectedSha, { paths, requestNonce, expectedUid, nowMs, readEvidence,
    ...executeOptions });
  const { value, capture, providerTranscript } = measured;
  assertFresh(value.observedAt, nowMs);
  runtime.rejectSensitive(value);
  const bundle = { schemaVersion: 1, kind: 'neryth-openai-billing-evidence-bundle',
    releaseSha: expectedSha, requestNonce, observedAt: value.observedAt, capture: capture.binding,
    captureValue: value, providerTranscript };
  const receipt = { schemaVersion: 1, kind: 'neryth-openai-billing-readback', releaseSha: expectedSha,
    requestNonce, observedAt: value.observedAt, provider: 'openai', accountScope: 'authenticated-owner-account',
    authenticated: true, settingsSurface: 'billing-overview', autoRechargeEnabled: false,
    captureSha256: capture.binding.sha256, evidenceBundleSha256: sha256(canonicalBytes(bundle)),
    evidenceBundle: bundle };
  return { value: receipt, bundle };
}

function executeDisposableRestoreDrill(expectedSha, { paths = OWNER_EVIDENCE_PATHS,
  requestNonce, expectedUid = process.getuid(), nowMs = Date.now(), readEvidence = readStableEvidence,
  run = spawnSync, launchAuthority = null,
  checkpoint = () => {}, publishMeasured = null } = {}) {
  invariant(HEX40.test(expectedSha || '') && HEX64.test(requestNonce || ''),
    'expected SHA or recovery request nonce is invalid');
  const restoreAuthority = validateRestoreAuthority(expectedSha,
    { paths, expectedUid, readEvidence, launchAuthority });
  const manifestFile = readEvidence(paths.backupManifest, expectedUid, 8 * 1024 * 1024);
  const manifestSignature = readEvidence(paths.backupManifestSignature, expectedUid, 128 * 1024);
  const backupTrustRoot = readEvidence(paths.backupTrustRoot, expectedUid, 128 * 1024);
  const databaseCiphertext = readEvidence(paths.databaseCiphertext, expectedUid);
  const uploadsCiphertext = readEvidence(paths.uploadsCiphertext, expectedUid);
  const manifest = parseCanonicalEvidence(manifestFile.bytes, 'backup manifest');
  invariant(exactKeys(manifest, ['schemaVersion', 'kind', 'releaseSha', 'observedAt',
    'targetDatabase', 'backupKind', 'databaseCiphertext', 'uploadsCiphertext', 'sourceAdminDigest'])
    && manifest.schemaVersion === 1 && manifest.kind === 'neryth-owner-mac-backup-manifest'
    && manifest.releaseSha === expectedSha && TARGET_DATABASE.test(manifest.targetDatabase || '')
    && manifest.backupKind === 'runtime-acceptance' && HEX64.test(manifest.sourceAdminDigest || ''),
  'fixed backup manifest identity is invalid');
  for (const [name, observed, fixedPath] of [['databaseCiphertext', databaseCiphertext, paths.databaseCiphertext],
    ['uploadsCiphertext', uploadsCiphertext, paths.uploadsCiphertext]]) {
    const claimed = manifest[name];
    invariant(exactKeys(claimed, ['path', 'sha256', 'bytes']) && claimed.path === fixedPath
      && claimed.sha256 === observed.binding.sha256 && claimed.bytes === observed.binding.bytes,
    `fixed ${name} bytes contradict the signed manifest`);
  }
  const steps = [];
  const step = (kind, command, argv, options = {}) => {
    const result = fixedCommandResult(run, command, argv, options, kind);
    steps.push({ kind, command, argvSha256: sha256(canonicalBytes({ argv })), status: result.status,
      stdinSha256: sha256(options.input || Buffer.alloc(0)), stdoutSha256: sha256(result.stdout),
      stdoutBytes: result.stdout.length, stderrSha256: result.stderrSha256 });
    return result.stdout;
  };
  const scrubbedBaseEnv = { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C',
    LC_ALL: 'C', TZ: 'UTC' };
  const gpgEnv = { ...scrubbedBaseEnv, GNUPGHOME: restoreAuthority.authority.gpgHome };
  const database = `${manifest.targetDatabase}_${requestNonce.slice(0, 16)}`;
  invariant(TARGET_DATABASE.test(database), 'nonce-scoped disposable database name is invalid');
  const ownershipMarker = `neryth-owner-restore:${expectedSha}:${requestNonce}`;
  const pgAuthority = restorePgAuthority(restoreAuthority, database);
  const pgEnv = pgAuthority.env;
  const pgEvidence = pgAuthority.evidence;
  const pgEndpoint = pgAuthority.endpoint;
  // The verifier consumes the already-opened signature and trust bytes through inherited FDs;
  // no pathname is reopened by ssh-keygen after the secure read above.
  step('manifest-signature-verified', FIXED_COMMANDS.sshKeygen,
    ['-Y', 'verify', '-f', '/dev/fd/4', '-I', BACKUP_MANIFEST_PRINCIPAL,
      '-n', BACKUP_MANIFEST_NAMESPACE, '-s', '/dev/fd/3'],
    { input: manifestFile.bytes, stdioEvidence: {
      3: manifestSignature.bytes, 4: backupTrustRoot.bytes } });
  const secretKeyListing = step('gpg-secret-key-receipt-measured', FIXED_COMMANDS.gpg,
    ['--homedir', restoreAuthority.authority.gpgHome, '--batch', '--with-colons',
      '--fingerprint', '--list-secret-keys', restoreAuthority.authority.gpgFingerprint], { env: gpgEnv });
  invariant(secretKeyListing.toString('utf8').split('\n').some((line) =>
    line.startsWith('fpr:') && line.split(':')[9] === restoreAuthority.authority.gpgFingerprint),
  'fixed GNUPGHOME does not contain the receipt-bound decryption fingerprint');
  const databaseArchive = step('database-ciphertext-decrypted', FIXED_COMMANDS.gpg,
    ['--homedir', restoreAuthority.authority.gpgHome, '--batch', '--yes',
      '--try-secret-key', restoreAuthority.authority.gpgFingerprint,
      '--decrypt', '--output', '-', '/dev/stdin'],
    { input: databaseCiphertext.bytes, env: gpgEnv });
  step('database-archive-verified', FIXED_COMMANDS.pgRestore, ['--list', '-'],
    { input: databaseArchive });
  const uploadsArchive = step('uploads-ciphertext-decrypted', FIXED_COMMANDS.gpg,
    ['--homedir', restoreAuthority.authority.gpgHome, '--batch', '--yes',
      '--try-secret-key', restoreAuthority.authority.gpgFingerprint,
      '--decrypt', '--output', '-', '/dev/stdin'],
    { input: uploadsCiphertext.bytes, env: gpgEnv });
  step('uploads-archive-verified', FIXED_COMMANDS.tar, ['-tf', '-'], { input: uploadsArchive });
  const clusterBeforeCreate = step('before-database-create', FIXED_COMMANDS.psql,
    [...pgEndpoint, '--no-psqlrc', '--tuples-only', '--no-align',
      '--dbname', restoreAuthority.authority.maintenanceDatabase,
      '--command', 'SELECT system_identifier::text FROM pg_control_system();'],
    { env: pgEnv, stdioEvidence: pgEvidence }).toString('utf8').trim();
  invariant(clusterBeforeCreate === restoreAuthority.authority.clusterSystemIdentifier,
    'PostgreSQL cluster identity changed before disposable database creation');
  const absentBeforeCreate = fixedCommandResult(run, FIXED_COMMANDS.psql,
    [...pgEndpoint, '--no-psqlrc', '--tuples-only', '--no-align',
      '--dbname', restoreAuthority.authority.maintenanceDatabase, '--command',
      `SELECT COALESCE((SELECT oid::text FROM pg_database WHERE datname='${database}'),'ABSENT');`],
    { env: pgEnv, stdioEvidence: pgEvidence }, 'disposable database pre-absence').stdout
    .toString('utf8').trim();
  invariant(absentBeforeCreate === 'ABSENT', 'nonce-scoped disposable database already exists');
  const durableLifecycle = Boolean(paths.journal && paths.restoreDatabaseJournal);
  if (durableLifecycle) {
    beginDerivedEvidence(expectedSha, requestNonce, 'recovery', paths, expectedUid);
    beginRestoreDatabaseLifecycle(expectedSha, requestNonce, { paths, expectedUid,
      clusterSystemIdentifier: clusterBeforeCreate, databaseName: database,
      databaseOwner: restoreAuthority.authority.databaseUser, ownershipMarker });
  }
  checkpoint('after-restore-database-intent');
  step('database-created', FIXED_COMMANDS.createdb,
    [...pgEndpoint, '--maintenance-db', restoreAuthority.authority.maintenanceDatabase, '--', database],
    { env: pgEnv, stdioEvidence: pgEvidence });
  checkpoint('after-restore-database-create-command');
  step('database-ownership-marker-written', FIXED_COMMANDS.psql,
    [...pgEndpoint, '--no-psqlrc', '--tuples-only', '--no-align',
      '--dbname', restoreAuthority.authority.maintenanceDatabase, '--command',
      `COMMENT ON DATABASE ${database} IS '${ownershipMarker}';`],
    { env: pgEnv, stdioEvidence: pgEvidence });
  checkpoint('after-restore-database-marker');
  const createdIdentityRaw = step('database-created-identity-measured', FIXED_COMMANDS.psql,
    [...pgEndpoint, '--no-psqlrc', '--tuples-only', '--no-align',
      '--dbname', restoreAuthority.authority.maintenanceDatabase, '--command',
      `SELECT COALESCE((SELECT json_build_object('oid',oid::int,'owner',pg_get_userbyid(datdba),'marker',COALESCE(shobj_description(oid,'pg_database'),''))::text FROM pg_database WHERE datname='${database}'),'ABSENT');`],
    { env: pgEnv, stdioEvidence: pgEvidence }).toString('utf8').trim();
  let createdIdentity;
  try { createdIdentity = JSON.parse(createdIdentityRaw); } catch {
    throw new Error('created disposable database ownership identity is absent');
  }
  invariant(exactKeys(createdIdentity, ['oid', 'owner', 'marker'])
    && Number.isSafeInteger(createdIdentity.oid) && createdIdentity.oid > 0
    && createdIdentity.owner === restoreAuthority.authority.databaseUser
    && createdIdentity.marker === ownershipMarker,
  'created disposable database ownership identity is foreign');
  if (durableLifecycle) recordRestoreDatabaseCreated(expectedSha, requestNonce,
    createdIdentity.oid, { paths, expectedUid,
      databaseOwner: restoreAuthority.authority.databaseUser, ownershipMarker });
  checkpoint('after-restore-database-created');
  let identityRaw;
  let aggregateRaw;
  try {
    step('database-restored', FIXED_COMMANDS.pgRestore,
      [...pgEndpoint, '--exit-on-error', '--no-owner', '--no-privileges', '--dbname', database, '-'],
      { input: databaseArchive, env: pgEnv, stdioEvidence: pgEvidence });
    identityRaw = step('database-identity-measured', FIXED_COMMANDS.psql,
      [...pgEndpoint, '--no-psqlrc', '--tuples-only', '--no-align', '--dbname', database,
        '--command', "SELECT json_build_object('database',current_database(),'oid',(SELECT oid FROM pg_database WHERE datname=current_database()),'systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()))::text;"],
      { env: pgEnv, stdioEvidence: pgEvidence });
    aggregateRaw = step('admin-five-table-aggregate-measured', FIXED_COMMANDS.psql,
      [...pgEndpoint, '--no-psqlrc', '--tuples-only', '--no-align', '--dbname', database,
        '--command', ADMIN_AGGREGATE_SQL], { env: pgEnv, stdioEvidence: pgEvidence });
  } finally {
    let dropIdentity = { schemaVersion: 1, kind: 'neryth-owner-restore-database-lifecycle',
      releaseSha: expectedSha, requestNonce, clusterSystemIdentifier: clusterBeforeCreate,
      databaseName: database, databaseOwner: restoreAuthority.authority.databaseUser,
      ownershipMarker, preexisting: 'absent', databaseOid: createdIdentity.oid,
      state: 'drop-intended' };
    if (durableLifecycle) {
      const lifecycle = readRestoreDatabaseLifecycle(paths, expectedSha, requestNonce, expectedUid);
      if (lifecycle.state === 'created') recordRestoreDatabaseDropIntent(expectedSha,
        requestNonce, { paths, expectedUid });
      dropIdentity = readRestoreDatabaseLifecycle(paths, expectedSha, requestNonce, expectedUid);
    }
    dropExactRestoreDatabase(dropIdentity, {
      execute: (name, command, argv, options) => step(name, command, argv, options),
      pgEndpoint, pgEnv, pgEvidence,
      maintenanceDatabase: restoreAuthority.authority.maintenanceDatabase,
      authorizeDrop: () => durableLifecycle
        ? recordRestoreDatabaseDropAuthorized(expectedSha, requestNonce, { paths, expectedUid })
        : { ...dropIdentity, state: 'drop-authorized' },
    });
    if (durableLifecycle) recordRestoreDatabaseDropped(expectedSha, requestNonce, { paths, expectedUid });
    checkpoint('after-restore-database-dropped');
  }
  const databaseIdentity = parseCanonicalEvidence(identityRaw, 'measured disposable database identity');
  invariant(exactKeys(databaseIdentity, ['database', 'oid', 'systemIdentifier'])
    && databaseIdentity.database === database && Number.isSafeInteger(databaseIdentity.oid)
    && databaseIdentity.oid > 0 && typeof databaseIdentity.systemIdentifier === 'string'
    && /^[0-9]+$/.test(databaseIdentity.systemIdentifier),
  'measured disposable database identity is invalid');
  const aggregate = parseCanonicalEvidence(aggregateRaw, 'measured five-table admin aggregate');
  const restoredAdminDigest = adminFiveTableDigest(aggregate);
  invariant(restoredAdminDigest === manifest.sourceAdminDigest,
    'measured restored admin aggregate contradicts the signed manifest');
  const completedAt = new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const identityDigest = sha256(canonicalBytes(databaseIdentity));
  const identity = { schemaVersion: 1, kind: 'neryth-disposable-restore-database-identity',
    releaseSha: expectedSha, targetDatabase: database, createdAt: completedAt, droppedAt: completedAt,
    sourceAdminDigest: manifest.sourceAdminDigest, restoredAdminDigest, identityDigest };
  const expectedEvents = ['database-created', 'manifest-signature-verified',
    'database-ciphertext-verified', 'uploads-ciphertext-verified', 'admin-digest-verified', 'database-dropped'];
  const restoreLog = { schemaVersion: 1, kind: 'neryth-owner-mac-restore-log',
    releaseSha: expectedSha, targetDatabase: database, completedAt, events: expectedEvents };
  const publish = (kind, bytes) => {
    if (publishMeasured) return publishMeasured(paths[kind], bytes);
    if (paths.journal) return publishDerivedEvidence({ expectedSha, requestNonce, mode: 'recovery',
      paths, expectedUid, kind, bytes, checkpoint });
    return writeExclusiveDurable(paths[kind], bytes, expectedUid);
  };
  publish('disposableDatabaseIdentity', canonicalBytes(identity));
  publish('restoreLog', canonicalBytes(restoreLog));
  const identityFile = readEvidence(paths.disposableDatabaseIdentity, expectedUid, 1024 * 1024);
  const restoreLogFile = readEvidence(paths.restoreLog, expectedUid, 1024 * 1024);
  const restoreDatabaseJournalFile = durableLifecycle
    ? readEvidence(paths.restoreDatabaseJournal, expectedUid, 1024 * 1024) : null;
  const restoreDatabaseLifecycle = restoreDatabaseJournalFile
    ? parseCanonicalEvidence(restoreDatabaseJournalFile.bytes, 'restore database lifecycle journal') : null;
  invariant(identityFile.bytes.equals(canonicalBytes(identity))
    && restoreLogFile.bytes.equals(canonicalBytes(restoreLog))
    && (!restoreDatabaseLifecycle || restoreDatabaseLifecycle.state === 'dropped'
      && restoreDatabaseLifecycle.databaseOid === databaseIdentity.oid
      && restoreDatabaseLifecycle.databaseOwner === restoreAuthority.authority.databaseUser
      && restoreDatabaseLifecycle.ownershipMarker === ownershipMarker),
  'measured restore evidence publication drifted');
  assertFresh(manifest.observedAt, nowMs);
  runtime.rejectSensitive(manifest); runtime.rejectSensitive(identity); runtime.rejectSensitive(restoreLog);
  return { manifestFile, manifestSignature, backupTrustRoot, databaseCiphertext,
    uploadsCiphertext, identityFile, restoreLogFile, restoreDatabaseJournalFile,
    restoreDatabaseLifecycle,
    manifest, identity, restoreLog,
    restoreAuthority,
    execution: { schemaVersion: 1, kind: 'neryth-owner-mac-fixed-restore-transcript',
      databaseIdentitySha256: identityDigest, adminAggregateSha256: restoredAdminDigest,
      restoreAuthoritySha256: restoreAuthority.authorityBinding.sha256,
      pgpassSha256: restoreAuthority.pgpass.binding.sha256,
      trustRootSha256: backupTrustRoot.binding.sha256,
      manifestSignatureSha256: manifestSignature.binding.sha256, databaseDropped: true, steps } };
}

function deriveRecoveryAttestation(expectedSha, { paths = OWNER_EVIDENCE_PATHS,
  requestNonce, expectedUid = process.getuid(), nowMs = Date.now(), readEvidence = readStableEvidence,
  executeRestore = executeDisposableRestoreDrill, ...executeOptions } = {}) {
  invariant(HEX40.test(expectedSha || ''), 'expected SHA is invalid');
  invariant(HEX64.test(requestNonce || ''), 'recovery request nonce is invalid');
  const measured = executeRestore(expectedSha, { paths, requestNonce, expectedUid, nowMs, readEvidence,
    ...executeOptions });
  const { manifestFile, manifestSignature, backupTrustRoot, databaseCiphertext,
    uploadsCiphertext, identityFile, restoreLogFile, manifest, identity, restoreLog,
    restoreDatabaseJournalFile, restoreDatabaseLifecycle, restoreAuthority, execution } = measured;
  const bundle = { schemaVersion: 1, kind: 'neryth-owner-mac-backup-evidence-bundle',
    releaseSha: expectedSha, requestNonce, observedAt: manifest.observedAt,
    targetDatabase: manifest.targetDatabase,
    files: { manifest: manifestFile.binding, manifestSignature: manifestSignature.binding,
      backupTrustRoot: backupTrustRoot.binding,
      restoreAuthority: restoreAuthority.authorityBinding, pgpass: restoreAuthority.pgpass.binding,
      databaseCiphertext: databaseCiphertext.binding, uploadsCiphertext: uploadsCiphertext.binding,
      disposableDatabaseIdentity: identityFile.binding, restoreLog: restoreLogFile.binding,
      ...(restoreDatabaseJournalFile ? { restoreDatabaseJournal: restoreDatabaseJournalFile.binding } : {}) },
    manifest, disposableDatabaseIdentity: identity, restoreLog,
    restoreDatabaseLifecycle, execution };
  const receipt = { schemaVersion: 1, kind: 'neryth-owner-mac-backup-restore', releaseSha: expectedSha,
    requestNonce, observedAt: manifest.observedAt, targetDatabase: manifest.targetDatabase,
    backupKind: 'runtime-acceptance',
    backupManifestSha256: manifestFile.binding.sha256, manifestSignatureVerified: true,
    databaseCiphertextSha256: databaseCiphertext.binding.sha256, databaseCiphertextVerified: true,
    uploadsCiphertextSha256: uploadsCiphertext.binding.sha256, uploadsCiphertextVerified: true,
    disposableDatabaseCreated: true, disposableDatabaseIdentitySha256: identityFile.binding.sha256,
    sourceAdminDigest: manifest.sourceAdminDigest, restoredAdminDigest: identity.restoredAdminDigest,
    disposableDatabaseDropped: true, restoreLogSha256: restoreLogFile.binding.sha256,
    evidenceBundleSha256: sha256(canonicalBytes(bundle)), evidenceBundle: bundle };
  return { value: receipt, bundle };
}

function buildCommissionAttestation(value, expectedSha, nowMs = Date.now()) {
  invariant(HEX40.test(expectedSha || ''), 'expected SHA is invalid');
  invariant(exactKeys(value, ['schemaVersion', 'kind', 'releaseSha', 'sourceTree',
    'installReceiptSha256', 'commissionId', 'installedAt', 'moveAuthority', 'artifacts'])
    && value.schemaVersion === 1 && value.kind === 'neryth-runtime-authority-commission'
    && value.releaseSha === expectedSha && HEX40.test(value.sourceTree || '')
    && HEX64.test(value.installReceiptSha256 || '') && HEX64.test(value.commissionId || '')
    && Array.isArray(value.artifacts) && value.artifacts.length === 32,
  'runtime authority commission receipt identity is invalid');
  invariant(exactKeys(value.moveAuthority, ['platform', 'path', 'realPath', 'sha256', 'bytes',
    'mode', 'uid', 'gid', 'dev', 'ino', 'nlink', 'noReplaceMechanism', 'noReplaceProbe'])
    && value.moveAuthority.platform === 'linux' && value.moveAuthority.path === '/usr/bin/mv'
    && value.moveAuthority.realPath === '/usr/bin/mv' && HEX64.test(value.moveAuthority.sha256 || '')
    && Number.isSafeInteger(value.moveAuthority.bytes) && value.moveAuthority.bytes > 0
    && value.moveAuthority.uid === 0 && Number.isSafeInteger(value.moveAuthority.gid)
    && /^\d+$/.test(value.moveAuthority.dev || '') && /^\d+$/.test(value.moveAuthority.ino || '')
    && value.moveAuthority.nlink === 1
    && value.moveAuthority.noReplaceMechanism === 'gnu-mv-n-renameat2-noreplace'
    && value.moveAuthority.noReplaceProbe === 'PASS_DESTINATION_INSERTION_RACE',
  'runtime authority commission atomic move binding is invalid');
  const installedMs = Date.parse(value.installedAt);
  invariant(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value.installedAt || '')
    && Number.isFinite(installedMs) && installedMs <= nowMs + 300000
    && nowMs - installedMs <= 7 * 24 * 60 * 60 * 1000,
  'runtime authority commission receipt is stale or future-dated');
  const kinds = new Set();
  const paths = new Set();
  for (const artifact of value.artifacts) {
    invariant(exactKeys(artifact, ['kind', 'path', 'sha256', 'bytes', 'mode'])
      && typeof artifact.kind === 'string' && path.isAbsolute(artifact.path)
      && path.normalize(artifact.path) === artifact.path && HEX64.test(artifact.sha256 || '')
      && Number.isInteger(artifact.bytes) && artifact.bytes > 0 && artifact.bytes <= 8 * 1024 * 1024
      && [0o440, 0o500, 0o600].includes(artifact.mode)
      && !kinds.has(artifact.kind) && !paths.has(artifact.path),
    'runtime authority commission artifact binding is invalid');
    kinds.add(artifact.kind);
    paths.add(artifact.path);
  }
  const plan = { schemaVersion: 1, kind: 'neryth-runtime-authority-commission-plan',
    releaseSha: value.releaseSha, sourceTree: value.sourceTree,
    installReceiptSha256: value.installReceiptSha256,
    moveAuthority: value.moveAuthority, artifacts: value.artifacts };
  invariant(runtime.sha256(runtime.canonicalBytes(plan)) === value.commissionId,
    'runtime authority commission id is invalid');
  runtime.rejectSensitive(value);
  return value;
}

function assertSafeParent(file, expectedUid) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file, 'output path must be canonical and absolute');
  const parent = path.dirname(file);
  const stat = fs.lstatSync(parent);
  invariant(stat.isDirectory() && !stat.isSymbolicLink() && fs.realpathSync(parent) === parent
    && stat.uid === expectedUid
    && (stat.mode & 0o077) === 0, 'output parent is not owner-only authority');
  return { parent, stat };
}

function fsyncDirectory(directory) {
  const descriptor = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
}

function publicationTempPath(file, bytes) {
  return path.join(path.dirname(file), `.${path.basename(file)}.neryth-${sha256(bytes)}.tmp`);
}

function readPublished(file, expectedUid, links = [1], maxBytes = 1024 * 1024, allowEmpty = false) {
  const before = fs.lstatSync(file);
  invariant(before.isFile() && !before.isSymbolicLink() && fs.realpathSync(file) === file
    && before.uid === expectedUid && links.includes(before.nlink) && (before.mode & 0o777) === 0o600
    && (allowEmpty ? before.size >= 0 : before.size > 0) && before.size <= maxBytes,
  'owner publication inode is unsafe');
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(descriptor);
    invariant(opened.dev === before.dev && opened.ino === before.ino && opened.uid === expectedUid
      && links.includes(opened.nlink) && opened.size === before.size,
    'owner publication inode changed while opening');
    const bytes = fs.readFileSync(descriptor);
    const after = fs.lstatSync(file);
    invariant(after.dev === opened.dev && after.ino === opened.ino && after.size === opened.size
      && links.includes(after.nlink), 'owner publication inode changed while reading');
    return { bytes, stat: opened };
  } finally { fs.closeSync(descriptor); }
}

function writeExclusiveDurable(file, bytes, expectedUid) {
  const authority = assertSafeParent(file, expectedUid);
  const temp = publicationTempPath(file, bytes);
  if (fs.existsSync(file)) {
    if (fs.existsSync(temp)) {
      const final = readPublished(file, expectedUid, [2]);
      const staged = readPublished(temp, expectedUid, [2]);
      invariant(final.stat.dev === staged.stat.dev && final.stat.ino === staged.stat.ino
        && final.bytes.equals(bytes) && staged.bytes.equals(bytes),
      'owner publication recovery pair drifted');
      fs.unlinkSync(temp);
      fsyncDirectory(authority.parent);
    }
    invariant(readPublished(file, expectedUid).bytes.equals(bytes),
      'attestation output collision or existing destination drifted');
    return 'existing';
  }
  if (fs.existsSync(temp)) {
    const staged = readPublished(temp, expectedUid, [1], 1024 * 1024, true);
    if (!staged.bytes.equals(bytes)) {
      fs.unlinkSync(temp);
      fsyncDirectory(authority.parent);
    }
  }
  if (!fs.existsSync(temp)) {
    const descriptor = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT
      | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try {
      const opened = fs.fstatSync(descriptor);
      invariant(opened.isFile() && opened.uid === expectedUid && opened.nlink === 1
        && (opened.mode & 0o777) === 0o600, 'new attestation temp inode is unsafe');
      fs.writeFileSync(descriptor, bytes);
      fs.fsyncSync(descriptor);
    } finally { fs.closeSync(descriptor); }
  }
  const staged = readPublished(temp, expectedUid, [1], 1024 * 1024, true);
  invariant(staged.bytes.equals(bytes), 'attestation temp bytes drifted');
  fs.linkSync(temp, file);
  fsyncDirectory(authority.parent);
  const linked = readPublished(file, expectedUid, [2]);
  invariant(linked.stat.dev === staged.stat.dev && linked.stat.ino === staged.stat.ino
    && linked.bytes.equals(bytes), 'attestation publication link drifted');
  fs.unlinkSync(temp);
  fsyncDirectory(authority.parent);
  invariant(readPublished(file, expectedUid).bytes.equals(bytes),
    'attestation publication final bytes drifted');
  const afterParent = fs.lstatSync(authority.parent);
  invariant(afterParent.dev === authority.stat.dev && afterParent.ino === authority.stat.ino,
    'attestation output parent changed during publication');
  return 'created';
}

function readDerivedJournal(paths, expectedSha, requestNonce, expectedUid) {
  const bytes = readPublished(paths.journal, expectedUid, [1], 2 * 1024 * 1024).bytes;
  const value = parseCanonicalEvidence(bytes, 'derived evidence journal');
  invariant(exactKeys(value, ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'mode',
    'derivedRoot', 'state', 'outputs', 'terminalPlanSha256', 'attestation'])
    && value.schemaVersion === 1 && value.kind === 'neryth-owner-derived-evidence-journal'
    && value.releaseSha === expectedSha && value.requestNonce === requestNonce
    && value.derivedRoot === paths.derivedRoot && ['billing', 'recovery'].includes(value.mode)
    && ['active', 'recovered', 'terminal'].includes(value.state)
    && Array.isArray(value.outputs) && value.outputs.length === (value.mode === 'billing' ? 1 : 2)
    && (value.terminalPlanSha256 === null || HEX64.test(value.terminalPlanSha256))
    && (value.attestation === null || isPlainObject(value.attestation)),
  'derived evidence journal authority is invalid');
  for (const output of value.outputs) {
    invariant(exactKeys(output, ['kind', 'path', 'sha256', 'bytes', 'mode', 'dev', 'ino',
      'nlink', 'state'])
      && ['billingCapture', 'disposableDatabaseIdentity', 'restoreLog'].includes(output.kind)
      && output.path === paths[output.kind] && path.dirname(output.path) === paths.derivedRoot
      && (output.sha256 === null || HEX64.test(output.sha256))
      && (output.bytes === null || Number.isSafeInteger(output.bytes) && output.bytes >= 0)
      && output.mode === 0o600 && (output.dev === null || Number.isSafeInteger(output.dev))
      && (output.ino === null || Number.isSafeInteger(output.ino))
      && (output.nlink === null || output.nlink === 1)
      && ['planned', 'intended', 'published'].includes(output.state),
    'derived evidence journal output binding is invalid');
  }
  return value;
}

function replaceDerivedJournal(paths, current, next, expectedUid) {
  invariant(readPublished(paths.journal, expectedUid).bytes.equals(canonicalBytes(current)),
    'derived evidence journal changed before transition');
  const temporary = path.join(paths.derivedRoot,
    `.derived-journal-transition-${current.requestNonce}-${crypto.randomBytes(16).toString('hex')}`);
  writeExclusiveDurable(temporary, canonicalBytes(next), expectedUid);
  fs.renameSync(temporary, paths.journal);
  fsyncDirectory(paths.derivedRoot);
  invariant(readPublished(paths.journal, expectedUid).bytes.equals(canonicalBytes(next)),
    'derived evidence journal transition drifted');
}

function readRestoreDatabaseLifecycle(paths, expectedSha, requestNonce, expectedUid) {
  const bytes = readPublished(paths.restoreDatabaseJournal, expectedUid, [1], 1024 * 1024).bytes;
  const value = parseCanonicalEvidence(bytes, 'restore database lifecycle journal');
  invariant(exactKeys(value, ['schemaVersion', 'kind', 'releaseSha', 'requestNonce',
    'clusterSystemIdentifier', 'databaseName', 'databaseOwner', 'ownershipMarker',
    'preexisting', 'databaseOid', 'state'])
    && value.schemaVersion === 1 && value.kind === 'neryth-owner-restore-database-lifecycle'
    && value.releaseSha === expectedSha && value.requestNonce === requestNonce
    && /^[0-9]+$/.test(value.clusterSystemIdentifier || '')
    && TARGET_DATABASE.test(value.databaseName || '')
    && /^[a-z_][a-z0-9_]{0,62}$/.test(value.databaseOwner || '')
    && value.ownershipMarker === `neryth-owner-restore:${value.releaseSha}:${value.requestNonce}`
    && value.preexisting === 'absent'
    && (value.databaseOid === null || Number.isSafeInteger(value.databaseOid) && value.databaseOid > 0)
    && ['create-intended', 'created', 'drop-intended', 'drop-authorized', 'dropped'].includes(value.state),
  'restore database lifecycle journal is invalid');
  return value;
}

function replaceRestoreDatabaseLifecycle(paths, current, next, expectedUid) {
  invariant(readPublished(paths.restoreDatabaseJournal, expectedUid).bytes.equals(canonicalBytes(current)),
    'restore database lifecycle journal changed before transition');
  const temporary = path.join(paths.derivedRoot,
    `.restore-database-transition-${current.requestNonce}-${crypto.randomBytes(16).toString('hex')}`);
  writeExclusiveDurable(temporary, canonicalBytes(next), expectedUid);
  fs.renameSync(temporary, paths.restoreDatabaseJournal);
  fsyncDirectory(paths.derivedRoot);
  invariant(readPublished(paths.restoreDatabaseJournal, expectedUid).bytes.equals(canonicalBytes(next)),
    'restore database lifecycle transition drifted');
  return next;
}

function beginRestoreDatabaseLifecycle(expectedSha, requestNonce, { paths, expectedUid,
  clusterSystemIdentifier, databaseName, databaseOwner,
  ownershipMarker = `neryth-owner-restore:${expectedSha}:${requestNonce}` } = {}) {
  invariant(paths?.requestNonce === requestNonce && /^[0-9]+$/.test(clusterSystemIdentifier || '')
    && TARGET_DATABASE.test(databaseName || '') && /^[a-z_][a-z0-9_]{0,62}$/.test(databaseOwner || '')
    && ownershipMarker === `neryth-owner-restore:${expectedSha}:${requestNonce}`,
  'restore database lifecycle intent is invalid');
  if (fs.existsSync(paths.restoreDatabaseJournal)) {
    const current = readRestoreDatabaseLifecycle(paths, expectedSha, requestNonce, expectedUid);
    invariant(current.clusterSystemIdentifier === clusterSystemIdentifier
      && current.databaseName === databaseName && current.databaseOwner === databaseOwner
      && current.ownershipMarker === ownershipMarker && current.state !== 'dropped',
    'restore database lifecycle nonce is terminal or changed');
    return current;
  }
  const journal = { schemaVersion: 1, kind: 'neryth-owner-restore-database-lifecycle',
    releaseSha: expectedSha, requestNonce, clusterSystemIdentifier, databaseName,
    databaseOwner, ownershipMarker, preexisting: 'absent', databaseOid: null,
    state: 'create-intended' };
  writeExclusiveDurable(paths.restoreDatabaseJournal, canonicalBytes(journal), expectedUid);
  return journal;
}

function recordRestoreDatabaseCreated(expectedSha, requestNonce, databaseOid,
  { paths, expectedUid, databaseOwner, ownershipMarker } = {}) {
  const current = readRestoreDatabaseLifecycle(paths, expectedSha, requestNonce, expectedUid);
  invariant(current.state === 'create-intended' && Number.isSafeInteger(databaseOid) && databaseOid > 0
    && databaseOwner === current.databaseOwner && ownershipMarker === current.ownershipMarker,
    'created restore database identity is invalid');
  return replaceRestoreDatabaseLifecycle(paths, current,
    { ...current, databaseOid, state: 'created' }, expectedUid);
}

function recordRestoreDatabaseDropIntent(expectedSha, requestNonce, { paths, expectedUid } = {}) {
  const current = readRestoreDatabaseLifecycle(paths, expectedSha, requestNonce, expectedUid);
  invariant(current.state === 'created' && Number.isSafeInteger(current.databaseOid),
    'restore database drop is not journal-authorized');
  return replaceRestoreDatabaseLifecycle(paths, current,
    { ...current, state: 'drop-intended' }, expectedUid);
}

function recordRestoreDatabaseDropAuthorized(expectedSha, requestNonce, { paths, expectedUid } = {}) {
  const current = readRestoreDatabaseLifecycle(paths, expectedSha, requestNonce, expectedUid);
  invariant(current.state === 'drop-intended' && Number.isSafeInteger(current.databaseOid),
    'restore database drop has not been exactly reattested');
  return replaceRestoreDatabaseLifecycle(paths, current,
    { ...current, state: 'drop-authorized' }, expectedUid);
}

function recordRestoreDatabaseDropped(expectedSha, requestNonce, { paths, expectedUid } = {}) {
  const current = readRestoreDatabaseLifecycle(paths, expectedSha, requestNonce, expectedUid);
  invariant(['create-intended', 'created', 'drop-intended', 'drop-authorized'].includes(current.state),
    'restore database cannot become dropped from this state');
  return replaceRestoreDatabaseLifecycle(paths, current, { ...current, state: 'dropped' }, expectedUid);
}

function restorePgAuthority(restoreAuthority, databaseName) {
  const endpoint = ['--host', restoreAuthority.authority.databaseHost,
    '--port', String(restoreAuthority.authority.databasePort),
    '--username', restoreAuthority.authority.databaseUser, '--no-password'];
  const records = [restoreAuthority.authority.maintenanceDatabase, databaseName]
    .map((database) => `${restoreAuthority.authority.databaseHost}:${restoreAuthority.authority.databasePort}:${database}:${restoreAuthority.authority.databaseUser}:${restoreAuthority.pgpassPassword}`)
    .join('\n');
  return { endpoint, env: { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C',
    TZ: 'UTC', PGPASSFILE: '/dev/fd/5' }, evidence: { 5: Buffer.from(`${records}\n`) } };
}

function dropExactRestoreDatabase(journal, { execute, pgEndpoint, pgEnv, pgEvidence,
  maintenanceDatabase, authorizeDrop } = {}) {
  invariant(journal?.state === 'drop-intended' && Number.isSafeInteger(journal.databaseOid)
    && journal.databaseOid > 0 && typeof execute === 'function'
    && typeof authorizeDrop === 'function' && Array.isArray(pgEndpoint),
  'exact restore database drop request is not journal-authorized');
  const identitySql = `SELECT COALESCE((SELECT json_build_object('systemIdentifier',(SELECT system_identifier::text FROM pg_control_system()),'name',datname,'oid',oid::int,'owner',pg_get_userbyid(datdba),'marker',COALESCE(shobj_description(oid,'pg_database'),''))::text FROM pg_database WHERE datname='${journal.databaseName}'),'ABSENT');`;
  const raw = execute('before-database-drop', FIXED_COMMANDS.psql,
    [...pgEndpoint, '--no-psqlrc', '--tuples-only', '--no-align', '--dbname', maintenanceDatabase,
      '--command', identitySql], { env: pgEnv, stdioEvidence: pgEvidence });
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8').trim() : String(raw).trim();
  invariant(text !== 'ABSENT', 'exact restore database disappeared before drop authorization');
  let observed;
  try { observed = JSON.parse(text); } catch {
    throw new Error('exact restore database identity is ambiguous');
  }
  invariant(exactKeys(observed, ['systemIdentifier', 'name', 'oid', 'owner', 'marker'])
    && observed.systemIdentifier === journal.clusterSystemIdentifier
    && observed.name === journal.databaseName
    && observed.oid === journal.databaseOid && observed.owner === journal.databaseOwner
    && observed.marker === journal.ownershipMarker,
  'exact restore database identity is foreign before destructive drop');
  const authorized = authorizeDrop(observed);
  invariant(authorized?.state === 'drop-authorized'
    && canonicalBytes({ ...authorized, state: 'drop-intended' })
      .equals(canonicalBytes(journal)),
  'exact restore database drop authorization was not durably recorded');
  execute('database-dropped', FIXED_COMMANDS.dropdb,
    [...pgEndpoint, '--maintenance-db', maintenanceDatabase, '--', journal.databaseName],
    { env: pgEnv, stdioEvidence: pgEvidence });
  const absent = execute('database-drop-confirmed', FIXED_COMMANDS.psql,
    [...pgEndpoint, '--no-psqlrc', '--tuples-only', '--no-align', '--dbname', maintenanceDatabase,
      '--command', `SELECT COALESCE((SELECT oid::text FROM pg_database WHERE datname='${journal.databaseName}'),'ABSENT');`],
    { env: pgEnv, stdioEvidence: pgEvidence });
  invariant((Buffer.isBuffer(absent) ? absent.toString('utf8') : String(absent)).trim() === 'ABSENT',
    'disposable restore database survived exact drop');
  return authorized;
}

function recoverRestoreDatabaseLifecycle(expectedSha, requestNonce, { paths, expectedUid = process.getuid(),
  readEvidence = readStableEvidence, run = spawnSync, launchAuthority = null,
  checkpoint = () => {} } = {}) {
  let journal = readRestoreDatabaseLifecycle(paths, expectedSha, requestNonce, expectedUid);
  if (journal.state === 'dropped') return journal;
  const restoreAuthority = validateRestoreAuthority(expectedSha,
    { paths, expectedUid, readEvidence, launchAuthority });
  invariant(restoreAuthority.authority.clusterSystemIdentifier === journal.clusterSystemIdentifier,
    'restore recovery cluster identity changed');
  const pg = restorePgAuthority(restoreAuthority, journal.databaseName);
  const observedCluster = fixedCommandResult(run, FIXED_COMMANDS.psql,
    [...pg.endpoint, '--no-psqlrc', '--tuples-only', '--no-align',
      '--dbname', restoreAuthority.authority.maintenanceDatabase, '--command',
      'SELECT system_identifier::text FROM pg_control_system();'],
    { env: pg.env, stdioEvidence: pg.evidence }, 'restore recovery cluster identity').stdout
    .toString('utf8').trim();
  invariant(observedCluster === journal.clusterSystemIdentifier,
    'restore recovery live cluster identity changed');
  const queryOid = () => fixedCommandResult(run, FIXED_COMMANDS.psql,
    [...pg.endpoint, '--no-psqlrc', '--tuples-only', '--no-align',
      '--dbname', restoreAuthority.authority.maintenanceDatabase, '--command',
      `SELECT COALESCE((SELECT oid::text FROM pg_database WHERE datname='${journal.databaseName}'),'ABSENT');`],
    { env: pg.env, stdioEvidence: pg.evidence }, 'restore database lifecycle identity').stdout
    .toString('utf8').trim();
  const observed = queryOid();
  if (observed === 'ABSENT') {
    invariant(journal.state === 'drop-authorized',
      'restore database disappeared without durable exact drop authorization');
    journal = recordRestoreDatabaseDropped(expectedSha, requestNonce, { paths, expectedUid });
    checkpoint('after-restore-database-dropped');
    return journal;
  }
  invariant(/^\d+$/.test(observed), 'restore recovery database identity is ambiguous');
  const oid = Number(observed);
  invariant(journal.state !== 'create-intended',
    'create-intended restore database is unowned and cannot be adopted or dropped');
  invariant(journal.databaseOid === oid, 'restore recovery database OID is foreign');
  const identityRaw = fixedCommandResult(run, FIXED_COMMANDS.psql,
    [...pg.endpoint, '--no-psqlrc', '--tuples-only', '--no-align',
      '--dbname', restoreAuthority.authority.maintenanceDatabase, '--command',
      `SELECT json_build_object('oid',oid::int,'owner',pg_get_userbyid(datdba),'marker',COALESCE(shobj_description(oid,'pg_database'),''))::text FROM pg_database WHERE datname='${journal.databaseName}';`],
    { env: pg.env, stdioEvidence: pg.evidence }, 'restore database ownership marker').stdout
    .toString('utf8').trim();
  let liveIdentity;
  try { liveIdentity = JSON.parse(identityRaw); } catch {
    throw new Error('restore recovery database ownership marker is invalid');
  }
  invariant(exactKeys(liveIdentity, ['oid', 'owner', 'marker'])
    && liveIdentity.oid === journal.databaseOid && liveIdentity.owner === journal.databaseOwner
    && liveIdentity.marker === journal.ownershipMarker,
  'restore recovery database ownership marker is foreign');
  if (journal.state === 'created') journal = recordRestoreDatabaseDropIntent(expectedSha,
    requestNonce, { paths, expectedUid });
  const dropJournal = journal.state === 'drop-authorized'
    ? { ...journal, state: 'drop-intended' } : journal;
  dropExactRestoreDatabase(dropJournal, {
    execute: (name, command, argv, options) => fixedCommandResult(run, command, argv,
      options, `restore recovery ${name}`).stdout,
    pgEndpoint: pg.endpoint, pgEnv: pg.env, pgEvidence: pg.evidence,
    maintenanceDatabase: restoreAuthority.authority.maintenanceDatabase,
    authorizeDrop: () => journal.state === 'drop-authorized' ? journal
      : recordRestoreDatabaseDropAuthorized(expectedSha, requestNonce, { paths, expectedUid }),
  });
  journal = recordRestoreDatabaseDropped(expectedSha, requestNonce, { paths, expectedUid });
  checkpoint('after-restore-database-dropped');
  return journal;
}

function beginDerivedEvidence(expectedSha, requestNonce, mode, paths, expectedUid) {
  invariant(['billing', 'recovery'].includes(mode) && paths.requestNonce === requestNonce
    && path.dirname(paths.journal) === paths.derivedRoot,
  'derived evidence intent request is invalid');
  if (!fs.existsSync(paths.derivedRoot)) {
    fs.mkdirSync(paths.derivedRoot, { mode: 0o700 });
    fsyncDirectory(path.dirname(paths.derivedRoot));
  }
  const root = fs.lstatSync(paths.derivedRoot);
  invariant(root.isDirectory() && !root.isSymbolicLink() && fs.realpathSync(paths.derivedRoot) === paths.derivedRoot
    && root.uid === expectedUid && (root.mode & 0o777) === 0o700,
  'derived evidence nonce root is unsafe');
  if (fs.existsSync(paths.journal)) {
    const current = readDerivedJournal(paths, expectedSha, requestNonce, expectedUid);
    invariant(current.mode === mode && current.state === 'active',
      'derived evidence nonce is terminal or recovered; obtain a fresh nonce');
    return current;
  }
  const kinds = mode === 'billing' ? ['billingCapture']
    : ['disposableDatabaseIdentity', 'restoreLog'];
  const journal = { schemaVersion: 1, kind: 'neryth-owner-derived-evidence-journal',
    releaseSha: expectedSha, requestNonce, mode, derivedRoot: paths.derivedRoot, state: 'active',
    outputs: kinds.map((kind) => ({ kind, path: paths[kind], sha256: null, bytes: null,
      mode: 0o600, dev: null, ino: null, nlink: null, state: 'planned' })),
    terminalPlanSha256: null, attestation: null };
  writeExclusiveDurable(paths.journal, canonicalBytes(journal), expectedUid);
  return journal;
}

function publishDerivedEvidence({ expectedSha, requestNonce, mode, paths, expectedUid,
  kind, bytes, checkpoint = () => {} }) {
  let journal = beginDerivedEvidence(expectedSha, requestNonce, mode, paths, expectedUid);
  const index = journal.outputs.findIndex((output) => output.kind === kind);
  invariant(index >= 0 && Buffer.isBuffer(bytes), 'derived evidence output is not journal-authorized');
  const digest = sha256(bytes);
  const current = journal.outputs[index];
  if (current.state === 'planned') {
    journal = { ...journal, outputs: journal.outputs.map((output, outputIndex) => outputIndex === index
      ? { ...output, sha256: digest, bytes: bytes.length, state: 'intended' } : output) };
    replaceDerivedJournal(paths, readDerivedJournal(paths, expectedSha, requestNonce, expectedUid),
      journal, expectedUid);
  } else invariant(current.sha256 === digest && current.bytes === bytes.length,
    'derived evidence retry bytes differ from its durable intent');
  checkpoint('after-derived-intent');
  writeExclusiveDurable(paths[kind], bytes, expectedUid);
  const published = readPublished(paths[kind], expectedUid);
  invariant(published.bytes.equals(bytes), 'derived evidence publication drifted');
  const latest = readDerivedJournal(paths, expectedSha, requestNonce, expectedUid);
  journal = { ...latest, outputs: latest.outputs.map((output, outputIndex) => outputIndex === index
    ? { ...output, dev: published.stat.dev, ino: published.stat.ino,
      nlink: published.stat.nlink, state: 'published' } : output) };
  replaceDerivedJournal(paths, latest, journal, expectedUid);
  checkpoint('after-derived-publication');
  return published;
}

function recoverDerivedEvidence(expectedSha, requestNonce, { paths = derivedEvidencePaths(expectedSha,
  requestNonce), expectedUid = process.getuid(), checkpoint = () => {}, readEvidence = readStableEvidence,
  run = spawnSync, launchAuthority = null } = {}) {
  let journal = readDerivedJournal(paths, expectedSha, requestNonce, expectedUid);
  invariant(journal.state === 'active',
    'derived evidence recovery is already terminal; obtain a fresh nonce');
  if (journal.mode === 'recovery') {
    invariant(fs.existsSync(paths.restoreDatabaseJournal),
      'restore database lifecycle intent is missing');
    recoverRestoreDatabaseLifecycle(expectedSha, requestNonce,
      { paths, expectedUid, readEvidence, run, launchAuthority, checkpoint });
  }
  for (let index = 0; index < journal.outputs.length; index += 1) {
    const output = journal.outputs[index];
    if (output.state === 'planned') {
      invariant(!fs.existsSync(output.path), 'unjournaled derived evidence appeared');
      continue;
    }
    invariant(fs.existsSync(output.path), 'journal-owned derived evidence disappeared');
    const published = readPublished(output.path, expectedUid);
    invariant(published.bytes.length === output.bytes && sha256(published.bytes) === output.sha256
      && (output.dev === null || published.stat.dev === output.dev)
      && (output.ino === null || published.stat.ino === output.ino)
      && (output.nlink === null || published.stat.nlink === output.nlink),
    'journal-owned derived evidence was replaced');
    journal = { ...journal, outputs: journal.outputs.map((entry, entryIndex) => entryIndex === index
      ? { ...entry, dev: published.stat.dev, ino: published.stat.ino,
        nlink: published.stat.nlink, state: 'published' } : entry) };
  }
  const recovered = { ...journal, state: 'recovered' };
  replaceDerivedJournal(paths, readDerivedJournal(paths, expectedSha, requestNonce, expectedUid),
    recovered, expectedUid);
  checkpoint('after-derived-terminal');
  return { status: 'recovered', paths, journal: recovered };
}

function derivedAttestationProjection(value) {
  invariant(isPlainObject(value) && isPlainObject(value.evidenceBundle),
    'derived attestation projection is invalid');
  const root = { ...value };
  delete root.evidenceBundleSha256;
  const bundle = { ...value.evidenceBundle };
  delete bundle.derivedJournal;
  root.evidenceBundle = bundle;
  return root;
}

function derivedAttestationPlanSha256(value) {
  return sha256(canonicalBytes(derivedAttestationProjection(value)));
}

function validateDerivedJournalForAttestation(value, derivedJournal) {
  invariant(isPlainObject(value) && isPlainObject(value.evidenceBundle)
    && isPlainObject(derivedJournal?.value) && derivedJournal.value.state === 'terminal'
    && derivedJournal.value.terminalPlanSha256 === derivedAttestationPlanSha256(value),
  'terminal derived journal does not bind the final attestation projection');
  const journal = derivedJournal.value;
  const expected = journal.mode === 'billing'
    ? [['billingCapture', value.evidenceBundle.capture]]
    : [['disposableDatabaseIdentity', value.evidenceBundle.files?.disposableDatabaseIdentity],
      ['restoreLog', value.evidenceBundle.files?.restoreLog]];
  invariant(journal.outputs.length === expected.length && journal.outputs.every((output, index) => {
    const [kind, outer] = expected[index];
    return output.kind === kind && output.state === 'published' && isPlainObject(outer)
      && output.path === outer.path && output.sha256 === outer.sha256 && output.bytes === outer.bytes
      && output.mode === outer.mode && output.dev === outer.dev && output.ino === outer.ino
      && output.nlink === outer.nlink;
  }), 'terminal derived journal outputs contradict the final attestation');
  return journal;
}

function prepareDerivedEvidenceTerminal(expectedSha, requestNonce, attestation,
  { paths = derivedEvidencePaths(expectedSha, requestNonce), expectedUid = process.getuid(),
    checkpoint = () => {}, exportRoot } = {}) {
  const journal = readDerivedJournal(paths, expectedSha, requestNonce, expectedUid);
  invariant(journal.state === 'active' && journal.outputs.every((output) => output.state === 'published')
    && isPlainObject(attestation) && path.isAbsolute(exportRoot || ''),
  'derived evidence cannot become terminal');
  for (const output of journal.outputs) {
    const published = readPublished(output.path, expectedUid);
    invariant(published.stat.dev === output.dev && published.stat.ino === output.ino
      && published.bytes.length === output.bytes && sha256(published.bytes) === output.sha256,
    'derived evidence changed before terminal transition');
  }
  const plannedAttestation = { ...attestation,
    evidenceBundle: { ...attestation.evidenceBundle, exportRoot } };
  const terminal = { ...journal, state: 'terminal',
    terminalPlanSha256: derivedAttestationPlanSha256(plannedAttestation),
    attestation: plannedAttestation };
  replaceDerivedJournal(paths, journal, terminal, expectedUid);
  checkpoint('after-derived-terminal');
  const published = readPublished(paths.journal, expectedUid);
  return { path: paths.journal, sha256: sha256(published.bytes), bytes: published.bytes.length,
    mode: published.stat.mode & 0o777, dev: published.stat.dev, ino: published.stat.ino,
    nlink: published.stat.nlink, state: 'terminal', value: terminal };
}

function markDerivedEvidenceTerminal(expectedSha, requestNonce, receiptBytes, options = {}) {
  const value = Buffer.isBuffer(receiptBytes)
    ? parseCanonicalEvidence(receiptBytes, 'derived terminal attestation') : receiptBytes;
  return prepareDerivedEvidenceTerminal(expectedSha, requestNonce, value, options).value;
}

function bindDerivedJournalToAttestation(value, derivedJournal, exportRoot) {
  invariant(isPlainObject(value?.evidenceBundle) && isPlainObject(derivedJournal)
    && derivedJournal.state === 'terminal' && path.isAbsolute(exportRoot || ''),
  'terminal derived journal binding is invalid');
  const bundle = { ...value.evidenceBundle, exportRoot, derivedJournal };
  const result = { ...value, evidenceBundleSha256: sha256(canonicalBytes(bundle)), evidenceBundle: bundle };
  validateDerivedJournalForAttestation(result, derivedJournal);
  return result;
}

function terminalDerivedJournalBinding(paths, expectedSha, requestNonce, expectedUid) {
  const value = readDerivedJournal(paths, expectedSha, requestNonce, expectedUid);
  invariant(value.state === 'terminal' && isPlainObject(value.attestation),
    'derived evidence is not terminal publication authority');
  const published = readPublished(paths.journal, expectedUid);
  return { path: paths.journal, sha256: sha256(published.bytes), bytes: published.bytes.length,
    mode: published.stat.mode & 0o777, dev: published.stat.dev, ino: published.stat.ino,
    nlink: published.stat.nlink, state: 'terminal', value };
}

function recoverTerminalDerivedPublication(expectedSha, requestNonce, { paths,
  outputRoot, signingKey, expectedUid = process.getuid(), sign = null,
  verify = verifyOwnerSignature, checkpoint = () => {} } = {}) {
  const terminal = terminalDerivedJournalBinding(paths, expectedSha, requestNonce, expectedUid);
  const publication = attestationPublicationPaths(outputRoot, terminal.value.mode, requestNonce);
  if (!fs.existsSync(publication.publicationRoot)) {
    fs.mkdirSync(publication.publicationRoot, { mode: 0o700 });
    fsyncDirectory(outputRoot);
  }
  const value = bindDerivedJournalToAttestation(terminal.value.attestation, terminal,
    publication.publicationRoot);
  return recoverAttestationPublication({ value, receiptPath: publication.receiptPath,
    signaturePath: publication.signaturePath, expectedUid,
    sign: sign || ((request) => signWithOwnerKey({ ...request, signingKey,
      outputRoot: publication.publicationRoot, expectedUid })), verify, checkpoint });
}

function assertPublishedSignature(file, expectedUid) {
  const parent = assertSafeParent(file, expectedUid);
  const before = fs.lstatSync(file);
  invariant(before.isFile() && !before.isSymbolicLink() && fs.realpathSync(file) === file
    && before.uid === expectedUid && before.nlink === 1
    && (before.mode & 0o777) === 0o600 && before.size > 0 && before.size <= 128 * 1024,
  'SSHSIG output is not owner-only or bounded');
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let bytes;
  try {
    const opened = fs.fstatSync(descriptor);
    invariant(opened.dev === before.dev && opened.ino === before.ino && opened.size === before.size
      && opened.nlink === 1,
      'SSHSIG output changed while opening');
    bytes = fs.readFileSync(descriptor);
    fs.fsyncSync(descriptor);
  } finally { fs.closeSync(descriptor); }
  const after = fs.lstatSync(file);
  invariant(after.dev === before.dev && after.ino === before.ino && after.size === before.size
    && after.nlink === 1, 'SSHSIG output changed while reading');
  fsyncDirectory(parent.parent);
  return bytes;
}

function assertOwnerSshKeygen() {
  const stat = fs.lstatSync(SSH_KEYGEN);
  invariant(stat.isFile() && !stat.isSymbolicLink() && fs.realpathSync(SSH_KEYGEN) === SSH_KEYGEN
    && stat.uid === 0 && stat.nlink === 1 && (stat.mode & 0o022) === 0
    && (stat.mode & 0o111) !== 0, 'owner SSHSIG tool authority is unsafe');
}

function verifyOwnerSignature({ bytes, signaturePath, namespace, expectedUid = process.getuid(),
  spawn = spawnSync, platform = process.platform }) {
  invariant(platform === 'darwin' && Buffer.isBuffer(bytes),
    'owner SSHSIG verification is restricted to canonical owner-Mac bytes');
  assertOwnerSshKeygen();
  assertPublishedSignature(signaturePath, expectedUid);
  const result = spawn(SSH_KEYGEN, ['-Y', 'check-novalidate', '-n', namespace, '-s', signaturePath], {
    input: bytes, encoding: 'utf8', shell: false, timeout: 10000,
    env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' },
  });
  invariant(result.status === 0, 'owner SSHSIG verification failed');
}

function authorityFor(value) {
  if (value?.kind === 'neryth-runtime-authority-commission') return OUTPUTS.commission;
  if (value?.kind === 'neryth-openai-billing-readback') return OUTPUTS.billing;
  if (value?.kind === 'neryth-owner-mac-backup-restore') return OUTPUTS.recovery;
  throw new Error('unsupported owner attestation kind');
}

function readAttestationPublicationJournal(journalPath, expectedUid) {
  const bytes = readPublished(journalPath, expectedUid, [1], 4 * 1024 * 1024).bytes;
  const value = parseCanonicalEvidence(bytes, 'owner attestation publication journal');
  invariant(exactKeys(value, ['schemaVersion', 'kind', 'releaseSha', 'requestNonce',
    'receiptPath', 'signaturePath', 'receiptSha256', 'receipt', 'principal', 'namespace',
    'signatureSha256', 'signatureBytes', 'state'])
    && value.schemaVersion === 2 && value.kind === 'neryth-owner-attestation-publication-journal'
    && HEX40.test(value.releaseSha || '') && HEX64.test(value.requestNonce || '')
    && path.isAbsolute(value.receiptPath || '') && value.signaturePath === `${value.receiptPath}.sig`
    && HEX64.test(value.receiptSha256 || '') && isPlainObject(value.receipt)
    && typeof value.principal === 'string' && typeof value.namespace === 'string'
    && (value.signatureSha256 === null || HEX64.test(value.signatureSha256))
    && (value.signatureBytes === null || Number.isSafeInteger(value.signatureBytes)
      && value.signatureBytes > 0)
    && ['intent-durable', 'receipt-published', 'signature-published', 'verified'].includes(value.state)
    && sha256(canonicalBytes(value.receipt)) === value.receiptSha256,
  'owner attestation publication journal is invalid');
  return value;
}

function replaceAttestationPublicationJournal(journalPath, current, next, expectedUid) {
  invariant(readPublished(journalPath, expectedUid).bytes.equals(canonicalBytes(current)),
    'owner attestation publication journal changed before transition');
  const temporary = path.join(path.dirname(journalPath),
    `.${path.basename(journalPath)}.${current.requestNonce}.${crypto.randomBytes(16).toString('hex')}`);
  writeExclusiveDurable(temporary, canonicalBytes(next), expectedUid);
  fs.renameSync(temporary, journalPath);
  fsyncDirectory(path.dirname(journalPath));
  invariant(readPublished(journalPath, expectedUid).bytes.equals(canonicalBytes(next)),
    'owner attestation publication journal transition drifted');
  return next;
}

function publishAttestation({ value, receiptPath, signaturePath, expectedUid = process.getuid(), sign,
  verify = verifyOwnerSignature, checkpoint }) {
  invariant(isPlainObject(value) && typeof sign === 'function' && typeof verify === 'function',
    'attestation publication request is invalid');
  const authority = authorityFor(value);
  invariant(signaturePath === `${receiptPath}.sig`, 'SSHSIG path must be bound to the receipt path');
  const bytes = runtime.canonicalBytes(value);
  const journalPath = `${receiptPath}.publication-journal.json`;
  const requestNonce = value.requestNonce || value.commissionId;
  invariant(HEX64.test(requestNonce || ''), 'owner attestation publication nonce is invalid');
  const intent = { schemaVersion: 2, kind: 'neryth-owner-attestation-publication-journal',
    releaseSha: value.releaseSha, requestNonce, receiptPath, signaturePath,
    receiptSha256: runtime.sha256(bytes), receipt: value, principal: authority.principal,
    namespace: authority.namespace, signatureSha256: null, signatureBytes: null,
    state: 'intent-durable' };
  let journal;
  if (!fs.existsSync(journalPath)) {
    writeExclusiveDurable(journalPath, runtime.canonicalBytes(intent), expectedUid);
    journal = intent;
    if (checkpoint) checkpoint('after-publication-journal');
  } else {
    journal = readAttestationPublicationJournal(journalPath, expectedUid);
    invariant(journal.releaseSha === intent.releaseSha && journal.requestNonce === requestNonce
      && journal.receiptPath === receiptPath && journal.signaturePath === signaturePath
      && journal.receiptSha256 === intent.receiptSha256
      && canonicalBytes(journal.receipt).equals(bytes)
      && journal.principal === authority.principal && journal.namespace === authority.namespace,
    'same-nonce attestation publication intent changed');
  }
  if (!fs.existsSync(receiptPath)) writeExclusiveDurable(receiptPath, bytes, expectedUid);
  else invariant(readPublished(receiptPath, expectedUid).bytes.equals(bytes),
    'same-nonce attestation receipt bytes changed');
  if (journal.state === 'intent-durable') journal = replaceAttestationPublicationJournal(journalPath,
    journal, { ...journal, state: 'receipt-published' }, expectedUid);
  if (checkpoint) checkpoint('after-receipt');
  if (fs.existsSync(signaturePath)) {
    assertPublishedSignature(signaturePath, expectedUid);
    verify({ receiptPath, signaturePath, principal: authority.principal,
      namespace: authority.namespace, bytes, expectedUid });
  } else {
    sign({ receiptPath, signaturePath, principal: authority.principal, namespace: authority.namespace, bytes });
  }
  const signatureBytes = assertPublishedSignature(signaturePath, expectedUid);
  if (journal.signatureSha256 !== null) {
    invariant(journal.signatureSha256 === sha256(signatureBytes)
      && journal.signatureBytes === signatureBytes.length,
    'same-nonce attestation signature bytes changed');
  } else journal = replaceAttestationPublicationJournal(journalPath, journal,
    { ...journal, signatureSha256: sha256(signatureBytes),
      signatureBytes: signatureBytes.length, state: 'signature-published' }, expectedUid);
  verify({ receiptPath, signaturePath, principal: authority.principal,
    namespace: authority.namespace, bytes, expectedUid });
  if (checkpoint) checkpoint('after-signature');
  if (journal.state !== 'verified') replaceAttestationPublicationJournal(journalPath,
    journal, { ...journal, state: 'verified' }, expectedUid);
  if (checkpoint) checkpoint('after-publication-verified');
  return { receiptPath, signaturePath, journalPath, sha256: runtime.sha256(bytes), value,
    status: 'published' };
}

function recoverAttestationPublication(options) {
  return publishAttestation(options);
}

function parseCli(argv) {
  const usage = 'Usage: fixed owner launcher mode --expected-sha <40-hex> --request-nonce <64-hex> --observation <absolute-input> --output-root <absolute-owner-only-dir> --signing-key <absolute-owner-Mac-key>';
  if (argv.includes('--private-key') || argv.includes('--auto-recharge')) throw new Error(`${usage}; private values are not accepted`);
  const kind = argv[0] === '--commission' ? 'commission'
    : argv[0] === '--billing' ? 'billing' : argv[0] === '--recovery' ? 'recovery'
      : argv[0] === '--admin' ? 'admin' : argv[0] === '--runtime-acceptance' ? 'runtime-acceptance'
        : argv[0] === '--candidate-receipt' ? 'candidate-receipt' : null;
  const value = (name) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const expectedSha = value('--expected-sha');
  const observationPath = value('--observation');
  const outputRoot = value('--output-root');
  const signingKey = value('--signing-key');
  const requestNonce = value('--request-nonce');
  if (kind === null && argv[0] === '--recover-derived') {
    invariant(argv.length === 9 && HEX40.test(expectedSha || '') && HEX64.test(requestNonce || '')
      && path.isAbsolute(outputRoot || '') && path.isAbsolute(signingKey || ''),
      `${usage}; derived recovery requires exact release and nonce`);
    return { kind: 'recover-derived', expectedSha, requestNonce, observationPath: null,
      outputRoot, signingKey };
  }
  if (['billing', 'recovery'].includes(kind)) {
    invariant(argv.length === 9 && HEX40.test(expectedSha || '') && HEX64.test(requestNonce || '')
      && [outputRoot, signingKey].every((item) => path.isAbsolute(item || ''))
      && observationPath === undefined,
    `${usage}; billing and recovery use only fixed installed evidence paths`);
    return { kind, expectedSha, requestNonce, observationPath: null, outputRoot, signingKey };
  }
  invariant(kind && argv.length === 9 && HEX40.test(expectedSha || '')
    && [observationPath, outputRoot, signingKey].every((item) => path.isAbsolute(item || '')), usage);
  return { kind, expectedSha, observationPath, outputRoot, signingKey };
}

function validateLaunchAuthority(authority, expectedSha, expectedUid = process.getuid(),
  expectedGid = process.getgid()) {
  invariant(Object.isFrozen(authority) && exactKeys(authority, ['schemaVersion', 'kind',
    'releaseSha', 'sourceTree', 'installReceiptSha256', 'ownerUid', 'ownerGid', 'producerSha256',
    'adminSignerSha256', 'toolSha256'])
    && authority.schemaVersion === 1 && authority.kind === 'neryth-owner-runtime-launch-authority'
    && authority.releaseSha === expectedSha && HEX40.test(authority.sourceTree || '')
    && HEX64.test(authority.installReceiptSha256 || '') && authority.ownerUid === expectedUid
    && authority.ownerGid === expectedGid && HEX64.test(authority.producerSha256 || '')
    && HEX64.test(authority.adminSignerSha256 || '')
    && exactKeys(authority.toolSha256, ['gpg', 'createdb', 'pgRestore', 'psql', 'dropdb'])
    && Object.values(authority.toolSha256).every((digest) => HEX64.test(digest || ''))
    && Number.isSafeInteger(expectedUid) && expectedUid > 0
    && Number.isSafeInteger(expectedGid) && expectedGid > 0,
  'owner producer launch authority is invalid');
  return authority;
}

function readOwnerFile(file, expectedUid, maxBytes = 1024 * 1024) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file, 'owner file path is invalid');
  const before = fs.lstatSync(file);
  invariant(before.isFile() && !before.isSymbolicLink() && before.uid === expectedUid && before.nlink === 1
    && (before.mode & 0o077) === 0 && before.size > 0 && before.size <= maxBytes,
  'owner file authority is unsafe');
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(descriptor);
    invariant(opened.dev === before.dev && opened.ino === before.ino && opened.size === before.size,
      'owner file changed while opening');
    return fs.readFileSync(descriptor);
  } finally { fs.closeSync(descriptor); }
}

function signWithOwnerKey({ receiptPath, signaturePath, namespace, signingKey, outputRoot,
  expectedUid = process.getuid(), spawn = spawnSync, platform = process.platform }) {
  invariant(platform === 'darwin', 'owner SSHSIG signing is restricted to the owner Mac');
  assertOwnerSshKeygen();
  invariant(!path.resolve(signingKey).startsWith(`${path.resolve(outputRoot)}${path.sep}`),
    'private signing key must never enter the exported attestation directory');
  const keyParent = assertSafeParent(signingKey, expectedUid);
  const key = fs.lstatSync(signingKey);
  invariant(key.isFile() && !key.isSymbolicLink() && fs.realpathSync(signingKey) === signingKey
    && key.uid === expectedUid && key.nlink === 1
    && (key.mode & 0o777) === 0o600, 'owner private key authority is unsafe');
  invariant(!fs.existsSync(signaturePath), 'SSHSIG output collision or existing destination');
  const previousUmask = process.umask(0o077);
  let result;
  try {
    result = spawn(SSH_KEYGEN, ['-Y', 'sign', '-f', signingKey, '-n', namespace, receiptPath], {
      encoding: 'utf8', shell: false, timeout: 10000,
      env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' },
    });
  } finally { process.umask(previousUmask); }
  const keyAfter = fs.lstatSync(signingKey);
  const keyParentAfter = fs.lstatSync(keyParent.parent);
  invariant(keyAfter.dev === key.dev && keyAfter.ino === key.ino && keyAfter.uid === key.uid
    && keyAfter.nlink === 1 && (keyAfter.mode & 0o777) === 0o600
    && keyParentAfter.dev === keyParent.stat.dev && keyParentAfter.ino === keyParent.stat.ino,
  'owner private key authority changed during signing');
  invariant(result.status === 0 && fs.existsSync(signaturePath), 'owner SSHSIG signing failed');
  fs.chmodSync(signaturePath, 0o600);
}

function main(argv = process.argv.slice(2), authority) {
  const parsed = parseCli(argv);
  invariant(process.platform === 'darwin', 'owner attestation producer must run on the owner Mac');
  invariant(__filename === INSTALLED_PRODUCER_PATH,
    'owner attestation producer must be loaded from the fixed installed path');
  const uid = process.getuid();
  validateLaunchAuthority(authority, parsed.expectedSha, uid, process.getgid());
  if (parsed.kind === 'recover-derived') {
    const paths = derivedEvidencePaths(parsed.expectedSha, parsed.requestNonce);
    const journal = readDerivedJournal(paths, parsed.expectedSha, parsed.requestNonce, uid);
    const recovered = journal.state === 'terminal'
      ? recoverTerminalDerivedPublication(parsed.expectedSha, parsed.requestNonce,
        { paths, outputRoot: parsed.outputRoot, signingKey: parsed.signingKey, expectedUid: uid })
      : recoverDerivedEvidence(parsed.expectedSha, parsed.requestNonce,
        { paths, expectedUid: uid, launchAuthority: authority });
    process.stdout.write(`OWNER_DERIVED_EVIDENCE_RECOVERY status=PASS nonce=${parsed.requestNonce}\n`);
    return recovered;
  }
  if (parsed.kind === 'admin') {
    invariant(fs.realpathSync(INSTALLED_ADMIN_SIGNER_PATH) === INSTALLED_ADMIN_SIGNER_PATH,
      'installed admin signer authority is invalid');
    const adminSigner = require(INSTALLED_ADMIN_SIGNER_PATH);
    const result = adminSigner.fetchAndSign({ requestId: path.basename(parsed.observationPath),
      expectedSha: parsed.expectedSha, keyPath: parsed.signingKey, outputRoot: parsed.outputRoot });
    process.stdout.write(`OWNER_ADMIN_SIGNATURES status=PASS request=${result.requestId} output=${result.stagingDirectory}\n`);
    return;
  }
  if (parsed.kind === 'runtime-acceptance' || parsed.kind === 'candidate-receipt') {
    const receiptPath = parsed.observationPath;
    invariant(path.dirname(receiptPath) === parsed.outputRoot,
      'owner detached signing input must be inside the exact output root');
    const namespace = parsed.kind === 'runtime-acceptance'
      ? 'neryth-admin-runtime-acceptance' : 'neryth-server-switch-candidate';
    const signaturePath = `${receiptPath}.sig`;
    signWithOwnerKey({ receiptPath, signaturePath, namespace, signingKey: parsed.signingKey,
      outputRoot: parsed.outputRoot, expectedUid: uid });
    process.stdout.write(`OWNER_RUNTIME_ATTESTATION status=PASS kind=${parsed.kind} sha=${sha256(readOwnerFile(receiptPath, uid))}\n`);
    return;
  }
  let value;
  let derivedPaths = null;
  if (parsed.kind === 'billing' || parsed.kind === 'recovery') {
    derivedPaths = derivedEvidencePaths(parsed.expectedSha, parsed.requestNonce);
    const derived = parsed.kind === 'billing' ? deriveBillingAttestation(parsed.expectedSha,
      { requestNonce: parsed.requestNonce, paths: derivedPaths })
      : deriveRecoveryAttestation(parsed.expectedSha,
        { requestNonce: parsed.requestNonce, paths: derivedPaths, launchAuthority: authority });
    value = derived.value;
  } else {
    const observationBytes = readOwnerFile(parsed.observationPath, uid);
    let observation;
    try { observation = JSON.parse(observationBytes); } catch { throw new Error('owner observation is not JSON'); }
    invariant(runtime.canonicalBytes(observation).equals(observationBytes), 'owner observation is not canonical JSON');
    value = buildCommissionAttestation(observation, parsed.expectedSha);
  }
  let publicationRoot = parsed.outputRoot;
  let receiptPath;
  if (derivedPaths) {
    const publication = attestationPublicationPaths(parsed.outputRoot, parsed.kind, parsed.requestNonce);
    publicationRoot = publication.publicationRoot;
    if (!fs.existsSync(publicationRoot)) {
      fs.mkdirSync(publicationRoot, { mode: 0o700 });
      fsyncDirectory(parsed.outputRoot);
    }
    const publicationStat = fs.lstatSync(publicationRoot);
    invariant(publicationStat.isDirectory() && !publicationStat.isSymbolicLink()
      && publicationStat.uid === uid && (publicationStat.mode & 0o777) === 0o700,
    'nonce-scoped publication root is unsafe');
    const terminal = prepareDerivedEvidenceTerminal(parsed.expectedSha, parsed.requestNonce,
      value, { paths: derivedPaths, expectedUid: uid, exportRoot: publicationRoot });
    value = bindDerivedJournalToAttestation(value, terminal, publicationRoot);
    receiptPath = publication.receiptPath;
  } else receiptPath = path.join(parsed.outputRoot, 'runtime-authority-commission.json');
  const result = publishAttestation({ value, receiptPath, signaturePath: `${receiptPath}.sig`, expectedUid: uid,
    sign: (request) => signWithOwnerKey({ ...request, signingKey: parsed.signingKey,
      outputRoot: publicationRoot, expectedUid: uid }) });
  process.stdout.write(`OWNER_RUNTIME_ATTESTATION status=PASS kind=${parsed.kind} sha=${result.sha256}\n`);
}

function installedChildAuthority(env = process.env) {
  invariant(process.execPath === '/opt/neryth/bin/node' && __filename === INSTALLED_PRODUCER_PATH,
    'owner attestation child must use the fixed installed Node and producer');
  const expectedDigest = env.NERYTH_OWNER_PRODUCER_SHA256;
  invariant(HEX64.test(expectedDigest || '') && sha256(fs.readFileSync(__filename)) === expectedDigest,
    'owner attestation child producer bytes were not reattested');
  let authority;
  try { authority = JSON.parse(Buffer.from(env.NERYTH_OWNER_LAUNCH_AUTHORITY || '', 'base64')); }
  catch { throw new Error('owner attestation child launch authority is invalid'); }
  return Object.freeze(authority);
}

if (require.main === module) {
  try { main(process.argv.slice(2), installedChildAuthority()); }
  catch (error) {
    process.stderr.write(`ERROR: ${String(error.message).replace(/[\r\n]/g, ' ')}\n`);
    process.exitCode = 1;
  }
}

module.exports = { ADMIN_AGGREGATE_SQL, OWNER_EVIDENCE_PATHS, OUTPUTS, adminFiveTableDigest,
  buildCommissionAttestation,
  attestationPublicationPaths, beginDerivedEvidence, beginRestoreDatabaseLifecycle,
  bindDerivedJournalToAttestation, deriveBillingAttestation, derivedEvidencePaths,
  deriveRecoveryAttestation, derivedAttestationPlanSha256,
  executeAuthenticatedBillingReadback,
  dropExactRestoreDatabase, executeDisposableRestoreDrill, FIXED_COMMANDS, main, parseCli,
  markDerivedEvidenceTerminal, prepareDerivedEvidenceTerminal, publishAttestation, publishDerivedEvidence,
  readStableEvidence, recordRestoreDatabaseCreated, recordRestoreDatabaseDropAuthorized,
  recoverDerivedEvidence,
  recoverAttestationPublication, recoverRestoreDatabaseLifecycle,
  validateDerivedJournalForAttestation, signWithOwnerKey, validateRestoreAuthority,
  verifyOwnerSignature };
