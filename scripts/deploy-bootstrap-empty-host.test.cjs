#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { createFixture, expectedSha } = require('./deploy-email-quiesce.test.cjs');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'scripts/deploy.sh'), 'utf8');
const compose = fs.readFileSync(path.join(root, 'docker-compose.prod.yml'), 'utf8');

test('empty-host mode is explicit and mutually exclusive with historical bootstrap shortcuts', () => {
  assert.match(source, /--bootstrap-empty-host/);
  assert.match(source, /BOOTSTRAP_EMPTY_HOST=true/);
  assert.match(source, /PREVIOUS_RELEASE_SHA.*forbidden|forbidden.*PREVIOUS_RELEASE_SHA/i);
  assert.match(source, /--bootstrap-empty-host.*--resume-forward|--resume-forward.*--bootstrap-empty-host/s);
});

test('empty-host preflight refuses every existing Neryth state class', () => {
  const start = source.indexOf('require_empty_host_state()');
  const end = source.indexOf('\n}', start) + 2;
  const body = source.slice(start, end);
  assert.ok(start >= 0);
  assert.match(body, /DEPLOYED_SHA_FILE/);
  assert.match(body, /RECOVERY_MANIFEST/);
  assert.match(body, /docker compose.*ps -a -q/s);
  assert.match(body, /docker volume ls/);
  assert.match(body, /com\.docker\.compose\.project/);
  assert.match(body, /existing Neryth volume name/);
  assert.match(body, /postgres_wal_archive/);
});

test('production database contract pins PG16 and an owner-only shared WAL archive spool', () => {
  assert.equal(
    (compose.match(/image: \$\{NERYTH_POSTGRES_IMAGE:-pgvector\/pgvector:0\.8\.1-pg16@sha256:33198da2828a14c30348d2ccb4750833d5ed9a44c88d840a0e523d7417120337\}/g) || []).length,
    2,
  );
  assert.match(compose, /archive_mode=on/);
  assert.match(compose, /archive_command=test ! -f \/var\/lib\/postgresql\/wal-archive\/%f && cp %p \/var\/lib\/postgresql\/wal-archive\/%f/);
  assert.match(compose, /archive_timeout=3600s/);
  assert.match(compose, /install -d -m 0700 -o postgres -g postgres \/var\/lib\/postgresql\/wal-archive/);
  assert.equal((compose.match(/postgres_wal_archive:\/var\/lib\/postgresql\/wal-archive/g) || []).length, 2);
  assert.match(source, /validate_postgres_wal_archive_compose_contract/);
  assert.match(source, /validate_postgres_wal_archive_runtime/);
});

test('deploy source explicitly gates the digest-pinned PG15 final-capture compatibility line', () => {
  assert.match(source, /SOURCE_PG15_IMAGE='ankane\/pgvector@sha256:d3a9d8ac27bb7e05e333ef25b634d2625adaa85336ab729954b9e94859bf6fa7'/);
  assert.match(source, /NERYTH_SOURCE_PG15_COMPAT_MODE:-disabled/);
  assert.match(source, /final-capture\) expected_image="\$SOURCE_PG15_IMAGE"/);
  assert.match(source, /Source PG15 compatibility requires the exact audited legacy image digest/);
  assert.match(source, /Empty-host bootstrap forbids the old-origin PG15 compatibility mode/);
  assert.match(source, /PG16_IMAGE\|SOURCE_PG15_IMAGE/);
});

test('normal deploy accepts only the audited PG15 final-capture image and matching runtime', (t) => {
  const fixture = createFixture(t);
  fs.appendFileSync(path.join(fixture.dir, '.env'), [
    'NERYTH_SOURCE_PG15_COMPAT_MODE=final-capture',
    'NERYTH_POSTGRES_IMAGE=ankane/pgvector@sha256:d3a9d8ac27bb7e05e333ef25b634d2625adaa85336ab729954b9e94859bf6fa7',
    '',
  ].join('\n'));
  const result = spawnSync('bash', [path.join(fixture.dir, 'scripts', 'deploy.sh'), '--branch', 'release-test', '--expected-sha', expectedSha], {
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
    },
  });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /Deployment complete/);
});

function runBootstrap(fixture, extraEnv = {}) {
  fs.appendFileSync(path.join(fixture.dir, '.env'), 'NERYTH_SCHEDULE_OWNER=systemd\n');
  return spawnSync('bash', [path.join(fixture.dir, 'scripts', 'deploy.sh'), '--branch', 'release-test', '--expected-sha', expectedSha, '--bootstrap-empty-host'], {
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
      ...extraEnv,
    },
  });
}

test('empty-host mode rejects an existing marker at runtime before Git or build mutation', (t) => {
  const fixture = createFixture(t);
  const result = runBootstrap(fixture);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /existing deployed marker/);
  const commands = fs.existsSync(fixture.logFile) ? fs.readFileSync(fixture.logFile, 'utf8') : '';
  assert.doesNotMatch(commands, /\["git","fetch"/);
  assert.doesNotMatch(commands, /"build"/);
});

test('empty-host mode rejects an unlabeled legacy production volume at runtime', (t) => {
  const fixture = createFixture(t);
  const scenario = JSON.parse(fs.readFileSync(fixture.scenarioFile, 'utf8'));
  scenario.existingNamedVolume = `${path.basename(fixture.dir).toLowerCase()}_pgdata`;
  fs.writeFileSync(fixture.scenarioFile, JSON.stringify(scenario));
  fs.rmSync(path.join(fixture.dir, 'state', 'deployed-sha'));
  const result = runBootstrap(fixture);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /existing Neryth volume name/);
  const commands = fs.existsSync(fixture.logFile) ? fs.readFileSync(fixture.logFile, 'utf8') : '';
  assert.doesNotMatch(commands, /\["git","fetch"/);
  assert.doesNotMatch(commands, /"build"/);
});

test('proved-empty bootstrap proceeds without requiring a historical deployed marker', (t) => {
  const fixture = createFixture(t);
  fs.rmSync(path.join(fixture.dir, 'state', 'deployed-sha'));
  const result = runBootstrap(fixture);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.doesNotMatch(result.stderr + result.stdout, /No deployed-release marker exists/);
  const commands = fs.readFileSync(fixture.logFile, 'utf8');
  assert.match(commands, /\["git","fetch"/);
  assert.match(commands, /"build"/);
  assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(), expectedSha);
  assert.equal(JSON.parse(fs.readFileSync(path.join(fixture.dir, 'state', 'release-image-digests.json'), 'utf8')).sha, expectedSha);
});

test('deploy resolves newly built image IDs from configured tags rather than attached containers', (t) => {
  const fixture = createFixture(t);
  const scenario = JSON.parse(fs.readFileSync(fixture.scenarioFile, 'utf8'));
  scenario.emptyHostComposeImages = true;
  fs.writeFileSync(fixture.scenarioFile, JSON.stringify(scenario));
  const runtime = JSON.parse(fs.readFileSync(fixture.runtimeFile, 'utf8'));
  runtime.imageTags['neryth-app'] = runtime.newImages.backend;
  runtime.imageTags['neryth-frontend'] = runtime.newImages.frontend;
  fs.writeFileSync(fixture.runtimeFile, JSON.stringify(runtime));
  fs.rmSync(path.join(fixture.dir, 'state', 'deployed-sha'));

  const result = runBootstrap(fixture);

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const commands = fs.readFileSync(fixture.logFile, 'utf8');
  assert.doesNotMatch(commands, /\["docker","compose".*"images","-q","backend"\]/);
  assert.match(commands, /\["docker","compose".*"config","--format","json"\]/);
  assert.match(commands, /\["docker","image","inspect","--format","\{\{\.Id\}\}","neryth-app"\]/);
  assert.match(commands, /\["docker","image","inspect","--format","\{\{\.Id\}\}","neryth-frontend"\]/);
  assert.equal(fs.readFileSync(path.join(fixture.dir, 'state', 'deployed-sha'), 'utf8').trim(), expectedSha);
});

test('hostile env data cannot override deploy control variables', (t) => {
  const fixture = createFixture(t);
  fs.rmSync(path.join(fixture.dir, 'state', 'deployed-sha'));
  fs.appendFileSync(path.join(fixture.dir, '.env'), 'BOOTSTRAP_EMPTY_HOST=false\nCOMPOSE_FILE=/tmp/attacker-compose.yml\n');
  const result = runBootstrap(fixture);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /may not override deploy control variable/);
  const commands = fs.existsSync(fixture.logFile) ? fs.readFileSync(fixture.logFile, 'utf8') : '';
  assert.doesNotMatch(commands, /\["git","fetch"/);
  assert.doesNotMatch(commands, /"build"/);
});

test('env data cannot redirect Compose to another project or Docker daemon', (t) => {
  const fixture = createFixture(t);
  fs.rmSync(path.join(fixture.dir, 'state', 'deployed-sha'));
  fs.appendFileSync(path.join(fixture.dir, '.env'), 'COMPOSE_PROJECT_NAME=attacker-project\nDOCKER_HOST=tcp://attacker.invalid:2375\n');
  const result = runBootstrap(fixture);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /may not override deploy control variable/);
  assert.equal(fs.existsSync(fixture.logFile) ? fs.readFileSync(fixture.logFile, 'utf8') : '', '');
});

test('inherited environment cannot redirect Compose to another project or Docker daemon', (t) => {
  const fixture = createFixture(t);
  fs.rmSync(path.join(fixture.dir, 'state', 'deployed-sha'));
  const result = runBootstrap(fixture, {
    COMPOSE_PROJECT_NAME: 'shadow-project',
    DOCKER_HOST: 'ssh://other-host',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /Refusing inherited Docker\/Compose routing variable/);
  assert.equal(fs.existsSync(fixture.logFile) ? fs.readFileSync(fixture.logFile, 'utf8') : '', '');
});

test('missing WAL archive Compose contract fails before Git or build mutation', (t) => {
  const fixture = createFixture(t);
  const scenario = JSON.parse(fs.readFileSync(fixture.scenarioFile, 'utf8'));
  scenario.invalidWalConfig = true;
  fs.writeFileSync(fixture.scenarioFile, JSON.stringify(scenario));
  fs.rmSync(path.join(fixture.dir, 'state', 'deployed-sha'));
  const result = runBootstrap(fixture);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /missing the exact release PostgreSQL owner-only WAL archive contract/);
  const commands = fs.readFileSync(fixture.logFile, 'utf8');
  assert.doesNotMatch(commands, /\["git","fetch"/);
  assert.doesNotMatch(commands, /"build"/);
});

test('live WAL archive drift fails before migrations and release marker commit', (t) => {
  const fixture = createFixture(t);
  const scenario = JSON.parse(fs.readFileSync(fixture.scenarioFile, 'utf8'));
  scenario.invalidWalRuntime = true;
  fs.writeFileSync(fixture.scenarioFile, JSON.stringify(scenario));
  fs.rmSync(path.join(fixture.dir, 'state', 'deployed-sha'));
  const result = runBootstrap(fixture);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /Live PostgreSQL version or WAL archive settings do not match/);
  const commands = fs.readFileSync(fixture.logFile, 'utf8');
  assert.doesNotMatch(commands, /"run".*"prisma","migrate","deploy"/);
  assert.equal(fs.existsSync(path.join(fixture.dir, 'state', 'deployed-sha')), false);
});

test('unsafe or unwritable WAL spool fails before migrations and release marker commit', (t) => {
  const fixture = createFixture(t);
  const scenario = JSON.parse(fs.readFileSync(fixture.scenarioFile, 'utf8'));
  scenario.invalidWalSpool = true;
  fs.writeFileSync(fixture.scenarioFile, JSON.stringify(scenario));
  fs.rmSync(path.join(fixture.dir, 'state', 'deployed-sha'));
  const result = runBootstrap(fixture);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /WAL archive spool is not owner-only and writable/);
  const commands = fs.readFileSync(fixture.logFile, 'utf8');
  assert.doesNotMatch(commands, /"run".*"prisma","migrate","deploy"/);
  assert.equal(fs.existsSync(path.join(fixture.dir, 'state', 'deployed-sha')), false);
});

test('fresh deployment still validates exact remote SHA, migrates as owner, proves runtime image IDs and commits marker last', () => {
  const fetch = source.indexOf('git fetch --prune origin "$DEPLOY_BRANCH"');
  const remote = source.indexOf('if [ "$REMOTE_SHA" != "$EXPECTED_SHA" ]');
  const build = source.indexOf('docker compose -f "$COMPOSE_FILE" build --no-cache');
  const role = source.indexOf('\n    provision_app_database_roles', build);
  const migrate = source.indexOf('backend npx prisma migrate deploy', role);
  const health = source.indexOf('if ! wait_for_local_application_health; then', migrate);
  const identity = source.indexOf('verify_new_runtime_images', health);
  const marker = source.indexOf('write_deployed_marker "$NEW_SHA"', identity);
  assert.ok(fetch >= 0 && fetch < remote && remote < build && build < role && role < migrate && migrate < health && health < identity && identity < marker);
});

test('fresh deployment failure stops writers and preserves state for diagnosis', () => {
  const failed = source.slice(source.indexOf('deployment_failed()'), source.indexOf("\ntrap 'deployment_failed"));
  assert.match(failed, /BOOTSTRAP_EMPTY_HOST/);
  assert.match(failed, /stop_current_writers_fail_closed/);
  assert.doesNotMatch(failed, /docker volume (?:rm|prune)/);
  assert.match(failed, /Failure line/);
  assert.match(source, /trap 'deployment_failed \$\? "\$LINENO"' ERR/);
});

test('fresh host requires systemd as the single recurring schedule owner', () => {
  assert.match(source, /Empty-host bootstrap requires NERYTH_SCHEDULE_OWNER=systemd/);
  const scheduleStart = source.indexOf('reconcile_cron()');
  const scheduleEnd = source.indexOf('\n}', scheduleStart) + 2;
  const schedule = source.slice(scheduleStart, scheduleEnd);
  assert.match(schedule, /systemd_timers/);
  assert.match(schedule, /grep -Fv .*backup\.sh/);
  assert.match(schedule, /grep -Fv .*monitor\.sh/);
  assert.match(schedule, /systemctl is-enabled/);
  assert.match(schedule, /systemctl is-active/);
  assert.match(schedule, /Refusing mixed schedule ownership/);
});

test('release commit persists the exact SHA and runtime image digests atomically with rollback support', () => {
  assert.match(source, /RELEASE_IMAGE_DIGESTS_FILE=.*release-image-digests\.json/);
  const writerStart = source.indexOf('write_release_image_manifest()');
  const writerEnd = source.indexOf('\n}', writerStart) + 2;
  const writer = source.slice(writerStart, writerEnd);
  assert.ok(writerStart >= 0);
  assert.match(writer, /version:\s*1/);
  assert.match(writer, /sha:\s*\$sha/);
  assert.match(writer, /backend:\s*\$backend/);
  assert.match(writer, /worker:\s*\$worker/);
  assert.match(writer, /frontend:\s*\$frontend/);
  assert.match(writer, /chmod 600|install -m 600/);
  assert.match(writer, /mv (?:-f )?--/);

  const finalManifest = source.lastIndexOf('write_release_image_manifest \\\n    "$NEW_SHA"');
  const finalSha = source.lastIndexOf('write_deployed_marker "$NEW_SHA"');
  assert.ok(finalManifest >= 0 && finalManifest < finalSha);
  const failed = source.slice(source.indexOf('deployment_failed()'), source.indexOf("\ntrap 'deployment_failed"));
  assert.match(failed, /restore_release_image_manifest/);
});
