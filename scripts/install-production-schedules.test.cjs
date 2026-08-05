const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts', 'install-production-schedules.sh');
const source = fs.readFileSync(script, 'utf8');

test('schedule installer is explicit, transactional, and covers RPO/monitor jobs', () => {
  for (const required of [
    '--dry-run', '--apply', 'systemd-analyze verify', 'systemctl enable --now',
    'neryth-monitor.timer', '*:0/5', 'neryth-wal-archive.timer', '*-*-* *:05:00 UTC',
    'neryth-backup.timer', '*-*-* 00:30:00 UTC', 'neryth-pitr-base.timer',
    'COMMITTED=false', 'INSTALL_ATTEMPTED=false', '.was-enabled', '.was-active',
    'disable --now', 'daemon-reload', 'ALERT_EMAIL_REQUIRED',
    'canonical per-user state path',
  ]) assert.match(source, new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(source, /(?:PASSWORD|SECRET|TOKEN)=\S+/);
});

test('schedule dry-run validates a complete project without host mutation', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-schedules-'));
  try {
    fs.mkdirSync(path.join(project, 'scripts'));
    for (const name of ['monitor.sh', 'backup.sh', 'wal-archive.sh', 'pitr-base-backup.sh']) {
      fs.writeFileSync(path.join(project, 'scripts', name), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    }
    fs.writeFileSync(path.join(project, 'docker-compose.prod.yml'), 'services: {}\n');
    const result = spawnSync('bash', [script, '--dry-run', '--project-dir', project, '--run-as', 'nerythdeploy'], {
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /DRY RUN/);
    assert.doesNotMatch(result.stdout, /systemctl/);
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
});

test('schedule installer rejects unsafe project paths before mutation', () => {
  const result = spawnSync('bash', [script, '--dry-run', '--project-dir', '/tmp/../etc', '--run-as', 'nerythdeploy'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /safe path/);
});
