import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';

const mocks = vi.hoisted(() => ({
  db: { webhookSubscription: { count: vi.fn(), create: vi.fn(), findFirst: vi.fn(), update: vi.fn() } },
  postToPublicUrl: vi.fn(),
  replayDeadLetter: vi.fn(),
  validatePublicUrl: vi.fn(),
  encryptSecret: vi.fn((value: string) => `encrypted:${value}`),
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: () => mocks.db }));
vi.mock('../middleware/auth', () => ({ authenticate: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../middleware/requireRole', () => ({ requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../services/planService', () => ({ planService: { canUseFeature: vi.fn().mockResolvedValue(true) } }));
vi.mock('../utils/urlValidator', () => ({ validatePublicUrl: mocks.validatePublicUrl }));
vi.mock('../utils/safeOutboundRequest', () => ({ postToPublicUrl: mocks.postToPublicUrl }));
vi.mock('../utils/encryption', () => ({ encryptSecret: mocks.encryptSecret }));
vi.mock('../services/webhookService', () => ({
  WEBHOOK_EVENTS: ['work-order.created'],
  sendTestWebhook: vi.fn(),
  replayDeadLetter: mocks.replayDeadLetter,
}));
vi.mock('../config/logger', () => ({ default: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));

import webhooksRouter from './webhooks';

type WebhookRequest = Partial<Pick<Request, 'body' | 'params'>> & { user: { companyId: string } };
type WebhookResponseBody = {
  data?: { secret?: string; jobId?: string; deliveryId?: string };
  error?: { code: string; message: string };
};
type WebhookResponse = {
  statusCode: number;
  body: WebhookResponseBody | undefined;
  status: (code: number) => WebhookResponse;
  json: (body: WebhookResponseBody) => WebhookResponse;
};
type WebhookRouteHandler = (req: WebhookRequest, res: WebhookResponse) => Promise<void> | void;
type WebhookRouteLayer = {
  route?: {
    path: string;
    methods: Record<string, boolean>;
    stack: Array<{ handle: WebhookRouteHandler }>;
  };
};

function handler(method: string, path: string): WebhookRouteHandler {
  const router = webhooksRouter as unknown as { stack: WebhookRouteLayer[] };
  const layer = router.stack.find((entry) => entry.route?.path === path && entry.route.methods[method]);
  const route = layer?.route;
  const routeHandler = route?.stack.at(-1)?.handle;
  if (!routeHandler) throw new Error(`Missing ${method} ${path}`);
  return routeHandler;
}

function response(): WebhookResponse {
  const res: WebhookResponse = {
    statusCode: 200,
    body: undefined,
    status(code: number) { this.statusCode = code; return this; },
    json(body: WebhookResponseBody) { this.body = body; return this; },
  };
  return res;
}

describe('webhook management route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.validatePublicUrl.mockResolvedValue(null);
  });

  it('uses the pinned bounded outbound client for verification instead of global fetch', async () => {
    mocks.db.webhookSubscription.count.mockResolvedValue(0);
    mocks.db.webhookSubscription.create.mockResolvedValue({ id: 'sub-1', url: 'https://hooks.example.test/neryth', events: ['work-order.created'], isActive: true, createdAt: new Date() });
    mocks.postToPublicUrl.mockResolvedValue({ status: 204 });
    const res = response();
    await handler('post', '/')({ user: { companyId: 'company-1' }, body: { url: 'https://hooks.example.test/neryth', events: ['work-order.created'] } }, res);
    expect(res.statusCode).toBe(201);
    expect(mocks.postToPublicUrl).toHaveBeenCalledWith('https://hooks.example.test/neryth', expect.objectContaining({ totalTimeoutMs: 5_000, inactivityTimeoutMs: 2_000 }));
    const rawSecret = res.body?.data?.secret;
    expect(mocks.db.webhookSubscription.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ secret: `encrypted:${rawSecret}` }),
    }));
    expect(JSON.stringify(mocks.db.webhookSubscription.create.mock.calls)).not.toContain(`"secret":"${rawSecret}"`);
  });

  it('rejects a private target before verification or persistence even when skipVerification is requested', async () => {
    mocks.validatePublicUrl.mockResolvedValue('Private/internal URLs are not allowed');
    const res = response();
    await handler('post', '/')({ user: { companyId: 'company-1' }, body: { url: 'https://127.0.0.1/internal', events: ['work-order.created'], skipVerification: true } }, res);
    expect(res.statusCode).toBe(400);
    expect(res.body?.error?.code).toBe('WEBHOOK_URL_INVALID');
    expect(mocks.postToPublicUrl).not.toHaveBeenCalled();
    expect(mocks.db.webhookSubscription.create).not.toHaveBeenCalled();
  });

  it('replays only an owned dead-letter job without accepting a replacement payload', async () => {
    mocks.db.webhookSubscription.findFirst.mockResolvedValue({ id: 'sub-1' });
    mocks.replayDeadLetter.mockResolvedValue({ jobId: 'retry-1', deliveryId: 'delivery-1' });
    const res = response();
    await handler('post', '/:id/replay')({ user: { companyId: 'company-1' }, params: { id: 'sub-1' }, body: { deadLetterId: 'dead-1' } }, res);
    expect(mocks.replayDeadLetter).toHaveBeenCalledWith('company-1', 'sub-1', 'dead-1');
    expect(res.body?.data).toEqual({ jobId: 'retry-1', deliveryId: 'delivery-1' });
  });

  it('does not reveal or replay a subscription outside the current tenant', async () => {
    mocks.db.webhookSubscription.findFirst.mockResolvedValue(null);
    const res = response();

    await handler('post', '/:id/replay')({
      user: { companyId: 'company-1' },
      params: { id: 'foreign-subscription' },
      body: { deadLetterId: 'dead-1' },
    }, res);

    expect(res.statusCode).toBe(404);
    expect(res.body?.error?.code).toBe('WEBHOOK_NOT_FOUND');
    expect(mocks.replayDeadLetter).not.toHaveBeenCalled();
  });
});
