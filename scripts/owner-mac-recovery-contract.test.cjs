#!/usr/bin/env node

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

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

test('tool authority pins PostgreSQL 16.15 and the complete isolated GPG agent runtime', () => {
  const toolchainRoot = '/opt/neryth/owner-mac-recovery/toolchains/v1';
  const toolNames = [
    'gpg', 'gpg_agent', 'gpg_connect_agent', 'gpgconf', 'node', 'pg_restore', 'pinentry',
  ];
  const basenames = {
    gpg: 'gpg', gpg_agent: 'gpg-agent', gpg_connect_agent: 'gpg-connect-agent',
    gpgconf: 'gpgconf', node: 'node', pg_restore: 'pg_restore', pinentry: 'pinentry-tty',
  };
  const paths = Object.fromEntries(toolNames.map((name) => [
    name,
    `${toolchainRoot}/bin/${basenames[name]}`,
  ]));
  const versions = {
    gpg: 'gpg (GnuPG) 2.5.21',
    gpg_agent: 'gpg-agent (GnuPG) 2.5.21',
    gpg_connect_agent: 'gpg-connect-agent (GnuPG) 2.5.21',
    gpgconf: 'gpgconf (GnuPG) 2.5.21',
    node: 'v22.13.1',
    pg_restore: 'pg_restore (PostgreSQL) 16.15',
    pinentry: 'pinentry-mac (pinentry) 1.3.1',
  };
  const authority = {
    version: 1,
    platform: 'darwin-arm64',
    toolchain: 'neryth-owner-mac-recovery-v1',
    dependency_policy: 'bundle-only-no-relative-loads-v1',
    gpg_agent_policy: {
      version: 1,
      socket_name: 'S.gpg-agent',
      process_attestation: 'gpg-connect-agent-getinfo-pid-plus-ps-comm-v1',
    },
    postgres_policy: {
      version: '16.15',
      pg_restore_version: versions.pg_restore,
      source_tar_sha256: 'c1575341fa7bd40f5274ea465b34390f4dc64cdd0770af327005caaeb9f6b7ed',
    },
    tools: Object.fromEntries(toolNames.map((name) => [name, {
      path: paths[name], sha256: 'a'.repeat(64), version: versions[name],
    }])),
    runtime: toolNames.map((name) => ({
      path: paths[name], sha256: 'a'.repeat(64), bytes: 1, mode: 0o555,
    })),
  };

  assert.equal(typeof contract.validateRecoveryToolAuthority, 'function');
  assert.doesNotThrow(() => contract.validateRecoveryToolAuthority(authority));
  assert.throws(() => contract.validateRecoveryToolAuthority({
    ...authority,
    tools: Object.fromEntries(Object.entries(authority.tools)
      .filter(([name]) => name !== 'gpg_agent')),
  }), /authority fields|GPG agent/i);
  assert.throws(() => contract.validateRecoveryToolAuthority({
    ...authority,
    postgres_policy: {
      ...authority.postgres_policy,
      version: '16.12',
      pg_restore_version: 'pg_restore (PostgreSQL) 16.12',
    },
    tools: {
      ...authority.tools,
      pg_restore: {
        ...authority.tools.pg_restore,
        version: 'pg_restore (PostgreSQL) 16.12',
      },
    },
  }), /16\.15|PostgreSQL/i);
  const source = fs.readFileSync(contractPath, 'utf8');
  assert.match(source, /GETINFO pid/);
  assert.match(source, /--no-autostart/);
  assert.match(source, /\/bin\/ps/);
});

// Load the unchanged contract in an isolated runtime. Every filesystem/process
// probe below is synthetic; these tests cannot start the owner's real GPG agent.
function makeGpgAgentLifecycleFixture() {
  const home = '/Users/neryth-lifecycle-fixture';
  const keyring = `${home}/Library/Application Support/NerythBackupRecovery/gnupg`;
  const root = '/opt/neryth/owner-mac-recovery/toolchains/v1';
  const socket = `${keyring}/S.gpg-agent`;
  const lock = `${keyring}/.owner-mac-agent-start.lock`;
  const state = {
    clock: 0, nodes: new Map(), descriptors: new Map(), calls: [], removals: [],
    nextInode: 1n, nextDescriptor: 10, processes: [], stdout: '',
    agentPid: 200, agentUid: 501, agentExecutable: `${root}/bin/gpg-agent`,
  };
  const entry = (file, kind, mode, uid, bytes = Buffer.alloc(0)) => {
    const node = {
      kind, mode: BigInt(mode), uid: BigInt(uid), dev: 1n, ino: state.nextInode++,
      nlink: 1n, size: BigInt(bytes.length), mtimeNs: 1n, ctimeNs: 1n, bytes,
      isFile() { return this.kind === 'file'; },
      isDirectory() { return this.kind === 'directory'; },
      isSocket() { return this.kind === 'socket'; },
      isSymbolicLink() { return this.kind === 'symlink'; },
    };
    state.nodes.set(file, node);
    return node;
  };
  const ancestors = (file, uid = 0) => {
    let current = path.dirname(file);
    for (;;) {
      if (!state.nodes.has(current)) entry(current, 'directory', 0o755, uid);
      if (current === '/') break;
      current = path.dirname(current);
    }
  };
  ancestors(`${keyring}/.probe`);
  for (const [file, node] of state.nodes) {
    if (file === home || file.startsWith(`${home}/`)) node.uid = 501n;
  }
  state.nodes.get(keyring).mode = 0o700n;
  const toolBasenames = {
    gpg: 'gpg', gpg_agent: 'gpg-agent', gpg_connect_agent: 'gpg-connect-agent',
    gpgconf: 'gpgconf', node: 'node', pg_restore: 'pg_restore', pinentry: 'pinentry-tty',
  };
  const versions = {
    gpg: 'gpg (GnuPG) 2.5.21', gpg_agent: 'gpg-agent (GnuPG) 2.5.21',
    gpg_connect_agent: 'gpg-connect-agent (GnuPG) 2.5.21', gpgconf: 'gpgconf (GnuPG) 2.5.21',
    node: 'v22.13.1', pg_restore: 'pg_restore (PostgreSQL) 16.15',
    pinentry: 'pinentry-tty (pinentry) 1.3.1',
  };
  const tools = Object.fromEntries(Object.entries(toolBasenames).map(([name, basename]) => {
    const file = `${root}/bin/${basename}`;
    ancestors(file);
    const bytes = Buffer.from(`fixture executable ${name}`);
    entry(file, 'file', 0o555, 0, bytes);
    return [name, { path: file, sha256: sha256(bytes), version: versions[name] }];
  }));
  const runtimeLibrary = `${root}/lib/libfixture.dylib`;
  ancestors(runtimeLibrary);
  entry(runtimeLibrary, 'file', 0o444, 0, Buffer.from('fixture library'));
  const authority = {
    version: 1, platform: 'darwin-arm64', toolchain: 'neryth-owner-mac-recovery-v1',
    dependency_policy: 'bundle-only-no-relative-loads-v1',
    gpg_agent_policy: {
      version: 1, socket_name: 'S.gpg-agent',
      process_attestation: 'gpg-connect-agent-getinfo-pid-plus-ps-comm-v1',
    },
    postgres_policy: {
      version: '16.15', pg_restore_version: versions.pg_restore,
      source_tar_sha256: 'c1575341fa7bd40f5274ea465b34390f4dc64cdd0770af327005caaeb9f6b7ed',
    },
    tools,
    runtime: [...Object.values(tools).map((tool) => ({
      path: tool.path, sha256: tool.sha256,
      bytes: state.nodes.get(tool.path).bytes.length, mode: 0o555,
    })), {
      path: runtimeLibrary, sha256: sha256(state.nodes.get(runtimeLibrary).bytes),
      bytes: state.nodes.get(runtimeLibrary).bytes.length, mode: 0o444,
    }],
  };
  entry(`${root}/recovery-tools.json`, 'file', 0o444, 0, contract.canonicalBytes(authority));
  ancestors('/usr/bin/otool');
  entry('/usr/bin/otool', 'file', 0o755, 0, Buffer.from('OS verifier'));
  const error = (code) => Object.assign(new Error(code), { code });
  const stat = (file) => {
    state.onStat?.(file);
    const node = state.nodes.get(file);
    if (!node) throw error('ENOENT');
    return { ...node };
  };
  const children = (file) => [...state.nodes.keys()]
    .filter((candidate) => candidate !== file && path.dirname(candidate) === file)
    .map((candidate) => path.basename(candidate));
  const fakeFs = {
    constants: fs.constants, lstatSync: stat,
    realpathSync: { native: (file) => file },
    openSync(file) {
      const descriptor = state.nextDescriptor++;
      state.descriptors.set(descriptor, { file, offset: 0 });
      return descriptor;
    },
    fstatSync: (descriptor) => stat(state.descriptors.get(descriptor).file),
    readFileSync: (descriptor) => state.nodes.get(state.descriptors.get(descriptor).file).bytes,
    readSync(descriptor, buffer, offset, length) {
      const handle = state.descriptors.get(descriptor);
      const count = state.nodes.get(handle.file).bytes.copy(buffer, offset,
        handle.offset, handle.offset + length);
      handle.offset += count;
      return count;
    },
    closeSync: (descriptor) => state.descriptors.delete(descriptor),
    readdirSync: children,
    mkdirSync(file, options) {
      state.onMkdir?.(file);
      if (state.nodes.has(file)) throw error('EEXIST');
      entry(file, 'directory', options.mode, 501);
    },
    rmdirSync(file) {
      assert.equal(children(file).length, 0);
      state.removals.push(file);
      state.nodes.delete(file);
    },
  };
  const success = (stdout = '') => ({ status: 0, stdout, stderr: '', signal: null });
  const runner = (command, args, options) => {
    state.calls.push({ command, args, options });
    state.onRun?.(command, args, options);
    if (command === '/usr/bin/otool') {
      return success(`${args[1]}:\n\t/usr/lib/libSystem.B.dylib (compatibility version 1.0.0)\n`);
    }
    const tool = Object.values(tools).find((candidate) => candidate.path === command);
    if (args[0] === '--version' && tool) return success(`${tool.version}\n`);
    if (command === tools.gpgconf.path) return success(`${state.socketDiscovery || socket}\n`);
    if (command === '/bin/ps' && args[0] === '-axo') {
      return success(state.processes.map((item) => `${item.uid} ${item.pid} ${item.executable}\n`).join(''));
    }
    if (command === '/bin/ps' && args.at(-1) === 'args=') {
      return success(state.processes.find((item) => String(item.pid) === args[1])?.args || '');
    }
    if (command === '/bin/ps') return success(`${state.agentUid} ${state.agentExecutable}\n`);
    if (command === tools.gpg_connect_agent.path) {
      return state.agentStatus || success(`D ${state.agentPid}\nOK\n`);
    }
    if (command === tools.gpg_agent.path) {
      if (state.onStart) return state.onStart();
      entry(socket, 'socket', 0o700, 501);
      return success();
    }
    throw new Error(`unexpected fixture command ${command}`);
  };
  const fixtureModule = { exports: {} };
  const fixtureProcess = {
    getuid: () => 501, platform: 'darwin', arch: 'arm64',
    stdout: { write: (text) => { state.stdout += text; } },
    stderr: { write() {} }, env: { GNUPGHOME: '/hostile', DYLD_LIBRARY_PATH: '/hostile' },
  };
  const requireFixture = (name) => {
    if (name === 'node:fs') return fakeFs;
    if (name === 'node:os') return { homedir: () => home };
    if (name === 'node:child_process') return { spawnSync: runner };
    return require(name);
  };
  vm.runInNewContext(fs.readFileSync(contractPath, 'utf8'), {
    require: requireFixture, module: fixtureModule, process: fixtureProcess,
    Buffer, __dirname: path.dirname(contractPath), Int32Array,
    SharedArrayBuffer: globalThis.SharedArrayBuffer,
    Date: class FixtureDate extends Date { static now() { return state.clock; } },
    Atomics: { wait() { state.clock += 100; state.onWait?.(); } },
  }, { filename: contractPath });
  return {
    state, contract: fixtureModule.exports, home, keyring, socket, lock, tools,
    entry, success, runtimeLibrary,
    starts: () => state.calls.filter((call) => call.command === tools.gpg_agent.path
      && call.args.includes('--daemon')),
  };
}

test('agent lifecycle attests a healthy existing runtime without starting or removing anything', () => {
  const item = makeGpgAgentLifecycleFixture();
  item.entry(item.socket, 'socket', 0o700, 501);
  const result = item.contract.ensureTrustedGpgAgentRuntime();
  assert.equal(result.pid, 200);
  assert.equal(result.socket, item.socket);
  assert.equal(item.starts().length, 0);
  assert.deepEqual(item.state.removals, []);
  const pidProbe = item.state.calls.find((call) => call.command === item.tools.gpg_connect_agent.path
    && call.args.includes('GETINFO pid'));
  assert.ok(pidProbe.args.includes('--no-autostart'));
});

test('agent cold-start verifies the complete closure and uses one exact pinned process with a minimal environment', () => {
  const item = makeGpgAgentLifecycleFixture();
  const result = item.contract.ensureTrustedGpgAgentRuntime();
  assert.equal(result.pid, 200);
  assert.equal(item.starts().length, 1);
  const started = item.starts()[0];
  assert.deepEqual(Array.from(started.args), [
    '--options', '/dev/null', '--homedir', item.keyring,
    '--pinentry-program', item.tools.pinentry.path, '--daemon',
  ]);
  assert.deepEqual({ ...started.options.env }, {
    HOME: item.home, LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin',
  });
  assert.ok(started.options.timeout > 0 && started.options.timeout <= 5000);
  assert.ok(item.state.calls.findIndex((call) => call.command === '/usr/bin/otool'
    && call.args[1] === item.runtimeLibrary) < item.state.calls.indexOf(started));
  assert.deepEqual(item.state.removals, [item.lock]);
  assert.equal(item.state.nodes.has(item.lock), false);
  assert.equal(item.state.nodes.has(item.socket), true);
});

test('lifecycle refuses unsafe or stale existing sockets and untrusted PID identities without starting', () => {
  const cases = [
    (item) => item.entry(item.socket, 'symlink', 0o700, 501),
    (item) => item.entry(item.socket, 'file', 0o600, 501),
    (item) => item.entry(item.socket, 'socket', 0o777, 501),
    (item) => item.entry(item.socket, 'socket', 0o700, 502),
    (item) => { item.entry(item.socket, 'socket', 0o700, 501); item.state.agentUid = 502; },
    (item) => { item.entry(item.socket, 'socket', 0o700, 501); item.state.agentExecutable = '/hostile/gpg-agent'; },
    (item) => { item.entry(item.socket, 'socket', 0o700, 501); item.state.agentStatus = item.success('D 200\nD 201\nOK\n'); },
    (item) => { item.entry(item.socket, 'socket', 0o700, 501); item.state.agentStatus = { status: 1 }; },
    (item) => {
      item.entry(item.socket, 'socket', 0o700, 501);
      item.state.onRun = (command, args) => {
        if (command === '/bin/ps' && args[0] === '-p') item.entry(item.socket, 'socket', 0o700, 501);
      };
    },
    (item) => {
      item.entry(item.socket, 'socket', 0o700, 501);
      item.state.onRun = (command, args) => {
        if (command === '/bin/ps' && args[0] === '-p') {
          item.state.nodes.get(item.tools.gpg_agent.path).bytes = Buffer.from('tampered running executable');
        }
      };
    },
  ];
  for (const setup of cases) {
    const item = makeGpgAgentLifecycleFixture();
    setup(item);
    const before = item.state.nodes.get(item.socket);
    assert.throws(() => item.contract.ensureTrustedGpgAgentRuntime());
    assert.equal(item.starts().length, 0);
    if (!item.state.onRun) assert.equal(item.state.nodes.get(item.socket), before);
    assert.deepEqual(item.state.removals, []);
  }
});

test('cold-start refuses auxiliary socket residue, pinned processes, and another agent using the keyring', () => {
  for (const name of ['S.gpg-agent.extra', 'S.gpg-agent.browser', 'S.gpg-agent.ssh', 'S.gpg-agent.unknown']) {
    const item = makeGpgAgentLifecycleFixture();
    item.entry(`${item.keyring}/${name}`, 'socket', 0o700, 501);
    assert.throws(() => item.contract.ensureTrustedGpgAgentRuntime(), /auxiliary socket/);
    assert.equal(item.starts().length, 0);
    assert.equal(item.state.nodes.has(`${item.keyring}/${name}`), true);
  }
  for (const process of [
    { uid: 501, pid: 300, executable: '/opt/neryth/owner-mac-recovery/toolchains/v1/bin/gpg-agent' },
    { uid: 502, pid: 300, executable: '/opt/neryth/owner-mac-recovery/toolchains/v1/bin/gpg-agent' },
    { uid: 501, pid: 300, executable: '/untrusted/gpg-agent', args: '--homedir /Users/neryth-lifecycle-fixture/Library/Application Support/NerythBackupRecovery/gnupg' },
  ]) {
    const item = makeGpgAgentLifecycleFixture();
    item.state.processes.push(process);
    assert.throws(() => item.contract.ensureTrustedGpgAgentRuntime(), /already running|already references/);
    assert.equal(item.starts().length, 0);
  }
  const unrelated = makeGpgAgentLifecycleFixture();
  unrelated.state.processes.push({ uid: 501, pid: 300, executable: '/other/gpg-agent', args: '--homedir /other/keyring' });
  assert.equal(unrelated.contract.ensureTrustedGpgAgentRuntime().pid, 200);
});

test('lifecycle serializes concurrent starts and attests the other helper without removing its lock', () => {
  const item = makeGpgAgentLifecycleFixture();
  item.entry(item.lock, 'directory', 0o700, 501);
  item.state.onWait = () => { item.entry(item.socket, 'socket', 0o700, 501); };
  assert.equal(item.contract.ensureTrustedGpgAgentRuntime().pid, 200);
  assert.equal(item.starts().length, 0);
  assert.equal(item.state.nodes.has(item.lock), true);
  assert.deepEqual(item.state.removals, []);
});

test('released concurrent startup lock permits exactly one subsequent safe startup', () => {
  const item = makeGpgAgentLifecycleFixture();
  item.entry(item.lock, 'directory', 0o700, 501);
  item.state.onWait = () => { item.state.nodes.delete(item.lock); };
  assert.equal(item.contract.ensureTrustedGpgAgentRuntime().pid, 200);
  assert.equal(item.starts().length, 1);
  assert.deepEqual(item.state.removals, [item.lock]);
});

test('lock release between EEXIST and inspection retries safely without adopting a foreign lock', () => {
  const item = makeGpgAgentLifecycleFixture();
  item.entry(item.lock, 'directory', 0o700, 501);
  let swapped = false;
  item.state.onStat = (file) => {
    if (file === item.lock && !swapped) {
      swapped = true;
      item.state.nodes.delete(item.lock);
    }
  };
  assert.equal(item.contract.ensureTrustedGpgAgentRuntime().pid, 200);
  assert.equal(item.starts().length, 1);
  assert.deepEqual(item.state.removals, [item.lock]);
});

test('a replaced startup lock inode is refused and the foreign lock is preserved', () => {
  const item = makeGpgAgentLifecycleFixture();
  let foreignLock;
  item.state.onRun = (command, args) => {
    if (command === '/bin/ps' && args[0] === '-axo') {
      foreignLock = item.entry(item.lock, 'directory', 0o700, 501);
    }
  };
  assert.throws(() => item.contract.ensureTrustedGpgAgentRuntime(), /lock is unsafe or changed/);
  assert.equal(item.starts().length, 0);
  assert.equal(item.state.nodes.get(item.lock), foreignLock);
  assert.deepEqual(item.state.removals, []);
});

test('the startup argument vector and environment survive a real isolated child process', () => {
  const item = makeGpgAgentLifecycleFixture();
  let recorded;
  item.state.onStart = () => {
    const call = item.starts()[0];
    const child = spawnSync(process.execPath, [
      '-e', 'process.stdout.write(JSON.stringify({args:process.argv.slice(1),env:process.env}))',
      '--', ...call.args,
    ], { ...call.options });
    assert.equal(child.status, 0, child.stderr);
    recorded = JSON.parse(child.stdout);
    item.entry(item.socket, 'socket', 0o700, 501);
    return item.success();
  };
  assert.equal(item.contract.ensureTrustedGpgAgentRuntime().pid, 200);
  // Node's Darwin startup may add this CoreFoundation encoding value in
  // the child itself; the supplied environment remains exactly asserted above.
  if (Object.hasOwn(recorded.env, '__CF_USER_TEXT_ENCODING')) {
    assert.equal(process.platform, 'darwin');
    assert.match(recorded.env.__CF_USER_TEXT_ENCODING, /^0x[0-9A-Fa-f]+:0x[0-9A-Fa-f]+:0x[0-9A-Fa-f]+$/);
    delete recorded.env.__CF_USER_TEXT_ENCODING;
  }
  assert.deepEqual(recorded, {
    args: ['--options', '/dev/null', '--homedir', item.keyring,
      '--pinentry-program', item.tools.pinentry.path, '--daemon'],
    env: { HOME: item.home, LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin' },
  });
});

test('stale or unsafe startup locks refuse within the bound without deleting them', () => {
  for (const setup of [
    (item) => item.entry(item.lock, 'directory', 0o700, 501),
    (item) => item.entry(item.lock, 'directory', 0o777, 501),
    (item) => item.entry(item.lock, 'directory', 0o700, 502),
    (item) => item.entry(item.lock, 'symlink', 0o700, 501),
    (item) => { item.entry(item.lock, 'directory', 0o700, 501); item.entry(`${item.lock}/unknown`, 'file', 0o600, 501); },
  ]) {
    const item = makeGpgAgentLifecycleFixture();
    setup(item);
    const before = item.state.nodes.get(item.lock);
    assert.throws(() => item.contract.ensureTrustedGpgAgentRuntime(), /lock|timed out/);
    assert.ok(item.state.clock <= 10000);
    assert.equal(item.starts().length, 0);
    assert.equal(item.state.nodes.get(item.lock), before);
    assert.deepEqual(item.state.removals, []);
  }
});

test('startup failure, timeout and failed post-start attestation never kill or replace the daemon/socket', () => {
  for (const outcome of [{ status: 1 }, { status: null, error: { code: 'ETIMEDOUT' } }, { status: null, signal: 'SIGTERM' }]) {
    const item = makeGpgAgentLifecycleFixture();
    item.state.onStart = () => outcome;
    assert.throws(() => item.contract.ensureTrustedGpgAgentRuntime(), /startup failed|timed out/);
    assert.equal(item.starts().length, 1);
    assert.deepEqual(item.state.removals, [item.lock]);
  }
  const noSocket = makeGpgAgentLifecycleFixture();
  noSocket.state.onStart = () => noSocket.success();
  assert.throws(() => noSocket.contract.ensureTrustedGpgAgentRuntime(), /startup timed out/);
  assert.ok(noSocket.state.clock <= 10000);
  assert.equal(noSocket.starts().length, 1);
  assert.deepEqual(noSocket.state.removals, [noSocket.lock]);

  const badIdentity = makeGpgAgentLifecycleFixture();
  badIdentity.state.onStart = () => {
    badIdentity.entry(badIdentity.socket, 'socket', 0o700, 501);
    badIdentity.state.agentExecutable = '/hostile/gpg-agent';
    return badIdentity.success();
  };
  assert.throws(() => badIdentity.contract.ensureTrustedGpgAgentRuntime(), /not the pinned executable/);
  assert.equal(badIdentity.state.nodes.has(badIdentity.socket), true);
  assert.deepEqual(badIdentity.state.removals, [badIdentity.lock]);
});

test('closure, keyring and startup socket discovery failures are refused before starting', () => {
  const cases = [
    (item) => { item.state.nodes.get(item.runtimeLibrary).bytes = Buffer.from('tampered fixture library'); },
    (item) => { item.state.nodes.get(item.tools.gpg_agent.path).uid = 501n; },
    (item) => { item.state.nodes.get(item.keyring).mode = 0o755n; },
    (item) => { item.state.nodes.get(item.keyring).uid = 502n; },
    (item) => { item.state.nodes.get(item.keyring).kind = 'symlink'; },
    (item) => { item.state.socketDiscovery = '/outside/S.gpg-agent'; },
    (item) => {
      item.state.onRun = (command, args) => {
        if (command === '/bin/ps' && args[0] === '-axo') {
          item.entry(item.keyring, 'directory', 0o700, 501);
        }
      };
    },
    (item) => {
      item.state.onRun = (command, args) => {
        if (command === '/bin/ps' && args[0] === '-axo') item.entry(item.socket, 'socket', 0o700, 501);
      };
    },
  ];
  for (const setup of cases) {
    const item = makeGpgAgentLifecycleFixture();
    setup(item);
    assert.throws(() => item.contract.ensureTrustedGpgAgentRuntime());
    assert.equal(item.starts().length, 0);
  }
});

test('ensure-local-agent CLI accepts no caller overrides and returns only the attested readiness status', () => {
  const item = makeGpgAgentLifecycleFixture();
  for (const args of [['--homedir', '/hostile'], ['--daemon'], ['--toolchain', '/hostile']]) {
    assert.throws(() => item.contract.main(['ensure-local-agent', ...args]), /accepts no arguments/);
    assert.equal(item.state.calls.length, 0);
  }
  item.contract.main(['ensure-local-agent']);
  assert.equal(item.state.stdout, 'TRUSTED_LOCAL_AGENT_READY\n');
  assert.equal(item.starts().length, 1);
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
  assert.throws(() => contract.acknowledgeEnvelope(item.envelope, item.options),
    /differing|differs|existing|canonical|valid JSON/i);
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

test('acknowledgement resumes exact durable result crashes after the freshness window', (t) => {
  const staged = makeFixture(t);
  const stagedResult = path.join(
    staged.stateDir, 'owner-mac-recovery-acks', `${staged.setId}.json`,
  );
  assert.throws(() => contract.acknowledgeEnvelope(staged.envelope, {
    ...staged.options,
    fault: 'after-result-staging',
  }), /injected/i);
  assert.equal(fs.existsSync(stagedResult), false);
  assert.equal(fs.statSync(`${stagedResult}.pending`).nlink, 1);
  const stagedRetry = contract.acknowledgeEnvelope(staged.envelope, {
    ...staged.options,
    now: staged.options.now + (20 * 60 * 1000),
  });
  assert.equal(stagedRetry.status, 'ALREADY_ACKNOWLEDGED');
  assert.equal(fs.existsSync(`${stagedResult}.pending`), false);
  assert.equal(fs.statSync(stagedResult).nlink, 1);

  const linked = makeFixture(t);
  const linkedResult = path.join(
    linked.stateDir, 'owner-mac-recovery-acks', `${linked.setId}.json`,
  );
  assert.throws(() => contract.acknowledgeEnvelope(linked.envelope, {
    ...linked.options,
    fault: 'after-result-link',
  }), /injected/i);
  assert.equal(fs.statSync(linkedResult).nlink, 2,
    'hardlink-boundary crash must retain the exact result and pending link');
  const linkedRetry = contract.acknowledgeEnvelope(linked.envelope, {
    ...linked.options,
    now: linked.options.now + (20 * 60 * 1000),
  });
  assert.equal(linkedRetry.status, 'ALREADY_ACKNOWLEDGED');
  assert.equal(fs.statSync(linkedResult).nlink, 1);
  assert.equal(JSON.parse(fs.readFileSync(
    path.join(linked.stateDir, 'last-backup.json'),
  )).offsite_committed, true);

  const published = makeFixture(t);
  const publishedResult = path.join(
    published.stateDir, 'owner-mac-recovery-acks', `${published.setId}.json`,
  );
  assert.throws(() => contract.acknowledgeEnvelope(published.envelope, {
    ...published.options,
    fault: 'after-result-publication',
  }), /injected/i);
  assert.equal(fs.statSync(publishedResult).nlink, 1);
  assert.equal(JSON.parse(fs.readFileSync(
    path.join(published.stateDir, 'last-backup.json'),
  )).offsite_committed, false);

  const newerBody = { ...published.body, verified_at: '2026-08-20T21:40:00Z' };
  const newerEnvelope = signBody(published.root, published.signer, newerBody);
  const publishedRetry = contract.acknowledgeEnvelope(newerEnvelope, {
    ...published.options,
    now: Date.parse('2026-08-20T21:40:30Z'),
  });
  assert.equal(publishedRetry.status, 'ALREADY_ACKNOWLEDGED');
  const resumedMarker = JSON.parse(fs.readFileSync(
    path.join(published.stateDir, 'last-backup.json'),
  ));
  assert.equal(resumedMarker.offsite_acknowledged_at, published.body.verified_at,
    'retry must commit the exact stored signed envelope, not a newly timestamped replacement');
  assert.deepEqual(fs.readFileSync(publishedResult), published.envelope);

  const staleWithoutResult = makeFixture(t);
  assert.throws(() => contract.acknowledgeEnvelope(staleWithoutResult.envelope, {
    ...staleWithoutResult.options,
    now: staleWithoutResult.options.now + (20 * 60 * 1000),
  }), /stale/i);
  assert.equal(JSON.parse(fs.readFileSync(
    path.join(staleWithoutResult.stateDir, 'last-backup.json'),
  )).offsite_committed, false);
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
  assert.match(source, /run-with-backup-lock/);
  assert.match(source, /env -i/);
  assert.match(source, /unset .*BASH_ENV.*NODE_OPTIONS.*LD_PRELOAD/);
  for (const forbidden of [
    '--set-id', '--manifest-sha256', '--source-sha', '--identity', '--namespace',
    '--provider', 'ALLOWED_SIGNERS', 'ACK_IDENTITY', 'ACK_NAMESPACE',
  ]) assert.doesNotMatch(source, new RegExp(forbidden));
});

test('all backup producers share one O_NOFOLLOW root lock authority and reject path swaps', (t) => {
  const root = fs.mkdtempSync(path.join(safeTemporaryRoot, 'neryth-backup-lock-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.chmodSync(root, 0o700);
  const backupDirectory = path.join(root, 'backups');
  fs.mkdirSync(backupDirectory, { mode: 0o700 });
  const lock = writePrivate(path.join(root, 'backup.lock'), Buffer.alloc(0));
  const replacement = writePrivate(path.join(root, 'replacement.lock'), Buffer.alloc(0));
  const original = fs.statSync(lock);
  assert.throws(() => contract.openTrustedBackupLock(lock, {
    ownerUid: process.getuid(), mode: 0o600, ancestorOwnerUid: null,
    afterOpen: () => {
      fs.renameSync(lock, `${lock}.old`);
      fs.renameSync(replacement, lock);
    },
  }), /path and descriptor differ|binding|authority/i);
  assert.equal(fs.statSync(`${lock}.old`).ino, original.ino);

  let contentionArguments;
  const contention = contract.runWithBackupLock('backup', [], {
    lockPath: lock, backupDirectory, ownerUid: process.getuid(), mode: 0o600,
    ancestorOwnerUid: null, backupKind: 'predeploy',
    entrypoints: { backup: { command: '/bin/sh', script: '/bin/true' } },
    spawn: (_command, arguments_) => {
      contentionArguments = arguments_;
      return { status: 75, signal: null };
    },
  });
  assert.equal(contention.status, 1);
  assert.deepEqual(contentionArguments.slice(0, 4), [
    '--exclusive', '--nonblock', '--conflict-exit-code', '75',
  ]);
  const scheduledContention = contract.runWithBackupLock('backup', [], {
    lockPath: lock, backupDirectory, ownerUid: process.getuid(), mode: 0o600,
    ancestorOwnerUid: null, backupKind: 'scheduled',
    entrypoints: { backup: { command: '/bin/sh', script: '/bin/true' } },
    spawn: () => ({ status: 75, signal: null }),
  });
  assert.equal(scheduledContention.status, 0);

  const firstBackupDirectory = path.join(root, 'first-backup');
  let commissionedBinding;
  const firstBackup = contract.runWithBackupLock('backup', [], {
    lockPath: lock, backupDirectory: firstBackupDirectory, ownerUid: process.getuid(), mode: 0o600,
    ancestorOwnerUid: null, backupKind: 'predeploy',
    entrypoints: { backup: { command: '/bin/sh', script: '/bin/true' } },
    spawn: (_command, _arguments, options) => {
      assert.equal(fs.existsSync(firstBackupDirectory), false,
        'first-run directory commissioning belongs after the child owns the kernel flock');
      fs.mkdirSync(firstBackupDirectory, { mode: 0o700 });
      commissionedBinding = options.env.NERYTH_BACKUP_DIRECTORY_BINDING;
      const stat = fs.lstatSync(firstBackupDirectory);
      assert.equal(stat.isDirectory(), true);
      assert.equal(stat.isSymbolicLink(), false);
      assert.equal(stat.uid, process.getuid());
      assert.equal(stat.mode & 0o777, 0o700);
      return {
        status: 0,
        signal: null,
        output: [null, null, null, null, Buffer.from(`${stat.dev}:${stat.ino}\n`)],
      };
    },
  });
  assert.equal(firstBackup.status, 0);
  assert.equal(commissionedBinding, undefined);

  const postCommissionSwapDirectory = path.join(root, 'post-commission-swap');
  const postCommissionReplacement = path.join(root, 'post-commission-replacement');
  assert.throws(() => contract.runWithBackupLock('backup', [], {
    lockPath: lock, backupDirectory: postCommissionSwapDirectory,
    ownerUid: process.getuid(), mode: 0o600, ancestorOwnerUid: null, backupKind: 'predeploy',
    entrypoints: { backup: { command: '/bin/sh', script: '/bin/true' } },
    spawn: () => {
      fs.mkdirSync(postCommissionSwapDirectory, { mode: 0o700 });
      const commissioned = fs.statSync(postCommissionSwapDirectory, { bigint: true });
      fs.mkdirSync(postCommissionReplacement, { mode: 0o700 });
      fs.renameSync(postCommissionSwapDirectory, `${postCommissionSwapDirectory}.old`);
      fs.renameSync(postCommissionReplacement, postCommissionSwapDirectory);
      return {
        status: 0,
        signal: null,
        output: [null, null, null, null,
          Buffer.from(`${commissioned.dev}:${commissioned.ino}\n`)],
      };
    },
  }), /commissioned backup directory.*changed|binding/i);

  const symlinkedBackupDirectory = path.join(root, 'symlinked-backups');
  fs.symlinkSync(firstBackupDirectory, symlinkedBackupDirectory);
  assert.throws(() => contract.runWithBackupLock('backup', [], {
    lockPath: lock, backupDirectory: symlinkedBackupDirectory, ownerUid: process.getuid(), mode: 0o600,
    ancestorOwnerUid: null, entrypoints: { backup: { command: '/bin/sh', script: '/bin/true' } },
  }), /backup directory.*symlink|ancestor|metadata|canonical/i);

  const wrongModeBackupDirectory = path.join(root, 'wrong-mode-backups');
  fs.mkdirSync(wrongModeBackupDirectory, { mode: 0o755 });
  assert.throws(() => contract.runWithBackupLock('backup', [], {
    lockPath: lock, backupDirectory: wrongModeBackupDirectory, ownerUid: process.getuid(), mode: 0o600,
    ancestorOwnerUid: null, entrypoints: { backup: { command: '/bin/sh', script: '/bin/true' } },
  }), /backup directory.*metadata/i);
  assert.throws(() => contract.commissionTrustedBackupDirectory(firstBackupDirectory, {
    ownerUid: process.getuid() + 1, ancestorOwnerUid: null,
  }), /backup directory.*metadata/i);

  const swappedBackupDirectory = path.join(root, 'swapped-backups');
  const replacementBackupDirectory = path.join(root, 'replacement-backups');
  fs.mkdirSync(swappedBackupDirectory, { mode: 0o700 });
  fs.mkdirSync(replacementBackupDirectory, { mode: 0o700 });
  assert.throws(() => contract.runWithBackupLock('backup', [], {
    lockPath: lock, backupDirectory: swappedBackupDirectory, ownerUid: process.getuid(), mode: 0o600,
    ancestorOwnerUid: null, entrypoints: { backup: { command: '/bin/sh', script: '/bin/true' } },
    spawn: () => {
      fs.renameSync(swappedBackupDirectory, `${swappedBackupDirectory}.old`);
      fs.renameSync(replacementBackupDirectory, swappedBackupDirectory);
      return { status: 0, signal: null };
    },
  }), /backup directory.*changed|binding/i);

  let finalizerEnvironment;
  const hostileFinalizerEnvironment = {
    BASH_ENV: '/tmp/attacker-bash-env',
    'BASH_FUNC_malicious%%': '() { :; }',
    BASHOPTS: 'extdebug:xpg_echo',
    DOCKER_CONFIG: '/tmp/attacker-docker-config',
    DOCKER_CONTEXT: 'attacker-context',
    DOCKER_HOST: 'tcp://attacker.invalid:2375',
    ENV: '/tmp/attacker-env',
    LD_PRELOAD: '/tmp/attacker-preload.so',
    NODE_OPTIONS: '--require=/tmp/attacker-node.js',
    NODE_PATH: '/tmp/attacker-node-path',
    PS4: 'NERYTH_XTRACE_LEAK:',
    SERVER_SWITCH_DB_TRANSFER_APPROVAL: 'capture-source:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:approved',
    SHELLOPTS: 'braceexpand:hashall:interactive-comments:xtrace',
    DYLD_INSERT_LIBRARIES: '/tmp/attacker.dylib',
    DYLD_LIBRARY_PATH: '/tmp/attacker-dylibs',
  };
  const priorFinalizerEnvironment = Object.fromEntries(Object.keys(hostileFinalizerEnvironment)
    .map((name) => [name, process.env[name]]));
  Object.assign(process.env, hostileFinalizerEnvironment);
  try {
    const directFinalizerEnvironment = contract.finalizerChildEnvironment('lock-binding', 'directory-binding');
    assert.equal(directFinalizerEnvironment.SERVER_SWITCH_DB_TRANSFER_APPROVAL,
      hostileFinalizerEnvironment.SERVER_SWITCH_DB_TRANSFER_APPROVAL);
    const finalizer = contract.runWithBackupLock('server-switch-finalize', ['--apply'], {
      lockPath: lock, backupDirectory, ownerUid: process.getuid(), mode: 0o600,
      ancestorOwnerUid: null,
      entrypoints: {
        'server-switch-finalize': { command: '/bin/sh', script: '/bin/true' },
      },
      spawn: (_command, _arguments, options) => {
        finalizerEnvironment = options.env;
        return { status: 0, signal: null };
      },
    });
    assert.equal(finalizer.status, 0);
  } finally {
    for (const [name, value] of Object.entries(priorFinalizerEnvironment)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  assert.equal(finalizerEnvironment.NERYTH_SERVER_SWITCH_FINALIZE, 'v1');
  assert.equal(finalizerEnvironment.SERVER_SWITCH_DB_TRANSFER_APPROVAL,
    hostileFinalizerEnvironment.SERVER_SWITCH_DB_TRANSFER_APPROVAL);
  for (const variable of [
    'BASH_ENV', 'BASHOPTS', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'ENV',
    'BASH_FUNC_malicious%%', 'PS4', 'SHELLOPTS', 'NODE_OPTIONS', 'NODE_PATH', 'LD_PRELOAD',
    'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH',
  ]) assert.equal(variable in finalizerEnvironment, false, variable);

  const finalizerProbe = path.join(root, 'finalizer-probe.sh');
  const finalizerFlock = path.join(root, 'finalizer-flock.sh');
  const hostileMarker = path.join(root, 'hostile-finalizer-ran');
  const hostileBin = path.join(root, 'hostile-bin');
  fs.mkdirSync(hostileBin, { mode: 0o700 });
  fs.writeFileSync(finalizerProbe, '#!/bin/bash\ndate >/dev/null\n', { mode: 0o700 });
  fs.writeFileSync(finalizerFlock, '#!/bin/sh\nshift 2\nexec "$@"\n', { mode: 0o700 });
  fs.writeFileSync(path.join(hostileBin, 'date'), `#!/bin/sh\ntouch ${JSON.stringify(hostileMarker)}\n`, {
    mode: 0o700,
  });
  const priorPath = process.env.PATH;
  const hostileFunction = 'BASH_FUNC_date%%';
  const priorFunction = process.env[hostileFunction];
  process.env.PATH = hostileBin;
  process.env[hostileFunction] = `() { /usr/bin/touch ${JSON.stringify(hostileMarker)}; }`;
  try {
    const hardenedFinalizer = contract.runWithBackupLock('server-switch-finalize', ['--apply'], {
      lockPath: lock, backupDirectory, ownerUid: process.getuid(), mode: 0o600,
      ancestorOwnerUid: null,
      flockPath: finalizerFlock,
      entrypoints: { 'server-switch-finalize': { command: '/bin/bash', script: finalizerProbe } },
    });
    assert.equal(hardenedFinalizer.status, 0);
  } finally {
    process.env.PATH = priorPath;
    if (priorFunction === undefined) delete process.env[hostileFunction];
    else process.env[hostileFunction] = priorFunction;
  }
  assert.equal(fs.existsSync(hostileMarker), false,
    'finalizer must not inherit a hostile PATH or exported BASH_FUNC_* function after writer freeze');

  const racedLock = writePrivate(path.join(root, 'raced.lock'), Buffer.alloc(0));
  const racedReplacement = writePrivate(path.join(root, 'raced-replacement.lock'), Buffer.alloc(0));
  assert.throws(() => contract.runWithBackupLock('acknowledge', [], {
    lockPath: racedLock, backupDirectory, ownerUid: process.getuid(), mode: 0o600,
    ancestorOwnerUid: null,
    entrypoints: { acknowledge: { command: '/bin/sh', script: '/bin/true' } },
    spawn: () => {
      fs.renameSync(racedLock, `${racedLock}.old`);
      fs.renameSync(racedReplacement, racedLock);
      return { status: 0, signal: null };
    },
  }), /path and descriptor differ|binding|authority/i);

  const scripts = {
    acknowledge: fs.readFileSync(path.join(__dirname, 'acknowledge-owner-mac-recovery.sh'), 'utf8'),
    backup: fs.readFileSync(path.join(__dirname, 'backup.sh'), 'utf8'),
    switch: fs.readFileSync(path.join(__dirname, 'server-switch-db-transfer.sh'), 'utf8'),
  };
  for (const [name, source] of Object.entries(scripts)) {
    assert.match(source, /run-with-backup-lock|verify-inherited-backup-lock/, name);
    assert.doesNotMatch(source, /exec\s+[0-9]+[<>]+[^\n]*backup\.lock/, name);
    assert.match(source,
      /unset BASH_ENV ENV CDPATH GLOBIGNORE NODE_OPTIONS NODE_PATH LD_PRELOAD/, name);
  }
  const contractSource = fs.readFileSync(contractPath, 'utf8');
  assert.match(contractSource,
    /BACKUP_LOCK_PATH = '\/etc\/neryth\/owner-mac-recovery-backup\.lock'/);
  assert.match(contractSource, /O_RDONLY \| fs\.constants\.O_NOFOLLOW/);
  assert.match(contractSource, /shared backup lock authority path and descriptor differ/);
});

test('two clean-host backup first-runs commission only after one child owns the kernel flock', async (t) => {
  const root = fs.mkdtempSync(path.join(safeTemporaryRoot, 'neryth-backup-first-run-lock-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.chmodSync(root, 0o700);
  const lockPath = writePrivate(path.join(root, 'backup.lock'), Buffer.alloc(0));
  const backupDirectory = path.join(root, 'backups');
  const eventPath = path.join(root, 'commissioned');
  const flockRunner = path.join(root, 'flock-runner.sh');
  const entrypoint = path.join(root, 'commission-entrypoint.cjs');
  const worker = path.join(root, 'first-run-worker.cjs');
  const flockBinary = fs.existsSync('/usr/bin/flock') ? '/usr/bin/flock' : '/opt/homebrew/bin/flock';
  fs.writeFileSync(flockRunner, `#!/bin/sh
set -eu
while [ "$#" -gt 0 ]; do
  case "$1" in
    --exclusive|--nonblock) shift ;;
    --conflict-exit-code) shift 2 ;;
    *) break ;;
  esac
done
shift
exec "$NERYTH_TEST_FLOCK_BINARY" -xn -E 75 "$NERYTH_TEST_BACKUP_LOCK_PATH" "$@"
`, { mode: 0o700 });
  fs.writeFileSync(entrypoint, `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const contract = require(process.argv[2]);
const backupDirectory = process.argv[3];
const lockPath = process.argv[4];
const eventPath = process.argv[5];
const contender = spawnSync(process.argv[6], ['-xn', lockPath, '/bin/true']);
if (contender.status !== 1) throw new Error(
  'backup commissioning ran without the held kernel flock: ' + contender.status + ' ' + contender.stderr);
const result = contract.commissionInheritedBackupDirectory({
  backupDirectory, lockPath, descriptor: 3, ownerUid: process.getuid(),
  mode: 0o600, ancestorOwnerUid: null, verifyKernelLock: false,
});
fs.writeFileSync(eventPath, result.binding + '\\n', { flag: 'wx', mode: 0o600 });
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
`, { mode: 0o700 });
  fs.writeFileSync(worker, `#!/usr/bin/env node
const contract = require(process.argv[2]);
process.env.NERYTH_TEST_BACKUP_LOCK_PATH = process.argv[3];
process.env.NERYTH_TEST_FLOCK_BINARY = process.argv[8];
const result = contract.runWithBackupLock('backup', [
  process.argv[2], process.argv[4], process.argv[3], process.argv[7], process.argv[8],
], {
  lockPath: process.argv[3], backupDirectory: process.argv[4], ownerUid: process.getuid(),
  mode: 0o600, ancestorOwnerUid: null, backupKind: 'predeploy', flockPath: process.argv[5],
  entrypoints: { backup: { command: process.execPath, script: process.argv[6] } },
});
process.exitCode = result.status;
`, { mode: 0o700 });

  const args = [worker, contractPath, lockPath, backupDirectory, flockRunner, entrypoint, eventPath, flockBinary];
  const first = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let firstStderr = '';
  first.stderr.on('data', (chunk) => { firstStderr += chunk; });
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 3000;
    const poll = () => {
      if (fs.existsSync(eventPath)) return resolve();
      if (Date.now() >= deadline) {
        first.kill();
        return reject(new Error(`first backup never reached commissioned state: ${firstStderr}`));
      }
      setTimeout(poll, 10);
    };
    poll();
  });
  const second = spawn(process.execPath, args, { stdio: 'ignore' });
  const exitCode = (child) => new Promise((resolve) => child.once('close', resolve));
  const [firstStatus, secondStatus] = await Promise.all([exitCode(first), exitCode(second)]);
  assert.equal(firstStatus, 0, firstStderr);
  assert.equal(secondStatus, 1);
  assert.equal(fs.statSync(backupDirectory).mode & 0o777, 0o700);
  assert.equal(fs.readFileSync(eventPath, 'utf8').match(/\n/g).length, 1);
});

test('inherited backup verifier accepts the real Linux conflict from the held kernel flock', {
  skip: !fs.existsSync('/usr/bin/flock'),
}, (t) => {
  const root = fs.mkdtempSync(path.join(safeTemporaryRoot, 'neryth-backup-kernel-probe-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.chmodSync(root, 0o700);
  const lockPath = writePrivate(path.join(root, 'backup.lock'), Buffer.alloc(0));
  const backupDirectory = path.join(root, 'backups');
  fs.mkdirSync(backupDirectory, { mode: 0o700 });
  const child = path.join(root, 'verify-held-lock.cjs');
  fs.writeFileSync(child, `
const contract = require(process.argv[2]);
contract.verifyInheritedBackupLock({
  lockPath: process.argv[3], descriptor: 3, ownerUid: process.getuid(),
  mode: 0o600, ancestorOwnerUid: null, backupDirectory: process.argv[4],
});
`, { mode: 0o700 });

  const result = contract.runWithBackupLock('backup', [contractPath, lockPath, backupDirectory], {
    lockPath, backupDirectory, ownerUid: process.getuid(), mode: 0o600,
    ancestorOwnerUid: null, backupKind: 'predeploy', flockPath: '/usr/bin/flock',
    entrypoints: { backup: { command: process.execPath, script: child } },
    spawn: (command, args, options) => spawnSync(command, args, {
      ...options, cwd: root, encoding: 'utf8',
    }),
  });
  assert.equal(result.status, 0);
  assert.equal(fs.existsSync(path.join(root, '3')), false,
    'flock must bind the inherited trusted descriptor rather than a relative file named 3');
});

test('clean-host child commissioning rejects a same-UID directory swap before the parent accepts success', (t) => {
  const root = fs.mkdtempSync(path.join(safeTemporaryRoot, 'neryth-backup-first-run-swap-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.chmodSync(root, 0o700);
  const lockPath = writePrivate(path.join(root, 'backup.lock'), Buffer.alloc(0));
  const backupDirectory = path.join(root, 'backups');
  const flockRunner = path.join(root, 'flock-runner.sh');
  const entrypoint = path.join(root, 'swap-entrypoint.cjs');
  const worker = path.join(root, 'swap-worker.cjs');
  const flockBinary = fs.existsSync('/usr/bin/flock') ? '/usr/bin/flock' : '/opt/homebrew/bin/flock';
  fs.writeFileSync(flockRunner, `#!/bin/sh
set -eu
while [ "$#" -gt 0 ]; do
  case "$1" in
    --exclusive|--nonblock) shift ;;
    --conflict-exit-code) shift 2 ;;
    *) break ;;
  esac
done
shift
exec "$NERYTH_TEST_FLOCK_BINARY" -xn -E 75 "$NERYTH_TEST_BACKUP_LOCK_PATH" "$@"
`, { mode: 0o700 });
  fs.writeFileSync(entrypoint, `#!/usr/bin/env node
const fs = require('node:fs');
const contract = require(process.argv[2]);
const backupDirectory = process.argv[3];
const lockPath = process.argv[4];
contract.commissionInheritedBackupDirectory({
  backupDirectory, lockPath, descriptor: 3, ownerUid: process.getuid(),
  mode: 0o600, ancestorOwnerUid: null, verifyKernelLock: false,
});
fs.renameSync(backupDirectory, backupDirectory + '.commissioned');
fs.mkdirSync(backupDirectory, { mode: 0o700 });
`, { mode: 0o700 });
  fs.writeFileSync(worker, `#!/usr/bin/env node
const contract = require(process.argv[2]);
process.env.NERYTH_TEST_BACKUP_LOCK_PATH = process.argv[3];
process.env.NERYTH_TEST_FLOCK_BINARY = process.argv[7];
const result = contract.runWithBackupLock('backup', [
  process.argv[2], process.argv[4], process.argv[3], process.argv[6], process.argv[7],
], {
  lockPath: process.argv[3], backupDirectory: process.argv[4], ownerUid: process.getuid(),
  mode: 0o600, ancestorOwnerUid: null, backupKind: 'predeploy', flockPath: process.argv[5],
  entrypoints: { backup: { command: process.execPath, script: process.argv[6] } },
});
process.exitCode = result.status;
`, { mode: 0o700 });
  const result = spawnSync(process.execPath, [
    worker, contractPath, lockPath, backupDirectory, flockRunner, entrypoint, flockBinary,
  ], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /commissioned backup directory binding changed while the shared lock was held/);
  assert.equal(fs.statSync(backupDirectory).mode & 0o777, 0o700);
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
  assert.match(installer,
    /AUTHORITY_PATH = "\/etc\/neryth\/owner-mac-recovery-allowed-signers"/);
  assert.match(installer, /owner-mac-recovery-backup\.lock/);
  assert.match(installer, /\/usr\/bin\/python3/);
  assert.match(installer, /DEVELOPER_DIR=\/Library\/Developer\/CommandLineTools/);
  assert.match(installer, /\/usr\/bin\/ssh-keygen/);
  assert.match(installer, /O_NOFOLLOW/);
  assert.match(installer, /\.owner-mac-recovery-authority\.installing/);
  assert.doesNotMatch(installer,
    /owner-mac-recovery-contract\.cjs|\/usr\/bin\/node|SCRIPT_DIR|--identity|--namespace|--allowed-signers/);
});

test('data-only root authority controller reconciles the exact nlink2 crash without repo execution', (t) => {
  const root = fs.mkdtempSync(path.join(safeTemporaryRoot, 'neryth-authority-controller-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const etc = path.join(root, 'etc');
  const authorityDirectory = path.join(etc, 'neryth');
  fs.mkdirSync(etc, { mode: 0o755 });
  const hostileMarker = path.join(root, 'repo-js-executed');
  const hostileLibrary = path.join(root, 'scripts', 'lib');
  fs.mkdirSync(hostileLibrary, { recursive: true });
  fs.writeFileSync(path.join(hostileLibrary, 'owner-mac-recovery-contract.cjs'),
    `require('node:fs').writeFileSync(${JSON.stringify(hostileMarker)}, 'executed');\n`);

  const signer = makeSigner(root);
  const publicKey = fs.readFileSync(`${signer.key}.pub`);
  const installer = fs.readFileSync(path.join(__dirname, 'install-owner-mac-recovery-authority.sh'), 'utf8');
  const match = installer.match(/\/usr\/bin\/python3 -I -S -c '\n([\s\S]*)\n'\s*$/);
  assert.ok(match, 'embedded stdlib controller must be extractable as fixed literal code');
  const uid = process.getuid();
  const gid = process.getgid();
  const authority = path.join(authorityDirectory, 'owner-mac-recovery-allowed-signers');
  const backupLock = path.join(authorityDirectory, 'owner-mac-recovery-backup.lock');
  const transaction = path.join(authorityDirectory, '.owner-mac-recovery-authority.installing');
  const controller = match[1]
    .replace('AUTHORITY_DIR = "/etc/neryth"', `AUTHORITY_DIR = ${JSON.stringify(authorityDirectory)}`)
    .replace('AUTHORITY_PATH = "/etc/neryth/owner-mac-recovery-allowed-signers"',
      `AUTHORITY_PATH = ${JSON.stringify(authority)}`)
    .replace('BACKUP_LOCK_PATH = "/etc/neryth/owner-mac-recovery-backup.lock"',
      `BACKUP_LOCK_PATH = ${JSON.stringify(backupLock)}`)
    .replace('INSTALL_LOCK_PATH = "/etc/neryth/.owner-mac-recovery-authority.lock"',
      `INSTALL_LOCK_PATH = ${JSON.stringify(path.join(authorityDirectory, '.owner-mac-recovery-authority.lock'))}`)
    .replace('TRANSACTION_DIR = "/etc/neryth/.owner-mac-recovery-authority.installing"',
      `TRANSACTION_DIR = ${JSON.stringify(transaction)}`)
    .replace('REQUIRED_UID = 0', `REQUIRED_UID = ${uid}`)
    .replace('REQUIRED_GID = 0', `REQUIRED_GID = ${gid}`);
  const invoke = (source) => spawnSync('/usr/bin/python3', ['-I', '-S', '-c', source], {
    input: publicKey,
    encoding: 'utf8',
    env: {
      DEVELOPER_DIR: '/Library/Developer/CommandLineTools',
      HOME: os.homedir(),
      LANG: 'C',
      LC_ALL: 'C',
      PATH: '/usr/bin:/bin',
    },
  });
  const preIntentCrashController = controller.replace(
    'fsync_directory(AUTHORITY_DIR)\n    write_exclusive(CANDIDATE_PATH, requested, 0o644)',
    'fsync_directory(AUTHORITY_DIR)\n    raise SystemExit("INJECTED_BEFORE_AUTHORITY_INTENT")\n'
      + '    write_exclusive(CANDIDATE_PATH, requested, 0o644)',
  );
  assert.notEqual(preIntentCrashController, controller);
  const preIntentCrash = invoke(preIntentCrashController);
  assert.notEqual(preIntentCrash.status, 0);
  assert.match(`${preIntentCrash.stdout}\n${preIntentCrash.stderr}`, /INJECTED_BEFORE_AUTHORITY_INTENT/);
  const preIntent = fs.lstatSync(transaction);
  assert.equal(preIntent.isDirectory(), true);
  assert.equal(preIntent.isSymbolicLink(), false);
  assert.equal(preIntent.uid, uid);
  assert.equal(preIntent.mode & 0o777, 0o700);
  assert.deepEqual(fs.readdirSync(transaction), []);
  const preIntentRecovered = invoke(controller);
  assert.equal(preIntentRecovered.status, 0, `${preIntentRecovered.stdout}\n${preIntentRecovered.stderr}`);
  assert.equal(fs.existsSync(transaction), false);
  assert.equal(fs.statSync(authority).nlink, 1);
  fs.mkdirSync(transaction, { mode: 0o700 });
  const unknownTransactionBytes = Buffer.from('do-not-delete\n');
  writePrivate(path.join(transaction, 'unknown'), unknownTransactionBytes);
  const refusedUnknownTransaction = invoke(controller);
  assert.notEqual(refusedUnknownTransaction.status, 0);
  assert.match(`${refusedUnknownTransaction.stdout}\n${refusedUnknownTransaction.stderr}`,
    /lacks a recoverable intent/i);
  assert.deepEqual(fs.readFileSync(path.join(transaction, 'unknown')), unknownTransactionBytes);
  fs.rmSync(transaction, { recursive: true, force: true });
  fs.mkdirSync(transaction, { mode: 0o700 });
  const ambiguousCandidate = path.join(transaction, 'candidate');
  fs.copyFileSync(authority, ambiguousCandidate, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(ambiguousCandidate, 0o644);
  fs.linkSync(ambiguousCandidate, path.join(transaction, 'candidate-alias'));
  const refusedAmbiguousCandidate = invoke(controller);
  assert.notEqual(refusedAmbiguousCandidate.status, 0);
  assert.match(`${refusedAmbiguousCandidate.stdout}\n${refusedAmbiguousCandidate.stderr}`,
    /lacks a recoverable intent/i);
  assert.equal(fs.statSync(ambiguousCandidate).nlink, 2,
    'an inode-ambiguous pre-intent candidate must be preserved for operator review');
  fs.rmSync(transaction, { recursive: true, force: true });
  fs.rmSync(authorityDirectory, { recursive: true, force: true });

  const crashController = controller.replace(
    'os.link(CANDIDATE_PATH, AUTHORITY_PATH, follow_symlinks=False)\n        fsync_directory(AUTHORITY_DIR)',
    'os.link(CANDIDATE_PATH, AUTHORITY_PATH, follow_symlinks=False)\n'
      + '        fsync_directory(AUTHORITY_DIR)\n'
      + '        raise SystemExit("INJECTED_AFTER_AUTHORITY_LINK")',
  );
  assert.notEqual(crashController, controller);
  const crashed = invoke(crashController);
  assert.notEqual(crashed.status, 0);
  assert.match(`${crashed.stdout}\n${crashed.stderr}`, /INJECTED_AFTER_AUTHORITY_LINK/);
  const candidate = path.join(transaction, 'candidate');
  assert.equal(fs.statSync(authority).nlink, 2);
  assert.equal(fs.statSync(candidate).nlink, 2);
  assert.equal(fs.statSync(authority).ino, fs.statSync(candidate).ino);

  const recovered = invoke(controller);
  assert.equal(recovered.status, 0, `${recovered.stdout}\n${recovered.stderr}`);
  assert.equal(fs.statSync(authority).nlink, 1);
  assert.equal(fs.statSync(authority).mode & 0o777, 0o644);
  assert.equal(fs.statSync(backupLock).mode & 0o777, 0o444);
  assert.equal(fs.statSync(backupLock).nlink, 1);
  assert.equal(fs.existsSync(transaction), false);
  assert.equal(fs.existsSync(hostileMarker), false, 'mutable repository JavaScript must never run as root');

  const repeated = invoke(controller);
  assert.equal(repeated.status, 0, `${repeated.stdout}\n${repeated.stderr}`);
  assert.equal(fs.statSync(authority).nlink, 1);
  assert.equal(fs.existsSync(hostileMarker), false);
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
