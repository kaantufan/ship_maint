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
    /finalize_release_image_manifest\nif \[ "\$BOOTSTRAP_EMPTY_HOST" = false \]; then\n    if ! "\$\{SCRIPT_DIR\}\/monitor\.sh"; then/,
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
