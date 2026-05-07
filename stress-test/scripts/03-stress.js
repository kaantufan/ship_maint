// S3 — Stress Test (kırılma noktası)
// Ramp 0→50→100→150→200 VU. p95>3s veya err>10% olunca abort kabul edilir.

import http from 'k6/http';
import { check, sleep } from 'k6';
import { BASE_URL, HAS_TOKEN, commonHeaders, isRateLimited } from './lib/config.js';
import { PUBLIC_ENDPOINTS, AUTH_ENDPOINTS } from './lib/auth.js';

export const options = {
  scenarios: {
    ramp_to_break: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '1m', target: 50 },   // ısınma
        { duration: '2m', target: 50 },
        { duration: '1m', target: 100 },  // kademe 1
        { duration: '2m', target: 100 },
        { duration: '1m', target: 150 },  // kademe 2
        { duration: '2m', target: 150 },
        { duration: '1m', target: 200 },  // kademe 3 (kırılma adayı)
        { duration: '2m', target: 200 },
        { duration: '1m', target: 0 },    // soğuma
      ],
      gracefulRampDown: '30s',
      tags: { scenario: 'stress' },
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.10'],            // %10 üstü = abort
    http_req_duration: ['p(95)<3000'],         // 3sn üstü = abort
    checks: ['rate>0.85'],
  },
};

export default function () {
  const scenarios = HAS_TOKEN
    ? [...PUBLIC_ENDPOINTS, ...AUTH_ENDPOINTS]
    : PUBLIC_ENDPOINTS;
  const ep = scenarios[Math.floor(Math.random() * scenarios.length)];

  const res = http.get(`${BASE_URL}${ep.path}`, {
    headers: commonHeaders(),
    tags: { endpoint: ep.tag, stage: 'stress' },
  });

  check(res, {
    [`${ep.tag} not rate-limited`]: (r) => !isRateLimited(r),
    [`${ep.tag} status<500`]: (r) => r.status < 500,
  });

  sleep(0.2 + Math.random() * 0.6);
}

export function handleSummary(data) {
  return {
    'stress-test/reports/03-stress.json': JSON.stringify(data, null, 2),
    stdout: textSummary(data, 'STRESS'),
  };
}

function textSummary(data, label) {
  const m = data.metrics;
  return `
=== ${label} TEST SUMMARY ===
Duration: ${(data.state.testRunDurationMs / 1000).toFixed(1)}s
HTTP Reqs: ${m.http_reqs.values.count} (${(m.http_reqs.values.rate).toFixed(1)} req/s)
Failed: ${(m.http_req_failed.values.rate * 100).toFixed(2)}%
p50/p95/p99: ${m.http_req_duration.values['p(50)'].toFixed(0)}ms / ${m.http_req_duration.values['p(95)'].toFixed(0)}ms / ${m.http_req_duration.values['p(99)'].toFixed(0)}ms
VUs max: ${m.vus_max.values.max}
==============================
NOT: VU breakdown için raw JSON'a bak (reports/03-stress.json).
`;
}
