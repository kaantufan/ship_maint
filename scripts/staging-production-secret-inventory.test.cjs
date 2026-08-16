#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const contract = require('./lib/staging-gate-contract.cjs');
const authority = require('./staging-credential-policy-authority.cjs');
const inventory = require('./staging-production-secret-inventory.cjs');

const SOURCE_SHA = 'c56f12001ba65c0189da423c6f8d3db9925529f7';
const CAPTURED_AT = '2026-08-16T10:00:00Z';
const NOW_MS = Date.parse(CAPTURED_AT);
const PYTHON = '/Library/Developer/CommandLineTools/usr/bin/python3';

function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function remoteValue(overrides = {}) {
  const value = {
    schemaVersion: 1,
    scope: inventory.INVENTORY_SCOPE,
    source: {
      sshAlias: inventory.SSH_ALIAS,
      hostIdentity: inventory.SSH_ENDPOINT,
      repositoryPath: inventory.REMOTE_REPOSITORY_PATH,
      environmentPath: inventory.REMOTE_ENVIRONMENT_PATH,
      deployedMarkerPath: `${inventory.REMOTE_STATE_DIRECTORIES[0]}/deployed-sha`,
    },
    release: { serverHead: SOURCE_SHA, deployedMarker: SOURCE_SHA },
    capturedAt: CAPTURED_AT,
    inventory: [
      { name: 'POSTGRES_PASSWORD', sha256: digest('production-postgres') },
      { name: 'JWT_SECRET', sha256: digest('production-jwt') },
      { name: 'SENTRY_DSN', sha256: digest('production-sentry-public-key') },
    ],
  };
  return Object.assign(value, overrides);
}

function remoteBytes(value = remoteValue()) {
  return contract.canonicalBytes(value);
}

function collect(value = remoteValue()) {
  return inventory.collectProductionSecretInventory(
    { expectedSourceSha: SOURCE_SHA },
    { remoteBytes: remoteBytes(value), nowMs: NOW_MS },
  );
}

function fakeBinding(file = inventory.SSH_PATH) {
  return Object.freeze({ path: file, bytes: Buffer.from('reviewed-ssh'), sha256: digest('reviewed-ssh') });
}

function runRemoteFixture(dotenvText) {
  const root = fs.realpathSync.native(fs.mkdtempSync(
    path.join(os.tmpdir(), 'neryth-production-inventory-'),
  ));
  fs.chmodSync(root, 0o700);
  const environmentPath = path.join(root, '.env');
  const stateDirectory = path.join(root, 'state');
  const repositoryPath = path.join(root, 'repository');
  const markerPath = path.join(stateDirectory, 'deployed-sha');
  const gitPath = path.join(root, 'git-fixture');
  fs.mkdirSync(stateDirectory, { mode: 0o700 });
  fs.mkdirSync(repositoryPath, { mode: 0o700 });
  fs.writeFileSync(environmentPath, dotenvText, { mode: 0o600 });
  fs.writeFileSync(markerPath, `${SOURCE_SHA}\n`, { mode: 0o600 });
  fs.writeFileSync(gitPath, `#!/bin/sh\nprintf '%s\\n' '${SOURCE_SHA}'\n`, { mode: 0o700 });
  const configuration = {
    scope: inventory.INVENTORY_SCOPE,
    sshAlias: inventory.SSH_ALIAS,
    sshEndpoint: inventory.SSH_ENDPOINT,
    repositoryPath,
    environmentPath,
    stateDirectories: [stateDirectory],
    gitPath,
    secretSpecs: [
      { name: 'JWT_SECRET', decoder: 'literal', minimumBytes: 32, required: true },
      { name: 'POSTGRES_PASSWORD_URL', decoder: 'percent', minimumBytes: 24, required: false },
    ],
  };
  const result = spawnSync(PYTHON, ['-'], {
    input: inventory.buildRemoteProgram(configuration),
    encoding: null,
    env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' },
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
    timeout: 10_000,
    maxBuffer: 128 * 1024,
  });
  return { root, result };
}

test('collector expands one sorted global forbidden digest set into all 25 canonical policy roles', () => {
  const result = collect();
  assert.equal(result.sourceIdentity, inventory.SOURCE_IDENTITY);
  assert.match(result.snapshotId, /^production-20260816T100000Z-[0-9a-f]{16}$/);
  assert.equal(result.capturedAt, CAPTURED_AT);
  assert.equal(result.policySha256, digest(result.policyBytes));
  assert.deepEqual(Object.keys(result.policy.roles), contract.CREDENTIAL_ROLE_KEYS);
  assert.equal(Object.keys(result.policy.roles).length, 25);

  const expected = remoteValue().inventory.map((entry) => entry.sha256).sort();
  for (const role of contract.CREDENTIAL_ROLE_KEYS) {
    assert.deepEqual(result.policy.roles[role], { active: expected, previous: [], overlap: [] });
  }
  assert.deepEqual(JSON.parse(result.policyBytes), result.policy);
  assert.equal(result.policyBytes.at(-1), 0x0a);
  assert.equal(result.sourceIdentity, authority.PRODUCTION_SOURCE_IDENTITY);
  assert.deepEqual(authority.parseCanonicalPolicyBytes(result.policyBytes).value, result.policy);
});

test('collector binds the exact production host route, server HEAD, deployed marker and fresh clock', () => {
  const wrongHost = remoteValue();
  wrongHost.source.hostIdentity = 'attacker@example.invalid';
  assert.throws(() => collect(wrongHost), /source identity is invalid/i);

  const wrongHead = remoteValue();
  wrongHead.release.serverHead = 'a'.repeat(40);
  assert.throws(() => collect(wrongHead), /HEAD and deployed marker/i);

  const wrongMarker = remoteValue();
  wrongMarker.release.deployedMarker = 'b'.repeat(40);
  assert.throws(() => collect(wrongMarker), /HEAD and deployed marker/i);

  assert.throws(() => inventory.validateRemoteInventory(
    remoteBytes(), SOURCE_SHA, NOW_MS + inventory.MAX_CAPTURE_AGE_MS + 1,
  ), /stale or future-dated/i);
  assert.throws(() => inventory.validateRemoteInventory(
    remoteBytes(), SOURCE_SHA, NOW_MS - inventory.MAX_FUTURE_SKEW_MS - 1,
  ), /stale or future-dated/i);
});

test('malformed, noncanonical, oversized, unallowlisted and duplicate inventory output fails closed', () => {
  assert.throws(() => inventory.validateRemoteInventory(
    Buffer.from('{not-json}\n'), SOURCE_SHA, NOW_MS,
  ), /JSON is invalid/i);
  assert.throws(() => inventory.validateRemoteInventory(
    Buffer.from(`${JSON.stringify(remoteValue(), null, 2)}\n`), SOURCE_SHA, NOW_MS,
  ), /not canonical/i);
  assert.throws(() => inventory.validateRemoteInventory(
    Buffer.alloc(64 * 1024 + 1, 0x61), SOURCE_SHA, NOW_MS,
  ), /outside the safe bound/i);

  const unallowlisted = remoteValue();
  unallowlisted.inventory[1] = { name: 'GITHUB_TOKEN', sha256: digest('forbidden') };
  assert.throws(() => collect(unallowlisted), /entry is invalid/i);

  const duplicate = remoteValue();
  duplicate.inventory[1] = { ...duplicate.inventory[0] };
  assert.throws(() => collect(duplicate), /order or uniqueness is invalid/i);
});

test('SSH invocation is exact, shell-free, environment-minimal, bounded and reattested', () => {
  const calls = [];
  let attestCount = 0;
  const result = inventory.runRemoteInventory({
    attestSshBinary(file) {
      assert.equal(file, inventory.SSH_PATH);
      return fakeBinding(file);
    },
    reattestBoundFile(binding) {
      assert.equal(binding.path, inventory.SSH_PATH);
      attestCount += 1;
    },
    runSsh(file, args, options) {
      calls.push({ file, args, options });
      return { error: undefined, status: 0, signal: null, stdout: remoteBytes(), stderr: Buffer.alloc(0) };
    },
  });
  assert.deepEqual(result, remoteBytes());
  assert.equal(attestCount, 2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, '/usr/bin/ssh');
  assert.deepEqual(calls[0].args, inventory.sshArguments());
  assert.equal(calls[0].args.at(-2), 'neryth');
  assert.equal(calls[0].options.shell, false);
  assert.equal(calls[0].options.timeout, 30_000);
  assert.equal(calls[0].options.maxBuffer, 72 * 1024);
  assert.deepEqual(calls[0].options.env, { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin', TZ: 'UTC' });
  assert.match(calls[0].options.input.toString('utf8'), /PRODUCTION_SECRET_INVENTORY_REMOTE_INVALID/);
});

test('SSH errors and raw leakage in stdout, stderr or error objects are rejected without reflection', () => {
  const rawSecret = 'RawProductionSecret-Aa91!'.repeat(3);
  const base = {
    attestSshBinary: () => fakeBinding(),
    reattestBoundFile() {},
  };
  const attempts = [
    new Error(rawSecret),
    { error: new Error(rawSecret), status: null, signal: null, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) },
    { error: undefined, status: 0, signal: null, stdout: remoteBytes(), stderr: Buffer.from(rawSecret) },
    { error: undefined, status: 0, signal: null, stdout: Buffer.concat([remoteBytes(), Buffer.from(rawSecret)]), stderr: Buffer.alloc(0) },
  ];
  for (const execution of attempts) {
    let thrown;
    try {
      inventory.runRemoteInventory({
        ...base,
        runSsh() {
          if (execution instanceof Error) throw execution;
          return execution;
        },
      });
    }
    catch (error) { thrown = error; }
    assert.ok(thrown instanceof Error);
    assert.doesNotMatch(thrown.message, new RegExp(rawSecret));
  }
});

test('remote parser decodes configured bytes without shell sourcing or expansion', (context) => {
  if (!fs.existsSync(PYTHON)) return context.skip('system Python is unavailable');
  const jwt = `Aq9!${digest('jwt-material')}`;
  const postgres = `Db7!${digest('postgres-material')}`;
  const fixture = runRemoteFixture([
    `JWT_SECRET="${jwt}"`,
    `POSTGRES_PASSWORD_URL=${encodeURIComponent(postgres)}`,
    '',
  ].join('\n'));
  assert.equal(fixture.result.status, 0, fixture.result.stderr.toString('utf8'));
  assert.equal(fixture.result.stderr.length, 0);
  const value = JSON.parse(fixture.result.stdout);
  assert.deepEqual(value.inventory, [
    { name: 'JWT_SECRET', sha256: digest(jwt) },
    { name: 'POSTGRES_PASSWORD_URL', sha256: digest(postgres) },
  ]);
  assert.equal(fixture.result.stdout.includes(Buffer.from(jwt)), false);
  assert.equal(fixture.result.stdout.includes(Buffer.from(postgres)), false);
});

test('remote parser rejects duplicate, empty, low-entropy, unallowlisted and expansion inputs generically', (context) => {
  if (!fs.existsSync(PYTHON)) return context.skip('system Python is unavailable');
  const strong = `Aq9!${digest('strong-material')}`;
  const sentinel = path.join(os.tmpdir(), `neryth-inventory-sentinel-${process.pid}`);
  const cases = [
    `JWT_SECRET=${strong}\nJWT_SECRET=${strong}\n`,
    'JWT_SECRET=\n',
    'JWT_SECRET=passwordpasswordpasswordpassword\n',
    `JWT_SECRET=${strong}\nGITHUB_TOKEN=${strong}\n`,
    `JWT_SECRET=$(touch ${sentinel})\n`,
    `JWT_SECRET=\${HOME}\n`,
    `export JWT_SECRET=${strong}\n`,
  ];
  for (const dotenv of cases) {
    const fixture = runRemoteFixture(dotenv);
    assert.notEqual(fixture.result.status, 0);
    assert.equal(fixture.result.stdout.length, 0);
    assert.equal(fixture.result.stderr.toString('utf8'), 'PRODUCTION_SECRET_INVENTORY_REMOTE_INVALID\n');
    assert.equal(fixture.result.stderr.includes(Buffer.from(strong)), false);
  }
  assert.equal(fs.existsSync(sentinel), false);
});

test('CLI accepts only the exact collect argv and emits a canonical authority input package', () => {
  let stdout;
  const result = inventory.runCli(['collect', SOURCE_SHA], {
    remoteBytes: remoteBytes(),
    nowMs: NOW_MS,
    writeStdout(bytes) { stdout = Buffer.from(bytes); },
  });
  assert.ok(stdout.equals(contract.canonicalBytes(JSON.parse(stdout))));
  const output = JSON.parse(stdout);
  assert.equal(output.sourceIdentity, inventory.SOURCE_IDENTITY);
  assert.equal(output.snapshotId, result.snapshotId);
  assert.equal(output.policySha256, result.policySha256);
  assert.deepEqual(output.policy, result.policy);
  assert.throws(() => inventory.runCli(['collect'], {}), /usage:/i);
  assert.throws(() => inventory.runCli(['collect', SOURCE_SHA, 'extra'], {}), /usage:/i);
  assert.throws(() => inventory.runCli(['verify', SOURCE_SHA], {}), /usage:/i);
});
