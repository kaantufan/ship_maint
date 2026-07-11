import http from 'k6/http';
import { check } from 'k6';
import { BASE_URL, HAS_TOKEN, commonHeaders } from './config.js';

export function validateToken() {
  if (!HAS_TOKEN) {
    console.warn('[auth] NERYTH_TEST_TOKEN yok - public-only mod');
    return { valid: false, reason: 'no-token' };
  }
  var res = http.get(BASE_URL + '/api/auth/me', {
    headers: commonHeaders(),
    tags: { endpoint: 'auth-me', stage: 'validation' }
  });
  var ok = check(res, {
    '[validate] /api/auth/me 200': function (r) { return r.status === 200; },
    '[validate] response has user.id': function (r) {
      try {
        var b = JSON.parse(r.body);
        var u = b && (b.data || b.user) ? (b.data || b.user) : b;
        return u && u.id != null;
      } catch (e) { return false; }
    }
  });
  if (!ok) {
    console.error('[auth] Token dogrulama basarisiz: status=' + res.status);
    return { valid: false, reason: 'validation-failed-' + res.status };
  }
  return { valid: true };
}

export var PUBLIC_ENDPOINTS = [
  { path: '/api/health', tag: 'health', expectedStatuses: [200] },
  { path: '/api/health/live', tag: 'health-live', expectedStatuses: [200] },
  { path: '/api/health/ready', tag: 'health-ready', expectedStatuses: [200] },
  { path: '/api/auth/branding', tag: 'branding', expectedStatuses: [200] }
];

export var AUTH_ENDPOINTS = [
  { path: '/api/auth/me', tag: 'auth-me', expectedStatuses: [200] },
  { path: '/api/facilities', tag: 'facilities-list', expectedStatuses: [200] },
  { path: '/api/facilities/meta/sectors', tag: 'sectors', expectedStatuses: [200] },
  { path: '/api/personnel', tag: 'personnel-list', expectedStatuses: [200] },
  { path: '/api/work-orders?limit=20', tag: 'wo-list', expectedStatuses: [200] },
  { path: '/api/maintenance?limit=20', tag: 'maint-list', expectedStatuses: [200] },
  { path: '/api/dashboard/stats', tag: 'dashboard', expectedStatuses: [200] }
];
