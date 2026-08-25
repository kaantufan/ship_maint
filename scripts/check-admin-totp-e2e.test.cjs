const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const specPath = path.join(root, 'tests/e2e/admin-totp-session.spec.ts');
const spec = fs.existsSync(specPath) ? fs.readFileSync(specPath, 'utf8') : '';
const runner = fs.readFileSync(path.join(root, 'scripts/run-guarded-predeploy-acceptance.sh'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'tests/e2e/release-suite-manifest.json'), 'utf8'));

test('admin authenticator journey derives a real RFC 6238 code from the guarded setup secret', () => {
  assert.match(spec, /createHmac\('sha1'/);
  assert.match(spec, /writeBigUInt64BE/);
  assert.match(spec, /periodSeconds/);
  assert.match(spec, /digits/);
  assert.match(spec, /recoveryCodes/);
  assert.match(spec, /toHaveLength\(16\)/);
});

test('journey enrolls TOTP, signs in with it, and proves the seven-day trusted-browser bypass', () => {
  assert.doesNotMatch(spec, /\btest(?:Info)?\.skip\s*\(/);
  assert.match(spec, /throw new Error\('Admin authenticator browser evidence/);
  assert.match(spec, /test\.setTimeout\(120_000\)/);
  assert.match(spec, /admin authenticator step timed out/);
  assert.match(spec, /E2E_PLATFORM_ADMIN_EMAIL/);
  assert.match(spec, /attestGuardedAuditRuntime/);
  assert.match(spec, /mfaSetupRequired/);
  assert.match(spec, /mfaRequired/);
  assert.match(spec, /rememberDevice/);
  assert.match(spec, /trustedDevice/);
  assert.match(spec, /PASSWORD_TOTP/);
});

test('guarded runner wires the opt-in platform admin without provider access', () => {
  assert.match(runner, /E2E_ENABLE_ADMIN_TOTP=1/);
  assert.doesNotMatch(runner, /E2E_ENABLE_ADMIN_PASSKEY=1/);
  assert.match(runner, /E2E_PLATFORM_ADMIN_EMAIL=/);
  assert.match(runner, /E2E_PLATFORM_ADMIN_PASSWORD=/);
  assert.match(runner, /E2E_BASE_URL="http:\/\/localhost:/);
});

test('release manifest requires the authenticator journey with no skip', () => {
  const groups = manifest.groups.filter((entry) => entry.repoRelativeFile === 'tests/e2e/admin-totp-session.spec.ts');
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((entry) => entry.phase).sort(), ['focused', 'full']);
  for (const group of groups) {
    assert.equal(group.expectedStatus, 'passed');
    assert.deepEqual(group.criticalTags, ['admin', 'auth', 'totp', 'trusted-device']);
  }
});

test('focused guarded phase executes the authenticator journey explicitly', () => {
  assert.match(runner, /run_playwright_phase focused[^\n]*tests\/e2e\/admin-totp-session\.spec\.ts/);
});
