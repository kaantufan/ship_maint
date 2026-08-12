const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('auth mail Playwright acceptance is a guarded, non-inert lifecycle', () => {
  const source = read('tests/e2e/auth-mail-lifecycle.spec.ts');
  assert.doesNotMatch(source, /requireLiveAcceptance|LIVE_ACCEPTANCE_NOT_INSTALLED|PARTIAL_STATIC_ONLY/);
  assert.doesNotMatch(source, /\btest(?:Info)?\.skip\s*\(/);
  assert.match(source, /throw new Error\('Auth\/mail browser evidence/);
  assert.match(source, /requireGuardedAuditEnvironment/);
  assert.match(source, /attestGuardedAuditRuntime/);
  assert.match(source, /E2E_AUTH_MAIL_FIXTURE_PATH/);
  for (const route of [
    '/api/auth/verify-email',
    '/api/auth/set-password',
    '/api/auth/login',
    '/api/auth/select-workspace',
    '/api/auth/forgot-password',
    '/api/auth/reset-password',
    '/api/auth/change-password',
  ]) assert.match(source, new RegExp(route.replaceAll('/', '\\/')));
});

test('auth mail deactivation exercises the PATCH tenant-access state contract', () => {
  const source = read('tests/e2e/auth-mail-lifecycle.spec.ts');
  assert.match(source, /async function browserPatch<[^]*?method: 'PATCH'/);
  assert.match(
    source,
    /const disabled = await browserPatch\(page, `\/api\/tenant-access\/\$\{authFixture\.invited\.userId\}\/state`,/,
  );
  assert.doesNotMatch(
    source,
    /const disabled = await browserPost\(page, `\/api\/tenant-access\/\$\{authFixture\.invited\.userId\}\/state`,/,
  );
  assert.match(
    source,
    /async function browserGet<[^]*?credentials: 'omit'/,
    'explicit bearer probes must not inherit a browser login cookie',
  );
  assert.match(
    source,
    /expect\(current\.body\.data\?\.id\)\.toBe\(authFixture\.invited\.userId\)/,
    'the pre-deactivation probe must attest the bearer owner',
  );
});

test('guarded runner owns the auth fixture path and enables the browser gate', () => {
  const source = read('scripts/run-guarded-predeploy-acceptance.sh');
  assert.match(source, /E2E_ENABLE_AUTH_MAIL=1/);
  assert.match(source, /E2E_AUTH_MAIL_FIXTURE_PATH="\$FIXTURE_MANIFEST_PATH"/);
  assert.match(source, /EMAIL_FROM="Neryth Release Rehearsal <rehearsal@neryth\.test>"/);
  assert.match(source, /fixture_command create \| tail -1 > "\$FIXTURE_MANIFEST_PATH"/);
});

test('sensitive auth endpoints isolate counters without opening an alias bypass', () => {
  const source = read('backend/src/index.ts');
  assert.match(source, /const createSensitiveAuthLimiter = \(\) => rateLimit\(\{[\s\S]*?max: 5,/);

  const endpoints = ['forgot-password', 'reset-password', 'verify-email', 'set-password'];
  const limiterNames = endpoints.map((endpoint) => {
    const legacy = source.match(new RegExp(
      `app\\.use\\('/api/auth/${endpoint}', ([A-Za-z][A-Za-z0-9]*)\\);`,
    ));
    const canonical = source.match(new RegExp(
      `app\\.use\\('/api/v1/auth/${endpoint}', ([A-Za-z][A-Za-z0-9]*)\\);`,
    ));
    assert.ok(legacy, `missing legacy limiter for ${endpoint}`);
    assert.ok(canonical, `missing canonical limiter for ${endpoint}`);
    assert.equal(
      legacy[1],
      canonical[1],
      `${endpoint} aliases must share one counter`,
    );
    return legacy[1];
  });

  assert.equal(
    new Set(limiterNames).size,
    endpoints.length,
    'unrelated sensitive auth lifecycles must not consume each other\'s quota',
  );
});

test('release manifest binds every auth mail browser assertion', () => {
  const manifest = JSON.parse(read('tests/e2e/release-suite-manifest.json'));
  const group = manifest.groups.find((candidate) => (
    candidate.phase === 'full'
    && candidate.runner === 'playwright'
    && candidate.repoRelativeFile === 'tests/e2e/auth-mail-lifecycle.spec.ts'
  ));
  assert.ok(group, 'missing auth-mail full Playwright group');
  assert.equal(group.expectedStatus, 'passed');
  assert.deepEqual(group.criticalTags, ['tenant', 'auth', 'provider']);
  assert.equal(group.fullTitlePaths.length, 6);
});

test('disposable fixture produces one-use auth intents without logging bearer values', () => {
  const source = read('backend/prisma/user-testing-fixture.ts');
  assert.match(source, /authMail/);
  assert.match(source, /buildInvitationToken/);
  assert.match(source, /queueInvitationIntent/);
  assert.match(source, /prepareSecurityAction/);
  assert.match(source, /queuePasswordResetSecurityEvent/);
  assert.doesNotMatch(source, /console\.log\([^\n]*(invitationToken|resetToken)/);
});
