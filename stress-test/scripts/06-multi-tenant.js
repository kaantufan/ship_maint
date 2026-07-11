// K3 — Multi-tenant izolasyon stress
// N farklı tenant token paralel CRUD. Cross-tenant leak ve queue contention testi.

import http from 'k6/http';
import { check, sleep, group } from 'k6';
import { Counter } from 'k6/metrics';
import {
  BASE_URL, RATE_LIMIT_ABORT_THRESHOLD, SUMMARY_TREND_STATS, TENANT_TOKENS,
  hasExpectedStatus, isRateLimited,
} from './lib/config.js';
import { metricFixed, metricValue } from './lib/summary.js';

const crossTenantLeaks = new Counter('cross_tenant_leaks');
const tenantErrors = new Counter('tenant_errors');
const rateLimited = new Counter('rate_limited');

export const options = {
  scenarios: {
    multi_tenant: {
      executor: 'constant-vus',
      vus: 20,                        // 20 VU paralel, her biri farklı tenant
      duration: '3m',
      tags: { scenario: 'multi-tenant' },
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.05'],
    cross_tenant_leaks: ['count==0'],   // Sıfır tolerans
    tenant_errors: ['count<50'],
    rate_limited: RATE_LIMIT_ABORT_THRESHOLD,
  },
  summaryTrendStats: SUMMARY_TREND_STATS,
};

function tokenHeaders(token, host) {
  const h = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'Authorization': `Bearer ${token}`,
    'User-Agent': 'k6-neryth-multitenant/1.0',
  };
  if (host) h['Host'] = host;
  return h;
}

export function setup() {
  if (TENANT_TOKENS.length < 2) {
    throw new Error('[multi-tenant] NERYTH_TENANT_TOKENS must contain at least two tokens.');
  }

  // Her token için companyId çıkar
  const tenants = [];
  for (const token of TENANT_TOKENS) {
    const res = http.get(`${BASE_URL}/api/auth/me`, {
      headers: tokenHeaders(token),
    });
    if (res.status !== 200) {
      throw new Error(`[multi-tenant] /api/auth/me returned ${res.status} for a supplied token.`);
    }
    try {
      const body = JSON.parse(res.body);
      const user = body.data || body.user || body;
      if (!user.companyId || !user.id) {
        throw new Error('response does not contain user id and company id');
      }
      tenants.push({
        token,
        companyId: user.companyId,
        userId: user.id,
      });
    } catch (error) {
      throw new Error(`[multi-tenant] Invalid /api/auth/me response: ${error.message}`);
    }
  }
  console.log(`[multi-tenant] ${tenants.length} tenant identified`);
  if (tenants.length < 2) {
    throw new Error('[multi-tenant] Fewer than two tenants were identified.');
  }
  return { tenants };
}

export default function (data) {
  // Her VU'ya bir tenant ata (round-robin)
  const tenant = data.tenants[__VU % data.tenants.length];

  group(`tenant-${tenant.companyId.slice(0, 8)}`, () => {
    // Listele
    const facilitiesRes = http.get(`${BASE_URL}/api/facilities`, {
      headers: tokenHeaders(tenant.token),
      tags: { endpoint: 'facilities-list', tenantId: tenant.companyId, stage: 'multi-tenant' },
    });

    const facilitiesLimited = isRateLimited(facilitiesRes);
    if (facilitiesLimited) rateLimited.add(1);
    const facilitiesOk = check(facilitiesRes, {
      'facilities expected status': (r) => hasExpectedStatus(r, [200]),
      'facilities not rate-limited': () => !facilitiesLimited,
    });
    if (!facilitiesOk) tenantErrors.add(1);

    // Cross-tenant leak detection: dönen verilerde KENDİ companyId değil başka tenant ID görüyorsa
    if (facilitiesRes.status === 200) {
      try {
        const body = JSON.parse(facilitiesRes.body);
        const items = body.data || body.facilities || body || [];
        if (Array.isArray(items)) {
          for (const item of items) {
            if (item.companyId && item.companyId !== tenant.companyId) {
              crossTenantLeaks.add(1);
              console.error(`[LEAK] tenant ${tenant.companyId} got facility from ${item.companyId}`);
            }
          }
        }
      } catch {}
    }

    // Personnel
    const personnelRes = http.get(`${BASE_URL}/api/personnel`, {
      headers: tokenHeaders(tenant.token),
      tags: { endpoint: 'personnel-list', tenantId: tenant.companyId, stage: 'multi-tenant' },
    });
    const personnelLimited = isRateLimited(personnelRes);
    if (personnelLimited) rateLimited.add(1);
    const personnelOk = check(personnelRes, {
      'personnel expected status': (r) => hasExpectedStatus(r, [200]),
      'personnel not rate-limited': () => !personnelLimited,
    });
    if (!personnelOk) tenantErrors.add(1);

    // Work orders
    const woRes = http.get(`${BASE_URL}/api/work-orders?limit=10`, {
      headers: tokenHeaders(tenant.token),
      tags: { endpoint: 'wo-list', tenantId: tenant.companyId, stage: 'multi-tenant' },
    });
    const workOrdersLimited = isRateLimited(woRes);
    if (workOrdersLimited) rateLimited.add(1);
    const workOrdersOk = check(woRes, {
      'wo expected status': (r) => hasExpectedStatus(r, [200]),
      'wo not rate-limited': () => !workOrdersLimited,
    });
    if (!workOrdersOk) tenantErrors.add(1);
  });

  sleep(0.5 + Math.random() * 0.5);
}

export function handleSummary(data) {
  return {
    'stress-test/reports/06-multi-tenant.json': JSON.stringify(data, null, 2),
    stdout: `
=== MULTI-TENANT STRESS SUMMARY ===
Total iterations: ${metricFixed(data, 'iterations', 'count', 0)}
Failed reqs: ${(metricValue(data, 'http_req_failed', 'rate') * 100).toFixed(2)}%
Cross-tenant leaks: ${metricFixed(data, 'cross_tenant_leaks', 'count', 0)}
Tenant errors: ${metricFixed(data, 'tenant_errors', 'count', 0)}
p95: ${metricFixed(data, 'http_req_duration', 'p(95)', 0)}ms
====================================
`,
  };
}
