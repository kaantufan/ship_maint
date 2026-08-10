const assert = require('node:assert/strict');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts', 'commission-identity-email.mjs');
const currentSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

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

test('live mode rejects arbitrary HTTPS origins and direct IP literals before network access', () => {
  for (const origin of ['https://commission.invalid', 'https://186.240.150.172']) {
    const result = spawnSync(process.execPath, [script, '--mode', 'live', '--phase', 'provision'], {
      cwd: root, encoding: 'utf8', env: { ...process.env, COMMISSION_BASE_URL: origin },
    });
    assert.notEqual(result.status, 0, origin);
    assert.match(result.stderr, /origin must be exactly https:\/\/app\.neryth\.com/, origin);
  }
});

test('public live commissioning refuses app.neryth.com before network access without complete candidate bindings', () => {
  const result = spawnSync(process.execPath, [script, '--mode', 'live', '--phase', 'provision'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, COMMISSION_BASE_URL: 'https://app.neryth.com' },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /requires the complete pinned candidate transport binding/);
});

test('candidate commissioning rejects missing pairs and an unbound manifest before network access', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-commission-candidate-'));
  const manifest = path.join(directory, 'manifest.json');
  try {
    fs.writeFileSync(manifest, JSON.stringify({
      schemaVersion: 1, profile: 'server-switch-candidate-100vu', expectedSha: '0'.repeat(40),
      target: { origin: 'https://app.neryth.com', hostname: 'app.neryth.com', ip: '186.240.150.172' },
    }), { mode: 0o600 });
    const base = { ...process.env, COMMISSION_BASE_URL: 'https://app.neryth.com' };
    const missing = spawnSync(process.execPath, [script, '--mode', 'live', '--phase', 'provision'], {
      cwd: root, encoding: 'utf8', env: { ...base, COMMISSION_CANDIDATE_MANIFEST: manifest },
    });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /requires manifest, exact SHA, and origin attestation together/);
    const mismatched = spawnSync(process.execPath, [script, '--mode', 'live', '--phase', 'provision'], {
      cwd: root, encoding: 'utf8', env: {
        ...base, COMMISSION_CANDIDATE_MANIFEST: manifest,
        COMMISSION_CANDIDATE_EXPECTED_SHA: '0'.repeat(40),
        COMMISSION_CANDIDATE_ORIGIN_ATTESTATION: 'a'.repeat(43),
      },
    });
    assert.notEqual(mismatched.status, 0);
    assert.match(mismatched.stderr, /expected SHA must exactly match/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('candidate transport pins app SNI and rejects private source-style targets without TLS weakening', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-commission-candidate-target-'));
  const manifest = path.join(directory, 'manifest.json');
  try {
    fs.writeFileSync(manifest, JSON.stringify({
      schemaVersion: 1, profile: 'server-switch-candidate-100vu', expectedSha: currentSha,
      target: { origin: 'https://app.neryth.com', hostname: 'app.neryth.com', ip: '127.0.0.1' },
    }), { mode: 0o600 });
    const result = spawnSync(process.execPath, [script, '--mode', 'live', '--phase', 'provision'], {
      cwd: root, encoding: 'utf8', env: {
        ...process.env, COMMISSION_BASE_URL: 'https://app.neryth.com',
        COMMISSION_CANDIDATE_MANIFEST: manifest, COMMISSION_CANDIDATE_EXPECTED_SHA: currentSha,
        COMMISSION_CANDIDATE_ORIGIN_ATTESTATION: 'a'.repeat(43),
      },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /not bound to the exact app\.neryth\.com target/);
    const source = fs.readFileSync(script, 'utf8');
    assert.match(source, /servername: candidateTransport\.hostname/);
    assert.match(source, /rejectUnauthorized: true/);
    assert.match(source, /lookup: createPinnedCandidateLookup\(candidateTransport\.hostname, candidateTransport\.targetIp\)/);
    assert.match(source, /peer !== candidateTransport\.targetIp/);
    assert.match(source, /MAX_CANDIDATE_RESPONSE_BYTES = 1024 \* 1024/);
    assert.match(source, /responseBytes > MAX_CANDIDATE_RESPONSE_BYTES/);
    assert.match(source, /getSetCookie: \(\) => \(Array\.isArray\(setCookie\)/);
    assert.match(source, /get: \(name\) =>/);
    assert.doesNotMatch(source, /rejectUnauthorized:\s*false/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('candidate lookup satisfies scalar and all-address Node callback contracts', async () => {
  const helper = await import(pathToFileURL(path.join(root, 'scripts', 'lib', 'pinned-candidate-lookup.mjs')).href);
  const lookup = helper.createPinnedCandidateLookup('app.neryth.com', '186.240.150.172');

  const scalar = await new Promise((resolve, reject) => lookup('app.neryth.com', { all: false }, (error, address, family) => {
    if (error) reject(error);
    else resolve({ address, family });
  }));
  assert.deepEqual(scalar, { address: '186.240.150.172', family: 4 });

  const all = await new Promise((resolve, reject) => lookup('app.neryth.com', { all: true }, (error, addresses) => {
    if (error) reject(error);
    else resolve(addresses);
  }));
  assert.deepEqual(all, [{ address: '186.240.150.172', family: 4 }]);

  const drift = await new Promise((resolve) => lookup('attacker.invalid', { all: true }, (error) => resolve(error)));
  assert.match(drift.message, /hostname drifted/);
});

test('candidate commissioning refuses proxy routing before it can reach the pinned target', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-commission-candidate-proxy-'));
  const manifest = path.join(directory, 'manifest.json');
  try {
    fs.writeFileSync(manifest, JSON.stringify({
      schemaVersion: 1, profile: 'server-switch-candidate-100vu', expectedSha: currentSha,
      target: { origin: 'https://app.neryth.com', hostname: 'app.neryth.com', ip: '186.240.150.172' },
    }), { mode: 0o600 });
    const result = spawnSync(process.execPath, [script, '--mode', 'live', '--phase', 'provision'], {
      cwd: root, encoding: 'utf8', env: {
        ...process.env, COMMISSION_BASE_URL: 'https://app.neryth.com',
        COMMISSION_CANDIDATE_MANIFEST: manifest, COMMISSION_CANDIDATE_EXPECTED_SHA: currentSha,
        COMMISSION_CANDIDATE_ORIGIN_ATTESTATION: 'a'.repeat(43), HTTPS_PROXY: 'http://proxy.invalid:3128',
      },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /refuses proxy environment configuration/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('user login verifies Turnstile against its configured hostname and user-login action', () => {
  const authRoute = fs.readFileSync(path.join(root, 'backend', 'src', 'routes', 'auth.ts'), 'utf8');
  const turnstileService = fs.readFileSync(path.join(root, 'backend', 'src', 'services', 'turnstileService.ts'), 'utf8');
  assert.match(authRoute, /verifyTurnstile\(turnstileToken,\s*ipAddress,\s*'user-login'\)/);
  assert.match(turnstileService, /expectedHostnames\.includes\(data\.hostname\)/);
  assert.match(turnstileService, /data\.action !== configuredAction/);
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
        COMMISSION_BASE_URL: 'http://127.0.0.1:65534', COMMISSION_ALLOW_HTTP_LOCALHOST: 'true',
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
        COMMISSION_BASE_URL: 'http://127.0.0.1:65534', COMMISSION_ALLOW_HTTP_LOCALHOST: 'true',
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
    env: {
      ...process.env, COMMISSION_BASE_URL: 'http://127.0.0.1:65534', COMMISSION_ALLOW_HTTP_LOCALHOST: 'true',
    },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /requires every manual mail assertion to be pass/);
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
