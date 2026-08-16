#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const deploy = fs.readFileSync(path.join(root, 'scripts/deploy.sh'), 'utf8');
const functionStart = deploy.indexOf('reconcile_cron()');
const functionEnd = deploy.indexOf('\n}\n\nprune_unused_build_cache()', functionStart) + 2;
assert.ok(functionStart >= 0 && functionEnd > functionStart, 'reconcile_cron function must be extractable');
const reconcileCron = deploy.slice(functionStart, functionEnd);

function writeExecutable(file, body) {
  fs.writeFileSync(file, body, { mode: 0o755 });
}

function harness(t, { owner, timerState, bootstrap = false, crontab, crontabError = false }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-schedule-owner-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'project');
  const scripts = path.join(project, 'scripts');
  const bin = path.join(dir, 'bin');
  const crontabFile = path.join(dir, 'crontab');
  const systemctlLog = path.join(dir, 'systemctl.log');
  fs.mkdirSync(scripts, { recursive: true });
  fs.mkdirSync(bin);
  fs.writeFileSync(crontabFile, crontab);

  writeExecutable(path.join(bin, 'crontab'), `#!/bin/sh
set -eu
file=${JSON.stringify(crontabFile)}
if [ "\${1:-}" = -l ]; then
  if [ "\${HARNESS_CRONTAB_ERROR:-false}" = true ]; then echo 'permission denied' >&2; exit 2; fi
  cat "$file"
  exit 0
fi
[ "\${1:-}" = - ] || exit 2
cat > "$file"
`);
  writeExecutable(path.join(bin, 'systemctl'), `#!/bin/sh
set -eu
printf '%s\n' "$*" >> ${JSON.stringify(systemctlLog)}
case "\${HARNESS_TIMER_STATE:-none}:$*" in
  all-active:*) exit 0 ;;
  incomplete:*neryth-pitr-base.timer) exit 1 ;;
  incomplete:*) exit 0 ;;
  monitor-active:*neryth-monitor.timer) exit 0 ;;
  *) exit 1 ;;
esac
`);
  const runner = path.join(dir, 'run.sh');
  fs.writeFileSync(runner, `#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR=${JSON.stringify(scripts)}
PROJECT_DIR=${JSON.stringify(project)}
BOOTSTRAP_EMPTY_HOST=${bootstrap ? 'true' : 'false'}
NERYTH_SCHEDULE_OWNER=${JSON.stringify(owner)}
${reconcileCron}
reconcile_cron
`, { mode: 0o755 });
  const result = spawnSync('bash', [runner], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:/usr/bin:/bin`,
      HARNESS_TIMER_STATE: timerState,
      HARNESS_CRONTAB_ERROR: crontabError ? 'true' : 'false',
    },
  });
  return { result, crontabFile, systemctlLog, scripts };
}

test('systemd owner proves all timers before atomically retiring Neryth cron entries', (t) => {
  const seed = '/keep/this/job\n';
  const h = harness(t, {
    owner: 'systemd',
    timerState: 'all-active',
    crontab: `${seed}`,
  });
  const nerythCrons = `0 3 * * * ${h.scripts}/backup.sh >> /tmp/backup.log 2>&1\n*/5 * * * * ${h.scripts}/monitor.sh >/dev/null 2>&1\n`;
  fs.writeFileSync(h.crontabFile, `${seed}${nerythCrons}`);
  const rerun = spawnSync('bash', [path.join(path.dirname(h.crontabFile), 'run.sh')], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${path.join(path.dirname(h.crontabFile), 'bin')}:/usr/bin:/bin`, HARNESS_TIMER_STATE: 'all-active' },
  });
  assert.equal(rerun.status, 0, rerun.stderr || rerun.stdout);
  assert.equal(fs.readFileSync(h.crontabFile, 'utf8').trim(), seed.trim());
  assert.doesNotMatch(fs.readFileSync(h.crontabFile, 'utf8'), /backup\.sh|monitor\.sh/);
});

test('systemd owner also retires stale Neryth cron entries from an old checkout path', (t) => {
  const stale = '0 3 * * * /srv/neryth-old/scripts/backup.sh >> /var/log/neryth-backup.log 2>&1\n';
  const keep = '17 2 * * * /keep/unrelated\n';
  const h = harness(t, {
    owner: 'systemd',
    timerState: 'all-active',
    crontab: `${stale}${keep}`,
  });
  assert.equal(h.result.status, 0, h.result.stderr || h.result.stdout);
  assert.equal(fs.readFileSync(h.crontabFile, 'utf8').trim(), keep.trim());
  assert.doesNotMatch(fs.readFileSync(h.crontabFile, 'utf8'), /neryth-old/);
});

test('incomplete systemd ownership fails without deleting the working legacy cron', (t) => {
  const seed = '0 3 * * * /srv/neryth/scripts/backup.sh\n';
  const h = harness(t, { owner: 'systemd', timerState: 'incomplete', crontab: seed });
  assert.notEqual(h.result.status, 0);
  assert.match(h.result.stdout + h.result.stderr, /incomplete or inactive/);
  assert.equal(fs.readFileSync(h.crontabFile, 'utf8'), seed);
});

test('legacy cron owner refuses an already active systemd monitor timer', (t) => {
  const seed = '17 2 * * * /keep/unrelated\n';
  const h = harness(t, { owner: 'legacy-cron', timerState: 'monitor-active', crontab: seed });
  assert.notEqual(h.result.status, 0);
  assert.match(h.result.stdout + h.result.stderr, /Refusing mixed schedule ownership/);
  assert.equal(fs.readFileSync(h.crontabFile, 'utf8'), seed);
});

test('legacy cron owner installs the bounded six-hour backup schedule', (t) => {
  const h = harness(t, { owner: 'legacy-cron', timerState: 'none', crontab: '17 2 * * * /keep/unrelated\n' });
  assert.equal(h.result.status, 0, h.result.stderr || h.result.stdout);
  const installed = fs.readFileSync(h.crontabFile, 'utf8');
  assert.match(installed, new RegExp(`15 \\*/6 \\* \\* \\* ${h.scripts.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/backup\\.sh`));
  assert.match(installed, new RegExp(`\\*/5 \\* \\* \\* \\* ${h.scripts.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/monitor\\.sh`));
});

test('systemd owner fails closed when the existing crontab cannot be inventoried', (t) => {
  const seed = '0 3 * * * /srv/neryth/scripts/backup.sh\n';
  const h = harness(t, { owner: 'systemd', timerState: 'all-active', crontab: seed, crontabError: true });
  assert.notEqual(h.result.status, 0);
  assert.match(h.result.stdout + h.result.stderr, /ownership is unknown/);
  assert.equal(fs.readFileSync(h.crontabFile, 'utf8'), seed);
});
