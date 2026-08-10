#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const {
  appliedRows,
  createFixture,
  expectedSha,
  newAppImage,
  newFrontendImage,
  oldAppImage,
  oldFrontendImage,
  runningSha,
} = require('./deploy-email-quiesce.test.cjs');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'scripts/deploy.sh'), 'utf8');

test('pre-DNS existing-target mode is explicit and isolated from bootstrap and forward recovery', () => {
  assert.match(source, /--prepare-server-switch-target/);
  assert.match(source, /PREPARE_SERVER_SWITCH_TARGET=true/);
  assert.match(source, /--prepare-server-switch-target.*--bootstrap-empty-host|--bootstrap-empty-host.*--prepare-server-switch-target/s);
  assert.match(source, /--prepare-server-switch-target.*--resume-forward|--resume-forward.*--prepare-server-switch-target/s);
});

test('pre-DNS target mode has fail-closed action, write barrier, schedule and local-only gates', () => {
  assert.match(source, /PREPARE_SERVER_SWITCH_TARGET:\$\{EXPECTED_SHA\}/);
  assert.match(source, /CONFIRM_NO_REAL_USER_DATA_SKIP_BACKUP:\$\{EXPECTED_SHA\}/);
  assert.match(source, /CUTOVER_WRITE_MODE=blocked/);
  assert.match(source, /CUTOVER_CONTROL_PLANE_COMMISSIONING=false/);
  assert.match(source, /verify_server_switch_target_schedule_quiescence/);
  assert.match(source, /verify_server_switch_target_runtime_barriers/);
  assert.match(source, /wait_for_local_application_health/);
});

test('pre-DNS target holds scheduled-writer locks across the manifest and marker commit boundary', () => {
  const fetch = source.indexOf('# Fetch only the explicitly selected branch');
  const acquire = source.lastIndexOf('acquire_server_switch_target_schedule_fence', fetch);
  const appMutation = source.indexOf('docker compose -f "$COMPOSE_FILE" up -d --remove-orphans');
  const manifest = source.lastIndexOf('write_release_image_manifest \\\n    "$NEW_SHA"');
  const preMarkerFence = source.indexOf('verify_server_switch_target_schedule_fence', manifest);
  const preMarkerSchedule = source.indexOf('verify_server_switch_target_schedule_quiescence', manifest);
  const marker = source.lastIndexOf('write_deployed_marker "$NEW_SHA"');
  const release = source.indexOf('release_server_switch_target_schedule_fence', marker);
  assert.ok(acquire >= 0 && acquire < fetch && fetch < appMutation);
  assert.ok(manifest >= 0 && manifest < preMarkerFence && preMarkerFence < preMarkerSchedule && preMarkerSchedule < marker);
  assert.ok(marker < release);
});

function writeExecutable(file, body) {
  fs.writeFileSync(file, body, { mode: 0o755 });
}

function configureTargetFixture(t, scenario = {}) {
  const fixture = createFixture(t, { migrationRows: appliedRows, ...scenario });
  // Exercise the real advisory-lock behavior in this suite. The shared deploy
  // harness stubs flock because its non-target tests do not create schedule
  // lock files.
  fs.rmSync(path.join(fixture.dir, 'bin', 'flock'));
  for (const directory of [
    path.join(fixture.dir, 'logs'),
    path.join(fixture.dir, 'backups'),
    path.join(fixture.dir, 'backups', 'wal'),
  ]) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.chmodSync(directory, 0o700);
  }
  for (const lockPath of [
    path.join(fixture.dir, 'logs', '.monitor.lock'),
    path.join(fixture.dir, 'backups', '.backup.lock'),
    path.join(fixture.dir, 'backups', 'wal', '.wal-archive.lock'),
  ]) {
    fs.writeFileSync(lockPath, '', { mode: 0o600 });
  }
  fs.appendFileSync(path.join(fixture.dir, '.env'), [
    'CUTOVER_CONTROL_PLANE_COMMISSIONING=false',
    'NERYTH_SCHEDULE_OWNER=systemd',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(fixture.dir, 'state', 'release-image-digests.json'), JSON.stringify({
    version: 1,
    sha: runningSha,
    images: {
      backend: oldAppImage,
      worker: oldAppImage,
      frontend: oldFrontendImage,
    },
  }), { mode: 0o600 });

  const fakeSystemctl = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.HARNESS_LOG, JSON.stringify(['systemctl', ...args]) + '\n');
const unit = args[1] || args[0] || '';
const runtime = JSON.parse(fs.readFileSync(process.env.HARNESS_RUNTIME, 'utf8'));
const releaseManifest = JSON.parse(fs.readFileSync(process.env.NERYTH_STATE_DIR + '/release-image-digests.json', 'utf8'));
const deployedSha = fs.readFileSync(process.env.NERYTH_STATE_DIR + '/deployed-sha', 'utf8').trim();
const interleavedActivation = process.env.HARNESS_SCHEDULE_STATE_AFTER_MANIFEST === 'active'
  && releaseManifest.sha === process.env.HARNESS_EXPECTED_SHA
  && deployedSha !== process.env.HARNESS_EXPECTED_SHA;
const mode = interleavedActivation
  ? 'active'
  : runtime.appReplaced && process.env.HARNESS_SCHEDULE_STATE_AFTER_REPLACEMENT
  ? process.env.HARNESS_SCHEDULE_STATE_AFTER_REPLACEMENT
  : (process.env.HARNESS_SCHEDULE_STATE || 'quiesced');
if (args[0] === 'show') {
  if (args.includes('--property=LoadState')) {
    process.stdout.write(mode === 'missing-unit' && unit.includes('pitr-base') ? 'not-found\n' : 'loaded\n');
    process.exit(0);
  }
  if (args.includes('--property=ActiveState')) {
    process.stdout.write(mode === 'active' && unit.includes('wal-archive.timer') ? 'active\n' : 'inactive\n');
    process.exit(0);
  }
  if (args.includes('--property=UnitFileState')) {
    process.stdout.write(mode === 'disabled' && unit.includes('backup.timer') ? 'disabled\n' : 'enabled\n');
    process.exit(0);
  }
}
process.exit(98);
`;
  writeExecutable(path.join(fixture.dir, 'bin', 'systemctl'), fakeSystemctl);

  const fakeCrontab = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.HARNESS_LOG, JSON.stringify(['crontab', ...args]) + '\n');
if (args[0] !== '-l') process.exit(97);
if (process.env.HARNESS_CRONTAB_ERROR === 'true') { process.stderr.write('permission denied\n'); process.exit(2); }
process.stdout.write(process.env.HARNESS_CRONTAB_CONTENT || '');
`;
  writeExecutable(path.join(fixture.dir, 'bin', 'crontab'), fakeCrontab);

  for (const [name, exitCode] of [['curl', 96], ['monitor.sh', 95], ['backup.sh', 94]]) {
    const destination = name.endsWith('.sh')
      ? path.join(fixture.dir, 'scripts', name)
      : path.join(fixture.dir, 'bin', name);
    writeExecutable(destination, `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(process.env.HARNESS_LOG, JSON.stringify([${JSON.stringify(name)}, ...process.argv.slice(2)]) + '\\n');
process.exit(${exitCode});
`);
  }
  return fixture;
}

function runTarget(fixture, approvalOverrides = {}, scheduleOverrides = {}) {
  return spawnSync('bash', [
    path.join(fixture.dir, 'scripts', 'deploy.sh'),
    '--branch', 'release-test',
    '--expected-sha', expectedSha,
    '--skip-backup',
    '--prepare-server-switch-target',
  ], {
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
      HARNESS_MARKER_WRONG_OWNER: 'false',
      SERVER_SWITCH_ACTION_APPROVAL: `PREPARE_SERVER_SWITCH_TARGET:${expectedSha}`,
      SERVER_SWITCH_NO_REAL_DATA_APPROVAL: `CONFIRM_NO_REAL_USER_DATA_SKIP_BACKUP:${expectedSha}`,
      ...scheduleOverrides,
      ...approvalOverrides,
    },
  });
}

function commandLog(fixture) {
  if (!fs.existsSync(fixture.logFile)) return [];
  return fs.readFileSync(fixture.logFile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
}

function hasCommand(entries, executable, predicate = () => true) {
  return entries.some((entry) => entry[0] === executable && predicate(entry));
}

test('pre-DNS target deploy stays local, preserves barriers and commits exact image evidence with schedules inactive', (t) => {
  const fixture = configureTargetFixture(t);
  const result = runTarget(fixture);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /public edge cutover is still pending/);

  const entries = commandLog(fixture);
  assert.equal(hasCommand(entries, 'curl'), false);
  assert.equal(hasCommand(entries, 'monitor.sh'), false);
  assert.equal(hasCommand(entries, 'backup.sh'), false);
  assert.equal(hasCommand(entries, 'crontab', (entry) => entry[1] !== '-l'), false);
  assert.equal(hasCommand(entries, 'systemctl', (entry) => ['start', 'stop', 'enable', 'disable', 'restart'].includes(entry[1])), false);
  assert.ok(hasCommand(entries, 'docker', (entry) => entry.includes('http://localhost:3001/api/health/live')));
  assert.ok(hasCommand(entries, 'docker', (entry) => entry.includes('{{range .Config.Env}}{{println .}}{{end}}')));

  assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(), expectedSha);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fixture.dir, 'state', 'release-image-digests.json'), 'utf8')), {
    version: 1,
    sha: expectedSha,
    images: { backend: newAppImage, worker: newAppImage, frontend: newFrontendImage },
  });
});

test('pre-DNS target approvals fail before backup, Git fetch, build or schedule inspection', (t) => {
  for (const [label, approvalOverrides] of [
    ['missing action approval', { SERVER_SWITCH_ACTION_APPROVAL: '' }],
    ['wrong release action approval', { SERVER_SWITCH_ACTION_APPROVAL: `PREPARE_SERVER_SWITCH_TARGET:${runningSha}` }],
    ['missing no-real-data approval', { SERVER_SWITCH_NO_REAL_DATA_APPROVAL: '' }],
    ['wrong no-real-data release', { SERVER_SWITCH_NO_REAL_DATA_APPROVAL: `CONFIRM_NO_REAL_USER_DATA_SKIP_BACKUP:${runningSha}` }],
  ]) {
    const fixture = configureTargetFixture(t);
    const result = runTarget(fixture, approvalOverrides);
    assert.notEqual(result.status, 0, label);
    const entries = commandLog(fixture);
    assert.equal(hasCommand(entries, 'git', (entry) => entry[1] === 'fetch'), false, label);
    assert.equal(hasCommand(entries, 'docker', (entry) => entry.includes('build')), false, label);
    assert.equal(hasCommand(entries, 'backup.sh'), false, label);
    assert.equal(hasCommand(entries, 'systemctl'), false, label);
  }
});

test('pre-DNS target rejects missing existing evidence, active or incomplete schedules and legacy cron before mutation', (t) => {
  const cases = [
    ['missing release manifest', {}, (fixture) => fs.rmSync(path.join(fixture.dir, 'state', 'release-image-digests.json'))],
    ['active timer', { HARNESS_SCHEDULE_STATE: 'active' }, () => {}],
    ['missing unit', { HARNESS_SCHEDULE_STATE: 'missing-unit' }, () => {}],
    ['disabled timer', { HARNESS_SCHEDULE_STATE: 'disabled' }, () => {}],
    ['legacy cron', { HARNESS_CRONTAB_CONTENT: `0 3 * * * /home/kaan/neryth/scripts/backup.sh\n` }, () => {}],
    ['unreadable cron', { HARNESS_CRONTAB_ERROR: 'true' }, () => {}],
  ];
  for (const [label, scheduleOverrides, mutate] of cases) {
    const fixture = configureTargetFixture(t);
    mutate(fixture);
    const result = runTarget(fixture, {}, scheduleOverrides);
    assert.notEqual(result.status, 0, label);
    const entries = commandLog(fixture);
    assert.equal(hasCommand(entries, 'git', (entry) => entry[1] === 'fetch'), false, label);
    assert.equal(hasCommand(entries, 'docker', (entry) => entry.includes('build')), false, label);
    assert.equal(hasCommand(entries, 'curl'), false, label);
    assert.equal(hasCommand(entries, 'backup.sh'), false, label);
  }
});

test('pre-DNS target rejects unsafe schedule lock paths before provider or application mutation', (t) => {
  const cases = [
    ['missing monitor lock', (fixture) => fs.rmSync(path.join(fixture.dir, 'logs', '.monitor.lock'))],
    ['symlinked monitor lock', (fixture) => {
      const lockPath = path.join(fixture.dir, 'logs', '.monitor.lock');
      fs.rmSync(lockPath);
      fs.symlinkSync(path.join(fixture.dir, 'backups', '.backup.lock'), lockPath);
    }],
    ['group-readable backup lock', (fixture) => fs.chmodSync(path.join(fixture.dir, 'backups', '.backup.lock'), 0o640)],
    ['hard-linked WAL lock', (fixture) => fs.linkSync(
      path.join(fixture.dir, 'backups', 'wal', '.wal-archive.lock'),
      path.join(fixture.dir, 'backups', 'wal', '.wal-archive.lock.alias'),
    )],
  ];
  for (const [label, mutate] of cases) {
    const fixture = configureTargetFixture(t);
    const oldManifest = fs.readFileSync(path.join(fixture.dir, 'state', 'release-image-digests.json'), 'utf8');
    mutate(fixture);
    const result = runTarget(fixture);
    assert.notEqual(result.status, 0, label);
    assert.match(result.stderr + result.stdout, /schedule lock is missing or unsafe/, label);
    const entries = commandLog(fixture);
    assert.equal(hasCommand(entries, 'git', (entry) => entry[1] === 'fetch'), false, label);
    assert.equal(hasCommand(entries, 'docker', (entry) => entry.includes('build')), false, label);
    assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(), runningSha, label);
    assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'release-image-digests.json'), 'utf8'), oldManifest, label);
  }
});

test('pre-DNS target preserves an unrelated user cron while refusing to create any cron entry', (t) => {
  const fixture = configureTargetFixture(t);
  const result = runTarget(fixture, {}, {
    HARNESS_CRONTAB_CONTENT: `17 2 * * * /usr/local/bin/unrelated-job\n`,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const entries = commandLog(fixture);
  assert.ok(hasCommand(entries, 'crontab', (entry) => entry[1] === '-l'));
  assert.equal(hasCommand(entries, 'crontab', (entry) => entry[1] !== '-l'), false);
  assert.equal(hasCommand(entries, 'curl'), false);
  assert.equal(hasCommand(entries, 'monitor.sh'), false);
});

test('pre-DNS target rejects wrong, missing or ambiguous runtime barriers before mutation', (t) => {
  const cases = [
    ['wrong write mode', ['CUTOVER_WRITE_MODE=enabled', 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false']],
    ['missing commissioning', ['CUTOVER_WRITE_MODE=blocked']],
    ['duplicate write mode', ['CUTOVER_WRITE_MODE=blocked', 'CUTOVER_WRITE_MODE=blocked', 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false']],
    ['commissioning enabled', ['CUTOVER_WRITE_MODE=blocked', 'CUTOVER_CONTROL_PLANE_COMMISSIONING=true']],
  ];
  for (const [label, backendEnv] of cases) {
    const fixture = configureTargetFixture(t, {
      runtimeEnv: {
        backend: backendEnv,
        worker: ['CUTOVER_WRITE_MODE=blocked', 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false'],
      },
    });
    const result = runTarget(fixture);
    assert.notEqual(result.status, 0, label);
    const entries = commandLog(fixture);
    assert.equal(hasCommand(entries, 'git', (entry) => entry[1] === 'fetch'), false, label);
    assert.equal(hasCommand(entries, 'docker', (entry) => entry.includes('build')), false, label);
    assert.equal(hasCommand(entries, 'curl'), false, label);
    assert.equal(hasCommand(entries, 'backup.sh'), false, label);
  }
});

test('pre-DNS target refuses a replacement runtime that loses a barrier without public probing or marker commit', (t) => {
  const fixture = configureTargetFixture(t, {
    runtimeEnvAfterReplacement: {
      backend: ['CUTOVER_WRITE_MODE=blocked', 'CUTOVER_CONTROL_PLANE_COMMISSIONING=true'],
      worker: ['CUTOVER_WRITE_MODE=blocked', 'CUTOVER_CONTROL_PLANE_COMMISSIONING=false'],
    },
  });
  const result = runTarget(fixture);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /did not preserve the exact write and commissioning barriers/);
  const entries = commandLog(fixture);
  assert.equal(hasCommand(entries, 'curl'), false);
  assert.equal(hasCommand(entries, 'monitor.sh'), false);
  assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(), runningSha);
});

test('pre-DNS target refuses schedule activation during rollout before marker commit', (t) => {
  const fixture = configureTargetFixture(t);
  const result = runTarget(fixture, {}, { HARNESS_SCHEDULE_STATE_AFTER_REPLACEMENT: 'active' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /Target schedules changed during deployment/);
  const entries = commandLog(fixture);
  assert.equal(hasCommand(entries, 'curl'), false);
  assert.equal(hasCommand(entries, 'monitor.sh'), false);
  assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(), runningSha);
});

test('interleaved schedule activation after manifest write retains old marker and image evidence', (t) => {
  const fixture = configureTargetFixture(t);
  const oldManifest = fs.readFileSync(path.join(fixture.dir, 'state', 'release-image-digests.json'), 'utf8');
  const result = runTarget(fixture, {}, { HARNESS_SCHEDULE_STATE_AFTER_MANIFEST: 'active' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /schedule.*before release commit|schedule.*changed during deployment/i);
  assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(), runningSha);
  assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'release-image-digests.json'), 'utf8'), oldManifest);
  const entries = commandLog(fixture);
  assert.equal(hasCommand(entries, 'curl'), false);
  assert.equal(hasCommand(entries, 'monitor.sh'), false);
});

test('scheduled writer cannot cross the held fence between final precheck and marker rename', (t) => {
  const fixture = configureTargetFixture(t);
  const activatedPath = path.join(fixture.dir, 'schedule-activated');
  const result = runTarget(fixture, {}, {
    HARNESS_PROBE_SCHEDULE_LOCK_BEFORE_MARKER: 'true',
    NERYTH_SCHEDULE_LOCK_PROBE_PATH: path.join(fixture.dir, 'backups', 'wal', '.wal-archive.lock'),
    NERYTH_SCHEDULE_ACTIVATED_PATH: activatedPath,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(fs.existsSync(activatedPath), false);
  const probe = commandLog(fixture).find((entry) => entry[0] === 'schedule-lock-probe');
  assert.ok(probe, 'marker-boundary schedule lock probe did not run');
  assert.notEqual(probe[1], 0, 'scheduled writer unexpectedly acquired the target fence');
  assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(), expectedSha);
});

test('pre-DNS target requires canonical blocked configuration in the owner-only env file', (t) => {
  for (const [label, replacement] of [
    ['commissioning enabled', 'CUTOVER_CONTROL_PLANE_COMMISSIONING=true'],
    ['quoted write mode', 'CUTOVER_WRITE_MODE="blocked"'],
    ['legacy schedule owner', 'NERYTH_SCHEDULE_OWNER=legacy-cron'],
  ]) {
    const fixture = configureTargetFixture(t);
    const envPath = path.join(fixture.dir, '.env');
    const key = replacement.split('=', 1)[0];
    fs.writeFileSync(
      envPath,
      fs.readFileSync(envPath, 'utf8').replace(new RegExp(`^${key}=.*$`, 'm'), replacement),
      { mode: 0o600 },
    );
    const result = runTarget(fixture);
    assert.notEqual(result.status, 0, label);
    const entries = commandLog(fixture);
    assert.equal(hasCommand(entries, 'git', (entry) => entry[1] === 'fetch'), false, label);
    assert.equal(hasCommand(entries, 'systemctl'), false, label);
  }
});
