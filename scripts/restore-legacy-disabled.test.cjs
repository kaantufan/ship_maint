#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const script = path.join(__dirname, 'restore.sh');

test('legacy restore entrypoint is a non-destructive permanent tombstone', () => {
  const source = fs.readFileSync(script, 'utf8');
  assert.doesNotMatch(source, /docker\s+compose|pg_restore|tar\s+x|source\s+.*\.env/);
  assert.match(source, /permanently retired/);
  assert.match(source, /server-switch-db-transfer\.sh --restore-target/);

  const result = spawnSync('bash', [script, 'db_attacker.dump', 'uploads_attacker.tar.gz'], {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin' },
  });
  assert.equal(result.status, 78, result.stdout + result.stderr);
  assert.match(result.stderr, /no data was changed/);
  assert.match(result.stderr, /Signed fenced target restore/);
});

test('legacy restore help is safe and points only to non-destructive retrieval or fenced restore', () => {
  const result = spawnSync('bash', [script, '--help'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Artifact retrieval only/);
  assert.match(result.stdout, /Signed fenced target restore/);
  assert.doesNotMatch(result.stdout, /Continue\?\s*\(y\/N\)/);
});
