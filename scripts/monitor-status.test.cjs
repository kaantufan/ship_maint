const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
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
  assert.equal(scheduledJobs.length, 10);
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

function runEmailDeliveryCheck({ psql = '', probeStatus = 0 } = {}) {
  const functionSource = monitorSource.match(/^check_email_delivery_failures\(\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(functionSource, 'check_email_delivery_failures is missing from monitor.sh');
  return spawnSync('bash', ['-c', `set -euo pipefail
COMPOSE_FILE=docker-compose.prod.yml
log() { printf '%s\\n' "$1"; }
run_monitor_local_probe() { printf '%s\\n' "$*" > "$HARNESS_ARGS"; printf '%s' "$HARNESS_PSQL"; return "$HARNESS_PROBE_STATUS"; }
${functionSource}
check_email_delivery_failures`], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      HARNESS_PSQL: psql,
      HARNESS_PROBE_STATUS: String(probeStatus),
      HARNESS_ARGS: path.join(os.tmpdir(), `monitor-email-args-${process.pid}`),
    },
  });
}

test('e-mail delivery check fails on any dead-lettered or quarantined e-mail and counts as readiness', () => {
  const clean = runEmailDeliveryCheck({ psql: '0' });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /✅ E-mail delivery: every e-mail of the last 24 hours was delivered or is still being retried/);

  const failed = runEmailDeliveryCheck({ psql: '3' });
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /❌ E-mail delivery: 3 e-mail\(s\) of the last 24 hours not delivered/);

  for (const unavailable of [runEmailDeliveryCheck({ probeStatus: 1 }), runEmailDeliveryCheck({ psql: '' }), runEmailDeliveryCheck({ psql: 'ERROR' })]) {
    assert.equal(unavailable.status, 1);
    assert.match(unavailable.stdout, /outbox counts unavailable/);
  }

  assert.ok(monitorSource.includes('check_email_delivery_failures || monitor_record_readiness_failure'));
  assert.doesNotMatch(monitorSource, /check_email_delivery_failures \|\| monitor_record_availability_failure/);
});

test('e-mail delivery query reads only e-mail rows of the last 24 hours that really failed', () => {
  runEmailDeliveryCheck({ psql: '0' });
  const args = fs.readFileSync(path.join(os.tmpdir(), `monitor-email-args-${process.pid}`), 'utf8');
  fs.rmSync(path.join(os.tmpdir(), `monitor-email-args-${process.pid}`), { force: true });
  assert.match(args, /^docker compose -f docker-compose\.prod\.yml exec -T db psql -U \S+ -d \S+ -At -c SELECT count\(\*\) FROM "notification_outbox" WHERE /);
  assert.doesNotMatch(args, /\b(?:INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE)\b/);
  assert.match(args, /"channel" = 'EMAIL'/);
  assert.match(args, /"createdAt" >= CURRENT_TIMESTAMP - INTERVAL '24 hours'/);
  // Evaluate the row predicate on the real outbox codes: quarantine always counts; a dead letter counts
  // only when a user's or operator's mail was lost; a disabled transport counts while the row is held.
  const where = args.match(/AND \("status" = 'QUARANTINED' OR (.*)\);$/m)?.[1];
  assert.ok(where, 'e-mail delivery predicate has an unexpected shape');
  const deadPattern = new RegExp(where.match(/"lastError" ~ '([^']+)'/)[1]);
  const deadExempt = where.match(/"lastError" NOT IN \(([^)]*)\)/)[1].match(/'([^']+)'/g).map((code) => code.slice(1, -1));
  const heldCodes = where.match(/"status" IN \('PENDING', 'DEAD_LETTER'\) AND "lastError" IN \(([^)]*)\)/)[1]
    .match(/'([^']+)'/g).map((code) => code.slice(1, -1));
  const counts = (status, code) => status === 'QUARANTINED'
    || (status === 'DEAD_LETTER' && deadPattern.test(code) && !deadExempt.includes(code))
    || (['PENDING', 'DEAD_LETTER'].includes(status) && heldCodes.includes(code));

  for (const code of ['EMAIL_SUBMISSION_REJECTED', 'EMAIL_SUBMISSION_EXHAUSTED', 'EMAIL_RECIPIENT_INVALID',
    'EMAIL_PROVIDER_RESPONSE_INVALID', 'INVITATION_SUBMISSION_FAILED', 'SECURITY_EMAIL_SUBMISSION_FAILED',
    'NOTIFICATION_OUTBOX_INTERNAL_FAILURE', 'JWT_SECRET_REQUIRED_FOR_INVITATIONS', 'INVALID_SUPPORT_THREAD_NOTICE',
    'INVALID_MOBILE_DELETION_NOTICE', 'INVALID_NOTIFICATION_ACTION_URL', 'EVALUATION_ADMIN_ORIGIN_INVALID',
    'SECURITY_OUTBOX_ROW_INVALID', 'INVITATION_ROW_INVALID']) {
    assert.equal(counts('DEAD_LETTER', code), true, `dead letter ${code} must alert`);
  }
  for (const code of ['SENDGRID_INVITATION_SENDER_DISABLED', 'SENDGRID_INVITATION_SMTP_UNAVAILABLE',
    'INVITATION_SMTP_UNAVAILABLE', 'SENDGRID_INVITATION_CORRELATION_INVALID']) {
    assert.equal(counts('PENDING', code), true, `held ${code} must alert`);
  }
  for (const code of ['EMAIL_COMPLAINT_SUPPRESSED', 'SECURITY_ACTION_SUPERSEDED_OR_INVALID', 'SECURITY_ACTION_EXPIRED',
    'INVITATION_EXPIRED_OR_SUPERSEDED', 'INVITATION_CONFIRMED_BEFORE_SUBMISSION', 'INVITATION_TERMINAL_BEFORE_SUBMISSION',
    'NOTIFICATION_RECIPIENT_UNAVAILABLE', 'NOTIFICATION_RECIPIENT_FACILITY_ACCESS_REVOKED', 'SECURITY_RECIPIENT_UNAVAILABLE',
    'NOTIFICATION_EMAIL_MISSING']) {
    assert.equal(counts('DEAD_LETTER', code), false, `routine dead letter ${code} must not alert`);
  }
  // Lock contention keeps the row PENDING and it is sent on a later drain.
  for (const code of ['INVITATION_RECIPIENT_LOCK_UNAVAILABLE', 'SECURITY_RECIPIENT_LOCK_UNAVAILABLE', 'EMAIL_SUBMISSION_EXHAUSTED']) {
    assert.equal(counts('PENDING', code), false, `retrying ${code} must not alert`);
  }
  assert.equal(counts('QUARANTINED', 'EMAIL_RECIPIENT_LOCK_TIMEOUT'), true);
  assert.equal(counts('SENT', 'SENDGRID_INVITATION_SENDER_DISABLED'), false);
});

test('deploy and rollback gates report a stale scheduler without failing the monitor, whatever .env says', () => {
  const snapshot = monitorSource.match(/^# Snapshot the caller[\s\S]*?^if \[ -f "\$\{PROJECT_DIR\}\/\.env" \]; then[\s\S]*?^fi$/m)?.[0];
  const gate = monitorSource.match(/^# Deploy gates[\s\S]*?^fi$/m)?.[0];
  assert.ok(snapshot && gate, 'scheduler snapshot or gate block is missing from monitor.sh');
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-monitor-gate-'));
  const run = (callerEnv, envFile) => {
    fs.writeFileSync(path.join(projectDir, '.env'), envFile, { mode: 0o600 });
    const env = { ...process.env, ...callerEnv, HARNESS_PROJECT_DIR: projectDir };
    for (const name of ['MONITOR_EXPECTED_RELEASE_SHA', 'CHECK_RELEASE_IDENTITY']) {
      if (!(name in callerEnv)) delete env[name];
    }
    return spawnSync('bash', ['-c', `set -euo pipefail
PROJECT_DIR="$HARNESS_PROJECT_DIR"
source scripts/lib/load-env-file-without-eval.sh
stat() { case "$2" in '%u') id -u ;; '%a') echo 600 ;; esac; }
readiness_errors=0
log() { printf '%s\\n' "$1"; }
monitor_record_readiness_failure() { readiness_errors=$((readiness_errors + 1)); }
check_job_scheduler() { return 1; }
${snapshot}
${gate}
printf 'errors=%s identity=%s\\n' "$readiness_errors" "\${CHECK_RELEASE_IDENTITY:-unset}"`], { cwd: root, encoding: 'utf8', env });
  };

  try {
    // Cron: .env cannot turn the scheduler into log-only, yet keeps its own value for other checks.
    const cron = run({}, 'CHECK_RELEASE_IDENTITY=false\n');
    assert.equal(cron.status, 0, cron.stderr);
    assert.match(cron.stdout, /errors=1 identity=false/);
    assert.match(run({}, '').stdout, /errors=1/);

    // Rollback gate (identity false) stays log-only even when .env says true.
    const rollback = run({ CHECK_RELEASE_IDENTITY: 'false' }, 'CHECK_RELEASE_IDENTITY=true\n');
    assert.equal(rollback.status, 0, rollback.stderr);
    assert.match(rollback.stdout, /errors=0 identity=true/);
    assert.match(rollback.stdout, /reported only during deploy transition or rollback/);

    // Deploy gate (expected SHA) is log-only.
    const deploy = run({ MONITOR_EXPECTED_RELEASE_SHA: 'a'.repeat(40), CHECK_RELEASE_IDENTITY: 'true' }, '');
    assert.equal(deploy.status, 0, deploy.stderr);
    assert.match(deploy.stdout, /errors=0/);

    // .env may not forge the snapshot itself.
    const forged = run({}, 'MONITOR_SCHEDULER_LOG_ONLY=true\n');
    assert.notEqual(forged.status, 0);
    assert.match(forged.stderr, /may not override protected variable MONITOR_SCHEDULER_LOG_ONLY/);
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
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
