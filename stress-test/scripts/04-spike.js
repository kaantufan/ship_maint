// S4 — Spike Test (ani trafik)
// 5 VU baseline → 100 VU spike (30sn) → 5 VU recovery
// DB pool, queue, connection davranışı

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';
import {
  BASE_URL, HAS_TOKEN, RATE_LIMIT_ABORT_THRESHOLD, SUMMARY_TREND_STATS,
  commonHeaders, hasExpectedStatus, isRateLimited,
} from './lib/config.js';
import { PUBLIC_ENDPOINTS, AUTH_ENDPOINTS } from './lib/auth.js';
import { metricFixed, metricValue } from './lib/summary.js';

const rateLimited = new Counter('rate_limited');

export const options = {
  scenarios: {
    sudden_spike: {
      executor: 'ramping-vus',
      startVUs: 5,
      stages: [
        { duration: '30s', target: 5 },    // baseline
        { duration: '15s', target: 100 },  // sudden spike (15sn'de 100 VU'ya)
        { duration: '30s', target: 100 },  // hold
        { duration: '15s', target: 5 },    // recovery
        { duration: '30s', target: 5 },    // post-spike baseline
      ],
      tags: { scenario: 'spike' },
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.05'],
    http_req_duration: ['p(95)<3000'],
    checks: ['rate>0.85'],
    rate_limited: RATE_LIMIT_ABORT_THRESHOLD,
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
};

export default function () {
  const scenarios = HAS_TOKEN
    ? [...PUBLIC_ENDPOINTS, ...AUTH_ENDPOINTS]
    : PUBLIC_ENDPOINTS;
  const ep = scenarios[Math.floor(Math.random() * scenarios.length)];

  const res = http.get(`${BASE_URL}${ep.path}`, {
    headers: commonHeaders(),
    tags: { endpoint: ep.tag, stage: 'spike' },
  });

  const limited = isRateLimited(res);
  if (limited) rateLimited.add(1);

  check(res, {
    [`${ep.tag} expected status`]: (r) => hasExpectedStatus(r, ep.expectedStatuses),
    [`${ep.tag} not rate-limited`]: () => !limited,
  });

  sleep(0.5);
}

export function handleSummary(data) {
  return {
    'stress-test/reports/04-spike.json': JSON.stringify(data, null, 2),
    stdout: `
=== SPIKE TEST SUMMARY ===
HTTP Reqs: ${metricFixed(data, 'http_reqs', 'count', 0)}
Failed: ${(metricValue(data, 'http_req_failed', 'rate') * 100).toFixed(2)}%
p95: ${metricFixed(data, 'http_req_duration', 'p(95)', 0)}ms
p99: ${metricFixed(data, 'http_req_duration', 'p(99)', 0)}ms
==========================
`,
  };
}
