const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const library = path.join(root, 'scripts', 'lib', 'monitor-report.sh');
const source = fs.readFileSync(path.join(root, 'scripts', 'monitor.sh'), 'utf8');

const THIS_RUN = '2026-12-17 13:00:00';
const OLD_RUN = '2026-12-17 12:55:00';
const logLines = [
  `[${OLD_RUN}] ❌ TLS: certificate could not be retrieved`,
  `[${THIS_RUN}] === Health Check ===`,
  `[${THIS_RUN}] ✅ API health: OK (HTTP 200)`,
  `[${THIS_RUN}] ❌ db: state=exited, health=n/a`,
  `[${THIS_RUN}] ⚠️  Disk usage: 85% (WARNING)`,
  `[${THIS_RUN}] ℹ️  Landing checks: skipped for rollback compatibility`,
  `[${THIS_RUN}] APPLICATION_UP: public application checks passed`,
];

/** Runs monitor_report_to_panel against a fake log and a fake bounded probe; returns what it decided and what it sent. */
function runReport({ reply = '{"stored":4,"newFailures":["host-tls"]}', probeStatus = 0, logOnly = 'false', lines = logLines } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-monitor-report-'));
  try {
    const logFile = path.join(dir, 'monitor.log');
    fs.writeFileSync(logFile, `${lines.join('\n')}\n`);
    const harness = path.join(dir, 'run.sh');
    fs.writeFileSync(harness, `#!/bin/bash
set -euo pipefail
LOG_FILE="$HARNESS_LOG"
TIMESTAMP="${THIS_RUN}"
COMPOSE_FILE=docker-compose.prod.yml
MONITOR_SCHEDULER_LOG_ONLY="$HARNESS_LOG_ONLY"
log() { printf 'LOG %s\\n' "$1"; }
run_monitor_local_probe() {
  printf 'ARGS %s\\n' "$*" > "$HARNESS_CALL"
  printf 'STDIN [%s]\\n' "$(cat)" >> "$HARNESS_CALL"
  printf '%s\\n' "$HARNESS_REPLY"
  return "$HARNESS_STATUS"
}
source "$1"
monitor_report_to_panel
printf 'INGEST=%s FAILURES=%s\\n' "$PANEL_INGEST" "$PANEL_NEW_FAILURES"
`, { mode: 0o700 });
    const call = path.join(dir, 'call');
    const result = spawnSync('bash', [harness, library], {
      encoding: 'utf8',
      env: { ...process.env, HARNESS_LOG: logFile, HARNESS_LOG_ONLY: logOnly, HARNESS_CALL: call, HARNESS_REPLY: reply, HARNESS_STATUS: String(probeStatus) },
    });
    assert.equal(result.status, 0, result.stderr);
    return { stdout: result.stdout, call: fs.existsSync(call) ? fs.readFileSync(call, 'utf8') : null };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('hands only this run\'s result lines to the backend CLI, with stdin closed, and reads the new failures', () => {
  const { stdout, call } = runReport({ reply: '{"stored":4,"newFailures":["host-tls","host-backup"]}' });
  assert.match(stdout, /INGEST=ok FAILURES=host-tls,host-backup/);
  assert.match(call, /^ARGS docker compose -f docker-compose\.prod\.yml exec -T backend node dist\/scripts\/systemStatusReport\.js /);
  assert.ok(call.includes('✅ API health'));
  assert.ok(call.includes('❌ db: state=exited'));
  assert.ok(call.includes('⚠️  Disk usage'));
  assert.ok(!call.includes(OLD_RUN), 'a previous run must not be reported again');
  assert.ok(!call.includes('APPLICATION_UP'), 'summary lines without a result icon are not reported');
  assert.match(call, /STDIN \[\]\n$/, 'the exec must not read the caller\'s stdin');
});

test('an empty list of new failures means the panel has it and no mail is due', () => {
  assert.match(runReport({ reply: '{"stored":13,"newFailures":[]}' }).stdout, /INGEST=ok FAILURES=\n?$/m);
});

test('a deploy transition or rollback run (log-only) is not reported at all', () => {
  const { stdout, call } = runReport({ logOnly: 'true' });
  assert.match(stdout, /INGEST=skipped FAILURES=$/m);
  assert.equal(call, null);
});

test('every failed report keeps the old mail path', () => {
  for (const [label, options] of [
    ['writes blocked by the cutover mode (exit 3)', { probeStatus: 3, reply: '' }],
    ['probe deadline (exit 124)', { probeStatus: 124, reply: '' }],
    ['docker or CLI failure', { probeStatus: 1, reply: '' }],
    ['unreadable reply', { reply: 'not json' }],
    ['unexpected key shape', { reply: '{"stored":1,"newFailures":["Host TLS;rm"]}' }],
    ['extra fields', { reply: '{"stored":1,"newFailures":[],"x":1}' }],
    ['no lines of this run in the log', { lines: [`[${OLD_RUN}] ✅ API health: OK`] }],
  ]) {
    assert.match(runReport(options).stdout, /INGEST=failed FAILURES=$/m, label);
  }
});

test('monitor.sh reports before the mail decision and mails only a new failure when the panel has the result', () => {
  assert.match(source, /source "\$\{SCRIPT_DIR\}\/lib\/monitor-report\.sh"/);
  const report = source.lastIndexOf('\nmonitor_report_to_panel\n');
  const branch = source.lastIndexOf('if [ "$readiness_errors" -gt 0 ]; then');
  assert.ok(report > source.lastIndexOf('send_uptime_heartbeat') && branch > report, 'the report must follow every check and precede the mail decision');
  assert.match(source, /if \[ "\$PANEL_INGEST" != ok \]; then\n\s+send_failure_alert "\$readiness_errors" \|\| true\n\s+elif \[ -n "\$PANEL_NEW_FAILURES" \]; then\n\s+send_failure_alert "\$readiness_errors" "\$PANEL_NEW_FAILURES" \|\| true/);
  assert.match(source, /send_failure_alert 1 \|\| true\n\s+exit 1/, 'the success-marker failure is not on the panel and keeps its mail');
});

test('the mail of a new failure names only registry keys and the admin page, never a log line', () => {
  const fn = source.match(/^send_failure_alert\(\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(fn);
  assert.ok(fn.includes('https://admin.${APP_DOMAIN}/admin/system'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-monitor-mail-'));
  try {
    const harness = path.join(dir, 'run.sh');
    fs.writeFileSync(harness, `#!/bin/bash
set -euo pipefail
ALERT_EMAIL_TO=ops@example.com
ALERT_EMAIL_REQUIRED=true
APP_DOMAIN=neryth.test
TIMESTAMP=now
FAILED_CHECKS_FILE=/dev/null
log() { :; }
alert_signature() { echo sig; }
alert_is_suppressed() { return 1; }
alert_record_sent() { :; }
mail() { cat >> "$HARNESS_MAIL"; }
${fn}
send_failure_alert 2 "$1"
`, { mode: 0o700 });
    const mailFile = path.join(dir, 'mail');
    const run = (keys) => {
      const result = spawnSync('bash', [harness, keys], { encoding: 'utf8', env: { ...process.env, HARNESS_MAIL: mailFile } });
      assert.equal(result.status, 0, result.stderr);
      return fs.readFileSync(mailFile, 'utf8');
    };
    assert.equal(run('host-tls,host-backup'), 'Neryth monitor detected 2 issue(s) at now. Review the owner-only monitor log. New failure: host-tls, host-backup. Details: https://admin.neryth.test/admin/system\n');
    fs.rmSync(mailFile);
    assert.equal(run(''), 'Neryth monitor detected 2 issue(s) at now. Review the owner-only monitor log.\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the only docker call of the report library is bounded and closes stdin', () => {
  const lib = fs.readFileSync(library, 'utf8');
  const calls = lib.split('\n').filter((line) => /\bdocker\s+compose\b/.test(line) && !line.trim().startsWith('#'));
  assert.equal(calls.length, 1);
  assert.match(calls[0], /run_monitor_local_probe docker compose .* exec -T backend node dist\/scripts\/systemStatusReport\.js "\$lines" < \/dev\/null/);
});
