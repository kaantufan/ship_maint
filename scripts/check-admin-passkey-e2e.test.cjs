const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const spec = fs.readFileSync(path.join(root, 'tests/e2e/admin-passkey-session.spec.ts'), 'utf8');
const runner = fs.readFileSync(path.join(root, 'scripts/run-guarded-predeploy-acceptance.sh'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'tests/e2e/release-suite-manifest.json'), 'utf8'));

test('admin passkey journey uses a real Chromium virtual authenticator', () => {
  assert.match(spec, /WebAuthn\.enable/);
  assert.match(spec, /WebAuthn\.addVirtualAuthenticator/);
  assert.match(spec, /protocol:\s*'ctap2'/);
  assert.match(spec, /hasUserVerification:\s*true/);
  assert.match(spec, /automaticPresenceSimulation:\s*true/);
});

test('journey enrolls, logs out, signs in with the passkey and proves bootstrap', () => {
  assert.doesNotMatch(spec, /\btest(?:Info)?\.skip\s*\(/);
  assert.match(spec, /throw new Error\('Admin passkey browser evidence/);
  assert.match(spec, /test\.setTimeout\(90_000\)/);
  assert.match(spec, /admin passkey step timed out/);
  assert.match(spec, /receive recovery me bootstrap/);
  assert.match(spec, /receive recovery passkey inventory/);
  assert.match(spec, /receive recovery session inventory/);
  assert.match(spec, /E2E_PLATFORM_ADMIN_EMAIL/);
  assert.match(spec, /attestGuardedAuditRuntime/);
  assert.match(spec, /register\(\?: a\)\? passkey/);
  assert.match(spec, /admin_refresh_token/);
  assert.match(spec, /\/api\/admin\/me/);
  assert.match(spec, /PASSWORD_WEBAUTHN/);
});

test('guarded runner wires the opt-in platform admin without provider access', () => {
  assert.match(runner, /E2E_ENABLE_ADMIN_PASSKEY=1/);
  assert.match(runner, /E2E_PLATFORM_ADMIN_EMAIL=/);
  assert.match(runner, /E2E_PLATFORM_ADMIN_PASSWORD=/);
  assert.match(runner, /ADMIN_WEBAUTHN_RP_ID=localhost/);
  assert.match(runner, /ADMIN_WEBAUTHN_ORIGIN="http:\/\/localhost:/);
  assert.match(runner, /E2E_BASE_URL="http:\/\/localhost:/);
});

test('release manifest requires the passkey journey with no skip', () => {
  const group = manifest.groups.find((entry) => entry.repoRelativeFile === 'tests/e2e/admin-passkey-session.spec.ts');
  assert.ok(group);
  assert.equal(group.phase, 'focused');
  assert.equal(group.expectedStatus, 'passed');
  assert.deepEqual(group.criticalTags, ['admin', 'auth', 'webauthn']);
});

test('focused guarded phase executes the passkey journey explicitly', () => {
  assert.match(runner, /run_playwright_phase focused[^\n]*tests\/e2e\/admin-passkey-session\.spec\.ts/);
});
