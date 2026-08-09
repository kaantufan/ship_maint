#!/usr/bin/env node

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const manifestLibrary = path.join(root, 'scripts/lib/backup-manifest.sh');
const restoreOffsiteScript = path.join(root, 'scripts/restore-offsite.sh');
const setId = 'scheduled_20260716_030000';
const signingFingerprint = 'A'.repeat(40);

const writeExecutable = (filePath, contents) => {
  fs.writeFileSync(filePath, contents, { mode: 0o755 });
};

const sha256 = (filePath) => createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');

const invokeLibrary = (command, environment = {}) => spawnSync('bash', ['-c', `source "$MANIFEST_LIBRARY"; ${command}`], {
  encoding: 'utf8',
  env: {
    ...process.env,
    ...environment,
    MANIFEST_LIBRARY: manifestLibrary,
  },
});

const createCiphertextPair = (directory, selectedSetId = setId) => {
  fs.mkdirSync(directory, { recursive: true });
  const database = path.join(directory, `db_${selectedSetId}.dump.gpg`);
  const uploads = path.join(directory, `uploads_${selectedSetId}.tar.gz.gpg`);
  fs.writeFileSync(database, 'encrypted database fixture\n', { mode: 0o600 });

  const archiveRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-archive-root-'));
  try {
    fs.mkdirSync(path.join(archiveRoot, 'app/uploads'), { recursive: true });
    fs.writeFileSync(path.join(archiveRoot, 'app/uploads/document.txt'), 'encrypted uploads fixture\n');
    execFileSync('tar', ['-czf', uploads, '-C', archiveRoot, 'app/uploads']);
  } finally {
    fs.rmSync(archiveRoot, { force: true, recursive: true });
  }

  return { database, uploads };
};

const createManifest = (setDirectory, selectedSetId = setId) => {
  const database = path.join(setDirectory, `db_${selectedSetId}.dump.gpg`);
  const uploads = path.join(setDirectory, `uploads_${selectedSetId}.tar.gz.gpg`);
  const manifest = path.join(setDirectory, `backup_${selectedSetId}.manifest.json`);
  const result = invokeLibrary(
    'create_backup_manifest "$SET_ID" "$DATABASE" "$UPLOADS" "$MANIFEST"',
    {
      DATABASE: database,
      MANIFEST: manifest,
      SET_ID: selectedSetId,
      UPLOADS: uploads,
    },
  );
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  return manifest;
};

const installFakeGpg = (fakeBinDirectory) => {
  writeExecutable(path.join(fakeBinDirectory, 'gpg'), `#!/bin/bash
set -euo pipefail
printf '%s\\n' "$*" >> "\${GPG_LOG:-/dev/null}"
case " $* " in
  *" --list-secret-keys "*)
    printf 'sec:u:2048:1:0000000000000000:0:0:::::::\\n'
    printf 'fpr:::::::::%s:\\n' "\${FAKE_GPG_SECRET_FINGERPRINT:-${signingFingerprint}}"
    ;;
  *" --detach-sign "*)
    output=''
    while [ "$#" -gt 0 ]; do
      if [ "$1" = '--output' ]; then output="$2"; shift 2; else shift; fi
    done
    printf '%s\\n' '-----BEGIN PGP SIGNATURE-----' 'fixture' '-----END PGP SIGNATURE-----' > "$output"
    ;;
  *" --verify "*)
    if [ "\${FAKE_GPG_VERIFY_EXIT:-0}" -ne 0 ]; then exit "$FAKE_GPG_VERIFY_EXIT"; fi
    printf '[GNUPG:] VALIDSIG %s 2026-07-16 0 0 4 0 1 10 00\\n' "\${FAKE_GPG_VALID_FINGERPRINT:-${signingFingerprint}}"
    ;;
  *" --decrypt "*)
    output=''
    input=''
    while [ "$#" -gt 0 ]; do
      if [ "$1" = '--output' ]; then output="$2"; shift 2
      elif [ "$1" = '--decrypt' ]; then input="$2"; shift 2
      else shift
      fi
    done
    cp "$input" "$output"
    ;;
  *) exit 91 ;;
esac
`);
};

const createRestoreHarness = ({ manifests = 'signed', archive = 'safe' } = {}) => {
  const projectDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-signed-restore-'));
  const scriptsDirectory = path.join(projectDirectory, 'scripts');
  const libraryDirectory = path.join(scriptsDirectory, 'lib');
  const fakeBinDirectory = path.join(projectDirectory, 'fake-bin');
  const remoteDirectory = path.join(projectDirectory, 'remote');
  const remoteDbDirectory = path.join(remoteDirectory, 'db');
  const remoteUploadsDirectory = path.join(remoteDirectory, 'uploads');
  const remoteManifestDirectory = path.join(remoteDirectory, 'manifests');
  const harnessRestoreScript = path.join(scriptsDirectory, 'restore-offsite.sh');
  const gpgLog = path.join(projectDirectory, 'gpg.log');

  fs.mkdirSync(libraryDirectory, { recursive: true });
  fs.mkdirSync(fakeBinDirectory, { recursive: true });
  fs.mkdirSync(remoteDbDirectory, { recursive: true });
  fs.mkdirSync(remoteUploadsDirectory, { recursive: true });
  fs.mkdirSync(remoteManifestDirectory, { recursive: true });
  fs.copyFileSync(restoreOffsiteScript, harnessRestoreScript);
  fs.copyFileSync(manifestLibrary, path.join(libraryDirectory, 'backup-manifest.sh'));

  const pairDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-remote-pair-'));
  const pair = createCiphertextPair(pairDirectory);
  const remoteDatabase = path.join(remoteDbDirectory, path.basename(pair.database));
  const remoteUploads = path.join(remoteUploadsDirectory, path.basename(pair.uploads));
  fs.copyFileSync(pair.database, remoteDatabase);
  fs.copyFileSync(pair.uploads, remoteUploads);
  fs.rmSync(pairDirectory, { force: true, recursive: true });

  if (archive !== 'safe') {
    const unsafeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-unsafe-archive-'));
    try {
      if (archive === 'outside') {
        fs.writeFileSync(path.join(unsafeRoot, 'outside.txt'), 'outside uploads root\n');
        execFileSync('tar', ['-czf', remoteUploads, '-C', unsafeRoot, 'outside.txt']);
      } else if (archive === 'traversal') {
        fs.writeFileSync(path.join(unsafeRoot, 'source.txt'), 'path traversal fixture\n');
        const tarHelp = spawnSync('tar', ['--help'], { encoding: 'utf8' });
        const renameArguments = `${tarHelp.stdout}${tarHelp.stderr}`.includes('--transform')
          ? ['--transform', 's|^source.txt$|app/uploads/../../escape.txt|']
          : ['-s', '|^source.txt$|app/uploads/../../escape.txt|'];
        execFileSync('tar', [
          '-czf', remoteUploads, '-C', unsafeRoot, ...renameArguments, 'source.txt',
        ]);
      } else if (archive === 'symlink') {
        fs.mkdirSync(path.join(unsafeRoot, 'app/uploads'), { recursive: true });
        fs.symlinkSync('/etc/passwd', path.join(unsafeRoot, 'app/uploads/passwords'));
        execFileSync('tar', ['-czf', remoteUploads, '-C', unsafeRoot, 'app/uploads']);
      } else if (archive === 'hardlink') {
        fs.mkdirSync(path.join(unsafeRoot, 'app/uploads'), { recursive: true });
        const original = path.join(unsafeRoot, 'app/uploads/original.txt');
        fs.writeFileSync(original, 'hard-link fixture\n');
        fs.linkSync(original, path.join(unsafeRoot, 'app/uploads/duplicate.txt'));
        execFileSync('tar', ['-czf', remoteUploads, '-C', unsafeRoot, 'app/uploads']);
      } else {
        throw new Error(`unknown archive fixture: ${archive}`);
      }
    } finally {
      fs.rmSync(unsafeRoot, { force: true, recursive: true });
    }
  }

  if (manifests !== 'none') {
    const stagingDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-manifest-staging-'));
    try {
      const stagingDatabase = path.join(stagingDirectory, path.basename(remoteDatabase));
      const stagingUploads = path.join(stagingDirectory, path.basename(remoteUploads));
      fs.copyFileSync(remoteDatabase, stagingDatabase);
      fs.copyFileSync(remoteUploads, stagingUploads);
      const stagingManifest = createManifest(stagingDirectory);
      fs.copyFileSync(
        stagingManifest,
        path.join(remoteManifestDirectory, `backup_${setId}.manifest.json`),
      );
      if (manifests === 'signed') {
        fs.writeFileSync(
          path.join(remoteManifestDirectory, `backup_${setId}.manifest.json.asc`),
          'armored detached signature fixture\n',
          { mode: 0o600 },
        );
      }
    } finally {
      fs.rmSync(stagingDirectory, { force: true, recursive: true });
    }
  }

  writeExecutable(path.join(fakeBinDirectory, 'flock'), '#!/bin/bash\nexit 0\n');
  writeExecutable(path.join(fakeBinDirectory, 'pg_restore'), '#!/bin/bash\nexit 0\n');
  installFakeGpg(fakeBinDirectory);
  writeExecutable(path.join(fakeBinDirectory, 'rclone'), `#!/bin/bash
set -euo pipefail
case "$1" in
  lsf)
    case "$2" in
      */db/) directory="$REMOTE_ROOT/db" ;;
      */uploads/) directory="$REMOTE_ROOT/uploads" ;;
      */manifests/) directory="$REMOTE_ROOT/manifests" ;;
      *) exit 31 ;;
    esac
    find "$directory" -maxdepth 1 -type f -exec basename {} \\; | sort
    ;;
  copyto)
      relative="\${2#\${B2_REMOTE_NAME:-b2-backup}:\${B2_BUCKET}/}"
    cp "$REMOTE_ROOT/$relative" "$3"
    ;;
  *) exit 32 ;;
esac
`);

  const environment = {
    ...process.env,
    B2_BUCKET: 'private-fixture-bucket',
    BACKUP_SIGNING_FINGERPRINT: signingFingerprint,
    FAKE_GPG_VALID_FINGERPRINT: signingFingerprint,
    GPG_LOG: gpgLog,
    PATH: `${fakeBinDirectory}:${process.env.PATH}`,
    REMOTE_ROOT: remoteDirectory,
  };

  return {
    environment,
    gpgLog,
    harnessRestoreScript,
    projectDirectory,
    remoteDatabase,
    remoteDirectory,
    remoteManifestDirectory,
    remoteUploads,
  };
};

const runRestore = (harness, environment = {}) => spawnSync(
  'bash',
  [harness.harnessRestoreScript, setId],
  {
    encoding: 'utf8',
    env: { ...harness.environment, ...environment },
  },
);

test('creates a deterministic canonical v1 manifest bound to the exact encrypted set', () => {
  const fixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-manifest-canonical-'));
  try {
    const pair = createCiphertextPair(fixtureDirectory);
    const manifest = createManifest(fixtureDirectory);
    const expected = {
      version: 1,
      set_id: setId,
      kind: 'scheduled',
      timestamp: '20260716_030000',
      artifacts: {
        database: {
          path: `db/db_${setId}.dump.gpg`,
          sha256: sha256(pair.database),
          bytes: fs.statSync(pair.database).size,
        },
        uploads: {
          path: `uploads/uploads_${setId}.tar.gz.gpg`,
          sha256: sha256(pair.uploads),
          bytes: fs.statSync(pair.uploads).size,
        },
      },
    };
    assert.equal(fs.readFileSync(manifest, 'utf8'), `${JSON.stringify(expected)}\n`);
    assert.equal(fs.statSync(manifest).mode & 0o777, 0o600);

    const overwrite = invokeLibrary(
      'create_backup_manifest "$SET_ID" "$DATABASE" "$UPLOADS" "$MANIFEST"',
      { DATABASE: pair.database, MANIFEST: manifest, SET_ID: setId, UPLOADS: pair.uploads },
    );
    assert.equal(overwrite.status, 1);
    assert.match(overwrite.stderr, /Refusing to overwrite/);
  } finally {
    fs.rmSync(fixtureDirectory, { force: true, recursive: true });
  }
});

test('signing requires the exact full secret-key fingerprint and emits detached armor', () => {
  const fixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-manifest-signing-'));
  const fakeBinDirectory = path.join(fixtureDirectory, 'fake-bin');
  const gpgLog = path.join(fixtureDirectory, 'gpg.log');
  try {
    fs.mkdirSync(fakeBinDirectory);
    installFakeGpg(fakeBinDirectory);
    createCiphertextPair(fixtureDirectory);
    const manifest = createManifest(fixtureDirectory);
    const signature = `${manifest}.asc`;
    const environment = {
      FAKE_GPG_SECRET_FINGERPRINT: signingFingerprint,
      GPG_LOG: gpgLog,
      MANIFEST: manifest,
      PATH: `${fakeBinDirectory}:${process.env.PATH}`,
      SIGNATURE: signature,
      SIGNING_FINGERPRINT: signingFingerprint.toLowerCase(),
    };

    const signed = invokeLibrary(
      'sign_backup_manifest "$MANIFEST" "$SIGNATURE" "$SIGNING_FINGERPRINT"',
      environment,
    );
    assert.equal(signed.status, 0, `${signed.stdout}\n${signed.stderr}`);
    assert.match(fs.readFileSync(signature, 'utf8'), /BEGIN PGP SIGNATURE/);
    assert.equal(fs.statSync(signature).mode & 0o777, 0o600);
    assert.match(fs.readFileSync(gpgLog, 'utf8'), new RegExp(`--local-user ${signingFingerprint}!`));

    const shortFingerprint = invokeLibrary(
      'sign_backup_manifest "$MANIFEST" "$SECOND_SIGNATURE" ABCDEF12',
      { ...environment, SECOND_SIGNATURE: `${manifest}.short.asc` },
    );
    assert.equal(shortFingerprint.status, 1);
    assert.match(shortFingerprint.stderr, /40- or 64-character fingerprint/);

    const missingSecretKey = invokeLibrary(
      'sign_backup_manifest "$MANIFEST" "$SECOND_SIGNATURE" "$SIGNING_FINGERPRINT"',
      {
        ...environment,
        FAKE_GPG_SECRET_FINGERPRINT: 'B'.repeat(40),
        SECOND_SIGNATURE: `${manifest}.other.asc`,
      },
    );
    assert.equal(missingSecretKey.status, 1);
    assert.match(missingSecretKey.stderr, /exact pinned secret key/);
  } finally {
    fs.rmSync(fixtureDirectory, { force: true, recursive: true });
  }
});

test('verification pins exactly one VALIDSIG fingerprint and rejects ciphertext or set substitution', () => {
  const fixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-manifest-verification-'));
  const fakeBinDirectory = path.join(fixtureDirectory, 'fake-bin');
  try {
    fs.mkdirSync(fakeBinDirectory);
    installFakeGpg(fakeBinDirectory);
    const pair = createCiphertextPair(fixtureDirectory);
    const manifest = createManifest(fixtureDirectory);
    const signature = `${manifest}.asc`;
    fs.writeFileSync(signature, 'detached signature fixture\n');
    const baseEnvironment = {
      DATABASE: pair.database,
      EXPECTED_FINGERPRINT: signingFingerprint,
      FAKE_GPG_VALID_FINGERPRINT: signingFingerprint,
      MANIFEST: manifest,
      PATH: `${fakeBinDirectory}:${process.env.PATH}`,
      SET_ID: setId,
      SIGNATURE: signature,
      UPLOADS: pair.uploads,
    };
    const command = 'verify_backup_manifest "$MANIFEST" "$SIGNATURE" "$EXPECTED_FINGERPRINT" "$SET_ID" "$DATABASE" "$UPLOADS"';

    const verified = invokeLibrary(command, baseEnvironment);
    assert.equal(verified.status, 0, `${verified.stdout}\n${verified.stderr}`);

    const wrongSigner = invokeLibrary(command, {
      ...baseEnvironment,
      FAKE_GPG_VALID_FINGERPRINT: 'B'.repeat(40),
    });
    assert.equal(wrongSigner.status, 1);
    assert.match(wrongSigner.stderr, /exact pinned fingerprint/);

    fs.appendFileSync(pair.database, 'ciphertext tampering\n');
    const tampered = invokeLibrary(command, baseEnvironment);
    assert.equal(tampered.status, 1);
    assert.match(tampered.stderr, /ciphertext hash, or byte size/);
  } finally {
    fs.rmSync(fixtureDirectory, { force: true, recursive: true });
  }
});

test('signed encrypted restore verifies provenance before decrypt and commits owner-only artifacts', () => {
  const harness = createRestoreHarness();
  try {
    const restored = runRestore(harness);
    assert.equal(restored.status, 0, `${restored.stdout}\n${restored.stderr}`);
    assert.match(restored.stdout, /Signed backup manifest verified/);

    const backupDirectory = path.join(harness.projectDirectory, 'backups');
    const expectedArtifacts = [
      `backup_${setId}.manifest.json`,
      `backup_${setId}.manifest.json.asc`,
      `db_${setId}.dump`,
      `db_${setId}.dump.gpg`,
      `uploads_${setId}.tar.gz`,
      `uploads_${setId}.tar.gz.gpg`,
    ];
    for (const fileName of expectedArtifacts) {
      const artifact = path.join(backupDirectory, fileName);
      assert.equal(fs.existsSync(artifact), true, fileName);
      assert.equal(fs.statSync(artifact).mode & 0o777, 0o600, fileName);
    }
    const gpgCalls = fs.readFileSync(harness.gpgLog, 'utf8').trim().split('\n');
    const verifyIndex = gpgCalls.findIndex((entry) => entry.includes('--verify'));
    const decryptIndex = gpgCalls.findIndex((entry) => entry.includes('--decrypt'));
    assert.ok(verifyIndex >= 0 && decryptIndex > verifyIndex, gpgCalls.join('\n'));
  } finally {
    fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
  }
});

test('server-switch ciphertext-only retrieval never persists plaintext and removes its one private staging directory', () => {
  const harness = createRestoreHarness();
  const privateTempRoot = path.join(harness.projectDirectory, 'private-temp');
  try {
    fs.mkdirSync(privateTempRoot, { mode: 0o700 });
    const restored = spawnSync('bash', [harness.harnessRestoreScript, setId, '--ciphertext-only'], {
      encoding: 'utf8',
      env: { ...harness.environment, TMPDIR: privateTempRoot },
    });
    assert.equal(restored.status, 0, `${restored.stdout}\n${restored.stderr}`);

    const backupDirectory = path.join(harness.projectDirectory, 'backups');
    for (const fileName of [
      `backup_${setId}.manifest.json`,
      `backup_${setId}.manifest.json.asc`,
      `db_${setId}.dump.gpg`,
      `uploads_${setId}.tar.gz.gpg`,
    ]) {
      assert.equal(fs.existsSync(path.join(backupDirectory, fileName)), true, fileName);
    }
    assert.equal(fs.existsSync(path.join(backupDirectory, `db_${setId}.dump`)), false);
    assert.equal(fs.existsSync(path.join(backupDirectory, `uploads_${setId}.tar.gz`)), false);
    assert.doesNotMatch(fs.readFileSync(harness.gpgLog, 'utf8'), /--decrypt/);
    assert.deepEqual(fs.readdirSync(privateTempRoot), []);
  } finally {
    fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
  }
});

test('ciphertext-only retrieval rejects a plaintext downgrade before artifact commit', () => {
  const projectDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-ciphertext-downgrade-'));
  const scriptsDirectory = path.join(projectDirectory, 'scripts');
  const fakeBinDirectory = path.join(projectDirectory, 'fake-bin');
  try {
    fs.mkdirSync(scriptsDirectory);
    fs.mkdirSync(fakeBinDirectory);
    fs.copyFileSync(restoreOffsiteScript, path.join(scriptsDirectory, 'restore-offsite.sh'));
    writeExecutable(path.join(fakeBinDirectory, 'flock'), '#!/bin/sh\nexit 0\n');
    writeExecutable(path.join(fakeBinDirectory, 'rclone'), `#!/bin/sh
case "$1:$2" in
  lsf:*/db/) printf 'db_${setId}.dump\\n' ;;
  lsf:*/uploads/) printf 'uploads_${setId}.tar.gz\\n' ;;
  *) exit 90 ;;
esac
`);
    const result = spawnSync('bash', [
      path.join(scriptsDirectory, 'restore-offsite.sh'), setId, '--ciphertext-only',
    ], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ALLOW_PLAINTEXT_OFFSITE_RESTORE: 'true',
        B2_BUCKET: 'private-fixture-bucket',
        PATH: `${fakeBinDirectory}:${process.env.PATH}`,
      },
    });
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /refuses legacy plaintext off-site sets/);
    const backupFiles = fs.readdirSync(path.join(projectDirectory, 'backups'))
      .filter((fileName) => fileName !== '.restore.lock');
    assert.deepEqual(backupFiles, []);
  } finally {
    fs.rmSync(projectDirectory, { force: true, recursive: true });
  }
});

test('ciphertext-only retrieval cannot downgrade to unsigned encrypted provenance', () => {
  const harness = createRestoreHarness({ manifests: 'none' });
  try {
    const result = spawnSync('bash', [harness.harnessRestoreScript, setId, '--ciphertext-only'], {
      encoding: 'utf8',
      env: { ...harness.environment, ALLOW_UNSIGNED_ENCRYPTED_RESTORE: 'true' },
    });
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /requires complete signed backup provenance/);
    const backupFiles = fs.readdirSync(path.join(harness.projectDirectory, 'backups'))
      .filter((fileName) => fileName !== '.restore.lock');
    assert.deepEqual(backupFiles, []);
  } finally {
    fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
  }
});

test('encrypted restore rejects unsigned or partially signed provenance without a downgrade', () => {
  for (const manifests of ['none', 'manifest-only']) {
    const harness = createRestoreHarness({ manifests });
    try {
      const result = runRestore(harness, { ALLOW_UNSIGNED_ENCRYPTED_RESTORE: 'false' });
      assert.equal(result.status, 1, `${manifests}\n${result.stdout}\n${result.stderr}`);
      if (manifests === 'none') {
        assert.match(result.stdout, /legacy restore requires ALLOW_UNSIGNED_ENCRYPTED_RESTORE=true/);
      } else {
        assert.match(result.stdout, /incomplete or duplicated/);
        const bypassAttempt = runRestore(harness, { ALLOW_UNSIGNED_ENCRYPTED_RESTORE: 'true' });
        assert.equal(bypassAttempt.status, 1);
      }
      assert.doesNotMatch(fs.existsSync(harness.gpgLog) ? fs.readFileSync(harness.gpgLog, 'utf8') : '', /--decrypt/);
    } finally {
      fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
    }
  }
});

test('legacy unsigned encrypted restore requires the explicit override', () => {
  const harness = createRestoreHarness({ manifests: 'none' });
  try {
    const restored = runRestore(harness, { ALLOW_UNSIGNED_ENCRYPTED_RESTORE: 'true' });
    assert.equal(restored.status, 0, `${restored.stdout}\n${restored.stderr}`);
    assert.match(restored.stdout, /Explicitly restoring a legacy unsigned encrypted backup/);
  } finally {
    fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
  }
});

test('signed restore rejects a ciphertext mismatch before decrypt or artifact commit', () => {
  const harness = createRestoreHarness();
  try {
    fs.appendFileSync(harness.remoteDatabase, 'tampered after manifest creation\n');
    const result = runRestore(harness);
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stderr, /ciphertext hash, or byte size/);
    assert.doesNotMatch(fs.readFileSync(harness.gpgLog, 'utf8'), /--decrypt/);
    const backupFiles = fs.readdirSync(path.join(harness.projectDirectory, 'backups'))
      .filter((fileName) => fileName !== '.restore.lock');
    assert.deepEqual(backupFiles, []);
  } finally {
    fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
  }
});

test('uploads policy rejects out-of-scope, traversal, symlink, and hardlink entries', () => {
  for (const archive of ['outside', 'traversal', 'symlink', 'hardlink']) {
    const harness = createRestoreHarness({ archive, manifests: 'none' });
    try {
      const result = runRestore(harness, { ALLOW_UNSIGNED_ENCRYPTED_RESTORE: 'true' });
      assert.equal(result.status, 1, `${archive}\n${result.stdout}\n${result.stderr}`);
      assert.match(result.stdout, /Uploads archive contains/);
      const backupFiles = fs.readdirSync(path.join(harness.projectDirectory, 'backups'))
        .filter((fileName) => fileName !== '.restore.lock');
      assert.deepEqual(backupFiles, []);
    } finally {
      fs.rmSync(harness.projectDirectory, { force: true, recursive: true });
    }
  }
});

test('backup workflow publishes a secret-free freshness marker only after commit', () => {
  const script = fs.readFileSync(path.join(root, 'scripts', 'backup.sh'), 'utf8');
  assert.match(script, /last-backup\.json/);
  assert.match(script, /offsite_committed/);
  assert.match(script, /manifest_sha256/);
  assert.ok(script.indexOf('last-backup.json') > script.indexOf('Signed encrypted off-site set committed'));
});
