import http from 'k6/http';
import { check, sleep, group } from 'k6';
import { Counter } from 'k6/metrics';
import {
  BASE_URL, LANDING_URL, HAS_TOKEN, RATE_LIMIT_ABORT_THRESHOLD, SUMMARY_TREND_STATS,
  commonHeaders, hasExpectedStatus, isRateLimited,
} from './lib/config.js';
import { PUBLIC_ENDPOINTS, AUTH_ENDPOINTS, validateToken } from './lib/auth.js';
import { standardTextSummary } from './lib/summary.js';

var rateLimited = new Counter('rate_limited');

export var options = {
  vus: 1,
  duration: __ENV.SMOKE_DURATION || '30s',
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<2000'],
    'http_req_duration{endpoint:health}': ['p(99)<800'],
    checks: ['rate>0.95'],
    rate_limited: RATE_LIMIT_ABORT_THRESHOLD,
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
  tags: { test: 'smoke' }
};

export function setup() {
  console.log('[smoke] BASE_URL=' + BASE_URL);
  console.log('[smoke] HAS_TOKEN=' + HAS_TOKEN);
  var validation = HAS_TOKEN ? validateToken() : { valid: false, reason: 'no-token' };
  return { tokenValid: validation.valid };
}

export default function (data) {
  group('public endpoints', function () {
    for (var i = 0; i < PUBLIC_ENDPOINTS.length; i++) {
      var ep = PUBLIC_ENDPOINTS[i];
      var res = http.get(BASE_URL + ep.path, {
        headers: commonHeaders(),
        tags: { endpoint: ep.tag, stage: 'smoke' }
      });
      var limited = isRateLimited(res);
      if (limited) rateLimited.add(1);
      var checks = {};
      checks[ep.tag + ' expected status'] = function (r) { return hasExpectedStatus(r, ep.expectedStatuses); };
      checks[ep.tag + ' not rate-limited'] = function () { return !limited; };
      check(res, checks);
    }
  });

  group('landing page', function () {
    var res = http.get(LANDING_URL, { tags: { endpoint: 'landing', stage: 'smoke' } });
    check(res, {
      'landing 200': function (r) { return r.status === 200; },
      'landing has html': function (r) { return r.body && r.body.length > 100; }
    });
  });

  if (data.tokenValid) {
    group('auth endpoints', function () {
      for (var i = 0; i < AUTH_ENDPOINTS.length; i++) {
        var ep = AUTH_ENDPOINTS[i];
        var res = http.get(BASE_URL + ep.path, {
          headers: commonHeaders(),
          tags: { endpoint: ep.tag, stage: 'smoke' }
        });
        var limited = isRateLimited(res);
        if (limited) rateLimited.add(1);
        var checks = {};
        checks[ep.tag + ' expected status'] = function (r) { return hasExpectedStatus(r, ep.expectedStatuses); };
        checks[ep.tag + ' not rate-limited'] = function () { return !limited; };
        check(res, checks);
      }
    });
  }
  sleep(1);
}

export function handleSummary(data) {
  return {
    'stress-test/reports/01-smoke.json': JSON.stringify(data, null, 2),
    stdout: standardTextSummary(data, 'SMOKE', true)
  };
}
