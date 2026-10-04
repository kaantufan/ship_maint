import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const directory = path.dirname(fileURLToPath(import.meta.url));
const runner = fs.readFileSync(path.join(directory, 'run-local.sh'), 'utf8');
const capture = runner.match(/\n(capture_sync_state\(\) \{[\s\S]*?\n\})\n/)?.[1];
assert.ok(capture);
const quote = (value) => `'${value.replaceAll("'", `'"'"'`)}'`;

for (const status of [0, 17, 124]) {
  test(`sync diagnostic capture retains ${status} without masking the original failure or interrupting cleanup`, (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-sync-capture-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(path.join(root, 'backend'));
    const output = path.join(root, "quoted ' sync-state.json");
    const deadline = path.join(root, 'deadline');
    const completed = path.join(root, 'cleanup-completed');
    const result = spawnSync('/bin/bash', ['-c', `
set -euo pipefail
umask 077
repository_root=${quote(root)}
sync_state=${quote(output)}
original_status=29
run_bounded_process() {
  printf '%s' "$1" > ${quote(deadline)}
  printf 'private diagnostic error must not escape' >&2
  printf '%s' ${quote(status === 0 ? '{"schemaVersion":1,"status":"CAPTURED","batches":{"ACCEPTED":0}}' : 'incomplete private output')}
  return ${status}
}
${capture}
capture_sync_state
printf 'continued' > ${quote(completed)}
exit "$original_status"
`], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 29);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    assert.equal(fs.readFileSync(deadline, 'utf8'), '30');
    assert.equal(fs.readFileSync(completed, 'utf8'), 'continued');
    assert.equal(fs.statSync(output).mode & 0o777, 0o600);
    assert.equal(fs.existsSync(`${output}.tmp`), false);
    const receipt = JSON.parse(fs.readFileSync(output, 'utf8'));
    assert.deepEqual(receipt, status === 0
      ? { schemaVersion: 1, status: 'CAPTURED', batches: { ACCEPTED: 0 } }
      : { schemaVersion: 1, status: 'UNAVAILABLE', exitCode: status });
  });
}

test('failure-only native capture is after owned API stop and before destructive fixture cleanup, with private retention', () => {
  const apiStop = runner.indexOf('mobile_e2e_stop_pid "$api_pid"');
  const captureCall = runner.indexOf('capture_sync_state || artifact_status=1');
  const cleanupCall = runner.indexOf('mobile:e2e:fixture:cleanup');
  assert.ok(apiStop > 0 && apiStop < captureCall && captureCall < cleanupCall);
  assert.match(runner.slice(apiStop, captureCall), /fixture_created" == 1[\s\S]*original_status" -ne 0 && "\$native_platform" != 'NONE'/);
  assert.ok(runner.includes('"$sync_state:sync-state.json"'));
  assert.ok(runner.includes('mobile_e2e_cleanup_exit_status "$original_status"'));
  assert.ok(fs.readFileSync(path.join(directory, 'evidence-receipt.mjs'), 'utf8').includes("'sync-state.json'"));
});
