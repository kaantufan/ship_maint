#!/usr/bin/env node

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const expectedSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const runningSha = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const oldAppImage = `sha256:${'1'.repeat(64)}`;
const oldFrontendImage = `sha256:${'2'.repeat(64)}`;
const newAppImage = `sha256:${'3'.repeat(64)}`;
const newFrontendImage = `sha256:${'4'.repeat(64)}`;
const migrationOne = '20260719120000_email_submission_quarantine';
const migrationTwo = '20260719123000_email_submission_quarantine_hardening';
const manualApprovalMigration = '20260824160000_manual_evaluation_approval';
const migrationOneChecksum = 'a7f658442bea90c4e99c3c883e73fc8a2de1ad8eac84ed37a51dcb4417d55b50';
const migrationTwoChecksum = 'c21186e3d8fe3e1b315c13a870ce470e68cf4566e5f0de2fd7d390e690d9eca8';
const manualApprovalMigrationChecksum = '4184ebaf43c356416e5782b69ac053b09b174c5ed40d69f6586a08e4871c9ca3';
const appliedRows = `${migrationOne}|${migrationOneChecksum}|100|1|0\n${migrationTwo}|${migrationTwoChecksum}|200|1|0\n`;
const manualApprovalAppliedRows = `${manualApprovalMigration}|${manualApprovalMigrationChecksum}|300|1|0\n`;

const mobileMigrationNames = [
  '20260827010000_mobile_attachment_evidence_manifest',
  '20260827020000_mobile_sync_append_only_recovery',
  '20260827030000_mobile_work_order_review_receipts',
  '20261003202000_mobile_attachment_pending_scan_rescan',
];
const mobileMigrationChecksums = mobileMigrationNames.map((name) => crypto.createHash('sha256')
  .update(fs.readFileSync(path.join(root, 'backend/prisma/migrations', name, 'migration.sql'))).digest('hex'));
const mobileAppliedRows = mobileMigrationNames.map((name, index) => `${name}|${mobileMigrationChecksums[index]}|${400 + index * 100}|1|0\n`).join('');

function writeExecutable(file, body) {
  fs.writeFileSync(file, body, { mode: 0o755 });
}

function createFixture(t, scenario = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-deploy-quiesce-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'scripts', 'lib'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'backend', 'prisma', 'migrations', migrationOne), { recursive: true });
  fs.mkdirSync(path.join(dir, 'backend', 'prisma', 'migrations', migrationTwo), { recursive: true });
  fs.mkdirSync(path.join(dir, 'backend', 'prisma', 'migrations', manualApprovalMigration), { recursive: true });
  for (const name of mobileMigrationNames) fs.mkdirSync(path.join(dir, 'backend/prisma/migrations', name), { recursive: true });
  fs.mkdirSync(path.join(dir, '.git'));
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.mkdirSync(path.join(dir, 'state'));
  fs.mkdirSync(path.join(dir, 'backups'));

  for (const relative of [
    'scripts/deploy.sh',
    'scripts/lib/deploy-rollback.sh',
    'scripts/lib/deploy-migrations.sh',
    'scripts/lib/run-bounded-command.sh',
    `backend/prisma/migrations/${migrationOne}/migration.sql`,
    `backend/prisma/migrations/${migrationTwo}/migration.sql`,
    `backend/prisma/migrations/${manualApprovalMigration}/migration.sql`,
    ...mobileMigrationNames.map((name) => `backend/prisma/migrations/${name}/migration.sql`),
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
    'APP_DB_PASSWORD=fixture-app-password-with-more-than-32-chars',
    'CUTOVER_WRITE_MODE=blocked',
    'DNS_PROVIDER=none',
    'CLOUDFLARE_PURGE_REQUIRED=false',
    '',
  ].join('\n'), { mode: 0o600 });
  fs.writeFileSync(path.join(dir, 'state', 'deployed-sha'), `${runningSha}\n`, { mode: 0o600 });
  const backupSetId = 'predeploy_20260819_120000';
  const backupManifestPath = path.join(dir, 'backups', `backup_${backupSetId}.manifest.json`);
  fs.writeFileSync(backupManifestPath, `${JSON.stringify({
    version: 1,
    set_id: backupSetId,
    source_sha: runningSha,
    fixture: true,
  })}\n`, { mode: 0o600 });
  const backupManifestSha256 = crypto
    .createHash('sha256')
    .update(fs.readFileSync(backupManifestPath))
    .digest('hex');
  fs.writeFileSync(path.join(dir, 'state', 'last-backup.json'), `${JSON.stringify({
    version: 2,
    kind: 'predeploy',
    set_id: backupSetId,
    source_sha: runningSha,
    completed_epoch: Math.floor(Date.now() / 1000),
    offsite_committed: true,
    offsite_provider: 'b2',
    manifest_sha256: backupManifestSha256,
  })}\n`, { mode: 0o600 });

  const scenarioFile = path.join(dir, 'scenario.json');
  const runtimeFile = path.join(dir, 'runtime.json');
  const logFile = path.join(dir, 'commands.jsonl');
  fs.writeFileSync(scenarioFile, JSON.stringify({
    migrationRows: '',
    manualApprovalMigrationRows: scenario.migrationRows === appliedRows
      ? manualApprovalAppliedRows
      : '',
    // A pending manual prerequisite cannot coexist with terminal mobile migrations.
    mobileMigrationRows: scenario.migrationRows === appliedRows && scenario.manualApprovalMigrationRows !== '' ? mobileAppliedRows : '',
    sessionCounts: ['0', '0'],
    queueCount: '0',
    activeLeaseCount: '0',
    expiredLeaseCount: '0',
    ...scenario,
  }));
  fs.writeFileSync(runtimeFile, JSON.stringify({
    services: {
      db: { id: 'dddddddddddd', image: `sha256:${'d'.repeat(64)}`, configHash: 'old-db-config', running: true },
      backend: { id: 'old-backend-id', image: oldAppImage, configHash: 'old-backend-config', running: true },
      worker: { id: 'old-worker-id', image: oldAppImage, configHash: 'old-worker-config', running: scenario.workerRunning ?? true },
      frontend: { id: 'old-frontend-id', image: oldFrontendImage, configHash: 'old-frontend-config', running: true },
    },
    newImages: {
      backend: newAppImage,
      worker: newAppImage,
      frontend: newFrontendImage,
    },
    imageTags: {
      'neryth-app': newAppImage,
      'nerythfixture-frontend': newFrontendImage,
    },
    sessionIndex: 0,
    postBoundaryPsCount: 0,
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
  ? args.findIndex((value, index) => index > 0 && ['config', 'ps', 'exec', 'run', 'up', 'build', 'images', 'logs'].includes(value))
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
    if ((scenario.postStopInspectFail && !service.running && id === scenario.postStopInspectFail) ||
        scenario.resumeInspectFail === id) process.exit(1);
    if (format.includes('.Mounts') && id === 'dddddddddddd') {
      const project = process.cwd().split('/').at(-1).toLowerCase();
      if (format.includes('/var/lib/postgresql/data')) process.stdout.write(project + '_pgdata\n');
      else if (format.includes('/var/lib/postgresql/wal-archive')) process.stdout.write(project + '_postgres_wal_archive\n');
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
  save();
  process.exit(0);
}
if (args[0] === 'container' && args[1] === 'ls') {
  if (scenario.containerLsFail || scenario.postStopInspectFail) process.exit(1);
  const filter = args[args.indexOf('--filter') + 1] || '';
  const id = filter.replace(/^id=/, '');
  if (serviceForId(id)) process.stdout.write(id + '\n');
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
  for (const id of args.slice(1)) {
    const found = serviceForId(id);
    if (!found) process.exit(1);
    if (!(args[0] === 'stop' && scenario.postStopStillRunning === id)) found[1].running = args[0] === 'start';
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
  if (args.join(' ').includes('org.opencontainers.image.revision')) {
    process.stdout.write((scenario.frontendReleaseSha || process.env.HARNESS_EXPECTED_SHA) + '\n');
    process.exit(0);
  }
  process.stdout.write(id + '\n'); process.exit(0);
}
if (args[0] === 'image' || args[0] === 'builder') process.exit(0);
if (action === 'config') {
  if (scenario.invalidWalConfig) {
    process.stdout.write('{"services":{},"volumes":{}}\n');
  } else {
    const project = process.cwd().split('/').at(-1).toLowerCase();
    const dataVolume = project + '_pgdata';
    const walVolume = project + '_postgres_wal_archive';
    process.stdout.write(JSON.stringify({
      name: 'nerythfixture',
      services: {
        backend: { image: 'neryth-app' },
        worker: { image: 'neryth-app' },
        frontend: { image: null, build: { context: process.cwd(), dockerfile: 'Dockerfile.frontend' } },
        db: {
          image: 'pgvector/pgvector:0.8.1-pg16@sha256:33198da2828a14c30348d2ccb4750833d5ed9a44c88d840a0e523d7417120337',
          command: ['postgres', '-c', 'archive_mode=on', '-c', 'archive_command=test ! -f /var/lib/postgresql/wal-archive/%f && cp %p /var/lib/postgresql/wal-archive/%f', '-c', 'archive_timeout=3600s'],
          depends_on: { 'wal-archive-init': { condition: 'service_completed_successfully' } },
          volumes: [
            { type: 'volume', source: 'pgdata', target: '/var/lib/postgresql/data' },
            { type: 'volume', source: 'postgres_wal_archive', target: '/var/lib/postgresql/wal-archive' },
          ],
        },
        'wal-archive-init': {
          image: 'pgvector/pgvector:0.8.1-pg16@sha256:33198da2828a14c30348d2ccb4750833d5ed9a44c88d840a0e523d7417120337',
          user: '0:0',
          restart: 'no',
          command: ['install -d -m 0700 -o postgres -g postgres /var/lib/postgresql/wal-archive'],
          volumes: [{ type: 'volume', source: 'postgres_wal_archive', target: '/var/lib/postgresql/wal-archive' }],
        },
      },
      volumes: {
        pgdata: { name: dataVolume },
        postgres_wal_archive: { name: walVolume },
      },
    }) + '\n');
  }
  process.exit(0);
}
if (action === 'ps') {
  if (runtime.appReplaced) {
    runtime.postBoundaryPsCount += 1;
    save();
    if (scenario.postBoundaryPsFail ||
        (scenario.postBoundaryPsFailAfter && runtime.postBoundaryPsCount > scenario.postBoundaryPsFailAfter)) process.exit(1);
  }
  if (scenario.resumeComposePsFail && !runtime.appReplaced) process.exit(1);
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
  if (tail.includes('pg_isready')) process.exit(0);
  if (tail.includes('--user') && tail.includes('postgres') && tail.includes('sh')) {
    process.exit(scenario.invalidWalSpool ? 1 : 0);
  }
  const input = fs.readFileSync(0, 'utf8');
  if (tail.includes('psql')) {
    if (scenario.psqlFail && !input.includes('neryth:wal-archive-runtime')) process.exit(1);
    if (input.includes('neryth:wal-archive-runtime')) {
      if (scenario.invalidWalRuntime) process.stdout.write('f|off||0\n');
      else process.stdout.write('t|on|test ! -f /var/lib/postgresql/wal-archive/%f && cp %p /var/lib/postgresql/wal-archive/%f|3600\n');
    } else if (input.includes('neryth:migration-history')) process.stdout.write(scenario.migrationRows);
    else if (input.includes('neryth:manual-approval-migration-history')) process.stdout.write(scenario.manualApprovalMigrationRows);
    else if (input.includes('neryth:mobile-migration-history')) {
      if (scenario.envDriftOnHistory) fs.appendFileSync(process.cwd() + '/.env', 'MOBILE_FIXTURE_DRIFT=true\n');
      process.stdout.write(scenario.mobileMigrationRows);
    }
    else if (input.includes('neryth:app-sessions')) {
      const values = scenario.sessionCounts || ['0', '0'];
      process.stdout.write(String(values[Math.min(runtime.sessionIndex++, values.length - 1)]) + '\n'); save();
    } else if (input.includes('neryth:active-email-leases')) process.stdout.write(String(scenario.activeLeaseCount) + '\n');
    else if (input.includes('neryth:expired-email-leases')) process.stdout.write(String(scenario.expiredLeaseCount) + '\n');
    else if (input.includes('CREATE ROLE') && input.includes('ALTER DEFAULT PRIVILEGES')) process.exit(0);
    else process.exit(2);
    process.exit(0);
  }
  if (tail.join(' ').includes('redis-cli')) {
    if (scenario.redisFail) process.exit(1);
    if (scenario.redisServerError) { process.stdout.write('ERR fixture server failure\n'); process.exit(0); }
    const commandText = tail.join(' ');
    if (scenario.redisRequirepass && !commandText.includes('REDISCLI_AUTH="$REDIS_PASSWORD"')) {
      process.stdout.write('NOAUTH Authentication required.\n'); process.exit(0);
    }
    process.stdout.write(String(scenario.queueCount) + '\n'); process.exit(0);
  }
}
if (action === 'run') {
  if (scenario.envDriftOnMigration && tail.includes('migrate') && tail.includes('deploy')) fs.appendFileSync(process.cwd() + '/.env', 'MOBILE_FIXTURE_AFTER_MIGRATE=true\n');
  process.exit(scenario.migrationFail ? 1 : 0);
}
if (action === 'up') {
  const mentionsApp = ['backend', 'worker', 'frontend'].some((name) => tail.includes(name)) || tail.includes('--remove-orphans');
  if (mentionsApp) {
    runtime.services.backend = { id: 'new-backend-id', image: runtime.newImages.backend, configHash: 'new-backend-config', running: true };
    runtime.services.worker = { id: 'new-worker-id', image: runtime.newImages.worker, configHash: 'new-worker-config', running: true };
    runtime.services.frontend = { id: 'new-frontend-id', image: runtime.newImages.frontend, configHash: 'new-frontend-config', running: true };
    runtime.appReplaced = true;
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
const args = process.argv.slice(2);
const target = args.at(-1) || '';
if (target.endsWith('/deployed-sha') && process.env.HARNESS_DEPLOYED_MARKER_MV_FAIL === 'true') {
  process.exit(1);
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
const seconds = process.argv[2] || '';
fs.appendFileSync(process.env.HARNESS_LOG, JSON.stringify(['sleep', seconds]) + '\n');
if (process.env.HARNESS_BLOCK_SLEEP === 'true' && seconds === '120') {
  const runtime = JSON.parse(fs.readFileSync(process.env.HARNESS_RUNTIME, 'utf8'));
  runtime.sleeping = true;
  fs.writeFileSync(process.env.HARNESS_RUNTIME, JSON.stringify(runtime));
  setInterval(() => {}, 1000);
} else if (process.env.HARNESS_TERM_DURING_SLEEP === 'true' && seconds === '120') {
  process.exit(143);
}
`);
  writeExecutable(path.join(dir, 'bin', 'sync'), String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const scenario = JSON.parse(fs.readFileSync(process.env.HARNESS_SCENARIO, 'utf8'));
fs.appendFileSync(process.env.HARNESS_LOG, JSON.stringify(['sync', ...args]) + '\n');
if (scenario.receiptSyncFail && args.some((arg) => arg.includes('email-quarantine-forward-recovery'))) process.exit(1);
if (scenario.envDriftOnReceiptSync && args.at(-1) === process.env.NERYTH_STATE_DIR) fs.appendFileSync(process.cwd() + '/.env', 'MOBILE_FIXTURE_AFTER_RECEIPT=true\n');
const fd = fs.openSync(args.at(-1), fs.constants.O_RDONLY);
try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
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
      let runtime;
      try {
        runtime = JSON.parse(fs.readFileSync(fixture.runtimeFile, 'utf8'));
      } catch (error) {
        if (Date.now() > deadline) {
          forceKillAndWait(new Error(`deploy runtime state stayed unreadable before ${signal}: ${error.message}\nstdout=${stdout}\nstderr=${stderr}`));
          return;
        }
        pollTimer = setTimeout(poll, 20);
        return;
      }
      if (runtime.sleeping) {
        try {
          killOwnedProcessGroup(child, signal);
        } catch (error) {
          forceKillAndWait(error);
          return;
        }
        postSignalTimer = setTimeout(() => {
          forceKillAndWait(new Error(`deploy did not close after ${signal}\nstdout=${stdout}\nstderr=${stderr}`));
        }, 5000);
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

  test('mobile-only pending migrations quiesce old writers with legacy migrations applied', (t) => {
    const fixture = createFixture(t, { migrationRows: appliedRows, mobileMigrationRows: '' });
    const result = runDeploy(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const entries = commands(fixture);
    const stop = commandIndex(entries, (entry) => entry[0] === 'docker' && entry[1] === 'stop');
    const migrate = commandIndex(entries, (entry) => entry.includes('migrate') && entry.includes('deploy'));
    assert.ok(stop >= 0 && migrate > stop, 'mobile NOT NULL boundary must stop exact old writers first');
    assert.deepEqual(entries[stop].slice(2), ['old-backend-id', 'old-worker-id']);
    const receiptSync = commandIndex(entries, (entry) => entry[0] === 'sync' && entry.some((arg) => arg.includes('email-quarantine-forward-recovery')));
    const directorySync = commandIndex(entries, (entry) => entry[0] === 'sync' && entry.at(-1) === path.join(fixture.dir, 'state'));
    assert.ok(receiptSync > stop && directorySync > receiptSync && migrate > directorySync, 'receipt and directory must be fsynced before migrate');
  });

  for (const failure of ['migration', 'health']) {
    test(`mobile-only pending ${failure} failure retains exact receipt and never restores old writers`, (t) => {
      const fixture = createFixture(t, { migrationRows: appliedRows, mobileMigrationRows: '', migrationFail: failure === 'migration' });
      const result = runDeploy(fixture, [], failure === 'health' ? { HARNESS_HEALTH_FAIL: 'true' } : {});
      assert.notEqual(result.status, 0);
      const entries = commands(fixture);
      assert.equal(entries.some((entry) => entry[0] === 'docker' && entry[1] === 'start'), false);
      assert.equal(entries.some((entry) => entry.includes('--force-recreate')), false);
      const receiptPath = path.join(fixture.dir, 'state/email-quarantine-forward-recovery.json');
      assert.ok(fs.existsSync(receiptPath), 'mobile boundary must preserve a durable forward receipt');
      const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
      assert.deepEqual(receipt.migrations.map(({ name }) => name), [migrationOne, migrationTwo, manualApprovalMigration, ...mobileMigrationNames]);
      assert.deepEqual(receipt.migrations.slice(3).map(({ checksum }) => checksum), mobileMigrationChecksums);
      assert.equal(receipt.environmentSha256, crypto.createHash('sha256').update(fs.readFileSync(path.join(fixture.dir, '.env'))).digest('hex'));
      assert.equal(fs.statSync(receiptPath).mode & 0o777, 0o600);
      assert.equal(fs.readFileSync(path.join(fixture.dir, 'state/deployed-sha'), 'utf8').trim(), runningSha);
      const runtime = JSON.parse(fs.readFileSync(fixture.runtimeFile, 'utf8'));
      assert.equal(runtime.services.backend.running, false);
      assert.equal(runtime.services.worker.running, false);
    });
  }

  test('mobile-only pending session drift before migration restores exact old writers', (t) => {
    const fixture = createFixture(t, { migrationRows: appliedRows, mobileMigrationRows: '', sessionCounts: ['0', '1'] });
    const result = runDeploy(fixture);
    assert.notEqual(result.status, 0);
    const entries = commands(fixture);
    assert.equal(entries.some((entry) => entry.includes('migrate') && entry.includes('deploy')), false);
    assert.deepEqual(entries.find((entry) => entry[0] === 'docker' && entry[1] === 'start')?.slice(2), ['old-backend-id', 'old-worker-id']);
    assert.equal(fs.existsSync(path.join(fixture.dir, 'state/email-quarantine-forward-recovery.json')), false);
  });


  test('mobile receipt durability failure restores exact old writers before migration', (t) => {
    const fixture = createFixture(t, { migrationRows: appliedRows, mobileMigrationRows: '', receiptSyncFail: true });
    const result = runDeploy(fixture);
    assert.notEqual(result.status, 0);
    const entries = commands(fixture);
    assert.equal(entries.some((entry) => entry.includes('migrate') && entry.includes('deploy')), false);
    assert.deepEqual(entries.find((entry) => entry[0] === 'docker' && entry[1] === 'start')?.slice(2), ['old-backend-id', 'old-worker-id']);
  });


  for (const [name, scenario, crossed] of [
    ['history proof', { envDriftOnHistory: true }, false],
    ['durable receipt', { envDriftOnReceiptSync: true }, false],
    ['migration execution', { envDriftOnMigration: true }, true],
  ]) {
    test(`mobile normal deploy env drift during ${name} refuses the next mutation boundary`, (t) => {
      const fixture = createFixture(t, { migrationRows: appliedRows, mobileMigrationRows: '', ...scenario });
      const result = runDeploy(fixture);
      assert.notEqual(result.status, 0);
      assert.match(result.stdout + result.stderr, /env changed after release preflight/);
      const entries = commands(fixture);
      assert.equal(entries.some((entry) => entry.includes('migrate') && entry.includes('deploy')), crossed);
      assert.equal(entries.some((entry) => entry.includes('up') && (entry.includes('backend') || entry.includes('--remove-orphans'))), false);
      const restarts = entries.filter((entry) => entry[0] === 'docker' && entry[1] === 'start');
      if (crossed) assert.equal(restarts.length, 0);
      else assert.deepEqual(restarts[0]?.slice(2), ['old-backend-id', 'old-worker-id']);
      assert.equal(fs.existsSync(path.join(fixture.dir, 'state/email-quarantine-forward-recovery.json')), crossed);
      assert.equal(fs.readFileSync(path.join(fixture.dir, 'state/deployed-sha'), 'utf8').trim(), runningSha);
    });
  }

  const mobileRows = mobileAppliedRows.trim().split('\n');
  for (const [name, rows, succeeds] of [
    ['all terminal', mobileAppliedRows, true],
    ['all pending', '', true],
    ['ordered pending suffix', mobileRows.slice(0, 2).join('\n') + '\n', true],
    ['earlier rollback then success', `${mobileMigrationNames[0]}|${mobileMigrationChecksums[0]}|350|0|1\n${mobileAppliedRows}`, true],
    ['checksum mismatch', mobileAppliedRows.replace(mobileMigrationChecksums[1], '0'.repeat(64)), false],
    ['duplicate success', `${mobileAppliedRows}${mobileRows[0]}\n`, false],
    ['missing prerequisite', mobileRows.slice(1).join('\n') + '\n', false],
    ['unfinished attempt', mobileAppliedRows.replace('|500|1|0', '|500|0|0'), false],
    ['newer rollback', `${mobileAppliedRows}${mobileMigrationNames[0]}|${mobileMigrationChecksums[0]}|450|0|1\n`, false],
    ['rollback before prerequisite', `${mobileAppliedRows}${mobileMigrationNames[1]}|${mobileMigrationChecksums[1]}|350|0|1\n`, false],
    ['equal timestamps', mobileAppliedRows.replace('|500|', '|400|'), false],
    ['reverse timestamps', mobileAppliedRows.replace('|500|', '|750|'), false],
    ['malformed columns', `${mobileRows[0]}|extra\n`, false],
    ['unknown migration row', 'untrusted|'+ '0'.repeat(64) + '|400|1|0\n', false],
  ]) {
    test(`mobile history matrix: ${name}`, (t) => {
      const fixture = createFixture(t, { migrationRows: appliedRows, mobileMigrationRows: rows });
      const result = runDeploy(fixture);
      assert.equal(result.status === 0, succeeds, result.stderr || result.stdout);
      if (!succeeds) assert.equal(commands(fixture).some((entry) => entry.includes('migrate') && entry.includes('deploy')), false);
    });
  }

  test('mobile source missing rejects deploy before migration', (t) => {
    const fixture = createFixture(t, { migrationRows: appliedRows });
    fs.rmSync(path.join(fixture.dir, 'backend/prisma/migrations', mobileMigrationNames[0], 'migration.sql'));
    const result = runDeploy(fixture);
    assert.notEqual(result.status, 0);
    assert.equal(commands(fixture).some((entry) => entry.includes('migrate') && entry.includes('deploy')), false);
  });

  test('--skip-backup fails without exact fresh off-site evidence when host NODE_ENV is absent', (t) => {
    const fixture = createFixture(t);
    fs.rmSync(path.join(fixture.dir, 'state', 'last-backup.json'));
    const result = runDeploy(fixture);
    assert.notEqual(result.status, 0);
    assert.equal(commands(fixture).some((entry) => entry.includes('build') || entry.includes('migrate')), false);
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
    assert.ok(entries.some((entry) => entry.includes('migrate') && entry.includes('deploy')));
  });

  test('a deliberately stopped predeploy worker is snapshotted without running old queue work', (t) => {
    const fixture = createFixture(t, { migrationRows: appliedRows, workerRunning: false });
    const result = runDeploy(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const entries = commands(fixture);
    assert.equal(
      entries.some((entry) => entry[0] === 'docker' && entry[1] === 'start' && entry.includes('old-worker-id')),
      false,
    );
    assert.ok(entries.some((entry) => entry[0] === 'docker' && entry.includes('up') && entry.includes('--remove-orphans')));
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

  test('pending manual-approval migration enters writer quiescence before Prisma deploy', (t) => {
    const fixture = createFixture(t, {
      migrationRows: appliedRows,
      manualApprovalMigrationRows: '',
    });
    const result = runDeploy(fixture);
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const entries = commands(fixture);
    const stopIndex = entries.findIndex((entry) => entry[0] === 'docker' && entry[1] === 'stop');
    const migrateIndex = entries.findIndex((entry) => entry.includes('migrate') && entry.includes('deploy'));
    assert.ok(stopIndex >= 0 && migrateIndex > stopIndex);
  });

  test('manual-approval migration history predating its prerequisite fails closed', (t) => {
    const fixture = createFixture(t, {
      migrationRows: appliedRows,
      manualApprovalMigrationRows:
        `${manualApprovalMigration}|${manualApprovalMigrationChecksum}|150|1|0\n`,
    });
    const result = runDeploy(fixture);
    assert.notEqual(result.status, 0);
    assert.match(`${result.stdout}\n${result.stderr}`, /migration history is unresolved/);
    assert.equal(commands(fixture).some((entry) => entry.includes('migrate') && entry.includes('deploy')), false);
  });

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
  manualApprovalMigration,
  appliedRows,
  manualApprovalAppliedRows,
  mobileMigrationNames,
  mobileMigrationChecksums,
  mobileAppliedRows,
  oldAppImage,
  oldFrontendImage,
  newAppImage,
  newFrontendImage,
};
if (require.main === module) registerTests();
