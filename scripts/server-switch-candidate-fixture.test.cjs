const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const fixtureTool = require('./server-switch-candidate-fixture.cjs');

const {
  buildFixture,
  buildFixtureJournal,
  buildCreateSql,
  buildCleanupSql,
  buildPostAuthorizedDeleteSql,
  buildVerifySql,
  validateAttestation,
  validateCleanupReceipt,
  validateCommissionPreflight,
  validateDeleteProbeLoadResult,
  validateFixtureJournal,
  validateSecret,
  validateObservedAttestation,
  validateRemoteAuthorityReceipt,
  parseCli,
  sha256,
  sshArguments,
  sshEnvironment,
  writeOwnerOnlyExclusive,
} = require('./server-switch-candidate-fixture.cjs');
const pureContract = require('./server-switch-candidate-fixture-contract.cjs');

const sha = 'a'.repeat(40);
const requestSha256 = 'e'.repeat(64);
const authority = { sourceTree: '1'.repeat(40), installReceiptSha256: '2'.repeat(64),
  commissionId: '3'.repeat(64), commissionReceiptSha256: '4'.repeat(64) };
const containers = () => Object.fromEntries(['db', 'backend', 'redis'].map((name, index) => [name,
  { containerIdSha256: String(index + 1).repeat(64), imageId: `sha256:${String(index + 4).repeat(64)}`,
    running: true, healthy: true, restartCount: 0 }]));
const cache = { viewerInvalidations: 1, technicianInvalidations: 1, adminInvalidations: 1 };

function buildProductionCandidate({ fixture, journalPath, cleanupReceipt, cleanupIntent,
  knownHostsFile, createdAt = '2026-08-21T10:35:00Z' }) {
  const digest = (character) => character.repeat(64);
  return { schemaVersion: 1, kind: 'server-switch-candidate-gate',
    profile: 'server-switch-candidate-100vu', result: 'PASS', expectedSha: fixture.expectedSha,
    createdAt,
    target: { origin: 'https://app.neryth.com', hostname: 'app.neryth.com', ip: '203.0.113.44',
      sourceIp: '192.0.2.10', sshAlias: 'fixed-target-no-config', deployUser: 'nerythdeploy',
      repoPath: `/srv/neryth-rehearsals/${fixture.expectedSha}/source`,
      stateDir: '/home/nerythdeploy/.local/state/neryth', knownHostsFile,
      hostKeyFingerprint: `SHA256:${'A'.repeat(43)}` },
    images: {}, workload: {}, schedule: {}, metrics: {}, hostile: {}, network: {}, resources: {},
    evidence: { fixtureAttestationSha256: digest('1'), fixtureObservationSha256: digest('2'),
      fixtureObservedAt: '2026-08-21T10:30:00Z', fixtureStateDigest: fixture.stateDigest,
      fixtureRunNonce: fixture.runNonce, requestSha256: fixture.requestSha256,
      fixtureCleanupReceiptSha256: sha256(fs.readFileSync(cleanupReceipt)),
      fixtureCleanupIntentSha256: sha256(fs.readFileSync(cleanupIntent)),
      fixtureJournalSha256: sha256(fs.readFileSync(journalPath)), fixtureTerminalRequired: true,
      originApplyReceiptSha256: digest('3'), originActiveObservationSha256: digest('4'),
      originActiveObservedAt: '2026-08-21T10:30:01Z', originOriginalConfigSha256: digest('5'),
      originOverrideConfigSha256: digest('6'), originAuthority: authority,
      originRestoreReceiptSha256: digest('7'), commissionPreflightSha256: digest('8'),
      commissionReceiptSha256: authority.commissionReceiptSha256,
      commissionReceiptSignatureSha256: digest('9'), commissionTrustSha256: digest('a'),
      commissionId: authority.commissionId, installReceiptSha256: authority.installReceiptSha256,
      installReceiptSignatureSha256: digest('b'), installTrustSha256: digest('c'),
      commissionedAuthorities: {}, runtimeAcceptanceReceiptSha256: digest('d'),
      runtimeAcceptanceSignatureSha256: digest('e'),
      runtimeAcceptanceSigningRequestSha256: digest('f'),
      runtimeAcceptanceSignatureFinalizationSha256: digest('0'),
      runtimeAcceptanceFinalizationJournalSha256: digest('1'),
      runtimeAcceptanceArtifacts: {}, ownerIpv4: '198.51.100.23' },
    inputs: { manifestSha256: digest('2'), loadResultSha256: digest('3'),
      resourceEvidenceSha256: digest('4'), ownerIpv4EvidenceSha256: digest('5') } };
}

test('fixture proves a real foreign tenant row, same-tenant foreign facility row, and viewer RBAC identity', () => {
  const fixture = buildFixture({ expectedSha: sha, runNonce: 'b'.repeat(32), requestSha256 });
  assert.notEqual(fixture.companyAId, fixture.companyBId);
  assert.notEqual(fixture.facilityAId, fixture.facilityBId);
  assert.equal(fixture.viewerRole, 'VIEWER');
  assert.equal(fixture.requestSha256, requestSha256);
  const sql = buildCreateSql(fixture);
  assert.match(sql, /INSERT INTO "companies"/);
  assert.match(sql, /INSERT INTO "facility_assignments"/);
  assert.match(sql, /INSERT INTO "work_orders"/);
  assert.match(sql, /Candidate Technician/);
  assert.match(sql, /Candidate Delete Admin/);
  assert.match(sql, /candidate DB must be tenant-empty/);
  assert.doesNotMatch(sql, /admin_users|admin_sessions|provider_/);
});

test('pre-create journal binds deterministic cleanup authority before tokens exist', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-journal-'));
  fs.chmodSync(dir, 0o700);
  const knownHostsFile = path.join(dir, 'known-hosts');
  fs.writeFileSync(knownHostsFile, 'candidate key\n', { mode: 0o600 });
  const fixture = buildFixture({ expectedSha: sha, runNonce: '9'.repeat(32), requestSha256 });
  const journal = buildFixtureJournal(fixture, { targetIp: '203.0.113.44',
    sshAlias: 'neryth-candidate', knownHostsFile }, authority);
  validateFixtureJournal(journal, sha);
  assert.throws(() => validateFixtureJournal({ ...journal, requestSha256: '0'.repeat(64) }, sha),
    /journal binding/i);
  const source = fs.readFileSync(require.resolve('./server-switch-candidate-fixture.cjs'), 'utf8');
  assert.ok(source.indexOf('writeOwnerOnlyExclusive(args.journalOut') < source.indexOf("runFixtureAuthority(args, 'create'"));
  assert.match(source, /server-switch-candidate-fixture-recovery/);
  assert.match(source, /fs\.unlinkSync\(args\.secret\)/);
  const resultRoot = '/private/tmp/candidate-result';
  const valid = ['--recover', '--expected-sha', sha,
    '--journal', path.join(resultRoot, `candidate-fixture-journal-${sha}.json`),
    '--secret', path.join(resultRoot, `candidate-fixture-secret-${sha}.json`),
    '--receipt-out', path.join(resultRoot, `candidate-fixture-recovery-${sha}.json`)];
  assert.equal(parseCli(valid).mode, 'recover');
  const hostile = [...valid]; hostile[hostile.indexOf('--secret') + 1] = '/private/tmp/user-document';
  assert.throws(() => parseCli(hostile), /exact result-directory contract/i);
});

test('R7 hostile: cleanup journal survives receipt publication and is removed only after final candidate binding', () => {
  assert.equal(typeof fixtureTool.finalizeCleanupJournal, 'function');
  assert.equal(typeof fixtureTool.adoptPublishedCleanupReceipt, 'function');
  const source = fs.readFileSync(require.resolve('./server-switch-candidate-fixture.cjs'), 'utf8');
  assert.doesNotMatch(source,
    /cleanupFixture[\s\S]*fs\.unlinkSync\(args\.journal\)[\s\S]*writeOwnerOnlyExclusive\(args\.receiptOut/);
  const runner = fs.readFileSync(require.resolve('./run-server-switch-candidate-gate.sh'), 'utf8');
  assert.match(runner, /--finalize-cleanup-journal/);
  assert.ok(runner.indexOf('Candidate SSH signature read-back failed')
    < runner.lastIndexOf('--finalize-cleanup-journal'));
});

test('R8 hostile: signed candidate is incomplete until exact retained journal terminal bundle exists', () => {
  assert.equal(typeof fixtureTool.validateFixtureTerminalBundle, 'function');
  assert.equal(typeof fixtureTool.classifyFixturePublicationState, 'function');
  const source = fs.readFileSync(require.resolve('./server-switch-candidate-fixture.cjs'), 'utf8');
  assert.match(source, /-Y['"], ['"]verify/);
  assert.match(source, /fsyncDirectory\(path\.dirname\(args\.terminalOut\)\)/);
  const runner = fs.readFileSync(require.resolve('./run-server-switch-candidate-gate.sh'), 'utf8');
  assert.match(runner, /terminal_resume_pending=true/);
  assert.ok(runner.indexOf('terminal_resume_pending=true')
    < runner.indexOf('--recover --expected-sha', runner.indexOf('recovered_prior=false')));
  assert.match(runner, /--candidate-trust "\$allowed_signers"/);
  const standalone = fs.readFileSync(require.resolve('./verify-server-switch-candidate-receipt.sh'), 'utf8');
  for (const binding of ['candidate-fixture-journal-', '.cleanup-intent.json', '.terminal.json',
    'validate-fixture-terminal-bundle']) assert.match(standalone, new RegExp(binding));
});

test('terminal finalizer cryptographically verifies and binds every retained inode before no-replace publication', (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-terminal-')));
  fs.chmodSync(dir, 0o700); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const knownHostsFile = path.join(dir, 'known-hosts');
  fs.writeFileSync(knownHostsFile, 'candidate key\n', { mode: 0o600 });
  const fixture = buildFixture({ expectedSha: sha, runNonce: '8'.repeat(32), requestSha256 });
  const journal = buildFixtureJournal(fixture, { targetIp: '203.0.113.44',
    sshAlias: 'fixed-target-no-config', knownHostsFile }, authority);
  const cleanup = { schemaVersion: 1, kind: 'server-switch-candidate-fixture-cleanup',
    expectedSha: sha, result: 'CLEAN', runNonce: fixture.runNonce,
    stateDigest: fixture.stateDigest, authority, rootCleanupReceiptSha256: '6'.repeat(64),
    attestationSha256: 'e'.repeat(64), requestSha256, loadResultSha256: 'f'.repeat(64),
    postAuthorizedDeleteObservation: { observedAt: '2026-08-21T10:30:00Z',
      foreignWorkOrderIdSha256: sha256(fixture.foreignTenantWorkOrderId),
      postAuthorizedDeleteForeignTenantRowExists: true, adminDeleteAuthorized: true,
      authorizedTenantDeleteAttempts: 1, authorizedTenantDeleteFailures: 0 },
    zeros: { companies: 0, users: 0, facilities: 0, assignments: 0, workOrders: 0, refreshTokens: 0 },
    tokenDenied: true, cacheInvalidationPublished: true, tokenArtifactRemoved: true,
    foreignTenantDeletePreserved: true, authorizedForeignTenantDeletePreserved: true };
  const journalPath = path.join(dir, `candidate-fixture-journal-${sha}.json`);
  const cleanupReceipt = path.join(dir, `candidate-fixture-cleanup-receipt-${sha}.json`);
  const candidateReceipt = path.join(dir, `candidate-gate-${sha}.json`);
  const candidateSignature = `${candidateReceipt}.sig`;
  const candidateTrust = path.join(dir, 'candidate.allowed_signers');
  const terminalOut = `${journalPath}.terminal.json`;
  const write = (file, bytes) => fs.writeFileSync(file, bytes, { mode: 0o600 });
  write(journalPath, fixtureTool.canonicalBytes(journal));
  write(cleanupReceipt, fixtureTool.canonicalBytes(cleanup));
  write(fixtureTool.cleanupIntentPath(journalPath),
    fixtureTool.canonicalBytes(fixtureTool.buildCleanupIntent(journal, cleanup)));
  const cleanupIntent = fixtureTool.cleanupIntentPath(journalPath);
  const candidate = buildProductionCandidate({ fixture, journalPath, cleanupReceipt,
    cleanupIntent, knownHostsFile });
  write(candidateReceipt, fixtureTool.canonicalBytes(candidate));
  write(candidateSignature, Buffer.from('signed-candidate\n'));
  write(candidateTrust, Buffer.from('neryth-server-switch-candidate-v1 ssh-ed25519 QUFBQQ==\n'));
  const options = { nowMs: Date.parse('2026-08-21T10:35:30Z'),
    assertTool: (file) => assert.equal(file, '/usr/bin/ssh-keygen'),
    spawn: (command, argv, spawnOptions) => {
      assert.equal(command, '/usr/bin/ssh-keygen');
      assert.deepEqual(argv.slice(0, 6), ['-Y', 'verify', '-f', '/dev/fd/4',
        '-I', 'neryth-server-switch-candidate-v1']);
      assert.deepEqual(argv.slice(-2), ['-s', '/dev/fd/3']);
      assert.ok(spawnOptions.input.equals(fs.readFileSync(candidateReceipt)));
      return { status: 0, stdout: '', stderr: '' };
    } };
  const args = { expectedSha: sha, requestSha256, runNonce: fixture.runNonce,
    targetIp: journal.targetIp, journal: journalPath, cleanupReceipt,
    candidateReceipt, candidateSignature, candidateTrust, terminalOut };
  const retained = [journalPath, cleanupIntent, cleanupReceipt, candidateReceipt,
    candidateSignature, candidateTrust];
  const beforeKill = retained.map((file) => fs.readFileSync(file));
  const killed = spawnSync(process.execPath, ['-e', `
    const tool = require(${JSON.stringify(require.resolve('./server-switch-candidate-fixture.cjs'))});
    tool.finalizeCleanupJournal(${JSON.stringify(args)}, {
      nowMs: ${Date.parse('2026-08-21T10:35:30Z')}, assertTool: () => {},
      spawn: () => ({ status: 0, stdout: '', stderr: '' }),
      checkpoint: (name) => { if (name === 'after-candidate-signature-readback') {
        process.kill(process.pid, 'SIGKILL');
      } },
    });
  `]);
  assert.equal(killed.signal, 'SIGKILL');
  assert.equal(fs.existsSync(terminalOut), false);
  retained.forEach((file, index) => assert.ok(fs.readFileSync(file).equals(beforeKill[index]),
    `post-SSHSIG kill changed ${path.basename(file)}`));
  const terminal = fixtureTool.finalizeCleanupJournal(args, options);
  assert.equal(terminal.state, 'candidate-published');
  assert.equal(terminal.artifacts.journal.ino, String(fs.statSync(journalPath).ino));
  assert.equal(fixtureTool.classifyFixturePublicationState({ journal: journalPath,
    cleanupIntent: fixtureTool.cleanupIntentPath(journalPath), cleanupReceipt,
    candidateReceipt, candidateSignature, terminal: terminalOut }), 'terminal');
  assert.equal(fixtureTool.validateFixtureTerminalBundle(args, options).terminal.state,
    'candidate-published');
  fs.writeFileSync(candidateSignature, Buffer.from('foreign-candidate\n'));
  assert.throws(() => fixtureTool.validateFixtureTerminalBundle(args, options), /differs|changed/i);
});

test('R9 hostile: terminal retry is current-request-bound, fresh, and preserves foreign retained bytes', (t) => {
  const cases = [
    { name: 'different request', args: { requestSha256: '0'.repeat(64) }, error: /request/i },
    { name: 'different nonce', args: { runNonce: '0'.repeat(32) }, error: /nonce|request/i },
    { name: 'different target', args: { targetIp: '203.0.113.99' }, error: /target|request/i },
    { name: 'stale candidate', createdAt: '2026-08-21T10:19:59Z', error: /stale|fresh/i },
    { name: 'future candidate', createdAt: '2026-08-21T10:35:31Z', error: /future|fresh/i },
    { name: 'non-production candidate shape', mutate: (candidate) => { delete candidate.createdAt; },
      error: /production shape/i },
  ];
  for (const item of cases) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-r9-retry-')));
    fs.chmodSync(dir, 0o700); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const knownHostsFile = path.join(dir, 'known-hosts');
    fs.writeFileSync(knownHostsFile, 'candidate key\n', { mode: 0o600 });
    const fixture = buildFixture({ expectedSha: sha, runNonce: '7'.repeat(32), requestSha256 });
    const journal = buildFixtureJournal(fixture, { targetIp: '203.0.113.44',
      sshAlias: 'fixed-target-no-config', knownHostsFile }, authority);
    const cleanup = { schemaVersion: 1, kind: 'server-switch-candidate-fixture-cleanup',
      expectedSha: sha, result: 'CLEAN', runNonce: fixture.runNonce,
      stateDigest: fixture.stateDigest, authority, rootCleanupReceiptSha256: '6'.repeat(64),
      attestationSha256: 'e'.repeat(64), requestSha256, loadResultSha256: 'f'.repeat(64),
      postAuthorizedDeleteObservation: { observedAt: '2026-08-21T10:30:00Z',
        foreignWorkOrderIdSha256: sha256(fixture.foreignTenantWorkOrderId),
        postAuthorizedDeleteForeignTenantRowExists: true, adminDeleteAuthorized: true,
        authorizedTenantDeleteAttempts: 1, authorizedTenantDeleteFailures: 0 },
      zeros: { companies: 0, users: 0, facilities: 0, assignments: 0, workOrders: 0, refreshTokens: 0 },
      tokenDenied: true, cacheInvalidationPublished: true, tokenArtifactRemoved: true,
      foreignTenantDeletePreserved: true, authorizedForeignTenantDeletePreserved: true };
    const journalPath = path.join(dir, `candidate-fixture-journal-${sha}.json`);
    const cleanupReceipt = path.join(dir, `candidate-fixture-cleanup-receipt-${sha}.json`);
    const cleanupIntent = fixtureTool.cleanupIntentPath(journalPath);
    const candidateReceipt = path.join(dir, `candidate-gate-${sha}.json`);
    const candidateSignature = `${candidateReceipt}.sig`;
    const candidateTrust = path.join(dir, 'candidate.allowed_signers');
    const terminalOut = `${journalPath}.terminal.json`;
    const write = (file, bytes) => fs.writeFileSync(file, bytes, { mode: 0o600 });
    write(journalPath, fixtureTool.canonicalBytes(journal));
    write(cleanupReceipt, fixtureTool.canonicalBytes(cleanup));
    write(cleanupIntent, fixtureTool.canonicalBytes(fixtureTool.buildCleanupIntent(journal, cleanup)));
    const candidate = buildProductionCandidate({ fixture, journalPath, cleanupReceipt,
      cleanupIntent, knownHostsFile, createdAt: item.createdAt });
    if (item.mutate) item.mutate(candidate);
    write(candidateReceipt, fixtureTool.canonicalBytes(candidate));
    write(candidateSignature, Buffer.from('signed-candidate\n'));
    write(candidateTrust, Buffer.from('neryth-server-switch-candidate-v1 ssh-ed25519 QUFBQQ==\n'));
    const args = { expectedSha: sha, requestSha256, runNonce: fixture.runNonce,
      targetIp: journal.targetIp, journal: journalPath, cleanupReceipt,
      candidateReceipt, candidateSignature, candidateTrust, terminalOut, ...item.args };
    const retained = [journalPath, cleanupIntent, cleanupReceipt, candidateReceipt,
      candidateSignature, candidateTrust];
    const before = retained.map((file) => fs.readFileSync(file));
    assert.throws(() => fixtureTool.finalizeCleanupJournal(args, { nowMs: Date.parse('2026-08-21T10:35:30Z'),
      assertTool: () => {}, spawn: () => ({ status: 0, stdout: '', stderr: '' }) }), item.error,
    item.name);
    assert.equal(fs.existsSync(terminalOut), false, item.name);
    retained.forEach((file, index) => assert.ok(fs.readFileSync(file).equals(before[index]),
      `${item.name}: ${path.basename(file)} changed`));
  }
  const runner = fs.readFileSync(require.resolve('./run-server-switch-candidate-gate.sh'), 'utf8');
  for (const binding of ['--request-sha256 "$request_sha256"', '--run-nonce "$run_nonce"',
    '--target-ip "$target_ip"']) assert.match(runner, new RegExp(binding.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  const finalizeArgs = ['--finalize-cleanup-journal', '--expected-sha', sha,
    '--journal', '/private/tmp/results/candidate-fixture-journal-' + sha + '.json',
    '--cleanup-receipt', '/private/tmp/results/candidate-fixture-cleanup-receipt-' + sha + '.json',
    '--candidate-receipt', '/private/tmp/results/candidate-gate-' + sha + '.json',
    '--candidate-signature', '/private/tmp/results/candidate-gate-' + sha + '.json.sig',
    '--candidate-trust', '/private/tmp/results/candidate.allowed_signers',
    '--terminal-out', '/private/tmp/results/candidate-fixture-journal-' + sha + '.json.terminal.json'];
  assert.throws(() => parseCli(finalizeArgs), /request|nonce|target/i);
});

test('SIGKILL at every final publication window classifies exact resume or preserves partial authority', (t) => {
  const boundaries = ['cleanup-intent', 'secret-deletion', 'cleanup-receipt', 'candidate-receipt',
    'candidate-signature', 'signature-readback', 'terminal-file', 'terminal-directory-fsync'];
  for (const boundary of boundaries) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `candidate-${boundary}-`)));
    fs.chmodSync(dir, 0o700); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const paths = Object.fromEntries(['journal', 'cleanupIntent', 'cleanupReceipt', 'candidateReceipt',
      'candidateSignature', 'terminal', 'secret'].map((name) => [name, path.join(dir, name)]));
    const childSource = `
      const fs=require('node:fs'); const p=${JSON.stringify(paths)};
      const write=(name)=>fs.writeFileSync(p[name],name+'-exact-bytes\\n',{mode:0o600});
      write('journal'); write('secret'); write('cleanupIntent');
      if(${JSON.stringify(boundary)}==='cleanup-intent')process.kill(process.pid,'SIGKILL');
      fs.unlinkSync(p.secret);
      if(${JSON.stringify(boundary)}==='secret-deletion')process.kill(process.pid,'SIGKILL');
      write('cleanupReceipt');
      if(${JSON.stringify(boundary)}==='cleanup-receipt')process.kill(process.pid,'SIGKILL');
      write('candidateReceipt');
      if(${JSON.stringify(boundary)}==='candidate-receipt')process.kill(process.pid,'SIGKILL');
      write('candidateSignature');
      if(${JSON.stringify(boundary)}==='candidate-signature')process.kill(process.pid,'SIGKILL');
      fs.readFileSync(p.candidateSignature);
      if(${JSON.stringify(boundary)}==='signature-readback')process.kill(process.pid,'SIGKILL');
      write('terminal');
      if(${JSON.stringify(boundary)}==='terminal-file')process.kill(process.pid,'SIGKILL');
      const fd=fs.openSync(${JSON.stringify(dir)},fs.constants.O_RDONLY);fs.fsyncSync(fd);fs.closeSync(fd);
      process.kill(process.pid,'SIGKILL');`;
    const killed = spawnSync(process.execPath, ['-e', childSource]);
    assert.equal(killed.signal, 'SIGKILL', boundary);
    const before = new Map(Object.entries(paths).filter(([, file]) => fs.existsSync(file))
      .map(([name, file]) => [name, fs.readFileSync(file)]));
    let state;
    try { state = fixtureTool.classifyFixturePublicationState(paths); } catch { state = 'fail-closed'; }
    const expected = boundary === 'cleanup-intent' || boundary === 'secret-deletion'
      ? 'cleanup-resume' : boundary === 'cleanup-receipt' ? 'post-cleanup'
        : boundary === 'candidate-receipt' ? 'fail-closed'
          : boundary === 'candidate-signature' || boundary === 'signature-readback'
            ? 'terminal-resume' : 'terminal';
    assert.equal(state, expected, boundary);
    for (const [name, bytes] of before) assert.ok(fs.readFileSync(paths[name]).equals(bytes),
      `${boundary}:${name} changed during retry classification`);
  }
});

test('cleanup replay publishes only the exact durable post-cleanup intent after secret-deletion kill', (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-cleanup-replay-')));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const knownHostsFile = path.join(dir, 'known-hosts');
  fs.writeFileSync(knownHostsFile, 'candidate key\n', { mode: 0o600 });
  const fixture = buildFixture({ expectedSha: sha, runNonce: 'a'.repeat(32), requestSha256 });
  const journal = buildFixtureJournal(fixture, { targetIp: '203.0.113.44',
    sshAlias: 'neryth-candidate', knownHostsFile }, authority);
  const attestationSha256 = 'e'.repeat(64);
  const loadResultSha256 = 'f'.repeat(64);
  const receipt = { schemaVersion: 1, kind: 'server-switch-candidate-fixture-cleanup',
    expectedSha: sha, result: 'CLEAN', runNonce: fixture.runNonce, stateDigest: fixture.stateDigest,
    authority, rootCleanupReceiptSha256: '6'.repeat(64), attestationSha256,
    requestSha256, loadResultSha256,
    postAuthorizedDeleteObservation: { observedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      foreignWorkOrderIdSha256: sha256(fixture.foreignTenantWorkOrderId),
      postAuthorizedDeleteForeignTenantRowExists: true, adminDeleteAuthorized: true,
      authorizedTenantDeleteAttempts: 1, authorizedTenantDeleteFailures: 0 },
    zeros: { companies: 0, users: 0, facilities: 0, assignments: 0, workOrders: 0, refreshTokens: 0 },
    tokenDenied: true, cacheInvalidationPublished: true, tokenArtifactRemoved: true,
    foreignTenantDeletePreserved: true, authorizedForeignTenantDeletePreserved: true };
  const journalPath = path.join(dir, `candidate-fixture-journal-${sha}.json`);
  const receiptOut = path.join(dir, `candidate-fixture-cleanup-receipt-${sha}.json`);
  fs.writeFileSync(journalPath, fixtureTool.canonicalBytes(journal), { mode: 0o600 });
  fs.writeFileSync(fixtureTool.cleanupIntentPath(journalPath),
    fixtureTool.canonicalBytes(fixtureTool.buildCleanupIntent(journal, receipt)), { mode: 0o600 });
  const args = { expectedSha: sha, journal: journalPath,
    secret: path.join(dir, `candidate-fixture-secret-${sha}.json`), receiptOut };
  assert.deepEqual(fixtureTool.recoverPublishedCleanupIntent(args, journal,
    attestationSha256, loadResultSha256), receipt);
  assert.deepEqual(JSON.parse(fs.readFileSync(receiptOut, 'utf8')), receipt);
  fs.writeFileSync(receiptOut, fixtureTool.canonicalBytes({ ...receipt, tokenDenied: false }));
  assert.throws(() => fixtureTool.recoverPublishedCleanupIntent(args, journal,
    attestationSha256, loadResultSha256), /differs|foreign/i);
  assert.equal(JSON.parse(fs.readFileSync(receiptOut, 'utf8')).tokenDenied, false,
    'foreign occupied receipt must never be deleted or replaced');
});

test('fresh independent observation proves exact rows, assignments, and JWT claims', () => {
  const fixture = buildFixture({ expectedSha: sha, runNonce: '1'.repeat(32), requestSha256 });
  const sql = buildVerifySql(fixture);
  assert.match(sql, new RegExp(fixture.foreignTenantWorkOrderId));
  assert.match(sql, new RegExp(fixture.foreignFacilityWorkOrderId));
  assert.match(sql, /viewerAssignedOnlyPrimaryFacility/);
  const now = Date.now();
  const observed = {
    schemaVersion: 1, kind: 'server-switch-candidate-fixture-observation', expectedSha: sha,
    result: 'OBSERVED', runNonce: fixture.runNonce, stateDigest: fixture.stateDigest,
    observedAt: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    authority, rootReceiptSha256: '5'.repeat(64), containers: containers(),
    counts: { companies: 2, users: 3, facilities: 3, assignments: 2, workOrders: 2, refreshTokens: 0 },
    relations: { foreignTenantWorkOrderExists: true, foreignFacilityWorkOrderExists: true,
      viewerAssignedOnlyPrimaryFacility: true, technicianAssignedOnlyPrimaryFacility: true,
      adminDeleteAuthorized: true },
    cache,
    jwt: {
      viewer: { userId: fixture.viewerId, companyId: fixture.companyAId, role: 'VIEWER', tokenSha256: 'a'.repeat(64), expiresInSeconds: 2700, remainingSeconds: 2600 },
      technician: { userId: fixture.technicianId, companyId: fixture.companyAId, role: 'TECHNICIAN', tokenSha256: 'b'.repeat(64), expiresInSeconds: 2700, remainingSeconds: 2600 },
      admin: { userId: fixture.adminId, companyId: fixture.companyAId, role: 'ADMIN', tokenSha256: 'c'.repeat(64), expiresInSeconds: 2700, remainingSeconds: 2600 },
    },
  };
  validateObservedAttestation(observed, fixture, now);
  assert.throws(() => validateObservedAttestation({ ...observed, jwt: { ...observed.jwt,
    technician: { ...observed.jwt.technician, remainingSeconds: 100 } } }, fixture, now), /JWT/);
});

test('cleanup is exact-run scoped, cascades fixture companies, and proves global tenant zeroes', () => {
  const fixture = buildFixture({ expectedSha: sha, runNonce: 'c'.repeat(32), requestSha256 });
  const sql = buildCleanupSql(fixture);
  assert.match(sql, /DELETE FROM "companies"/);
  assert.match(sql, /companies.*users.*facilities.*facility_assignments.*work_orders.*refresh_tokens/s);
  assert.doesNotMatch(sql, /TRUNCATE|DROP|admin_/);
  const postDeleteSql = buildPostAuthorizedDeleteSql(fixture);
  assert.match(postDeleteSql, new RegExp(fixture.foreignTenantWorkOrderId));
  assert.match(postDeleteSql, /postAuthorizedDeleteForeignTenantRowExists/);
  assert.match(postDeleteSql, /adminDeleteAuthorized/);
});

test('attestation and cleanup contracts bind SHA, nonce, state digest, zero proof, and token denial', () => {
  const fixture = buildFixture({ expectedSha: sha, runNonce: 'd'.repeat(32), requestSha256 });
  const attestation = {
    schemaVersion: 1, kind: 'server-switch-candidate-fixture-attestation', expectedSha: sha,
    result: 'READY', runNonce: fixture.runNonce, stateDigest: fixture.stateDigest,
    authority, rootReceiptSha256: '5'.repeat(64), containers: containers(),
    counts: { companies: 2, users: 3, facilities: 3, assignments: 2, workOrders: 2, refreshTokens: 0 },
    relations: { foreignTenantWorkOrderExists: true, foreignFacilityWorkOrderExists: true,
      viewerAssignedOnlyPrimaryFacility: true, technicianAssignedOnlyPrimaryFacility: true,
      adminDeleteAuthorized: true }, cache,
  };
  validateAttestation(attestation, fixture);
  const loadResult = {
    schemaVersion: 1, profile: 'server-switch-candidate-100vu', expectedSha: sha,
    target: { origin: 'https://app.neryth.com', hostname: 'app.neryth.com', ip: '203.0.113.44' },
    evidence: { requestSha256, fixtureRunNonce: fixture.runNonce, fixtureStateDigest: fixture.stateDigest },
    hostile: { tenantDeleteAttempts: 1, tenantDeleteFailures: 0,
      authorizedTenantDeleteAttempts: 1, authorizedTenantDeleteFailures: 0 },
  };
  validateDeleteProbeLoadResult(loadResult, fixture, '203.0.113.44');
  assert.throws(() => validateDeleteProbeLoadResult({ ...loadResult,
    evidence: { ...loadResult.evidence, requestSha256: '0'.repeat(64) } }, fixture, '203.0.113.44'),
  /request|evidence/i);
  assert.throws(() => validateDeleteProbeLoadResult({ ...loadResult,
    hostile: { ...loadResult.hostile, authorizedTenantDeleteAttempts: 0 } }, fixture, '203.0.113.44'),
  /authorized|probe/i);
  const cleanup = {
    schemaVersion: 1, kind: 'server-switch-candidate-fixture-cleanup', expectedSha: sha,
    result: 'CLEAN', runNonce: fixture.runNonce, stateDigest: fixture.stateDigest,
    authority, rootCleanupReceiptSha256: '6'.repeat(64),
    attestationSha256: 'e'.repeat(64),
    requestSha256, loadResultSha256: 'f'.repeat(64),
    postAuthorizedDeleteObservation: { observedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      foreignWorkOrderIdSha256: sha256(fixture.foreignTenantWorkOrderId),
      postAuthorizedDeleteForeignTenantRowExists: true, adminDeleteAuthorized: true,
      authorizedTenantDeleteAttempts: 1, authorizedTenantDeleteFailures: 0 },
    zeros: { companies: 0, users: 0, facilities: 0, assignments: 0, workOrders: 0, refreshTokens: 0 },
    tokenDenied: true, cacheInvalidationPublished: true, tokenArtifactRemoved: true,
    foreignTenantDeletePreserved: true, authorizedForeignTenantDeletePreserved: true,
  };
  const expected = { expectedSha: sha, runNonce: fixture.runNonce, stateDigest: fixture.stateDigest,
    attestationSha256: 'e'.repeat(64), requestSha256, loadResultSha256: 'f'.repeat(64),
    foreignWorkOrderIdSha256: sha256(fixture.foreignTenantWorkOrderId), authority };
  validateCleanupReceipt(cleanup, expected);
  assert.throws(() => validateCleanupReceipt({ ...cleanup, tokenDenied: false }, expected), /token denial/);
  assert.throws(() => validateCleanupReceipt({ ...cleanup, tokenArtifactRemoved: false }, expected), /artifact removal/);
  assert.throws(() => validateCleanupReceipt({ ...cleanup,
    postAuthorizedDeleteObservation: { ...cleanup.postAuthorizedDeleteObservation,
      postAuthorizedDeleteForeignTenantRowExists: false } }, expected), /authorized|row/i);
});

test('secret authority rejects non-canonical fixture state before SSH or token use', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-known-hosts-'));
  fs.chmodSync(dir, 0o700);
  const knownHostsFile = path.join(dir, 'known-hosts');
  fs.writeFileSync(knownHostsFile, 'candidate key\n', { mode: 0o600 });
  const fixture = buildFixture({ expectedSha: sha, runNonce: 'f'.repeat(32), requestSha256 });
  const secret = { schemaVersion: 1, kind: 'server-switch-candidate-fixture-secret', expectedSha: sha,
    fixture, authority,
    remoteStatePath: `/var/lib/neryth/server-switch-candidate-fixture/${sha}/${fixture.runNonce}.json`,
    viewerAccessToken: 'a.b.c', technicianAccessToken: 'd.e.f', adminAccessToken: 'g.h.i',
    tokenSha256: { viewer: sha256('a.b.c'), technician: sha256('d.e.f'), admin: sha256('g.h.i') },
    sshAlias: 'neryth-candidate', knownHostsFile, targetIp: '203.0.113.44' };
  validateSecret(secret, sha);
  assert.throws(() => validateSecret({ ...secret, fixture: { ...fixture, companyAId: 'attacker' } }, sha),
    /not canonical/);
});

test('secret and evidence outputs are exclusive owner-only files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-fixture-'));
  fs.chmodSync(dir, 0o700);
  const file = path.join(dir, 'secret.json');
  writeOwnerOnlyExclusive(file, Buffer.from('{}\n'));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.throws(() => writeOwnerOnlyExclusive(file, Buffer.from('{}\n')), /exists|EEXIST/);
});

test('every fixture SSH call disables connection multiplexing explicitly', () => {
  const source = fs.readFileSync(require.resolve('./server-switch-candidate-fixture.cjs'), 'utf8');
  for (const option of ['ControlMaster=no', 'ControlPath=none', 'ControlPersist=no', 'ClearAllForwardings=yes']) {
    assert.match(source, new RegExp(option), `fixture SSH must pin ${option}`);
  }
});

test('fixture SSH authority ignores aliases and HOME config and pins exact target tuple', () => {
  const args = sshArguments({ targetIp: '186.240.150.172',
    knownHostsFile: '/private/evidence/known-hosts' }, '/usr/bin/true');
  assert.deepEqual(args.slice(0, 2), ['-F', '/dev/null']);
  for (const value of ['-l', 'nerythdeploy', '-p', '22', '-i', '/Users/kaantufan/.ssh/neryth',
    'UserKnownHostsFile=/private/evidence/known-hosts', '--', '186.240.150.172']) assert.ok(args.includes(value), value);
  assert.equal(args.includes('neryth-candidate'), false);
  assert.deepEqual(sshEnvironment(), { PATH: '/usr/bin:/bin', HOME: '/var/empty',
    LANG: 'C', LC_ALL: 'C', TZ: 'UTC' });
});

test('fixture lifecycle uses only the commissioned root wrapper and rejects forged authority output', () => {
  const source = fs.readFileSync(require.resolve('./server-switch-candidate-fixture.cjs'), 'utf8');
  assert.match(source, /\/usr\/local\/libexec\/neryth-gate\/run-server-switch-candidate-fixture/);
  assert.match(source, /\/usr\/bin\/sudo -n \$\{REMOTE_FIXTURE_WRAPPER\}/);
  assert.doesNotMatch(source, /\/home\/nerythdeploy\/neryth/);
  assert.doesNotMatch(source, /docker compose/);
  assert.doesNotMatch(source, /PSQL_COMMAND|runRemote\([^\n]+build(?:Create|Verify|Cleanup|PostAuthorizedDelete)Sql/);
  const fixture = buildFixture({ expectedSha: sha, runNonce: '7'.repeat(32), requestSha256 });
  const response = {
    schemaVersion: 1, kind: 'neryth-server-switch-candidate-fixture-authority', mode: 'observe',
    releaseSha: sha, sourceTree: authority.sourceTree,
    installReceiptSha256: authority.installReceiptSha256, commissionId: authority.commissionId,
    commissionReceiptSha256: authority.commissionReceiptSha256,
    runNonce: fixture.runNonce, requestSha256, statePath: `/var/lib/neryth/server-switch-candidate-fixture/${sha}/${fixture.runNonce}.json`,
    observedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'), stateDigest: fixture.stateDigest,
    phase: 'ACTIVE',
    containers: Object.fromEntries(['db', 'backend', 'redis'].map((name, index) => [name,
      { containerIdSha256: String(index + 1).repeat(64), imageId: `sha256:${String(index + 4).repeat(64)}`,
        running: true, healthy: true, restartCount: 0 }])),
    database: { companies: 2, users: 3, facilities: 3, assignments: 2, workOrders: 2,
      refreshTokens: 0, foreignTenantWorkOrderExists: true, foreignFacilityWorkOrderExists: true,
      viewerAssignedOnlyPrimaryFacility: true, technicianAssignedOnlyPrimaryFacility: true,
      adminDeleteAuthorized: true, postAuthorizedDeleteForeignTenantRowExists: true },
    cache: { viewerInvalidations: 1, technicianInvalidations: 1, adminInvalidations: 1 },
    jwt: {
      viewer: { role: 'VIEWER', userId: fixture.viewerId, companyId: fixture.companyAId,
        tokenSha256: 'a'.repeat(64), expiresInSeconds: 2700, remainingSeconds: 2600 },
      technician: { role: 'TECHNICIAN', userId: fixture.technicianId, companyId: fixture.companyAId,
        tokenSha256: 'b'.repeat(64), expiresInSeconds: 2700, remainingSeconds: 2600 },
      admin: { role: 'ADMIN', userId: fixture.adminId, companyId: fixture.companyAId,
        tokenSha256: 'c'.repeat(64), expiresInSeconds: 2700, remainingSeconds: 2600 },
    },
  };
  validateRemoteAuthorityReceipt(response, 'observe', fixture, authority);
  assert.throws(() => validateRemoteAuthorityReceipt({ ...response, commissionId: 'f'.repeat(64) },
    'observe', fixture, authority), /commission|authority/i);
  assert.throws(() => validateRemoteAuthorityReceipt({ ...response,
    statePath: '/tmp/attacker-state.json' }, 'observe', fixture, authority), /state path/i);
  assert.throws(() => validateRemoteAuthorityReceipt({ ...response,
    containers: { ...response.containers, db: { ...response.containers.db, restartCount: 1 } } },
  'observe', fixture, authority), /container|restart/i);
});

test('root-installed fixture contract is pure, caller-identical, and exact-hash commissioned', () => {
  const contractPath = require.resolve('./server-switch-candidate-fixture-contract.cjs');
  const contractSource = fs.readFileSync(contractPath, 'utf8');
  assert.doesNotMatch(contractSource, /node:(?:fs|child_process|net|https)|ssh|sudo|docker|spawn|execSync/);
  for (const name of ['buildFixture', 'buildCreateSql', 'buildVerifySql', 'buildPostAuthorizedDeleteSql',
    'buildCleanupSql', 'buildTokenScript', 'canonicalBytes', 'sha256']) {
    assert.equal(typeof pureContract[name], 'function', `${name} must be an exact pure export`);
  }
  const fixture = buildFixture({ expectedSha: sha, runNonce: '6'.repeat(32), requestSha256 });
  assert.deepEqual(fixture, pureContract.buildFixture({ expectedSha: sha,
    runNonce: '6'.repeat(32), requestSha256 }));
  assert.equal(buildCreateSql(fixture), pureContract.buildCreateSql(fixture));
  assert.equal(buildVerifySql(fixture), pureContract.buildVerifySql(fixture));
  const installedPath = '/usr/local/libexec/neryth-gate/server-switch-candidate-fixture-contract.cjs';
  const required = [
    { kind: 'fixtureWrapper', path: '/usr/local/libexec/neryth-gate/run-server-switch-candidate-fixture',
      sha256: '1'.repeat(64), bytes: 100, mode: 0o500 },
    { kind: 'fixtureWrapperInternal', path: '/usr/local/libexec/neryth-gate/run-server-switch-candidate-fixture.cjs',
      sha256: '2'.repeat(64), bytes: 100, mode: 0o500 },
    { kind: 'fixtureContract', path: installedPath, sha256: sha256(fs.readFileSync(contractPath)),
      bytes: fs.statSync(contractPath).size, mode: 0o500 },
  ];
  const artifacts = [...required, ...Array.from({ length: 29 }, (_, index) => ({
    kind: `other-${index}`, path: `/etc/neryth/other-${index}`, sha256: 'f'.repeat(64),
    bytes: index + 1, mode: 0o600,
  }))];
  const preflight = { schemaVersion: 1, kind: 'neryth-runtime-authority-preflight',
    tool: 'evidence-exporter', releaseSha: sha, ...authority, artifactCount: 32, artifacts, ready: true };
  validateCommissionPreflight(preflight, sha);
  const drifted = { ...preflight, artifacts: preflight.artifacts.map((item) => ({ ...item })) };
  drifted.artifacts.find((item) => item.kind === 'fixtureContract').path = '/tmp/user-contract.cjs';
  assert.throws(() => validateCommissionPreflight(drifted, sha), /commissioned artifact/i);
});
