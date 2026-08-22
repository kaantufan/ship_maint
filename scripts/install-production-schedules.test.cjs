const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts', 'install-production-schedules.sh');
const source = fs.readFileSync(script, 'utf8');

function writeMarker(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value)}\n`, { mode: 0o600 });
}

test('schedule installer is explicit, transactional, and covers RPO/monitor jobs', () => {
  for (const required of [
    '--dry-run', '--apply', 'systemd-analyze verify', 'systemctl enable --now',
    'neryth-monitor.timer', '*:0/5', 'neryth-wal-archive.timer', '*-*-* *:05:00 UTC',
    'neryth-backup.timer', '*-*-* 00:30:00 UTC', 'neryth-pitr-base.timer',
    'neryth-pitr-local.timer', '*-*-* 23:30:00 UTC', 'pitr-local-rotate.sh --rotate',
    'COMMITTED=false', 'INSTALL_ATTEMPTED=false', '.was-enabled', '.was-active',
    'disable --now', 'daemon-reload', 'ALERT_EMAIL_REQUIRED',
    'canonical per-user state path', 'validate_commissioning_evidence',
    'last-monitor-success.json', 'last-alert-delivery-test.json',
  ]) assert.match(source, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(source, /(?:PASSWORD|SECRET|TOKEN)=\S+/);
});

test('schedule dry-run validates a complete project without host mutation', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-schedules-'));
  try {
    fs.mkdirSync(path.join(project, 'scripts'));
    for (const name of ['monitor.sh', 'backup.sh', 'wal-archive.sh', 'pitr-local-rotate.sh', 'pitr-base-backup.sh']) {
      fs.writeFileSync(path.join(project, 'scripts', name), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    }
    fs.writeFileSync(path.join(project, 'docker-compose.prod.yml'), 'services: {}\n');
    fs.writeFileSync(path.join(project, '.env'), [
      'NODE_ENV=production',
      'ALERT_EMAIL_REQUIRED=true',
      'SENTRY_CRON_MONITOR_REQUIRED=true',
      'INDEPENDENT_UPTIME_REQUIRED=true',
      '',
    ].join('\n'), { mode: 0o600 });
    spawnSync('git', ['init', '-q'], { cwd: project });
    spawnSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: project });
    spawnSync('git', ['config', 'user.name', 'Neryth Test'], { cwd: project });
    spawnSync('git', ['add', '.'], { cwd: project });
    spawnSync('git', ['commit', '-qm', 'fixture'], { cwd: project });
    const sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: project, encoding: 'utf8' }).stdout.trim();
    const state = path.join(project, 'state');
    fs.mkdirSync(state, { mode: 0o700 });
    fs.writeFileSync(path.join(state, 'deployed-sha'), `${sha}\n`, { mode: 0o600 });
    writeMarker(path.join(state, 'release-image-digests.json'), { sha });
    const completed_epoch = Math.floor(Date.now() / 1000);
    writeMarker(path.join(state, 'last-backup.json'), { completed_epoch, offsite_committed: true });
    writeMarker(path.join(state, 'last-wal-archive.json'), { completed_epoch });
    writeMarker(path.join(state, 'last-pitr-local.json'), { completed_epoch });
    writeMarker(path.join(state, 'last-pitr-base.json'), { completed_epoch });
    writeMarker(path.join(state, 'last-monitor-success.json'), { completed_epoch, status: 'passed', sha });
    writeMarker(path.join(state, 'last-alert-delivery-test.json'), {
      completed_epoch, status: 'passed', channel_delivery: 'operator-confirmed', sha, receipt_sha256: 'a'.repeat(64),
    });
    const result = spawnSync('bash', [script, '--dry-run', '--project-dir', project,
      '--run-as', 'nerythdeploy', '--state-dir', state], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /DRY RUN/);
    assert.doesNotMatch(result.stdout, /systemctl/);
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('schedule dry-run fails closed when commissioning evidence is absent', () => {
  const result = spawnSync('bash', [script, '--dry-run', '--project-dir', root,
    '--run-as', 'nerythdeploy', '--state-dir', '/tmp/neryth-missing-schedule-evidence'], {
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
});

test('schedule installer rejects unsafe project paths before mutation', () => {
  const result = spawnSync('bash', [script, '--dry-run', '--project-dir', '/tmp/../etc', '--run-as', 'nerythdeploy'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /safe path/);
});
