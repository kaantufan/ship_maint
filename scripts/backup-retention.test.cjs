#!/usr/bin/env node

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const retentionLibrary = path.join(root, 'scripts/lib/backup-retention.sh');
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
  const invalidKind = spawnSync('bash', [backupScript], {
    encoding: 'utf8',
    env: { ...process.env, BACKUP_KIND: 'manual' },
  });
  assert.equal(invalidKind.status, 2);
  assert.match(`${invalidKind.stdout}${invalidKind.stderr}`, /BACKUP_KIND must be scheduled or predeploy/);

  const invalidMaximum = spawnSync('bash', [backupScript], {
    encoding: 'utf8',
    env: { ...process.env, BACKUP_KIND: 'scheduled', BACKUP_SCHEDULED_MAX_SETS: '0' },
  });
  assert.equal(invalidMaximum.status, 2);
  assert.match(invalidMaximum.stderr, /BACKUP_SCHEDULED_MAX_SETS must be a positive integer/);
});

test('off-site restore help requires a full set ID and documents legacy compatibility', () => {
  const result = spawnSync('bash', [restoreOffsiteScript], {
    encoding: 'utf8',
    env: { ...process.env, B2_BUCKET: '' },
  });

  assert.equal(result.status, 1);
  assert.match(result.stdout, /Usage: .* SET_ID/);
  assert.match(result.stdout, /scheduled_20260716_030000/);
  assert.match(result.stdout, /predeploy_20260716_120000/);
  assert.match(result.stdout, /Legacy timestamp-only IDs remain accepted/);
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
