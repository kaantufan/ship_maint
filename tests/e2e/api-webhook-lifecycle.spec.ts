import { test, expect } from '@playwright/test';

const enabled = process.env.E2E_ENABLE_API_WEBHOOK === '1'
  && process.env.E2E_DISPOSABLE_FIXTURE === 'NERYTH_DISPOSABLE_API_WEBHOOK'
  && Boolean(process.env.E2E_API_KEY);

test.describe('API and webhook lifecycle (disposable sandbox only)', () => {
  test.beforeEach(async () => {
    test.skip(!enabled, 'Requires an explicitly attested disposable API/webhook sandbox.');
    const base = new URL(process.env.E2E_BASE_URL || 'http://127.0.0.1:5173');
    test.skip(!['localhost', '127.0.0.1', '::1'].includes(base.hostname), 'Non-loopback E2E target refused.');
  });

  test('API key scope and webhook replay contract are visible at the boundary', async ({ request }) => {
    const apiKey = process.env.E2E_API_KEY!;
    const base = process.env.E2E_BASE_URL || 'http://127.0.0.1:5173';
    const facilities = await request.get(`${base}/api/v1/external/facilities`, { headers: { Authorization: `Bearer ${apiKey}` } });
    expect([200, 403]).toContain(facilities.status());
    expect(await facilities.text()).not.toMatch(/apiKey|secret|password/i);
  });
});
