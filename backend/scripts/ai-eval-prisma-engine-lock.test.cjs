#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const SCRIPT_ROOT = __dirname;
const LOCK_PATH = path.join(SCRIPT_ROOT, 'ai-eval-prisma-engine-lock.json');
const DOCKERFILE_PATH = path.join(SCRIPT_ROOT, 'ai-eval-runner.Dockerfile');
const ENGINE_COMMIT = '605197351a3c8bdd595af2d2a9bc3025bca48ea2';
const ENGINE_PLATFORM = 'linux-musl-arm64-openssl-3.0.x';

const EXPECTED_ARTIFACTS = Object.freeze([
  Object.freeze({
    name: 'libquery-engine',
    fileName: 'libquery_engine.so.node',
    compressedSha256: 'cddac785027f0cd45725c5eadc9e1d097a5be138a485db7875ed1c38965f2c1e',
    expandedSha256: '8d79d655cc9bb821bb6a889152fca44ac1fb347c0eb4cfc1e7065a2c0a2cd0db',
    compressedSize: 6941492,
    expandedSize: 14239560,
  }),
  Object.freeze({
    name: 'schema-engine',
    fileName: 'schema-engine',
    compressedSha256: '7d4c321b6d919e360ca05acd20dd99c7a95da11e9d9d3871e30725162f2b58d1',
    expandedSha256: '64e919c30f23e0a280064f38216b19b97ded94f04c1a9f87500f284166d2d325',
    compressedSize: 7589235,
    expandedSize: 18106056,
  }),
]);

test('Prisma native engines are independently pinned and generation is offline', () => {
  const lock = JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8'));
  assert.deepEqual(Object.keys(lock), [
    'schemaVersion', 'scope', 'prismaVersion', 'engineCommit', 'platform', 'artifacts',
  ]);
  assert.equal(lock.schemaVersion, 1);
  assert.equal(lock.scope, 'neryth-ai-eval-prisma-engines-v1');
  assert.equal(lock.prismaVersion, '5.22.0');
  assert.equal(lock.engineCommit, ENGINE_COMMIT);
  assert.equal(lock.platform, ENGINE_PLATFORM);
  assert.equal(lock.artifacts.length, EXPECTED_ARTIFACTS.length);

  const dockerfile = fs.readFileSync(DOCKERFILE_PATH, 'utf8');
  for (const [index, expected] of EXPECTED_ARTIFACTS.entries()) {
    const artifact = lock.artifacts[index];
    assert.deepEqual(Object.keys(artifact), [
      'name', 'fileName', 'url', 'compressedSha256', 'expandedSha256',
      'compressedSize', 'expandedSize',
    ]);
    assert.deepEqual(
      { ...artifact, url: undefined },
      { ...expected, url: undefined },
    );
    assert.equal(
      artifact.url,
      `https://binaries.prisma.sh/all_commits/${ENGINE_COMMIT}/${ENGINE_PLATFORM}/${expected.fileName}.gz`,
    );
    assert.match(
      dockerfile,
      new RegExp(`ADD --checksum=sha256:${expected.compressedSha256} ${artifact.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
    );
    assert.match(dockerfile, new RegExp(`${expected.expandedSha256}\\s+.*${expected.fileName}`));
  }

  assert.match(
    dockerfile,
    /RUN --network=none[\s\S]*PRISMA_QUERY_ENGINE_LIBRARY=[^\s]+[\s\S]*PRISMA_SCHEMA_ENGINE_BINARY=[^\s]+[\s\S]*npm --prefix backend run db:generate/u,
  );
  assert.doesNotMatch(
    dockerfile,
    /PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING|PRISMA_ENGINES_MIRROR|PRISMA_BINARIES_MIRROR/u,
  );

  const contract = require('./ai-eval-runner-contract.cjs');
  assert.ok(contract.RUNNER_SOURCE_FILES.includes('backend/scripts/ai-eval-prisma-engine-lock.json'));
});
