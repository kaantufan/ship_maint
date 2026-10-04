#!/usr/bin/env node

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const {
  createFixture,
  runDeploy,
  commands,
  expectedSha,
  runningSha,
  migrationOne,
  migrationTwo,
  appliedRows,
  manualApprovalAppliedRows,
  manualApprovalMigration,
  mobileMigrationNames,
  mobileAppliedRows,
  oldAppImage,
  oldFrontendImage,
  newAppImage,
  newFrontendImage,
} = require('./deploy-email-quiesce.test.cjs');

function checksum(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function validManifest(fixture) {
  return {
    version: 1,
    expectedSha,
    runningReleaseSha: runningSha,
    migrations: [
      {
        name: migrationOne,
        checksum: checksum(path.join(fixture.dir, 'backend', 'prisma', 'migrations', migrationOne, 'migration.sql')),
      },
      {
        name: migrationTwo,
        checksum: checksum(path.join(fixture.dir, 'backend', 'prisma', 'migrations', migrationTwo, 'migration.sql')),
      },
    ],
    old: {
      backend: { containerId: 'old-backend-id', imageId: oldAppImage, configHash: 'old-backend-config' },
      worker: { containerId: 'old-worker-id', imageId: oldAppImage, configHash: 'old-worker-config' },
      frontend: { containerId: 'old-frontend-id', imageId: oldFrontendImage, configHash: 'old-frontend-config' },
    },
    new: {
      backend: { imageId: newAppImage },
      worker: { imageId: newAppImage },
      frontend: { imageId: newFrontendImage },
    },
  };
}


function completeManifest(fixture) {
  const manifest = validManifest(fixture);
  for (const name of [manualApprovalMigration, ...mobileMigrationNames]) manifest.migrations.push({
    name,
    checksum: checksum(path.join(fixture.dir, 'backend/prisma/migrations', name, 'migration.sql')),
  });
  manifest.environmentSha256 = checksum(path.join(fixture.dir, '.env'));
  return manifest;
}

function manifestPath(fixture) {
  return path.join(fixture.dir, 'state', 'email-quarantine-forward-recovery.json');
}

function writeManifest(fixture, manifest = validManifest(fixture)) {
  fs.writeFileSync(manifestPath(fixture), `${JSON.stringify(manifest)}\n`, { mode: 0o600 });
  const runtime = JSON.parse(fs.readFileSync(fixture.runtimeFile, 'utf8'));
  runtime.services.backend.running = false;
  runtime.services.worker.running = false;
  fs.writeFileSync(fixture.runtimeFile, JSON.stringify(runtime));
}

function setCommittedRuntime(fixture) {
  const runtime = JSON.parse(fs.readFileSync(fixture.runtimeFile, 'utf8'));
  runtime.services.backend = { id: 'new-backend-id', image: newAppImage, configHash: 'new-backend-config', running: true };
  runtime.services.worker = { id: 'new-worker-id', image: newAppImage, configHash: 'new-worker-config', running: true };
  runtime.services.frontend = { id: 'new-frontend-id', image: newFrontendImage, configHash: 'new-frontend-config', running: true };
  runtime.appReplaced = true;
  fs.writeFileSync(fixture.runtimeFile, JSON.stringify(runtime));
}

function runResume(fixture, extraEnv = {}, args = ['--resume-forward', '--expected-sha', expectedSha]) {
  return spawnSync('bash', [path.join(fixture.dir, 'scripts', 'deploy.sh'), ...args], {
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
  });
}

test('resume-forward requires the owner-only manifest', (t) => {
  const fixture = createFixture(t, { migrationRows: appliedRows });
  const result = runResume(fixture);
  assert.notEqual(result.status, 0);
  assert.equal(commands(fixture).some((entry) => entry.includes('build') || entry.includes('migrate')), false);
});

test('resume-forward never synthesizes a missing marker from PREVIOUS_RELEASE_SHA', (t) => {
  const fixture = createFixture(t, { migrationRows: appliedRows });
  writeManifest(fixture);
  fs.rmSync(path.join(fixture.dir, 'state', 'deployed-sha'));
  const result = runResume(fixture, { PREVIOUS_RELEASE_SHA: runningSha });
  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(path.join(fixture.dir, 'state', 'deployed-sha')), false);
});

for (const [name, mutate, extraEnv = {}] of [
  ['symlink marker', (fixture) => { fs.rmSync(path.join(fixture.dir, 'state', 'deployed-sha')); fs.symlinkSync('marker-target', path.join(fixture.dir, 'state', 'deployed-sha')); }],
  ['wrong-mode marker', (fixture) => fs.chmodSync(path.join(fixture.dir, 'state', 'deployed-sha'), 0o644)],
  ['wrong-owner marker', () => {}, { HARNESS_MARKER_WRONG_OWNER: 'true' }],
  ['malformed marker', (fixture) => fs.writeFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'not-a-sha\n', { mode: 0o600 })],
]) {
  test(`resume-forward rejects ${name}`, (t) => {
    const fixture = createFixture(t, { migrationRows: appliedRows });
    writeManifest(fixture);
    mutate(fixture);
    const result = runResume(fixture, extraEnv);
    assert.notEqual(result.status, 0);
    assert.equal(commands(fixture).some((entry) => entry.includes('up') && entry.includes('backend')), false);
  });
}

for (const [name, mutate] of [
  ['wrong schema', (manifest) => { manifest.version = 2; }],
  ['wrong expected SHA', (manifest) => { manifest.expectedSha = 'cccccccccccccccccccccccccccccccccccccccc'; }],
  ['stale running marker', (manifest) => { manifest.runningReleaseSha = 'cccccccccccccccccccccccccccccccccccccccc'; }],
  ['wrong migration name', (manifest) => { manifest.migrations[0].name = 'wrong'; }],
  ['wrong migration checksum', (manifest) => { manifest.migrations[0].checksum = '0'.repeat(64); }],
  ['missing new image field', (manifest) => { delete manifest.new.worker.imageId; }],
  ['extra untrusted field', (manifest) => { manifest.environment = { DATABASE_URL: 'forbidden' }; }],
]) {
  test(`resume-forward rejects ${name}`, (t) => {
    const fixture = createFixture(t, { migrationRows: appliedRows });
    const manifest = validManifest(fixture);
    mutate(manifest);
    writeManifest(fixture, manifest);
    const result = runResume(fixture);
    assert.notEqual(result.status, 0, name);
    assert.equal(commands(fixture).some((entry) => entry.includes('up') && entry.includes('backend')), false);
  });
}

test('resume-forward rejects a dirty checkout', (t) => {
  const fixture = createFixture(t, { dirty: true, migrationRows: appliedRows });
  writeManifest(fixture);
  const result = runResume(fixture);
  assert.notEqual(result.status, 0);
});

test('resume-forward rejects a checkout at the wrong SHA', (t) => {
  const fixture = createFixture(t, { migrationRows: appliedRows });
  writeManifest(fixture);
  const result = runResume(fixture, { HARNESS_EXPECTED_SHA: 'dddddddddddddddddddddddddddddddddddddddd' });
  assert.notEqual(result.status, 0);
});

for (const [name, migrationRows] of [
  ['pending migration', `${migrationOne}|a7f658442bea90c4e99c3c883e73fc8a2de1ad8eac84ed37a51dcb4417d55b50|100|1|0\n`],
  ['invalid migration history', `${migrationOne}|a7f658442bea90c4e99c3c883e73fc8a2de1ad8eac84ed37a51dcb4417d55b50|100|0|0\n`],
  ['malformed migration output', 'garbage\n'],
]) {
  test(`resume-forward rejects ${name}`, (t) => {
    const fixture = createFixture(t, { migrationRows });
    writeManifest(fixture);
    const result = runResume(fixture);
    assert.notEqual(result.status, 0);
    assert.equal(commands(fixture).some((entry) => entry.includes('up') && entry.includes('backend')), false);
  });
}

test('resume-forward rejects a missing recorded image', (t) => {
  const fixture = createFixture(t, {
    migrationRows: appliedRows,
    missingImage: newAppImage,
  });
  writeManifest(fixture);
  const result = runResume(fixture);
  assert.notEqual(result.status, 0);
});

for (const [name, scenario] of [
  ['recorded writer inspect ambiguity', { resumeInspectFail: 'old-backend-id' }],
  ['recorded writer absence-enumeration failure', { resumeInspectFail: 'old-backend-id', containerLsFail: true }],
  ['Compose writer enumeration failure', { resumeComposePsFail: true }],
]) {
  test(`resume-forward rejects ${name}`, (t) => {
    const fixture = createFixture(t, { migrationRows: appliedRows, ...scenario });
    writeManifest(fixture);
    const result = runResume(fixture);
    assert.notEqual(result.status, 0);
    assert.equal(commands(fixture).some((entry) => entry.includes('up') && entry.includes('backend')), false);
  });
}

test('resume-forward starts only recorded images without build, migrate, fetch, or old rollback', (t) => {
  const fixture = createFixture(t, { migrationRows: appliedRows });
  writeManifest(fixture);
  const result = runResume(fixture);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const entries = commands(fixture);
  assert.equal(entries.some((entry) => entry.includes('build')), false);
  assert.equal(entries.some((entry) => entry.includes('migrate') && entry.includes('deploy')), false);
  assert.equal(entries.some((entry) => entry[0] === 'git' && entry[1] === 'fetch'), false);
  assert.equal(entries.some((entry) => entry[0] === 'docker' && entry[1] === 'start'), false);
  const up = entries.find((entry) => entry[0] === 'docker' && entry.includes('up') && entry.includes('backend'));
  assert.ok(up?.includes('--no-build') && up?.includes('--no-deps'));
  assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(), expectedSha);
  assert.equal(fs.existsSync(manifestPath(fixture)), false);
});

test('resume-forward health failure stops new writers and retains old marker and manifest', (t) => {
  const fixture = createFixture(t, { migrationRows: appliedRows });
  writeManifest(fixture);
  const result = runResume(fixture, { HARNESS_HEALTH_FAIL: 'true' });
  assert.notEqual(result.status, 0);
  const entries = commands(fixture);
  assert.ok(entries.some((entry) => entry[0] === 'docker' && entry[1] === 'stop' && entry.includes('new-backend-id') && entry.includes('new-worker-id')));
  assert.equal(entries.some((entry) => entry[0] === 'docker' && entry[1] === 'start'), false);
  assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(), runningSha);
  assert.ok(fs.existsSync(manifestPath(fixture)));
});

test('resume-forward recovers after normal deploy replaced containers and failed health', (t) => {
  const fixture = createFixture(t);
  const failedDeploy = spawnSync('bash', [path.join(fixture.dir, 'scripts', 'deploy.sh'), '--branch', 'release-test', '--expected-sha', expectedSha, '--skip-backup'], {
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
      HARNESS_HEALTH_FAIL: 'true',
    },
  });
  assert.notEqual(failedDeploy.status, 0);
  const scenario = JSON.parse(fs.readFileSync(fixture.scenarioFile, 'utf8'));
  scenario.migrationRows = appliedRows;
  scenario.manualApprovalMigrationRows = manualApprovalAppliedRows;
  scenario.mobileMigrationRows = mobileAppliedRows;
  fs.writeFileSync(fixture.scenarioFile, JSON.stringify(scenario));
  const recovered = runResume(fixture);
  assert.equal(recovered.status, 0, recovered.stderr || recovered.stdout);
  assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(), expectedSha);
  assert.equal(fs.existsSync(manifestPath(fixture)), false);
});

test('resume-forward rejects normal-deploy arguments', (t) => {
  const fixture = createFixture(t, { migrationRows: appliedRows });
  writeManifest(fixture);
  const result = runResume(fixture, {}, ['--resume-forward', '--expected-sha', expectedSha, '--branch', 'release-test']);
  assert.notEqual(result.status, 0);
});

for (const mode of ['normal', 'resume']) {
  test(`${mode} command idempotently removes a matching manifest after committed marker`, (t) => {
    const fixture = createFixture(t, { migrationRows: appliedRows });
    writeManifest(fixture);
    setCommittedRuntime(fixture);
    fs.writeFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), `${expectedSha}\n`, { mode: 0o600 });
    const result = mode === 'normal' ? runDeploy(fixture) : runResume(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.equal(fs.existsSync(manifestPath(fixture)), false);
    assert.equal(commands(fixture).some((entry) => entry.includes('build') || entry.includes('migrate')), false);
  });
}

test('committed marker refuses a stale manifest instead of unlinking it', (t) => {
  const fixture = createFixture(t, { migrationRows: appliedRows });
  const manifest = validManifest(fixture);
  manifest.expectedSha = 'c'.repeat(40);
  writeManifest(fixture, manifest);
  fs.writeFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), `${expectedSha}\n`, { mode: 0o600 });
  const result = runResume(fixture);
  assert.notEqual(result.status, 0);
  assert.ok(fs.existsSync(manifestPath(fixture)));
});

for (const [name, failureEnv, rerun] of [
  ['signal after marker commit', { HARNESS_SIGNAL_AFTER_MARKER: 'SIGTERM' }, 'normal'],
  ['signal after manifest removal', { HARNESS_SIGNAL_AFTER_MANIFEST_REMOVE: 'SIGINT' }, 'resume'],
  ['manifest unlink failure', { HARNESS_MANIFEST_RM_FAIL: 'true' }, 'resume'],
]) {
  test(`${name} remains retryable without rebuild or migration`, (t) => {
    const fixture = createFixture(t);
    const first = runDeploy(fixture, [], failureEnv);
    assert.notEqual(first.status, 0);
    assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(), expectedSha);
    const before = commands(fixture).length;
    const second = rerun === 'normal' ? runDeploy(fixture) : runResume(fixture);
    assert.equal(second.status, 0, second.stderr || second.stdout);
    const retryCommands = commands(fixture).slice(before);
    assert.equal(retryCommands.some((entry) => entry.includes('build') || entry.includes('migrate')), false);
    assert.equal(fs.existsSync(manifestPath(fixture)), false);
  });
}

test('mobile complete receipt resumes only after exact quartet terminal success', (t) => {
  const fixture = createFixture(t, { migrationRows: appliedRows });
  writeManifest(fixture, completeManifest(fixture));
  const result = runResume(fixture);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(commands(fixture).some((entry) => entry.includes('build') || entry.includes('migrate') || entry[1] === 'start'), false);
});

for (const [name, scenario, mutate = () => {}] of [
  ['legacy receipt missing mobile history', { mobileMigrationRows: '' }],
  ['mobile history checksum drift', { mobileMigrationRows: mobileAppliedRows.replace('|400|', '|400|0|') }],
  ['mobile active app sessions', { sessionCounts: ['1'] }],
  ['mobile manual history missing', { manualApprovalMigrationRows: '' }],
  ['mobile environment changes during history proof', { envDriftOnHistory: true }],
  ['mobile environment drift', {}, (fixture) => fs.appendFileSync(path.join(fixture.dir, '.env'), 'MOBILE_FIXTURE_CHANGED=true\n')],
  ['mobile local-storage receipt missing', {}, (fixture) => fs.appendFileSync(path.join(fixture.dir, '.env'), 'STORAGE_PROVIDER=local\nLOCAL_STORAGE_PRODUCTION_ENABLED=true\n')],
  ['mobile source checksum drift', {}, (fixture) => fs.appendFileSync(path.join(fixture.dir, 'backend/prisma/migrations', mobileMigrationNames[0], 'migration.sql'), '\n-- source drift\n')],
]) {
  test(`resume rejects ${name} before application startup`, (t) => {
    const fixture = createFixture(t, { migrationRows: appliedRows, ...scenario });
    writeManifest(fixture, name.startsWith('legacy') ? validManifest(fixture) : completeManifest(fixture));
    mutate(fixture);
    const result = runResume(fixture);
    assert.notEqual(result.status, 0);
    assert.equal(commands(fixture).some((entry) => entry.includes('up') && entry.includes('backend')), false);
  });
}

for (const [name, mutate] of [
  ['mobile missing manual tuple', (manifest) => manifest.migrations.splice(2, 1)],
  ['mobile missing quartet tuple', (manifest) => manifest.migrations.pop()],
  ['mobile duplicate tuple', (manifest) => { manifest.migrations[4] = manifest.migrations[3]; }],
  ['mobile checksum mismatch', (manifest) => { manifest.migrations[3].checksum = '0'.repeat(64); }],
  ['mobile wrong quartet order', (manifest) => { [manifest.migrations[3], manifest.migrations[4]] = [manifest.migrations[4], manifest.migrations[3]]; }],
]) {
  test(`resume rejects ${name} in durable receipt`, (t) => {
    const fixture = createFixture(t, { migrationRows: appliedRows });
    const manifest = completeManifest(fixture);
    mutate(manifest);
    writeManifest(fixture, manifest);
    const result = runResume(fixture);
    assert.notEqual(result.status, 0);
    assert.equal(commands(fixture).some((entry) => entry.includes('up') && entry.includes('backend')), false);
  });
}

test('mobile-only post-migration failure recovers forward using its durable receipt', (t) => {
  const fixture = createFixture(t, { migrationRows: appliedRows, mobileMigrationRows: '' });
  const failed = runDeploy(fixture, [], { HARNESS_HEALTH_FAIL: 'true' });
  assert.notEqual(failed.status, 0);
  assert.ok(fs.existsSync(manifestPath(fixture)));
  const scenario = JSON.parse(fs.readFileSync(fixture.scenarioFile, 'utf8'));
  scenario.mobileMigrationRows = mobileAppliedRows;
  fs.writeFileSync(fixture.scenarioFile, JSON.stringify(scenario));
  const before = commands(fixture).length;
  const result = runResume(fixture);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const resumed = commands(fixture).slice(before);
  assert.equal(resumed.some((entry) => entry.includes('build') || entry.includes('migrate') || entry[1] === 'start'), false);
  assert.equal(fs.readFileSync(path.join(fixture.dir, 'state/deployed-sha'), 'utf8').trim(), expectedSha);
});
