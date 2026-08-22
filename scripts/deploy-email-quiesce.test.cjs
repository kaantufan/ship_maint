#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const test = require('node:test');
const {
  readRuntime,
  runtimeLockPath,
  updateRuntime,
} = require('./lib/fake-runtime-state.cjs');

const root = path.resolve(__dirname, '..');
const expectedSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const runningSha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const oldAppImage = `sha256:${'1'.repeat(64)}`;
const oldFrontendImage = `sha256:${'2'.repeat(64)}`;
const oldRedisImage = `sha256:${'5'.repeat(64)}`;
const newRedisImage = `sha256:${'6'.repeat(64)}`;
const pinnedRedisRef = 'redis:7-alpine@sha256:e7723ff73d963f5cc6d9c4643ea3d989527a402a319239054e9472a7fb9219a2';
const newAppImage = `sha256:${'3'.repeat(64)}`;
const newFrontendImage = `sha256:${'4'.repeat(64)}`;
const migrationOne = '20260719120000_email_submission_quarantine';
const migrationTwo = '20260719123000_email_submission_quarantine_hardening';
const migrationOneChecksum = 'a7f658442bea90c4e99c3c883e73fc8a2de1ad8eac84ed37a51dcb4417d55b50';
const migrationTwoChecksum = 'c21186e3d8fe3e1b315c13a870ce470e68cf4566e5f0de2fd7d390e690d9eca8';
const appliedRows = `${migrationOne}|${migrationOneChecksum}|100|1|0\n${migrationTwo}|${migrationTwoChecksum}|200|1|0\n`;
// Recovery may legitimately wait behind the runtime helper's bounded 5-second
// lock acquisition before the shell trap can close. Keep the watchdog bounded
// but strictly above that internal deadline plus child-process teardown.
const postSignalCloseTimeoutMs = 12_000;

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
    'scripts/lib/caddy-env-guard.sh',
    'scripts/lib/deploy-rollback.sh',
    'scripts/lib/fake-runtime-state.cjs',
    'backend/prisma/ensure-document-embedding-fts-index.cjs',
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
    'DNS_PROVIDER=cloudflare',
    `DNS_API_TOKEN=${'a'.repeat(40)}`,
    'APP_DB_PASSWORD=fixture-app-password-with-more-than-32-chars',
    'CUTOVER_WRITE_MODE=blocked',
    'CLOUDFLARE_PURGE_REQUIRED=false',
    '',
  ].join('\n'), { mode: 0o600 });
  fs.writeFileSync(path.join(dir, 'state', 'deployed-sha'), `${runningSha}\n`, { mode: 0o600 });

  const scenarioFile = path.join(dir, 'scenario.json');
  const runtimeFile = path.join(dir, 'runtime.json');
  const logFile = path.join(dir, 'commands.jsonl');
  fs.writeFileSync(scenarioFile, JSON.stringify({
    migrationRows: '',
    sessionCounts: ['0', '0'],
    queueCount: '0',
    activeLeaseCount: '0',
    expiredLeaseCount: '0',
    frontendUser: '10001:10001',
    redisUser: '999:1000',
    ...scenario,
  }));
  fs.writeFileSync(runtimeFile, JSON.stringify({
    services: {
      backend: { id: 'old-backend-id', image: oldAppImage, configHash: 'old-backend-config', running: true },
      worker: { id: 'old-worker-id', image: oldAppImage, configHash: 'old-worker-config', running: true },
      frontend: { id: 'old-frontend-id', image: oldFrontendImage, configHash: 'old-frontend-config', running: true },
      redis: {
        id: 'old-redis-id',
        image: oldRedisImage,
        configHash: 'old-redis-config',
        running: true,
        user: scenario.redisUser ?? '999:1000',
      },
    },
    newImages: {
      backend: newAppImage,
      worker: newAppImage,
      frontend: newFrontendImage,
    },
    imageTags: {},
    sessionIndex: 0,
    postBoundaryPsCount: 0,
  }));

const fakeDocker = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const {
  optionsFromEnvironment,
  readRuntime,
  updateRuntime,
} = require('../scripts/lib/fake-runtime-state.cjs');
const args = process.argv.slice(2);
const newRedisImage = ${JSON.stringify(newRedisImage)};
const oldRedisImage = ${JSON.stringify(oldRedisImage)};
const pinnedRedisRef = ${JSON.stringify(pinnedRedisRef)};
const scenario = JSON.parse(fs.readFileSync(process.env.HARNESS_SCENARIO, 'utf8'));
const runtimePath = process.env.HARNESS_RUNTIME;
const runtimeOptions = optionsFromEnvironment(process.env);
fs.appendFileSync(process.env.HARNESS_LOG, JSON.stringify(['docker', ...args]) + '\n');
const serviceForId = (runtime, id) =>
  Object.entries(runtime.services).find(([, value]) => value.id === id);
const actionIndex = args[0] === 'compose'
  ? args.findIndex((value, index) => index > 0 && ['config', 'ps', 'exec', 'run', 'up', 'build', 'images', 'logs'].includes(value))
  : -1;
const action = actionIndex >= 0 ? args[actionIndex] : args[0];
const tail = actionIndex >= 0 ? args.slice(actionIndex + 1) : args.slice(1);

if (args[0] === 'inspect') {
  const id = args.at(-1);
  const runtime = readRuntime(runtimePath);
  const found = serviceForId(runtime, id);
  if (!found) process.exit(1);
  const [serviceName, service] = found;
  const format = args[args.indexOf('--format') + 1] || '';
    if ((scenario.postStopInspectFail && !service.running && id === scenario.postStopInspectFail) ||
        scenario.resumeInspectFail === id) process.exit(1);
    if (format.includes('.Config.Env')) {
      const runtimeEnv = (
        runtime.appReplaced
          ? scenario.runtimeEnvAfterReplacement?.[serviceName]
          : scenario.runtimeEnv?.[serviceName]
      ) || scenario.runtimeEnv?.[serviceName] || [
        'CUTOVER_WRITE_MODE=blocked',
        'CUTOVER_CONTROL_PLANE_COMMISSIONING=false',
      ];
      process.stdout.write(runtimeEnv.join('\n') + '\n');
    } else if (format === '{{.Config.User}}') {
      if (serviceName === 'frontend') process.stdout.write(scenario.frontendUser);
      else if (serviceName === 'redis') process.stdout.write(service.user ?? scenario.redisUser);
    } else if (format.includes('.HostConfig.ReadonlyRootfs')) {
      const user = serviceName === 'redis' ? (service.user ?? '999:1000') : scenario.frontendUser;
      process.stdout.write(String(service.running) + '|' + user + '|true|["ALL"]|null|["no-new-privileges:true"]');
    } else if (format.includes('.State.Health')) {
      process.stdout.write('healthy\n');
    } else if (format === '{{.State.Running}}') {
      process.stdout.write(String(service.running) + '\n');
    } else if (format.includes('.Id') && format.includes('config-hash') && format.includes('.State.Running')) {
    process.stdout.write([service.id, service.image, service.configHash, String(service.running), service.image].join('|') + '\n');
  } else if (format.includes('.Image') && format.includes('.Config.Image')) {
    process.stdout.write(service.image + '|fixture-ref\n');
  } else if (format.includes('.Image')) {
    process.stdout.write(service.image + '\n');
  } else {
    process.stdout.write(service.id + '\n');
  }
  process.exit(0);
}
if (args[0] === 'container' && args[1] === 'ls') {
  if (scenario.containerLsFail || scenario.postStopInspectFail) process.exit(1);
  const filter = args[args.indexOf('--filter') + 1] || '';
  const id = filter.replace(/^id=/, '');
  if (serviceForId(readRuntime(runtimePath), id)) process.stdout.write(id + '\n');
  process.exit(0);
}
if (args[0] === 'volume' && args[1] === 'ls') {
  if (scenario.existingComposeVolume && args.includes('--filter')) process.stdout.write('labelled-volume\n');
  if (scenario.existingNamedVolume && !args.includes('--filter')) {
    const volumeName = typeof scenario.existingNamedVolume === 'string'
      ? scenario.existingNamedVolume
      : process.cwd().split('/').at(-1).toLowerCase() + '_pgdata';
    process.stdout.write(volumeName + '\n');
  }
  process.exit(0);
}
if (args[0] === 'stop' || args[0] === 'start') {
  if (args[0] === 'stop' && scenario.postStopFail && args.slice(1).some((id) => id.startsWith('new-'))) process.exit(1);
  let missingService = false;
  updateRuntime(runtimePath, runtime => {
    const requestedServices = args.slice(1).map(id => serviceForId(runtime, id));
    if (requestedServices.some(found => found === undefined)) {
      missingService = true;
      return;
    }
    for (const id of args.slice(1)) {
      const found = serviceForId(runtime, id);
      if (!(args[0] === 'stop' && scenario.postStopStillRunning === id)) {
        found[1].running = args[0] === 'start';
      }
      if (
        args[0] === 'stop'
        && scenario.identityDriftAfterStop === id
      ) {
        found[1].configHash = 'drifted-config';
      }
    }
  }, runtimeOptions);
  if (missingService) process.exit(1);
  process.exit(0);
}
if (args[0] === 'image' && args[1] === 'tag') {
  updateRuntime(runtimePath, runtime => {
    runtime.imageTags[args[3]] = args[2];
  }, runtimeOptions);
  process.exit(0);
}
if (args[0] === 'image' && args[1] === 'inspect') {
  const runtime = readRuntime(runtimePath);
  const ref = args.at(-1);
  const id = runtime.imageTags[ref] || (ref === pinnedRedisRef ? newRedisImage : ref);
  if (scenario.missingImage === ref || scenario.missingImage === id) process.exit(1);
  process.stdout.write(id + '\n'); process.exit(0);
}
if (args[0] === 'image' || args[0] === 'builder') process.exit(0);
if (action === 'config') {
  const postgresImage = process.env.NERYTH_POSTGRES_IMAGE || 'pgvector/pgvector:0.8.1-pg16@sha256:33198da2828a14c30348d2ccb4750833d5ed9a44c88d840a0e523d7417120337';
  if (scenario.invalidWalConfig) {
    process.stdout.write('{"services":{},"volumes":{}}\n');
  } else {
    process.stdout.write(JSON.stringify({
      name: 'neryth',
      services: {
        backend: { image: 'neryth-app' },
        worker: { image: 'neryth-app' },
        frontend: { build: { context: '.' } },
        db: {
          image: postgresImage,
          command: ['postgres', '-c', 'archive_mode=on', '-c', 'archive_command=test ! -f /var/lib/postgresql/wal-archive/%f && cp %p /var/lib/postgresql/wal-archive/%f', '-c', 'archive_timeout=3600s'],
          depends_on: { 'wal-archive-init': { condition: 'service_completed_successfully' } },
          volumes: [{ type: 'volume', source: 'fixture_postgres_wal_archive', target: '/var/lib/postgresql/wal-archive' }],
        },
        'wal-archive-init': {
          image: postgresImage,
          user: '0:0',
          restart: 'no',
          command: ['install -d -m 0700 -o postgres -g postgres /var/lib/postgresql/wal-archive'],
          volumes: [{ type: 'volume', source: 'fixture_postgres_wal_archive', target: '/var/lib/postgresql/wal-archive' }],
        },
      },
      volumes: { postgres_wal_archive: {} },
    }) + '\n');
  }
  process.exit(0);
}
if (action === 'ps') {
  let runtime = readRuntime(runtimePath);
  if (runtime.appReplaced) {
    let postBoundaryPsCount = 0;
    updateRuntime(runtimePath, latestRuntime => {
      if (!latestRuntime.appReplaced) return;
      latestRuntime.postBoundaryPsCount += 1;
      postBoundaryPsCount = latestRuntime.postBoundaryPsCount;
    }, runtimeOptions);
    if (scenario.postBoundaryPsFail ||
        (scenario.postBoundaryPsFailAfter && postBoundaryPsCount > scenario.postBoundaryPsFailAfter)) process.exit(1);
    runtime = readRuntime(runtimePath);
  }
  if (scenario.resumeComposePsFail && !runtime.appReplaced) process.exit(1);
  const service = tail.at(-1);
  if (runtime.services[service] && (runtime.services[service].running || tail.includes('-a'))) process.stdout.write(runtime.services[service].id + '\n');
  process.exit(0);
}
if (action === 'images') {
  const runtime = readRuntime(runtimePath);
  const service = tail.at(-1);
  if (!scenario.emptyHostComposeImages && runtime.services[service]) {
    process.stdout.write(runtime.services[service].image + '\n');
  }
  process.exit(0);
}
if (action === 'build') {
  if (scenario.buildFail) process.exit(1);
  updateRuntime(runtimePath, runtime => {
    runtime.imageTags['neryth-app'] = runtime.newImages.backend;
    runtime.imageTags['neryth-frontend'] = runtime.newImages.frontend;
  }, runtimeOptions);
  process.exit(0);
}
if (action === 'exec') {
  const commandText = tail.join(' ');
  if (commandText.includes('neryth:redis-runtime-proof')) {
    const runtime = readRuntime(runtimePath);
    if (scenario.redisRuntimeFailNew && runtime.services.redis.image === newRedisImage) process.exit(1);
    process.exit(0);
  }
  if (commandText.includes('neryth:redis-ping-proof')) process.exit(0);
  if (tail.includes('pg_isready')) process.exit(0);
  if (tail.includes('--user') && tail.includes('postgres') && tail.includes('sh')) {
    process.exit(scenario.invalidWalSpool ? 1 : 0);
  }
  const input = fs.readFileSync(0, 'utf8');
  if (tail.includes('psql')) {
    if (scenario.psqlFail && !input.includes('neryth:wal-archive-runtime')) process.exit(1);
    if (input.includes('neryth:wal-archive-runtime')) {
      if (scenario.invalidWalRuntime) process.stdout.write('150004|off||0\n');
      else {
        const version = process.env.NERYTH_SOURCE_PG15_COMPAT_MODE === 'final-capture' ? '150004' : '160010';
        process.stdout.write(version + '|on|test ! -f /var/lib/postgresql/wal-archive/%f && cp %p /var/lib/postgresql/wal-archive/%f|3600\n');
      }
    } else if (input.includes('neryth:migration-history')) process.stdout.write(scenario.migrationRows);
    else if (input.includes('neryth:app-sessions')) {
      const values = scenario.sessionCounts || ['0', '0'];
      let selectedValue;
      updateRuntime(runtimePath, runtime => {
        selectedValue = values[Math.min(runtime.sessionIndex, values.length - 1)];
        runtime.sessionIndex += 1;
      }, runtimeOptions);
      process.stdout.write(String(selectedValue) + '\n');
    } else if (input.includes('neryth:active-email-leases')) process.stdout.write(String(scenario.activeLeaseCount) + '\n');
    else if (input.includes('neryth:expired-email-leases')) process.stdout.write(String(scenario.expiredLeaseCount) + '\n');
    else if (input.includes('CREATE ROLE') && input.includes('ALTER DEFAULT PRIVILEGES')) process.exit(0);
    else process.exit(2);
    process.exit(0);
  }
  if (tail.join(' ').includes('redis-cli')) {
    if (scenario.redisFail) process.exit(1);
    if (scenario.redisServerError) { process.stdout.write('ERR fixture server failure\n'); process.exit(0); }
    if (scenario.redisRequirepass && !commandText.includes('REDISCLI_AUTH="$REDIS_PASSWORD"')) {
      process.stdout.write('NOAUTH Authentication required.\n'); process.exit(0);
    }
    process.stdout.write(String(scenario.queueCount) + '\n'); process.exit(0);
  }
}
if (action === 'run') {
  const command = tail.join(' ');
  if (command.includes('neryth:redis-volume-ownership')) {
    process.exit(scenario.redisOwnershipFail ? 1 : 0);
  }
  if (command.includes('neryth:caddy-volume-ownership')) {
    process.exit(scenario.caddyOwnershipFail ? 1 : 0);
  }
  if (command.includes('ensure-document-embedding-fts-index.cjs')) {
    process.exit(scenario.ftsPreflightFail ? 1 : 0);
  }
  process.exit(scenario.migrationFail ? 1 : 0);
}
if (action === 'up') {
  if (tail.includes('redis')) {
    updateRuntime(runtimePath, runtime => {
      const isRollback = args.some((value) => value.includes('redis-rollback-compose-'));
      runtime.services.redis = {
        id: isRollback ? 'rollback-redis-id' : 'new-redis-id',
        image: isRollback ? oldRedisImage : newRedisImage,
        configHash: isRollback ? 'rollback-redis-config' : 'new-redis-config',
        running: true,
        user: '999:1000',
      };
    }, runtimeOptions);
  }
  const mentionsApp = ['backend', 'worker', 'frontend'].some((name) => tail.includes(name)) || tail.includes('--remove-orphans');
  if (mentionsApp) {
    updateRuntime(runtimePath, runtime => {
      runtime.services.backend = { id: 'new-backend-id', image: runtime.newImages.backend, configHash: 'new-backend-config', running: true };
      runtime.services.worker = { id: 'new-worker-id', image: runtime.newImages.worker, configHash: 'new-worker-config', running: true };
      runtime.services.frontend = { id: 'new-frontend-id', image: runtime.newImages.frontend, configHash: 'new-frontend-config', running: true };
      runtime.appReplaced = true;
    }, runtimeOptions);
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
  writeExecutable(path.join(dir, 'bin', 'stat'), String.raw`#!/bin/sh
target=""
for arg in "$@"; do target="$arg"; done
if [ "$HARNESS_MARKER_WRONG_OWNER" = true ]; then
 case "$target" in */deployed-sha) marker=true;; *) marker=false;; esac
else marker=false
fi
if [ "$marker" = true ]; then
  case "$*" in *%u*) printf '99999\n'; exit 0;; esac
fi
exec /usr/bin/stat "$@"
`);
  writeExecutable(path.join(dir, 'bin', 'mv'), String.raw`#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
const target = args.at(-1) || '';
if (target.endsWith('/deployed-sha') && process.env.HARNESS_DEPLOYED_MARKER_MV_FAIL === 'true') {
  process.exit(1);
}
if (target.endsWith('/deployed-sha') && process.env.HARNESS_PROBE_SCHEDULE_LOCK_BEFORE_MARKER === 'true') {
  const lockPath = process.env.NERYTH_SCHEDULE_LOCK_PROBE_PATH;
  const activatedPath = process.env.NERYTH_SCHEDULE_ACTIVATED_PATH;
  const probe = spawnSync('flock', ['-n', lockPath, 'sh', '-c', 'printf activated > "$1"', '_', activatedPath]);
  fs.appendFileSync(process.env.HARNESS_LOG, JSON.stringify(['schedule-lock-probe', probe.status]) + '\n');
}
const result = spawnSync('/bin/mv', args, { stdio: 'inherit' });
if (result.status !== 0) process.exit(result.status || 1);
if (target.endsWith('/deployed-sha') && process.env.HARNESS_SIGNAL_AFTER_MARKER) {
  process.kill(process.ppid, process.env.HARNESS_SIGNAL_AFTER_MARKER);
}
`);
  writeExecutable(path.join(dir, 'bin', 'rm'), String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const target = args.at(-1) || '';
const isManifest = target.endsWith('/email-quarantine-forward-recovery.json');
const existed = isManifest && fs.existsSync(target);
if (isManifest && process.env.HARNESS_MANIFEST_RM_FAIL === 'true') process.exit(1);
const result = spawnSync('/bin/rm', args, { stdio: 'inherit' });
if (result.status !== 0) process.exit(result.status || 1);
if (existed && process.env.HARNESS_SIGNAL_AFTER_MANIFEST_REMOVE) {
  process.kill(process.ppid, process.env.HARNESS_SIGNAL_AFTER_MANIFEST_REMOVE);
}
`);
  writeExecutable(path.join(dir, 'bin', 'sleep'), String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const {
  optionsFromEnvironment,
  updateRuntime,
} = require('../scripts/lib/fake-runtime-state.cjs');
const seconds = process.argv[2] || '';
fs.appendFileSync(process.env.HARNESS_LOG, JSON.stringify(['sleep', seconds]) + '\n');
if (process.env.HARNESS_BLOCK_SLEEP === 'true' && seconds === '120') {
  const runtimePath = process.env.HARNESS_RUNTIME;
  updateRuntime(runtimePath, runtime => {
    runtime.sleeping = true;
  }, optionsFromEnvironment(process.env));
  if (process.env.HARNESS_SLEEP_WRITER_EXIT !== 'true') setInterval(() => {}, 1000);
} else if (process.env.HARNESS_TERM_DURING_SLEEP === 'true' && seconds === '120') {
  process.exit(143);
}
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

function killOwnedProcessGroup(child, signal) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

function waitForChildClose(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let timer;
    const done = () => {
      clearTimeout(timer);
      child.off('close', done);
      resolve();
    };
    timer = setTimeout(done, timeoutMs);
    child.once('close', done);
  });
}

function runDeployWithSignal(fixture, signal, t) {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', [path.join(fixture.dir, 'scripts', 'deploy.sh'), '--branch', 'release-test', '--expected-sha', expectedSha, '--skip-backup'], {
      cwd: fixture.dir,
      detached: true,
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
        HARNESS_BLOCK_SLEEP: 'true',
      },
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let closed = false;
    let failure;
    let pollTimer;
    let postSignalTimer;
    let killCloseTimer;
    child.stdout?.on('data', (data) => { stdout += data; });
    child.stderr?.on('data', (data) => { stderr += data; });
    const deadline = Date.now() + 15000;
    const clearHarnessTimers = () => {
      clearTimeout(pollTimer);
      clearTimeout(postSignalTimer);
      clearTimeout(killCloseTimer);
    };
    const forceKillAndWait = (error) => {
      failure ||= error;
      try {
        killOwnedProcessGroup(child, 'SIGKILL');
      } catch (killError) {
        failure ||= killError;
      }
      killCloseTimer = setTimeout(() => {
        if (!settled && !closed) {
          settled = true;
          clearHarnessTimers();
          reject(failure);
        }
      }, 2000);
    };
    t.after(async () => {
      clearHarnessTimers();
      if (!closed) {
        try {
          killOwnedProcessGroup(child, 'SIGKILL');
        } catch {
          // Best-effort cleanup; the bounded close wait below still prevents teardown hangs.
        }
        await waitForChildClose(child, 2000);
      }
    });
    const poll = () => {
      const runtime = JSON.parse(fs.readFileSync(fixture.runtimeFile, 'utf8'));
      if (runtime.sleeping) {
        try {
          killOwnedProcessGroup(child, signal);
        } catch (error) {
          forceKillAndWait(error);
          return;
        }
        postSignalTimer = setTimeout(() => {
          forceKillAndWait(new Error(`deploy did not close after ${signal}\nstdout=${stdout}\nstderr=${stderr}`));
        }, postSignalCloseTimeoutMs);
        return;
      }
      if (Date.now() > deadline) {
        forceKillAndWait(new Error(`deploy did not reach sleep before ${signal}\nstdout=${stdout}\nstderr=${stderr}`));
        return;
      }
      pollTimer = setTimeout(poll, 20);
    };
    poll();
    child.on('error', (error) => {
      if (!settled) {
        settled = true;
        clearHarnessTimers();
        reject(error);
      }
    });
    child.on('close', (status, childSignal) => {
      closed = true;
      clearHarnessTimers();
      if (!settled) {
        settled = true;
        if (failure) reject(failure);
        else resolve({ status, signal: childSignal, stdout, stderr });
      }
    });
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
  test('fake docker inspect is a pure runtime snapshot read', (t) => {
    const fixture = createFixture(t);
    const beforeBytes = fs.readFileSync(fixture.runtimeFile);
    const beforeStats = fs.statSync(fixture.runtimeFile, { bigint: true });
    const result = spawnSync(
      path.join(fixture.dir, 'bin', 'docker'),
      ['inspect', '--format', '{{.State.Running}}', 'old-backend-id'],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          HARNESS_SCENARIO: fixture.scenarioFile,
          HARNESS_RUNTIME: fixture.runtimeFile,
          HARNESS_LOG: fixture.logFile,
        },
      },
    );

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), 'true');
    assert.deepEqual(fs.readFileSync(fixture.runtimeFile), beforeBytes);
    assert.equal(
      fs.statSync(fixture.runtimeFile, { bigint: true }).mtimeNs,
      beforeStats.mtimeNs,
    );
    assert.equal(fs.existsSync(runtimeLockPath(fixture.runtimeFile)), false);
  });

  test('stale dead-owner runtime lock is recovered without residue', (t) => {
    const fixture = createFixture(t);
    const lockPath = runtimeLockPath(fixture.runtimeFile);
    fs.mkdirSync(lockPath, { mode: 0o700 });
    fs.writeFileSync(
      path.join(lockPath, 'owner.json'),
      JSON.stringify({
        token: 'stale-dead-owner',
        pid: 2_147_483_647,
        createdAt: Date.now() - 60_000,
      }),
      { mode: 0o600 },
    );
    const staleTime = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, staleTime, staleTime);

    updateRuntime(fixture.runtimeFile, runtime => {
      runtime.sessionIndex += 1;
    }, {
      lockTimeoutMs: 500,
      lockStaleMs: 10,
      lockPollMs: 1,
    });

    assert.equal(readRuntime(fixture.runtimeFile).sessionIndex, 1);
    assert.equal(fs.existsSync(lockPath), false);
    assert.deepEqual(
      fs.readdirSync(path.dirname(lockPath))
        .filter(name => name.includes('.lock.stale.')),
      [],
    );
  });

  test('stale-looking live-owner runtime lock is bounded and never stolen', (t) => {
    const fixture = createFixture(t);
    const lockPath = runtimeLockPath(fixture.runtimeFile);
    fs.mkdirSync(lockPath, { mode: 0o700 });
    fs.writeFileSync(
      path.join(lockPath, 'owner.json'),
      JSON.stringify({
        token: 'live-owner',
        pid: process.pid,
        createdAt: Date.now() - 60_000,
      }),
      { mode: 0o600 },
    );
    const staleTime = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, staleTime, staleTime);
    const startedAt = Date.now();

    assert.throws(
      () => updateRuntime(fixture.runtimeFile, runtime => {
        runtime.sessionIndex += 1;
      }, {
        lockTimeoutMs: 50,
        lockStaleMs: 10,
        lockPollMs: 1,
      }),
      error => error?.message === 'RUNTIME_LOCK_TIMEOUT'
        && error.cause?.code === 'EEXIST',
    );
    assert.ok(Date.now() - startedAt < 1_000);
    assert.equal(readRuntime(fixture.runtimeFile).sessionIndex, 0);
    assert.equal(fs.existsSync(lockPath), true);
    fs.unlinkSync(path.join(lockPath, 'owner.json'));
    fs.rmdirSync(lockPath);
  });

  test('unsafe symlink runtime lock is rejected without touching its target', (t) => {
    const fixture = createFixture(t);
    const lockPath = runtimeLockPath(fixture.runtimeFile);
    const targetDirectory = path.join(fixture.dir, 'lock-target');
    const sentinel = path.join(targetDirectory, 'sentinel');
    fs.mkdirSync(targetDirectory, { mode: 0o700 });
    fs.writeFileSync(sentinel, 'unchanged', { mode: 0o600 });
    fs.symlinkSync(targetDirectory, lockPath, 'dir');

    assert.throws(
      () => updateRuntime(fixture.runtimeFile, runtime => {
        runtime.sessionIndex += 1;
      }, {
        lockTimeoutMs: 50,
        lockStaleMs: 10,
        lockPollMs: 1,
      }),
      /RUNTIME_LOCK_UNSAFE/,
    );
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'unchanged');
    assert.equal(readRuntime(fixture.runtimeFile).sessionIndex, 0);
    fs.unlinkSync(lockPath);
  });

  for (const [name, corruptLock] of [
    ['world-writable', lockPath => {
      fs.mkdirSync(lockPath, { mode: 0o700 });
      fs.chmodSync(lockPath, 0o777);
    }],
    ['malformed-owner', lockPath => {
      fs.mkdirSync(lockPath, { mode: 0o700 });
      fs.writeFileSync(path.join(lockPath, 'owner.json'), '{', { mode: 0o600 });
      const staleTime = new Date(Date.now() - 60_000);
      fs.utimesSync(lockPath, staleTime, staleTime);
    }],
  ]) {
    test(`${name} runtime lock fails closed without changing the snapshot`, (t) => {
      const fixture = createFixture(t);
      const lockPath = runtimeLockPath(fixture.runtimeFile);
      const before = fs.readFileSync(fixture.runtimeFile);
      corruptLock(lockPath);

      assert.throws(
        () => updateRuntime(fixture.runtimeFile, runtime => {
          runtime.sessionIndex += 1;
        }, {
          lockTimeoutMs: 50,
          lockStaleMs: 10,
          lockPollMs: 1,
        }),
        /RUNTIME_LOCK_UNSAFE/,
      );
      assert.deepEqual(fs.readFileSync(fixture.runtimeFile), before);
      fs.chmodSync(lockPath, 0o700);
      if (fs.existsSync(path.join(lockPath, 'owner.json'))) {
        fs.unlinkSync(path.join(lockPath, 'owner.json'));
      }
      fs.rmdirSync(lockPath);
    });
  }

  test('failed mutation preserves the primary error and releases all runtime artifacts', (t) => {
    const fixture = createFixture(t);
    const primaryError = new Error('PRIMARY_MUTATION_FAILURE');
    const before = fs.readFileSync(fixture.runtimeFile);

    assert.throws(
      () => updateRuntime(fixture.runtimeFile, () => {
        throw primaryError;
      }),
      error => error === primaryError,
    );
    assert.deepEqual(fs.readFileSync(fixture.runtimeFile), before);
    assert.equal(fs.existsSync(runtimeLockPath(fixture.runtimeFile)), false);
    const temporaryPrefix = `.${path.basename(fixture.runtimeFile)}.`;
    assert.deepEqual(
      fs.readdirSync(path.dirname(fixture.runtimeFile))
        .filter(name => name.startsWith(temporaryPrefix) && name.endsWith('.tmp')),
      [],
    );
  });

  test('concurrent disjoint fake runtime mutations never lose state or expose partial JSON', async (t) => {
    const fixture = createFixture(t);
    const barrierDirectory = path.join(fixture.dir, 'runtime-writer-barrier');
    fs.mkdirSync(barrierDirectory, { mode: 0o700 });
    const repetitions = 8;
    const writerCount = repetitions * 3;
    const writerEnvironment = {
      ...process.env,
      HARNESS_SCENARIO: fixture.scenarioFile,
      HARNESS_RUNTIME: fixture.runtimeFile,
      HARNESS_LOG: fixture.logFile,
      HARNESS_BLOCK_SLEEP: 'true',
      HARNESS_SLEEP_WRITER_EXIT: 'true',
      HARNESS_ATOMIC_WRITE_PAUSE_MS: '5',
      HARNESS_RUNTIME_LOCK_TIMEOUT_MS: '10000',
      HARNESS_RUNTIME_BARRIER_DIR: barrierDirectory,
      HARNESS_RUNTIME_BARRIER_EXPECTED: String(writerCount),
      HARNESS_RUNTIME_BARRIER_TIMEOUT_MS: '10000',
    };
    const children = [];
    // The barrier makes every writer start from the same logical instant.
    // A read-once/full-snapshot implementation cannot produce a final state
    // containing all three disjoint mutations regardless of write order.
    for (let repetition = 0; repetition < repetitions; repetition += 1) {
      children.push(spawn(
        path.join(fixture.dir, 'bin', 'docker'),
        ['stop', 'old-backend-id'],
        { env: writerEnvironment, stdio: 'ignore' },
      ));
      children.push(spawn(
        path.join(fixture.dir, 'bin', 'docker'),
        ['stop', 'old-worker-id'],
        { env: writerEnvironment, stdio: 'ignore' },
      ));
      children.push(spawn(
        path.join(fixture.dir, 'bin', 'sleep'),
        ['120'],
        { env: writerEnvironment, stdio: 'ignore' },
      ));
    }

    let readers = 0;
    let activeWriters = children.length;
    const completions = children.map(child => new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', status => {
        activeWriters -= 1;
        if (status === 0) resolve();
        else reject(new Error(`atomic runtime writer exited ${status}`));
      });
    }));
    let completionError;
    const allCompletions = Promise.all(completions).catch(error => {
      completionError = error;
    });

    while (activeWriters > 0) {
      const runtime = readRuntime(fixture.runtimeFile);
      assert.equal(typeof runtime.services.backend.id, 'string');
      readers += 1;
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    await allCompletions;
    if (completionError) throw completionError;

    assert.ok(readers >= 10, `expected repeated concurrent reads, received ${readers}`);
    const finalRuntime = readRuntime(fixture.runtimeFile);
    assert.equal(finalRuntime.sleeping, true);
    assert.equal(finalRuntime.services.backend.running, false);
    assert.equal(finalRuntime.services.worker.running, false);
    assert.equal(finalRuntime.services.frontend.running, true);
    assert.equal(finalRuntime.sessionIndex, 0);
    const temporaryPrefix = `.${path.basename(fixture.runtimeFile)}.`;
    assert.deepEqual(
      fs.readdirSync(path.dirname(fixture.runtimeFile))
        .filter(name => name.startsWith(temporaryPrefix) && name.endsWith('.tmp')),
      [],
    );
    assert.equal(fs.existsSync(runtimeLockPath(fixture.runtimeFile)), false);
    fs.rmSync(barrierDirectory, { recursive: true, force: false });
  });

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
    const releaseManifestPath = path.join(fixture.dir, 'state', 'release-image-digests.json');
    assert.deepEqual(JSON.parse(fs.readFileSync(releaseManifestPath, 'utf8')), {
      version: 1,
      sha: expectedSha,
      images: { backend: newAppImage, worker: newAppImage, frontend: newFrontendImage },
    });
    assert.equal(fs.statSync(releaseManifestPath).mode & 0o777, 0o600);
    assert.equal(fs.existsSync(path.join(fixture.dir, 'state', 'email-quarantine-forward-recovery.json')), false);
  });

  test('marker commit failure restores the exact prior release-image manifest', (t) => {
    const fixture = createFixture(t, { migrationRows: appliedRows });
    const releaseManifestPath = path.join(fixture.dir, 'state', 'release-image-digests.json');
    const priorManifest = {
      version: 1,
      sha: runningSha,
      images: { backend: oldAppImage, worker: oldAppImage, frontend: oldFrontendImage },
    };
    fs.writeFileSync(releaseManifestPath, `${JSON.stringify(priorManifest)}\n`, { mode: 0o600 });
    const result = runDeploy(fixture, [], { HARNESS_DEPLOYED_MARKER_MV_FAIL: 'true' });
    assert.notEqual(result.status, 0);
    assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(), runningSha);
    assert.deepEqual(JSON.parse(fs.readFileSync(releaseManifestPath, 'utf8')), priorManifest);
    assert.equal(fs.statSync(releaseManifestPath).mode & 0o777, 0o600);
  });

  test('both applied migrations retain the zero-downtime path', (t) => {
    const fixture = createFixture(t, { migrationRows: appliedRows });
    const result = runDeploy(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const entries = commands(fixture);
    assert.equal(entries.some((entry) => entry[0] === 'docker' && entry[1] === 'stop'), false);
    assert.equal(entries.some((entry) => entry[0] === 'sleep' && entry[1] === '120'), false);
    assert.ok(entries.some((entry) => entry.includes('migrate') && entry.includes('deploy')));
    const ownership = commandIndex(entries, (entry) => (
      entry.some((value) => value.includes('neryth:caddy-volume-ownership'))
    ));
    const appStart = commandIndex(entries, (entry) => entry.includes('up') && entry.includes('--remove-orphans'));
    assert.ok(ownership >= 0 && appStart > ownership, 'Caddy ownership verification must precede activation');
    assert.ok(entries[ownership].includes('--user') && entries[ownership].includes('0:0'));
    assert.ok(entries[ownership].includes('--cap-drop') && entries[ownership].includes('ALL'));
    assert.ok(entries[ownership].includes('NET_BIND_SERVICE'));
    assert.equal(entries[ownership].filter((value) => value === '--cap-add').length, 2);
    assert.ok(entries[ownership].includes('CHOWN') && entries[ownership].includes('DAC_OVERRIDE'));
  });

  test('already non-root Redis stays online and skips ownership mutation', (t) => {
    const fixture = createFixture(t, { migrationRows: appliedRows });
    const result = runDeploy(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const entries = commands(fixture);
    assert.equal(entries.some((entry) => (
      entry[0] === 'docker' && entry[1] === 'stop' && entry[2] === 'old-redis-id'
    )), false);
    assert.equal(entries.some((entry) => (
      entry.some((value) => value.includes('neryth:redis-volume-ownership'))
    )), false);
  });

  test('root-era Redis is stopped and redis_data is verified before non-root activation', (t) => {
    const fixture = createFixture(t, { migrationRows: appliedRows, redisUser: '' });
    const result = runDeploy(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const entries = commands(fixture);
    const stop = commandIndex(entries, (entry) => (
      entry[0] === 'docker' && entry[1] === 'stop' && entry[2] === 'old-redis-id'
    ));
    const ownership = commandIndex(entries, (entry) => (
      entry.some((value) => value.includes('neryth:redis-volume-ownership'))
    ));
    const redisStart = commandIndex(entries, (entry) => (
      entry.includes('up') && entry.includes('db') && entry.includes('redis')
    ));
    assert.ok(stop >= 0 && ownership > stop && redisStart > ownership, 'stop -> ownership verify -> activate order required');
    assert.ok(entries[ownership].includes('--user') && entries[ownership].includes('0:0'));
    assert.ok(entries[ownership].includes('--cap-drop') && entries[ownership].includes('ALL'));
    assert.ok(entries[ownership].filter((value) => value === '--cap-add').length === 2);
    assert.ok(entries[ownership].includes('CHOWN') && entries[ownership].includes('DAC_OVERRIDE'));
  });

  test('failed Redis ownership migration restarts the exact old Redis before activation', (t) => {
    const fixture = createFixture(t, {
      migrationRows: appliedRows,
      redisUser: '',
      redisOwnershipFail: true,
    });
    const result = runDeploy(fixture);
    assert.notEqual(result.status, 0);
    const entries = commands(fixture);
    assert.ok(entries.some((entry) => entry[0] === 'docker' && entry[1] === 'stop' && entry[2] === 'old-redis-id'));
    assert.ok(entries.some((entry) => (
      entry.some((value) => value.includes('neryth:redis-volume-ownership'))
    )));
    assert.ok(entries.some((entry) => entry[0] === 'docker' && entry[1] === 'start' && entry[2] === 'old-redis-id'));
    assert.equal(entries.some((entry) => entry.includes('up') && entry.includes('db') && entry.includes('redis')), false);
    assert.equal(entries.some((entry) => entry.includes('up') && entry.includes('--remove-orphans')), false);
  });

  test('failed hardened Redis runtime proof recreates the immutable old Redis image', (t) => {
    const fixture = createFixture(t, {
      migrationRows: appliedRows,
      redisUser: '',
      redisRuntimeFailNew: true,
    });
    const result = runDeploy(fixture);
    assert.notEqual(result.status, 0);
    const entries = commands(fixture);
    const ownership = commandIndex(entries, (entry) => (
      entry.some((value) => value.includes('neryth:redis-volume-ownership'))
    ));
    const newRuntimeProof = commandIndex(entries, (entry) => (
      entry.some((value) => value.includes('neryth:redis-runtime-proof'))
    ));
    const immutableRollback = commandIndex(entries, (entry) => (
      entry.includes('up') &&
      entry.includes('--force-recreate') &&
      entry.includes('redis') &&
      entry.some((value) => value.includes('redis-rollback-compose-'))
    ));
    assert.ok(ownership >= 0 && newRuntimeProof > ownership && immutableRollback > newRuntimeProof);
    assert.equal(entries.some((entry) => entry.includes('up') && entry.includes('--remove-orphans')), false);
    const runtime = JSON.parse(fs.readFileSync(fixture.runtimeFile, 'utf8'));
    assert.deepEqual(runtime.services.redis, {
      id: 'rollback-redis-id',
      image: oldRedisImage,
      configHash: 'rollback-redis-config',
      running: true,
      user: '999:1000',
    });
    assert.equal(fs.readdirSync(path.join(fixture.dir, 'state')).some((name) => name.startsWith('redis-rollback-compose-')), false);
  });

  test('root-era Caddy is stopped before ownership migration and activates only after verification', (t) => {
    const fixture = createFixture(t, { migrationRows: appliedRows, frontendUser: '' });
    const result = runDeploy(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const entries = commands(fixture);
    const stop = commandIndex(entries, (entry) => (
      entry[0] === 'docker' && entry[1] === 'stop' && entry[2] === 'old-frontend-id'
    ));
    const ownership = commandIndex(entries, (entry) => (
      entry.some((value) => value.includes('neryth:caddy-volume-ownership'))
    ));
    const appStart = commandIndex(entries, (entry) => entry.includes('up') && entry.includes('--remove-orphans'));
    assert.ok(stop >= 0 && ownership > stop && appStart > ownership, 'stop -> ownership verify -> activate order required');
    assert.ok(entries[ownership].includes('--user') && entries[ownership].includes('0:0'));
    assert.ok(entries[ownership].includes('--cap-drop') && entries[ownership].includes('ALL'));
    assert.ok(entries[ownership].includes('NET_BIND_SERVICE'));
    assert.equal(entries[ownership].filter((value) => value === '--cap-add').length, 2);
    assert.ok(entries[ownership].includes('CHOWN') && entries[ownership].includes('DAC_OVERRIDE'));
  });

  test('failed Caddy ownership migration restarts the exact old frontend before activation', (t) => {
    const fixture = createFixture(t, {
      migrationRows: appliedRows,
      frontendUser: '',
      caddyOwnershipFail: true,
    });
    const result = runDeploy(fixture);
    assert.notEqual(result.status, 0);
    const entries = commands(fixture);
    assert.ok(entries.some((entry) => entry[0] === 'docker' && entry[1] === 'stop' && entry[2] === 'old-frontend-id'));
    assert.ok(entries.some((entry) => (
      entry.some((value) => value.includes('neryth:caddy-volume-ownership'))
    )));
    assert.ok(entries.some((entry) => entry[0] === 'docker' && entry[1] === 'start' && entry[2] === 'old-frontend-id'));
    assert.equal(entries.some((entry) => entry.includes('up') && entry.includes('--remove-orphans')), false);
  });

  test('FTS preflight uses named owner env before migrate and app replacement', (t) => {
    const fixture = createFixture(t, { migrationRows: appliedRows });
    const result = runDeploy(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const entries = commands(fixture);
    const preflight = commandIndex(entries, (entry) => (
      entry[0] === 'docker'
      && entry.some((value) => value.endsWith('/ensure-document-embedding-fts-index.cjs'))
    ));
    const migrate = commandIndex(entries, (entry) => (
      entry[0] === 'docker'
      && entry.includes('migrate')
      && entry.includes('deploy')
    ));
    const appStart = commandIndex(entries, (entry) => (
      entry[0] === 'docker'
      && entry.includes('up')
      && entry.includes('--remove-orphans')
    ));

    assert.ok(
      preflight >= 0 && migrate > preflight && appStart > migrate,
      JSON.stringify(entries),
    );
    assert.ok(entries[preflight].includes('DATABASE_URL'));
    assert.ok(entries[preflight].includes('DIRECT_URL'));
    assert.doesNotMatch(JSON.stringify(entries[preflight]), /test-only-password/);
  });

  test('FTS preflight failure blocks migrate and application replacement', (t) => {
    const fixture = createFixture(t, {
      migrationRows: appliedRows,
      ftsPreflightFail: true,
    });
    const result = runDeploy(fixture);
    assert.notEqual(result.status, 0);
    const entries = commands(fixture);

    assert.ok(entries.some((entry) => (
      entry[0] === 'docker'
      && entry.some((value) => value.endsWith('/ensure-document-embedding-fts-index.cjs'))
    )), JSON.stringify(entries));
    assert.equal(entries.some((entry) => (
      entry.includes('migrate') && entry.includes('deploy')
    )), false);
    assert.equal(entries.some((entry) => (
      entry.includes('up') && entry.includes('--remove-orphans')
    )), false);
    assert.equal(
      fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(),
      runningSha,
    );
  });

  for (const [name, rows, succeeds] of [
    ['both pending', '', true],
    ['first applied second pending', `${migrationOne}|${migrationOneChecksum}|100|1|0\n`, true],
    ['clean successes', appliedRows, true],
    ['older rolled back then successful history', `${migrationOne}|${migrationOneChecksum}|100|0|1\n${migrationOne}|${migrationOneChecksum}|200|1|0\n${migrationTwo}|${migrationTwoChecksum}|300|1|0\n`, true],
    ['reversed migration successes', `${migrationOne}|${migrationOneChecksum}|300|1|0\n${migrationTwo}|${migrationTwoChecksum}|200|1|0\n`, false],
    ['migration successes at the same timestamp', `${migrationOne}|${migrationOneChecksum}|300|1|0\n${migrationTwo}|${migrationTwoChecksum}|300|1|0\n`, false],
    ['hardening attempt before prerequisite success', `${migrationOne}|${migrationOneChecksum}|300|1|0\n${migrationTwo}|${migrationTwoChecksum}|100|0|1\n${migrationTwo}|${migrationTwoChecksum}|400|1|0\n`, false],
    ['rolled back row newer than success', `${migrationOne}|${migrationOneChecksum}|200|1|0\n${migrationOne}|${migrationOneChecksum}|300|0|1\n${migrationTwo}|${migrationTwoChecksum}|400|1|0\n`, false],
    ['multiple successes', `${migrationOne}|${migrationOneChecksum}|100|1|0\n${migrationOne}|${migrationOneChecksum}|200|1|0\n`, false],
    ['unresolved failure', `${migrationOne}|${migrationOneChecksum}|100|0|0\n`, false],
    ['checksum drift', `${migrationOne}|${'0'.repeat(64)}|100|1|0\n`, false],
    ['malformed output', 'not-a-raw-history-row\n', false],
  ]) {
    test(`migration history matrix: ${name}`, (t) => {
      const fixture = createFixture(t, { migrationRows: rows });
      const result = runDeploy(fixture);
      assert.equal(result.status === 0, succeeds, result.stderr || result.stdout);
    });
  }

  test('retired queue gate authenticates through container environment without secret argv', (t) => {
    const secret = 'fixture-redis-secret-never-log';
    const fixture = createFixture(t, { redisRequirepass: true, redisPasswordSentinel: secret });
    const result = runDeploy(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const redisCommand = commands(fixture).find((entry) => entry[0] === 'docker' && entry.join(' ').includes('redis-cli'));
    assert.match(redisCommand.join(' '), /REDISCLI_AUTH="\$REDIS_PASSWORD"/);
    assert.doesNotMatch(JSON.stringify(commands(fixture)), new RegExp(secret));
    assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, new RegExp(secret));
  });

  for (const [name, scenario] of [
    ['NOAUTH response', { queueCount: 'NOAUTH Authentication required.' }],
    ['server error response', { redisServerError: true }],
  ]) {
    test(`retired queue ${name} fails closed`, (t) => {
      const fixture = createFixture(t, scenario);
      const result = runDeploy(fixture);
      assert.notEqual(result.status, 0);
      assert.ok(commands(fixture).some((entry) => entry[0] === 'docker' && entry[1] === 'start'));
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

  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    test(`${signal} during real fixed sleep restores exact old writers and never touches frontend`, async (t) => {
      const fixture = createFixture(t);
      const result = await runDeployWithSignal(fixture, signal, t);
      assert.notEqual(result.status, 0);
      const entries = commands(fixture);
      assert.deepEqual(entries.find((entry) => entry[0] === 'docker' && entry[1] === 'start')?.slice(2), ['old-backend-id', 'old-worker-id']);
      assert.equal(entries.some((entry) => entry.includes('--force-recreate') && entry.includes('frontend')), false);
    });
  }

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
    const runtime = JSON.parse(fs.readFileSync(fixture.runtimeFile, 'utf8'));
    assert.equal(runtime.services.backend.running, false);
    assert.equal(runtime.services.worker.running, false);
  });

  for (const [name, scenario] of [
    ['Compose ps failure', { postBoundaryPsFail: true }],
    ['docker stop failure', { postStopFail: true }],
    ['running-state verification failure', { postStopStillRunning: 'new-backend-id' }],
    ['inspect failure', { postStopInspectFail: 'new-backend-id' }],
    ['collect success then final enumeration failure', { postBoundaryPsFailAfter: 2 }],
  ]) {
    test(`post-boundary ${name} reports CRITICAL unresolved writer state`, (t) => {
      const fixture = createFixture(t, scenario);
      const result = runDeploy(fixture, [], { HARNESS_HEALTH_FAIL: 'true' });
      assert.notEqual(result.status, 0);
      assert.match(`${result.stdout}\n${result.stderr}`, /CRITICAL: application writer stop state is unresolved/);
      assert.equal(commands(fixture).some((entry) => entry[0] === 'docker' && entry[1] === 'start'), false);
    });
  }

  test('only aggregate expired lease count is logged', (t) => {
    const fixture = createFixture(t, { expiredLeaseCount: '7', sensitiveSentinel: 'recipient@example.invalid' });
    const result = runDeploy(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /7 expired EMAIL PROCESSING/);
    assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /recipient@example\.invalid/);
  });
}

module.exports = {
  createFixture,
  runDeploy,
  commands,
  expectedSha,
  runningSha,
  migrationOne,
  migrationTwo,
  appliedRows,
  oldAppImage,
  oldFrontendImage,
  newAppImage,
  newFrontendImage,
};
if (require.main === module) registerTests();
