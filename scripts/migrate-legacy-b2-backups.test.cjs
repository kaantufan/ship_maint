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
const recipientSubkeyFingerprint = 'D'.repeat(40);
const signingFingerprint = 'B'.repeat(40);
const sourceSha = 'C'.repeat(40).toLowerCase();
const realTar = spawnSync('sh', ['-c', 'command -v tar'], { encoding: 'utf8' }).stdout.trim();
const discoveredPython = spawnSync('sh', ['-c', 'command -v python3'], { encoding: 'utf8' }).stdout.trim();
// Prefer Apple's system-signed interpreter for the flock shim. Under parallel
// test load, macOS can terminate framework-installed Python executables from a
// temporary harness via AppleSystemPolicy before the shim acquires its lock.
const realPython = process.platform === 'darwin' && fs.existsSync('/usr/bin/python3')
  ? '/usr/bin/python3'
  : discoveredPython;
const commandLineToolsDirectory = process.platform === 'darwin'
  && fs.existsSync('/Library/Developer/CommandLineTools')
  ? '/Library/Developer/CommandLineTools'
  : null;
const realNode = process.execPath;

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
  ['COMPARE_DEST', 'fixture-backup:other'],
  ['COPY_DEST', 'fixture-backup:other'],
  ['BACKUP_DIR', 'fixture-backup:other'],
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
  const backupDirectory = path.join(projectDirectory, 'backups');
  const rcloneLog = path.join(projectDirectory, 'rclone.log');
  const gpgLog = path.join(projectDirectory, 'gpg.log');
  const versionsFile = path.join(projectDirectory, 'versions.txt');
  const authorizationFile = path.join(projectDirectory, 'authorization.json');
  const bucketResponseFile = path.join(projectDirectory, 'bucket-response.json');
  const harnessScript = path.join(scriptsDirectory, 'migrate-legacy-b2-backups.sh');

  for (const directory of [libraryDirectory, fakeBinDirectory, remoteDirectory, tempParent, backupDirectory]) {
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

const rawArgs = process.argv.slice(2);
if (process.env.FAKE_REQUIRE_PINNED_CONFIG === '1'
    && rawArgs[0] !== 'config' && !rawArgs.includes('--config')) {
  process.stderr.write('unpinned rclone invocation\\n');
  process.exit(92);
}
const args = rawArgs.filter((argument, index, all) => {
  if (argument === '--config') return false;
  if (index > 0 && all[index - 1] === '--config') return false;
  return true;
});
const remotePrefix = process.env.B2_REMOTE_NAME + ':fixture-bucket';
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
  Hashes: process.env.FAKE_MISSING_SHA1_PATH === relative
    ? {}
    : { 'SHA-1': process.env.FAKE_HASH_MISMATCH_PATH === relative ? '0'.repeat(40) : sha1(filePath) },
});
const versionName = (relative) => relative.replace(/(\\.[^/.]+)$/, '-v2026-07-16-120000-000$1');

if (args[0] === 'config' && args[1] === 'show') {
  if (process.env.FAKE_REQUIRE_OWNER_ONLY_CONFIG === '1' && !rawArgs.includes('--config')
      && (fs.fstatSync(1).mode & 0o777) !== 0o600) {
    process.stderr.write('rclone contract snapshot was not owner-only while written\\n');
    process.exit(93);
  }
  process.stdout.write('[' + process.env.B2_REMOTE_NAME + ']\\ntype = b2\\nhard_delete = false\\naccount = hidden\\nkey = hidden\\n'
    + (process.env.FAKE_RCLONE_CONFIG_EXTRA || ''));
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
      const historicalPath = process.env.FAKE_RAW_VERSION_PATH || versionName(canonical);
      objects.push({ Path: historicalPath, Name: path.basename(historicalPath), Size: 1, Hashes: { 'SHA-1': '1'.repeat(40) } });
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
    if (process.env.FAKE_INNER_APPEAR_PATH === relative && !fs.existsSync(target)) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, 'inner concurrent object\\n');
      fs.appendFileSync(process.env.VERSIONS_FILE, relative + '\\n');
      log('inner-concurrent ' + relative);
    }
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
printf '%s\\n' "$*" >> "$GPG_LOG"
query=''
for argument in "$@"; do query="$argument"; done
case " $* " in
  *" --list-secret-keys "*)
    if [ "$query" = '${signingFingerprint}' ]; then
      if [ "\${FAKE_NO_SIGNING_SECRET:-0}" = 1 ]; then exit 0; fi
      fingerprint="\${FAKE_SIGNING_SECRET_FINGERPRINT:-${signingFingerprint}}"
    elif [ "$query" = '${recipientFingerprint}' ] || [ "$query" = '${recipientSubkeyFingerprint}' ]; then
      if [ "\${FAKE_NO_DECRYPT_SECRET:-0}" = 1 ]; then exit 0; fi
      fingerprint="\${FAKE_DECRYPT_SECRET_FINGERPRINT:-${recipientSubkeyFingerprint}}"
    else
      exit 49
    fi
    if [ "$query" = '${recipientFingerprint}' ] || [ "$query" = '${recipientSubkeyFingerprint}' ]; then
      printf 'sec:u:2048:1:0000000000000000:0:0:::::c::::\\n'
      printf 'fpr:::::::::%s:\\n' '${recipientFingerprint}'
      if [ "\${FAKE_NO_DECRYPT_SECRET:-0}" != 1 ]; then
        printf 'ssb:u:2048:1:1111111111111111:0:0:::::e::::\\n'
        printf 'fpr:::::::::%s:\\n' "$fingerprint"
      fi
    else
      printf 'sec:u:2048:1:0000000000000000:0:0:::::sc::::\\n'
      printf 'fpr:::::::::%s:\\n' "$fingerprint"
    fi
    ;;
  *" --list-keys "*)
    if [ "$query" = '${signingFingerprint}' ]; then
      fingerprint="\${FAKE_SIGNING_PUBLIC_FINGERPRINT:-${signingFingerprint}}"
    elif [ "$query" = '${recipientFingerprint}' ]; then
      fingerprint="\${FAKE_RECIPIENT_PUBLIC_FINGERPRINT:-${recipientFingerprint}}"
    else
      exit 50
    fi
    if [ "$query" = '${recipientFingerprint}' ]; then
      printf 'pub:u:2048:1:0000000000000000:0:0:::::c::::\\n'
      printf 'fpr:::::::::%s:\\n' "$fingerprint"
      if [ "\${FAKE_NO_ENCRYPTION_SUBKEY:-0}" != 1 ]; then
        printf 'sub:u:2048:1:1111111111111111:0:0:::::e::::\\n'
        printf 'fpr:::::::::%s:\\n' "\${FAKE_RECIPIENT_SUBKEY_FINGERPRINT:-${recipientSubkeyFingerprint}}"
      fi
      if [ "\${FAKE_SECOND_ENCRYPTION_SUBKEY:-0}" = 1 ]; then
        printf 'sub:u:2048:1:2222222222222222:0:0:::::e::::\\n'
        printf 'fpr:::::::::%s:\\n' '${'E'.repeat(40)}'
      fi
    else
      printf 'pub:u:2048:1:0000000000000000:0:0:::::sc::::\\n'
      printf 'fpr:::::::::%s:\\n' "$fingerprint"
    fi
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
    printf '[GNUPG:] DECRYPTION_KEY %s %s u\\n' \
      "\${FAKE_DECRYPTION_KEY_FINGERPRINT:-${recipientSubkeyFingerprint}}" \
      "\${FAKE_DECRYPTION_PRIMARY_FINGERPRINT:-${recipientFingerprint}}" >&3
    if [ "\${FAKE_DUPLICATE_DECRYPTION_STATUS:-0}" = 1 ]; then
      printf '[GNUPG:] DECRYPTION_KEY %s %s u\\n' \
        "\${FAKE_DECRYPTION_KEY_FINGERPRINT:-${recipientSubkeyFingerprint}}" \
        "\${FAKE_DECRYPTION_PRIMARY_FINGERPRINT:-${recipientFingerprint}}" >&3
    fi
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
  writeExecutable(path.join(fakeBinDirectory, 'flock'), `#!${realPython}
import fcntl
import sys

nonblocking = '-n' in sys.argv[1:]
descriptor = int(sys.argv[-1])
operation = fcntl.LOCK_EX | (fcntl.LOCK_NB if nonblocking else 0)
try:
    fcntl.flock(descriptor, operation)
except BlockingIOError:
    raise SystemExit(1)
`);
  writeExecutable(path.join(fakeBinDirectory, 'node'), `#!/bin/bash
set -euo pipefail
if [ "\${FAKE_ALL_ENUMERATION_FAILURE:-0}" = 1 ] && [ "\${1:-}" = '-' ]; then
  input_file="$(mktemp "\${TMPDIR:-/tmp}/neryth-node-stdin.XXXXXX")"
  trap 'rm -f -- "$input_file"' EXIT
  cat > "$input_file"
  if grep -Fq 'for (const set of inventory.sets)' "$input_file"; then
    exit 77
  fi
  set +e
  "$REAL_NODE" "$@" < "$input_file"
  status=$?
  set -e
  exit "$status"
fi
exec "$REAL_NODE" "$@"
`);
  writeExecutable(path.join(fakeBinDirectory, 'git'), `#!/bin/bash
set -euo pipefail
if [ "\${1:-}" = -C ] && [ "\${3:-}" = rev-parse ] \
  && [ "\${4:-}" = --verify ] && [ "\${5:-}" = 'HEAD^{commit}' ]; then
  printf '%s\\n' '${sourceSha}'
  exit 0
fi
exit 2
`);

  const environment = {
    ...process.env,
    ...(commandLineToolsDirectory ? { DEVELOPER_DIR: commandLineToolsDirectory } : {}),
    B2_BUCKET: 'fixture-bucket',
    B2_AUTHORIZATION_FILE: authorizationFile,
    B2_BUCKET_RESPONSE_FILE: bucketResponseFile,
    B2_REMOTE_NAME: 'fixture',
    BACKUP_GPG_RECIPIENT: recipientFingerprint,
    BACKUP_SIGNING_FINGERPRINT: signingFingerprint,
    GPG_LOG: gpgLog,
    MIGRATION_TMPDIR: tempParent,
    PATH: `${fakeBinDirectory}:${process.env.PATH}`,
    RCLONE_LOG: rcloneLog,
    REAL_NODE: realNode,
    REAL_TAR: realTar,
    REMOTE_FS: remoteDirectory,
    TAR_LOG: path.join(projectDirectory, 'tar.log'),
    VERSIONS_FILE: versionsFile,
  };

  return {
    environment,
    authorizationFile,
    backupDirectory,
    bucketResponseFile,
    fakeBinDirectory,
    gpgLog,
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

test('rejects every effective rclone contract override before any transfer', () => {
  const remoteName = 'fixture-backup';

  for (const environment of rcloneContractOverrideScenarios(remoteName)) {
    const harness = createHarness();
    try {
      addPlaintextPair(harness);
      const result = runMigration(harness, ['--set', setId], {
        ...environment,
        B2_REMOTE_NAME: remoteName,
      });
      assert.notEqual(result.status, 0, `${JSON.stringify(environment)}\n${result.stdout}\n${result.stderr}`);
      assert.match(result.stderr, /rclone environment override/i);
      const log = fs.existsSync(harness.rcloneLog) ? fs.readFileSync(harness.rcloneLog, 'utf8') : '';
      assert.doesNotMatch(log, /copyto/);
    } finally {
      cleanupHarness(harness);
    }
  }
});

test('migration permits unrelated global, B2, and named-remote rclone tuning', () => {
  const remoteName = 'fixture-backup';

  for (const environment of unrelatedRcloneTuningScenarios(remoteName)) {
    const harness = createHarness();
    try {
      const result = runMigration(harness, [], {
        ...environment,
        B2_REMOTE_NAME: remoteName,
      });
      assert.equal(result.status, 0, `${JSON.stringify(environment)}\n${result.stdout}\n${result.stderr}`);
      assert.match(result.stdout, /"mode":"inventory"/);
      assert.doesNotMatch(`${result.stdout}${result.stderr}`, /rclone environment override/i);
    } finally {
      cleanupHarness(harness);
    }
  }
});

test('migration rejects unsafe encoding and per-remote global config before inventory', () => {
  for (const configLine of [
    'lifecycle = 1\\n',
    'encoding = Slash,Del,Ctl,InvalidUtf8,Dot\\n',
    'global.dry_run = true\\n',
    'override.no_check_certificate = true\\n',
    'global.b2_encoding = Slash,Del,Ctl,InvalidUtf8,Dot\\n',
  ]) {
    const harness = createHarness();
    try {
      const result = runMigration(harness, [], { FAKE_RCLONE_CONFIG_EXTRA: configLine });
      assert.notEqual(result.status, 0, `${configLine}\n${result.stdout}\n${result.stderr}`);
      assert.match(result.stderr, /must not configure .*overrides/i);
    } finally {
      cleanupHarness(harness);
    }
  }
});

test('pins one owner-only rclone config snapshot across inventory, attestation, and transfers', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const result = runMigration(harness, ['--set', setId], {
      FAKE_REQUIRE_OWNER_ONLY_CONFIG: '1',
      FAKE_REQUIRE_PINNED_CONFIG: '1',
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.equal(fs.existsSync(remotePath(harness, `db/db_${setId}.dump.gpg`)), true);
    assert.deepEqual(listMigrationTemp(harness), []);
  } finally {
    cleanupHarness(harness);
  }
});

test('inventories malformed current and hidden plaintext and blocks mutation', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const malformedCurrent = 'db/db_customer-export.dump';
    const malformedHidden = 'uploads/uploads_customer-export.tar.gz';
    fs.writeFileSync(remotePath(harness, malformedCurrent), 'unexpected plaintext\n');
    fs.appendFileSync(harness.versionsFile, `${malformedHidden}\n`);

    const inventory = runMigration(harness);
    assert.equal(inventory.status, 0, `${inventory.stdout}\n${inventory.stderr}`);
    assert.match(inventory.stdout, /"current_unexpected_plaintext_count": 1/);
    assert.match(inventory.stdout, /"historical_unexpected_plaintext_count": 1/);
    assert.match(inventory.stdout, /db_customer-export\.dump/);
    assert.match(inventory.stdout, /uploads_customer-export/);

    const mutation = runMigration(harness, ['--set', setId]);
    assert.notEqual(mutation.status, 0);
    assert.match(mutation.stderr, /unexpected remote backup objects or versions/i);
    const log = fs.existsSync(harness.rcloneLog) ? fs.readFileSync(harness.rcloneLog, 'utf8') : '';
    assert.doesNotMatch(log, /copyto/);
  } finally {
    cleanupHarness(harness);
  }
});

test('pins the encryption-capable subkey and rejects a different actual decryption key', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const migrated = runMigration(harness, ['--set', setId]);
    assert.equal(migrated.status, 0, `${migrated.stdout}\n${migrated.stderr}`);
    assert.match(
      fs.readFileSync(harness.gpgLog, 'utf8'),
      new RegExp(`--recipient ${recipientSubkeyFingerprint}!`),
    );

    const wrongKey = runMigration(harness, ['--verify-decrypted-equivalence', setId], {
      FAKE_DECRYPTION_KEY_FINGERPRINT: 'C'.repeat(40),
      FAKE_NO_SIGNING_SECRET: '1',
    });
    assert.notEqual(wrongKey.status, 0);
    assert.match(wrongKey.stderr, /exact pinned encryption key/i);
    assert.deepEqual(listMigrationTemp(harness), []);
  } finally {
    cleanupHarness(harness);
  }
});

test('decrypted equivalence rejects duplicate DECRYPTION_KEY status records', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const migrated = runMigration(harness, ['--set', setId]);
    assert.equal(migrated.status, 0, `${migrated.stdout}\n${migrated.stderr}`);

    const duplicatedStatus = runMigration(harness, ['--verify-decrypted-equivalence', setId], {
      FAKE_DUPLICATE_DECRYPTION_STATUS: '1',
    });
    assert.notEqual(duplicatedStatus.status, 0);
    assert.match(duplicatedStatus.stderr, /exactly one DECRYPTION_KEY status/i);
    assert.deepEqual(listMigrationTemp(harness), []);
  } finally {
    cleanupHarness(harness);
  }
});

test('rejects a configured primary that has no usable encryption subkey', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const result = runMigration(harness, ['--set', setId], {
      FAKE_NO_ENCRYPTION_SUBKEY: '1',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /usable encryption subkey/i);
    const log = fs.existsSync(harness.rcloneLog) ? fs.readFileSync(harness.rcloneLog, 'utf8') : '';
    assert.doesNotMatch(log, /copyto/);
  } finally {
    cleanupHarness(harness);
  }
});

test('fails closed when the configured primary has ambiguous encryption subkeys', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const result = runMigration(harness, ['--set', setId], {
      FAKE_SECOND_ENCRYPTION_SUBKEY: '1',
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /explicit encryption subkey fingerprint/i);
    const log = fs.existsSync(harness.rcloneLog) ? fs.readFileSync(harness.rcloneLog, 'utf8') : '';
    assert.doesNotMatch(log, /copyto/);

    const pinned = runMigration(harness, ['--set', setId], {
      BACKUP_GPG_ENCRYPTION_SUBKEY_FINGERPRINT: recipientSubkeyFingerprint,
      FAKE_SECOND_ENCRYPTION_SUBKEY: '1',
    });
    assert.equal(pinned.status, 0, `${pinned.stdout}\n${pinned.stderr}`);
    assert.match(
      fs.readFileSync(harness.gpgLog, 'utf8'),
      new RegExp(`--recipient ${recipientSubkeyFingerprint}!`),
    );
  } finally {
    cleanupHarness(harness);
  }
});

test('shared backup writer lock blocks migration before any provider transfer', async () => {
  const harness = createHarness();
  const lockPath = path.join(harness.backupDirectory, '.backup.lock');
  const readyPath = path.join(harness.projectDirectory, 'lock-ready');
  const holder = require('node:child_process').spawn('bash', ['-c', [
    `exec 9>"${lockPath}"`,
    'flock 9',
    `touch "${readyPath}"`,
    'sleep 10',
  ].join('; ')], { env: harness.environment, stdio: 'ignore' });
  try {
    addPlaintextPair(harness);
    for (let attempt = 0; attempt < 100 && !fs.existsSync(readyPath); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(fs.existsSync(readyPath), true, 'lock holder did not acquire the test lock');
    const result = runMigration(harness, ['--set', setId]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /backup writer is already running/i);
    const log = fs.existsSync(harness.rcloneLog) ? fs.readFileSync(harness.rcloneLog, 'utf8') : '';
    assert.doesNotMatch(log, /copyto/);
  } finally {
    holder.kill('SIGTERM');
    await new Promise((resolve) => holder.once('exit', resolve));
    cleanupHarness(harness);
  }
});

test('an inner promotion race fails closed and preserves the concurrent object', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const appearedPath = `db/db_${setId}.dump.gpg`;
    const result = runMigration(harness, ['--set', setId], { FAKE_INNER_APPEAR_PATH: appearedPath });
    assert.notEqual(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.equal(fs.readFileSync(remotePath(harness, appearedPath), 'utf8'), 'inner concurrent object\n');
    assert.equal(fs.existsSync(remotePath(harness, `manifests/backup_${setId}.manifest.json.asc`)), false);
    assert.deepEqual(listMigrationTemp(harness), []);
  } finally {
    cleanupHarness(harness);
  }
});

test('--all migrates multiple sets serially and emits complete evidence', () => {
  const harness = createHarness();
  const firstSet = '20260701_010100';
  const secondSet = '20260701_010200';
  try {
    addPlaintextPair(harness, firstSet);
    addPlaintextPair(harness, secondSet);
    const result = runMigration(harness, ['--all']);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /processed_2_sets/);
    for (const selectedSet of [firstSet, secondSet]) {
      assert.equal(fs.existsSync(remotePath(harness, `db/db_${selectedSet}.dump.gpg`)), true);
      assert.equal(fs.existsSync(remotePath(harness, `manifests/backup_${selectedSet}.manifest.json.asc`)), true);
    }
  } finally {
    cleanupHarness(harness);
  }
});

test('--all fails closed when candidate-set enumeration fails', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const result = runMigration(harness, ['--all'], {
      FAKE_ALL_ENUMERATION_FAILURE: '1',
    });
    assert.notEqual(result.status, 0);
    const log = fs.existsSync(harness.rcloneLog) ? fs.readFileSync(harness.rcloneLog, 'utf8') : '';
    assert.doesNotMatch(log, /copyto/);
    assert.deepEqual(listMigrationTemp(harness), []);
  } finally {
    cleanupHarness(harness);
  }
});

test('missing native B2 SHA-1 metadata fails closed before promotion', () => {
  const harness = createHarness();
  try {
    addPlaintextPair(harness);
    const result = runMigration(harness, ['--set', setId], {
      FAKE_MISSING_SHA1_PATH: `db/db_${setId}.dump`,
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /lacks exact native B2 size\/SHA-1 metadata/);
    assert.equal(fs.existsSync(remotePath(harness, `db/db_${setId}.dump.gpg`)), false);
  } finally {
    cleanupHarness(harness);
  }
});
