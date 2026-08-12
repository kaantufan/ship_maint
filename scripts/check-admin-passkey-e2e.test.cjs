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
  assert.match(spec, /E2E_PLATFORM_ADMIN_EMAIL/);
  assert.match(spec, /attestGuardedAuditRuntime/);
  assert.match(spec, /Register a passkey|enroll/i);
  assert.match(spec, /admin_refresh_token/);
  assert.match(spec, /\/api\/admin\/me/);
  assert.match(spec, /PASSWORD_WEBAUTHN/);
});

test('guarded runner wires the opt-in platform admin without provider access', () => {
  assert.match(runner, /E2E_ENABLE_ADMIN_PASSKEY=1/);
  assert.match(runner, /E2E_PLATFORM_ADMIN_EMAIL=/);
  assert.match(runner, /E2E_PLATFORM_ADMIN_PASSWORD=/);
  assert.match(runner, /APP_DOMAIN=localhost/);
  assert.match(runner, /ADMIN_WEBAUTHN_RP_ID=admin\.localhost/);
  assert.match(runner, /ADMIN_WEBAUTHN_ORIGIN="http:\/\/admin\.localhost:/);
  assert.match(runner, /E2E_ADMIN_BASE_URL="http:\/\/admin\.localhost:/);
  assert.match(spec, /E2E_ADMIN_BASE_URL/);
  assert.match(spec, /hostname !== 'admin\.localhost'/);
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
