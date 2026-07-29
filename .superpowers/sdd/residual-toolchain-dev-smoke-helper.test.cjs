const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const helper = path.join(__dirname, 'run-residual-toolchain-dev-smoke.sh');
const source = fs.readFileSync(helper, 'utf8');

test('disposable smoke helper has valid Bash syntax', () => {
  execFileSync('/bin/bash', ['-n', helper], { stdio: 'pipe' });
});

test('disposable smoke helper installs cleanup before every mutation', () => {
  const cleanupTrap = source.indexOf('trap cleanup EXIT');
  assert.ok(cleanupTrap > 0);
  for (const mutation of [
    'mktemp -d',
    'docker volume create',
    'docker run --detach',
    ': > "${EVIDENCE_TMP}"',
  ]) {
    assert.ok(source.indexOf(mutation) > cleanupTrap, `${mutation} precedes cleanup trap`);
  }
});

test('disposable smoke helper is loopback-only and rejects shared environment loading', () => {
  assert.match(source, /--publish "127\.0\.0\.1::5432"/);
  assert.match(source, /--label "com\.neryth\.purpose=residual-toolchain-smoke"/);
  assert.match(source, /HEALTH_BASE_URL="http:\/\/127\.0\.0\.1:/);
  assert.match(source, /backend\/\.env exists; refusing/);
  assert.ok((source.match(/\benv -i\b/g) || []).length >= 2);
  assert.doesNotMatch(source, /(?:^|\s)(?:source|\.)\s+[^)]/m);
});

test('disposable smoke helper has no broad Docker or process cleanup', () => {
  assert.doesNotMatch(source, /docker\s+(?:system|container|volume|network|image)\s+prune/);
  assert.doesNotMatch(source, /docker\s+rm\s+--force\s+(?!"\$\{CONTAINER_NAME\}")/);
  assert.doesNotMatch(source, /docker\s+volume\s+rm\s+(?!"\$\{VOLUME_NAME\}")/);
  assert.match(source, /kill -TERM "-\$\{WATCHER_PID\}"/);
  assert.match(source, /process_group_absent/);
});

test('disposable smoke helper enforces unique database identities and migration count', () => {
  assert.match(source, /DB_USER="neryth_toolchain_smoke_/);
  assert.match(source, /DB_NAME="neryth_toolchain_smoke_/);
  assert.match(source, /DB_SCHEMA="public"/);
  assert.match(source, /expected 43 successful disposable migrations/);
  assert.doesNotMatch(source, /migrate resolve|schema_compatibility_bridge/);
  assert.match(source, /\/api\/health\/live/);
  assert.match(source, /\/api\/health"/);
});
