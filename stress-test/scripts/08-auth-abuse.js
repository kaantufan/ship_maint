import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

import {
  BASE_URL, SUMMARY_TREND_STATS, boundedDuration, boundedInteger, publicProbeHeaders,
} from './lib/config.js';
import { isChallenge, securityUncontrolled5xx } from './lib/security-metrics.js';
import { standardTextSummary } from './lib/summary.js';

const RUN_ID = __ENV.NERYTH_SECURITY_RUN_ID || '';
const AUTH_RPS = boundedInteger(__ENV.SECURITY_AUTH_RPS, 3, 1, 50, 'SECURITY_AUTH_RPS');
const AUTH_DURATION = boundedDuration(__ENV.SECURITY_AUTH_DURATION, '20s', 300, 'SECURITY_AUTH_DURATION');
const authSucceeded = new Counter('auth_abuse_auth_succeeded');
const nonGenericResponses = new Counter('auth_abuse_non_generic_responses');

export const options = {
  scenarios: {
    synthetic_auth_abuse: {
      executor: 'constant-arrival-rate',
      rate: AUTH_RPS,
      timeUnit: '1s',
      duration: AUTH_DURATION,
      preAllocatedVUs: 4,
      maxVUs: 8,
    },
  },
  thresholds: {
    auth_abuse_auth_succeeded: ['count==0'],
    auth_abuse_non_generic_responses: ['count==0'],
    security_uncontrolled_5xx: ['count==0'],
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
  tags: { test: 'auth-abuse' },
};

export function setup() {
  if (!/^security-[a-f0-9]{24}$/.test(RUN_ID)) {
    throw new Error('[auth-abuse] NERYTH_SECURITY_RUN_ID must be the attested run id.');
  }
  return { runId: RUN_ID };
}

export default function (data) {
  const syntheticEmail = data.runId + '-' + String(__VU) + '-' + String(__ITER) + '@invalid.example';
  const response = http.post(BASE_URL + '/api/auth/login', JSON.stringify({
    email: syntheticEmail,
    password: 'Invalid-only-for-bounded-security-check-9z!',
  }), {
    headers: publicProbeHeaders({ 'X-Neryth-Security-Probe': data.runId }),
    redirects: 0,
    tags: { endpoint: 'synthetic-login', stage: 'auth-abuse' },
  });

  if (response.status >= 200 && response.status < 300) authSucceeded.add(1);
  if (response.status >= 500 || response.status === 0) securityUncontrolled5xx.add(1);
  const generic = [400, 401, 403, 422, 429].indexOf(response.status) !== -1 || isChallenge(response);
  if (!generic) nonGenericResponses.add(1);
  check(response, {
    'synthetic identity never authenticates': function (res) { return res.status < 200 || res.status >= 300; },
    'failure remains generic or limited': function () { return generic; },
  });
}

export function handleSummary(data) {
  return {
    'stress-test/reports/08-auth-abuse.json': JSON.stringify(data, null, 2),
    stdout: standardTextSummary(data, 'AUTH ABUSE', true),
  };
}
