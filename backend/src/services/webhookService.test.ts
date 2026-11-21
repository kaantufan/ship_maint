import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  enqueueJob: vi.fn(),
  getJobById: vi.fn(),
  work: vi.fn(),
  postToPublicUrl: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  db: { webhookSubscription: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() } },
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: () => mocks.db }));
vi.mock('./jobQueue', () => ({
  enqueueJob: mocks.enqueueJob,
  boss: { getJobById: mocks.getJobById, work: mocks.work },
}));
vi.mock('../utils/encryption', () => ({ decryptSecret: (value: string) => `plain:${value}` }));
vi.mock('../utils/safeOutboundRequest', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/safeOutboundRequest')>()),
  postToPublicUrl: mocks.postToPublicUrl,
}));
vi.mock('../config/logger', () => ({ default: mocks.logger }));

import {
  dispatchWebhook,
  isRetryableWebhookFailure,
  replayDeadLetter,
  registerWebhookWorker,
  signWebhookDelivery,
  verifyWebhookDelivery,
} from './webhookService';

interface WebhookDeliveryFixture {
  companyId: string;
  subscriptionId: string;
  deliveryId: string;
  url: string;
  secret: string;
  payload: {
    event: string;
    timestamp: string;
    data: Record<string, unknown>;
  };
  attempt: number;
  maxAttempts: number;
}

describe('webhook delivery security and reliability contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.enqueueJob.mockResolvedValue('job-1');
  });

  it('binds HMAC to fresh timestamp, stable delivery id and exact body; rejects replay', () => {
    const secret = 'a'.repeat(64);
    const body = '{"event":"work-order.created"}';
    const timestamp = '1786521600';
    const deliveryId = 'delivery-1';
    const signature = signWebhookDelivery(secret, timestamp, deliveryId, body);
    const replayKeys = new Set<string>();

    expect(verifyWebhookDelivery({ secret, timestamp, deliveryId, body, signature: `sha256=${signature}`, nowSeconds: 1786521600, replayKeys })).toEqual({ ok: true });
    expect(verifyWebhookDelivery({ secret, timestamp, deliveryId, body, signature: `sha256=${signature}`, nowSeconds: 1786521600, replayKeys })).toEqual({ ok: false, code: 'WEBHOOK_REPLAY' });
    expect(verifyWebhookDelivery({ secret, timestamp, deliveryId, body, signature: `sha256=${signature}`, nowSeconds: 1786521901, replayKeys: new Set() })).toEqual({ ok: false, code: 'WEBHOOK_TIMESTAMP_STALE' });
  });

  it('reuses a deterministic delivery id for duplicate event dispatch and queues encrypted secrets only', async () => {
    mocks.db.webhookSubscription.findMany.mockResolvedValue([{ id: 'sub-1', url: 'https://hooks.example.test/neryth', secret: 'encrypted-secret', events: ['work-order.created'] }]);
    await dispatchWebhook('company-1', 'work-order.created', { id: 'wo-1' });
    await dispatchWebhook('company-1', 'work-order.created', { id: 'wo-1' });
    const first = mocks.enqueueJob.mock.calls[0][1];
    const second = mocks.enqueueJob.mock.calls[1][1];
    expect(first.deliveryId).toBe(second.deliveryId);
    expect(first.companyId).toBe('company-1');
    expect(first.secret).toBe('encrypted-secret');
    expect(JSON.stringify(first)).not.toContain('plain:encrypted-secret');
  });

  it('excludes subscriptions with malformed JSON event lists without blocking valid subscriptions', async () => {
    mocks.db.webhookSubscription.findMany.mockResolvedValue([
      { id: 'invalid', url: 'https://hooks.example.test/invalid', secret: 'encrypted-secret', events: { includes: 'work-order.created' } },
      { id: 'valid', url: 'https://hooks.example.test/valid', secret: 'encrypted-secret', events: ['work-order.created'] },
    ]);

    await dispatchWebhook('company-1', 'work-order.created', { id: 'wo-1' });

    expect(mocks.enqueueJob).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueJob).toHaveBeenCalledWith('webhook-delivery', expect.objectContaining({
      subscriptionId: 'valid',
    }), expect.any(Object));
  });

  it('retries only transient failures and preserves permanent 4xx as dead-letter candidates', () => {
    expect(isRetryableWebhookFailure({ statusCode: 429 })).toBe(true);
    expect(isRetryableWebhookFailure({ statusCode: 503 })).toBe(true);
    expect(isRetryableWebhookFailure({ statusCode: 422 })).toBe(false);
    expect(isRetryableWebhookFailure({ code: 'WEBHOOK_TOTAL_TIMEOUT' })).toBe(true);
    expect(isRetryableWebhookFailure({ code: 'WEBHOOK_PRIVATE_ADDRESS' })).toBe(false);
  });

  it('executes transient retry backoff then dead-letters a permanent delivery without leaking the decrypted secret', async () => {
    let worker: ((jobs: Array<{ data: WebhookDeliveryFixture }>) => Promise<void>) | undefined;
    mocks.work.mockImplementation(async (_name: string, _options: unknown, handler: typeof worker) => { worker = handler; });
    mocks.db.webhookSubscription.findFirst.mockResolvedValue({ id: 'sub-1', failCount: 0, isActive: true, url: 'https://hooks.example.test/neryth', secret: 'encrypted-secret' });
    mocks.db.webhookSubscription.update.mockResolvedValue({});
    await registerWebhookWorker();
    expect(worker).toBeTypeOf('function');

    const job = {
      companyId: 'company-1', subscriptionId: 'sub-1', deliveryId: 'delivery-1',
      url: 'https://hooks.example.test/neryth', secret: 'encrypted-secret',
      payload: { event: 'work-order.created', timestamp: '2026-08-12T10:00:00Z', data: { id: 'wo-1' } },
      attempt: 1, maxAttempts: 3,
    };
    mocks.postToPublicUrl.mockResolvedValueOnce({ status: 503 });
    await worker!([{ data: job }]);
    expect(mocks.enqueueJob).toHaveBeenCalledWith('webhook-delivery', expect.objectContaining({
      deliveryId: 'delivery-1', attempt: 2, secret: 'encrypted-secret',
    }), expect.objectContaining({ retryLimit: 0, startAfter: expect.any(Date) }));
    expect(JSON.stringify(mocks.enqueueJob.mock.calls)).not.toContain('plain:encrypted-secret');

    vi.clearAllMocks();
    mocks.enqueueJob.mockResolvedValue('dead-1');
    mocks.db.webhookSubscription.findFirst.mockResolvedValue({ id: 'sub-1', failCount: 1, isActive: true, url: 'https://hooks.example.test/neryth', secret: 'encrypted-secret' });
    mocks.db.webhookSubscription.update.mockResolvedValue({});
    mocks.postToPublicUrl.mockResolvedValueOnce({ status: 422 });
    await worker!([{ data: { ...job, attempt: 2 } }]);
    expect(mocks.enqueueJob).toHaveBeenCalledWith('webhook-delivery-dead', expect.objectContaining({
      companyId: 'company-1', subscriptionId: 'sub-1', deliveryId: 'delivery-1', errorCode: 'WEBHOOK_REMOTE_4XX',
    }), { retryLimit: 0 });
    expect(mocks.db.webhookSubscription.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ lastError: 'WEBHOOK_REMOTE_4XX;deadLetterId=dead-1' }),
    }));
    expect(JSON.stringify(Object.values(mocks.logger).flatMap((logger) => logger.mock.calls))).not.toContain('plain:encrypted-secret');
  });

  it('re-reads the live subscription at delivery: skips deleted/inactive ones and uses the current url and secret', async () => {
    let worker: ((jobs: Array<{ data: WebhookDeliveryFixture }>) => Promise<void>) | undefined;
    mocks.work.mockImplementation(async (_name: string, _options: unknown, handler: typeof worker) => { worker = handler; });
    mocks.db.webhookSubscription.update.mockResolvedValue({});
    await registerWebhookWorker();
    const job = {
      companyId: 'company-1', subscriptionId: 'sub-1', deliveryId: 'delivery-1',
      url: 'https://old.example.test/neryth', secret: 'old-secret',
      payload: { event: 'work-order.created', timestamp: '2026-08-12T10:00:00Z', data: { id: 'wo-1' } },
      attempt: 2, maxAttempts: 3,
    };

    mocks.db.webhookSubscription.findFirst.mockResolvedValueOnce(null);
    await worker!([{ data: job }]);
    expect(mocks.db.webhookSubscription.findFirst).toHaveBeenCalledWith({ where: { id: 'sub-1', isActive: true } });
    expect(mocks.postToPublicUrl).not.toHaveBeenCalled();
    expect(mocks.enqueueJob).not.toHaveBeenCalled();

    mocks.db.webhookSubscription.findFirst.mockResolvedValueOnce({ id: 'sub-1', isActive: true, url: 'https://new.example.test/neryth', secret: 'new-secret' });
    mocks.postToPublicUrl.mockResolvedValueOnce({ status: 200 });
    await worker!([{ data: job }]);
    expect(mocks.postToPublicUrl).toHaveBeenCalledTimes(1);
    expect(mocks.postToPublicUrl.mock.calls[0][0]).toBe('https://new.example.test/neryth');
    expect(mocks.postToPublicUrl.mock.calls[0][1].headers['X-Webhook-Signature']).toBe(
      `sha256=${signWebhookDelivery('plain:new-secret', mocks.postToPublicUrl.mock.calls[0][1].headers['X-Webhook-Timestamp'], 'delivery-1', JSON.stringify(job.payload))}`,
    );
  });

  it('manual replay validates dead-letter tenant/subscription ownership and reuses the idempotency id', async () => {
    mocks.db.webhookSubscription.findFirst.mockResolvedValue({ id: 'sub-1', isActive: true });
    mocks.getJobById.mockResolvedValue({ data: {
      companyId: 'company-1', subscriptionId: 'sub-1', deliveryId: 'delivery-1',
      url: 'https://hooks.example.test/neryth', secret: 'encrypted-secret',
      payload: { event: 'work-order.created', timestamp: '2026-08-12T10:00:00Z', data: { id: 'wo-1' } },
      attempt: 3, maxAttempts: 3,
    } });
    await replayDeadLetter('company-1', 'sub-1', 'dead-1');
    expect(mocks.enqueueJob).toHaveBeenCalledWith('webhook-delivery', expect.objectContaining({
      companyId: 'company-1', subscriptionId: 'sub-1', deliveryId: 'delivery-1', attempt: 1,
    }), expect.any(Object));
  });
});
