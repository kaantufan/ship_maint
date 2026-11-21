#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import { createRequire } from 'node:module';
import {
  assertExactScenarioProjectionSet,
  assertExecutableAssignedWorkProjection,
} from './verify-backend-contract.mjs';

const require = createRequire(new URL('../../backend/package.json', import.meta.url));
const WebSocket = require('ws');
// The same built shared schemas the mobile client parses every response with.
const sharedMobile = await import(new URL('../../shared/dist/types/mobile/index.js', import.meta.url));
const contractParse = {};

function parseShared(label, schemaName, body) {
  const result = sharedMobile[schemaName].safeParse(body);
  if (!result.success) {
    const issues = result.error.issues.slice(0, 3).map((issue) => `${issue.path.join('.')}:${issue.code}`).join(', ');
    throw new Error(`${label} response does not parse with shared ${schemaName} (${issues})`);
  }
  contractParse[label] = 'PASS';
  return result.data;
}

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
      'x-neryth-mobile-contract-version': '2',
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

async function putPart(part, bytes, headers) {
  const urlValue = part.url;
  const url = new URL(urlValue);
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== hostname || Number(url.port) !== port) throw new Error('Upload intent escaped disposable gateway');
  return new Promise((resolve, reject) => {
    const requestHeaders = {
      host: `${hostname}:${port}`,
      'content-length': String(part.byteLength),
      'content-range': `bytes ${part.byteStart}-${part.byteEndExclusive - 1}/${bytes.byteLength}`,
      ...headers,
    };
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
    req.end(bytes.subarray(part.byteStart, part.byteEndExclusive));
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

async function loginPersona({ companyId, email, label, platform = 'IOS' }) {
  const installationId = crypto.randomUUID();
  const workspace = await retry(() => request('POST', '/api/v1/mobile/auth/workspace', { workspace: companyId }));
  const challenge = await retry(() => request('POST', '/api/v1/mobile/auth/challenge', {
    workspaceToken: workspace.body.workspaceToken,
    identifier: email,
    installationId,
    deviceName: `Disposable ${label} verifier`,
    platform,
    osVersion: 'E2E',
    appVersion: '1.0.0-e2e',
  }));
  let login;
  try {
    login = await request('POST', '/api/v1/mobile/auth/login', {
      challengeToken: challenge.body.challengeToken,
      identifier: email,
      password,
      integritySignals: {
        provider: 'UNAVAILABLE', verdict: 'NATIVE_ATTESTATION_NOT_COMMISSIONED', generatedAt: new Date().toISOString(),
      },
    });
  } catch (error) {
    throw new Error(`${label} mobile login failed: ${error instanceof Error ? error.message : 'unknown error'}`, { cause: error });
  }
  parseShared('workspace', 'MobileWorkspaceResponseSchema', workspace.body);
  parseShared('challenge', 'MobileChallengeResponseSchema', challenge.body);
  parseShared(`login:${label}`, 'MobileLoginV2ResponseSchema', login.body);
  return { workspace, challenge, login, installationId };
}

async function main() {
  if (manifest.schemaVersion !== 2 || manifest.fixture?.scenarios?.baseline?.workOrderIds?.length !== 1
      || !manifest.fixture?.accounts?.readOnly || !manifest.fixture?.accounts?.privacy) {
    throw new Error('Fixture manifest v2 scenario graph is incomplete');
  }
  const technicianEmail = manifest.fixture?.emails?.technician;
  if (!technicianEmail) throw new Error('Fixture manifest lacks technician identity');
  const { login } = await loginPersona({
    companyId: manifest.companyId, email: technicianEmail, label: 'iOS',
  });
  const accessToken = login.body.accessToken;
  if (!accessToken || !login.body.refreshToken) throw new Error('Mobile login did not issue a full session');
  const me = await request('GET', '/api/v1/mobile/me', undefined, accessToken);
  const bootstrap = await request('POST', '/api/v1/mobile/bootstrap', {}, accessToken);
  parseShared('me', 'MobileMeV2ResponseSchema', me.body);
  parseShared('bootstrap', 'MobileBootstrapV2ResponseSchema', bootstrap.body);
  const facilityId = manifest.fixture.facilityId;
  const secondaryFacilityId = manifest.fixture.scenarios.multiWork.facilityId;
  const scope = manifest.fixture.scope;
  if (login.body.deviceId === scope.otherDeviceId || login.body.deviceId === scope.decoyDeviceId
      || typeof login.body.deviceSessionId !== 'string') {
    throw new Error('Mobile login device binding is not unique to the active verifier');
  }
  if (me.body?.principal?.companyId !== manifest.companyId
      || me.body.principal.principalId !== manifest.fixture.principalIds.technician
      || me.body.principal.role !== 'TECHNICIAN'
      || JSON.stringify([...me.body.principal.assignedFacilityIds].sort())
        !== JSON.stringify([facilityId, secondaryFacilityId].sort())
      || me.body.facilities?.length !== 2
      || ![facilityId, secondaryFacilityId].every((id) => me.body.facilities.some((item) => (
        item.id === id && item.manifest?.companyId === manifest.companyId
        && item.manifest?.facilityId === id && item.manifest?.sector === 'MARITIME'
      )))) {
    throw new Error('Authoritative /mobile/me principal, role, company or facility snapshot is not exact');
  }
  const primaryFacility = me.body.facilities.find((item) => item.id === facilityId);
  const manifestCapabilities = primaryFacility?.manifest?.capabilities;
  if (!manifestCapabilities || manifestCapabilities['work-orders.read'] !== true
      || manifestCapabilities['work-orders.write'] !== true
      || Object.keys(manifestCapabilities).length < 8) {
    throw new Error('Authoritative facility capability manifest is incomplete');
  }
  if (bootstrap.body?.principal?.principalId !== manifest.fixture.principalIds.technician
      || bootstrap.body.principal.companyId !== manifest.companyId
      || bootstrap.body.facilities?.length !== 2
      || bootstrap.body.leases?.length !== 2) {
    throw new Error('Bootstrap principal/facility/lease shape is not exact');
  }
  const lease = bootstrap.body.leases.find((candidate) => candidate.lease?.facilityId === facilityId)?.lease;
  if (!lease) throw new Error('Bootstrap omitted the baseline facility lease');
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
  const assignedWorkContract = assertExecutableAssignedWorkProjection(work, manifest);
  assertExactScenarioProjectionSet(myWork.body.changes, manifest, 'baseline');
  const multiWork = await request(
    'GET', `/api/v1/mobile/field/my-work?facilityId=${encodeURIComponent(secondaryFacilityId)}&limit=20`,
    undefined, accessToken,
  );
  const multiWorkContract = assertExactScenarioProjectionSet(multiWork.body?.changes, manifest, 'multiWork');
  parseShared('myWork', 'MobileChangePageSchema', myWork.body);
  parseShared('myWorkSecondaryFacility', 'MobileChangePageSchema', multiWork.body);
  const workDetail = await request(
    'GET', `/api/v1/mobile/field/work-orders/${manifest.fixture.workOrderId}?facilityId=${encodeURIComponent(facilityId)}&limit=1`,
    undefined, accessToken,
  );
  if (parseShared('workOrderDetail', 'MobileWorkOrderDetailResponseSchema', workDetail.body).workOrder.id
      !== manifest.fixture.workOrderId) {
    throw new Error('Work-order detail returned a different record');
  }
  const technicianInbox = await request(
    'GET', `/api/v1/mobile/field/inbox?facilityId=${encodeURIComponent(facilityId)}&limit=20`, undefined, accessToken,
  );
  parseShared('inbox', 'MobileInboxResponseSchema', technicianInbox.body);
  const qr = parseShared('qrAuthorize', 'MobileQrAuthorizationResponseSchema', (await request(
    'POST', '/api/v1/mobile/field/qr/authorize',
    // Labels printed by qrCodeService.buildScanUrl carry an absolute https origin.
    { protocolVersion: 2, schemaVersion: 1, facilityId, qrValue: `https://labels.invalid/scan/facility/${facilityId}` },
    accessToken,
  )).body);
  if (qr.target !== 'FACILITY' || qr.recordId !== facilityId) throw new Error('QR authorization resolved a different record');
  for (const [target, recordId] of [['INBOX', undefined], ['WORK_ORDER', manifest.fixture.workOrderId]]) {
    const deepLink = parseShared(`deepLink:${target}`, 'MobileDeepLinkAuthorizationResponseSchema', (await request(
      'POST', '/api/v1/mobile/deep-links/authorize',
      { protocolVersion: 2, schemaVersion: 1, facilityId, target, ...(recordId ? { recordId } : {}) },
      accessToken,
    )).body);
    if (recordId && !deepLink.path.includes(recordId)) throw new Error('Deep-link authorization resolved a different record');
  }
  const operationsDenied = await request(
    'GET', `/api/v1/mobile/field/operations?facilityId=${encodeURIComponent(facilityId)}&limit=50`,
    undefined, accessToken, true,
  );
  if (operationsDenied.statusCode !== 403
      || parseShared('operationsForbidden', 'CanonicalApiErrorSchema', operationsDenied.body).error.code
        !== 'MOBILE_OPERATIONAL_VIEW_FORBIDDEN') {
    throw new Error('Non-admin operational projection was not a canonical 403');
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
  const deviceList = await request('GET', '/api/v1/mobile/devices', undefined, accessToken);
  parseShared('devices', 'MobileDeviceListResponseSchema', deviceList.body);
  const revokeTargetId = manifest.fixture.scenarios.deviceRevocation.targetDeviceId;
  if (!Array.isArray(deviceList.body?.devices)
      || !deviceList.body.devices.some((device) => device.deviceId === revokeTargetId && device.isCurrent === false)
      || deviceList.body.devices.some((device) => [scope.otherDeviceId, scope.decoyDeviceId].includes(device.deviceId))) {
    throw new Error('Same-principal revoke target or device isolation fixture is not exact');
  }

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
    fileName: 'disposable-signature.png',
    evidenceKind: 'SIGNATURE',
    mimeType: 'image/png',
    byteSize: evidence.byteLength,
    sha256,
  }, accessToken);
  if (init.statusCode !== 201 || init.body.initializationStatus !== 'READY' || init.body.multipartIntent?.parts?.length !== 1) {
    throw new Error('Attachment init did not return one ready multipart intent');
  }
  parseShared('attachmentInit', 'MobileAttachmentInitResponseSchema', init.body);
  const part = init.body.multipartIntent.parts[0];
  const etag = await putPart(part, evidence, part.headers || {});
  const completed = await request('POST', `/api/v1/mobile/attachments/${init.body.descriptor.attachmentId}/complete`, {
    attachmentId: init.body.descriptor.attachmentId,
    uploadId: init.body.multipartIntent.uploadId,
    parts: [{ partNumber: 1, etag }],
  }, accessToken);
  if (completed.body.state !== 'AVAILABLE' || completed.body.scannerStatus !== 'CLEAN' || completed.body.available !== true) {
    throw new Error(`Attachment completion was not CLEAN/AVAILABLE: ${completed.body.state}/${completed.body.scannerStatus}`);
  }
  parseShared('attachmentComplete', 'MobileAttachmentCompleteResponseSchema', completed.body);
  const refreshed = parseShared('refresh', 'MobileRefreshV2ResponseSchema', (await request(
    'POST', '/api/v1/mobile/auth/refresh', { refreshToken: login.body.refreshToken },
  )).body);
  parseShared('meAfterRefresh', 'MobileMeV2ResponseSchema', (await request(
    'GET', '/api/v1/mobile/me', undefined, refreshed.accessToken,
  )).body);
  parseShared('logout', 'MobileDeviceRevocationResponseSchema', (await request(
    'POST', '/api/v1/mobile/auth/logout', {}, refreshed.accessToken,
  )).body);

  const conflictScenario = manifest.fixture.scenarios.multipartConflict;
  const conflictLogin = (await loginPersona({
    companyId: manifest.companyId,
    email: manifest.fixture.emails.otherTechnician,
    label: 'conflict',
    platform: 'ANDROID',
  })).login.body;
  if (conflictLogin.outcome !== 'SESSION' || !conflictLogin.accessToken) {
    throw new Error('Conflict fixture principal did not receive a full session');
  }
  const conflictWork = await request(
    'GET', `/api/v1/mobile/field/my-work?facilityId=${encodeURIComponent(conflictScenario.facilityId)}&limit=20`,
    undefined, conflictLogin.accessToken,
  );
  const conflictWorkContract = assertExactScenarioProjectionSet(
    conflictWork.body?.changes, manifest, 'multipartConflict',
  );
  if (conflictWork.body.changes[0]?.payload?.baseVersion !== String(conflictScenario.expectedVersion)) {
    throw new Error('Conflict fixture did not expose the exact pre-injection base version');
  }
  await request('POST', '/api/v1/mobile/auth/logout', {}, conflictLogin.accessToken);

  const approvalScenario = manifest.fixture.scenarios.approval;
  const managerLogin = (await loginPersona({
    companyId: manifest.companyId,
    email: manifest.fixture.emails.manager,
    label: 'approval-manager',
  })).login.body;
  if (managerLogin.outcome !== 'SESSION' || !managerLogin.accessToken) {
    throw new Error('Approval fixture manager did not receive a full session');
  }
  const approvalInbox = await request(
    'GET', `/api/v1/mobile/field/inbox?facilityId=${encodeURIComponent(approvalScenario.facilityId)}&limit=20`,
    undefined, managerLogin.accessToken,
  );
  if (!Array.isArray(approvalInbox.body?.items)
      || !approvalInbox.body.items.some((item) => item.kind === 'WORK_ORDER'
        && item.recordId === approvalScenario.workOrderId && item.state === 'COMPLETED')) {
    throw new Error('Approval fixture is absent from the supervisor inbox');
  }
  parseShared('managerInbox', 'MobileInboxResponseSchema', approvalInbox.body);
  await request('POST', '/api/v1/mobile/auth/logout', {}, managerLogin.accessToken);

  const readOnlyAccount = manifest.fixture.accounts.readOnly;
  const readOnlyLogin = (await loginPersona({
    companyId: readOnlyAccount.companyId,
    email: readOnlyAccount.email,
    label: 'read-only',
  })).login.body;
  if (readOnlyLogin.outcome !== 'SESSION'
      || readOnlyLogin.accountAccess?.state !== 'READ_ONLY_GRACE'
      || readOnlyLogin.accountAccess?.mode !== 'READ_ONLY'
      || readOnlyLogin.accountAccess?.checkoutEnabled !== false
      || !readOnlyLogin.accessToken || !readOnlyLogin.refreshToken) {
    throw new Error('Read-only fixture did not produce an exact contract-v2 session');
  }
  const readOnlyMe = await request('GET', '/api/v1/mobile/me', undefined, readOnlyLogin.accessToken);
  const readOnlyBootstrap = await request('POST', '/api/v1/mobile/bootstrap', {}, readOnlyLogin.accessToken);
  if (readOnlyMe.body?.principal?.companyId !== readOnlyAccount.companyId
      || readOnlyMe.body?.principal?.principalId !== readOnlyAccount.principalId
      || readOnlyMe.body?.accountAccess?.mode !== 'READ_ONLY'
      || readOnlyMe.body?.facilities?.length !== 1
      || readOnlyMe.body.facilities[0]?.id !== readOnlyAccount.facilityId
      || readOnlyBootstrap.body?.leases?.length !== 0) {
    throw new Error('Read-only account snapshot or offline-lease boundary is not exact');
  }
  await expectCanonicalError(
    'POST', '/api/v1/mobile/attachments/init', {}, readOnlyLogin.accessToken,
    403, 'MOBILE_ACCOUNT_READ_ONLY',
  );
  await request('POST', '/api/v1/mobile/auth/logout', {}, readOnlyLogin.accessToken);

  const privacyAccount = manifest.fixture.accounts.privacy;
  const privacyLogin = (await loginPersona({
    companyId: privacyAccount.companyId,
    email: privacyAccount.email,
    label: 'privacy-only',
  })).login.body;
  if (privacyLogin.outcome !== 'PRIVACY_ONLY'
      || privacyLogin.access !== 'PRIVACY_STATUS_ONLY'
      || typeof privacyLogin.privacyStatusToken !== 'string'
      || privacyLogin.accessToken !== undefined || privacyLogin.refreshToken !== undefined) {
    throw new Error('Privacy fixture did not remain outside the normal mobile session vault');
  }
  const privacyCurrent = await request(
    'GET', '/api/v1/mobile/privacy/deletion-requests/current', undefined, privacyLogin.privacyStatusToken,
  );
  if (privacyCurrent.body?.deletionRequest?.deletionRequestId !== privacyAccount.deletionRequestId
      || privacyCurrent.body.deletionRequest.status !== 'PSEUDONYMIZATION_PENDING'
      || privacyCurrent.body.deletionRequest.pseudonymizationComplete !== false) {
    throw new Error('Privacy status token did not resolve the exact deletion request');
  }
  parseShared('deletionRequestCurrent', 'MobileDeletionRequestCurrentResponseSchema', privacyCurrent.body);
  process.stdout.write(`${JSON.stringify({
    workspace: 'PASS', challenge: 'PASS', login: 'PASS', me: 'PASS', bootstrap: 'PASS', myWork: 'PASS',
    assignedWorkContract, multiWorkContract,
    accounts: { readOnly: 'PASS', privacy: 'PASS' },
    scenarios: { multiWork: multiWorkContract, conflict: conflictWorkContract, approval: 'PASS' },
    devices: { samePrincipalRevokeTarget: 'PASS' },
    isolation: { tenant: 'PASS', facility: 'PASS', principal: 'PASS', device: 'PASS', clientCompanyAuthorityIgnored: 'PASS', unchangedScopeDigest: 'PENDING_RUNNER' },
    realtime: { authenticatedWss: 'PASS', invalidCredential: 'REJECTED' },
    contractParse,
    attachment: { init: 'READY', upload: 'PASS', completion: completed.body.state, scanner: completed.body.scannerStatus },
    facilityCount: Array.isArray(me.body.facilities) ? me.body.facilities.length : null,
    leaseCount: Array.isArray(bootstrap.body.leases) ? bootstrap.body.leases.length : null,
  })}\n`);
}

main().catch((error) => {
  process.stderr.write(`mobile E2E backend verification failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 1;
});
