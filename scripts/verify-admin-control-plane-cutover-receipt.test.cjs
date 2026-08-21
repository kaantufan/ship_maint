'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const verifier = require('./verify-admin-control-plane-cutover-receipt.cjs');

const SHA = 'a'.repeat(40);
const H = (char) => char.repeat(64);
const NOW = Date.parse('2026-08-21T10:00:00Z');
const IMAGE_ID = `sha256:${H('d')}`;
const IMAGE_DIGEST = `neryth-app@sha256:${H('e')}`;
const JOURNAL_PATH = '/var/lib/neryth/admin-control-plane-cutover/05-verify-target.ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff.journal.json';

function evidence(count, digest) { return { count, setDigest: digest }; }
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

function runtimeArtifactBytes(value) {
  return verifier.canonicalBytes({ schemaVersion: 1, kind: 'neryth-admin-control-plane-runtime-acceptance',
    releaseSha: value.releaseSha, targetDatabase: value.target.databaseName,
    completedAt: value.completedAt, runtime: value.runtime });
}

function journalArtifactBytes(value) {
  const body = { schemaVersion: 1, kind: 'neryth-admin-control-plane-cutover-journal',
    mode: 'verify-target', releaseSha: value.releaseSha, approvalTokenHash: H('f'),
    phase: value.journal.phase, firstTargetWrite: false, ownedObjects: ['file:/var/lib/neryth/admin-control-plane-cutover/05-verify-target.receipt.json'],
    cleanupStatus: value.journal.cleanupStatus };
  const bytes = verifier.canonicalBytes(body);
  value.journal.sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  value.journal.bytes = bytes.length;
  return bytes;
}

function bindRuntimeArtifact(value) {
  const bytes = runtimeArtifactBytes(value);
  value.artifacts.push({ kind: 'runtime-acceptance', path: '/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json',
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length });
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
      if (file.endsWith('/runtime-acceptance.json')) return runtimeArtifactBytes(value);
      if (file.endsWith('.journal.json')) return journalArtifactBytes(value);
      throw new Error('unexpected artifact read');
    }) });
}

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

test('receipt rejects PII, secrets, URLs, raw IDs and credential material at any depth', () => {
  const probes = ['owner@example.com', 'postgresql://u:p@db/neryth', '-----BEGIN PRIVATE KEY-----',
    'eyJhbGciOiJIUzI1NiJ9.aaa.bbb', 'sk-proj-not-a-secret'];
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
  const read = (file) => file.endsWith('cipher.gpg') ? original
    : file.endsWith('.journal.json') ? journalArtifactBytes(value) : runtimeArtifactBytes(value);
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
  assert.throws(() => validate(tampered, { readArtifact: (file) => file.endsWith('.journal.json')
    ? Buffer.alloc(tampered.journal.bytes, 0x78) : runtimeArtifactBytes(tampered) }), /artifact.*digest|journal/i);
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

test('failed, unsigned or wrong-key signature results are rejected without leaking tool output', () => {
  for (const status of [1, null]) {
    assert.throws(() => verifier.verifyDetachedSignature({ receiptPath: '/fixed/r', signaturePath: '/fixed/s', input: Buffer.from('x'),
      spawn: () => ({ status, stdout: 'owner@example.com', stderr: 'private key leaked' }) }), /signature verification failed/i);
  }
});
