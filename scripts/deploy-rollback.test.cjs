#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const helper = path.join(root, 'scripts/lib/deploy-rollback.sh');

test('rollback override preserves distinct legacy image references per service', () => {
  const backendRef = 'neryth-backend:legacy-backend';
  const workerRef = 'neryth-worker:legacy-worker';
  const frontendRef = 'neryth-frontend:legacy-frontend';
  const script = String.raw`
set -Eeuo pipefail
source "$1"
override_file="$(create_rollback_compose_override "$2" "$3" "$4")"
trap 'rm -f "$override_file"' EXIT
mode="$(stat -c '%a' "$override_file" 2>/dev/null || stat -f '%Lp' "$override_file")"
printf '%s\n' "$mode"
cat "$override_file"
`;

  const result = spawnSync(
    'bash',
    ['-c', script, 'deploy-rollback-test', helper, backendRef, workerRef, frontendRef],
    { cwd: root, encoding: 'utf8' },
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const newline = result.stdout.indexOf('\n');
  assert.notEqual(newline, -1, 'helper output must include file mode and JSON');
  assert.equal(result.stdout.slice(0, newline), '600');
  assert.deepEqual(JSON.parse(result.stdout.slice(newline + 1)), {
    services: {
      backend: { image: backendRef },
      worker: { image: workerRef },
      frontend: { image: frontendRef },
    },
  });
});

test('rollback override helper removes its temporary file when generation fails', (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-rollback-test-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
  const script = String.raw`
set -Eeuo pipefail
source "$1"
jq() { return 1; }
if TMPDIR="$2" create_rollback_compose_override backend:old worker:old frontend:old >/dev/null 2>&1; then
    exit 9
fi
if find "$2" -mindepth 1 -maxdepth 1 -print -quit | grep -q .; then
    exit 10
fi
`;

  const result = spawnSync(
    'bash',
    ['-c', script, 'deploy-rollback-test', helper, tempDir],
    { cwd: root, encoding: 'utf8' },
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
});
