// External pre-DNS candidate soak. This is intentionally separate from the
// five-minute local release-regression envelope in 07-release-100vu.js.
import http from 'k6/http';
import exec from 'k6/execution';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const PROFILE = 'server-switch-candidate-100vu';
const manifest = JSON.parse(open(__ENV.NERYTH_CANDIDATE_MANIFEST_FILE));
const resultPath = __ENV.NERYTH_CANDIDATE_LOAD_RESULT_FILE;

function fail(reason) {
  throw new Error('Server-switch candidate profile rejected: ' + reason);
}

if (!resultPath || resultPath[0] !== '/') fail('result path must be absolute and repository-external');
if (
  !manifest
  || manifest.schemaVersion !== 1
  || manifest.profile !== PROFILE
  || !/^[0-9a-f]{40}$/.test(manifest.expectedSha || '')
  || !/^https:\/\/[A-Za-z0-9.-]+$/.test(manifest.target?.origin || '')
  || manifest.target.origin !== 'https://' + manifest.target.hostname
  || !manifest.target.ip
) fail('manifest target contract is incomplete');
for (const service of ['backend', 'worker', 'frontend']) {
  if (!/^sha256:[0-9a-f]{64}$/.test(manifest.images?.[service] || '')) fail(service + ' image ID is invalid');
}
if (
  manifest.workload?.virtualUsers !== 100
  || manifest.workload?.soakDurationSeconds !== 1800
  || JSON.stringify(manifest.workload?.staticPaths) !== JSON.stringify(['/', '/login'])
  || manifest.workload?.apiHealthVirtualUser !== 0
  || manifest.workload?.apiHealthEveryIterations !== 10
) fail('public/readiness workload is not immutable');

const candidateIterations = new Counter('candidate_iterations');
const candidateFailures = new Rate('candidate_failures');
const candidateDuration = new Trend('candidate_duration', true);
const candidate429s = new Counter('candidate_429s');
const tenantAttempts = new Counter('tenant_probe_attempts');
const tenantFailures = new Counter('tenant_probe_failures');
const tenantDeleteAttempts = new Counter('tenant_delete_probe_attempts');
const tenantDeleteFailures = new Counter('tenant_delete_probe_failures');
const authorizedTenantDeleteAttempts = new Counter('authorized_tenant_delete_probe_attempts');
const authorizedTenantDeleteFailures = new Counter('authorized_tenant_delete_probe_failures');
const facilityAttempts = new Counter('facility_probe_attempts');
const facilityFailures = new Counter('facility_probe_failures');
const rbacAttempts = new Counter('rbac_probe_attempts');
const rbacFailures = new Counter('rbac_probe_failures');

export const options = {
  hosts: { [manifest.target.hostname]: manifest.target.ip },
  scenarios: {
    warmup: {
      executor: 'per-vu-iterations',
      exec: 'candidateRead',
      vus: 100,
      iterations: 1,
      maxDuration: '30s',
      tags: { phase: 'warmup' },
    },
    hostile: {
      executor: 'shared-iterations',
      exec: 'hostileProbes',
      startTime: '10s',
      vus: 1,
      iterations: 1,
      maxDuration: '20s',
      tags: { phase: 'hostile' },
    },
    soak: {
      executor: 'constant-vus',
      exec: 'candidateRead',
      startTime: '30s',
      vus: 100,
      duration: '30m',
      gracefulStop: '15s',
      tags: { phase: 'soak' },
    },
  },
  thresholds: {
    'http_req_duration{scenario:soak}': ['p(95)<400'],
    'http_req_failed{scenario:soak}': ['rate<0.005'],
    'dropped_iterations{scenario:soak}': ['count==0'],
    candidate_iterations: ['count>0'],
    candidate_duration: ['p(95)<400'],
    candidate_failures: ['rate<0.005'],
    candidate_429s: ['count==0'],
    tenant_probe_attempts: ['count==1'],
    tenant_probe_failures: ['count==0'],
    tenant_delete_probe_attempts: ['count==1'],
    tenant_delete_probe_failures: ['count==0'],
    authorized_tenant_delete_probe_attempts: ['count==1'],
    authorized_tenant_delete_probe_failures: ['count==0'],
    facility_probe_attempts: ['count==1'],
    facility_probe_failures: ['count==0'],
    rbac_probe_attempts: ['count==1'],
    rbac_probe_failures: ['count==0'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'],
  noConnectionReuse: false,
  userAgent: 'neryth-server-switch-candidate-gate/1.0',
};

function requestHeaders(token, facilityId) {
  const headers = {
    Accept: 'application/json',
    Authorization: 'Bearer ' + token,
  };
  if (facilityId) headers['X-Facility-ID'] = facilityId;
  return headers;
}

function endpointFor(virtualUserIndex, iteration) {
  if (virtualUserIndex === 0 && iteration % 10 === 0) {
    return { tag: 'database_health', path: '/api/v1/health' };
  }
  return { tag: 'static', path: manifest.workload.staticPaths[(virtualUserIndex + iteration) % 2] };
}

export function candidateRead() {
  const virtualUserIndex = (exec.vu.idInTest - 1) % 100;
  const endpoint = endpointFor(virtualUserIndex, exec.scenario.iterationInInstance);
  const response = http.get(manifest.target.origin + endpoint.path, {
    headers: { Accept: endpoint.tag === 'static' ? 'text/html' : 'application/json' },
    redirects: 0,
    timeout: '5s',
    tags: { phase: exec.scenario.name, endpoint: endpoint.tag, virtual_user: String(virtualUserIndex) },
  });
  const success = response.status === 200;
  check(response, { 'candidate authenticated read is exactly 200': () => success },
    { phase: exec.scenario.name, endpoint: endpoint.tag });
  if (exec.scenario.name === 'soak') {
    candidateIterations.add(1);
    candidateFailures.add(!success);
    candidateDuration.add(response.timings.duration);
    candidate429s.add(response.status === 429 ? 1 : 0);
    sleep(1);
  }
}

function negativeGet(path, token, expectedStatus, attempts, failures, label) {
  attempts.add(1);
  const response = http.get(manifest.target.origin + path, {
    headers: requestHeaders(token),
    redirects: 0,
    timeout: '5s',
    tags: { phase: 'hostile', probe: label },
  });
  const denied = response.status === expectedStatus;
  failures.add(denied ? 0 : 1);
  check(response, { [label + ' is denied with exact status']: () => denied }, { phase: 'hostile', probe: label });
}

function negativeDelete(path, token, expectedStatus, attempts, failures, label, facilityId) {
  attempts.add(1);
  const response = http.del(manifest.target.origin + path, null, {
    headers: requestHeaders(token, facilityId), redirects: 0, timeout: '5s', tags: { phase: 'hostile', probe: label },
  });
  const denied = response.status === expectedStatus;
  failures.add(denied ? 0 : 1);
  check(response, { [label + ' is denied with exact status']: () => denied }, { phase: 'hostile', probe: label });
}

export function hostileProbes() {
  negativeGet(
    '/api/v1/work-orders/' + encodeURIComponent(manifest.hostile.tenant.foreignWorkOrderId),
    manifest.hostile.tenant.accessToken,
    404,
    tenantAttempts,
    tenantFailures,
    'tenant isolation',
  );
  negativeDelete(
    '/api/v1/work-orders/' + encodeURIComponent(manifest.hostile.tenant.foreignWorkOrderId),
    manifest.hostile.tenant.technicianAccessToken,
    403,
    tenantDeleteAttempts,
    tenantDeleteFailures,
    'foreign tenant delete',
  );
  negativeDelete(
    '/api/v1/work-orders/' + encodeURIComponent(manifest.hostile.tenant.foreignWorkOrderId),
    manifest.hostile.tenant.deleteAuthorizedAccessToken,
    404,
    authorizedTenantDeleteAttempts,
    authorizedTenantDeleteFailures,
    'delete-authorized foreign tenant mutation',
    manifest.hostile.tenant.authorizedFacilityId,
  );
  negativeGet(
    '/api/v1/work-orders/' + encodeURIComponent(manifest.hostile.facility.foreignWorkOrderId),
    manifest.hostile.facility.accessToken,
    403,
    facilityAttempts,
    facilityFailures,
    'facility isolation',
  );
  negativeGet(
    '/api/v1/api-keys',
    manifest.hostile.rbac.viewerAccessToken,
    403,
    rbacAttempts,
    rbacFailures,
    'viewer RBAC',
  );
}

function metric(data, name, value) {
  const observed = data.metrics?.[name]?.values?.[value];
  return typeof observed === 'number' && Number.isFinite(observed) ? observed : 0;
}

export function handleSummary(data) {
  const sanitized = {
    schemaVersion: 1,
    profile: PROFILE,
    claim: 'external pre-DNS candidate soak with hostile isolation probes',
    expectedSha: manifest.expectedSha,
    target: manifest.target,
    images: manifest.images,
    schedule: {
      vus: 100,
      soakDurationSeconds: 1800,
      observedRunDurationMs: data.state?.testRunDurationMs || 0,
      hostOverride: true,
    },
    metrics: {
      iterations: metric(data, 'candidate_iterations', 'count'),
      p95Ms: metric(data, 'candidate_duration', 'p(95)'),
      failureRate: metric(data, 'candidate_failures', 'rate'),
      httpFailureRate: metric(data, 'http_req_failed{scenario:soak}', 'rate'),
      responses429: metric(data, 'candidate_429s', 'count'),
      droppedIterations: metric(data, 'dropped_iterations{scenario:soak}', 'count'),
    },
    hostile: {
      tenantAttempts: metric(data, 'tenant_probe_attempts', 'count'),
      tenantFailures: metric(data, 'tenant_probe_failures', 'count'),
      tenantDeleteAttempts: metric(data, 'tenant_delete_probe_attempts', 'count'),
      tenantDeleteFailures: metric(data, 'tenant_delete_probe_failures', 'count'),
      authorizedTenantDeleteAttempts: metric(data, 'authorized_tenant_delete_probe_attempts', 'count'),
      authorizedTenantDeleteFailures: metric(data, 'authorized_tenant_delete_probe_failures', 'count'),
      facilityAttempts: metric(data, 'facility_probe_attempts', 'count'),
      facilityFailures: metric(data, 'facility_probe_failures', 'count'),
      rbacAttempts: metric(data, 'rbac_probe_attempts', 'count'),
      rbacFailures: metric(data, 'rbac_probe_failures', 'count'),
    },
    evidence: {
      requestSha256: manifest.evidence.requestSha256,
      fixtureRunNonce: manifest.evidence.fixtureRunNonce,
      fixtureStateDigest: manifest.evidence.fixtureStateDigest,
    },
  };
  return {
    [resultPath]: JSON.stringify(sanitized) + '\n',
    stdout: 'SERVER_SWITCH_CANDIDATE profile=server-switch-candidate-100vu vus=100 soak=30m host_override=true\n',
  };
}
