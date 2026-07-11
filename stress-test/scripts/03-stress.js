// S3 — Stress Test (kırılma noktası)
// Ramp 0→50→100→150→200 VU. p95>3s veya err>10% olunca abort kabul edilir.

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
    tags: { endpoint: ep.tag, stage: 'stress' },
  });

  const limited = isRateLimited(res);
  if (limited) rateLimited.add(1);

  check(res, {
    [`${ep.tag} not rate-limited`]: () => !limited,
    [`${ep.tag} expected status`]: (r) => hasExpectedStatus(r, ep.expectedStatuses),
  });

  sleep(0.2 + Math.random() * 0.6);
}

export function handleSummary(data) {
  return {
    'stress-test/reports/03-stress.json': JSON.stringify(data, null, 2),
    stdout: standardTextSummary(data, 'STRESS', true) +
      'NOT: VU breakdown icin raw JSON raporuna bak (reports/03-stress.json).\n',
  };
}
