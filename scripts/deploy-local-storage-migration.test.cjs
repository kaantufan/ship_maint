const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const deploy = fs.readFileSync(path.join(root, 'scripts', 'deploy.sh'), 'utf8');
const migration = fs.readFileSync(
  path.join(root, 'backend', 'src', 'scripts', 'migrateS3StorageToLocal.ts'),
  'utf8',
);

test('deploy rejects local storage without a source-release, bucket, and live-volume-bound receipt', () => {
  assert.match(deploy, /verify_local_storage_migration_receipt\(\)/);
  assert.match(deploy, /app-storage-local-migration\.json/);
  assert.match(deploy, /STORAGE_MIGRATION_SOURCE_RELEASE_SHA/);
  assert.match(deploy, /STORAGE_MIGRATION_SOURCE_BUCKET_SHA256/);
  assert.match(deploy, /\.sourceSha == \$sourceSha/);
  assert.match(deploy, /\.sourceBucketSha256 == \$sourceBucketSha256/);
  assert.match(deploy, /\.inventorySha256/);
  assert.match(deploy, /marker_mode" != 600/);
  assert.match(deploy, /--verify-local/);
  const envLoad = deploy.lastIndexOf('load_env_file_safely .env || exit 1');
  const receiptCheck = deploy.indexOf('verify_local_storage_migration_receipt || exit 1', envLoad);
  assert.ok(envLoad >= 0 && receiptCheck > envLoad);
});

test('migration is read-only against S3 and fail-closed on bounds and unsafe keys', () => {
  assert.match(migration, /ListObjectsV2Command/);
  assert.match(migration, /GetObjectCommand/);
  assert.doesNotMatch(migration, /PutObjectCommand|DeleteObjectCommand|DeleteObjectsCommand/);
  assert.match(migration, /MIGRATION_STORAGE_BUDGET_EXCEEDED/);
  assert.match(migration, /assertTenantOwnedStorageKey/);
  assert.match(migration, /O_NOFOLLOW/);
  assert.match(migration, /O_EXCL/);
  assert.match(migration, /CUTOVER_WRITE_MODE !== 'blocked'/);
  assert.match(migration, /MIGRATION_SOURCE_BUCKET_MISMATCH/);
  assert.match(migration, /MIGRATION_LOCAL_INVENTORY_MISMATCH/);
});

test('one-time migration proof is promoted to an immutable live-volume authority before customer writes', () => {
  const start = deploy.indexOf('verify_local_storage_migration_receipt()');
  const end = deploy.indexOf('\n}', start) + 2;
  const verifier = deploy.slice(start, end);
  assert.ok(start >= 0);
  assert.match(verifier, /app-storage-local-volume-authority\.json/);
  assert.match(verifier, /docker volume inspect/);
  assert.match(verifier, /migrationReceiptSha256/);
  assert.match(verifier, /volumeIdentitySha256/);
  assert.match(verifier, /if \[ ! -e "\$authority_path" \]/);
  assert.match(verifier, /--verify-local[\s\S]*ln -- "\$LOCAL_STORAGE_AUTHORITY_STAGING" "\$authority_path"/);
  assert.match(verifier, /volume identity changed while the migration authority was initialized/i);
  assert.match(verifier, /Existing local storage volume authority is unsafe or stale/i);
  assert.doesNotMatch(verifier, /MIGRATION_LOCAL_INVENTORY_MISMATCH[\s\S]*(?:return 0|exit 0)/);
});
