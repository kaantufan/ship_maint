#!/usr/bin/env node

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const acknowledgementSource = fs.readFileSync(
  path.join(root, 'scripts/acknowledge-owner-mac-recovery.sh'),
  'utf8',
);
const acknowledgementContractSource = fs.readFileSync(
  path.join(root, 'scripts/lib/owner-mac-recovery-contract.cjs'), 'utf8',
);
const describeSource = fs.readFileSync(path.join(root, 'scripts/describe-backup-for-pull.sh'), 'utf8');
const pullSource = fs.readFileSync(path.join(root, 'scripts/pull-encrypted-backup.sh'), 'utf8');
const deploySource = fs.readFileSync(path.join(root, 'scripts/deploy.sh'), 'utf8');
const installerSource = fs.readFileSync(
  path.join(root, 'scripts/install-owner-mac-backup-pull.sh'),
  'utf8',
);
const productionEnv = fs.readFileSync(path.join(root, '.env.production.example'), 'utf8');

const writeExecutable = (filePath, contents) => {
  fs.writeFileSync(filePath, contents, { mode: 0o755 });
};

const writeDarwinStatFixture = (filePath) => {
  writeExecutable(filePath, [
    `#!${process.execPath}`,
    "const fs = require('node:fs');",
    "const formatIndex = process.argv.indexOf('-f');",
    'if (formatIndex < 0 || formatIndex + 2 >= process.argv.length) process.exit(64);',
    'const format = process.argv[formatIndex + 1];',
    'const stat = fs.lstatSync(process.argv[formatIndex + 2], { bigint: true });',
    'const values = {',
    "  '%u': stat.uid.toString(),",
    "  '%Lp': (stat.mode & 0o777n).toString(8),",
    "  '%l': stat.nlink.toString(),",
    "  '%d:%i': `${stat.dev}:${stat.ino}`,",
    '};',
    'if (!(format in values)) process.exit(65);',
    "process.stdout.write(String(values[format]) + '\\n');",
    '',
  ].join('\n'));
};

const sha256 = (filePath) => createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');

test('owner Mac pull binds fixed SSH paths, verifies locally, and acknowledges only after publication', () => {
  assert.match(pullSource, /REMOTE_HOST=neryth-hostinger/);
  assert.match(pullSource, /REMOTE_PROJECT=\/home\/nerythdeploy\/neryth/);
  assert.match(pullSource,
    /METADATA=\$\(ssh "\$REMOTE_HOST" "\$\{REMOTE_PROJECT\}\/scripts\/describe-backup-for-pull\.sh"\)/);
  assert.match(pullSource, /GNUPGHOME="\$GNUPG_HOME" verify_backup_manifest/);
  assert.match(pullSource, /SIGNER_AUTHORITY_PATH/);
  assert.match(pullSource, /Remote signing fingerprint differs from the pinned owner-Mac authority/);
  assert.ok(
    pullSource.indexOf('mv -n -- "$INCOMING_DIR" "$FINAL_DIR"')
      < pullSource.lastIndexOf('acknowledge_verified_recovery_set "$FINAL_DIR"'),
  );
  assert.ok(
    pullSource.indexOf('verify_local_backup_set "$FINAL_DIR"')
      < pullSource.indexOf('acknowledge_verified_recovery_set "$FINAL_DIR"'),
  );
  assert.match(pullSource, /Existing encrypted backup reverified on the owner Mac/);
  assert.match(pullSource, /OFFSITE_COMMITTED/);
  assert.match(pullSource, /owner-mac-encrypted-pull/);
  assert.doesNotMatch(pullSource, /rclone|B2_BUCKET|delete|purge/i);
  assert.match(describeSource, /verify_backup_manifest/);
  assert.match(acknowledgementSource, /owner-mac-recovery-contract\.cjs/);
  assert.match(acknowledgementContractSource, /offsite_provider: 'owner-mac-encrypted-pull'/);
  assert.match(acknowledgementContractSource, /verify-and-build-logical-body/);
  assert.match(installerSource, /StartInterval<\/key><integer>1800<\/integer>/);
  assert.match(
    installerSource,
    /<key>PATH<\/key><string>\/opt\/neryth\/owner-mac-recovery\/toolchains\/v1\/bin:\/usr\/bin:\/bin<\/string>/,
  );
  assert.match(installerSource, /launchctl bootstrap/);
  assert.match(installerSource, /--signer-fingerprint/);
  assert.match(installerSource, /verify-local-readiness/);
  assert.ok(pullSource.indexOf('ensure-local-agent') < pullSource.indexOf('METADATA=$(ssh'),
    'lifecycle refusal must precede every SSH or acknowledgement call');
  assert.ok(installerSource.indexOf('ensure-local-agent') < installerSource.indexOf('verify-local-readiness'),
    'the immutable new generation must attest/start the agent before the pure readiness verifier');
  assert.match(installerSource, /recovery commissioning probe failed/i);
  assert.match(installerSource, /GENERATIONS_ROOT/);
  assert.match(installerSource, /\/bin\/mv -n -- "\$GENERATION_STAGING" "\$GENERATION_PATH"/);
  assert.match(installerSource, /\/bin\/bash "\$\{GENERATION_SCRIPTS\}\/pull-encrypted-backup\.sh"/);
  assert.match(installerSource, /NERYTH_OWNER_MAC_COMMISSION_FULL_VERIFY=true/);
  assert.match(installerSource, /\/bin\/ln "\$SIGNER_AUTHORITY_TEMP" "\$SIGNER_AUTHORITY_PATH"/);
  assert.match(installerSource, /rollback_install/);
  assert.ok(
    installerSource.indexOf('/bin/launchctl bootout "$DOMAIN/$LABEL"')
      < installerSource.lastIndexOf('NERYTH_OWNER_MAC_COMMISSION_FULL_VERIFY=true'),
    'the prior LaunchAgent must be fenced before signer/key activation and commissioning',
  );
  assert.doesNotMatch(installerSource, /INSTALL_SCRIPTS/);
  assert.match(pullSource, /NODE_BIN=\/opt\/neryth\/owner-mac-recovery\/toolchains\/v1\/bin\/node/);
  assert.doesNotMatch(pullSource, /\/opt\/homebrew\/bin\/node|\/usr\/local\/bin\/node/);
  assert.doesNotMatch(installerSource, /sudo|LaunchDaemon/);
  assert.match(
    deploySource,
    /BACKUP_KIND=predeploy BACKUP_SOURCE_RELEASE_SHA="\$RUNNING_RELEASE_SHA"/,
  );
  assert.ok(
    deploySource.lastIndexOf('await_owner_mac_predeploy_acknowledgement')
      < deploySource.indexOf('git fetch --prune origin'),
    'owner-Mac acknowledgement must precede fetch, build, migration, and replacement',
  );
  assert.match(deploySource, /attempt <= 180/);
  assert.match(deploySource, /offsite_provider == "owner-mac-encrypted-pull"/);
  assert.match(
    deploySource,
    /if \[ "\$\{BACKUP_OFFSITE_MODE:-\}" = owner-mac-pull \]; then\s+await_owner_mac_predeploy_acknowledgement/,
  );
  assert.doesNotMatch(
    deploySource,
    /NODE_ENV:-.*owner-mac-pull/,
    'the production deploy backup gate must not depend on a container-only NODE_ENV variable',
  );
  assert.match(
    deploySource,
    /else\s+verify_recent_skipped_predeploy_backup \|\| exit 1\s+echo "ℹ️ {2}Pre-deploy backup skipped/,
    'every explicit --skip-backup must verify recent exact off-site evidence',
  );
  const pullIntervalSeconds = Number(
    installerSource.match(/StartInterval<\/key><integer>(\d+)<\/integer>/)?.[1],
  );
  const backupMaxAgeSeconds = Number(
    productionEnv.match(/^BACKUP_MAX_AGE_SECONDS=(\d+)$/m)?.[1],
  );
  assert.ok(
    (6 * 60 * 60) + pullIntervalSeconds < backupMaxAgeSeconds,
    'the six-hour backup plus worst-case pull delay must stay inside the freshness budget',
  );
  assert.ok(
    acknowledgementContractSource.indexOf("writeAtomicReplacePrivate(path.join(stateDir, 'last-offsite-backup.json')")
      < acknowledgementContractSource.indexOf('writeAtomicReplacePrivate(markerPath'),
    'the durable recovery marker must publish before the exact newest-backup marker is committed',
  );
});

test('legacy unsigned acknowledgement entrypoint cannot publish a marker', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-owner-mac-ack-'));
  const scripts = path.join(project, 'scripts');
  const libraries = path.join(scripts, 'lib');
  const backups = path.join(project, 'backups');
  const state = path.join(project, 'state');
  const fakeBin = path.join(project, 'fake-bin');
  const setId = 'predeploy_20260816_180000';
  const sourceSha = 'c'.repeat(40);
  const fingerprint = 'A'.repeat(40);
  const database = path.join(backups, `db_${setId}.dump.gpg`);
  const uploads = path.join(backups, `uploads_${setId}.tar.gz.gpg`);
  const manifest = path.join(backups, `backup_${setId}.manifest.json`);
  const signature = `${manifest}.asc`;

  try {
    for (const directory of [libraries, backups, state, fakeBin]) {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    }
    fs.copyFileSync(
      path.join(root, 'scripts/acknowledge-pulled-backup.sh'),
      path.join(scripts, 'acknowledge-pulled-backup.sh'),
    );
    fs.copyFileSync(
      path.join(root, 'scripts/lib/backup-manifest.sh'),
      path.join(libraries, 'backup-manifest.sh'),
    );
    fs.writeFileSync(path.join(project, '.env'), [
      'BACKUP_OFFSITE_MODE=owner-mac-pull',
      `BACKUP_SIGNING_FINGERPRINT=${fingerprint}`,
      '',
    ].join('\n'), { mode: 0o600 });
    fs.writeFileSync(database, 'encrypted database\n', { mode: 0o600 });
    fs.writeFileSync(uploads, 'encrypted uploads\n', { mode: 0o600 });
    const createManifest = spawnSync('bash', ['-c', [
      'source "$LIBRARY"',
      'create_backup_manifest "$SET_ID" "$DATABASE" "$UPLOADS" "$MANIFEST"',
    ].join('; ')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        DATABASE: database,
        LIBRARY: path.join(libraries, 'backup-manifest.sh'),
        MANIFEST: manifest,
        SET_ID: setId,
        UPLOADS: uploads,
      },
    });
    assert.equal(createManifest.status, 0, `${createManifest.stdout}\n${createManifest.stderr}`);
    fs.writeFileSync(signature, 'detached signature fixture\n', { mode: 0o600 });
    const manifestHash = sha256(manifest);
    fs.writeFileSync(path.join(state, 'last-backup.json'), JSON.stringify({
      version: 2,
      set_id: setId,
      kind: 'predeploy',
      completed_at: '2026-08-16T18:00:00Z',
      completed_epoch: 1786903200,
      offsite_committed: false,
      offsite_provider: 'owner-mac-pull-pending',
      manifest_sha256: manifestHash,
      source_sha: sourceSha,
      signing_fingerprint: fingerprint,
    }), { mode: 0o600 });
    fs.writeFileSync(path.join(state, 'deployed-sha'), `${sourceSha}\n`, { mode: 0o600 });

    writeExecutable(path.join(fakeBin, 'flock'), '#!/bin/bash\nexit 0\n');
    writeExecutable(path.join(fakeBin, 'git'), `#!/bin/bash\nprintf '%s\\n' '${'f'.repeat(40)}'\n`);
    writeExecutable(path.join(fakeBin, 'gpg'), `#!/bin/bash
if [[ " $* " == *" --verify "* ]]; then
  printf '[GNUPG:] VALIDSIG ${fingerprint} 2026-08-16 0 0 4 0 1 10 00\\n'
  exit 0
fi
exit 91
`);

    const invoke = (hash) => spawnSync('bash', [
      path.join(scripts, 'acknowledge-pulled-backup.sh'),
      '--set-id', setId,
      '--manifest-sha256', hash,
      '--source-sha', sourceSha,
    ], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: project,
        NERYTH_STATE_DIR: state,
        PATH: `${fakeBin}:/usr/bin:/bin`,
      },
    });

    const attemptedBypass = invoke(manifestHash);
    assert.notEqual(attemptedBypass.status, 0);
    assert.match(attemptedBypass.stderr, /signed owner-Mac recovery acknowledgement/i);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(state, 'last-backup.json'))).offsite_committed,
      false,
    );
    assert.equal(fs.existsSync(path.join(state, 'last-offsite-backup.json')), false);
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('deploy rejects unsigned or forged owner-Mac markers and invokes the shared verifier', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-deploy-owner-ack-'));
  const state = path.join(project, 'state');
  const backups = path.join(project, 'backups');
  const calls = path.join(project, 'calls');
  const setId = 'predeploy_20260820_220000';
  const sourceSha = '7'.repeat(40);
  const manifest = path.join(backups, `backup_${setId}.manifest.json`);
  const markerPath = path.join(state, 'last-backup.json');
  const verifyFunction = deploySource.match(
    /verify_recent_skipped_predeploy_backup\(\) \{[\s\S]*?^\}/m,
  )?.[0] ?? '';
  try {
    fs.mkdirSync(state, { mode: 0o700 });
    fs.mkdirSync(backups, { mode: 0o700 });
    fs.writeFileSync(manifest, '{"fixture":true}\n', { mode: 0o600 });
    const manifestSha = sha256(manifest);
    const harness = path.join(project, 'run.sh');
    writeExecutable(harness, `#!/bin/bash
set -euo pipefail
STATE_DIR="$HARNESS_STATE"
PROJECT_DIR="$HARNESS_PROJECT"
RUNNING_RELEASE_SHA="$HARNESS_SHA"
sha256_file() { /usr/bin/shasum -a 256 "$1" | /usr/bin/awk '{print $1}'; }
verify_owner_mac_recovery_evidence() { printf 'VERIFY:%s\n' "$1" >> "$HARNESS_CALLS"; [ "$HARNESS_VERIFY" = pass ]; }
${verifyFunction}
verify_recent_skipped_predeploy_backup
`);
    const baseMarker = {
      version: 2,
      set_id: setId,
      kind: 'predeploy',
      completed_epoch: Math.floor(Date.now() / 1000),
      offsite_committed: true,
      offsite_provider: 'owner-mac-encrypted-pull',
      manifest_sha256: manifestSha,
      source_sha: sourceSha,
    };
    const invoke = (marker, verifier = 'pass') => {
      fs.writeFileSync(markerPath, JSON.stringify(marker), { mode: 0o600 });
      fs.rmSync(calls, { force: true });
      const result = spawnSync('bash', [harness], {
        encoding: 'utf8',
        env: {
          ...process.env,
          HARNESS_CALLS: calls,
          HARNESS_PROJECT: project,
          HARNESS_SHA: sourceSha,
          HARNESS_STATE: state,
          HARNESS_VERIFY: verifier,
        },
      });
      return { result, calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '' };
    };
    const unsigned = invoke(baseMarker);
    assert.notEqual(unsigned.result.status, 0);
    assert.equal(unsigned.calls, '');

    const structurallySigned = {
      ...baseMarker,
      owner_mac_recovery_ack: {
        version: 1,
        identity: 'neryth-owner-mac-backup',
        namespace: 'neryth-owner-mac-recovery-ack-v1',
      },
    };
    const forged = invoke(structurallySigned, 'fail');
    assert.notEqual(forged.result.status, 0);
    assert.equal(forged.calls, 'VERIFY:latest\n');
    const signed = invoke(structurallySigned);
    assert.equal(signed.result.status, 0, signed.result.stderr);
    assert.equal(signed.calls, 'VERIFY:latest\n');
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('a repeated owner Mac pull reverifies the published set without downloading it again', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-owner-mac-pull-'));
  const scripts = path.join(project, 'scripts');
  const libraries = path.join(scripts, 'lib');
  const remote = path.join(project, 'remote');
  const target = path.join(project, 'offsite');
  const fakeBin = path.join(project, 'fake-bin');
  const setId = 'predeploy_20260816_190000';
  const sourceSha = 'e'.repeat(40);
  const fingerprint = 'B'.repeat(40);
  const database = path.join(remote, `db_${setId}.dump.gpg`);
  const uploads = path.join(remote, `uploads_${setId}.tar.gz.gpg`);
  const manifest = path.join(remote, `backup_${setId}.manifest.json`);
  const signature = `${manifest}.asc`;
  const metadata = path.join(project, 'metadata.json');
  const scpCount = path.join(project, 'scp-count');
  const ackCount = path.join(project, 'ack-count');
  const sshCount = path.join(project, 'ssh-count');
  const lifecycleFailure = path.join(project, 'lifecycle-failure');
  const signerAuthority = path.join(project, 'Library', 'Application Support',
    'NerythBackupPull', 'backup-signing-fingerprint');
  const recoverySigningKey = path.join(project, 'Library', 'Application Support',
    'NerythBackupRecovery', 'owner-mac-recovery-ack-ed25519');

  try {
    for (const directory of [libraries, remote, target, fakeBin]) {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    }
    fs.copyFileSync(
      path.join(root, 'scripts/pull-encrypted-backup.sh'),
      path.join(scripts, 'pull-encrypted-backup.sh'),
    );
    const pullFixturePath = path.join(scripts, 'pull-encrypted-backup.sh');
    fs.writeFileSync(
      pullFixturePath,
      fs.readFileSync(pullFixturePath, 'utf8')
        .replace(
          'PATH=/opt/neryth/owner-mac-recovery/toolchains/v1/bin:/usr/bin:/bin',
          'PATH="${NERYTH_TEST_FIXED_PATH:?}"',
        )
        .replace(
          'NODE_BIN=/opt/neryth/owner-mac-recovery/toolchains/v1/bin/node',
          'NODE_BIN="${NERYTH_TEST_NODE_BIN:?}"',
        )
        .replace(/if \[ ! -f "\$NODE_BIN" \][\s\S]*?^done\n/m, ''),
    );
    fs.copyFileSync(
      path.join(root, 'scripts/lib/backup-manifest.sh'),
      path.join(libraries, 'backup-manifest.sh'),
    );
    writeExecutable(path.join(libraries, 'owner-mac-recovery-contract.cjs'), `#!/usr/bin/env node
const fs = require('node:fs');
const command = process.argv[2];
if (command === 'ensure-local-agent') {
  if (fs.existsSync(${JSON.stringify(lifecycleFailure)})) process.exit(96);
  process.stdout.write('TRUSTED_LOCAL_AGENT_READY\\n');
} else if (command === 'verify-and-build-logical-body') process.stdout.write('{"fixture":"verified"}\\n');
else if (command === 'seal-envelope') {
  const body = fs.readFileSync(process.argv[process.argv.indexOf('--body') + 1], 'utf8').trim();
  const signature = fs.readFileSync(process.argv[process.argv.indexOf('--signature') + 1]).toString('base64');
  process.stdout.write(JSON.stringify({ body: JSON.parse(body), signature, version: 1 }) + '\\n');
} else process.exit(94);
`);
    fs.writeFileSync(database, 'encrypted database\n', { mode: 0o600 });
    fs.writeFileSync(uploads, 'encrypted uploads\n', { mode: 0o600 });
    const createManifest = spawnSync('bash', ['-c', [
      'source "$LIBRARY"',
      'create_backup_manifest "$SET_ID" "$DATABASE" "$UPLOADS" "$MANIFEST"',
    ].join('; ')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        DATABASE: database,
        LIBRARY: path.join(libraries, 'backup-manifest.sh'),
        MANIFEST: manifest,
        SET_ID: setId,
        UPLOADS: uploads,
      },
    });
    assert.equal(createManifest.status, 0, `${createManifest.stdout}\n${createManifest.stderr}`);
    fs.writeFileSync(signature, 'detached signature fixture\n', { mode: 0o600 });
    const metadataValue = {
      version: 2,
      set_id: setId,
      manifest_sha256: sha256(manifest),
      source_sha: sourceSha,
      signing_fingerprint: fingerprint,
      offsite_committed: false,
      offsite_provider: 'owner-mac-pull-pending',
      files: {
        database: path.basename(database),
        uploads: path.basename(uploads),
        manifest: path.basename(manifest),
        signature: path.basename(signature),
      },
    };
    fs.writeFileSync(metadata, JSON.stringify(metadataValue));
    fs.writeFileSync(scpCount, '0\n');
    fs.writeFileSync(ackCount, '0\n');
    fs.writeFileSync(sshCount, '0\n');
    fs.mkdirSync(path.dirname(signerAuthority), { recursive: true, mode: 0o700 });
    fs.writeFileSync(signerAuthority, `${fingerprint}\n`, { mode: 0o600 });
    fs.mkdirSync(path.dirname(recoverySigningKey), { recursive: true, mode: 0o700 });
    spawnSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', recoverySigningKey]);
    fs.chmodSync(recoverySigningKey, 0o600);

    writeExecutable(path.join(fakeBin, 'ssh'), `#!/bin/bash
set -euo pipefail
count=$(cat "$FAKE_SSH_COUNT")
printf '%s\\n' "$((count + 1))" > "$FAKE_SSH_COUNT"
if [[ " $* " == *"describe-backup-for-pull.sh"* ]]; then
  cat "$FAKE_METADATA"
elif [[ " $* " == *" gpg --batch --armor --export "* ]]; then
  printf 'public signing key fixture\\n'
elif [[ " $* " == *"acknowledge-owner-mac-recovery.sh"* ]]; then
  cat >/dev/null
  count=$(cat "$FAKE_ACK_COUNT")
  printf '%s\\n' "$((count + 1))" > "$FAKE_ACK_COUNT"
else
  printf 'unexpected ssh argv: %s\\n' "$*" >&2
  exit 92
fi
`);
    writeExecutable(path.join(fakeBin, 'scp'), `#!/bin/bash
set -euo pipefail
source_path=$2
destination=$3
cp "$FAKE_REMOTE/\${source_path##*/}" "$destination"
count=$(cat "$FAKE_SCP_COUNT")
printf '%s\\n' "$((count + 1))" > "$FAKE_SCP_COUNT"
`);
    writeExecutable(path.join(fakeBin, 'gpg'), `#!/bin/bash
if [[ " $* " == *" --import "* ]]; then
  exit 0
fi
if [[ " $* " == *" --with-colons --fingerprint --list-keys "* ]]; then
  printf 'pub:u:2048:1:0000000000000000:0:0:::::c::::\\n'
  printf 'fpr:::::::::${fingerprint}:\\n'
  exit 0
fi
if [[ " $* " == *" --verify "* ]]; then
  printf '[GNUPG:] VALIDSIG ${fingerprint} 2026-08-16 0 0 4 0 1 10 00\\n'
  exit 0
fi
exit 93
`);
    writeDarwinStatFixture(path.join(fakeBin, 'stat'));

    const invoke = () => spawnSync('bash', [path.join(scripts, 'pull-encrypted-backup.sh')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        FAKE_ACK_COUNT: ackCount,
        FAKE_METADATA: metadata,
        FAKE_REMOTE: remote,
        FAKE_SCP_COUNT: scpCount,
        FAKE_SSH_COUNT: sshCount,
        HOME: project,
        NERYTH_OWNER_OFFSITE_BACKUP_ROOT: target,
        NERYTH_TEST_FIXED_PATH: `${fakeBin}:/usr/bin:/bin`,
        NERYTH_TEST_NODE_BIN: process.execPath,
        PATH: `${fakeBin}:/usr/bin:/bin`,
      },
    });

    fs.writeFileSync(lifecycleFailure, 'refuse\n');
    const refusedLifecycle = invoke();
    assert.notEqual(refusedLifecycle.status, 0);
    assert.equal(fs.readFileSync(sshCount, 'utf8').trim(), '0');
    assert.equal(fs.readFileSync(scpCount, 'utf8').trim(), '0');
    assert.equal(fs.readFileSync(ackCount, 'utf8').trim(), '0');
    assert.equal(fs.existsSync(path.join(target, setId)), false);
    fs.unlinkSync(lifecycleFailure);

    metadataValue.offsite_committed = true;
    fs.writeFileSync(metadata, JSON.stringify(metadataValue));
    const malformedState = invoke();
    assert.notEqual(malformedState.status, 0);
    assert.equal(fs.readFileSync(scpCount, 'utf8').trim(), '0');
    assert.equal(fs.readFileSync(ackCount, 'utf8').trim(), '0');

    metadataValue.offsite_committed = false;
    fs.writeFileSync(metadata, JSON.stringify(metadataValue));
    const first = invoke();
    assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
    assert.equal(fs.readFileSync(scpCount, 'utf8').trim(), '4');
    assert.equal(fs.readFileSync(ackCount, 'utf8').trim(), '1');

    metadataValue.signing_fingerprint = 'C'.repeat(40);
    fs.writeFileSync(metadata, JSON.stringify(metadataValue));
    const wrongAuthority = invoke();
    assert.notEqual(wrongAuthority.status, 0);
    assert.equal(fs.readFileSync(scpCount, 'utf8').trim(), '4');
    metadataValue.signing_fingerprint = fingerprint;

    metadataValue.offsite_committed = true;
    metadataValue.offsite_provider = 'owner-mac-encrypted-pull';
    metadataValue.recovery_ack_body_sha256 = 'd'.repeat(64);
    fs.writeFileSync(metadata, JSON.stringify(metadataValue));
    const repeated = invoke();
    assert.equal(repeated.status, 0, `${repeated.stdout}\n${repeated.stderr}`);
    assert.match(repeated.stdout, /Existing encrypted backup reverified/);
    assert.equal(fs.readFileSync(scpCount, 'utf8').trim(), '4');
    assert.equal(fs.readFileSync(ackCount, 'utf8').trim(), '1');
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('installer ignores hostile PATH and reconciles an exact SIGKILL transaction on retry', (t) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-owner-installer-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const home = path.join(fixture, 'home');
  const scripts = path.join(fixture, 'scripts');
  const libraries = path.join(scripts, 'lib');
  const fakeBin = path.join(fixture, 'hostile-bin');
  const fakeLaunchctl = path.join(fixture, 'launchctl');
  const fakeCatCalled = path.join(fixture, 'fake-cat-called');
  const launchState = path.join(fixture, 'launch-state');
  const launchLog = path.join(fixture, 'launch.log');
  const crashSentinel = path.join(fixture, 'crashed-once');
  const lifecycleFailure = path.join(fixture, 'lifecycle-failure');
  const readinessCalled = path.join(fixture, 'readiness-called');
  const installer = path.join(scripts, 'install-owner-mac-backup-pull.sh');
  const plistDirectory = path.join(home, 'Library', 'LaunchAgents');
  const plist = path.join(plistDirectory, 'com.neryth.owner-backup-pull.plist');
  const installRoot = path.join(home, 'Library', 'Application Support', 'NerythBackupPull');
  const recoveryRoot = path.join(home, 'Library', 'Application Support', 'NerythBackupRecovery');
  const backupRoot = path.join(fs.realpathSync(fixture), 'offsite backups & recovery');
  const fingerprint = 'A'.repeat(40);

  fs.mkdirSync(libraries, { recursive: true, mode: 0o700 });
  fs.mkdirSync(fakeBin, { mode: 0o700 });
  fs.mkdirSync(plistDirectory, { recursive: true, mode: 0o700 });
  const oldPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>com.neryth.owner-backup-pull</string><key>ProgramArguments</key><array><string>/usr/bin/true</string></array></dict></plist>
`;
  fs.writeFileSync(plist, oldPlist, { mode: 0o600 });
  const oldPlistHash = createHash('sha256').update(oldPlist).digest('hex');
  fs.writeFileSync(launchState, 'loaded\n');

  writeExecutable(path.join(scripts, 'pull-encrypted-backup.sh'), `#!/bin/bash
[ "\${NERYTH_OWNER_MAC_COMMISSION_FULL_VERIFY:-}" = true ]
[ "\${NERYTH_OWNER_OFFSITE_BACKUP_ROOT:-}" = ${JSON.stringify(backupRoot)} ]
`);
  fs.writeFileSync(path.join(libraries, 'backup-manifest.sh'), '# fixture\n', { mode: 0o600 });
  fs.writeFileSync(path.join(libraries, 'owner-mac-recovery-contract.cjs'), `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv[2] === 'ensure-local-agent') {
  if (fs.existsSync(${JSON.stringify(lifecycleFailure)})) process.exit(96);
  process.stdout.write('TRUSTED_LOCAL_AGENT_READY\\n');
} else if (process.argv[2] === 'verify-local-readiness') {
  fs.writeFileSync(${JSON.stringify(readinessCalled)}, 'verified\\n');
  process.stdout.write('READY_FOR_REAL_RECOVERY_PROBE\\n');
}
else if (process.argv[2] === 'render-allowed-signer') fs.readFileSync(0);
else process.exit(91);
`, { mode: 0o600 });

  writeExecutable(path.join(fakeBin, 'cat'), `#!/bin/bash
: > "${fakeCatCalled}"
printf '<plist version="1.0"><dict><key>Label</key><string>attacker</string></dict></plist>\\n'
`);
  const fakeStat = path.join(fakeBin, 'stat');
  const fakePlutil = path.join(fakeBin, 'plutil');
  writeDarwinStatFixture(fakeStat);
  writeExecutable(fakePlutil, '#!/bin/bash\nexit 0\n');
  writeExecutable(fakeLaunchctl, `#!/bin/bash
set -euo pipefail
case "\${1:-}" in
  print) [ "$(/bin/cat "$FAKE_LAUNCH_STATE")" = loaded ] ;;
  bootout)
    [ "\${FAKE_BOOTOUT_FAIL:-false}" != true ] || exit 77
    printf 'stopped\\n' > "$FAKE_LAUNCH_STATE"
    ;;
  bootstrap)
    digest=$(/usr/bin/shasum -a 256 "$3"); digest=\${digest%% *}
    printf 'bootstrap:%s\\n' "$digest" >> "$FAKE_LAUNCH_LOG"
    printf 'loaded\\n' > "$FAKE_LAUNCH_STATE"
    if [ "\${FAKE_CRASH_ON_BOOTSTRAP:-false}" = true ] && [ ! -e "$FAKE_CRASH_SENTINEL" ]; then
      : > "$FAKE_CRASH_SENTINEL"
      /bin/kill -9 "$PPID"
      /bin/sleep 1
      exit 99
    fi
    ;;
  *) exit 92 ;;
esac
`);

  const installerFixture = fs.readFileSync(
    path.join(root, 'scripts/install-owner-mac-backup-pull.sh'), 'utf8',
  )
    .replace(
      'if [ "$(/usr/bin/uname -s)" != Darwin ] || [ "$(/usr/bin/id -u)" -eq 0 ]; then',
      'if false; then',
    )
    .replace(
      '[[ "$HOME" =~ ^/Users/[A-Za-z0-9._-]+$ ]] || refuse "Owner Mac HOME path is outside the fixed user contract."',
      ': # fixture HOME is isolated',
    )
    .replace(
      'NODE_BIN=/opt/neryth/owner-mac-recovery/toolchains/v1/bin/node',
      `NODE_BIN=${JSON.stringify(process.execPath)}`,
    )
    .replace(/# Refuse the user-writable Homebrew runtime\.[\s\S]*?^done\n/m, '')
    .replaceAll('/usr/bin/stat -f', `${JSON.stringify(fakeStat)} -f`)
    .replaceAll('/usr/bin/plutil', JSON.stringify(fakePlutil))
    .replaceAll('/bin/launchctl', fakeLaunchctl);
  assert.doesNotMatch(installerFixture, /\/bin\/launchctl/);
  fs.writeFileSync(installer, installerFixture, { mode: 0o700 });

  const invoke = (crash, bootoutFail = false, selectedRoot = backupRoot) => spawnSync('/bin/bash', [
    installer, '--signer-fingerprint', fingerprint,
  ], {
    encoding: 'utf8',
    env: {
      ...process.env,
      FAKE_BOOTOUT_FAIL: bootoutFail ? 'true' : 'false',
      FAKE_CRASH_ON_BOOTSTRAP: crash ? 'true' : 'false',
      FAKE_CRASH_SENTINEL: crashSentinel,
      FAKE_LAUNCH_LOG: launchLog,
      FAKE_LAUNCH_STATE: launchState,
      HOME: home,
      NERYTH_OWNER_OFFSITE_BACKUP_ROOT: selectedRoot,
      PATH: fakeBin,
    },
  });

  fs.writeFileSync(lifecycleFailure, 'refuse\n');
  const refusedLifecycle = invoke(false);
  assert.notEqual(refusedLifecycle.status, 0);
  assert.match(refusedLifecycle.stderr, /agent could not be safely started or attested/);
  assert.equal(fs.readFileSync(plist, 'utf8'), oldPlist);
  assert.equal(fs.readFileSync(launchState, 'utf8').trim(), 'loaded');
  assert.equal(fs.existsSync(launchLog), false);
  assert.equal(fs.existsSync(readinessCalled), false);
  assert.equal(fs.existsSync(path.join(installRoot, 'backup-signing-fingerprint')), false);
  assert.equal(fs.existsSync(path.join(recoveryRoot, 'owner-mac-recovery-ack-ed25519')), false);
  assert.equal(fs.existsSync(path.join(installRoot, '.install.lock')), false);
  fs.unlinkSync(lifecycleFailure);

  const killed = invoke(true);
  assert.equal(killed.signal, 'SIGKILL', `${killed.stdout}\n${killed.stderr}\nstatus=${killed.status}`);
  const transactionJournal = path.join(installRoot, '.install-transaction-v1');
  assert.equal(fs.existsSync(transactionJournal), true);
  assert.equal(fs.existsSync(fakeCatCalled), false, 'hostile PATH cat must never execute');
  assert.equal(fs.readFileSync(launchState, 'utf8').trim(), 'loaded');

  const recoveryArtifacts = [
    transactionJournal,
    plist,
    path.join(installRoot, 'backup-signing-fingerprint'),
    path.join(installRoot, '.backup-signing-fingerprint.pending'),
    path.join(installRoot, '.previous-launch-agent.transaction'),
    path.join(recoveryRoot, 'owner-mac-recovery-ack-ed25519'),
    path.join(recoveryRoot, 'owner-mac-recovery-ack-ed25519.pub'),
    path.join(recoveryRoot, '.owner-mac-recovery-ack-key.pending'),
    path.join(recoveryRoot, '.owner-mac-recovery-ack-key.pending.pub'),
  ];
  const snapshotArtifacts = () => Object.fromEntries(recoveryArtifacts.map((artifact) => {
    if (!fs.existsSync(artifact)) return [artifact, null];
    const stat = fs.lstatSync(artifact);
    return [artifact, {
      mode: stat.mode & 0o777,
      nlink: stat.nlink,
      sha256: createHash('sha256').update(fs.readFileSync(artifact)).digest('hex'),
      size: stat.size,
    }];
  }));
  const beforeFailedFence = snapshotArtifacts();

  const refusedFence = invoke(false, true);
  assert.notEqual(refusedFence.status, 0);
  assert.match(refusedFence.stderr, /could not be fenced during recovery/);
  assert.deepEqual(snapshotArtifacts(), beforeFailedFence,
    'failed LaunchAgent fencing must preserve the journal and every recovery-bound artifact');
  assert.equal(fs.readFileSync(launchState, 'utf8').trim(), 'loaded');

  const recovered = invoke(false);
  assert.equal(recovered.status, 0, `${recovered.stdout}\n${recovered.stderr}`);
  assert.equal(fs.existsSync(path.join(installRoot, '.install-transaction-v1')), false);
  assert.equal(fs.existsSync(path.join(installRoot, '.install.lock')), false);
  assert.equal(fs.existsSync(path.join(installRoot, '.backup-signing-fingerprint.pending')), false);
  assert.equal(fs.existsSync(path.join(recoveryRoot, '.owner-mac-recovery-ack-key.pending')), false);
  assert.equal(fs.existsSync(`${path.join(recoveryRoot, '.owner-mac-recovery-ack-key.pending')}.pub`), false);
  assert.equal(fs.statSync(path.join(installRoot, 'backup-signing-fingerprint')).nlink, 1);
  assert.equal(fs.statSync(path.join(recoveryRoot, 'owner-mac-recovery-ack-ed25519')).nlink, 1);
  const bootstrapHashes = fs.readFileSync(launchLog, 'utf8').trim().split('\n')
    .map((line) => line.split(':')[1]);
  assert.notEqual(bootstrapHashes[0], oldPlistHash,
    'crash fixture must leave the new LaunchAgent loaded before killing the installer');
  assert.equal(bootstrapHashes[1], oldPlistHash, 'retry must first restore the exact prior LaunchAgent');
  assert.notEqual(bootstrapHashes.at(-1), oldPlistHash, 'retry must then activate the immutable new generation');
  assert.ok(fs.readFileSync(plist, 'utf8').includes(
    `<key>NERYTH_OWNER_OFFSITE_BACKUP_ROOT</key><string>${backupRoot.replaceAll('&', '&amp;')}</string>`,
  ), 'scheduled pulls must use the same real backup root as the commissioning probe');
  const rootSymlink = path.join(fixture, 'offsite-link');
  fs.symlinkSync(backupRoot, rootSymlink);
  const stableArtifacts = snapshotArtifacts();
  for (const unsafeRoot of [
    'relative-backups', rootSymlink, `${rootSymlink}/`, `${rootSymlink}/child`,
    `${backupRoot}/.`, `${backupRoot}/../outside`, `${backupRoot}//child`, `${backupRoot}\nextra`,
  ]) {
    const refusedRoot = invoke(false, false, unsafeRoot);
    assert.notEqual(refusedRoot.status, 0);
    assert.match(refusedRoot.stderr, /backup root must be an absolute real directory/);
    assert.deepEqual(snapshotArtifacts(), stableArtifacts,
      'unsafe root rejection must precede changes to installed recovery artifacts');
  }
  assert.equal(fs.existsSync(fakeCatCalled), false);
});
