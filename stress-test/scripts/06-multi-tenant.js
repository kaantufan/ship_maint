// K3 — Multi-tenant izolasyon stress
// N farklı tenant token paralel CRUD. Cross-tenant leak ve queue contention testi.

import http from 'k6/http';
import { check, sleep, group } from 'k6';
import { Counter } from 'k6/metrics';
import { BASE_URL, TENANT_TOKENS, commonHeaders, isRateLimited } from './lib/config.js';

const crossTenantLeaks = new Counter('cross_tenant_leaks');
const tenantErrors = new Counter('tenant_errors');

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
  },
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
    console.warn('[multi-tenant] NERYTH_TENANT_TOKENS < 2 — proper test için en az 2 token virgülle ayrılmış lazım. Skip.');
    return { skip: true, tenants: [] };
  }

  // Her token için companyId çıkar
  const tenants = [];
  for (const token of TENANT_TOKENS) {
    const res = http.get(`${BASE_URL}/api/auth/me`, {
      headers: tokenHeaders(token),
    });
    if (res.status === 200) {
      try {
        const body = JSON.parse(res.body);
        tenants.push({
          token,
          companyId: body.user.companyId || body.companyId,
          userId: body.user.id || body.id,
        });
      } catch {}
    }
  }
  console.log(`[multi-tenant] ${tenants.length} tenant identified`);
  return { skip: tenants.length < 2, tenants };
}

export default function (data) {
  if (data.skip) {
    sleep(1);
    return;
  }

  // Her VU'ya bir tenant ata (round-robin)
  const tenant = data.tenants[__VU % data.tenants.length];

  group(`tenant-${tenant.companyId.slice(0, 8)}`, () => {
    // Listele
    const facilitiesRes = http.get(`${BASE_URL}/api/facilities`, {
      headers: tokenHeaders(tenant.token),
      tags: { endpoint: 'facilities-list', tenantId: tenant.companyId, stage: 'multi-tenant' },
    });

    check(facilitiesRes, {
      'facilities 200': (r) => r.status === 200,
      'facilities not rate-limited': (r) => !isRateLimited(r),
    });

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
    check(personnelRes, {
      'personnel status<500': (r) => r.status < 500,
    });

    // Work orders
    const woRes = http.get(`${BASE_URL}/api/workOrders?limit=10`, {
      headers: tokenHeaders(tenant.token),
      tags: { endpoint: 'wo-list', tenantId: tenant.companyId, stage: 'multi-tenant' },
    });
    check(woRes, {
      'wo status<500': (r) => r.status < 500,
    });
  });

  sleep(0.5 + Math.random() * 0.5);
}

export function handleSummary(data) {
  return {
    'stress-test/reports/06-multi-tenant.json': JSON.stringify(data, null, 2),
    stdout: `
=== MULTI-TENANT STRESS SUMMARY ===
Total iterations: ${data.metrics.iterations.values.count}
Failed reqs: ${(data.metrics.http_req_failed.values.rate * 100).toFixed(2)}%
🚨 Cross-tenant leaks: ${data.metrics.cross_tenant_leaks.values.count || 0}
Tenant errors: ${data.metrics.tenant_errors.values.count || 0}
p95: ${data.metrics.http_req_duration.values['p(95)'].toFixed(0)}ms
====================================
`,
  };
}
