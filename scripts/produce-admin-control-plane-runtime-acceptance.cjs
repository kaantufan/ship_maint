#!/usr/local/libexec/neryth-gate/node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const STATE_ROOT = '/var/lib/neryth/admin-control-plane-cutover';
const RECEIPT_PATH = path.join(STATE_ROOT, 'runtime-acceptance.json');
const SIGNATURE_PATH = `${RECEIPT_PATH}.sig`;
const SIGNING_REQUEST_PATH = `${RECEIPT_PATH}.signing-request.json`;
const SIGNING_PRINCIPAL = 'neryth-admin-runtime-acceptance-v1';
const SIGNING_NAMESPACE = 'neryth-admin-runtime-acceptance';
const TRUST_ROOT_PATH = '/etc/neryth/admin-runtime-acceptance.allowed_signers';
const SIGNATURE_FINALIZER_PATH = '/usr/local/libexec/neryth-gate/finalize-admin-runtime-acceptance-signature';
const OBSERVER_PATH = '/usr/local/libexec/neryth-gate/neryth-admin-runtime-observer.cjs';
const PRODUCER_PATH = '/usr/local/libexec/neryth-gate/produce-admin-control-plane-runtime-acceptance.cjs';
const SAMPLER_PATH = '/usr/local/libexec/neryth-gate/sample-server-switch-candidate-resources.sh';
const INSTALL_RECEIPT_PATH = '/var/lib/neryth/gate-install/runtime-acceptance-install.json';
const INSTALL_SIGNATURE_PATH = `${INSTALL_RECEIPT_PATH}.sig`;
const INSTALL_TRUST_ROOT_PATH = '/etc/neryth/runtime-acceptance-install.allowed_signers';
const INSTALL_SIGNING_PRINCIPAL = 'neryth-runtime-acceptance-installer-v1';
const INSTALL_SIGNING_NAMESPACE = 'neryth-runtime-acceptance-install';
const NODE_PATH = '/usr/local/libexec/neryth-gate/node';
const TARGET_CONTEXT_PATH = path.join(STATE_ROOT, '04-assemble-target.receipt.json');
const TARGET_CONTEXT_SIGNATURE_PATH = `${TARGET_CONTEXT_PATH}.sig`;
const PREPARED_CONTEXT_PATH = path.join(STATE_ROOT, '03-prepare-target.receipt.json');
const PREPARED_CONTEXT_SIGNATURE_PATH = `${PREPARED_CONTEXT_PATH}.sig`;
const CUTOVER_TRUST_ROOT_PATH = '/etc/neryth/admin-control-plane.allowed_signers';
const CUTOVER_SIGNING_PRINCIPAL = 'neryth-admin-cutover-v1';
const CUTOVER_SIGNING_NAMESPACE = 'neryth-admin-control-plane-cutover';
const GIT_PATH = '/usr/bin/git';
const SSH_KEYGEN_PATH = '/usr/bin/ssh-keygen';
const ENV_PATH = '/usr/bin/env';
const DOCKER_PATH = '/usr/bin/docker';
const BILLING_RECEIPT_PATH = path.join(STATE_ROOT, 'openai-billing-readback.json');
const BILLING_SIGNATURE_PATH = `${BILLING_RECEIPT_PATH}.sig`;
const BILLING_TRUST_ROOT_PATH = '/etc/neryth/openai-billing.allowed_signers';
const BACKUP_RECEIPT_PATH = path.join(STATE_ROOT, 'owner-mac-backup-restore.json');
const BACKUP_SIGNATURE_PATH = `${BACKUP_RECEIPT_PATH}.sig`;
const BACKUP_TRUST_ROOT_PATH = '/etc/neryth/owner-mac-recovery.allowed_signers';
const HEX40 = /^[a-f0-9]{40}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const IMAGE_ID = /^sha256:[a-f0-9]{64}$/;
const IMAGE_DIGEST = /^[a-z0-9][a-z0-9._/-]{0,127}@sha256:[a-f0-9]{64}$/;
const TARGET_DATABASE = /^neryth_(?:cutover|reverse)_(?:rehearsal|final)$/;
const MAX_OBSERVATION_AGE_MS = 2 * 60 * 1000;
const ARTIFACT_FILES = Object.freeze({
  provenance: 'runtime-provenance.evidence.json',
  ai: 'runtime-ai.evidence.json',
  emailStorage: 'runtime-email-storage.evidence.json',
  malware: 'runtime-malware.evidence.json',
  monitor: 'runtime-monitor-zero-incidents.evidence.json',
  backupRestore: 'runtime-backup-restore.evidence.json',
});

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
  invariant(exactKeys(binding, ['platform', 'path', 'realPath', 'sha256', 'bytes', 'mode', 'uid',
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
  spawn = spawnSync, platform = process.platform, afterDestinationPrecheck = () => {} } = {}) {
  const authority = require.main === module
    ? commissionedAtomicMoveAuthority(platform) : atomicMoveAuthorityForPlatform(platform);
  const tool = fs.lstatSync(authority.path);
  invariant(tool.isFile() && !tool.isSymbolicLink() && fs.realpathSync(authority.path) === authority.path
    && tool.uid === 0 && tool.nlink === 1 && (tool.mode & 0o022) === 0 && (tool.mode & 0o111) !== 0,
  'fixed atomic move authority is unsafe');
  invariant(!fs.existsSync(destinationPath), 'atomic no-replace destination is occupied');
  afterDestinationPrecheck({ sourcePath, destinationPath });
  const result = spawn(authority.path, ['-n', sourcePath, destinationPath], {
    shell: false, encoding: 'buffer', timeout: 10000, cwd: '/',
    env: { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' },
  });
  invariant(result && result.status === 0, 'atomic no-replace source preservation failed');
  const sourceExists = fs.existsSync(sourcePath);
  const destinationExists = fs.existsSync(destinationPath);
  invariant(!sourceExists && destinationExists,
    'atomic no-replace move preserved an occupied destination');
  const moved = fs.lstatSync(destinationPath);
  invariant(moved.isFile() && !moved.isSymbolicLink() && moved.uid === expectedUid
    && moved.dev === binding.dev && moved.ino === binding.ino && moved.size === binding.bytes
    && (moved.mode & 0o777) === binding.mode,
  'foreign source entry was preserved instead of journal-owned inode');
  return moved;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));
}

function exactKeys(value, keys) {
  return isPlainObject(value) && Object.keys(value).join('\0') === keys.join('\0');
}

function canonicalBytes(value) {
  invariant(isPlainObject(value), 'canonical JSON root must be an object');
  return Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function wholeSecond(value) {
  invariant(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)
    && Number.isFinite(Date.parse(value)), 'observation timestamp is invalid');
  return Date.parse(value);
}

function validateOpenAIProbe(value, nowMs = Date.now()) {
  invariant(exactKeys(value, ['chat', 'embedding']), 'OpenAI active probe must have exact keys');
  invariant(exactKeys(value.chat, ['provider', 'requestedModel', 'observedModel', 'responseIdSha256', 'completedAt'])
    && value.chat.provider === 'openai' && value.chat.requestedModel === 'gpt-4o-mini'
    && /^gpt-4o-mini(?:-\d{4}-\d{2}-\d{2})?$/.test(value.chat.observedModel || '')
    && HEX64.test(value.chat.responseIdSha256 || ''), 'OpenAI chat probe is invalid');
  invariant(exactKeys(value.embedding,
    ['provider', 'requestedModel', 'observedModel', 'vectorDimensions', 'responseIdSha256', 'completedAt'])
    && value.embedding.provider === 'openai' && value.embedding.requestedModel === 'text-embedding-3-small'
    && value.embedding.observedModel === 'text-embedding-3-small' && value.embedding.vectorDimensions === 1536
    && HEX64.test(value.embedding.responseIdSha256 || ''), 'OpenAI embedding probe is invalid');
  for (const item of [value.chat, value.embedding]) {
    const completed = wholeSecond(item.completedAt);
    invariant(completed <= nowMs + 5000 && nowMs - completed <= MAX_OBSERVATION_AGE_MS,
      'OpenAI active probe is stale or future-dated');
  }
  return value;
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

function validateObservation(value, expectedSha, nowMs = Date.now()) {
  invariant(exactKeys(value, ['schemaVersion', 'kind', 'releaseSha', 'targetDatabase', 'targetContextSha256',
    'observedAt', 'provenance', 'runtimeEnvironment', 'runtimeEnvironmentAfter', 'billing', 'aiProbe', 'malware',
    'monitor', 'backupRestore', 'zeros']),
  'runtime observation must have exact keys');
  invariant(value.schemaVersion === 1 && value.kind === 'neryth-admin-runtime-observation'
    && value.releaseSha === expectedSha, 'runtime observation identity or SHA is invalid');
  invariant(TARGET_DATABASE.test(value.targetDatabase || '') && HEX64.test(value.targetContextSha256 || ''),
    'runtime target database or signed context binding is invalid');
  const observedMs = wholeSecond(value.observedAt);
  invariant(observedMs <= nowMs + 5000 && nowMs - observedMs <= MAX_OBSERVATION_AGE_MS,
    'runtime observation is stale or future-dated');

  const provenance = value.provenance;
  invariant(exactKeys(provenance, ['repoHead', 'repoClean', 'installReceiptSha256', 'backendImageId', 'backendImageDigest',
    'frontendImageId', 'frontendSourceRevision', 'daemonId', 'daemonServerVersion', 'daemonRootDigest',
    'backendImageIdAfter', 'backendImageDigestAfter', 'frontendImageIdAfter',
    'frontendSourceRevisionAfter', 'daemonIdAfter'])
    && provenance.repoHead === expectedSha && provenance.repoClean === true
    && HEX64.test(provenance.installReceiptSha256 || '')
    && IMAGE_ID.test(provenance.backendImageId || '') && IMAGE_DIGEST.test(provenance.backendImageDigest || '')
    && IMAGE_ID.test(provenance.frontendImageId || '') && provenance.frontendSourceRevision === expectedSha
    && /^[A-Za-z0-9._:-]{4,128}$/.test(provenance.daemonId || '')
    && /^\d+\.\d+(?:\.\d+)?(?:[-+._A-Za-z0-9]*)$/.test(provenance.daemonServerVersion || '')
    && HEX64.test(provenance.daemonRootDigest || '')
    && provenance.backendImageIdAfter === provenance.backendImageId
    && provenance.backendImageDigestAfter === provenance.backendImageDigest
    && provenance.frontendImageIdAfter === provenance.frontendImageId
    && provenance.frontendSourceRevisionAfter === provenance.frontendSourceRevision
    && provenance.daemonIdAfter === provenance.daemonId, 'runtime image/daemon provenance drifted or is invalid');

  const environment = value.runtimeEnvironment;
  invariant(exactKeys(environment, ['aiEnabled', 'aiProvider', 'chatModel', 'embeddingModel',
    'embeddingDimensions', 'openaiBaseUrl', 'smtpHost', 'smtpPort', 'smtpSecure', 'sendgridEnabled',
    'sendgridWebhookEnabled', 'storageProvider', 'localStorageProductionEnabled'])
    && environment.aiEnabled === 'true' && environment.aiProvider === 'openai'
    && environment.chatModel === 'gpt-4o-mini' && environment.embeddingModel === 'text-embedding-3-small'
    && environment.embeddingDimensions === '1536' && environment.openaiBaseUrl === ''
    && environment.smtpHost === 'smtp.gmail.com'
    && environment.smtpPort === '587' && environment.smtpSecure === 'false'
    && environment.sendgridEnabled === 'false' && environment.sendgridWebhookEnabled === 'false'
    && environment.storageProvider === 'local' && environment.localStorageProductionEnabled === 'true',
  'runtime environment drifted from the zero-cost production policy');
  invariant(JSON.stringify(value.runtimeEnvironmentAfter) === JSON.stringify(environment),
    'runtime environment changed during observation');

  invariant(exactKeys(value.billing, ['provider', 'accountScope', 'autoRechargeEnabled', 'observedAt', 'captureSha256', 'attestationSha256'])
    && value.billing.provider === 'openai' && value.billing.accountScope === 'authenticated-owner-account'
    && value.billing.autoRechargeEnabled === false && HEX64.test(value.billing.captureSha256 || '')
    && HEX64.test(value.billing.attestationSha256 || '')
    && Math.abs(observedMs - wholeSecond(value.billing.observedAt)) <= MAX_OBSERVATION_AGE_MS,
  'OpenAI authenticated billing readback is invalid or auto-recharge is enabled');
  validateOpenAIProbe(value.aiProbe, observedMs);

  invariant(exactKeys(value.malware, ['containerHealth', 'engineVersion', 'signatureVersion',
    'signatureAgeSeconds', 'safeScanResult', 'eicarScanResult'])
    && value.malware.containerHealth === 'healthy'
    && /^[0-9]+(?:\.[0-9]+){1,3}$/.test(value.malware.engineVersion || '')
    && /^[0-9]+$/.test(value.malware.signatureVersion || '')
    && Number.isSafeInteger(value.malware.signatureAgeSeconds) && value.malware.signatureAgeSeconds >= 0
    && value.malware.signatureAgeSeconds <= 72 * 3600
    && value.malware.safeScanResult === 'OK' && value.malware.eicarScanResult === 'FOUND',
  'ClamAV runtime, signature, safe-file or EICAR evidence is invalid');

  const monitorKeys = ['exactShaAndImages', 'database', 'redis', 'backend', 'worker', 'frontend',
    'queues', 'resources', 'originPolicy', 'backupFresh'];
  invariant(exactKeys(value.monitor, monitorKeys) && monitorKeys.every((key) => value.monitor[key] === true),
    'runtime monitor evidence is incomplete');

  invariant(exactKeys(value.backupRestore, ['backupKind', 'backupManifestSha256', 'manifestSignatureVerified',
    'databaseCiphertextSha256', 'databaseCiphertextVerified', 'uploadsCiphertextSha256',
    'uploadsCiphertextVerified', 'disposableDatabaseCreated', 'disposableDatabaseIdentitySha256',
    'sourceAdminDigest', 'restoredAdminDigest', 'disposableDatabaseDropped', 'restoreLogSha256',
    'attestationSha256'])
    && value.backupRestore.backupKind === 'runtime-acceptance'
    && value.backupRestore.manifestSignatureVerified === true
    && value.backupRestore.databaseCiphertextVerified === true
    && value.backupRestore.uploadsCiphertextVerified === true
    && value.backupRestore.disposableDatabaseCreated === true
    && ['backupManifestSha256', 'databaseCiphertextSha256', 'uploadsCiphertextSha256',
      'disposableDatabaseIdentitySha256', 'sourceAdminDigest', 'restoreLogSha256']
      .every((key) => HEX64.test(value.backupRestore[key] || ''))
    && value.backupRestore.restoredAdminDigest === value.backupRestore.sourceAdminDigest
    && value.backupRestore.disposableDatabaseDropped === true
    && HEX64.test(value.backupRestore.attestationSha256 || ''),
  'signed encrypted backup or disposable restore evidence is invalid');

  const zeroKeys = ['bullRunnable', 'pgbossRunnable', 'redisKeys', 'uploadFiles',
    'providerActiveIncidents', 'providerIncidents', 'providerSignals'];
  invariant(exactKeys(value.zeros, zeroKeys) && zeroKeys.every((key) => value.zeros[key] === 0),
    'queue, upload or provider incident evidence is nonzero');
  rejectSensitive(value);
  return value;
}

function buildArtifacts(observation) {
  const base = { schemaVersion: 1, releaseSha: observation.releaseSha, observedAt: observation.observedAt };
  return {
    provenance: { ...base, kind: 'neryth-admin-runtime-provenance-evidence',
      provenance: observation.provenance, runtimeEnvironment: observation.runtimeEnvironment },
    ai: { ...base, kind: 'neryth-admin-runtime-ai-evidence',
      configuration: { enabled: observation.runtimeEnvironment.aiEnabled, provider: observation.runtimeEnvironment.aiProvider,
        chatModel: observation.runtimeEnvironment.chatModel, embeddingModel: observation.runtimeEnvironment.embeddingModel,
        embeddingDimensions: observation.runtimeEnvironment.embeddingDimensions }, billing: observation.billing,
      activeProbes: observation.aiProbe },
    emailStorage: { ...base, kind: 'neryth-admin-runtime-email-storage-evidence',
      email: { smtpHost: observation.runtimeEnvironment.smtpHost, smtpPort: observation.runtimeEnvironment.smtpPort,
        smtpSecure: observation.runtimeEnvironment.smtpSecure, sendgridEnabled: observation.runtimeEnvironment.sendgridEnabled,
        sendgridWebhookEnabled: observation.runtimeEnvironment.sendgridWebhookEnabled },
      storage: { provider: observation.runtimeEnvironment.storageProvider,
        localProductionEnabled: observation.runtimeEnvironment.localStorageProductionEnabled } },
    malware: { ...base, kind: 'neryth-admin-runtime-malware-evidence', malware: observation.malware },
    monitor: { ...base, kind: 'neryth-admin-runtime-monitor-zero-incidents-evidence',
      monitor: observation.monitor, zeros: observation.zeros },
    backupRestore: { ...base, kind: 'neryth-admin-runtime-backup-restore-evidence', backupRestore: observation.backupRestore },
  };
}

function buildReceipt(observation, artifacts, { artifactPaths = Object.fromEntries(Object.entries(ARTIFACT_FILES)
  .map(([key, filename]) => [key, path.join(STATE_ROOT, filename)])), observerBinding = null,
signaturePath = SIGNATURE_PATH } = {}) {
  const bytes = Object.fromEntries(Object.entries(artifacts).map(([key, value]) => [key, canonicalBytes(value)]));
  const sourceBytes = fs.readFileSync(__filename);
  const observer = observerBinding || { path: OBSERVER_PATH, sourceSha256: sha256(sourceBytes),
    installedSha256: sha256(sourceBytes), bytes: sourceBytes.length };
  invariant(observer.sourceSha256 === observer.installedSha256 && HEX64.test(observer.sourceSha256 || '')
    && observer.path === OBSERVER_PATH && Number.isSafeInteger(observer.bytes) && observer.bytes > 0,
  'installed observer is not byte-identical to exact release source');
  const daemonDigest = sha256(canonicalBytes({ schemaVersion: 1, id: observation.provenance.daemonId,
    serverVersion: observation.provenance.daemonServerVersion,
    dockerRootDigest: observation.provenance.daemonRootDigest }));
  const environmentDigest = sha256(bytes.provenance);
  const runtime = {
    provenance: { backendImageId: observation.provenance.backendImageId,
      backendImageDigest: observation.provenance.backendImageDigest, daemonDigest, environmentDigest },
    ai: { provider: 'openai', chatModel: 'gpt-4o-mini', embeddingModel: 'text-embedding-3-small',
      embeddingDimensions: 1536, autoRechargeEnabled: false, evidenceDigest: sha256(bytes.ai) },
    emailTransport: { invitationTransport: 'gmail-smtp', sendgridEnabled: false,
      sendgridWebhookEnabled: false, evidenceDigest: sha256(bytes.emailStorage) },
    malware: { clamavHealthy: true, signaturesFresh: true, safeFilePassed: true,
      eicarBlocked: true, evidenceDigest: sha256(bytes.malware) },
    monitor: { ...observation.monitor, evidenceDigest: sha256(bytes.monitor) },
    backupRestore: { signedEncrypted: true, disposableRestore: true, adminDigestsMatch: true,
      evidenceDigest: sha256(bytes.backupRestore) },
  };
  const artifactBindings = Object.keys(ARTIFACT_FILES).map((key) => ({ kind: key,
    path: artifactPaths[key], sha256: sha256(bytes[key]), bytes: bytes[key].length }));
  return { schemaVersion: 2, kind: 'neryth-admin-control-plane-runtime-acceptance',
    releaseSha: observation.releaseSha, targetDatabase: observation.targetDatabase,
    targetContextSha256: observation.targetContextSha256, completedAt: observation.observedAt,
    observer, artifacts: artifactBindings, runtime,
    signing: { principal: SIGNING_PRINCIPAL, namespace: SIGNING_NAMESPACE, signaturePath } };
}

function buildSigningRequest(receipt, { receiptPath = RECEIPT_PATH, signaturePath = SIGNATURE_PATH } = {}) {
  invariant(receipt?.schemaVersion === 2 && receipt.kind === 'neryth-admin-control-plane-runtime-acceptance',
    'runtime receipt is invalid for signing request');
  const material = { schemaVersion: 1, kind: 'neryth-admin-runtime-acceptance-signing-request',
    releaseSha: receipt.releaseSha, targetDatabase: receipt.targetDatabase,
    targetContextSha256: receipt.targetContextSha256, receiptPath, signaturePath,
    receiptSha256: sha256(canonicalBytes(receipt)), principal: SIGNING_PRINCIPAL,
    namespace: SIGNING_NAMESPACE, createdAt: receipt.completedAt };
  return { ...material, challengeSha256: sha256(canonicalBytes(material)) };
}

function validateSigningRequest(request, receipt, { receiptPath = RECEIPT_PATH,
  signaturePath = SIGNATURE_PATH } = {}) {
  const expected = buildSigningRequest(receipt, { receiptPath, signaturePath });
  invariant(canonicalBytes(request).equals(canonicalBytes(expected)),
    'runtime signing request or challenge binding is invalid');
  return request;
}

function assertSafeTool(file) {
  invariant(path.isAbsolute(file) && fs.existsSync(file), `fixed tool is missing: ${file}`);
  invariant(fs.realpathSync(file) === file, `fixed tool is symlinked: ${file}`);
  let current = path.parse(file).root;
  for (const component of file.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    const stat = fs.lstatSync(current);
    invariant(!stat.isSymbolicLink() && stat.uid === 0 && (stat.mode & 0o022) === 0,
      `fixed tool or ancestor is not root-owned and immutable: ${current}`);
  }
}

function fixedSpawn(command, argv, options = {}) {
  assertSafeTool(command);
  const result = spawnSync(command, argv, { encoding: 'utf8', shell: false, timeout: options.timeout || 900000,
    maxBuffer: 16 * 1024 * 1024, input: options.input,
    env: { PATH: '/usr/local/libexec/neryth-gate:/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' } });
  invariant(result.status === 0, `${options.label || path.basename(command)} failed`);
  return result.stdout;
}

function repositoryBinding(expectedSha, root) {
  invariant(root === `/srv/neryth-rehearsals/${expectedSha}/source`, 'rehearsal source path is not exact');
  const head = fixedSpawn(GIT_PATH, ['-C', root, 'rev-parse', '--verify', 'HEAD^{commit}'], { label: 'repository HEAD' }).trim();
  const status = fixedSpawn(GIT_PATH, ['-C', root, 'status', '--porcelain=v1', '--untracked-files=all'], { label: 'repository status' });
  invariant(head === expectedSha && status === '', 'runtime acceptance source is not the exact clean release SHA');
  return fixedSpawn(GIT_PATH, ['-C', root, 'rev-parse', '--verify', 'HEAD^{tree}'], { label: 'repository tree' }).trim();
}

function readTrustedFile(file, expectedUid = 0, maxBytes = 4 * 1024 * 1024) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file, 'trusted file path is invalid');
  const stat = fs.lstatSync(file);
  invariant(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.uid === expectedUid
    && (stat.mode & 0o077) === 0 && stat.size > 0 && stat.size <= maxBytes, 'trusted file authority is invalid');
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(descriptor);
    invariant(opened.dev === stat.dev && opened.ino === stat.ino && opened.size === stat.size,
      'trusted file changed while opening');
    return fs.readFileSync(descriptor);
  } finally { fs.closeSync(descriptor); }
}

function readRootImmutableFile(file, expectedUid = 0, maxBytes = 4 * 1024 * 1024) {
  invariant(path.isAbsolute(file) && path.normalize(file) === file, 'root immutable file path is invalid');
  const stat = fs.lstatSync(file);
  invariant(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.uid === expectedUid
    && (stat.mode & 0o022) === 0 && stat.size > 0 && stat.size <= maxBytes,
  'root immutable file authority is invalid');
  const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const opened = fs.fstatSync(descriptor);
    invariant(opened.dev === stat.dev && opened.ino === stat.ino && opened.size === stat.size,
      'root immutable file changed while opening');
    return fs.readFileSync(descriptor);
  } finally { fs.closeSync(descriptor); }
}

function verifyTargetContext({ expectedSha, contextPath = TARGET_CONTEXT_PATH,
  signaturePath = TARGET_CONTEXT_SIGNATURE_PATH, expectedUid = 0, nowMs = Date.now(), spawn = spawnSync }) {
  const bytes = readTrustedFile(contextPath, expectedUid);
  readTrustedFile(signaturePath, expectedUid, 128 * 1024);
  readTrustedFile(CUTOVER_TRUST_ROOT_PATH, expectedUid, 128 * 1024);
  const verified = spawn(SSH_KEYGEN_PATH, ['-Y', 'verify', '-f', CUTOVER_TRUST_ROOT_PATH,
    '-I', CUTOVER_SIGNING_PRINCIPAL, '-n', CUTOVER_SIGNING_NAMESPACE, '-s', signaturePath], {
    input: bytes, encoding: 'utf8', shell: false, timeout: 10000,
    env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' },
  });
  invariant(verified.status === 0, 'signed admin target context verification failed');
  let value;
  try { value = JSON.parse(bytes); } catch { throw new Error('signed admin target context is not JSON'); }
  invariant(canonicalBytes(value).equals(bytes), 'signed admin target context is not canonical');
  invariant(value?.schemaVersion === 1 && value.kind === 'neryth-admin-control-plane-cutover-mode-receipt'
    && value.mode === 'assemble-target' && value.releaseSha === expectedSha
    && TARGET_DATABASE.test(value.targetDatabase || ''), 'signed admin target context identity is invalid');
  const completed = wholeSecond(value.completedAt);
  invariant(completed <= nowMs + 300000 && nowMs - completed <= 24 * 60 * 60 * 1000,
    'signed admin target context is stale or future-dated');
  return { targetDatabase: value.targetDatabase, sha256: sha256(bytes), bytes: bytes.length };
}

function verifyPreparedImageContext({ expectedSha, targetDatabase,
  contextPath = PREPARED_CONTEXT_PATH, signaturePath = PREPARED_CONTEXT_SIGNATURE_PATH,
  trustRootPath = CUTOVER_TRUST_ROOT_PATH, expectedUid = 0, nowMs = Date.now(), spawn = spawnSync } = {}) {
  const bytes = readTrustedFile(contextPath, expectedUid);
  readTrustedFile(signaturePath, expectedUid, 128 * 1024);
  readTrustedFile(trustRootPath, expectedUid, 128 * 1024);
  const verified = spawn(SSH_KEYGEN_PATH, ['-Y', 'verify', '-f', trustRootPath,
    '-I', CUTOVER_SIGNING_PRINCIPAL, '-n', CUTOVER_SIGNING_NAMESPACE, '-s', signaturePath], {
    input: bytes, encoding: 'utf8', shell: false, timeout: 10000,
    env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' },
  });
  invariant(verified.status === 0, 'signed prepare-target context verification failed');
  let value;
  try { value = JSON.parse(bytes); } catch { throw new Error('signed prepare-target context is not JSON'); }
  invariant(canonicalBytes(value).equals(bytes), 'signed prepare-target context is not canonical');
  invariant(exactKeys(value, ['schemaVersion', 'kind', 'mode', 'releaseSha', 'targetDatabase',
    'migrationManifestDigest', 'completedAt', 'schemaDigest', 'migration', 'firstTargetWrite'])
    && value.schemaVersion === 1 && value.kind === 'neryth-admin-control-plane-cutover-mode-receipt'
    && value.mode === 'prepare-target' && value.releaseSha === expectedSha
    && value.targetDatabase === targetDatabase && value.firstTargetWrite === false,
  'signed prepare-target context identity is invalid');
  const completed = wholeSecond(value.completedAt);
  invariant(completed <= nowMs + 300000 && nowMs - completed <= 24 * 60 * 60 * 1000,
    'signed prepare-target context is stale or future-dated');
  invariant(isPlainObject(value.migration) && IMAGE_ID.test(value.migration.backendImageId || '')
    && IMAGE_DIGEST.test(value.migration.backendImageDigest || '')
    && HEX64.test(value.migration.daemonDigest || ''), 'signed prepare-target immutable image is invalid');
  return { backendImageId: value.migration.backendImageId,
    backendImageDigest: value.migration.backendImageDigest, daemonDigest: value.migration.daemonDigest,
    contextSha256: sha256(bytes) };
}

function validateImmutableImage(value, expected) {
  invariant(isPlainObject(value) && value.Id === expected.backendImageId
    && Array.isArray(value.RepoDigests) && value.RepoDigests.includes(expected.backendImageDigest),
  'Docker immutable image RepoDigest does not match signed prepare-target authority');
  return { backendImageId: expected.backendImageId, backendImageDigest: expected.backendImageDigest };
}

function observeImmutableImage(expected) {
  const value = parseDockerJson(['image', 'inspect', expected.backendImageId, '--format', '{{json .}}'],
    'immutable backend image RepoDigest readback');
  return validateImmutableImage(value, expected);
}

function assertTrustedTree(root, expectedUid = 0) {
  const visit = (entry) => {
    const stat = fs.lstatSync(entry);
    invariant(!stat.isSymbolicLink() && stat.uid === expectedUid && (stat.mode & 0o022) === 0,
      `rehearsal source authority is unsafe: ${entry}`);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(entry)) visit(path.join(entry, name));
    } else invariant(stat.isFile() && stat.nlink === 1, `rehearsal source file is not single-link: ${entry}`);
  };
  visit(root);
}

function verifySshSignature({ bytes, signaturePath, trustRootPath, principal, namespace, expectedUid = 0,
  spawn = spawnSync }) {
  readTrustedFile(signaturePath, expectedUid, 128 * 1024);
  readTrustedFile(trustRootPath, expectedUid, 128 * 1024);
  const result = spawn(SSH_KEYGEN_PATH, ['-Y', 'verify', '-f', trustRootPath, '-I', principal,
    '-n', namespace, '-s', signaturePath], { input: bytes, encoding: 'utf8', shell: false, timeout: 10000,
    env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' } });
  invariant(result.status === 0, `${namespace} signature verification failed`);
}

function verifyInstalledRuntimeAuthority({ expectedSha, executablePath = __filename,
  receiptPath = INSTALL_RECEIPT_PATH, signaturePath = INSTALL_SIGNATURE_PATH, expectedUid = 0,
  trustRootPath = INSTALL_TRUST_ROOT_PATH, producerPath = PRODUCER_PATH, observerPath = OBSERVER_PATH,
  sourceRoot = `/srv/neryth-rehearsals/${expectedSha}/source`, repository = repositoryBinding,
  nowMs = Date.now(), spawn = spawnSync } = {}) {
  const bytes = readTrustedFile(receiptPath, expectedUid);
  verifySshSignature({ bytes, signaturePath, trustRootPath,
    principal: INSTALL_SIGNING_PRINCIPAL, namespace: INSTALL_SIGNING_NAMESPACE, expectedUid, spawn });
  let value;
  try { value = JSON.parse(bytes); } catch { throw new Error('runtime install receipt is not JSON'); }
  invariant(canonicalBytes(value).equals(bytes), 'runtime install receipt is not canonical');
  invariant(exactKeys(value, ['schemaVersion', 'kind', 'releaseSha', 'sourceRoot', 'sourceTree',
    'installedAt', 'files']) && value.schemaVersion === 1 && value.kind === 'neryth-runtime-acceptance-install'
    && value.releaseSha === expectedSha && value.sourceRoot === sourceRoot
    && /^[a-f0-9]{40,64}$/.test(value.sourceTree || ''), 'runtime install receipt identity is invalid');
  const installedMs = wholeSecond(value.installedAt);
  invariant(installedMs <= nowMs + 300000 && nowMs - installedMs <= 7 * 24 * 60 * 60 * 1000,
    'runtime install receipt is stale or future-dated');
  const samplerPath = dependenciesSamplerPath(producerPath, observerPath);
  invariant(exactKeys(value.files, ['producer', 'observer', 'sampler'])
    && value.files.producer.path === producerPath && value.files.observer.path === observerPath
    && value.files.sampler.path === samplerPath,
  'runtime installed file layout is invalid');
  assertTrustedTree(value.sourceRoot, expectedUid);
  const sourceTree = repository(expectedSha, value.sourceRoot);
  invariant(sourceTree === value.sourceTree, 'runtime rehearsal source tree drifted');
  const sourcePath = path.join(value.sourceRoot, 'scripts/produce-admin-control-plane-runtime-acceptance.cjs');
  const source = readRootImmutableFile(sourcePath, expectedUid);
  const sourceDigest = sha256(source);
  for (const [kind, installedPath] of [['producer', producerPath], ['observer', observerPath]]) {
    const binding = value.files[kind];
    invariant(exactKeys(binding, ['path', 'sha256', 'bytes']) && binding.path === installedPath
      && binding.sha256 === sourceDigest && binding.bytes === source.length,
    `runtime ${kind} install binding is invalid`);
    const installed = readTrustedFile(installedPath, expectedUid);
    invariant(installed.equals(source), `installed runtime ${kind} bytes drifted`);
  }
  const samplerSource = readRootImmutableFile(path.join(value.sourceRoot,
    'scripts/sample-server-switch-candidate-resources.sh'), expectedUid);
  const samplerBinding = value.files.sampler;
  invariant(exactKeys(samplerBinding, ['path', 'sha256', 'bytes']) && samplerBinding.path === samplerPath
    && samplerBinding.sha256 === sha256(samplerSource) && samplerBinding.bytes === samplerSource.length,
  'runtime sampler install binding is invalid');
  const samplerStat = fs.lstatSync(samplerPath);
  invariant((samplerStat.mode & 0o111) !== 0, 'installed runtime sampler is not executable');
  invariant(readTrustedFile(samplerPath, expectedUid).equals(samplerSource), 'installed runtime sampler bytes drifted');
  invariant([producerPath, observerPath].includes(executablePath)
    && fs.realpathSync(executablePath) === executablePath, 'runtime executable path is not installed authority');
  const selected = executablePath === producerPath ? value.files.producer : value.files.observer;
  invariant(sha256(readTrustedFile(executablePath, expectedUid)) === selected.sha256,
    'currently executing runtime bytes drifted');
  return { receipt: value, receiptSha256: sha256(bytes), sourceSha256: sourceDigest,
    observerBinding: { path: observerPath, sourceSha256: sourceDigest,
      installedSha256: value.files.observer.sha256, bytes: source.length } };
}

function dependenciesSamplerPath(producerPath, observerPath) {
  return producerPath === PRODUCER_PATH && observerPath === OBSERVER_PATH
    ? SAMPLER_PATH : path.join(path.dirname(producerPath), 'sampler.sh');
}

const OWNER_EVIDENCE_BINDING_KEYS = Object.freeze(['path', 'sha256', 'bytes', 'mode', 'dev', 'ino', 'nlink']);

function validateOwnerEvidenceBinding(value, expectedPath) {
  invariant(exactKeys(value, OWNER_EVIDENCE_BINDING_KEYS) && value.path === expectedPath
    && HEX64.test(value.sha256 || '') && Number.isSafeInteger(value.bytes) && value.bytes > 0
    && value.mode === 0o600 && Number.isSafeInteger(value.dev) && value.dev >= 0
    && Number.isSafeInteger(value.ino) && value.ino > 0 && value.nlink === 1,
  'owner evidence file binding is invalid');
  return value;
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
    && sha256(canonicalBytes(value.value)) === value.sha256
    && exactKeys(value.value, ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'mode',
      'derivedRoot', 'state', 'outputs', 'terminalPlanSha256', 'attestation'])
    && value.value.kind === 'neryth-owner-derived-evidence-journal'
    && value.value.releaseSha === releaseSha && value.value.requestNonce === requestNonce
    && value.value.mode === mode && value.value.state === 'terminal'
    && value.value.derivedRoot === `${root}/derived-${releaseSha}-${requestNonce}`
    && HEX64.test(value.value.terminalPlanSha256 || '') && Array.isArray(value.value.outputs)
    && isPlainObject(value.value.attestation)
    && value.value.terminalPlanSha256 === sha256(canonicalBytes(derivedAttestationProjection(receipt)))
    && canonicalBytes(derivedAttestationProjection(value.value.attestation))
      .equals(canonicalBytes(derivedAttestationProjection(receipt)))
    && value.value.outputs.every((output) => exactKeys(output,
      ['kind', 'path', 'sha256', 'bytes', 'mode', 'dev', 'ino', 'nlink', 'state'])
      && output.state === 'published' && output.nlink === 1),
  'terminal owner derived journal binding is invalid');
  const expected = mode === 'billing' ? [receipt.evidenceBundle.capture]
    : [receipt.evidenceBundle.files.disposableDatabaseIdentity, receipt.evidenceBundle.files.restoreLog];
  invariant(value.value.outputs.length === expected.length
    && value.value.outputs.every((output, index) => ['path', 'sha256', 'bytes', 'mode',
      'dev', 'ino', 'nlink'].every((key) => output[key] === expected[index][key])),
  'terminal owner derived journal outputs contradict the signed receipt');
}

function validateExternalEvidenceBundle(value) {
  invariant(HEX64.test(value?.evidenceBundleSha256 || '') && isPlainObject(value?.evidenceBundle)
    && sha256(canonicalBytes(value.evidenceBundle)) === value.evidenceBundleSha256,
  'owner immutable evidence bundle digest is invalid');
  const bundle = value.evidenceBundle;
  if (value.kind === 'neryth-openai-billing-readback') {
    invariant(exactKeys(bundle, ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'observedAt', 'capture',
      'captureValue', 'providerTranscript', 'exportRoot', 'derivedJournal'])
      && bundle.schemaVersion === 1 && bundle.kind === 'neryth-openai-billing-evidence-bundle'
      && bundle.releaseSha === value.releaseSha && bundle.requestNonce === value.requestNonce
      && HEX64.test(bundle.requestNonce || '') && bundle.observedAt === value.observedAt,
    'owner billing evidence bundle identity is invalid');
    validateOwnerEvidenceBinding(bundle.capture,
      `/Users/kaantufan/.neryth/runtime-acceptance/derived-${value.releaseSha}-${value.requestNonce}/openai-billing-capture.json`);
    invariant(path.isAbsolute(bundle.exportRoot || '')
      && path.basename(bundle.exportRoot) === `billing-${value.requestNonce}`,
    'billing export root is not nonce scoped');
    validateDerivedJournalBinding(bundle.derivedJournal, value.releaseSha, value.requestNonce,
      'billing', '/Users/kaantufan/.neryth/runtime-acceptance', value);
    invariant(bundle.capture.sha256 === value.captureSha256
      && exactKeys(bundle.captureValue, ['schemaVersion', 'kind', 'releaseSha', 'observedAt',
        'provider', 'accountScope', 'sessionState', 'settingsSurface', 'autoRechargeState'])
      && bundle.captureValue.schemaVersion === 1
      && bundle.captureValue.kind === 'neryth-authenticated-openai-billing-capture'
      && bundle.captureValue.releaseSha === value.releaseSha
      && bundle.captureValue.observedAt === value.observedAt
      && bundle.captureValue.provider === value.provider
      && bundle.captureValue.accountScope === value.accountScope
      && bundle.captureValue.sessionState === 'authenticated'
      && bundle.captureValue.settingsSurface === value.settingsSurface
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
    'owner billing evidence bundle contradicts the signed receipt');
  } else {
    const root = '/Users/kaantufan/.neryth/runtime-acceptance';
    invariant(value.kind === 'neryth-owner-mac-backup-restore'
      && exactKeys(bundle, ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'observedAt', 'targetDatabase',
        'files', 'manifest', 'disposableDatabaseIdentity', 'restoreLog',
        'restoreDatabaseLifecycle', 'execution', 'exportRoot', 'derivedJournal'])
      && bundle.schemaVersion === 1 && bundle.kind === 'neryth-owner-mac-backup-evidence-bundle'
      && bundle.releaseSha === value.releaseSha && bundle.requestNonce === value.requestNonce
      && HEX64.test(bundle.requestNonce || '') && bundle.observedAt === value.observedAt
      && bundle.targetDatabase === value.targetDatabase
      && exactKeys(bundle.files, ['manifest', 'manifestSignature', 'backupTrustRoot',
        'restoreAuthority', 'pgpass', 'databaseCiphertext', 'uploadsCiphertext',
        'disposableDatabaseIdentity', 'restoreLog', 'restoreDatabaseJournal']),
    'owner backup evidence bundle identity is invalid');
    const paths = { manifest: `${root}/backup-manifest.json`,
      manifestSignature: `${root}/backup-manifest.json.sig`,
      backupTrustRoot: `${root}/backup-manifest.allowed_signers`,
      restoreAuthority: `${root}/restore-authority.json`, pgpass: `${root}/restore.pgpass`,
      databaseCiphertext: `${root}/database.tar.zst.gpg`,
      uploadsCiphertext: `${root}/uploads.tar.zst.gpg`,
      disposableDatabaseIdentity: `${root}/derived-${value.releaseSha}-${value.requestNonce}/disposable-database-identity.json`,
      restoreLog: `${root}/derived-${value.releaseSha}-${value.requestNonce}/restore-log.json`,
      restoreDatabaseJournal: `${root}/derived-${value.releaseSha}-${value.requestNonce}/restore-database-lifecycle.journal.json` };
    for (const [key, expectedPath] of Object.entries(paths)) {
      validateOwnerEvidenceBinding(bundle.files[key], expectedPath);
    }
    invariant(path.isAbsolute(bundle.exportRoot || '')
      && path.basename(bundle.exportRoot) === `recovery-${value.requestNonce}`,
    'backup export root is not nonce scoped');
    validateDerivedJournalBinding(bundle.derivedJournal, value.releaseSha, value.requestNonce,
      'recovery', root, value);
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
      && sha256(canonicalBytes(bundle.restoreDatabaseLifecycle))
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
      && bundle.manifest.releaseSha === value.releaseSha
      && bundle.manifest.targetDatabase === value.targetDatabase
      && bundle.manifest.sourceAdminDigest === value.sourceAdminDigest
      && bundle.manifest.databaseCiphertext.sha256 === value.databaseCiphertextSha256
      && bundle.manifest.uploadsCiphertext.sha256 === value.uploadsCiphertextSha256
      && bundle.disposableDatabaseIdentity.identityDigest
      && bundle.disposableDatabaseIdentity.restoredAdminDigest === value.restoredAdminDigest
      && bundle.restoreLog.releaseSha === value.releaseSha,
    'owner backup evidence bundle contradicts the signed receipt');
  }
  return bundle;
}

function verifyExternalAttestation({ receiptPath, signaturePath, trustRootPath, principal, namespace,
  expectedSha, expectedKind, exactFields, nowMs = Date.now(), expectedUid = 0, spawn = spawnSync }) {
  const bytes = readTrustedFile(receiptPath, expectedUid);
  verifySshSignature({ bytes, signaturePath, trustRootPath, principal, namespace, expectedUid, spawn });
  let value;
  try { value = JSON.parse(bytes); } catch { throw new Error(`${expectedKind} is not JSON`); }
  invariant(canonicalBytes(value).equals(bytes) && exactKeys(value, exactFields)
    && value.schemaVersion === 1 && value.kind === expectedKind && value.releaseSha === expectedSha,
  `${expectedKind} identity is invalid`);
  const observedMs = wholeSecond(value.observedAt);
  invariant(observedMs <= nowMs + 5000 && nowMs - observedMs <= MAX_OBSERVATION_AGE_MS,
    `${expectedKind} is stale or future-dated`);
  validateExternalEvidenceBundle(value);
  return { value, sha256: sha256(bytes) };
}

function parseDockerJson(argv, label) {
  let value;
  try { value = JSON.parse(fixedSpawn(DOCKER_PATH, argv, { label, timeout: 120000 })); }
  catch { throw new Error(`${label} returned invalid evidence`); }
  return value;
}

function oneContainer(service) {
  const ids = fixedSpawn(DOCKER_PATH, ['ps', '--filter', 'label=com.docker.compose.project=neryth',
    '--filter', `label=com.docker.compose.service=${service}`, '--format', '{{.ID}}'],
  { label: `${service} container discovery` }).trim().split(/\s+/).filter(Boolean);
  invariant(ids.length === 1 && /^[a-f0-9]{12,64}$/.test(ids[0]), `${service} container authority is ambiguous`);
  return ids[0];
}

function inspectContainer(id, label) {
  const value = parseDockerJson(['inspect', id], `${label} inspect`);
  invariant(Array.isArray(value) && value.length === 1 && value[0]?.Id?.startsWith(id), `${label} inspect is ambiguous`);
  return value[0];
}

function environmentMap(inspect, label) {
  const output = Object.create(null);
  invariant(Array.isArray(inspect?.Config?.Env), `${label} environment is unavailable`);
  for (const entry of inspect.Config.Env) {
    const separator = entry.indexOf('=');
    invariant(separator > 0, `${label} environment entry is malformed`);
    const key = entry.slice(0, separator);
    invariant(!Object.hasOwn(output, key), `${label} environment contains a duplicate key`);
    output[key] = entry.slice(separator + 1);
  }
  return output;
}

function measuredEnvironment(env) {
  return {
    aiEnabled: env.AI_ENABLED, aiProvider: env.AI_PROVIDER, chatModel: env.OPENAI_CHAT_MODEL,
    embeddingModel: env.OPENAI_EMBEDDING_MODEL, embeddingDimensions: env.EMBEDDING_DIMENSIONS,
    openaiBaseUrl: env.OPENAI_BASE_URL || '',
    smtpHost: env.SMTP_HOST, smtpPort: env.SMTP_PORT, smtpSecure: env.SMTP_SECURE,
    sendgridEnabled: env.SENDGRID_INVITATION_SMTP_ENABLED,
    sendgridWebhookEnabled: env.SENDGRID_EVENT_WEBHOOK_ENABLED,
    storageProvider: env.STORAGE_PROVIDER,
    localStorageProductionEnabled: env.LOCAL_STORAGE_PRODUCTION_ENABLED,
  };
}

function observeOpenAIProvider(backendId, runDockerJson = parseDockerJson) {
  const script = String.raw`const crypto=require('node:crypto');const https=require('node:https');const key=process.env.OPENAI_API_KEY;const hash=x=>crypto.createHash('sha256').update(x).digest('hex');const validRequestId=x=>typeof x==='string'&&x.length>=8&&x.length<=256&&/^[A-Za-z0-9._:-]+$/.test(x);const post=(route,payload)=>new Promise((resolve,reject)=>{if(typeof key!=='string'||key.length<20)return reject(new Error('authority'));const body=Buffer.from(JSON.stringify(payload));const request=https.request({hostname:'api.openai.com',port:443,path:'/v1/'+route,method:'POST',timeout:30000,headers:{authorization:'Bearer '+key,'content-type':'application/json','content-length':body.length}},response=>{const chunks=[];let size=0;response.on('data',chunk=>{size+=chunk.length;if(size>8*1024*1024)request.destroy(new Error('limit'));else chunks.push(chunk)});response.on('end',()=>{if(response.statusCode!==200)return reject(new Error('provider'));const requestId=response.headers['x-request-id'];if(!validRequestId(requestId))return reject(new Error('request-id'));try{resolve({value:JSON.parse(Buffer.concat(chunks).toString('utf8')),requestId})}catch{reject(new Error('json'))}})});request.on('timeout',()=>request.destroy(new Error('timeout')));request.on('error',reject);request.end(body)});const completed=()=>new Date().toISOString().replace(/\.\d{3}Z$/,'Z');(async()=>{const chatResponse=await post('chat/completions',{model:'gpt-4o-mini',messages:[{role:'user',content:'Reply with OK.'}],temperature:0,max_tokens:1});const chat=chatResponse.value;if(typeof chat.id!=='string'||typeof chat.model!=='string'||!Array.isArray(chat.choices)||chat.choices.length<1)throw new Error('chat');const chatAt=completed();const embeddingResponse=await post('embeddings',{model:'text-embedding-3-small',input:'neryth runtime acceptance probe',encoding_format:'float',dimensions:1536});if(typeof embeddingResponse.requestId!=='string')throw new Error('embedding-request-id');const embedding=embeddingResponse.value;if(embedding.model!=='text-embedding-3-small'||!Array.isArray(embedding.data)||!Array.isArray(embedding.data[0]?.embedding)||embedding.data[0].embedding.length!==1536)throw new Error('embedding');process.stdout.write(JSON.stringify({chat:{provider:'openai',requestedModel:'gpt-4o-mini',observedModel:chat.model,responseIdSha256:hash(chatResponse.requestId),completedAt:chatAt},embedding:{provider:'openai',requestedModel:'text-embedding-3-small',observedModel:embedding.model,vectorDimensions:embedding.data[0].embedding.length,responseIdSha256:hash(embeddingResponse.requestId),completedAt:completed()}})+'\n')})().catch(()=>process.exit(1));`;
  return runDockerJson(['exec', backendId, 'node', '-e', script], 'bounded OpenAI chat and embedding probes');
}

function observeContainers(targetDatabase) {
  const ids = Object.fromEntries(['backend', 'worker', 'frontend', 'db', 'redis', 'clamav']
    .map((service) => [service, oneContainer(service)]));
  const inspected = Object.fromEntries(Object.entries(ids).map(([service, id]) =>
    [service, inspectContainer(id, service)]));
  const backendEnv = environmentMap(inspected.backend, 'backend');
  const workerEnv = environmentMap(inspected.worker, 'worker');
  const database = new URL(backendEnv.DATABASE_URL || 'invalid:').pathname.replace(/^\//, '');
  invariant(database === targetDatabase, 'backend runtime database does not match signed target context');
  invariant(backendEnv.NERYTH_RELEASE_SHA && backendEnv.NERYTH_RELEASE_SHA === workerEnv.NERYTH_RELEASE_SHA,
    'backend and worker release markers are missing or differ');
  const selected = measuredEnvironment(backendEnv);
  invariant(JSON.stringify(selected) === JSON.stringify(measuredEnvironment(workerEnv)),
    'backend and worker runtime policy differ');
  for (const [service, item] of Object.entries(inspected)) {
    const health = item.State?.Health?.Status;
    invariant(item.State?.Running === true && (service === 'frontend' ? [undefined, 'healthy'].includes(health) : health === 'healthy'),
      `${service} runtime health is not green`);
  }
  return { ids, inspected, environment: selected, releaseSha: backendEnv.NERYTH_RELEASE_SHA };
}

function observeReleaseImages(inspected, expectedSha, runDockerJson = parseDockerJson) {
  invariant(HEX40.test(expectedSha || ''), 'runtime image release SHA is invalid');
  const observed = {};
  for (const service of ['backend', 'worker', 'frontend']) {
    const imageId = inspected?.[service]?.Image;
    invariant(IMAGE_ID.test(imageId || ''), `${service} running image ID is invalid`);
    const rows = runDockerJson(['image', 'inspect', imageId], `${service} release image inspect`);
    invariant(Array.isArray(rows) && rows.length === 1 && rows[0]?.Id === imageId,
      `${service} release image inspect is ambiguous`);
    const revision = rows[0]?.Config?.Labels?.['org.opencontainers.image.revision'];
    invariant(revision === expectedSha, `${service} image source revision release binding failed`);
    observed[service] = { imageId, sourceRevision: revision };
  }
  return { frontendImageId: observed.frontend.imageId,
    frontendSourceRevision: observed.frontend.sourceRevision };
}

function observeClamav(workerId) {
  const script = String.raw`const net=require('node:net');const call=(b)=>new Promise((r,j)=>{const c=[];const s=net.connect({host:'clamav',port:3310},()=>s.write(b));s.setTimeout(5000,()=>s.destroy(new Error('timeout')));s.on('data',x=>c.push(x));s.on('end',()=>r(Buffer.concat(c).toString('utf8').replace(/\0/g,'')));s.on('error',j)});const stream=b=>{const h=Buffer.alloc(4);h.writeUInt32BE(b.length);return Buffer.concat([Buffer.from('zINSTREAM\0'),h,b,Buffer.alloc(4)])};(async()=>{const v=(await call(Buffer.from('zVERSION\0'))).trim();const safe=await call(stream(Buffer.from('neryth-runtime-safe')));const e=Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');const bad=await call(stream(e));process.stdout.write(JSON.stringify({version:v,safe,bad})+'\n')})().catch(()=>process.exit(1));`;
  const value = parseDockerJson(['exec', workerId, 'node', '-e', script], 'ClamAV active probes');
  const match = /^ClamAV\s+(\d+(?:\.\d+){1,3})\/(\d+)\/([^\r\n]+)$/.exec(value.version || '');
  invariant(match && /OK/.test(value.safe || '') && /FOUND/.test(value.bad || ''), 'ClamAV active probes failed');
  const signatureTime = Date.parse(match[3]);
  invariant(Number.isFinite(signatureTime), 'ClamAV signature timestamp is invalid');
  return { containerHealth: 'healthy', engineVersion: match[1], signatureVersion: match[2],
    signatureAgeSeconds: Math.max(0, Math.floor((Date.now() - signatureTime) / 1000)),
    safeScanResult: 'OK', eicarScanResult: 'FOUND' };
}

function observeQueueAndProviderZeros(backendId) {
  const script = String.raw`const Redis=require('ioredis');const{Client}=require('pg');(async()=>{const r=new Redis({host:process.env.REDIS_HOST,port:Number(process.env.REDIS_PORT),password:process.env.REDIS_PASSWORD,maxRetriesPerRequest:1});const p=new Client({connectionString:process.env.DATABASE_URL});await p.connect();const q=await p.query("select (select count(*)::int from pgboss.job where state in ('created','retry','active')) pgboss, (select count(*)::int from platform_provider_incidents where status in ('ACTIVE','ACKNOWLEDGED')) incidents, (select count(*)::int from platform_provider_states where \"activeIncidentId\" is not null) active, (select count(*)::int from platform_provider_signals) signals");let cursor='0',bull=0,keys=0;do{const x=await r.scan(cursor,'MATCH','bull:*','COUNT','1000');cursor=x[0];for(const k of x[1]){if(/:(wait|active|delayed)$/.test(k)){const t=await r.type(k);const n=t==='list'?await r.llen(k):t==='zset'?await r.zcard(k):0;if(n>0){bull+=n;keys++}}}}while(cursor!=='0');await p.end();r.disconnect();const x=q.rows[0];process.stdout.write(JSON.stringify({bullRunnable:bull,pgbossRunnable:x.pgboss,redisKeys:keys,providerActiveIncidents:x.active,providerIncidents:x.incidents,providerSignals:x.signals})+'\n')})().catch(()=>process.exit(1));`;
  const value = parseDockerJson(['exec', backendId, 'node', '-e', script], 'queue/provider zero probes');
  const uploads = Number(fixedSpawn(DOCKER_PATH, ['exec', backendId, '/bin/sh', '-ec',
    "find /app/uploads -type f -print | wc -l"], { label: 'upload zero probe' }).trim());
  invariant(Number.isSafeInteger(uploads) && uploads >= 0, 'upload zero probe is invalid');
  return { ...value, uploadFiles: uploads };
}

function observeDirectOriginAbort() {
  const script = String.raw`const https=require('node:https');let tls=false,done=false;const end=(ok)=>{if(done)return;done=true;process.exitCode=ok?0:1};const r=https.request({hostname:'app.neryth.com',servername:'app.neryth.com',path:'/api/v1/health',method:'GET',timeout:5000,lookup:(_h,_o,cb)=>cb(null,'127.0.0.1',4)},x=>{x.resume();end(false)});r.on('socket',s=>s.once('secureConnect',()=>{tls=s.authorized}));r.on('timeout',()=>r.destroy(Object.assign(new Error('timeout'),{code:'ETIMEDOUT'})));r.on('error',e=>end(tls&&['ECONNRESET','EPIPE','ECONNABORTED'].includes(e.code)));r.end();`;
  fixedSpawn(NODE_PATH, ['-e', script], { label: 'direct-origin policy probe', timeout: 10000 });
  return true;
}

function measureRuntime(input, dependencies = {}) {
  const nowMs = dependencies.nowMs || Date.now();
  const authority = (dependencies.verifyAuthority || verifyInstalledRuntimeAuthority)({
    expectedSha: input.expectedSha, executablePath: OBSERVER_PATH, nowMs });
  invariant(authority.receiptSha256 === input.installReceiptSha256,
    'observer install receipt binding changed');
  const before = (dependencies.observeContainers || observeContainers)(input.targetDatabase);
  invariant(before.releaseSha === input.expectedSha, 'runtime container release SHA drifted');
  const preparedImage = (dependencies.verifyPreparedImage || verifyPreparedImageContext)({
    expectedSha: input.expectedSha, targetDatabase: input.targetDatabase, nowMs });
  const immutableBefore = (dependencies.observeImmutableImage || observeImmutableImage)(preparedImage);
  const daemon = dependencies.daemon || parseDockerJson(['info', '--format', '{{json .}}'], 'Docker daemon');
  invariant(typeof daemon.ID === 'string' && typeof daemon.ServerVersion === 'string'
    && typeof daemon.DockerRootDir === 'string', 'Docker daemon evidence is incomplete');
  const daemonRootDigest = sha256(Buffer.from(daemon.DockerRootDir));
  const daemonDigest = sha256(canonicalBytes({ schemaVersion: 1, id: daemon.ID,
    serverVersion: daemon.ServerVersion, dockerRootDigest: daemonRootDigest }));
  invariant(daemonDigest === preparedImage.daemonDigest,
    'Docker daemon does not match signed prepare-target authority');
  const imageId = before.inspected.backend.Image;
  invariant(IMAGE_ID.test(imageId || '') && before.inspected.worker.Image === imageId
    && immutableBefore.backendImageId === imageId,
  'backend/worker image identity does not match signed immutable image authority');
  const releaseImagesBefore = (dependencies.observeReleaseImages || observeReleaseImages)(
    before.inspected, input.expectedSha);
  const billing = (dependencies.billing || verifyExternalAttestation)({ receiptPath: BILLING_RECEIPT_PATH,
    signaturePath: BILLING_SIGNATURE_PATH, trustRootPath: BILLING_TRUST_ROOT_PATH,
    principal: 'neryth-openai-billing-readback-v1', namespace: 'neryth-openai-billing-readback',
    expectedSha: input.expectedSha, expectedKind: 'neryth-openai-billing-readback',
    exactFields: ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'observedAt', 'provider', 'accountScope',
      'authenticated', 'settingsSurface', 'autoRechargeEnabled', 'captureSha256',
      'evidenceBundleSha256', 'evidenceBundle'], nowMs });
  invariant(billing.value.provider === 'openai' && billing.value.accountScope === 'authenticated-owner-account'
    && billing.value.authenticated === true && billing.value.settingsSurface === 'billing-overview'
    && billing.value.autoRechargeEnabled === false, 'OpenAI billing authority is not acceptable');
  const rawAIProbe = (dependencies.observeAI || observeOpenAIProvider)(before.ids.backend);
  const backup = (dependencies.backup || verifyExternalAttestation)({ receiptPath: BACKUP_RECEIPT_PATH,
    signaturePath: BACKUP_SIGNATURE_PATH, trustRootPath: BACKUP_TRUST_ROOT_PATH,
    principal: 'neryth-owner-mac-recovery-v1', namespace: 'neryth-owner-mac-recovery',
    expectedSha: input.expectedSha, expectedKind: 'neryth-owner-mac-backup-restore',
    exactFields: ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'observedAt', 'targetDatabase', 'backupKind',
      'backupManifestSha256', 'manifestSignatureVerified', 'databaseCiphertextSha256',
      'databaseCiphertextVerified', 'uploadsCiphertextSha256', 'uploadsCiphertextVerified',
      'disposableDatabaseCreated', 'disposableDatabaseIdentitySha256', 'sourceAdminDigest',
      'restoredAdminDigest', 'disposableDatabaseDropped', 'restoreLogSha256',
      'evidenceBundleSha256', 'evidenceBundle'], nowMs });
  invariant(backup.value.targetDatabase === input.targetDatabase, 'owner-Mac backup restore target drifted');
  const malware = (dependencies.observeClamav || observeClamav)(before.ids.worker);
  const zeros = (dependencies.observeZeros || observeQueueAndProviderZeros)(before.ids.backend);
  const originPolicy = (dependencies.observeOriginPolicy || observeDirectOriginAbort)();
  const after = (dependencies.observeContainers || observeContainers)(input.targetDatabase);
  invariant(after.releaseSha === input.expectedSha, 'runtime container release SHA drifted after observation');
  const releaseImagesAfter = (dependencies.observeReleaseImages || observeReleaseImages)(
    after.inspected, input.expectedSha);
  const immutableAfter = (dependencies.observeImmutableImage || observeImmutableImage)(preparedImage);
  invariant(immutableAfter.backendImageId === immutableBefore.backendImageId
    && immutableAfter.backendImageDigest === immutableBefore.backendImageDigest,
  'immutable backend image RepoDigest changed during observation');
  const daemonAfter = dependencies.daemonAfter || parseDockerJson(['info', '--format', '{{json .}}'], 'Docker daemon after');
  const daemonAfterDigest = sha256(canonicalBytes({ schemaVersion: 1, id: daemonAfter.ID,
    serverVersion: daemonAfter.ServerVersion,
    dockerRootDigest: sha256(Buffer.from(daemonAfter.DockerRootDir || '')) }));
  invariant(daemonAfterDigest === preparedImage.daemonDigest,
    'Docker daemon changed during runtime observation');
  const observedAtMs = dependencies.nowMs || Date.now();
  const observedAt = new Date(observedAtMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const aiProbe = validateOpenAIProbe(rawAIProbe, observedAtMs);
  return { schemaVersion: 1, kind: 'neryth-admin-runtime-observation', releaseSha: input.expectedSha,
    targetDatabase: input.targetDatabase, targetContextSha256: input.targetContextSha256, observedAt,
    provenance: { repoHead: input.expectedSha, repoClean: true,
      installReceiptSha256: authority.receiptSha256, backendImageId: imageId,
      backendImageDigest: immutableBefore.backendImageDigest,
      frontendImageId: releaseImagesBefore.frontendImageId,
      frontendSourceRevision: releaseImagesBefore.frontendSourceRevision, daemonId: daemon.ID,
      daemonServerVersion: daemon.ServerVersion,
      daemonRootDigest, backendImageIdAfter: after.inspected.backend.Image,
      backendImageDigestAfter: immutableAfter.backendImageDigest,
      frontendImageIdAfter: releaseImagesAfter.frontendImageId,
      frontendSourceRevisionAfter: releaseImagesAfter.frontendSourceRevision, daemonIdAfter: daemonAfter.ID },
    runtimeEnvironment: before.environment, runtimeEnvironmentAfter: after.environment,
    billing: { provider: billing.value.provider, accountScope: billing.value.accountScope,
      autoRechargeEnabled: billing.value.autoRechargeEnabled, observedAt: billing.value.observedAt,
      captureSha256: billing.value.captureSha256,
      attestationSha256: billing.sha256 }, aiProbe, malware,
    monitor: { exactShaAndImages: after.inspected.backend.Image === imageId && after.inspected.worker.Image === imageId
      && releaseImagesAfter.frontendImageId === releaseImagesBefore.frontendImageId
      && releaseImagesAfter.frontendSourceRevision === input.expectedSha,
      database: before.inspected.db.State.Health.Status === 'healthy',
      redis: before.inspected.redis.State.Health.Status === 'healthy',
      backend: before.inspected.backend.State.Health.Status === 'healthy',
      worker: before.inspected.worker.State.Health.Status === 'healthy',
      frontend: before.inspected.frontend.State.Running === true,
      queues: zeros.bullRunnable === 0 && zeros.pgbossRunnable === 0,
      resources: Object.values(before.inspected).every((item) => item.RestartCount === 0),
      originPolicy, backupFresh: true },
    backupRestore: { backupKind: backup.value.backupKind,
      backupManifestSha256: backup.value.backupManifestSha256,
      manifestSignatureVerified: backup.value.manifestSignatureVerified,
      databaseCiphertextSha256: backup.value.databaseCiphertextSha256,
      databaseCiphertextVerified: backup.value.databaseCiphertextVerified,
      uploadsCiphertextSha256: backup.value.uploadsCiphertextSha256,
      uploadsCiphertextVerified: backup.value.uploadsCiphertextVerified,
      disposableDatabaseCreated: backup.value.disposableDatabaseCreated,
      disposableDatabaseIdentitySha256: backup.value.disposableDatabaseIdentitySha256,
      sourceAdminDigest: backup.value.sourceAdminDigest, restoredAdminDigest: backup.value.restoredAdminDigest,
      disposableDatabaseDropped: backup.value.disposableDatabaseDropped,
      restoreLogSha256: backup.value.restoreLogSha256, attestationSha256: backup.sha256 }, zeros };
}

function preflightRuntime(expectedSha, dependencies = {}) {
  const nowMs = dependencies.nowMs || Date.now();
  const authority = (dependencies.verifyAuthority || verifyInstalledRuntimeAuthority)({
    expectedSha, executablePath: PRODUCER_PATH, nowMs });
  const target = (dependencies.verifyTarget || verifyTargetContext)({ expectedSha, nowMs });
  const preparedImage = (dependencies.verifyPreparedImage || verifyPreparedImageContext)({
    expectedSha, targetDatabase: target.targetDatabase, nowMs });
  (dependencies.observeImmutableImage || observeImmutableImage)(preparedImage);
  const containers = (dependencies.observeContainers || observeContainers)(target.targetDatabase);
  (dependencies.observeReleaseImages || observeReleaseImages)(containers.inspected, expectedSha);
  const billing = (dependencies.billing || verifyExternalAttestation)({ receiptPath: BILLING_RECEIPT_PATH,
    signaturePath: BILLING_SIGNATURE_PATH, trustRootPath: BILLING_TRUST_ROOT_PATH,
    principal: 'neryth-openai-billing-readback-v1', namespace: 'neryth-openai-billing-readback',
    expectedSha, expectedKind: 'neryth-openai-billing-readback',
    exactFields: ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'observedAt', 'provider', 'accountScope',
      'authenticated', 'settingsSurface', 'autoRechargeEnabled', 'captureSha256',
      'evidenceBundleSha256', 'evidenceBundle'], nowMs });
  invariant(billing.value.provider === 'openai' && billing.value.accountScope === 'authenticated-owner-account'
    && billing.value.authenticated === true && billing.value.settingsSurface === 'billing-overview'
    && billing.value.autoRechargeEnabled === false, 'OpenAI billing authority is not acceptable');
  const backup = (dependencies.backup || verifyExternalAttestation)({ receiptPath: BACKUP_RECEIPT_PATH,
    signaturePath: BACKUP_SIGNATURE_PATH, trustRootPath: BACKUP_TRUST_ROOT_PATH,
    principal: 'neryth-owner-mac-recovery-v1', namespace: 'neryth-owner-mac-recovery',
    expectedSha, expectedKind: 'neryth-owner-mac-backup-restore',
    exactFields: ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'observedAt', 'targetDatabase', 'backupKind',
      'backupManifestSha256', 'manifestSignatureVerified', 'databaseCiphertextSha256',
      'databaseCiphertextVerified', 'uploadsCiphertextSha256', 'uploadsCiphertextVerified',
      'disposableDatabaseCreated', 'disposableDatabaseIdentitySha256', 'sourceAdminDigest',
      'restoredAdminDigest', 'disposableDatabaseDropped', 'restoreLogSha256',
      'evidenceBundleSha256', 'evidenceBundle'], nowMs });
  invariant(backup.value.targetDatabase === target.targetDatabase,
    'owner-Mac backup restore target drifted from signed target context');
  const outputPaths = dependencies.outputPaths || [...Object.values(ARTIFACT_FILES).map((name) => path.join(STATE_ROOT, name)),
    RECEIPT_PATH, SIGNING_REQUEST_PATH, SIGNATURE_PATH];
  for (const file of outputPaths) invariant(!fs.existsSync(file), 'runtime acceptance output collision detected');
  return { authoritySha256: authority.receiptSha256, targetContextSha256: target.sha256 };
}

function collectObservation(expectedSha) {
  const authority = verifyInstalledRuntimeAuthority({ expectedSha, executablePath: PRODUCER_PATH });
  const targetContext = verifyTargetContext({ expectedSha });
  const raw = fixedSpawn(NODE_PATH, [OBSERVER_PATH, '--observe-internal', '--expected-sha', expectedSha,
    '--target-database', targetContext.targetDatabase, '--target-context-sha256', targetContext.sha256,
    '--install-receipt-sha256', authority.receiptSha256],
  { label: 'installed exact-source runtime observer', timeout: 1800000 });
  let value;
  try { value = JSON.parse(raw); } catch { throw new Error('root runtime observer returned invalid JSON'); }
  invariant(canonicalBytes(value).equals(Buffer.from(raw)), 'root runtime observer output is not canonical JSON');
  const after = verifyInstalledRuntimeAuthority({ expectedSha, executablePath: PRODUCER_PATH });
  invariant(after.receiptSha256 === authority.receiptSha256, 'runtime install authority changed during observation');
  invariant(value.targetDatabase === targetContext.targetDatabase
    && value.targetContextSha256 === targetContext.sha256, 'observer did not bind signed admin target context');
  return { observation: validateObservation(value, expectedSha), observerBinding: authority.observerBinding };
}

function assertOutputRoot(outputRoot, expectedUid = 0) {
  invariant(path.isAbsolute(outputRoot) && path.normalize(outputRoot) === outputRoot,
    'runtime output root must be canonical and absolute');
  const stat = fs.lstatSync(outputRoot);
  invariant(stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === expectedUid && (stat.mode & 0o077) === 0,
    'runtime output root must be trusted and owner-only');
}

function writeExclusive(file, bytes, expectedUid = 0, checkpoint = () => {}, label = 'write') {
  assertOutputRoot(path.dirname(file), expectedUid);
  let descriptor;
  try {
    descriptor = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL
      | fs.constants.O_NOFOLLOW, 0o600);
    checkpoint(`${label}:after-open`);
    fs.writeFileSync(descriptor, bytes);
    checkpoint(`${label}:after-write`);
    fs.fsyncSync(descriptor);
    checkpoint(`${label}:after-fsync`);
  } finally { if (descriptor !== undefined) fs.closeSync(descriptor); }
  const stat = fs.lstatSync(file);
  invariant(stat.isFile() && !stat.isSymbolicLink() && stat.uid === expectedUid
    && stat.nlink === 1 && (stat.mode & 0o777) === 0o600, 'runtime evidence publication is unsafe');
  return stat;
}

function fsyncDirectory(directory) {
  const descriptor = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
}

function runtimeJournalPath(outputRoot, requestNonce) {
  invariant(HEX64.test(requestNonce || ''), 'runtime publication nonce must be lowercase 64-hex');
  return path.join(outputRoot, `runtime-acceptance.${requestNonce}.publication-journal.json`);
}

function replaceRuntimeJournal(file, value, expectedUid) {
  const bytes = canonicalBytes(value);
  const temp = `${file}.transition-${value.requestNonce}-${crypto.randomBytes(16).toString('hex')}`;
  writeExclusive(temp, bytes, expectedUid);
  fs.renameSync(temp, file);
  fsyncDirectory(path.dirname(file));
  invariant(readTrustedFile(file, expectedUid).equals(bytes), 'runtime publication journal replace drifted');
}

function readRuntimeJournal(file, expectedUid) {
  const bytes = readTrustedFile(file, expectedUid);
  let value;
  try { value = JSON.parse(bytes); } catch { throw new Error('runtime publication journal is not JSON'); }
  invariant(canonicalBytes(value).equals(bytes)
    && exactKeys(value, ['schemaVersion', 'kind', 'releaseSha', 'requestNonce', 'outputRoot',
      'authoritySha256', 'targetContextSha256', 'phase', 'outputs', 'quarantine'])
    && value.schemaVersion === 1 && value.kind === 'neryth-runtime-acceptance-publication-journal'
    && HEX40.test(value.releaseSha || '') && HEX64.test(value.requestNonce || '')
    && path.isAbsolute(value.outputRoot || '') && HEX64.test(value.authoritySha256 || '')
    && HEX64.test(value.targetContextSha256 || '')
    && ['intent-durable', 'publishing', 'verified', 'recovered'].includes(value.phase)
    && Array.isArray(value.outputs) && value.outputs.length === Object.keys(ARTIFACT_FILES).length + 3
    && Array.isArray(value.quarantine),
  'runtime publication journal binding is invalid');
  for (const output of value.outputs) {
    invariant(exactKeys(output, ['path', 'tempPath', 'sha256', 'bytes', 'mode', 'state',
      'dev', 'ino', 'nlink'])
      && path.dirname(output.path) === value.outputRoot && (output.sha256 === null || HEX64.test(output.sha256))
      && Number.isSafeInteger(output.bytes) && output.bytes >= 0 && output.mode === 0o600
      && ['absent', 'intended', 'staged', 'linked', 'published'].includes(output.state)
      && (output.state === 'absent' ? output.tempPath === null
        : typeof output.tempPath === 'string' && path.dirname(output.tempPath) === value.outputRoot
          && path.basename(output.tempPath).includes(value.requestNonce))
      && (['staged', 'linked', 'published'].includes(output.state)
        ? Number.isSafeInteger(output.dev) && Number.isSafeInteger(output.ino)
          && output.nlink === (output.state === 'linked' ? 2 : 1)
        : output.dev === null && output.ino === null && output.nlink === 0),
    'runtime publication journal output binding is invalid');
  }
  for (const entry of value.quarantine) {
    invariant(exactKeys(entry, ['sourcePath', 'quarantinePath', 'displacedSourcePath', 'sha256', 'bytes', 'mode',
      'dev', 'ino', 'nlink', 'state'])
      && path.dirname(entry.sourcePath) === value.outputRoot
      && path.dirname(entry.quarantinePath) === value.outputRoot
      && path.dirname(entry.displacedSourcePath) === value.outputRoot
      && path.basename(entry.quarantinePath).startsWith(`.runtime-recovery-quarantine-${value.requestNonce}-`)
      && entry.displacedSourcePath === `${entry.quarantinePath}.source-entry`
      && HEX64.test(entry.sha256 || '') && Number.isSafeInteger(entry.bytes) && entry.bytes >= 0
      && entry.mode === 0o600 && Number.isSafeInteger(entry.dev) && Number.isSafeInteger(entry.ino)
      && [1, 2, 3, 4].includes(entry.nlink) && ['intended', 'quarantined'].includes(entry.state),
    'runtime recovery quarantine binding is invalid');
  }
  return value;
}

function recoverRuntimeAcceptance({ expectedSha, outputRoot = STATE_ROOT, expectedUid = 0,
  requestNonce, beforeQuarantineRename = () => {}, afterQuarantineLink = () => {},
  beforeReplaySourceRemoval = () => {}, atomicMove = atomicNoReplaceMove }) {
  assertOutputRoot(outputRoot, expectedUid);
  const journalPath = runtimeJournalPath(outputRoot, requestNonce);
  const journal = readRuntimeJournal(journalPath, expectedUid);
  invariant(journal.releaseSha === expectedSha && journal.requestNonce === requestNonce
    && journal.outputRoot === outputRoot, 'runtime recovery authority changed');
  const assertQuarantine = (entry) => {
    const stat = fs.lstatSync(entry.quarantinePath);
    invariant(stat.isFile() && !stat.isSymbolicLink() && stat.uid === expectedUid
      && stat.dev === entry.dev && stat.ino === entry.ino && stat.size === entry.bytes
      && [entry.nlink, entry.nlink + 1].includes(stat.nlink) && (stat.mode & 0o777) === entry.mode,
    'runtime recovery quarantine contains a foreign inode');
    const descriptor = fs.openSync(entry.quarantinePath,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const opened = fs.fstatSync(descriptor);
      const bytes = fs.readFileSync(descriptor);
      invariant(opened.dev === entry.dev && opened.ino === entry.ino
        && bytes.length === entry.bytes && sha256(bytes) === entry.sha256,
      'runtime recovery quarantine digest or inode changed');
    } finally { fs.closeSync(descriptor); }
  };
  let currentJournal = journal;
  for (let index = 0; index < currentJournal.quarantine.length; index += 1) {
    const entry = currentJournal.quarantine[index];
    const sourceExists = fs.existsSync(entry.sourcePath);
    const quarantineExists = fs.existsSync(entry.quarantinePath);
    if (entry.state === 'intended' && !sourceExists && quarantineExists) {
      assertQuarantine(entry);
      if (fs.existsSync(entry.displacedSourcePath)) {
        const displaced = fs.lstatSync(entry.displacedSourcePath);
        invariant(displaced.dev === entry.dev && displaced.ino === entry.ino,
          'runtime recovery displaced source contains a foreign inode');
      }
      currentJournal = { ...currentJournal, quarantine: currentJournal.quarantine
        .map((item, itemIndex) => itemIndex === index ? { ...item, state: 'quarantined' } : item) };
      replaceRuntimeJournal(journalPath, currentJournal, expectedUid);
    } else if (entry.state === 'intended') {
      if (sourceExists && quarantineExists) {
        assertQuarantine(entry);
        const source = fs.lstatSync(entry.sourcePath);
        const quarantine = fs.lstatSync(entry.quarantinePath);
        invariant(source.isFile() && !source.isSymbolicLink() && source.uid === expectedUid
          && source.dev === entry.dev && source.ino === entry.ino
          && quarantine.dev === source.dev && quarantine.ino === source.ino
          && source.nlink === entry.nlink + 1 && quarantine.nlink === entry.nlink + 1,
        'runtime recovery quarantine intent is occupied by a foreign inode');
        beforeReplaySourceRemoval({ path: entry.sourcePath, quarantinePath: entry.quarantinePath,
          displacedSourcePath: entry.displacedSourcePath, binding: entry });
        atomicMove(entry.sourcePath, entry.displacedSourcePath, entry, { expectedUid });
        fsyncDirectory(outputRoot);
        const completed = fs.lstatSync(entry.quarantinePath);
        currentJournal = { ...currentJournal, quarantine: currentJournal.quarantine
          .map((item, itemIndex) => itemIndex === index
            ? { ...item, nlink: completed.nlink, state: 'quarantined' } : item) };
        replaceRuntimeJournal(journalPath, currentJournal, expectedUid);
      } else {
        invariant(sourceExists && !quarantineExists,
          'runtime recovery quarantine intent has ambiguous source state');
      }
    } else {
      invariant(!sourceExists && quarantineExists,
        'runtime recovery quarantine lifecycle drifted');
      assertQuarantine(entry);
    }
  }
  if (currentJournal.phase === 'recovered') return { status: 'recovered', journalPath };
  invariant(currentJournal.phase !== 'verified', 'verified runtime publication cannot be recovered');
  const alreadyQuarantined = new Set(currentJournal.quarantine
    .filter((entry) => entry.state === 'quarantined').map((entry) => entry.sourcePath));
  const owned = [];
  for (const output of currentJournal.outputs) {
    const finalExists = fs.existsSync(output.path);
    const tempExists = output.tempPath !== null && fs.existsSync(output.tempPath);
    if (alreadyQuarantined.has(output.path)
      || output.tempPath !== null && alreadyQuarantined.has(output.tempPath)) continue;
    if (['absent', 'intended'].includes(output.state)) {
      invariant(!finalExists, 'foreign runtime output appeared before inode ownership was durable');
      continue;
    }
    invariant(output.sha256 !== null && (finalExists || tempExists),
      'journal-owned runtime inode disappeared');
    const observed = [];
    for (const candidate of [output.tempPath, output.path]) {
      if (candidate !== null && alreadyQuarantined.has(candidate)) continue;
      if (candidate === null || !fs.existsSync(candidate)) continue;
      const stat = fs.lstatSync(candidate);
      invariant(stat.isFile() && !stat.isSymbolicLink() && stat.uid === expectedUid
        && stat.dev === output.dev && stat.ino === output.ino && [1, 2].includes(stat.nlink)
        && (stat.mode & 0o777) === output.mode,
      'foreign or same-size replacement occupies a journal-owned runtime output');
      const descriptor = fs.openSync(candidate, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      let bytes;
      try {
        const opened = fs.fstatSync(descriptor);
        invariant(opened.dev === output.dev && opened.ino === output.ino,
          'journal-owned runtime inode raced while opening');
        bytes = fs.readFileSync(descriptor);
      } finally { fs.closeSync(descriptor); }
      invariant(bytes.length === output.bytes && sha256(bytes) === output.sha256,
        'journal-owned runtime inode digest drifted');
      observed.push({ path: candidate, dev: stat.dev, ino: stat.ino });
    }
    if (finalExists && tempExists) {
      invariant(observed.length === 2 && fs.statSync(output.path).nlink === 2
        && fs.statSync(output.tempPath).nlink === 2,
      'journal-owned runtime link transition drifted');
    } else if (output.state === 'published') {
      invariant(finalExists && !tempExists && fs.statSync(output.path).nlink === 1,
        'published runtime inode lifecycle drifted');
    } else if (output.state === 'staged') {
      invariant(tempExists || finalExists, 'staged runtime inode disappeared');
    } else {
      invariant(finalExists, 'linked runtime inode disappeared');
    }
    owned.push(...observed);
  }
  for (const [index, output] of owned.reverse().entries()) {
    if (!fs.existsSync(output.path)) continue;
    const stat = fs.lstatSync(output.path);
    invariant(stat.isFile() && !stat.isSymbolicLink()
      && stat.dev === output.dev && stat.ino === output.ino && [1, 2, 3, 4].includes(stat.nlink),
      'journal-owned runtime output changed before recovery removal');
    const source = currentJournal.outputs.find((entry) => entry.path === output.path
      || entry.tempPath === output.path);
    invariant(source && source.sha256 !== null, 'runtime quarantine source binding is absent');
    const quarantinePath = path.join(outputRoot,
      `.runtime-recovery-quarantine-${requestNonce}-${index}-${path.basename(output.path)}`);
    invariant(!fs.existsSync(quarantinePath) && !fs.lstatSync(outputRoot).isSymbolicLink(),
      'runtime recovery quarantine destination is occupied');
    const intended = { sourcePath: output.path, quarantinePath,
      displacedSourcePath: `${quarantinePath}.source-entry`, sha256: source.sha256,
      bytes: source.bytes, mode: source.mode, dev: source.dev, ino: source.ino,
      nlink: stat.nlink, state: 'intended' };
    currentJournal = { ...currentJournal, quarantine: [...currentJournal.quarantine, intended] };
    replaceRuntimeJournal(journalPath, currentJournal, expectedUid);
    beforeQuarantineRename({ path: output.path, quarantinePath, binding: intended });
    try { fs.linkSync(output.path, quarantinePath); }
    catch (error) {
      throw new Error(`runtime recovery quarantine no-replace move failed: ${error.message}`,
        { cause: error });
    }
    const linkedSource = fs.lstatSync(output.path);
    const linkedDestination = fs.lstatSync(quarantinePath);
    invariant(linkedSource.dev === intended.dev && linkedSource.ino === intended.ino
      && linkedDestination.dev === intended.dev && linkedDestination.ino === intended.ino
      && linkedSource.nlink === intended.nlink + 1
      && linkedDestination.nlink === intended.nlink + 1,
    'runtime recovery quarantine link was replaced by a foreign inode');
    afterQuarantineLink({ path: output.path, quarantinePath, binding: intended });
    atomicMove(output.path, intended.displacedSourcePath, intended, { expectedUid });
    fsyncDirectory(outputRoot);
    const moved = fs.lstatSync(quarantinePath);
    invariant(moved.isFile() && !moved.isSymbolicLink() && moved.uid === expectedUid
      && moved.dev === intended.dev && moved.ino === intended.ino && moved.size === intended.bytes
      && moved.nlink === intended.nlink + 1 && (moved.mode & 0o777) === intended.mode,
    'foreign runtime replacement was preserved in quarantine');
    const movedDescriptor = fs.openSync(quarantinePath,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const opened = fs.fstatSync(movedDescriptor);
      const movedBytes = fs.readFileSync(movedDescriptor);
      invariant(opened.dev === intended.dev && opened.ino === intended.ino
        && movedBytes.length === intended.bytes && sha256(movedBytes) === intended.sha256,
      'foreign runtime replacement was preserved in quarantine');
    } finally { fs.closeSync(movedDescriptor); }
    currentJournal = { ...currentJournal, quarantine: currentJournal.quarantine.map((entry) =>
      entry.quarantinePath === quarantinePath ? { ...entry, nlink: moved.nlink, state: 'quarantined' } : entry) };
    replaceRuntimeJournal(journalPath, currentJournal, expectedUid);
  }
  replaceRuntimeJournal(journalPath, { ...currentJournal, phase: 'recovered' }, expectedUid);
  return { status: 'recovered', journalPath };
}

function produceRuntimeAcceptance({ expectedSha, observation, outputRoot = STATE_ROOT,
  expectedUid = 0, nowMs = Date.now(), observerBinding = null,
  requestNonce = crypto.randomBytes(32).toString('hex'), checkpoint = () => {} }) {
  invariant(HEX40.test(expectedSha || ''), 'expected SHA must be lowercase 40-hex');
  const measured = validateObservation(observation, expectedSha, nowMs);
  assertOutputRoot(outputRoot, expectedUid);
  const artifactPaths = Object.fromEntries(Object.entries(ARTIFACT_FILES)
    .map(([key, filename]) => [key, path.join(outputRoot, filename)]));
  const receiptPath = path.join(outputRoot, path.basename(RECEIPT_PATH));
  const signaturePath = `${receiptPath}.sig`;
  const signingRequestPath = `${receiptPath}.signing-request.json`;
  for (const file of [...Object.values(artifactPaths), receiptPath, signingRequestPath, signaturePath]) {
    invariant(!fs.existsSync(file) && !fs.lstatSync(path.dirname(file)).isSymbolicLink(),
      'runtime acceptance output collision detected before publication');
  }
  const artifacts = buildArtifacts(measured);
  const effectiveObserverBinding = observerBinding || (() => {
    const bytes = fs.readFileSync(__filename);
    return { path: OBSERVER_PATH, sourceSha256: sha256(bytes), installedSha256: sha256(bytes), bytes: bytes.length };
  })();
  const receipt = buildReceipt(measured, artifacts, { artifactPaths,
    observerBinding: effectiveObserverBinding, signaturePath });
  rejectSensitive(receipt);
  const signingRequest = buildSigningRequest(receipt, { receiptPath, signaturePath });
  validateSigningRequest(signingRequest, receipt, { receiptPath, signaturePath });
  const planned = [...Object.entries(artifacts).map(([key, value]) => ({ key, path: artifactPaths[key],
    bytes: canonicalBytes(value), boundary: `after-artifact:${key}` })),
  { key: 'receipt', path: receiptPath, bytes: canonicalBytes(receipt), boundary: 'after-receipt' },
  { key: 'request', path: signingRequestPath, bytes: canonicalBytes(signingRequest), boundary: 'after-request' }];
  const journalPath = runtimeJournalPath(outputRoot, requestNonce);
  invariant(!fs.existsSync(journalPath), 'runtime publication nonce replay requires a fresh nonce');
  let journal = { schemaVersion: 1, kind: 'neryth-runtime-acceptance-publication-journal',
    releaseSha: expectedSha, requestNonce, outputRoot,
    authoritySha256: measured.provenance.installReceiptSha256,
    targetContextSha256: measured.targetContextSha256, phase: 'intent-durable',
    outputs: [...planned.map((item, index) => ({ path: item.path,
      tempPath: path.join(outputRoot, `.runtime-acceptance.${requestNonce}.${index}.${path.basename(item.path)}.stage`),
      sha256: sha256(item.bytes), bytes: item.bytes.length, mode: 0o600,
      state: 'intended', dev: null, ino: null, nlink: 0 })),
    { path: signaturePath, tempPath: null, sha256: null, bytes: 0, mode: 0o600,
      state: 'absent', dev: null, ino: null, nlink: 0 }], quarantine: [] };
  writeExclusive(journalPath, canonicalBytes(journal), expectedUid);
  fsyncDirectory(outputRoot);
  journal = { ...journal, phase: 'publishing' };
  replaceRuntimeJournal(journalPath, journal, expectedUid);
  for (let index = 0; index < planned.length; index += 1) {
    const item = planned[index];
    const tempPath = journal.outputs[index].tempPath;
    const stat = writeExclusive(tempPath, item.bytes, expectedUid, checkpoint,
      `artifact:${item.key}`);
    const outputs = journal.outputs.map((output, outputIndex) => outputIndex === index
      ? { ...output, state: 'staged', dev: stat.dev, ino: stat.ino, nlink: 1 } : output);
    journal = { ...journal, outputs };
    replaceRuntimeJournal(journalPath, journal, expectedUid);
    fs.linkSync(tempPath, item.path);
    fsyncDirectory(outputRoot);
    checkpoint(`artifact:${item.key}:after-link-before-journal`);
    journal = { ...journal, outputs: journal.outputs.map((output, outputIndex) => outputIndex === index
      ? { ...output, state: 'linked', nlink: 2 } : output) };
    replaceRuntimeJournal(journalPath, journal, expectedUid);
    const beforeUnlink = fs.lstatSync(tempPath);
    invariant(beforeUnlink.dev === stat.dev && beforeUnlink.ino === stat.ino && beforeUnlink.nlink === 2,
      'runtime staged inode changed before finalization');
    fs.unlinkSync(tempPath);
    fsyncDirectory(outputRoot);
    checkpoint(`artifact:${item.key}:after-unlink-before-journal`);
    journal = { ...journal, outputs: journal.outputs.map((output, outputIndex) => outputIndex === index
      ? { ...output, state: 'published', nlink: 1 } : output) };
    replaceRuntimeJournal(journalPath, journal, expectedUid);
    checkpoint(item.boundary);
  }
  for (const binding of receipt.artifacts) {
    const live = readTrustedFile(binding.path, expectedUid);
    invariant(live.length === binding.bytes && sha256(live) === binding.sha256,
      'runtime evidence artifact changed after unsigned receipt publication');
  }
  invariant(!fs.existsSync(signaturePath), 'runtime producer must never publish a Hostinger-side signature');
  checkpoint('before-finalizer');
  journal = { ...journal, phase: 'verified' };
  replaceRuntimeJournal(journalPath, journal, expectedUid);
  return { receipt, receiptPath, signaturePath, signingRequest, signingRequestPath, artifactPaths,
    journalPath, requestNonce };
}

function parseCli(argv) {
  if (argv.length === 2 && argv[0] === '--expected-sha' && HEX40.test(argv[1] || '')) {
    return { mode: 'produce', expectedSha: argv[1] };
  }
  if (argv.length === 9 && argv[0] === '--observe-internal' && argv[1] === '--expected-sha'
    && HEX40.test(argv[2] || '') && argv[3] === '--target-database' && TARGET_DATABASE.test(argv[4] || '')
    && argv[5] === '--target-context-sha256' && HEX64.test(argv[6] || '')
    && argv[7] === '--install-receipt-sha256' && HEX64.test(argv[8] || '')) {
    return { mode: 'observe', expectedSha: argv[2], targetDatabase: argv[4],
      targetContextSha256: argv[6], installReceiptSha256: argv[8] };
  }
  if (argv.length === 3 && argv[0] === '--preflight' && argv[1] === '--expected-sha'
    && HEX40.test(argv[2] || '')) return { mode: 'preflight', expectedSha: argv[2] };
  if (argv.length === 3 && argv[0] === '--verify-install' && argv[1] === '--expected-sha'
    && HEX40.test(argv[2] || '')) return { mode: 'verify-install', expectedSha: argv[2] };
  if (argv.length === 5 && argv[0] === '--recover' && argv[1] === '--expected-sha'
    && HEX40.test(argv[2] || '') && argv[3] === '--request-nonce' && HEX64.test(argv[4] || '')) {
    return { mode: 'recover', expectedSha: argv[2], requestNonce: argv[4] };
  }
  throw new Error('Usage: produce-admin-control-plane-runtime-acceptance.cjs --expected-sha FULL_SHA');
}

function main(argv = process.argv.slice(2)) {
  const parsed = parseCli(argv);
  invariant((process.getuid?.() ?? -1) === 0, 'runtime acceptance producer must run as root');
  for (const tool of [GIT_PATH, NODE_PATH, SSH_KEYGEN_PATH, ENV_PATH, DOCKER_PATH]) assertSafeTool(tool);
  if (parsed.mode === 'observe') {
    const observation = measureRuntime(parsed);
    process.stdout.write(canonicalBytes(observation));
    return;
  }
  if (parsed.mode === 'verify-install') {
    verifyInstalledRuntimeAuthority({ expectedSha: parsed.expectedSha, executablePath: PRODUCER_PATH });
    process.stdout.write(`ADMIN_RUNTIME_ACCEPTANCE status=INSTALL_VERIFIED sha=${parsed.expectedSha}\n`);
    return;
  }
  if (parsed.mode === 'preflight') {
    preflightRuntime(parsed.expectedSha);
    process.stdout.write(`ADMIN_RUNTIME_ACCEPTANCE status=PREFLIGHT_PASS sha=${parsed.expectedSha}\n`);
    return;
  }
  if (parsed.mode === 'recover') {
    const recovered = recoverRuntimeAcceptance({ expectedSha: parsed.expectedSha,
      requestNonce: parsed.requestNonce });
    process.stdout.write(`ADMIN_RUNTIME_ACCEPTANCE status=RECOVERED sha=${parsed.expectedSha} journal=${recovered.journalPath}\n`);
    return;
  }
  const collected = collectObservation(parsed.expectedSha);
  produceRuntimeAcceptance({ expectedSha: parsed.expectedSha, ...collected });
  process.stdout.write(`ADMIN_RUNTIME_ACCEPTANCE status=AWAITING_OWNER_SIGNATURE sha=${parsed.expectedSha} receipt=${RECEIPT_PATH} request=${SIGNING_REQUEST_PATH}\n`);
}

if (require.main === module) {
  try { main(); } catch (error) {
    process.stderr.write(`ERROR: ${String(error.message).replace(/[\r\n]/g, ' ')}\n`);
    process.exitCode = 1;
  }
}

module.exports = { ARTIFACT_FILES, BACKUP_RECEIPT_PATH, BACKUP_SIGNATURE_PATH, BACKUP_TRUST_ROOT_PATH,
  BILLING_RECEIPT_PATH, BILLING_SIGNATURE_PATH, BILLING_TRUST_ROOT_PATH,
  INSTALL_RECEIPT_PATH, OBSERVER_PATH, PRODUCER_PATH, SAMPLER_PATH, RECEIPT_PATH, SIGNATURE_PATH,
  SIGNATURE_FINALIZER_PATH, SIGNING_REQUEST_PATH, SIGNING_NAMESPACE, SIGNING_PRINCIPAL, STATE_ROOT,
  TARGET_CONTEXT_PATH, TRUST_ROOT_PATH,
  atomicMoveAuthorityForPlatform, commissionedAtomicMoveAuthority,
  buildArtifacts, buildReceipt, buildSigningRequest, canonicalBytes,
  measureRuntime, observeOpenAIProvider,
  observeReleaseImages, parseCli, preflightRuntime,
  produceRuntimeAcceptance, recoverRuntimeAcceptance, rejectSensitive, runtimeJournalPath, sha256,
  validateImmutableImage, validateObservation,
  validateOpenAIProbe, validateSigningRequest, verifyInstalledRuntimeAuthority, verifyPreparedImageContext, verifyTargetContext };
