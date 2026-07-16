import http from 'k6/http';
import { check } from 'k6';

import {
  BASE_URL, SUMMARY_TREND_STATS, boundedDuration, boundedInteger, publicProbeHeaders,
} from './lib/config.js';
import { recordAttackOutcome } from './lib/security-metrics.js';
import { standardTextSummary } from './lib/summary.js';

const RUN_ID = __ENV.NERYTH_SECURITY_RUN_ID || '';
const EDGE_RPS = boundedInteger(__ENV.SECURITY_EDGE_RPS, 5, 1, 50, 'SECURITY_EDGE_RPS');
const EDGE_DURATION = boundedDuration(__ENV.SECURITY_EDGE_DURATION, '20s', 300, 'SECURITY_EDGE_DURATION');
const probes = [
  { method: 'GET', path: '/.env' },
  { method: 'GET', path: '/.git/config' },
  { method: 'GET', path: '/wp-login.php' },
  { method: 'GET', path: '/phpinfo.php' },
  { method: 'GET', path: '/api/../.env' },
  { method: 'TRACE', path: '/api/health' },
  { method: 'POST', path: '/api/auth/login', body: '{"email":' },
  { method: 'POST', path: '/api/auth/login', body: JSON.stringify({ email: [], password: {} }) },
];

export const options = {
  scenarios: {
    bounded_edge_corpus: {
      executor: 'constant-arrival-rate',
      rate: EDGE_RPS,
      timeUnit: '1s',
      duration: EDGE_DURATION,
      preAllocatedVUs: 4,
      maxVUs: 8,
    },
  },
  thresholds: {
    security_protected_actions: ['count==0'],
    security_uncontrolled_5xx: ['count==0'],
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
  tags: { test: 'edge-abuse' },
};

export function setup() {
  if (!/^security-[a-f0-9]{24}$/.test(RUN_ID)) {
    throw new Error('[edge-abuse] NERYTH_SECURITY_RUN_ID must be the attested run id.');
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
    tags: { endpoint: 'edge-probe', probe: String((__ITER + __VU) % probes.length) },
  });
  const outcome = recordAttackOutcome(response);
  check(response, { 'probe rejected': function () { return outcome.rejected; } });
}

export function handleSummary(data) {
  return {
    'stress-test/reports/07-edge-abuse.json': JSON.stringify(data, null, 2),
    stdout: standardTextSummary(data, 'EDGE ABUSE', true),
  };
}
