const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts', 'commission-identity-email.mjs');

test('fixture evidence covers the complete identity and email commissioning contract', () => {
  const output = execFileSync(process.execPath, [script, '--mode', 'fixtures'], { cwd: root, encoding: 'utf8' });
  const evidence = JSON.parse(output);
  assert.equal(evidence.schema_version, 1);
  assert.equal(evidence.status, 'passed');
  assert.match(evidence.release_sha, /^[a-f0-9]{40}$/);
  assert.deepEqual(evidence.redacted_domains, ['neryth.test']);
  const names = new Set(evidence.events.map((event) => event.name));
  for (const required of [
    'registration_disabled', 'tenant_access_create', 'legacy_personnel_create_rejected',
    'login', 'email_verification', 'verification_replay_rejected', 'password_reuse_rejected',
    'password_changed', 'forgot_password_non_enumerating', 'password_reset', 'reset_replay_rejected',
  ]) assert.equal(names.has(required), true, required);
  for (const event of evidence.events) assert.match(event.event_hash, /^[a-f0-9]{64}$/);
  assert.match(fs.readFileSync(script, 'utf8'), /minDurationMs: 780/);
});

test('evidence never includes supplied passwords, tokens, full addresses, or auth headers', () => {
  const secrets = {
    COMMISSION_ADMIN_PASSWORD: 'AdminSecret9347',
    COMMISSION_MEMBER_INITIAL_PASSWORD: 'MemberSecret9347',
    COMMISSION_INVITATION_TOKEN: 'invitation-token-secret',
    COMMISSION_RESET_TOKEN: 'reset-token-secret',
  };
  const output = execFileSync(process.execPath, [script, '--mode', 'fixtures'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, ...secrets },
  });
  for (const value of Object.values(secrets)) assert.equal(output.includes(value), false);
  assert.doesNotMatch(output, /Bearer\s|refreshToken|setupToken|csrf-token|operator@neryth\.test/i);
});

test('evidence output is owner-only and refuses overwrite', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-commission-'));
  const evidencePath = path.join(directory, 'evidence.json');
  try {
    execFileSync(process.execPath, [script, '--mode', 'fixtures', '--output', evidencePath], { cwd: root });
    assert.equal(fs.statSync(evidencePath).mode & 0o777, 0o600);
    const second = spawnSync(process.execPath, [script, '--mode', 'fixtures', '--output', evidencePath], {
      cwd: root, encoding: 'utf8',
    });
    assert.notEqual(second.status, 0);
    assert.match(second.stderr, /Refusing to overwrite/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('live mode refuses insecure non-local origins before network access', () => {
  const result = spawnSync(process.execPath, [script, '--mode', 'live', '--phase', 'provision'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, COMMISSION_BASE_URL: 'http://example.com' },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /requires HTTPS/);
});

test('required manual delivery assertions fail closed while still producing evidence', () => {
  const result = spawnSync(process.execPath, [script, '--mode', 'fixtures'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, COMMISSION_REQUIRE_MANUAL_ASSERTIONS: 'true' },
  });
  assert.equal(result.status, 1);
  const evidence = JSON.parse(result.stdout);
  assert.equal(evidence.status, 'failed');
  assert.equal(evidence.manual_assertions.inbox, 'pending');
});

test('live mode requires an owner-only batch of unique single-use Turnstile tokens', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-turnstile-'));
  const tokenFile = path.join(directory, 'tokens');
  try {
    fs.writeFileSync(tokenFile, `${'a'.repeat(24)}\n${'a'.repeat(24)}\n`, { mode: 0o600 });
    const duplicate = spawnSync(process.execPath, [script, '--mode', 'live', '--phase', 'provision'], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        COMMISSION_BASE_URL: 'https://commission.invalid',
        COMMISSION_TURNSTILE_TOKENS_FILE: tokenFile,
      },
    });
    assert.notEqual(duplicate.status, 0);
    assert.match(duplicate.stderr, /unique single-use tokens/);

    const reusable = spawnSync(process.execPath, [script, '--mode', 'live', '--phase', 'provision'], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        COMMISSION_BASE_URL: 'https://commission.invalid',
        COMMISSION_TURNSTILE_TOKEN: 'reusable-token-must-be-rejected',
        COMMISSION_TURNSTILE_TOKENS_FILE: tokenFile,
      },
    });
    assert.notEqual(reusable.status, 0);
    assert.match(reusable.stderr, /refuses the reusable/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('live reset fails before network access unless every manual mail assertion is required and passed', () => {
  const result = spawnSync(process.execPath, [script, '--mode', 'live', '--phase', 'reset'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, COMMISSION_BASE_URL: 'https://commission.invalid' },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /requires every manual mail assertion to be pass/);
});
