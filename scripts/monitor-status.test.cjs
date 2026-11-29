const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const library = path.join(root, 'scripts', 'lib', 'monitor-status.sh');
const monitorSource = fs.readFileSync(path.join(root, 'scripts', 'monitor.sh'), 'utf8');

function runStatusScript(body) {
  return spawnSync('bash', ['-c', `set -euo pipefail\nsource "$1"\n${body}`,
    'monitor-status-test', library], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin' },
  });
}

test('availability failures also block readiness while protection failures do not claim downtime', () => {
  const result = runStatusScript(`
monitor_status_reset
monitor_record_readiness_failure
printf '%s|%s|%s|%s\n' \
  "$availability_errors" "$readiness_errors" \
  "$(monitor_availability_status)" "$(monitor_readiness_status)"
monitor_record_availability_failure
printf '%s|%s|%s|%s\n' \
  "$availability_errors" "$readiness_errors" \
  "$(monitor_availability_status)" "$(monitor_readiness_status)"
`);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '0|1|UP|DEGRADED\n1|2|DOWN|DEGRADED\n');
});

test('monitor sends the uptime heartbeat from availability status before readiness failure handling', () => {
  assert.match(monitorSource, /availability_errors/);
  assert.match(monitorSource, /readiness_errors/);
  assert.match(monitorSource, /APPLICATION_UP/);
  assert.match(monitorSource, /DATA_PROTECTION_DEGRADED/);

  const heartbeat = monitorSource.lastIndexOf('send_uptime_heartbeat');
  const readinessBranch = monitorSource.lastIndexOf('if [ "$readiness_errors" -gt 0 ]');
  assert.ok(heartbeat > 0 && readinessBranch > heartbeat,
    'availability heartbeat must be evaluated before readiness degradation exits non-zero');
});

test('ClamAV and backup failures stay readiness failures rather than public HTTP downtime', () => {
  for (const command of [
    'check_clamav_container || monitor_record_readiness_failure',
    'check_clamav_signatures || monitor_record_readiness_failure',
    'check_owner_mac_backup_freshness || monitor_record_readiness_failure',
    'check_freshness_marker "Scheduled backup"',
  ]) {
    assert.ok(monitorSource.includes(command), `missing readiness classification: ${command}`);
  }
  assert.doesNotMatch(monitorSource,
    /check_clamav_(?:container|signatures) \|\| monitor_record_availability_failure/);
});

function runJobSchedulerCheck({ psql = '', probeStatus = 0, cutover = 'enabled' } = {}) {
  const functionSource = monitorSource.match(/^check_job_scheduler\(\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(functionSource, 'check_job_scheduler is missing from monitor.sh');
  return spawnSync('bash', ['-c', `set -euo pipefail
COMPOSE_FILE=docker-compose.prod.yml
log() { printf '%s\\n' "$1"; }
run_monitor_local_probe() { printf '%s' "$HARNESS_PSQL"; return "$HARNESS_PROBE_STATUS"; }
${functionSource}
check_job_scheduler`], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CUTOVER_WRITE_MODE: cutover, HARNESS_PSQL: psql, HARNESS_PROBE_STATUS: String(probeStatus) },
  });
}

const scheduledJobs = [...fs.readFileSync(path.join(root, 'backend', 'src', 'services', 'jobQueue.ts'), 'utf8')
  .match(/const JOBS = \{([\s\S]*?)\} as const/)[1]
  .matchAll(/:\s*'([^']+)'/g)].map((match) => match[1]);
const freshHistory = scheduledJobs.map((name) => `${name}|60|completed`).join('\n');

test('job scheduler check covers every pg-boss scheduled job and counts as a readiness failure', () => {
  assert.equal(scheduledJobs.length, 9);
  const listed = monitorSource.match(/<<'JOBS'\n([\s\S]*?)\nJOBS\n/)[1].split('\n').map((line) => line.split(' ')[0]);
  assert.deepEqual([...listed].sort(), [...scheduledJobs].sort());
  assert.ok(monitorSource.includes('check_job_scheduler || monitor_record_readiness_failure'));
  assert.doesNotMatch(monitorSource, /check_job_scheduler \|\| monitor_record_availability_failure/);
});

test('job scheduler check passes only when every scheduled job completed within its window', () => {
  const fresh = runJobSchedulerCheck({ psql: `${freshHistory}\nwebhook-delivery|99999999|failed` });
  assert.equal(fresh.status, 0, fresh.stdout + fresh.stderr);
  assert.match(fresh.stdout, /every scheduled job ran within its window/);

  const stale = runJobSchedulerCheck({ psql: freshHistory.replace('work-order-generation|60|completed', 'work-order-generation|93601|completed') });
  assert.equal(stale.status, 1);
  assert.match(stale.stdout, /work-order-generation has no successful run or fresh registration in the last 93600s/);

  const missing = runJobSchedulerCheck({ psql: freshHistory.replace('procurement-outbox-drain|60|completed', '') });
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /procurement-outbox-drain has no successful run/);

  // A latest terminal failure is stale even when a restart just refreshed the schedule.
  const failed = runJobSchedulerCheck({ psql: freshHistory.replace('work-order-generation|60|completed', 'work-order-generation|60|failed') });
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /work-order-generation failed on its latest finished run/);
  assert.equal(failed.stdout.match(/❌/g)?.length, 1);

  // Registered inside the window but not run yet: the grace applies.
  const pending = runJobSchedulerCheck({ psql: freshHistory.replace('error-tracking-retention|60|completed', 'error-tracking-retention|300|none') });
  assert.equal(pending.status, 0, pending.stdout);

  // A queue that never started leaves no completed rows at all.
  const dead = runJobSchedulerCheck({ psql: '' });
  assert.equal(dead.status, 1);
  assert.equal(dead.stdout.match(/has no successful run/g)?.length, scheduledJobs.length);
});

test('job scheduler check fails closed without history and stays quiet while writes are blocked', () => {
  const unavailable = runJobSchedulerCheck({ probeStatus: 1 });
  assert.equal(unavailable.status, 1);
  assert.match(unavailable.stdout, /pg-boss job history unavailable/);

  // The failing probe proves the quiesced path never consults pg-boss history.
  const blocked = runJobSchedulerCheck({ cutover: 'blocked', probeStatus: 1 });
  assert.equal(blocked.status, 0, blocked.stdout + blocked.stderr);
  assert.match(blocked.stdout, /quiesced while CUTOVER_WRITE_MODE=blocked/);
});

test('job scheduler query measures age from completion or registration and reports the latest terminal state', () => {
  // The age comes from SQL, so pin its shape: every scheduled job is listed, its
  // age is the later of last completion and (re)registration, and the latest
  // finished row (completed or failed) decides whether it is currently failing.
  const functionSource = monitorSource.match(/^check_job_scheduler\(\) \{[\s\S]*?^\}/m)[0];
  assert.match(functionSource, /FROM pgboss\.schedule s LEFT JOIN LATERAL/);
  assert.match(functionSource, /GREATEST\(s\.updated_on, c\.last_ok\)/);
  assert.match(functionSource, /SELECT max\(completed_on\) AS last_ok FROM pgboss\.job WHERE name = s\.name AND state = 'completed'/);
  assert.match(functionSource, /SELECT state FROM pgboss\.job WHERE name = s\.name AND state IN \('completed', 'failed'\) ORDER BY completed_on DESC LIMIT 1/);
});

test('deploy and rollback gates report a stale scheduler without failing the monitor', () => {
  const gate = monitorSource.match(/^# Deploy gates[\s\S]*?^fi$/m)?.[0];
  assert.ok(gate, 'scheduler gate block is missing from monitor.sh');
  const run = (env) => spawnSync('bash', ['-c', `set -euo pipefail
readiness_errors=0
log() { printf '%s\\n' "$1"; }
monitor_record_readiness_failure() { readiness_errors=$((readiness_errors + 1)); }
check_job_scheduler() { return 1; }
${gate}
printf 'errors=%s\\n' "$readiness_errors"`], { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } });

  const cron = run({ MONITOR_EXPECTED_RELEASE_SHA: '', CHECK_RELEASE_IDENTITY: 'true' });
  assert.equal(cron.status, 0, cron.stderr);
  assert.match(cron.stdout, /errors=1/);

  for (const env of [
    { MONITOR_EXPECTED_RELEASE_SHA: 'a'.repeat(40), CHECK_RELEASE_IDENTITY: 'true' },
    { MONITOR_EXPECTED_RELEASE_SHA: '', CHECK_RELEASE_IDENTITY: 'false' },
  ]) {
    const transition = run(env);
    assert.equal(transition.status, 0, transition.stderr);
    assert.match(transition.stdout, /errors=0/);
    assert.match(transition.stdout, /reported only during deploy transition or rollback/);
  }
});

test('public cache and certificate failures remain availability failures', () => {
  for (const command of [
    'check_service_worker || monitor_record_availability_failure',
    'check_tls_certificate || monitor_record_availability_failure',
  ]) {
    assert.ok(monitorSource.includes(command), `missing availability classification: ${command}`);
  }
});
