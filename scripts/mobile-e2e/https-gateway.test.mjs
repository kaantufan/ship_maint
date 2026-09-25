import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { setImmediate, setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  createHarnessProvenanceLedger,
  createProxyRequestLedger,
  isHarnessProvenancePath,
  isAllowedUpgradePath,
  normalizedForwardHeaders,
  proxyBodyLengthAllowed,
  startGateway,
  uploadCapability,
  validateHarnessProvenanceMarker,
  validateUploadRequest,
} from './https-gateway.mjs';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));

function listen(server) {
  server.listen(0, '127.0.0.1');
  return once(server, 'listening').then(() => server.address().port);
}

function close(server) {
  return new Promise((resolve, reject) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function gatewayRequest({ port, ca, requestPath, method = 'GET', headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const request = https.request({
      hostname: '127.0.0.1', port, path: requestPath, method, headers, ca,
      rejectUnauthorized: true,
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ statusCode: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('error', reject);
    request.end(body);
  });
}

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

test('proxy request ledger keeps a fixed safe shape under bad fields', () => {
  const lines = [];
  const ledger = createProxyRequestLedger({
    write(line) {
      lines.push(line);
      return true;
    },
  });
  const event = ledger({
    method: 'gEt\nAuthorization: secret',
    requestUrl: '/api/v1/mobile/field/my-work?token=query-secret',
    statusCode: 999,
    durationMs: -1,
    responseBytes: Number.MAX_SAFE_INTEGER,
  });
  assert.deepEqual(Object.keys(event).sort(), [
    'durationMs', 'event', 'method', 'monotonicMs', 'pathname', 'sequence', 'status', 'wallTime',
  ]);
  assert.equal(event.method, 'OTHER');
  assert.equal(event.pathname, '/api/v1/mobile/field/my-work');
  assert.equal(event.status, 502);
  assert.equal(event.durationMs, 0);
  assert.ok(Number.isSafeInteger(event.monotonicMs) && event.monotonicMs >= 0);
  assert.match(event.wallTime, /^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.\d{3}Z$/);
  assert.doesNotMatch(lines[0], /token=query-secret|query-secret|Authorization|secret/);

  const trailingSlashEvent = ledger({
    method: 'GET',
    requestUrl: '/api/v1/mobile/field/my-work/?token=trailing-slash-secret',
    statusCode: 200,
    durationMs: 1,
  });
  assert.equal(trailingSlashEvent.pathname, '/[other]');
  assert.doesNotMatch(lines[1], /trailing-slash-secret|token/);

  const opaquePathEvent = ledger({
    method: 'GET',
    requestUrl: '/api/v1/mobile/company/company-secret/token/path-secret?facilityId=facility-secret',
    statusCode: 200,
    durationMs: 1,
  });
  assert.equal(opaquePathEvent.pathname, '/[other]');
  assert.doesNotMatch(lines[2], /company-secret|facility-secret|path-secret|facilityId/);

  for (const requestUrl of [
    '/api/v1/mobile/field/x/../my-work?path-secret=one',
    '/api/v1/mobile/field/%2e%2e/field/my-work?path-secret=two',
    '/api/v1/mobile/field/%2Fmy-work?path-secret=three',
    '/api/v1/mobile/field\\my-work?path-secret=four',
    '//secret.example/api/v1/mobile/field/my-work?path-secret=five',
    'https://secret.example/api/v1/mobile/field/my-work?path-secret=six',
    '/api/v1/mobile/field/MY-WORK?path-secret=seven',
    '/api/v1/mobile/field/my-work#path-secret',
    '/api/v1/mobile/field/my-work?#path-secret',
    '/api/v1/mobile/field/my-work?safe=1#path-secret',
  ]) {
    const ambiguousPathEvent = ledger({ method: 'GET', requestUrl, statusCode: 200, durationMs: 1 });
    assert.equal(ambiguousPathEvent.pathname, '/[other]', requestUrl);
  }

  const failingOutputLedger = createProxyRequestLedger({ write() { throw new Error('closed evidence pipe'); } });
  assert.doesNotThrow(() => failingOutputLedger({
    method: 'GET', requestUrl: '/api/v1/mobile/field/my-work', statusCode: 200, durationMs: 1,
  }));
});

test('harness provenance markers accept only the bounded actor and phase allowlist', () => {
  assert.deepEqual(validateHarnessProvenanceMarker({
    actor: 'verifier', phase: 'protocol-verification', state: 'start',
  }), { actor: 'verifier', phase: 'protocol-verification', state: 'start' });
  assert.deepEqual(validateHarnessProvenanceMarker({
    actor: 'native-maestro', phase: 'multipart-conflict', state: 'failed',
  }), { actor: 'native-maestro', phase: 'multipart-conflict', state: 'failed' });
  for (const marker of [
    { actor: 'backend', phase: 'protocol-verification', state: 'start' },
    { actor: 'verifier', phase: 'offline', state: 'start' },
    { actor: 'native-maestro', phase: 'protocol-verification', state: 'start' },
    { actor: 'native-maestro', phase: 'offline', state: 'running' },
    { actor: 'native-maestro', phase: 'offline', state: 'start', rawId: 'secret-id' },
    { actor: 'native-maestro', phase: 'offline', state: 'start', headers: 'authorization' },
    { actor: 'native-maestro', phase: 'offline', state: 'start', body: 'request-secret' },
    { actor: 'native-maestro', phase: 'offline', state: 'start', hostname: 'secret.local' },
  ]) {
    assert.throws(() => validateHarnessProvenanceMarker(marker), /invalid/);
  }
  assert.equal(isHarnessProvenancePath('/__neryth_e2e/provenance'), true);
  assert.equal(isHarnessProvenancePath('/__neryth_e2e/provenance?unexpected=secret'), true);
  assert.equal(isHarnessProvenancePath('/__neryth_e2e/provenance/../api'), false);
  assert.equal(isHarnessProvenancePath('/__neryth_e2e/provenance#secret'), false);
});

test('provenance and proxy ledgers share ordered redacted timestamps', async () => {
  const lines = [];
  const output = { write(line, callback) { lines.push(line); callback?.(); return true; } };
  const proxyLedger = createProxyRequestLedger(output);
  const provenanceLedger = createHarnessProvenanceLedger(output);
  const first = proxyLedger({
    method: 'GET', requestUrl: '/api/v1/mobile/field/my-work?authorization=secret', statusCode: 200, durationMs: 2,
  });
  const start = await provenanceLedger({ actor: 'verifier', phase: 'protocol-verification', state: 'start' });
  const complete = await provenanceLedger({ actor: 'verifier', phase: 'protocol-verification', state: 'complete' });
  const last = proxyLedger({
    method: 'POST', requestUrl: '/api/v1/mobile/field/my-work?token=secret', statusCode: 204, durationMs: 3,
  });
  assert.deepEqual(lines.map((line) => JSON.parse(line).sequence), [
    first.sequence, start.sequence, complete.sequence, last.sequence,
  ]);
  assert.ok(first.sequence < start.sequence && start.sequence < complete.sequence && complete.sequence < last.sequence);
  for (const event of [first, start, complete, last]) {
    assert.ok(Number.isSafeInteger(event.sequence) && event.sequence > 0);
    assert.ok(Number.isSafeInteger(event.monotonicMs) && event.monotonicMs >= 0);
    assert.match(event.wallTime, /^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.\d{3}Z$/);
  }
  assert.deepEqual(Object.keys(start).sort(), [
    'actor', 'event', 'monotonicMs', 'phase', 'sequence', 'state', 'wallTime',
  ]);
  const serialized = lines.join('');
  for (const secret of ['authorization', 'token=secret', 'secret.local', 'request-secret', 'raw-id']) {
    assert.doesNotMatch(serialized, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('harness provenance fails closed on an unavailable logger while proxy logging remains fail-open', async () => {
  const output = { write() { throw new Error('closed evidence pipe'); } };
  const provenanceLedger = createHarnessProvenanceLedger(output);
  await assert.rejects(
    provenanceLedger({ actor: 'verifier', phase: 'protocol-verification', state: 'start' }),
    /unavailable/,
  );
  const proxyLedger = createProxyRequestLedger(output);
  assert.doesNotThrow(() => proxyLedger({
    method: 'GET', requestUrl: '/api/v1/mobile/field/my-work?secret=value', statusCode: 200, durationMs: 1,
  }));
});

test('provenance control endpoint rejects invalid or oversized payloads without proxying upstream', async () => {
  const root = fs.mkdtempSync('/tmp/neryth-mobile-e2e.gateway-provenance-test-');
  fs.chmodSync(root, 0o700);
  let upstream;
  let gateway;
  let upstreamRequests = 0;
  const lines = [];
  const output = { write(line, callback) { lines.push(line); callback?.(); return true; } };
  const hostname = 'neryth-gateway-provenance-test.local';
  const controlSecret = 'c'.repeat(64);
  const certPath = path.join(root, 'tls');
  try {
    execFileSync(path.join(scriptDirectory, 'generate-certs.sh'), [root, hostname], { stdio: 'ignore' });
    upstream = http.createServer((request, response) => {
      upstreamRequests += 1;
      request.resume();
      response.end();
    });
    const backendPort = await listen(upstream);
    gateway = startGateway({
      certFile: path.join(certPath, 'leaf.cert.pem'),
      keyFile: path.join(certPath, 'leaf.key.pem'),
      hostname,
      port: 0,
      backendPort,
      secret: controlSecret,
      uploadOrigin: `https://${hostname}:0/`,
    }, { output });
    await once(gateway, 'listening');
    const gatewayPort = gateway.address().port;
    const ca = fs.readFileSync(path.join(certPath, 'ca.cert.pem'));
    const unauthorized = await gatewayRequest({
      port: gatewayPort,
      ca,
      requestPath: '/__neryth_e2e/provenance',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ actor: 'native-maestro', phase: 'offline', state: 'complete' }),
    });
    assert.equal(unauthorized.statusCode, 403);
    const requestPath = '/__neryth_e2e/provenance?unexpected=secret';
    const invalid = await gatewayRequest({
      port: gatewayPort,
      ca,
      requestPath,
      method: 'POST',
      headers: {
        'content-type': 'application/json', 'x-neryth-e2e-control-secret': controlSecret,
      },
      body: JSON.stringify({ actor: 'native-maestro', phase: 'offline', state: 'start', body: 'request-secret' }),
    });
    assert.equal(invalid.statusCode, 400);
    const wrongMethod = await gatewayRequest({
      port: gatewayPort,
      ca,
      requestPath: '/__neryth_e2e/provenance',
      method: 'GET',
      headers: { 'x-neryth-e2e-control-secret': controlSecret },
    });
    assert.equal(wrongMethod.statusCode, 405);
    const oversizedBody = Buffer.alloc(1025, 0x78);
    const oversized = await gatewayRequest({
      port: gatewayPort,
      ca,
      requestPath: '/__neryth_e2e/provenance',
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(oversizedBody.byteLength),
        'x-neryth-e2e-control-secret': controlSecret,
      },
      body: oversizedBody,
    });
    assert.equal(oversized.statusCode, 413);
    const chunked = await new Promise((resolve, reject) => {
      const request = https.request({
        hostname: '127.0.0.1', port: gatewayPort, path: '/__neryth_e2e/provenance', method: 'POST',
        headers: { 'content-type': 'application/json', 'x-neryth-e2e-control-secret': controlSecret },
        ca, rejectUnauthorized: true,
      }, (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.once('end', () => resolve({ statusCode: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      });
      request.once('error', reject);
      request.write(Buffer.alloc(700, 0x78));
      request.end(Buffer.alloc(700, 0x79));
    });
    assert.equal(chunked.statusCode, 413);
    const valid = await gatewayRequest({
      port: gatewayPort,
      ca,
      requestPath: '/__neryth_e2e/provenance',
      method: 'POST',
      headers: {
        'content-type': 'application/json; charset=utf-8', 'x-neryth-e2e-control-secret': controlSecret,
      },
      body: JSON.stringify({ actor: 'native-maestro', phase: 'offline', state: 'complete' }),
    });
    assert.equal(valid.statusCode, 204);
    await setImmediate();
    assert.equal(upstreamRequests, 0);
    const events = lines.map((line) => JSON.parse(line)).filter((entry) => entry.event === 'mobile_e2e_harness_provenance');
    assert.equal(events.length, 1);
    assert.deepEqual(events[0].actor, 'native-maestro');
    assert.deepEqual(events[0].phase, 'offline');
    assert.deepEqual(events[0].state, 'complete');
    assert.ok(Number.isSafeInteger(events[0].sequence));
    assert.doesNotMatch(lines.join(''), new RegExp(
      `request-secret|unexpected=secret|neryth-gateway-provenance-test\\.local|authorization|headers|rawId|${controlSecret}`,
    ));
  } finally {
    await close(gateway);
    await close(upstream);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('provenance endpoint waits for a delayed ledger callback before returning 204', async () => {
  const root = fs.mkdtempSync('/tmp/neryth-mobile-e2e.gateway-provenance-delayed-test-');
  fs.chmodSync(root, 0o700);
  let upstream;
  let gateway;
  let markerCallback;
  const lines = [];
  const output = {
    write(line, callback) {
      lines.push(line);
      const event = JSON.parse(line).event;
      if (event === 'mobile_e2e_harness_provenance') markerCallback = callback;
      else callback?.();
      return true;
    },
  };
  const hostname = 'neryth-gateway-provenance-delayed.local';
  const controlSecret = 'd'.repeat(64);
  try {
    execFileSync(path.join(scriptDirectory, 'generate-certs.sh'), [root, hostname], { stdio: 'ignore' });
    upstream = http.createServer((request, response) => {
      request.resume();
      response.end();
    });
    const backendPort = await listen(upstream);
    gateway = startGateway({
      certFile: path.join(root, 'tls', 'leaf.cert.pem'),
      keyFile: path.join(root, 'tls', 'leaf.key.pem'),
      hostname,
      port: 0,
      backendPort,
      secret: controlSecret,
      uploadOrigin: `https://${hostname}:0/`,
    }, { output });
    await once(gateway, 'listening');
    const requestPromise = gatewayRequest({
      port: gateway.address().port,
      ca: fs.readFileSync(path.join(root, 'tls', 'ca.cert.pem')),
      requestPath: '/__neryth_e2e/provenance',
      method: 'POST',
      headers: {
        'content-type': 'application/json', 'x-neryth-e2e-control-secret': controlSecret,
      },
      body: JSON.stringify({ actor: 'verifier', phase: 'protocol-verification', state: 'start' }),
    });
    let settled = false;
    void requestPromise.then(() => { settled = true; });
    await delay(25);
    assert.equal(typeof markerCallback, 'function');
    assert.equal(settled, false);
    markerCallback();
    const response = await requestPromise;
    assert.equal(response.statusCode, 204);
    assert.equal(settled, true);
    assert.equal(lines.filter((line) => JSON.parse(line).event === 'mobile_e2e_harness_provenance').length, 1);
  } finally {
    await close(gateway);
    await close(upstream);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('provenance endpoint returns 503 on a callback EPIPE and cleans up strict listeners', async () => {
  const root = fs.mkdtempSync('/tmp/neryth-mobile-e2e.gateway-provenance-callback-error-test-');
  fs.chmodSync(root, 0o700);
  let upstream;
  let gateway;
  let provenanceWrites = 0;
  const output = {
    write(line, callback) {
      if (JSON.parse(line).event === 'mobile_e2e_harness_provenance') {
        provenanceWrites += 1;
        process.nextTick(() => callback?.(Object.assign(new Error('EPIPE'), { code: 'EPIPE' })));
      } else callback?.();
      return true;
    },
  };
  const hostname = 'neryth-gateway-provenance-callback-error.local';
  const controlSecret = 'e'.repeat(64);
  try {
    execFileSync(path.join(scriptDirectory, 'generate-certs.sh'), [root, hostname], { stdio: 'ignore' });
    upstream = http.createServer((request, response) => {
      request.resume();
      response.end();
    });
    const backendPort = await listen(upstream);
    gateway = startGateway({
      certFile: path.join(root, 'tls', 'leaf.cert.pem'),
      keyFile: path.join(root, 'tls', 'leaf.key.pem'),
      hostname,
      port: 0,
      backendPort,
      secret: controlSecret,
      uploadOrigin: `https://${hostname}:0/`,
    }, { output });
    await once(gateway, 'listening');
    const response = await gatewayRequest({
      port: gateway.address().port,
      ca: fs.readFileSync(path.join(root, 'tls', 'ca.cert.pem')),
      requestPath: '/__neryth_e2e/provenance',
      method: 'POST',
      headers: {
        'content-type': 'application/json', 'x-neryth-e2e-control-secret': controlSecret,
      },
      body: JSON.stringify({ actor: 'verifier', phase: 'protocol-verification', state: 'complete' }),
    });
    assert.equal(response.statusCode, 503);
    assert.equal(provenanceWrites, 1);
    await delay(25);
  } finally {
    await close(gateway);
    await close(upstream);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('provenance endpoint returns 503 on stream error or close without an unhandled error', async () => {
  for (const eventName of ['error', 'close']) {
    const root = fs.mkdtempSync(`/tmp/neryth-mobile-e2e.gateway-provenance-${eventName}-test-`);
    fs.chmodSync(root, 0o700);
    let upstream;
    let gateway;
    const output = new (class extends EventEmitter {
      write(line, callback) {
        if (JSON.parse(line).event === 'mobile_e2e_harness_provenance') {
          process.nextTick(() => {
            if (eventName === 'error') this.emit('error', Object.assign(new Error('EPIPE'), { code: 'EPIPE' }));
            else this.emit('close');
          });
        } else callback?.();
        return true;
      }
    })();
    const hostname = `neryth-gateway-provenance-${eventName}.local`;
    const controlSecret = 'f'.repeat(64);
    try {
      execFileSync(path.join(scriptDirectory, 'generate-certs.sh'), [root, hostname], { stdio: 'ignore' });
      upstream = http.createServer((request, response) => {
        request.resume();
        response.end();
      });
      const backendPort = await listen(upstream);
      gateway = startGateway({
        certFile: path.join(root, 'tls', 'leaf.cert.pem'),
        keyFile: path.join(root, 'tls', 'leaf.key.pem'),
        hostname,
        port: 0,
        backendPort,
        secret: controlSecret,
        uploadOrigin: `https://${hostname}:0/`,
      }, { output });
      await once(gateway, 'listening');
      const response = await gatewayRequest({
        port: gateway.address().port,
        ca: fs.readFileSync(path.join(root, 'tls', 'ca.cert.pem')),
        requestPath: '/__neryth_e2e/provenance',
        method: 'POST',
        headers: {
          'content-type': 'application/json', 'x-neryth-e2e-control-secret': controlSecret,
        },
        body: JSON.stringify({ actor: 'verifier', phase: 'protocol-verification', state: 'failed' }),
      });
      assert.equal(response.statusCode, 503);
      await delay(25);
      assert.equal(output.listenerCount('error'), 0);
      assert.equal(output.listenerCount('close'), 0);
    } finally {
      await close(gateway);
      await close(upstream);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('strict provenance writer waits for callback and drain after false backpressure, then supports the next write', async () => {
  class ControlledOutput extends EventEmitter {
    constructor() {
      super();
      this.writes = [];
    }

    write(line, callback) {
      this.writes.push({ line, callback });
      return this.writes.length === 1 ? false : true;
    }
  }

  const output = new ControlledOutput();
  const ledger = createHarnessProvenanceLedger(output);
  const firstPromise = ledger({ actor: 'verifier', phase: 'protocol-verification', state: 'start' });
  await setImmediate();
  assert.equal(output.writes.length, 1);
  output.writes[0].callback();
  await setImmediate();
  let firstSettled = false;
  void firstPromise.then(() => { firstSettled = true; });
  assert.equal(firstSettled, false);
  output.emit('drain');
  const first = await firstPromise;
  assert.equal(first.state, 'start');

  const secondPromise = ledger({ actor: 'verifier', phase: 'protocol-verification', state: 'complete' });
  await setImmediate();
  output.writes[1].callback();
  const second = await secondPromise;
  assert.equal(second.state, 'complete');
  await delay(25);
  assert.equal(output.listenerCount('error'), 0);
  assert.equal(output.listenerCount('close'), 0);
  assert.equal(output.listenerCount('drain'), 0);
});

test('strict provenance writer bounds a stalled callback or drain and cleans up listeners', async () => {
  class StalledOutput extends EventEmitter {
    write() { return false; }
  }

  const output = new StalledOutput();
  const ledger = createHarnessProvenanceLedger(output);
  await assert.rejects(
    ledger({ actor: 'verifier', phase: 'protocol-verification', state: 'start' }),
    (error) => error?.statusCode === 503,
  );
  await delay(25);
  assert.equal(output.listenerCount('error'), 0);
  assert.equal(output.listenerCount('close'), 0);
  assert.equal(output.listenerCount('drain'), 0);
});

test('local verifier and Android Maestro runners bracket traffic with explicit provenance markers', () => {
  const localRunner = fs.readFileSync(path.join(scriptDirectory, 'run-local.sh'), 'utf8');
  const androidRunner = fs.readFileSync(path.join(scriptDirectory, 'run-android-emulator.sh'), 'utf8');
  const verifierStart = localRunner.indexOf('record_harness_marker verifier protocol-verification start');
  const verifierCommand = localRunner.indexOf('if node "$script_dir/verify-backend.mjs"');
  const verifierComplete = localRunner.indexOf('record_harness_marker verifier protocol-verification complete');
  const maestroStart = androidRunner.indexOf('record_harness_marker native-maestro "$stage" start');
  const maestroCommand = androidRunner.indexOf('if ! run_maestro_command --device "$serial"');
  const maestroComplete = androidRunner.indexOf('record_harness_marker native-maestro "$stage" complete');
  assert.ok(verifierStart >= 0 && verifierStart < verifierCommand && verifierCommand < verifierComplete);
  assert.ok(maestroStart >= 0 && maestroStart < maestroCommand && maestroCommand < maestroComplete);
  assert.match(localRunner, /--header @- "\$harness_provenance_url"/);
  assert.match(androidRunner, /--header @- "\$harness_provenance_url"/);
  assert.match(localRunner, /x-neryth-e2e-control-secret: \$control_secret/);
  assert.match(androidRunner, /x-neryth-e2e-control-secret: \$capability_secret/);
});

test('proxy ledger drops while a real Writable is stalled and cleans up after drain', async () => {
  class StalledWritable extends Writable {
    constructor() {
      super({ highWaterMark: 1 });
      this.chunks = [];
      this.callbacks = [];
    }

    _write(chunk, _encoding, callback) {
      this.chunks.push(chunk.toString('utf8'));
      this.callbacks.push(callback);
    }

    releaseOne() {
      this.callbacks.shift()?.();
    }
  }

  const output = new StalledWritable();
  const baselineErrorListeners = output.listenerCount('error');
  const baselineCloseListeners = output.listenerCount('close');
  const baselineDrainListeners = output.listenerCount('drain');
  const warnings = [];
  const warningHandler = (warning) => {
    if (warning.name === 'MaxListenersExceededWarning') warnings.push(warning);
  };
  process.on('warning', warningHandler);
  try {
    const ledger = createProxyRequestLedger(output);
    ledger({
      method: 'GET', requestUrl: '/api/v1/mobile/field/my-work?token=stalled-secret', statusCode: 200, durationMs: 1,
    });
    const stalledLength = output.writableLength;
    assert.equal(output.chunks.length, 1);
    assert.ok(stalledLength > 0);
    for (let index = 0; index < 10_000; index += 1) {
      ledger({
        method: 'GET', requestUrl: `/api/v1/mobile/field/my-work?token=stalled-${index}`, statusCode: 200, durationMs: index,
      });
    }
    assert.equal(output.chunks.length, 1);
    assert.equal(output.writableLength, stalledLength);
    assert.ok(output.listenerCount('error') <= baselineErrorListeners + 1);
    assert.ok(output.listenerCount('close') <= baselineCloseListeners + 1);
    assert.ok(output.listenerCount('drain') <= baselineDrainListeners + 1);
    assert.deepEqual(warnings, []);
    const event = JSON.parse(output.chunks[0]);
    assert.deepEqual(Object.keys(event).sort(), [
      'durationMs', 'event', 'method', 'monotonicMs', 'pathname', 'sequence', 'status', 'wallTime',
    ]);
    assert.equal(event.pathname, '/api/v1/mobile/field/my-work');
    assert.doesNotMatch(output.chunks[0], /stalled-secret|token=/);

    output.releaseOne();
    output.emit('drain');
    await setImmediate();
    await setImmediate();
    assert.equal(output.listenerCount('error'), baselineErrorListeners);
    assert.equal(output.listenerCount('close'), baselineCloseListeners);
    assert.equal(output.listenerCount('drain'), baselineDrainListeners);
  } finally {
    process.removeListener('warning', warningHandler);
    output.destroy();
  }
});

test('proxy ledger contains only a write-scoped async Writable error listener', () => {
  const modulePath = path.join(scriptDirectory, 'https-gateway.mjs');
  const childScript = `
    import { Writable } from 'node:stream';
    import { createProxyRequestLedger } from ${JSON.stringify(pathToFileURL(modulePath).href)};

    class AsyncErrorWritable extends Writable {
      _write(_chunk, _encoding, callback) {
        callback();
        setImmediate(() => this.emit('error', Object.assign(new Error('EPIPE'), { code: 'EPIPE' })));
      }
    }

    const output = new AsyncErrorWritable();
    createProxyRequestLedger(output)({
      method: 'GET', requestUrl: '/api/v1/mobile/field/my-work?token=async-secret', statusCode: 200, durationMs: 1,
    });
    if (process.listenerCount('uncaughtException') !== 0) process.exit(4);
    setTimeout(() => {
      if (output.listenerCount('error') !== 0) process.exit(5);
      process.exit(0);
    }, 50);
  `;
  assert.doesNotThrow(() => execFileSync(process.execPath, [
    '--input-type=module', '--eval', childScript,
  ], { cwd: scriptDirectory, stdio: 'pipe' }));
});

test('proxy ledger catches an async error after a callback error within bounded cleanup', () => {
  const modulePath = path.join(scriptDirectory, 'https-gateway.mjs');
  const childScript = `
    import { Writable } from 'node:stream';
    import { createProxyRequestLedger } from ${JSON.stringify(pathToFileURL(modulePath).href)};

    class CallbackErrorThenAsyncErrorWritable extends Writable {
      write(_chunk, encodingOrCallback, maybeCallback) {
        const callback = typeof encodingOrCallback === 'function' ? encodingOrCallback : maybeCallback;
        process.nextTick(() => {
          callback?.(Object.assign(new Error('callback EPIPE'), { code: 'EPIPE' }));
          setImmediate(() => this.emit('error', Object.assign(new Error('late EPIPE'), { code: 'EPIPE' })));
        });
        return false;
      }
    }

    const output = new CallbackErrorThenAsyncErrorWritable();
    createProxyRequestLedger(output)({
      method: 'GET', requestUrl: '/api/v1/mobile/field/my-work?token=late-secret', statusCode: 200, durationMs: 1,
    });
    if (process.listenerCount('uncaughtException') !== 0) process.exit(4);
    setTimeout(() => {
      if (output.listenerCount('error') !== 0 || output.listenerCount('close') !== 0) process.exit(5);
      process.exit(0);
    }, 75);
  `;
  assert.doesNotThrow(() => execFileSync(process.execPath, [
    '--input-type=module', '--eval', childScript,
  ], { cwd: scriptDirectory, stdio: 'pipe' }));
});

test('proxy ledger skips an already-destroyed Writable without listener or warning accumulation', async () => {
  const output = new Writable({ emitClose: false, write(_chunk, _encoding, callback) { callback(); } });
  output.destroy();
  await setImmediate();
  const baselineErrorListeners = output.listenerCount('error');
  const baselineCloseListeners = output.listenerCount('close');
  const warnings = [];
  const warningHandler = (warning) => {
    if (warning.name === 'MaxListenersExceededWarning') warnings.push(warning);
  };
  process.on('warning', warningHandler);
  try {
    const ledger = createProxyRequestLedger(output);
    for (let index = 0; index < 128; index += 1) {
      ledger({
        method: 'GET', requestUrl: '/api/v1/mobile/field/my-work?token=destroyed-secret', statusCode: 200, durationMs: index,
      });
    }
    await setImmediate();
    assert.equal(output.listenerCount('error'), baselineErrorListeners);
    assert.equal(output.listenerCount('close'), baselineCloseListeners);
    assert.deepEqual(warnings, []);
  } finally {
    process.removeListener('warning', warningHandler);
    output.destroy();
  }
});

test('proxy ledger bounds callback-error Writable cleanup when no error event follows', async () => {
  class CallbackErrorWritable extends Writable {
    write(_chunk, encodingOrCallback, maybeCallback) {
      const callback = typeof encodingOrCallback === 'function' ? encodingOrCallback : maybeCallback;
      process.nextTick(() => callback?.(Object.assign(new Error('EPIPE'), { code: 'EPIPE' })));
      return false;
    }
  }

  const output = new CallbackErrorWritable();
  const baselineErrorListeners = output.listenerCount('error');
  const baselineCloseListeners = output.listenerCount('close');
  const warnings = [];
  const warningHandler = (warning) => {
    if (warning.name === 'MaxListenersExceededWarning') warnings.push(warning);
  };
  process.on('warning', warningHandler);
  try {
    const ledger = createProxyRequestLedger(output);
    for (let index = 0; index < 128; index += 1) {
      ledger({
        method: 'GET', requestUrl: '/api/v1/mobile/field/my-work?token=callback-error-secret', statusCode: 200, durationMs: index,
      });
    }
    await setImmediate();
    await setImmediate();
    await setImmediate();
    assert.equal(output.listenerCount('error'), baselineErrorListeners);
    assert.equal(output.listenerCount('close'), baselineCloseListeners);
    assert.deepEqual(warnings, []);
  } finally {
    process.removeListener('warning', warningHandler);
    output.destroy();
  }
});

test('rejected WSS client reset stays connection-local and the HTTPS gateway keeps serving', { timeout: 10000 }, async () => {
  const root = fs.mkdtempSync('/tmp/neryth-mobile-e2e.gateway-reset-test-');
  fs.chmodSync(root, 0o700);
  let upstream;
  let gateway;
  let client;
  let upgradedSocket;
  let upstreamRequests = 0;
  const hostname = 'neryth-gateway-reset-test.local';
  try {
    execFileSync(path.join(scriptDirectory, 'generate-certs.sh'), [root, hostname], { stdio: 'ignore' });
    upstream = http.createServer((_request, response) => { upstreamRequests += 1; response.end('available'); });
    const backendPort = await listen(upstream);
    gateway = startGateway({
      certFile: path.join(root, 'tls', 'leaf.cert.pem'), keyFile: path.join(root, 'tls', 'leaf.key.pem'),
      hostname, port: 0, backendPort, uploadOrigin: `https://${hostname}:0/`,
    }, { output: { write() { return true; } } });
    await once(gateway, 'listening');
    const upgraded = new Promise((resolve) => gateway.once('upgrade', (_request, socket) => resolve(socket)));
    const ca = fs.readFileSync(path.join(root, 'tls', 'ca.cert.pem'));
    client = tls.connect({ host: '127.0.0.1', port: gateway.address().port, ca, rejectUnauthorized: true });
    client.on('error', () => {});
    client.resume();
    await once(client, 'secureConnect');
    client.write('GET /not-an-allowed-upgrade HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
    upgradedSocket = await upgraded;
    assert.equal(upgradedSocket.encrypted, true);
    assert.equal(upgradedSocket.writableEnded, true);
    assert.equal(upstreamRequests, 0, 'rejected upgrades must never reach the backend');
    // Inject the observed error on the actual server TLSSocket after its upgrade handler ran.
    assert.doesNotThrow(() => upgradedSocket.emit('error', Object.assign(new Error('synthetic reset'), { code: 'ECONNRESET' })));
    assert.equal(upgradedSocket.destroyed, true);
    const healthy = await gatewayRequest({ port: gateway.address().port, ca, requestPath: '/health-after-reset' });
    assert.equal(healthy.statusCode, 200);
    assert.equal(healthy.body, 'available');
  } finally {
    client?.destroy();
    upgradedSocket?.destroy();
    await close(gateway);
    await close(upstream);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('allowed WSS tunnel still forwards data and closes both sockets after a client reset', { timeout: 10000 }, async () => {
  const root = fs.mkdtempSync('/tmp/neryth-mobile-e2e.gateway-wss-control-');
  fs.chmodSync(root, 0o700);
  let upstream;
  let gateway;
  let client;
  let upgradedSocket;
  let upstreamSocket;
  const hostname = 'neryth-gateway-wss-control.local';
  try {
    execFileSync(path.join(scriptDirectory, 'generate-certs.sh'), [root, hostname], { stdio: 'ignore' });
    upstream = http.createServer((_request, response) => response.end('available'));
    upstream.on('upgrade', (_request, socket) => {
      upstreamSocket = socket;
      socket.on('error', () => socket.destroy());
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
      socket.on('data', (bytes) => socket.write(bytes));
      socket.on('end', () => socket.end());
    });
    const backendPort = await listen(upstream);
    gateway = startGateway({
      certFile: path.join(root, 'tls', 'leaf.cert.pem'), keyFile: path.join(root, 'tls', 'leaf.key.pem'),
      hostname, port: 0, backendPort, uploadOrigin: `https://${hostname}:0/`,
    }, { output: { write() { return true; } } });
    await once(gateway, 'listening');
    gateway.once('upgrade', (_request, socket) => { upgradedSocket = socket; });
    const ca = fs.readFileSync(path.join(root, 'tls', 'ca.cert.pem'));
    client = tls.connect({ host: '127.0.0.1', port: gateway.address().port, ca, rejectUnauthorized: true });
    client.on('error', () => {});
    await once(client, 'secureConnect');
    const handshake = once(client, 'data');
    client.write('GET /ws/?EIO=4&transport=websocket HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
    assert.match((await handshake)[0].toString('utf8'), /^HTTP\/1\.1 101 /);
    const echo = once(client, 'data');
    client.write('bounded tunnel control');
    assert.equal((await echo)[0].toString('utf8'), 'bounded tunnel control');
    const closed = once(upstreamSocket, 'close');
    assert.doesNotThrow(() => upgradedSocket.emit('error', Object.assign(new Error('synthetic reset'), { code: 'ECONNRESET' })));
    assert.equal(upgradedSocket.destroyed, true);
    assert.equal(await Promise.race([closed.then(() => 'CLOSED'), delay(1000, 'TIMEOUT')]), 'CLOSED');
    const healthy = await gatewayRequest({ port: gateway.address().port, ca, requestPath: '/health-after-reset' });
    assert.equal(healthy.statusCode, 200);
  } finally {
    client?.destroy();
    upgradedSocket?.destroy();
    upstreamSocket?.destroy();
    await close(gateway);
    await close(upstream);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('HTTPS proxy ledger records the safe pathname for success and upstream failure without request data', async () => {
  const root = fs.mkdtempSync('/tmp/neryth-mobile-e2e.gateway-test-');
  fs.chmodSync(root, 0o700);
  let upstream;
  let gateway;
  const lines = [];
  const output = { write(line) { lines.push(line); return true; } };
  const hostname = 'neryth-gateway-test.local';
  const responseBody = 'response-body-must-not-enter-the-ledger';
  const querySecret = 'query-secret-must-not-enter-the-ledger';
  const headerSecret = 'header-secret-must-not-enter-the-ledger';
  const bodySecret = 'body-secret-must-not-enter-the-ledger';
  try {
    execFileSync(path.join(scriptDirectory, 'generate-certs.sh'), [root, hostname], { stdio: 'ignore' });
    upstream = http.createServer((request, response) => {
      request.resume();
      request.once('end', () => {
        response.writeHead(200, {
          'content-type': 'text/plain',
          'content-length': String(Buffer.byteLength(responseBody)),
        });
        response.end(responseBody);
      });
    });
    const backendPort = await listen(upstream);
    gateway = startGateway({
      certFile: path.join(root, 'tls', 'leaf.cert.pem'),
      keyFile: path.join(root, 'tls', 'leaf.key.pem'),
      hostname,
      port: 0,
      backendPort,
      uploadOrigin: `https://${hostname}:0/`,
    }, { output });
    await once(gateway, 'listening');
    const gatewayPort = gateway.address().port;
    const body = JSON.stringify({ password: bodySecret });
    const success = await gatewayRequest({
      port: gatewayPort,
      ca: fs.readFileSync(path.join(root, 'tls', 'ca.cert.pem')),
      requestPath: `/api/v1/mobile/field/my-work?facilityId=facility-secret&token=${encodeURIComponent(querySecret)}&limit=20`,
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body)),
        authorization: `Bearer ${headerSecret}`,
        cookie: `session=${headerSecret}`,
        'x-company-id': 'company-secret',
        'x-facility-id': 'facility-secret',
      },
      body,
    });
    assert.equal(success.statusCode, 200);
    assert.equal(success.body, responseBody);

    await close(upstream);
    const failure = await gatewayRequest({
      port: gatewayPort,
      ca: fs.readFileSync(path.join(root, 'tls', 'ca.cert.pem')),
      requestPath: `/api/v1/mobile/field/my-work?token=${encodeURIComponent(querySecret)}`,
      headers: { authorization: `Bearer ${headerSecret}`, cookie: `session=${headerSecret}` },
    });
    assert.equal(failure.statusCode, 502);
    await setImmediate();

    const events = lines.map((line) => JSON.parse(line)).filter((entry) => entry.event === 'mobile_e2e_proxy_request');
    assert.equal(events.length, 2);
    assert.deepEqual(Object.keys(events[0]).sort(), [
      'durationMs', 'event', 'method', 'monotonicMs', 'pathname', 'responseBytes', 'sequence', 'status', 'wallTime',
    ]);
    assert.deepEqual(Object.keys(events[1]).sort(), [
      'durationMs', 'event', 'method', 'monotonicMs', 'pathname', 'sequence', 'status', 'wallTime',
    ]);
    assert.equal(events[0].method, 'GET');
    assert.equal(events[0].pathname, '/api/v1/mobile/field/my-work');
    assert.equal(events[0].status, 200);
    assert.equal(events[0].responseBytes, Buffer.byteLength(responseBody));
    assert.equal(events[1].method, 'GET');
    assert.equal(events[1].pathname, '/api/v1/mobile/field/my-work');
    assert.equal(events[1].status, 502);
    assert.ok(events[1].sequence > events[0].sequence);
    for (const event of events) {
      assert.ok(Number.isSafeInteger(event.sequence) && event.sequence > 0);
      assert.ok(Number.isSafeInteger(event.durationMs) && event.durationMs >= 0 && event.durationMs <= 2_147_483_647);
      assert.ok(Number.isSafeInteger(event.monotonicMs) && event.monotonicMs >= 0);
      assert.match(event.wallTime, /^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.\d{3}Z$/);
    }
    const serializedLines = lines.join('');
    for (const secret of [querySecret, headerSecret, bodySecret, responseBody, 'facility-secret', 'company-secret']) {
      assert.doesNotMatch(serializedLines, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
    assert.doesNotMatch(serializedLines, /token=|facilityId=|authorization|cookie|x-company-id|x-facility-id/);
  } finally {
    await close(gateway);
    await close(upstream);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('HTTPS proxy stops a slow upstream when the TLS client closes after its first chunk', async () => {
  const root = fs.mkdtempSync('/tmp/neryth-mobile-e2e.gateway-stream-test-');
  fs.chmodSync(root, 0o700);
  let upstream;
  let gateway;
  let produced = 0;
  let resolveUpstreamClosed;
  const upstreamClosed = new Promise((resolve) => { resolveUpstreamClosed = () => resolve('UPSTREAM_CLOSED'); });
  const lines = [];
  const output = { write(line) { lines.push(line); return true; } };
  const hostname = 'neryth-gateway-stream-test.local';
  const totalChunks = 256;
  const chunk = Buffer.alloc(64 * 1024, 0x6e);
  try {
    execFileSync(path.join(scriptDirectory, 'generate-certs.sh'), [root, hostname], { stdio: 'ignore' });
    upstream = http.createServer((request, response) => {
      request.resume();
      response.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': String(totalChunks * chunk.byteLength),
      });
      const writeChunk = () => {
        if (response.destroyed || response.writableEnded) return;
        if (produced >= totalChunks) {
          response.end();
          return;
        }
        produced += 1;
        if (response.write(chunk)) setImmediate(writeChunk);
        else response.once('drain', writeChunk);
      };
      response.once('close', resolveUpstreamClosed);
      writeChunk();
    });
    const backendPort = await listen(upstream);
    gateway = startGateway({
      certFile: path.join(root, 'tls', 'leaf.cert.pem'),
      keyFile: path.join(root, 'tls', 'leaf.key.pem'),
      hostname,
      port: 0,
      backendPort,
      uploadOrigin: `https://${hostname}:0/`,
    }, { output });
    await once(gateway, 'listening');
    const gatewayPort = gateway.address().port;
    await new Promise((resolve) => {
      const client = https.request({
        hostname: '127.0.0.1', port: gatewayPort, path: '/api/v1/mobile/field/my-work',
        ca: fs.readFileSync(path.join(root, 'tls', 'ca.cert.pem')), rejectUnauthorized: true,
      }, (response) => {
        response.once('error', () => {});
        response.once('data', () => {
          response.destroy();
          client.destroy();
        });
        response.once('close', resolve);
      });
      client.once('error', resolve);
      client.end();
    });
    const closeResult = await Promise.race([upstreamClosed, delay(700, 'UPSTREAM_CLOSE_DEADLINE')]);
    assert.equal(closeResult, 'UPSTREAM_CLOSED');
    const events = lines.map((line) => JSON.parse(line)).filter((entry) => entry.event === 'mobile_e2e_proxy_request');
    assert.equal(events.length, 1);
    assert.equal(events[0].pathname, '/api/v1/mobile/field/my-work');
    assert.equal(events[0].status, 499);
    assert.ok(produced < totalChunks / 4, `upstream drained too much after client close: ${produced}`);
  } finally {
    await close(gateway);
    await close(upstream);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('HTTPS proxy rejects declared and chunked oversized bodies with one safe 413 ledger event each', async () => {
  const root = fs.mkdtempSync('/tmp/neryth-mobile-e2e.gateway-body-limit-test-');
  fs.chmodSync(root, 0o700);
  let upstream;
  let gateway;
  let upstreamRequests = 0;
  let upstreamBytes = 0;
  const lines = [];
  const output = { write(line) { lines.push(line); return true; } };
  const hostname = 'neryth-gateway-body-limit-test.local';
  const querySecret = 'oversized-query-secret';
  const headerSecret = 'oversized-header-secret';
  const bodySecret = 'oversized-body-secret';
  try {
    execFileSync(path.join(scriptDirectory, 'generate-certs.sh'), [root, hostname], { stdio: 'ignore' });
    upstream = http.createServer((request, response) => {
      upstreamRequests += 1;
      request.on('data', (chunk) => { upstreamBytes += chunk.byteLength; });
      request.once('end', () => {
        response.writeHead(200, { 'content-length': '0' });
        response.end();
      });
    });
    const backendPort = await listen(upstream);
    gateway = startGateway({
      certFile: path.join(root, 'tls', 'leaf.cert.pem'),
      keyFile: path.join(root, 'tls', 'leaf.key.pem'),
      hostname,
      port: 0,
      backendPort,
      uploadOrigin: `https://${hostname}:0/`,
    }, { output });
    await once(gateway, 'listening');
    const gatewayPort = gateway.address().port;
    const ca = fs.readFileSync(path.join(root, 'tls', 'ca.cert.pem'));
    const requestPath = `/api/v1/mobile/field/my-work?token=${querySecret}`;
    const declaredBody = Buffer.concat([Buffer.from(bodySecret), Buffer.alloc((1024 * 1024) + 1 - Buffer.byteLength(bodySecret), 0x78)]);
    let declared;
    try {
      declared = await gatewayRequest({
        port: gatewayPort,
        ca,
        requestPath,
        headers: {
          'content-type': 'text/plain',
          'content-length': String(declaredBody.byteLength),
          authorization: `Bearer ${headerSecret}`,
        },
        body: declaredBody,
      });
    } catch (error) {
      throw new Error(`declared oversized request failed: ${error.message}`, { cause: error });
    }
    assert.equal(declared.statusCode, 413);

    const chunkSize = 64 * 1024;
    const chunkCount = Math.ceil((1024 * 1024 + 1) / chunkSize);
    const chunked = await new Promise((resolve, reject) => {
      const request = https.request({
        hostname: '127.0.0.1', port: gatewayPort, path: requestPath, method: 'POST',
        headers: { 'content-type': 'text/plain', authorization: `Bearer ${headerSecret}` },
        ca, rejectUnauthorized: true,
      }, (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.once('end', () => resolve({ statusCode: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      });
      request.once('error', reject);
      for (let index = 0; index < chunkCount; index += 1) {
        const value = index === 0 ? Buffer.from(bodySecret) : Buffer.alloc(chunkSize, 0x78);
        request.write(value);
      }
      request.end();
    });
    assert.equal(chunked.statusCode, 413);

    await setImmediate();
    const events = lines.map((line) => JSON.parse(line)).filter((entry) => entry.event === 'mobile_e2e_proxy_request');
    assert.equal(events.length, 2);
    for (const event of events) {
      assert.equal(event.status, 413);
      assert.equal(event.pathname, '/api/v1/mobile/field/my-work');
    }
    assert.equal(new Set(events.map((event) => event.sequence)).size, 2);
    assert.ok(upstreamRequests <= 1);
    assert.ok(upstreamBytes <= 1024 * 1024);
    const serializedLines = lines.join('');
    for (const secret of [querySecret, headerSecret, bodySecret]) {
      assert.doesNotMatch(serializedLines, new RegExp(secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    }
    assert.doesNotMatch(serializedLines, /token=|authorization|"body"/);
  } finally {
    await close(gateway);
    await close(upstream);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
