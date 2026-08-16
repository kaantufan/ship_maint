'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const structuredClone = globalThis.structuredClone;

const contract = require('./staging-gate-contract.cjs');
const runtime = require('./staging-adapter-runtime.cjs');
const journal = require('./staging-transaction-journal.cjs');

function baseEvidence(definition) {
  const hashes = (value) => value.repeat(64);
  const observationsByGate = {
    backupRestore: { backupArtifactSha256: hashes('1'), backupSignatureSha256: hashes('2'), sourceInventorySha256: hashes('3'), restoredInventorySha256: hashes('3'), restoredFixtureCount: 2, residualFixtureCount: 0 },
    failedDeploy: { baselineImageSetSha256: hashes('1'), candidateImageSetSha256: hashes('b'), rollbackImageSetSha256: hashes('1'), baselineSourceSha: 'f'.repeat(40), candidateSourceSha: 'a'.repeat(40), rollbackSourceSha: 'f'.repeat(40), failureReadbackSha256: hashes('2'), healthReadbackSha256: hashes('3'), failedTransactionCount: 1 },
    forwardFix: { failedMigrationSha256: hashes('1'), repairMigrationSha256: hashes('2'), schemaBeforeSha256: hashes('3'), schemaAfterFailureSha256: hashes('6'), schemaAfterRepairSha256: hashes('4'), failedMigrationCount: 1, pendingMigrationCount: 0, writerReadbackSha256: hashes('5') },
    redisOutage: { submittedCount: 5, terminalCount: 5, uniqueTerminalCount: 5, waitingCount: 0, activeCount: 0, delayedCount: 0, failedCount: 0, lostCount: 0, duplicateCount: 0 },
    providerOutage: { mailIdentitySha256: hashes('4'), mailRouteReadbackSha256: hashes('5'), mailRestoredRouteReadbackSha256: hashes('5'), mailOutageCount: 1, mailRecoveryCount: 1, mailResidualCount: 0, aiIdentitySha256: hashes('7'), aiChatReadbackSha256: hashes('8'), aiEmbeddingReadbackSha256: hashes('9'), aiOutageCount: 1, aiRecoveryCount: 1, aiResidualCount: 0, storageIdentitySha256: hashes('a'), storageReadbackSha256: hashes('b'), storageOutageCount: 1, storageRecoveryCount: 1, storageResidualCount: 0, preexistingSignedUrlCount: 2, signedUrlMaxTtlSeconds: 600, signedUrlDrainDurationSeconds: 600, signedUrlExpiredCount: 2, signedUrlPostExpiryDeniedCount: 2, signedUrlExpiryReadbackSha256: hashes('f'), scannerIdentitySha256: hashes('c'), scannerImageDigest: `sha256:${hashes('d')}`, scannerDefinitionsDigest: `sha256:${hashes('e')}`, scannerCleanCount: 1, scannerInfectedCount: 1, scannerFailedCount: 1, scannerRagExcludedCount: 2, scannerResidualCount: 0, productionCredentialMatchCount: 0 },
    secretRotation: { preCurrentAcceptedCount: 1, preReplacementRejectedCount: 1, overlapCurrentAcceptedCount: 1, overlapReplacementAcceptedCount: 1, postCurrentRejectedCount: 1, postReplacementAcceptedCount: 1, revokedFixtureResidualCount: 0 },
    sentry: { sentryProjectSha256: hashes('1'), releaseSha: 'a'.repeat(40), environmentSha256: hashes('2'), deliveredEventSha256: hashes('3'), sourceMapUploadSha256: hashes('4'), sourceMapReadbackSha256: hashes('4'), uploadedFileCount: 2, symbolicatedFrameSha256: hashes('5'), deliveredEventCount: 1, issueResidualCount: 0, productionProjectMatchCount: 0 },
    cloudflareWaf: { baselineRulesetSha256: hashes('1'), mutatedRulesetSha256: hashes('2'), restoredRulesetSha256: hashes('1'), productionRulesetBeforeSha256: hashes('3'), productionRulesetAfterSha256: hashes('3'), tunnelRouteSha256: hashes('4'), challengeCount: 1, blockCount: 1, allowCount: 1, temporaryRuleCountAfter: 0 },
  };
  return {
    schemaVersion: 2,
    scope: 'neryth-production-like-staging-adapter-evidence',
    gate: definition.slug,
    runId: '20260814T010203Z-runtime',
    sourceSha: 'a'.repeat(40),
    rehearsalManifestSha256: 'd'.repeat(64),
    imageManifestSha256: 'b'.repeat(64),
    credentialPolicySha256: '9'.repeat(64),
    adapterExecutableSha256: 'e'.repeat(64),
    adapterConfigSha256: 'f'.repeat(64),
    targetSha256: 'c'.repeat(64),
    targetDescriptorVerified: true,
    status: 'PASS',
    assertions: Object.fromEntries(definition.assertions.map((name) => [name, true])),
    observations: observationsByGate[definition.key],
    cleanup: Object.fromEntries(contract.CLEANUP_COUNT_KEYS.map((key) => [key, 0])),
  };
}

function evidenceContext(definition, evidence) {
  return {
    definition,
    runId: evidence.runId,
    sourceSha: evidence.sourceSha,
    rehearsalManifestSha256: evidence.rehearsalManifestSha256,
    imageManifestSha256: evidence.imageManifestSha256,
    credentialPolicySha256: evidence.credentialPolicySha256,
    adapterExecutableSha256: evidence.adapterExecutableSha256,
    adapterConfigSha256: evidence.adapterConfigSha256,
    targetSha256: evidence.targetSha256,
    expectations: {
      baselineImageSetSha256: '1'.repeat(64), candidateImageSetSha256: 'b'.repeat(64), baselineSourceSha: 'f'.repeat(40),
      mailIdentitySha256: '4'.repeat(64), aiIdentitySha256: '7'.repeat(64), storageIdentitySha256: 'a'.repeat(64), scannerIdentitySha256: 'c'.repeat(64),
      scannerImageDigest: `sha256:${'d'.repeat(64)}`, scannerDefinitionsDigest: `sha256:${'e'.repeat(64)}`,
      sentryProjectSha256: '1'.repeat(64), environmentSha256: '2'.repeat(64), hiddenSourceMapSetSha256: '4'.repeat(64), tunnelRouteSha256: '4'.repeat(64),
    },
  };
}

function spawnOptions(directory, executablePath, timeoutMs) {
  return {
    executablePath,
    phase: 'execute',
    gate: 'backup-restore',
    rehearsalManifestPath: path.join(directory, 'rehearsal.json'),
    configPath: path.join(directory, 'config.json'),
    outputPath: path.join(directory, 'evidence.json'),
    runId: '20260814T010203Z-runtime',
    sourceSha: 'a'.repeat(40),
    rehearsalManifestSha256: 'd'.repeat(64),
    imageManifestSha256: 'b'.repeat(64),
    credentialPolicySha256: '9'.repeat(64),
    adapterExecutableSha256: 'e'.repeat(64),
    adapterConfigSha256: 'f'.repeat(64),
    targetSha256: 'c'.repeat(64),
    timeoutMs,
  };
}

test('cloudflared readiness polling retries only the exact not-yet-published artifact', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-connector-ready-'));
  const readyPath = path.join(directory, 'connector-ready.json');
  try {
    assert.equal(runtime.isPendingConnectorReadiness(
      new contract.BlockedExternalInputError('cloudflared readiness artifact is missing'),
      readyPath,
    ), true);
    assert.equal(runtime.isPendingConnectorReadiness(
      new contract.GuardError('cloudflared readiness artifact binding is invalid'),
      readyPath,
    ), false);
    fs.writeFileSync(readyPath, '{}', { mode: 0o600 });
    assert.equal(runtime.isPendingConnectorReadiness(
      new contract.BlockedExternalInputError('cloudflared readiness artifact is missing'),
      readyPath,
    ), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('connector failure cancels and drains the active adapter before the race rejects', async () => {
  let cancelReason = null;
  let adapterSettled = false;
  let rejectAdapter;
  const adapterPromise = new Promise((resolve, reject) => { rejectAdapter = reject; });
  adapterPromise.cancel = (reason) => {
    cancelReason = reason;
    adapterSettled = true;
    rejectAdapter(reason);
  };
  const connector = { terminalPromise: Promise.resolve({ status: 70 }) };
  await assert.rejects(
    runtime.raceAdapterWithConnector(adapterPromise, connector, 'backup-restore'),
    /cloudflared connector exited during backup-restore/i,
  );
  assert.match(cancelReason?.message || '', /cloudflared connector exited/i);
  assert.equal(adapterSettled, true, 'adapter cleanup must settle before connector failure escapes');
});

test('all eight gates require exact semantic assertions and cleanup, not exit zero', () => {
  for (const definition of contract.GATE_DEFINITIONS) {
    const evidence = baseEvidence(definition);
    assert.doesNotThrow(() => runtime.validateAdapterEvidence(evidence, evidenceContext(definition, evidence)));
    const missing = structuredClone(evidence);
    delete missing.assertions[definition.assertions[0]];
    assert.throws(() => runtime.validateAdapterEvidence(missing, evidenceContext(definition, evidence)), /assertion|schema|semantic/i, definition.slug);
    const dirty = structuredClone(evidence);
    dirty.cleanup.localObjectCount = 1;
    assert.throws(() => runtime.validateAdapterEvidence(dirty, evidenceContext(definition, evidence)), /cleanup/i, definition.slug);
    const unverifiedTarget = structuredClone(evidence);
    unverifiedTarget.targetDescriptorVerified = false;
    assert.throws(() => runtime.validateAdapterEvidence(unverifiedTarget, evidenceContext(definition, evidence)), /independently verify.*target descriptor/i, definition.slug);
  }
});

test('Cloudflare WAF evidence is bound to the exact hostname instead of a whole staging zone', () => {
  const definition = contract.GATE_DEFINITIONS.find((gate) => gate.key === 'cloudflareWaf');
  assert.deepEqual(definition.assertions, [
    'hostnameScopedWafVerified', 'accountZoneVerified', 'tunnelHostnameRouteVerified',
    'challengeVerified', 'blockVerified', 'allowVerified', 'productionRulesUnchanged',
    'temporaryRulesRemoved', 'rawResponseExcluded',
  ]);
  const legacy = baseEvidence(definition);
  delete legacy.assertions.hostnameScopedWafVerified;
  legacy.assertions.stagingZoneVerified = true;
  assert.throws(() => runtime.validateAdapterEvidence(legacy, evidenceContext(definition, legacy)), /assertion|schema|semantic/i);
});

test('provider evidence explicitly proves mail, AI, storage and scanner identity/outage/recovery/cleanup semantics', () => {
  const definition = contract.GATE_DEFINITIONS.find((gate) => gate.key === 'providerOutage');
  assert.deepEqual(definition.inputKeys, [
    'sendgridControlPlaneCredential', 'sendgridInvitationSmtpCredential',
    'openaiAdminReadCredential', 'openaiProjectServiceAccountCredential',
    'r2SecretAccessKeyCredential', 'scannerWriterCredential',
    'providerWorkloadAuthorizationCredential', 'providerDatabaseAppCredential',
  ]);
  assert.deepEqual(definition.assertions, [
    'mailScopeVerified', 'mailRouteVerified', 'mailOutageVerified', 'mailRecoveryVerified',
    'mailCleanupVerified', 'aiScopeVerified', 'aiChatModelVerified',
    'aiEmbeddingModelVerified', 'aiOutageVerified', 'aiRecoveryVerified', 'aiCleanupVerified',
    'storageScopeVerified', 'storageWriteReadDeleteVerified', 'storageOutageVerified',
    'storageRecoveryVerified', 'storageCleanupVerified', 'storageSignedUrlExpiryVerified', 'scannerImageDigestVerified',
    'scannerDefinitionsDigestVerified', 'scannerCleanVerdictVerified',
    'scannerInfectedVerdictVerified', 'scannerFailedVerdictVerified',
    'scannerRagExclusionVerified', 'scannerCleanupVerified', 'productionCredentialsExcluded',
  ]);

  for (const assertion of [
    'mailRouteVerified', 'aiEmbeddingModelVerified', 'storageWriteReadDeleteVerified',
    'scannerFailedVerdictVerified', 'productionCredentialsExcluded',
  ]) {
    const evidence = baseEvidence(definition);
    evidence.assertions[assertion] = false;
    assert.throws(() => runtime.validateAdapterEvidence(evidence, evidenceContext(definition, evidence)), /assertion|semantic|true/i, assertion);
  }
});

test('Sentry evidence binds project identity, source-map readback and production exclusion', () => {
  const definition = contract.GATE_DEFINITIONS.find((gate) => gate.key === 'sentry');
  assert.deepEqual(definition.inputKeys, ['sentryApiCredential', 'sentryIngestCredential']);
  assert.deepEqual(definition.assertions, [
    'eventDelivered', 'releaseCorrelated', 'environmentCorrelated', 'hashedEvidenceOnly',
    'projectIdentityVerified', 'sourceMapReadbackVerified', 'symbolicationVerified',
    'eventIssueRemoved', 'productionProjectExcluded',
  ]);
});

test('adapter evidence recursively rejects raw URL, hostname, IP, ID, body, token, DSN and secret fields', () => {
  const definition = contract.GATE_DEFINITIONS[0];
  for (const field of ['url', 'hostname', 'ip', 'zoneId', 'body', 'accessToken', 'dsn', 'credential', 'secret']) {
    const evidence = baseEvidence(definition);
    evidence.assertions[field] = field === 'body' ? { raw: true } : 'forbidden';
    assert.throws(() => runtime.validateAdapterEvidence(evidence, evidenceContext(definition, evidence)), /forbidden|schema|field/i, field);
  }
});

test('exclusive evidence reader rejects malformed exit-zero output and permissive files', (t) => {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-adapter-runtime-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const definition = contract.GATE_DEFINITIONS[0];
  const output = path.join(directory, `${definition.slug}.json`);
  fs.writeFileSync(output, '{"status":"PASS"}\n', { mode: 0o600 });
  assert.throws(() => runtime.readAndValidateEvidence(output, {
    definition,
    runId: '20260814T010203Z-runtime',
    sourceSha: 'a'.repeat(40),
    rehearsalManifestSha256: 'd'.repeat(64),
    imageManifestSha256: 'b'.repeat(64),
    credentialPolicySha256: '9'.repeat(64),
    adapterExecutableSha256: 'e'.repeat(64),
    adapterConfigSha256: 'f'.repeat(64),
    targetSha256: 'c'.repeat(64),
  }), /schema|evidence|semantic/i);
  fs.chmodSync(output, 0o640);
  assert.throws(() => runtime.readAndValidateEvidence(output, {
    definition,
    runId: '20260814T010203Z-runtime',
    sourceSha: 'a'.repeat(40),
    rehearsalManifestSha256: 'd'.repeat(64),
    imageManifestSha256: 'b'.repeat(64),
    credentialPolicySha256: '9'.repeat(64),
    adapterExecutableSha256: 'e'.repeat(64),
    adapterConfigSha256: 'f'.repeat(64),
    targetSha256: 'c'.repeat(64),
  }), /0600|mode/i);
});

test('adapter invocation uses a fixed argv contract and a minimal environment', async (t) => {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-adapter-spawn-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const executable = path.join(directory, 'capture.sh');
  const capture = path.join(directory, 'capture.json');
  fs.writeFileSync(executable, `#!/bin/sh\nprintf '%s\\n' "$@" > '${capture}.argv'\nenv | sort > '${capture}.env'\nexit 78\n`, { mode: 0o700 });
  fs.chmodSync(executable, 0o700);
  const result = await runtime.spawnAdapter({
    executablePath: executable,
    phase: 'execute',
    gate: 'backup-restore',
    rehearsalManifestPath: path.join(directory, 'rehearsal.json'),
    configPath: path.join(directory, 'config.json'),
    outputPath: path.join(directory, 'evidence.json'),
    runId: '20260814T010203Z-runtime',
    sourceSha: 'a'.repeat(40),
    rehearsalManifestSha256: 'd'.repeat(64),
    imageManifestSha256: 'b'.repeat(64),
    credentialPolicySha256: '9'.repeat(64),
    adapterExecutableSha256: 'e'.repeat(64),
    adapterConfigSha256: 'f'.repeat(64),
    targetSha256: 'c'.repeat(64),
    timeoutMs: 2_000,
  });
  assert.equal(result.status, 78);
  assert.deepEqual(fs.readFileSync(`${capture}.argv`, 'utf8').trim().split('\n'), [
    '--phase', 'execute', '--gate', 'backup-restore', '--run-id', '20260814T010203Z-runtime',
    '--source-sha', 'a'.repeat(40), '--rehearsal-manifest-sha256', 'd'.repeat(64),
    '--image-manifest-sha256', 'b'.repeat(64), '--credential-policy-sha256', '9'.repeat(64), '--adapter-executable-sha256', 'e'.repeat(64),
    '--adapter-config-sha256', 'f'.repeat(64), '--target-sha256', 'c'.repeat(64),
    '--rehearsal-manifest', path.join(directory, 'rehearsal.json'),
    '--config', path.join(directory, 'config.json'),
    '--output', path.join(directory, 'evidence.json'),
  ]);
  const environment = fs.readFileSync(`${capture}.env`, 'utf8');
  assert.doesNotMatch(environment, /HOME=|STAGING|DOCKER|COMPOSE|DATABASE|PROVIDER|CREDENTIAL/i);
  assert.match(environment, /^LANG=C$/m);
  assert.match(environment, /^LC_ALL=C$/m);
  assert.match(environment, /^PATH=\/usr\/bin:\/bin$/m);
});

test('adapter leader PID owns a detached process group that is empty before spawnAdapter resolves', async (t) => {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-adapter-pgid-'));
  fs.chmodSync(directory, 0o700);
  const executable = path.join(directory, 'background-descendant.cjs');
  const processRecord = path.join(directory, 'processes.json');
  fs.writeFileSync(executable, `#!${process.execPath}\n'use strict';\nconst fs=require('node:fs');\nconst {spawn}=require('node:child_process');\nconst descendant=spawn('/bin/sh',['-c','trap "" TERM INT HUP; while :; do /bin/sleep 1; done'],{stdio:'ignore'});\nfs.writeFileSync(${JSON.stringify(processRecord)},JSON.stringify({leader:process.pid,descendant:descendant.pid})+'\\n',{flag:'wx',mode:0o600});\nsetTimeout(()=>process.exit(0),50);\n`, { mode: 0o700 });
  fs.chmodSync(executable, 0o700);
  let pgid;
  t.after(() => {
    if (pgid) {
      try { process.kill(-pgid, 'SIGKILL'); } catch { /* verified absent or test cleanup */ }
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const result = await runtime.spawnAdapter({
    executablePath: executable,
    phase: 'execute',
    gate: 'backup-restore',
    rehearsalManifestPath: path.join(directory, 'rehearsal.json'),
    configPath: path.join(directory, 'config.json'),
    outputPath: path.join(directory, 'evidence.json'),
    runId: '20260814T010203Z-runtime',
    sourceSha: 'a'.repeat(40),
    rehearsalManifestSha256: 'd'.repeat(64),
    imageManifestSha256: 'b'.repeat(64),
    credentialPolicySha256: '9'.repeat(64),
    adapterExecutableSha256: 'e'.repeat(64),
    adapterConfigSha256: 'f'.repeat(64),
    targetSha256: 'c'.repeat(64),
    timeoutMs: 5_000,
  });
  assert.equal(result.status, 0);
  const record = JSON.parse(fs.readFileSync(processRecord, 'utf8'));
  pgid = record.leader;
  assert.ok(Number.isInteger(record.descendant) && record.descendant > 1);
  assert.throws(
    () => process.kill(-pgid, 0),
    (error) => error?.code === 'ESRCH',
    'the exact adapter-owned PGID must be empty before resolution',
  );
  pgid = undefined;
});

test('EPERM process-group probes fail closed and never resolve semantic PASS', async (t) => {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-adapter-eperm-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const executable = path.join(directory, 'fast.cjs');
  fs.writeFileSync(executable, `#!${process.execPath}\n'use strict';\nprocess.exit(0);\n`, { mode: 0o700 });
  fs.chmodSync(executable, 0o700);
  const originalKill = process.kill;
  process.kill = (pid, signal) => {
    if (pid < 0) {
      const error = new Error('operation not permitted');
      error.code = 'EPERM';
      throw error;
    }
    return originalKill.call(process, pid, signal);
  };
  try {
    await assert.rejects(runtime.spawnAdapter(spawnOptions(directory, executable, 2_000)), /EPERM|process-group.*failed/i);
  } finally {
    process.kill = originalKill;
  }
});

test('journal reload removes only the leased PG after a child inode rewrite and preserves resources', async (t) => {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-adapter-journal-reload-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const journalPath = path.join(directory, 'transaction.json');
  const context = {
    runId: '20260814T010203Z-runtime',
    sourceSha: 'a'.repeat(40),
    rehearsalManifestSha256: 'd'.repeat(64),
    targetSha256: 'c'.repeat(64),
  };
  const value = {
    schemaVersion: 1,
    scope: 'neryth-production-like-staging-transaction-journal',
    ...context,
    phase: 'executing',
    status: 'pending-recovery',
    resources: { localObjects: [], remoteObjects: [], productFixtures: [], processGroups: [] },
  };
  fs.writeFileSync(journalPath, contract.canonicalBytes(value), { flag: 'wx', mode: 0o600 });
  fs.chmodSync(journalPath, 0o600);
  const controller = {
    binding: journal.readTransactionJournal(journalPath, context),
    reload: () => journal.readTransactionJournal(journalPath, context),
  };
  const executable = path.join(directory, 'rewrite-journal.cjs');
  const childMarker = path.join(directory, 'child-rewrite-complete');
  fs.writeFileSync(executable, `#!${process.execPath}\n'use strict';\nconst fs=require('node:fs');\nconst file=process.argv[2];\nconst marker=process.argv[3];\nconst value=JSON.parse(fs.readFileSync(file));\nvalue.resources.localObjects.push({kind:'fixture',identity:'preserved-child-resource',ownershipSha256:'7'.repeat(64)});\nconst tmp=file+'.child';\nfs.writeFileSync(tmp,Buffer.from(JSON.stringify(value)+'\\n'),{flag:'wx',mode:0o600});\nfs.renameSync(tmp,file);\nfs.writeFileSync(marker,'ready\\n',{flag:'wx',mode:0o600});\nsetTimeout(()=>{},500);\n`, { mode: 0o700 });
  fs.chmodSync(executable, 0o700);
  const psBinding = contract.readBoundFile(fs.realpathSync.native('/bin/ps'), {
    label: 'test ps', maxBytes: 16 * 1024 * 1024, executable: true, allowRootOwner: true,
  });
  const executableSha256 = contract.sha256(fs.readFileSync(executable));
  const completion = runtime.spawnAdapter({
    executablePath: executable,
    runtimeExecutablePath: fs.realpathSync.native(process.execPath),
    scriptPath: executable,
    arguments: [journalPath, childMarker],
    mutationLease: true,
    psBinding,
    journalController: controller,
    adapterExecutableSha256: executableSha256,
    timeoutMs: 5_000,
  });
  const deadline = Date.now() + 3_000;
  while (!fs.existsSync(childMarker)) {
    if (Date.now() >= deadline) throw new Error('child journal rewrite marker was not created');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(journal.readTransactionJournal(journalPath, context).value.resources.processGroups.length, 1,
    'durable PG entry must remain until the rewriting child process group is empty');
  const result = await completion;
  assert.equal(result.status, 0);
  const final = journal.readTransactionJournal(journalPath, context);
  assert.deepEqual(final.value.resources.processGroups, []);
  assert.deepEqual(final.value.resources.localObjects, [{
    kind: 'fixture', identity: 'preserved-child-resource', ownershipSha256: '7'.repeat(64),
  }]);
});

test('same-second PGID spoof with a different lease nonce fails recovery without any group signal', async (t) => {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-adapter-pgid-spoof-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const journalPath = path.join(directory, 'transaction.json');
  const context = {
    runId: '20260814T010203Z-runtime',
    sourceSha: 'a'.repeat(40),
    rehearsalManifestSha256: 'd'.repeat(64),
    targetSha256: 'c'.repeat(64),
  };
  const value = {
    schemaVersion: 1,
    scope: 'neryth-production-like-staging-transaction-journal',
    ...context,
    phase: 'executing',
    status: 'pending-recovery',
    resources: { localObjects: [], remoteObjects: [], productFixtures: [], processGroups: [] },
  };
  fs.writeFileSync(journalPath, contract.canonicalBytes(value), { flag: 'wx', mode: 0o600 });
  fs.chmodSync(journalPath, 0o600);
  const controller = {
    binding: journal.readTransactionJournal(journalPath, context),
    reload: () => journal.readTransactionJournal(journalPath, context),
  };
  const executable = path.join(directory, 'same-second.cjs');
  fs.writeFileSync(executable, `#!${process.execPath}\n'use strict';\nsetTimeout(()=>process.exit(0),1500);\n`, { mode: 0o700 });
  fs.chmodSync(executable, 0o700);
  const psBinding = contract.readBoundFile(fs.realpathSync.native('/bin/ps'), {
    label: 'test ps', maxBytes: 16 * 1024 * 1024, executable: true, allowRootOwner: true,
  });
  const completion = runtime.spawnAdapter({
    executablePath: executable,
    runtimeExecutablePath: fs.realpathSync.native(process.execPath),
    scriptPath: executable,
    arguments: [],
    mutationLease: true,
    psBinding,
    journalController: controller,
    adapterExecutableSha256: contract.sha256(fs.readFileSync(executable)),
    timeoutMs: 5_000,
  });
  const deadline = Date.now() + 2_000;
  let pending;
  while (Date.now() < deadline) {
    pending = journal.readTransactionJournal(journalPath, context);
    if (pending.value.resources.processGroups.length === 1) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(pending.value.resources.processGroups.length, 1, 'durable process-group entry was not published');
  const originalEntry = pending.value.resources.processGroups[0];
  const spoofedEntry = { ...originalEntry, leaseNonce: originalEntry.leaseNonce === '0'.repeat(64) ? '1'.repeat(64) : '0'.repeat(64) };
  const spoofedValue = {
    ...pending.value,
    resources: { ...pending.value.resources, processGroups: [spoofedEntry] },
  };
  const spoofed = journal.replaceBoundPrivateJson(pending, spoofedValue, 'spoofed test transaction journal');
  const spoofedBinding = Object.freeze({ ...spoofed, value: spoofedValue });
  let groupSignalCount = 0;
  const originalKill = process.kill;
  process.kill = (pid, signal) => {
    if (pid < 0 && signal !== 0 && signal !== undefined) groupSignalCount += 1;
    return originalKill.call(process, pid, signal);
  };
  try {
    await assert.rejects(
      runtime.recoverJournalProcessGroups({ runtime: { tools: { ps: psBinding } } }, spoofedBinding),
      /nonce binding mismatch|leader identity mismatch|bootstrap executable/i,
    );
    assert.equal(groupSignalCount, 0, 'identity mismatch must not signal any process group');
  } finally {
    process.kill = originalKill;
  }
  const restoredValue = {
    ...spoofedValue,
    resources: { ...spoofedValue.resources, processGroups: [originalEntry] },
  };
  const restored = journal.replaceBoundPrivateJson(spoofedBinding, restoredValue, 'restored test transaction journal');
  controller.binding = Object.freeze({ ...restored, value: restoredValue });
  const result = await completion;
  assert.equal(result.status, 0);
  assert.deepEqual(journal.readTransactionJournal(journalPath, context).value.resources.processGroups, []);
});

test('interruption before READY identity binding never releases mutation or journals a process group', async (t) => {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-adapter-ready-interrupt-'));
  fs.chmodSync(directory, 0o700);
  const journalPath = path.join(directory, 'transaction.json');
  const adapterMarker = path.join(directory, 'adapter-ran');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const context = {
    runId: '20260814T010203Z-runtime',
    sourceSha: 'a'.repeat(40),
    rehearsalManifestSha256: 'd'.repeat(64),
    targetSha256: 'c'.repeat(64),
  };
  const value = {
    schemaVersion: 1,
    scope: 'neryth-production-like-staging-transaction-journal',
    ...context,
    phase: 'executing',
    status: 'pending-recovery',
    resources: { localObjects: [], remoteObjects: [], productFixtures: [], processGroups: [] },
  };
  fs.writeFileSync(journalPath, contract.canonicalBytes(value), { flag: 'wx', mode: 0o600 });
  fs.chmodSync(journalPath, 0o600);
  const controller = {
    binding: journal.readTransactionJournal(journalPath, context),
    reload: () => journal.readTransactionJournal(journalPath, context),
  };
  const executable = path.join(directory, 'must-not-run.cjs');
  fs.writeFileSync(executable, `#!${process.execPath}\n'use strict';\nrequire('node:fs').writeFileSync(${JSON.stringify(adapterMarker)},'ran\\n',{flag:'wx',mode:0o600});\n`, { mode: 0o700 });
  fs.chmodSync(executable, 0o700);
  const psBinding = contract.readBoundFile(fs.realpathSync.native('/bin/ps'), {
    label: 'test ps', maxBytes: 16 * 1024 * 1024, executable: true, allowRootOwner: true,
  });
  const uninstall = runtime.installSignalGuards();
  const completion = runtime.spawnAdapter({
    executablePath: executable,
    runtimeExecutablePath: fs.realpathSync.native(process.execPath),
    scriptPath: executable,
    arguments: [],
    mutationLease: true,
    psBinding,
    journalController: controller,
    adapterExecutableSha256: contract.sha256(fs.readFileSync(executable)),
    timeoutMs: 5_000,
  });
  runtime.requestInterruption('SIGTERM');
  await assert.rejects(completion, /interrupted by SIGTERM|cancelled before release|bootstrap|mutation lease/i);
  uninstall();
  assert.equal(fs.existsSync(adapterMarker), false, 'cancelled READY barrier must not release the adapter');
  assert.deepEqual(journal.readTransactionJournal(journalPath, context).value.resources.processGroups, [],
    'cancelled READY barrier must not publish a process-group journal resource');
  const processes = execFileSync('/bin/ps', ['-axo', 'command='], { encoding: 'utf8' });
  assert.equal(processes.includes(executable), false, 'cancelled READY bootstrap must leave no executable process orphan');
});

test('timeout and output overflow force bounded process-group cleanup before fail-closed completion', async (t) => {
  for (const behavior of ['timeout', 'overflow']) {
    const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), `neryth-adapter-${behavior}-`));
    fs.chmodSync(directory, 0o700);
    const executable = path.join(directory, `${behavior}.cjs`);
    const processRecord = path.join(directory, 'leader.pid');
    fs.writeFileSync(executable, `#!${process.execPath}\n'use strict';\nconst fs=require('node:fs');\nprocess.on('SIGTERM',()=>{});\nfs.writeFileSync(${JSON.stringify(processRecord)},String(process.pid)+'\\n',{flag:'wx',mode:0o600});\n${behavior === 'overflow' ? "process.stdout.write('x'.repeat(65537));" : ''}\nsetInterval(()=>{},1000);\n`, { mode: 0o700 });
    fs.chmodSync(executable, 0o700);
    let pgid;
    t.after(() => {
      if (pgid) {
        try { process.kill(-pgid, 'SIGKILL'); } catch { /* verified absent or test cleanup */ }
      }
      fs.rmSync(directory, { recursive: true, force: true });
    });
    if (behavior === 'timeout') {
      // Full release suites contend for CPU while the trusted bootstrap still
      // has to publish READY. Keep the deadline comfortably above bootstrap
      // startup so this test exercises adapter timeout cleanup, not a race
      // where the fixture has not created its leader record yet.
      const result = await runtime.spawnAdapter(spawnOptions(directory, executable, 5_000));
      assert.equal(result.timedOut, true);
      assert.ok(
        result.signal === 'SIGTERM' || result.signal === 'SIGKILL',
        `timeout cleanup must terminate the adapter, got ${result.signal}`,
      );
    } else {
      await assert.rejects(
        runtime.spawnAdapter(spawnOptions(directory, executable, 5_000)),
        /output exceeded.*byte bound/i,
      );
    }
    pgid = Number(fs.readFileSync(processRecord, 'utf8').trim());
    assert.throws(
      () => process.kill(-pgid, 0),
      (error) => error?.code === 'ESRCH',
      `${behavior} adapter PGID must be empty before completion`,
    );
    pgid = undefined;
  }
});

test('Node 22 signing verifies the detached receipt against the exact key and trust root before publication', (t) => {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-staging-sign-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const key = path.join(directory, 'signing-key');
  execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
  fs.chmodSync(key, 0o600);
  const binding = contract.readBoundFile(key, { label: 'test signing key', mode: 0o600 });
  const sshKeygen = contract.readBoundFile('/usr/bin/ssh-keygen', { label: 'test ssh-keygen', executable: true, allowRootOwner: true });
  const publicKey = fs.readFileSync(`${key}.pub`, 'utf8').trim().split(/\s+/).slice(0, 2).join(' ');
  const allowedSignersPath = path.join(directory, 'allowed_signers');
  fs.writeFileSync(allowedSignersPath, `neryth-staging-gate ${publicKey}\n`, { mode: 0o600 });
  fs.chmodSync(allowedSignersPath, 0o600);
  const allowedSigners = contract.readBoundFile(allowedSignersPath, {
    label: 'test allowed signers', mode: 0o600,
  });
  const signature = runtime.signReceiptBytes(Buffer.from('{"fixture":true}\n'), binding, sshKeygen, {
    allowedSignersBinding: allowedSigners,
    signerIdentity: 'neryth-staging-gate',
    verificationDirectory: directory,
  });
  assert.ok(Buffer.isBuffer(signature));
  assert.match(signature.toString('utf8'), /BEGIN SSH SIGNATURE/);
  assert.deepEqual(fs.readdirSync(directory).filter((name) => name.startsWith('.receipt-')), []);
});

test('receipt signing rejects a signature from a different key even when the path is reattested', (t) => {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-staging-sign-mismatch-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const expectedKey = path.join(directory, 'expected-key');
  const otherKey = path.join(directory, 'other-key');
  for (const key of [expectedKey, otherKey]) {
    execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
    fs.chmodSync(key, 0o600);
  }
  const expectedBinding = contract.readBoundFile(expectedKey, { label: 'expected signing key', mode: 0o600 });
  const sshKeygen = contract.readBoundFile('/usr/bin/ssh-keygen', { label: 'test ssh-keygen', executable: true, allowRootOwner: true });
  const expectedPublicKey = fs.readFileSync(`${expectedKey}.pub`, 'utf8').trim().split(/\s+/).slice(0, 2).join(' ');
  const allowedSignersPath = path.join(directory, 'allowed_signers');
  fs.writeFileSync(allowedSignersPath, `neryth-staging-gate ${expectedPublicKey}\n`, { mode: 0o600 });
  fs.chmodSync(allowedSignersPath, 0o600);
  const allowedSigners = contract.readBoundFile(allowedSignersPath, { label: 'test allowed signers', mode: 0o600 });
  const bytes = Buffer.from('{"fixture":"mismatch"}\n');
  const forged = spawnSync('/usr/bin/ssh-keygen', [
    '-Y', 'sign', '-f', otherKey, '-n', 'neryth-staging-gate',
  ], { input: bytes, encoding: 'buffer', env: { ...runtime.MINIMAL_ENVIRONMENT } });
  assert.equal(forged.status, 0);
  assert.throws(() => runtime.verifyReceiptSignatureBytes(bytes, forged.stdout, expectedBinding, sshKeygen, {
    allowedSignersBinding: allowedSigners,
    signerIdentity: 'neryth-staging-gate',
    verificationDirectory: directory,
  }), /does not match its exact bound signer/i);
  assert.deepEqual(fs.readdirSync(directory).filter((name) => name.startsWith('.receipt-')), []);
});

test('evidence v2 rejects boolean-only v1 cleanup in favour of exact gate observations and cleanup counts', () => {
  const definition = contract.GATE_DEFINITIONS.find((gate) => gate.key === 'providerOutage');
  const evidence = baseEvidence(definition);
  evidence.schemaVersion = 1;
  delete evidence.credentialPolicySha256;
  delete evidence.observations;
  delete evidence.cleanup;
  evidence.cleanupVerified = true;
  assert.throws(() => runtime.validateAdapterEvidence(evidence, evidenceContext(definition, { ...evidence, credentialPolicySha256: '9'.repeat(64) })), /evidence.*v2|observation|cleanup.*count|semantic schema/i,
  'v1 boolean assertions plus cleanupVerified do not bind the required gate-specific observations or exact cleanup counts');
});
