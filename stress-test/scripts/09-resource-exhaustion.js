import http from 'k6/http';
import { check } from 'k6';

import {
  BASE_URL, SUMMARY_TREND_STATS, boundedDuration, boundedInteger, publicProbeHeaders,
} from './lib/config.js';
import { recordAttackOutcome } from './lib/security-metrics.js';
import { standardTextSummary } from './lib/summary.js';

const RUN_ID = __ENV.NERYTH_SECURITY_RUN_ID || '';
const RESOURCE_ITERATIONS = boundedInteger(
  __ENV.SECURITY_RESOURCE_ITERATIONS,
  12,
  1,
  50,
  'SECURITY_RESOURCE_ITERATIONS',
);
const RESOURCE_MAX_DURATION = boundedDuration(
  __ENV.SECURITY_RESOURCE_MAX_DURATION,
  '30s',
  300,
  'SECURITY_RESOURCE_MAX_DURATION',
);
const oversizedJson = JSON.stringify({ email: 'bounded@invalid.example', password: 'x'.repeat(1_100_000) });
const probes = [
  { method: 'GET', path: '/api/work-orders?limit=1000000&offset=999999999' },
  { method: 'GET', path: '/api/personnel?limit=-1&page=-999999' },
  { method: 'GET', path: '/api/reports/export?limit=1000000' },
  { method: 'POST', path: '/api/auth/login', body: oversizedJson },
];

export const options = {
  scenarios: {
    bounded_resource_rejection: {
      executor: 'shared-iterations',
      vus: 2,
      iterations: RESOURCE_ITERATIONS,
      maxDuration: RESOURCE_MAX_DURATION,
    },
  },
  thresholds: {
    security_protected_actions: ['count==0'],
    security_uncontrolled_5xx: ['count==0'],
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
  tags: { test: 'resource-exhaustion' },
};

export function setup() {
  if (!/^security-[a-f0-9]{24}$/.test(RUN_ID)) {
    throw new Error('[resource-exhaustion] NERYTH_SECURITY_RUN_ID must be the attested run id.');
  }
  return { runId: RUN_ID };
}

export default function (data) {
  const probe = probes[(__ITER + __VU) % probes.length];
  const response = http.request(probe.method, BASE_URL + probe.path, probe.body || null, {
    headers: publicProbeHeaders({
      'X-Neryth-Security-Probe': data.runId,
      'X-Neryth-Probe-Expected': 'reject',
    }),
    redirects: 0,
    tags: { endpoint: 'resource-probe', probe: String((__ITER + __VU) % probes.length) },
    timeout: '5s',
  });
  const outcome = recordAttackOutcome(response);
  check(response, { 'resource abuse rejected': function () { return outcome.rejected; } });
}

export function handleSummary(data) {
  return {
    'stress-test/reports/09-resource-exhaustion.json': JSON.stringify(data, null, 2),
    stdout: standardTextSummary(data, 'RESOURCE EXHAUSTION', true),
  };
}
