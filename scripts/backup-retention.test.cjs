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
const remoteRetentionFilter = path.join(root, 'scripts/lib/remote-backup-retention.jq');
const remoteOrphanFilter = path.join(root, 'scripts/lib/remote-backup-orphans.jq');
const backupScript = path.join(root, 'scripts/backup.sh');
const restoreOffsiteScript = path.join(root, 'scripts/restore-offsite.sh');

const fileNamesForSet = (setId) => [
  `db_${setId}.dump`,
  `db_${setId}.dump.gpg`,
  `uploads_${setId}.tar.gz`,
  `uploads_${setId}.tar.gz.gpg`,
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
  fs.copyFileSync(backupScript, harnessBackupScript);
  fs.copyFileSync(retentionLibrary, path.join(libraryDirectory, 'backup-retention.sh'));
  fs.copyFileSync(b2LifecycleLibrary, path.join(libraryDirectory, 'b2-lifecycle.sh'));
  fs.copyFileSync(remoteRetentionFilter, path.join(libraryDirectory, 'remote-backup-retention.jq'));
  fs.copyFileSync(remoteOrphanFilter, path.join(libraryDirectory, 'remote-backup-orphans.jq'));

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
    fs.mkdirSync(libraryDirectory, { recursive: true });
    fs.mkdirSync(fakeBinDirectory, { recursive: true });
    fs.copyFileSync(backupScript, harnessBackupScript);
    fs.copyFileSync(retentionLibrary, path.join(libraryDirectory, 'backup-retention.sh'));
    fs.copyFileSync(b2LifecycleLibrary, path.join(libraryDirectory, 'b2-lifecycle.sh'));

    writeExecutable(path.join(fakeBinDirectory, 'flock'), '#!/bin/bash\nexit 0\n');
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

    const unsafeOrphanGrace = spawnSync('bash', [harness.harnessBackupScript], {
      encoding: 'utf8',
      env: {
        ...process.env,
        B2_REMOTE_RETAIN_DAYS: '90',
        B2_ORPHAN_GRACE_DAYS: '1',
      },
    });
    assert.equal(unsafeOrphanGrace.status, 2);
    assert.match(unsafeOrphanGrace.stdout, /B2_ORPHAN_GRACE_DAYS must be at least 7/);
  } finally {
    fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
  }
});

test('configured off-site backup keeps a fresh local set but refuses a plaintext upload without a GPG recipient', () => {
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
    assert.match(result.stdout, /refusing plaintext off-site backup/);
    assert.equal(fs.existsSync(dockerMarker), true);
    assert.equal(fs.existsSync(rcloneMarker), false);
    const backupFiles = listFiles(path.join(harness.projectDirectory, 'backups'))
      .filter((fileName) => fileName !== '.backup.lock');
    assert.equal(backupFiles.length, 2);
    assert.equal(backupFiles.some((fileName) => /^db_scheduled_[0-9]{8}_[0-9]{6}\.dump$/.test(fileName)), true);
    assert.equal(backupFiles.some((fileName) => /^uploads_scheduled_[0-9]{8}_[0-9]{6}\.tar\.gz$/.test(fileName)), true);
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

test('remote retention selects only complete safe pairs whose set timestamps are old enough', () => {
  const cutoff = Math.floor(Date.parse('2026-07-10T00:00:00Z') / 1000);
  const inventory = [
    'db/db_scheduled_20260701_010101.dump.gpg',
    'uploads/uploads_scheduled_20260701_010101.tar.gz.gpg',
    'db/db_predeploy_20260702_020202.dump',
    'uploads/uploads_predeploy_20260702_020202.tar.gz',
    'db/db_scheduled_20260703_030303.dump.gpg',
    'db/db_scheduled_20260704_040404.dump',
    'uploads/uploads_scheduled_20260704_040404.tar.gz.gpg',
    'db/db_scheduled_20260712_050505.dump.gpg',
    'uploads/uploads_scheduled_20260712_050505.tar.gz.gpg',
    'db/db_scheduled_20260701_010101.dump.gpg/../../unrelated',
    'unrelated/pre-v76_critical.dump',
  ].join('\n');

  const result = execFileSync(
    'jq',
    ['-Rrs', '--argjson', 'cutoff', String(cutoff), '-f', remoteRetentionFilter],
    { encoding: 'utf8', input: `${inventory}\n` },
  ).trim().split('\n');

  assert.deepEqual(result, [
    'db/db_predeploy_20260702_020202.dump',
    'db/db_scheduled_20260701_010101.dump.gpg',
    'uploads/uploads_predeploy_20260702_020202.tar.gz',
    'uploads/uploads_scheduled_20260701_010101.tar.gz.gpg',
  ]);
});

test('remote orphan cleanup selects only old safe-ID objects without an exact counterpart', () => {
  const cutoff = Math.floor(Date.parse('2026-07-10T00:00:00Z') / 1000);
  const inventory = [
    'db/db_scheduled_20260701_010101.dump.gpg',
    'uploads/uploads_predeploy_20260702_020202.tar.gz',
    'db/db_scheduled_20260703_030303.dump',
    'uploads/uploads_scheduled_20260703_030303.tar.gz',
    'db/db_scheduled_20260712_040404.dump.gpg',
    'unrelated/db_scheduled_20260701_010101.dump.gpg',
    'db/db_unsafe.dump',
  ].join('\n');

  const result = execFileSync(
    'jq',
    ['-Rrs', '--argjson', 'cutoff', String(cutoff), '-f', remoteOrphanFilter],
    { encoding: 'utf8', input: `${inventory}\n` },
  ).trim().split('\n');

  assert.deepEqual(result, [
    'db/db_scheduled_20260701_010101.dump.gpg',
    'uploads/uploads_predeploy_20260702_020202.tar.gz',
  ]);
});

test('B2 lifecycle verification reads the live policy without exposing credentials', () => {
  const fixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-b2-lifecycle-'));
  const fakeBinDirectory = path.join(fixtureDirectory, 'fake-bin');
  const responseFile = path.join(fixtureDirectory, 'bucket-response.json');

  try {
    fs.mkdirSync(fakeBinDirectory, { recursive: true });
    writeExecutable(path.join(fakeBinDirectory, 'rclone'), `#!/bin/bash
if [ "$1" = config ] && [ "$2" = show ]; then
  printf '[b2-backup]\\naccess_key_id = dummy-key-id\\nsecret_access_key = dummy-application-key\\n'
  exit 0
fi
exit 41
`);
    writeExecutable(path.join(fakeBinDirectory, 'curl'), `#!/bin/bash
output=''
url=''
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) output="$2"; shift 2; continue ;;
    http*) url="$1" ;;
  esac
  shift
done
case "$url" in
  */b2_authorize_account)
    printf '%s' '{"accountId":"dummy-account","authorizationToken":"dummy-token","apiInfo":{"storageApi":{"apiUrl":"https://api001.backblazeb2.com"}}}' > "$output"
    ;;
  */b2_list_buckets)
    cp "$B2_RESPONSE_FILE" "$output"
    ;;
  *) exit 42 ;;
esac
printf '200'
`);

    const runVerification = (lifecycleRules) => {
      fs.writeFileSync(responseFile, JSON.stringify({
        buckets: [{ bucketName: 'configured-private-bucket', lifecycleRules }],
      }));
      return spawnSync(
        'bash',
        ['-c', 'source "$B2_LIFECYCLE_LIBRARY"; verify_b2_hidden_version_lifecycle b2-backup configured-private-bucket 30'],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            B2_LIFECYCLE_LIBRARY: b2LifecycleLibrary,
            B2_RESPONSE_FILE: responseFile,
            PATH: `${fakeBinDirectory}:${process.env.PATH}`,
          },
        },
      );
    };

    const valid = runVerification([
      { fileNamePrefix: 'db/', daysFromUploadingToHiding: null, daysFromHidingToDeleting: 30 },
      { fileNamePrefix: 'uploads/', daysFromUploadingToHiding: null, daysFromHidingToDeleting: 30 },
    ]);
    assert.equal(valid.status, 0, `${valid.stdout}\n${valid.stderr}`);
    assert.match(valid.stdout, /lifecycle verified/);
    assert.doesNotMatch(`${valid.stdout}${valid.stderr}`, /dummy-(application-key|token)/);

    const missing = runVerification([]);
    assert.equal(missing.status, 1, `${missing.stdout}\n${missing.stderr}`);
    assert.match(missing.stdout, /remote deletion skipped/);

    const shorterOverlap = runVerification([
      { fileNamePrefix: '', daysFromUploadingToHiding: null, daysFromHidingToDeleting: 7 },
      { fileNamePrefix: 'db/', daysFromUploadingToHiding: null, daysFromHidingToDeleting: 30 },
      { fileNamePrefix: 'uploads/', daysFromUploadingToHiding: null, daysFromHidingToDeleting: 30 },
    ]);
    assert.equal(shorterOverlap.status, 1, `${shorterOverlap.stdout}\n${shorterOverlap.stderr}`);

    const automaticHidingOverlap = runVerification([
      { fileNamePrefix: '', daysFromUploadingToHiding: 7, daysFromHidingToDeleting: 30 },
      { fileNamePrefix: 'db/', daysFromUploadingToHiding: null, daysFromHidingToDeleting: 30 },
      { fileNamePrefix: 'uploads/', daysFromUploadingToHiding: null, daysFromHidingToDeleting: 30 },
    ]);
    assert.equal(automaticHidingOverlap.status, 1, `${automaticHidingOverlap.stdout}\n${automaticHidingOverlap.stderr}`);

    const nestedShorterOverlap = runVerification([
      { fileNamePrefix: 'db/', daysFromUploadingToHiding: null, daysFromHidingToDeleting: 30 },
      { fileNamePrefix: 'db/db_scheduled_', daysFromUploadingToHiding: null, daysFromHidingToDeleting: 7 },
      { fileNamePrefix: 'uploads/', daysFromUploadingToHiding: null, daysFromHidingToDeleting: 30 },
    ]);
    assert.equal(nestedShorterOverlap.status, 1, `${nestedShorterOverlap.stdout}\n${nestedShorterOverlap.stderr}`);

    const nestedAutomaticHiding = runVerification([
      { fileNamePrefix: 'db/', daysFromUploadingToHiding: null, daysFromHidingToDeleting: 30 },
      { fileNamePrefix: 'uploads/', daysFromUploadingToHiding: null, daysFromHidingToDeleting: 30 },
      { fileNamePrefix: 'uploads/uploads_predeploy_', daysFromUploadingToHiding: 1, daysFromHidingToDeleting: 30 },
    ]);
    assert.equal(nestedAutomaticHiding.status, 1, `${nestedAutomaticHiding.stdout}\n${nestedAutomaticHiding.stderr}`);

    const narrowOnlyCoverage = runVerification([
      { fileNamePrefix: 'db/db_scheduled_', daysFromUploadingToHiding: null, daysFromHidingToDeleting: 30 },
      { fileNamePrefix: 'uploads/uploads_scheduled_', daysFromUploadingToHiding: null, daysFromHidingToDeleting: 30 },
    ]);
    assert.equal(narrowOnlyCoverage.status, 1, `${narrowOnlyCoverage.stdout}\n${narrowOnlyCoverage.stderr}`);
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
    fs.writeFileSync(path.join(fixtureDirectory, 'upload.txt'), 'validated upload fixture\n');
    execFileSync('tar', ['-czf', fixtureUploads, '-C', fixtureDirectory, 'upload.txt']);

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
