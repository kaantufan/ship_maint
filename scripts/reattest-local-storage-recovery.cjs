#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MAX_OBJECTS = 10_000;
const MAX_RECEIPT_BYTES = 16 * 1024;
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const SHA1 = /^[0-9a-f]{40}$/;

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function fsyncDirectory(directory) {
  const descriptor = fs.openSync(directory, fs.constants.O_RDONLY);
  try {
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

function currentUid() {
  return typeof process.getuid === 'function' ? process.getuid() : -1;
}

function assertSafeDirectory(directory) {
  const resolved = path.resolve(directory);
  const stat = fs.lstatSync(resolved);
  if (
    fs.realpathSync(resolved) !== resolved
    || !stat.isDirectory()
    || stat.isSymbolicLink()
    || stat.uid !== currentUid()
    || (stat.mode & 0o022) !== 0
  ) throw new Error('RECOVERY_DIRECTORY_UNSAFE');
}

function assertObjectKey(key) {
  const segments = key.split('/');
  if (segments.length !== 3 || segments.some((segment) => !SAFE_SEGMENT.test(segment))) {
    throw new Error('RECOVERY_OBJECT_KEY_INVALID');
  }
  return segments;
}

function readBoundFile(filename, maxBytes = MAX_RECEIPT_BYTES) {
  const noFollow = fs.constants.O_NOFOLLOW ?? 0;
  const descriptor = fs.openSync(filename, fs.constants.O_RDONLY | noFollow);
  try {
    const before = fs.fstatSync(descriptor);
    if (
      !before.isFile()
      || before.nlink !== 1
      || before.uid !== currentUid()
      || (before.mode & 0o077) !== 0
      || before.size < 2
      || before.size > maxBytes
    ) throw new Error('RECOVERY_FILE_UNSAFE');
    const bytes = Buffer.alloc(before.size);
    const bytesRead = fs.readSync(descriptor, bytes, 0, bytes.length, 0);
    const after = fs.fstatSync(descriptor);
    if (
      bytesRead !== bytes.length
      || after.ino !== before.ino
      || after.size !== before.size
      || after.mtimeMs !== before.mtimeMs
      || after.ctimeMs !== before.ctimeMs
    ) throw new Error('RECOVERY_FILE_CHANGED_DURING_READ');
    return { bytes, stat: before };
  } finally {
    fs.closeSync(descriptor);
  }
}

function assertMigrationReceipt(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('RECOVERY_MIGRATION_RECEIPT_INVALID');
  }
  const keys = [
    'schemaVersion',
    'sourceSha',
    'sourceBucketSha256',
    'objectCount',
    'totalBytes',
    'inventorySha256',
    'completedAt',
  ];
  if (
    Object.keys(value).join(',') !== keys.join(',')
    || value.schemaVersion !== 1
    || typeof value.sourceSha !== 'string'
    || !SHA1.test(value.sourceSha)
    || typeof value.sourceBucketSha256 !== 'string'
    || !SHA256.test(value.sourceBucketSha256)
    || !Number.isSafeInteger(value.objectCount)
    || value.objectCount < 0
    || value.objectCount > MAX_OBJECTS
    || !Number.isSafeInteger(value.totalBytes)
    || value.totalBytes < 0
    || typeof value.inventorySha256 !== 'string'
    || !SHA256.test(value.inventorySha256)
    || typeof value.completedAt !== 'string'
    || !Number.isFinite(Date.parse(value.completedAt))
  ) throw new Error('RECOVERY_MIGRATION_RECEIPT_INVALID');
  return value;
}

function readMigrationReceipt(receiptPath) {
  const { bytes, stat } = readBoundFile(receiptPath, 4096);
  return {
    bytes,
    stat,
    receipt: assertMigrationReceipt(JSON.parse(bytes.toString('utf8'))),
  };
}

function hashOpenFile(descriptor, expectedSize) {
  const hash = crypto.createHash('sha256');
  const buffer = Buffer.alloc(64 * 1024);
  let offset = 0;
  while (offset < expectedSize) {
    const bytesRead = fs.readSync(
      descriptor,
      buffer,
      0,
      Math.min(buffer.length, expectedSize - offset),
      offset,
    );
    if (bytesRead < 1) throw new Error('RECOVERY_OBJECT_CHANGED_DURING_READ');
    hash.update(buffer.subarray(0, bytesRead));
    offset += bytesRead;
  }
  return hash.digest('hex');
}

function inspectObject(root, key, requireOwnerOnly) {
  const segments = assertObjectKey(key);
  let cursor = path.resolve(root);
  assertSafeDirectory(cursor);
  for (const segment of segments.slice(0, 2)) {
    cursor = path.join(cursor, segment);
    assertSafeDirectory(cursor);
  }
  const objectPath = path.join(cursor, segments[2]);
  const noFollow = fs.constants.O_NOFOLLOW ?? 0;
  const descriptor = fs.openSync(objectPath, fs.constants.O_RDONLY | noFollow);
  try {
    const before = fs.fstatSync(descriptor);
    if (
      !before.isFile()
      || before.nlink !== 1
      || before.uid !== currentUid()
      || (before.mode & (requireOwnerOnly ? 0o077 : 0o022)) !== 0
    ) throw new Error('RECOVERY_OBJECT_UNSAFE');
    const objectSha256 = hashOpenFile(descriptor, before.size);
    const after = fs.fstatSync(descriptor);
    if (
      after.ino !== before.ino
      || after.size !== before.size
      || after.mtimeMs !== before.mtimeMs
      || after.ctimeMs !== before.ctimeMs
    ) throw new Error('RECOVERY_OBJECT_CHANGED_DURING_READ');
    return { key, sha256: objectSha256, size: before.size };
  } finally {
    fs.closeSync(descriptor);
  }
}

function inventory(root, budgetBytes, excludedKeys = new Set()) {
  if (!Number.isSafeInteger(budgetBytes) || budgetBytes < 1) {
    throw new Error('RECOVERY_BUDGET_INVALID');
  }
  assertSafeDirectory(root);
  const objects = [];
  let totalBytes = 0;
  for (const tenantId of fs.readdirSync(root).sort()) {
    if (!SAFE_SEGMENT.test(tenantId)) throw new Error('RECOVERY_INVENTORY_INVALID');
    const tenantPath = path.join(root, tenantId);
    assertSafeDirectory(tenantPath);
    for (const category of fs.readdirSync(tenantPath).sort()) {
      if (!SAFE_SEGMENT.test(category)) throw new Error('RECOVERY_INVENTORY_INVALID');
      const categoryPath = path.join(tenantPath, category);
      assertSafeDirectory(categoryPath);
      for (const filename of fs.readdirSync(categoryPath).sort()) {
        if (!SAFE_SEGMENT.test(filename)) throw new Error('RECOVERY_INVENTORY_INVALID');
        const key = `${tenantId}/${category}/${filename}`;
        if (excludedKeys.has(key)) continue;
        const object = inspectObject(root, key, true);
        totalBytes += object.size;
        if (!Number.isSafeInteger(totalBytes) || totalBytes > budgetBytes) {
          throw new Error('RECOVERY_STORAGE_BUDGET_EXCEEDED');
        }
        objects.push(object);
        if (objects.length > MAX_OBJECTS) throw new Error('RECOVERY_OBJECT_BOUND_EXCEEDED');
      }
    }
  }
  return {
    objectCount: objects.length,
    totalBytes,
    inventorySha256: sha256(
      objects.map((object) => `${object.key}\0${object.sha256}\0${object.size}\n`).join(''),
    ),
  };
}

function writeNoReplace(filename, bytes) {
  const descriptor = fs.openSync(
    filename,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
    0o600,
  );
  try {
    let offset = 0;
    while (offset < bytes.length) {
      offset += fs.writeSync(descriptor, bytes, offset, bytes.length - offset, offset);
    }
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

function writeOrVerify(filename, bytes) {
  try {
    writeNoReplace(filename, bytes);
  } catch (error) {
    if (!error || error.code !== 'EEXIST') throw error;
    const existing = readBoundFile(filename, MAX_RECEIPT_BYTES).bytes;
    if (existing.length !== bytes.length || !crypto.timingSafeEqual(existing, bytes)) {
      throw new Error('RECOVERY_EXISTING_ARTIFACT_MISMATCH', { cause: error });
    }
  }
}

function reattestRecoveredLocalStorage(input) {
  const key = input.objectKey;
  const expectedSha256 = input.objectSha256;
  const expectedSize = input.objectSize;
  if (
    !SHA256.test(expectedSha256)
    || !Number.isSafeInteger(expectedSize)
    || expectedSize < 0
    || typeof input.sourceVolumeName !== 'string'
    || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(input.sourceVolumeName)
  ) throw new Error('RECOVERY_INPUT_INVALID');
  assertObjectKey(key);
  assertSafeDirectory(path.dirname(input.receiptPath));

  const fullInventory = inventory(input.targetRoot, input.budgetBytes);
  const currentReceipt = readMigrationReceipt(input.receiptPath);
  const currentReceiptSha256 = sha256(currentReceipt.bytes);
  const completedAt = input.now().toISOString();
  const newReceipt = {
    schemaVersion: 1,
    sourceSha: currentReceipt.receipt.sourceSha,
    sourceBucketSha256: currentReceipt.receipt.sourceBucketSha256,
    ...fullInventory,
    completedAt,
  };
  const newReceiptBytes = Buffer.from(`${JSON.stringify(newReceipt)}\n`);
  const newReceiptSha256 = sha256(newReceiptBytes);
  const attestationPath = path.join(
    path.dirname(input.receiptPath),
    `app-storage-local-recovery.${newReceiptSha256.slice(0, 16)}.json`,
  );

  if (
    currentReceipt.receipt.objectCount === fullInventory.objectCount
    && currentReceipt.receipt.totalBytes === fullInventory.totalBytes
    && currentReceipt.receipt.inventorySha256 === fullInventory.inventorySha256
  ) {
    const committedAttestationPath = path.join(
      path.dirname(input.receiptPath),
      `app-storage-local-recovery.${currentReceiptSha256.slice(0, 16)}.json`,
    );
    const attestation = readBoundFile(committedAttestationPath, MAX_RECEIPT_BYTES).bytes;
    const parsed = JSON.parse(attestation.toString('utf8'));
    if (parsed.newReceiptSha256 !== currentReceiptSha256 || parsed.status !== 'COMMITTED') {
      throw new Error('RECOVERY_IDEMPOTENCY_ATTESTATION_MISMATCH');
    }
    return parsed;
  }

  const withoutRecovered = inventory(input.targetRoot, input.budgetBytes, new Set([key]));
  if (
    currentReceipt.receipt.objectCount !== withoutRecovered.objectCount
    || currentReceipt.receipt.totalBytes !== withoutRecovered.totalBytes
    || currentReceipt.receipt.inventorySha256 !== withoutRecovered.inventorySha256
  ) throw new Error('RECOVERY_IS_NOT_ADDITIVE');

  const targetObject = inspectObject(input.targetRoot, key, true);
  const sourceObject = inspectObject(input.sourceRoot, key, false);
  for (const object of [targetObject, sourceObject]) {
    if (object.sha256 !== expectedSha256 || object.size !== expectedSize) {
      throw new Error('RECOVERY_OBJECT_PROVENANCE_MISMATCH');
    }
  }

  const previousPath = path.join(
    path.dirname(input.receiptPath),
    `app-storage-local-migration.${currentReceiptSha256.slice(0, 16)}.preserved.json`,
  );
  writeOrVerify(previousPath, currentReceipt.bytes);

  const attestationBase = {
    schemaVersion: 1,
    scope: 'neryth-local-storage-additive-recovery',
    status: 'COMMITTED',
    sourceSha: currentReceipt.receipt.sourceSha,
    sourceBucketSha256: currentReceipt.receipt.sourceBucketSha256,
    sourceVolumeNameSha256: sha256(input.sourceVolumeName),
    previousReceiptSha256: currentReceiptSha256,
    previousInventorySha256: currentReceipt.receipt.inventorySha256,
    recoveredObjects: [targetObject],
    newReceiptSha256,
    newInventorySha256: fullInventory.inventorySha256,
    completedAt,
  };
  const attestationBytes = Buffer.from(`${JSON.stringify(attestationBase)}\n`);
  writeOrVerify(attestationPath, attestationBytes);
  fsyncDirectory(path.dirname(input.receiptPath));

  const temporary = `${input.receiptPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  writeNoReplace(temporary, newReceiptBytes);
  try {
    const reattested = readMigrationReceipt(input.receiptPath);
    if (
      reattested.stat.ino !== currentReceipt.stat.ino
      || reattested.bytes.length !== currentReceipt.bytes.length
      || !crypto.timingSafeEqual(reattested.bytes, currentReceipt.bytes)
    ) throw new Error('RECOVERY_RECEIPT_CHANGED_BEFORE_COMMIT');
    fs.renameSync(temporary, input.receiptPath);
    fsyncDirectory(path.dirname(input.receiptPath));
  } catch (error) {
    try {
      fs.unlinkSync(temporary);
    } catch {
      // Preserve the authoritative publication failure.
    }
    throw error;
  }
  return attestationBase;
}

function parseArgs(argv) {
  const allowed = new Set([
    '--target-root', '--source-root', '--receipt', '--source-volume-name',
    '--object-key', '--object-sha256', '--object-size', '--budget-bytes',
  ]);
  const values = new Map();
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index];
    const value = argv[index + 1];
    if (!allowed.has(key) || value === undefined || values.has(key)) {
      throw new Error('RECOVERY_ARGUMENTS_INVALID');
    }
    values.set(key, value);
  }
  if (values.size !== allowed.size) throw new Error('RECOVERY_ARGUMENTS_INVALID');
  return {
    targetRoot: values.get('--target-root'),
    sourceRoot: values.get('--source-root'),
    receiptPath: values.get('--receipt'),
    sourceVolumeName: values.get('--source-volume-name'),
    objectKey: values.get('--object-key'),
    objectSha256: values.get('--object-sha256'),
    objectSize: Number(values.get('--object-size')),
    budgetBytes: Number(values.get('--budget-bytes')),
    now: () => new Date(),
  };
}

if (require.main === module) {
  try {
    const attestation = reattestRecoveredLocalStorage(parseArgs(process.argv.slice(2)));
    process.stdout.write(`${JSON.stringify({
      status: attestation.status,
      recoveredObjectCount: attestation.recoveredObjects.length,
      newInventorySha256: attestation.newInventorySha256,
      newReceiptSha256: attestation.newReceiptSha256,
    })}\n`);
  } catch {
    process.stderr.write('LOCAL_STORAGE_RECOVERY_REATTESTATION_FAILED\n');
    process.exitCode = 1;
  }
}

module.exports = {
  inventory,
  reattestRecoveredLocalStorage,
};
