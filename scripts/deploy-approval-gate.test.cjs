#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const {
  createFixture,
  expectedSha,
} = require('./deploy-email-quiesce.test.cjs');

const root = path.resolve(__dirname, '..');
const deploySource = fs.readFileSync(path.join(root, 'scripts/deploy.sh'), 'utf8');
const approvalVerifier = path.join(root, 'scripts/verify-neryth-prod-12aug-approval.sh');

function protectedDeploy(fixture) {
  return spawnSync(
    'bash',
    [path.join(fixture.dir, 'scripts/deploy.sh'), '--branch', 'codex/Neryth_prod_12Aug', '--expected-sha', expectedSha],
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
      },
    },
  );
}

test('protected release branch binds approval verifier before backup, fetch, build, or migration', () => {
  const verifier = deploySource.indexOf('verify-neryth-prod-12aug-approval.sh');
  const gate = deploySource.indexOf('verify_release_approval_before_mutation || exit 1');
  assert.ok(verifier >= 0 && gate >= 0, 'deploy must invoke the release approval verifier');
  for (const mutation of [
    'BACKUP_KIND=predeploy',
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
