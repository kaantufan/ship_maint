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

test('public cache and certificate failures remain availability failures', () => {
  for (const command of [
    'check_service_worker || monitor_record_availability_failure',
    'check_tls_certificate || monitor_record_availability_failure',
  ]) {
    assert.ok(monitorSource.includes(command), `missing availability classification: ${command}`);
  }
});
