#!/usr/bin/env node

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const enabled = process.env.RUN_POSTGRES_MAJOR_DOCKER_TEST === '1';
const dockerTest = enabled ? test : test.skip;
const root = path.resolve(__dirname, '..');
const git = process.platform === 'darwin' ? '/Library/Developer/CommandLineTools/usr/bin/git' : '/usr/bin/git';
const sourceImage = 'pgvector/pgvector@sha256:94aee7e88f98125114657cab98e28c5dfa8dd517a6bf83fd98b503439f1e3de6';
const targetImage = 'pgvector/pgvector:0.8.1-pg16@sha256:33198da2828a14c30348d2ccb4750833d5ed9a44c88d840a0e523d7417120337';

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  return result.stdout.trim();
}

function write(file, contents, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents, { mode });
}

async function waitForStablePostgres(composeArgs, options) {
  const deadline = Date.now() + 60_000;
  let priorIdentity = '';
  let consecutiveSuccesses = 0;
  let lastDiagnostic = 'PostgreSQL did not answer the stability probe';
  while (Date.now() < deadline) {
    const result = spawnSync('docker', [
      ...composeArgs,
      'exec', '-T', 'db',
      'psql', '-U', 'postgres', '-d', 'neryth', '-qAt', '-v', 'ON_ERROR_STOP=1',
      '-c', "select current_setting('server_version_num')::int/10000, pg_is_in_recovery(), pg_postmaster_start_time()::text",
    ], { ...options, encoding: 'utf8' });
    const identity = result.status === 0 ? result.stdout.trim() : '';
    if (/^15\|f\|\S/u.test(identity)) {
      consecutiveSuccesses = identity === priorIdentity ? consecutiveSuccesses + 1 : 1;
      priorIdentity = identity;
      if (consecutiveSuccesses >= 3) return;
    } else {
      consecutiveSuccesses = 0;
      priorIdentity = '';
      lastDiagnostic = (result.stderr || result.stdout || `psql exited ${String(result.status)}`).trim();
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.fail(`PG15 did not remain SQL-ready with one postmaster identity: ${lastDiagnostic}`);
}

function composeSource(project) {
  return `services:
  wal-archive-init:
    image: ${sourceImage}
    restart: "no"
    user: "0:0"
    entrypoint: ["/bin/sh", "-ec"]
    command: ["install -d -m 0700 -o postgres -g postgres /var/lib/postgresql/wal-archive"]
    volumes:
      - postgres_wal_archive:/var/lib/postgresql/wal-archive
  db:
    image: ${sourceImage}
    restart: always
    depends_on:
      wal-archive-init:
        condition: service_completed_successfully
    command: ["postgres", "-c", "archive_mode=on", "-c", "archive_command=test ! -f /var/lib/postgresql/wal-archive/%f && cp %p /var/lib/postgresql/wal-archive/%f", "-c", "archive_timeout=300s"]
    environment:
      POSTGRES_DB: \${POSTGRES_DB}
      POSTGRES_USER: \${POSTGRES_USER}
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD}
    volumes:
      - pgdata:/var/lib/postgresql/data
      - postgres_wal_archive:/var/lib/postgresql/wal-archive
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U \${POSTGRES_USER} -d \${POSTGRES_DB}"]
      interval: 1s
      timeout: 1s
      retries: 60
  backend:
    image: ${sourceImage}
    restart: "no"
    command: ["sleep", "infinity"]
    environment:
      CUTOVER_WRITE_MODE: blocked
      CUTOVER_CONTROL_PLANE_COMMISSIONING: "false"
      PGPASSWORD: \${APP_DB_PASSWORD}
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -h db -U \${APP_DB_USER} -d \${POSTGRES_DB}"]
      interval: 1s
      timeout: 1s
      retries: 60
  worker:
    image: ${sourceImage}
    restart: "no"
    command: ["sleep", "infinity"]
volumes:
  pgdata:
    name: ${project}_pgdata
  postgres_wal_archive:
    name: ${project}_postgres_wal_archive
`;
}

function composeTarget() {
  return `services:
  wal-archive-init:
    image: ${targetImage}
    restart: "no"
    user: "0:0"
    entrypoint: ["/bin/sh", "-ec"]
    command: ["install -d -m 0700 -o postgres -g postgres /var/lib/postgresql/wal-archive"]
    volumes:
      - postgres_wal_archive:/var/lib/postgresql/wal-archive
  db:
    image: ${targetImage}
    restart: always
    depends_on:
      wal-archive-init:
        condition: service_completed_successfully
    command: ["postgres", "-c", "archive_mode=on", "-c", "archive_command=test ! -f /var/lib/postgresql/wal-archive/%f && cp %p /var/lib/postgresql/wal-archive/%f", "-c", "archive_timeout=300s"]
    environment:
      POSTGRES_DB: \${POSTGRES_DB}
      POSTGRES_USER: \${POSTGRES_USER}
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD}
    volumes:
      - pgdata:/var/lib/postgresql/data
      - postgres_wal_archive:/var/lib/postgresql/wal-archive
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U \${POSTGRES_USER} -d \${POSTGRES_DB}"]
      interval: 1s
      timeout: 1s
      retries: 60
  backend:
    image: ${sourceImage}
    restart: "no"
    command: ["sleep", "infinity"]
  worker:
    image: ${sourceImage}
    restart: "no"
    command: ["sleep", "infinity"]
volumes:
  pgdata:
    name: \${POSTGRES_DATA_VOLUME}
  postgres_wal_archive:
    name: \${POSTGRES_WAL_ARCHIVE_VOLUME}
`;
}

dockerTest('real PG15 data recovers from SIGKILL, upgrades to isolated PG16, and rolls back to untouched PG15', { timeout: 300_000 }, async (t) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'nerythpgupgrade'));
  const project = path.basename(fixture).toLowerCase();
  assert.match(project, /^nerythpgupgrade[a-z0-9]+$/);
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'nerythpgstate'));
  const compose = path.join(fixture, 'docker-compose.prod.yml');
  const envPath = path.join(fixture, '.env');
  const script = path.join(fixture, 'scripts', 'upgrade-postgres-major.sh');
  const baseEnv = {
    ...process.env,
    DEVELOPER_DIR: '/Library/Developer/CommandLineTools',
    PATH: `/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin`,
    NERYTH_STATE_DIR: state,
  };
  const composeArgs = ['compose', '--project-name', project, '-f', compose];
  let targetSha;
  const targetShas = [];

  t.after(() => {
    spawnSync('docker', [...composeArgs, 'down', '--remove-orphans', '-v'], { cwd: fixture, env: baseEnv, encoding: 'utf8' });
    spawnSync('docker', ['volume', 'rm', `${project}_pgdata`, `${project}_postgres_wal_archive`], { env: baseEnv, encoding: 'utf8' });
    for (const sha of targetShas) {
      spawnSync('docker', ['volume', 'rm', `${project}_pgdata_pg16_${sha.slice(0, 12)}`], { env: baseEnv, encoding: 'utf8' });
      spawnSync('docker', ['volume', 'rm', `${project}_postgres_wal_archive_pg16_${sha.slice(0, 12)}`], { env: baseEnv, encoding: 'utf8' });
    }
    fs.rmSync(fixture, { recursive: true, force: true });
    fs.rmSync(state, { recursive: true, force: true });
  });

  fs.mkdirSync(path.join(fixture, 'scripts'));
  fs.mkdirSync(path.join(fixture, 'scripts', 'lib'));
  fs.mkdirSync(path.join(fixture, 'backups'));
  fs.copyFileSync(path.join(root, 'scripts', 'upgrade-postgres-major.sh'), script);
  fs.chmodSync(script, 0o755);
  write(path.join(fixture, 'scripts', 'lib', 'backup-manifest.sh'),
    'verify_owner_mac_recovery_evidence() { [ "$1" = latest ]; }\n');
  write(path.join(fixture, '.gitignore'), '.env\nbackups/\n');
  write(compose, composeSource(project));
  write(envPath, [
    'POSTGRES_DB=neryth',
    'POSTGRES_USER=postgres',
    `POSTGRES_PASSWORD=${'p'.repeat(40)}`,
    'APP_DB_USER=neryth_app',
    `APP_DB_PASSWORD=${'a'.repeat(40)}`,
    'CUTOVER_WRITE_MODE=blocked',
    'CUTOVER_CONTROL_PLANE_COMMISSIONING=false',
    `POSTGRES_DATA_VOLUME=${project}_pgdata`,
    `POSTGRES_WAL_ARCHIVE_VOLUME=${project}_postgres_wal_archive`,
    '',
  ].join('\n'));

  run(git, ['init', '-q'], { cwd: fixture, env: baseEnv });
  run(git, ['config', 'user.name', 'Neryth Test'], { cwd: fixture, env: baseEnv });
  run(git, ['config', 'user.email', 'test@neryth.invalid'], { cwd: fixture, env: baseEnv });
  run(git, ['add', '.gitignore', 'docker-compose.prod.yml', 'scripts/upgrade-postgres-major.sh',
    'scripts/lib/backup-manifest.sh'], { cwd: fixture, env: baseEnv });
  run(git, ['commit', '-qm', 'source pg15'], { cwd: fixture, env: baseEnv });
  const sourceSha = run(git, ['rev-parse', 'HEAD'], { cwd: fixture, env: baseEnv });

  run('docker', [...composeArgs, 'up', '-d', '--wait', 'db'], { cwd: fixture, env: baseEnv, timeout: 90_000 });
  await waitForStablePostgres(composeArgs, { cwd: fixture, env: baseEnv });
  run('docker', [...composeArgs, 'exec', '-T', 'db', 'psql', '-U', 'postgres', '-d', 'neryth', '-v', 'ON_ERROR_STOP=1', '-c', [
    'CREATE EXTENSION vector;',
    "CREATE ROLE app_tenant_role NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;",
    `CREATE ROLE neryth_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${'a'.repeat(40)}';`,
    'GRANT app_tenant_role TO neryth_app;',
    'CREATE TABLE pilot_items(id bigint primary key, tenant text not null, embedding vector(3));',
    "INSERT INTO pilot_items VALUES (1, 'tenant-a', '[1,2,3]'), (2, 'tenant-b', '[3,2,1]');",
    'GRANT CONNECT ON DATABASE neryth TO neryth_app;',
    'GRANT USAGE ON SCHEMA public TO neryth_app;',
    'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO neryth_app;',
  ].join(' ')], { cwd: fixture, env: baseEnv });
  run('docker', [...composeArgs, 'up', '-d', 'backend'], { cwd: fixture, env: baseEnv });
  run('docker', [...composeArgs, 'create', 'worker'], { cwd: fixture, env: baseEnv });

  write(compose, composeTarget());
  run(git, ['add', 'docker-compose.prod.yml'], { cwd: fixture, env: baseEnv });
  run(git, ['commit', '-qm', 'target pg16'], { cwd: fixture, env: baseEnv });
  targetSha = run(git, ['rev-parse', 'HEAD'], { cwd: fixture, env: baseEnv });
  targetShas.push(targetSha);
  write(envPath, fs.readFileSync(envPath, 'utf8')
    .replace(`${project}_pgdata\n`, `${project}_pgdata_pg16_${targetSha.slice(0, 12)}\n`)
    .replace(`${project}_postgres_wal_archive\n`, `${project}_postgres_wal_archive_pg16_${targetSha.slice(0, 12)}\n`));
  assert.equal(run(git, ['status', '--porcelain', '--untracked-files=all'], { cwd: fixture, env: baseEnv }), '');

  write(path.join(state, 'deployed-sha'), `${sourceSha}\n`);
  const setId = 'predeploy_20260816_120000';
  const manifest = path.join(fixture, 'backups', `backup_${setId}.manifest.json`);
  write(manifest, '{"fixture":true}\n');
  const manifestSha = crypto.createHash('sha256').update(fs.readFileSync(manifest)).digest('hex');
  write(path.join(state, 'last-backup.json'), `${JSON.stringify({
    version: 2,
    set_id: setId,
    kind: 'predeploy',
    completed_epoch: Math.floor(Date.now() / 1000),
    offsite_committed: true,
    offsite_provider: 'owner-mac-encrypted-pull',
    owner_mac_recovery_ack: {
      version: 1,
      identity: 'neryth-owner-mac-backup',
      namespace: 'neryth-owner-mac-recovery-ack-v1',
    },
    manifest_sha256: manifestSha,
    source_sha: sourceSha,
  })}\n`);

  const dry = run('bash', [script, '--expected-sha', targetSha], { cwd: fixture, env: baseEnv });
  const token = dry.match(/Approval token: (postgres-major-upgrade:[^\n]+)/)?.[1];
  assert.ok(token);
  const interrupted = spawn('bash', [script, '--expected-sha', targetSha, '--apply'], {
    cwd: fixture,
    env: { ...baseEnv, ACTION_TIME_APPROVAL: token },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let interruptedOutput = '';
  interrupted.stdout.on('data', (chunk) => { interruptedOutput += chunk; });
  interrupted.stderr.on('data', (chunk) => { interruptedOutput += chunk; });
  const interruptedClosed = new Promise((resolve) => interrupted.once('close', (code, signal) => resolve({ code, signal })));
  const interruptedJournal = path.join(state, `postgres-major-upgrade-${targetSha.slice(0, 12)}.journal.json`);
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 120_000;
    const poll = () => {
      if (interrupted.exitCode !== null || interrupted.signalCode !== null) {
        reject(new Error(`upgrade exited before the SIGKILL checkpoint: ${interruptedOutput}`));
        return;
      }
      try {
        const journal = JSON.parse(fs.readFileSync(interruptedJournal, 'utf8'));
        if (journal.phase === 'source-frozen') {
          resolve();
          return;
        }
      } catch {
        // The journal is atomically published; absence during early phases is expected.
      }
      if (Date.now() >= deadline) {
        reject(new Error(`upgrade did not reach the SIGKILL checkpoint: ${interruptedOutput}`));
        return;
      }
      setTimeout(poll, 5);
    };
    poll();
  });
  process.kill(-interrupted.pid, 'SIGKILL');
  const interruptedResult = await interruptedClosed;
  assert.equal(interruptedResult.signal, 'SIGKILL');

  const recoveryDry = run('bash', [script, '--rollback', '--expected-sha', targetSha], { cwd: fixture, env: baseEnv });
  const recoveryToken = recoveryDry.match(/Approval token: (postgres-major-rollback:[^\n]+)/)?.[1];
  assert.ok(recoveryToken);
  run('bash', [script, '--rollback', '--expected-sha', targetSha, '--apply'], {
    cwd: fixture,
    env: { ...baseEnv, ACTION_TIME_APPROVAL: recoveryToken },
    timeout: 180_000,
  });
  const recovered = run('docker', [...composeArgs, 'exec', '-T', 'db', 'psql', '-U', 'postgres', '-d', 'neryth', '-qAt', '-c', "select current_setting('server_version_num')::int/10000, count(*), sum(id) from pilot_items"], { cwd: fixture, env: baseEnv });
  assert.equal(recovered, '15|2|3');

  const firstTargetSha = targetSha;
  run(git, ['commit', '--allow-empty', '-qm', 'retry pg16 after recovered interruption'], { cwd: fixture, env: baseEnv });
  targetSha = run(git, ['rev-parse', 'HEAD'], { cwd: fixture, env: baseEnv });
  targetShas.push(targetSha);
  write(envPath, fs.readFileSync(envPath, 'utf8')
    .replaceAll(`_pg16_${firstTargetSha.slice(0, 12)}`, `_pg16_${targetSha.slice(0, 12)}`));
  const retryDry = run('bash', [script, '--expected-sha', targetSha], { cwd: fixture, env: baseEnv });
  const retryToken = retryDry.match(/Approval token: (postgres-major-upgrade:[^\n]+)/)?.[1];
  assert.ok(retryToken);
  run('bash', [script, '--expected-sha', targetSha, '--apply'], {
    cwd: fixture,
    env: { ...baseEnv, ACTION_TIME_APPROVAL: retryToken },
    timeout: 180_000,
  });
  const upgraded = run('docker', [...composeArgs, 'exec', '-T', 'db', 'psql', '-U', 'postgres', '-d', 'neryth', '-qAt', '-c', "select current_setting('server_version_num')::int/10000, count(*), sum(id) from pilot_items"], { cwd: fixture, env: baseEnv });
  assert.equal(upgraded, '16|2|3');

  const rollbackCompose = path.join(state, `postgres-major-source-${sourceSha}-to-${targetSha.slice(0, 12)}.compose.yml`);
  const rollbackComposeBytes = fs.readFileSync(rollbackCompose);
  fs.appendFileSync(rollbackCompose, '# hostile drift\n');
  const tamperedRollback = spawnSync('bash', [script, '--rollback', '--expected-sha', targetSha], {
    cwd: fixture,
    env: baseEnv,
    encoding: 'utf8',
  });
  assert.notEqual(tamperedRollback.status, 0);
  fs.writeFileSync(rollbackCompose, rollbackComposeBytes, { mode: 0o600 });

  const rollbackDry = run('bash', [script, '--rollback', '--expected-sha', targetSha], { cwd: fixture, env: baseEnv });
  const rollbackToken = rollbackDry.match(/Approval token: (postgres-major-rollback:[^\n]+)/)?.[1];
  assert.ok(rollbackToken);
  const envBytes = fs.readFileSync(envPath);
  fs.appendFileSync(envPath, '# approval drift\n');
  const staleRollback = spawnSync('bash', [script, '--rollback', '--expected-sha', targetSha, '--apply'], {
    cwd: fixture,
    env: { ...baseEnv, ACTION_TIME_APPROVAL: rollbackToken },
    encoding: 'utf8',
  });
  assert.notEqual(staleRollback.status, 0);
  fs.writeFileSync(envPath, envBytes, { mode: 0o600 });
  const freshRollbackDry = run('bash', [script, '--rollback', '--expected-sha', targetSha], { cwd: fixture, env: baseEnv });
  const freshRollbackToken = freshRollbackDry.match(/Approval token: (postgres-major-rollback:[^\n]+)/)?.[1];
  assert.ok(freshRollbackToken);
  run('bash', [script, '--rollback', '--expected-sha', targetSha, '--apply'], {
    cwd: fixture,
    env: { ...baseEnv, ACTION_TIME_APPROVAL: freshRollbackToken },
    timeout: 180_000,
  });
  const rolledBack = run('docker', [...composeArgs, 'exec', '-T', 'db', 'psql', '-U', 'postgres', '-d', 'neryth', '-qAt', '-c', "select current_setting('server_version_num')::int/10000, count(*), sum(id) from pilot_items"], { cwd: fixture, env: baseEnv });
  assert.equal(rolledBack, '15|2|3');
});
