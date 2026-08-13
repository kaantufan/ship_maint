#!/usr/bin/env node

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(new URL('../..', import.meta.url).pathname);
const scanner = join(root, 'scripts/mobile-security/scan-secrets.mjs');
const temporary = mkdtempSync(join(tmpdir(), 'neryth-secret-scan-test-'));

try {
  const initialized = spawnSync('git', ['init', '--quiet'], { cwd: temporary, encoding: 'utf8' });
  assert.equal(initialized.status, 0, initialized.stderr);
  writeFileSync(join(temporary, 'safe.txt'), 'synthetic fixture without credentials\n', { mode: 0o600 });
  let result = spawnSync('node', [scanner, temporary], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);

  const secret = ['sk', 'proj', 'hostilefixturevalue123456789'].join('-');
  writeFileSync(join(temporary, 'unexpected.txt'), `${secret}\n`, { mode: 0o600 });
  result = spawnSync('node', [scanner, temporary], { cwd: root, encoding: 'utf8' });
  assert.notEqual(result.status, 0, 'unexpected secret-shaped values must fail closed');
  assert.match(result.stderr, /unexpected\.txt: openai-key/u);
  assert.doesNotMatch(result.stderr, new RegExp(secret, 'u'), 'secret values must never be printed');

  rmSync(join(temporary, 'unexpected.txt'));
  const external = join(temporary, '..', `neryth-secret-target-${process.pid}.txt`);
  writeFileSync(external, `${secret}\n`, { mode: 0o600 });
  symlinkSync(external, join(temporary, 'external-link.txt'));
  result = spawnSync('node', [scanner, temporary], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);

  console.log('PASS: benign inventory passes; unexpected secret fails without disclosure; symlinks are not followed outside the repository');
} finally {
  rmSync(temporary, { recursive: true, force: true });
  rmSync(join(temporary, '..', `neryth-secret-target-${process.pid}.txt`), { force: true });
}
