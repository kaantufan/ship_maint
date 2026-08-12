const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(root, 'scripts/check-mobile-integration-map.cjs');
const map = path.join(root, 'docs/reports/neryth-prod-12aug/mobile-commit-integration-map.md');

test('mobile integration map is immutable-SHA and dependency ordered', () => {
  execFileSync('node', ['--check', script], { cwd: root });
  const output = execFileSync('node', [script, '--map', map], { cwd: root, encoding: 'utf8' });
  assert.match(output, /MOBILE_INTEGRATION_MAP_OK/);
});

test('map checker refuses wholesale merge instructions', () => {
  const content = fs.readFileSync(map, 'utf8');
  assert.doesNotMatch(content, /git\s+merge\s+codex\/mobile-app-v1/i);
  assert.match(content, /cherry-pick|selected commit/i);
});
