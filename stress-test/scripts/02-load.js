// S2 — Load Test (beta capacity)
// 50 VU, 5 dakika sabit. Beta için kapasite doğrulama.

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';
import {
  BASE_URL, HAS_TOKEN, RATE_LIMIT_ABORT_THRESHOLD, SUMMARY_TREND_STATS,
  commonHeaders, hasExpectedStatus, isRateLimited,
} from './lib/config.js';
import { PUBLIC_ENDPOINTS, AUTH_ENDPOINTS } from './lib/auth.js';
import { standardTextSummary } from './lib/summary.js';

const rateLimited = new Counter('rate_limited');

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
    rate_limited: RATE_LIMIT_ABORT_THRESHOLD,
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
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

  const limited = isRateLimited(res);
  if (limited) rateLimited.add(1);

  check(res, {
    [`${ep.tag} expected status`]: (r) => hasExpectedStatus(r, ep.expectedStatuses),
    [`${ep.tag} no rate-limit`]: () => !limited,
    [`${ep.tag} response<3s`]: (r) => r.timings.duration < 3000,
  });

  // Gerçek kullanıcı think-time (300-1500ms)
  sleep(0.3 + Math.random() * 1.2);
}

export function handleSummary(data) {
  return {
    'stress-test/reports/02-load.json': JSON.stringify(data, null, 2),
    stdout: standardTextSummary(data, 'LOAD', true),
  };
}
