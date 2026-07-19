#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const expectedSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const runningSha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const migrationOne = '20260719120000_email_submission_quarantine';
const migrationTwo = '20260719123000_email_submission_quarantine_hardening';

function writeExecutable(file, body) {
  fs.writeFileSync(file, body, { mode: 0o755 });
}

function createFixture(t, scenario = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-deploy-quiesce-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'scripts', 'lib'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'backend', 'prisma', 'migrations', migrationOne), { recursive: true });
  fs.mkdirSync(path.join(dir, 'backend', 'prisma', 'migrations', migrationTwo), { recursive: true });
  fs.mkdirSync(path.join(dir, '.git'));
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.mkdirSync(path.join(dir, 'state'));

  for (const relative of [
    'scripts/deploy.sh',
    'scripts/lib/deploy-rollback.sh',
    `backend/prisma/migrations/${migrationOne}/migration.sql`,
    `backend/prisma/migrations/${migrationTwo}/migration.sql`,
  ]) {
    fs.copyFileSync(path.join(root, relative), path.join(dir, relative));
  }
  fs.chmodSync(path.join(dir, 'scripts', 'deploy.sh'), 0o755);
  fs.writeFileSync(path.join(dir, 'docker-compose.prod.yml'), 'services: {}\n');
  fs.writeFileSync(path.join(dir, '.env'), [
    'APP_DOMAIN=example.invalid',
    'APP_URL=https://app.example.invalid',
    'POSTGRES_USER=owner',
    'POSTGRES_PASSWORD=test-only-password',
    'POSTGRES_PASSWORD_URL=test-only-password',
    'POSTGRES_DB=neryth',
    'APP_DB_USER=neryth_app',
    'DNS_PROVIDER=none',
    'CLOUDFLARE_PURGE_REQUIRED=false',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'state', 'deployed-sha'), `${runningSha}\n`, { mode: 0o600 });

  const scenarioFile = path.join(dir, 'scenario.json');
  const runtimeFile = path.join(dir, 'runtime.json');
  const logFile = path.join(dir, 'commands.jsonl');
  fs.writeFileSync(scenarioFile, JSON.stringify({
    migrationOutput: `${migrationOne}|pending\n${migrationTwo}|pending\n`,
    sessionCounts: ['0', '0'],
    queueCount: '0',
    activeLeaseCount: '0',
    expiredLeaseCount: '0',
    ...scenario,
  }));
  fs.writeFileSync(runtimeFile, JSON.stringify({
    services: {
      backend: { id: 'old-backend-id', image: 'sha256:old-app', configHash: 'old-backend-config', running: true },
      worker: { id: 'old-worker-id', image: 'sha256:old-app', configHash: 'old-worker-config', running: true },
      frontend: { id: 'old-frontend-id', image: 'sha256:old-front', configHash: 'old-frontend-config', running: true },
    },
    newImages: {
      backend: 'sha256:new-app',
      worker: 'sha256:new-app',
      frontend: 'sha256:new-front',
    },
    imageTags: {},
    sessionIndex: 0,
  }));

  const fakeDocker = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const scenario = JSON.parse(fs.readFileSync(process.env.HARNESS_SCENARIO, 'utf8'));
const runtimePath = process.env.HARNESS_RUNTIME;
const runtime = JSON.parse(fs.readFileSync(runtimePath, 'utf8'));
fs.appendFileSync(process.env.HARNESS_LOG, JSON.stringify(['docker', ...args]) + '\n');
const save = () => fs.writeFileSync(runtimePath, JSON.stringify(runtime));
const serviceForId = (id) => Object.entries(runtime.services).find(([, value]) => value.id === id);
const actionIndex = args[0] === 'compose'
  ? args.findIndex((value, index) => index > 0 && ['ps', 'exec', 'run', 'up', 'build', 'images', 'logs'].includes(value))
  : -1;
const action = actionIndex >= 0 ? args[actionIndex] : args[0];
const tail = actionIndex >= 0 ? args.slice(actionIndex + 1) : args.slice(1);

if (args[0] === 'inspect') {
  const id = args.at(-1);
  const found = serviceForId(id);
  if (!found) process.exit(1);
  const [, service] = found;
  const format = args[args.indexOf('--format') + 1] || '';
  if (scenario.identityDriftAfterStop && !service.running && id === scenario.identityDriftAfterStop) {
    service.configHash = 'drifted-config';
  }
  if (format.includes('.Id') && format.includes('config-hash') && format.includes('.State.Running')) {
    process.stdout.write([service.id, service.image, service.configHash, String(service.running), service.image].join('|') + '\n');
  } else if (format.includes('.Image') && format.includes('.Config.Image')) {
    process.stdout.write(service.image + '|fixture-ref\n');
  } else if (format.includes('.Image')) {
    process.stdout.write(service.image + '\n');
  } else {
    process.stdout.write(service.id + '\n');
  }
  save();
  process.exit(0);
}
if (args[0] === 'stop' || args[0] === 'start') {
  for (const id of args.slice(1)) {
    const found = serviceForId(id);
    if (!found) process.exit(1);
    found[1].running = args[0] === 'start';
  }
  save();
  process.exit(0);
}
if (args[0] === 'image' && args[1] === 'tag') {
  runtime.imageTags[args[3]] = args[2]; save(); process.exit(0);
}
if (args[0] === 'image' && args[1] === 'inspect') {
  const ref = args.at(-1);
  const id = runtime.imageTags[ref] || ref;
  if (scenario.missingImage === ref || scenario.missingImage === id) process.exit(1);
  process.stdout.write(id + '\n'); process.exit(0);
}
if (args[0] === 'image' || args[0] === 'builder') process.exit(0);
if (action === 'ps') {
  const service = tail.at(-1);
  if (runtime.services[service] && (runtime.services[service].running || tail.includes('-a'))) process.stdout.write(runtime.services[service].id + '\n');
  process.exit(0);
}
if (action === 'images') {
  const service = tail.at(-1);
  process.stdout.write(runtime.newImages[service] + '\n');
  process.exit(0);
}
if (action === 'build') process.exit(scenario.buildFail ? 1 : 0);
if (action === 'exec') {
  const input = fs.readFileSync(0, 'utf8');
  if (tail.includes('pg_isready')) process.exit(0);
  if (tail.includes('psql')) {
    if (scenario.psqlFail) process.exit(1);
    if (input.includes('neryth:migration-history')) process.stdout.write(scenario.migrationOutput);
    else if (input.includes('neryth:app-sessions')) {
      const values = scenario.sessionCounts || ['0', '0'];
      process.stdout.write(String(values[Math.min(runtime.sessionIndex++, values.length - 1)]) + '\n'); save();
    } else if (input.includes('neryth:active-email-leases')) process.stdout.write(String(scenario.activeLeaseCount) + '\n');
    else if (input.includes('neryth:expired-email-leases')) process.stdout.write(String(scenario.expiredLeaseCount) + '\n');
    else process.exit(2);
    process.exit(0);
  }
  if (tail.includes('redis-cli')) { process.stdout.write(String(scenario.queueCount) + '\n'); process.exit(scenario.redisFail ? 1 : 0); }
}
if (action === 'run') process.exit(scenario.migrationFail ? 1 : 0);
if (action === 'up') {
  const mentionsApp = ['backend', 'worker', 'frontend'].some((name) => tail.includes(name)) || tail.includes('--remove-orphans');
  if (mentionsApp) {
    runtime.services.backend = { id: 'new-backend-id', image: runtime.newImages.backend, configHash: 'new-backend-config', running: true };
    runtime.services.worker = { id: 'new-worker-id', image: runtime.newImages.worker, configHash: 'new-worker-config', running: true };
    runtime.services.frontend = { id: 'new-frontend-id', image: runtime.newImages.frontend, configHash: 'new-frontend-config', running: true };
    save();
  }
  process.exit(0);
}
if (action === 'logs') process.exit(0);
process.exit(0);
`;
  writeExecutable(path.join(dir, 'bin', 'docker'), fakeDocker);

  const fakeGit = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const scenario = JSON.parse(fs.readFileSync(process.env.HARNESS_SCENARIO, 'utf8'));
fs.appendFileSync(process.env.HARNESS_LOG, JSON.stringify(['git', ...args]) + '\n');
if (args[0] === 'branch' && args[1] === '--show-current') process.stdout.write('release-test\n');
else if (args[0] === 'status' && args[1] === '--porcelain') process.stdout.write(scenario.dirty ? ' M dirty\n' : '');
else if (args[0] === 'status') process.stdout.write(scenario.dirty ? ' M dirty\n' : '');
else if (args[0] === 'rev-parse') process.stdout.write(process.env.HARNESS_EXPECTED_SHA + '\n');
process.exit(0);
`;
  writeExecutable(path.join(dir, 'bin', 'git'), fakeGit);
  writeExecutable(path.join(dir, 'bin', 'flock'), '#!/bin/sh\nexit 0\n');
  writeExecutable(path.join(dir, 'bin', 'crontab'), '#!/bin/sh\n[ "$1" = "-l" ] && exit 0\ncat >/dev/null || true\n');
  writeExecutable(path.join(dir, 'bin', 'df'), '#!/bin/sh\nprintf "Filesystem 1024-blocks Used Available Capacity Mounted on\\nfixture 999999999 1 999999998 1%% /\\n"\n');
  writeExecutable(path.join(dir, 'bin', 'sleep'), String.raw`#!/bin/sh
printf '%s\n' "[\"sleep\",\"$1\"]" >> "$HARNESS_LOG"
if [ "$HARNESS_TERM_DURING_SLEEP" = true ] && [ "$1" = 120 ]; then
  exit 143
fi
exit 0
`);
  writeExecutable(path.join(dir, 'scripts', 'backup.sh'), '#!/bin/sh\nexit 0\n');
  writeExecutable(path.join(dir, 'scripts', 'monitor.sh'), '#!/bin/sh\n[ "${HARNESS_HEALTH_FAIL:-false}" != true ]\n');

  return { dir, logFile, runtimeFile, scenarioFile };
}

function runDeploy(fixture, extraArgs = [], extraEnv = {}) {
  return spawnSync('bash', [path.join(fixture.dir, 'scripts', 'deploy.sh'), '--branch', 'release-test', '--expected-sha', expectedSha, '--skip-backup', ...extraArgs], {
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

function commands(fixture) {
  if (!fs.existsSync(fixture.logFile)) return [];
  return fs.readFileSync(fixture.logFile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
}

function commandIndex(entries, predicate) {
  return entries.findIndex(predicate);
}

function registerTests() {
  test('pending migrations quiesce exact writers before the migration boundary', (t) => {
    const fixture = createFixture(t);
    const result = runDeploy(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const entries = commands(fixture);
    const stop = commandIndex(entries, (entry) => entry[0] === 'docker' && entry[1] === 'stop');
    const wait = commandIndex(entries, (entry) => entry[0] === 'sleep' && entry[1] === '120');
    const migrate = commandIndex(entries, (entry) => entry[0] === 'docker' && entry.includes('migrate') && entry.includes('deploy'));
    const appStart = commandIndex(entries, (entry) => entry[0] === 'docker' && entry.includes('up') && entry.includes('--remove-orphans'));
    assert.ok(stop >= 0 && wait > stop && migrate > wait && appStart > migrate, 'stop -> sleep 120 -> migrate -> start order required');
    assert.deepEqual(entries[stop].slice(2), ['old-backend-id', 'old-worker-id']);
    assert.ok(!entries[stop].includes('old-frontend-id'));
    const sessionQueries = entries.filter((entry) => entry[0] === 'docker' && entry.includes('psql')).length;
    assert.ok(sessionQueries >= 5, 'history, two session gates, and two lease queries must execute');
    assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(), expectedSha);
    assert.equal(fs.existsSync(path.join(fixture.dir, 'state', 'email-quarantine-forward-recovery.json')), false);
  });

  test('both applied migrations retain the zero-downtime path', (t) => {
    const fixture = createFixture(t, { migrationOutput: `${migrationOne}|applied\n${migrationTwo}|applied\n` });
    const result = runDeploy(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const entries = commands(fixture);
    assert.equal(entries.some((entry) => entry[0] === 'docker' && entry[1] === 'stop'), false);
    assert.equal(entries.some((entry) => entry[0] === 'sleep' && entry[1] === '120'), false);
    assert.ok(entries.some((entry) => entry.includes('migrate') && entry.includes('deploy')));
  });

  for (const [name, output, succeeds] of [
    ['both pending', `${migrationOne}|pending\n${migrationTwo}|pending\n`, true],
    ['first applied second pending', `${migrationOne}|applied\n${migrationTwo}|pending\n`, true],
    ['clean successes', `${migrationOne}|applied\n${migrationTwo}|applied\n`, true],
    ['rolled back then successful history', `${migrationOne}|applied\n${migrationTwo}|applied\n`, true],
    ['multiple successes', `${migrationOne}|invalid\n${migrationTwo}|applied\n`, false],
    ['unresolved failure', `${migrationOne}|invalid\n${migrationTwo}|pending\n`, false],
    ['checksum drift', `${migrationOne}|invalid\n${migrationTwo}|invalid\n`, false],
    ['malformed output', 'not-a-valid-classification\n', false],
  ]) {
    test(`migration history matrix: ${name}`, (t) => {
      const fixture = createFixture(t, { migrationOutput: output });
      const result = runDeploy(fixture);
      assert.equal(result.status === 0, succeeds, result.stderr || result.stdout);
    });
  }

  for (const [name, scenario] of [
    ['SQL failure', { psqlFail: true }],
    ['nonzero app sessions', { sessionCounts: ['1'] }],
    ['nonnumeric app sessions', { sessionCounts: ['payload-not-count'] }],
    ['retired queue work', { queueCount: '2' }],
    ['nonnumeric retired queue output', { queueCount: 'payload-not-count' }],
    ['active email lease', { activeLeaseCount: '1' }],
    ['nonnumeric lease output', { activeLeaseCount: 'payload-not-count' }],
    ['identity drift after stop', { identityDriftAfterStop: 'old-backend-id' }],
  ]) {
    test(`pre-boundary ${name} restarts only exact old writers`, (t) => {
      const fixture = createFixture(t, scenario);
      const result = runDeploy(fixture);
      assert.notEqual(result.status, 0);
      const entries = commands(fixture);
      const start = entries.find((entry) => entry[0] === 'docker' && entry[1] === 'start');
      if (entries.some((entry) => entry[0] === 'docker' && entry[1] === 'stop')) {
        assert.deepEqual(start?.slice(2), ['old-backend-id', 'old-worker-id']);
      }
      assert.equal(entries.some((entry) => entry.includes('--force-recreate') && entry.includes('frontend')), false);
      assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(), runningSha);
    });
  }

  test('TOCTOU session recheck aborts immediately before Prisma', (t) => {
    const fixture = createFixture(t, { sessionCounts: ['0', '1'] });
    const result = runDeploy(fixture);
    assert.notEqual(result.status, 0);
    const entries = commands(fixture);
    assert.equal(entries.some((entry) => entry.includes('migrate') && entry.includes('deploy')), false);
    assert.ok(entries.some((entry) => entry[0] === 'docker' && entry[1] === 'start'));
    assert.equal(fs.existsSync(path.join(fixture.dir, 'state', 'email-quarantine-forward-recovery.json')), false);
  });

  test('normal deploy refuses an existing forward-recovery manifest before build', (t) => {
    const fixture = createFixture(t);
    fs.writeFileSync(path.join(fixture.dir, 'state', 'email-quarantine-forward-recovery.json'), '{}\n', { mode: 0o600 });
    const result = runDeploy(fixture);
    assert.notEqual(result.status, 0);
    const entries = commands(fixture);
    assert.equal(entries.some((entry) => entry.includes('build')), false);
    assert.equal(entries.some((entry) => entry.includes('migrate') && entry.includes('deploy')), false);
  });

  test('TERM-shaped exit during fixed sleep restores exact old writers and never touches frontend', (t) => {
    const fixture = createFixture(t);
    const result = runDeploy(fixture, [], { HARNESS_TERM_DURING_SLEEP: 'true' });
    assert.notEqual(result.status, 0);
    const entries = commands(fixture);
    assert.ok(entries.some((entry) => entry[0] === 'sleep' && entry[1] === '120'));
    assert.deepEqual(entries.find((entry) => entry[0] === 'docker' && entry[1] === 'start')?.slice(2), ['old-backend-id', 'old-worker-id']);
    assert.equal(entries.some((entry) => entry.includes('--force-recreate') && entry.includes('frontend')), false);
  });

  for (const fingerprint of ['quarantine migration failed', 'hardening migration failed']) {
    test(`${fingerprint} is fail-forward and preserves the recovery manifest`, (t) => {
      const fixture = createFixture(t, { migrationFail: true, migrationFailureFingerprint: fingerprint });
      const result = runDeploy(fixture);
      assert.notEqual(result.status, 0);
      const entries = commands(fixture);
      assert.equal(entries.some((entry) => entry[0] === 'docker' && entry[1] === 'start'), false);
      assert.ok(fs.existsSync(path.join(fixture.dir, 'state', 'email-quarantine-forward-recovery.json')));
      assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(), runningSha);
    });
  }

  test('post-migration health failure stops partial new writers and remains fail-forward', (t) => {
    const fixture = createFixture(t);
    const result = runDeploy(fixture, [], { HARNESS_HEALTH_FAIL: 'true' });
    assert.notEqual(result.status, 0);
    const entries = commands(fixture);
    assert.equal(entries.some((entry) => entry[0] === 'docker' && entry[1] === 'start'), false);
    assert.ok(entries.some((entry) => entry[0] === 'docker' && entry[1] === 'stop' && entry.includes('new-backend-id') && entry.includes('new-worker-id')));
    assert.ok(fs.existsSync(path.join(fixture.dir, 'state', 'email-quarantine-forward-recovery.json')));
  });

  test('only aggregate expired lease count is logged', (t) => {
    const fixture = createFixture(t, { expiredLeaseCount: '7', sensitiveSentinel: 'recipient@example.invalid' });
    const result = runDeploy(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /7 expired EMAIL PROCESSING/);
    assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /recipient@example\.invalid/);
  });
}

module.exports = { createFixture, runDeploy, commands, expectedSha, runningSha, migrationOne, migrationTwo };
if (require.main === module) registerTests();
