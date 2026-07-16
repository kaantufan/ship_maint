#!/usr/bin/env node

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const repositoryRoot = path.resolve(__dirname, '..');
const migrationScript = path.join(repositoryRoot, 'scripts/migrate-legacy-b2-backups.sh');
const manifestLibrary = path.join(repositoryRoot, 'scripts/lib/backup-manifest.sh');
const b2LifecycleLibrary = path.join(repositoryRoot, 'scripts/lib/b2-lifecycle.sh');
const setId = '20260701_010101';
const recipientFingerprint = 'A'.repeat(40);
const signingFingerprint = 'B'.repeat(40);
const realTar = spawnSync('sh', ['-c', 'command -v tar'], { encoding: 'utf8' }).stdout.trim();

const writeExecutable = (filePath, contents) => fs.writeFileSync(filePath, contents, { mode: 0o755 });
const remotePath = (harness, relativePath) => path.join(harness.remoteDirectory, relativePath);
const listMigrationTemp = (harness) => fs.readdirSync(harness.tempParent)
  .filter((entry) => entry.startsWith('neryth-b2-migrate.'));

const createHarness = () => {
  const projectDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-b2-migration-test-'));
  const scriptsDirectory = path.join(projectDirectory, 'scripts');
  const libraryDirectory = path.join(scriptsDirectory, 'lib');
  const fakeBinDirectory = path.join(projectDirectory, 'fake-bin');
  const remoteDirectory = path.join(projectDirectory, 'remote');
  const tempParent = path.join(projectDirectory, 'tmp');
  const rcloneLog = path.join(projectDirectory, 'rclone.log');
  const versionsFile = path.join(projectDirectory, 'versions.txt');
  const authorizationFile = path.join(projectDirectory, 'authorization.json');
  const bucketResponseFile = path.join(projectDirectory, 'bucket-response.json');
  const harnessScript = path.join(scriptsDirectory, 'migrate-legacy-b2-backups.sh');

  for (const directory of [libraryDirectory, fakeBinDirectory, remoteDirectory, tempParent]) {
    fs.mkdirSync(directory, { recursive: true });
  }
  for (const directory of ['db', 'uploads', 'manifests']) {
    fs.mkdirSync(path.join(remoteDirectory, directory));
  }
  fs.copyFileSync(migrationScript, harnessScript);
  fs.chmodSync(harnessScript, 0o755);
  fs.copyFileSync(manifestLibrary, path.join(libraryDirectory, 'backup-manifest.sh'));
  fs.copyFileSync(b2LifecycleLibrary, path.join(libraryDirectory, 'b2-lifecycle.sh'));
  fs.writeFileSync(versionsFile, '');
  fs.writeFileSync(authorizationFile, JSON.stringify({
    accountId: 'fixture-account',
    authorizationToken: 'fixture-token',
    apiInfo: {
      storageApi: {
        apiUrl: 'https://api001.backblazeb2.com',
        allowed: {
          buckets: [{ id: 'fixture-bucket-id', name: 'fixture-bucket' }],
          capabilities: [
            'listBuckets', 'listFiles', 'readFiles', 'writeFiles',
            'readBucketRetentions', 'readBucketEncryption',
          ],
          namePrefix: null,
        },
      },
    },
  }));
  fs.writeFileSync(bucketResponseFile, JSON.stringify({
    buckets: [{
      bucketName: 'fixture-bucket',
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

  writeExecutable(path.join(fakeBinDirectory, 'rclone'), `#!/usr/bin/env node
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const remotePrefix = 'fixture:fixture-bucket';
const root = process.env.REMOTE_FS;
const log = (message) => fs.appendFileSync(process.env.RCLONE_LOG, message + '\\n');
const sha1 = (filePath) => crypto.createHash('sha1').update(fs.readFileSync(filePath)).digest('hex');
const toRelative = (value) => {
  if (value === remotePrefix) return '';
  if (!value.startsWith(remotePrefix + '/')) throw new Error('unexpected remote: ' + value);
  return value.slice(remotePrefix.length + 1);
};
const isRemote = (value) => value === remotePrefix || value.startsWith(remotePrefix + '/');
const itemFor = (relative, filePath) => ({
  Path: relative,
  Name: path.basename(relative),
  Size: fs.statSync(filePath).size,
  Hashes: { 'SHA-1': process.env.FAKE_HASH_MISMATCH_PATH === relative ? '0'.repeat(40) : sha1(filePath) },
});
const versionName = (relative) => relative.replace(/(\\.[^/.]+)$/, '-v2026-07-16-120000-000$1');

if (args[0] === 'config' && args[1] === 'show') {
  process.stdout.write('type = b2\\nhard_delete = false\\naccount = hidden\\nkey = hidden\\n');
  process.exit(0);
}
if (args[0] === 'lsjson') {
  const requested = args[1];
  if (args.includes('--stat')) {
    const relative = toRelative(requested);
    const filePath = path.join(root, relative);
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) process.exit(44);
    process.stdout.write(JSON.stringify(itemFor(relative, filePath)) + '\\n');
    process.exit(0);
  }
  if (process.env.FAKE_APPEAR_PATH) {
    const staged = [];
    const walk = (directory) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) walk(fullPath);
        else if (entry.name.startsWith('.migration-')) staged.push(fullPath);
      }
    };
    walk(root);
    const appeared = path.join(root, process.env.FAKE_APPEAR_PATH);
    if (staged.length > 0 && !fs.existsSync(appeared)) {
      fs.mkdirSync(path.dirname(appeared), { recursive: true });
      fs.writeFileSync(appeared, 'concurrent object\\n');
      log('concurrent ' + process.env.FAKE_APPEAR_PATH);
    }
  }
  const objects = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(fullPath);
      else objects.push(itemFor(path.relative(root, fullPath), fullPath));
    }
  };
  walk(root);
  if (process.env.FAKE_DUPLICATE_PATH) {
    const duplicate = objects.find((item) => item.Path === process.env.FAKE_DUPLICATE_PATH);
    if (duplicate) objects.push({ ...duplicate });
  }
  if (args.includes('--b2-versions')) {
    const historical = fs.readFileSync(process.env.VERSIONS_FILE, 'utf8').split('\\n').filter(Boolean);
    if (process.env.FAKE_HIDDEN_PATH) historical.push(process.env.FAKE_HIDDEN_PATH);
    for (const canonical of historical) {
      objects.push({ Path: versionName(canonical), Name: path.basename(versionName(canonical)), Size: 1, Hashes: { 'SHA-1': '1'.repeat(40) } });
    }
  }
  process.stdout.write(JSON.stringify(objects) + '\\n');
  process.exit(0);
}
if (args[0] === 'copyto') {
  const source = args[1];
  const destination = args[2];
  log('copyto ' + source + ' -> ' + destination);
  if (isRemote(source) && !isRemote(destination)) {
    if (process.env.FAKE_DOWNLOAD_DENY === '1') {
      process.stderr.write('403 download_cap_exceeded\\n');
      process.exit(43);
    }
    fs.copyFileSync(path.join(root, toRelative(source)), destination);
    if (process.env.FAKE_SIGNAL_AFTER_DOWNLOAD === '1') process.kill(process.ppid, 'SIGTERM');
    process.exit(0);
  }
  if (!isRemote(source) && isRemote(destination)) {
    const relative = toRelative(destination);
    if (process.env.FAKE_UPLOAD_FAIL_PATTERN && relative.includes(process.env.FAKE_UPLOAD_FAIL_PATTERN)) process.exit(45);
    const target = path.join(root, relative);
    if (args.includes('--immutable') && fs.existsSync(target)) process.exit(46);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    process.exit(0);
  }
  if (isRemote(source) && isRemote(destination)) {
    const sourcePath = path.join(root, toRelative(source));
    const relative = toRelative(destination);
    const target = path.join(root, relative);
    if (args.includes('--immutable') && fs.existsSync(target)) process.exit(46);
    if (fs.existsSync(target)) fs.appendFileSync(process.env.VERSIONS_FILE, relative + '\\n');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(sourcePath, target);
    process.exit(0);
  }
}
process.stderr.write('unsupported fake rclone call: ' + args.join(' ') + '\\n');
process.exit(90);
`);

  writeExecutable(path.join(fakeBinDirectory, 'curl'), `#!/bin/bash
set -euo pipefail
output=''; url=''
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) output="$2"; shift 2; continue ;;
    http*) url="$1" ;;
  esac
  shift
done
case "$url" in
  */b2_authorize_account) cp "$B2_AUTHORIZATION_FILE" "$output" ;;
  */b2_list_buckets) cp "$B2_BUCKET_RESPONSE_FILE" "$output" ;;
  *) exit 42 ;;
esac
printf '200'
`);

  writeExecutable(path.join(fakeBinDirectory, 'gpg'), `#!/bin/bash
set -euo pipefail
query=''
for argument in "$@"; do query="$argument"; done
case " $* " in
  *" --list-secret-keys "*)
    if [ "$query" = '${signingFingerprint}' ]; then
      if [ "\${FAKE_NO_SIGNING_SECRET:-0}" = 1 ]; then exit 0; fi
      fingerprint="\${FAKE_SIGNING_SECRET_FINGERPRINT:-${signingFingerprint}}"
    elif [ "$query" = '${recipientFingerprint}' ]; then
      if [ "\${FAKE_NO_DECRYPT_SECRET:-0}" = 1 ]; then exit 0; fi
      fingerprint="\${FAKE_DECRYPT_SECRET_FINGERPRINT:-${recipientFingerprint}}"
    else
      exit 49
    fi
    printf 'sec:u:2048:1:0000000000000000:0:0:::::::\\n'
    printf 'fpr:::::::::%s:\\n' "$fingerprint"
    ;;
  *" --list-keys "*)
    if [ "$query" = '${signingFingerprint}' ]; then
      fingerprint="\${FAKE_SIGNING_PUBLIC_FINGERPRINT:-${signingFingerprint}}"
    elif [ "$query" = '${recipientFingerprint}' ]; then
      fingerprint="\${FAKE_RECIPIENT_PUBLIC_FINGERPRINT:-${recipientFingerprint}}"
    else
      exit 50
    fi
    printf 'pub:u:2048:1:0000000000000000:0:0:::::::\\n'
    printf 'fpr:::::::::%s:\\n' "$fingerprint"
    ;;
  *" --detach-sign "*)
    output=''
    while [ "$#" -gt 0 ]; do
      if [ "$1" = '--output' ]; then output="$2"; shift 2; else shift; fi
    done
    printf '%s\\n' '-----BEGIN PGP SIGNATURE-----' 'fixture' '-----END PGP SIGNATURE-----' > "$output"
    ;;
  *" --verify "*)
    if [ "\${FAKE_SIGNATURE_FAILURE:-0}" = 1 ]; then exit 47; fi
    printf '[GNUPG:] VALIDSIG %s 2026-07-16 0 0 4 0 1 10 00\\n' "${signingFingerprint}"
    ;;
  *" --encrypt "*)
    output=''; input=''
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --output) output="$2"; shift 2 ;;
        --recipient) shift 2 ;;
        --batch|--yes|--trust-model|always|--encrypt) shift ;;
        *) input="$1"; shift ;;
      esac
    done
    cp "$input" "$output"
    ;;
  *" --decrypt "*)
    output=''; input=''
    while [ "$#" -gt 0 ]; do
      if [ "$1" = '--output' ]; then output="$2"; shift 2
      elif [ "$1" = '--decrypt' ]; then input="$2"; shift 2
      else shift
      fi
    done
    cp "$input" "$output"
    if [ "\${FAKE_DECRYPT_MISMATCH:-0}" = 1 ] && [[ "$output" == *database* ]]; then printf 'mismatch\\n' >> "$output"; fi
    ;;
  *) exit 91 ;;
esac
`);
  writeExecutable(path.join(fakeBinDirectory, 'pg_restore'), `#!/bin/bash
set -euo pipefail
file="\${@: -1}"
if grep -q INVALID_DB "$file"; then exit 48; fi
exit 0
`);
  writeExecutable(path.join(fakeBinDirectory, 'tar'), `#!/bin/bash
printf '%s\\n' "$*" >> "\${TAR_LOG:-/dev/null}"
exec "$REAL_TAR" "$@"
`);

  const environment = {
    ...process.env,
    B2_BUCKET: 'fixture-bucket',
    B2_AUTHORIZATION_FILE: authorizationFile,
    B2_BUCKET_RESPONSE_FILE: bucketResponseFile,
    B2_REMOTE_NAME: 'fixture',
    BACKUP_GPG_RECIPIENT: recipientFingerprint,
    BACKUP_SIGNING_FINGERPRINT: signingFingerprint,
    MIGRATION_TMPDIR: tempParent,
    PATH: `${fakeBinDirectory}:${process.env.PATH}`,
    RCLONE_LOG: rcloneLog,
    REAL_TAR: realTar,
    REMOTE_FS: remoteDirectory,
    TAR_LOG: path.join(projectDirectory, 'tar.log'),
    VERSIONS_FILE: versionsFile,
  };

  return {
    environment,
    authorizationFile,
    bucketResponseFile,
    fakeBinDirectory,
    harnessScript,
    projectDirectory,
    rcloneLog,
    remoteDirectory,
    tempParent,
    versionsFile,
  };
};

const addUploadsArchive = (harness, selectedSetId = setId, unsafe = false) => {
  const archiveRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-migration-uploads-'));
  try {
    fs.mkdirSync(path.join(archiveRoot, 'app/uploads'), { recursive: true });
    fs.writeFileSync(path.join(archiveRoot, 'app/uploads/document.txt'), 'uploads fixture\n');
    if (unsafe) fs.symlinkSync('/etc/passwd', path.join(archiveRoot, 'app/uploads/passwords'));
    const result = spawnSync(realTar, [
      '-czf', remotePath(harness, `uploads/uploads_${selectedSetId}.tar.gz`),
      '-C', archiveRoot, 'app/uploads',
    ], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  } finally {
    fs.rmSync(archiveRoot, { force: true, recursive: true });
  }
};

const addPlaintextPair = (harness, selectedSetId = setId, options = {}) => {
  fs.writeFileSync(remotePath(harness, `db/db_${selectedSetId}.dump`), options.invalidDb ? 'INVALID_DB\n' : 'database fixture\n');
  addUploadsArchive(harness, selectedSetId, options.unsafeUploads);
};

const addCiphertextPair = (harness, selectedSetId = setId, equivalent = false) => {
  const databaseCipher = remotePath(harness, `db/db_${selectedSetId}.dump.gpg`);
  const uploadsCipher = remotePath(harness, `uploads/uploads_${selectedSetId}.tar.gz.gpg`);
  if (equivalent) {
    fs.copyFileSync(remotePath(harness, `db/db_${selectedSetId}.dump`), databaseCipher);
    fs.copyFileSync(remotePath(harness, `uploads/uploads_${selectedSetId}.tar.gz`), uploadsCipher);
  } else {
    fs.writeFileSync(databaseCipher, 'encrypted database fixture\n');
    fs.writeFileSync(uploadsCipher, 'encrypted uploads fixture\n');
  }
};

const runMigration = (harness, args = [], environment = {}) => spawnSync(
  'bash',
  [harness.harnessScript, ...args],
  { encoding: 'utf8', env: { ...harness.environment, ...environment } },
);

const cleanupHarness = (harness) => fs.rmSync(harness.projectDirectory, { force: true, recursive: true });

test('inventory is read-only and reports complete plaintext pairs without downloads', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const result = runMigration(harness);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /"complete": true/);
    assert.match(result.stdout, /object_contents_not_downloaded/);
    assert.equal(fs.existsSync(harness.rcloneLog) ? fs.readFileSync(harness.rcloneLog, 'utf8') : '', '');
    assert.deepEqual(listMigrationTemp(harness), []);
  } finally {
    cleanupHarness(harness);
  }
});

test('migrates, verifies, and idempotently skips an exact signed encrypted set', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const migrated = runMigration(harness, ['--set', setId]);
    assert.equal(migrated.status, 0, `${migrated.stdout}\n${migrated.stderr}`);
    assert.match(migrated.stdout, /migrated_verified/);
    for (const relative of [
      `db/db_${setId}.dump.gpg`,
      `uploads/uploads_${setId}.tar.gz.gpg`,
      `manifests/backup_${setId}.manifest.json`,
      `manifests/backup_${setId}.manifest.json.asc`,
    ]) assert.equal(fs.existsSync(remotePath(harness, relative)), true, relative);

    const before = fs.readFileSync(harness.rcloneLog, 'utf8');
    const rerun = runMigration(harness, ['--set', setId], { FAKE_NO_SIGNING_SECRET: '1' });
    assert.equal(rerun.status, 0, `${rerun.stdout}\n${rerun.stderr}`);
    assert.match(rerun.stdout, /skipped_verified/);
    const after = fs.readFileSync(harness.rcloneLog, 'utf8').slice(before.length);
    assert.doesNotMatch(after, /\.migration-/);
    const verifyOnly = runMigration(harness, ['--verify-only', setId], { FAKE_NO_SIGNING_SECRET: '1' });
    assert.equal(verifyOnly.status, 0, `${verifyOnly.stdout}\n${verifyOnly.stderr}`);
    assert.match(verifyOnly.stdout, /"status":"verified"/);
    const inventory = runMigration(harness);
    assert.equal(inventory.status, 0, `${inventory.stdout}\n${inventory.stderr}`);
    assert.match(inventory.stdout, /"retained_encrypted_staging_count": 4/);
    assert.match(inventory.stdout, /"unexpected_staging_count": 0/);
    assert.deepEqual(listMigrationTemp(harness), []);
  } finally {
    cleanupHarness(harness);
  }
});

test('backfills signed provenance without re-encrypting or overwriting an existing ciphertext pair', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    addCiphertextPair(harness, setId, true);
    const databaseBefore = fs.readFileSync(remotePath(harness, `db/db_${setId}.dump.gpg`));
    const uploadsBefore = fs.readFileSync(remotePath(harness, `uploads/uploads_${setId}.tar.gz.gpg`));
    const result = runMigration(harness, ['--set', setId]);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /provenance_backfilled_verified/);
    assert.match(result.stdout, /no_equivalence_claim/);
    assert.deepEqual(fs.readFileSync(remotePath(harness, `db/db_${setId}.dump.gpg`)), databaseBefore);
    assert.deepEqual(fs.readFileSync(remotePath(harness, `uploads/uploads_${setId}.tar.gz.gpg`)), uploadsBefore);
    const log = fs.readFileSync(harness.rcloneLog, 'utf8');
    assert.doesNotMatch(log, new RegExp(`\\.migration-${setId}.*(?:dump|tar\\.gz)\\.gpg -> fixture:fixture-bucket/(?:db|uploads)/`));
    assert.deepEqual(listMigrationTemp(harness), []);
  } finally {
    cleanupHarness(harness);
  }
});

test('backfills provenance for a ciphertext-only pair without claiming plaintext equivalence', () => {
  const harness = createHarness();
  try {
    addCiphertextPair(harness);
    const result = runMigration(harness, ['--set', setId]);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /provenance_backfilled_verified/);
    assert.match(result.stdout, /plaintext_unavailable/);
    assert.equal(fs.existsSync(remotePath(harness, `manifests/backup_${setId}.manifest.json`)), true);
    assert.equal(fs.existsSync(remotePath(harness, `manifests/backup_${setId}.manifest.json.asc`)), true);
    assert.deepEqual(listMigrationTemp(harness), []);
  } finally {
    cleanupHarness(harness);
  }
});

test('controlled-host equivalence validates decrypt, archive policy, byte identity, and hash identity', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const migrated = runMigration(harness, ['--set', setId]);
    assert.equal(migrated.status, 0, `${migrated.stdout}\n${migrated.stderr}`);
    const verified = runMigration(harness, ['--verify-decrypted-equivalence', setId], {
      FAKE_NO_SIGNING_SECRET: '1',
    });
    assert.equal(verified.status, 0, `${verified.stdout}\n${verified.stderr}`);
    assert.match(verified.stdout, /decrypted_equivalence_verified/);
    const mismatch = runMigration(harness, ['--verify-decrypted-equivalence', setId], {
      FAKE_DECRYPT_MISMATCH: '1',
      FAKE_NO_SIGNING_SECRET: '1',
    });
    assert.notEqual(mismatch.status, 0);
    assert.match(mismatch.stderr, /not byte\/hash equivalent/);
    assert.deepEqual(listMigrationTemp(harness), []);
  } finally {
    cleanupHarness(harness);
  }
});

test('controlled-host equivalence rejects missing or wrong decrypt secret before plaintext download', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const migrated = runMigration(harness, ['--set', setId]);
    assert.equal(migrated.status, 0, `${migrated.stdout}\n${migrated.stderr}`);

    for (const environment of [
      { FAKE_NO_DECRYPT_SECRET: '1', FAKE_NO_SIGNING_SECRET: '1' },
      { FAKE_DECRYPT_SECRET_FINGERPRINT: 'C'.repeat(40), FAKE_NO_SIGNING_SECRET: '1' },
    ]) {
      const logBefore = fs.readFileSync(harness.rcloneLog, 'utf8').length;
      const result = runMigration(harness, ['--verify-decrypted-equivalence', setId], environment);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /exact pinned decryption secret key/);
      const newLog = fs.readFileSync(harness.rcloneLog, 'utf8').slice(logBefore);
      assert.doesNotMatch(newLog, /copyto/);
      assert.deepEqual(listMigrationTemp(harness), []);
    }
  } finally {
    cleanupHarness(harness);
  }
});

test('rejects malformed identifiers, traversal, and globbing before provider inventory', () => {
  const harness = createHarness();
  try {
    for (const invalid of ['../../etc/passwd', '*', '20260701_010101/extra', 'scheduled_20260701']) {
      const result = runMigration(harness, ['--set', invalid]);
      assert.equal(result.status, 2, invalid);
      assert.match(result.stderr, /SET_ID must be an exact/);
    }
    assert.equal(fs.existsSync(harness.rcloneLog), false);
  } finally {
    cleanupHarness(harness);
  }
});

test('mutation requires green immutable B2 policy while default inventory remains read-only', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const bucketResponse = JSON.parse(fs.readFileSync(harness.bucketResponseFile, 'utf8'));
    bucketResponse.buckets[0].fileLockConfiguration.value.isFileLockEnabled = false;
    fs.writeFileSync(harness.bucketResponseFile, JSON.stringify(bucketResponse));

    const inventory = runMigration(harness);
    assert.equal(inventory.status, 0, `${inventory.stdout}\n${inventory.stderr}`);
    assert.match(inventory.stdout, /inventory_complete/);

    const mutation = runMigration(harness, ['--set', setId]);
    assert.notEqual(mutation.status, 0);
    assert.match(`${mutation.stdout}${mutation.stderr}`, /immutable private B2 policy is not verified/);
    const rcloneLog = fs.existsSync(harness.rcloneLog) ? fs.readFileSync(harness.rcloneLog, 'utf8') : '';
    assert.doesNotMatch(rcloneLog, /copyto/);
    assert.deepEqual(listMigrationTemp(harness), []);
    assert.equal(fs.existsSync(remotePath(harness, `db/db_${setId}.dump`)), true);
    assert.equal(fs.existsSync(remotePath(harness, `uploads/uploads_${setId}.tar.gz`)), true);
  } finally {
    cleanupHarness(harness);
  }
});

test('mutation proves the exact pinned signing secret key before downloading plaintext', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const result = runMigration(harness, ['--set', setId], {
      FAKE_SIGNING_SECRET_FINGERPRINT: 'C'.repeat(40),
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /exact pinned secret key/);
    const rcloneLog = fs.existsSync(harness.rcloneLog) ? fs.readFileSync(harness.rcloneLog, 'utf8') : '';
    assert.doesNotMatch(rcloneLog, /copyto/);
    assert.deepEqual(listMigrationTemp(harness), []);
  } finally {
    cleanupHarness(harness);
  }
});

test('fails closed on orphan, duplicate, hidden-version ambiguity, and unsafe archive links', () => {
  const scenarios = [
    { setup: (h) => fs.writeFileSync(remotePath(h, `db/db_${setId}.dump`), 'orphan\n'), environment: {}, message: /incomplete, orphaned, or duplicated/ },
    { setup: (h) => addPlaintextPair(h), environment: { FAKE_DUPLICATE_PATH: `db/db_${setId}.dump` }, message: /incomplete, orphaned, or duplicated/ },
    { setup: (h) => addPlaintextPair(h), environment: { FAKE_HIDDEN_PATH: `db/db_${setId}.dump` }, message: /incomplete, orphaned, or duplicated/ },
    { setup: (h) => addPlaintextPair(h, setId, { unsafeUploads: true }), environment: {}, message: /link or another unsafe entry type/ },
  ];
  for (const scenario of scenarios) {
    const harness = createHarness();
    try {
      scenario.setup(harness);
      const result = runMigration(harness, ['--set', setId], scenario.environment);
      assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
      assert.match(result.stderr, scenario.message);
      assert.deepEqual(listMigrationTemp(harness), []);
    } finally {
      cleanupHarness(harness);
    }
  }
});

test('hash mismatch, signature failure, and upload failure clean local plaintext', () => {
  const scenarios = [
    { environment: { FAKE_HASH_MISMATCH_PATH: `db/db_${setId}.dump` }, message: /SHA-1 verification failed/ },
    { environment: { FAKE_SIGNATURE_FAILURE: '1' }, message: /signature verification failed/i },
    { environment: { FAKE_UPLOAD_FAIL_PATTERN: 'uploads/.migration-' }, message: /staging upload failed/ },
  ];
  for (const scenario of scenarios) {
    const harness = createHarness();
    try {
      addPlaintextPair(harness);
      const result = runMigration(harness, ['--set', setId], scenario.environment);
      assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
      assert.match(result.stderr, scenario.message);
      assert.deepEqual(listMigrationTemp(harness), []);
      assert.equal(fs.existsSync(remotePath(harness, `db/db_${setId}.dump`)), true);
      assert.equal(fs.existsSync(remotePath(harness, `uploads/uploads_${setId}.tar.gz`)), true);
    } finally {
      cleanupHarness(harness);
    }
  }
});

test('verify-only rejects partial, duplicated, and manifest-mismatched encrypted destinations', () => {
  const partialHarness = createHarness();
  try {
    addCiphertextPair(partialHarness);
    fs.writeFileSync(remotePath(partialHarness, `manifests/backup_${setId}.manifest.json`), '{}\n');
    const partial = runMigration(partialHarness, ['--verify-only', setId]);
    assert.notEqual(partial.status, 0);
    assert.match(partial.stderr, /partial, duplicated, unsigned, or version-ambiguous/);
    assert.deepEqual(listMigrationTemp(partialHarness), []);
  } finally {
    cleanupHarness(partialHarness);
  }

  for (const scenario of ['duplicate', 'mismatch']) {
    const harness = createHarness();
    try {
      addPlaintextPair(harness);
      const migrated = runMigration(harness, ['--set', setId]);
      assert.equal(migrated.status, 0, `${migrated.stdout}\n${migrated.stderr}`);
      const environment = scenario === 'duplicate'
        ? { FAKE_DUPLICATE_PATH: `manifests/backup_${setId}.manifest.json` }
        : {};
      if (scenario === 'mismatch') {
        fs.appendFileSync(remotePath(harness, `db/db_${setId}.dump.gpg`), 'tamper\n');
      }
      const result = runMigration(harness, ['--verify-only', setId], environment);
      assert.notEqual(result.status, 0, `${scenario}: ${result.stdout}\n${result.stderr}`);
      assert.match(
        result.stderr,
        scenario === 'duplicate'
          ? /partial, duplicated, unsigned, or version-ambiguous/
          : /metadata, ciphertext hash, or byte size does not match/,
      );
      assert.deepEqual(listMigrationTemp(harness), []);
    } finally {
      cleanupHarness(harness);
    }
  }
});

test('concurrent destination appearance aborts before overwriting the destination', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const appearedPath = `db/db_${setId}.dump.gpg`;
    const result = runMigration(harness, ['--set', setId], { FAKE_APPEAR_PATH: appearedPath });
    assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stderr, /destination appeared concurrently|partial, duplicated, unsigned/);
    assert.equal(fs.readFileSync(remotePath(harness, appearedPath), 'utf8'), 'concurrent object\n');
    assert.equal(fs.existsSync(remotePath(harness, `uploads/uploads_${setId}.tar.gz.gpg`)), false);
    assert.deepEqual(listMigrationTemp(harness), []);
  } finally {
    cleanupHarness(harness);
  }
});

test('provider download-cap failure is explicit, cleans plaintext, and leaves remote unchanged', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const before = fs.readdirSync(remotePath(harness, 'db')).sort();
    const result = runMigration(harness, ['--set', setId], { FAKE_DOWNLOAD_DENY: '1' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /provider read capability and download quota/);
    assert.deepEqual(fs.readdirSync(remotePath(harness, 'db')).sort(), before);
    assert.equal(fs.readdirSync(remotePath(harness, 'manifests')).length, 0);
    assert.deepEqual(listMigrationTemp(harness), []);
  } finally {
    cleanupHarness(harness);
  }
});

test('signal cleanup removes downloaded plaintext without deleting remote plaintext', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const result = runMigration(harness, ['--set', setId], { FAKE_SIGNAL_AFTER_DOWNLOAD: '1' });
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /"status":"failed"/);
    assert.deepEqual(listMigrationTemp(harness), []);
    assert.equal(fs.existsSync(remotePath(harness, `db/db_${setId}.dump`)), true);
    assert.equal(fs.existsSync(remotePath(harness, `uploads/uploads_${setId}.tar.gz`)), true);
  } finally {
    cleanupHarness(harness);
  }
});

test('--all is serial and stops at the first malformed candidate set', () => {
  const harness = createHarness();
  const firstSet = '20260701_010100';
  const secondSet = '20260701_010200';
  try {
    fs.writeFileSync(remotePath(harness, `db/db_${firstSet}.dump`), 'orphan\n');
    addPlaintextPair(harness, secondSet);
    const result = runMigration(harness, ['--all']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /incomplete, orphaned, or duplicated/);
    assert.equal(fs.existsSync(remotePath(harness, `db/db_${secondSet}.dump.gpg`)), false);
    assert.deepEqual(listMigrationTemp(harness), []);
  } finally {
    cleanupHarness(harness);
  }
});
