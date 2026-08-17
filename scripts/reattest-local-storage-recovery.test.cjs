'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  inventory,
  reattestRecoveredLocalStorage,
} = require('./reattest-local-storage-recovery.cjs');

const roots = [];
const sourceSha = 'a'.repeat(40);
const sourceBucketSha256 = 'b'.repeat(64);
const recoveredKey = 'tenant-a/documents/recovered.pdf';
const recoveredBytes = Buffer.from('recovered evidence');

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function writeObject(root, key, bytes, mode = 0o600) {
  const filename = path.join(root, key);
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filename, bytes, { mode });
}

function fixture() {
  const base = fs.mkdtempSync('/private/tmp/neryth-local-recovery-');
  roots.push(base);
  const targetRoot = path.join(base, 'target');
  const sourceRoot = path.join(base, 'source');
  const stateRoot = path.join(base, 'state');
  for (const directory of [targetRoot, sourceRoot, stateRoot]) fs.mkdirSync(directory, { mode: 0o700 });
  writeObject(targetRoot, 'tenant-a/documents/original.pdf', Buffer.from('original'));
  const before = inventory(targetRoot, 1024);
  const receiptPath = path.join(stateRoot, 'app-storage-local-migration.json');
  fs.writeFileSync(receiptPath, `${JSON.stringify({
    schemaVersion: 1,
    sourceSha,
    sourceBucketSha256,
    ...before,
    completedAt: '2026-08-16T12:00:00.000Z',
  })}\n`, { mode: 0o600 });
  writeObject(targetRoot, recoveredKey, recoveredBytes);
  writeObject(sourceRoot, recoveredKey, recoveredBytes, 0o644);
  return { targetRoot, sourceRoot, stateRoot, receiptPath };
}

function input(dirs, overrides = {}) {
  return {
    ...dirs,
    sourceVolumeName: 'neryth_uploads',
    objectKey: recoveredKey,
    objectSha256: sha256(recoveredBytes),
    objectSize: recoveredBytes.length,
    budgetBytes: 1024,
    now: () => new Date('2026-08-17T00:00:00.000Z'),
    ...overrides,
  };
}

test.afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

test('reattests exactly one additive object against the preserved source volume', () => {
  const dirs = fixture();
  const priorBytes = fs.readFileSync(dirs.receiptPath);
  const result = reattestRecoveredLocalStorage(input(dirs));
  const receipt = JSON.parse(fs.readFileSync(dirs.receiptPath, 'utf8'));

  assert.equal(result.status, 'COMMITTED');
  assert.equal(result.recoveredObjects.length, 1);
  assert.equal(receipt.objectCount, 2);
  assert.equal(receipt.inventorySha256, result.newInventorySha256);
  const preserved = path.join(
    dirs.stateRoot,
    `app-storage-local-migration.${sha256(priorBytes).slice(0, 16)}.preserved.json`,
  );
  assert.deepEqual(fs.readFileSync(preserved), priorBytes);
  assert.equal(fs.statSync(preserved).mode & 0o777, 0o600);
  assert.equal(fs.statSync(dirs.receiptPath).mode & 0o777, 0o600);
});

test('is idempotent only when the committed recovery attestation matches', () => {
  const dirs = fixture();
  const first = reattestRecoveredLocalStorage(input(dirs));
  const second = reattestRecoveredLocalStorage(input(dirs, {
    now: () => new Date('2026-08-17T01:00:00.000Z'),
  }));
  assert.deepEqual(second, first);
});

test('rejects a non-additive inventory drift', () => {
  const dirs = fixture();
  fs.writeFileSync(path.join(dirs.targetRoot, 'tenant-a/documents/original.pdf'), 'tampered', { mode: 0o600 });
  assert.throws(() => reattestRecoveredLocalStorage(input(dirs)), /RECOVERY_IS_NOT_ADDITIVE/);
});

test('rejects source-volume byte drift and unsafe target permissions', () => {
  const sourceDrift = fixture();
  fs.writeFileSync(path.join(sourceDrift.sourceRoot, recoveredKey), 'wrong', { mode: 0o600 });
  assert.throws(
    () => reattestRecoveredLocalStorage(input(sourceDrift)),
    /RECOVERY_OBJECT_PROVENANCE_MISMATCH/,
  );

  const unsafeTarget = fixture();
  fs.chmodSync(path.join(unsafeTarget.targetRoot, recoveredKey), 0o644);
  assert.throws(() => reattestRecoveredLocalStorage(input(unsafeTarget)), /RECOVERY_OBJECT_UNSAFE/);
});

test('rejects traversal and an invalid expected object identity', () => {
  const dirs = fixture();
  assert.throws(
    () => reattestRecoveredLocalStorage(input(dirs, { objectKey: '../documents/recovered.pdf' })),
    /RECOVERY_OBJECT_KEY_INVALID/,
  );
  assert.throws(
    () => reattestRecoveredLocalStorage(input(dirs, { objectSha256: 'c'.repeat(64) })),
    /RECOVERY_OBJECT_PROVENANCE_MISMATCH/,
  );
});
