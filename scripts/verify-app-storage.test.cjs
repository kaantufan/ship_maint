const assert = require('node:assert/strict');
const { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const script = path.join(__dirname, 'verify-app-storage.sh');
const sha = 'a'.repeat(40);

function fixture(overrides = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'neryth-app-storage-test-'));
  chmodSync(dir, 0o700);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  const envFile = path.join(dir, '.env');
  const evidence = path.join(dir, 'evidence.json');
  const authFile = path.join(dir, 'auth.json');
  const bucketFile = path.join(dir, 'bucket.json');
  const appBucket = 'neryth-private-app-files';
  const bucketId = 'bucket-id-private-app';
  const endpoint = 'https://s3.us-west-004.backblazeb2.com';
  const keyId = 'app-storage-key-id';
  const secret = 'app-storage-secret-value';

  writeFileSync(envFile, [
    'NODE_ENV=production',
    'STORAGE_PROVIDER=s3',
    `S3_ACCESS_KEY_ID=${keyId}`,
    `S3_SECRET_ACCESS_KEY=${secret}`,
    `S3_BUCKET=${appBucket}`,
    `S3_ENDPOINT=${endpoint}`,
    'S3_REGION=us-west-004',
    'B2_BUCKET=neryth-immutable-recovery',
    '',
  ].join('\n'), { mode: 0o600 });

  writeFileSync(authFile, JSON.stringify({
    accountId: 'account-id',
    authorizationToken: 'provider-authorization-token',
    apiInfo: {
      storageApi: {
        apiUrl: 'https://api001.backblazeb2.com',
        s3ApiUrl: overrides.s3ApiUrl || endpoint,
        allowed: {
          buckets: [{ id: bucketId, name: appBucket }],
          namePrefix: null,
          capabilities: overrides.capabilities || [
            'deleteFiles', 'listBuckets', 'listFiles',
            'readBucketEncryption', 'readFiles', 'writeFiles',
          ],
        },
      },
    },
  }));
  writeFileSync(bucketFile, JSON.stringify({
    buckets: [{
      bucketId,
      bucketName: appBucket,
      bucketType: overrides.bucketType || 'allPrivate',
      options: overrides.options || ['s3'],
      defaultServerSideEncryption: {
        isClientAuthorizedToRead: true,
        value: { mode: 'SSE-B2', algorithm: 'AES256' },
      },
    }],
  }));

  const curl = path.join(bin, 'curl');
  writeFileSync(curl, `#!/usr/bin/env bash
set -euo pipefail
output=''
url=''
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) output="$2"; shift 2 ;;
    -w|--netrc-file|--header|--data-binary|--connect-timeout|--max-time|--retry) shift 2 ;;
    -q|-sS|--head) shift ;;
    http*) url="$1"; shift ;;
    *) shift ;;
  esac
done
case "$url" in
  */b2_authorize_account) cp "$MOCK_AUTH_FILE" "$output"; printf '200' ;;
  */b2_list_buckets) cp "$MOCK_BUCKET_FILE" "$output"; printf '200' ;;
  https://s3.*.backblazeb2.com*) printf '%s' "\${MOCK_ENDPOINT_STATUS:-403}" ;;
  *) printf '500' ;;
esac
`, { mode: 0o700 });

  return { dir, envFile, evidence, authFile, bucketFile, keyId, secret };
}

function run(item, mode = '--verify', extraEnv = {}) {
  return spawnSync('bash', [script, mode, '--expected-sha', sha, '--env-file', item.envFile,
    ...(mode === '--verify' ? ['--evidence', item.evidence] : [])], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${path.join(item.dir, 'bin')}:${process.env.PATH}`,
      MOCK_AUTH_FILE: item.authFile,
      MOCK_BUCKET_FILE: item.bucketFile,
      ...extraEnv,
    },
  });
}

test('dry-run validates the local contract without contacting the provider', () => {
  const item = fixture();
  writeFileSync(path.join(item.dir, 'bin', 'curl'), '#!/bin/sh\nexit 97\n', { mode: 0o700 });
  const result = run(item, '--dry-run');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /result=LOCAL_CONFIG_VALID/);
  assert.doesNotMatch(result.stdout, new RegExp(item.keyId));
  assert.doesNotMatch(result.stdout, new RegExp(item.secret));
});

test('verify proves private exact-bucket least privilege and emits only sanitized SHA-bound evidence', () => {
  const item = fixture();
  const result = run(item);
  assert.equal(result.status, 0, result.stderr);
  const evidence = JSON.parse(readFileSync(item.evidence, 'utf8'));
  assert.equal(evidence.releaseSha, sha);
  assert.equal(evidence.result, 'PASS');
  assert.deepEqual(evidence.bucketPolicy, { private: true, sse: 'SSE-B2/AES256', s3Enabled: true });
  assert.deepEqual(evidence.operationsPerformed, ['authorizeAccount', 'listBuckets', 'headS3Endpoint']);
  const serialized = JSON.stringify(evidence);
  assert.doesNotMatch(serialized, new RegExp(item.keyId));
  assert.doesNotMatch(serialized, new RegExp(item.secret));
  assert.doesNotMatch(serialized, /provider-authorization-token/);
});

test('verify rejects an over-privileged application key', () => {
  const item = fixture({ capabilities: [
    'deleteFiles', 'listBuckets', 'listFiles', 'readBucketEncryption',
    'readFiles', 'writeFiles', 'writeBuckets',
  ] });
  const result = run(item);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /not exact bucket-scoped least privilege/);
});

test('verify rejects public or non-S3 bucket policy', () => {
  const publicBucket = fixture({ bucketType: 'allPublic' });
  const publicResult = run(publicBucket);
  assert.notEqual(publicResult.status, 0);
  assert.match(publicResult.stderr, /private, S3-enabled/);

  const nonS3Bucket = fixture({ options: [] });
  const nonS3Result = run(nonS3Bucket);
  assert.notEqual(nonS3Result.status, 0);
  assert.match(nonS3Result.stderr, /private, S3-enabled/);
});

test('verify rejects endpoint drift and unreachable provider responses', () => {
  const drift = fixture({ s3ApiUrl: 'https://s3.eu-central-003.backblazeb2.com' });
  const driftResult = run(drift);
  assert.notEqual(driftResult.status, 0);
  assert.match(driftResult.stderr, /differs from the provider-authorized endpoint/);

  const unreachable = fixture();
  const unreachableResult = run(unreachable, '--verify', { MOCK_ENDPOINT_STATUS: '503' });
  assert.notEqual(unreachableResult.status, 0);
  assert.match(unreachableResult.stderr, /did not return a reachable HTTP response/);
});

test('owner-only env and no-overwrite evidence are mandatory', () => {
  const item = fixture();
  chmodSync(item.envFile, 0o644);
  const permissionResult = run(item);
  assert.notEqual(permissionResult.status, 0);
  assert.match(permissionResult.stderr, /must not grant group or other permissions/);

  const occupied = fixture();
  writeFileSync(occupied.evidence, '{}');
  const occupiedResult = run(occupied);
  assert.notEqual(occupiedResult.status, 0);
  assert.match(occupiedResult.stderr, /refusing to overwrite/);
});
