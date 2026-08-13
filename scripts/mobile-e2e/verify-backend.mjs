#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../backend/package.json', import.meta.url));
const WebSocket = require('ws');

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

function request(method, requestPath, body, accessToken, allowError = false, additionalHeaders = {}) {
  return new Promise((resolve, reject) => {
    const encoded = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = {
      host: `${hostname}:${port}`,
      accept: 'application/json',
      'x-neryth-mobile-protocol-version': '2',
      ...(encoded ? { 'content-type': 'application/json', 'content-length': String(encoded.byteLength) } : {}),
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      ...additionalHeaders,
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
        if ((!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) && !allowError) {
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

async function expectCanonicalError(method, requestPath, body, accessToken, statusCode, code) {
  const response = await request(method, requestPath, body, accessToken, true);
  if (response.statusCode !== statusCode || response.body?.error?.code !== code
      || typeof response.body?.error?.message !== 'string' || Object.keys(response.body).join(',') !== 'error') {
    throw new Error(`${requestPath} did not return canonical ${statusCode}/${code}`);
  }
}

function realtime(accessToken, expectSuccess) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let engineOpened = false;
    let authSent = false;
    const socket = new WebSocket(`wss://${hostname}:${port}/ws/?EIO=4&transport=websocket`, {
      ca,
      rejectUnauthorized: true,
      servername: hostname,
      lookup: (_host, options, callback) => {
        if (options?.all) callback(null, [{ address: '127.0.0.1', family: 4 }]);
        else callback(null, '127.0.0.1', 4);
      },
      origin: required('NERYTH_MOBILE_E2E_UPLOAD_ORIGIN').replace(/\/$/, ''),
      handshakeTimeout: 5_000,
    });
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => {
      finish(new Error('WSS verification timed out'));
    }, 7_000);
    socket.on('message', (data) => {
      const packet = Buffer.from(data).toString('utf8');
      if (packet.startsWith('0')) {
        engineOpened = true;
        authSent = true;
        socket.send(`40/mobile,${JSON.stringify({ accessToken })}`);
      } else if (packet === '2') {
        socket.send('3');
      } else if (packet.startsWith('40/mobile,')) {
        if (!expectSuccess) finish(new Error('Invalid mobile WSS credential connected'));
        else finish(null, 'CONNECTED');
      } else if (packet.startsWith('44/mobile,')) {
        if (expectSuccess) finish(new Error('Authenticated mobile WSS was rejected'));
        else finish(null, 'REJECTED');
      }
    });
    socket.on('unexpected-response', (_request, response) => {
      response.resume();
      finish(new Error(`Mobile WSS handshake failed before authentication: ${response.statusCode}`));
    });
    socket.on('close', () => {
      if (!settled) finish(new Error(`Mobile WSS closed before an explicit authentication result (${engineOpened}/${authSent})`));
    });
    socket.on('error', (error) => finish(new Error(`Mobile WSS transport failed: ${error.message}`)));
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
  const scope = manifest.fixture.scope;
  if (login.body.deviceId === scope.otherDeviceId || login.body.deviceId === scope.decoyDeviceId
      || typeof login.body.deviceSessionId !== 'string') {
    throw new Error('Mobile login device binding is not unique to the active verifier');
  }
  if (me.body?.principal?.companyId !== manifest.companyId
      || me.body.principal.principalId !== manifest.fixture.principalIds.technician
      || me.body.principal.role !== 'TECHNICIAN'
      || JSON.stringify(me.body.principal.assignedFacilityIds) !== JSON.stringify([facilityId])
      || me.body.facilities?.length !== 1
      || me.body.facilities[0]?.id !== facilityId
      || me.body.facilities[0]?.manifest?.companyId !== manifest.companyId
      || me.body.facilities[0]?.manifest?.facilityId !== facilityId
      || me.body.facilities[0]?.manifest?.sector !== 'MARITIME') {
    throw new Error('Authoritative /mobile/me principal, role, company or facility snapshot is not exact');
  }
  const manifestCapabilities = me.body.facilities[0].manifest.capabilities;
  if (!manifestCapabilities || manifestCapabilities['work-orders.read'] !== true
      || manifestCapabilities['work-orders.write'] !== true
      || Object.keys(manifestCapabilities).length < 8) {
    throw new Error('Authoritative facility capability manifest is incomplete');
  }
  if (bootstrap.body?.principal?.principalId !== manifest.fixture.principalIds.technician
      || bootstrap.body.principal.companyId !== manifest.companyId
      || bootstrap.body.facilities?.length !== 1 || bootstrap.body.facilities[0]?.id !== facilityId
      || bootstrap.body.leases?.length !== 1) {
    throw new Error('Bootstrap principal/facility/lease shape is not exact');
  }
  const lease = bootstrap.body.leases[0].lease;
  if (lease.companyId !== manifest.companyId || lease.principalId !== manifest.fixture.principalIds.technician
      || lease.facilityId !== facilityId || lease.deviceId !== login.body.deviceId
      || lease.authzVersion !== bootstrap.body.principal.authzVersion
      || !Array.isArray(lease.allowedOperationTypes)
      || !['WORK_ORDER_START', 'CHECKLIST_ITEM_CAS', 'MEASUREMENT_APPEND'].every((value) => lease.allowedOperationTypes.includes(value))) {
    throw new Error('Offline lease is not bound to the exact principal, facility, device and capabilities');
  }
  const myWork = await request('GET', `/api/v1/mobile/field/my-work?facilityId=${encodeURIComponent(facilityId)}&limit=20`, undefined, accessToken);
  if (myWork.body?.changes?.length !== 1) throw new Error('My Work must contain exactly one assigned work projection');
  const work = myWork.body.changes[0];
  if (work.entityType !== 'WorkOrder' || work.entityId !== manifest.fixture.workOrderId
      || work.payload?.companyId !== manifest.companyId
      || work.payload?.principalId !== manifest.fixture.principalIds.technician
      || work.payload?.facilityId !== facilityId
      || work.payload?.workOrderId !== manifest.fixture.workOrderId
      || work.payload?.projection !== 'ASSIGNED_WORK'
      || JSON.stringify(work.payload?.checklistItems?.map((item) => item.id)) !== JSON.stringify(manifest.fixture.checklistItemIds)) {
    throw new Error('Assigned My Work projection is not exact');
  }
  const workJson = JSON.stringify(myWork.body);
  for (const forbiddenId of [scope.otherPrincipalWorkOrderId, scope.unauthorizedFacilityWorkOrderId, scope.decoyWorkOrderId]) {
    if (workJson.includes(forbiddenId)) throw new Error('My Work leaked a cross-scope work record');
  }
  const spoofedCompanyWork = await request(
    'GET', `/api/v1/mobile/field/my-work?facilityId=${encodeURIComponent(facilityId)}&limit=20`,
    undefined, accessToken, false, { 'x-company-id': scope.decoyCompanyId },
  );
  if (spoofedCompanyWork.body?.changes?.length !== 1
      || spoofedCompanyWork.body.changes[0]?.entityId !== manifest.fixture.workOrderId
      || spoofedCompanyWork.body.changes[0]?.payload?.companyId !== manifest.companyId
      || JSON.stringify(spoofedCompanyWork.body).includes(scope.decoyCompanyId)) {
    throw new Error('Client-supplied company authority changed the mobile tenant scope');
  }

  await expectCanonicalError(
    'GET', `/api/v1/mobile/field/my-work?facilityId=${encodeURIComponent(scope.unauthorizedFacilityId)}&limit=20`,
    undefined, accessToken, 404, 'MOBILE_FACILITY_NOT_FOUND',
  );
  await expectCanonicalError(
    'GET', `/api/v1/mobile/field/work-orders/${scope.otherPrincipalWorkOrderId}?facilityId=${encodeURIComponent(facilityId)}`,
    undefined, accessToken, 404, 'MOBILE_WORK_ORDER_NOT_FOUND',
  );
  await expectCanonicalError(
    'GET', `/api/v1/mobile/field/work-orders/${scope.decoyWorkOrderId}?facilityId=${encodeURIComponent(facilityId)}`,
    undefined, accessToken, 404, 'MOBILE_WORK_ORDER_NOT_FOUND',
  );
  await expectCanonicalError('DELETE', `/api/v1/mobile/devices/${scope.otherDeviceId}`, undefined, accessToken, 404, 'MOBILE_DEVICE_NOT_FOUND');
  await expectCanonicalError('DELETE', `/api/v1/mobile/devices/${scope.decoyDeviceId}`, undefined, accessToken, 404, 'MOBILE_DEVICE_NOT_FOUND');

  await realtime(accessToken, true);
  await realtime('not-a-valid-mobile-access-token', false);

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
    isolation: { tenant: 'PASS', facility: 'PASS', principal: 'PASS', device: 'PASS', clientCompanyAuthorityIgnored: 'PASS', unchangedScopeDigest: 'PENDING_RUNNER' },
    realtime: { authenticatedWss: 'PASS', invalidCredential: 'REJECTED' },
    attachment: { init: 'READY', upload: 'PASS', completion: completed.body.state, scanner: completed.body.scannerStatus },
    facilityCount: Array.isArray(me.body.facilities) ? me.body.facilities.length : null,
    leaseCount: Array.isArray(bootstrap.body.leases) ? bootstrap.body.leases.length : null,
  })}\n`);
}

main().catch((error) => {
  process.stderr.write(`mobile E2E backend verification failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 1;
});
