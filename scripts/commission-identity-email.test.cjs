const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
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

test('live provision of an operational role requires a personnel duty before network access', () => {
  for (const role of ['TECHNICIAN', 'manager']) {
    const result = spawnSync(process.execPath, [script, '--mode', 'live', '--phase', 'provision'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, COMMISSION_BASE_URL: 'https://commission.invalid', COMMISSION_MEMBER_ROLE: role, COMMISSION_MEMBER_RANK_ID: '' },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /COMMISSION_MEMBER_RANK_ID is required/);
  }
  const viewer = spawnSync(process.execPath, [script, '--mode', 'live', '--phase', 'provision'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, COMMISSION_BASE_URL: 'https://commission.invalid', COMMISSION_MEMBER_ROLE: 'VIEWER' },
  });
  assert.doesNotMatch(viewer.stderr, /COMMISSION_MEMBER_RANK_ID/);
});

test('live activate consumes a different Turnstile token for every login attempt', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-turnstile-live-'));
  const tokenFile = path.join(directory, 'tokens');
  const suppliedTokens = ['token-a-commission-12345', 'token-b-commission-12345', 'token-c-commission-12345'];
  fs.writeFileSync(tokenFile, `${suppliedTokens.join('\n')}\n`, { mode: 0o600 });
  const observedTokens = [];
  let verificationCalls = 0;
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { /* invalid body fails below */ }
      response.setHeader('content-type', 'application/json');
      const send = (status, payload, delay = 0) => setTimeout(() => {
        response.statusCode = status;
        response.end(JSON.stringify(payload));
      }, delay);
      if (request.url === '/api/health') {
        response.setHeader('set-cookie', 'csrf-token=test-csrf; Path=/; SameSite=Strict');
        send(200, { success: true });
      } else if (request.url === '/api/auth/verify-email') {
        verificationCalls += 1;
        send(verificationCalls === 1 ? 200 : 400, verificationCalls === 1
          ? { data: { setupToken: 'setup-token-secret' } }
          : { error: { code: 'TOKEN_REPLAY' } });
      } else if (request.url === '/api/auth/set-password') {
        send(200, { success: true });
      } else if (request.url === '/api/auth/login') {
        observedTokens.push(body.turnstileToken);
        const status = observedTokens.length === 2 ? 401 : 200;
        send(status, status === 200 ? { data: { accessToken: 'access-token-secret' } } : { error: { code: 'INVALID_CREDENTIALS' } });
      } else if (request.url === '/api/auth/change-password') {
        if (body.currentPassword === 'DeliberatelyWrong9') send(401, { error: { code: 'CURRENT_PASSWORD_INVALID' } });
        else if (body.currentPassword === body.newPassword) send(409, { error: { code: 'PASSWORD_REUSE_NOT_ALLOWED' } });
        else send(200, { success: true });
      } else if (request.url === '/api/auth/forgot-password') {
        send(200, { success: true }, 800);
      } else {
        send(404, { error: { code: 'NOT_FOUND' } });
      }
    });
  });

  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const child = spawn(process.execPath, [script, '--mode', 'live', '--phase', 'activate'], {
      cwd: root,
      env: {
        ...process.env,
        COMMISSION_BASE_URL: `http://127.0.0.1:${port}`,
        COMMISSION_ALLOW_HTTP_LOCALHOST: 'true',
        COMMISSION_TURNSTILE_TOKENS_FILE: tokenFile,
        COMMISSION_MEMBER_EMAIL: 'member@neryth.test',
        COMMISSION_ORGANIZATION: 'tenant-one',
        COMMISSION_INVITATION_TOKEN: 'invitation-token-secret',
        COMMISSION_MEMBER_INITIAL_PASSWORD: 'InitialPassword9',
        COMMISSION_MEMBER_CHANGED_PASSWORD: 'ChangedPassword9',
      },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const status = await new Promise((resolve) => child.on('close', resolve));
    assert.equal(status, 0, stderr);
    assert.equal(JSON.parse(stdout).status, 'passed');
    assert.deepEqual(observedTokens, suppliedTokens);
    assert.equal(new Set(observedTokens).size, 3);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
