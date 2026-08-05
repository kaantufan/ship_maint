const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'scripts', 'monitor.sh'), 'utf8');

test('production monitor covers release, dependencies, queues, delivery, recovery, telemetry, and alert handoff', () => {
  for (const required of [
    'release-image-digests.json', 'deployed-sha', 'check_containers', 'check_tls_certificate',
    'check_queue_lag', 'platform_provider_states', 'last-backup.json', 'last-wal-archive.json',
    'check_sentry_probe', 'send_failure_alert', 'send_uptime_heartbeat',
  ]) assert.match(source, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('alerts use configuration and do not hardcode the owner mailbox', () => {
  assert.match(source, /ALERT_EMAIL_TO="\$\{ALERT_EMAIL_TO:-\}"/);
  assert.doesNotMatch(source, /support\.neryth@gmail\.com/);
  assert.doesNotMatch(source, /TODO: Send alert/);
});

test('independent uptime heartbeat only runs on the success path', () => {
  const errorBranch = source.indexOf('if [ $errors -gt 0 ]');
  const heartbeat = source.lastIndexOf('send_uptime_heartbeat');
  assert.ok(errorBranch > 0 && heartbeat > errorBranch);
});

test('secret probe URLs use an owner-only curl config instead of process arguments', () => {
  assert.match(source, /curl_secret_url/);
  assert.match(source, /chmod 600 "\$config_file"/);
  assert.match(source, /curl --config "\$config_file"/);
  assert.doesNotMatch(source, /\bcurl\s+--[^\n]*"\$(?:SENTRY_PROBE_URL|INDEPENDENT_UPTIME_HEARTBEAT_URL)"/);
});
