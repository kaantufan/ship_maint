#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const crypto = require('node:crypto');
const {
  createFixture,
  expectedSha,
} = require('./deploy-email-quiesce.test.cjs');

const root = path.resolve(__dirname, '..');
const deploySource = fs.readFileSync(path.join(root, 'scripts/deploy.sh'), 'utf8');
const approvalVerifier = path.join(root, 'scripts/verify-neryth-prod-12aug-approval.sh');

function wholeSecondUtc(milliseconds) {
  return new Date(Math.floor(milliseconds / 1000) * 1000).toISOString().replace('.000Z', 'Z');
}

function createTestSigner(directory, identity = 'fixture-owner') {
  const privateKey = path.join(directory, `signer-${crypto.randomUUID()}`);
  const generated = spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', privateKey], {
    encoding: 'utf8',
  });
  assert.equal(generated.status, 0, generated.stderr);
  const allowedSigners = path.join(directory, `allowed-signers-${crypto.randomUUID()}`);
  fs.writeFileSync(
    allowedSigners,
    `${identity} ${fs.readFileSync(`${privateKey}.pub`, 'utf8').trim()}\n`,
    { mode: 0o600 },
  );
  return { privateKey, allowedSigners };
}

function signApproval(approvalPath, signer) {
  const signature = spawnSync(
    'ssh-keygen',
    ['-Y', 'sign', '-f', signer.privateKey, '-n', 'neryth-prod-12aug'],
    { input: fs.readFileSync(approvalPath), encoding: 'buffer' },
  );
  assert.equal(signature.status, 0, signature.stderr?.toString());
  fs.writeFileSync(`${approvalPath}.sig`, signature.stdout, { mode: 0o600 });
}

function protectedDeploy(fixture, extraArgs = [], extraEnv = {}) {
  const resume = extraArgs.includes('--resume-forward');
  const args = resume
    ? ['--resume-forward', '--expected-sha', expectedSha]
    : ['--branch', 'codex/Neryth_prod_12Aug', '--expected-sha', expectedSha, ...extraArgs];
  return spawnSync(
    'bash',
    [path.join(fixture.dir, 'scripts/deploy.sh'), ...args],
    {
      cwd: fixture.dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${path.join(fixture.dir, 'bin')}:${process.env.PATH}`,
        HOME: fixture.dir,
        NERYTH_STATE_DIR: path.join(fixture.dir, 'state'),
        DEPLOY_MIN_FREE_GB: '1',
        HARNESS_SCENARIO: fixture.scenarioFile,
        HARNESS_RUNTIME: fixture.runtimeFile,
        HARNESS_LOG: fixture.logFile,
        HARNESS_EXPECTED_SHA: expectedSha,
        ...extraEnv,
      },
    },
  );
}

function deployWithArgs(fixture, args, extraEnv = {}) {
  return spawnSync(
    'bash',
    [path.join(fixture.dir, 'scripts/deploy.sh'), ...args],
    {
      cwd: fixture.dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${path.join(fixture.dir, 'bin')}:${process.env.PATH}`,
        HOME: fixture.dir,
        NERYTH_STATE_DIR: path.join(fixture.dir, 'state'),
        DEPLOY_MIN_FREE_GB: '1',
        HARNESS_SCENARIO: fixture.scenarioFile,
        HARNESS_RUNTIME: fixture.runtimeFile,
        HARNESS_LOG: fixture.logFile,
        HARNESS_EXPECTED_SHA: expectedSha,
        ...extraEnv,
      },
    },
  );
}

test('protected release branch binds approval verifier before backup, fetch, build, or migration', () => {
  const verifier = deploySource.indexOf('verify-neryth-prod-12aug-approval.sh');
  const gate = deploySource.indexOf('verify_release_approval_before_mutation || exit 1');
  assert.ok(verifier >= 0 && gate >= 0, 'deploy must invoke the release approval verifier');
  for (const mutation of [
    'BACKUP_KIND=predeploy BACKUP_SOURCE_RELEASE_SHA="$RUNNING_RELEASE_SHA"',
    'git fetch --prune origin',
    'docker compose -f "$COMPOSE_FILE" build --no-cache',
    'backend npx prisma migrate deploy',
  ]) {
    const index = deploySource.indexOf(mutation);
    assert.ok(index > gate, `${mutation} must follow approval verification`);
  }
  assert.match(deploySource, /--approval/);
  assert.match(deploySource, /--evidence/);
  assert.match(deploySource, /--image-manifest/);
  assert.match(deploySource, /DEPLOY_APPROVAL_PATH=.*NERYTH_APPROVAL_PATH/);
  assert.match(deploySource, /DEPLOY_EVIDENCE_PATH=.*NERYTH_EVIDENCE_INDEX/);
  assert.match(deploySource, /DEPLOY_IMAGE_MANIFEST_PATH=.*NERYTH_IMAGE_MANIFEST_PATH/);
  assert.match(deploySource, /RESUME_FORWARD.*false|false.*RESUME_FORWARD/s);

  const lock = deploySource.indexOf('exec 9>"/tmp/neryth-deploy.lock"');
  const stateDirectory = deploySource.indexOf('mkdir -p "$STATE_DIR"');
  const markerSynthesis = deploySource.indexOf('write_deployed_marker "$RUNNING_RELEASE_SHA"');
  assert.ok(lock >= 0 && stateDirectory >= 0 && markerSynthesis >= 0);
  assert.ok(gate < lock, 'approval gate must run before the deployment lock is opened');
  assert.ok(gate < stateDirectory, 'approval gate must run before state directory creation');
  assert.ok(gate < markerSynthesis, 'approval gate must run before PREVIOUS_RELEASE_SHA can synthesize a marker');

  const builtIds = deploySource.indexOf('NEW_FRONTEND_IMAGE_ID="$(built_service_image_id frontend)"');
  const approvedDigestGate = deploySource.indexOf('verify_built_images_match_approved_manifest || false');
  const dependencyMutation = deploySource.indexOf('docker compose -f "$COMPOSE_FILE" up -d db redis');
  assert.ok(approvedDigestGate >= 0, 'post-build approved-image digest gate is required');
  assert.ok(builtIds >= 0 && dependencyMutation >= 0 && approvedDigestGate > builtIds && approvedDigestGate < dependencyMutation,
    'approved image digests must be checked after build identities and before dependency/app mutations');
});

test('missing external approval stops the protected release before any deployment mutation', (t) => {
  const fixture = createFixture(t);
  fs.copyFileSync(approvalVerifier, path.join(fixture.dir, 'scripts/verify-neryth-prod-12aug-approval.sh'));
  fs.chmodSync(path.join(fixture.dir, 'scripts/verify-neryth-prod-12aug-approval.sh'), 0o755);
  const backupMarker = path.join(fixture.dir, 'backup-called');
  fs.writeFileSync(path.join(fixture.dir, 'scripts/backup.sh'), `#!/bin/sh\ntouch "${backupMarker}"\nexit 0\n`, { mode: 0o755 });
  const fakeGit = path.join(fixture.dir, 'bin/git');
  fs.writeFileSync(fakeGit, fs.readFileSync(fakeGit, 'utf8').replace('release-test\\n', 'codex/Neryth_prod_12Aug\\n'), { mode: 0o755 });

  const result = protectedDeploy(fixture);

  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}\n${result.stderr}`, /READY_FOR_APPROVAL_NOT_DEPLOYED/);
  assert.equal(fs.existsSync(backupMarker), false, 'backup must not run without approval');
  const commands = fs.existsSync(fixture.logFile)
    ? fs.readFileSync(fixture.logFile, 'utf8')
    : '';
  assert.doesNotMatch(commands, /\["git","fetch"/);
  assert.doesNotMatch(commands, /"build"/);
  assert.doesNotMatch(commands, /"migrate","deploy"/);
});

test('protected empty-host bootstrap resolves an omitted branch before every mutation', (t) => {
  const fixture = createFixture(t);
  fs.copyFileSync(approvalVerifier, path.join(fixture.dir, 'scripts/verify-neryth-prod-12aug-approval.sh'));
  fs.chmodSync(path.join(fixture.dir, 'scripts/verify-neryth-prod-12aug-approval.sh'), 0o755);
  fs.rmSync(path.join(fixture.dir, 'state'), { recursive: true, force: true });
  const fakeGit = path.join(fixture.dir, 'bin/git');
  fs.writeFileSync(fakeGit, fs.readFileSync(fakeGit, 'utf8').replace('release-test\\n', 'codex/Neryth_prod_12Aug\\n'), { mode: 0o755 });

  const result = deployWithArgs(fixture, ['--bootstrap-empty-host', '--expected-sha', expectedSha]);

  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}\n${result.stderr}`, /external production approval path is required/);
  for (const relativePath of [
    'state',
    'state/deployed-sha',
    'state/approval-receipt.json',
    'backup-called',
  ]) {
    assert.equal(fs.existsSync(path.join(fixture.dir, relativePath)), false, `${relativePath} must not be created`);
  }
  const commands = fs.existsSync(fixture.logFile) ? fs.readFileSync(fixture.logFile, 'utf8') : '';
  assert.doesNotMatch(commands, /"fetch"|"build"|"migrate","deploy"/);
});

test('PREVIOUS_RELEASE_SHA cannot bypass approval or create a marker before the protected gate', (t) => {
  const fixture = createFixture(t);
  fs.copyFileSync(approvalVerifier, path.join(fixture.dir, 'scripts/verify-neryth-prod-12aug-approval.sh'));
  fs.chmodSync(path.join(fixture.dir, 'scripts/verify-neryth-prod-12aug-approval.sh'), 0o755);
  fs.rmSync(path.join(fixture.dir, 'state', 'deployed-sha'));
  const fakeGit = path.join(fixture.dir, 'bin/git');
  fs.writeFileSync(fakeGit, fs.readFileSync(fakeGit, 'utf8').replace('release-test\\n', 'codex/Neryth_prod_12Aug\\n'), { mode: 0o755 });

  const result = protectedDeploy(fixture, [], { PREVIOUS_RELEASE_SHA: 'b'.repeat(40) });

  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}\n${result.stderr}`, /READY_FOR_APPROVAL_NOT_DEPLOYED/);
  assert.equal(fs.existsSync(path.join(fixture.dir, 'state', 'deployed-sha')), false,
    'approval must run before PREVIOUS_RELEASE_SHA marker synthesis');
  assert.equal(fs.existsSync(path.join(fixture.dir, 'backup-called')), false);
  const commands = fs.existsSync(fixture.logFile) ? fs.readFileSync(fixture.logFile, 'utf8') : '';
  assert.doesNotMatch(commands, /"build"|"migrate","deploy"/);
});

test('protected --resume-forward requires an approval receipt before recovery', (t) => {
  const fixture = createFixture(t);
  fs.copyFileSync(approvalVerifier, path.join(fixture.dir, 'scripts/verify-neryth-prod-12aug-approval.sh'));
  fs.chmodSync(path.join(fixture.dir, 'scripts/verify-neryth-prod-12aug-approval.sh'), 0o755);
  const fakeGit = path.join(fixture.dir, 'bin/git');
  fs.writeFileSync(fakeGit, fs.readFileSync(fakeGit, 'utf8').replace('release-test\\n', 'codex/Neryth_prod_12Aug\\n'), { mode: 0o755 });

  const result = protectedDeploy(fixture, ['--resume-forward']);

  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}\n${result.stderr}`, /READY_FOR_APPROVAL_NOT_DEPLOYED|approval receipt/i);
  const commands = fs.existsSync(fixture.logFile) ? fs.readFileSync(fixture.logFile, 'utf8') : '';
  assert.doesNotMatch(commands, /"build"|"migrate","deploy"/);
});

test('deploy rejects the verifier test sentinel before any protected-branch mutation', (t) => {
  const fixture = createFixture(t);
  const fakeGit = path.join(fixture.dir, 'bin/git');
  fs.writeFileSync(fakeGit, fs.readFileSync(fakeGit, 'utf8').replace('release-test\\n', 'codex/Neryth_prod_12Aug\\n'), { mode: 0o755 });

  const result = protectedDeploy(fixture, [], { NERYTH_APPROVAL_TEST_SENTINEL: 'NERYTH_APPROVAL_VERIFIER_TEST_ONLY' });

  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}\n${result.stderr}`, /approval verifier test\/override variable/i);
  const commands = fs.existsSync(fixture.logFile) ? fs.readFileSync(fixture.logFile, 'utf8') : '';
  assert.doesNotMatch(commands, /"fetch"|"build"|"migrate","deploy"/);
});

test('approved protected deploy consumes prepared immutable images without rebuilding after approval', () => {
  const prepared = deploySource.indexOf('verify_prepared_images_before_mutation || exit 1');
  const gate = deploySource.indexOf('verify_release_approval_before_mutation || exit 1');
  const lock = deploySource.indexOf('exec 9>"/tmp/neryth-deploy.lock"');
  const build = deploySource.indexOf('docker compose -f "$COMPOSE_FILE" build --no-cache');
  const buildGuard = deploySource.indexOf('if [ "$USE_PREPARED_IMAGES" = true ]; then');
  assert.ok(prepared >= 0, 'prepared immutable image preflight is required');
  assert.ok(gate >= 0 && lock > prepared && prepared > gate,
    'prepared-image verification must happen after approval and before lock/state mutation');
  assert.ok(build >= 0 && buildGuard >= 0 && buildGuard < build,
    'no-cache build must be explicitly guarded behind the prepared-image path');
  assert.match(deploySource, /READY_FOR_APPROVAL_NOT_DEPLOYED: prepared image.*(?:missing|digest)/i);
  assert.match(
    deploySource,
    /verify_prepared_images_before_mutation\(\)[\s\S]*verify_frontend_image_release_identity "\$PREPARED_FRONTEND_IMAGE_ID"[\s\S]*USE_PREPARED_IMAGES=true/,
    'prepared frontend release identity must be part of the pre-mutation verifier',
  );
  assert.match(deploySource, /org\.opencontainers\.image\.revision/);
});

test('prepared image digest mismatch stops before backup, fetch, build, migration, or marker mutation', (t) => {
  const fixture = createFixture(t);
  const verifierImplementation = path.join(fixture.dir, 'scripts/verify-neryth-prod-12aug-approval-implementation.sh');
  fs.copyFileSync(approvalVerifier, verifierImplementation);
  fs.chmodSync(verifierImplementation, 0o755);
  fs.rmSync(path.join(fixture.dir, 'state', 'deployed-sha'));
  const evidencePath = path.join(fixture.dir, 'evidence.md');
  const evidence = 'prepared image evidence\n';
  fs.writeFileSync(evidencePath, evidence);
  const digest = (character) => `sha256:${character.repeat(64)}`;
  const manifestPath = path.join(fixture.dir, 'approved-images.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify({
    version: 1,
    sha: expectedSha,
    images: { backend: digest('9'), worker: digest('9'), frontend: digest('9') },
  })}\n`);
  const approvalPath = path.join(fixture.dir, 'approval.json');
  const now = Date.now();
  fs.writeFileSync(approvalPath, JSON.stringify({
    schemaVersion: 1,
    decision: 'APPROVED_FOR_PRODUCTION',
    releaseSha: expectedSha,
    imageManifestSha256: crypto.createHash('sha256').update(fs.readFileSync(manifestPath)).digest('hex'),
    evidenceIndexSha256: crypto.createHash('sha256').update(evidence).digest('hex'),
    approvedBy: 'fixture-owner',
    approvedAt: wholeSecondUtc(now - 60_000),
    expiresAt: wholeSecondUtc(now + 15 * 60_000),
    scope: 'Neryth_prod_12Aug',
  }), { mode: 0o600 });
  fs.chmodSync(manifestPath, 0o600);
  const signerDirectory = fs.mkdtempSync(path.join(fixture.dir, 'approval-signer-'));
  const signer = createTestSigner(signerDirectory);
  signApproval(approvalPath, signer);
  fs.writeFileSync(
    path.join(fixture.dir, 'scripts/verify-neryth-prod-12aug-approval.sh'),
    `#!/bin/sh\nexport NERYTH_REPO_ROOT=${JSON.stringify(fixture.dir)}\nexport NERYTH_APPROVAL_TEST_SENTINEL=NERYTH_APPROVAL_VERIFIER_TEST_ONLY\nexec bash ${JSON.stringify(verifierImplementation)} "$@" --test-allowed-signers ${JSON.stringify(signer.allowedSigners)}\n`,
    { mode: 0o755 },
  );
  const fakeGit = path.join(fixture.dir, 'bin/git');
  fs.writeFileSync(fakeGit, `#!/usr/bin/env node
const fs = require('node:fs');
let args = process.argv.slice(2);
if (args[0] === '-C') args = args.slice(2);
const evidence = ${JSON.stringify(evidence)};
fs.appendFileSync(process.env.HARNESS_LOG, JSON.stringify(['git', ...args]) + '\\n');
if (args[0] === 'branch' && args[1] === '--show-current') process.stdout.write('codex/Neryth_prod_12Aug\\n');
else if (args[0] === 'status' || (args[0] === 'status' && args[1] === '--porcelain')) process.stdout.write('');
else if (args[0] === 'rev-parse') process.stdout.write(process.env.HARNESS_EXPECTED_SHA + '\\n');
else if (args[0] === 'ls-tree') process.stdout.write('100644 blob ${'a'.repeat(40)}\\tevidence.md\\n');
else if (args[0] === 'show') process.stdout.write(evidence);
process.exit(0);
`, { mode: 0o755 });
  const backupMarker = path.join(fixture.dir, 'backup-called');
  fs.writeFileSync(path.join(fixture.dir, 'scripts/backup.sh'), `#!/bin/sh\ntouch "${backupMarker}"\nexit 0\n`, { mode: 0o755 });

  const result = protectedDeploy(fixture, [
    '--approval', approvalPath,
    '--evidence', evidencePath,
    '--image-manifest', manifestPath,
  ]);

  assert.notEqual(result.status, 0);
  assert.match(
    `${result.stdout}\n${result.stderr}`,
    /READY_FOR_APPROVAL_NOT_DEPLOYED: prepared image digest does not match the approved immutable manifest\./i,
  );
  assert.equal(fs.existsSync(path.join(fixture.dir, 'state', 'deployed-sha')), false);
  assert.equal(fs.existsSync(path.join(fixture.dir, 'state', 'approval-receipt.json')), false);
  assert.equal(fs.existsSync(backupMarker), false);
  const commands = fs.readFileSync(fixture.logFile, 'utf8');
  assert.doesNotMatch(commands, /"fetch"|"build"|"migrate","deploy"/);
});

test('manifest drift after approval preflight stops before prepared-image lookup or any mutation', (t) => {
  const fixture = createFixture(t);
  const fakeGit = path.join(fixture.dir, 'bin/git');
  fs.writeFileSync(fakeGit, fs.readFileSync(fakeGit, 'utf8').replace('release-test\\n', 'codex/Neryth_prod_12Aug\\n'), { mode: 0o755 });
  const manifestPath = path.join(fixture.dir, 'approved-images.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify({
    version: 1,
    sha: expectedSha,
    images: {
      backend: `sha256:${'3'.repeat(64)}`,
      worker: `sha256:${'3'.repeat(64)}`,
      frontend: `sha256:${'4'.repeat(64)}`,
    },
  })}\n`);
  const approvalPath = path.join(fixture.dir, 'approval.json');
  const evidencePath = path.join(fixture.dir, 'evidence.md');
  fs.writeFileSync(approvalPath, '{}\n');
  fs.writeFileSync(evidencePath, 'fixture evidence\n');
  fs.writeFileSync(path.join(fixture.dir, 'scripts/verify-neryth-prod-12aug-approval.sh'), '#!/bin/sh\necho APPROVAL_VALID_DRY_RUN\n', { mode: 0o755 });
  const realShasum = spawnSync('which', ['shasum'], { encoding: 'utf8' }).stdout.trim();
  assert.ok(realShasum, 'fixture host must provide shasum');
  const mutationCountPath = path.join(fixture.dir, 'manifest-hash-count');
  fs.writeFileSync(path.join(fixture.dir, 'bin/sha256sum'), `#!/bin/sh
if [ "$1" = "${manifestPath}" ]; then
  count=0
  if [ -f "${mutationCountPath}" ]; then count=$(cat "${mutationCountPath}"); fi
  count=$((count + 1))
  printf '%s' "$count" > "${mutationCountPath}"
  if [ "$count" -eq 2 ]; then printf ' ' >> "$1"; fi
fi
exec "${realShasum}" -a 256 "$@"
`, { mode: 0o755 });
  const backupMarker = path.join(fixture.dir, 'backup-called');
  fs.writeFileSync(path.join(fixture.dir, 'scripts/backup.sh'), `#!/bin/sh\ntouch "${backupMarker}"\nexit 0\n`, { mode: 0o755 });

  const result = protectedDeploy(fixture, [
    '--approval', approvalPath,
    '--evidence', evidencePath,
    '--image-manifest', manifestPath,
  ]);

  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}\n${result.stderr}`, /approved image manifest changed between preflight and prepared-image verification/i);
  assert.equal(fs.existsSync(path.join(fixture.dir, 'state', 'approval-receipt.json')), false);
  assert.equal(fs.existsSync(backupMarker), false);
  const commands = fs.readFileSync(fixture.logFile, 'utf8');
  assert.doesNotMatch(commands, /"images"|"fetch"|"build"|"migrate","deploy"/);
});
