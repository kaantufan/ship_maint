import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { uploadCapability, validateUploadRequest } from './https-gateway.mjs';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-gateway-test-'));
  fs.chmodSync(root, 0o700);
  const uploadId = '1'.repeat(64);
  const objectKey = `mobile-private/${'2'.repeat(64)}`;
  const directory = path.join(root, 'uploads', uploadId);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const expires = 2_000_000_000;
  fs.writeFileSync(path.join(directory, 'allocation.json'), JSON.stringify({
    schemaVersion: 1,
    runNonce: 'a'.repeat(32),
    uploadId,
    objectKey,
    mimeType: 'image/png',
    byteSize: 20,
    partSize: 20,
    expiresAt: new Date(expires * 1000).toISOString(),
  }), { mode: 0o600 });
  const config = {
    storageRoot: root,
    runNonce: 'a'.repeat(32),
    secret: 's'.repeat(64),
    uploadOrigin: 'https://neryth-gateway.local:3443/',
  };
  const pathname = `/${objectKey}`;
  const cap = uploadCapability({ secret: config.secret, runNonce: config.runNonce, pathname, uploadId, partNumber: 1, expiresAtSeconds: expires });
  const requestUrl = `${pathname}?upload=${uploadId}&part=1&expires=${expires}&cap=${cap}`;
  return { root, config, requestUrl };
}

test('gateway accepts an exact unexpired HMAC allocation', () => {
  const state = fixture();
  try {
    assert.deepEqual(validateUploadRequest({
      method: 'PUT', requestUrl: state.requestUrl, headers: { 'content-type': 'image/png' },
      config: state.config, nowSeconds: 1_999_999_000,
    }), { uploadId: '1'.repeat(64), partNumber: 1, maximumBytes: 20 });
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('gateway rejects expiration, tampering, MIME mismatch and traversal-shaped paths', () => {
  const state = fixture();
  try {
    assert.throws(() => validateUploadRequest({
      method: 'PUT', requestUrl: state.requestUrl, headers: { 'content-type': 'image/png' },
      config: state.config, nowSeconds: 2_000_000_001,
    }), /expired/);
    assert.throws(() => validateUploadRequest({
      method: 'PUT', requestUrl: `${state.requestUrl.slice(0, -1)}A`, headers: { 'content-type': 'image/png' },
      config: state.config, nowSeconds: 1_999_999_000,
    }), /invalid/);
    assert.throws(() => validateUploadRequest({
      method: 'PUT', requestUrl: state.requestUrl, headers: { 'content-type': 'application/pdf' },
      config: state.config, nowSeconds: 1_999_999_000,
    }), /does not match/);
    assert.throws(() => validateUploadRequest({
      method: 'PUT', requestUrl: '/../mobile-private/escape', headers: { 'content-type': 'image/png' },
      config: state.config, nowSeconds: 1_999_999_000,
    }), /Object path/);
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});
