'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const producer = require('./produce-admin-control-plane-runtime-acceptance.cjs');

const SHA = 'a'.repeat(40);
const H = (value) => value.repeat(64);
const NOW = Date.parse('2026-08-21T10:00:30Z');

test('R6 hostile: atomic move authority selects canonical Hostinger usrmerge and Mac paths', () => {
  assert.equal(typeof producer.atomicMoveAuthorityForPlatform, 'function');
  assert.equal(producer.atomicMoveAuthorityForPlatform('linux').path, '/usr/bin/mv');
  assert.equal(producer.atomicMoveAuthorityForPlatform('darwin').path, '/bin/mv');
  assert.throws(() => producer.atomicMoveAuthorityForPlatform('freebsd'), /unsupported|platform/i);
});

function observation() {
  return {
    schemaVersion: 1,
    kind: 'neryth-admin-runtime-observation',
    releaseSha: SHA,
    targetDatabase: 'neryth_cutover_rehearsal',
    targetContextSha256: H('a'),
    observedAt: '2026-08-21T10:00:10Z',
    provenance: {
      repoHead: SHA, repoClean: true, installReceiptSha256: H('1'), backendImageId: `sha256:${H('b')}`,
      backendImageDigest: `neryth-app@sha256:${H('c')}`,
      frontendImageId: `sha256:${H('f')}`, frontendSourceRevision: SHA,
      daemonId: 'daemon-runtime-01', daemonServerVersion: '27.5.1', daemonRootDigest: H('d'),
      backendImageIdAfter: `sha256:${H('b')}`, backendImageDigestAfter: `neryth-app@sha256:${H('c')}`,
      frontendImageIdAfter: `sha256:${H('f')}`, frontendSourceRevisionAfter: SHA,
      daemonIdAfter: 'daemon-runtime-01',
    },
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
    billing: { provider: 'openai', accountScope: 'authenticated-owner-account',
      autoRechargeEnabled: false, observedAt: '2026-08-21T10:00:00Z',
      captureSha256: H('1'), attestationSha256: H('6') },
    aiProbe: {
      chat: { provider: 'openai', requestedModel: 'gpt-4o-mini', observedModel: 'gpt-4o-mini-2024-07-18',
        responseIdSha256: H('8'), completedAt: '2026-08-21T10:00:05Z' },
      embedding: { provider: 'openai', requestedModel: 'text-embedding-3-small',
        observedModel: 'text-embedding-3-small', vectorDimensions: 1536,
        responseIdSha256: H('9'), completedAt: '2026-08-21T10:00:06Z' },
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

test('fresh measured observation builds canonical admin runtime receipt with computed evidence digests', () => {
  const measured = producer.validateObservation(observation(), SHA, NOW);
  const artifacts = producer.buildArtifacts(measured);
  const receipt = producer.buildReceipt(measured, artifacts);
  assert.deepEqual(Object.keys(receipt), ['schemaVersion', 'kind', 'releaseSha', 'targetDatabase',
    'targetContextSha256', 'completedAt', 'observer', 'artifacts', 'runtime', 'signing']);
  assert.equal(receipt.kind, 'neryth-admin-control-plane-runtime-acceptance');
  assert.deepEqual(receipt.runtime.ai, {
    provider: 'openai', chatModel: 'gpt-4o-mini', embeddingModel: 'text-embedding-3-small',
    embeddingDimensions: 1536, autoRechargeEnabled: false,
    evidenceDigest: producer.sha256(producer.canonicalBytes(artifacts.ai)),
  });
  assert.deepEqual(artifacts.ai.activeProbes, measured.aiProbe);
  assert.equal(receipt.runtime.emailTransport.invitationTransport, 'gmail-smtp');
  assert.equal(receipt.runtime.emailTransport.sendgridEnabled, false);
  assert.equal(receipt.runtime.emailTransport.sendgridWebhookEnabled, false);
  assert.equal(receipt.runtime.malware.eicarBlocked, true);
  assert.equal(receipt.runtime.backupRestore.adminDigestsMatch, true);
  assert.equal(JSON.parse(producer.canonicalBytes(receipt)).releaseSha, SHA);
});

test('runtime drift and manual PASS/evidenceDigest fields fail closed', () => {
  const mutations = [
    (value) => { value.provenance.repoClean = false; },
    (value) => { value.provenance.backendImageDigest = `neryth-app@sha256:${H('0')}`; value.provenance.backendImageId = `sha256:${H('0')}`; },
    (value) => { value.provenance.frontendSourceRevision = 'b'.repeat(40); },
    (value) => { value.runtimeEnvironment.aiEnabled = 'false'; },
    (value) => { value.runtimeEnvironment.chatModel = 'gpt-4o'; },
    (value) => { value.runtimeEnvironment.openaiBaseUrl = 'https://attacker.example/v1'; },
    (value) => { value.aiProbe.chat.observedModel = 'gpt-4o'; },
    (value) => { value.aiProbe.embedding.vectorDimensions = 1; },
    (value) => { value.runtimeEnvironment.sendgridEnabled = 'true'; },
    (value) => { value.runtimeEnvironment.storageProvider = 's3'; },
    (value) => { value.billing.autoRechargeEnabled = true; },
    (value) => { value.malware.signatureAgeSeconds = 72 * 3600 + 1; },
    (value) => { value.malware.eicarScanResult = 'OK'; },
    (value) => { value.monitor.originPolicy = false; },
    (value) => { value.backupRestore.restoredAdminDigest = H('f'); },
    (value) => { value.zeros.providerIncidents = 1; },
    (value) => { value.evidenceDigest = H('1'); },
    (value) => { value.result = 'PASS'; },
  ];
  for (const mutate of mutations) {
    const value = observation(); mutate(value);
    assert.throws(() => producer.validateObservation(value, SHA, NOW), /runtime|observation|billing|OpenAI|ClamAV|monitor|backup|incident|exact keys|provenance|policy/i);
  }
});

test('stale/future evidence and secret or PII material are rejected', () => {
  const stale = observation(); stale.observedAt = '2026-08-21T09:00:00Z';
  assert.throws(() => producer.validateObservation(stale, SHA, NOW), /stale/i);
  for (const [key, value] of [['apiKey', 'sk-not-a-real-secret'], ['ownerEmail', 'owner@example.test']]) {
    const unsafe = observation(); unsafe.runtimeEnvironment[key] = value;
    assert.throws(() => producer.validateObservation(unsafe, SHA, NOW), /exact keys|sensitive|runtime environment/i);
  }
});

test('producer publishes owner-only canonical artifacts and an unsigned off-host signing challenge', (t) => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-runtime-producer-'));
  fs.chmodSync(outputRoot, 0o700);
  t.after(() => fs.rmSync(outputRoot, { recursive: true, force: true }));
  const result = producer.produceRuntimeAcceptance({ expectedSha: SHA, observation: observation(),
    outputRoot, expectedUid: process.getuid(), nowMs: NOW });
  assert.equal(result.receiptPath, path.join(outputRoot, 'runtime-acceptance.json'));
  for (const file of [...Object.values(result.artifactPaths), result.receiptPath, result.signingRequestPath]) {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
  assert.equal(fs.existsSync(result.signaturePath), false);
  assert.deepEqual(producer.validateSigningRequest(result.signingRequest, result.receipt,
    { receiptPath: result.receiptPath, signaturePath: result.signaturePath }), result.signingRequest);
  assert.equal(result.signingRequest.receiptSha256,
    producer.sha256(producer.canonicalBytes(result.receipt)));
  assert.equal(result.signingRequest.principal, 'neryth-admin-runtime-acceptance-v1');
  assert.equal(result.signingRequest.namespace, 'neryth-admin-runtime-acceptance');
  assert.deepEqual(JSON.parse(fs.readFileSync(result.receiptPath)), result.receipt);
  assert.throws(() => producer.produceRuntimeAcceptance({ expectedSha: SHA, observation: observation(),
    outputRoot, expectedUid: process.getuid(), nowMs: NOW }), /collision/i);
  assert.throws(() => producer.validateSigningRequest({ ...result.signingRequest,
    receiptSha256: H('0') }, result.receipt,
  { receiptPath: result.receiptPath, signaturePath: result.signaturePath }), /challenge binding/i);
  assert.throws(() => producer.validateSigningRequest({ ...result.signingRequest,
    challengeSha256: H('0') }, result.receipt,
  { receiptPath: result.receiptPath, signaturePath: result.signaturePath }), /challenge binding/i);
});

test('runtime publication journals intent before every output and exactly recovers every crash boundary', (t) => {
  const boundaries = [...Object.keys(producer.ARTIFACT_FILES).map((key) => `after-artifact:${key}`),
    'after-receipt', 'after-request', 'before-finalizer'];
  for (const boundary of boundaries) {
    const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-runtime-crash-'));
    fs.chmodSync(outputRoot, 0o700);
    t.after(() => fs.rmSync(outputRoot, { recursive: true, force: true }));
    const nonce = H('8');
    assert.throws(() => producer.produceRuntimeAcceptance({ expectedSha: SHA, observation: observation(),
      outputRoot, expectedUid: process.getuid(), nowMs: NOW, requestNonce: nonce,
      checkpoint: (name) => { if (name === boundary) throw new Error(`crash:${boundary}`); } }),
    new RegExp(`crash:${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
    const journal = producer.runtimeJournalPath(outputRoot, nonce);
    assert.equal(fs.existsSync(journal), true, boundary);
    const result = producer.recoverRuntimeAcceptance({ expectedSha: SHA, outputRoot,
      expectedUid: process.getuid(), requestNonce: nonce });
    assert.equal(result.status, 'recovered', boundary);
    assert.equal(fs.existsSync(journal), true, boundary);
    assert.throws(() => producer.produceRuntimeAcceptance({ expectedSha: SHA, observation: observation(),
      outputRoot, expectedUid: process.getuid(), nowMs: NOW, requestNonce: nonce }), /fresh nonce|replay/i);
    assert.doesNotThrow(() => producer.produceRuntimeAcceptance({ expectedSha: SHA, observation: observation(),
      outputRoot, expectedUid: process.getuid(), nowMs: NOW, requestNonce: H('9') }));
  }
});

test('SIGTERM and SIGKILL at every runtime publication boundary preserve exact recoverable evidence', (t) => {
  const boundaries = [...Object.keys(producer.ARTIFACT_FILES).map((key) => `after-artifact:${key}`),
    'after-receipt', 'after-request', 'before-finalizer',
    'artifact:provenance:after-open', 'artifact:provenance:after-write',
    'artifact:provenance:after-fsync', 'artifact:provenance:after-link-before-journal',
    'artifact:provenance:after-unlink-before-journal'];
  const modulePath = require.resolve('./produce-admin-control-plane-runtime-acceptance.cjs');
  const childSource = `'use strict';
const fs = require('node:fs');
const producer = require(${JSON.stringify(modulePath)});
const observation = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
producer.produceRuntimeAcceptance({ expectedSha: ${JSON.stringify(SHA)}, observation,
  outputRoot: process.argv[2], expectedUid: process.getuid(), nowMs: ${NOW},
  requestNonce: process.argv[3], checkpoint: (name) => {
    if (name === process.argv[4]) process.kill(process.pid, process.argv[5]);
  } });`;
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    for (const [index, boundary] of boundaries.entries()) {
      const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-runtime-signal-'));
      fs.chmodSync(outputRoot, 0o700);
      t.after(() => fs.rmSync(outputRoot, { recursive: true, force: true }));
      const input = path.join(outputRoot, 'observation.input');
      fs.writeFileSync(input, JSON.stringify(observation()), { mode: 0o600 });
      const nonce = producer.sha256(Buffer.from(`${signal}:${index}`));
      const child = spawnSync(process.execPath,
        ['-e', childSource, input, outputRoot, nonce, boundary, signal], { encoding: 'utf8' });
      assert.equal(child.signal, signal, `${signal}:${boundary}:${child.stderr}`);
      fs.unlinkSync(input);
      assert.equal(producer.recoverRuntimeAcceptance({ expectedSha: SHA, outputRoot,
        expectedUid: process.getuid(), requestNonce: nonce }).status, 'recovered');
      assert.throws(() => producer.produceRuntimeAcceptance({ expectedSha: SHA,
        observation: observation(), outputRoot, expectedUid: process.getuid(), nowMs: NOW,
        requestNonce: nonce }), /fresh nonce|replay/i);
    }
  }
});

test('runtime recovery rejects same-size foreign replacement without deleting it', (t) => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-runtime-foreign-'));
  fs.chmodSync(outputRoot, 0o700);
  t.after(() => fs.rmSync(outputRoot, { recursive: true, force: true }));
  const nonce = H('7');
  assert.throws(() => producer.produceRuntimeAcceptance({ expectedSha: SHA, observation: observation(),
    outputRoot, expectedUid: process.getuid(), nowMs: NOW, requestNonce: nonce,
    checkpoint: (name) => { if (name === 'after-artifact:provenance') throw new Error('crash'); } }), /crash/);
  const artifact = path.join(outputRoot, producer.ARTIFACT_FILES.provenance);
  const original = fs.readFileSync(artifact);
  const foreign = Buffer.alloc(original.length, 0x78);
  fs.writeFileSync(artifact, foreign, { mode: 0o600 });
  assert.throws(() => producer.recoverRuntimeAcceptance({ expectedSha: SHA, outputRoot,
    expectedUid: process.getuid(), requestNonce: nonce }), /foreign|replacement|digest/i);
  assert.equal(fs.readFileSync(artifact).equals(foreign), true);
});

test('runtime recovery rejects a byte-identical foreign inode and never mutates foreign journal next state', (t) => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-runtime-identical-foreign-'));
  fs.chmodSync(outputRoot, 0o700);
  t.after(() => fs.rmSync(outputRoot, { recursive: true, force: true }));
  const nonce = H('6');
  assert.throws(() => producer.produceRuntimeAcceptance({ expectedSha: SHA, observation: observation(),
    outputRoot, expectedUid: process.getuid(), nowMs: NOW, requestNonce: nonce,
    checkpoint: (name) => { if (name === 'after-artifact:provenance') throw new Error('crash'); } }), /crash/);
  const artifact = path.join(outputRoot, producer.ARTIFACT_FILES.provenance);
  const identical = fs.readFileSync(artifact);
  const original = fs.statSync(artifact);
  fs.renameSync(artifact, `${artifact}.owned`);
  fs.writeFileSync(artifact, identical, { mode: 0o600 });
  assert.notEqual(fs.statSync(artifact).ino, original.ino);
  const journal = producer.runtimeJournalPath(outputRoot, nonce);
  const foreignNext = `${journal}.next`;
  fs.writeFileSync(foreignNext, 'foreign-journal-next\n', { mode: 0o600 });
  assert.throws(() => producer.recoverRuntimeAcceptance({ expectedSha: SHA, outputRoot,
    expectedUid: process.getuid(), requestNonce: nonce }), /foreign|replacement|inode/i);
  assert.equal(fs.readFileSync(artifact).equals(identical), true);
  assert.equal(fs.readFileSync(foreignNext, 'utf8'), 'foreign-journal-next\n');
});

test('successful runtime recovery leaves an unrecorded foreign journal next object untouched', (t) => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-runtime-foreign-next-'));
  fs.chmodSync(outputRoot, 0o700);
  t.after(() => fs.rmSync(outputRoot, { recursive: true, force: true }));
  const nonce = H('4');
  assert.throws(() => producer.produceRuntimeAcceptance({ expectedSha: SHA, observation: observation(),
    outputRoot, expectedUid: process.getuid(), nowMs: NOW, requestNonce: nonce,
    checkpoint: (name) => { if (name === 'after-artifact:provenance') throw new Error('crash'); } }), /crash/);
  const journal = producer.runtimeJournalPath(outputRoot, nonce);
  const foreignNext = `${journal}.next`;
  fs.writeFileSync(foreignNext, 'unrecorded-foreign-next\n', { mode: 0o600 });
  assert.equal(producer.recoverRuntimeAcceptance({ expectedSha: SHA, outputRoot,
    expectedUid: process.getuid(), requestNonce: nonce }).status, 'recovered');
  assert.equal(fs.readFileSync(foreignNext, 'utf8'), 'unrecorded-foreign-next\n');
});

test('runtime journal binds the per-request staged inode before final link and exposes internal kill windows', (t) => {
  const internal = ['after-open', 'after-write', 'after-fsync', 'after-link-before-journal',
    'after-unlink-before-journal'];
  for (const window of internal) {
    const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-runtime-internal-window-'));
    fs.chmodSync(outputRoot, 0o700);
    t.after(() => fs.rmSync(outputRoot, { recursive: true, force: true }));
    const nonce = producer.sha256(Buffer.from(window));
    assert.throws(() => producer.produceRuntimeAcceptance({ expectedSha: SHA, observation: observation(),
      outputRoot, expectedUid: process.getuid(), nowMs: NOW, requestNonce: nonce,
      checkpoint: (name) => {
        if (name === `artifact:provenance:${window}`) throw new Error(`kill:${window}`);
      } }), new RegExp(`kill:${window}`));
    const journalPath = producer.runtimeJournalPath(outputRoot, nonce);
    const journal = JSON.parse(fs.readFileSync(journalPath));
    const binding = journal.outputs[0];
    assert.match(binding.tempPath, new RegExp(nonce));
    if (['after-link-before-journal', 'after-unlink-before-journal'].includes(window)) {
      assert.equal(Number.isSafeInteger(binding.dev), true);
      assert.equal(Number.isSafeInteger(binding.ino), true);
    }
    assert.equal(producer.recoverRuntimeAcceptance({ expectedSha: SHA, outputRoot,
      expectedUid: process.getuid(), requestNonce: nonce }).status, 'recovered');
    assert.doesNotThrow(() => producer.produceRuntimeAcceptance({ expectedSha: SHA,
      observation: observation(), outputRoot, expectedUid: process.getuid(), nowMs: NOW,
      requestNonce: H('5') }));
  }
});

test('runtime recovery quarantines a swap after final identity check without deleting foreign bytes', (t) => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-runtime-final-swap-'));
  fs.chmodSync(outputRoot, 0o700);
  t.after(() => fs.rmSync(outputRoot, { recursive: true, force: true }));
  const nonce = H('3');
  assert.throws(() => producer.produceRuntimeAcceptance({ expectedSha: SHA, observation: observation(),
    outputRoot, expectedUid: process.getuid(), nowMs: NOW, requestNonce: nonce,
    checkpoint: (name) => { if (name === 'after-artifact:provenance') throw new Error('crash'); } }), /crash/);
  const artifact = path.join(outputRoot, producer.ARTIFACT_FILES.provenance);
  const ownedAway = `${artifact}.attacker-moved-owned`;
  const foreign = Buffer.from('foreign-runtime-replacement');
  assert.throws(() => producer.recoverRuntimeAcceptance({ expectedSha: SHA, outputRoot,
    expectedUid: process.getuid(), requestNonce: nonce,
    beforeQuarantineRename: ({ path: candidate }) => {
      if (candidate !== artifact) return;
      fs.renameSync(candidate, ownedAway);
      fs.writeFileSync(candidate, foreign, { mode: 0o600 });
    },
  }), /foreign|quarantine|replacement|inode/i);
  const surviving = fs.readdirSync(outputRoot).map((name) => path.join(outputRoot, name))
    .filter((file) => fs.lstatSync(file).isFile())
    .some((file) => fs.readFileSync(file).equals(foreign));
  assert.equal(surviving, true, 'late foreign replacement bytes must survive recovery');
});

test('runtime quarantine move is destination-no-replace across final race and replay', (t) => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-runtime-destination-race-'));
  fs.chmodSync(outputRoot, 0o700);
  t.after(() => fs.rmSync(outputRoot, { recursive: true, force: true }));
  const nonce = H('c');
  assert.throws(() => producer.produceRuntimeAcceptance({ expectedSha: SHA, observation: observation(),
    outputRoot, expectedUid: process.getuid(), nowMs: NOW, requestNonce: nonce,
    checkpoint: (name) => { if (name === 'after-artifact:provenance') throw new Error('crash'); } }), /crash/);
  const foreign = Buffer.from('foreign-quarantine-destination');
  let destination;
  assert.throws(() => producer.recoverRuntimeAcceptance({ expectedSha: SHA, outputRoot,
    expectedUid: process.getuid(), requestNonce: nonce,
    beforeQuarantineRename: ({ quarantinePath }) => {
      if (destination) return;
      destination = quarantinePath;
      fs.writeFileSync(destination, foreign, { mode: 0o600 });
    },
  }), /occupied|no-replace|foreign|quarantine/i);
  assert.equal(fs.readFileSync(destination).equals(foreign), true);
  assert.throws(() => producer.recoverRuntimeAcceptance({ expectedSha: SHA, outputRoot,
    expectedUid: process.getuid(), requestNonce: nonce }), /occupied|ambiguous|foreign|quarantine/i);
  assert.equal(fs.readFileSync(destination).equals(foreign), true);
});

test('runtime quarantine recovers an exact crash after no-replace link before source unlink', (t) => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-runtime-link-crash-'));
  fs.chmodSync(outputRoot, 0o700);
  t.after(() => fs.rmSync(outputRoot, { recursive: true, force: true }));
  const nonce = H('d');
  assert.throws(() => producer.produceRuntimeAcceptance({ expectedSha: SHA, observation: observation(),
    outputRoot, expectedUid: process.getuid(), nowMs: NOW, requestNonce: nonce,
    checkpoint: (name) => { if (name === 'after-artifact:provenance') throw new Error('crash'); } }), /crash/);
  let linked;
  assert.throws(() => producer.recoverRuntimeAcceptance({ expectedSha: SHA, outputRoot,
    expectedUid: process.getuid(), requestNonce: nonce,
    afterQuarantineLink: (event) => { linked = event; throw new Error('SIGKILL-after-quarantine-link'); },
  }), /SIGKILL-after-quarantine-link/);
  assert.ok(linked && fs.existsSync(linked.path) && fs.existsSync(linked.quarantinePath));
  assert.equal(fs.statSync(linked.path).ino, fs.statSync(linked.quarantinePath).ino);
  assert.equal(producer.recoverRuntimeAcceptance({ expectedSha: SHA, outputRoot,
    expectedUid: process.getuid(), requestNonce: nonce }).status, 'recovered');
  assert.equal(fs.existsSync(linked.path), false);
  assert.equal(fs.existsSync(linked.quarantinePath), true);
});

test('runtime quarantine never path-unlinks a foreign source after link or during half-link replay', (t) => {
  const runScenario = (label, replay) => {
    const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), `neryth-runtime-source-race-${label}-`));
    fs.chmodSync(outputRoot, 0o700);
    t.after(() => fs.rmSync(outputRoot, { recursive: true, force: true }));
    const nonce = label === 'normal' ? H('e') : H('f');
    assert.throws(() => producer.produceRuntimeAcceptance({ expectedSha: SHA, observation: observation(),
      outputRoot, expectedUid: process.getuid(), nowMs: NOW, requestNonce: nonce,
      checkpoint: (name) => { if (name === 'after-artifact:provenance') throw new Error('crash'); } }), /crash/);
    if (replay) {
      assert.throws(() => producer.recoverRuntimeAcceptance({ expectedSha: SHA, outputRoot,
        expectedUid: process.getuid(), requestNonce: nonce,
        afterQuarantineLink: () => { throw new Error('SIGKILL'); } }), /SIGKILL/);
    }
    const foreign = Buffer.from(`foreign-runtime-source-${label}`);
    const swap = (event) => {
      fs.renameSync(event.path, `${event.path}.owned-away`);
      fs.writeFileSync(event.path, foreign, { mode: 0o600 });
    };
    assert.throws(() => producer.recoverRuntimeAcceptance({ expectedSha: SHA, outputRoot,
      expectedUid: process.getuid(), requestNonce: nonce,
      afterQuarantineLink: replay ? () => {} : swap,
      beforeReplaySourceRemoval: replay ? swap : () => {},
    }), /foreign|source|quarantine|inode/i);
    const survivors = fs.readdirSync(outputRoot).map((name) => path.join(outputRoot, name))
      .filter((candidate) => fs.lstatSync(candidate).isFile())
      .some((candidate) => fs.readFileSync(candidate).equals(foreign));
    assert.equal(survivors, true, `${label} foreign source bytes must survive`);
  };
  runScenario('normal', false);
  runScenario('replay', true);
});

test('CLI accepts only exact SHA and cannot import caller-authored booleans, hashes, or observations', () => {
  assert.deepEqual(producer.parseCli(['--expected-sha', SHA]), { mode: 'produce', expectedSha: SHA });
  assert.deepEqual(producer.parseCli(['--preflight', '--expected-sha', SHA]), { mode: 'preflight', expectedSha: SHA });
  assert.deepEqual(producer.parseCli(['--verify-install', '--expected-sha', SHA]), { mode: 'verify-install', expectedSha: SHA });
  assert.deepEqual(producer.parseCli(['--recover', '--expected-sha', SHA, '--request-nonce', H('7')]),
    { mode: 'recover', expectedSha: SHA, requestNonce: H('7') });
  for (const argv of [
    ['--expected-sha', SHA, '--observation', '/tmp/forged.json'],
    ['--expected-sha', SHA, '--auto-recharge', 'false'],
    ['--expected-sha', SHA, '--evidence-digest', H('1')],
    ['--expected-sha', 'short'],
  ]) assert.throws(() => producer.parseCli(argv), /Usage|SHA/i);
});

test('artifact layout and trust roots are fixed and separate from cutover receipt signing', () => {
  assert.equal(producer.RECEIPT_PATH, '/var/lib/neryth/admin-control-plane-cutover/runtime-acceptance.json');
  assert.equal(producer.SIGNATURE_PATH, `${producer.RECEIPT_PATH}.sig`);
  assert.equal(producer.SIGNING_REQUEST_PATH, `${producer.RECEIPT_PATH}.signing-request.json`);
  assert.equal(producer.SIGNATURE_FINALIZER_PATH,
    '/usr/local/libexec/neryth-gate/finalize-admin-runtime-acceptance-signature');
  assert.equal(producer.SIGNING_PRINCIPAL, 'neryth-admin-runtime-acceptance-v1');
  assert.equal(producer.SIGNING_NAMESPACE, 'neryth-admin-runtime-acceptance');
  assert.equal(producer.TRUST_ROOT_PATH, '/etc/neryth/admin-runtime-acceptance.allowed_signers');
  assert.equal(producer.OBSERVER_PATH, '/usr/local/libexec/neryth-gate/neryth-admin-runtime-observer.cjs');
  assert.equal(producer.BILLING_RECEIPT_PATH,
    '/var/lib/neryth/admin-control-plane-cutover/openai-billing-readback.json');
  assert.equal(producer.BILLING_TRUST_ROOT_PATH, '/etc/neryth/openai-billing.allowed_signers');
  assert.equal(producer.BACKUP_RECEIPT_PATH,
    '/var/lib/neryth/admin-control-plane-cutover/owner-mac-backup-restore.json');
  assert.equal(producer.BACKUP_TRUST_ROOT_PATH, '/etc/neryth/owner-mac-recovery.allowed_signers');
  const source = fs.readFileSync(require.resolve('./produce-admin-control-plane-runtime-acceptance.cjs'), 'utf8');
  assert.doesNotMatch(source, /SIGNER_PATH|private[-_ ]?key|runtime-acceptance-sign['"]/i);
  assert.deepEqual(Object.values(producer.ARTIFACT_FILES), [
    'runtime-provenance.evidence.json', 'runtime-ai.evidence.json',
    'runtime-email-storage.evidence.json', 'runtime-malware.evidence.json',
    'runtime-monitor-zero-incidents.evidence.json', 'runtime-backup-restore.evidence.json',
  ]);
});

test('installed producer authority rejects observer drift, writable source, and path substitution', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-runtime-authority-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.chmodSync(root, 0o700);
  const sourceRoot = path.join(root, 'source');
  const scripts = path.join(sourceRoot, 'scripts');
  fs.mkdirSync(scripts, { recursive: true, mode: 0o700 });
  const bytes = fs.readFileSync(require.resolve('./produce-admin-control-plane-runtime-acceptance.cjs'));
  const sourcePath = path.join(scripts, 'produce-admin-control-plane-runtime-acceptance.cjs');
  const samplerSourcePath = path.join(scripts, 'sample-server-switch-candidate-resources.sh');
  const installedProducer = path.join(root, 'producer.cjs');
  const installedObserver = path.join(root, 'observer.cjs');
  const installedSampler = path.join(root, 'sampler.sh');
  for (const file of [sourcePath, installedProducer, installedObserver]) fs.writeFileSync(file, bytes, { mode: 0o600 });
  const samplerBytes = Buffer.from('#!/bin/sh\nexit 0\n');
  for (const file of [samplerSourcePath, installedSampler]) fs.writeFileSync(file, samplerBytes, { mode: 0o600 });
  fs.chmodSync(installedSampler, 0o500);
  const receipt = path.join(root, 'install.json');
  const signature = `${receipt}.sig`;
  const trust = path.join(root, 'allowed-signers');
  const value = { schemaVersion: 1, kind: 'neryth-runtime-acceptance-install', releaseSha: SHA,
    sourceRoot, sourceTree: 'b'.repeat(40), installedAt: '2026-08-21T10:00:00Z',
    files: { producer: { path: installedProducer, sha256: producer.sha256(bytes), bytes: bytes.length },
      observer: { path: installedObserver, sha256: producer.sha256(bytes), bytes: bytes.length },
      sampler: { path: installedSampler, sha256: producer.sha256(samplerBytes), bytes: samplerBytes.length } } };
  fs.writeFileSync(receipt, producer.canonicalBytes(value), { mode: 0o600 });
  fs.writeFileSync(signature, 'sig\n', { mode: 0o600 });
  fs.writeFileSync(trust, 'principal ssh-ed25519 QUFBQQ==\n', { mode: 0o600 });
  const options = { expectedSha: SHA, executablePath: installedProducer, receiptPath: receipt,
    signaturePath: signature, trustRootPath: trust, producerPath: installedProducer,
    observerPath: installedObserver, sourceRoot, expectedUid: process.getuid(), nowMs: NOW,
    repository: () => 'b'.repeat(40), spawn: () => ({ status: 0 }) };
  assert.equal(producer.verifyInstalledRuntimeAuthority(options).sourceSha256, producer.sha256(bytes));
  fs.appendFileSync(installedObserver, 'drift');
  assert.throws(() => producer.verifyInstalledRuntimeAuthority(options), /drifted/i);
  fs.writeFileSync(installedObserver, bytes, { mode: 0o600 });
  fs.chmodSync(sourcePath, 0o620);
  assert.throws(() => producer.verifyInstalledRuntimeAuthority(options), /authority is unsafe/i);
  fs.chmodSync(sourcePath, 0o600);
  fs.writeFileSync(sourcePath, Buffer.from('path swap'), { mode: 0o600 });
  assert.throws(() => producer.verifyInstalledRuntimeAuthority(options), /binding is invalid/i);
  const authoritySource = fs.readFileSync(require.resolve('./produce-admin-control-plane-runtime-acceptance.cjs'), 'utf8');
  assert.doesNotMatch(authoritySource, /installObserver\(/);
  assert.match(authoritySource, /renameSync\(temp, file\)/);
});

test('bounded observer derives runtime evidence and rejects live auto-reload', () => {
  const image = `sha256:${H('b')}`;
  const imageDigest = `registry.example/neryth-app@sha256:${H('c')}`;
  const daemonRootDigest = producer.sha256(Buffer.from('/var/lib/docker'));
  const daemonDigest = producer.sha256(producer.canonicalBytes({ schemaVersion: 1, id: 'daemon-runtime-01',
    serverVersion: '27.5.1', dockerRootDigest: daemonRootDigest }));
  const inspected = (service) => ({ Image: image, RestartCount: 0,
    State: { Running: true, Health: service === 'frontend' ? undefined : { Status: 'healthy' } } });
  const containers = { ids: { backend: 'backend', worker: 'worker' },
    inspected: { backend: inspected('backend'), worker: inspected('worker'), frontend: inspected('frontend'),
      db: inspected('db'), redis: inspected('redis'), clamav: inspected('clamav') },
    environment: observation().runtimeEnvironment, releaseSha: SHA };
  const backupValue = { targetDatabase: 'neryth_cutover_rehearsal', backupKind: 'runtime-acceptance',
    backupManifestSha256: H('1'), manifestSignatureVerified: true,
    databaseCiphertextSha256: H('2'), databaseCiphertextVerified: true,
    uploadsCiphertextSha256: H('3'), uploadsCiphertextVerified: true,
    disposableDatabaseCreated: true, disposableDatabaseIdentitySha256: H('4'),
    sourceAdminDigest: H('e'), restoredAdminDigest: H('e'),
    disposableDatabaseDropped: true, restoreLogSha256: H('5') };
  const dependencies = { nowMs: NOW,
    verifyAuthority: () => ({ receiptSha256: H('1') }), observeContainers: () => containers,
    verifyPreparedImage: () => ({ backendImageId: image, backendImageDigest: imageDigest, daemonDigest }),
    observeImmutableImage: () => ({ backendImageId: image, backendImageDigest: imageDigest }),
    observeReleaseImages: () => ({ frontendImageId: `sha256:${H('f')}`, frontendSourceRevision: SHA }),
    daemon: { ID: 'daemon-runtime-01', ServerVersion: '27.5.1', DockerRootDir: '/var/lib/docker' },
    daemonAfter: { ID: 'daemon-runtime-01', ServerVersion: '27.5.1', DockerRootDir: '/var/lib/docker' },
    billing: () => ({ value: { provider: 'openai', accountScope: 'authenticated-owner-account',
      authenticated: true, settingsSurface: 'billing-overview', autoRechargeEnabled: false,
      observedAt: '2026-08-21T10:00:00Z', captureSha256: H('1') }, sha256: H('6') }),
    backup: () => ({ value: backupValue, sha256: H('7') }),
    observeAI: () => observation().aiProbe,
    observeClamav: () => observation().malware, observeZeros: () => observation().zeros,
    observeOriginPolicy: () => true };
  const input = { expectedSha: SHA, targetDatabase: 'neryth_cutover_rehearsal',
    targetContextSha256: H('a'), installReceiptSha256: H('1') };
  producer.validateObservation(producer.measureRuntime(input, dependencies), SHA, NOW);
  producer.preflightRuntime(SHA, { nowMs: NOW, outputPaths: [],
    verifyAuthority: () => ({ receiptSha256: H('1') }),
    verifyTarget: () => ({ targetDatabase: 'neryth_cutover_rehearsal', sha256: H('a') }),
    observeContainers: dependencies.observeContainers,
    verifyPreparedImage: () => ({ backendImageId: image, backendImageDigest: imageDigest, daemonDigest }),
    observeImmutableImage: () => ({ backendImageId: image, backendImageDigest: imageDigest }),
    observeReleaseImages: dependencies.observeReleaseImages,
    billing: dependencies.billing, backup: dependencies.backup });
  assert.throws(() => producer.measureRuntime(input, { ...dependencies,
    billing: () => ({ value: { provider: 'openai', accountScope: 'authenticated-owner-account',
      authenticated: true, settingsSurface: 'billing-overview', autoRechargeEnabled: true,
      observedAt: '2026-08-21T10:00:00Z' }, sha256: H('6') }) }), /billing authority/i);
  assert.throws(() => producer.preflightRuntime(SHA, { nowMs: NOW, outputPaths: [],
    verifyAuthority: () => ({ receiptSha256: H('1') }),
    verifyTarget: () => ({ targetDatabase: 'neryth_cutover_rehearsal', sha256: H('a') }),
    observeContainers: dependencies.observeContainers,
    verifyPreparedImage: () => ({ backendImageId: image, backendImageDigest: imageDigest, daemonDigest }),
    observeImmutableImage: () => ({ backendImageId: image, backendImageDigest: imageDigest }),
    observeReleaseImages: dependencies.observeReleaseImages,
    backup: dependencies.backup,
    billing: () => ({ value: { provider: 'openai', accountScope: 'authenticated-owner-account',
      autoRechargeEnabled: true }, sha256: H('6') }) }), /billing authority/i);
  assert.throws(() => producer.measureRuntime(input, { ...dependencies,
    verifyPreparedImage: () => ({ backendImageId: image, backendImageDigest: imageDigest,
      daemonDigest: H('0') }) }), /signed prepare-target authority/i);
});

test('runtime provenance accepts only the signed prepare-target immutable RepoDigest', () => {
  const expected = { backendImageId: `sha256:${H('b')}`,
    backendImageDigest: `registry.example/neryth-app@sha256:${H('c')}` };
  assert.deepEqual(producer.validateImmutableImage({ Id: expected.backendImageId,
    RepoDigests: [expected.backendImageDigest] }, expected), expected);
  assert.throws(() => producer.validateImmutableImage({ Id: expected.backendImageId, RepoDigests: [] }, expected),
    /RepoDigest|immutable image/i);
  assert.throws(() => producer.validateImmutableImage({ Id: expected.backendImageId,
    RepoDigests: [`attacker.example/neryth-app@sha256:${H('d')}`] }, expected), /RepoDigest|immutable image/i);
});

test('running frontend image ID and OCI revision are exact-SHA bound', () => {
  const inspected = {
    backend: { Image: `sha256:${H('b')}` }, worker: { Image: `sha256:${H('b')}` },
    frontend: { Image: `sha256:${H('f')}` },
  };
  const observe = (argv) => [{ Id: argv[2], Config: { Labels: {
    'org.opencontainers.image.revision': SHA,
  } } }];
  assert.deepEqual(producer.observeReleaseImages(inspected, SHA, observe), {
    frontendImageId: inspected.frontend.Image, frontendSourceRevision: SHA,
  });
  assert.throws(() => producer.observeReleaseImages(inspected, SHA, (argv) => [{ Id: argv[2],
    Config: { Labels: { 'org.opencontainers.image.revision': argv[2] === inspected.frontend.Image
      ? 'b'.repeat(40) : SHA } } }]), /frontend.*revision|release binding/i);
});

test('prepare-target image authority is canonical, separately signed, target-bound, and fresh', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-prepared-image-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const contextPath = path.join(root, '03-prepare-target.receipt.json');
  const signaturePath = `${contextPath}.sig`;
  const trustRootPath = path.join(root, 'allowed-signers');
  const value = { schemaVersion: 1, kind: 'neryth-admin-control-plane-cutover-mode-receipt',
    mode: 'prepare-target', releaseSha: SHA, targetDatabase: 'neryth_cutover_rehearsal',
    migrationManifestDigest: H('1'), completedAt: '2026-08-21T10:00:00Z', schemaDigest: H('2'),
    migration: { ledgerDigest: H('3'), rowCount: 1, failedRows: 0, rolledBackRows: 0,
      duplicateRows: 0, extraRows: 0, missingRows: 0, secondDeploySchemaDigest: H('2'),
      secondDeployLedgerDigest: H('3'), backendImageId: `sha256:${H('b')}`,
      backendImageDigest: `registry.example/neryth-app@sha256:${H('c')}`, daemonDigest: H('d') },
    firstTargetWrite: false };
  fs.writeFileSync(contextPath, producer.canonicalBytes(value), { mode: 0o600 });
  fs.writeFileSync(signaturePath, 'signature\n', { mode: 0o600 });
  fs.writeFileSync(trustRootPath, 'principal ssh-ed25519 QUFBQQ==\n', { mode: 0o600 });
  const options = { expectedSha: SHA, targetDatabase: value.targetDatabase, contextPath, signaturePath,
    trustRootPath, expectedUid: process.getuid(), nowMs: NOW, spawn: () => ({ status: 0 }) };
  assert.deepEqual(producer.verifyPreparedImageContext(options), {
    backendImageId: value.migration.backendImageId, backendImageDigest: value.migration.backendImageDigest,
    daemonDigest: H('d'), contextSha256: producer.sha256(producer.canonicalBytes(value)),
  });
  assert.throws(() => producer.verifyPreparedImageContext({ ...options, spawn: () => ({ status: 1 }) }),
    /verification failed/i);
  assert.throws(() => producer.verifyPreparedImageContext({ ...options,
    targetDatabase: 'neryth_cutover_final' }), /identity/i);
});

test('active OpenAI evidence must prove bounded chat and 1536-dimension embedding calls', () => {
  const input = observation().aiProbe;
  assert.deepEqual(producer.validateOpenAIProbe(input, NOW), input);
  for (const mutate of [
    (value) => { value.chat.requestedModel = 'gpt-4o'; },
    (value) => { value.chat.responseIdSha256 = 'manual-pass'; },
    (value) => { value.embedding.observedModel = 'text-embedding-ada-002'; },
    (value) => { value.embedding.vectorDimensions = 1535; },
    (value) => { value.embedding.completedAt = '2026-08-21T09:00:00Z'; },
  ]) {
    const value = JSON.parse(JSON.stringify(input)); mutate(value);
    assert.throws(() => producer.validateOpenAIProbe(value, NOW), /OpenAI|chat|embedding|stale/i);
  }
});

test('active OpenAI probes bind provider request IDs and never require an embedding body ID', () => {
  const expected = observation().aiProbe;
  const result = producer.observeOpenAIProvider('backend-container', (argv, label) => {
    assert.equal(label, 'bounded OpenAI chat and embedding probes');
    assert.deepEqual(argv.slice(0, 4), ['exec', 'backend-container', 'node', '-e']);
    const source = argv[4];
    assert.match(source, /headers\['x-request-id'\]/);
    assert.match(source, /requestId/);
    assert.doesNotMatch(source, /embedding\.id/);
    assert.match(source, /typeof embeddingResponse\.requestId/);
    return expected;
  });
  assert.deepEqual(result, expected);
});
