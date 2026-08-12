const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts', 'verify-custom-domain-staging.sh');

test('custom-domain staging launcher is syntactically valid and dry-run is read-only', () => {
  execFileSync('bash', ['-n', script], { cwd: root });
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const output = execFileSync('bash', [script, '--domain', 'tenant.example.com', '--expected-sha', sha, '--dry-run'], { cwd: root, encoding: 'utf8' });
  assert.match(output, /CUSTOM_DOMAIN_STAGING_DRY_RUN/);
  assert.match(fs.readFileSync(script, 'utf8'), /STAGING_EXTERNAL_GATE_REQUIRED/);
  assert.doesNotMatch(fs.readFileSync(script, 'utf8'), /deploy\.sh|cloudflare|sendgrid|provider publish/i);
});

test('non-loopback target and execute without explicit disposable gate fail closed', () => {
  const result = require('node:child_process').spawnSync('bash', [script, '--domain', 'tenant.example.com', '--execute'], {
    cwd: root,
    env: { ...process.env, CUSTOM_DOMAIN_STAGING_BASE_URL: 'https://example.com', CUSTOM_DOMAIN_STAGING_ENABLE: '1' },
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /loopback/i);
});
