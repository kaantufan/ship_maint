import http from 'k6/http';
import ws from 'k6/ws';
import exec from 'k6/execution';
import crypto from 'k6/crypto';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
import { assertAliasCompanyBijection, assertGloballyUniqueExpectedEventIds, requiredReconnectEventsPerAccount } from './credential-contract.mjs';
import { assertNotProductionTarget, isLocalTarget, parseCanonicalOrigin, validateDnsResolutionReceipt } from './target-guard.mjs';

const PROFILE = __ENV.NERYTH_MOBILE_LOAD_PROFILE || 'dry-run';
const IS_DISTRIBUTED = PROFILE === 'distributed';
const CREDENTIALS_PATH = __ENV.NERYTH_MOBILE_CREDENTIALS_FILE || '';
const rawCredentialsText = CREDENTIALS_PATH
  ? open(CREDENTIALS_PATH)
  : JSON.stringify({ schemaVersion: 1, environment: 'missing synthetic non-production credentials', targetBaseUrl: 'http://127.0.0.1:3001', syntheticOnly: true, sessionAccounts: [], reconnectAccounts: [] });
const rawCredentials = JSON.parse(rawCredentialsText);
const DNS_RECEIPT_PATH = __ENV.NERYTH_DNS_RECEIPT_FILE || '';
const rawDnsReceiptText = DNS_RECEIPT_PATH ? open(DNS_RECEIPT_PATH) : '';
const rawDnsReceipt = rawDnsReceiptText ? JSON.parse(rawDnsReceiptText) : null;
const sessionAccounts = rawCredentials.sessionAccounts || [];
const reconnectAccounts = rawCredentials.reconnectAccounts || [];
const accounts = [...sessionAccounts, ...reconnectAccounts];
const tenantAliases = [...new Set(accounts.map((account) => account.tenantAlias))].sort();
const sessionTenantAliases = [...new Set(sessionAccounts.map((account) => account.tenantAlias))].sort();
const reconnectTenantAliases = [...new Set(reconnectAccounts.map((account) => account.tenantAlias))].sort();

const SESSION_TARGET = 25000;
const RECONNECTS_PER_MINUTE = 5000;
const DEFAULT_DURATION_MINUTES = 15;
const SESSION_HOLD_SECONDS = IS_DISTRIBUTED ? 900 : 3;
const RECONNECT_HOLD_SECONDS = 2;
const PROTOCOL_VERSION = __ENV.NERYTH_MOBILE_PROTOCOL_VERSION || '2';
const LOAD_RUN_ID = __ENV.NERYTH_LOAD_RUN_ID || (IS_DISTRIBUTED ? '' : 'dry-local');
const LOAD_SEGMENT_ID = __ENV.NERYTH_LOAD_SEGMENT_ID || (IS_DISTRIBUTED ? '' : 'dry-local');
const EXECUTION_IDENTITY_SHA256 = __ENV.NERYTH_EXECUTION_IDENTITY_SHA256 || (IS_DISTRIBUTED ? '' : '0'.repeat(64));
const SOURCE_COMMIT = __ENV.NERYTH_SOURCE_COMMIT || (IS_DISTRIBUTED ? '' : '0'.repeat(40));
const K6_VERSION_SHA256 = __ENV.NERYTH_K6_VERSION_SHA256 || (IS_DISTRIBUTED ? '' : '0'.repeat(64));
const RUNTIME_HARNESS_CONTRACT_SHA256 = crypto.sha256([
  open('./mobile-capacity.js'),
  open('./credential-contract.mjs'),
  open('./credentials.schema.json'),
  open('./run.sh'),
  open('./analyze-summary.mjs'),
  open('./validate-reconciliation.mjs'),
  open('./reconciliation.schema.json'),
  open('./target-guard.mjs'),
  open('./dns-resolution-receipt.schema.json'),
].join('\0'), 'hex');
const COMMITTED_HARNESS_CONTRACT_SHA256 = __ENV.NERYTH_COMMITTED_HARNESS_CONTRACT_SHA256
  || (IS_DISTRIBUTED ? '' : RUNTIME_HARNESS_CONTRACT_SHA256);
const HARNESS_CONTRACT_SHA256 = RUNTIME_HARNESS_CONTRACT_SHA256;
const CREDENTIAL_CONFIG_SHA256 = crypto.sha256(rawCredentialsText, 'hex');
const DNS_RECEIPT_SHA256 = rawDnsReceiptText ? crypto.sha256(rawDnsReceiptText, 'hex') : '0'.repeat(64);
const TARGET = parseCanonicalOrigin(rawCredentials.targetBaseUrl);
const TARGET_ORIGIN = TARGET.origin;
const DEFAULT_RECONNECT_TARGET = RECONNECTS_PER_MINUTE * DEFAULT_DURATION_MINUTES;
const DEFAULT_SOCKET_TARGET = SESSION_TARGET + DEFAULT_RECONNECT_TARGET;
const MIN_WS_ACCEPTED = Number(__ENV.NERYTH_MIN_WS_ACCEPTED || (IS_DISTRIBUTED ? DEFAULT_SOCKET_TARGET : 3));
const MIN_SUBSCRIBE_ACKS = Number(__ENV.NERYTH_MIN_SUBSCRIBE_ACKS || MIN_WS_ACCEPTED);
const MIN_REALTIME_DELIVERIES = Number(__ENV.NERYTH_MIN_REALTIME_DELIVERIES || MIN_WS_ACCEPTED);
const MIN_RECONNECT_ATTEMPTS = Number(__ENV.NERYTH_MIN_RECONNECT_ATTEMPTS || (IS_DISTRIBUTED ? DEFAULT_RECONNECT_TARGET : 2));
const MIN_HTTP_ACCEPTANCE = 0.99;
const RECONNECT_PREALLOCATED_VUS = Number(__ENV.NERYTH_RECONNECT_PREALLOCATED_VUS || (IS_DISTRIBUTED ? 1000 : 1));
const RECONNECT_MAX_VUS = Number(__ENV.NERYTH_RECONNECT_MAX_VUS || (IS_DISTRIBUTED ? 5000 : 2));
const RUN_IDENTITY_SHA256 = crypto.sha256([
  LOAD_RUN_ID,
  SOURCE_COMMIT,
  HARNESS_CONTRACT_SHA256,
  CREDENTIAL_CONFIG_SHA256,
  DNS_RECEIPT_SHA256,
  K6_VERSION_SHA256,
  TARGET_ORIGIN,
  EXECUTION_IDENTITY_SHA256,
  PROTOCOL_VERSION,
  String(MIN_WS_ACCEPTED),
  String(MIN_SUBSCRIBE_ACKS),
  String(MIN_REALTIME_DELIVERIES),
  String(MIN_RECONNECT_ATTEMPTS),
  String(RECONNECT_PREALLOCATED_VUS),
  String(RECONNECT_MAX_VUS),
].join('\0'), 'hex');

const scopeViolations = new Counter('mobile_scope_violations');
const duplicateEvents = new Counter('mobile_duplicate_events');
const malformedBackpressure = new Counter('mobile_malformed_backpressure');
const unexpectedResponses = new Counter('mobile_unexpected_responses');
const unexpectedRealtimeEvents = new Counter('mobile_unexpected_realtime_events');
const requestAccepted = new Rate('mobile_http_accepted');
const requestBackpressure = new Counter('mobile_http_backpressure');
const websocketAttempts = new Counter('mobile_ws_attempts');
const websocketAccepted = new Counter('mobile_ws_accepted');
const websocketBackpressure = new Counter('mobile_ws_backpressure');
const sessionWebsocketDuration = new Trend('mobile_session_ws_duration', true);
const reconnectWebsocketDuration = new Trend('mobile_reconnect_ws_duration', true);
const websocketConnectLatency = new Trend('mobile_ws_connect_latency', true);
const websocketSubscribeAttempts = new Counter('mobile_ws_subscribe_attempts');
const websocketSubscribeAcks = new Counter('mobile_ws_subscribe_acks');
const websocketSubscribeSuccess = new Rate('mobile_ws_subscribe_success');
const expectedRealtimeEvents = new Counter('mobile_realtime_expected_events');
const reconnectAttempts = new Counter('mobile_reconnect_attempts');
const reconnectWebsocketAccepted = new Counter('mobile_reconnect_ws_accepted');
const reconnectSubscribeAcks = new Counter('mobile_reconnect_subscribe_acks');
const reconnectExpectedEvents = new Counter('mobile_reconnect_expected_events');
const mobileRunMarker = new Counter('mobile_run_marker');
const seenRealtimeDeliveries = new Set();

const fairnessThresholds = {};
for (const tenant of tenantAliases) {
  fairnessThresholds[`mobile_ws_attempts{tenant:${tenant}}`] = ['count>0'];
  fairnessThresholds[`mobile_ws_accepted{tenant:${tenant}}`] = ['count>0'];
  fairnessThresholds[`mobile_ws_subscribe_acks{tenant:${tenant}}`] = ['count>0'];
  fairnessThresholds[`mobile_realtime_expected_events{tenant:${tenant}}`] = ['count>0'];
}
for (const tenant of reconnectTenantAliases) {
  fairnessThresholds[`mobile_reconnect_attempts{tenant:${tenant}}`] = ['count>0'];
  fairnessThresholds[`mobile_reconnect_ws_accepted{tenant:${tenant}}`] = ['count>0'];
  fairnessThresholds[`mobile_reconnect_subscribe_acks{tenant:${tenant}}`] = ['count>0'];
  fairnessThresholds[`mobile_reconnect_expected_events{tenant:${tenant}}`] = ['count>0'];
}

export const options = {
  discardResponseBodies: true,
  scenarios: IS_DISTRIBUTED
    ? {
        authenticated_sessions: {
          executor: 'constant-vus',
          exec: 'authenticatedSession',
          vus: SESSION_TARGET,
          duration: '15m',
          gracefulStop: '30s',
        },
        reconnect_arrivals: {
          executor: 'constant-arrival-rate',
          exec: 'reconnectAttempt',
          rate: RECONNECTS_PER_MINUTE,
          timeUnit: '1m',
          duration: '15m',
          preAllocatedVUs: RECONNECT_PREALLOCATED_VUS,
          maxVUs: RECONNECT_MAX_VUS,
          gracefulStop: '30s',
        },
      }
    : {
        dry_http: { executor: 'per-vu-iterations', exec: 'dryHttp', vus: 1, iterations: 1, maxDuration: '30s' },
        dry_websocket: { executor: 'per-vu-iterations', exec: 'authenticatedSession', vus: 1, iterations: 1, maxDuration: '30s' },
        dry_reconnect: { executor: 'constant-arrival-rate', exec: 'reconnectAttempt', rate: 2, timeUnit: '1m', duration: '1m', preAllocatedVUs: 1, maxVUs: 2 },
      },
  thresholds: {
    mobile_scope_violations: ['count==0'],
    mobile_duplicate_events: ['count==0'],
    mobile_malformed_backpressure: ['count==0'],
    mobile_unexpected_responses: ['count==0'],
    mobile_unexpected_realtime_events: ['count==0'],
    mobile_http_accepted: [`rate>=${MIN_HTTP_ACCEPTANCE}`],
    mobile_ws_accepted: [`count>=${MIN_WS_ACCEPTED}`],
    mobile_ws_subscribe_acks: [`count>=${MIN_SUBSCRIBE_ACKS}`],
    mobile_ws_subscribe_success: [`rate>=${MIN_HTTP_ACCEPTANCE}`],
    mobile_realtime_expected_events: [`count>=${MIN_REALTIME_DELIVERIES}`],
    mobile_reconnect_attempts: [`count>=${MIN_RECONNECT_ATTEMPTS}`],
    mobile_reconnect_ws_accepted: [`count>=${MIN_RECONNECT_ATTEMPTS}`],
    mobile_reconnect_subscribe_acks: [`count>=${MIN_RECONNECT_ATTEMPTS}`],
    mobile_reconnect_expected_events: [`count>=${MIN_RECONNECT_ATTEMPTS}`],
    'http_req_duration{endpoint:mobile_me}': ['p(95)<400'],
    'http_req_duration{endpoint:mobile_changes}': ['p(95)<400'],
    mobile_ws_connect_latency: ['p(95)<2000'],
    ...(IS_DISTRIBUTED ? {
      mobile_session_ws_duration: ['min>899000'],
      mobile_reconnect_ws_duration: ['p(95)<5000'],
    } : {}),
    dropped_iterations: ['count==0'],
    [`mobile_run_marker{run_id:${LOAD_RUN_ID},run_identity:${RUN_IDENTITY_SHA256},segment_id:${LOAD_SEGMENT_ID}}`]: ['count>0'],
    ...fairnessThresholds,
  },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ALIAS = /^[a-z][a-z0-9-]{2,31}$/;
const FORBIDDEN_TOKEN = /(?:INVALID|EXAMPLE|PLACEHOLDER|REPLACE|TODO|TBD)/i;

function fail(message) {
  throw new Error(`LOAD_GUARD: ${message}`);
}

function exactKeys(value, keys) {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && Object.keys(value).length === keys.length
    && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function validateCredentials() {
  if (!['dry-run', 'distributed'].includes(PROFILE)) fail('profile must be dry-run or distributed');
  if (IS_DISTRIBUTED && [__ENV.NERYTH_SESSION_HOLD_SECONDS, __ENV.NERYTH_RECONNECT_HOLD_SECONDS, __ENV.NERYTH_SESSION_DURATION, __ENV.NERYTH_RECONNECT_DURATION].some((value) => value !== undefined && value !== '')) fail('distributed duration and socket hold overrides are forbidden');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(LOAD_RUN_ID) || /T(?:ODO)|TBD|EXAMPLE|REPLACE/i.test(LOAD_RUN_ID)) fail('NERYTH_LOAD_RUN_ID must be a non-placeholder retained run ID');
  if (!/^[a-z][a-z0-9-]{2,31}$/.test(LOAD_SEGMENT_ID)) fail('NERYTH_LOAD_SEGMENT_ID must be a stable lowercase segment ID');
  if (!/^[0-9a-f]{64}$/.test(EXECUTION_IDENTITY_SHA256)) fail('NERYTH_EXECUTION_IDENTITY_SHA256 must bind the execution segment and sequence');
  if (!/^[0-9a-f]{40}$/.test(SOURCE_COMMIT)) fail('NERYTH_SOURCE_COMMIT must be an immutable commit SHA');
  if (!/^[0-9a-f]{64}$/.test(K6_VERSION_SHA256)) fail('NERYTH_K6_VERSION_SHA256 must bind the executing k6 version');
  if (!/^[0-9a-f]{64}$/.test(COMMITTED_HARNESS_CONTRACT_SHA256)) fail('NERYTH_COMMITTED_HARNESS_CONTRACT_SHA256 must bind git-show committed bytes');
  if (IS_DISTRIBUTED && COMMITTED_HARNESS_CONTRACT_SHA256 !== RUNTIME_HARNESS_CONTRACT_SHA256) fail('executed harness bytes differ from git show sourceCommit');
  if (!CREDENTIALS_PATH) fail('NERYTH_MOBILE_CREDENTIALS_FILE is required');
  if (rawCredentials.schemaVersion !== 1 || rawCredentials.syntheticOnly !== true) fail('credentials must be schema v1 and syntheticOnly=true');
  if (!exactKeys(rawCredentials, ['schemaVersion', 'environment', 'targetBaseUrl', 'syntheticOnly', 'sessionAccounts', 'reconnectAccounts'])) fail('credentials contain missing or unknown root fields');
  if (!/synthetic/i.test(rawCredentials.environment || '') || !/non-production/i.test(rawCredentials.environment || '')) fail('environment must state synthetic non-production');
  const target = TARGET;
  if (!['http:', 'https:'].includes(target.protocol)) fail('targetBaseUrl must use HTTP(S)');
  assertNotProductionTarget(target);
  const localTarget = isLocalTarget(target);
  if (!localTarget && target.protocol !== 'https:') fail('remote targets require HTTPS');
  if (!localTarget && __ENV.NERYTH_ALLOW_REMOTE_LOAD !== 'I_ACKNOWLEDGE_SYNTHETIC_NON_PRODUCTION_ONLY') fail('remote load requires the exact non-production acknowledgement');
  if (!localTarget) {
    const approvedOrigin = parseCanonicalOrigin(__ENV.NERYTH_APPROVED_NON_PRODUCTION_ORIGIN || '').origin;
    if (approvedOrigin !== target.origin) fail('target must exactly match the canonical owner-approved non-production origin');
    if (target.ipFamily === null) {
      if (!DNS_RECEIPT_PATH || !/^[0-9a-f]{64}$/.test(__ENV.NERYTH_DNS_RECEIPT_SHA256 || '')) fail('remote DNS targets require a digest-bound external DNS resolution receipt');
      if (__ENV.NERYTH_DNS_RECEIPT_SHA256 !== DNS_RECEIPT_SHA256) fail('external DNS resolution receipt digest mismatch');
      validateDnsResolutionReceipt(rawDnsReceipt, target);
    }
  }
  if (IS_DISTRIBUTED && __ENV.NERYTH_ALLOW_DISTRIBUTED_LOAD !== 'I_ACKNOWLEDGE_25K_SYNTHETIC_SESSIONS') fail('distributed load requires the exact 25k acknowledgement');
  if (!Array.isArray(sessionAccounts) || sessionAccounts.length < (IS_DISTRIBUTED ? SESSION_TARGET : 1)) fail(`credentials require at least ${IS_DISTRIBUTED ? SESSION_TARGET : 1} session account(s)`);
  if (!Array.isArray(reconnectAccounts) || reconnectAccounts.length < (IS_DISTRIBUTED ? RECONNECTS_PER_MINUTE : 1)) fail(`credentials require at least ${IS_DISTRIBUTED ? RECONNECTS_PER_MINUTE : 1} disjoint reconnect account(s)`);
  for (const [name, value] of Object.entries({ MIN_WS_ACCEPTED, MIN_SUBSCRIBE_ACKS, MIN_REALTIME_DELIVERIES, MIN_RECONNECT_ATTEMPTS })) {
    if (!Number.isInteger(value) || value < 1) fail(`${name} must be a positive integer`);
  }
  if (!Number.isInteger(RECONNECT_PREALLOCATED_VUS) || RECONNECT_PREALLOCATED_VUS < 1 || !Number.isInteger(RECONNECT_MAX_VUS) || RECONNECT_MAX_VUS < RECONNECT_PREALLOCATED_VUS) fail('reconnect VU bounds are invalid');

  const byTenant = new Map();
  const principals = new Set();
  for (const account of accounts) {
    if (!exactKeys(account, ['tenantAlias', 'companyId', 'principalId', 'deviceId', 'allowedFacilityIds', 'accessToken', 'realtimeProbe'])) fail('account contains missing or unknown fields');
    if (!ALIAS.test(account.tenantAlias || '')) fail('tenantAlias is invalid');
    if (![account.companyId, account.principalId, account.deviceId].every((value) => UUID.test(value || ''))) fail(`invalid scoped identity for ${account.tenantAlias}`);
    if (!Array.isArray(account.allowedFacilityIds) || account.allowedFacilityIds.length < 1 || !account.allowedFacilityIds.every((value) => UUID.test(value))) fail(`invalid facility scope for ${account.tenantAlias}`);
    if (typeof account.accessToken !== 'string' || account.accessToken.length < 32 || account.accessToken.length > 16384 || /\s/.test(account.accessToken) || FORBIDDEN_TOKEN.test(account.accessToken)) fail(`invalid ephemeral token for ${account.tenantAlias}`);
    if (!exactKeys(account.realtimeProbe, ['topic', 'expectedEventIds']) || account.realtimeProbe.topic !== 'INBOX') fail(`invalid realtime probe for ${account.tenantAlias}`);
    if (!Array.isArray(account.realtimeProbe.expectedEventIds) || account.realtimeProbe.expectedEventIds.length < 1 || !account.realtimeProbe.expectedEventIds.every((value) => UUID.test(value)) || new Set(account.realtimeProbe.expectedEventIds).size !== account.realtimeProbe.expectedEventIds.length) fail(`invalid expected realtime event IDs for ${account.tenantAlias}`);
    const principalKey = `${account.companyId}\u0000${account.principalId}\u0000${account.deviceId}`;
    if (principals.has(principalKey)) fail('credentials must bind one unique principal/device tuple per account');
    principals.add(principalKey);
    byTenant.set(account.tenantAlias, (byTenant.get(account.tenantAlias) || 0) + 1);
  }
  const reconnectEventsPerAccount = requiredReconnectEventsPerAccount(IS_DISTRIBUTED, reconnectAccounts.length, MIN_RECONNECT_ATTEMPTS);
  if (reconnectAccounts.some((account) => account.realtimeProbe.expectedEventIds.length < reconnectEventsPerAccount)) fail(`each reconnect account requires at least ${reconnectEventsPerAccount} connection-bound expected event ID(s)`);
  try {
    assertAliasCompanyBijection(accounts);
    assertGloballyUniqueExpectedEventIds(accounts);
  } catch (error) {
    fail(error.message);
  }
  if (IS_DISTRIBUTED) {
    for (const [name, pool] of [['session', sessionAccounts], ['reconnect', reconnectAccounts]]) {
      const distribution = new Map();
      for (const account of pool) distribution.set(account.tenantAlias, (distribution.get(account.tenantAlias) ?? 0) + 1);
      if (distribution.size < 10) fail(`${name} pool requires at least 10 synthetic tenants`);
      const counts = [...distribution.values()];
      if (Math.max(...counts) / Math.min(...counts) > 1.1) fail(`${name} account allocation across tenants must be within 10%`);
    }
  }
  return { profile: PROFILE, sessionAccounts: sessionAccounts.length, reconnectAccounts: reconnectAccounts.length, sessionTenants: sessionTenantAliases.length, reconnectTenants: reconnectTenantAliases.length, tenants: byTenant.size, targetHost: target.hostname };
}

export function setup() {
  return validateCredentials();
}

function probeForIteration(kind) {
  const pool = kind === 'session' ? sessionAccounts : reconnectAccounts;
  const index = kind === 'session' && exec.scenario.name === 'authenticated_sessions'
    ? (exec.vu.idInTest - 1) % pool.length
    : exec.scenario.iterationInTest % pool.length;
  const account = pool[index];
  const eventIndex = kind === 'session' ? 0 : Math.floor(exec.scenario.iterationInTest / pool.length);
  const expectedEventId = account.realtimeProbe.expectedEventIds[eventIndex];
  if (!expectedEventId) fail(`missing connection-bound realtime event ID for ${kind} iteration ${exec.scenario.iterationInTest}`);
  return { account, expectedEventId };
}

function headers(account, facilityId) {
  return {
    Authorization: `Bearer ${account.accessToken}`,
    'X-Neryth-Mobile-Protocol': PROTOCOL_VERSION,
    ...(facilityId ? { 'X-Neryth-Facility-Id': facilityId } : {}),
  };
}

function parseJson(response) {
  try { return response.json(); } catch { return null; }
}

function handleHttp(response, account, validator) {
  const tags = { tenant: account.tenantAlias };
  if (response.status === 429) {
    requestAccepted.add(false, tags);
    requestBackpressure.add(1, tags);
    const retryAfter = Number(response.headers['Retry-After'] || response.headers['retry-after']);
    if (!Number.isInteger(retryAfter) || retryAfter < 1 || retryAfter > 300) malformedBackpressure.add(1, tags);
    return false;
  }
  if (response.status !== 200) {
    requestAccepted.add(false, tags);
    unexpectedResponses.add(1, tags);
    return false;
  }
  requestAccepted.add(true, tags);
  const payload = parseJson(response);
  if (!payload || !validator(payload)) scopeViolations.add(1, tags);
  return true;
}

function runHttp(account) {
  const baseUrl = rawCredentials.targetBaseUrl.replace(/\/$/, '');
  const me = http.get(`${baseUrl}/api/v1/mobile/me`, { headers: headers(account), tags: { endpoint: 'mobile_me', tenant: account.tenantAlias } });
  const meAccepted = handleHttp(me, account, (payload) => {
    const assigned = payload?.principal?.assignedFacilityIds;
    const facilities = payload?.facilities;
    return payload?.principal?.companyId === account.companyId
      && payload?.principal?.principalId === account.principalId
      && Array.isArray(assigned)
      && assigned.every((id) => account.allowedFacilityIds.includes(id))
      && new Set(assigned).size === assigned.length
      && Array.isArray(facilities)
      && facilities.every((facility) => account.allowedFacilityIds.includes(facility.id) && facility?.manifest?.companyId === account.companyId && facility?.manifest?.facilityId === facility.id)
      && new Set(facilities.map((facility) => facility.id)).size === facilities.length;
  });
  if (!meAccepted) return;

  const facilityId = account.allowedFacilityIds[0];
  const changes = http.get(`${baseUrl}/api/v1/mobile/sync/changes?limit=10`, { headers: headers(account, facilityId), tags: { endpoint: 'mobile_changes', tenant: account.tenantAlias } });
  handleHttp(changes, account, (payload) => {
    if (!Array.isArray(payload?.changes)) return false;
    const ids = payload.changes.map((change) => change.changeId);
    if (new Set(ids).size !== ids.length) duplicateEvents.add(ids.length - new Set(ids).size, { tenant: account.tenantAlias });
    return payload.changes.every((change) => change.companyId === account.companyId && change.facilityId === facilityId);
  });
}

function socketUrl() {
  const scheme = TARGET.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${TARGET.host}/ws/?EIO=4&transport=websocket`;
}

function connectRealtime(account, expectedEventId, holdSeconds, reconnect = false) {
  const tags = { tenant: account.tenantAlias };
  mobileRunMarker.add(1, { run_id: LOAD_RUN_ID, run_identity: RUN_IDENTITY_SHA256, segment_id: LOAD_SEGMENT_ID });
  websocketAttempts.add(1, tags);
  if (reconnect) reconnectAttempts.add(1, tags);
  const startedAt = Date.now();
  let accepted = false;
  let subscribed = false;
  const acknowledgementId = 1;
  const response = ws.connect(socketUrl(), { tags: { endpoint: 'mobile_realtime', tenant: account.tenantAlias } }, (socket) => {
    socket.on('message', (message) => {
      if (message.startsWith('0')) {
        socket.send(`40/mobile,${JSON.stringify({ accessToken: account.accessToken })}`);
        return;
      }
      if (message === '2') {
        socket.send('3');
        return;
      }
      if (message.startsWith('40/mobile,')) {
        accepted = true;
        websocketAccepted.add(1, tags);
        if (reconnect) reconnectWebsocketAccepted.add(1, tags);
        websocketConnectLatency.add(Date.now() - startedAt, tags);
        websocketSubscribeAttempts.add(1, tags);
        socket.send(`42/mobile,${acknowledgementId}${JSON.stringify(['subscribe', {
          facilityId: account.allowedFacilityIds[0],
          topic: account.realtimeProbe.topic,
        }])}`);
        return;
      }
      if (message.startsWith(`43/mobile,${acknowledgementId}`)) {
        let acknowledgement;
        try { acknowledgement = JSON.parse(message.slice(`43/mobile,${acknowledgementId}`.length)); } catch { unexpectedResponses.add(1, tags); websocketSubscribeSuccess.add(false, tags); return; }
        const payload = Array.isArray(acknowledgement) ? acknowledgement[0] : null;
        const acknowledgementKeys = payload !== null && typeof payload === 'object' && !Array.isArray(payload) ? Object.keys(payload).sort() : [];
        if (acknowledgementKeys.join(',') === 'ok,recordId,topic'
          && payload?.ok === true
          && payload?.topic === 'INBOX'
          && payload?.recordId === null) {
          subscribed = true;
          websocketSubscribeAcks.add(1, tags);
          if (reconnect) reconnectSubscribeAcks.add(1, tags);
          websocketSubscribeSuccess.add(true, tags);
        } else {
          websocketSubscribeSuccess.add(false, tags);
          if (/BACKPRESSURE|TOO_MANY|RATE/i.test(JSON.stringify(payload))) websocketBackpressure.add(1, tags);
          else unexpectedResponses.add(1, tags);
        }
        return;
      }
      if (message.startsWith('44/mobile,')) {
        if (/BACKPRESSURE|TOO_MANY|RATE/i.test(message)) websocketBackpressure.add(1, tags);
        else unexpectedResponses.add(1, tags);
        socket.close();
        return;
      }
      if (message.startsWith('42/mobile,')) {
        let event;
        try { event = JSON.parse(message.slice('42/mobile,'.length)); } catch { scopeViolations.add(1, tags); return; }
        const [eventName, payload] = event;
        if (eventName !== 'mobile:event' || !payload || !UUID.test(payload.eventId || '')) {
          scopeViolations.add(1, tags);
          return;
        }
        if (!subscribed) unexpectedRealtimeEvents.add(1, tags);
        if (payload.eventId !== expectedEventId) unexpectedRealtimeEvents.add(1, tags);
        else {
          expectedRealtimeEvents.add(1, tags);
          if (reconnect) reconnectExpectedEvents.add(1, tags);
        }
        const deliveryKey = `${account.companyId}\u0000${account.principalId}\u0000${account.deviceId}\u0000${payload.eventId}`;
        if (seenRealtimeDeliveries.has(deliveryKey)) duplicateEvents.add(1, tags);
        seenRealtimeDeliveries.add(deliveryKey);
        const allowedKeys = ['protocolVersion', 'eventId', 'eventType', 'deepLinkHint'];
        if (Object.keys(payload).some((key) => !allowedKeys.includes(key))) scopeViolations.add(1, tags);
        if (payload.protocolVersion !== PROTOCOL_VERSION
          || !['RECORD_CHANGED', 'AUTHORIZATION_CHANGED', 'DEVICE_REVOKED', 'KILL_SWITCH_CHANGED'].includes(payload.eventType)) scopeViolations.add(1, tags);
        if (payload.deepLinkHint !== undefined) scopeViolations.add(1, tags);
        if (payload.deepLinkHint !== undefined) {
          const hint = payload.deepLinkHint;
          const hintKeys = hint !== null && typeof hint === 'object' && !Array.isArray(hint) ? Object.keys(hint) : [];
          const inboxHint = hint?.target === 'INBOX' && hintKeys.length === 1 && hintKeys[0] === 'target';
          const recordHint = ['WORK_ORDER', 'REQUEST', 'ASSET'].includes(hint?.target)
            && hintKeys.length === 2
            && hintKeys.includes('target')
            && hintKeys.includes('recordId')
            && UUID.test(hint?.recordId || '');
          if (!inboxHint && !recordHint) scopeViolations.add(1, tags);
        }
      }
    });
    socket.setTimeout(() => socket.close(), holdSeconds * 1000);
  });
  (reconnect ? reconnectWebsocketDuration : sessionWebsocketDuration).add(Date.now() - startedAt, tags);
  check(response, { 'websocket upgrade or explicit backpressure': (result) => result?.status === 101 || result?.status === 429 });
  if (response?.status === 429) {
    websocketBackpressure.add(1, tags);
    const retryAfter = Number(response.headers?.['Retry-After'] || response.headers?.['retry-after']);
    if (!Number.isInteger(retryAfter) || retryAfter < 1 || retryAfter > 300) malformedBackpressure.add(1, tags);
  } else if (response?.status !== 101) {
    unexpectedResponses.add(1, tags);
  } else if (!accepted) {
    unexpectedResponses.add(1, tags);
  } else if (!subscribed) {
    unexpectedResponses.add(1, tags);
  }
}

export function dryHttp() {
  runHttp(probeForIteration('session').account);
}

export function authenticatedSession() {
  const { account, expectedEventId } = probeForIteration('session');
  runHttp(account);
  connectRealtime(account, expectedEventId, SESSION_HOLD_SECONDS);
  sleep(0.1);
}

export function reconnectAttempt() {
  const { account, expectedEventId } = probeForIteration('reconnect');
  connectRealtime(account, expectedEventId, RECONNECT_HOLD_SECONDS, true);
}
