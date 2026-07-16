#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const helper = path.join(root, 'scripts/lib/deploy-rollback.sh');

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
