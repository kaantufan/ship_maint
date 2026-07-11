export var BASE_URL = __ENV.NERYTH_BASE_URL || 'https://app.neryth.com';
export var LANDING_URL = __ENV.NERYTH_LANDING_URL || 'https://neryth.com';
export var TENANT_HOST = __ENV.NERYTH_TENANT_HOST || '';
export var TEST_TOKEN = __ENV.NERYTH_TEST_TOKEN || '';
export var HAS_TOKEN = TEST_TOKEN.length > 0;
export var TENANT_TOKENS = (__ENV.NERYTH_TENANT_TOKENS || '').split(',').filter(function (t) { return t.trim().length > 0; });
export var SUMMARY_TREND_STATS = ['avg', 'min', 'med', 'max', 'p(50)', 'p(90)', 'p(95)', 'p(99)'];
export var RATE_LIMIT_ABORT_THRESHOLD = [{ threshold: 'count==0', abortOnFail: true, delayAbortEval: '3s' }];

export function commonHeaders(extra) {
  var h = { 'Content-Type': 'application/json', 'Accept': 'application/json', 'User-Agent': 'k6-neryth-stress/1.0' };
  if (extra) { for (var k in extra) { h[k] = extra[k]; } }
  if (TENANT_HOST) h['Host'] = TENANT_HOST;
  if (HAS_TOKEN) h['Authorization'] = 'Bearer ' + TEST_TOKEN;
  return h;
}

export function isRateLimited(res) {
  return res.status === 429 || res.status === 1015 ||
    (res.body && typeof res.body === 'string' && res.body.indexOf('1015') !== -1);
}

export function hasExpectedStatus(res, expectedStatuses) {
  var statuses = expectedStatuses && expectedStatuses.length > 0 ? expectedStatuses : [200];
  return statuses.indexOf(res.status) !== -1;
}
