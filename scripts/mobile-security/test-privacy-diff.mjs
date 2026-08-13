#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(new URL('../..', import.meta.url).pathname);
const script = join(root, 'scripts/mobile-security/privacy-diff.sh');
const expectedPath = join(root, 'docs/mobile-v1/privacy/PrivacyInfo.expected.xcprivacy');
const temporary = mkdtempSync(join(tmpdir(), 'neryth-privacy-diff-test-'));
const requireFromMobile = createRequire(join(root, 'mobile/package.json'));
const plistModule = requireFromMobile('@expo/plist');
const plist = plistModule.default ?? plistModule;
const expected = plist.parse(readFileSync(expectedPath, 'utf8'));

try {
  const identicalPath = join(temporary, 'identical.xcprivacy');
  writeFileSync(identicalPath, plist.build(expected), { mode: 0o600 });
  let result = spawnSync('bash', [script, expectedPath, identicalPath], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);

  const driftPath = join(temporary, 'tracking-drift.xcprivacy');
  writeFileSync(driftPath, plist.build({ ...expected, NSPrivacyTracking: true }), { mode: 0o600 });
  result = spawnSync('bash', [script, expectedPath, driftPath], { cwd: root, encoding: 'utf8' });
  assert.notEqual(result.status, 0, 'tracking drift must fail closed');
  assert.match(result.stderr, /native privacy manifest differs/u);

  const emptyExpectedPath = join(temporary, 'empty-expected.xcprivacy');
  writeFileSync(emptyExpectedPath, plist.build({ ...expected, NSPrivacyCollectedDataTypes: [] }), { mode: 0o600 });
  result = spawnSync('bash', [script, emptyExpectedPath, identicalPath], { cwd: root, encoding: 'utf8' });
  assert.notEqual(result.status, 0, 'an empty reviewed inventory must fail closed');
  assert.match(result.stderr, /expected manifest must declare a non-empty collected-data inventory/u);

  console.log('PASS: canonical-equivalent manifests pass; tracking drift and empty reviewed inventory fail closed');
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
