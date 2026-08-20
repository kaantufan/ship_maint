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
  path.join(root, 'scripts/acknowledge-pulled-backup.sh'),
  'utf8',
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

const sha256 = (filePath) => createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');

test('owner Mac pull binds fixed SSH paths, verifies locally, and acknowledges only after publication', () => {
  assert.match(pullSource, /REMOTE_HOST=neryth/);
  assert.match(pullSource, /REMOTE_PROJECT=\/home\/kaan\/neryth/);
  assert.match(pullSource, /GNUPGHOME="\$GNUPG_HOME" verify_backup_manifest/);
  assert.match(pullSource, /SIGNER_AUTHORITY_PATH/);
  assert.match(pullSource, /Remote signing fingerprint differs from the pinned owner-Mac authority/);
  assert.ok(
    pullSource.indexOf('mv -n -- "$INCOMING_DIR" "$FINAL_DIR"')
      < pullSource.lastIndexOf('acknowledge-pulled-backup.sh'),
  );
  assert.ok(
    pullSource.indexOf('verify_local_backup_set "$FINAL_DIR"')
      < pullSource.indexOf('acknowledge-pulled-backup.sh'),
  );
  assert.match(pullSource, /Existing encrypted backup reverified on the owner Mac/);
  assert.match(pullSource, /OFFSITE_COMMITTED/);
  assert.match(pullSource, /owner-mac-encrypted-pull/);
  assert.doesNotMatch(pullSource, /rclone|B2_BUCKET|delete|purge/i);
  assert.match(describeSource, /verify_backup_manifest/);
  assert.match(acknowledgementSource, /offsite_provider = "owner-mac-encrypted-pull"/);
  assert.match(installerSource, /StartInterval<\/key><integer>1800<\/integer>/);
  assert.match(
    installerSource,
    /<key>PATH<\/key><string>\/opt\/homebrew\/bin:\/usr\/local\/bin:\/usr\/bin:\/bin<\/string>/,
  );
  assert.match(installerSource, /launchctl bootstrap/);
  assert.match(installerSource, /--signer-fingerprint/);
  assert.match(installerSource, /ln "\$SIGNER_AUTHORITY_TEMP" "\$SIGNER_AUTHORITY_PATH"/);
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
    acknowledgementSource.indexOf('publish_offsite_marker "$MARKER_TEMP"')
      < acknowledgementSource.indexOf('mv -f -- "$MARKER_TEMP" "$MARKER_PATH"'),
    'the durable recovery marker must publish before the exact newest-backup marker is committed',
  );
});

test('exact manifest acknowledgement is atomic, idempotent, and rejects hash drift', () => {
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

    const rejected = invoke('d'.repeat(64));
    assert.equal(rejected.status, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(state, 'last-backup.json'))).offsite_committed, false);

    const committed = invoke(manifestHash);
    assert.equal(committed.status, 0, `${committed.stdout}\n${committed.stderr}`);
    const marker = JSON.parse(fs.readFileSync(path.join(state, 'last-backup.json')));
    assert.equal(marker.offsite_committed, true);
    assert.equal(marker.offsite_provider, 'owner-mac-encrypted-pull');
    assert.match(marker.offsite_acknowledged_at, /^\d{4}-\d{2}-\d{2}T/);
    const offsiteMarkerPath = path.join(state, 'last-offsite-backup.json');
    assert.deepEqual(
      JSON.parse(fs.readFileSync(offsiteMarkerPath)),
      marker,
      'the latest committed off-site recovery point must remain durable while a newer backup is pending',
    );
    assert.equal(fs.statSync(offsiteMarkerPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(offsiteMarkerPath).nlink, 1);

    fs.rmSync(offsiteMarkerPath);
    const repeated = invoke(manifestHash);
    assert.equal(repeated.status, 0, `${repeated.stdout}\n${repeated.stderr}`);
    assert.match(repeated.stdout, /already committed/);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(offsiteMarkerPath)),
      marker,
      'an idempotent acknowledgement must repair a missing durable off-site marker',
    );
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
  const signerAuthority = path.join(project, 'Library', 'Application Support',
    'NerythBackupPull', 'backup-signing-fingerprint');

  try {
    for (const directory of [libraries, remote, target, fakeBin]) {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    }
    fs.copyFileSync(
      path.join(root, 'scripts/pull-encrypted-backup.sh'),
      path.join(scripts, 'pull-encrypted-backup.sh'),
    );
    fs.copyFileSync(
      path.join(root, 'scripts/lib/backup-manifest.sh'),
      path.join(libraries, 'backup-manifest.sh'),
    );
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
    fs.mkdirSync(path.dirname(signerAuthority), { recursive: true, mode: 0o700 });
    fs.writeFileSync(signerAuthority, `${fingerprint}\n`, { mode: 0o600 });

    writeExecutable(path.join(fakeBin, 'ssh'), `#!/bin/bash
set -euo pipefail
if [[ " $* " == *"describe-backup-for-pull.sh"* ]]; then
  cat "$FAKE_METADATA"
elif [[ " $* " == *" gpg --batch --armor --export "* ]]; then
  printf 'public signing key fixture\\n'
elif [[ " $* " == *"acknowledge-pulled-backup.sh"* ]]; then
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

    const invoke = () => spawnSync('bash', [path.join(scripts, 'pull-encrypted-backup.sh')], {
      encoding: 'utf8',
      env: {
        ...process.env,
        FAKE_ACK_COUNT: ackCount,
        FAKE_METADATA: metadata,
        FAKE_REMOTE: remote,
        FAKE_SCP_COUNT: scpCount,
        HOME: project,
        NERYTH_OWNER_OFFSITE_BACKUP_ROOT: target,
        PATH: `${fakeBin}:/usr/bin:/bin`,
      },
    });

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
