import http from 'k6/http';
import ws from 'k6/ws';
import exec from 'k6/execution';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const PROFILE = __ENV.NERYTH_MOBILE_LOAD_PROFILE || 'dry-run';
const IS_DISTRIBUTED = PROFILE === 'distributed';
const CREDENTIALS_PATH = __ENV.NERYTH_MOBILE_CREDENTIALS_FILE || '';
const rawCredentials = CREDENTIALS_PATH
  ? JSON.parse(open(CREDENTIALS_PATH))
  : { schemaVersion: 1, environment: 'missing synthetic non-production credentials', targetBaseUrl: 'http://127.0.0.1:3001', syntheticOnly: true, accounts: [] };
const accounts = rawCredentials.accounts || [];
const tenantAliases = [...new Set(accounts.map((account) => account.tenantAlias))].sort();

const SESSION_TARGET = 25000;
const RECONNECTS_PER_MINUTE = 5000;
const SESSION_HOLD_SECONDS = Number(__ENV.NERYTH_SESSION_HOLD_SECONDS || (IS_DISTRIBUTED ? 900 : 3));
const RECONNECT_HOLD_SECONDS = Number(__ENV.NERYTH_RECONNECT_HOLD_SECONDS || 2);
const PROTOCOL_VERSION = __ENV.NERYTH_MOBILE_PROTOCOL_VERSION || '2';

const scopeViolations = new Counter('mobile_scope_violations');
const duplicateEvents = new Counter('mobile_duplicate_events');
const malformedBackpressure = new Counter('mobile_malformed_backpressure');
const unexpectedResponses = new Counter('mobile_unexpected_responses');
const requestAccepted = new Rate('mobile_http_accepted');
const requestBackpressure = new Counter('mobile_http_backpressure');
const websocketAttempts = new Counter('mobile_ws_attempts');
const websocketAccepted = new Counter('mobile_ws_accepted');
const websocketBackpressure = new Counter('mobile_ws_backpressure');
const websocketDuration = new Trend('mobile_ws_duration', true);

const fairnessThresholds = {};
for (const tenant of tenantAliases) {
  fairnessThresholds[`mobile_ws_attempts{tenant:${tenant}}`] = ['count>0'];
  fairnessThresholds[`mobile_ws_accepted{tenant:${tenant}}`] = ['count>=0'];
}

export const options = {
  discardResponseBodies: true,
  scenarios: IS_DISTRIBUTED
    ? {
        authenticated_sessions: {
          executor: 'constant-vus',
          exec: 'authenticatedSession',
          vus: SESSION_TARGET,
          duration: __ENV.NERYTH_SESSION_DURATION || '15m',
          gracefulStop: '30s',
        },
        reconnect_arrivals: {
          executor: 'constant-arrival-rate',
          exec: 'reconnectAttempt',
          rate: RECONNECTS_PER_MINUTE,
          timeUnit: '1m',
          duration: __ENV.NERYTH_RECONNECT_DURATION || '15m',
          preAllocatedVUs: Number(__ENV.NERYTH_RECONNECT_PREALLOCATED_VUS || 1000),
          maxVUs: Number(__ENV.NERYTH_RECONNECT_MAX_VUS || 5000),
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
    ...fairnessThresholds,
  },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ALIAS = /^[a-z][a-z0-9-]{2,31}$/;
const FORBIDDEN_TARGETS = /(^|\.)(?:neryth\.com|shipmaint\.com)$/i;
const FORBIDDEN_TOKEN = /(?:INVALID|EXAMPLE|PLACEHOLDER|REPLACE|TODO|TBD)/i;

function fail(message) {
  throw new Error(`LOAD_GUARD: ${message}`);
}

function validateCredentials() {
  if (!['dry-run', 'distributed'].includes(PROFILE)) fail('profile must be dry-run or distributed');
  if (!CREDENTIALS_PATH) fail('NERYTH_MOBILE_CREDENTIALS_FILE is required');
  if (rawCredentials.schemaVersion !== 1 || rawCredentials.syntheticOnly !== true) fail('credentials must be schema v1 and syntheticOnly=true');
  if (!/synthetic/i.test(rawCredentials.environment || '') || !/non-production/i.test(rawCredentials.environment || '')) fail('environment must state synthetic non-production');
  let target;
  try { target = new URL(rawCredentials.targetBaseUrl); } catch { fail('targetBaseUrl must be a valid URL'); }
  if (!['http:', 'https:'].includes(target.protocol)) fail('targetBaseUrl must use HTTP(S)');
  if (FORBIDDEN_TARGETS.test(target.hostname)) fail('known production hostname is always forbidden');
  const localTarget = ['127.0.0.1', 'localhost', '::1'].includes(target.hostname);
  if (!localTarget && target.protocol !== 'https:') fail('remote targets require HTTPS');
  if (!localTarget && __ENV.NERYTH_ALLOW_REMOTE_LOAD !== 'I_ACKNOWLEDGE_SYNTHETIC_NON_PRODUCTION_ONLY') fail('remote load requires the exact non-production acknowledgement');
  if (IS_DISTRIBUTED && __ENV.NERYTH_ALLOW_DISTRIBUTED_LOAD !== 'I_ACKNOWLEDGE_25K_SYNTHETIC_SESSIONS') fail('distributed load requires the exact 25k acknowledgement');
  if (!Array.isArray(accounts) || accounts.length < (IS_DISTRIBUTED ? SESSION_TARGET : 1)) fail(`credentials require at least ${IS_DISTRIBUTED ? SESSION_TARGET : 1} account(s)`);

  const byTenant = new Map();
  const principals = new Set();
  for (const account of accounts) {
    if (!ALIAS.test(account.tenantAlias || '')) fail('tenantAlias is invalid');
    if (![account.companyId, account.principalId, account.deviceId].every((value) => UUID.test(value || ''))) fail(`invalid scoped identity for ${account.tenantAlias}`);
    if (!Array.isArray(account.allowedFacilityIds) || account.allowedFacilityIds.length < 1 || !account.allowedFacilityIds.every((value) => UUID.test(value))) fail(`invalid facility scope for ${account.tenantAlias}`);
    if (typeof account.accessToken !== 'string' || account.accessToken.length < 32 || account.accessToken.length > 16384 || /\s/.test(account.accessToken) || FORBIDDEN_TOKEN.test(account.accessToken)) fail(`invalid ephemeral token for ${account.tenantAlias}`);
    const principalKey = `${account.companyId}\u0000${account.principalId}\u0000${account.deviceId}`;
    if (principals.has(principalKey)) fail('credentials must bind one unique principal/device tuple per account');
    principals.add(principalKey);
    byTenant.set(account.tenantAlias, (byTenant.get(account.tenantAlias) || 0) + 1);
  }
  if (IS_DISTRIBUTED) {
    if (byTenant.size < 10) fail('distributed profile requires at least 10 synthetic tenants');
    const counts = [...byTenant.values()];
    if (Math.max(...counts) / Math.min(...counts) > 1.1) fail('synthetic account allocation across tenants must be within 10%');
  }
  return { profile: PROFILE, accounts: accounts.length, tenants: byTenant.size, targetHost: target.hostname };
}

export function setup() {
  return validateCredentials();
}

function accountForIteration() {
  const index = exec.scenario.name === 'authenticated_sessions'
    ? (exec.vu.idInTest - 1) % accounts.length
    : exec.scenario.iterationInTest % accounts.length;
  return accounts[index];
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
  const target = new URL(rawCredentials.targetBaseUrl);
  const scheme = target.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${target.host}/ws/?EIO=4&transport=websocket`;
}

function connectRealtime(account, holdSeconds) {
  const tags = { tenant: account.tenantAlias };
  websocketAttempts.add(1, tags);
  const startedAt = Date.now();
  const seenEvents = new Set();
  let accepted = false;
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
        if (eventName !== 'mobile:event' || !payload || typeof payload.eventId !== 'string') {
          scopeViolations.add(1, tags);
          return;
        }
        if (seenEvents.has(payload.eventId)) duplicateEvents.add(1, tags);
        seenEvents.add(payload.eventId);
        const allowedKeys = ['protocolVersion', 'eventId', 'eventType', 'deepLinkHint'];
        if (Object.keys(payload).some((key) => !allowedKeys.includes(key))) scopeViolations.add(1, tags);
      }
    });
    socket.setTimeout(() => socket.close(), holdSeconds * 1000);
  });
  websocketDuration.add(Date.now() - startedAt, tags);
  check(response, { 'websocket upgrade or explicit backpressure': (result) => result?.status === 101 || result?.status === 429 });
  if (response?.status === 429) {
    websocketBackpressure.add(1, tags);
    const retryAfter = Number(response.headers?.['Retry-After'] || response.headers?.['retry-after']);
    if (!Number.isInteger(retryAfter) || retryAfter < 1 || retryAfter > 300) malformedBackpressure.add(1, tags);
  } else if (response?.status !== 101) {
    unexpectedResponses.add(1, tags);
  } else if (!accepted) {
    unexpectedResponses.add(1, tags);
  }
}

export function dryHttp() {
  runHttp(accountForIteration());
}

export function authenticatedSession() {
  const account = accountForIteration();
  runHttp(account);
  connectRealtime(account, SESSION_HOLD_SECONDS);
  sleep(0.1);
}

export function reconnectAttempt() {
  connectRealtime(accountForIteration(), RECONNECT_HOLD_SECONDS);
}
