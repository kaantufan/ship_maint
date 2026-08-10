import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  assertCleanRepository,
  captureSourceInventory,
  createReceipt,
  finalizeScopeVerification,
  validateReceipt,
  verifySourceInventory,
  writePostgresRaceSummary,
} from './evidence-receipt.mjs';

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(value) { return crypto.createHash('sha256').update(value).digest('hex'); }

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-receipt-'));
  fs.chmodSync(root, 0o700);
  const metadata = path.join(root, 'run-metadata.json');
  const commit = 'b'.repeat(40);
  const tree = 'c'.repeat(40);
  const pgImage = `sha256:${'1'.repeat(64)}`;
  const redisImage = `sha256:${'2'.repeat(64)}`;
  const manifest = path.join(root, 'manifest.json');
  const config = path.join(root, 'config.json');
  fs.writeFileSync(manifest, '{"schemaVersion":1}\n', { mode: 0o600 });
  fs.writeFileSync(config, '{"schemaVersion":1}\n', { mode: 0o600 });
  const sourceIdentity = { commit, tree, pgImage, redisImage, files: [] };
  const sourceSha256 = sha256(canonical(sourceIdentity));
  fs.writeFileSync(path.join(root, 'source-inventory.json'), JSON.stringify({
    schemaVersion: 1, ...sourceIdentity, sourceSha256,
  }), { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'postgres-race.json'), JSON.stringify({
    schemaVersion: 1, passed: 2, total: 2, failed: 0, status: 'PASS',
  }), { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'scope-before.json'), '{"decoy":"unchanged"}\n', { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'scope-after.json'), '{"decoy":"unchanged"}\n', { mode: 0o600 });
  fs.writeFileSync(path.join(root, 'verification.json'), JSON.stringify({
    isolation: { unchangedScopeDigest: 'PASS' },
  }), { mode: 0o600 });
  fs.writeFileSync(metadata, JSON.stringify({
    runNonce: 'a'.repeat(32), status: 'PASS', primaryPhase: 'complete', cleanupPhase: 'complete',
    commit, tree, sourceSha256,
    manifestSha256: sha256(fs.readFileSync(manifest)), configSha256: sha256(fs.readFileSync(config)),
    scopeDigestSha256: sha256(fs.readFileSync(path.join(root, 'scope-before.json'))),
    pgImage, redisImage, sourceVerified: true,
    redactionValidated: true, postgresRace: { passed: 2, total: 2, failed: 0 },
    cleanupStatuses: { process: 0, container: 0, inventory: 0, runRoot: 0 },
  }), { mode: 0o600 });
  return { root, metadata, receipt: path.join(root, 'receipt.json') };
}

test('canonical receipt binds all artifacts and exact source commit', () => {
  const state = fixture();
  try {
    createReceipt(state.metadata, state.root, state.receipt);
    assert.equal(validateReceipt(state.receipt, state.root, 'b'.repeat(40), true).status, 'PASS');
    fs.appendFileSync(path.join(state.root, 'verification.json'), 'tampered');
    assert.throws(() => validateReceipt(state.receipt, state.root, 'b'.repeat(40), true), /hashes/);
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('receipt refuses PASS without exact PostgreSQL 2/2 and rejects a dirty metadata mutation', () => {
  const state = fixture();
  try {
    const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
    metadata.postgresRace = { passed: 1, total: 2, failed: 1 };
    fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /release contract|authoritative exact 2\/2/);
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('receipt can never claim PASS for any owned cleanup failure class', () => {
  for (const cleanupKey of ['process', 'container', 'inventory', 'runRoot']) {
    const state = fixture();
    try {
      const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
      metadata.cleanupStatuses[cleanupKey] = 1;
      fs.writeFileSync(state.metadata, JSON.stringify(metadata));
      assert.throws(() => createReceipt(state.metadata, state.root, state.receipt), /release contract/);
      assert.equal(fs.existsSync(state.receipt), false);
    } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
  }
});

test('self-hashed FAILED receipt preserves primary and cleanup diagnosis before PostgreSQL proof', () => {
  const state = fixture();
  try {
    fs.rmSync(path.join(state.root, 'postgres-race.json'));
    const metadata = JSON.parse(fs.readFileSync(state.metadata, 'utf8'));
    metadata.status = 'FAILED';
    metadata.primaryPhase = 'runtime-ready';
    metadata.cleanupPhase = 'complete';
    metadata.postgresRace = { passed: 0, total: 0, failed: 1 };
    fs.writeFileSync(state.metadata, JSON.stringify(metadata));
    createReceipt(state.metadata, state.root, state.receipt);
    const receipt = validateReceipt(state.receipt, state.root, 'b'.repeat(40));
    assert.equal(receipt.status, 'FAILED');
    assert.equal(receipt.primaryPhase, 'runtime-ready');
    assert.equal(receipt.cleanupPhase, 'complete');
    assert.throws(() => validateReceipt(state.receipt, state.root, 'b'.repeat(40), true), /not PASS/);
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('PostgreSQL summary accepts exactly 2/2 and fails closed otherwise', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-pg-receipt-'));
  try {
    const input = path.join(root, 'vitest.json');
    fs.writeFileSync(input, JSON.stringify({ success: true, numTotalTests: 2, numPassedTests: 2, numFailedTests: 0 }));
    const output = path.join(root, 'summary.json');
    assert.equal(writePostgresRaceSummary(input, output).passed, 2);
    const failed = path.join(root, 'failed.json');
    fs.writeFileSync(failed, JSON.stringify({ success: true, numTotalTests: 1, numPassedTests: 1, numFailedTests: 0 }));
    assert.throws(() => writePostgresRaceSummary(failed, path.join(root, 'bad.json')), /exactly 2\/2/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('scope verification finalizes exactly once after the runner proof', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-scope-finalize-'));
  try {
    const file = path.join(root, 'verification.json');
    fs.writeFileSync(file, JSON.stringify({ isolation: { unchangedScopeDigest: 'PENDING_RUNNER' } }), { mode: 0o600 });
    assert.equal(finalizeScopeVerification(file).isolation.unchangedScopeDigest, 'PASS');
    assert.throws(() => finalizeScopeVerification(file), /not pending/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('source inventory refuses a dirty tree and detects committed source mutation', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-source-receipt-'));
  const sourceFiles = [
    'backend/package.json', 'backend/prisma/mobile-e2e-fixture.ts',
    'backend/src/__tests__/integration/mobile-push-revocation.postgres.test.ts',
    'backend/src/__tests__/mobileE2eFixtureContract.test.ts',
    'backend/src/services/mobileAttachmentRuntime.ts', 'backend/src/services/mobileAttachmentRuntime.test.ts',
    'backend/src/services/mobileAttachmentService.ts', 'backend/src/services/mobileE2eAttachmentProvider.ts',
    'backend/src/services/mobileE2eAttachmentProvider.test.ts', 'scripts/mobile-e2e/test.sh',
  ];
  try {
    for (const relativePath of sourceFiles) {
      const absolute = path.join(root, relativePath);
      fs.mkdirSync(path.dirname(absolute), { recursive: true });
      fs.writeFileSync(absolute, `${relativePath}\n`);
    }
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['-c', 'user.name=Neryth E2E', '-c', 'user.email=e2e@neryth.test', 'commit', '-qm', 'fixture'], { cwd: root });
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    const tree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: root, encoding: 'utf8' }).trim();
    const inventory = `${root}.inventory.json`;
    captureSourceInventory({
      repository: root, output: inventory, commit, tree,
      pgImage: `sha256:${'1'.repeat(64)}`, redisImage: `sha256:${'2'.repeat(64)}`,
    });
    fs.appendFileSync(path.join(root, sourceFiles[0]), 'mutation\n');
    assert.throws(() => assertCleanRepository(root), /clean committed worktree/);
    assert.throws(() => verifySourceInventory({
      repository: root, inventory, commit, tree,
      pgImage: `sha256:${'1'.repeat(64)}`, redisImage: `sha256:${'2'.repeat(64)}`,
    }), /clean committed worktree/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(`${root}.inventory.json`, { force: true });
  }
});
