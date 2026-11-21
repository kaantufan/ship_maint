#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const helper = path.join(root, 'scripts/lib/deploy-rollback.sh');
const deploySource = fs.readFileSync(path.join(root, 'scripts/deploy.sh'), 'utf8');

test('rollback override maps distinct immutable tags when mutable service refs collide', (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-rollback-test-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const snapshots = {
    backend: {
      id: 'sha256:backend-snapshot',
      originalRef: 'neryth-app:mutable',
      rollbackRef: 'neryth-rollback-backend:0123456789ab',
    },
    worker: {
      id: 'sha256:worker-snapshot',
      originalRef: 'neryth-app:mutable',
      rollbackRef: 'neryth-rollback-worker:0123456789ab',
    },
    frontend: {
      id: 'sha256:frontend-snapshot',
      originalRef: 'neryth-frontend:mutable',
      rollbackRef: 'neryth-rollback-frontend:0123456789ab',
    },
  };
  assert.equal(snapshots.backend.originalRef, snapshots.worker.originalRef);
  assert.notEqual(snapshots.backend.id, snapshots.worker.id);

  const overrideFile = path.join(tempDir, 'rollback.json');
  const stagingFile = path.join(tempDir, 'rollback.json.tmp');
  const script = String.raw`
set -Eeuo pipefail
source "$1"
umask 077
: > "$2"
chmod 600 "$2"
write_rollback_compose_override "$2" "$3" "$4" "$5" "$6"
mode="$(stat -c '%a' "$2" 2>/dev/null || stat -f '%Lp' "$2")"
printf '%s\n' "$mode"
cat "$2"
`;

  const result = spawnSync(
    'bash',
    [
      '-c',
      script,
      'deploy-rollback-test',
      helper,
      overrideFile,
      stagingFile,
      snapshots.backend.rollbackRef,
      snapshots.worker.rollbackRef,
      snapshots.frontend.rollbackRef,
    ],
    { cwd: root, encoding: 'utf8' },
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const newline = result.stdout.indexOf('\n');
  assert.notEqual(newline, -1, 'helper output must include file mode and JSON');
  assert.equal(result.stdout.slice(0, newline), '600');
  assert.deepEqual(JSON.parse(result.stdout.slice(newline + 1)), {
    services: {
      backend: { image: snapshots.backend.rollbackRef },
      worker: { image: snapshots.worker.rollbackRef },
      frontend: { image: snapshots.frontend.rollbackRef },
    },
  });
  assert.equal(fs.existsSync(stagingFile), false, 'atomic staging file must be removed after rename');
  assert.equal(fs.readFileSync(overrideFile, 'utf8').includes(snapshots.backend.originalRef), false);
});

test('failed atomic generation leaves only the caller-owned path for trap cleanup', (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-rollback-test-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
  const overrideFile = path.join(tempDir, 'rollback.json');
  const stagingFile = path.join(tempDir, 'rollback.json.tmp');
  const script = String.raw`
set -Eeuo pipefail
source "$1"
umask 077
: > "$2"
chmod 600 "$2"
jq() { return 1; }
if write_rollback_compose_override "$2" "$3" backend:old worker:old frontend:old >/dev/null 2>&1; then
    exit 9
fi
[ -f "$2" ]
[ ! -e "$3" ]
rm -f -- "$2"
if find "$4" -mindepth 1 -maxdepth 1 -print -quit | grep -q .; then
    exit 10
fi
`;

  const result = spawnSync(
    'bash',
    ['-c', script, 'deploy-rollback-test', helper, overrideFile, stagingFile, tempDir],
    { cwd: root, encoding: 'utf8' },
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('maintenance rollback is exact before migration and fail-forward after migration starts', () => {
  const rollback = deploySource.slice(
    deploySource.indexOf('deployment_failed()'),
    deploySource.indexOf("\ntrap 'deployment_failed"),
  );
  const exactRestart = deploySource.slice(
    deploySource.indexOf('restore_exact_old_writers()'),
    deploySource.indexOf('\ncollect_service_container_ids()', deploySource.indexOf('restore_exact_old_writers()')),
  );
  const postBoundary = rollback.slice(
    rollback.indexOf('if [ "$MIGRATION_STARTED" = true ]'),
    rollback.indexOf('elif [ "$OLD_WRITERS_STOPPED" = true ]'),
  );
  assert.match(rollback, /MAINTENANCE_MODE/);
  assert.match(rollback, /MIGRATION_STARTED/);
  assert.match(exactRestart, /docker start[^\n]*OLD_BACKEND_CONTAINER_ID[^\n]*OLD_WORKER_CONTAINER_ID/);
  assert.match(exactRestart, /verify_old_writer_tuple/);
  assert.match(rollback, /stop_current_writers_fail_closed/);
  assert.match(rollback, /CRITICAL: application writer stop state is unresolved/);
  assert.doesNotMatch(postBoundary, /docker start/);
});

test('maintenance rollback never recreates or stops the old frontend', () => {
  const exactRollback = deploySource.slice(
    deploySource.indexOf('restore_exact_old_writers()'),
    deploySource.indexOf('\ncollect_service_container_ids()', deploySource.indexOf('restore_exact_old_writers()')),
  );
  assert.match(exactRollback, /OLD_BACKEND_CONTAINER_ID/);
  assert.match(exactRollback, /OLD_WORKER_CONTAINER_ID/);
  assert.doesNotMatch(exactRollback, /docker (?:start|stop)[^\n]*OLD_FRONTEND_CONTAINER_ID/);
  assert.doesNotMatch(exactRollback, /force-recreate/);
});

test('candidate health binds exact transition images while rollback uses its prechecked tuples', () => {
  assert.match(
    deploySource,
    /wait_for_health "Application" 12 true true true[\s\\]*\n[\s\S]*"\$NEW_SHA" "\$NEW_BACKEND_IMAGE_ID" "\$NEW_WORKER_IMAGE_ID" "\$NEW_FRONTEND_IMAGE_ID"/,
  );
  assert.match(deploySource, /wait_for_health "Rollback" 12 false false false/);
  assert.match(deploySource, /Release marker is committed, but the post-commit production monitor failed/);
  assert.match(deploySource, /Forward-recovery marker is committed, but the post-commit production monitor failed/);
  assert.match(
    deploySource,
    /finalize_release_image_manifest\nif \[ "\$BOOTSTRAP_EMPTY_HOST" = false \]; then\n {4}if ! run_monitor_bounded; then/,
    'fresh-host commissioning must not require the public-edge monitor before edge cutover',
  );
});

test('candidate image identities come from configured image refs, never stale running containers', () => {
  const configuredRef = deploySource.slice(
    deploySource.indexOf('configured_service_image_ref()'),
    deploySource.indexOf('\nbuilt_service_image_id()', deploySource.indexOf('configured_service_image_ref()')),
  );
  const builtId = deploySource.slice(
    deploySource.indexOf('built_service_image_id()'),
    deploySource.indexOf('\nverify_frontend_image_release_identity()', deploySource.indexOf('built_service_image_id()')),
  );
  const preparedId = deploySource.slice(
    deploySource.indexOf('prepared_service_image_id()'),
    deploySource.indexOf('\nverify_prepared_images_before_mutation()', deploySource.indexOf('prepared_service_image_id()')),
  );

  assert.match(configuredRef, /docker compose -f "\$COMPOSE_FILE" config --format json/);
  assert.match(configuredRef, /\.services\[\$service\] as \$definition/);
  assert.match(configuredRef, /\$definition\.image/);
  assert.match(configuredRef, /backend\|worker\|frontend/);
  assert.match(configuredRef, /"\\\(\$config\.name\)-\\\(\$service\)"/);
  assert.match(configuredRef, /test\("\^\[a-z0-9\]/);
  assert.doesNotMatch(configuredRef, /images -q/);
  assert.match(builtId, /configured_service_image_ref "\$service"/);
  assert.match(preparedId, /configured_service_image_ref "\$service"/);
  assert.doesNotMatch(`${builtId}\n${preparedId}`, /compose[^\n]*images -q/);
});

test('rollback restores the running release Compose file so a broken new file cannot break rollback', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-rollback-compose-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => {
    const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const compose = path.join(repo, 'docker-compose.prod.yml');
  git('init', '-q');
  fs.writeFileSync(compose, 'services:\n  backend:\n    image: old\n');
  git('add', '.');
  git('commit', '-qm', 'previous release');
  const previousSha = git('rev-parse', 'HEAD');
  fs.writeFileSync(compose, 'services:\n  clamav:\n    configs: [{ content: rejected }]\n');
  git('commit', '-qam', 'failed release');
  const failedSha = git('rev-parse', 'HEAD');

  const run = (sha) => spawnSync(
    'bash',
    ['-c', 'set -Eeuo pipefail; source "$1"; restore_release_compose_file "$2" "$3" "$4"', 'test', helper, repo, sha, compose],
    { encoding: 'utf8' },
  );

  assert.equal(run(failedSha).status, 0);
  assert.equal(git('status', '--porcelain'), '', 'an identical release file must leave the checkout clean');

  assert.notEqual(run('not-a-sha').status, 0);
  assert.notEqual(run('f'.repeat(40)).status, 0, 'an unknown release SHA must fail closed');
  assert.match(fs.readFileSync(compose, 'utf8'), /rejected/, 'failed restores must not touch the checkout file');

  const restored = run(previousSha);
  assert.equal(restored.status, 0, restored.stderr);
  assert.equal(fs.readFileSync(compose, 'utf8'), 'services:\n  backend:\n    image: old\n');
  assert.equal(git('status', '--porcelain'), 'M docker-compose.prod.yml', 'no staging file may be left behind');
});

test('image rollback restores the running release Compose file before recreating services', () => {
  const rollback = deploySource.slice(
    deploySource.indexOf('deployment_failed()'),
    deploySource.indexOf("\ntrap 'deployment_failed"),
  );
  const restoreAt = rollback.indexOf('restore_release_compose_file "$PROJECT_DIR" "$RUNNING_RELEASE_SHA" "$COMPOSE_FILE"');
  assert.notEqual(restoreAt, -1);
  assert.ok(restoreAt < rollback.indexOf('prepare_rollback_compose_override'));
  assert.ok(restoreAt < rollback.indexOf('up -d --no-build --force-recreate backend worker frontend'));
  assert.ok(restoreAt > rollback.indexOf('if [ "$APP_REPLACEMENT_ATTEMPTED" = true ]'));
});

test('env-only re-apply runs only for the committed SHA with backup, env TOCTOU and full health checks', () => {
  const committed = deploySource.slice(
    deploySource.indexOf('if [ "$BOOTSTRAP_EMPTY_HOST" = false ] && [ "$RUNNING_RELEASE_SHA" = "$EXPECTED_SHA" ]; then'),
    deploySource.indexOf('\nif [ "$RESUME_FORWARD" = true ]; then\n    if [ "$OLD_SHA" != "$EXPECTED_SHA" ]'),
  );
  const reapply = committed.slice(committed.indexOf('[ "$REAPPLY_ENV" = true ] || exit 0'));
  assert.ok(committed.indexOf('[ "$OLD_SHA" = "$EXPECTED_SHA" ]') < committed.indexOf('[ "$REAPPLY_ENV" = true ] || exit 0'));
  const order = [
    'BACKUP_KIND=predeploy',
    'await_owner_mac_predeploy_acknowledgement',
    'verify_deploy_environment_and_storage || exit 1',
    'docker compose -f "$COMPOSE_FILE" up -d --no-build --no-deps backend worker frontend',
    'wait_for_health "Env re-apply" 12 true true true',
    '"$EXPECTED_SHA" "$NEW_BACKEND_IMAGE_ID" "$NEW_WORKER_IMAGE_ID" "$NEW_FRONTEND_IMAGE_ID"',
    'verify_new_runtime_images',
  ].map((needle) => {
    const at = reapply.indexOf(needle);
    assert.notEqual(at, -1, needle);
    return at;
  });
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.doesNotMatch(reapply, /migrate deploy|compose[^\n]* build|force-recreate|write_deployed_marker/);
  assert.match(committed, /--reapply-env requires the deployed marker to equal --expected-sha/);
});

test('--reapply-env refuses resume-forward and bootstrap before touching anything', () => {
  for (const mode of ['--resume-forward', '--bootstrap-empty-host']) {
    const result = spawnSync(
      'bash',
      [path.join(root, 'scripts/deploy.sh'), '--reapply-env', mode, '--expected-sha', 'a'.repeat(40)],
      { cwd: os.tmpdir(), encoding: 'utf8', env: { PATH: process.env.PATH, HOME: os.tmpdir() } },
    );
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stdout, /--reapply-env is mutually exclusive/);
  }
});
