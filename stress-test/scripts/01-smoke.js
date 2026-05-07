import http from 'k6/http';
import { check, sleep, group } from 'k6';
import { BASE_URL, LANDING_URL, HAS_TOKEN, commonHeaders, isRateLimited } from './lib/config.js';
import { PUBLIC_ENDPOINTS, AUTH_ENDPOINTS, validateToken } from './lib/auth.js';

export var options = {
  vus: 1,
  duration: __ENV.SMOKE_DURATION || '30s',
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<2000'],
    'http_req_duration{endpoint:health}': ['p(99)<800'],
    checks: ['rate>0.95']
  },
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
      var checks = {};
      checks[ep.tag + ' status<400'] = function (r) { return r.status < 400; };
      checks[ep.tag + ' not rate-limited'] = function (r) { return !isRateLimited(r); };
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
        var checks = {};
        checks[ep.tag + ' status<500'] = function (r) { return r.status < 500; };
        check(res, checks);
      }
    });
  }
  sleep(1);
}

export function handleSummary(data) {
  var m = data.metrics;
  var rate = (m.http_req_failed.values.rate * 100).toFixed(2);
  var p50 = m.http_req_duration.values['p(50)'].toFixed(0);
  var p95 = m.http_req_duration.values['p(95)'].toFixed(0);
  var p99 = m.http_req_duration.values['p(99)'].toFixed(0);
  var iter = m.iterations.values.count;
  var reqs = m.http_reqs.values.count;
  var checks = (m.checks.values.rate * 100).toFixed(1);
  var summary = '\n=== SMOKE TEST SUMMARY ===\n' +
    'Iterations: ' + iter + '\n' +
    'HTTP Reqs: ' + reqs + '\n' +
    'Failed: ' + rate + '%\n' +
    'p50/p95/p99: ' + p50 + 'ms / ' + p95 + 'ms / ' + p99 + 'ms\n' +
    'Checks pass: ' + checks + '%\n' +
    '==========================\n';
  return {
    'stress-test/reports/01-smoke.json': JSON.stringify(data, null, 2),
    stdout: summary
  };
}
