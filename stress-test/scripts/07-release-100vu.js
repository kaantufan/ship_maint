// Guarded local production-built regression envelope. This is not a capacity or SLA test.
import http from 'k6/http';
import exec from 'k6/execution';
import { check } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const PROFILE = 'release-100vu';
const IDENTITY_COUNT = 100;
const MAIN_REQUEST_ITERATIONS = 30000;
const identityManifest = JSON.parse(open(__ENV.NERYTH_RELEASE_LOAD_IDENTITIES_FILE));
const sentinel = open(__ENV.NERYTH_RELEASE_LOAD_SENTINEL_FILE).trim();
const resultPath = __ENV.NERYTH_RELEASE_LOAD_RESULT_FILE;
const internalFault = __ENV.NERYTH_RELEASE_INTERNAL_LOAD_FAULT || '';
const thresholdFault = internalFault === 'threshold-fail-owned';

function fail(reason) {
  throw new Error('Guarded release load profile rejected: ' + reason);
}

if (!resultPath || resultPath[0] !== '/') fail('result path must be repository-external and absolute');
if (internalFault !== '' && !thresholdFault) fail('internal fault mode is invalid');
if (!/^[0-9a-f]{64}$/.test(sentinel)) fail('sentinel is invalid');
if (
  !identityManifest
  || identityManifest.schemaVersion !== 1
  || identityManifest.profile !== PROFILE
  || !/^[0-9a-f]{40}$/.test(identityManifest.expectedSha || '')
  || !/^codex-audit-[a-z0-9-]{8,}$/.test(identityManifest.companyId || '')
  || !/^[0-9a-f]{48,128}$/.test(identityManifest.runNonce || '')
  || !/^[0-9a-f]{64}$/.test(identityManifest.databaseFingerprint || '')
  || !/^[0-9a-f]{64}$/.test(identityManifest.sentinelHash || '')
  || !/^http:\/\/127\.0\.0\.1:\d+$/.test(identityManifest.backendBaseUrl || '')
  || !Array.isArray(identityManifest.identities)
  || identityManifest.identities.length !== IDENTITY_COUNT
) fail('identity manifest is incomplete');
if (
  identityManifest.dataset?.identities !== 100
  || identityManifest.dataset?.assignments !== 100
  || identityManifest.dataset?.facilities !== 11
  || identityManifest.dataset?.workOrders !== 220
  || identityManifest.dataset?.notifications !== 500
  || identityManifest.dataset?.refreshTokens !== 0
) fail('dataset cardinality is invalid');

const uniqueUsers = {};
for (let index = 0; index < IDENTITY_COUNT; index += 1) {
  const identity = identityManifest.identities[index];
  if (
    identity?.index !== index
    || typeof identity.userId !== 'string'
    || typeof identity.facilityId !== 'string'
    || typeof identity.accessToken !== 'string'
    || identity.accessToken.split('.').length !== 3
    || uniqueUsers[identity.userId]
  ) fail('identity set is not exact and distinct');
  uniqueUsers[identity.userId] = true;
}

const warmupIterations = new Counter('warmup_iterations');
const warmupFailures = new Counter('warmup_failures');
const warmupIdentitySuccess = new Counter('warmup_identity_success');
const mainIterations = new Counter('main_iterations');
const mainSchedulerPadding = new Counter('main_scheduler_padding');
const mainFailures = new Rate('main_failures');
const mainDuration = new Trend('main_duration', true);
const main429s = new Counter('main_429s');
const mainFacilities = new Counter('main_facilities');
const mainDashboard = new Counter('main_dashboard');
const mainWorkOrders = new Counter('main_work_orders');
const mainNotifications = new Counter('main_notifications');
const releaseTestForcedThreshold = new Counter('release_test_forced_threshold');

const thresholds = {
  warmup_iterations: ['count==500'],
  warmup_failures: ['count==0'],
  main_iterations: ['count==30000'],
  main_scheduler_padding: ['count>=1', 'count<=2'],
  'dropped_iterations{scenario:main}': ['count==0'],
  'http_req_failed{scenario:main}': ['rate<0.001'],
  main_duration: ['p(95)<400'],
  main_failures: ['rate<0.001'],
  main_429s: ['count==0'],
  main_facilities: ['count==12000'],
  main_dashboard: ['count==9000'],
  main_work_orders: ['count==6000'],
  main_notifications: ['count==3000'],
};
for (let identity = 0; identity < IDENTITY_COUNT; identity += 1) {
  thresholds['warmup_identity_success{identity:' + identity + '}'] = ['count==5'];
}
if (thresholdFault) {
  thresholds.release_test_forced_threshold = [{
    threshold: 'count==0',
    abortOnFail: true,
    delayAbortEval: '10s',
  }];
}

const releaseScenarios = {
  warmup: {
    executor: 'per-vu-iterations',
    vus: 100,
    iterations: 5,
    maxDuration: '20s',
    tags: { phase: 'warmup' },
  },
  main: {
    executor: 'constant-arrival-rate',
    startTime: '30s',
    rate: 100,
    timeUnit: '1s',
    // k6's duration boundary is not count-exact. A 10 ms scheduler-only pad
    // guarantees iteration 29999 is invoked; overflow invocations do no I/O.
    duration: '5m10ms',
    gracefulStop: '10s',
    preAllocatedVUs: 100,
    maxVUs: 100,
    tags: { phase: 'main' },
  },
};

const thresholdFaultScenarios = {
  threshold_fault: {
    executor: 'per-vu-iterations',
    vus: 100,
    iterations: 1,
    maxDuration: '20s',
    tags: { phase: 'threshold-fault' },
  },
};

export const options = {
  scenarios: thresholdFault ? thresholdFaultScenarios : releaseScenarios,
  thresholds,
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'],
  noConnectionReuse: false,
  userAgent: 'neryth-guarded-local-regression/1.0',
};

function endpointFor(identityIndex, iteration) {
  const cycle = Math.floor(iteration / 100);
  const bucket = (identityIndex + cycle) % 10;
  const facilityId = encodeURIComponent(identityManifest.identities[identityIndex].facilityId);
  if (bucket <= 3) return { tag: 'facilities', path: '/api/v1/facilities' };
  if (bucket <= 6) return { tag: 'dashboard', path: '/api/v1/dashboard/stats?facilityId=' + facilityId };
  if (bucket <= 8) return { tag: 'work_orders', path: '/api/v1/work-orders?facilityId=' + facilityId + '&page=1&limit=20' };
  return { tag: 'notifications', path: '/api/v1/notifications?page=1&limit=20' };
}

export default function () {
  const iteration = exec.scenario.iterationInTest;
  const phase = exec.scenario.name === 'main' ? 'main' : 'warmup';
  if (thresholdFault) releaseTestForcedThreshold.add(1, { phase: 'threshold-fault' });
  if (phase === 'main' && iteration >= MAIN_REQUEST_ITERATIONS) {
    mainSchedulerPadding.add(1, { phase });
    return;
  }
  const identityIndex = iteration % 100;
  const identity = identityManifest.identities[identityIndex];
  const endpoint = endpointFor(identityIndex, iteration);
  if (phase === 'main') {
    mainIterations.add(1, { phase });
    if (endpoint.tag === 'facilities') mainFacilities.add(1, { phase });
    else if (endpoint.tag === 'dashboard') mainDashboard.add(1, { phase });
    else if (endpoint.tag === 'work_orders') mainWorkOrders.add(1, { phase });
    else mainNotifications.add(1, { phase });
  }
  const response = http.get(identityManifest.backendBaseUrl + endpoint.path, {
    headers: {
      Accept: 'application/json',
      Authorization: 'Bearer ' + identity.accessToken,
      'x-neryth-release-load-sentinel': sentinel,
    },
    redirects: 0,
    timeout: '5s',
    tags: { phase, endpoint: endpoint.tag, identity: String(identityIndex) },
  });
  const success = response.status === 200;
  check(response, { 'authenticated response is exactly 200': () => success }, { phase, endpoint: endpoint.tag });

  if (phase === 'warmup') {
    warmupIterations.add(1, { phase });
    if (success) warmupIdentitySuccess.add(1, { phase, identity: String(identityIndex) });
    warmupFailures.add(success ? 0 : 1, { phase, status: String(response.status) });
    return;
  }

  mainFailures.add(!success, { phase, endpoint: endpoint.tag });
  mainDuration.add(response.timings.duration, { phase, endpoint: endpoint.tag });
  main429s.add(response.status === 429 ? 1 : 0, { phase });
}

function metric(data, name, value) {
  const observed = data.metrics?.[name]?.values?.[value];
  return typeof observed === 'number' && Number.isFinite(observed) ? observed : 0;
}

export function handleSummary(data) {
  const sanitized = {
    schemaVersion: 1,
    claim: 'local production-built regression envelope; not capacity or SLA evidence',
    profile: PROFILE,
    expectedSha: identityManifest.expectedSha,
    distDigest: identityManifest.runtime?.distDigest,
    host: identityManifest.runtime?.host,
    dataset: identityManifest.dataset,
    schedule: {
      requestWindow: '5m',
      schedulerDuration: '5m10ms',
      scheduledRps: 100,
      requestIterations: MAIN_REQUEST_ITERATIONS,
    },
    metrics: {
      warmupIterations: metric(data, 'warmup_iterations', 'count'),
      warmupFailures: metric(data, 'warmup_failures', 'count'),
      mainIterations: metric(data, 'main_iterations', 'count'),
      mainSchedulerPadding: metric(data, 'main_scheduler_padding', 'count'),
      mainDropped: metric(data, 'dropped_iterations{scenario:main}', 'count'),
      mainP95Ms: metric(data, 'main_duration', 'p(95)'),
      mainFailureRate: metric(data, 'main_failures', 'rate'),
      mainHttpFailureRate: metric(data, 'http_req_failed{scenario:main}', 'rate'),
      main429s: metric(data, 'main_429s', 'count'),
      endpointMix: {
        facilities: metric(data, 'main_facilities', 'count'),
        dashboard: metric(data, 'main_dashboard', 'count'),
        workOrders: metric(data, 'main_work_orders', 'count'),
        notifications: metric(data, 'main_notifications', 'count'),
      },
    },
  };
  return {
    [resultPath]: JSON.stringify(sanitized) + '\n',
    stdout: 'RELEASE_LOAD_SUMMARY profile=release-100vu claim=local-regression-envelope identities=100 scheduled_rps=100 duration=5m\n',
  };
}
