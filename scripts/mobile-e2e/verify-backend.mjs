#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

const manifest = JSON.parse(fs.readFileSync(required('NERYTH_MOBILE_E2E_MANIFEST'), 'utf8'));
const password = required('AUDIT_USER_PASSWORD');
const hostname = required('NERYTH_MOBILE_E2E_UPLOAD_HOSTNAME').toLowerCase();
const port = Number(required('NERYTH_MOBILE_E2E_GATEWAY_PORT'));
const ca = fs.readFileSync(required('NERYTH_MOBILE_E2E_CA_CERT_FILE'));
if (!Number.isInteger(port) || port < 1024 || port > 65535 || manifest.runNonce !== required('NERYTH_MOBILE_E2E_RUN_NONCE')) {
  throw new Error('Disposable backend verification identity is invalid');
}

function request(method, requestPath, body, accessToken) {
  return new Promise((resolve, reject) => {
    const encoded = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = {
      host: `${hostname}:${port}`,
      accept: 'application/json',
      'x-neryth-mobile-protocol-version': '2',
      ...(encoded ? { 'content-type': 'application/json', 'content-length': String(encoded.byteLength) } : {}),
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
    };
    const req = https.request({
      hostname: '127.0.0.1', port, servername: hostname, ca, method, path: requestPath, headers,
      rejectUnauthorized: true,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let decoded;
        try { decoded = text ? JSON.parse(text) : null; } catch { return reject(new Error(`Non-JSON response from ${requestPath}`)); }
        if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
          return reject(new Error(`${requestPath} failed with ${res.statusCode}: ${decoded?.error?.code || 'UNKNOWN'}`));
        }
        resolve({ statusCode: res.statusCode, headers: res.headers, body: decoded });
      });
    });
    req.setTimeout(15_000, () => req.destroy(new Error(`Timeout calling ${requestPath}`)));
    req.on('error', reject);
    if (encoded) req.write(encoded);
    req.end();
  });
}

async function putPart(urlValue, bytes, headers) {
  const url = new URL(urlValue);
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== hostname || Number(url.port) !== port) throw new Error('Upload intent escaped disposable gateway');
  return new Promise((resolve, reject) => {
    const requestHeaders = { host: `${hostname}:${port}`, 'content-length': String(bytes.byteLength), ...headers };
    const req = https.request({
      hostname: '127.0.0.1', port, servername: hostname, ca, method: 'PUT', path: `${url.pathname}${url.search}`,
      headers: requestHeaders, rejectUnauthorized: true,
    }, (res) => {
      res.resume();
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`Multipart upload failed with ${res.statusCode}`));
        const etag = res.headers.etag;
        if (typeof etag !== 'string' || etag.length < 3) return reject(new Error('Multipart upload omitted ETag'));
        resolve(etag);
      });
    });
    req.setTimeout(15_000, () => req.destroy(new Error('Multipart upload timed out')));
    req.on('error', reject);
    req.end(bytes);
  });
}

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function retry(operation, attempts = 20) {
  let last;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try { return await operation(); } catch (error) { last = error; await sleep(250); }
  }
  throw last;
}

async function main() {
  const technicianEmail = manifest.fixture?.emails?.technician;
  if (!technicianEmail) throw new Error('Fixture manifest lacks technician identity');
  const installationId = crypto.randomUUID();
  const workspace = await retry(() => request('POST', '/api/v1/mobile/auth/workspace', { workspace: manifest.companyId }));
  const challenge = await retry(() => request('POST', '/api/v1/mobile/auth/challenge', {
    workspaceToken: workspace.body.workspaceToken,
    identifier: technicianEmail,
    installationId,
    deviceName: 'Disposable iOS verifier',
    platform: 'IOS',
    osVersion: 'E2E',
    appVersion: '1.0.0-e2e',
  }));
  const login = await request('POST', '/api/v1/mobile/auth/login', {
    challengeToken: challenge.body.challengeToken,
    identifier: technicianEmail,
    password,
    integritySignals: { provider: 'UNAVAILABLE', verdict: 'NATIVE_ATTESTATION_NOT_COMMISSIONED', generatedAt: new Date().toISOString() },
  });
  const accessToken = login.body.accessToken;
  if (!accessToken || !login.body.refreshToken) throw new Error('Mobile login did not issue a full session');
  const me = await request('GET', '/api/v1/mobile/me', undefined, accessToken);
  const bootstrap = await request('POST', '/api/v1/mobile/bootstrap', {}, accessToken);
  const facilityId = manifest.fixture.facilityId;
  const myWork = await request('GET', `/api/v1/mobile/field/my-work?facilityId=${encodeURIComponent(facilityId)}&limit=20`, undefined, accessToken);
  const workJson = JSON.stringify(myWork.body);
  if (!workJson.includes(manifest.fixture.workOrderId)) throw new Error('Assigned mobile work was absent from production projection');

  // Minimal valid PNG. It traverses the real init -> HTTPS part -> complete -> CLEAN path.
  const evidence = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const sha256 = crypto.createHash('sha256').update(evidence).digest('hex');
  const init = await request('POST', '/api/v1/mobile/attachments/init', {
    protocolVersion: 2,
    schemaVersion: 1,
    clientEvidenceId: crypto.randomUUID(),
    idempotencyKey: `mobile-e2e-${crypto.randomUUID()}`,
    facilityId,
    entityType: 'WorkOrder',
    entityId: manifest.fixture.workOrderId,
    fileName: 'disposable-evidence.png',
    mimeType: 'image/png',
    byteSize: evidence.byteLength,
    sha256,
  }, accessToken);
  if (init.statusCode !== 201 || init.body.initializationStatus !== 'READY' || init.body.multipartIntent?.parts?.length !== 1) {
    throw new Error('Attachment init did not return one ready multipart intent');
  }
  const part = init.body.multipartIntent.parts[0];
  const etag = await putPart(part.url, evidence, part.headers || {});
  const completed = await request('POST', `/api/v1/mobile/attachments/${init.body.descriptor.attachmentId}/complete`, {
    attachmentId: init.body.descriptor.attachmentId,
    uploadId: init.body.multipartIntent.uploadId,
    parts: [{ partNumber: 1, etag }],
  }, accessToken);
  if (completed.body.state !== 'AVAILABLE' || completed.body.scannerStatus !== 'CLEAN' || completed.body.available !== true) {
    throw new Error(`Attachment completion was not CLEAN/AVAILABLE: ${completed.body.state}/${completed.body.scannerStatus}`);
  }
  await request('POST', '/api/v1/mobile/auth/logout', {}, accessToken);
  process.stdout.write(`${JSON.stringify({
    workspace: 'PASS', challenge: 'PASS', login: 'PASS', me: 'PASS', bootstrap: 'PASS', myWork: 'PASS',
    attachment: { init: 'READY', upload: 'PASS', completion: completed.body.state, scanner: completed.body.scannerStatus },
    facilityCount: Array.isArray(me.body.facilities) ? me.body.facilities.length : null,
    leaseCount: Array.isArray(bootstrap.body.leases) ? bootstrap.body.leases.length : null,
  })}\n`);
}

main().catch((error) => {
  process.stderr.write(`mobile E2E backend verification failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 1;
});
