const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const runner = path.join(root, 'scripts', 'lib', 'run-bounded-command.sh');
const deploySource = fs.readFileSync(path.join(root, 'scripts', 'deploy.sh'), 'utf8');

test('bounded command preserves a successful exit', () => {
  const result = spawnSync('bash', [runner, '2', 'bash', '-c', 'printf success'], {
    encoding: 'utf8',
    timeout: 3000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'success');
});

test('bounded command terminates a hung child and leaves no marker mutation', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-bounded-command-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const marker = path.join(dir, 'late-marker');
  const descendantPidPath = path.join(dir, 'descendant-pid');
  const started = Date.now();
  const result = spawnSync('bash', [runner, '1', 'bash', '-c',
    'sleep 10 & descendant=$!; printf "%s" "$descendant" > "$1"; wait "$descendant"; printf late > "$2"',
    'bounded-child', descendantPidPath, marker], {
    encoding: 'utf8',
    timeout: 7000,
  });
  assert.notEqual(result.status, 0);
  assert.ok(Date.now() - started < 5500);
  assert.equal(fs.existsSync(marker), false);
  const descendantPid = Number(fs.readFileSync(descendantPidPath, 'utf8'));
  assert.throws(() => process.kill(descendantPid, 0), { code: 'ESRCH' });
});

test('deadline expiration wins even when the child handles TERM with exit zero', () => {
  const started = Date.now();
  const result = spawnSync('bash', [runner, '1', 'bash', '-c',
    "trap 'exit 0' TERM; while :; do sleep 0.1; done"], {
    encoding: 'utf8',
    timeout: 7000,
  });
  assert.equal(result.status, 124, result.stderr);
  assert.ok(Date.now() - started < 5500);
});

test('deploy and rollback health checks use per-run and total deadlines', () => {
  assert.match(deploySource, /DEPLOY_MONITOR_TIMEOUT_SECONDS=120/);
  assert.match(deploySource, /DEPLOY_HEALTH_TOTAL_TIMEOUT_SECONDS=180/);
  assert.match(deploySource, /run_monitor_bounded/);
  assert.match(deploySource, /health_deadline_epoch/);
  assert.doesNotMatch(deploySource, /if ! "\$\{SCRIPT_DIR\}\/monitor\.sh"/);
});
