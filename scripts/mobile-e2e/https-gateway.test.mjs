import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  isAllowedUpgradePath,
  normalizedForwardHeaders,
  proxyBodyLengthAllowed,
  uploadCapability,
  validateUploadRequest,
} from './https-gateway.mjs';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-gateway-test-'));
  fs.chmodSync(root, 0o700);
  const uploadId = '1'.repeat(64);
  const objectKey = `mobile-private/${'2'.repeat(64)}`;
  const directory = path.join(root, 'uploads', uploadId);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const expires = 2_000_000_000;
  fs.writeFileSync(path.join(directory, 'allocation.json'), JSON.stringify({
    schemaVersion: 2,
    runNonce: 'a'.repeat(32),
    uploadId,
    objectKey,
    mimeType: 'image/png',
    byteSize: 20,
    partSize: 20,
    partCount: 1,
    manifestHash: crypto.createHash('sha256').update([
      'mobile-multipart-manifest-v2', '20', '20', '1',
    ].join('\u0000')).digest('hex'),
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
      method: 'PUT', requestUrl: state.requestUrl, headers: {
        'content-type': 'image/png', 'content-length': '20', 'content-range': 'bytes 0-19/20',
      },
      config: state.config, nowSeconds: 1_999_999_000,
    }), { uploadId: '1'.repeat(64), partNumber: 1, byteStart: 0, byteEndExclusive: 20, byteLength: 20 });
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('gateway rejects expiration, tampering, MIME mismatch and traversal-shaped paths', () => {
  const state = fixture();
  try {
    assert.throws(() => validateUploadRequest({
      method: 'PUT', requestUrl: state.requestUrl, headers: { 'content-type': 'image/png', 'content-length': '20', 'content-range': 'bytes 0-19/20' },
      config: state.config, nowSeconds: 2_000_000_001,
    }), /expired/);
    assert.throws(() => validateUploadRequest({
      method: 'PUT', requestUrl: `${state.requestUrl.slice(0, -1)}A`, headers: { 'content-type': 'image/png', 'content-length': '20', 'content-range': 'bytes 0-19/20' },
      config: state.config, nowSeconds: 1_999_999_000,
    }), /invalid/);
    assert.throws(() => validateUploadRequest({
      method: 'PUT', requestUrl: state.requestUrl, headers: { 'content-type': 'application/pdf', 'content-length': '20', 'content-range': 'bytes 0-19/20' },
      config: state.config, nowSeconds: 1_999_999_000,
    }), /does not match/);
    assert.throws(() => validateUploadRequest({
      method: 'PUT', requestUrl: '/../mobile-private/escape', headers: { 'content-type': 'image/png' },
      config: state.config, nowSeconds: 1_999_999_000,
    }), /Object path/);
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('gateway rejects range and length tampering with a conflict', () => {
  const state = fixture();
  try {
    for (const headers of [
      { 'content-type': 'image/png', 'content-length': '19', 'content-range': 'bytes 0-18/20' },
      { 'content-type': 'image/png', 'content-length': '20', 'content-range': 'bytes 1-20/20' },
    ]) {
      assert.throws(() => validateUploadRequest({
        method: 'PUT', requestUrl: state.requestUrl, headers,
        config: state.config, nowSeconds: 1_999_999_000,
      }), (error) => error.statusCode === 409 && /range/.test(error.message));
    }
  } finally { fs.rmSync(state.root, { recursive: true, force: true }); }
});

test('gateway restricts WSS upgrades, normalizes forwarding identity and bounds request bodies', () => {
  assert.equal(isAllowedUpgradePath('/ws/?EIO=4&transport=websocket'), true);
  assert.equal(isAllowedUpgradePath('/admin?upgrade=websocket'), false);
  assert.equal(isAllowedUpgradePath('/ws-evil'), false);
  assert.deepEqual(normalizedForwardHeaders({
    host: 'attacker.invalid',
    forwarded: 'for=attacker',
    'x-forwarded-for': '203.0.113.9',
    upgrade: 'websocket',
  }, 3001, 'neryth-e2e.local'), {
    upgrade: 'websocket',
    host: '127.0.0.1:3001',
    'x-forwarded-proto': 'https',
    'x-forwarded-host': 'neryth-e2e.local',
    'x-forwarded-for': '127.0.0.1',
  });
  assert.equal(proxyBodyLengthAllowed(String(1024 * 1024)), true);
  assert.equal(proxyBodyLengthAllowed(String((1024 * 1024) + 1)), false);
  assert.equal(proxyBodyLengthAllowed('-1'), false);
  assert.equal(proxyBodyLengthAllowed('1e3'), false);
});
