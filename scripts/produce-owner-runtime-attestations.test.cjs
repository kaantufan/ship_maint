'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const runtime = require('./produce-admin-control-plane-runtime-acceptance.cjs');
const launcher = require('./launch-owner-runtime-attestations.cjs');
const owner = require('./produce-owner-runtime-attestations.cjs');

const SHA = 'a'.repeat(40);
const H = (value) => value.repeat(64);
const NOW = Date.parse('2026-08-21T10:00:30Z');

function publicationBillingValue() {
  return { schemaVersion: 1, kind: 'neryth-openai-billing-readback', releaseSha: SHA,
    requestNonce: H('d'),
    observedAt: '2026-08-21T10:00:10Z', provider: 'openai',
    accountScope: 'authenticated-owner-account', authenticated: true,
    settingsSurface: 'billing-overview', autoRechargeEnabled: false, captureSha256: H('1') };
}

function commissionReceipt() {
  const artifacts = Array.from({ length: 32 }, (_, index) => ({
    kind: `artifact-${String(index).padStart(2, '0')}`,
    path: `/usr/local/libexec/neryth-gate/artifact-${String(index).padStart(2, '0')}`,
    sha256: String((index % 9) + 1).repeat(64), bytes: index + 1, mode: 0o600,
  }));
  const moveAuthority = { platform: 'linux', path: '/usr/bin/mv', realPath: '/usr/bin/mv',
    sha256: H('e'), bytes: 1024, mode: 0o755, uid: 0, gid: 0, dev: '1', ino: '2',
    nlink: 1, noReplaceMechanism: 'gnu-mv-n-renameat2-noreplace',
    noReplaceProbe: 'PASS_DESTINATION_INSERTION_RACE' };
  const value = { schemaVersion: 1, kind: 'neryth-runtime-authority-commission', releaseSha: SHA,
    sourceTree: 'b'.repeat(40), installReceiptSha256: H('a'), commissionId: '',
    installedAt: '2026-08-21T10:00:00Z', moveAuthority, artifacts };
  value.commissionId = runtime.sha256(runtime.canonicalBytes({ schemaVersion: 1,
    kind: 'neryth-runtime-authority-commission-plan', releaseSha: value.releaseSha,
    sourceTree: value.sourceTree, installReceiptSha256: value.installReceiptSha256,
    moveAuthority, artifacts }));
  return value;
}

function launcherFixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-owner-launcher-')));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = (name) => {
    const value = path.join(root, name);
    fs.mkdirSync(value, { recursive: true, mode: 0o700 });
    fs.chmodSync(value, 0o700);
    return value;
  };
  const sourceRoot = directory('source');
  const installed = directory('installed');
  const etc = directory('etc');
  const layout = {
    publicLauncher: path.join(installed, 'neryth-owner-runtime-attestations'),
    internalLauncher: path.join(installed, 'launch-owner-runtime-attestations.cjs'),
    producer: path.join(installed, 'produce-owner-runtime-attestations.cjs'),
    adminSigner: path.join(installed, 'owner-mac-sign-admin-control-plane-request.cjs'),
    node: path.join(installed, 'node'), git: path.join(installed, 'git'),
    gpg: path.join(installed, 'gpg'), createdb: path.join(installed, 'createdb'),
    pgRestore: path.join(installed, 'pg_restore'), psql: path.join(installed, 'psql'),
    dropdb: path.join(installed, 'dropdb'),
    sshKeygen: path.join(installed, 'ssh-keygen'),
    sudoers: path.join(etc, 'neryth-owner-runtime-attestations.sudoers'),
    installReceipt: path.join(etc, 'owner-runtime-attestation-install.json'),
    installSignature: path.join(etc, 'owner-runtime-attestation-install.json.sig'),
    installTrust: path.join(etc, 'owner-runtime-attestation-install.allowed_signers'),
    installJournal: path.join(etc, 'owner-runtime-attestation-install.journal'),
    cleanMacWorkRoot: path.join(root, 'clean-mac-integration'),
    cleanMacRuntimeObservation: path.join(root, 'clean-mac-integration', 'runtime-acceptance.json'),
    cleanMacCandidateReceipt: path.join(root, 'clean-mac-integration', 'candidate-receipt.json'),
    cleanMacDirtySource: path.join(root, 'clean-mac-integration', 'dirty-checkout'),
    cleanMacRuntimeSigningKey: path.join(root, 'runtime-signing-key'),
    cleanMacCandidateSigningKey: path.join(root, 'candidate-signing-key'),
  };
  const ownerUid = process.getuid() || 501;
  const ownerGid = process.getgid() || 20;
  const bytes = {
    publicLauncher: fs.readFileSync(require.resolve('./launch-owner-runtime-attestations.sh')),
    internalLauncher: fs.readFileSync(require.resolve('./launch-owner-runtime-attestations.cjs')),
    producer: fs.readFileSync(require.resolve('./produce-owner-runtime-attestations.cjs')),
    adminSigner: fs.readFileSync(require.resolve('./owner-mac-sign-admin-control-plane-request.cjs')),
    node: Buffer.from('fixed-owner-node\n'), git: Buffer.from('fixed-owner-git\n'),
    gpg: Buffer.from('fixed-owner-gpg\n'), createdb: Buffer.from('fixed-owner-createdb\n'),
    pgRestore: Buffer.from('fixed-owner-pg-restore\n'), psql: Buffer.from('fixed-owner-psql\n'),
    dropdb: Buffer.from('fixed-owner-dropdb\n'),
    sshKeygen: Buffer.from('fixed-owner-ssh-keygen\n'),
    installTrust: Buffer.from(`${launcher.INSTALL_PRINCIPAL} ssh-ed25519 QUFBQQ==\n`),
    sudoers: launcher.ownerSudoersBytes(ownerUid, layout),
  };
  for (const required of launcher.REQUIRED_ARTIFACTS) {
    fs.writeFileSync(layout[required.kind], bytes[required.kind], { mode: required.mode });
    fs.chmodSync(layout[required.kind], required.mode);
  }
  fs.writeFileSync(layout.installSignature, 'sshsig\n', { mode: 0o400 });
  const artifacts = launcher.REQUIRED_ARTIFACTS.map((required) => ({
    kind: required.kind, path: layout[required.kind], sourcePath: required.sourcePath,
    sha256: runtime.sha256(bytes[required.kind]), bytes: bytes[required.kind].length,
    mode: required.mode,
  }));
  const receipt = { schemaVersion: 1, kind: 'neryth-owner-runtime-attestation-install',
    releaseSha: SHA, sourceTree: 'b'.repeat(40),
    sourceRootSha256: runtime.sha256(Buffer.from(sourceRoot)), installedAt: '2026-08-21T10:00:00Z',
    ownerUid, ownerGid, artifacts };
  fs.writeFileSync(layout.installReceipt, runtime.canonicalBytes(receipt), { mode: 0o400 });
  const blobs = new Map(launcher.REQUIRED_ARTIFACTS.filter((value) => value.sourcePath !== null)
    .map((required) => [required.sourcePath, bytes[required.kind]]));
  const gitInvocations = [];
  const gitSpawn = (command, argv, options) => {
    gitInvocations.push({ command, argv, options });
    const tail = argv.slice(argv.indexOf(sourceRoot) + 1);
    if (tail[0] === 'rev-parse' && tail[2] === 'HEAD^{commit}') {
      return { status: 0, stdout: Buffer.from(`${SHA}\n`) };
    }
    if (tail[0] === 'rev-parse' && tail[2] === 'HEAD^{tree}') {
      return { status: 0, stdout: Buffer.from(`${receipt.sourceTree}\n`) };
    }
    if (tail[0] === 'status') return { status: 0, stdout: Buffer.alloc(0) };
    if (tail[0] === 'show') {
      const sourcePath = tail[1].slice(SHA.length + 1);
      return { status: blobs.has(sourcePath) ? 0 : 1,
        stdout: blobs.get(sourcePath) || Buffer.alloc(0) };
    }
    return { status: 1, stdout: Buffer.alloc(0) };
  };
  const verify = (extra = {}) => launcher.verifyOwnerRuntimeInstall({ expectedSha: SHA,
    sourceRoot, ownerUid, ownerGid, layout, expectedRootUid: process.getuid(), nowMs: NOW,
    spawn: gitSpawn, verifySignature: () => true, execPath: layout.node, ...extra });
  return { root, sourceRoot, installed, layout, bytes, blobs, receipt, ownerUid, ownerGid,
    gitInvocations, gitSpawn, verify };
}

function setFixtureNodeBytes(value, nodeBytes) {
  fs.chmodSync(value.layout.node, 0o700);
  fs.writeFileSync(value.layout.node, nodeBytes);
  fs.chmodSync(value.layout.node, 0o555);
  value.bytes.node = nodeBytes;
  const nodeArtifact = value.receipt.artifacts.find((artifact) => artifact.kind === 'node');
  nodeArtifact.sha256 = runtime.sha256(nodeBytes);
  nodeArtifact.bytes = nodeBytes.length;
  fs.chmodSync(value.layout.installReceipt, 0o600);
  fs.writeFileSync(value.layout.installReceipt, runtime.canonicalBytes(value.receipt), { mode: 0o400 });
  fs.chmodSync(value.layout.installReceipt, 0o400);
}

test('owner billing and recovery expose no caller-claim builders and use fixed output contracts', () => {
  assert.equal(owner.buildBillingAttestation, undefined);
  assert.equal(owner.buildRecoveryAttestation, undefined);
  assert.equal(owner.OUTPUTS.billing.receiptPath, runtime.BILLING_RECEIPT_PATH);
  assert.equal(owner.OUTPUTS.billing.signaturePath, runtime.BILLING_SIGNATURE_PATH);
  assert.equal(owner.OUTPUTS.recovery.receiptPath, runtime.BACKUP_RECEIPT_PATH);
  assert.equal(owner.OUTPUTS.recovery.signaturePath, runtime.BACKUP_SIGNATURE_PATH);
  assert.equal(owner.OUTPUTS.commission.principal, 'neryth-runtime-authority-commission-v1');
  assert.equal(owner.OUTPUTS.commission.namespace, 'neryth-runtime-authority-commission');
  assert.doesNotMatch(fs.readFileSync(require.resolve('./produce-owner-runtime-attestations.cjs'), 'utf8'),
    /require\(['"]\.\/produce-admin-control-plane-runtime-acceptance\.cjs['"]\)/);
});

test('owner Mac signs only the exact canonical 32-artifact commission plan', () => {
  const value = commissionReceipt();
  assert.equal(owner.buildCommissionAttestation(value, SHA, NOW), value);
  const drifted = globalThis.structuredClone(value);
  drifted.artifacts[0].sha256 = '0'.repeat(64);
  assert.throws(() => owner.buildCommissionAttestation(drifted, SHA, NOW), /commission id/i);
  assert.deepEqual(owner.parseCli(['--commission', '--expected-sha', SHA, '--observation',
    '/private/tmp/runtime-authority-commission.json', '--output-root', '/private/tmp/export',
    '--signing-key', '/Users/owner/.ssh/neryth-commission']), {
    kind: 'commission', expectedSha: SHA,
    observationPath: '/private/tmp/runtime-authority-commission.json',
    outputRoot: '/private/tmp/export', signingKey: '/Users/owner/.ssh/neryth-commission',
  });
});

test('caller-authored billing or restore claims cannot enter fixed evidence modes', () => {
  for (const argv of [
    ['--billing', '--expected-sha', SHA, '--observation', '/tmp/forged', '--output-root', '/tmp/o',
      '--signing-key', '/tmp/k'],
    ['--recovery', '--expected-sha', SHA, '--evidence-digest', H('1'), '--output-root', '/tmp/o',
      '--signing-key', '/tmp/k'],
    ['--billing', '--expected-sha', SHA, '--auto-recharge', 'false', '--output-root', '/tmp/o',
      '--signing-key', '/tmp/k'],
  ]) assert.throws(() => owner.parseCli(argv), /fixed installed evidence|private values|Usage/i);
});

test('billing and recovery attestations are derived from fixed canonical evidence bytes, never caller digests', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-owner-evidence-')));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const paths = {
    billingCapture: path.join(root, 'openai-billing-capture.json'),
    billingCredentialConfig: path.join(root, 'openai-billing.curl-config'),
    backupManifest: path.join(root, 'backup-manifest.json'),
    backupManifestSignature: path.join(root, 'backup-manifest.json.sig'),
    databaseCiphertext: path.join(root, 'database.tar.zst.gpg'),
    uploadsCiphertext: path.join(root, 'uploads.tar.zst.gpg'),
    disposableDatabaseIdentity: path.join(root, 'disposable-database-identity.json'),
    restoreLog: path.join(root, 'restore-log.json'),
    backupTrustRoot: path.join(root, 'backup.allowed_signers'),
    restoreAuthority: path.join(root, 'restore-authority.json'),
    pgpass: path.join(root, 'restore.pgpass'),
  };
  const write = (file, value) => fs.writeFileSync(file,
    Buffer.isBuffer(value) ? value : runtime.canonicalBytes(value), { mode: 0o600 });
  const observedAt = '2026-08-21T10:00:10Z';
  write(paths.billingCredentialConfig, Buffer.from('header = "Authorization: Bearer fixture-secret"\n'));
  write(paths.databaseCiphertext, Buffer.from('database-ciphertext'));
  write(paths.uploadsCiphertext, Buffer.from('uploads-ciphertext'));
  const database = fs.readFileSync(paths.databaseCiphertext);
  const uploads = fs.readFileSync(paths.uploadsCiphertext);
  const manifest = { schemaVersion: 1, kind: 'neryth-owner-mac-backup-manifest', releaseSha: SHA,
    observedAt, targetDatabase: 'neryth_cutover_rehearsal', backupKind: 'runtime-acceptance',
    databaseCiphertext: { path: paths.databaseCiphertext, sha256: runtime.sha256(database), bytes: database.length },
    uploadsCiphertext: { path: paths.uploadsCiphertext, sha256: runtime.sha256(uploads), bytes: uploads.length },
    sourceAdminDigest: '' };
  const emptyDigest = runtime.sha256(Buffer.alloc(0));
  const aggregate = { admin_users: { count: 1, setDigest: H('a') },
    admin_webauthn_credentials: { count: 0, setDigest: emptyDigest },
    admin_recovery_codes: { count: 0, setDigest: emptyDigest },
    admin_audit_logs: { count: 0, setDigest: emptyDigest },
    god_audit_logs: { count: 0, setDigest: emptyDigest } };
  manifest.sourceAdminDigest = owner.adminFiveTableDigest(aggregate);
  write(paths.backupManifest, manifest);
  write(paths.backupManifestSignature, Buffer.from('manifest-signature'));
  write(paths.backupTrustRoot, Buffer.from('principal ssh-ed25519 QUFBQQ==\n'));
  const gpgHome = path.join(root, 'gnupg');
  fs.mkdirSync(gpgHome, { mode: 0o700 });
  fs.chmodSync(gpgHome, 0o700);
  const fingerprint = 'A'.repeat(40);
  write(paths.pgpass, Buffer.from('127.0.0.1:55432:postgres:neryth_restore:fixture-password\n'));
  write(paths.restoreAuthority, { schemaVersion: 1, kind: 'neryth-owner-mac-restore-authority',
    releaseSha: SHA, gpgHome, gpgFingerprint: fingerprint, databaseHost: '127.0.0.1',
    databasePort: 55432, databaseUser: 'neryth_restore', maintenanceDatabase: 'postgres',
    clusterSystemIdentifier: '123456789', pgpassPath: paths.pgpass });
  const providerResponse = { object: 'organization.billing.settings', authenticated: true,
    organizationId: 'org-measured-123', requestId: 'request-measured-123', autoRechargeEnabled: false };
  let decryptCount = 0;
  let disposableDatabaseExists = false;
  const invocations = [];
  const measuredRun = (command, argv, options) => {
    invocations.push({ command, argv, options });
    let stdout = Buffer.alloc(0);
    if (command === owner.FIXED_COMMANDS.curl) stdout = runtime.canonicalBytes(providerResponse);
    if (command === owner.FIXED_COMMANDS.gpg) {
      if (argv.includes('--list-secret-keys')) stdout = Buffer.from(`fpr:::::::::${fingerprint}:\n`);
      else { decryptCount += 1; stdout = Buffer.from(decryptCount === 1 ? 'database-archive' : 'uploads-archive'); }
    }
    if (command === owner.FIXED_COMMANDS.createdb) disposableDatabaseExists = true;
    if (command === owner.FIXED_COMMANDS.dropdb) disposableDatabaseExists = false;
    if (command === owner.FIXED_COMMANDS.psql) {
      if (argv.includes('SELECT system_identifier::text FROM pg_control_system();')) stdout = Buffer.from('123456789\n');
      else if (argv.some((item) => item.includes("json_build_object('systemIdentifier'")))
        stdout = runtime.canonicalBytes({ systemIdentifier: '123456789',
          name: `${manifest.targetDatabase}_${H('9').slice(0, 16)}`, oid: 42,
          owner: 'neryth_restore', marker: `neryth-owner-restore:${SHA}:${H('9')}` });
      else if (argv.some((item) => item.includes("json_build_object('oid',oid::int")))
        stdout = runtime.canonicalBytes({ oid: 42, owner: 'neryth_restore',
          marker: `neryth-owner-restore:${SHA}:${H('9')}` });
      else if (argv.some((item) => item.includes('SELECT COALESCE((SELECT oid::text FROM pg_database')))
        stdout = Buffer.from(disposableDatabaseExists ? '42\n' : 'ABSENT\n');
      else stdout = runtime.canonicalBytes(argv.includes(owner.ADMIN_AGGREGATE_SQL)
        ? aggregate : { database: `${manifest.targetDatabase}_${H('9').slice(0, 16)}`, oid: 42,
          systemIdentifier: '123456789' });
    }
    return { status: 0, stdout, stderr: Buffer.alloc(0) };
  };

  const billing = owner.deriveBillingAttestation(SHA,
    { paths, requestNonce: H('9'), expectedUid: process.getuid(), nowMs: NOW, run: measuredRun });
  assert.equal(billing.value.captureSha256, runtime.sha256(fs.readFileSync(paths.billingCapture)));
  assert.equal(billing.bundle.capture.sha256, billing.value.captureSha256);
  assert.equal(billing.bundle.capture.ino, fs.statSync(paths.billingCapture).ino);
  const recovery = owner.deriveRecoveryAttestation(SHA, { paths, requestNonce: H('9'), expectedUid: process.getuid(),
    nowMs: NOW, run: measuredRun });
  assert.equal(recovery.value.databaseCiphertextSha256, runtime.sha256(database));
  assert.equal(recovery.value.uploadsCiphertextSha256, runtime.sha256(uploads));
  assert.equal(recovery.bundle.files.databaseCiphertext.ino, fs.statSync(paths.databaseCiphertext).ino);
  assert.equal(recovery.bundle.files.backupTrustRoot.sha256,
    runtime.sha256(fs.readFileSync(paths.backupTrustRoot)));
  const signatureInvocation = invocations.find((item) => item.command === owner.FIXED_COMMANDS.sshKeygen);
  assert.ok(signatureInvocation.argv.includes('/dev/fd/3'));
  assert.ok(signatureInvocation.argv.includes('/dev/fd/4'));
  assert.ok(Number.isInteger(signatureInvocation.options.stdio[3]));
  assert.ok(Number.isInteger(signatureInvocation.options.stdio[4]));
  assert.equal(recovery.value.evidenceBundleSha256,
    runtime.sha256(runtime.canonicalBytes(recovery.bundle)));

  fs.writeFileSync(paths.databaseCiphertext, Buffer.alloc(database.length, 0x78), { mode: 0o600 });
  assert.throws(() => owner.deriveRecoveryAttestation(SHA, { paths, requestNonce: H('9'), expectedUid: process.getuid(),
    nowMs: NOW, run: measuredRun }), /ciphertext|manifest|contradict/i);
  fs.writeFileSync(paths.databaseCiphertext, database, { mode: 0o600 });
  assert.throws(() => owner.deriveRecoveryAttestation(SHA, { paths, requestNonce: H('9'), expectedUid: process.getuid(),
    nowMs: NOW, run: (command) => ({ status: command === owner.FIXED_COMMANDS.sshKeygen ? 1 : 0,
      stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }) }), /signature|command/i);

  assert.throws(() => owner.deriveBillingAttestation(SHA,
    { paths, requestNonce: H('9'), expectedUid: process.getuid(), nowMs: NOW,
      run: () => ({ status: 0, stdout: runtime.canonicalBytes({ ...providerResponse,
        autoRechargeEnabled: true }), stderr: Buffer.alloc(0) }) }),
  /auto-recharge|billing response/i);
  assert.throws(() => owner.deriveBillingAttestation(SHA, { paths, requestNonce: H('9'), expectedUid: process.getuid(),
    nowMs: NOW, run: () => ({ status: 1, stdout: runtime.canonicalBytes(providerResponse),
      stderr: Buffer.alloc(0) }) }), /provider|command/i);
  write(paths.disposableDatabaseIdentity, { schemaVersion: 1,
    kind: 'neryth-disposable-restore-database-identity', releaseSha: SHA,
    targetDatabase: manifest.targetDatabase, createdAt: observedAt, droppedAt: observedAt,
    sourceAdminDigest: manifest.sourceAdminDigest, restoredAdminDigest: manifest.sourceAdminDigest,
    identityDigest: H('b') });
  write(paths.restoreLog, { schemaVersion: 1, kind: 'neryth-owner-mac-restore-log',
    releaseSha: SHA, targetDatabase: manifest.targetDatabase, completedAt: observedAt,
    events: ['database-created', 'manifest-signature-verified', 'database-ciphertext-verified',
      'uploads-ciphertext-verified', 'admin-digest-verified', 'database-dropped'] });
  assert.throws(() => owner.deriveRecoveryAttestation(SHA, { paths, requestNonce: H('9'), expectedUid: process.getuid(),
    nowMs: NOW, run: () => ({ status: 1, stdout: Buffer.from('fabricated-success\n'),
      stderr: Buffer.alloc(0) }) }), /signature|command/i);
  assert.throws(() => owner.parseCli(['--recovery', '--expected-sha', SHA, '--observation',
    path.join(root, 'forged.json'), '--output-root', root, '--signing-key', path.join(root, 'key')]),
  /fixed installed evidence|Usage/i);

  const replacement = path.join(root, 'replacement');
  fs.writeFileSync(replacement, fs.readFileSync(paths.billingCapture), { mode: 0o600 });
  fs.renameSync(replacement, paths.billingCapture);
  assert.throws(() => owner.readStableEvidence(paths.billingCapture, process.getuid(), 1024 * 1024,
    { afterOpen: () => {
      const bytes = fs.readFileSync(paths.billingCapture);
      fs.unlinkSync(paths.billingCapture);
      fs.writeFileSync(paths.billingCapture, bytes, { mode: 0o600 });
    } }), /changed|replacement|inode/i);
});

test('owner launcher has a runnable narrow sudo entry and an atomic seven-plus artifact install procedure', () => {
  const gate = fs.readFileSync(require.resolve('./run-server-switch-candidate-gate.sh'), 'utf8');
  assert.match(gate, /readonly SUDO_BIN='\/usr\/bin\/sudo'/);
  assert.match(gate, /"\$SUDO_BIN" -n "\$OWNER_SIGNING_LAUNCHER" --runtime-acceptance/);
  assert.match(gate, /"\$SUDO_BIN" -n "\$OWNER_SIGNING_LAUNCHER" --candidate-receipt/);
  const publicLauncher = fs.readFileSync(require.resolve('./launch-owner-runtime-attestations.sh'), 'utf8');
  assert.match(publicLauncher, /SUDO_UID/);
  assert.match(publicLauncher, /NERYTH_OWNER_UID/);
  assert.ok(launcher.REQUIRED_ARTIFACTS.length >= 8);
  assert.ok(launcher.REQUIRED_ARTIFACTS.some((item) => item.kind === 'sudoers' && item.mode === 0o440));
  assert.equal(launcher.LAYOUT.sudoers,
    '/private/etc/sudoers.d/neryth-owner-runtime-attestations');
  assert.equal(typeof launcher.installOwnerRuntimeAuthority, 'function');
  assert.equal(typeof launcher.buildOwnerRuntimeInstallReceipt, 'function');
});

test('macOS authority bootstrap is SIP-safe and owner preflight reaches root-only launcher through sudo', () => {
  const gate = fs.readFileSync(require.resolve('./run-server-switch-candidate-gate.sh'), 'utf8');
  assert.doesNotMatch(gate, /assert_immutable_tool "\$OWNER_SIGNING_LAUNCHER"/);
  assert.match(gate, /assert_sudo_owner_signing_authority/);
  assert.match(gate,
    /"\$SUDO_BIN" -n "\$OWNER_SIGNING_LAUNCHER" --probe-authority --expected-sha "\$EXPECTED_SHA"/);
  const sshKeygen = launcher.REQUIRED_ARTIFACTS.find((artifact) => artifact.kind === 'sshKeygen');
  assert.equal(sshKeygen.path, '/usr/bin/ssh-keygen');
  assert.equal(sshKeygen.mode, 0o755);
  assert.equal(sshKeygen.install, false);
  assert.ok(launcher.REQUIRED_ARTIFACTS.some((artifact) => artifact.kind === 'installTrust'));
  assert.equal(typeof launcher.parseBootstrapInstallArgv, 'function');
  assert.equal(typeof launcher.probeOwnerRuntimeAuthority, 'function');
  assert.doesNotMatch(fs.readFileSync(require.resolve('./launch-owner-runtime-attestations.cjs'), 'utf8'),
    /replaceFile\(layout\[artifact\.kind\].*sshKeygen/s);
});

test('owner-mac-authority-integration: clean owner Mac exposes durable receipt build, interrupted-install recovery, and mandatory sudo integration evidence', () => {
  assert.equal(typeof launcher.parseReceiptBuildArgv, 'function');
  assert.equal(typeof launcher.publishOwnerRuntimeInstallReceipt, 'function');
  assert.equal(typeof launcher.recoverOwnerRuntimeInstall, 'function');
  const source = fs.readFileSync(require.resolve('./launch-owner-runtime-attestations.cjs'), 'utf8');
  assert.match(source, /--build-install-receipt/);
  assert.match(source, /owner-runtime-attestation-install\.journal/);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json')));
  assert.match(pkg.scripts['check:server-switch'], /owner-mac-authority-integration/);
});

test('owner-mac-authority-integration: canonical gate requires a non-self-authenticated clean-Mac artifact and bootstrap signer', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json')));
  const command = pkg.scripts['check:owner-mac-authority-integration'];
  const productionCommand = pkg.scripts['check:owner-mac-authority-production'];
  assert.doesNotMatch(command, /--test-name-pattern/);
  assert.match(command, /produce-owner-runtime-attestations\.test\.cjs/);
  assert.doesNotMatch(command, /NERYTH_CLEAN_MAC_AUTHORITY_ARTIFACT/);
  assert.match(productionCommand, /NERYTH_EXPECTED_SHA/);
  assert.match(productionCommand, /\/usr\/bin\/sudo -n \/opt\/neryth\/bin\/neryth-owner-runtime-attestations/);
  assert.match(productionCommand, /\/opt\/neryth\/etc\/clean-mac-owner-authority\.json/);
  assert.match(productionCommand, /\/opt\/neryth\/etc\/owner-runtime-attestation-install\.allowed_signers/);
  assert.equal(typeof launcher.parseBootstrapReceiptSignArgv, 'function');
  assert.equal(typeof launcher.publishBootstrapInstallSignature, 'function');
  assert.equal(typeof launcher.verifyCleanMacAuthorityArtifact, 'function');
  const source = fs.readFileSync(require.resolve('./launch-owner-runtime-attestations.cjs'), 'utf8');
  assert.match(source, /\/usr\/bin\/sudo/);
  assert.match(source, /\/usr\/sbin\/visudo/);
  assert.match(source, /--sign-install-receipt/);
  assert.match(source, /clean-mac-authority-artifact/);
});

test('owner-mac-authority-integration: bootstrap signer journals exact bytes and clean-Mac artifact is cryptographically required', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), '.neryth-clean-mac-artifact-')));
  fs.chmodSync(root, 0o700); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const receiptPath = path.join(root, 'install.json');
  const signaturePath = `${receiptPath}.sig`;
  const bootstrapReceipt = { schemaVersion: 1,
    kind: 'neryth-owner-runtime-attestation-install', releaseSha: SHA,
    sourceTree: 'b'.repeat(40), sourceRootSha256: H('c'),
    installedAt: '2026-08-21T10:00:00Z', ownerUid: process.getuid(),
    ownerGid: process.getgid() || 20, artifacts: launcher.REQUIRED_ARTIFACTS.map((entry) => ({
      kind: entry.kind, path: launcher.LAYOUT[entry.kind], sourcePath: entry.sourcePath,
      sha256: H('a'), bytes: 64, mode: entry.mode })) };
  fs.writeFileSync(receiptPath, runtime.canonicalBytes(bootstrapReceipt), { mode: 0o600 });
  const signed = launcher.publishBootstrapInstallSignature({ expectedSha: SHA, receiptPath,
    signaturePath, signingKey: path.join(root, 'ephemeral-key-reference'), expectedUid: process.getuid(),
    spawn: (command, argv) => {
      assert.equal(command, '/usr/bin/ssh-keygen'); assert.ok(argv.includes(launcher.INSTALL_NAMESPACE));
      fs.writeFileSync(signaturePath, 'SSHSIG fixture\n', { mode: 0o600 });
      return { status: 0, stdout: '', stderr: '' };
    } });
  const journal = JSON.parse(fs.readFileSync(signed.journalPath));
  assert.equal(journal.state, 'published');
  assert.equal(journal.receiptSha256, runtime.sha256(fs.readFileSync(receiptPath)));

  const artifactPath = path.join(root, 'clean-mac-authority-artifact.json');
  const artifactSignature = `${artifactPath}.sig`;
  const trustRoot = path.join(root, 'artifact.allowed_signers');
  const plan = launcher.buildCanonicalCleanMacCommandPlan({ expectedSha: SHA,
    cleanMacSourceTree: 'b'.repeat(40), cleanMacSourceRoot: root });
  const checks = plan.commandSpecs.map((spec) => ({ name: spec.name, status: 'PASS',
    command: spec.command, argv: spec.argv, identity: spec.identity,
    cwd: spec.cwd, environment: spec.environment,
    expectedStatus: spec.expectedStatus, semanticPredicate: spec.semanticPredicate,
    argvSha256: runtime.sha256(runtime.canonicalBytes({ argv: spec.argv })), exitStatus: 0,
    stdoutSha256: H('2'), stderrSha256: H('3') }));
  const artifact = { schemaVersion: 3, kind: 'neryth-clean-mac-owner-authority-integration',
    releaseSha: SHA, sourceTree: 'b'.repeat(40), sourceRoot: root, platform: 'darwin',
    executedAt: '2026-08-21T10:00:00Z', rootUid: process.getuid(),
    ownerUid: process.getuid() || 501, ownerGid: process.getgid() || 20, checks,
    artifacts: launcher.REQUIRED_ARTIFACTS.map((entry, index) => ({ kind: entry.kind,
      path: launcher.LAYOUT[entry.kind], sourcePath: entry.sourcePath, sha256: H('a'), bytes: 64,
      mode: entry.mode, uid: process.getuid(), gid: process.getgid(), dev: '1',
      ino: String(index + 1), nlink: 1 })) };
  fs.writeFileSync(artifactPath, runtime.canonicalBytes(artifact), { mode: 0o600 });
  const testKey = path.join(root, 'test-only-ed25519');
  const keygen = spawnSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', testKey],
    { encoding: 'utf8', shell: false, env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } });
  assert.equal(keygen.status, 0, keygen.stderr);
  const publicKey = fs.readFileSync(`${testKey}.pub`, 'utf8').trim();
  fs.writeFileSync(trustRoot, `${launcher.INSTALL_PRINCIPAL} ${publicKey}\n`, { mode: 0o400 });
  const signArtifact = spawnSync('/usr/bin/ssh-keygen', ['-Y', 'sign', '-f', testKey,
    '-n', launcher.INSTALL_NAMESPACE, artifactPath],
  { encoding: 'utf8', shell: false, env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } });
  assert.equal(signArtifact.status, 0, signArtifact.stderr);
  fs.chmodSync(artifactSignature, 0o600);
  assert.equal(launcher.verifyCleanMacAuthorityArtifact({ artifactPath,
    signaturePath: artifactSignature, trustRootPath: trustRoot, expectedSha: SHA,
    expectedUid: process.getuid(), expectedRootUid: process.getuid(),
    nowMs: NOW, reattestArtifact: (entry) => entry }).releaseSha, SHA);
  const forgedCommand = JSON.parse(JSON.stringify(artifact));
  forgedCommand.checks[4].command = '/usr/bin/true';
  fs.writeFileSync(artifactPath, runtime.canonicalBytes(forgedCommand), { mode: 0o600 });
  assert.throws(() => launcher.verifyCleanMacAuthorityArtifact({ artifactPath,
    signaturePath: artifactSignature, trustRootPath: trustRoot, expectedSha: SHA,
    expectedUid: process.getuid(), expectedRootUid: process.getuid(), nowMs: NOW,
    verifySignature: () => true, reattestArtifact: (entry) => entry }), /incomplete|authority/i);
  fs.writeFileSync(artifactPath, runtime.canonicalBytes(artifact), { mode: 0o600 });
  assert.throws(() => launcher.verifyCleanMacAuthorityArtifact({ artifactPath,
    signaturePath: artifactSignature, trustRootPath: trustRoot, expectedSha: 'b'.repeat(40),
    expectedUid: process.getuid(), expectedRootUid: process.getuid(),
    nowMs: NOW, reattestArtifact: (entry) => entry }), /incomplete|release|artifact/i);
  assert.throws(() => launcher.verifyCleanMacAuthorityArtifact({ artifactPath,
    signaturePath: artifactSignature, trustRootPath: trustRoot, expectedSha: SHA,
    expectedUid: process.getuid(), expectedRootUid: process.getuid(),
    nowMs: NOW, verifySignature: () => false,
    reattestArtifact: (entry) => entry }), /signature/i);
  assert.throws(() => launcher.parseCleanMacArtifactArgv(['--verify-clean-mac-authority-artifact']),
    /argv|invalid/i);
});

test('R6 hostile: clean-Mac authority is exact, reattested, non-checkout and signer-recoverable', () => {
  assert.equal(typeof launcher.buildCleanMacAuthorityArtifact, 'function');
  assert.equal(typeof launcher.validateCleanMacArtifactInventory, 'function');
  assert.equal(typeof launcher.recoverBootstrapInstallSignature, 'function');
  const source = fs.readFileSync(require.resolve('./launch-owner-runtime-attestations.cjs'), 'utf8');
  assert.match(source, /cleanMacSourceTree/);
  assert.match(source, /artifact\.gid/);
  assert.match(source, /artifact\.bytes/);
  assert.match(source, /after-bootstrap-signature-terminal/);
  assert.match(source, /expectedUid: expectedRootUid/);
  assert.doesNotMatch(source,
    /__filename === LAYOUT\.internalLauncher \|\| bootstrap \|\| receiptBuild \|\| receiptSign/);
});

test('R7 hostile: installed root bootstrap signer drops to the exact owner and exposes artifact build CLI', () => {
  assert.equal(typeof launcher.spawnVerifiedBootstrapSigner, 'function');
  assert.equal(typeof launcher.spawnVerifiedBootstrapSignerBytes, 'function');
  assert.equal(typeof launcher.bootstrapSignInstallReceipt, 'function');
  assert.equal(typeof launcher.parseCleanMacArtifactBuildArgv, 'function');
  const source = fs.readFileSync(require.resolve('./launch-owner-runtime-attestations.cjs'), 'utf8');
  assert.match(source, /CHILD_BOOTSTRAP_SIGNER/);
  assert.match(source, /collected\.artifactBytes\.get\('internalLauncher'\)/);
  assert.match(source, /uid: environment\.ownerUid/);
  assert.match(source, /--build-clean-mac-authority-artifact/);
  assert.match(source, /__filename === LAYOUT\.internalLauncher/);
  assert.match(source, /neryth-clean-mac-authority-publication/);
  assert.match(source, /cleanMacJournal/);
  const productionBuild = require('../package.json').scripts['build:owner-mac-authority-production'];
  assert.match(productionBuild, /sudo -n \/opt\/neryth\/bin\/neryth-owner-runtime-attestations/);
  assert.match(productionBuild, /--build-clean-mac-authority-artifact/);
});

test('bootstrap artifact collection admits the production-sized Node binary only within its node-specific bound', (t) => {
  const value = launcherFixture(t);
  const productionNodeBytes = 86 * 1024 * 1024;
  const bytesFor = (nodeBytes) => (file, maxBytes) => {
    const kind = launcher.REQUIRED_ARTIFACTS
      .find((artifact) => value.layout[artifact.kind] === file)?.kind;
    const bytes = kind === 'node' ? Buffer.alloc(nodeBytes) : Buffer.from(`${kind}\n`);
    if (bytes.length > maxBytes) throw new Error(`owner installer bootstrap artifact is unsafe: ${file}`);
    return bytes;
  };
  const collected = launcher.collectOwnerRuntimeInstallArtifacts({ expectedSha: SHA,
    sourceRoot: value.sourceRoot, ownerUid: value.ownerUid, ownerGid: value.ownerGid,
    layout: value.layout, spawn: value.gitSpawn, readBootstrap: bytesFor(productionNodeBytes) });
  assert.equal(collected.artifactBytes.get('node').length, productionNodeBytes);
  assert.equal(launcher.BOOTSTRAP_ARTIFACT_MAX_BYTES.node, 96 * 1024 * 1024);
  assert.throws(() => launcher.collectOwnerRuntimeInstallArtifacts({ expectedSha: SHA,
    sourceRoot: value.sourceRoot, ownerUid: value.ownerUid, ownerGid: value.ownerGid,
    layout: value.layout, spawn: value.gitSpawn,
    readBootstrap: bytesFor(launcher.BOOTSTRAP_ARTIFACT_MAX_BYTES.node + 1) }),
  /bootstrap artifact is unsafe/i);
});

test('bootstrap artifact collection keeps Git, GPG, SSH, and PostgreSQL executables at the default bounded limit', (t) => {
  for (const kind of ['git', 'gpg', 'sshKeygen', 'createdb', 'pgRestore', 'psql', 'dropdb']) {
    const value = launcherFixture(t);
    const oversizedBytes = Buffer.alloc((32 * 1024 * 1024) + 1);
    assert.throws(() => launcher.collectOwnerRuntimeInstallArtifacts({ expectedSha: SHA,
      sourceRoot: value.sourceRoot, ownerUid: value.ownerUid, ownerGid: value.ownerGid,
      layout: value.layout, spawn: value.gitSpawn, readBootstrap: (file, maxBytes) => {
        const artifact = launcher.REQUIRED_ARTIFACTS
          .find((entry) => value.layout[entry.kind] === file);
        const bytes = artifact?.kind === kind ? oversizedBytes : Buffer.from(`${artifact?.kind}\n`);
        if (bytes.length > maxBytes) {
          throw new Error(`owner installer bootstrap artifact is unsafe: ${file}`);
        }
        return bytes;
      } }), /bootstrap artifact is unsafe/i, kind);
    assert.equal(launcher.BOOTSTRAP_ARTIFACT_MAX_BYTES[kind], 32 * 1024 * 1024, kind);
  }
});

test('R8 hostile: production clean-Mac commands are trusted canonical semantics, never caller argv or status', () => {
  assert.equal(typeof launcher.buildCanonicalCleanMacCommandPlan, 'function');
  assert.equal(typeof launcher.validateCanonicalCleanMacCommandPlan, 'function');
  const plan = launcher.buildCanonicalCleanMacCommandPlan({ expectedSha: SHA,
    cleanMacSourceTree: 'b'.repeat(40) });
  assert.equal(plan.commandSpecs.length, 10);
  assert.ok(plan.commandSpecs.every((spec) => spec.expectedStatus === 0));
  assert.ok(plan.commandSpecs.every((spec) => Array.isArray(spec.argv) && spec.argv.length > 0));
  assert.ok(plan.commandSpecs.every((spec) => typeof spec.semanticPredicate === 'string'
    && spec.semanticPredicate.length > 0));
  for (const mutate of [
    (value) => { value.commandSpecs[0].argv = ['-e', 'process.exit(0)']; },
    (value) => { [value.commandSpecs[0], value.commandSpecs[1]] =
      [value.commandSpecs[1], value.commandSpecs[0]]; },
    (value) => { value.commandSpecs[2].expectedStatus = 1; },
    (value) => { value.commandSpecs.pop(); },
    (value) => { value.releaseSha = 'c'.repeat(40); },
  ]) {
    const hostile = globalThis.structuredClone(plan);
    mutate(hostile);
    assert.throws(() => launcher.validateCanonicalCleanMacCommandPlan(hostile, {
      expectedSha: SHA, cleanMacSourceTree: 'b'.repeat(40) }), /canonical|semantic|release/i);
  }
  const productionBuild = require('../package.json').scripts['build:owner-mac-authority-production'];
  assert.doesNotMatch(productionBuild, /NERYTH_OWNER_COMMAND_PLAN|--command-plan/);
  assert.throws(() => launcher.buildCleanMacAuthorityArtifact({ expectedSha: SHA,
    cleanMacSourceTree: 'b'.repeat(40), ownerUid: process.getuid() || 501,
    ownerGid: process.getgid() || 20,
    run: () => ({ status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }) }),
  /semantic result/i);
});

test('R9 hostile: every canonical clean-Mac command is accepted by its fixed authority map', () => {
  const plan = launcher.buildCanonicalCleanMacCommandPlan({ expectedSha: SHA,
    cleanMacSourceTree: 'b'.repeat(40) });
  assert.equal(plan.commandSpecs.length, 10);
  for (const spec of plan.commandSpecs) {
    assert.equal(launcher.CLEAN_MAC_CHECK_COMMANDS[spec.name], spec.command, spec.name);
    assert.equal(launcher.validateCleanMacCheckCommand(spec.name, spec.command), spec.command);
  }
  assert.equal(plan.commandSpecs.find((spec) => spec.name === 'dirty-checkout-rejected').command,
    launcher.LAYOUT.node);
  assert.equal(plan.commandSpecs.find((spec) => spec.name === 'install-interruption-recovered').command,
    launcher.LAYOUT.node);
});

test('R9 positive: fixed production builder executes all ten checks and publishes a verifiable schema-v3 artifact', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clean-mac-r9-positive-')));
  fs.chmodSync(root, 0o700); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceTree = 'b'.repeat(40);
  const layout = { ...launcher.LAYOUT, installReceipt: path.join(root, 'install-receipt.json') };
  fs.writeFileSync(layout.installReceipt, '{}\n', { mode: 0o400 });
  const plan = launcher.buildCanonicalCleanMacCommandPlan({ expectedSha: SHA,
    cleanMacSourceTree: sourceTree, cleanMacSourceRoot: root, layout });
  let invocation = 0;
  const run = (command, argv, options) => {
    const spec = plan.commandSpecs[invocation++];
    assert.equal(command, spec.command, spec.name);
    assert.deepEqual(argv, spec.argv, spec.name);
    assert.equal(options.cwd, root, spec.name);
    assert.equal(options.env.PATH, '/usr/bin:/bin', spec.name);
    assert.equal(options.env.HOME, '/var/empty', spec.name);
    let stdout = '';
    if (['install-receipt', 'root-install', 'sudo-probe', 'repeat-sudo'].includes(spec.name)) {
      stdout = `OWNER_RUNTIME_AUTHORITY_PROBE status=PASS release=${SHA}\n`;
    } else if (spec.name === 'runtime-sign') {
      stdout = `OWNER_RUNTIME_ATTESTATION status=PASS kind=runtime-acceptance sha=${H('1')}\n`;
    } else if (spec.name === 'candidate-sign') {
      stdout = `OWNER_RUNTIME_ATTESTATION status=PASS kind=candidate-receipt sha=${H('2')}\n`;
    } else if (['dirty-checkout-rejected', 'install-interruption-recovered'].includes(spec.name)) {
      stdout = `OWNER_CLEAN_MAC_NEGATIVE_PROBE status=PASS probe=${spec.name} release=${SHA}\n`;
    }
    return { status: 0, stdout: Buffer.from(stdout), stderr: Buffer.alloc(0) };
  };
  const artifact = launcher.buildCleanMacAuthorityArtifact({ expectedSha: SHA,
    cleanMacSourceTree: sourceTree, cleanMacSourceRoot: root,
    ownerUid: process.getuid() || 501, ownerGid: process.getgid() || 20,
    layout, expectedRootUid: process.getuid(), nowMs: NOW, run,
    reattestArtifact: (_artifact, required) => ({ sha256: H('a'), bytes: 64,
      mode: required.mode, uid: process.getuid(), gid: process.getgid(), dev: '1',
      ino: String(launcher.REQUIRED_ARTIFACTS.indexOf(required) + 1), nlink: 1 }) });
  assert.equal(invocation, 10);
  assert.equal(artifact.checks.length, 10);
  assert.ok(artifact.checks.every((check) => check.status === 'PASS' && check.exitStatus === 0));
  const artifactPath = path.join(root, 'clean-mac-authority.json');
  fs.writeFileSync(artifactPath, runtime.canonicalBytes(artifact), { mode: 0o600 });
  const key = path.join(root, 'test-only-ed25519');
  const generated = spawnSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key],
    { encoding: 'utf8', shell: false, env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } });
  assert.equal(generated.status, 0, generated.stderr);
  const trust = path.join(root, 'allowed-signers');
  fs.writeFileSync(trust,
    `${launcher.INSTALL_PRINCIPAL} ${fs.readFileSync(`${key}.pub`, 'utf8').trim()}\n`, { mode: 0o400 });
  const signed = spawnSync('/usr/bin/ssh-keygen', ['-Y', 'sign', '-f', key,
    '-n', launcher.INSTALL_NAMESPACE, artifactPath],
  { encoding: 'utf8', shell: false, env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' } });
  assert.equal(signed.status, 0, signed.stderr);
  fs.chmodSync(`${artifactPath}.sig`, 0o600);
  const verified = launcher.verifyCleanMacAuthorityArtifact({ artifactPath,
    signaturePath: `${artifactPath}.sig`, trustRootPath: trust, expectedSha: SHA,
    expectedUid: process.getuid(), expectedRootUid: process.getuid(), nowMs: NOW,
    layout,
    expectedOwnerUid: artifact.ownerUid, expectedOwnerGid: artifact.ownerGid,
    reattestArtifact: (entry) => entry });
  assert.equal(verified.schemaVersion, 3);
  assert.equal(verified.checks.length, 10);
});

test('clean bootstrap signs exact release bytes only inside the owner UID/GID child', (t) => {
  const value = launcherFixture(t);
  const receiptPath = path.join(value.root, 'bootstrap-sign-receipt.json');
  const receipt = { ...value.receipt, artifacts: launcher.REQUIRED_ARTIFACTS.map((required) => ({
    kind: required.kind, path: launcher.LAYOUT[required.kind], sourcePath: required.sourcePath,
    sha256: runtime.sha256(value.bytes[required.kind]), bytes: value.bytes[required.kind].length,
    mode: required.mode,
  })) };
  fs.writeFileSync(receiptPath, runtime.canonicalBytes(receipt), { mode: 0o600 });
  const signingKey = path.join(value.root, 'private-key-must-not-be-opened-by-root');
  let observed;
  const result = launcher.bootstrapSignInstallReceipt({ expectedSha: SHA,
    sourceRoot: value.sourceRoot, stagedReceiptPath: receiptPath,
    stagedSignaturePath: `${receiptPath}.sig`, signingKey,
    bootstrapInstallTrust: '/root/bootstrap/trust', bootstrapNode: '/root/bootstrap/node',
    bootstrapGit: '/root/bootstrap/git', bootstrapSshKeygen: '/usr/bin/ssh-keygen',
    bootstrapGpg: '/root/bootstrap/gpg', bootstrapCreatedb: '/root/bootstrap/createdb',
    bootstrapPgRestore: '/root/bootstrap/pg_restore', bootstrapPsql: '/root/bootstrap/psql',
    bootstrapDropdb: '/root/bootstrap/dropdb',
  }, value.ownerUid, value.ownerGid, {
    collectArtifacts: () => ({ sourceTree: receipt.sourceTree,
      artifactBytes: new Map(launcher.REQUIRED_ARTIFACTS
        .map((required) => [required.kind, value.bytes[required.kind]])) }),
    clearSupplementaryGroups: () => {},
    spawn: (command, argv, options) => {
      observed = { command, argv, options };
      return { status: 0, stdout: 'OWNER_BOOTSTRAP_INSTALL_SIGNATURE status=PASS\n', stderr: '' };
    },
  });
  assert.match(result, /status=PASS/);
  assert.equal(observed.command, '/root/bootstrap/node');
  assert.equal(observed.options.uid, value.ownerUid);
  assert.equal(observed.options.gid, value.ownerGid);
  assert.ok(Number.isInteger(observed.options.stdio[3]));
  assert.ok(observed.argv.includes(signingKey));
  assert.equal(fs.existsSync(signingKey), false,
    'root bootstrap authority must not create or open the private-key path');
});

test('billing and restore semantics require installed fixed-command measurements, not shaped documents', () => {
  assert.equal(typeof owner.executeAuthenticatedBillingReadback, 'function');
  assert.equal(typeof owner.executeDisposableRestoreDrill, 'function');
  const shapedBilling = { schemaVersion: 1, kind: 'neryth-authenticated-openai-billing-capture',
    releaseSha: SHA, observedAt: '2026-08-21T10:00:10Z', provider: 'openai',
    accountScope: 'authenticated-owner-account', sessionState: 'authenticated',
    settingsSurface: 'billing-overview', autoRechargeState: 'disabled' };
  assert.throws(() => owner.executeAuthenticatedBillingReadback(SHA, {
    requestNonce: H('9'),
    run: () => ({ status: 1, stdout: runtime.canonicalBytes(shapedBilling), stderr: Buffer.alloc(0) }),
    readEvidence: () => ({ bytes: Buffer.from('header = "Authorization: Bearer fixture-secret"\n'),
      binding: { sha256: H('1') } }),
    nowMs: NOW,
  }), /provider|authenticated|observer|command/i);
  assert.throws(() => owner.executeDisposableRestoreDrill(SHA, {
    requestNonce: H('9'),
    run: () => ({ status: 1, stdout: Buffer.from('fabricated-success\n'), stderr: Buffer.alloc(0) }),
    nowMs: NOW,
  }), /restore|decrypt|command|signature|evidence|ENOENT/i);
});

test('restore runs only with receipt-bound tools and exact scrubbed GPG and PostgreSQL authority', () => {
  for (const kind of ['gpg', 'createdb', 'pgRestore', 'psql', 'dropdb']) {
    assert.ok(launcher.REQUIRED_ARTIFACTS.some((artifact) => artifact.kind === kind), kind);
  }
  assert.equal(typeof owner.validateRestoreAuthority, 'function');
  const source = fs.readFileSync(require.resolve('./produce-owner-runtime-attestations.cjs'), 'utf8');
  assert.match(source, /GNUPGHOME/);
  assert.match(source, /PGPASSFILE/);
  assert.match(source, /clusterSystemIdentifier/);
  assert.match(source, /before-database-create/);
  assert.match(source, /before-database-drop/);
  assert.doesNotMatch(source, /--maintenance-db=postgres/);
});

test('restore lifecycle intent is durable before create and blank or broad pgpass authority is rejected', () => {
  const paths = owner.derivedEvidencePaths(SHA, H('8'));
  assert.match(paths.restoreDatabaseJournal, /restore-database-lifecycle\.journal\.json$/);
  assert.equal(typeof owner.beginRestoreDatabaseLifecycle, 'function');
  assert.equal(typeof owner.recordRestoreDatabaseCreated, 'function');
  assert.equal(typeof owner.recoverRestoreDatabaseLifecycle, 'function');
  const source = fs.readFileSync(require.resolve('./produce-owner-runtime-attestations.cjs'), 'utf8');
  assert.doesNotMatch(source, /split\('\n'\)\.filter\(Boolean\)\.every/);
  assert.match(source, /after-restore-database-intent/);
  assert.match(source, /after-restore-database-created/);
  assert.match(source, /after-restore-database-dropped/);
  assert.match(source, /exactly one non-comment PGPASSFILE record/);
});

test('restore lifecycle recovery never adopts create-intended state and drops only exact marked ownership', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-restore-lifecycle-')));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const gpgHome = path.join(root, 'gnupg');
  fs.mkdirSync(gpgHome, { mode: 0o700 }); fs.chmodSync(gpgHome, 0o700);
  const base = { ...owner.OWNER_EVIDENCE_PATHS,
    billingCapture: path.join(root, 'openai-billing-capture.json'),
    restoreAuthority: path.join(root, 'restore-authority.json'),
    pgpass: path.join(root, 'restore.pgpass') };
  fs.writeFileSync(base.restoreAuthority, runtime.canonicalBytes({ schemaVersion: 1,
    kind: 'neryth-owner-mac-restore-authority', releaseSha: SHA, gpgHome,
    gpgFingerprint: 'A'.repeat(40), databaseHost: '127.0.0.1', databasePort: 55432,
    databaseUser: 'neryth_restore', maintenanceDatabase: 'postgres',
    clusterSystemIdentifier: '123456789', pgpassPath: base.pgpass }), { mode: 0o600 });
  fs.writeFileSync(base.pgpass,
    '127.0.0.1:55432:postgres:neryth_restore:fixture-password\n', { mode: 0o600 });
  const nonce = H('6');
  const paths = owner.derivedEvidencePaths(SHA, nonce, base);
  owner.beginDerivedEvidence(SHA, nonce, 'recovery', paths, process.getuid());
  const databaseName = `neryth_cutover_rehearsal_${nonce.slice(0, 16)}`;
  const marker = `neryth-owner-restore:${SHA}:${nonce}`;
  owner.beginRestoreDatabaseLifecycle(SHA, nonce, { paths, expectedUid: process.getuid(),
    clusterSystemIdentifier: '123456789', databaseName,
    databaseOwner: 'neryth_restore', ownershipMarker: marker });
  let exists = true; let drops = 0;
  const run = (command, argv) => {
    let stdout = Buffer.alloc(0);
    const sql = argv.at(-1);
    if (command === owner.FIXED_COMMANDS.psql) stdout = Buffer.from(sql.includes(
      "json_build_object('systemIdentifier'") && exists
      ? `${JSON.stringify({ systemIdentifier: '123456789', name: databaseName, oid: 42,
        owner: 'neryth_restore', marker })}\n`
      : sql.includes('SELECT system_identifier::text FROM pg_control_system();') ? '123456789\n'
      : sql.includes('shobj_description') && exists
        ? `${JSON.stringify({ oid: 42, owner: 'neryth_restore', marker })}\n`
        : exists ? '42\n' : 'ABSENT\n');
    if (command === owner.FIXED_COMMANDS.dropdb) { drops += 1; exists = false; }
    return { status: 0, stdout, stderr: Buffer.alloc(0) };
  };
  assert.throws(() => owner.recoverRestoreDatabaseLifecycle(SHA, nonce,
    { paths, expectedUid: process.getuid(), run }), /create-intended|unowned|foreign/i);
  assert.equal(drops, 0, 'create-intended presence must never be adopted or dropped');

  owner.recordRestoreDatabaseCreated(SHA, nonce, 42,
    { paths, expectedUid: process.getuid(), databaseOwner: 'neryth_restore', ownershipMarker: marker });
  const recovered = owner.recoverRestoreDatabaseLifecycle(SHA, nonce,
    { paths, expectedUid: process.getuid(), run });
  assert.equal(recovered.state, 'dropped');
  assert.equal(recovered.databaseOid, 42);
  assert.equal(drops, 1);

  const foreignNonce = H('7');
  const foreignPaths = owner.derivedEvidencePaths(SHA, foreignNonce, base);
  owner.beginDerivedEvidence(SHA, foreignNonce, 'recovery', foreignPaths, process.getuid());
  owner.beginRestoreDatabaseLifecycle(SHA, foreignNonce, { paths: foreignPaths,
    expectedUid: process.getuid(), clusterSystemIdentifier: '123456789',
    databaseName: `neryth_cutover_rehearsal_${foreignNonce.slice(0, 16)}`,
    databaseOwner: 'neryth_restore',
    ownershipMarker: `neryth-owner-restore:${SHA}:${foreignNonce}` });
  owner.recordRestoreDatabaseCreated(SHA, foreignNonce, 41,
    { paths: foreignPaths, expectedUid: process.getuid(), databaseOwner: 'neryth_restore',
      ownershipMarker: `neryth-owner-restore:${SHA}:${foreignNonce}` });
  exists = true;
  assert.throws(() => owner.recoverRestoreDatabaseLifecycle(SHA, foreignNonce,
    { paths: foreignPaths, expectedUid: process.getuid(), run }), /OID|foreign/i);
  assert.equal(drops, 1, 'foreign OID must block before dropdb');
});

test('R7 hostile: normal and recovery restore share an immediate exact destructive reattestation', () => {
  assert.equal(typeof owner.dropExactRestoreDatabase, 'function');
  assert.equal(typeof owner.recordRestoreDatabaseDropAuthorized, 'function');
  const source = fs.readFileSync(require.resolve('./produce-owner-runtime-attestations.cjs'), 'utf8');
  assert.match(source, /state: 'drop-authorized'/);
  assert.equal((source.match(/dropExactRestoreDatabase\(/g) || []).length, 3,
    'definition plus normal and recovery callers must share one drop boundary');
  assert.doesNotMatch(source, /before-database-drop[\s\S]{0,700}SELECT system_identifier::text/);
});

test('exact restore drop rejects every immediate identity mutation without invoking dropdb', () => {
  const journal = { schemaVersion: 1, kind: 'neryth-owner-restore-database-lifecycle',
    releaseSha: SHA, requestNonce: H('8'), clusterSystemIdentifier: '123456789',
    databaseName: `neryth_cutover_rehearsal_${H('8').slice(0, 16)}`,
    databaseOwner: 'neryth_restore', ownershipMarker: `neryth-owner-restore:${SHA}:${H('8')}`,
    databaseOid: 42, state: 'drop-intended' };
  const exact = { systemIdentifier: journal.clusterSystemIdentifier, name: journal.databaseName,
    oid: journal.databaseOid,
    owner: journal.databaseOwner, marker: journal.ownershipMarker };
  for (const observed of ['ABSENT', '{ambiguous',
    runtime.canonicalBytes({ ...exact, systemIdentifier: 'foreign-cluster' }),
    runtime.canonicalBytes({ ...exact, name: 'foreign_database' }),
    runtime.canonicalBytes({ ...exact, oid: 43 }),
    runtime.canonicalBytes({ ...exact, owner: 'foreign_owner' }),
    runtime.canonicalBytes({ ...exact, marker: 'foreign-marker' })]) {
    let drops = 0;
    assert.throws(() => owner.dropExactRestoreDatabase(journal, {
      pgEndpoint: [], pgEnv: {}, pgEvidence: {}, maintenanceDatabase: 'postgres',
      execute: (step, command) => {
        if (command === owner.FIXED_COMMANDS.dropdb) drops += 1;
        return step === 'before-database-drop' ? observed : Buffer.from('ABSENT\n');
      },
      authorizeDrop: () => ({ ...journal, state: 'drop-authorized' }),
    }), /disappeared|ambiguous|foreign/i);
    assert.equal(drops, 0);
  }
  let drops = 0;
  owner.dropExactRestoreDatabase(journal, {
    pgEndpoint: [], pgEnv: {}, pgEvidence: {}, maintenanceDatabase: 'postgres',
    execute: (step, command) => {
      if (command === owner.FIXED_COMMANDS.dropdb) drops += 1;
      return step === 'before-database-drop' ? runtime.canonicalBytes(exact) : Buffer.from('ABSENT\n');
    },
    authorizeDrop: () => ({ ...journal, state: 'drop-authorized' }),
  });
  assert.equal(drops, 1);
});

test('derived owner evidence is nonce-scoped, journaled, crash-recoverable, and sequential-release safe', () => {
  assert.equal(typeof owner.derivedEvidencePaths, 'function');
  assert.equal(typeof owner.recoverDerivedEvidence, 'function');
  assert.equal(typeof owner.markDerivedEvidenceTerminal, 'function');
  const one = owner.derivedEvidencePaths(SHA, H('1'));
  const two = owner.derivedEvidencePaths(SHA, H('2'));
  assert.notEqual(one.billingCapture, two.billingCapture);
  assert.match(one.journal, /journal/);
  const source = fs.readFileSync(require.resolve('./produce-owner-runtime-attestations.cjs'), 'utf8');
  assert.match(source, /after-derived-intent/);
  assert.match(source, /after-derived-publication/);
  assert.match(source, /after-derived-terminal/);
});

test('terminal derived journal is signed before export and every publication path is nonce scoped', () => {
  assert.equal(typeof owner.prepareDerivedEvidenceTerminal, 'function');
  assert.equal(typeof owner.attestationPublicationPaths, 'function');
  const first = owner.attestationPublicationPaths('/private/tmp/export', 'billing', H('1'));
  const second = owner.attestationPublicationPaths('/private/tmp/export', 'billing', H('2'));
  assert.notEqual(first.receiptPath, second.receiptPath);
  assert.notEqual(first.signaturePath, second.signaturePath);
  assert.notEqual(first.journalPath, second.journalPath);
  const source = fs.readFileSync(require.resolve('./produce-owner-runtime-attestations.cjs'), 'utf8');
  assert.match(source, /derivedJournal/);
  assert.ok(source.indexOf('prepareDerivedEvidenceTerminal(') < source.indexOf('publishAttestation({ value'),
    'terminal journal commitment must precede receipt/signature publication');
});

test('R6 hostile: terminal plan is recomputed from final projection and same nonce resumes publication', () => {
  assert.equal(typeof owner.derivedAttestationPlanSha256, 'function');
  assert.equal(typeof owner.validateDerivedJournalForAttestation, 'function');
  assert.equal(typeof owner.recoverAttestationPublication, 'function');
  const source = fs.readFileSync(require.resolve('./produce-owner-runtime-attestations.cjs'), 'utf8');
  assert.match(source, /after-publication-journal/);
  assert.match(source, /after-publication-verified/);
  assert.match(source, /same-nonce/);
  assert.doesNotMatch(source, /fs\.unlinkSync\(journalPath\)/);
});

test('derived evidence survives SIGTERM and SIGKILL publication boundaries and requires a fresh nonce', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-derived-journal-')));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const base = { ...owner.OWNER_EVIDENCE_PATHS,
    billingCapture: path.join(root, 'unused-billing-capture.json') };
  const publish = (nonce, bytes, checkpoint = () => {}) => {
    const paths = owner.derivedEvidencePaths(SHA, nonce, base);
    owner.publishDerivedEvidence({ expectedSha: SHA, requestNonce: nonce, mode: 'billing',
      paths, expectedUid: process.getuid(), kind: 'billingCapture', bytes, checkpoint });
    return paths;
  };

  const firstNonce = H('1');
  const firstBytes = runtime.canonicalBytes({ release: SHA, sequence: 1 });
  assert.throws(() => publish(firstNonce, firstBytes, (boundary) => {
    if (boundary === 'after-derived-intent') throw new Error('SIGTERM');
  }), /SIGTERM/);
  const firstPaths = publish(firstNonce, firstBytes);
  owner.markDerivedEvidenceTerminal(SHA, firstNonce, {
    schemaVersion: 1, kind: 'neryth-openai-billing-readback', releaseSha: SHA,
    requestNonce: firstNonce, evidenceBundle: { capture: {
      path: firstPaths.billingCapture, sha256: runtime.sha256(firstBytes), bytes: firstBytes.length,
      mode: 0o600, dev: fs.statSync(firstPaths.billingCapture).dev,
      ino: fs.statSync(firstPaths.billingCapture).ino, nlink: 1 } },
  }, { paths: firstPaths, expectedUid: process.getuid(), exportRoot: root });
  assert.throws(() => owner.beginDerivedEvidence(SHA, firstNonce, 'billing', firstPaths,
    process.getuid()), /fresh nonce|terminal/i);

  const secondNonce = H('2');
  const secondBytes = runtime.canonicalBytes({ release: SHA, sequence: 2, oid: 99 });
  assert.throws(() => publish(secondNonce, secondBytes, (boundary) => {
    if (boundary === 'after-derived-publication') throw new Error('SIGKILL');
  }), /SIGKILL/);
  const secondPaths = owner.derivedEvidencePaths(SHA, secondNonce, base);
  assert.equal(owner.recoverDerivedEvidence(SHA, secondNonce,
    { paths: secondPaths, expectedUid: process.getuid() }).status, 'recovered');
  assert.throws(() => owner.beginDerivedEvidence(SHA, secondNonce, 'billing', secondPaths,
    process.getuid()), /fresh nonce|recovered/i);

  const thirdNonce = H('3');
  const thirdPaths = publish(thirdNonce,
    runtime.canonicalBytes({ release: SHA, sequence: 3, oid: 100 }));
  const thirdBytes = fs.readFileSync(thirdPaths.billingCapture);
  owner.markDerivedEvidenceTerminal(SHA, thirdNonce, {
    schemaVersion: 1, kind: 'neryth-openai-billing-readback', releaseSha: SHA,
    requestNonce: thirdNonce, evidenceBundle: { capture: {
      path: thirdPaths.billingCapture, sha256: runtime.sha256(thirdBytes), bytes: thirdBytes.length,
      mode: 0o600, dev: fs.statSync(thirdPaths.billingCapture).dev,
      ino: fs.statSync(thirdPaths.billingCapture).ino, nlink: 1 } },
  }, { paths: thirdPaths, expectedUid: process.getuid(), exportRoot: root });
  assert.notEqual(firstPaths.billingCapture, thirdPaths.billingCapture);
  assert.equal(fs.existsSync(firstPaths.billingCapture), true);
  assert.equal(fs.existsSync(thirdPaths.billingCapture), true);
});

test('signed owner authority installer atomically publishes all artifacts then signature and receipt', (t) => {
  const value = launcherFixture(t);
  const stagedReceiptPath = path.join(value.root, 'staged-install.json');
  const stagedSignaturePath = `${stagedReceiptPath}.sig`;
  const receiptBytes = runtime.canonicalBytes(value.receipt);
  fs.writeFileSync(stagedReceiptPath, receiptBytes, { mode: 0o600 });
  fs.writeFileSync(stagedSignaturePath, 'staged-sshsig\n', { mode: 0o600 });
  const built = launcher.buildOwnerRuntimeInstallReceipt({ expectedSha: SHA,
    sourceRoot: value.sourceRoot, ownerUid: value.ownerUid, ownerGid: value.ownerGid,
    installedAt: value.receipt.installedAt, layout: value.layout,
    collectArtifacts: () => ({ sourceTree: value.receipt.sourceTree,
      artifactBytes: new Map(launcher.REQUIRED_ARTIFACTS
        .map((artifact) => [artifact.kind, value.bytes[artifact.kind]])) }) });
  assert.equal(built.receiptBytes.equals(receiptBytes), true);
  const result = launcher.installOwnerRuntimeAuthority({ expectedSha: SHA,
    sourceRoot: value.sourceRoot, ownerUid: value.ownerUid, ownerGid: value.ownerGid,
    stagedReceiptPath, stagedSignaturePath, layout: value.layout,
    expectedRootUid: process.getuid(), nowMs: NOW,
    buildReceipt: () => built, verifySignature: () => true, verifySudoers: () => true });
  assert.equal(result.artifactCount, launcher.REQUIRED_ARTIFACTS.length);
  assert.equal(fs.readFileSync(value.layout.installReceipt).equals(receiptBytes), true);
  assert.equal(fs.statSync(value.layout.sudoers).mode & 0o777, 0o440);
  assert.equal(fs.statSync(value.layout.installSignature).mode & 0o777, 0o400);
});

test('owner-mac-authority-integration: receipt bootstrap and root install resume exact interrupted records', (t) => {
  const value = launcherFixture(t);
  const outputPath = path.join(value.root, 'bootstrap-install-receipt.json');
  const collectArtifacts = () => ({ sourceTree: value.receipt.sourceTree,
    artifactBytes: new Map(launcher.REQUIRED_ARTIFACTS
      .map((artifact) => [artifact.kind, value.bytes[artifact.kind]])) });
  assert.throws(() => launcher.publishOwnerRuntimeInstallReceipt({ outputPath,
    expectedUid: value.ownerUid, expectedSha: SHA, sourceRoot: value.sourceRoot,
    ownerGid: value.ownerGid, installedAt: value.receipt.installedAt, layout: value.layout,
    collectArtifacts, checkpoint: (boundary) => {
      if (boundary === 'after-install-receipt-intent') throw new Error('SIGTERM');
    } }), /SIGTERM/);
  const recoveredReceipt = launcher.recoverOwnerRuntimeInstall({ outputPath, expectedSha: SHA,
    expectedUid: value.ownerUid });
  assert.equal(fs.readFileSync(outputPath).equals(recoveredReceipt.receiptBytes), true);

  const stagedReceiptPath = path.join(value.root, 'staged-resume.json');
  const stagedSignaturePath = `${stagedReceiptPath}.sig`;
  fs.writeFileSync(stagedReceiptPath, runtime.canonicalBytes(value.receipt), { mode: 0o600 });
  fs.writeFileSync(stagedSignaturePath, 'resume-sshsig\n', { mode: 0o600 });
  const options = { expectedSha: SHA, sourceRoot: value.sourceRoot,
    ownerUid: value.ownerUid, ownerGid: value.ownerGid, stagedReceiptPath, stagedSignaturePath,
    layout: value.layout, expectedRootUid: process.getuid(), nowMs: NOW,
    buildReceipt: () => ({ receipt: value.receipt, receiptBytes: runtime.canonicalBytes(value.receipt),
      artifactBytes: new Map(launcher.REQUIRED_ARTIFACTS
        .map((artifact) => [artifact.kind, value.bytes[artifact.kind]])) }),
    verifySignature: () => true, verifySudoers: () => true };
  assert.throws(() => launcher.installOwnerRuntimeAuthority({ ...options,
    checkpoint: (boundary) => {
      if (boundary === 'after-install-target:publicLauncher') throw new Error('SIGKILL');
    } }), /SIGKILL/);
  assert.equal(fs.existsSync(value.layout.installJournal), true);
  const resumed = launcher.installOwnerRuntimeAuthority(options);
  assert.equal(resumed.artifactCount, launcher.REQUIRED_ARTIFACTS.length);
  assert.equal(fs.existsSync(value.layout.installJournal), false);
});

test('Node size policy covers receipt, install recovery, runtime, and clean-Mac reattestation', (t) => {
  const value = launcherFixture(t);
  const productionNodeBytes = Buffer.alloc(85891376);
  setFixtureNodeBytes(value, productionNodeBytes);
  const buildReceipt = () => launcher.buildOwnerRuntimeInstallReceipt({ expectedSha: SHA,
    sourceRoot: value.sourceRoot, ownerUid: value.ownerUid, ownerGid: value.ownerGid,
    installedAt: value.receipt.installedAt, layout: value.layout,
    collectArtifacts: () => ({ sourceTree: value.receipt.sourceTree,
      artifactBytes: new Map(launcher.REQUIRED_ARTIFACTS
        .map((artifact) => [artifact.kind, value.bytes[artifact.kind]])) }) });
  const built = buildReceipt();
  assert.equal(built.receipt.artifacts.find((artifact) => artifact.kind === 'node').bytes,
    productionNodeBytes.length);
  assert.equal(launcher.validateReceipt(built.receipt, { expectedSha: SHA,
    sourceRoot: value.sourceRoot, ownerUid: value.ownerUid, ownerGid: value.ownerGid,
    layout: value.layout, nowMs: NOW }), built.receipt);
  const stagedReceiptPath = path.join(value.root, 'staged-node-size.json');
  const stagedSignaturePath = `${stagedReceiptPath}.sig`;
  fs.writeFileSync(stagedReceiptPath, built.receiptBytes, { mode: 0o600 });
  fs.writeFileSync(stagedSignaturePath, 'node-size-sshsig\n', { mode: 0o600 });
  const options = { expectedSha: SHA, sourceRoot: value.sourceRoot,
    ownerUid: value.ownerUid, ownerGid: value.ownerGid, stagedReceiptPath, stagedSignaturePath,
    layout: value.layout, expectedRootUid: process.getuid(), nowMs: NOW,
    buildReceipt, verifySignature: () => true, verifySudoers: () => true };
  assert.throws(() => launcher.installOwnerRuntimeAuthority({ ...options,
    checkpoint: (boundary) => {
      if (boundary === 'after-install-target:node') throw new Error('SIGKILL');
    } }), /SIGKILL/);
  assert.equal(fs.existsSync(value.layout.installJournal), true);
  assert.equal(launcher.installOwnerRuntimeAuthority(options).artifactCount,
    launcher.REQUIRED_ARTIFACTS.length);
  assert.equal(value.verify().receipt.artifacts.find((artifact) => artifact.kind === 'node').bytes,
    productionNodeBytes.length);
  const inventory = launcher.REQUIRED_ARTIFACTS.map((required) => {
    const bytes = value.bytes[required.kind];
    const stat = fs.lstatSync(value.layout[required.kind]);
    return { kind: required.kind, path: value.layout[required.kind], sourcePath: required.sourcePath,
      sha256: runtime.sha256(bytes), bytes: bytes.length, mode: required.mode,
      uid: stat.uid, gid: stat.gid, dev: String(stat.dev), ino: String(stat.ino),
      nlink: stat.nlink };
  });
  assert.deepEqual(launcher.validateCleanMacArtifactInventory({ artifacts: inventory }, {
    layout: value.layout, expectedRootUid: process.getuid() }), inventory);
  const tooLarge = globalThis.structuredClone(built.receipt);
  tooLarge.artifacts.find((artifact) => artifact.kind === 'node').bytes =
    launcher.BOOTSTRAP_ARTIFACT_MAX_BYTES.node + 1;
  assert.throws(() => launcher.validateReceipt(tooLarge, { expectedSha: SHA,
    sourceRoot: value.sourceRoot, ownerUid: value.ownerUid, ownerGid: value.ownerGid,
    layout: value.layout, nowMs: NOW }), /artifact binding is invalid: node/i);
});

test('distinct root and owner launch simulation signs runtime and candidate only after sudo transition', () => {
  const ownerUid = process.getuid() || 501;
  const ownerGid = process.getgid() || 20;
  for (const mode of ['--runtime-acceptance', '--candidate-receipt']) {
    const events = [];
    launcher.executeVerifiedOwnerProducer([mode, '--expected-sha', SHA,
      '--observation', '/private/tmp/evidence/receipt.json', '--output-root', '/private/tmp/evidence',
      '--signing-key', '/private/tmp/keys/distinct'], {
      sourceRoot: '/private/tmp/source', expectedRootUid: 0,
      env: { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC',
        NERYTH_OWNER_UID: String(ownerUid), NERYTH_OWNER_GID: String(ownerGid) },
      runtimeProcess: { getuid: () => 0 },
      verifyInstall: () => ({ receipt: { sourceTree: 'b'.repeat(40) }, receiptSha256: H('8'),
        producerBytes: Buffer.from('verified producer'), adminSignerBytes: Buffer.from('verified signer'),
        ownerUid, ownerGid }),
      clearSupplementaryGroups: () => events.push('root-cleared-groups'),
      spawnProducer: ({ uid, gid, argv }) => {
        events.push(`owner:${uid}:${gid}:${argv[0]}`);
        assert.equal(uid, ownerUid); assert.equal(gid, ownerGid);
        return 'SIGNED';
      },
    });
    assert.deepEqual(events, ['root-cleared-groups', `owner:${ownerUid}:${ownerGid}:${mode}`]);
  }
});

test('canonical publication is no-replace and delegates SSHSIG without copying a private key', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-owner-attestation-')));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const receiptPath = path.join(root, 'billing.json');
  const signaturePath = `${receiptPath}.sig`;
  let signed;
  const value = publicationBillingValue();
  owner.publishAttestation({ value,
    receiptPath, signaturePath, expectedUid: process.getuid(), sign: (request) => {
      signed = request;
      fs.writeFileSync(request.signaturePath, 'sshsig\n', { mode: 0o600, flag: 'wx' });
    }, verify: () => true });
  assert.equal(signed.namespace, 'neryth-openai-billing-readback');
  assert.equal(Object.hasOwn(signed, 'privateKey'), false);
  assert.equal(fs.statSync(receiptPath).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(`${receiptPath}.publication-journal.json`, 'utf8')).state,
    'verified');
  assert.doesNotThrow(() => owner.publishAttestation({ value, receiptPath, signaturePath,
    expectedUid: process.getuid(), sign: () => { throw new Error('must not resign'); }, verify: () => true }));
  const signatureBefore = fs.readFileSync(signaturePath);
  assert.throws(() => owner.publishAttestation({ value, receiptPath, signaturePath,
    expectedUid: process.getuid(), sign: () => { throw new Error('must not resign'); },
    verify: () => { throw new Error('invalid existing SSHSIG'); } }), /invalid existing SSHSIG/);
  assert.equal(fs.readFileSync(signaturePath).equals(signatureBefore), true);
  fs.writeFileSync(receiptPath, '{}\n', { mode: 0o600 });
  assert.throws(() => owner.publishAttestation({ value, receiptPath, signaturePath,
    expectedUid: process.getuid(), sign: () => {}, verify: () => true }), /changed|collision|drift/i);
});

test('publication journal recovers crashes after receipt or signature without replacing valid bytes', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-owner-retry-')));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const value = publicationBillingValue();
  for (const phase of ['after-receipt', 'after-signature']) {
    const receiptPath = path.join(root, `${phase}.json`);
    const signaturePath = `${receiptPath}.sig`;
    let signs = 0;
    assert.throws(() => owner.publishAttestation({ value, receiptPath, signaturePath,
      expectedUid: process.getuid(), sign: ({ signaturePath: output }) => {
        signs += 1;
        fs.writeFileSync(output, 'sshsig\n', { mode: 0o600, flag: 'wx' });
      }, verify: () => true, checkpoint: (valuePhase) => {
        if (valuePhase === phase) throw new Error(`crash ${phase}`);
      } }), new RegExp(`crash ${phase}`));
    assert.equal(fs.existsSync(`${receiptPath}.publication-journal.json`), true);
    assert.equal(fs.existsSync(receiptPath), true);
    assert.equal(fs.existsSync(signaturePath), phase === 'after-signature');
    owner.publishAttestation({ value, receiptPath, signaturePath, expectedUid: process.getuid(),
      sign: ({ signaturePath: output }) => {
        signs += 1;
        fs.writeFileSync(output, 'sshsig\n', { mode: 0o600, flag: 'wx' });
      }, verify: () => true });
    assert.equal(signs, 1);
    assert.equal(JSON.parse(fs.readFileSync(`${receiptPath}.publication-journal.json`, 'utf8')).state,
      'verified');
    assert.equal(fs.statSync(receiptPath).nlink, 1);
    assert.equal(fs.statSync(signaturePath).nlink, 1);
  }
  const receiptPath = path.join(root, 'partial-temp.json');
  const bytes = runtime.canonicalBytes(value);
  const temp = path.join(root, `.${path.basename(receiptPath)}.neryth-${runtime.sha256(bytes)}.tmp`);
  fs.writeFileSync(temp, Buffer.alloc(0), { mode: 0o600, flag: 'wx' });
  owner.publishAttestation({ value, receiptPath, signaturePath: `${receiptPath}.sig`,
    expectedUid: process.getuid(), sign: ({ signaturePath: output }) => {
      fs.writeFileSync(output, 'sshsig\n', { mode: 0o600, flag: 'wx' });
    }, verify: () => true });
  assert.equal(fs.existsSync(temp), false);
  assert.equal(fs.readFileSync(receiptPath).equals(bytes), true);
});

test('CLI keeps key material on the owner Mac and SSHSIG uses the exact namespace', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-owner-key-')));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const outputRoot = path.join(root, 'export');
  fs.mkdirSync(outputRoot, { mode: 0o700 });
  const keyRoot = path.join(root, 'keys');
  fs.mkdirSync(keyRoot, { mode: 0o700 });
  const signingKey = path.join(keyRoot, 'billing');
  fs.writeFileSync(signingKey, 'owner-key-stays-local\n', { mode: 0o600 });
  const receiptPath = path.join(outputRoot, 'billing.json');
  fs.writeFileSync(receiptPath, '{}\n', { mode: 0o600 });
  const signaturePath = `${receiptPath}.sig`;
  let invocation;
  owner.signWithOwnerKey({ receiptPath, signaturePath, namespace: 'neryth-openai-billing-readback',
    signingKey, outputRoot, expectedUid: process.getuid(), platform: 'darwin', spawn: (command, argv) => {
      invocation = { command, argv };
      fs.writeFileSync(signaturePath, 'sshsig\n', { mode: 0o600, flag: 'wx' });
      return { status: 0 };
    } });
  assert.equal(invocation.command, '/usr/bin/ssh-keygen');
  assert.deepEqual(invocation.argv, ['-Y', 'sign', '-f', signingKey, '-n',
    'neryth-openai-billing-readback', receiptPath]);
  let verification;
  owner.verifyOwnerSignature({ bytes: Buffer.from('{}\n'), signaturePath,
    namespace: 'neryth-openai-billing-readback', expectedUid: process.getuid(), platform: 'darwin',
    spawn: (command, argv, options) => {
      verification = { command, argv, input: options.input };
      return { status: 0 };
    } });
  assert.equal(verification.command, '/usr/bin/ssh-keygen');
  assert.deepEqual(verification.argv, ['-Y', 'check-novalidate', '-n',
    'neryth-openai-billing-readback', '-s', signaturePath]);
  assert.equal(verification.input.equals(Buffer.from('{}\n')), true);
  assert.equal(fs.existsSync(path.join(outputRoot, path.basename(signingKey))), false);
  const source = fs.readFileSync(require.resolve('./produce-owner-runtime-attestations.cjs'), 'utf8');
  assert.match(source, /process\.umask\(0o077\)/);
  assert.match(source, /fs\.fsyncSync\(descriptor\)/);
  assert.throws(() => owner.signWithOwnerKey({ receiptPath, signaturePath: `${signaturePath}.new`,
    namespace: 'neryth-openai-billing-readback', signingKey: path.join(outputRoot, 'inside'),
    outputRoot, expectedUid: process.getuid(), platform: 'darwin', spawn: () => ({ status: 1 }) }),
  /never enter|private/i);
  assert.deepEqual(owner.parseCli(['--billing', '--expected-sha', SHA,
    '--request-nonce', H('9'), '--output-root', outputRoot, '--signing-key', signingKey]),
  { kind: 'billing', expectedSha: SHA, requestNonce: H('9'), observationPath: null,
    outputRoot, signingKey });
});

test('fixed owner launcher verifies the signed install, exact tools, clean SHA/tree, and source blobs', (t) => {
  const value = launcherFixture(t);
  const verified = value.verify();
  assert.deepEqual(verified.receipt, value.receipt);
  assert.equal(verified.producerBytes.equals(value.bytes.producer), true);
  assert.equal(verified.ownerUid, value.ownerUid);
  assert.equal(value.gitInvocations.length >= 6, true);
  assert.equal(value.gitInvocations.every((item) => item.command === value.layout.git
    && item.options.uid === value.ownerUid && item.options.gid === value.ownerGid), true);
  let signatureInvocation;
  launcher.verifyInstallSignature(fs.readFileSync(value.layout.installReceipt), {
    layout: value.layout, expectedRootUid: process.getuid(), spawn: (command, argv, options) => {
      signatureInvocation = { command, argv, input: options.input };
      return { status: 0 };
    },
  });
  assert.equal(signatureInvocation.command, value.layout.sshKeygen);
  assert.deepEqual(signatureInvocation.argv, ['-Y', 'verify', '-f', value.layout.installTrust,
    '-I', launcher.INSTALL_PRINCIPAL, '-n', launcher.INSTALL_NAMESPACE,
    '-s', value.layout.installSignature]);
  assert.equal(signatureInvocation.input.equals(fs.readFileSync(value.layout.installReceipt)), true);
});

test('modified checkout, tree, launcher, producer, and fixed tool fail before producer or key access', (t) => {
  const scenarios = [
    ['checkout-head', (value) => ({ spawn: (command, argv) => {
      const result = value.gitSpawn(command, argv);
      return argv.includes('HEAD^{commit}') ? { status: 0, stdout: Buffer.from(`${'c'.repeat(40)}\n`) }
        : result;
    } })],
    ['checkout-tree', (value) => ({ spawn: (command, argv) => {
      const result = value.gitSpawn(command, argv);
      return argv.includes('HEAD^{tree}') ? { status: 0, stdout: Buffer.from(`${'d'.repeat(40)}\n`) }
        : result;
    } })],
    ['dirty-checkout', (value) => ({ spawn: (command, argv) => argv.includes('status')
      ? { status: 0, stdout: Buffer.from(' M scripts/produce-owner-runtime-attestations.cjs\n') }
      : value.gitSpawn(command, argv) })],
    ['source-blob', (value) => ({ spawn: (command, argv) => argv.includes('show')
      && argv.some((item) => String(item).endsWith('produce-owner-runtime-attestations.cjs'))
      ? { status: 0, stdout: Buffer.from('modified checkout producer\n') }
      : value.gitSpawn(command, argv) })],
    ['public-launcher', (value) => {
      fs.chmodSync(value.layout.publicLauncher, 0o700);
      fs.writeFileSync(value.layout.publicLauncher, 'modified launcher\n');
      fs.chmodSync(value.layout.publicLauncher, 0o500);
      return {};
    }],
    ['internal-launcher', (value) => {
      fs.chmodSync(value.layout.internalLauncher, 0o600);
      fs.writeFileSync(value.layout.internalLauncher, 'modified internal launcher\n');
      fs.chmodSync(value.layout.internalLauncher, 0o400);
      return {};
    }],
    ['installed-producer', (value) => {
      fs.chmodSync(value.layout.producer, 0o600);
      fs.writeFileSync(value.layout.producer, 'modified producer\n');
      fs.chmodSync(value.layout.producer, 0o400);
      return {};
    }],
    ['fixed-node', (value) => {
      fs.chmodSync(value.layout.node, 0o700);
      fs.writeFileSync(value.layout.node, 'modified node\n');
      fs.chmodSync(value.layout.node, 0o500);
      return {};
    }],
    ['fixed-git', (value) => {
      fs.chmodSync(value.layout.git, 0o700);
      fs.writeFileSync(value.layout.git, 'modified git\n');
      fs.chmodSync(value.layout.git, 0o555);
      return {};
    }],
    ['fixed-ssh-keygen', (value) => {
      fs.chmodSync(value.layout.sshKeygen, 0o755);
      fs.writeFileSync(value.layout.sshKeygen, 'modified ssh-keygen\n');
      fs.chmodSync(value.layout.sshKeygen, 0o555);
      return {};
    }],
  ];
  for (const [name, mutate] of scenarios) {
    const value = launcherFixture(t);
    const drift = mutate(value);
    let loaded = false;
    let keyOpened = false;
    const env = { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC',
      NERYTH_OWNER_UID: String(value.ownerUid), NERYTH_OWNER_GID: String(value.ownerGid) };
    assert.throws(() => launcher.executeVerifiedOwnerProducer(
      ['--billing', '--expected-sha', SHA, '--observation', '/private/tmp/observation.json',
        '--output-root', '/private/tmp/output', '--signing-key', '/private/tmp/key'], {
        sourceRoot: value.sourceRoot, layout: value.layout, expectedRootUid: process.getuid(),
        nowMs: NOW, env, runtimeProcess: { getuid: () => process.getuid() },
        verifyInstall: (options) => value.verify({ ...options, ...drift,
          execPath: value.layout.node, verifySignature: () => true }),
        loadProducer: () => { loaded = true; return { main: () => { keyOpened = true; } }; },
        dropPrivileges: () => {},
      }), /source|tree|dirty|blob|artifact|digest|release/i, name);
    assert.equal(loaded, false, `${name}: producer load`);
    assert.equal(keyOpened, false, `${name}: key access`);
  }
});

test('launcher clears hostile environment and spawns the verified producer non-root before evaluation', () => {
  const ownerUid = process.getuid() || 501;
  const ownerGid = process.getgid() || 20;
  const cleanEnv = { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC',
    NERYTH_OWNER_UID: String(ownerUid), NERYTH_OWNER_GID: String(ownerGid) };
  const macOsEnv = { ...cleanEnv, __CF_USER_TEXT_ENCODING: '0x1F5:0x23:0x18' };
  assert.deepEqual(launcher.assertLauncherEnvironment(macOsEnv), { ownerUid, ownerGid });
  assert.deepEqual(launcher.assertLauncherEnvironment({ ...cleanEnv,
    __CF_USER_TEXT_ENCODING: '0x0:35:24' }), { ownerUid, ownerGid });
  assert.throws(() => launcher.assertLauncherEnvironment({ ...cleanEnv,
    __CF_USER_TEXT_ENCODING: 'hostile-value' }), /env-i|environment/i);
  assert.throws(() => launcher.assertLauncherEnvironment({ ...cleanEnv,
    NODE_OPTIONS: '--require=/tmp/steal-key.cjs' }), /env-i|environment/i);
  assert.throws(() => launcher.assertLauncherEnvironment({ ...macOsEnv,
    NODE_OPTIONS: '--require=/tmp/steal-key.cjs' }), /env-i|environment/i);
  assert.throws(() => launcher.assertLauncherEnvironment({ ...cleanEnv,
    PATH: '/tmp/hostile:/usr/bin' }), /env-i|environment/i);
  const events = [];
  const result = launcher.executeVerifiedOwnerProducer(
    ['--billing', '--expected-sha', SHA, '--observation', '/private/tmp/observation.json',
      '--output-root', '/private/tmp/output', '--signing-key', '/private/tmp/key'], {
      sourceRoot: '/private/tmp/source', expectedRootUid: process.getuid(), env: cleanEnv,
      runtimeProcess: { getuid: () => process.getuid() },
      verifyInstall: () => {
        events.push('verify-install-source-tools');
        return { receipt: { sourceTree: 'b'.repeat(40) }, receiptSha256: H('8'),
          producerBytes: Buffer.from('verified producer'), adminSignerBytes: Buffer.from('verified admin signer'),
          ownerUid, ownerGid };
      },
      clearSupplementaryGroups: () => events.push('clear-supplementary-groups'),
      spawnProducer: (request) => {
        events.push('spawn-non-root');
        assert.equal(request.uid, ownerUid);
        assert.equal(request.gid, ownerGid);
        assert.equal(request.producerSha256, launcher.sha256(Buffer.from('verified producer')));
        assert.equal(request.adminSignerSha256, launcher.sha256(Buffer.from('verified admin signer')));
        events.push('load-verified-producer');
        events.push('private-key-sign');
        return 'PASS';
      },
    });
  assert.equal(result, 'PASS');
  assert.deepEqual(events, ['verify-install-source-tools', 'clear-supplementary-groups', 'spawn-non-root',
    'load-verified-producer', 'private-key-sign']);
  assert.ok(launcher.CHILD_BOOTSTRAP.indexOf('process.getuid() !== authority.ownerUid')
    < launcher.CHILD_BOOTSTRAP.indexOf('loaded._compile'));
  assert.match(launcher.CHILD_BOOTSTRAP, /readFileSync\(3\)/);
  assert.match(launcher.CHILD_BOOTSTRAP, /readFileSync\(4\)/);
});

test('hostile producer top-level side effects can only execute in the exact owner uid/gid child', () => {
  const ownerUid = process.getuid() || 501;
  const ownerGid = process.getgid() || 20;
  const env = { PATH: '/usr/bin:/bin', HOME: '/var/empty', LANG: 'C', LC_ALL: 'C', TZ: 'UTC',
    NERYTH_OWNER_UID: String(ownerUid), NERYTH_OWNER_GID: String(ownerGid) };
  let rootEvaluation = false;
  launcher.executeVerifiedOwnerProducer(['--billing', '--expected-sha', SHA,
    '--observation', '/private/tmp/o', '--output-root', '/private/tmp/r', '--signing-key', '/private/tmp/k'], {
    sourceRoot: '/private/tmp/source', expectedRootUid: process.getuid(), env,
    runtimeProcess: { getuid: () => process.getuid() },
    verifyInstall: () => ({ receipt: { sourceTree: 'b'.repeat(40) }, receiptSha256: H('8'),
      producerBytes: Buffer.from('globalThis.hostileTopLevel = process.getuid()'),
      adminSignerBytes: Buffer.from('module.exports = {}'), ownerUid, ownerGid }),
    clearSupplementaryGroups: () => {},
    loadProducer: () => { rootEvaluation = true; throw new Error('root evaluated producer'); },
    spawnProducer: ({ uid, gid }) => {
      assert.equal(uid, ownerUid); assert.equal(gid, ownerGid); return 'PASS';
    },
  });
  assert.equal(rootEvaluation, false);
});

test('owner launcher rejects symlink, hardlink, mode, receipt signature, and source-root drift', (t) => {
  {
    const value = launcherFixture(t);
    fs.unlinkSync(value.layout.git);
    fs.symlinkSync(value.layout.node, value.layout.git);
    assert.throws(() => value.verify(), /unsafe|artifact|symbolic/i);
  }
  {
    const value = launcherFixture(t);
    fs.unlinkSync(value.layout.git);
    fs.linkSync(value.layout.node, value.layout.git);
    assert.throws(() => value.verify(), /unsafe|link|artifact/i);
  }
  {
    const value = launcherFixture(t);
    fs.chmodSync(value.layout.internalLauncher, 0o600);
    assert.throws(() => value.verify(), /unsafe|mode|artifact/i);
  }
  {
    const value = launcherFixture(t);
    assert.throws(() => launcher.verifyInstallSignature(
      fs.readFileSync(value.layout.installReceipt), {
        layout: value.layout, expectedRootUid: process.getuid(), spawn: () => ({ status: 1 }),
      }), /SSHSIG|signature/i);
  }
  {
    const value = launcherFixture(t);
    const other = path.join(value.root, 'other-source');
    fs.mkdirSync(other, { mode: 0o700 });
    assert.throws(() => launcher.verifyOwnerRuntimeInstall({ expectedSha: SHA,
      sourceRoot: fs.realpathSync(other), ownerUid: value.ownerUid, ownerGid: value.ownerGid,
      layout: value.layout, expectedRootUid: process.getuid(), nowMs: NOW,
      verifySignature: () => true, spawn: value.gitSpawn, execPath: value.layout.node,
    }), /source|identity/i);
  }
});

test('mutable checkout CLI refuses before file access and public launcher is fixed env-i only', () => {
  const direct = spawnSync(process.execPath, [require.resolve('./produce-owner-runtime-attestations.cjs'),
    '--billing', '--expected-sha', SHA, '--observation', '/does/not/exist/observation.json',
    '--output-root', '/does/not/exist/output', '--signing-key', '/does/not/exist/private-key'], {
    encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', TZ: 'UTC' },
  });
  assert.equal(direct.status, 1);
  assert.match(direct.stderr, /fixed.*(?:launcher|Node|producer)/i);
  assert.doesNotMatch(direct.stderr, /ENOENT|private-key|observation\.json/);
  const publicBytes = fs.readFileSync(require.resolve('./launch-owner-runtime-attestations.sh'), 'utf8');
  assert.match(publicBytes, /exec \/usr\/bin\/env -i/);
  assert.match(publicBytes, /\/opt\/neryth\/bin\/node/);
  assert.match(publicBytes, /\/opt\/neryth\/libexec\/launch-owner-runtime-attestations\.cjs/);
  assert.match(publicBytes, /unset .*NODE_OPTIONS PATH/s);
  assert.equal(spawnSync('/bin/sh', ['-n'], { input: publicBytes }).status, 0);
});
