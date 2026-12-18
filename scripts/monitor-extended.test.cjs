const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'scripts', 'monitor.sh'), 'utf8');
const productionEnv = fs.readFileSync(path.join(root, '.env.production.example'), 'utf8');

test('production monitor covers release, dependencies, queues, delivery, recovery, telemetry, and alert handoff', () => {
  for (const required of [
    'release-image-digests.json', 'deployed-sha', 'check_containers', 'check_tls_certificate',
    'check_queue_lag', 'platform_provider_states', 'last-backup.json',
    'last-offsite-backup.json', 'last-wal-archive.json',
    'check_local_pitr_rotation', 'PITR_LOCAL_MAX_AGE_SECONDS', 'WAL_SPOOL_MAX_BYTES',
    'check_sentry_probe', 'send_failure_alert', 'send_uptime_heartbeat',
    'last-monitor-success.json', 'write_monitor_success_marker',
  ]) assert.match(source, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('production monitor requires every published bilingual legal route', () => {
  for (const route of [
    '/tr/gizlilik/', '/tr/kullanim-kosullari/', '/tr/cerez-politikasi/',
    '/tr/iade-politikasi/', '/tr/guvenlik/', '/tr/dpa/',
    '/en/privacy/', '/en/terms/', '/en/cookies/', '/en/refunds/',
    '/en/security/', '/en/dpa/',
  ]) assert.ok(source.includes(route), `missing legal monitor route: ${route}`);
  assert.match(source, /Landing legal route/);
  assert.match(source, /legal_status" != "200"/);
  assert.doesNotMatch(source, /Landing HOLD\/unknown path/);
});

test('alerts use configuration and do not hardcode the owner mailbox', () => {
  assert.match(source, /ALERT_EMAIL_TO="\$\{ALERT_EMAIL_TO:-\}"/);
  assert.doesNotMatch(source, /support\.neryth@gmail\.com/);
  assert.match(source, /Contact: mailto:\$\{ALERT_EMAIL_TO\}/);
  assert.doesNotMatch(source, /TODO: Send alert/);
});

test('deploy transition identity is explicit and never writes a stale monitor marker', () => {
  assert.match(source, /MONITOR_EXPECTED_RELEASE_SHA/);
  assert.match(source, /exact transition SHA and container image digests match/);
  assert.match(source, /Transition health passed; durable release marker is committed by deploy\.sh/);
  assert.match(source, /Release identity: skipped for exact rollback compatibility/);
});

test('independent uptime heartbeat follows availability rather than full readiness', () => {
  const errorBranch = source.lastIndexOf('if [ "$readiness_errors" -gt 0 ]');
  const heartbeat = source.lastIndexOf('send_uptime_heartbeat');
  assert.ok(errorBranch > heartbeat && heartbeat > 0);
  assert.match(source, /APPLICATION_UP/);
  assert.match(source, /APPLICATION_DOWN/);
  assert.match(source, /DATA_PROTECTION_DEGRADED/);
});

test('monitor serializes runs while alert delivery and independent uptime remain required', () => {
  assert.match(source, /flock -n 9/);
  assert.match(source, /Another production monitor run is active/);
  assert.match(source, /ALERT_EMAIL_REQUIRED INDEPENDENT_UPTIME_REQUIRED/);
  assert.doesNotMatch(source, /for name in ALERT_EMAIL_REQUIRED SENTRY_PROBE_REQUIRED INDEPENDENT_UPTIME_REQUIRED/);
  assert.match(source, /SENTRY_PROBE_REQUIRED must be true or false/);
  assert.match(source, /Sentry probe: optional probe not configured/);
  assert.match(source, /must be true in production/);
});

test('every Docker, Redis, database, and local TLS probe is bounded while the monitor lock is held', () => {
  assert.match(source, /MONITOR_LOCAL_PROBE_TIMEOUT_SECONDS/);
  assert.match(source, /run_monitor_local_probe\(\)/);
  for (const line of source.split('\n').filter((candidate) => /\bdocker\s+(compose|inspect)\b/.test(candidate))) {
    assert.match(line, /run_monitor_local_probe docker/, line);
  }
  assert.match(source, /run_monitor_local_probe openssl x509 -checkend/);
  assert.match(source, /redis_command\(\)[\s\S]*run_monitor_local_probe docker compose/);
});

test('secret probe URLs use an owner-only curl config instead of process arguments', () => {
  assert.match(source, /curl_secret_url/);
  assert.match(source, /chmod 600 "\$config_file"/);
  assert.match(source, /curl --config "\$config_file"/);
  assert.doesNotMatch(source, /\bcurl\s+--[^\n]*"\$(?:SENTRY_PROBE_URL|INDEPENDENT_UPTIME_HEARTBEAT_URL)"/);
});

test('production template enables fail-closed alert and recovery monitoring', () => {
  for (const required of [
    'NERYTH_STATE_DIR=/home/nerythdeploy/.local/state/neryth',
    'NODE_ENV=production',
    'BACKUP_OFFSITE_MODE=owner-mac-pull',
    'BACKUP_MAX_AGE_SECONDS=25200',
    'WAL_ARCHIVE_MAX_AGE_SECONDS=3900',
    'PITR_RTO_MAX_SECONDS=14400',
    'ALERT_EMAIL_TO=support.neryth@gmail.com',
    'ALERT_EMAIL_REQUIRED=true',
    'SENTRY_PROBE_REQUIRED=true',
    'INDEPENDENT_UPTIME_REQUIRED=true',
  ]) assert.match(productionEnv, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('owner Mac mode monitors logical backups without requiring provider WAL evidence', () => {
  assert.ok(source.includes('if [ "${BACKUP_OFFSITE_MODE:-b2}" = owner-mac-pull ]; then'));
  assert.ok(source.includes('WAL provider archive: disabled by zero-cost owner-Mac recovery policy'));
  assert.ok(source.includes('check_owner_mac_backup_freshness'));
  assert.ok(source.includes('check_owner_mac_marker_contract'));
  assert.ok(source.includes('last-offsite-backup.json'));
  assert.ok(source.includes('.offsite_provider == "owner-mac-encrypted-pull"'));
  assert.ok(source.includes("stat -c '%h'"));
  assert.ok(source.includes('check_freshness_marker "Scheduled backup"'));
  assert.ok(source.includes('check_freshness_marker "WAL archive"'));
});

test('monitor rejects unsigned and forged owner-Mac markers through the shared verifier', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-monitor-owner-ack-'));
  const state = path.join(fixture, 'state');
  const marker = path.join(state, 'last-backup.json');
  const calls = path.join(fixture, 'calls');
  const functionSource = source.match(/check_owner_mac_marker_contract\(\) \{[\s\S]*?^\}/m)?.[0] ?? '';
  fs.mkdirSync(state, { mode: 0o700 });
  const harness = path.join(fixture, 'run.sh');
  fs.writeFileSync(harness, `#!/bin/bash
set -euo pipefail
STATE_DIR="$HARNESS_STATE"
log() { printf '%s\n' "$*" >&2; }
stat() { case "$2" in '%u') /usr/bin/id -u ;; '%a') echo 600 ;; '%h') echo 1 ;; esac; }
verify_owner_mac_recovery_evidence() { printf 'VERIFY:%s\n' "$1" >> "$HARNESS_CALLS"; [ "$HARNESS_VERIFY" = pass ]; }
${functionSource}
check_owner_mac_marker_contract "$HARNESS_MARKER"
`, { mode: 0o700 });
  const base = { version: 2, offsite_committed: true, offsite_provider: 'owner-mac-encrypted-pull' };
  const invoke = (value, verifier = 'pass') => {
    fs.writeFileSync(marker, JSON.stringify(value), { mode: 0o600 });
    fs.rmSync(calls, { force: true });
    const result = spawnSync('bash', [harness], {
      encoding: 'utf8',
      env: { ...process.env, HARNESS_CALLS: calls, HARNESS_MARKER: marker,
        HARNESS_STATE: state, HARNESS_VERIFY: verifier },
    });
    return { result, calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '' };
  };
  try {
    assert.notEqual(invoke(base).result.status, 0);
    const candidate = { ...base, owner_mac_recovery_ack: { version: 1,
      identity: 'neryth-owner-mac-backup', namespace: 'neryth-owner-mac-recovery-ack-v1' } };
    const forged = invoke(candidate, 'fail');
    assert.notEqual(forged.result.status, 0);
    assert.equal(forged.calls, 'VERIFY:latest\n');
    assert.equal(invoke(candidate).result.status, 0);
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test('failure alerts are throttled per failure signature, reset on recovery and fail toward alerting', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-monitor-throttle-'));
  const state = path.join(fixture, 'state');
  const mails = path.join(fixture, 'mails');
  const functions = ['alert_state_file', 'alert_signature', 'alert_is_suppressed',
    'alert_record_sent', 'alert_state_clear', 'send_failure_alert']
    .map((name) => source.match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm'))?.[0] ?? '')
    .join('\n');
  assert.ok(!functions.includes('()  {') && functions.includes('send_failure_alert() {'));
  fs.mkdirSync(state, { mode: 0o700 });
  const harness = path.join(fixture, 'run.sh');
  fs.writeFileSync(harness, `#!/bin/bash
set -euo pipefail
STATE_DIR="$HARNESS_STATE"
ALERT_EMAIL_TO=ops@example.com
ALERT_EMAIL_REQUIRED=true
ALERT_REPEAT_INTERVAL_SECONDS=21600
TIMESTAMP=now
FAILED_CHECKS_FILE="$HARNESS_FAILED_FILE"
log() { printf '%s\\n' "$*" >&2; }
date() { echo "$HARNESS_NOW"; }
stat() { case "$2" in '%u') /usr/bin/id -u ;; '%a') echo "\${HARNESS_MODE:-600}" ;; '%h') echo 1 ;; esac; }
mail() { echo sent >> "$HARNESS_MAILS"; cat >/dev/null; }
${functions}
if [ "\${HARNESS_CLEAR:-}" = 1 ]; then alert_state_clear; else send_failure_alert 1; fi
`, { mode: 0o700 });
  const failedFile = path.join(fixture, 'failed');
  const run = (now, failed, extra = {}) => {
    fs.writeFileSync(failedFile, failed);
    const result = spawnSync('bash', [harness], {
      encoding: 'utf8',
      env: { ...process.env, HARNESS_STATE: state, HARNESS_MAILS: mails, HARNESS_NOW: String(now),
        HARNESS_FAILED_FILE: failedFile, ...extra },
    });
    assert.equal(result.status, 0, result.stderr);
    return result;
  };
  const sent = () => (fs.existsSync(mails) ? fs.readFileSync(mails, 'utf8').split('\n').filter(Boolean).length : 0);
  const stale = (n) => `❌ Scheduled backup: stale (${n}s)\n`;
  try {
    run(1000, stale(728064));
    assert.equal(sent(), 1, 'first failure must alert');
    const quiet = run(1300, stale(728364));
    assert.equal(sent(), 1, 'same signature (only the age changed) must not repeat inside the interval');
    assert.match(quiet.stderr, /not repeated/);
    run(1000 + 21600, stale(750000));
    assert.equal(sent(), 2, 'same signature must alert again once the interval has elapsed');
    run(1000 + 21700, stale(1) + '❌ ClamAV: signatures are stale (5s)\n');
    assert.equal(sent(), 3, 'a changed set of failing checks must alert at once');
    run(1000 + 21800, stale(1) + '❌ ClamAV: signatures are stale (5s)\n');
    assert.equal(sent(), 3);
    run(1000 + 21900, '', { HARNESS_CLEAR: '1' });
    assert.equal(fs.existsSync(path.join(state, 'last-failure-alert')), false, 'recovery clears the state');
    run(1000 + 22000, stale(1) + '❌ ClamAV: signatures are stale (5s)\n');
    assert.equal(sent(), 4, 'the next outage after recovery alerts at once');
    // Doubt about the state file means alerting, never silence.
    run(1000 + 22100, stale(1) + '❌ ClamAV: signatures are stale (5s)\n', { HARNESS_MODE: '644' });
    assert.equal(sent(), 5, 'an unsafe state file must not suppress the alert');
    fs.writeFileSync(path.join(state, 'last-failure-alert'), 'garbage');
    run(1000 + 22200, stale(1) + '❌ ClamAV: signatures are stale (5s)\n');
    assert.equal(sent(), 6, 'an unreadable state file must not suppress the alert');
    run(1000 + 22300, stale(1), { HARNESS_STATE: path.join(fixture, 'missing') });
    run(1000 + 22301, stale(1), { HARNESS_STATE: path.join(fixture, 'missing') });
    assert.equal(sent(), 8, 'an unwritable state directory must alert on every run');
    // mktemp failed at start-up (FAILED_CHECKS_FILE empty): no signature, so mail every run like before the throttle.
    run(1000 + 22400, stale(1), { HARNESS_FAILED_FILE: '' });
    run(1000 + 22401, stale(1), { HARNESS_FAILED_FILE: '' });
    assert.equal(sent(), 10, 'without a failed-checks file every run must still alert');
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});

test('alert throttle setting is validated, documented and never touches the exit code or deploy gate', () => {
  assert.match(source, /ALERT_REPEAT_INTERVAL_SECONDS="\$\{ALERT_REPEAT_INTERVAL_SECONDS:-7200\}"/);
  assert.match(source, /SENDGRID_MONITOR_MAX_AGE_SECONDS ALERT_REPEAT_INTERVAL_SECONDS TLS_MIN_VALID_SECONDS/);
  assert.match(productionEnv, /^ALERT_REPEAT_INTERVAL_SECONDS=7200$/m);
  assert.match(source, /FAILED_CHECKS_FILE=\$\(mktemp [^\n]*\) \|\| FAILED_CHECKS_FILE=""/);
  // Suppression happens inside send_failure_alert, which every caller already ignores
  // (`|| true`) before `exit 1`: the status deploy.sh's health gate reads is unchanged.
  // The readiness branch may skip the mail only when the System status panel holds this run's result (see monitor-report.test.cjs).
  assert.match(source, /send_failure_alert "\$readiness_errors" \|\| true\n    elif [\s\S]*?\n    fi\n    exit 1/);
  assert.match(source, /send_failure_alert 1 \|\| true\n            exit 1/);
});
