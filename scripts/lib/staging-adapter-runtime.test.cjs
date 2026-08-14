'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const contract = require('./staging-gate-contract.cjs');
const runtime = require('./staging-adapter-runtime.cjs');

function baseEvidence(definition) {
  return {
    schemaVersion: 1,
    scope: 'neryth-production-like-staging-adapter-evidence',
    gate: definition.slug,
    runId: '20260814T010203Z-runtime',
    sourceSha: 'a'.repeat(40),
    rehearsalManifestSha256: 'd'.repeat(64),
    imageManifestSha256: 'b'.repeat(64),
    adapterExecutableSha256: 'e'.repeat(64),
    adapterConfigSha256: 'f'.repeat(64),
    targetSha256: 'c'.repeat(64),
    targetDescriptorVerified: true,
    status: 'PASS',
    assertions: Object.fromEntries(definition.assertions.map((name) => [name, true])),
    cleanupVerified: true,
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
    adapterExecutableSha256: 'e'.repeat(64),
    adapterConfigSha256: 'f'.repeat(64),
    targetSha256: 'c'.repeat(64),
    timeoutMs,
  };
}

test('all eight gates require exact semantic assertions and cleanup, not exit zero', () => {
  for (const definition of contract.GATE_DEFINITIONS) {
    const evidence = baseEvidence(definition);
    assert.doesNotThrow(() => runtime.validateAdapterEvidence(evidence, {
      definition,
      runId: evidence.runId,
      sourceSha: evidence.sourceSha,
      rehearsalManifestSha256: evidence.rehearsalManifestSha256,
      imageManifestSha256: evidence.imageManifestSha256,
      adapterExecutableSha256: evidence.adapterExecutableSha256,
      adapterConfigSha256: evidence.adapterConfigSha256,
      targetSha256: evidence.targetSha256,
    }));
    const missing = structuredClone(evidence);
    delete missing.assertions[definition.assertions[0]];
    assert.throws(() => runtime.validateAdapterEvidence(missing, {
      definition,
      runId: evidence.runId,
      sourceSha: evidence.sourceSha,
      rehearsalManifestSha256: evidence.rehearsalManifestSha256,
      imageManifestSha256: evidence.imageManifestSha256,
      adapterExecutableSha256: evidence.adapterExecutableSha256,
      adapterConfigSha256: evidence.adapterConfigSha256,
      targetSha256: evidence.targetSha256,
    }), /assertion|schema|semantic/i, definition.slug);
    const dirty = structuredClone(evidence);
    dirty.cleanupVerified = false;
    assert.throws(() => runtime.validateAdapterEvidence(dirty, {
      definition,
      runId: evidence.runId,
      sourceSha: evidence.sourceSha,
      rehearsalManifestSha256: evidence.rehearsalManifestSha256,
      imageManifestSha256: evidence.imageManifestSha256,
      adapterExecutableSha256: evidence.adapterExecutableSha256,
      adapterConfigSha256: evidence.adapterConfigSha256,
      targetSha256: evidence.targetSha256,
    }), /cleanup/i, definition.slug);
    const unverifiedTarget = structuredClone(evidence);
    unverifiedTarget.targetDescriptorVerified = false;
    assert.throws(() => runtime.validateAdapterEvidence(unverifiedTarget, {
      definition,
      runId: evidence.runId,
      sourceSha: evidence.sourceSha,
      rehearsalManifestSha256: evidence.rehearsalManifestSha256,
      imageManifestSha256: evidence.imageManifestSha256,
      adapterExecutableSha256: evidence.adapterExecutableSha256,
      adapterConfigSha256: evidence.adapterConfigSha256,
      targetSha256: evidence.targetSha256,
    }), /independently verify.*target descriptor/i, definition.slug);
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
  assert.throws(() => runtime.validateAdapterEvidence(legacy, {
    definition,
    runId: legacy.runId,
    sourceSha: legacy.sourceSha,
    rehearsalManifestSha256: legacy.rehearsalManifestSha256,
    imageManifestSha256: legacy.imageManifestSha256,
    adapterExecutableSha256: legacy.adapterExecutableSha256,
    adapterConfigSha256: legacy.adapterConfigSha256,
    targetSha256: legacy.targetSha256,
  }), /assertion|schema|semantic/i);
});

test('provider evidence explicitly proves mail, AI, storage and scanner identity/outage/recovery/cleanup semantics', () => {
  const definition = contract.GATE_DEFINITIONS.find((gate) => gate.key === 'providerOutage');
  assert.deepEqual(definition.inputKeys, [
    'mailApiCredential', 'aiApiCredential', 'storageSecretCredential', 'scannerWriterCredential',
  ]);
  assert.deepEqual(definition.assertions, [
    'mailScopeVerified', 'mailRouteVerified', 'mailOutageVerified', 'mailRecoveryVerified',
    'mailCleanupVerified', 'aiScopeVerified', 'aiChatModelVerified',
    'aiEmbeddingModelVerified', 'aiOutageVerified', 'aiRecoveryVerified', 'aiCleanupVerified',
    'storageScopeVerified', 'storageWriteReadDeleteVerified', 'storageOutageVerified',
    'storageRecoveryVerified', 'storageCleanupVerified', 'scannerImageDigestVerified',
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
    assert.throws(() => runtime.validateAdapterEvidence(evidence, {
      definition,
      runId: evidence.runId,
      sourceSha: evidence.sourceSha,
      rehearsalManifestSha256: evidence.rehearsalManifestSha256,
      imageManifestSha256: evidence.imageManifestSha256,
      adapterExecutableSha256: evidence.adapterExecutableSha256,
      adapterConfigSha256: evidence.adapterConfigSha256,
      targetSha256: evidence.targetSha256,
    }), /assertion|semantic|true/i, assertion);
  }
});

test('Sentry evidence binds project identity, source-map readback and production exclusion', () => {
  const definition = contract.GATE_DEFINITIONS.find((gate) => gate.key === 'sentry');
  assert.deepEqual(definition.inputKeys, ['sentryApiCredential']);
  assert.deepEqual(definition.assertions, [
    'eventDelivered', 'releaseCorrelated', 'environmentCorrelated', 'hashedEvidenceOnly',
    'projectIdentityVerified', 'sourceMapReadbackVerified', 'productionProjectExcluded',
  ]);
});

test('adapter evidence recursively rejects raw URL, hostname, IP, ID, body, token, DSN and secret fields', () => {
  const definition = contract.GATE_DEFINITIONS[0];
  for (const field of ['url', 'hostname', 'ip', 'zoneId', 'body', 'accessToken', 'dsn', 'credential', 'secret']) {
    const evidence = baseEvidence(definition);
    evidence.assertions[field] = field === 'body' ? { raw: true } : 'forbidden';
    assert.throws(() => runtime.validateAdapterEvidence(evidence, {
      definition,
      runId: evidence.runId,
      sourceSha: evidence.sourceSha,
      rehearsalManifestSha256: evidence.rehearsalManifestSha256,
      imageManifestSha256: evidence.imageManifestSha256,
      adapterExecutableSha256: evidence.adapterExecutableSha256,
      adapterConfigSha256: evidence.adapterConfigSha256,
      targetSha256: evidence.targetSha256,
    }), /forbidden|schema|field/i, field);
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
    adapterExecutableSha256: 'e'.repeat(64),
    adapterConfigSha256: 'f'.repeat(64),
    targetSha256: 'c'.repeat(64),
    timeoutMs: 2_000,
  });
  assert.equal(result.status, 78);
  assert.deepEqual(fs.readFileSync(`${capture}.argv`, 'utf8').trim().split('\n'), [
    '--phase', 'execute', '--gate', 'backup-restore', '--run-id', '20260814T010203Z-runtime',
    '--source-sha', 'a'.repeat(40), '--rehearsal-manifest-sha256', 'd'.repeat(64),
    '--image-manifest-sha256', 'b'.repeat(64), '--adapter-executable-sha256', 'e'.repeat(64),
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

test('timeout and output overflow force bounded process-group cleanup before fail-closed completion', async (t) => {
  for (const behavior of ['timeout', 'overflow']) {
    const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), `neryth-adapter-${behavior}-`));
    fs.chmodSync(directory, 0o700);
    const executable = path.join(directory, `${behavior}.cjs`);
    const processRecord = path.join(directory, 'leader.pid');
    fs.writeFileSync(executable, `#!${process.execPath}\n'use strict';\nconst fs=require('node:fs');\nfs.writeFileSync(${JSON.stringify(processRecord)},String(process.pid)+'\\n',{flag:'wx',mode:0o600});\nprocess.on('SIGTERM',()=>{});\n${behavior === 'overflow' ? "process.stdout.write('x'.repeat(65537));" : ''}\nsetInterval(()=>{},1000);\n`, { mode: 0o700 });
    fs.chmodSync(executable, 0o700);
    let pgid;
    t.after(() => {
      if (pgid) {
        try { process.kill(-pgid, 'SIGKILL'); } catch { /* verified absent or test cleanup */ }
      }
      fs.rmSync(directory, { recursive: true, force: true });
    });
    if (behavior === 'timeout') {
      const result = await runtime.spawnAdapter(spawnOptions(directory, executable, 1_000));
      assert.equal(result.timedOut, true);
      assert.equal(result.signal, 'SIGKILL');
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

test('Node 22 signing returns detached SSH signature bytes as a Buffer', (t) => {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'neryth-staging-sign-'));
  fs.chmodSync(directory, 0o700);
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const key = path.join(directory, 'signing-key');
  execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
  fs.chmodSync(key, 0o600);
  const binding = contract.readBoundFile(key, { label: 'test signing key', mode: 0o600 });
  const signature = runtime.signReceiptBytes(Buffer.from('{"fixture":true}\n'), binding);
  assert.ok(Buffer.isBuffer(signature));
  assert.match(signature.toString('utf8'), /BEGIN SSH SIGNATURE/);
});
