#!/usr/bin/env node

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const {
  createFixture,
  commands,
  expectedSha,
  runningSha,
  migrationOne,
  migrationTwo,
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
      backend: { containerId: 'old-backend-id', imageId: 'sha256:old-app', configHash: 'old-backend-config' },
      worker: { containerId: 'old-worker-id', imageId: 'sha256:old-app', configHash: 'old-worker-config' },
      frontend: { containerId: 'old-frontend-id', imageId: 'sha256:old-front', configHash: 'old-frontend-config' },
    },
    new: {
      backend: { imageId: 'sha256:new-app' },
      worker: { imageId: 'sha256:new-app' },
      frontend: { imageId: 'sha256:new-front' },
    },
  };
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
  const fixture = createFixture(t, { migrationOutput: `${migrationOne}|applied\n${migrationTwo}|applied\n` });
  const result = runResume(fixture);
  assert.notEqual(result.status, 0);
  assert.equal(commands(fixture).some((entry) => entry.includes('build') || entry.includes('migrate')), false);
});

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
    const fixture = createFixture(t, { migrationOutput: `${migrationOne}|applied\n${migrationTwo}|applied\n` });
    const manifest = validManifest(fixture);
    mutate(manifest);
    writeManifest(fixture, manifest);
    const result = runResume(fixture);
    assert.notEqual(result.status, 0, name);
    assert.equal(commands(fixture).some((entry) => entry.includes('up') && entry.includes('backend')), false);
  });
}

test('resume-forward rejects a dirty checkout', (t) => {
  const fixture = createFixture(t, { dirty: true, migrationOutput: `${migrationOne}|applied\n${migrationTwo}|applied\n` });
  writeManifest(fixture);
  const result = runResume(fixture);
  assert.notEqual(result.status, 0);
});

test('resume-forward rejects a checkout at the wrong SHA', (t) => {
  const fixture = createFixture(t, { migrationOutput: `${migrationOne}|applied\n${migrationTwo}|applied\n` });
  writeManifest(fixture);
  const result = runResume(fixture, { HARNESS_EXPECTED_SHA: 'dddddddddddddddddddddddddddddddddddddddd' });
  assert.notEqual(result.status, 0);
});

for (const [name, migrationOutput] of [
  ['pending migration', `${migrationOne}|applied\n${migrationTwo}|pending\n`],
  ['invalid migration history', `${migrationOne}|invalid\n${migrationTwo}|applied\n`],
  ['malformed migration output', 'garbage\n'],
]) {
  test(`resume-forward rejects ${name}`, (t) => {
    const fixture = createFixture(t, { migrationOutput });
    writeManifest(fixture);
    const result = runResume(fixture);
    assert.notEqual(result.status, 0);
    assert.equal(commands(fixture).some((entry) => entry.includes('up') && entry.includes('backend')), false);
  });
}

test('resume-forward rejects a missing recorded image', (t) => {
  const fixture = createFixture(t, {
    migrationOutput: `${migrationOne}|applied\n${migrationTwo}|applied\n`,
    missingImage: 'sha256:new-app',
  });
  writeManifest(fixture);
  const result = runResume(fixture);
  assert.notEqual(result.status, 0);
});

test('resume-forward starts only recorded images without build, migrate, fetch, or old rollback', (t) => {
  const fixture = createFixture(t, { migrationOutput: `${migrationOne}|applied\n${migrationTwo}|applied\n` });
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
  const fixture = createFixture(t, { migrationOutput: `${migrationOne}|applied\n${migrationTwo}|applied\n` });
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
  scenario.migrationOutput = `${migrationOne}|applied\n${migrationTwo}|applied\n`;
  fs.writeFileSync(fixture.scenarioFile, JSON.stringify(scenario));
  const recovered = runResume(fixture);
  assert.equal(recovered.status, 0, recovered.stderr || recovered.stdout);
  assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(), expectedSha);
  assert.equal(fs.existsSync(manifestPath(fixture)), false);
});

test('resume-forward rejects normal-deploy arguments', (t) => {
  const fixture = createFixture(t, { migrationOutput: `${migrationOne}|applied\n${migrationTwo}|applied\n` });
  writeManifest(fixture);
  const result = runResume(fixture, {}, ['--resume-forward', '--expected-sha', expectedSha, '--branch', 'release-test']);
  assert.notEqual(result.status, 0);
});
