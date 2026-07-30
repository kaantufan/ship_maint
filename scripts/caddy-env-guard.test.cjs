#!/usr/bin/env node

const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const guard = path.join(root, 'scripts/lib/caddy-env-guard.sh');
const safeToken = 'a'.repeat(40);
const baseEnvironment = {
  APP_DOMAIN: 'example.invalid',
  ACME_EMAIL: 'ops+deploy@example.invalid',
  DNS_PROVIDER: 'cloudflare',
  DNS_API_TOKEN: safeToken,
};
const probe = String.raw`
set -Eeuo pipefail
source "$1"
validate_and_export_caddy_env
printf 'APP_DOMAIN=%s\n' "$APP_DOMAIN"
printf 'ACME_EMAIL=%s\n' "$ACME_EMAIL"
printf 'DNS_PROVIDER=%s\n' "$DNS_PROVIDER"
printf 'DNS_API_TOKEN_SET=%s\n' "${'${DNS_API_TOKEN:+yes}'}"
`;

function runGuard(overrides = {}, omitted = []) {
  const environment = {
    PATH: process.env.PATH,
    ...baseEnvironment,
    ...overrides,
  };
  for (const name of omitted) delete environment[name];
  return spawnSync('bash', ['-c', probe, 'caddy-env-guard-test', guard], {
    cwd: root,
    encoding: 'utf8',
    env: environment,
  });
}

function assertRejected(name, value) {
  const result = runGuard({ [name]: value });
  const output = `${result.stdout}\n${result.stderr}`;
  assert.notEqual(result.status, 0, `${name} unexpectedly accepted ${JSON.stringify(value)}`);
  assert.match(output, new RegExp(`Invalid ${name}`));
  assert.doesNotMatch(output, new RegExp(safeToken));
  if (value) {
    assert.doesNotMatch(output, new RegExp(
      value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    ));
  }
}

test('accepts explicit safe values and never prints the token', () => {
  const result = runGuard();
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /APP_DOMAIN=example\.invalid/);
  assert.match(result.stdout, /ACME_EMAIL=ops\+deploy@example\.invalid/);
  assert.match(result.stdout, /DNS_PROVIDER=cloudflare/);
  assert.match(result.stdout, /DNS_API_TOKEN_SET=yes/);
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, new RegExp(safeToken));
});

test('exports explicit effective defaults for ACME email and DNS provider', () => {
  const result = runGuard({}, ['ACME_EMAIL', 'DNS_PROVIDER']);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /ACME_EMAIL=admin@example\.invalid/);
  assert.match(result.stdout, /DNS_PROVIDER=cloudflare/);
});

test('accepts a nonempty bounded token from the safe token alphabet', () => {
  const result = runGuard({ DNS_API_TOKEN: 'x' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, /DNS_API_TOKEN=x/);
});

test('requires APP_DOMAIN and DNS_API_TOKEN instead of relying on unsafe runtime fallbacks', async (t) => {
  for (const name of ['APP_DOMAIN', 'DNS_API_TOKEN']) {
    await t.test(name, () => {
      const result = runGuard({}, [name]);
      assert.notEqual(result.status, 0);
      assert.match(`${result.stdout}\n${result.stderr}`, new RegExp(`Invalid ${name}`));
      assert.doesNotMatch(`${result.stdout}\n${result.stderr}`, new RegExp(safeToken));
    });
  }
});

test('rejects newline, braces, and whitespace injection in every Caddy parse-time value', async (t) => {
  const cases = {
    APP_DOMAIN: [
      'example.invalid\nservers {',
      'example{invalid',
      'example .invalid',
    ],
    ACME_EMAIL: [
      'ops@example.invalid\nservers {',
      'ops{admin}@example.invalid',
      'ops @example.invalid',
    ],
    DNS_PROVIDER: [
      'cloudflare\nservers {',
      'cloud{flare',
      'cloud flare',
    ],
    DNS_API_TOKEN: [
      `${'a'.repeat(20)}\nservers {`,
      `${'a'.repeat(20)}{}`,
      `${'a'.repeat(20)} injection`,
    ],
  };

  for (const [name, values] of Object.entries(cases)) {
    for (const value of values) {
      await t.test(`${name}: ${JSON.stringify(value)}`, () => assertRejected(name, value));
    }
  }
});

test('rejects the exact multiline ACME H3 injection payload without echoing it', () => {
  assertRejected(
    'ACME_EMAIL',
    'ops@example.invalid\nservers {\n    protocols h1 h2 h3\n}',
  );
});

test('rejects unsafe domain, email, provider, and token semantics', async (t) => {
  const cases = [
    ['APP_DOMAIN', 'https://example.invalid'],
    ['APP_DOMAIN', '-edge.example.invalid'],
    ['APP_DOMAIN', 'edge..example.invalid'],
    ['APP_DOMAIN', 'UPPER.example.invalid'],
    ['ACME_EMAIL', 'not-an-email'],
    ['ACME_EMAIL', '.ops@example.invalid'],
    ['ACME_EMAIL', 'ops..deploy@example.invalid'],
    ['DNS_PROVIDER', 'none'],
    ['DNS_PROVIDER', 'Cloudflare'],
    ['DNS_API_TOKEN', ''],
    ['DNS_API_TOKEN', `${'a'.repeat(20)}/unsafe`],
    ['DNS_API_TOKEN', 'a'.repeat(257)],
  ];

  for (const [name, value] of cases) {
    await t.test(`${name}: ${JSON.stringify(value)}`, () => assertRejected(name, value));
  }
});
