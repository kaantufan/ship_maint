import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import { requireGuardedAuditEnvironment } from './guardedAuditRuntime';
import { signWebhookDelivery, verifyWebhookDelivery } from '../../backend/src/services/webhookSignature';

function requiredFixtureValue(name: string, pattern: RegExp): string {
  const value = process.env[name] ?? '';
  if (!pattern.test(value)) throw new Error(`Guarded API/webhook fixture is missing ${name}.`);
  return value;
}

async function csrfHeader(page: Page) {
  const csrf = (await page.context().cookies()).find((cookie) => cookie.name === 'csrf-token')?.value;
  if (!csrf || !/^[0-9a-f]{64}$/.test(csrf)) throw new Error('Guarded API/webhook mutation requires the run-owned CSRF cookie.');
  return { 'X-CSRF-Token': csrf };
}

test.describe('Guarded API key and webhook lifecycle', () => {
  test('rotates and revokes the run-owned scoped API key on the canonical external routes', async ({ guardedLoggedInAdmin: page }) => {
    const environment = requireGuardedAuditEnvironment();
    const keyId = requiredFixtureValue('E2E_API_WEBHOOK_KEY_ID', /^[0-9a-f-]{36}$/i);
    const initialKey = requiredFixtureValue('E2E_API_WEBHOOK_KEY', /^gemi_[A-Za-z0-9_-]+_[0-9a-f]{64}$/);
    const facilityId = requiredFixtureValue('E2E_API_WEBHOOK_FACILITY_ID', /^[0-9a-f-]{36}$/i);
    const deniedFacilityId = requiredFixtureValue('E2E_API_WEBHOOK_DENIED_FACILITY_ID', /^[0-9a-f-]{36}$/i);
    const external = `${environment.backendApiUrl}/external`;
    const browserApi = `${new URL(page.url()).origin}/api`;
    const initialHeaders = { Authorization: `Bearer ${initialKey}` };

    const auth = await page.request.get(`${external}/auth`, { headers: initialHeaders });
    expect(auth.status()).toBe(200);
    const authBody = await auth.json();
    expect(authBody.data).toEqual(expect.objectContaining({
      tenantId: environment.companyId,
      apiKeyId: keyId,
      facilityIds: [facilityId],
      permissions: expect.arrayContaining(['read:facilities', 'read:work-orders', 'write:work-orders']),
    }));
    expect(JSON.stringify(authBody)).not.toMatch(/keyHash|password|authorization|"secret"/i);

    const facilities = await page.request.get(`${external}/facilities`, { headers: initialHeaders });
    expect(facilities.status()).toBe(200);
    expect((await facilities.json()).data.map((facility: { id: string }) => facility.id)).toEqual([facilityId]);

    const denied = await page.request.get(`${external}/work-orders?facilityId=${deniedFacilityId}`, { headers: initialHeaders });
    expect(denied.status()).toBe(403);
    expect((await denied.json()).error.code).toBe('FACILITY_SCOPE_DENIED');

    const browserHeaders = await csrfHeader(page);
    const rotate = await page.request.post(`${browserApi}/api-keys/${keyId}/rotate`, { headers: browserHeaders });
    expect(rotate.status()).toBe(200);
    const rotateBody = await rotate.json();
    const replacementKey = rotateBody.data.key as string;
    expect(replacementKey).toMatch(/^gemi_[A-Za-z0-9_-]+_[0-9a-f]{64}$/);
    expect(replacementKey).not.toBe(initialKey);
    expect(JSON.stringify(rotateBody)).not.toMatch(/keyHash|password|authorization/i);

    expect((await page.request.get(`${external}/auth`, { headers: initialHeaders })).status()).toBe(401);
    const replacementHeaders = { Authorization: `Bearer ${replacementKey}` };
    expect((await page.request.get(`${external}/auth`, { headers: replacementHeaders })).status()).toBe(200);

    const listed = await page.request.get(`${browserApi}/api-keys`);
    expect(listed.status()).toBe(200);
    const listedText = JSON.stringify(await listed.json());
    expect(listedText).not.toContain(initialKey);
    expect(listedText).not.toContain(replacementKey);
    expect(listedText).not.toMatch(/keyHash|"key"\s*:/i);

    const revoke = await page.request.delete(`${browserApi}/api-keys/${keyId}`, { headers: browserHeaders });
    expect(revoke.status()).toBe(200);
    expect((await page.request.get(`${external}/auth`, { headers: replacementHeaders })).status()).toBe(401);
  });

  test('rejects webhook SSRF and proves one-time secret plus HMAC freshness and replay controls', async ({ guardedLoggedInAdmin: page }) => {
    const environment = requireGuardedAuditEnvironment();
    const browserApi = `${new URL(page.url()).origin}/api`;
    const headers = await csrfHeader(page);
    const privateTarget = await page.request.post(`${browserApi}/webhooks`, {
      headers,
      data: { url: 'https://127.0.0.1/internal', events: ['work-order.created'], skipVerification: true },
    });
    expect(privateTarget.status()).toBe(400);
    expect(JSON.stringify(await privateTarget.json())).toMatch(/private|internal/i);

    // A public literal avoids DNS and skipVerification prevents any provider or
    // sandbox delivery. This test exercises only the owned management plane.
    const created = await page.request.post(`${browserApi}/webhooks`, {
      headers,
      data: { url: 'https://8.8.8.8/neryth-guarded', events: ['work-order.created'], skipVerification: true },
    });
    expect(created.status()).toBe(201);
    const createdBody = await created.json();
    const subscriptionId = createdBody.data.id as string;
    const secret = createdBody.data.secret as string;
    expect(subscriptionId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(secret).toMatch(/^[0-9a-f]{64}$/);

    const timestamp = String(Math.floor(Date.now() / 1000));
    const deliveryId = `guarded-${environment.runNonce.slice(0, 24)}`;
    const body = JSON.stringify({ event: 'work-order.created', data: { id: 'guarded-work-order' } });
    const signature = signWebhookDelivery(secret, timestamp, deliveryId, body);
    const replayKeys = new Set<string>();
    expect(verifyWebhookDelivery({ secret, timestamp, deliveryId, body, signature, replayKeys })).toEqual({ ok: true });
    expect(verifyWebhookDelivery({ secret, timestamp, deliveryId, body, signature, replayKeys })).toEqual({ ok: false, code: 'WEBHOOK_REPLAY' });
    expect(verifyWebhookDelivery({ secret, timestamp: String(Number(timestamp) - 301), deliveryId: `${deliveryId}-stale`, body, signature, replayKeys: new Set() })).toEqual({ ok: false, code: 'WEBHOOK_TIMESTAMP_STALE' });

    const listed = await page.request.get(`${browserApi}/webhooks`);
    expect(listed.status()).toBe(200);
    const listedText = JSON.stringify(await listed.json());
    expect(listedText).not.toContain(secret);
    expect(listedText).not.toMatch(/"secret"\s*:/i);

    const removed = await page.request.delete(`${browserApi}/webhooks/${subscriptionId}`, { headers });
    expect(removed.status()).toBe(200);
  });
});
