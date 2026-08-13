'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const receipt = require('./mobile-release-receipt.cjs');
const boundaryModule = require('./check-mobile-protocol-boundary.cjs');
const boundary = boundaryModule.auditBoundary(root);
const expectedSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
const script = path.join(root, 'scripts/mobile-release-receipt.cjs');
const safeTemporaryRoot = fs.realpathSync(os.tmpdir());

function commandResults() {
  return receipt.COMMANDS.map((entry) => ({
    ...entry, status: 0, passed: entry.total, failed: 0, skipped: 0, cancelled: 0, todo: 0,
    suites: entry.suites || undefined, suite_failed: 0,
  }));
}

function validReceipt(sourceBoundary = boundary) {
  const mobileLock = sourceBoundary.client.entries.find((entry) => entry.path === 'mobile/package-lock.json');
  const sharedLock = sourceBoundary.shared.entries.find((entry) => entry.path === 'shared/package-lock.json');
  return {
    schema_version: 1, kind: 'mobile-release-receipt', status: 'BLOCKED_DEVICE', releaseAllowed: false,
    expected_sha: sourceBoundary.expected_sha, static_convergence: 'LOCAL_STATIC_CONVERGENCE_PASS',
    product: structuredClone(sourceBoundary.product), client: structuredClone(sourceBoundary.client),
    server: structuredClone(sourceBoundary.server), shared: structuredClone(sourceBoundary.shared),
    migrations: structuredClone(sourceBoundary.migrations),
    lockfile: { mobile: { path: mobileLock.path, sha256: mobileLock.sha256 }, shared: { path: sharedLock.path, sha256: sharedLock.sha256 } },
    node: { version: process.versions.node, family: '22.13.x' }, test_commands: commandResults(),
    external_gates: Object.fromEntries(['device', 'artifact', 'signing', 'store'].map((gate) => [gate, { status: 'BLOCKED_EXTERNAL_INPUT' }])),
  };
}

test('receipt binds immutable evidence and is never release-allowed', () => {
  const value = validReceipt();
  receipt.assertReceiptIntegrity(value, boundary);
  assert.equal(value.releaseAllowed, false);
});

test('receipt rejects wrong SHA before its clean-tree guard', () => {
  const result = spawnSync(process.execPath, [script, '--expected-sha', '0'.repeat(40), '--dry-run'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 2);
  const failed = JSON.parse(result.stdout);
  assert.equal(failed.releaseAllowed, false);
  assert.equal(failed.external_gates.device.status, 'BLOCKED_EXTERNAL_INPUT');
});

test('receipt rejects Node24, dirty input, unsafe lockfiles and symlink outputs', () => {
  assert.throws(() => receipt.assertNodeVersion('24.0.0'), /22\.13/);
  assert.throws(() => receipt.assertCleanStatus(' M mobile/src/api/client.ts\n'), /clean/);
  const temporary = fs.mkdtempSync(path.join(safeTemporaryRoot, 'neryth-receipt-'));
  try {
    assert.throws(() => receipt.lockfileEvidence(path.join(temporary, 'missing.json')), /ENOENT/);
    const target = path.join(temporary, 'target.json');
    fs.writeFileSync(target, '{}');
    const link = path.join(temporary, 'link.json');
    fs.symlinkSync(target, link);
    assert.throws(() => receipt.lockfileEvidence(link), /unsafe/);
    assert.throws(() => receipt.writeReceiptOutput(link, {}));
    const output = path.join(temporary, 'receipt.json');
    receipt.writeReceiptOutput(output, { ok: true });
    assert.equal(fs.statSync(output).mode & 0o777, 0o600);
    assert.throws(() => receipt.writeReceiptOutput(output, {}));
  } finally { fs.rmSync(temporary, { recursive: true, force: true }); }
});

test('receipt rejects a symlink in any output ancestor component', () => {
  const temporary = fs.mkdtempSync(path.join(safeTemporaryRoot, 'neryth-receipt-ancestor-'));
  try {
    const real = path.join(temporary, 'real');
    const subdirectory = path.join(real, 'sub');
    fs.mkdirSync(subdirectory, { recursive: true });
    const alias = path.join(temporary, 'alias');
    fs.symlinkSync(real, alias);

    assert.throws(
      () => receipt.writeReceiptOutput(path.join(alias, 'sub', 'receipt.json'), { ok: true }),
      /ancestor|unsafe/,
    );
    assert.equal(fs.existsSync(path.join(subdirectory, 'receipt.json')), false);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test('receipt rejects altered server/shared SHA and exact lock evidence', () => {
  for (const mutate of [
    (value) => { value.server.sha = '0'.repeat(40); },
    (value) => { value.shared.digest_sha256 = '0'.repeat(64); },
    (value) => { value.lockfile.mobile.sha256 = '0'.repeat(64); },
    (value) => { value.migrations.tree_sha = '0'.repeat(40); },
    (value) => { value.node.family = '24.x'; },
  ]) {
    const value = validReceipt();
    mutate(value);
    assert.throws(() => receipt.assertReceiptIntegrity(value, boundary));
  }
});

test('receipt rejects exit-zero malformed TAP and Jest evidence', () => {
  const unit = receipt.COMMANDS[2];
  const kernel = receipt.COMMANDS[3];
  const samples = [
    [unit, '# tests 2\n# pass 2\n# fail 0\n# cancelled 1\n# skipped 0\n# todo 0'],
    [unit, '# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 1'],
    [unit, '# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0'],
    [kernel, 'Test Suites: 13 passed, 13 total\nTests: 231 passed, 231 total'],
    [kernel, 'Test Suites: 14 passed, 14 total\nTests: 230 passed, 230 total'],
    [kernel, 'Test Suites: 1 failed, 13 passed, 14 total\nTests: 231 passed, 231 total'],
    [kernel, 'malformed output'],
  ];
  for (const [command, output] of samples) {
    const evidence = commandResults();
    const index = receipt.COMMANDS.indexOf(command);
    evidence[index] = { ...evidence[index], ...receipt.parseCommandEvidence(command, { status: 0, stdout: output, stderr: '' }) };
    assert.throws(() => receipt.assertTestEvidence(evidence), /failed, skipped, zero or incomplete/);
  }
});

test('receipt rejects runner mutation after tests in a committed fixture', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-receipt-fixture-'));
  try {
    fs.rmSync(fixture, { recursive: true, force: true });
    execFileSync('git', ['clone', '-q', root, fixture]);
    const fixtureSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fixture, encoding: 'utf8' }).trim();
    let calls = 0;
    assert.throws(() => receipt.buildReceipt({ root: fixture, expectedSha: fixtureSha, runner: (command) => {
      calls += 1;
      if (calls === receipt.COMMANDS.length) fs.appendFileSync(path.join(fixture, 'mobile/src/api/client.ts'), '\n// mutation\n');
      if (command.includes('test:unit')) return { status: 0, stdout: '# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0', stderr: '' };
      if (command.includes('test:contract')) return { status: 0, stdout: '# tests 68\n# pass 68\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0', stderr: '' };
      if (command.includes('test:kernel')) return { status: 0, stdout: 'Test Suites: 14 passed, 14 total\nTests: 231 passed, 231 total', stderr: '' };
      if (command.includes('test:component')) return { status: 0, stdout: 'Test Suites: 6 passed, 6 total\nTests: 55 passed, 55 total', stderr: '' };
      return { status: 0, stdout: JSON.stringify({ status: 'LOCAL_STATIC_CONVERGENCE_PASS' }), stderr: '' };
    } }), /clean committed worktree|changed during test execution/);
  } finally { fs.rmSync(fixture, { recursive: true, force: true }); }
});
