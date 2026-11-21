import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import type { Request } from 'express';

const mocks = vi.hoisted(() => ({
  db: {
    apiKey: {
      count: vi.fn(),
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    facility: { findMany: vi.fn() },
  },
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: () => mocks.db }));
vi.mock('../middleware/auth', () => ({ authenticate: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../middleware/requireRole', () => ({ requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../services/planService', () => ({ planService: { canUseFeature: vi.fn().mockResolvedValue(true) } }));
vi.mock('../config/logger', () => ({ default: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));

import apiKeysRouter from './apiKeys';

type ApiKeyRequest = Pick<Request, 'body'> & {
  params?: Request['params'];
  user: { companyId: string };
};
type ApiKeyResponseBody = {
  data?: { key?: string };
  error?: { code: string; message: string };
  success?: boolean;
  message?: string;
};
type ApiKeyResponse = {
  statusCode: number;
  body: ApiKeyResponseBody | undefined;
  status: (code: number) => ApiKeyResponse;
  json: (body: ApiKeyResponseBody) => ApiKeyResponse;
};
type ApiKeyRouteHandler = (req: ApiKeyRequest, res: ApiKeyResponse) => Promise<void> | void;
type RouteLayer = {
  route?: {
    path: string;
    methods: Record<string, boolean>;
    stack: Array<{ handle: ApiKeyRouteHandler }>;
  };
};

function routeHandler(method: string, path: string): ApiKeyRouteHandler {
  const router = apiKeysRouter as unknown as { stack: RouteLayer[] };
  const layer = router.stack.find((entry) => entry.route?.path === path && entry.route.methods[method]);
  const route = layer?.route;
  const routeHandler = route?.stack.at(-1)?.handle;
  if (!routeHandler) throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
  return routeHandler;
}

function response(): ApiKeyResponse {
  const res: ApiKeyResponse = {
    statusCode: 200,
    body: undefined,
    status(code: number) { this.statusCode = code; return this; },
    json(body: ApiKeyResponseBody) { this.body = body; return this; },
  };
  return res;
}

const companyId = '11111111-1111-4111-8111-111111111111';
const facilityId = '22222222-2222-4222-8222-222222222222';

describe('API key lifecycle', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-12T10:00:00Z'));
    vi.clearAllMocks();
    mocks.db.apiKey.count.mockResolvedValue(0);
    mocks.db.facility.findMany.mockResolvedValue([{ id: facilityId }]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates a one-time-reveal key with a versioned least-privilege facility scope', async () => {
    mocks.db.apiKey.create.mockImplementation(async ({ data }: { data: { name: string; prefix: string; permissions: unknown; expiresAt: Date | null; rateLimit: number } }) => ({
      id: 'key-1', name: data.name, prefix: data.prefix, permissions: data.permissions,
      expiresAt: data.expiresAt, rateLimit: data.rateLimit, createdAt: new Date('2026-08-12T10:00:00Z'),
    }));
    const req = {
      user: { companyId },
      body: { name: 'Zapier', permissions: ['read:facilities'], facilityIds: [facilityId], expiresAt: '2026-09-01T00:00:00Z' },
    };
    const res = response();

    await routeHandler('post', '/')(req, res);

    expect(res.statusCode).toBe(201);
    expect(res.body?.data?.key).toMatch(/^gemi_[A-Za-z0-9_-]+_[a-f0-9]{64}$/);
    expect(res.body?.data).not.toHaveProperty('keyHash');
    const storedHash = mocks.db.apiKey.create.mock.calls[0][0].data.keyHash;
    expect(storedHash).toBe(crypto.createHash('sha256').update(res.body!.data!.key!).digest('hex'));
    expect(mocks.db.apiKey.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        keyHash: expect.stringMatching(/^[0-9a-f]{64}$/),
        permissions: { version: 1, permissions: ['read:facilities'], facilityIds: [facilityId] },
      }),
    }));
  });

  it('rejects empty/foreign facility scope and past expiration before storing a key', async () => {
    const handler = routeHandler('post', '/');
    for (const body of [
      { name: 'Empty scope', permissions: ['read:facilities'], facilityIds: [] },
      { name: 'Foreign scope', permissions: ['read:facilities'], facilityIds: ['33333333-3333-4333-8333-333333333333'] },
      { name: 'Expired', permissions: ['read:facilities'], facilityIds: [facilityId], expiresAt: '2020-01-01T00:00:00Z' },
    ]) {
      if (body.facilityIds.length) mocks.db.facility.findMany.mockResolvedValueOnce(body.name === 'Foreign scope' ? [] : [{ id: facilityId }]);
      const res = response();
      await handler({ user: { companyId }, body }, res);
      expect(res.statusCode).toBe(400);
    }
    expect(mocks.db.apiKey.create).not.toHaveBeenCalled();
  });

  it('rejects a malformed public key record with the standard error envelope', async () => {
    mocks.db.apiKey.findMany.mockResolvedValue([null]);
    const res = response();

    await routeHandler('get', '/')({ user: { companyId }, body: {}, params: {} }, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      error: { code: 'API_KEY_LIST_FAILED', message: 'Could not list API keys' },
    });
  });

  it('rotates atomically, reveals the replacement once, and revokes without deleting audit history', async () => {
    const storedScope = { version: 1, permissions: ['read:facilities'], facilityIds: [facilityId] };
    mocks.db.apiKey.findFirst.mockResolvedValue({ id: 'key-1', isActive: true, permissions: storedScope });
    mocks.db.apiKey.update.mockResolvedValue({ id: 'key-1', prefix: 'replacement', updatedAt: new Date() });

    const rotateRes = response();
    await routeHandler('post', '/:id/rotate')({ user: { companyId }, params: { id: 'key-1' }, body: {} }, rotateRes);
    expect(rotateRes.statusCode).toBe(200);
    expect(rotateRes.body?.data?.key).toMatch(/^gemi_/);
    const rotatedHash = mocks.db.apiKey.update.mock.calls[0][0].data.keyHash;
    expect(rotatedHash).toBe(crypto.createHash('sha256').update(rotateRes.body!.data!.key!).digest('hex'));
    expect(mocks.db.apiKey.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'key-1' },
      data: expect.objectContaining({ keyHash: expect.stringMatching(/^[0-9a-f]{64}$/), prefix: expect.any(String), lastUsedAt: null }),
    }));

    const revokeRes = response();
    await routeHandler('delete', '/:id')({ user: { companyId }, params: { id: 'key-1' }, body: {} }, revokeRes);
    expect(mocks.db.apiKey.update).toHaveBeenLastCalledWith({ where: { id: 'key-1' }, data: { isActive: false } });
    expect(revokeRes.body).toEqual({ success: true, message: 'API key revoked' });
  });
});
