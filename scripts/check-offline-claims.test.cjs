'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts', 'check-offline-claims.cjs');
const matrix = path.join(root, 'docs', 'specs', 'OFFLINE_SUPPORT_MATRIX_12AUG.md');
const { isBroadOfflineUpdateClaim } = require('./check-offline-claims.cjs');

function run(args = []) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env },
  });
}

test('current neutral update copy keeps the static offline boundary green', () => {
  const result = run();
  assert.equal(result.status, 0, result.stdout);
  assert.equal(result.stderr, '', `checker should emit machine-readable evidence: ${result.stderr}`);
  const evidence = JSON.parse(result.stdout);
  assert.equal(evidence.schema_version, 1);
  assert.equal(evidence.status, 'PASS_STATIC_GUARDS');
  assert.equal(evidence.matrix.web.mutation, 'NO');
  assert.equal(evidence.matrix.native_mobile.mutation, 'YES');
  assert.equal(evidence.findings.length, 0);
});

test('matrix source declares the seven supported capabilities and the hard web/native mutation boundary', () => {
  const source = fs.readFileSync(matrix, 'utf8');
  for (const capability of [
    'App shell/start',
    'Last authorized read snapshot',
    'Local form draft',
    'Work-order/checklist mutation offline',
    'Photo/evidence offline',
    'Conflict resolution',
    'Background sync',
  ]) assert.match(source, new RegExp(`\\| ${capability.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\|`));
  assert.match(source, /Work-order\/checklist mutation offline \| No \([^\n]*ONLINE_REQUIRED[^\n]*\) \| Yes \|/);
});

test('multilingual broad offline update claims remain blocked while neutral update copy is allowed', () => {
  for (const broadClaim of [
    'The app can also work without internet.',
    'Uygulama internet olmadan da çalışabilir.',
    'Die App funktioniert auch ohne Internet.',
    '此应用在没有互联网时也可使用。',
  ]) assert.equal(isBroadOfflineUpdateClaim(broadClaim), true, broadClaim);
  assert.equal(isBroadOfflineUpdateClaim('Install this update to use the latest version.'), false);
});

test('checker output is secret-free and identifies warnings separately from blocking web claims', () => {
  const result = run();
  const evidence = JSON.parse(result.stdout);
  assert.doesNotMatch(result.stdout, /Bearer\s|refreshToken|setupToken|csrf-token/i);
  assert.doesNotMatch(result.stdout, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  assert.ok(Array.isArray(evidence.warnings));
  assert.ok(evidence.warnings.some((warning) => warning.code === 'NATIVE_ENCRYPTION_UNVERIFIED'));
  assert.ok(evidence.warnings.some((warning) => warning.code === 'NATIVE_CONFLICT_PROTOCOL_UNVERIFIED'));
  assert.equal(evidence.external_runtime, 'NOT_RUN');
});

test('checker fails closed when the matrix or source root is missing', () => {
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'neryth-offline-claims-'));
  try {
    const result = run(['--root', directory]);
    assert.notEqual(result.status, 0);
    assert.equal(result.stderr, '');
    const evidence = JSON.parse(result.stdout);
    assert.equal(evidence.status, 'FAILED_GUARD');
    assert.equal(evidence.reason, 'SOURCE_READ_FAILED');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
