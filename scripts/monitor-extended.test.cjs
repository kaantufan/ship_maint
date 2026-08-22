const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'scripts', 'monitor.sh'), 'utf8');
const productionEnv = fs.readFileSync(path.join(root, '.env.production.example'), 'utf8');

test('production monitor covers release, dependencies, queues, delivery, recovery, telemetry, and alert handoff', () => {
  for (const required of [
    'release-image-digests.json', 'deployed-sha', 'check_containers', 'check_tls_certificate',
    'check_queue_lag', 'platform_provider_states', 'last-backup.json', 'last-wal-archive.json',
    'check_local_pitr_rotation', 'PITR_LOCAL_MAX_AGE_SECONDS', 'WAL_SPOOL_MAX_BYTES',
    'check_sentry_cron_configuration', 'send_sentry_checkin', 'send_failure_alert', 'send_uptime_heartbeat',
    'last-monitor-success.json', 'write_monitor_success_marker',
  ]) assert.match(source, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('deploy pre-commit monitor proves explicit SHA and images without mutating scheduled evidence', () => {
  assert.match(source, /MONITOR_MODE="\$\{MONITOR_MODE:-scheduled\}"/);
  assert.match(source, /MONITOR_EXPECTED_REPO_SHA/);
  assert.match(source, /MONITOR_EXPECTED_RELEASE_SHA/);
  assert.match(source, /MONITOR_EXPECTED_BACKEND_IMAGE/);
  assert.match(source, /image digest mismatch \(expected=\$\{marker_image\}, actual=\$\{image_id\}\)/);
  assert.match(source, /External monitor handoffs: skipped during deploy pre-commit/);
  assert.match(source, /\[ "\$MONITOR_MODE" != scheduled \] \|\| rm -f/);
  assert.match(source, /All deploy pre-commit checks passed/);
});

test('alerts use configuration and do not hardcode the owner mailbox', () => {
  const alertStart = source.indexOf('send_failure_alert() {');
  const alertEnd = source.indexOf('\nsend_uptime_heartbeat() {', alertStart);
  assert.ok(alertStart >= 0 && alertEnd > alertStart, 'alert function boundaries must remain detectable');
  const alertSource = source.slice(alertStart, alertEnd);

  assert.match(source, /ALERT_EMAIL_TO="\$\{ALERT_EMAIL_TO:-\}"/);
  assert.match(alertSource, /local mail transport rejected the notification/);
  assert.match(alertSource, /if ! printf[\s\S]*\| mail -s/);
  assert.match(alertSource, /if ! printf[\s\S]*\| sendmail -t/);
  assert.doesNotMatch(alertSource, /support\.neryth@gmail\.com/);
  assert.doesNotMatch(alertSource, /TODO: Send alert/);
});

test('independent uptime heartbeat only runs on the success path', () => {
  const errorBranch = source.indexOf('if [ $errors -gt 0 ]');
  const heartbeat = source.lastIndexOf('send_uptime_heartbeat');
  assert.ok(errorBranch > 0 && heartbeat > errorBranch);
});

test('monitor serializes runs and production required flags cannot be disabled', () => {
  assert.match(source, /flock -n 9/);
  assert.match(source, /Another production monitor run is active/);
  assert.match(source, /ALERT_EMAIL_REQUIRED SENTRY_CRON_MONITOR_REQUIRED INDEPENDENT_UPTIME_REQUIRED/);
  assert.match(source, /must be true in production/);
});

test('Sentry Cron check-ins and secret uptime URLs stay out of process arguments', () => {
  assert.match(source, /curl_secret_url/);
  assert.match(source, /chmod 600 "\$config_file"/);
  assert.match(source, /curl --config "\$config_file"/);
  assert.match(source, /Content-Type: application\/x-sentry-envelope/);
  assert.match(source, /check_in/);
  assert.match(source, /in_progress/);
  assert.match(source, /sentry_envelope_endpoint/);
  assert.doesNotMatch(source, /\bcurl\s+--[^\n]*"\$(?:SENTRY_DSN|INDEPENDENT_UPTIME_HEARTBEAT_URL)"/);
});

test('production template enables fail-closed alert and recovery monitoring', () => {
  for (const required of [
    'NERYTH_STATE_DIR=/home/nerythdeploy/.local/state/neryth',
    'NODE_ENV=production',
    'WAL_ARCHIVE_MAX_AGE_SECONDS=3900',
    'PITR_LOCAL_MAX_AGE_SECONDS=93600',
    'WAL_SPOOL_MAX_BYTES=10737418240',
    'PITR_RTO_MAX_SECONDS=14400',
    'ALERT_EMAIL_TO=support.neryth@gmail.com',
    'ALERT_EMAIL_REQUIRED=true',
    'SENTRY_CRON_MONITOR_REQUIRED=true',
    'SENTRY_CRON_MONITOR_SLUG=',
    'INDEPENDENT_UPTIME_REQUIRED=true',
  ]) assert.match(productionEnv, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});
