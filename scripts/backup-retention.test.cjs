#!/usr/bin/env node

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const retentionLibrary = path.join(root, 'scripts/lib/backup-retention.sh');
const b2LifecycleLibrary = path.join(root, 'scripts/lib/b2-lifecycle.sh');
const backupManifestLibrary = path.join(root, 'scripts/lib/backup-manifest.sh');
const backupScript = path.join(root, 'scripts/backup.sh');
const backupSource = fs.readFileSync(backupScript, 'utf8');
const recoveryContract = require('./lib/owner-mac-recovery-contract.cjs');
const restoreOffsiteScript = path.join(root, 'scripts/restore-offsite.sh');
const inheritedBackupLockVerification = `/usr/bin/node "\${SCRIPT_DIR}/lib/owner-mac-recovery-contract.cjs" \\
    verify-inherited-backup-lock >/dev/null`;
const sharedBackupLockBoundary = `if [ "\${NERYTH_BACKUP_LOCK_HELD:-}" != v1 ]; then
    exec /usr/bin/node "\${SCRIPT_DIR}/lib/owner-mac-recovery-contract.cjs" \\
        run-with-backup-lock backup
fi
${inheritedBackupLockVerification}`;

const writeBackupHarnessScript = (file) => {
  assert.ok(backupSource.includes(sharedBackupLockBoundary));
  const harnessSource = backupSource.replace(
    sharedBackupLockBoundary,
    'mkdir -p "${BACKUP_DIR}"\nchmod 700 "${BACKUP_DIR}"\n'
      + 'printf \'READ:test-shared-backup-lock\\n\' >/dev/null',
  );
  assert.ok(harnessSource.includes(inheritedBackupLockVerification));
  fs.writeFileSync(file, harnessSource.replaceAll(
    inheritedBackupLockVerification,
    'printf \'READ:test-shared-backup-lock-reattest\\n\' >/dev/null',
  ), { mode: 0o755 });
};

test('uploads backup uses a stopped-writer-safe one-off volume reader', () => {
  assert.match(
    backupSource,
    /docker compose -f "\$\{COMPOSE_FILE\}" run --rm --no-deps --entrypoint \/bin\/sh backend/,
  );
  assert.doesNotMatch(backupSource, /exec -T backend[\s\\]*\n[\s]*tar czf - \/app\/uploads/);
});

const policyRelevantB2RcloneContractOverrides = [
  ['TYPE', 's3'],
  ['ACCOUNT', 'other-account'],
  ['KEY', 'other-key'],
  ['HARD_DELETE', 'true'],
  ['ENDPOINT', 'https://attacker.invalid'],
  ['DOWNLOAD_URL', 'https://attacker.invalid'],
  ['TEST_MODE', 'force_cap_exceeded'],
  ['VERSIONS', 'true'],
  ['VERSION_AT', '2026-07-01T00:00:00Z'],
  ['LIFECYCLE', '1'],
  ['SSE_CUSTOMER_ALGORITHM', 'AES256'],
  ['SSE_CUSTOMER_KEY', 'other-sse-key'],
  ['SSE_CUSTOMER_KEY_BASE64', 'fixture'],
  ['SSE_CUSTOMER_KEY_MD5', 'fixture'],
  ['DISABLE_CHECKSUM', 'true'],
  ['ENCODING', 'Slash,Del,Ctl,InvalidUtf8,Dot'],
];

const policyRelevantGlobalRcloneContractOverrides = [
  ['DRY_RUN', 'true'],
  ['NO_CHECK_DEST', 'true'],
  ['NO_CHECK_CERTIFICATE', 'true'],
  ['IGNORE_EXISTING', 'true'],
  ['IGNORE_CHECKSUM', 'true'],
  ['IGNORE_SIZE', 'true'],
  ['SIZE_ONLY', 'true'],
  ['FILTER', '- **'],
  ['FILTER_FROM', '/tmp/other-filter'],
  ['INCLUDE', '*.gpg'],
  ['INCLUDE_FROM', '/tmp/other-include'],
  ['EXCLUDE', '*'],
  ['EXCLUDE_FROM', '/tmp/other-exclude'],
  ['EXCLUDE_IF_PRESENT', '.skip-backup'],
  ['FILES_FROM', '/tmp/other-files'],
  ['FILES_FROM_RAW', '/tmp/other-raw-files'],
  ['DELETE_EXCLUDED', 'true'],
  ['MIN_SIZE', '1G'],
  ['MAX_SIZE', '1B'],
  ['MIN_AGE', '1d'],
  ['MAX_AGE', '1s'],
  ['HASH_FILTER', '1/2'],
  ['MAX_DEPTH', '0'],
  ['METADATA_INCLUDE', 'x-test=*'],
  ['METADATA_INCLUDE_FROM', '/tmp/other-metadata-include'],
  ['METADATA_EXCLUDE', '*'],
  ['METADATA_EXCLUDE_FROM', '/tmp/other-metadata-exclude'],
  ['METADATA_FILTER', '- **'],
  ['METADATA_FILTER_FROM', '/tmp/other-metadata-filter'],
  ['COMPARE_DEST', 'b2-backup:other'],
  ['COPY_DEST', 'b2-backup:other'],
  ['BACKUP_DIR', 'b2-backup:other'],
  ['SUFFIX', '.other'],
  ['SUFFIX_KEEP_EXTENSION', 'true'],
  ['UPDATE', 'true'],
  ['NO_UPDATE_MODTIME', 'true'],
  ['NO_UPDATE_DIR_MODTIME', 'true'],
  ['NO_TRAVERSE', 'true'],
  ['IMMUTABLE', 'false'],
  ['INPLACE', 'true'],
  ['INTERACTIVE', 'true'],
  ['OFFLINE', 'true'],
  ['IGNORE_TIMES', 'true'],
  ['FIX_CASE', 'true'],
  ['NAME_TRANSFORM', 'prefix=other'],
  ['NO_UNICODE_NORMALIZATION', 'true'],
  ['REFRESH_TIMES', 'true'],
  ['DISABLE', 'copy'],
  ['DUMP', 'auth'],
  ['DUMP_AUTH', 'true'],
  ['DUMP_HEADERS', 'true'],
  ['DUMP_BODIES', 'true'],
  ['DUMP_REQUESTS', 'true'],
  ['DUMP_RESPONSES', 'true'],
  ['CA_CERT', '/tmp/other-ca.pem'],
  ['CLIENT_CERT', '/tmp/other-client.pem'],
  ['CLIENT_KEY', '/tmp/other-client.key'],
  ['CLIENT_PASS', 'other-client-pass'],
  ['HEADER', 'Authorization: other'],
  ['HEADER_UPLOAD', 'X-Backup-Test: other'],
  ['HEADER_DOWNLOAD', 'X-Backup-Test: other'],
];

const rcloneRemoteEnvironmentNames = (remoteName) => [...new Set([
  remoteName.toUpperCase(),
  remoteName.toUpperCase().replaceAll('-', '_'),
])];

const rcloneContractOverrideScenarios = (remoteName) => [
  { RCLONE_CONFIG: '/tmp/attacker-rclone.conf' },
  ...policyRelevantGlobalRcloneContractOverrides.map(([suffix, value]) => ({
    [`RCLONE_${suffix}`]: value,
  })),
  ...policyRelevantB2RcloneContractOverrides.map(([suffix, value]) => ({
    [`RCLONE_${suffix}`]: value,
  })),
  ...policyRelevantB2RcloneContractOverrides.map(([suffix, value]) => ({
    [`RCLONE_B2_${suffix}`]: value,
  })),
  ...rcloneRemoteEnvironmentNames(remoteName).flatMap((environmentRemote) => [
    ...policyRelevantB2RcloneContractOverrides.map(([suffix, value]) => ({
      [`RCLONE_CONFIG_${environmentRemote}_${suffix}`]: value,
    })),
    { [`RCLONE_CONFIG_${environmentRemote}_GLOBAL_DRY_RUN`]: 'true' },
    { [`RCLONE_CONFIG_${environmentRemote}_OVERRIDE_NO_CHECK_CERTIFICATE`]: 'true' },
    { [`RCLONE_CONFIG_${environmentRemote}_GLOBAL_B2_ENCODING`]: 'Slash,Del,Ctl,InvalidUtf8,Dot' },
  ]),
];

const unrelatedRcloneTuningScenarios = (remoteName) => [
  { RCLONE_STATS: '5s' },
  { RCLONE_BWLIMIT: '10M' },
  { RCLONE_TRANSFERS: '8' },
  { RCLONE_CHECKERS: '8' },
  { RCLONE_B2_CHUNK_SIZE: '128M' },
  { RCLONE_B2_UPLOAD_CONCURRENCY: '8' },
  ...rcloneRemoteEnvironmentNames(remoteName).flatMap((environmentRemote) => [
    { [`RCLONE_CONFIG_${environmentRemote}_CHUNK_SIZE`]: '128M' },
    { [`RCLONE_CONFIG_${environmentRemote}_UPLOAD_CONCURRENCY`]: '8' },
  ]),
];

const fileNamesForSet = (setId) => [
  `db_${setId}.dump`,
  `db_${setId}.dump.gpg`,
  `uploads_${setId}.tar.gz`,
  `uploads_${setId}.tar.gz.gpg`,
  `backup_${setId}.manifest.json`,
  `backup_${setId}.manifest.json.asc`,
];

const createBackupSet = (directory, setId) => {
  for (const fileName of fileNamesForSet(setId)) {
    fs.writeFileSync(path.join(directory, fileName), `${setId}\n`);
  }
};

const listFiles = (directory) => fs.readdirSync(directory).sort();

const writeExecutable = (filePath, contents) => {
  fs.writeFileSync(filePath, contents, { mode: 0o755 });
};

const createBackupHarness = (prefix) => {
  const projectDirectory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const scriptsDirectory = path.join(projectDirectory, 'scripts');
  const libraryDirectory = path.join(scriptsDirectory, 'lib');
  const fakeBinDirectory = path.join(projectDirectory, 'fake-bin');
  const harnessBackupScript = path.join(scriptsDirectory, 'backup.sh');

  fs.mkdirSync(libraryDirectory, { recursive: true });
  fs.mkdirSync(fakeBinDirectory, { recursive: true });
  writeBackupHarnessScript(harnessBackupScript);
  fs.copyFileSync(retentionLibrary, path.join(libraryDirectory, 'backup-retention.sh'));
  fs.copyFileSync(b2LifecycleLibrary, path.join(libraryDirectory, 'b2-lifecycle.sh'));
  fs.copyFileSync(backupManifestLibrary, path.join(libraryDirectory, 'backup-manifest.sh'));

  return { projectDirectory, fakeBinDirectory, harnessBackupScript };
};

const installSuccessfulLocalBackupCommands = (fakeBinDirectory, dockerMarker = '') => {
  writeExecutable(path.join(fakeBinDirectory, 'flock'), '#!/bin/bash\nexit 0\n');
  writeExecutable(path.join(fakeBinDirectory, 'docker'), `#!/bin/bash
${dockerMarker ? `touch "${dockerMarker}"` : ':'}
case " $* " in
  *" pg_restore --list "*) cat >/dev/null ;;
  *" pg_dump "*) printf 'database dump\\n' ;;
  *" tar czf - /app/uploads "*) /usr/bin/tar -czf - --files-from /dev/null ;;
  *) exit 24 ;;
esac
`);
};

const installFakeBackupGpg = (fakeBinDirectory, fingerprint = 'A'.repeat(40)) => {
  const encryptionSubkeyFingerprint = 'D'.repeat(40);
  writeExecutable(path.join(fakeBinDirectory, 'gpg'), `#!/bin/bash
set -euo pipefail
case " $* " in
  *" --with-colons "*" --list-secret-keys "*)
    printf 'sec:u:2048:1:0000000000000000:0:0:::::::\\n'
    printf 'fpr:::::::::${fingerprint}:\\n'
    ;;
  *" --with-colons "*" --list-keys "*)
    printf 'pub:u:2048:1:0000000000000000:0:0:::::c::::\\n'
    printf 'fpr:::::::::${fingerprint}:\\n'
    printf 'sub:u:2048:1:1111111111111111:0:0:::::e::::\\n'
    printf 'fpr:::::::::${encryptionSubkeyFingerprint}:\\n'
    ;;
  *" --list-secret-keys "*|*" --list-keys "*)
    exit 0
    ;;
  *" --encrypt "*)
    output=''
    input=''
    while [ "$#" -gt 0 ]; do
      case "$1" in
        -o) output="$2"; shift 2 ;;
        -r) shift 2 ;;
        --encrypt) shift ;;
        --batch|--yes|--trust-model|always) shift ;;
        *) input="$1"; shift ;;
      esac
    done
    cp "$input" "$output"
    ;;
  *" --detach-sign "*)
    output=''
    while [ "$#" -gt 0 ]; do
      if [ "$1" = '--output' ]; then output="$2"; shift 2; else shift; fi
    done
    printf '%s\\n' '-----BEGIN PGP SIGNATURE-----' 'fixture' '-----END PGP SIGNATURE-----' > "$output"
    ;;
  *) exit 93 ;;
esac
`);
};

const runRetentionShell = (command, environment = {}) => spawnSync(
  'bash',
  ['-c', `source "$RETENTION_LIBRARY"; ${command}`],
  {
    encoding: 'utf8',
    env: {
      ...process.env,
      ...environment,
      RETENTION_LIBRARY: retentionLibrary,
    },
  },
);

test('prunes backup kinds independently while preserving complete retained sets', () => {
  const fixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-backup-retention-'));

  try {
    const predeploySets = [
      'predeploy_20260701_010101',
      'predeploy_20260702_010101',
      'predeploy_20260703_010101',
      'predeploy_20260704_010101',
      'predeploy_20260705_010101',
    ];
    const scheduledSets = [
      'scheduled_20260701_020202',
      'scheduled_20260702_020202',
      'scheduled_20260703_020202',
      'scheduled_20260704_020202',
    ];
    const legacySets = [
      '20260701_030303',
      '20260702_030303',
      '20260703_030303',
    ];
    const incompleteScheduledSet = 'scheduled_20260705_020202';
    const incompleteDatabaseArchive = `db_${incompleteScheduledSet}.dump`;
    const unrelatedArchive = 'pre-v76_20260630_235959.tar.gz';

    for (const setId of [...predeploySets, ...scheduledSets, ...legacySets]) {
      createBackupSet(fixtureDirectory, setId);
    }
    fs.writeFileSync(path.join(fixtureDirectory, incompleteDatabaseArchive), 'incomplete\n');
    fs.writeFileSync(path.join(fixtureDirectory, unrelatedArchive), 'unrelated\n');

    execFileSync(
      'bash',
      [
        '-c',
        'source "$RETENTION_LIBRARY"; prune_local_backup_sets "$FIXTURE_DIR" 30 2 3 1',
      ],
      {
        env: {
          ...process.env,
          FIXTURE_DIR: fixtureDirectory,
          RETENTION_LIBRARY: retentionLibrary,
        },
        stdio: 'pipe',
      },
    );

    const retainedSetIds = [
      ...predeploySets.slice(-3),
      ...scheduledSets.slice(-2),
      ...legacySets.slice(-1),
    ];
    const expectedFiles = [
      ...retainedSetIds.flatMap(fileNamesForSet),
      incompleteDatabaseArchive,
      unrelatedArchive,
    ].sort();

    assert.deepEqual(listFiles(fixtureDirectory), expectedFiles);

    for (const setId of retainedSetIds) {
      for (const fileName of fileNamesForSet(setId)) {
        assert.equal(fs.existsSync(path.join(fixtureDirectory, fileName)), true);
      }
    }

    const deletedSetIds = [
      ...predeploySets.slice(0, -3),
      ...scheduledSets.slice(0, -2),
      ...legacySets.slice(0, -1),
    ];
    for (const setId of deletedSetIds) {
      for (const fileName of fileNamesForSet(setId)) {
        assert.equal(fs.existsSync(path.join(fixtureDirectory, fileName)), false);
      }
    }
  } finally {
    fs.rmSync(fixtureDirectory, { force: true, recursive: true });
  }
});

test('failed uploads-stage creation removes temporary and finalized partial set files', () => {
  const projectDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-backup-creation-'));
  const scriptsDirectory = path.join(projectDirectory, 'scripts');
  const libraryDirectory = path.join(scriptsDirectory, 'lib');
  const fakeBinDirectory = path.join(projectDirectory, 'fake-bin');
  const harnessBackupScript = path.join(scriptsDirectory, 'backup.sh');

  try {
    const fingerprint = 'A'.repeat(40);
    fs.mkdirSync(libraryDirectory, { recursive: true });
    fs.mkdirSync(fakeBinDirectory, { recursive: true });
    writeBackupHarnessScript(harnessBackupScript);
    fs.copyFileSync(retentionLibrary, path.join(libraryDirectory, 'backup-retention.sh'));
    fs.copyFileSync(b2LifecycleLibrary, path.join(libraryDirectory, 'b2-lifecycle.sh'));
    fs.copyFileSync(backupManifestLibrary, path.join(libraryDirectory, 'backup-manifest.sh'));

    writeExecutable(path.join(fakeBinDirectory, 'flock'), '#!/bin/bash\nexit 0\n');
    installFakeBackupGpg(fakeBinDirectory, fingerprint);
    writeExecutable(path.join(fakeBinDirectory, 'docker'), `#!/bin/bash
case " $* " in
  *" pg_restore --list "*) cat >/dev/null ;;
  *" pg_dump "*) printf 'database dump\\n' ;;
  *" tar czf - /app/uploads "*) printf 'partial uploads\\n'; exit 23 ;;
  *) exit 24 ;;
esac
`);

    const result = spawnSync('bash', [harnessBackupScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        BACKUP_KIND: 'scheduled',
        BACKUP_GPG_RECIPIENT: fingerprint,
        BACKUP_SIGNING_FINGERPRINT: fingerprint,
        B2_BUCKET: '',
        PATH: `${fakeBinDirectory}:${process.env.PATH}`,
      },
    });

    assert.equal(result.status, 23, `${result.stdout}\n${result.stderr}`);
    const backupFiles = listFiles(path.join(projectDirectory, 'backups'))
      .filter((fileName) => fileName !== '.backup.lock');
    assert.deepEqual(backupFiles, []);
  } finally {
    fs.rmSync(projectDirectory, { force: true, recursive: true });
  }
});

test('local-only backup rejects missing cryptographic identities before plaintext creation', () => {
  const harness = createBackupHarness('neryth-backup-local-fail-closed-');
  const dockerMarker = path.join(harness.projectDirectory, 'docker-was-called');

  try {
    installSuccessfulLocalBackupCommands(harness.fakeBinDirectory, dockerMarker);
    const result = spawnSync('bash', [harness.harnessBackupScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        BACKUP_GPG_RECIPIENT: '',
        BACKUP_SIGNING_FINGERPRINT: '',
        B2_BUCKET: '',
        PATH: `${harness.fakeBinDirectory}:${process.env.PATH}`,
      },
    });

    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /BACKUP_GPG_RECIPIENT must be a pinned full GPG fingerprint/);
    assert.equal(fs.existsSync(dockerMarker), false);
    const backupFiles = listFiles(path.join(harness.projectDirectory, 'backups'))
      .filter((fileName) => fileName !== '.backup.lock');
    assert.deepEqual(backupFiles, []);
  } finally {
    fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
  }
});

test('production backup rejects a missing B2 bucket before any local backup work', () => {
  const harness = createBackupHarness('neryth-backup-production-offsite-required-');
  const dockerMarker = path.join(harness.projectDirectory, 'docker-was-called');
  const rcloneMarker = path.join(harness.projectDirectory, 'rclone-was-called');

  try {
    installSuccessfulLocalBackupCommands(harness.fakeBinDirectory, dockerMarker);
    writeExecutable(
      path.join(harness.fakeBinDirectory, 'rclone'),
      `#!/bin/bash\ntouch "${rcloneMarker}"\nexit 97\n`,
    );
    const result = spawnSync('bash', [harness.harnessBackupScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'production',
        BACKUP_OFFSITE_MODE: 'b2',
        B2_BUCKET: '',
        S3_ACCESS_KEY_ID: 'application-storage-key-id',
        PATH: `${harness.fakeBinDirectory}:${process.env.PATH}`,
      },
    });

    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.match(`${result.stdout}${result.stderr}`, /B2_BUCKET is required for b2 production backups/);
    assert.equal(fs.existsSync(dockerMarker), false);
    assert.equal(fs.existsSync(rcloneMarker), false);
    assert.equal(fs.existsSync(path.join(harness.projectDirectory, 'backups')), false);

    const missingApplicationIdentity = spawnSync('bash', [harness.harnessBackupScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'production',
        BACKUP_OFFSITE_MODE: 'b2',
        B2_BUCKET: 'configured-private-bucket',
        S3_ACCESS_KEY_ID: '',
        PATH: `${harness.fakeBinDirectory}:${process.env.PATH}`,
      },
    });
    assert.equal(missingApplicationIdentity.status, 1);
    assert.match(
      `${missingApplicationIdentity.stdout}${missingApplicationIdentity.stderr}`,
      /S3_ACCESS_KEY_ID is required to prove production backup credential isolation/,
    );
    assert.equal(fs.existsSync(dockerMarker), false);
    assert.equal(fs.existsSync(rcloneMarker), false);
    assert.equal(fs.existsSync(path.join(harness.projectDirectory, 'backups')), false);
  } finally {
    fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
  }
});

test('owner Mac mode remains production-bound without relying on host NODE_ENV', () => {
  const harness = createBackupHarness('neryth-backup-owner-mac-');
  const dockerMarker = path.join(harness.projectDirectory, 'docker-was-called');
  const rcloneMarker = path.join(harness.projectDirectory, 'rclone-was-called');
  const fingerprint = 'A'.repeat(40);
  const sourceSha = 'c'.repeat(40);
  const candidateSha = 'f'.repeat(40);
  const stateDirectory = path.join(harness.projectDirectory, '.local/state/neryth');

  try {
    fs.mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(stateDirectory, 'deployed-sha'), `${sourceSha}\n`, { mode: 0o600 });
    installSuccessfulLocalBackupCommands(harness.fakeBinDirectory, dockerMarker);
    installFakeBackupGpg(harness.fakeBinDirectory, fingerprint);
    writeExecutable(path.join(harness.fakeBinDirectory, 'git'), `#!/bin/bash\nprintf '%s\\n' '${candidateSha}'\n`);
    writeExecutable(path.join(harness.fakeBinDirectory, 'rclone'), `#!/bin/bash\ntouch "${rcloneMarker}"\nexit 97\n`);

    const result = spawnSync('bash', [harness.harnessBackupScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: harness.projectDirectory,
        NODE_ENV: '',
        BACKUP_OFFSITE_MODE: 'owner-mac-pull',
        BACKUP_GPG_RECIPIENT: fingerprint,
        BACKUP_SIGNING_FINGERPRINT: fingerprint,
        B2_BUCKET: 'configured-private-bucket',
        PATH: `${harness.fakeBinDirectory}:${process.env.PATH}`,
      },
    });

    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.equal(fs.existsSync(dockerMarker), true);
    assert.equal(fs.existsSync(rcloneMarker), false);
    assert.match(result.stdout, /ready for the owner Mac pull/);
    const markerPath = path.join(harness.projectDirectory, '.local/state/neryth/last-backup.json');
    const markerBytes = fs.readFileSync(markerPath);
    const marker = JSON.parse(markerBytes);
    assert.deepEqual(markerBytes, recoveryContract.canonicalBytes(marker));
    assert.deepEqual({
      version: marker.version,
      offsiteCommitted: marker.offsite_committed,
      offsiteProvider: marker.offsite_provider,
      sourceSha: marker.source_sha,
      signingFingerprint: marker.signing_fingerprint,
    }, {
      version: 2,
      offsiteCommitted: false,
      offsiteProvider: 'owner-mac-pull-pending',
      sourceSha,
      signingFingerprint: fingerprint,
    });
  } finally {
    fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
  }
});

test('scheduled backup skips before storage work while a deploy owns the shared lock', () => {
  const harness = createBackupHarness('neryth-backup-deploy-lock-');
  const dockerMarker = path.join(harness.projectDirectory, 'docker-was-called');

  try {
    installSuccessfulLocalBackupCommands(harness.fakeBinDirectory, dockerMarker);
    writeExecutable(path.join(harness.fakeBinDirectory, 'flock'), '#!/bin/bash\nexit 1\n');
    const result = spawnSync('bash', [harness.harnessBackupScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        BACKUP_KIND: 'scheduled',
        PATH: `${harness.fakeBinDirectory}:${process.env.PATH}`,
      },
    });

    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /Scheduled backup skipped because a Neryth deploy is active/);
    assert.equal(fs.existsSync(dockerMarker), false);
    assert.deepEqual(fs.readdirSync(path.join(harness.projectDirectory, 'backups')), []);
  } finally {
    fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
  }
});

test('explicit predeploy source binds the durable deployed marker before backup work', () => {
  const harness = createBackupHarness('neryth-backup-deployed-source-');
  const dockerMarker = path.join(harness.projectDirectory, 'docker-was-called');
  const stateDirectory = path.join(harness.projectDirectory, 'state');
  const runningSha = 'd'.repeat(40);
  const candidateSha = 'e'.repeat(40);
  const fingerprint = 'A'.repeat(40);

  try {
    fs.mkdirSync(stateDirectory, { mode: 0o700 });
    fs.writeFileSync(path.join(stateDirectory, 'deployed-sha'), `${runningSha}\n`, { mode: 0o600 });
    installSuccessfulLocalBackupCommands(harness.fakeBinDirectory, dockerMarker);
    installFakeBackupGpg(harness.fakeBinDirectory, fingerprint);
    writeExecutable(path.join(harness.fakeBinDirectory, 'git'), `#!/bin/bash\nprintf '%s\\n' '${candidateSha}'\n`);

    const baseEnvironment = {
      ...process.env,
      HOME: harness.projectDirectory,
      NERYTH_STATE_DIR: stateDirectory,
      NODE_ENV: 'production',
      BACKUP_OFFSITE_MODE: 'owner-mac-pull',
      BACKUP_GPG_RECIPIENT: fingerprint,
      BACKUP_SIGNING_FINGERPRINT: fingerprint,
      PATH: `${harness.fakeBinDirectory}:${process.env.PATH}`,
    };
    const rejected = spawnSync('bash', [harness.harnessBackupScript], {
      encoding: 'utf8',
      env: { ...baseEnvironment, BACKUP_SOURCE_RELEASE_SHA: candidateSha },
    });
    assert.equal(rejected.status, 1);
    assert.match(`${rejected.stdout}${rejected.stderr}`, /does not match the deployed release/);
    assert.equal(fs.existsSync(dockerMarker), false, 'source mismatch must fail before Docker or plaintext work');

    const accepted = spawnSync('bash', [harness.harnessBackupScript], {
      encoding: 'utf8',
      env: { ...baseEnvironment, BACKUP_SOURCE_RELEASE_SHA: runningSha },
    });
    assert.equal(accepted.status, 0, `${accepted.stdout}\n${accepted.stderr}`);
    const marker = JSON.parse(fs.readFileSync(path.join(stateDirectory, 'last-backup.json'), 'utf8'));
    assert.equal(marker.source_sha, runningSha);
  } finally {
    fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
  }
});

test('read-only provider entrypoint verifies live policy and rejects application-key reuse', () => {
  const harness = createBackupHarness('neryth-backup-provider-verify-');
  const configFile = path.join(harness.projectDirectory, 'rclone.conf');
  const authorizationFile = path.join(harness.projectDirectory, 'authorization.json');
  const responseFile = path.join(harness.projectDirectory, 'bucket-response.json');
  const providerReadMarker = path.join(harness.projectDirectory, 'provider-read');
  const providerMutationMarker = path.join(harness.projectDirectory, 'provider-mutation');
  const dockerMarker = path.join(harness.projectDirectory, 'docker-was-called');

  try {
    fs.writeFileSync(configFile, [
      '[b2-backup]',
      'type = b2',
      'account = backup-key-id',
      'key = backup-application-key',
      'hard_delete = false',
      '',
    ].join('\n'));
    fs.writeFileSync(authorizationFile, JSON.stringify({
      accountId: 'backup-account-id',
      authorizationToken: 'backup-authorization-token',
      apiInfo: {
        storageApi: {
          apiUrl: 'https://api001.backblazeb2.com',
          allowed: {
            buckets: [{ id: 'bucket-id', name: 'configured-private-bucket' }],
            capabilities: [
              'listBuckets', 'listFiles', 'readFiles', 'writeFiles',
              'readBucketRetentions', 'readBucketEncryption',
            ],
            namePrefix: null,
          },
        },
      },
    }));
    fs.writeFileSync(responseFile, JSON.stringify({
      buckets: [{
        bucketName: 'configured-private-bucket',
        bucketType: 'allPrivate',
        defaultServerSideEncryption: {
          isClientAuthorizedToRead: true,
          value: { mode: 'SSE-B2', algorithm: 'AES256' },
        },
        fileLockConfiguration: {
          isClientAuthorizedToRead: true,
          value: {
            isFileLockEnabled: true,
            defaultRetention: { mode: 'governance', period: { duration: 90, unit: 'days' } },
          },
        },
        lifecycleRules: ['db/', 'uploads/', 'manifests/'].map((fileNamePrefix) => ({
          fileNamePrefix,
          daysFromUploadingToHiding: 90,
          daysFromHidingToDeleting: 30,
        })),
      }],
    }));
    writeExecutable(path.join(harness.fakeBinDirectory, 'docker'), `#!/bin/bash\ntouch "${dockerMarker}"\nexit 97\n`);
    writeExecutable(path.join(harness.fakeBinDirectory, 'rclone'), `#!/bin/bash
set -euo pipefail
if [ "\${1:-}" = --config ]; then shift 2; fi
if [ "\${1:-}" = config ] && [ "\${2:-}" = show ]; then
  cat "$B2_RCLONE_CONFIG_FILE"
  exit 0
fi
touch "${providerMutationMarker}"
exit 97
`);
    writeExecutable(path.join(harness.fakeBinDirectory, 'curl'), `#!/bin/bash
set -euo pipefail
output=''
url=''
shift
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) output="$2"; shift 2; continue ;;
    http*) url="$1" ;;
  esac
  shift
done
touch "${providerReadMarker}"
case "$url" in
  */b2_authorize_account) cp "$B2_AUTHORIZATION_FILE" "$output" ;;
  */b2_list_buckets) cp "$B2_RESPONSE_FILE" "$output" ;;
  *) exit 98 ;;
esac
printf '200'
`);

    const baseEnvironment = {
      ...process.env,
      NODE_ENV: 'production',
      B2_BUCKET: 'configured-private-bucket',
      B2_REMOTE_RETAIN_DAYS: '90',
      B2_HIDDEN_VERSION_GRACE_DAYS: '30',
      B2_RCLONE_CONFIG_FILE: configFile,
      B2_AUTHORIZATION_FILE: authorizationFile,
      B2_RESPONSE_FILE: responseFile,
      PATH: `${harness.fakeBinDirectory}:${process.env.PATH}`,
    };
    const verified = spawnSync('bash', [harness.harnessBackupScript, '--verify-provider'], {
      encoding: 'utf8',
      env: { ...baseEnvironment, S3_ACCESS_KEY_ID: 'application-storage-key-id' },
    });
    assert.equal(verified.status, 0, `${verified.stdout}\n${verified.stderr}`);
    assert.match(verified.stdout, /Read-only B2 backup provider contract verified/);
    assert.equal(fs.existsSync(providerReadMarker), true);
    assert.equal(fs.existsSync(providerMutationMarker), false);
    assert.equal(fs.existsSync(dockerMarker), false);
    assert.equal(fs.existsSync(path.join(harness.projectDirectory, 'backups')), false);
    assert.doesNotMatch(
      `${verified.stdout}${verified.stderr}`,
      /backup-key-id|backup-application-key|application-storage-key-id|backup-authorization-token/,
    );

    fs.rmSync(providerReadMarker, { force: true });
    const reused = spawnSync('bash', [harness.harnessBackupScript, '--verify-provider'], {
      encoding: 'utf8',
      env: { ...baseEnvironment, S3_ACCESS_KEY_ID: 'backup-key-id' },
    });
    assert.equal(reused.status, 1, `${reused.stdout}\n${reused.stderr}`);
    assert.match(
      `${reused.stdout}${reused.stderr}`,
      /backup credential must differ from the application storage credential/i,
    );
    assert.equal(fs.existsSync(providerReadMarker), false);
    assert.equal(fs.existsSync(providerMutationMarker), false);
    assert.equal(fs.existsSync(dockerMarker), false);
    assert.doesNotMatch(`${reused.stdout}${reused.stderr}`, /backup-key-id/);
  } finally {
    fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
  }
});

test('requires positive integer retention settings', () => {
  for (const invalidValue of ['', '0', '-1', '1.5', 'seven']) {
    const result = runRetentionShell(
      'require_positive_integer TEST_SETTING "$TEST_VALUE"',
      { TEST_VALUE: invalidValue },
    );

    assert.equal(result.status, 2, `expected ${JSON.stringify(invalidValue)} to be rejected`);
    assert.match(result.stderr, /TEST_SETTING must be a positive integer/);
  }

  const validResult = runRetentionShell('require_positive_integer TEST_SETTING 7');
  assert.equal(validResult.status, 0, validResult.stderr);
});

test('backup entrypoint rejects unknown kinds and invalid bounded settings before doing work', () => {
  const harness = createBackupHarness('neryth-backup-entrypoint-');

  try {
    const invalidKind = spawnSync('bash', [harness.harnessBackupScript], {
      encoding: 'utf8',
      env: { ...process.env, BACKUP_KIND: 'manual' },
    });
    assert.equal(invalidKind.status, 2);
    assert.match(`${invalidKind.stdout}${invalidKind.stderr}`, /BACKUP_KIND must be scheduled or predeploy/);

    const invalidMaximum = spawnSync('bash', [harness.harnessBackupScript], {
      encoding: 'utf8',
      env: { ...process.env, BACKUP_KIND: 'scheduled', BACKUP_SCHEDULED_MAX_SETS: '0' },
    });
    assert.equal(invalidMaximum.status, 2);
    assert.match(invalidMaximum.stderr, /BACKUP_SCHEDULED_MAX_SETS must be a positive integer/);

    const unsafeHiddenGrace = spawnSync('bash', [harness.harnessBackupScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        B2_BUCKET: 'configured-private-bucket',
        B2_REMOTE_RETAIN_DAYS: '90',
        B2_HIDDEN_VERSION_GRACE_DAYS: '1',
      },
    });
    assert.equal(unsafeHiddenGrace.status, 2);
    assert.match(unsafeHiddenGrace.stdout, /B2_HIDDEN_VERSION_GRACE_DAYS must be at least 7/);
  } finally {
    fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
  }
});

test('configured off-site backup rejects missing encryption identity before plaintext creation', () => {
  const harness = createBackupHarness('neryth-backup-offsite-fail-closed-');
  const dockerMarker = path.join(harness.projectDirectory, 'docker-was-called');
  const rcloneMarker = path.join(harness.projectDirectory, 'rclone-was-called');

  try {
    installSuccessfulLocalBackupCommands(harness.fakeBinDirectory, dockerMarker);
    writeExecutable(path.join(harness.fakeBinDirectory, 'rclone'), `#!/bin/bash\ntouch "${rcloneMarker}"\nexit 97\n`);

    const result = spawnSync('bash', [harness.harnessBackupScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        BACKUP_GPG_RECIPIENT: '',
        B2_BUCKET: 'configured-private-bucket',
        PATH: `${harness.fakeBinDirectory}:${process.env.PATH}`,
      },
    });

    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /BACKUP_GPG_RECIPIENT must be a pinned full GPG fingerprint/);
    assert.equal(fs.existsSync(dockerMarker), false);
    assert.equal(fs.existsSync(rcloneMarker), false);
    const backupFiles = listFiles(path.join(harness.projectDirectory, 'backups'))
      .filter((fileName) => fileName !== '.backup.lock');
    assert.deepEqual(backupFiles, []);
  } finally {
    fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
  }
});

test('configured off-site backup rejects mutable or abbreviated GPG recipient identifiers', () => {
  for (const recipient of ['backup@example.invalid', 'DEADBEEF', '0123456789ABCDEF']) {
    const harness = createBackupHarness('neryth-backup-invalid-recipient-');
    const rcloneMarker = path.join(harness.projectDirectory, 'rclone-was-called');
    try {
      installSuccessfulLocalBackupCommands(harness.fakeBinDirectory);
      writeExecutable(path.join(harness.fakeBinDirectory, 'rclone'), `#!/bin/bash\ntouch "${rcloneMarker}"\nexit 97\n`);
      const result = spawnSync('bash', [harness.harnessBackupScript], {
        encoding: 'utf8',
        env: {
          ...process.env,
          BACKUP_GPG_RECIPIENT: recipient,
          B2_BUCKET: 'configured-private-bucket',
          PATH: `${harness.fakeBinDirectory}:${process.env.PATH}`,
        },
      });

      assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
      assert.match(result.stdout, /must be a pinned full GPG fingerprint/);
      assert.equal(fs.existsSync(rcloneMarker), false);
    } finally {
      fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
    }
  }
});

test('configured off-site backup rejects every effective rclone contract override before provider transfer', () => {
  const fingerprint = 'A'.repeat(40);

  for (const environment of rcloneContractOverrideScenarios('b2-backup')) {
    const harness = createBackupHarness('neryth-backup-rclone-override-');
    const rcloneMarker = path.join(harness.projectDirectory, 'rclone-was-called');
    try {
      installSuccessfulLocalBackupCommands(harness.fakeBinDirectory);
      installFakeBackupGpg(harness.fakeBinDirectory, fingerprint);
      writeExecutable(
        path.join(harness.fakeBinDirectory, 'rclone'),
        `#!/bin/bash\ntouch "${rcloneMarker}"\nexit 97\n`,
      );

      const result = spawnSync('bash', [harness.harnessBackupScript], {
        encoding: 'utf8',
        env: {
          ...process.env,
          ...environment,
          BACKUP_GPG_RECIPIENT: fingerprint,
          BACKUP_SIGNING_FINGERPRINT: fingerprint,
          B2_BUCKET: 'configured-private-bucket',
          PATH: `${harness.fakeBinDirectory}:${process.env.PATH}`,
        },
      });

      assert.equal(result.status, 1, `${JSON.stringify(environment)}\n${result.stdout}\n${result.stderr}`);
      assert.match(`${result.stdout}${result.stderr}`, /rclone environment override/i);
      assert.equal(fs.existsSync(rcloneMarker), false, JSON.stringify(environment));
    } finally {
      fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
    }
  }
});

test('rclone contract guard permits unrelated global, B2, and named-remote tuning knobs', () => {
  for (const environment of unrelatedRcloneTuningScenarios('b2-backup')) {
    const result = spawnSync(
      'bash',
      ['-c', 'source "$B2_LIFECYCLE_LIBRARY"; require_safe_b2_rclone_environment b2-backup'],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          ...environment,
          B2_LIFECYCLE_LIBRARY: b2LifecycleLibrary,
        },
      },
    );

    assert.equal(result.status, 0, `${JSON.stringify(environment)}\n${result.stdout}\n${result.stderr}`);
  }
});

test('configured off-site backup permits unrelated rclone tuning before provider inspection', () => {
  const fingerprint = 'A'.repeat(40);

  for (const environment of unrelatedRcloneTuningScenarios('b2-backup')) {
    const harness = createBackupHarness('neryth-backup-rclone-tuning-');
    const rcloneMarker = path.join(harness.projectDirectory, 'rclone-was-called');
    try {
      installSuccessfulLocalBackupCommands(harness.fakeBinDirectory);
      installFakeBackupGpg(harness.fakeBinDirectory, fingerprint);
      writeExecutable(
        path.join(harness.fakeBinDirectory, 'rclone'),
        `#!/bin/bash\ntouch "${rcloneMarker}"\nexit 97\n`,
      );

      const result = spawnSync('bash', [harness.harnessBackupScript], {
        encoding: 'utf8',
        env: {
          ...process.env,
          ...environment,
          BACKUP_GPG_RECIPIENT: fingerprint,
          BACKUP_SIGNING_FINGERPRINT: fingerprint,
          B2_BUCKET: 'configured-private-bucket',
          PATH: `${harness.fakeBinDirectory}:${process.env.PATH}`,
        },
      });

      assert.equal(result.status, 1, `${JSON.stringify(environment)}\n${result.stdout}\n${result.stderr}`);
      assert.equal(fs.existsSync(rcloneMarker), true, JSON.stringify(environment));
      assert.doesNotMatch(`${result.stdout}${result.stderr}`, /rclone environment override/i);
    } finally {
      fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
    }
  }
});

test('provider policy failure keeps one encrypted signed local set and still applies bounded retention', () => {
  const harness = createBackupHarness('neryth-backup-provider-failure-');
  const backupDirectory = path.join(harness.projectDirectory, 'backups');
  const fingerprint = 'A'.repeat(40);
  const dockerMarker = path.join(harness.projectDirectory, 'docker-was-called');

  try {
    fs.mkdirSync(backupDirectory, { recursive: true });
    for (const oldSetId of ['scheduled_20260101_010101', 'scheduled_20260102_010101']) {
      for (const fileName of [
        `db_${oldSetId}.dump.gpg`,
        `uploads_${oldSetId}.tar.gz.gpg`,
        `backup_${oldSetId}.manifest.json`,
        `backup_${oldSetId}.manifest.json.asc`,
      ]) {
        fs.writeFileSync(path.join(backupDirectory, fileName), `${oldSetId}\n`, { mode: 0o600 });
      }
    }

    installSuccessfulLocalBackupCommands(harness.fakeBinDirectory, dockerMarker);
    installFakeBackupGpg(harness.fakeBinDirectory, fingerprint);
    writeExecutable(path.join(harness.fakeBinDirectory, 'rclone'), `#!/bin/bash
if [ "$1" = config ] && [ "$2" = show ]; then
  printf '[b2-backup]\\ntype = s3\\nprovider = Other\\n'
  exit 0
fi
exit 94
`);

    const result = spawnSync('bash', [harness.harnessBackupScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        BACKUP_GPG_RECIPIENT: fingerprint,
        BACKUP_SIGNING_FINGERPRINT: fingerprint,
        BACKUP_SCHEDULED_MAX_SETS: '1',
        B2_BUCKET: 'configured-private-bucket',
        PATH: `${harness.fakeBinDirectory}:${process.env.PATH}`,
      },
    });

    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /Off-site upload refused: immutable provider policy is not verified/);
    assert.equal(fs.existsSync(dockerMarker), true);
    const files = listFiles(backupDirectory).filter((fileName) => !fileName.startsWith('.'));
    assert.equal(files.filter((fileName) => /^db_scheduled_.*\.dump\.gpg$/.test(fileName)).length, 1);
    assert.equal(files.filter((fileName) => /^uploads_scheduled_.*\.tar\.gz\.gpg$/.test(fileName)).length, 1);
    assert.equal(files.filter((fileName) => /^backup_scheduled_.*\.manifest\.json$/.test(fileName)).length, 1);
    assert.equal(files.filter((fileName) => /^backup_scheduled_.*\.manifest\.json\.asc$/.test(fileName)).length, 1);
    assert.equal(files.some((fileName) => /\.dump$|\.tar\.gz$/.test(fileName)), false);
  } finally {
    fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
  }
});

test('B2 budget counts historical versions and refuses a prospective paid-storage upload', () => {
  const fixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-b2-budget-'));
  const fakeBinDirectory = path.join(fixtureDirectory, 'fake-bin');
  const configFile = path.join(fixtureDirectory, 'rclone.conf');
  const commandLog = path.join(fixtureDirectory, 'rclone.log');
  const firstArtifact = path.join(fixtureDirectory, 'database.gpg');
  const secondArtifact = path.join(fixtureDirectory, 'uploads.gpg');

  try {
    fs.mkdirSync(fakeBinDirectory, { recursive: true });
    fs.writeFileSync(configFile, '[b2-backup]\ntype = b2\n', { mode: 0o600 });
    fs.writeFileSync(firstArtifact, '1234', { mode: 0o600 });
    fs.writeFileSync(secondArtifact, '5678', { mode: 0o600 });
    writeExecutable(path.join(fakeBinDirectory, 'rclone'), `#!/bin/bash
printf '%s\\n' "$*" > "$B2_BUDGET_COMMAND_LOG"
if [[ " $* " == *" size --b2-versions b2-backup:configured-private-bucket --json "* ]]; then
  printf '{"count":12,"bytes":95}\\n'
  exit 0
fi
exit 41
`);
    const runBudget = (budget) => spawnSync(
      'bash',
      ['-c', 'source "$B2_LIFECYCLE_LIBRARY"; assert_b2_remote_storage_budget b2-backup configured-private-bucket "$B2_CONFIG" "$B2_BUDGET" "$FIRST" "$SECOND"'],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          B2_BUDGET: String(budget),
          B2_BUDGET_COMMAND_LOG: commandLog,
          B2_CONFIG: configFile,
          B2_LIFECYCLE_LIBRARY: b2LifecycleLibrary,
          FIRST: firstArtifact,
          SECOND: secondArtifact,
          PATH: `${fakeBinDirectory}:${process.env.PATH}`,
        },
      },
    );

    const refused = runBudget(100);
    assert.equal(refused.status, 1, `${refused.stdout}\n${refused.stderr}`);
    assert.match(refused.stderr, /exceeds the zero-cost budget/);
    assert.match(fs.readFileSync(commandLog, 'utf8'), /size --b2-versions/);

    const accepted = runBudget(103);
    assert.equal(accepted.status, 0, `${accepted.stdout}\n${accepted.stderr}`);
    assert.match(accepted.stdout, /remains within the zero-cost budget/);

    const aboveFreeAllowance = runBudget(10000000001);
    assert.equal(aboveFreeAllowance.status, 1);
    assert.match(aboveFreeAllowance.stderr, /no greater than the 10 GB free allowance/);
  } finally {
    fs.rmSync(fixtureDirectory, { force: true, recursive: true });
  }
});

test('B2 immutable policy verification rejects destructive or mutable provider drift', () => {
  const fixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-b2-lifecycle-'));
  const fakeBinDirectory = path.join(fixtureDirectory, 'fake-bin');
  const configFile = path.join(fixtureDirectory, 'rclone.conf');
  const authorizationFile = path.join(fixtureDirectory, 'authorization.json');
  const responseFile = path.join(fixtureDirectory, 'bucket-response.json');

  try {
    fs.mkdirSync(fakeBinDirectory, { recursive: true });
    writeExecutable(path.join(fakeBinDirectory, 'rclone'), `#!/bin/bash
if [ "$1" = config ] && [ "$2" = show ]; then
  cat "$B2_RCLONE_CONFIG_FILE"
  exit 0
fi
exit 41
`);
    writeExecutable(path.join(fakeBinDirectory, 'curl'), `#!/bin/bash
output=''
url=''
if [ "\${1:-}" != -q ]; then
  exit 43
fi
shift
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) output="$2"; shift 2; continue ;;
    http*) url="$1" ;;
  esac
  shift
done
case "$url" in
  */b2_authorize_account)
    cp "$B2_AUTHORIZATION_FILE" "$output"
    ;;
  */b2_list_buckets)
    cp "$B2_RESPONSE_FILE" "$output"
    ;;
  *) exit 42 ;;
esac
printf '200'
`);

    const validConfig = [
      '[b2-backup]',
      'type = b2',
      'account = dummy-key-id',
      'key = dummy-application-key',
      'hard_delete = false',
      '',
    ].join('\n');
    const validAuthorization = {
      accountId: 'dummy-account',
      authorizationToken: 'dummy-token',
      apiInfo: {
        storageApi: {
          apiUrl: 'https://api001.backblazeb2.com',
          allowed: {
            buckets: [{ id: 'bucket-id', name: 'configured-private-bucket' }],
            capabilities: [
              'listBuckets', 'listFiles', 'readFiles', 'writeFiles',
              'readBucketRetentions', 'readBucketEncryption',
            ],
            namePrefix: null,
          },
        },
      },
    };
    const validBucket = {
      bucketName: 'configured-private-bucket',
      bucketType: 'allPrivate',
      defaultServerSideEncryption: {
        isClientAuthorizedToRead: true,
        value: { mode: 'SSE-B2', algorithm: 'AES256' },
      },
      fileLockConfiguration: {
        isClientAuthorizedToRead: true,
        value: {
          isFileLockEnabled: true,
          defaultRetention: { mode: 'governance', period: { duration: 90, unit: 'days' } },
        },
      },
      lifecycleRules: ['db/', 'uploads/', 'manifests/'].map((fileNamePrefix) => ({
        fileNamePrefix,
        daysFromUploadingToHiding: 90,
        daysFromHidingToDeleting: 30,
      })),
    };

    const runVerification = ({
      config = validConfig,
      authorization = validAuthorization,
      bucket = validBucket,
      applicationStorageKeyId = 'application-storage-key-id',
      extraEnvironment = {},
    } = {}) => {
      fs.writeFileSync(configFile, config);
      fs.writeFileSync(authorizationFile, JSON.stringify(authorization));
      fs.writeFileSync(responseFile, JSON.stringify({ buckets: [bucket] }));
      return spawnSync(
        'bash',
        ['-c', 'source "$B2_LIFECYCLE_LIBRARY"; verify_b2_immutable_backup_policy b2-backup configured-private-bucket 90 30 "" "$APP_STORAGE_KEY_ID"'],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            ...extraEnvironment,
            B2_LIFECYCLE_LIBRARY: b2LifecycleLibrary,
            B2_RCLONE_CONFIG_FILE: configFile,
            B2_AUTHORIZATION_FILE: authorizationFile,
            B2_RESPONSE_FILE: responseFile,
            APP_STORAGE_KEY_ID: applicationStorageKeyId,
            PATH: `${fakeBinDirectory}:${process.env.PATH}`,
          },
        },
      );
    };

    const valid = runVerification();
    assert.equal(valid.status, 0, `${valid.stdout}\n${valid.stderr}`);
    assert.match(valid.stdout, /Immutable B2 backup policy verified/);
    assert.doesNotMatch(`${valid.stdout}${valid.stderr}`, /dummy-(application-key|token)/);

    const reusedApplicationKey = runVerification({ applicationStorageKeyId: 'dummy-key-id' });
    assert.equal(reusedApplicationKey.status, 1);
    assert.match(
      `${reusedApplicationKey.stdout}${reusedApplicationKey.stderr}`,
      /backup credential must differ from the application storage credential/i,
    );
    assert.doesNotMatch(`${reusedApplicationKey.stdout}${reusedApplicationKey.stderr}`, /dummy-key-id/);

    const destructiveBackend = runVerification({ config: validConfig.replace('hard_delete = false', 'hard_delete = true') });
    assert.equal(destructiveBackend.status, 1);
    assert.match(destructiveBackend.stdout, /hard_delete=false/);

    const wrongBackend = runVerification({ config: validConfig.replace('type = b2', 'type = s3') });
    assert.equal(wrongBackend.status, 1);

    const broadKey = globalThis.structuredClone(validAuthorization);
    broadKey.apiInfo.storageApi.allowed.capabilities.push('deleteFiles');
    const broadKeyResult = runVerification({ authorization: broadKey });
    assert.equal(broadKeyResult.status, 1);
    assert.match(broadKeyResult.stdout, /least privilege/);

    for (const unexpectedCapability of ['writeKeys', 'deleteKeys', 'writeFileRetentions', 'writeFileLegalHolds']) {
      const overprivilegedKey = globalThis.structuredClone(validAuthorization);
      overprivilegedKey.apiInfo.storageApi.allowed.capabilities.push(unexpectedCapability);
      const overprivilegedResult = runVerification({ authorization: overprivilegedKey });
      assert.equal(overprivilegedResult.status, 1, unexpectedCapability);
      assert.match(overprivilegedResult.stdout, /least privilege/);
    }

    const duplicateCapability = globalThis.structuredClone(validAuthorization);
    duplicateCapability.apiInfo.storageApi.allowed.capabilities.push('writeFiles');
    assert.equal(runVerification({ authorization: duplicateCapability }).status, 1);

    const unlockedBucket = globalThis.structuredClone(validBucket);
    unlockedBucket.fileLockConfiguration.value.isFileLockEnabled = false;
    assert.equal(runVerification({ bucket: unlockedBucket }).status, 1);

    const shortLifecycle = globalThis.structuredClone(validBucket);
    shortLifecycle.lifecycleRules[0].daysFromUploadingToHiding = 7;
    assert.equal(runVerification({ bucket: shortLifecycle }).status, 1);

    const hardDeleteOverride = runVerification({ extraEnvironment: { RCLONE_B2_HARD_DELETE: 'true' } });
    assert.equal(hardDeleteOverride.status, 1);
    assert.match(`${hardDeleteOverride.stdout}${hardDeleteOverride.stderr}`, /environment override/);

    for (const unsafeConfigLine of [
      'lifecycle = 1',
      'encoding = Slash,Del,Ctl,InvalidUtf8,Dot',
      'global.dry_run = true',
      'override.no_check_certificate = true',
      'global.b2_encoding = Slash,Del,Ctl,InvalidUtf8,Dot',
    ]) {
      const unsafeConfig = runVerification({
        config: validConfig.replace('hard_delete = false\n', `hard_delete = false\n${unsafeConfigLine}\n`),
      });
      assert.equal(unsafeConfig.status, 1, unsafeConfigLine);
      assert.match(unsafeConfig.stdout, /encoding, or global overrides are forbidden/);
    }

    const explicitDefaultEncoding = runVerification({
      config: validConfig.replace(
        'hard_delete = false\n',
        'hard_delete = false\nlifecycle = 0\nencoding = Slash,BackSlash,Del,Ctl,InvalidUtf8,Dot\n',
      ),
    });
    assert.equal(explicitDefaultEncoding.status, 0, explicitDefaultEncoding.stderr);
  } finally {
    fs.rmSync(fixtureDirectory, { force: true, recursive: true });
  }
});

test('off-site restore help requires a full set ID and documents legacy compatibility', () => {
  const projectDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-offsite-help-'));
  const scriptsDirectory = path.join(projectDirectory, 'scripts');
  const harnessRestoreScript = path.join(scriptsDirectory, 'restore-offsite.sh');

  try {
    fs.mkdirSync(scriptsDirectory, { recursive: true });
    fs.copyFileSync(restoreOffsiteScript, harnessRestoreScript);
    const result = spawnSync('bash', [harnessRestoreScript], {
      encoding: 'utf8',
      env: { ...process.env, B2_BUCKET: '' },
    });

    assert.equal(result.status, 1);
    assert.match(result.stdout, /Usage: .* SET_ID/);
    assert.match(result.stdout, /scheduled_20260716_030000/);
    assert.match(result.stdout, /predeploy_20260716_120000/);
    assert.match(result.stdout, /Legacy timestamp-only IDs remain accepted/);
  } finally {
    fs.rmSync(projectDirectory, { force: true, recursive: true });
  }
});

test('off-site restore requires plaintext opt-in and commits validated artifacts owner-only', () => {
  const projectDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-offsite-restore-'));
  const scriptsDirectory = path.join(projectDirectory, 'scripts');
  const fakeBinDirectory = path.join(projectDirectory, 'fake-bin');
  const fixtureDirectory = path.join(projectDirectory, 'fixtures');
  const harnessRestoreScript = path.join(scriptsDirectory, 'restore-offsite.sh');
  const setId = 'scheduled_20260716_030000';
  const fixtureDatabase = path.join(fixtureDirectory, 'database.dump');
  const fixtureUploads = path.join(fixtureDirectory, 'uploads.tar.gz');

  try {
    fs.mkdirSync(scriptsDirectory, { recursive: true });
    fs.mkdirSync(fakeBinDirectory, { recursive: true });
    fs.mkdirSync(fixtureDirectory, { recursive: true });
    fs.copyFileSync(restoreOffsiteScript, harnessRestoreScript);
    fs.writeFileSync(fixtureDatabase, 'validated database fixture\n', { mode: 0o600 });
    fs.mkdirSync(path.join(fixtureDirectory, 'app/uploads'), { recursive: true });
    fs.writeFileSync(path.join(fixtureDirectory, 'app/uploads/upload.txt'), 'validated upload fixture\n');
    execFileSync('tar', ['-czf', fixtureUploads, '-C', fixtureDirectory, 'app/uploads']);

    writeExecutable(path.join(fakeBinDirectory, 'flock'), '#!/bin/bash\nexit 0\n');
    writeExecutable(path.join(fakeBinDirectory, 'pg_restore'), '#!/bin/bash\nexit 0\n');
    writeExecutable(path.join(fakeBinDirectory, 'rclone'), `#!/bin/bash
case "$1" in
  lsf)
    case "$2" in
      */db/) printf 'db_${setId}.dump\\n' ;;
      */uploads/) printf 'uploads_${setId}.tar.gz\\n' ;;
      *) exit 31 ;;
    esac
    ;;
  copyto)
    case "$2" in
      */db/*) cp "$FIXTURE_DATABASE" "$3" ;;
      */uploads/*) cp "$FIXTURE_UPLOADS" "$3" ;;
      *) exit 32 ;;
    esac
    ;;
  *) exit 33 ;;
esac
`);

    const baseEnvironment = {
      ...process.env,
      B2_BUCKET: 'configured-private-bucket',
      FIXTURE_DATABASE: fixtureDatabase,
      FIXTURE_UPLOADS: fixtureUploads,
      PATH: `${fakeBinDirectory}:${process.env.PATH}`,
    };
    const refused = spawnSync('bash', [harnessRestoreScript, setId], {
      encoding: 'utf8',
      env: baseEnvironment,
    });
    assert.equal(refused.status, 1, `${refused.stdout}\n${refused.stderr}`);
    assert.match(refused.stdout, /plaintext off-site restore requires ALLOW_PLAINTEXT_OFFSITE_RESTORE=true/);

    const restored = spawnSync('bash', [harnessRestoreScript, setId], {
      encoding: 'utf8',
      env: { ...baseEnvironment, ALLOW_PLAINTEXT_OFFSITE_RESTORE: 'true' },
    });
    assert.equal(restored.status, 0, `${restored.stdout}\n${restored.stderr}`);

    const backupDirectory = path.join(projectDirectory, 'backups');
    const databaseOutput = path.join(backupDirectory, `db_${setId}.dump`);
    const uploadsOutput = path.join(backupDirectory, `uploads_${setId}.tar.gz`);
    assert.equal(fs.statSync(backupDirectory).mode & 0o777, 0o700);
    assert.equal(fs.statSync(databaseOutput).mode & 0o777, 0o600);
    assert.equal(fs.statSync(uploadsOutput).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(databaseOutput, 'utf8'), fs.readFileSync(fixtureDatabase, 'utf8'));
    execFileSync('tar', ['-tzf', uploadsOutput], { stdio: 'pipe' });
  } finally {
    fs.rmSync(projectDirectory, { force: true, recursive: true });
  }
});

test('removes every paired archive only for safe set identifiers', () => {
  const fixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-backup-pair-'));

  try {
    const setId = 'scheduled_20260705_040404';
    createBackupSet(fixtureDirectory, setId);

    const removal = runRetentionShell(
      'remove_backup_set "$FIXTURE_DIR" "$SET_ID"',
      { FIXTURE_DIR: fixtureDirectory, SET_ID: setId },
    );
    assert.equal(removal.status, 0, removal.stderr);
    assert.deepEqual(listFiles(fixtureDirectory), []);

    const sentinel = path.join(fixtureDirectory, 'pre-v76_critical.dump');
    fs.writeFileSync(sentinel, 'do not delete\n');
    const refusal = runRetentionShell(
      'remove_backup_set "$FIXTURE_DIR" "$SET_ID"',
      { FIXTURE_DIR: fixtureDirectory, SET_ID: 'pre-v76_critical' },
    );
    assert.equal(refusal.status, 2);
    assert.match(refusal.stderr, /Refusing unsafe backup set id/);
    assert.equal(fs.existsSync(sentinel), true);
  } finally {
    fs.rmSync(fixtureDirectory, { force: true, recursive: true });
  }
});

test('age pruning removes complete and safe-ID orphan sets but ignores unrelated archives', () => {
  const fixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-backup-age-'));

  try {
    const oldSetId = 'scheduled_20260101_050505';
    createBackupSet(fixtureDirectory, oldSetId);
    const oldDatabaseArchive = path.join(fixtureDirectory, `db_${oldSetId}.dump`);
    const oldTime = new Date(Date.now() - 32 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldDatabaseArchive, oldTime, oldTime);

    const unrelatedArchive = path.join(fixtureDirectory, 'db_pre-v76_20250101_000000.dump');
    fs.writeFileSync(unrelatedArchive, 'unrelated\n');
    fs.utimesSync(unrelatedArchive, oldTime, oldTime);

    const incompleteSetId = 'scheduled_20260102_050505';
    const incompleteArchive = path.join(fixtureDirectory, `db_${incompleteSetId}.dump`);
    fs.writeFileSync(incompleteArchive, 'incomplete\n');
    fs.utimesSync(incompleteArchive, oldTime, oldTime);

    const pruning = runRetentionShell(
      'prune_local_backup_sets "$FIXTURE_DIR" 30 99 99 99',
      { FIXTURE_DIR: fixtureDirectory },
    );
    assert.equal(pruning.status, 0, pruning.stderr);

    for (const fileName of fileNamesForSet(oldSetId)) {
      assert.equal(fs.existsSync(path.join(fixtureDirectory, fileName)), false);
    }
    assert.equal(fs.existsSync(unrelatedArchive), true);
    assert.equal(fs.existsSync(incompleteArchive), false);
  } finally {
    fs.rmSync(fixtureDirectory, { force: true, recursive: true });
  }
});
