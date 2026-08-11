const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const scriptUnderTest = path.join(__dirname, 'revoke-server-switch-recovery-keys.sh');
const realGpg = spawnSync('sh', ['-c', 'command -v gpg'], { encoding: 'utf8' }).stdout.trim();
const realGpgConnectAgent = spawnSync('sh', ['-c', 'command -v gpg-connect-agent'], { encoding: 'utf8' }).stdout.trim();
const realGpgConf = spawnSync('sh', ['-c', 'command -v gpgconf'], { encoding: 'utf8' }).stdout.trim();
const expectedSha = 'a'.repeat(40);
const imageDigest = `sha256:${'b'.repeat(64)}`;
const setId = 'predeploy_20260809_120000';

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed\nstdout=${result.stdout}\nstderr=${result.stderr}`);
  }
  return result.stdout.trim();
}

function writeExecutable(file, body) {
  fs.writeFileSync(file, body, { mode: 0o755 });
  fs.chmodSync(file, 0o755);
}

function gpg(home, args, input) {
  return run(realGpg, ['--homedir', home, '--batch', '--pinentry-mode', 'loopback', '--passphrase', '', ...args], {
    input,
    env: { ...process.env, GNUPGHOME: home },
  });
}

function primaryFingerprint(home, selector) {
  const output = gpg(home, ['--with-colons', '--fingerprint', '--list-keys', selector]);
  return output.split('\n').find((line) => line.startsWith('fpr:')).split(':')[9].toUpperCase();
}

function encryptionSubkeyFingerprint(home, selector) {
  const lines = gpg(home, ['--with-colons', '--fingerprint', '--list-keys', selector]).split('\n');
  let afterSubkey = false;
  for (const line of lines) {
    if (line.startsWith('sub:')) afterSubkey = true;
    else if (afterSubkey && line.startsWith('fpr:')) return line.split(':')[9].toUpperCase();
  }
  throw new Error('encryption subkey fingerprint missing');
}

function usableSecretComponents(home, selector) {
  const result = spawnSync(realGpg, ['--homedir', home, '--batch', '--with-colons', '--fingerprint', '--list-secret-keys', selector], { encoding: 'utf8' });
  if (result.status !== 0 && result.status !== 2) {
    throw new Error(`could not list usable secret components: ${result.stderr}`);
  }
  const lines = result.stdout.trim().split('\n');
  const components = [];
  let usable = false;
  for (const line of lines) {
    const fields = line.split(':');
    if (fields[0] === 'sec' || fields[0] === 'ssb') {
      usable = fields[14].includes('+');
    } else if (usable && fields[0] === 'fpr') {
      components.push(fields[9].toUpperCase());
      usable = false;
    }
  }
  return components;
}

function recoverySubkeyKeygrip(home, selector, expectedSubkey) {
  const lines = gpg(home, ['--with-colons', '--with-keygrip', '--fingerprint', '--list-secret-keys', selector]).split('\n');
  let usableSubkey = false;
  let awaitingGrip = false;
  const keygrips = [];
  for (const line of lines) {
    const fields = line.split(':');
    if (fields[0] === 'ssb') {
      usableSubkey = fields[14].includes('+');
    } else if (fields[0] === 'fpr') {
      awaitingGrip = usableSubkey && fields[9].toUpperCase() === expectedSubkey;
      usableSubkey = false;
    } else if (awaitingGrip && fields[0] === 'grp') {
      keygrips.push(fields[9].toUpperCase());
      awaitingGrip = false;
    }
  }
  assert.equal(keygrips.length, 1, `expected exactly one recovery subkey keygrip: ${lines.join('\n')}`);
  return keygrips[0];
}

function gpgSocketPaths(home) {
  return ['agent-socket', 'agent-extra-socket', 'agent-browser-socket', 'agent-ssh-socket']
    .map((directory) => spawnSync(realGpgConf, ['--homedir', home, '--list-dirs', directory], { encoding: 'utf8' }))
    .filter((result) => result.status === 0)
    .map((result) => result.stdout.trim())
    .filter(Boolean);
}

function destroyFixture(fixture) {
  if (fixture.cleaned) return;
  for (const home of fixture.gpgHomes) {
    const stop = spawnSync(realGpgConf, ['--homedir', home, '--kill', 'all'], { encoding: 'utf8' });
    assert.equal(stop.status, 0, `gpgconf cleanup failed for ${home}: ${stop.stderr}`);
    for (const socket of gpgSocketPaths(home)) {
      assert.equal(fs.existsSync(socket), false, `GnuPG agent socket remained after cleanup: ${socket}`);
    }
  }
  fs.rmSync(fixture.root, { recursive: true, force: true, maxRetries: 3, retryDelay: 25 });
  assert.equal(fs.existsSync(fixture.root), false, `fixture root remained after cleanup: ${fixture.root}`);
  fixture.cleaned = true;
}

function createFixture(testContext) {
  // GnuPG agent sockets have a small platform path limit; keep the isolated
  // home short so this runs on both macOS and Linux CI workers.
  const shortTempRoot = ['/private/tmp', '/tmp'].find((candidate) => fs.existsSync(candidate)) ?? os.tmpdir();
  const root = fs.mkdtempSync(path.join(shortTempRoot, 'nrkt-'));
  const project = path.join(root, 'neryth');
  const scripts = path.join(project, 'scripts');
  const state = path.join(root, 'state');
  const bin = path.join(root, 'bin');
  const targetGpg = path.join(root, 'target-gpg');
  const recoveryGpg = path.join(root, 'recovery-gpg');
  const runnerGpg = path.join(root, 'runner-gpg');
  const fixture = { root, gpgHomes: [targetGpg, recoveryGpg, runnerGpg], cleaned: false };
  testContext.after(() => destroyFixture(fixture));
  for (const directory of [project, scripts, state, bin, targetGpg, recoveryGpg, runnerGpg]) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.chmodSync(directory, 0o700);
  }
  fs.copyFileSync(scriptUnderTest, path.join(scripts, path.basename(scriptUnderTest)));
  fs.chmodSync(path.join(scripts, path.basename(scriptUnderTest)), 0o755);
  fs.writeFileSync(path.join(project, 'docker-compose.prod.yml'), 'services: {}\n');

  gpg(targetGpg, ['--quick-generate-key', 'source-backup@test.invalid', 'rsa1024', 'sign', '1d']);
  gpg(recoveryGpg, ['--quick-generate-key', 'recovery@test.invalid', 'rsa1024', 'cert', '1d']);
  const recovery = primaryFingerprint(recoveryGpg, 'recovery@test.invalid');
  gpg(recoveryGpg, ['--quick-add-key', recovery, 'rsa1024', 'encr', '1d']);
  gpg(targetGpg, ['--quick-generate-key', 'target-backup@test.invalid', 'rsa1024', 'sign', '1d']);
  gpg(runnerGpg, ['--quick-generate-key', 'release-evidence@test.invalid', 'rsa1024', 'sign', '1d']);
  const keys = {
    source: primaryFingerprint(targetGpg, 'source-backup@test.invalid'),
    recovery,
    recoverySubkey: encryptionSubkeyFingerprint(recoveryGpg, 'recovery@test.invalid'),
    target: primaryFingerprint(targetGpg, 'target-backup@test.invalid'),
    release: primaryFingerprint(runnerGpg, 'release-evidence@test.invalid'),
  };
  // Model the target restore exactly: public recovery primary/subkey plus only
  // the encryption subkey secret. GnuPG exposes the primary as sec# here.
  const recoveryPublic = gpg(recoveryGpg, ['--armor', '--export', keys.recovery]);
  const recoverySecretSubkey = gpg(recoveryGpg, ['--armor', '--export-secret-subkeys', `${keys.recoverySubkey}!`]);
  gpg(targetGpg, ['--import'], `${recoveryPublic}\n`);
  gpg(targetGpg, ['--import'], `${recoverySecretSubkey}\n`);
  const releasePublic = gpg(runnerGpg, ['--armor', '--export', keys.release]);
  gpg(targetGpg, ['--import'], `${releasePublic}\n`);

  const envFile = path.join(project, '.env');
  fs.writeFileSync(envFile, [
    'SENDGRID_INVITATION_FROM_NAME="Neryth Operations Team"',
    'CUTOVER_WRITE_MODE=blocked',
    'CUTOVER_CONTROL_PLANE_COMMISSIONING=false',
    `BACKUP_SIGNING_FINGERPRINT=${keys.target}`,
    `BACKUP_GPG_RECIPIENT=${keys.recovery}`,
    `BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT=${keys.recoverySubkey}`,
    `RELEASE_EVIDENCE_SIGNING_FINGERPRINT=${keys.release}`,
    '',
  ].join('\n'), { mode: 0o600 });
  fs.chmodSync(envFile, 0o600);
  fs.writeFileSync(path.join(state, 'deployed-sha'), `${expectedSha}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(state, 'release-image-digests.json'), JSON.stringify({
    version: 1,
    sha: expectedSha,
    images: { backend: imageDigest, frontend: imageDigest, worker: imageDigest },
  }), { mode: 0o600 });
  const machineId = path.join(root, 'machine-id');
  fs.writeFileSync(machineId, `${'c'.repeat(32)}\n`, { mode: 0o600 });

  const evidence = path.join(state, `server-switch-target-${setId}.json`);
  const restoredAt = new Date(Date.now() - 30_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const counts = Object.fromEntries(['admin_users', 'companies', 'documents', 'facilities', 'migration_rows', 'photos', 'users', 'work_orders'].map((key) => [key, 0]));
  fs.writeFileSync(evidence, `${JSON.stringify({
    version: 4,
    kind: 'server-switch-target-restore',
    release_sha: expectedSha,
    source_release_sha: 'd'.repeat(40),
    backup_set_id: setId,
    source_checkpoint_sha256: 'e'.repeat(64),
    source_backup_manifest_sha256: 'f'.repeat(64),
    evidence_signing_requirement: { scheme: 'openpgp-detached', fingerprint: keys.release },
    restored_at: restoredAt,
    write_mode: 'blocked',
    counts,
    identity_invalidation: {
      access_tokens: 'security_version_epoch_verified', refresh_tokens: 'zero_active',
      device_sessions: 'zero_active', admin_sessions: 'zero_active', counts_and_epoch_hash: {},
    },
    existing_secret_encryption: { version: 1, kind: 'existing-secret-encryption', plaintextRemaining: 0, externalIntegrationsEncrypted: 0, webhookSubscriptionsEncrypted: 0 },
    protected_media_migration: 'passed',
    application_readiness: 'passed',
  })}\n`, { mode: 0o600 });
  const signature = `${evidence}.asc`;
  gpg(runnerGpg, ['--armor', '--local-user', keys.release, '--detach-sign', '--output', signature, evidence]);
  fs.chmodSync(signature, 0o600);
  const evidenceHash = crypto.createHash('sha256').update(fs.readFileSync(evidence)).digest('hex');
  fs.writeFileSync(`${evidence}.sha256`, `${evidenceHash}  ${path.basename(evidence)}\n`, { mode: 0o600 });

  writeExecutable(path.join(bin, 'git'), `#!/bin/sh
case "$*" in
  *"rev-parse HEAD"*) printf '%s\\n' "${expectedSha}" ;;
  *"status --porcelain"*) : ;;
  *) exit 2 ;;
esac
`);
  writeExecutable(path.join(bin, 'hostname'), '#!/bin/sh\nprintf "%s\\n" "neryth-target.test"\n');
  writeExecutable(path.join(bin, 'docker'), `#!/bin/sh
if [ "$1" = compose ]; then
  case "$*" in
    *" ps -aq "*) eval "last=\\\${$#}"; printf '%s-id\\n' "$last" ;;
    *" exec -T backend node -e "*) printf '%s\\n' '503:CUTOVER_WRITES_BLOCKED' ;;
    *" stop backend worker"*) printf '%s\\n' stopped >> "$DOCKER_STOP_LOG" ;;
    *) exit 2 ;;
  esac
elif [ "$1" = inspect ]; then
  case "$*" in
    *'.Config.Env'*) printf '%s\\n' 'CUTOVER_WRITE_MODE=blocked' 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false' ;;
    *'.Image'*) printf '%s\\n' '${imageDigest}' ;;
    *) exit 2 ;;
  esac
else
  exit 2
fi
`);
  writeExecutable(path.join(bin, 'gpg'), `#!/bin/sh
if [ "${'${NOOP_RECOVERY_DELETE:-0}'}" = 1 ] && [ "$*" != "${'${*%--delete-secret-keys*}'}" ]; then :; fi
if [ "${'${NOOP_RECOVERY_DELETE:-0}'}" = 1 ]; then
  previous=''
  for argument in "$@"; do
    if [ "$previous" = '--delete-secret-keys' ] && [ "$argument" = "$RECOVERY_FINGERPRINT" ]; then exit 0; fi
    previous="$argument"
  done
fi
exec "$REAL_GPG" "$@"
`);
  writeExecutable(path.join(bin, 'gpg-connect-agent'), `#!/bin/sh
if [ "${'${GPG_CONNECT_AGENT_FAIL:-0}'}" = 1 ]; then exit 1; fi
exec "$REAL_GPG_CONNECT_AGENT" "$@"
`);

  return {
    ...fixture,
    project, state, bin, targetGpg, recoveryGpg, runnerGpg, machineId, evidence, signature, keys,
    script: path.join(scripts, path.basename(scriptUnderTest)),
    receipt: path.join(state, `server-switch-recovery-key-revocation-${setId}.json`),
    stopLog: path.join(root, 'docker-stop.log'),
  };
}

function argsFor(fixture, overrides = {}) {
  const value = { ...fixture.keys, ...overrides };
  return [
    '--expected-sha', expectedSha,
    '--target-evidence', fixture.evidence,
    '--target-signature', fixture.signature,
    '--source-backup-signer', value.source,
    '--recovery-recipient', value.recovery,
    '--recovery-encryption-subkey', value.recoverySubkey,
    '--target-backup-signer', value.target,
  ];
}

function invoke(fixture, mode, extraEnv = {}, overrides = {}) {
  return spawnSync('bash', [fixture.script, mode, ...argsFor(fixture, overrides)], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${fixture.bin}:${process.env.PATH}`,
      GNUPGHOME: fixture.targetGpg,
      NERYTH_STATE_DIR: fixture.state,
      NERYTH_SERVER_SWITCH_HOST_IDENTITY_FILE: fixture.machineId,
      REAL_GPG: realGpg,
      REAL_GPG_CONNECT_AGENT: realGpgConnectAgent,
      RECOVERY_FINGERPRINT: fixture.keys.recovery,
      DOCKER_STOP_LOG: fixture.stopLog,
      ...extraEnv,
    },
  });
}

function approvalFrom(result) {
  assert.equal(result.status, 0, result.stderr);
  const match = result.stdout.match(/^SERVER_SWITCH_RECOVERY_KEY_REVOCATION_APPROVAL=(.+)$/m);
  assert.ok(match, result.stdout);
  return match[1];
}

test('dry-run binds approval to target SHA, host and signed evidence without deleting secrets', (t) => {
  const fixture = createFixture(t);
  const result = invoke(fixture, '--dry-run');
  const approval = approvalFrom(result);
  assert.match(approval, new RegExp(`^revoke-server-switch-recovery-keys:${expectedSha}:[a-f0-9]{64}:[a-f0-9]{64}:[a-f0-9]{64}$`));
  assert.match(gpg(fixture.targetGpg, ['--with-colons', '--list-secret-keys', fixture.keys.source]), /sec:/);
  assert.equal(fs.existsSync(fixture.receipt), false);
});

test('dotenv is parsed as data: quoted spaces work and shell expansion has no side effect', (t) => {
  const fixture = createFixture(t);
  const marker = path.join(fixture.root, 'dotenv-command-executed');
  fs.appendFileSync(path.join(fixture.project, '.env'), `UNUSED_LITERAL="$(touch ${marker})"\n`);
  const result = invoke(fixture, '--dry-run');
  approvalFrom(result);
  assert.equal(fs.existsSync(marker), false, 'dotenv command substitution executed');

  const forbiddenFixture = createFixture(t);
  const forbiddenMarker = path.join(forbiddenFixture.root, 'unquoted-command-executed');
  fs.appendFileSync(path.join(forbiddenFixture.project, '.env'), `UNUSED_EXPANSION=$(touch ${forbiddenMarker})\n`);
  const forbidden = invoke(forbiddenFixture, '--dry-run');
  assert.notEqual(forbidden.status, 0);
  assert.match(forbidden.stderr, /forbidden shell expansion syntax/);
  assert.equal(fs.existsSync(forbiddenMarker), false, 'rejected dotenv command substitution executed');
});

test('dotenv rejects duplicate and malformed required assignments fail-closed', (t) => {
  const duplicateFixture = createFixture(t);
  fs.appendFileSync(path.join(duplicateFixture.project, '.env'), 'CUTOVER_WRITE_MODE=blocked\n');
  const duplicate = invoke(duplicateFixture, '--dry-run');
  assert.notEqual(duplicate.status, 0);
  assert.match(duplicate.stderr, /assigns CUTOVER_WRITE_MODE more than once/);

  const malformedFixture = createFixture(t);
  const envPath = path.join(malformedFixture.project, '.env');
  fs.writeFileSync(envPath, fs.readFileSync(envPath, 'utf8').replace('CUTOVER_WRITE_MODE=blocked', 'CUTOVER_WRITE_MODE blocked'), { mode: 0o600 });
  const malformed = invoke(malformedFixture, '--dry-run');
  assert.notEqual(malformed.status, 0);
  assert.match(malformed.stderr, /malformed data line/);
  assert.equal(fs.existsSync(malformedFixture.receipt), false);
});

test('apply deletes the imported recovery encryption subkey by keygrip and preserves public keys', (t) => {
  const fixture = createFixture(t);
  const recoveryPublicBefore = gpg(fixture.targetGpg, ['--with-colons', '--fingerprint', '--list-keys', fixture.keys.recovery]);
  const recoveryKeygrip = recoverySubkeyKeygrip(fixture.targetGpg, fixture.keys.recovery, fixture.keys.recoverySubkey);
  assert.match(recoveryKeygrip, /^[0-9A-F]{40}$/);
  const oldPrimaryDelete = spawnSync(realGpg, ['--homedir', fixture.targetGpg, '--batch', '--yes', '--delete-secret-keys', fixture.keys.recovery], { encoding: 'utf8' });
  assert.notEqual(oldPrimaryDelete.status, 0, 'primary-fingerprint deletion unexpectedly worked for sec# + ssb');
  assert.deepEqual(usableSecretComponents(fixture.targetGpg, fixture.keys.recovery), [fixture.keys.recoverySubkey]);
  const approval = approvalFrom(invoke(fixture, '--dry-run'));
  const result = invoke(fixture, '--apply', { SERVER_SWITCH_RECOVERY_KEY_REVOCATION_APPROVAL: approval });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /RECOVERY_KEY_REVOCATION result=PASS/);
  const receipt = JSON.parse(fs.readFileSync(fixture.receipt, 'utf8'));
  assert.equal(receipt.kind, 'server-switch-recovery-key-revocation');
  assert.equal(receipt.status, 'passed');
  assert.equal(receipt.target_restore_evidence_sha256, crypto.createHash('sha256').update(fs.readFileSync(fixture.evidence)).digest('hex'));
  assert.ok(receipt.readback.source_backup_secret_components_before > 0);
  assert.equal(receipt.readback.source_backup_secret_components_remaining, 0);
  assert.equal(receipt.readback.recovery_secret_components_remaining, 0);
  assert.equal(receipt.recovery_encryption_subkey_keygrip, recoveryKeygrip);
  assert.ok(receipt.readback.target_backup_secret_components_present > 0);
  assert.equal(fs.statSync(fixture.receipt).mode & 0o077, 0);
  const digest = fs.readFileSync(`${fixture.receipt}.sha256`, 'utf8').trim();
  assert.equal(digest, `${crypto.createHash('sha256').update(fs.readFileSync(fixture.receipt)).digest('hex')}  ${path.basename(fixture.receipt)}`);
  assert.equal(spawnSync(realGpg, ['--homedir', fixture.targetGpg, '--batch', '--list-secret-keys', fixture.keys.source]).status, 2);
  assert.deepEqual(usableSecretComponents(fixture.targetGpg, fixture.keys.recovery), []);
  assert.equal(spawnSync(realGpg, ['--homedir', fixture.targetGpg, '--batch', '--list-secret-keys', fixture.keys.target]).status, 0);
  assert.equal(spawnSync(realGpg, ['--homedir', fixture.targetGpg, '--batch', '--list-keys', fixture.keys.source]).status, 0);
  assert.equal(spawnSync(realGpg, ['--homedir', fixture.targetGpg, '--batch', '--list-keys', fixture.keys.recovery]).status, 0);
  assert.equal(gpg(fixture.targetGpg, ['--with-colons', '--fingerprint', '--list-keys', fixture.keys.recovery]), recoveryPublicBefore);
});

test('public-only source trust is the preferred revocation state and records before=0 after=0', (t) => {
  const fixture = createFixture(t);
  gpg(fixture.targetGpg, ['--yes', '--delete-secret-keys', fixture.keys.source]);
  assert.equal(spawnSync(realGpg, ['--homedir', fixture.targetGpg, '--batch', '--list-secret-keys', fixture.keys.source]).status, 2);
  assert.equal(spawnSync(realGpg, ['--homedir', fixture.targetGpg, '--batch', '--list-keys', fixture.keys.source]).status, 0);

  const approval = approvalFrom(invoke(fixture, '--dry-run'));
  const result = invoke(fixture, '--apply', { SERVER_SWITCH_RECOVERY_KEY_REVOCATION_APPROVAL: approval });
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(fs.readFileSync(fixture.receipt, 'utf8'));
  assert.equal(receipt.readback.source_backup_secret_components_before, 0);
  assert.equal(receipt.readback.source_backup_secret_components_remaining, 0);
  assert.equal(spawnSync(realGpg, ['--homedir', fixture.targetGpg, '--batch', '--list-keys', fixture.keys.source]).status, 0);
});

test('wrong RELEASE signature and tampered target evidence fail before deleting any secret', (t) => {
  for (const attack of ['wrong-signature', 'tampered-evidence']) {
    const fixture = createFixture(t);
    if (attack === 'wrong-signature') {
      fs.rmSync(fixture.signature);
      gpg(fixture.targetGpg, ['--armor', '--local-user', fixture.keys.source, '--detach-sign', '--output', fixture.signature, fixture.evidence]);
      fs.chmodSync(fixture.signature, 0o600);
    } else {
      fs.appendFileSync(fixture.evidence, 'tamper\n');
    }
    const result = invoke(fixture, '--dry-run');
    assert.notEqual(result.status, 0, `${attack} unexpectedly passed`);
    assert.equal(spawnSync(realGpg, ['--homedir', fixture.targetGpg, '--batch', '--list-secret-keys', fixture.keys.source]).status, 0);
    assert.equal(fs.existsSync(fixture.receipt), false);
  }
});

test('wrong expected fingerprint or stale host-bound approval is rejected', (t) => {
  const wrongFingerprintFixture = createFixture(t);
  const wrong = invoke(wrongFingerprintFixture, '--dry-run', {}, { source: 'F'.repeat(40) });
  assert.notEqual(wrong.status, 0);
  const staleFixture = createFixture(t);
  const approval = approvalFrom(invoke(staleFixture, '--dry-run'));
  fs.writeFileSync(staleFixture.machineId, `${'9'.repeat(32)}\n`, { mode: 0o600 });
  const stale = invoke(staleFixture, '--apply', { SERVER_SWITCH_RECOVERY_KEY_REVOCATION_APPROVAL: approval });
  assert.notEqual(stale.status, 0);
  assert.match(stale.stderr, /Missing or stale/);
});

test('gpg-connect-agent deletion failure fails closed with writers stopped and no receipt', (t) => {
  const fixture = createFixture(t);
  const approval = approvalFrom(invoke(fixture, '--dry-run'));
  const result = invoke(fixture, '--apply', {
    SERVER_SWITCH_RECOVERY_KEY_REVOCATION_APPROVAL: approval,
    GPG_CONNECT_AGENT_FAIL: '1',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Failed to delete recovery encryption subkey secret material by keygrip/);
  assert.equal(fs.readFileSync(fixture.stopLog, 'utf8').trim(), 'stopped');
  assert.equal(fs.existsSync(fixture.receipt), false);
  assert.equal(fs.existsSync(`${fixture.receipt}.sha256`), false);
  assert.deepEqual(usableSecretComponents(fixture.targetGpg, fixture.keys.recovery), [fixture.keys.recoverySubkey]);
  assert.equal(spawnSync(realGpg, ['--homedir', fixture.targetGpg, '--batch', '--list-secret-keys', fixture.keys.target]).status, 0);
});
