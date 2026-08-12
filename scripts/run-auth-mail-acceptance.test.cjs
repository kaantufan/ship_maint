'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts', 'run-auth-mail-acceptance.sh');

function run(args = [], env = {}) {
  return spawnSync('bash', [script, ...args], {
    cwd: root,
    env: { ...process.env, ...env },
    encoding: 'utf8',
  });
}

function parseOutput(result) {
  assert.equal(result.stderr, '', `unexpected stderr: ${result.stderr}`);
  assert.notEqual(result.stdout.trim(), '', 'harness must emit machine-readable evidence');
  return JSON.parse(result.stdout);
}

test('static mode is fail-closed and reports every external acceptance dependency as skipped', () => {
  const result = run(['--mode', 'static']);
  assert.equal(result.status, 0, result.stderr);
  const evidence = parseOutput(result);
  assert.equal(evidence.schema_version, 1);
  assert.equal(evidence.status, 'PARTIAL_STATIC_ONLY');
  assert.equal(evidence.mode, 'static');
  assert.match(evidence.release_sha, /^[a-f0-9]{40}$/);
  assert.equal(evidence.external_writes, false);
  assert.equal(evidence.cleanup, 'NOT_RUN');
  assert.deepEqual(evidence.external, {
    database: 'SKIPPED_UNAVAILABLE',
    mail_provider: 'SKIPPED_UNAVAILABLE',
    browser: 'SKIPPED_UNAVAILABLE',
  });
  assert.deepEqual(
    evidence.events.map((event) => event.status),
    ['skipped', 'skipped', 'skipped'],
  );
});

test('expected SHA mismatch fails before any external action', () => {
  const result = run(['--mode', 'static'], { NERYTH_AUTH_MAIL_EXPECTED_SHA: '0'.repeat(40) });
  assert.notEqual(result.status, 0);
  assert.equal(result.stderr, '', `unexpected stderr: ${result.stderr}`);
  const evidence = JSON.parse(result.stdout);
  assert.equal(evidence.status, 'FAILED_GUARD');
  assert.equal(evidence.reason, 'EXPECTED_SHA_MISMATCH');
  assert.equal(evidence.external_writes, false);
});

test('live mode is refused unless an explicit external acceptance implementation is enabled', () => {
  const result = run(['--mode', 'live']);
  assert.notEqual(result.status, 0);
  assert.equal(result.stderr, '', `unexpected stderr: ${result.stderr}`);
  const evidence = JSON.parse(result.stdout);
  assert.equal(evidence.status, 'BLOCKED_EXTERNAL_PREREQUISITES');
  assert.equal(evidence.reason, 'LIVE_ACCEPTANCE_DISABLED');
  assert.equal(evidence.external_writes, false);
});

test('static evidence never contains credentials, tokens, or raw email addresses', () => {
  const secrets = {
    NERYTH_AUTH_MAIL_OWNER_PASSWORD: 'OwnerSecret-should-not-escape',
    NERYTH_AUTH_MAIL_INVITATION_TOKEN: 'invite-token-should-not-escape',
    NERYTH_AUTH_MAIL_RESET_TOKEN: 'reset-token-should-not-escape',
    NERYTH_AUTH_MAIL_MEMBER_EMAIL: 'member-secret@example.invalid',
  };
  const result = run(['--mode', 'static'], secrets);
  assert.equal(result.status, 0, result.stderr);
  for (const secret of Object.values(secrets)) assert.equal(result.stdout.includes(secret), false);
  assert.doesNotMatch(result.stdout, /Bearer\s|refreshToken|setupToken|csrf-token/i);
  assert.doesNotMatch(result.stdout, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
});

test('report mode only writes the approved report path with owner-only permissions', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-auth-mail-'));
  const reportPath = path.join(directory, 'phase-a-auth-mail.md');
  try {
    const result = run(['--mode', 'static', '--report', reportPath], {
      NERYTH_AUTH_MAIL_ALLOW_TEST_REPORT: '1',
    });
    assert.equal(result.status, 0, result.stderr);
    const evidence = parseOutput(result);
    const report = fs.readFileSync(reportPath, 'utf8');
    assert.match(report, /PARTIAL_STATIC_ONLY/);
    assert.match(report, new RegExp(evidence.release_sha));
    assert.equal(fs.statSync(reportPath).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('shell script is strict, executable, and does not contain destructive cleanup commands', () => {
  const mode = fs.statSync(script).mode;
  assert.notEqual(mode & 0o111, 0, 'acceptance harness must be executable');
  const source = fs.readFileSync(script, 'utf8');
  assert.match(source, /set -euo pipefail/);
  assert.doesNotMatch(source, /docker\s+(compose\s+)?down\b|git\s+(reset|clean)\b|rm\s+-rf\s+['"]?\//i);
});

test('bash syntax passes', () => {
  execFileSync('bash', ['-n', script], { cwd: root, stdio: 'pipe' });
});
