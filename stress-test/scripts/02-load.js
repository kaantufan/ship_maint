// S2 — Load Test (beta capacity)
// 50 VU, 5 dakika sabit. Beta için kapasite doğrulama.

import http from 'k6/http';
import { check, sleep, group } from 'k6';
import { BASE_URL, HAS_TOKEN, commonHeaders, isRateLimited } from './lib/config.js';
import { PUBLIC_ENDPOINTS, AUTH_ENDPOINTS } from './lib/auth.js';

export const options = {
  scenarios: {
    beta_capacity: {
      executor: 'constant-vus',
      vus: parseInt(__ENV.LOAD_VUS || '50'),
      duration: __ENV.LOAD_DURATION || '5m',
      tags: { scenario: 'load' },
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.02'],            // Beta: %2 max
    http_req_duration: ['p(95)<1500', 'p(99)<3000'],
    'http_req_duration{endpoint:health}': ['p(95)<300'],
    checks: ['rate>0.95'],
  },
};

export default function () {
  // Realistik kullanıcı davranışı simülasyonu — her VU farklı endpoint hit eder
  const scenarios = HAS_TOKEN
    ? [...PUBLIC_ENDPOINTS, ...AUTH_ENDPOINTS]
    : PUBLIC_ENDPOINTS;

  // Random endpoint pick
  const ep = scenarios[Math.floor(Math.random() * scenarios.length)];
  const res = http.get(`${BASE_URL}${ep.path}`, {
    headers: commonHeaders(),
    tags: { endpoint: ep.tag, stage: 'load' },
  });

  check(res, {
    [`${ep.tag} status<500`]: (r) => r.status < 500,
    [`${ep.tag} no rate-limit`]: (r) => !isRateLimited(r),
    [`${ep.tag} response<3s`]: (r) => r.timings.duration < 3000,
  });

  // Gerçek kullanıcı think-time (300-1500ms)
  sleep(0.3 + Math.random() * 1.2);
}

export function handleSummary(data) {
  return {
    'stress-test/reports/02-load.json': JSON.stringify(data, null, 2),
    stdout: textSummary(data, 'LOAD'),
  };
}

function textSummary(data, label) {
  const m = data.metrics;
  return `
=== ${label} TEST SUMMARY ===
Duration: ${(data.state.testRunDurationMs / 1000).toFixed(1)}s
Iterations: ${m.iterations.values.count}
HTTP Reqs: ${m.http_reqs.values.count} (${(m.http_reqs.values.rate).toFixed(1)} req/s)
Failed: ${(m.http_req_failed.values.rate * 100).toFixed(2)}%
p50/p95/p99: ${m.http_req_duration.values['p(50)'].toFixed(0)}ms / ${m.http_req_duration.values['p(95)'].toFixed(0)}ms / ${m.http_req_duration.values['p(99)'].toFixed(0)}ms
VUs max: ${m.vus_max.values.max}
Checks pass: ${(m.checks.values.rate * 100).toFixed(1)}%
==============================
`;
}
