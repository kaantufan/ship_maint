#!/usr/bin/env node

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const contractPath = path.join(__dirname, 'lib', 'owner-mac-recovery-contract.cjs');
const contract = require(contractPath);
const safeTemporaryRoot = fs.realpathSync.native(os.tmpdir());

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const writePrivate = (file, bytes) => {
  fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
  return file;
};

function makeSigner(root, identity = contract.IDENTITY, namespace = contract.NAMESPACE) {
  const key = path.join(root, `key-${crypto.randomUUID()}`);
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
  const publicKey = fs.readFileSync(`${key}.pub`, 'utf8').trim().split(/\s+/).slice(0, 2).join(' ');
  const allowedSigners = writePrivate(
    path.join(root, `allowed-${crypto.randomUUID()}`),
    `${identity} namespaces="${namespace}" ${publicKey}\n`,
  );
  return { key, allowedSigners };
}

function signBody(root, signer, body, namespace = contract.NAMESPACE) {
  const bodyPath = writePrivate(
    path.join(root, `body-${crypto.randomUUID()}.json`),
    contract.canonicalBytes(body),
  );
  execFileSync('ssh-keygen', ['-q', '-Y', 'sign', '-f', signer.key, '-n', namespace, bodyPath]);
  const signature = fs.readFileSync(`${bodyPath}.sig`).toString('base64');
  return contract.canonicalBytes({ version: 1, body, signature });
}

function makeFixture(t) {
  const root = fs.mkdtempSync(path.join(safeTemporaryRoot, 'neryth-owner-recovery-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const stateDir = path.join(root, 'state');
  const backupDir = path.join(root, 'backups');
  fs.mkdirSync(stateDir, { mode: 0o700 });
  fs.mkdirSync(backupDir, { mode: 0o700 });
  const setId = 'predeploy_20260820_210000';
  const releaseSha = 'a'.repeat(40);
  const files = {
    database: `db_${setId}.dump.gpg`,
    uploads: `uploads_${setId}.tar.gz.gpg`,
    manifest: `backup_${setId}.manifest.json`,
    signature: `backup_${setId}.manifest.json.asc`,
  };
  writePrivate(path.join(backupDir, files.database), Buffer.from('database ciphertext\n'));
  writePrivate(path.join(backupDir, files.uploads), Buffer.from('uploads ciphertext\n'));
  const manifest = {
    version: 2,
    set_id: setId,
    kind: 'predeploy',
    timestamp: '20260820_210000',
    release_sha: releaseSha,
    artifacts: {
      database: {
        path: `db/${files.database}`,
        sha256: sha256(fs.readFileSync(path.join(backupDir, files.database))),
        bytes: fs.statSync(path.join(backupDir, files.database)).size,
      },
      uploads: {
        path: `uploads/${files.uploads}`,
        sha256: sha256(fs.readFileSync(path.join(backupDir, files.uploads))),
        bytes: fs.statSync(path.join(backupDir, files.uploads)).size,
      },
    },
  };
  writePrivate(path.join(backupDir, files.manifest), contract.canonicalBytes(manifest));
  writePrivate(path.join(backupDir, files.signature), Buffer.from('gpg detached signature\n'));
  const manifestSha256 = sha256(fs.readFileSync(path.join(backupDir, files.manifest)));
  const marker = {
    version: 2,
    set_id: setId,
    kind: 'predeploy',
    completed_at: '2026-08-20T21:00:00Z',
    completed_epoch: 1787259600,
    offsite_committed: false,
    offsite_provider: 'owner-mac-pull-pending',
    manifest_sha256: manifestSha256,
    source_sha: releaseSha,
    signing_fingerprint: 'A'.repeat(40),
  };
  writePrivate(path.join(stateDir, 'last-backup.json'), contract.canonicalBytes(marker));
  writePrivate(path.join(stateDir, 'deployed-sha'), `${releaseSha}\n`);
  const signer = makeSigner(root);
  const verifiedAt = '2026-08-20T21:10:00Z';
  const metadata = {
    version: 2,
    set_id: setId,
    manifest_sha256: manifestSha256,
    source_sha: releaseSha,
    signing_fingerprint: marker.signing_fingerprint,
    offsite_committed: false,
    offsite_provider: 'owner-mac-pull-pending',
    files,
  };
  const body = contract.verifyAndBuildLogicalAcknowledgementBody({
    metadata,
    setDirectory: backupDir,
    verifiedAt,
    trust: { ownerUid: process.getuid(), ancestorOwnerUid: null },
    localVerifier: () => {},
  });
  const envelope = signBody(root, signer, body);
  const options = {
    backupDir,
    stateDir,
    allowedSignersPath: signer.allowedSigners,
    now: Date.parse('2026-08-20T21:10:30Z'),
    trust: {
      evidenceOwnerUid: process.getuid(),
      allowedSignersOwnerUid: process.getuid(),
      allowedSignersMode: 0o600,
      ancestorOwnerUid: null,
      allowedSignersAncestorOwnerUid: null,
    },
    verifyLogicalManifest: () => {},
  };
  return { root, stateDir, backupDir, setId, releaseSha, files, marker, signer, body, envelope, options };
}

test('canonical signed acknowledgement binds the exact logical recovery set and publishes durable markers', (t) => {
  const item = makeFixture(t);
  const first = contract.acknowledgeEnvelope(item.envelope, item.options);
  assert.equal(first.status, 'ACKNOWLEDGED');
  const marker = JSON.parse(fs.readFileSync(path.join(item.stateDir, 'last-backup.json')));
  assert.equal(marker.version, 2);
  assert.equal(marker.offsite_committed, true);
  assert.equal(marker.offsite_provider, 'owner-mac-encrypted-pull');
  assert.equal(marker.owner_mac_recovery_ack.body_sha256, sha256(contract.canonicalBytes(item.body)));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(item.stateDir, 'last-offsite-backup.json'))), marker);
  const result = path.join(item.stateDir, 'owner-mac-recovery-acks', `${item.setId}.json`);
  assert.equal(fs.statSync(result).mode & 0o777, 0o600);
  assert.equal(fs.statSync(result).nlink, 1);
  assert.deepEqual(fs.readFileSync(result), item.envelope);

  const repeated = contract.acknowledgeEnvelope(item.envelope, item.options);
  assert.equal(repeated.status, 'ALREADY_ACKNOWLEDGED');
  assert.deepEqual(fs.readFileSync(result), item.envelope);
});

test('a rollout-compatible unsigned v2 marker is upgraded only by the signed authority', (t) => {
  const item = makeFixture(t);
  const legacyCommitted = {
    ...item.marker,
    offsite_committed: true,
    offsite_provider: 'owner-mac-encrypted-pull',
    offsite_acknowledged_at: '2026-08-20T21:05:00Z',
    offsite_acknowledged_epoch: 1787259900,
  };
  fs.writeFileSync(
    path.join(item.stateDir, 'last-backup.json'),
    contract.canonicalBytes(legacyCommitted),
    { mode: 0o600 },
  );

  const result = contract.acknowledgeEnvelope(item.envelope, item.options);
  assert.equal(result.status, 'ACKNOWLEDGED');
  const upgraded = JSON.parse(fs.readFileSync(path.join(item.stateDir, 'last-backup.json')));
  assert.equal(upgraded.owner_mac_recovery_ack.identity, contract.IDENTITY);
  assert.equal(upgraded.owner_mac_recovery_ack.namespace, contract.NAMESPACE);
});

test('shared committed-evidence verifier rejects forged marker sidecar hashes', (t) => {
  const item = makeFixture(t);
  contract.acknowledgeEnvelope(item.envelope, item.options);
  const verificationOptions = {
    stateDir: item.stateDir,
    markerName: 'last-backup.json',
    allowedSignersPath: item.signer.allowedSigners,
    trust: item.options.trust,
  };
  assert.equal(contract.verifyCommittedEvidence(verificationOptions).setId, item.setId);

  const markerPath = path.join(item.stateDir, 'last-backup.json');
  const forged = JSON.parse(fs.readFileSync(markerPath));
  forged.owner_mac_recovery_ack.result_sha256 = 'f'.repeat(64);
  forged.owner_mac_recovery_ack.envelope_sha256 = 'f'.repeat(64);
  fs.writeFileSync(markerPath, contract.canonicalBytes(forged), { mode: 0o600 });
  assert.throws(
    () => contract.verifyCommittedEvidence(verificationOptions),
    /result SHA mismatch|envelope SHA mismatch/i,
  );
});

test('different second acknowledgement fails closed and preserves the immutable first result', (t) => {
  const item = makeFixture(t);
  contract.acknowledgeEnvelope(item.envelope, item.options);
  const result = path.join(item.stateDir, 'owner-mac-recovery-acks', `${item.setId}.json`);
  const original = fs.readFileSync(result);
  const changed = { ...item.body, verified_at: '2026-08-20T21:11:00Z' };
  const different = signBody(item.root, item.signer, changed);
  assert.throws(
    () => contract.acknowledgeEnvelope(different, { ...item.options, now: Date.parse(changed.verified_at) }),
    /differs|already exists/i,
  );
  assert.deepEqual(fs.readFileSync(result), original);
});

test('wrong key, principal, or namespace cannot acknowledge a pending recovery set', (t) => {
  const item = makeFixture(t);
  const wrongKey = makeSigner(item.root);
  const wrongKeyEnvelope = signBody(item.root, wrongKey, item.body);
  assert.throws(() => contract.acknowledgeEnvelope(wrongKeyEnvelope, item.options), /signature|trusted/i);

  const wrongPrincipal = makeSigner(item.root, 'caller-selected-principal');
  const principalEnvelope = signBody(item.root, wrongPrincipal, item.body);
  assert.throws(() => contract.acknowledgeEnvelope(principalEnvelope, {
    ...item.options, allowedSignersPath: wrongPrincipal.allowedSigners,
  }), /identity|allowed-signers|principal/i);

  const wrongNamespace = makeSigner(item.root, contract.IDENTITY, 'caller-selected-namespace');
  const namespaceEnvelope = signBody(item.root, wrongNamespace, item.body, 'caller-selected-namespace');
  assert.throws(() => contract.acknowledgeEnvelope(namespaceEnvelope, {
    ...item.options, allowedSignersPath: wrongNamespace.allowedSigners,
  }), /namespace|allowed-signers|signature/i);
});

test('malformed, oversized, non-canonical and caller-field envelopes fail before publication', (t) => {
  const item = makeFixture(t);
  const parsed = JSON.parse(item.envelope);
  const concatenatedSignature = Buffer.concat([
    Buffer.from(parsed.signature, 'base64'), Buffer.from(parsed.signature, 'base64'),
  ]).toString('base64');
  for (const envelope of [
    Buffer.from('{'),
    Buffer.alloc(contract.MAX_ENVELOPE_BYTES + 1, 0x61),
    Buffer.from(`${JSON.stringify(JSON.parse(item.envelope))}\n\n`),
    contract.canonicalBytes({ ...JSON.parse(item.envelope), provider: 'caller-selected' }),
    contract.canonicalBytes({ ...JSON.parse(item.envelope), signature: 'not-base64!' }),
    contract.canonicalBytes({ ...parsed, signature: concatenatedSignature }),
  ]) {
    assert.throws(() => contract.acknowledgeEnvelope(envelope, item.options));
  }
  assert.equal(fs.existsSync(path.join(item.stateDir, 'owner-mac-recovery-acks')), false);
});

test('no signed body can be produced when signature, decrypt, pg_restore, or tar validation fails', (t) => {
  const item = makeFixture(t);
  const metadata = {
    version: 2,
    set_id: item.setId,
    manifest_sha256: item.marker.manifest_sha256,
    source_sha: item.releaseSha,
    signing_fingerprint: item.marker.signing_fingerprint,
    offsite_committed: false,
    offsite_provider: 'owner-mac-pull-pending',
    files: item.files,
  };
  for (const failure of ['GPG signature', 'database decrypt', 'pg_restore list', 'uploads tar']) {
    assert.throws(() => contract.verifyAndBuildLogicalAcknowledgementBody({
      metadata,
      setDirectory: item.backupDir,
      verifiedAt: item.body.verified_at,
      trust: { ownerUid: process.getuid(), ancestorOwnerUid: null },
      localVerifier: () => { throw new Error(`${failure} failed`); },
    }), new RegExp(failure, 'i'));
  }
  const source = fs.readFileSync(contractPath, 'utf8');
  for (const required of [
    "'--status-fd', '1', '--verify'", "fs.constants.O_EXCL | fs.constants.O_NOFOLLOW", "'--decrypt', ciphertext",
    "['--list', databasePlain]", "['-tzf', uploadsPlain]", "['-tvzf', uploadsPlain]",
  ]) assert.ok(source.includes(required), required);
  assert.doesNotMatch(source, /command === 'build-logical-body'/);
});

test('real subprocess validation routes decrypt into bounded exclusive files and failure publishes nothing', (t) => {
  const item = makeFixture(t);
  const toolsRoot = path.join(item.root, 'trusted-tools');
  const keyring = path.join(item.root, 'recovery-gnupg');
  fs.mkdirSync(toolsRoot, { mode: 0o700 });
  fs.mkdirSync(keyring, { mode: 0o700 });
  const gpg = path.join(toolsRoot, 'gpg');
  const pgRestore = path.join(toolsRoot, 'pg_restore');
  const tar = path.join(toolsRoot, 'bsdtar');
  const writeTool = (file, source) => fs.writeFileSync(file, source, { mode: 0o700 });
  writeTool(gpg, `#!/bin/sh
case " $* " in
  *" --verify "*) printf '[GNUPG:] VALIDSIG ${item.marker.signing_fingerprint} 0 0 0 0 0 0 0 0\n' ;;
  *" --decrypt "*) for cipher do :; done; /bin/cat "$cipher" ;;
  *) exit 91 ;;
esac
`);
  writeTool(pgRestore, '#!/bin/sh\n[ "$1" = --list ] && [ -s "$2" ]\n');
  writeTool(tar, `#!/bin/sh
case "$1" in
  -tzf) printf 'app/uploads/\napp/uploads/fixture.txt\n' ;;
  -tvzf) printf 'drwx------ fixture\n-rw------- fixture\n' ;;
  *) exit 92 ;;
esac
`);
  const metadata = {
    version: 2, set_id: item.setId, manifest_sha256: item.marker.manifest_sha256,
    source_sha: item.releaseSha, signing_fingerprint: item.marker.signing_fingerprint,
    offsite_committed: false, offsite_provider: 'owner-mac-pull-pending', files: item.files,
  };
  const tools = { gpg, pgRestore, tar, gpgHome: keyring, maximumPlaintextBytes: 1024 };
  const validationWorkspace = path.join(item.backupDir, '.owner-mac-validation');
  const invoke = () => contract.verifyAndBuildLogicalAcknowledgementBody({
    metadata, setDirectory: item.backupDir, verifiedAt: item.body.verified_at,
    trust: { ownerUid: process.getuid(), ancestorOwnerUid: null },
    localVerifier: (parameters) => contract.verifyLogicalRecoverySetLocally({ ...parameters, tools }),
  });
  const body = invoke();
  assert.equal(body.validations.database_decrypt, 'passed');
  assert.deepEqual(fs.readdirSync(validationWorkspace), []);
  const crashResidue = path.join(validationWorkspace, `.database-validation.${crypto.randomUUID()}`);
  const emptyCrashResidue = path.join(validationWorkspace, `.uploads-validation.${crypto.randomUUID()}`);
  const sparseCrashResidue = path.join(validationWorkspace, `.database-validation.${crypto.randomUUID()}`);
  fs.writeFileSync(crashResidue, 'simulated crash plaintext\n', { mode: 0o600 });
  fs.closeSync(fs.openSync(emptyCrashResidue, fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600));
  const sparseDescriptor = fs.openSync(sparseCrashResidue,
    fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
  fs.ftruncateSync(sparseDescriptor, 4 * 1024 * 1024 * 1024);
  fs.closeSync(sparseDescriptor);
  assert.equal(invoke().validations.uploads_decrypt, 'passed');
  assert.equal(fs.existsSync(crashResidue), false, 'retry must safely remove exact stale plaintext residue');
  assert.equal(fs.existsSync(emptyCrashResidue), false, 'retry must remove a zero-byte O_EXCL residue');
  assert.equal(fs.existsSync(sparseCrashResidue), false, 'retry must remove a huge sparse residue without reading it');

  writeTool(gpg, `#!/bin/sh
case " $* " in
  *" --verify "*) printf '[GNUPG:] VALIDSIG ${item.marker.signing_fingerprint} 0 0 0 0 0 0 0 0\n' ;;
  *" --decrypt "*) exit 93 ;;
esac
  `);
  assert.throws(invoke, /decryption failed|inode-bound limit/i);
  assert.equal(fs.existsSync(path.join(item.stateDir, 'owner-mac-recovery-acks')), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(item.stateDir, 'last-backup.json'))).offsite_committed, false);
  assert.deepEqual(fs.readdirSync(validationWorkspace), []);

  writeTool(gpg, `#!/bin/sh
case " $* " in
  *" --verify "*) printf '[GNUPG:] VALIDSIG ${item.marker.signing_fingerprint} 0 0 0 0 0 0 0 0\n' ;;
  *" --decrypt "*) /usr/bin/yes X | /usr/bin/head -c 2048 ;;
esac
`);
  tools.maximumPlaintextBytes = 1024;
  assert.throws(invoke, /exceeded|limit|decryption failed/i);
  assert.deepEqual(fs.readdirSync(validationWorkspace), []);

  writeTool(gpg, `#!/bin/sh
case " $* " in
  *" --verify "*) printf '[GNUPG:] VALIDSIG ${item.marker.signing_fingerprint} 0 0 0 0 0 0 0 0\n' ;;
  *" --decrypt "*) /bin/sleep 1; for cipher do :; done; /bin/cat "$cipher" ;;
esac
`);
  const attacker = spawn('/bin/sh', ['-c', `
for attempt in $(jot 500 2>/dev/null || seq 1 500); do
  for candidate in "$1"/.database-validation.*; do
    if [ -f "$candidate" ] && [ ! -L "$candidate" ]; then
      /bin/rm -f -- "$candidate"
      /bin/ln -s "$2" "$candidate"
      exit 0
    fi
  done
  /bin/sleep 0.01
done
exit 3
`, 'attacker', validationWorkspace, path.join(item.root, 'swap-target')], {
    stdio: 'ignore', env: { PATH: '/usr/bin:/bin' },
  });
  assert.throws(invoke, /decryption failed|inode-bound limit/i);
  if (attacker.exitCode === null) attacker.kill('SIGKILL');
  assert.deepEqual(fs.readdirSync(validationWorkspace), []);
});

test('binary command runner preserves invalid UTF-8 and embedded NUL ciphertext bytes', () => {
  const bytes = [0xff, 0xfe, 0x80, 0x00, 0x41];
  const result = contract.runExactBinary(process.execPath, [
    '-e', `process.stdout.write(Buffer.from([${bytes.join(',')}]))`,
  ], {}, 'binary fixture');
  assert.deepEqual([...result.stdout], bytes);
});

test('production local recovery refuses Homebrew symlinks without the root tool authority', () => {
  const source = fs.readFileSync(contractPath, 'utf8');
  assert.match(source, /\/opt\/neryth\/owner-mac-recovery\/toolchains\/v1/);
  assert.match(source, /recovery-tools\.json/);
  assert.doesNotMatch(source, /selectFixedExecutable|\/opt\/homebrew\/bin\/gpg|postgresql@17/);
  if (!fs.existsSync('/opt/neryth/owner-mac-recovery/toolchains/v1/recovery-tools.json')) {
    assert.throws(() => contract.verifyTrustedRecoveryTool('gpg'), /missing|unavailable/i);
  }
});

test('manifest artifact drift and multiple VALIDSIG records are rejected exactly', (t) => {
  const item = makeFixture(t);
  const manifestPath = path.join(item.backupDir, item.files.manifest);
  const manifest = JSON.parse(fs.readFileSync(manifestPath));
  manifest.artifacts.database.bytes += 1;
  fs.writeFileSync(manifestPath, contract.canonicalBytes(manifest), { mode: 0o600 });
  const metadata = {
    version: 2,
    set_id: item.setId,
    manifest_sha256: sha256(fs.readFileSync(manifestPath)),
    source_sha: item.releaseSha,
    signing_fingerprint: item.marker.signing_fingerprint,
    offsite_committed: false,
    offsite_provider: 'owner-mac-pull-pending',
    files: item.files,
  };
  assert.throws(() => contract.verifyAndBuildLogicalAcknowledgementBody({
    metadata, setDirectory: item.backupDir, verifiedAt: item.body.verified_at,
    trust: { ownerUid: process.getuid(), ancestorOwnerUid: null }, localVerifier: () => {},
  }), /artifact binding mismatch/i);

  const valid = `[GNUPG:] VALIDSIG ${item.marker.signing_fingerprint} 2026-08-20 0 0 0 0 0 0 0\n`;
  assert.doesNotThrow(() => contract.requireSingleValidSignature(valid, item.marker.signing_fingerprint));
  assert.throws(
    () => contract.requireSingleValidSignature(`${valid}${valid}`, item.marker.signing_fingerprint),
    /exactly one VALIDSIG/i,
  );
  assert.throws(
    () => contract.requireSingleValidSignature(
      `[GNUPG:] VALIDSIG ${'B'.repeat(40)} 2026-08-20 0 0 0 0 0 0 0\n`,
      item.marker.signing_fingerprint,
    ),
    /pinned fingerprint/i,
  );
});

test('logical manifest v2 rejects PostgreSQL identity fields until the WAL contract is atomic', (t) => {
  const item = makeFixture(t);
  const manifestPath = path.join(item.backupDir, item.files.manifest);
  const manifest = JSON.parse(fs.readFileSync(manifestPath));
  manifest.postgres = { system_identifier: '7526335115710521899', timeline: 1 };
  fs.writeFileSync(manifestPath, contract.canonicalBytes(manifest), { mode: 0o600 });
  const metadata = {
    version: 2, set_id: item.setId, manifest_sha256: sha256(fs.readFileSync(manifestPath)),
    source_sha: item.releaseSha, signing_fingerprint: item.marker.signing_fingerprint,
    offsite_committed: false, offsite_provider: 'owner-mac-pull-pending', files: item.files,
  };
  assert.throws(() => contract.verifyAndBuildLogicalAcknowledgementBody({
    metadata, setDirectory: item.backupDir, verifiedAt: item.body.verified_at,
    trust: { ownerUid: process.getuid(), ancestorOwnerUid: null }, localVerifier: () => {},
  }), /manifest v2 fields are invalid/i);
});

test('SHA, set, release, artifact and validation substitutions fail closed', (t) => {
  const item = makeFixture(t);
  const mutations = [
    { ...item.body, release_sha: 'b'.repeat(40) },
    { ...item.body, recovery_set_id: 'predeploy_20260820_210001' },
    { ...item.body, aggregate_manifest_sha256: 'c'.repeat(64) },
    { ...item.body, system_identifier: '7526335115710521899' },
    { ...item.body, validations: { ...item.body.validations, database_list: 'failed' } },
    {
      ...item.body,
      artifacts: {
        ...item.body.artifacts,
        database_ciphertext: { ...item.body.artifacts.database_ciphertext, bytes: 1 },
      },
    },
  ];
  for (const body of mutations) {
    const envelope = signBody(item.root, item.signer, body);
    assert.throws(
      () => contract.acknowledgeEnvelope(envelope, item.options),
      /mismatch|invalid|exact|validation|present together/i,
    );
  }
});

test('bounded safe reader rejects symlink, hardlink, unsafe mode, wrong owner policy and writable ancestors', (t) => {
  const root = fs.mkdtempSync(path.join(safeTemporaryRoot, 'neryth-owner-safe-read-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.chmodSync(root, 0o700);
  const file = writePrivate(path.join(root, 'evidence'), Buffer.from('evidence\n'));
  const options = { label: 'fixture', maxBytes: 64, mode: 0o600, ownerUid: process.getuid(), ancestorOwnerUid: null };
  assert.deepEqual(contract.readBoundFile(file, options).bytes, Buffer.from('evidence\n'));

  const link = path.join(root, 'link');
  fs.symlinkSync(file, link);
  assert.throws(() => contract.readBoundFile(link, options), /symlink|regular|unsafe/i);
  const hard = path.join(root, 'hard');
  fs.linkSync(file, hard);
  assert.throws(() => contract.readBoundFile(file, options), /link/i);
  fs.unlinkSync(hard);
  fs.chmodSync(file, 0o640);
  assert.throws(() => contract.readBoundFile(file, options), /mode/i);
  fs.chmodSync(file, 0o600);
  assert.throws(
    () => contract.readBoundFile(file, { ...options, ownerUid: process.getuid() + 1 }),
    /owner/i,
  );
  fs.chmodSync(root, 0o777);
  assert.throws(
    () => contract.readBoundFile(file, { ...options, ancestorOwnerUid: process.getuid() }),
    /ancestor.*replacement|writable/i,
  );
});

test('destination races and partial exclusive writes never replace an existing acknowledgement', (t) => {
  const item = makeFixture(t);
  const resultDirectory = path.join(item.stateDir, 'owner-mac-recovery-acks');
  fs.mkdirSync(resultDirectory, { mode: 0o700 });
  const result = path.join(resultDirectory, `${item.setId}.json`);
  writePrivate(result, Buffer.from('race winner\n'));
  assert.throws(() => contract.acknowledgeEnvelope(item.envelope, item.options), /differing|differs|existing|canonical/i);
  assert.deepEqual(fs.readFileSync(result), Buffer.from('race winner\n'));
});

test('exclusive publication recovers after crashes before and after the no-replace link', (t) => {
  const root = fs.mkdtempSync(path.join(safeTemporaryRoot, 'neryth-owner-publish-crash-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.chmodSync(root, 0o700);
  const bytes = contract.canonicalBytes({ durable: true });
  const options = { ownerUid: process.getuid(), ancestorOwnerUid: null };

  const beforeLink = path.join(root, 'before-link.json');
  assert.throws(() => contract.publishExclusivePrivate(beforeLink, bytes, 'before-link fixture', {
    ...options, fault: 'after-staging-fsync',
  }), /injected/i);
  assert.equal(fs.existsSync(beforeLink), false);
  contract.publishExclusivePrivate(beforeLink, bytes, 'before-link fixture', options);
  assert.deepEqual(fs.readFileSync(beforeLink), bytes);
  assert.equal(fs.statSync(beforeLink).nlink, 1);

  const afterLink = path.join(root, 'after-link.json');
  assert.throws(() => contract.publishExclusivePrivate(afterLink, bytes, 'after-link fixture', {
    ...options, fault: 'after-link',
  }), /injected/i);
  assert.equal(fs.statSync(afterLink).nlink, 2);
  contract.publishExclusivePrivate(afterLink, bytes, 'after-link fixture', options);
  assert.deepEqual(fs.readFileSync(afterLink), bytes);
  assert.equal(fs.statSync(afterLink).nlink, 1);
});

test('same-inode tricks and a marker path swap during signature verification fail closed', (t) => {
  const item = makeFixture(t);
  const markerPath = path.join(item.stateDir, 'last-backup.json');
  const secondLink = path.join(item.stateDir, 'marker-alias');
  fs.linkSync(markerPath, secondLink);
  assert.throws(() => contract.acknowledgeEnvelope(item.envelope, item.options), /link/i);
  fs.unlinkSync(secondLink);

  const original = fs.readFileSync(markerPath);
  assert.throws(() => contract.acknowledgeEnvelope(item.envelope, {
    ...item.options,
    verifySignature: (bodyBytes, signatureBytes, allowedSignersPath, stateDir, trust) => {
      contract.verifyDetachedSignature(bodyBytes, signatureBytes, allowedSignersPath, stateDir, trust);
      fs.renameSync(markerPath, `${markerPath}.old`);
      writePrivate(markerPath, original);
    },
  }), /changed|replaced|race|binding/i);
  assert.equal(fs.existsSync(path.join(item.stateDir, 'owner-mac-recovery-acks', `${item.setId}.json`)), false);
});

test('signature verification ignores hostile PATH and uses the absolute trusted ssh-keygen', (t) => {
  const item = makeFixture(t);
  const fakeBin = path.join(item.root, 'fake-bin');
  fs.mkdirSync(fakeBin, { mode: 0o700 });
  writePrivate(path.join(fakeBin, 'ssh-keygen'), Buffer.from('#!/bin/sh\nexit 0\n'));
  fs.chmodSync(path.join(fakeBin, 'ssh-keygen'), 0o700);
  const priorPath = process.env.PATH;
  process.env.PATH = fakeBin;
  try {
    const result = contract.acknowledgeEnvelope(item.envelope, item.options);
    assert.equal(result.status, 'ACKNOWLEDGED');
  } finally {
    process.env.PATH = priorPath;
  }
});

test('acknowledgement shell accepts only one bounded stdin envelope and exposes no field overrides', () => {
  const source = fs.readFileSync(path.join(__dirname, 'acknowledge-owner-mac-recovery.sh'), 'utf8');
  assert.match(source, /\[ "\$#" -eq 0 \]/);
  assert.match(source, /owner-mac-recovery-contract\.cjs/);
  assert.match(source, /\/usr\/bin\/flock/);
  assert.match(source, /env -i/);
  assert.match(source, /unset .*BASH_ENV.*NODE_OPTIONS.*LD_PRELOAD/);
  for (const forbidden of [
    '--set-id', '--manifest-sha256', '--source-sha', '--identity', '--namespace',
    '--provider', 'ALLOWED_SIGNERS', 'ACK_IDENTITY', 'ACK_NAMESPACE',
  ]) assert.doesNotMatch(source, new RegExp(forbidden));
});

test('authority renderer and installer pin one root-readable Ed25519 trust root without rotation overrides', (t) => {
  const root = fs.mkdtempSync(path.join(safeTemporaryRoot, 'neryth-owner-authority-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const signer = makeSigner(root);
  const publicKey = fs.readFileSync(`${signer.key}.pub`);
  assert.match(
    contract.renderAllowedSigner(publicKey).toString('utf8'),
    /^neryth-owner-mac-backup namespaces="neryth-owner-mac-recovery-ack-v1" ssh-ed25519 /,
  );
  assert.throws(() => contract.renderAllowedSigner(Buffer.from('ssh-rsa AAAAB3Nza\n')), /Ed25519/i);
  assert.throws(() => contract.renderAllowedSigner(Buffer.from(
    `ssh-ed25519 ${Buffer.alloc(32, 0x41).toString('base64')}\n`,
  )), /encoding|Ed25519/i);
  assert.throws(() => contract.renderAllowedSigner(Buffer.concat([publicKey, publicKey])), /one Ed25519/i);
  const renderedByCli = spawnSync(process.execPath, [contractPath, 'render-allowed-signer'], {
    input: publicKey, encoding: 'utf8', env: { HOME: os.homedir(), PATH: '/usr/bin:/bin' },
  });
  assert.equal(renderedByCli.status, 0, renderedByCli.stderr);
  const rejectedByCli = spawnSync(process.execPath, [contractPath, 'render-allowed-signer'], {
    input: Buffer.from(`ssh-ed25519 ${Buffer.alloc(32, 0x41).toString('base64')}\n`),
    encoding: 'utf8', env: { HOME: os.homedir(), PATH: '/usr/bin:/bin' },
  });
  assert.notEqual(rejectedByCli.status, 0);

  const installer = fs.readFileSync(path.join(__dirname, 'install-owner-mac-recovery-authority.sh'), 'utf8');
  assert.match(installer, /AUTHORITY_PATH=\/etc\/neryth\/owner-mac-recovery-allowed-signers/);
  assert.match(installer, /\/bin\/chmod 644 "\$TEMP_PATH"/);
  assert.match(installer, /\/usr\/bin\/chown root:root/);
  assert.match(installer, /\/usr\/bin\/ln "\$TEMP_PATH" "\$AUTHORITY_PATH"/);
  assert.doesNotMatch(installer, /--identity|--namespace|--allowed-signers|mv -f|ln -f/);
});

test('the production backup writer emits a release-bound logical manifest v2 while legacy v1 stays readable', (t) => {
  const root = fs.mkdtempSync(path.join(safeTemporaryRoot, 'neryth-logical-v2-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const setId = 'scheduled_20260820_220000';
  const database = writePrivate(path.join(root, `db_${setId}.dump.gpg`), Buffer.from('database\n'));
  const uploads = writePrivate(path.join(root, `uploads_${setId}.tar.gz.gpg`), Buffer.from('uploads\n'));
  const manifest = path.join(root, `backup_${setId}.manifest.json`);
  const releaseSha = 'f'.repeat(40);
  const result = spawnSync('bash', ['-c', [
    'source "$LIBRARY"',
    'create_backup_manifest "$SET_ID" "$DATABASE" "$UPLOADS" "$MANIFEST" "$RELEASE_SHA"',
  ].join('; ')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE: database,
      LIBRARY: path.join(__dirname, 'lib', 'backup-manifest.sh'),
      MANIFEST: manifest,
      RELEASE_SHA: releaseSha,
      SET_ID: setId,
      UPLOADS: uploads,
    },
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const value = JSON.parse(fs.readFileSync(manifest));
  assert.equal(value.version, 2);
  assert.equal(value.release_sha, releaseSha);
  assert.doesNotThrow(() => contract.parseCanonicalJson(
    fs.readFileSync(manifest), 'production logical manifest v2',
  ));
  const backupSource = fs.readFileSync(path.join(__dirname, 'backup.sh'), 'utf8');
  const manifestBranch = backupSource.match(
    /if \[ "\$RESOLVED_BACKUP_OFFSITE_MODE" = owner-mac-pull \]; then[\s\S]*?^fi$/m,
  )?.[0] ?? '';
  assert.match(manifestBranch, /create_backup_manifest[\s\\]+.*"\$BACKUP_SOURCE_SHA"/s);
  assert.match(manifestBranch, /else[\s\S]*"\$MANIFEST_TEMP"\s*fi/);
});
