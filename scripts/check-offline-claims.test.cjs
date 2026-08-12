'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts', 'check-offline-claims.cjs');
const matrix = path.join(root, 'docs', 'specs', 'OFFLINE_SUPPORT_MATRIX_12AUG.md');

function run(args = []) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env },
  });
}

test('current broad web copy keeps the claims guard red until UI wording is narrowed', () => {
  const result = run();
  assert.notEqual(result.status, 0);
  assert.equal(result.stderr, '', `checker should emit machine-readable evidence: ${result.stderr}`);
  const evidence = JSON.parse(result.stdout);
  assert.equal(evidence.schema_version, 1);
  assert.equal(evidence.status, 'BLOCKED_UNVERIFIED_CLAIMS');
  assert.equal(evidence.matrix.web.mutation, 'NO');
  assert.equal(evidence.matrix.native_mobile.mutation, 'YES');
  assert.ok(evidence.findings.some((finding) => finding.code === 'UNVERIFIED_WEB_PUBLIC_CLAIM'));
  assert.ok(evidence.findings.some((finding) => finding.file.endsWith('frontend/src/i18n/locales/en.json')));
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
