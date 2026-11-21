'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const verifier = require('./verify-admin-control-plane-cutover-receipt.cjs');
const runtimeProducer = require('./produce-admin-control-plane-runtime-acceptance.cjs');

const SHA = 'a'.repeat(40);
const H = (char) => char.repeat(64);
const NOW = Date.parse('2026-08-21T10:00:00Z');
const IMAGE_ID = `sha256:${H('d')}`;
const IMAGE_DIGEST = `neryth-app@sha256:${H('e')}`;
const JOURNAL_PATH = '/var/lib/neryth/admin-control-plane-cutover/05-verify-target.ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff.journal.json';
const RUNTIME_ROOT = '/var/lib/neryth/admin-control-plane-cutover';
const RUNTIME_FILES = Object.freeze({
  provenance: 'runtime-provenance.evidence.json',
  ai: 'runtime-ai.evidence.json',
  emailStorage: 'runtime-email-storage.evidence.json',
  malware: 'runtime-malware.evidence.json',
  monitor: 'runtime-monitor-zero-incidents.evidence.json',
  backupRestore: 'runtime-backup-restore.evidence.json',
});
const runtimeBundles = new WeakMap();

test('source database binding distinguishes endpoints rather than requiring different names', () => {
  const hostinger = { host: '127.0.0.1', port: 5432, database: 'neryth' };
  const datahost = { host: '127.0.0.1', port: 15432, database: 'neryth' };
  assert.equal(verifier.validateSourceDatabaseBinding(['neryth', 'neryth'], hostinger, datahost), true);
  assert.throws(() => verifier.validateSourceDatabaseBinding(['neryth', 'neryth'],
    { ...hostinger, host: 'DB.EXAMPLE.COM' },
    { ...datahost, host: 'db.example.com.', port: 5432 }), /source database|endpoint|identity/i);
  const clusters = { hostinger: H('1'), datahost: H('2'), target: H('1') };
  assert.deepEqual(verifier.validateMeasuredClusterIdentities(clusters), clusters);
  assert.throws(() => verifier.validateMeasuredClusterIdentities(
    { ...clusters, datahost: clusters.hostinger }), /independent|cluster|source/i);
});

function privateDir(t) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-admin-signing-')));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function evidence(count, digest) { return { count, setDigest: digest }; }
function cloneValue(value) { return JSON.parse(JSON.stringify(value)); }
function intendedFile(file) {
  return { type: 'file', path: file, sha256: null, bytes: 0, mode: 0o600,
    dev: null, ino: null, nlink: 0, state: 'intended' };
}
function receipt() {
  return {
    schemaVersion: 1,
    kind: 'neryth-admin-control-plane-cutover-receipt',
    releaseSha: SHA,
    mode: 'verify-target',
    completedAt: '2026-08-21T09:59:00Z',
    source: {
      hostinger: {
        identity: 'hostinger-existing-postgresql16-v1', clusterIdentityDigest: H('0'),
        releaseSha: SHA, schemaDigest: H('1'), freezeEvidenceDigest: H('f'),
        adminUsers: evidence(2, H('2')), webauthn: evidence(3, H('3')),
        recoveryCodes: evidence(8, H('4')), adminAuditLogs: evidence(20, H('5')),
        godAuditLogs: evidence(7, H('6')),
      },
      datahostParity: {
        identity: 'datahost-rollback-postgresql16-v1', clusterIdentityDigest: H('1'),
        releaseSha: SHA, schemaDigest: H('7'), freezeEvidenceDigest: H('e'),
        adminUsers: evidence(2, H('2')), webauthn: evidence(3, H('3')),
      },
    },
    target: { identity: 'hostinger-fresh-postgresql16-v1', clusterIdentityDigest: H('2'), databaseName: 'neryth_cutover_final' },
    migration: {
      manifestDigest: H('8'), ledgerDigest: H('9'), rowCount: 70, failedRows: 0,
      rolledBackRows: 0, duplicateRows: 0, extraRows: 0, missingRows: 0,
      secondDeploySchemaDigest: H('a'), secondDeployLedgerDigest: H('9'),
      backendImageId: IMAGE_ID, backendImageDigest: IMAGE_DIGEST, daemonDigest: H('c'),
    },
    database: { digest: H('b') },
    schema: { digest: H('a') },
    extensions: { digest: H('c'), required: ['btree_gist', 'pgcrypto', 'plpgsql', 'vector'] },
    tables: {
      adminUsers: evidence(2, H('2')), webauthn: evidence(3, H('3')),
      recoveryCodes: evidence(8, H('4')), adminAuditLogs: evidence(20, H('5')),
      godAuditLogs: evidence(7, H('6')),
    },
    auditAuthority: {
      source: 'HOSTINGER_EXACT', adminAuditLogs: evidence(20, H('5')),
      godAuditLogs: evidence(7, H('6')), datahostRowsImported: 0,
    },
    orphans: { webauthn: 0, recoveryCodes: 0, adminAuditLogs: 0, godAuditLogs: 0 },
    roles: {
      applicationRole: 'neryth_app', ownerRole: 'postgres', leastPrivilege: true,
      publicSchemaRevoked: true, connectRevoked: true, writersBlocked: true,
      recursiveMembershipSafe: true, noUnexpectedOwnership: true,
      exactAclAllowlist: true, pgbossProvisioned: true, privilegeDigest: H('d'),
    },
    provider: {
      transferRows: 0, stateRows: 1, senderDisabled: true, monitorReady: false,
      activeIncidentRows: 0, incidentRows: 0, signalRows: 0,
    },
    zeros: {
      adminSessionsTotal: 0, adminSessionsActive: 0, companies: 0, users: 0,
      facilities: 0, tenantRows: 0, documents: 0, embeddings: 0,
      ragRows: 0, mobileSequenceRows: 0,
    },
    queues: { bullRunnable: 0, pgbossRunnable: 0, redisEmpty: true },
    uploads: { empty: true, policyDigest: H('e') },
    journal: { phase: 'verified', cleanupStatus: 'VERIFIED', pendingObjects: 0,
      path: JOURNAL_PATH, sha256: H('f'), bytes: 256 },
    runtime: {
      provenance: { backendImageId: IMAGE_ID, backendImageDigest: IMAGE_DIGEST,
        daemonDigest: H('c'), environmentDigest: H('b') },
      ai: { provider: 'openai', chatModel: 'gpt-4o-mini', embeddingModel: 'text-embedding-3-small',
        embeddingDimensions: 1536, autoRechargeEnabled: false, evidenceDigest: H('1') },
      emailTransport: { invitationTransport: 'gmail-smtp', sendgridEnabled: false,
        sendgridWebhookEnabled: false, evidenceDigest: H('2') },
      malware: { clamavHealthy: true, signaturesFresh: true, safeFilePassed: true,
        eicarBlocked: true, evidenceDigest: H('3') },
      monitor: { exactShaAndImages: true, database: true, redis: true, backend: true, worker: true,
        frontend: true, queues: true, resources: true, originPolicy: true, backupFresh: true,
        evidenceDigest: H('4') },
      backupRestore: { signedEncrypted: true, disposableRestore: true, adminDigestsMatch: true,
        evidenceDigest: H('5') },
    },
    firstTargetWrite: {
      state: 'WRITERS_BLOCKED', appConnect: false, activeWriterSessions: 0,
      dnsOnlyRollbackAllowed: true, evidenceDigest: H('0'),
    },
    artifacts: [],
    signing: {
      principal: 'neryth-admin-cutover-v1', namespace: 'neryth-admin-control-plane-cutover',
      signaturePath: '/var/lib/neryth/admin-control-plane-cutover/receipt.json.sig',
    },
  };
}

function attachOwnerEvidenceBundles(billing, backup) {
  const root = '/Users/kaantufan/.neryth/runtime-acceptance'; let ino = 200;
  const derivedAttestationProjection = (receipt) => {
    const projected = cloneValue(receipt);
    delete projected.evidenceBundleSha256;
    delete projected.evidenceBundle.derivedJournal;
    return projected;
  };
  const binding = (name, digest, bytes = 64) => ({ path: `${root}/${name}`, sha256: digest,
    bytes, mode: 0o600, dev: 1, ino: ino += 1, nlink: 1 });
  const journalBinding = (mode, nonce, outputs, attestation) => {
    const derivedRoot = `${root}/derived-${billing.releaseSha}-${nonce}`;
    const value = { schemaVersion: 1, kind: 'neryth-owner-derived-evidence-journal',
      releaseSha: billing.releaseSha, requestNonce: nonce, mode, derivedRoot, state: 'terminal',
      outputs: outputs.map(([kind, output]) => ({ kind, ...output, state: 'published' })),
      terminalPlanSha256: verifier.sha256(verifier.canonicalBytes(
        derivedAttestationProjection(attestation))),
      attestation: derivedAttestationProjection(attestation) };
    const bytes = verifier.canonicalBytes(value);
    return { ...binding(`derived-${billing.releaseSha}-${nonce}/derived-evidence.journal.json`,
      verifier.sha256(bytes), bytes.length), state: 'terminal', value };
  };
  let billingBundle = { schemaVersion: 1, kind: 'neryth-openai-billing-evidence-bundle',
    releaseSha: billing.releaseSha, requestNonce: billing.requestNonce, observedAt: billing.observedAt,
    capture: binding(`derived-${billing.releaseSha}-${billing.requestNonce}/openai-billing-capture.json`, billing.captureSha256),
    captureValue: { schemaVersion: 1, kind: 'neryth-authenticated-openai-billing-capture',
      releaseSha: billing.releaseSha, observedAt: billing.observedAt, provider: 'openai',
      accountScope: 'authenticated-owner-account', sessionState: 'authenticated',
      settingsSurface: 'billing-overview', autoRechargeState: 'disabled' },
    providerTranscript: { schemaVersion: 1, kind: 'neryth-openai-provider-command-transcript',
      command: '/usr/bin/curl', argvSha256: H('1'), responseSha256: H('2'), responseBytes: 128,
      credentialConfigSha256: H('5'), organizationIdSha256: H('3'),
      requestIdSha256: H('4'), status: 0 },
    exportRoot: `${root}/exports/billing-${billing.requestNonce}` };
  billing.evidenceBundle = billingBundle;
  billingBundle = { ...billingBundle, derivedJournal: journalBinding('billing',
    billing.requestNonce, [['billingCapture', billingBundle.capture]], billing) };
  delete billing.evidenceBundle;
  billing.evidenceBundleSha256 = verifier.sha256(verifier.canonicalBytes(billingBundle));
  billing.evidenceBundle = billingBundle;
  const restoreSteps = [['manifest-signature-verified', '/usr/bin/ssh-keygen'],
    ['gpg-secret-key-receipt-measured', '/opt/neryth/bin/gpg'],
    ['database-ciphertext-decrypted', '/opt/neryth/bin/gpg'],
    ['database-archive-verified', '/opt/neryth/bin/pg_restore'],
    ['uploads-ciphertext-decrypted', '/opt/neryth/bin/gpg'],
    ['uploads-archive-verified', '/usr/bin/tar'], ['before-database-create', '/opt/neryth/bin/psql'],
    ['database-created', '/opt/neryth/bin/createdb'],
    ['database-ownership-marker-written', '/opt/neryth/bin/psql'],
    ['database-created-identity-measured', '/opt/neryth/bin/psql'],
    ['database-restored', '/opt/neryth/bin/pg_restore'],
    ['database-identity-measured', '/opt/neryth/bin/psql'],
    ['admin-five-table-aggregate-measured', '/opt/neryth/bin/psql'],
    ['before-database-drop', '/opt/neryth/bin/psql'],
    ['database-dropped', '/opt/neryth/bin/dropdb'],
    ['database-drop-confirmed', '/opt/neryth/bin/psql']]
    .map(([kind, command]) => ({ kind, command, argvSha256: H('1'), status: 0,
      stdinSha256: H('2'), stdoutSha256: H('3'), stdoutBytes: 0, stderrSha256: H('4') }));
  const files = { manifest: binding('backup-manifest.json', backup.backupManifestSha256),
    manifestSignature: binding('backup-manifest.json.sig', H('6')),
    backupTrustRoot: binding('backup-manifest.allowed_signers', H('7')),
    restoreAuthority: binding('restore-authority.json', H('a')),
    pgpass: binding('restore.pgpass', H('b')),
    databaseCiphertext: binding('database.tar.zst.gpg', backup.databaseCiphertextSha256),
    uploadsCiphertext: binding('uploads.tar.zst.gpg', backup.uploadsCiphertextSha256),
    disposableDatabaseIdentity: binding(`derived-${backup.releaseSha}-${backup.requestNonce}/disposable-database-identity.json`,
      backup.disposableDatabaseIdentitySha256),
    restoreLog: binding(`derived-${backup.releaseSha}-${backup.requestNonce}/restore-log.json`, backup.restoreLogSha256),
    restoreDatabaseJournal: null };
  const restoreDatabaseLifecycle = { schemaVersion: 1,
    kind: 'neryth-owner-restore-database-lifecycle', releaseSha: backup.releaseSha,
    requestNonce: backup.requestNonce, clusterSystemIdentifier: '123456789',
    databaseName: `${backup.targetDatabase}_${backup.requestNonce.slice(0, 16)}`,
    databaseOwner: 'neryth_restore',
    ownershipMarker: `neryth-owner-restore:${backup.releaseSha}:${backup.requestNonce}`,
    preexisting: 'absent', databaseOid: 42, state: 'dropped' };
  files.restoreDatabaseJournal = binding(
    `derived-${backup.releaseSha}-${backup.requestNonce}/restore-database-lifecycle.journal.json`,
    verifier.sha256(verifier.canonicalBytes(restoreDatabaseLifecycle)));
  let backupBundle = { schemaVersion: 1, kind: 'neryth-owner-mac-backup-evidence-bundle',
    releaseSha: backup.releaseSha, requestNonce: backup.requestNonce, observedAt: backup.observedAt,
    targetDatabase: backup.targetDatabase, files,
    manifest: { releaseSha: backup.releaseSha, targetDatabase: backup.targetDatabase,
      sourceAdminDigest: backup.sourceAdminDigest,
      databaseCiphertext: { sha256: backup.databaseCiphertextSha256 },
      uploadsCiphertext: { sha256: backup.uploadsCiphertextSha256 } },
    disposableDatabaseIdentity: { identityDigest: backup.disposableDatabaseIdentitySha256,
      restoredAdminDigest: backup.restoredAdminDigest },
    restoreLog: { releaseSha: backup.releaseSha },
    restoreDatabaseLifecycle,
    execution: { schemaVersion: 1, kind: 'neryth-owner-mac-fixed-restore-transcript',
      databaseIdentitySha256: backup.disposableDatabaseIdentitySha256,
      adminAggregateSha256: backup.restoredAdminDigest,
      restoreAuthoritySha256: files.restoreAuthority.sha256, pgpassSha256: files.pgpass.sha256,
      trustRootSha256: files.backupTrustRoot.sha256,
      manifestSignatureSha256: files.manifestSignature.sha256, databaseDropped: true,
      steps: restoreSteps },
    exportRoot: `${root}/exports/recovery-${backup.requestNonce}` };
  backup.evidenceBundle = backupBundle;
  backupBundle = { ...backupBundle, derivedJournal: journalBinding('recovery',
    backup.requestNonce,
    [['disposableDatabaseIdentity', files.disposableDatabaseIdentity],
      ['restoreLog', files.restoreLog]], backup) };
  delete backup.evidenceBundle;
  backup.evidenceBundleSha256 = verifier.sha256(verifier.canonicalBytes(backupBundle));
  backup.evidenceBundle = backupBundle;
}

function runtimeBundle(value) {
  const observedAt = value.completedAt;
  const base = { schemaVersion: 1, releaseSha: value.releaseSha, observedAt };
  const observerBytes = Buffer.from('installed-observer-v1\n');
  const samplerBytes = Buffer.from('#!/bin/sh\nexit 0\n');
  const installValue = {
    schemaVersion: 1, kind: 'neryth-runtime-acceptance-install', releaseSha: value.releaseSha,
    sourceRoot: `/srv/neryth-rehearsals/${value.releaseSha}/source`, sourceTree: value.releaseSha,
    installedAt: observedAt,
    files: {
      producer: { path: verifier.RUNTIME_PRODUCER_PATH, sha256: verifier.sha256(observerBytes), bytes: observerBytes.length },
      observer: { path: verifier.RUNTIME_OBSERVER_PATH, sha256: verifier.sha256(observerBytes), bytes: observerBytes.length },
      sampler: { path: verifier.RUNTIME_SAMPLER_PATH, sha256: verifier.sha256(samplerBytes), bytes: samplerBytes.length },
    },
  };
  const installBytes = verifier.canonicalBytes(installValue);
  const installReceiptSha256 = verifier.sha256(installBytes);
  const billingValue = { schemaVersion: 1, kind: 'neryth-openai-billing-readback',
    releaseSha: value.releaseSha, requestNonce: H('d'), observedAt, provider: 'openai',
    accountScope: 'authenticated-owner-account', authenticated: true,
    settingsSurface: 'billing-overview', autoRechargeEnabled: false, captureSha256: H('1') };
  const backupValue = { schemaVersion: 1, kind: 'neryth-owner-mac-backup-restore',
    releaseSha: value.releaseSha, requestNonce: H('e'), observedAt, targetDatabase: value.target.databaseName,
    backupKind: 'runtime-acceptance', backupManifestSha256: H('1'), manifestSignatureVerified: true,
    databaseCiphertextSha256: H('2'), databaseCiphertextVerified: true,
    uploadsCiphertextSha256: H('3'), uploadsCiphertextVerified: true,
    disposableDatabaseCreated: true, disposableDatabaseIdentitySha256: H('4'),
    sourceAdminDigest: verifier.adminAggregateDigest({ admin_users: value.tables.adminUsers,
      admin_webauthn_credentials: value.tables.webauthn, admin_recovery_codes: value.tables.recoveryCodes,
      admin_audit_logs: value.tables.adminAuditLogs, god_audit_logs: value.tables.godAuditLogs }),
    restoredAdminDigest: '', disposableDatabaseDropped: true, restoreLogSha256: H('5') };
  backupValue.restoredAdminDigest = backupValue.sourceAdminDigest;
  attachOwnerEvidenceBundles(billingValue, backupValue);
  const billingBytes = verifier.canonicalBytes(billingValue);
  const backupBytes = verifier.canonicalBytes(backupValue);
  const evidence = {
    provenance: { ...base, kind: 'neryth-admin-runtime-provenance-evidence',
      provenance: {
        repoHead: value.releaseSha, repoClean: true, installReceiptSha256,
        backendImageId: value.runtime.provenance.backendImageId,
        backendImageDigest: value.runtime.provenance.backendImageDigest,
        frontendImageId: `sha256:${H('f')}`, frontendSourceRevision: value.releaseSha,
        daemonId: 'neryth-daemon-v1', daemonServerVersion: '29.1.3',
        daemonRootDigest: value.runtime.provenance.daemonDigest,
        backendImageIdAfter: value.runtime.provenance.backendImageId,
        backendImageDigestAfter: value.runtime.provenance.backendImageDigest,
        frontendImageIdAfter: `sha256:${H('f')}`, frontendSourceRevisionAfter: value.releaseSha,
        daemonIdAfter: 'neryth-daemon-v1',
      }, runtimeEnvironment: {
        aiEnabled: 'true', aiProvider: 'openai', chatModel: 'gpt-4o-mini',
        embeddingModel: 'text-embedding-3-small', embeddingDimensions: '1536', openaiBaseUrl: '',
        smtpHost: 'smtp.gmail.com', smtpPort: '587', smtpSecure: 'false',
        sendgridEnabled: 'false', sendgridWebhookEnabled: 'false', storageProvider: 'local',
        localStorageProductionEnabled: 'true',
      } },
    ai: { ...base, kind: 'neryth-admin-runtime-ai-evidence',
      configuration: { enabled: 'true', provider: 'openai', chatModel: 'gpt-4o-mini',
        embeddingModel: 'text-embedding-3-small', embeddingDimensions: '1536' },
      billing: { provider: 'openai', accountScope: 'authenticated-owner-account',
        autoRechargeEnabled: false, observedAt, captureSha256: billingValue.captureSha256,
        attestationSha256: verifier.sha256(billingBytes) },
      activeProbes: {
        chat: { provider: 'openai', requestedModel: 'gpt-4o-mini', observedModel: 'gpt-4o-mini-2024-07-18',
          responseIdSha256: H('8'), completedAt: observedAt },
        embedding: { provider: 'openai', requestedModel: 'text-embedding-3-small',
          observedModel: 'text-embedding-3-small', vectorDimensions: 1536,
          responseIdSha256: H('9'), completedAt: observedAt },
      } },
    emailStorage: { ...base, kind: 'neryth-admin-runtime-email-storage-evidence',
      email: { smtpHost: 'smtp.gmail.com', smtpPort: '587', smtpSecure: 'false',
        sendgridEnabled: 'false', sendgridWebhookEnabled: 'false' },
      storage: { provider: 'local', localProductionEnabled: 'true' } },
    malware: { ...base, kind: 'neryth-admin-runtime-malware-evidence',
      malware: { containerHealth: 'healthy', engineVersion: '1.4.3', signatureVersion: '27777',
        signatureAgeSeconds: 120, safeScanResult: 'OK', eicarScanResult: 'FOUND' } },
    monitor: { ...base, kind: 'neryth-admin-runtime-monitor-zero-incidents-evidence',
      monitor: { exactShaAndImages: true, database: true, redis: true, backend: true, worker: true,
        frontend: true, queues: true, resources: true, originPolicy: true, backupFresh: true },
      zeros: { bullRunnable: 0, pgbossRunnable: 0, redisKeys: 0, uploadFiles: 0,
        providerActiveIncidents: 0, providerIncidents: 0, providerSignals: 0 } },
    backupRestore: { ...base, kind: 'neryth-admin-runtime-backup-restore-evidence',
      backupRestore: { backupKind: 'runtime-acceptance',
        backupManifestSha256: backupValue.backupManifestSha256, manifestSignatureVerified: true,
        databaseCiphertextSha256: backupValue.databaseCiphertextSha256,
        databaseCiphertextVerified: true, uploadsCiphertextSha256: backupValue.uploadsCiphertextSha256,
        uploadsCiphertextVerified: true, disposableDatabaseCreated: true,
        disposableDatabaseIdentitySha256: backupValue.disposableDatabaseIdentitySha256,
        sourceAdminDigest: backupValue.sourceAdminDigest, restoredAdminDigest: backupValue.restoredAdminDigest,
        disposableDatabaseDropped: true, restoreLogSha256: backupValue.restoreLogSha256,
        attestationSha256: verifier.sha256(backupBytes) } },
  };
  value.runtime.provenance.daemonDigest = verifier.sha256(verifier.canonicalBytes({ schemaVersion: 1,
    id: evidence.provenance.provenance.daemonId,
    serverVersion: evidence.provenance.provenance.daemonServerVersion,
    dockerRootDigest: evidence.provenance.provenance.daemonRootDigest,
  }));
  value.migration.daemonDigest = value.runtime.provenance.daemonDigest;
  const files = new Map([
    [verifier.RUNTIME_INSTALL_RECEIPT_PATH, installBytes],
    [verifier.RUNTIME_INSTALL_SIGNATURE_PATH, Buffer.from('SSHSIG-INSTALL-V1\n')],
    [verifier.RUNTIME_INSTALL_TRUST_ROOT_PATH,
      Buffer.from('neryth-runtime-acceptance-installer-v1 ssh-ed25519 AAAATEST\n')],
    [verifier.RUNTIME_TRUST_ROOT_PATH,
      Buffer.from('neryth-admin-runtime-acceptance-v1 ssh-ed25519 AAAATEST\n')],
    [verifier.RUNTIME_PRODUCER_PATH, observerBytes],
    [verifier.RUNTIME_OBSERVER_PATH, observerBytes],
    [verifier.RUNTIME_SAMPLER_PATH, samplerBytes],
    [verifier.RUNTIME_BILLING_RECEIPT_PATH, billingBytes],
    [verifier.RUNTIME_BILLING_SIGNATURE_PATH, Buffer.from('SSHSIG-BILLING-V1\n')],
    [verifier.RUNTIME_BILLING_TRUST_ROOT_PATH,
      Buffer.from('neryth-openai-billing-readback-v1 ssh-ed25519 AAAATEST\n')],
    [verifier.RUNTIME_BACKUP_RECEIPT_PATH, backupBytes],
    [verifier.RUNTIME_BACKUP_SIGNATURE_PATH, Buffer.from('SSHSIG-BACKUP-V1\n')],
    [verifier.RUNTIME_BACKUP_TRUST_ROOT_PATH,
      Buffer.from('neryth-owner-mac-recovery-v1 ssh-ed25519 AAAATEST\n')],
  ]);
  const bindings = [];
  for (const [kind, filename] of Object.entries(RUNTIME_FILES)) {
    const file = path.join(RUNTIME_ROOT, filename);
    const bytes = verifier.canonicalBytes(evidence[kind]);
    files.set(file, bytes);
    bindings.push({ kind, path: file, sha256: verifier.sha256(bytes), bytes: bytes.length });
  }
  value.runtime.provenance.environmentDigest = bindings[0].sha256;
  value.runtime.ai.evidenceDigest = bindings[1].sha256;
  value.runtime.emailTransport.evidenceDigest = bindings[2].sha256;
  value.runtime.malware.evidenceDigest = bindings[3].sha256;
  value.runtime.monitor.evidenceDigest = bindings[4].sha256;
  value.runtime.backupRestore.evidenceDigest = bindings[5].sha256;
  const receiptValue = {
    schemaVersion: 2, kind: 'neryth-admin-control-plane-runtime-acceptance',
    releaseSha: value.releaseSha, targetDatabase: value.target.databaseName,
    targetContextSha256: H('7'), completedAt: observedAt,
    observer: { path: '/usr/local/libexec/neryth-gate/neryth-admin-runtime-observer.cjs',
      sourceSha256: verifier.sha256(observerBytes), installedSha256: verifier.sha256(observerBytes), bytes: observerBytes.length },
    artifacts: bindings, runtime: value.runtime,
    signing: { principal: 'neryth-admin-runtime-acceptance-v1', namespace: 'neryth-admin-runtime-acceptance',
      signaturePath: `${RUNTIME_ROOT}/runtime-acceptance.json.sig` },
  };
  const receiptBytes = verifier.canonicalBytes(receiptValue);
  files.set(`${RUNTIME_ROOT}/runtime-acceptance.json`, receiptBytes);
  files.set(`${RUNTIME_ROOT}/runtime-acceptance.json.sig`, Buffer.from('SSHSIG-RUNTIME-V1\n'));
  files.set(receiptValue.observer.path, observerBytes);
  const bundle = { receiptValue, receiptBytes, files, installValue, installBytes,
    billingValue, billingBytes, backupValue, backupBytes };
  runtimeBundles.set(value, bundle);
  return bundle;
}

function runtimeArtifactBytes(value) {
  return (runtimeBundles.get(value) || runtimeBundle(value)).receiptBytes;
}

function producerObservation() {
  const runtime = runtimeBundle(receipt());
  const provenance = JSON.parse(runtime.files.get(runtime.receiptValue.artifacts[0].path)).provenance;
  return {
    schemaVersion: 1, kind: 'neryth-admin-runtime-observation', releaseSha: SHA,
    targetDatabase: 'neryth_cutover_rehearsal', targetContextSha256: H('7'),
    observedAt: '2026-08-21T09:59:00Z', provenance,
    runtimeEnvironment: {
      aiEnabled: 'true', aiProvider: 'openai', chatModel: 'gpt-4o-mini',
      embeddingModel: 'text-embedding-3-small', embeddingDimensions: '1536', openaiBaseUrl: '',
      smtpHost: 'smtp.gmail.com', smtpPort: '587', smtpSecure: 'false',
      sendgridEnabled: 'false', sendgridWebhookEnabled: 'false', storageProvider: 'local',
      localStorageProductionEnabled: 'true',
    },
    runtimeEnvironmentAfter: {
      aiEnabled: 'true', aiProvider: 'openai', chatModel: 'gpt-4o-mini',
      embeddingModel: 'text-embedding-3-small', embeddingDimensions: '1536', openaiBaseUrl: '',
      smtpHost: 'smtp.gmail.com', smtpPort: '587', smtpSecure: 'false',
      sendgridEnabled: 'false', sendgridWebhookEnabled: 'false', storageProvider: 'local',
      localStorageProductionEnabled: 'true',
    },
    billing: { provider: 'openai', accountScope: 'authenticated-owner-account', autoRechargeEnabled: false,
      observedAt: '2026-08-21T09:59:00Z', captureSha256: H('1'), attestationSha256: H('6') },
    aiProbe: {
      chat: { provider: 'openai', requestedModel: 'gpt-4o-mini', observedModel: 'gpt-4o-mini-2024-07-18',
        responseIdSha256: H('8'), completedAt: '2026-08-21T09:59:00Z' },
      embedding: { provider: 'openai', requestedModel: 'text-embedding-3-small',
        observedModel: 'text-embedding-3-small', vectorDimensions: 1536,
        responseIdSha256: H('9'), completedAt: '2026-08-21T09:59:00Z' },
    },
    malware: { containerHealth: 'healthy', engineVersion: '1.4.5', signatureVersion: '28081',
      signatureAgeSeconds: 60, safeScanResult: 'OK', eicarScanResult: 'FOUND' },
    monitor: { exactShaAndImages: true, database: true, redis: true, backend: true, worker: true,
      frontend: true, queues: true, resources: true, originPolicy: true, backupFresh: true },
    backupRestore: { backupKind: 'runtime-acceptance', backupManifestSha256: H('1'),
      manifestSignatureVerified: true, databaseCiphertextSha256: H('2'),
      databaseCiphertextVerified: true, uploadsCiphertextSha256: H('3'), uploadsCiphertextVerified: true,
      disposableDatabaseCreated: true, disposableDatabaseIdentitySha256: H('4'),
      sourceAdminDigest: H('e'), restoredAdminDigest: H('e'),
      disposableDatabaseDropped: true, restoreLogSha256: H('5'), attestationSha256: H('7') },
    zeros: { bullRunnable: 0, pgbossRunnable: 0, redisKeys: 0, uploadFiles: 0,
      providerActiveIncidents: 0, providerIncidents: 0, providerSignals: 0 },
  };
}

function journalArtifactBytes(value) {
  const body = { schemaVersion: 1, kind: 'neryth-admin-control-plane-cutover-journal',
    mode: 'verify-target', releaseSha: value.releaseSha, approvalTokenHash: H('f'),
    phase: value.journal.phase, firstTargetWrite: false,
    ownedObjects: [intendedFile('/var/lib/neryth/admin-control-plane-cutover/05-verify-target.receipt.json')],
    recoveryState: null, cleanupStatus: value.journal.cleanupStatus };
  const bytes = verifier.canonicalBytes(body);
  value.journal.sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  value.journal.bytes = bytes.length;
  return bytes;
}

function bindRuntimeArtifact(value) {
  const bundle = runtimeBundles.get(value) || runtimeBundle(value);
  const bytes = bundle.receiptBytes;
  value.artifacts.push({ kind: 'runtime-acceptance', path: '/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json',
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length });
  const signature = bundle.files.get('/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json.sig');
  value.artifacts.push({ kind: 'runtime-acceptance-signature', path: '/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json.sig',
    sha256: verifier.sha256(signature), bytes: signature.length });
  for (let index = 0; index < bundle.receiptValue.artifacts.length; index += 1) {
    const binding = bundle.receiptValue.artifacts[index];
    value.artifacts.push({ kind: verifier.RUNTIME_ARTIFACT_SPEC[index].receiptKind,
      path: binding.path, sha256: binding.sha256, bytes: binding.bytes });
  }
  const journalBytes = journalArtifactBytes(value);
  value.artifacts.push({ kind: 'verified-journal', path: value.journal.path,
    sha256: value.journal.sha256, bytes: journalBytes.length });
  return value;
}

function validate(value, options = {}) {
  if (!value.artifacts.some((artifact) => artifact.kind === 'runtime-acceptance')) bindRuntimeArtifact(value);
  const bytes = options.bytes || verifier.canonicalBytes(value);
  return verifier.validateReceipt({ receiptBytes: bytes, expectedSha: SHA, nowMs: NOW,
    readArtifact: options.readArtifact || ((file) => {
      const bundle = runtimeBundles.get(value) || runtimeBundle(value);
      if (bundle.files.has(file)) return bundle.files.get(file);
      if (file.endsWith('.journal.json')) return journalArtifactBytes(value);
      throw new Error('unexpected artifact read');
    }) });
}

test('real runtime producer output is directly accepted by the standalone admin verifier contract', () => {
  const measured = runtimeProducer.validateObservation(producerObservation(), SHA, NOW);
  const artifacts = runtimeProducer.buildArtifacts(measured);
  const artifactBytes = new Map();
  for (const [key, filename] of Object.entries(RUNTIME_FILES)) {
    artifactBytes.set(path.join(RUNTIME_ROOT, filename), runtimeProducer.canonicalBytes(artifacts[key]));
  }
  const observerBytes = fs.readFileSync(require.resolve('./produce-admin-control-plane-runtime-acceptance.cjs'));
  const receiptValue = runtimeProducer.buildReceipt(measured, artifacts, {
    observerBinding: { path: verifier.RUNTIME_OBSERVER_PATH,
      sourceSha256: verifier.sha256(observerBytes), installedSha256: verifier.sha256(observerBytes),
      bytes: observerBytes.length },
    signaturePath: verifier.RUNTIME_ACCEPTANCE_SIGNATURE_PATH,
  });
  assert.equal(receiptValue.runtime.provenance.environmentDigest,
    verifier.sha256(artifactBytes.get(path.join(RUNTIME_ROOT, RUNTIME_FILES.provenance))));
  assert.equal(receiptValue.runtime.ai.evidenceDigest,
    verifier.sha256(artifactBytes.get(path.join(RUNTIME_ROOT, RUNTIME_FILES.ai))));
  assert.equal(receiptValue.runtime.emailTransport.evidenceDigest,
    verifier.sha256(artifactBytes.get(path.join(RUNTIME_ROOT, RUNTIME_FILES.emailStorage))));
  assert.equal(receiptValue.runtime.malware.evidenceDigest,
    verifier.sha256(artifactBytes.get(path.join(RUNTIME_ROOT, RUNTIME_FILES.malware))));
  assert.equal(receiptValue.runtime.monitor.evidenceDigest,
    verifier.sha256(artifactBytes.get(path.join(RUNTIME_ROOT, RUNTIME_FILES.monitor))));
  assert.equal(receiptValue.runtime.backupRestore.evidenceDigest,
    verifier.sha256(artifactBytes.get(path.join(RUNTIME_ROOT, RUNTIME_FILES.backupRestore))));
  assert.deepEqual(verifier.validateRuntimeAcceptanceEnvelope(receiptValue, {
    releaseSha: SHA, targetDatabase: measured.targetDatabase, nowMs: NOW,
    readArtifact: (file) => artifactBytes.get(file), readObserver: () => observerBytes,
  }), receiptValue.runtime);

  const wrongOrder = cloneValue(receiptValue);
  wrongOrder.artifacts.reverse();
  assert.throws(() => verifier.validateRuntimeAcceptanceEnvelope(wrongOrder, {
    releaseSha: SHA, targetDatabase: measured.targetDatabase, nowMs: NOW,
    readArtifact: (file) => artifactBytes.get(file), readObserver: () => observerBytes,
  }), /artifact.*binding|incomplete/i);
  const wrongSigning = cloneValue(receiptValue);
  wrongSigning.signing.signaturePath = '/tmp/forged.sig';
  assert.throws(() => verifier.validateRuntimeAcceptanceEnvelope(wrongSigning, {
    releaseSha: SHA, targetDatabase: measured.targetDatabase, nowMs: NOW,
    readArtifact: (file) => artifactBytes.get(file), readObserver: () => observerBytes,
  }), /signing|signature path/i);
});

test('canonical receipt round-trips and binds every admin/provider/zero/queue/upload invariant', () => {
  const value = receipt();
  assert.deepEqual(validate(value), value);
  assert.deepEqual(JSON.parse(verifier.canonicalBytes(value)), value);
});

test('wrong, dirty SHA and migration manifest or ledger drift fail closed', () => {
  for (const mutate of [
    (v) => { v.releaseSha = 'b'.repeat(40); },
    (v) => { v.migration.extraRows = 1; }, (v) => { v.migration.missingRows = 1; },
    (v) => { v.migration.failedRows = 1; },
    (v) => { v.migration.secondDeployLedgerDigest = H('0'); },
    (v) => { v.migration.secondDeploySchemaDigest = H('0'); },
  ]) { const value = receipt(); mutate(value); assert.throws(() => validate(value), /SHA|migration|ledger|schema/i); }
  assert.throws(() => verifier.assertCleanRepositoryEvidence({ head: SHA, status: ' M secret' }, SHA), /dirty/i);
});

test('reordered, extra or missing receipt/table keys and noncanonical bytes are rejected', () => {
  const extra = receipt(); extra.unexpected = true;
  assert.throws(() => validate(extra), /exact key/i);
  const missing = receipt(); delete missing.roles;
  assert.throws(() => validate(missing), /exact key/i);
  const reordered = receipt(); reordered.tables = { webauthn: reordered.tables.webauthn, adminUsers: reordered.tables.adminUsers,
    recoveryCodes: reordered.tables.recoveryCodes, adminAuditLogs: reordered.tables.adminAuditLogs, godAuditLogs: reordered.tables.godAuditLogs };
  assert.throws(() => validate(reordered), /exact key/i);
  const value = receipt();
  assert.throws(() => validate(value, { bytes: Buffer.from(JSON.stringify(value)) }), /canonical/i);
});

test('admin identity/WebAuthn mismatch and recovery/audit union attempts are rejected', () => {
  for (const mutate of [
    (v) => { v.source.datahostParity.adminUsers.setDigest = H('0'); },
    (v) => { v.source.datahostParity.webauthn.count = 4; },
    (v) => { v.tables.recoveryCodes.count = 9; },
    (v) => { v.tables.adminAuditLogs.setDigest = H('0'); },
    (v) => { v.auditAuthority.datahostRowsImported = 1; },
  ]) { const value = receipt(); mutate(value); assert.throws(() => validate(value), /parity|Hostinger|audit|recovery/i); }
});

test('nonzero session/provider/tenant/document/embedding/RAG/mobile evidence is rejected', () => {
  for (const key of Object.keys(receipt().zeros)) {
    const value = receipt(); value.zeros[key] = 1;
    assert.throws(() => validate(value), /zero|session|tenant|document|embedding|RAG|mobile/i, key);
  }
  for (const key of ['transferRows', 'activeIncidentRows', 'incidentRows', 'signalRows']) {
    const value = receipt(); value.provider[key] = 1;
    assert.throws(() => validate(value), /provider/i, key);
  }
  for (const [key, unsafe] of [['stateRows', 0], ['senderDisabled', false], ['monitorReady', true], ['sendgridEnabled', true], ['sendgridWebhookEnabled', true]]) {
    const value = receipt(); value.provider[key] = unsafe;
    assert.throws(() => validate(value), /provider|SendGrid/i, key);
  }
});

test('orphan, recursive role/ownership/ACL, extension, queue and upload mismatches are rejected', () => {
  for (const key of Object.keys(receipt().orphans)) { const value = receipt(); value.orphans[key] = 1; assert.throws(() => validate(value), /orphan/i); }
  for (const key of ['leastPrivilege', 'publicSchemaRevoked', 'connectRevoked', 'writersBlocked',
    'recursiveMembershipSafe', 'noUnexpectedOwnership', 'exactAclAllowlist', 'pgbossProvisioned']) {
    const value = receipt(); value.roles[key] = false; assert.throws(() => validate(value), /role|privilege|pgboss|CONNECT/i);
  }
  for (const mutate of [
    (v) => { v.extensions.required.pop(); }, (v) => { v.queues.bullRunnable = 1; },
    (v) => { v.queues.pgbossRunnable = 1; }, (v) => { v.queues.redisEmpty = false; },
    (v) => { v.uploads.empty = false; },
  ]) { const value = receipt(); mutate(value); assert.throws(() => validate(value), /extension|queue|Redis|upload/i); }
});

test('cleanup and first application-write rollback boundary are fail closed', () => {
  for (const mutate of [
    (v) => { v.journal.cleanupStatus = 'PENDING'; }, (v) => { v.journal.pendingObjects = 1; },
    (v) => { v.journal.phase = 'mutating'; },
    (v) => { v.firstTargetWrite.state = 'WRITE_OBSERVED'; },
    (v) => { v.firstTargetWrite.appConnect = true; },
    (v) => { v.firstTargetWrite.activeWriterSessions = 1; },
    (v) => { v.firstTargetWrite.dnsOnlyRollbackAllowed = false; },
  ]) { const value = receipt(); mutate(value); assert.throws(() => validate(value), /cleanup|write|rollback/i); }
});

test('runtime acceptance rejects AI billing/model, SendGrid, ClamAV, monitor and backup-restore gaps', () => {
  for (const mutate of [
    (v) => { v.runtime.ai.autoRechargeEnabled = true; },
    (v) => { v.runtime.ai.embeddingDimensions = 3072; },
    (v) => { v.runtime.emailTransport.sendgridEnabled = true; },
    (v) => { v.runtime.malware.eicarBlocked = false; },
    (v) => { v.runtime.monitor.originPolicy = false; },
    (v) => { v.runtime.backupRestore.adminDigestsMatch = false; },
    (v) => { v.runtime.provenance.backendImageId = `sha256:${H('0')}`; },
  ]) {
    const value = receipt(); mutate(value);
    assert.throws(() => validate(value), /runtime|AI|email|malware|monitor|backup/i);
  }
});

test('runtime schema v2 binds its separate signer, observer and all six evidence artifacts', () => {
  const value = receipt();
  bindRuntimeArtifact(value);
  assert.deepEqual(validate(value), value);
  const bundle = runtimeBundles.get(value);
  for (const binding of bundle.receiptValue.artifacts) {
    assert.throws(() => validate(value, { readArtifact: (file) => {
      if (file === binding.path) return Buffer.alloc(binding.bytes, 0x78);
      if (bundle.files.has(file)) return bundle.files.get(file);
      if (file.endsWith('.journal.json')) return journalArtifactBytes(value);
      throw new Error('unexpected artifact read');
    } }), /artifact|runtime|digest/i, binding.kind);
  }
  const wrongPrincipal = receipt(); bindRuntimeArtifact(wrongPrincipal);
  const wrongBundle = runtimeBundles.get(wrongPrincipal);
  wrongBundle.receiptValue.signing.principal = 'neryth-admin-cutover-v1';
  assert.throws(() => verifier.validateRuntimeAcceptanceEnvelope(wrongBundle.receiptValue, {
    releaseSha: SHA, targetDatabase: wrongPrincipal.target.databaseName, nowMs: NOW,
    readArtifact: (file) => wrongBundle.files.get(file), readObserver: (file) => wrongBundle.files.get(file),
  }), /runtime.*principal|signing/i);

  for (const mutate of [
    (evidence) => { evidence.activeProbes.embedding.vectorDimensions = 1535; },
    (evidence) => { evidence.activeProbes.chat.observedModel = 'forged-model'; },
    (evidence) => { evidence.billing.autoRechargeEnabled = true; },
  ]) {
    const hostile = receipt(); bindRuntimeArtifact(hostile);
    const hostileBundle = runtimeBundles.get(hostile);
    const binding = hostileBundle.receiptValue.artifacts[1];
    const evidence = JSON.parse(hostileBundle.files.get(binding.path));
    mutate(evidence);
    const bytes = verifier.canonicalBytes(evidence);
    hostileBundle.files.set(binding.path, bytes);
    binding.sha256 = verifier.sha256(bytes);
    binding.bytes = bytes.length;
    hostile.runtime.ai.evidenceDigest = binding.sha256;
    assert.throws(() => verifier.validateRuntimeAcceptanceEnvelope(hostileBundle.receiptValue, {
      releaseSha: SHA, targetDatabase: hostile.target.databaseName, nowMs: NOW,
      readArtifact: (file) => hostileBundle.files.get(file),
      readObserver: (file) => hostileBundle.files.get(file),
    }), /OpenAI|billing|probe/i);
  }

  for (const [artifactIndex, runtimeKey, digestKey, mutate] of [
    [0, 'provenance', 'environmentDigest', (evidence) => { evidence.runtimeEnvironment.storageProvider = 's3'; }],
    [2, 'emailTransport', 'evidenceDigest', (evidence) => { evidence.email.sendgridEnabled = 'true'; }],
    [3, 'malware', 'evidenceDigest', (evidence) => { evidence.malware.safeScanResult = 'ERROR'; }],
    [4, 'monitor', 'evidenceDigest', (evidence) => { evidence.zeros.providerIncidents = 1; }],
    [5, 'backupRestore', 'evidenceDigest', (evidence) => { evidence.backupRestore.disposableDatabaseDropped = false; }],
  ]) {
    const hostile = receipt(); bindRuntimeArtifact(hostile);
    const hostileBundle = runtimeBundles.get(hostile);
    const binding = hostileBundle.receiptValue.artifacts[artifactIndex];
    const evidence = JSON.parse(hostileBundle.files.get(binding.path));
    mutate(evidence);
    const bytes = verifier.canonicalBytes(evidence);
    hostileBundle.files.set(binding.path, bytes);
    binding.sha256 = verifier.sha256(bytes);
    binding.bytes = bytes.length;
    hostile.runtime[runtimeKey][digestKey] = binding.sha256;
    assert.throws(() => verifier.validateRuntimeAcceptanceEnvelope(hostileBundle.receiptValue, {
      releaseSha: SHA, targetDatabase: hostile.target.databaseName, nowMs: NOW,
      readArtifact: (file) => hostileBundle.files.get(file),
      readObserver: (file) => hostileBundle.files.get(file),
    }), /runtime|email|storage|malware|monitor|queue|provider|backup|restore/i);
  }
});

test('receipt rejects PII, secrets, URLs, raw IDs and credential material at any depth', () => {
  const probes = ['owner@example.com', 'postgresql://u:p@db/neryth',
    ['-----BEGIN ', 'PRIVATE KEY-----'].join(''),
    'eyJhbGciOiJIUzI1NiJ9.aaa.bbb', ['sk-proj-', 'not-a-secret'].join('')];
  for (const probe of probes) {
    const value = receipt(); value.source.hostinger.identity = probe;
    assert.throws(() => validate(value), /sensitive|identity/i, probe);
  }
  const field = receipt(); field.provider.passwordHash = H('a');
  assert.throws(() => validate(field), /exact key|forbidden/i);
});

test('artifact hashes are recomputed and same-size tamper is rejected', () => {
  const value = receipt();
  const original = Buffer.from('ciphertext-A');
  bindRuntimeArtifact(value);
  value.artifacts.unshift({ kind: 'hostinger-capture', path: '/var/lib/neryth/admin-control-plane-cutover/cipher.gpg', sha256: crypto.createHash('sha256').update(original).digest('hex'), bytes: original.length });
  const bundle = runtimeBundles.get(value);
  const read = (file) => file.endsWith('cipher.gpg') ? original
    : file.endsWith('.journal.json') ? journalArtifactBytes(value)
      : bundle.files.has(file) ? bundle.files.get(file) : runtimeArtifactBytes(value);
  assert.deepEqual(validate(value, { readArtifact: read }).artifacts, value.artifacts);
  assert.throws(() => validate(value, { readArtifact: (file) => file.endsWith('cipher.gpg') ? Buffer.from('ciphertext-B') : read(file) }), /artifact.*digest/i);
});

test('standalone repository binding recomputes exact clean HEAD and migration manifest', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-admin-repo-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const migration = path.join(root, 'backend/prisma/migrations/20260821000100_one');
  fs.mkdirSync(migration, { recursive: true });
  fs.writeFileSync(path.join(migration, 'migration.sql'), 'SELECT 1;\n');
  const digest = verifier.buildMigrationManifest(root, SHA).digest;
  const execFileSync = (_command, argv) => argv[0] === 'rev-parse' ? `${SHA}\n` : '';
  assert.doesNotThrow(() => verifier.verifyRepositoryBinding({ root, expectedSha: SHA,
    expectedManifestDigest: digest, dependencies: { execFileSync } }));
  assert.throws(() => verifier.verifyRepositoryBinding({ root, expectedSha: SHA,
    expectedManifestDigest: digest, dependencies: { execFileSync: (_command, argv) => argv[0] === 'rev-parse' ? `${SHA}\n` : '?? poisoned-prisma' } }), /dirty|untracked/i);
  fs.writeFileSync(path.join(migration, 'migration.sql'), 'SELECT 2;\n');
  assert.throws(() => verifier.verifyRepositoryBinding({ root, expectedSha: SHA,
    expectedManifestDigest: digest, dependencies: { execFileSync } }), /manifest/i);
});

test('a pending or same-size-tampered journal can never validate a PASS receipt', () => {
  const pending = receipt(); pending.journal.phase = 'mutating'; pending.journal.cleanupStatus = 'PENDING';
  assert.throws(() => validate(pending), /journal|cleanup/i);
  const tampered = receipt(); bindRuntimeArtifact(tampered);
  const bundle = runtimeBundles.get(tampered);
  assert.throws(() => validate(tampered, { readArtifact: (file) => file.endsWith('.journal.json')
    ? Buffer.alloc(tampered.journal.bytes, 0x78)
      : bundle.files.has(file) ? bundle.files.get(file) : runtimeArtifactBytes(tampered) }), /artifact.*digest|journal/i);
});

test('secure reader rejects relative, symlink, hardlink and permissive files', (t) => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-secure-read-'))); fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'receipt'); fs.writeFileSync(file, 'x', { mode: 0o600 });
  assert.equal(verifier.readSecureFile(file, { expectedUid: process.getuid(), maxBytes: 8 }).toString(), 'x');
  assert.throws(() => verifier.readSecureFile('relative', { expectedUid: process.getuid() }), /absolute/i);
  fs.symlinkSync(file, path.join(directory, 'link'));
  assert.throws(() => verifier.readSecureFile(path.join(directory, 'link'), { expectedUid: process.getuid() }), /symlink|regular/i);
  fs.linkSync(file, path.join(directory, 'hard'));
  assert.throws(() => verifier.readSecureFile(file, { expectedUid: process.getuid() }), /single-link/i);
  fs.unlinkSync(path.join(directory, 'hard')); fs.chmodSync(file, 0o644);
  assert.throws(() => verifier.readSecureFile(file, { expectedUid: process.getuid() }), /owner-only/i);
});

test('signer is pinned and caller-selected trust roots are not part of CLI', () => {
  const value = receipt(); value.signing.principal = 'attacker';
  assert.throws(() => validate(value), /principal/i);
  const namespace = receipt(); namespace.signing.namespace = 'other';
  assert.throws(() => validate(namespace), /namespace/i);
  assert.equal(verifier.TRUST_ROOT_PATH, '/etc/neryth/admin-control-plane.allowed_signers');
  assert.throws(() => verifier.parseCli(['--receipt', '/tmp/a', '--expected-sha', SHA, '--trust-root', '/tmp/evil']), /Usage/);
});

test('stale and future receipts are rejected', () => {
  const stale = receipt(); stale.completedAt = '2026-08-19T09:00:00Z';
  assert.throws(() => validate(stale), /stale/i);
  const future = receipt(); future.completedAt = '2026-08-21T10:06:00Z';
  assert.throws(() => validate(future), /future/i);
});

test('signature verifier uses fixed ssh-keygen argv, namespace, principal and minimal environment', () => {
  let observed;
  const result = verifier.verifyDetachedSignature({
    receiptPath: '/fixed/receipt.json', signaturePath: '/fixed/receipt.json.sig',
    spawn: (command, argv, options) => { observed = { command, argv, options }; return { status: 0, stdout: '', stderr: '' }; },
    input: Buffer.from('canonical\n'),
  });
  assert.equal(result, true);
  assert.equal(observed.command, '/usr/bin/ssh-keygen');
  assert.deepEqual(observed.argv, ['-Y', 'verify', '-f', verifier.TRUST_ROOT_PATH, '-I', verifier.SIGNING_PRINCIPAL, '-n', verifier.SIGNING_NAMESPACE, '-s', '/fixed/receipt.json.sig']);
  assert.deepEqual(observed.options.env, verifier.minimalEnvironment());
  assert.equal(observed.options.shell, false);
});

test('runtime verifier uses its separate trust namespace and rebinds signed target context plus evidence', () => {
  const value = receipt(); bindRuntimeArtifact(value);
  const bundle = runtimeBundles.get(value);
  const contextEvidence = {
    admin_users: value.tables.adminUsers,
    admin_webauthn_credentials: value.tables.webauthn,
    admin_recovery_codes: value.tables.recoveryCodes,
    admin_audit_logs: value.tables.adminAuditLogs,
    god_audit_logs: value.tables.godAuditLogs,
  };
  const contextValue = { schemaVersion: 1, kind: 'neryth-admin-control-plane-cutover-mode-receipt',
    mode: 'assemble-target', releaseSha: SHA, targetDatabase: value.target.databaseName,
    completedAt: '2026-08-21T09:58:00Z', evidence: contextEvidence,
    adminAggregateDigest: verifier.adminAggregateDigest(contextEvidence) };
  const contextBytes = verifier.canonicalBytes(contextValue);
  bundle.receiptValue.targetContextSha256 = verifier.sha256(contextBytes);
  bundle.receiptBytes = verifier.canonicalBytes(bundle.receiptValue);
  bundle.files.set(verifier.RUNTIME_ACCEPTANCE_PATH, bundle.receiptBytes);
  const trust = Buffer.from('neryth-admin-runtime-acceptance-v1 ssh-ed25519 AAAATEST\n');
  bundle.files.set(verifier.RUNTIME_TRUST_ROOT_PATH, trust);
  const signatureOptions = [];
  const verified = verifier.verifyRuntimeAcceptanceFiles({ releaseSha: SHA,
    targetDatabase: value.target.databaseName, nowMs: NOW,
    targetContext: { bytes: contextBytes, value: contextValue },
    readFile: (file) => {
      const bytes = bundle.files.get(file);
      if (!bytes) throw new Error(`unexpected runtime file ${file}`);
      return bytes;
    },
    verifySignature: (options) => { signatureOptions.push(options); return true; },
  });
  assert.deepEqual(verified.runtime, value.runtime);
  assert.equal(signatureOptions.length, 4);
  assert.equal(signatureOptions[0].trustRootPath, verifier.RUNTIME_TRUST_ROOT_PATH);
  assert.equal(signatureOptions[0].principal, verifier.RUNTIME_SIGNING_PRINCIPAL);
  assert.equal(signatureOptions[0].namespace, verifier.RUNTIME_SIGNING_NAMESPACE);
  assert.equal(signatureOptions[1].trustRootPath, verifier.RUNTIME_INSTALL_TRUST_ROOT_PATH);
  assert.equal(signatureOptions[1].principal, verifier.RUNTIME_INSTALL_SIGNING_PRINCIPAL);
  assert.equal(signatureOptions[1].namespace, verifier.RUNTIME_INSTALL_SIGNING_NAMESPACE);
  assert.equal(signatureOptions[2].trustRootPath, verifier.RUNTIME_BILLING_TRUST_ROOT_PATH);
  assert.equal(signatureOptions[2].principal, verifier.RUNTIME_BILLING_SIGNING_PRINCIPAL);
  assert.equal(signatureOptions[2].namespace, verifier.RUNTIME_BILLING_SIGNING_NAMESPACE);
  assert.equal(signatureOptions[3].trustRootPath, verifier.RUNTIME_BACKUP_TRUST_ROOT_PATH);
  assert.equal(signatureOptions[3].principal, verifier.RUNTIME_BACKUP_SIGNING_PRINCIPAL);
  assert.equal(signatureOptions[3].namespace, verifier.RUNTIME_BACKUP_SIGNING_NAMESPACE);
  const provenance = JSON.parse(bundle.files.get(bundle.receiptValue.artifacts[0].path)).provenance;
  assert.equal(verifier.sha256(verified.install.bytes), provenance.installReceiptSha256);
  assert.throws(() => verifier.verifyRuntimeAcceptanceFiles({ releaseSha: SHA,
    targetDatabase: value.target.databaseName, nowMs: NOW,
    targetContext: { bytes: Buffer.from(contextBytes).fill(0x78), value: contextValue },
    readFile: (file) => bundle.files.get(file), verifySignature: () => true,
  }), /target context/i);

  for (const mutate of [
    (context) => { context.mode = 'prepare-target'; },
    (context) => { context.completedAt = '2026-08-19T09:00:00Z'; },
    (context) => { delete context.completedAt; },
  ]) {
    const hostileContext = cloneValue(contextValue);
    mutate(hostileContext);
    const hostileBytes = verifier.canonicalBytes(hostileContext);
    bundle.receiptValue.targetContextSha256 = verifier.sha256(hostileBytes);
    bundle.receiptBytes = verifier.canonicalBytes(bundle.receiptValue);
    bundle.files.set(verifier.RUNTIME_ACCEPTANCE_PATH, bundle.receiptBytes);
    assert.throws(() => verifier.verifyRuntimeAcceptanceFiles({ releaseSha: SHA,
      targetDatabase: value.target.databaseName, nowMs: NOW,
      targetContext: { bytes: hostileBytes, value: hostileContext },
      readFile: (file) => bundle.files.get(file), verifySignature: () => true,
    }), /target context|timestamp|stale/i);
  }

  const contradiction = receipt(); bindRuntimeArtifact(contradiction);
  const contradictionBundle = runtimeBundles.get(contradiction);
  const contradictionEvidence = {
    admin_users: contradiction.tables.adminUsers,
    admin_webauthn_credentials: contradiction.tables.webauthn,
    admin_recovery_codes: contradiction.tables.recoveryCodes,
    admin_audit_logs: contradiction.tables.adminAuditLogs,
    god_audit_logs: contradiction.tables.godAuditLogs,
  };
  const contradictionContext = { schemaVersion: 1,
    kind: 'neryth-admin-control-plane-cutover-mode-receipt', mode: 'assemble-target',
    releaseSha: SHA, targetDatabase: contradiction.target.databaseName,
    completedAt: '2026-08-21T09:58:00Z', evidence: contradictionEvidence,
    adminAggregateDigest: verifier.adminAggregateDigest(contradictionEvidence) };
  const contradictionContextBytes = verifier.canonicalBytes(contradictionContext);
  contradictionBundle.receiptValue.targetContextSha256 = verifier.sha256(contradictionContextBytes);
  const backupBinding = contradictionBundle.receiptValue.artifacts[5];
  const backupEvidence = JSON.parse(contradictionBundle.files.get(backupBinding.path));
  backupEvidence.backupRestore.sourceAdminDigest = H('f');
  backupEvidence.backupRestore.restoredAdminDigest = H('f');
  const backupEvidenceBytes = verifier.canonicalBytes(backupEvidence);
  contradictionBundle.files.set(backupBinding.path, backupEvidenceBytes);
  backupBinding.sha256 = verifier.sha256(backupEvidenceBytes);
  backupBinding.bytes = backupEvidenceBytes.length;
  contradiction.runtime.backupRestore.evidenceDigest = backupBinding.sha256;
  contradictionBundle.receiptBytes = verifier.canonicalBytes(contradictionBundle.receiptValue);
  contradictionBundle.files.set(verifier.RUNTIME_ACCEPTANCE_PATH, contradictionBundle.receiptBytes);
  assert.throws(() => verifier.verifyRuntimeAcceptanceFiles({ releaseSha: SHA,
    targetDatabase: contradiction.target.databaseName, nowMs: NOW,
    targetContext: { bytes: contradictionContextBytes, value: contradictionContext },
    readFile: (file) => contradictionBundle.files.get(file), verifySignature: () => true,
  }), /contradicts.*restore|backup evidence/i);
});

test('runtime install receipt binds the signed exact-source producer, observer and sampler bytes', () => {
  const value = receipt(); bindRuntimeArtifact(value);
  const bundle = runtimeBundles.get(value);
  const expectedReceiptSha256 = verifier.sha256(bundle.installBytes);
  const calls = [];
  const verified = verifier.verifyRuntimeInstallReceipt({ releaseSha: SHA, expectedReceiptSha256,
    nowMs: NOW, readFile: (file) => bundle.files.get(file),
    verifySignature: (options) => { calls.push(options); return true; } });
  assert.equal(verified.value.sourceRoot, `/srv/neryth-rehearsals/${SHA}/source`);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].principal, verifier.RUNTIME_INSTALL_SIGNING_PRINCIPAL);

  const tampered = new Map(bundle.files);
  tampered.set(verifier.RUNTIME_SAMPLER_PATH, Buffer.from('#!/bin/sh\nexit 1\n'));
  assert.throws(() => verifier.verifyRuntimeInstallReceipt({ releaseSha: SHA, expectedReceiptSha256,
    nowMs: NOW, readFile: (file) => tampered.get(file), verifySignature: () => true }), /sampler.*drift/i);
  assert.throws(() => verifier.verifyRuntimeInstallReceipt({ releaseSha: SHA,
    expectedReceiptSha256: H('0'), nowMs: NOW, readFile: (file) => bundle.files.get(file),
    verifySignature: () => true }), /measured provenance/i);

  const wrongPath = cloneValue(bundle.installValue);
  wrongPath.files.observer.path = '/usr/local/libexec/neryth-gate/attacker.cjs';
  const wrongBytes = verifier.canonicalBytes(wrongPath);
  const wrongFiles = new Map(bundle.files);
  wrongFiles.set(verifier.RUNTIME_INSTALL_RECEIPT_PATH, wrongBytes);
  assert.throws(() => verifier.verifyRuntimeInstallReceipt({ releaseSha: SHA,
    expectedReceiptSha256: verifier.sha256(wrongBytes), nowMs: NOW,
    readFile: (file) => wrongFiles.get(file), verifySignature: () => true }), /installed observer binding/i);
  assert.throws(() => verifier.verifyRuntimeInstallReceipt({ releaseSha: SHA, expectedReceiptSha256,
    nowMs: NOW, readFile: (file) => bundle.files.get(file), verifySignature: () => true,
    statFile: () => ({ isFile: () => true, isSymbolicLink: () => false,
      uid: 0, nlink: 1, mode: 0o600 }) }), /sampler.*executable/i);
});

test('runtime verifier independently authenticates owner billing and owner-Mac restore attestations', () => {
  const value = receipt(); bindRuntimeArtifact(value);
  const bundle = runtimeBundles.get(value);
  const calls = [];
  const billing = verifier.verifyRuntimeExternalAttestation({ releaseSha: SHA,
    targetDatabase: value.target.databaseName, runtimeCompletedAt: value.completedAt,
    expectedReceiptSha256: verifier.sha256(bundle.billingBytes),
    kind: 'neryth-openai-billing-readback', receiptPath: verifier.RUNTIME_BILLING_RECEIPT_PATH,
    signaturePath: verifier.RUNTIME_BILLING_SIGNATURE_PATH,
    trustRootPath: verifier.RUNTIME_BILLING_TRUST_ROOT_PATH,
    principal: verifier.RUNTIME_BILLING_SIGNING_PRINCIPAL,
    namespace: verifier.RUNTIME_BILLING_SIGNING_NAMESPACE,
    readFile: (file) => bundle.files.get(file),
    verifySignature: (options) => { calls.push(options); return true; } });
  assert.equal(billing.value.autoRechargeEnabled, false);
  assert.equal(calls[0].principal, verifier.RUNTIME_BILLING_SIGNING_PRINCIPAL);

  const hostileBilling = cloneValue(bundle.billingValue);
  hostileBilling.autoRechargeEnabled = true;
  const hostileBillingBytes = verifier.canonicalBytes(hostileBilling);
  const hostileBillingFiles = new Map(bundle.files);
  hostileBillingFiles.set(verifier.RUNTIME_BILLING_RECEIPT_PATH, hostileBillingBytes);
  assert.throws(() => verifier.verifyRuntimeExternalAttestation({ releaseSha: SHA,
    targetDatabase: value.target.databaseName, runtimeCompletedAt: value.completedAt,
    expectedReceiptSha256: verifier.sha256(hostileBillingBytes),
    kind: 'neryth-openai-billing-readback', receiptPath: verifier.RUNTIME_BILLING_RECEIPT_PATH,
    signaturePath: verifier.RUNTIME_BILLING_SIGNATURE_PATH,
    trustRootPath: verifier.RUNTIME_BILLING_TRUST_ROOT_PATH,
    principal: verifier.RUNTIME_BILLING_SIGNING_PRINCIPAL,
    namespace: verifier.RUNTIME_BILLING_SIGNING_NAMESPACE,
    readFile: (file) => hostileBillingFiles.get(file), verifySignature: () => true,
  }), /billing|auto-recharge/i);

  const hostileBackup = cloneValue(bundle.backupValue);
  hostileBackup.targetDatabase = 'neryth_cutover_rehearsal';
  const hostileBackupBytes = verifier.canonicalBytes(hostileBackup);
  const hostileBackupFiles = new Map(bundle.files);
  hostileBackupFiles.set(verifier.RUNTIME_BACKUP_RECEIPT_PATH, hostileBackupBytes);
  assert.throws(() => verifier.verifyRuntimeExternalAttestation({ releaseSha: SHA,
    targetDatabase: value.target.databaseName, runtimeCompletedAt: value.completedAt,
    expectedReceiptSha256: verifier.sha256(hostileBackupBytes),
    kind: 'neryth-owner-mac-backup-restore', receiptPath: verifier.RUNTIME_BACKUP_RECEIPT_PATH,
    signaturePath: verifier.RUNTIME_BACKUP_SIGNATURE_PATH,
    trustRootPath: verifier.RUNTIME_BACKUP_TRUST_ROOT_PATH,
    principal: verifier.RUNTIME_BACKUP_SIGNING_PRINCIPAL,
    namespace: verifier.RUNTIME_BACKUP_SIGNING_NAMESPACE,
    readFile: (file) => hostileBackupFiles.get(file), verifySignature: () => true,
  }), /backup|target|restore/i);
});

test('owner-signed external receipts retain every observation digest and bind target five-table aggregate', () => {
  const targetEvidence = {
    admin_users: evidence(2, H('2')), admin_webauthn_credentials: evidence(3, H('3')),
    admin_recovery_codes: evidence(8, H('4')), admin_audit_logs: evidence(20, H('5')),
    god_audit_logs: evidence(7, H('6')),
  };
  const aggregate = verifier.adminAggregateDigest(targetEvidence);
  assert.match(aggregate, /^[a-f0-9]{64}$/);
  const different = globalThis.structuredClone(targetEvidence);
  different.admin_users = evidence(2, H('7'));
  assert.notEqual(verifier.adminAggregateDigest(different), aggregate);
});

test('valid signatures with any changed owner evidence digest cannot satisfy runtime acceptance', () => {
  const scenarios = [
    ['billing', 'captureSha256'],
    ['backup', 'backupManifestSha256'],
    ['backup', 'databaseCiphertextSha256'],
    ['backup', 'uploadsCiphertextSha256'],
    ['backup', 'disposableDatabaseIdentitySha256'],
    ['backup', 'restoreLogSha256'],
    ['backup', 'sourceAdminDigest'],
  ];
  for (const [kind, field] of scenarios) {
    const value = receipt(); bindRuntimeArtifact(value);
    const bundle = runtimeBundles.get(value);
    const contextEvidence = {
      admin_users: value.tables.adminUsers,
      admin_webauthn_credentials: value.tables.webauthn,
      admin_recovery_codes: value.tables.recoveryCodes,
      admin_audit_logs: value.tables.adminAuditLogs,
      god_audit_logs: value.tables.godAuditLogs,
    };
    const contextValue = { schemaVersion: 1,
      kind: 'neryth-admin-control-plane-cutover-mode-receipt', mode: 'assemble-target',
      releaseSha: SHA, targetDatabase: value.target.databaseName,
      completedAt: '2026-08-21T09:58:00Z', evidence: contextEvidence,
      adminAggregateDigest: verifier.adminAggregateDigest(contextEvidence) };
    const contextBytes = verifier.canonicalBytes(contextValue);
    bundle.receiptValue.targetContextSha256 = verifier.sha256(contextBytes);
    const externalValue = cloneValue(kind === 'billing' ? bundle.billingValue : bundle.backupValue);
    externalValue[field] = H('0');
    if (field === 'sourceAdminDigest') externalValue.restoredAdminDigest = H('0');
    const externalBytes = verifier.canonicalBytes(externalValue);
    const externalPath = kind === 'billing' ? verifier.RUNTIME_BILLING_RECEIPT_PATH
      : verifier.RUNTIME_BACKUP_RECEIPT_PATH;
    bundle.files.set(externalPath, externalBytes);
    const evidenceBinding = bundle.receiptValue.artifacts[kind === 'billing' ? 1 : 5];
    const evidenceValue = JSON.parse(bundle.files.get(evidenceBinding.path));
    const evidenceBody = kind === 'billing' ? evidenceValue.billing : evidenceValue.backupRestore;
    evidenceBody.attestationSha256 = verifier.sha256(externalBytes);
    const evidenceBytes = verifier.canonicalBytes(evidenceValue);
    bundle.files.set(evidenceBinding.path, evidenceBytes);
    evidenceBinding.sha256 = verifier.sha256(evidenceBytes);
    evidenceBinding.bytes = evidenceBytes.length;
    if (kind === 'billing') bundle.receiptValue.runtime.ai.evidenceDigest = evidenceBinding.sha256;
    else bundle.receiptValue.runtime.backupRestore.evidenceDigest = evidenceBinding.sha256;
    bundle.receiptBytes = verifier.canonicalBytes(bundle.receiptValue);
    bundle.files.set(verifier.RUNTIME_ACCEPTANCE_PATH, bundle.receiptBytes);
    assert.throws(() => verifier.verifyRuntimeAcceptanceFiles({ releaseSha: SHA,
      targetDatabase: value.target.databaseName, nowMs: NOW,
      targetContext: { bytes: contextBytes, value: contextValue },
      readFile: (file) => bundle.files.get(file), verifySignature: () => true,
    }), /contradicts|backup|billing|five-table|aggregate|journal binding/i, `${kind}:${field}`);
  }
});

test('database and admin recovery reject foreign replacement before destructive SQL', () => {
  const body = { clusterSystemIdentifier: '7312345678901234567', databaseOid: 16384,
    databaseName: 'neryth_cutover_final' };
  const expected = { ...body, fingerprint: verifier.databaseIdentityFingerprint(body) };
  assert.deepEqual(verifier.assertExactDatabaseRecoveryIdentity(expected, { ...expected }), expected);
  const replacementBody = { ...body, databaseOid: 16385 };
  for (const observed of [{ ...expected, databaseOid: 16385 },
    { ...replacementBody, fingerprint: verifier.databaseIdentityFingerprint(replacementBody) },
    { ...expected, clusterSystemIdentifier: '7312345678901234568' },
    { ...expected, fingerprint: H('2') }]) {
    assert.throws(() => verifier.assertExactDatabaseRecoveryIdentity(expected, observed), /replacement|identity|foreign/i);
  }
  const expectedRows = {
    admin_users: evidence(2, H('2')), admin_webauthn_credentials: evidence(3, H('3')),
    admin_recovery_codes: evidence(8, H('4')), admin_audit_logs: evidence(20, H('5')),
    god_audit_logs: evidence(7, H('6')),
  };
  const sql = verifier.buildExactAdminRecoverySql(expectedRows);
  assert.doesNotMatch(sql, /\bTRUNCATE\b/i);
  assert.match(sql, /ADMIN_RECOVERY_FOREIGN_STATE/);
  assert.match(sql, /DELETE FROM/);
  const foreignInsert = globalThis.structuredClone(expectedRows);
  foreignInsert.admin_users = evidence(3, H('2'));
  assert.notEqual(verifier.adminAggregateDigest(foreignInsert), verifier.adminAggregateDigest(expectedRows));
  const sameCountReplacement = globalThis.structuredClone(expectedRows);
  sameCountReplacement.admin_users = evidence(2, H('9'));
  assert.notEqual(verifier.adminAggregateDigest(sameCountReplacement), verifier.adminAggregateDigest(expectedRows));
  assert.equal(verifier.assertNoStagingRecoveryObject('0'), true);
  assert.throws(() => verifier.assertNoStagingRecoveryObject('1'), /foreign|staging|unjournaled/i);
  const source = fs.readFileSync(require.resolve('./verify-admin-control-plane-cutover-receipt.cjs'), 'utf8');
  assert.doesNotMatch(source, /DROP DATABASE IF EXISTS/);
  assert.doesNotMatch(source, /TRUNCATE TABLE "admin_sessions"/);
});

test('prepare recovery accepts only a recorded full-content state for the exact database identity', () => {
  const identityBody = { clusterSystemIdentifier: '7312345678901234567', databaseOid: 16384,
    databaseName: 'neryth_cutover_final' };
  const base = {
    databaseIdentity: { ...identityBody, fingerprint: verifier.databaseIdentityFingerprint(identityBody) },
    ownershipMarker: H('1'), catalogDigest: H('2'), contentDigest: H('0'), contentRows: 0,
    ledgerDigest: H('3'),
    extensionsDigest: H('4'), rolesDigest: H('5'), adminAggregateDigest: H('6'),
    adminEvidence: { admin_users: evidence(1, H('7')) }, tenantApplicationDigest: H('8'),
    tenantApplicationRows: 0, providerDigest: H('9'), sessionDigest: H('a'),
    stagingDigest: H('b'), stagingObjects: 0,
  };
  assert.deepEqual(verifier.assertExactPrepareRecoveryState([base], cloneValue(base)), base);
  for (const [label, mutate] of [
    ['tenant row', (value) => { value.tenantApplicationRows = 1; value.tenantApplicationDigest = H('c'); }],
    ['admin row', (value) => { value.adminAggregateDigest = H('d'); }],
    ['schema', (value) => { value.catalogDigest = H('e'); }],
    ['migration row', (value) => { value.ledgerDigest = H('f'); }],
    ['provider row', (value) => { value.providerDigest = H('0'); }],
    ['same-count different row', (value) => { value.tenantApplicationDigest = H('1'); }],
    ['pgboss same-count row', (value) => { value.contentDigest = H('c'); }],
    ['large object row', (value) => { value.contentRows = 1; value.contentDigest = H('d'); }],
  ]) {
    const foreign = cloneValue(base); mutate(foreign);
    assert.throws(() => verifier.assertExactPrepareRecoveryState([base], foreign),
      /foreign|recorded|content|recovery/i, label);
  }
  assert.throws(() => verifier.assertExactPrepareRecoveryState([], base),
    /ownership|recorded|fail-safe|recovery/i);
});

test('prepare recovery reads database ownership from the shared PostgreSQL catalog', () => {
  assert.equal(typeof verifier.buildPrepareOwnershipMarkerSql, 'function');
  const sql = verifier.buildPrepareOwnershipMarkerSql('neryth_cutover_final');
  assert.match(sql, /shobj_description\(oid,'pg_database'\)/);
  assert.doesNotMatch(sql, /(?<!sh)obj_description\(oid,'pg_database'\)/);
  assert.match(sql, /datname='neryth_cutover_final'/);
  assert.throws(() => verifier.buildPrepareOwnershipMarkerSql("neryth_cutover_final';DROP DATABASE neryth;--"),
    /target database/i);
});

test('prepare recovery catalog fingerprint covers every destructive same-OID definition class', () => {
  assert.equal(typeof verifier.buildPrepareRecoveryCatalogSql, 'function');
  const sql = verifier.buildPrepareRecoveryCatalogSql();
  for (const authority of ['pg_get_constraintdef', 'pg_get_indexdef', 'pg_get_triggerdef',
    'pg_policy', 'relrowsecurity', 'pg_get_viewdef', 'pg_sequence', 'pg_type',
    'pg_get_functiondef', 'pg_extension', 'pg_default_acl', 'last_value']) {
    assert.match(sql, new RegExp(authority), authority);
  }
  assert.match(sql, /nspname!~'\^pg_'/);
  assert.match(sql, /nspname<>'information_schema'/);
  assert.match(sql, /ORDER BY/);
  const base = [
    ['index', 'public.idx', 'CREATE INDEX idx ON public.t USING btree (id)'],
    ['trigger', 'public.t.audit', 'CREATE TRIGGER audit BEFORE UPDATE ON public.t EXECUTE FUNCTION public.audit()'],
    ['policy', 'public.t.tenant', '{"using":"company_id = current_setting(...)"}'],
    ['constraint', 'public.t.t_pkey', 'PRIMARY KEY (id)'],
    ['type', 'public.status', '{"kind":"e"}'],
    ['view', 'public.visible', ' SELECT id FROM public.t;'],
    ['function', 'public.audit()', 'CREATE FUNCTION public.audit() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RETURN NEW; END$$'],
    ['sequence-state', 'public.t_id_seq', '{"last_value":1,"is_called":true}'],
  ].map(([kind, identity, definition]) => ({ kind, identity, definition }))
    .sort((left, right) => JSON.stringify(left) < JSON.stringify(right) ? -1 : 1);
  const baseline = verifier.prepareRecoveryCatalogDigest(JSON.stringify(base));
  for (const row of base) {
    const changed = cloneValue(base);
    changed.find((entry) => entry.kind === row.kind).definition += '-foreign';
    assert.notEqual(verifier.prepareRecoveryCatalogDigest(JSON.stringify(changed)), baseline, row.kind);
  }
});

test('prepare recovery catalog and content use PostgreSQL C collation byte order', () => {
  const catalogSql = verifier.buildPrepareRecoveryCatalogSql();
  const contentSql = verifier.buildPrepareRecoveryContentSql();
  assert.match(catalogSql,
    /ORDER BY kind COLLATE "C",identity COLLATE "C",definition COLLATE "C"/);
  assert.match(contentSql, /ORDER BY kind COLLATE "C",identity COLLATE "C"/);

  const catalogRows = ['pgboss.job.1.id', 'pgboss.job.10.retry_delay_max',
    'pgboss.job.11.expire_seconds'].map((identity) => ({
    kind: 'column', identity, definition: '{}',
  }));
  assert.doesNotThrow(() => verifier.prepareRecoveryCatalogDigest(JSON.stringify(catalogRows)));
  assert.throws(() => verifier.prepareRecoveryCatalogDigest(JSON.stringify([
    catalogRows[1], catalogRows[2], catalogRows[0],
  ])), /not canonical and sorted/);
});

test('prepare recovery catalog excludes its own temporary dependency graph', () => {
  const sql = verifier.buildPrepareRecoveryCatalogSql();
  assert.match(sql, /WITH temp_dependency_namespaces\(oid\) AS/);
  assert.match(sql, /SELECT pg_my_temp_schema\(\)/);
  assert.match(sql, /source\.oid='pg_temp\.neryth_recovery_catalog'::regclass/);
  assert.match(sql, /temp_dependency_objects\(classid,objid\)/);
  assert.match(sql, /temporary\.classid=d\.classid AND temporary\.objid=d\.objid/);
  assert.match(sql, /temporary\.classid=d\.refclassid AND temporary\.objid=d\.refobjid/);
});

test('prepare recovery catalog binds column ACL and full window and aggregate semantics', () => {
  const sql = verifier.buildPrepareRecoveryCatalogSql();
  assert.match(sql, /attacl/);
  assert.match(sql, /aclexplode\(a\.attacl\)/);
  assert.doesNotMatch(sql, /aclexplode\(COALESCE\(a\.attacl,'\{\}'::aclitem\[\]\)\)/);
  assert.match(sql, /COALESCE\(p\.proargmodes,'\{\}'::"char"\[\]\)/);
  assert.doesNotMatch(sql, /COALESCE\(p\.proargmodes,'\{\}'::char\[\]\)/);
  assert.match(sql, /d\.deptype::text/);
  assert.match(sql, /d\.defaclobjtype::text/);
  assert.match(sql, /COALESCE\(pr\.prattrs::text,''\)/);
  assert.doesNotMatch(sql, /'\{\}'::int2vector/);
  assert.doesNotMatch(sql, /\|\|d\.deptype,/);
  assert.doesNotMatch(sql, /\|\|d\.defaclobjtype,/);
  for (const authority of ['aclexplode', 'grantor', 'grantee', 'grantable', 'pg_get_functiondef',
    'prokind', 'prosupport', 'aggkind', 'aggnumdirectargs', 'aggfinalextra',
    'aggmfinalextra', 'aggfinalmodify', 'aggmfinalmodify']) assert.match(sql, new RegExp(authority));
  assert.doesNotMatch(sql, /p\.prokind IN \('f','p'\).*ELSE ''/s);
});

test('source admin evidence uses PostgreSQL 16 core SHA-256 without requiring pgcrypto', () => {
  const sql = verifier.buildRowEvidenceSql('admin_users');
  assert.match(sql,
    /pg_catalog\.sha256\(pg_catalog\.convert_to\(COALESCE\(string_agg\(/);
  assert.match(sql, /,'UTF8'\)\),'hex'\)/);
  assert.doesNotMatch(sql, /\bdigest\s*\(/);
  assert.throws(() => verifier.buildRowEvidenceSql('companies'),
    /row evidence table is not approved/);
});

test('prepare recovery binds every non-system row set, materialized view, and large object before fenced drop', () => {
  assert.equal(typeof verifier.buildPrepareRecoveryContentSql, 'function');
  const sql = verifier.buildPrepareRecoveryContentSql();
  for (const token of [/relkind IN \('r','p','m'\)/, /nspname !~ '\^pg_'/, /information_schema/,
    /to_jsonb/, /string_agg/, /pg_largeobject/, /pg_largeobject_metadata/]) assert.match(sql, token);
  const source = fs.readFileSync(require.resolve('./verify-admin-control-plane-cutover-receipt.cjs'), 'utf8');
  assert.match(source, /contentDigest/);
  assert.match(source, /fencePrepareRecoveryDatabase/);
  assert.match(source, /ALLOW_CONNECTIONS false/);
  assert.match(source, /remeasure/i);
});

test('R6 hostile: destructive catalog is complete and every failed fence restores access', () => {
  const sql = verifier.buildPrepareRecoveryCatalogSql();
  for (const token of ['pg_description', 'pg_shdescription', 'pg_seclabel', 'pg_shseclabel',
    'pg_rewrite', 'pg_publication', 'pg_publication_rel', 'pg_foreign_data_wrapper',
    'pg_foreign_server', 'pg_user_mapping', 'pg_foreign_table', 'pg_event_trigger']) {
    assert.match(sql, new RegExp(token), token);
  }
  assert.equal(typeof verifier.runPrepareRecoveryFence, 'function');
  let restored = 0;
  assert.throws(() => verifier.runPrepareRecoveryFence({
    fence: () => { throw new Error('remeasure drift'); },
    restore: () => { restored += 1; return true; },
  }), /remeasure drift/);
  assert.equal(restored, 1, 'failed fenced remeasurement must restore ALLOW_CONNECTIONS');
});

test('R7 hostile: destructive fingerprint binds normalized pg_database and pg_db_role_setting state', () => {
  const sql = verifier.buildPrepareRecoveryCatalogSql();
  for (const token of ['pg_db_role_setting', 'setdatabase', 'setrole', 'setconfig',
    'datconnlimit', 'dattablespace', 'datlocprovider', 'datallowconn-normalized-for-fence',
    'postgresql-16-destructive-state-v1', 'serverVersionNum', 'temporaryFenceNormalization']) {
    assert.match(sql, new RegExp(token), token);
  }
  assert.match(sql, /current_database\(\)/);
  assert.doesNotMatch(sql, /'allowConnections',d\.datallowconn/);
});

test('action journal file records bind exact inode bytes and reject every hostile replacement without deletion', (t) => {
  const root = privateDir(t);
  const make = (name, bytes = Buffer.from('owned-bytes')) => {
    const file = path.join(root, name);
    fs.writeFileSync(file, bytes, { mode: 0o600 });
    return { file, record: verifier.bindOwnedFileRecord(file, { expectedUid: process.getuid() }) };
  };
  for (const scenario of ['same-size', 'same-content', 'hardlink', 'symlink', 'unrelated']) {
    const { file, record } = make(`${scenario}.json`);
    if (scenario === 'same-size') {
      fs.unlinkSync(file); fs.writeFileSync(file, Buffer.from('foreign-byt'), { mode: 0o600 });
    } else if (scenario === 'same-content') {
      const bytes = fs.readFileSync(file); fs.renameSync(file, `${file}.owned`);
      fs.writeFileSync(file, bytes, { mode: 0o600 });
    } else if (scenario === 'hardlink') {
      fs.linkSync(file, `${file}.link`);
    } else if (scenario === 'symlink') {
      const target = path.join(root, 'symlink-target'); fs.writeFileSync(target, 'owned-bytes', { mode: 0o600 });
      fs.unlinkSync(file); fs.symlinkSync(target, file);
    } else {
      fs.unlinkSync(file); fs.writeFileSync(file, 'unrelated root-owned replacement', { mode: 0o600 });
    }
    assert.throws(() => verifier.removeExactOwnedFile(record,
      { expectedUid: process.getuid() }), /foreign|replaced|digest|inode|link/i, scenario);
    assert.equal(fs.existsSync(file), true, `${scenario} must be preserved`);
  }
  const { file, record } = make('path-swap.json');
  const foreign = path.join(root, 'path-swap-foreign.json');
  fs.writeFileSync(foreign, 'foreign', { mode: 0o600 });
  assert.throws(() => verifier.removeExactOwnedFile(record, { expectedUid: process.getuid(),
    beforeUnlink: () => { fs.renameSync(file, `${file}.owned`); fs.renameSync(foreign, file); } }),
  /changed|foreign|inode|swap/i);
  assert.equal(fs.readFileSync(file, 'utf8'), 'foreign');
  const exact = make('exact.json');
  assert.equal(verifier.removeExactOwnedFile(exact.record, { expectedUid: process.getuid() }), true);
  assert.equal(fs.existsSync(exact.file), false);
});

test('admin recovery quarantines a swap after final reattestation and capture cleanup shares that protocol', (t) => {
  const root = privateDir(t);
  const file = path.join(root, 'late-swap.json');
  fs.writeFileSync(file, 'exact-owned', { mode: 0o600 });
  const record = verifier.bindOwnedFileRecord(file, { expectedUid: process.getuid() });
  const ownedAway = `${file}.attacker-moved-owned`;
  const foreign = Buffer.from('foreign-admin-replacement');
  assert.throws(() => verifier.removeExactOwnedFile(record, { expectedUid: process.getuid(),
    beforeQuarantineRename: () => {
      fs.renameSync(file, ownedAway);
      fs.writeFileSync(file, foreign, { mode: 0o600 });
    },
  }), /foreign|quarantine|replacement|inode/i);
  const surviving = fs.readdirSync(root).map((name) => path.join(root, name))
    .filter((candidate) => fs.lstatSync(candidate).isFile())
    .some((candidate) => fs.readFileSync(candidate).equals(foreign));
  assert.equal(surviving, true, 'late foreign replacement bytes must survive admin recovery');
  assert.equal(typeof verifier.quarantineExactOwnedFile, 'function');
  const source = fs.readFileSync(require.resolve('./verify-admin-control-plane-cutover-receipt.cjs'), 'utf8');
  assert.doesNotMatch(source, /fs\.unlinkSync\(output\)/,
    'capture/encryption failure must not path-unlink an unreattested file');
});

test('admin quarantine move never replaces a foreign destination for action or capture cleanup', (t) => {
  for (const mode of ['action', 'capture']) {
    const root = privateDir(t);
    const quarantineRoot = path.join(root, 'quarantine');
    fs.mkdirSync(quarantineRoot, { mode: 0o700 });
    const file = path.join(root, `${mode}.json`);
    fs.writeFileSync(file, `owned-${mode}\n`, { mode: 0o600 });
    const record = verifier.bindOwnedFileRecord(file, { expectedUid: process.getuid() });
    const destination = path.join(quarantineRoot,
      `.neryth-owned-quarantine-${record.dev}-${record.ino}-${record.sha256}-${path.basename(file)}`);
    const foreign = Buffer.from(`foreign-${mode}-destination`);
    assert.throws(() => verifier.quarantineExactOwnedFile(record, {
      expectedUid: process.getuid(), quarantineRoot,
      beforeQuarantineRename: () => fs.writeFileSync(destination, foreign, { mode: 0o600 }),
    }), /occupied|no-replace|foreign|quarantine/i);
    assert.equal(fs.readFileSync(destination).equals(foreign), true);
    assert.equal(fs.readFileSync(file, 'utf8'), `owned-${mode}\n`);
  }
});

test('admin quarantine replay completes the exact half-linked inode after SIGKILL', (t) => {
  const root = privateDir(t);
  const quarantineRoot = path.join(root, 'quarantine');
  fs.mkdirSync(quarantineRoot, { mode: 0o700 });
  const file = path.join(root, 'owned.json');
  fs.writeFileSync(file, 'owned\n', { mode: 0o600 });
  const record = verifier.bindOwnedFileRecord(file, { expectedUid: process.getuid() });
  assert.throws(() => verifier.quarantineExactOwnedFile(record, { expectedUid: process.getuid(),
    quarantineRoot, afterQuarantineLink: () => { throw new Error('SIGKILL'); } }), /SIGKILL/);
  const destination = path.join(quarantineRoot,
    `.neryth-owned-quarantine-${record.dev}-${record.ino}-${record.sha256}-${path.basename(file)}`);
  assert.equal(fs.statSync(file).ino, fs.statSync(destination).ino);
  assert.equal(verifier.quarantineExactOwnedFile(record,
    { expectedUid: process.getuid(), quarantineRoot }), true);
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.readFileSync(destination, 'utf8'), 'owned\n');
});

test('admin quarantine never path-unlinks a foreign source after link or during half-link replay', (t) => {
  for (const replay of [false, true]) {
    const root = privateDir(t);
    const quarantineRoot = path.join(root, 'quarantine');
    fs.mkdirSync(quarantineRoot, { mode: 0o700 });
    const file = path.join(root, replay ? 'replay.json' : 'normal.json');
    fs.writeFileSync(file, 'owned\n', { mode: 0o600 });
    const record = verifier.bindOwnedFileRecord(file, { expectedUid: process.getuid() });
    if (replay) assert.throws(() => verifier.quarantineExactOwnedFile(record, { expectedUid: process.getuid(),
      quarantineRoot, afterQuarantineLink: () => { throw new Error('SIGKILL'); } }), /SIGKILL/);
    const foreign = Buffer.from(`foreign-admin-source-${replay}`);
    const swap = () => {
      fs.renameSync(file, `${file}.owned-away`);
      fs.writeFileSync(file, foreign, { mode: 0o600 });
    };
    assert.throws(() => verifier.quarantineExactOwnedFile(record, { expectedUid: process.getuid(), quarantineRoot,
      afterQuarantineLink: replay ? () => {} : swap,
      beforeReplaySourceRemoval: replay ? swap : () => {},
    }), /foreign|source|quarantine|inode/i);
    const survives = fs.readdirSync(root).flatMap((name) => {
      const value = path.join(root, name);
      return fs.lstatSync(value).isDirectory()
        ? fs.readdirSync(value).map((child) => path.join(value, child)) : [value];
    }).filter((candidate) => fs.lstatSync(candidate).isFile())
      .some((candidate) => fs.readFileSync(candidate).equals(foreign));
    assert.equal(survives, true, 'foreign admin source must survive');
  }
});

test('failed, unsigned or wrong-key signature results are rejected without leaking tool output', () => {
  for (const status of [1, null]) {
    assert.throws(() => verifier.verifyDetachedSignature({ receiptPath: '/fixed/r', signaturePath: '/fixed/s', input: Buffer.from('x'),
      spawn: () => ({ status, stdout: 'owner@example.com', stderr: 'private key leaked' }) }), /signature verification failed/i);
  }
});

test('off-host signing request binds every pending payload and has no private signer path', () => {
  const payload = Buffer.from('{"schemaVersion":1}\n');
  const request = verifier.makeOffHostSigningRequest({ releaseSha: SHA, mode: 'capture-hostinger',
    purpose: 'receipt', authorityDigest: H('a'), createdAt: '2026-08-21T10:00:00Z',
    expiresAt: '2026-08-22T10:00:00Z',
    journalPath: '/var/lib/neryth/admin-control-plane-cutover/01-capture-hostinger.signing-journal.json',
    payloads: [{ kind: 'mode-receipt', path: '/var/lib/neryth/admin-control-plane-cutover/01-capture-hostinger.receipt.json',
      bytes: payload }],
  });
  assert.match(request.requestId, /^[a-f0-9]{64}$/);
  assert.equal(request.payloads[0].sha256, verifier.sha256(payload));
  assert.equal(request.payloads[0].signaturePath, `${request.payloads[0].path}.sig`);
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, 'verify-admin-control-plane-cutover-receipt.cjs'), 'utf8'),
    /SIGNER_PATH|\/usr\/local\/libexec\/neryth-admin-control-plane-sign/);
});

test('signature bundle finalization rejects missing, extra, replayed or wrong detached signatures', (t) => {
  const root = privateDir(t);
  const state = path.join(root, 'state');
  const staging = path.join(root, 'staging');
  fs.mkdirSync(state, { mode: 0o700 });
  fs.mkdirSync(staging, { mode: 0o700 });
  const payloadBytes = Buffer.from('{"schemaVersion":1}\n');
  const payloadPath = path.join(state, 'receipt.json');
  fs.writeFileSync(payloadPath, payloadBytes, { mode: 0o600 });
  const request = verifier.makeOffHostSigningRequest({ releaseSha: SHA, mode: 'capture-hostinger',
    purpose: 'receipt', authorityDigest: H('a'), createdAt: '2026-08-21T10:00:00Z',
    expiresAt: '2026-08-22T10:00:00Z', journalPath: path.join(state, 'journal.json'),
    payloads: [{ kind: 'mode-receipt', path: payloadPath, bytes: payloadBytes }],
  });
  const requestPath = path.join(state, `${request.requestId}.request.json`);
  const journal = verifier.publishOffHostSigningRequest({ request, requestPath,
    expectedUid: process.getuid() });
  const requestStaging = path.join(staging, request.requestId);
  fs.mkdirSync(requestStaging, { mode: 0o700 });
  assert.throws(() => verifier.finalizeOffHostSigningRequest({ requestPath,
    stagingRoot: staging, expectedUid: process.getuid(), nowMs: Date.parse('2026-08-21T10:01:00Z'),
    verifySignature: () => true }), /missing|signature/i);
  fs.writeFileSync(path.join(requestStaging, '000.sig'), 'signature', { mode: 0o600 });
  fs.writeFileSync(path.join(requestStaging, 'extra.sig'), 'extra', { mode: 0o600 });
  assert.throws(() => verifier.finalizeOffHostSigningRequest({ requestPath,
    stagingRoot: staging, expectedUid: process.getuid(), nowMs: Date.parse('2026-08-21T10:01:00Z'),
    verifySignature: () => true }), /extra|exact/i);
  fs.unlinkSync(path.join(requestStaging, 'extra.sig'));
  const finalized = verifier.finalizeOffHostSigningRequest({ requestPath,
    stagingRoot: staging, expectedUid: process.getuid(), nowMs: Date.parse('2026-08-21T10:01:00Z'),
    verifySignature: () => true });
  assert.equal(finalized.phase, 'verified');
  assert.equal(fs.readFileSync(`${payloadPath}.sig`, 'utf8'), 'signature');
  assert.deepEqual(verifier.finalizeOffHostSigningRequest({ requestPath,
    stagingRoot: staging, expectedUid: process.getuid(), nowMs: Date.parse('2026-08-21T10:01:00Z'),
    verifySignature: () => true }), finalized, 'crash retry is idempotent');
  fs.writeFileSync(path.join(requestStaging, '001.sig'), 'replay', { mode: 0o600 });
  assert.throws(() => verifier.finalizeOffHostSigningRequest({ requestPath,
    stagingRoot: staging, expectedUid: process.getuid(), nowMs: Date.parse('2026-08-21T10:01:00Z'),
    verifySignature: () => true }), /extra|exact/i);
  assert.equal(journal.requestId, request.requestId);
});

test('direct signature placement cannot bypass the publish-only finalizer journal', (t) => {
  const root = privateDir(t);
  const payloadPath = path.join(root, 'plan.json');
  const requestPath = path.join(root, 'request.json');
  const bytes = Buffer.from('{"schemaVersion":1}\n');
  fs.writeFileSync(payloadPath, bytes, { mode: 0o600 });
  const request = verifier.makeOffHostSigningRequest({ releaseSha: SHA, mode: 'capture-hostinger',
    purpose: 'plan', authorityDigest: H('a'), createdAt: '2026-08-21T10:00:00Z',
    expiresAt: '2026-08-22T10:00:00Z', journalPath: path.join(root, 'journal.json'),
    payloads: [{ kind: 'action-plan', path: payloadPath, bytes }],
  });
  verifier.publishOffHostSigningRequest({ request, requestPath, expectedUid: process.getuid() });
  fs.writeFileSync(`${payloadPath}.sig`, 'valid-looking-but-bypassed', { mode: 0o600 });
  assert.equal(verifier.readSigningJournal(request.journalPath,
    { expectedUid: process.getuid() }).phase, 'awaiting-signatures');
});

test('wrong-key verifier result fails before a staged signature is published', (t) => {
  const root = privateDir(t);
  const staging = path.join(root, 'staging');
  fs.mkdirSync(staging, { mode: 0o700 });
  const payloadPath = path.join(root, 'receipt.json');
  const bytes = Buffer.from('{"schemaVersion":1}\n');
  fs.writeFileSync(payloadPath, bytes, { mode: 0o600 });
  const request = verifier.makeOffHostSigningRequest({ releaseSha: SHA, mode: 'capture-hostinger',
    purpose: 'receipt', authorityDigest: H('a'), createdAt: '2026-08-21T10:00:00Z',
    expiresAt: '2026-08-22T10:00:00Z', journalPath: path.join(root, 'journal.json'),
    payloads: [{ kind: 'mode-receipt', path: payloadPath, bytes }],
  });
  const requestPath = path.join(root, 'request.json');
  verifier.publishOffHostSigningRequest({ request, requestPath, expectedUid: process.getuid() });
  const staged = path.join(staging, request.requestId);
  fs.mkdirSync(staged, { mode: 0o700 });
  fs.writeFileSync(path.join(staged, '000.sig'), 'wrong-key', { mode: 0o600 });
  assert.throws(() => verifier.finalizeOffHostSigningRequest({ requestPath, stagingRoot: staging,
    expectedUid: process.getuid(), nowMs: Date.parse('2026-08-21T10:01:00Z'),
    verifySignature: () => false }), /verification failed/i);
  assert.equal(fs.existsSync(`${payloadPath}.sig`), false);
});

test('mode-exact signing payload selection signs five Hostinger ciphertexts and no non-capture artifacts', () => {
  const fixedRoot = '/var/lib/neryth/admin-control-plane-cutover';
  const tables = ['admin_users', 'admin_webauthn_credentials', 'admin_recovery_codes',
    'admin_audit_logs', 'god_audit_logs'];
  const artifactBytes = new Map(tables.map((table) => [`${fixedRoot}/${table}.jsonl.gpg`, Buffer.from(`cipher-${table}`)]));
  const artifacts = [...artifactBytes].map(([artifactPath, bytes]) => ({
    kind: `${path.basename(artifactPath, '.jsonl.gpg').replaceAll('_', '-')}-ciphertext`,
    path: artifactPath, sha256: verifier.sha256(bytes), bytes: bytes.length,
  }));
  const receiptBytes = Buffer.from('{"receipt":true}\n');
  const capture = verifier.pendingSigningPayloads({ mode: 'capture-hostinger', artifacts }, receiptBytes,
    (file) => artifactBytes.get(file));
  assert.equal(capture.length, 6);
  assert.deepEqual(capture.slice(0, -1).map((entry) => entry.path), [...artifactBytes.keys()]);

  const verifyArtifacts = [{ kind: 'runtime-acceptance', path: `${fixedRoot}/runtime-acceptance.json`,
    sha256: H('a'), bytes: 123 }];
  const verify = verifier.pendingSigningPayloads({ mode: 'verify-target', artifacts: verifyArtifacts }, receiptBytes,
    () => { throw new Error('non-capture artifacts must not enter admin signing'); });
  assert.deepEqual(verify, [{ kind: 'mode-receipt',
    path: `${fixedRoot}/05-verify-target.receipt.json`, bytes: receiptBytes }]);
  assert.throws(() => verifier.pendingSigningPayloads({ mode: 'verify-target', artifacts: [artifacts[0]] },
    receiptBytes, () => artifactBytes.get(artifacts[0].path)), /non-capture|ciphertext|payload set/i);
  assert.throws(() => verifier.pendingSigningPayloads({ mode: 'capture-hostinger', artifacts: artifacts.slice(0, -1) },
    receiptBytes, (file) => artifactBytes.get(file)), /five|artifact|payload set/i);
  assert.throws(() => verifier.pendingSigningPayloads({ mode: 'capture-hostinger', artifacts: [...artifacts, artifacts[0]] },
    receiptBytes, (file) => artifactBytes.get(file)), /five|artifact|payload set/i);
});

test('published signing cleanup removes only exact staging and replay needs no staging', (t) => {
  const root = privateDir(t);
  const staging = path.join(root, 'staging');
  fs.mkdirSync(staging, { mode: 0o700 });
  const payloadPath = path.join(root, 'receipt.json');
  const payloadBytes = Buffer.from('{"schemaVersion":1}\n');
  fs.writeFileSync(payloadPath, payloadBytes, { mode: 0o600 });
  const request = verifier.makeOffHostSigningRequest({ releaseSha: SHA, mode: 'capture-hostinger',
    purpose: 'receipt', authorityDigest: H('a'), createdAt: '2026-08-21T10:00:00Z',
    expiresAt: '2026-08-22T10:00:00Z', journalPath: path.join(root, 'journal.json'),
    payloads: [{ kind: 'mode-receipt', path: payloadPath, bytes: payloadBytes }],
  });
  const requestPath = path.join(root, 'request.json');
  verifier.publishOffHostSigningRequest({ request, requestPath, expectedUid: process.getuid() });
  const requestStaging = path.join(staging, request.requestId);
  fs.mkdirSync(requestStaging, { mode: 0o700 });
  fs.writeFileSync(path.join(requestStaging, '000.sig'), 'signature', { mode: 0o600 });
  verifier.finalizeOffHostSigningRequest({ requestPath, stagingRoot: staging,
    expectedUid: process.getuid(), nowMs: Date.parse('2026-08-21T10:01:00Z'), verifySignature: () => true });
  verifier.markOffHostSigningPublished(requestPath, { expectedUid: process.getuid(),
    stagingRoot: staging, verifySignature: () => true });
  assert.equal(fs.existsSync(requestStaging), false);
  const replay = verifier.finalizeOffHostSigningRequest({ requestPath, stagingRoot: staging,
    expectedUid: process.getuid(), nowMs: Date.parse('2026-08-23T10:01:00Z'), verifySignature: () => true });
  assert.equal(replay.phase, 'published');
  const unrelated = path.join(staging, 'unrelated');
  fs.writeFileSync(unrelated, 'keep', { mode: 0o600 });
  assert.equal(verifier.finalizeOffHostSigningRequest({ requestPath, stagingRoot: staging,
    expectedUid: process.getuid(), nowMs: Date.parse('2026-08-23T10:01:00Z'),
    verifySignature: () => true }).phase, 'published');
  assert.equal(fs.readFileSync(unrelated, 'utf8'), 'keep');
});

test('abandon signing request is exact, terminal and permits a fresh nonce while old replay fails', (t) => {
  const root = privateDir(t);
  const staging = path.join(root, 'staging');
  fs.mkdirSync(staging, { mode: 0o700 });
  const planPath = path.join(root, 'plan.json');
  const firstPlan = verifier.makePlan({ mode: 'capture-hostinger', releaseSha: SHA,
    migrationManifestDigest: H('1'), targetDatabase: 'neryth_cutover_final', inputDigest: H('2'),
    configDigest: H('3'), recipientFingerprint: '4'.repeat(40), recipientDigest: H('5'),
    clusterIdentities: { hostinger: H('6'), datahost: H('7'), target: H('8') }, nonce: H('9') });
  const firstBytes = verifier.canonicalBytes(firstPlan);
  fs.writeFileSync(planPath, firstBytes, { mode: 0o600 });
  fs.writeFileSync(`${planPath}.sig`, 'published-signature', { mode: 0o600 });
  const request = verifier.makeOffHostSigningRequest({ releaseSha: SHA, mode: 'capture-hostinger',
    purpose: 'plan', authorityDigest: H('a'), createdAt: '2026-08-21T10:00:00Z',
    expiresAt: '2026-08-22T10:00:00Z', journalPath: path.join(root, 'signing-journal.json'),
    payloads: [{ kind: 'action-plan', path: planPath, bytes: firstBytes }],
  });
  const requestPath = path.join(root, 'request.json');
  verifier.publishOffHostSigningRequest({ request, requestPath, expectedUid: process.getuid() });
  const requestStaging = path.join(staging, request.requestId);
  fs.mkdirSync(requestStaging, { mode: 0o700 });
  fs.writeFileSync(path.join(requestStaging, '000.sig'), 'staged-signature', { mode: 0o600 });
  const unrelated = path.join(root, 'unrelated'); fs.writeFileSync(unrelated, 'keep', { mode: 0o600 });
  const actionJournal = verifier.newJournal({ mode: 'capture-hostinger', releaseSha: SHA,
    approvalTokenHash: verifier.sha256(Buffer.from(verifier.approvalToken(firstPlan))),
    ownedObjects: [intendedFile('/tmp/cutover-owned')] });
  const abandoned = verifier.abandonOffHostSigningRequest({ requestPath, actionJournal,
    stagingRoot: staging, expectedUid: process.getuid(), verifySignature: () => true });
  assert.equal(abandoned.phase, 'abandoned');
  assert.equal(fs.existsSync(requestPath), false);
  assert.equal(fs.existsSync(request.journalPath), false);
  assert.equal(fs.existsSync(requestStaging), false);
  assert.equal(fs.existsSync(`${planPath}.sig`), false);
  assert.equal(fs.readFileSync(unrelated, 'utf8'), 'keep');
  assert.throws(() => verifier.finalizeOffHostSigningRequest({ requestPath, stagingRoot: staging,
    expectedUid: process.getuid(), verifySignature: () => true }), /missing|ENOENT|abandon/i);
  const secondPlan = { ...firstPlan, nonce: H('b') };
  assert.notEqual(verifier.approvalToken(firstPlan), verifier.approvalToken(secondPlan));
  fs.writeFileSync(planPath, verifier.canonicalBytes(secondPlan), { mode: 0o600, flag: 'w' });
  const fresh = verifier.makeOffHostSigningRequest({ releaseSha: SHA, mode: 'capture-hostinger',
    purpose: 'plan', authorityDigest: H('c'), createdAt: '2026-08-21T10:02:00Z',
    expiresAt: '2026-08-22T10:02:00Z', journalPath: request.journalPath,
    payloads: [{ kind: 'action-plan', path: planPath, bytes: verifier.canonicalBytes(secondPlan) }],
  });
  assert.notEqual(fresh.requestId, request.requestId);
  verifier.publishOffHostSigningRequest({ request: fresh, requestPath, expectedUid: process.getuid() });
  const freshStaging = path.join(staging, fresh.requestId);
  fs.mkdirSync(freshStaging, { mode: 0o700 });
  fs.writeFileSync(path.join(freshStaging, '000.sig'), 'fresh-plan-signature', { mode: 0o600 });
  verifier.finalizeOffHostSigningRequest({ requestPath, stagingRoot: staging,
    expectedUid: process.getuid(), nowMs: Date.parse('2026-08-21T10:03:00Z'), verifySignature: () => true });
  verifier.markOffHostSigningPublished(requestPath, { stagingRoot: staging,
    expectedUid: process.getuid(), verifySignature: () => true });
  const freshToken = verifier.approvalToken(secondPlan);
  const applied = verifier.markJournalVerified(verifier.newJournal({ mode: 'capture-hostinger', releaseSha: SHA,
    approvalTokenHash: verifier.sha256(Buffer.from(freshToken)),
    ownedObjects: [intendedFile('/tmp/fresh-owned')] }));
  assert.equal(applied.phase, 'verified');
  const receiptPath = path.join(root, 'receipt.json');
  const receiptBytes = Buffer.from('{"schemaVersion":1,"kind":"neryth-admin-control-plane-cutover-mode-receipt","mode":"capture-hostinger","releaseSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}\n');
  fs.writeFileSync(receiptPath, receiptBytes, { mode: 0o600 });
  const receiptRequestPath = path.join(root, 'receipt-request.json');
  const receiptRequest = verifier.makeOffHostSigningRequest({ releaseSha: SHA,
    mode: 'capture-hostinger', purpose: 'receipt', authorityDigest: H('d'),
    createdAt: '2026-08-21T10:04:00Z', expiresAt: '2026-08-22T10:04:00Z',
    journalPath: path.join(root, 'receipt-signing-journal.json'),
    payloads: [{ kind: 'mode-receipt', path: receiptPath, bytes: receiptBytes }],
  });
  verifier.publishOffHostSigningRequest({ request: receiptRequest,
    requestPath: receiptRequestPath, expectedUid: process.getuid() });
  const receiptStaging = path.join(staging, receiptRequest.requestId);
  fs.mkdirSync(receiptStaging, { mode: 0o700 });
  fs.writeFileSync(path.join(receiptStaging, '000.sig'), 'fresh-receipt-signature', { mode: 0o600 });
  verifier.finalizeOffHostSigningRequest({ requestPath: receiptRequestPath, stagingRoot: staging,
    expectedUid: process.getuid(), nowMs: Date.parse('2026-08-21T10:05:00Z'), verifySignature: () => true });
  verifier.markOffHostSigningPublished(receiptRequestPath, { stagingRoot: staging,
    expectedUid: process.getuid(), verifySignature: () => true });
  const workflow = verifier.advanceWorkflow(verifier.initialWorkflowState(SHA, H('1')),
    'capture-hostinger', verifier.sha256(receiptBytes));
  assert.deepEqual(workflow.completedModes, ['capture-hostinger']);
});

test('abandon recovery rejects tombstones with changed root, path or request bindings', (t) => {
  for (const changedField of ['stagingPath', 'requestSha256', 'signingJournalSha256']) {
    const root = privateDir(t);
    const staging = path.join(root, 'staging');
    fs.mkdirSync(staging, { mode: 0o700 });
    const planPath = path.join(root, 'plan.json');
    const plan = verifier.makePlan({ mode: 'capture-hostinger', releaseSha: SHA,
      migrationManifestDigest: H('1'), targetDatabase: 'neryth_cutover_final', inputDigest: H('2'),
      configDigest: H('3'), recipientFingerprint: '4'.repeat(40), recipientDigest: H('5'),
      clusterIdentities: { hostinger: H('6'), datahost: H('7'), target: H('8') }, nonce: H('9') });
    const planBytes = verifier.canonicalBytes(plan);
    fs.writeFileSync(planPath, planBytes, { mode: 0o600 });
    const request = verifier.makeOffHostSigningRequest({ releaseSha: SHA, mode: 'capture-hostinger',
      purpose: 'plan', authorityDigest: H('a'), createdAt: '2026-08-21T10:00:00Z',
      expiresAt: '2026-08-22T10:00:00Z', journalPath: path.join(root, 'signing-journal.json'),
      payloads: [{ kind: 'action-plan', path: planPath, bytes: planBytes }],
    });
    const requestPath = path.join(root, 'request.json');
    verifier.publishOffHostSigningRequest({ request, requestPath, expectedUid: process.getuid() });
    const actionJournal = verifier.newJournal({ mode: 'capture-hostinger', releaseSha: SHA,
      approvalTokenHash: verifier.sha256(Buffer.from(verifier.approvalToken(plan))),
      ownedObjects: [intendedFile('/tmp/cutover-owned')] });
    assert.throws(() => verifier.abandonOffHostSigningRequest({ requestPath, actionJournal,
      stagingRoot: staging, expectedUid: process.getuid(), verifySignature: () => true,
      onBoundary(name) { if (name === 'after-tombstone-durable') throw new Error('boundary'); },
    }), /boundary/);
    const tombstonePath = path.join(root,
      `01-capture-hostinger.plan.${request.requestId}.abandon.json`);
    const tombstone = JSON.parse(fs.readFileSync(tombstonePath, 'utf8'));
    tombstone[changedField] = changedField === 'stagingPath' ? path.join(root, 'foreign-staging') : H('f');
    fs.writeFileSync(tombstonePath, verifier.canonicalBytes(tombstone), { mode: 0o600, flag: 'w' });
    assert.throws(() => verifier.abandonOffHostSigningRequest({ requestPath, actionJournal,
      stagingRoot: staging, expectedUid: process.getuid(), verifySignature: () => true }),
    /root|path|request binding|journal digest/i, changedField);
  }
});

test('SIGKILL at every signing-abandon publish window resumes to one terminal tombstone',
  { skip: process.platform === 'win32' }, (t) => {
    const modulePath = path.join(__dirname, 'verify-admin-control-plane-cutover-receipt.cjs');
    for (const boundary of ['after-tombstone-durable', 'after-staging-cleanup',
      'after-signature-cleanup', 'after-request-cleanup']) {
      const root = privateDir(t); const staging = path.join(root, 'staging');
      fs.mkdirSync(staging, { mode: 0o700 });
      const planPath = path.join(root, 'plan.json');
      const plan = verifier.makePlan({ mode: 'capture-hostinger', releaseSha: SHA,
        migrationManifestDigest: H('1'), targetDatabase: 'neryth_cutover_final', inputDigest: H('2'),
        configDigest: H('3'), recipientFingerprint: '4'.repeat(40), recipientDigest: H('5'),
        clusterIdentities: { hostinger: H('6'), datahost: H('7'), target: H('8') }, nonce: H('9') });
      const planBytes = verifier.canonicalBytes(plan);
      fs.writeFileSync(planPath, planBytes, { mode: 0o600 });
      fs.writeFileSync(`${planPath}.sig`, 'signature', { mode: 0o600 });
      const request = verifier.makeOffHostSigningRequest({ releaseSha: SHA, mode: 'capture-hostinger',
        purpose: 'plan', authorityDigest: H('a'), createdAt: '2026-08-21T10:00:00Z',
        expiresAt: '2026-08-22T10:00:00Z', journalPath: path.join(root, 'signing-journal.json'),
        payloads: [{ kind: 'action-plan', path: planPath, bytes: planBytes }],
      });
      const requestPath = path.join(root, 'request.json');
      verifier.publishOffHostSigningRequest({ request, requestPath, expectedUid: process.getuid() });
      const requestStaging = path.join(staging, request.requestId);
      fs.mkdirSync(requestStaging, { mode: 0o700 });
      fs.writeFileSync(path.join(requestStaging, '000.sig'), 'staged', { mode: 0o600 });
      const actionJournal = verifier.newJournal({ mode: 'capture-hostinger', releaseSha: SHA,
        approvalTokenHash: verifier.sha256(Buffer.from(verifier.approvalToken(plan))),
        ownedObjects: [intendedFile('/tmp/cutover-owned')] });
      const program = `const c=require(${JSON.stringify(modulePath)});const j=${JSON.stringify(actionJournal)};`
        + `c.abandonOffHostSigningRequest({requestPath:${JSON.stringify(requestPath)},actionJournal:j,`
        + `stagingRoot:${JSON.stringify(staging)},expectedUid:process.getuid(),verifySignature:()=>true,`
        + `onBoundary:(name)=>{if(name===${JSON.stringify(boundary)})process.kill(process.pid,'SIGKILL')}});`;
      const killed = spawnSync(process.execPath, ['-e', program]);
      assert.equal(killed.signal, 'SIGKILL', boundary);
      const resumed = verifier.abandonOffHostSigningRequest({ requestPath, actionJournal,
        stagingRoot: staging, expectedUid: process.getuid(), verifySignature: () => true });
      assert.equal(resumed.phase, 'abandoned', boundary);
      assert.equal(fs.existsSync(requestPath), false, boundary);
      assert.equal(fs.existsSync(requestStaging), false, boundary);
    }
  });
