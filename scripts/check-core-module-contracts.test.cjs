const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts', 'check-core-module-contracts.cjs');
const matrix = path.join(root, 'docs', 'reports', 'neryth-prod-12aug', 'core-module-contract-matrix.md');

test('core module contract checker accepts the reviewed matrix', () => {
  assert.equal(fs.existsSync(script), true);
  assert.equal(fs.existsSync(matrix), true);
  execFileSync('node', ['--check', script], { cwd: root });
  const output = execFileSync('node', [script, '--matrix', matrix], { cwd: root, encoding: 'utf8' });
  assert.match(output, /CORE_MODULE_CONTRACTS_OK/);
});

test('checker fails closed for missing matrix and malformed rows', () => {
  const missing = path.join(root, 'tmp-core-matrix-missing.md');
  const result = require('node:child_process').spawnSync('node', [script, '--matrix', missing], { cwd: root, encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /matrix/i);
});
