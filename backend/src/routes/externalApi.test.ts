import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';

const mocks = vi.hoisted(() => ({
  db: {
    facility: { findMany: vi.fn(), findFirst: vi.fn() },
    part: { findFirst: vi.fn() },
    workOrder: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn(), create: vi.fn() },
    user: { findFirst: vi.fn() },
    activityLog: { create: vi.fn() },
  },
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: () => mocks.db }));
vi.mock('../config/database', () => ({ prisma: {} }));
vi.mock('../config/logger', () => ({ default: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
vi.mock('../middleware/apiKeyAuth', () => ({
  authenticateApiKey: vi.fn(),
  requireApiPermission: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import externalApiRouter from './externalApi';
import { authenticateApiKey } from '../middleware/apiKeyAuth';

type ExternalApiRequest = Partial<Pick<Request, 'body' | 'headers' | 'params' | 'query'>>;
type ExternalApiResponseBody = {
  success?: boolean;
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
};
type ExternalApiResponse = {
  locals: { apiKeyCtx: { companyId: string; permissions: string[]; facilityIds: string[]; keyId: string; keyName: string } };
  statusCode: number;
  body: ExternalApiResponseBody | undefined;
  status: (code: number) => ExternalApiResponse;
  json: (body: ExternalApiResponseBody) => ExternalApiResponse;
};
type ExternalApiRouteHandler = (req: ExternalApiRequest, res: ExternalApiResponse) => Promise<void> | void;
type ExternalApiRouteLayer = {
  route?: {
    path: string;
    methods: Record<string, boolean>;
    stack: Array<{ handle: ExternalApiRouteHandler }>;
  };
};

function handler(method: string, path: string): ExternalApiRouteHandler {
  const router = externalApiRouter as unknown as { stack: ExternalApiRouteLayer[] };
  const layer = router.stack.find((entry) => entry.route?.path === path && entry.route.methods[method]);
  const route = layer?.route;
  const routeHandler = route?.stack.at(-1)?.handle;
  if (!routeHandler) throw new Error(`Missing ${method} ${path}`);
  return routeHandler;
}

function response(): ExternalApiResponse {
  const res: ExternalApiResponse = {
    locals: { apiKeyCtx: { companyId: 'company-1', permissions: ['read:facilities', 'read:work-orders', 'write:work-orders'], facilityIds: ['facility-a'], keyId: 'key-1', keyName: 'Zapier' } },
    statusCode: 200,
    body: undefined,
    status(code: number) { this.statusCode = code; return this; },
    json(body: ExternalApiResponseBody) { this.body = body; return this; },
  };
  return res;
}

describe('external API facility boundary', () => {
  beforeEach(() => vi.clearAllMocks());

  it('authenticates against a scoped endpoint and returns identity/scopes without secrets', async () => {
    const res = response();
    await handler('get', '/auth')({}, res);
    expect(res.body).toEqual({ success: true, data: {
      tenantId: 'company-1', apiKeyId: 'key-1', name: 'Zapier',
      permissions: ['read:facilities', 'read:work-orders', 'write:work-orders'], facilityIds: ['facility-a'],
    } });
    expect(JSON.stringify(res.body)).not.toMatch(/secret|keyHash|authorization/i);
  });

  it('filters facility and work-order list/detail predicates by the API key facility scope', async () => {
    mocks.db.facility.findMany.mockResolvedValue([]);
    const facilityRes = response();
    await handler('get', '/facilities')({}, facilityRes);
    expect(mocks.db.facility.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { in: ['facility-a'] } }),
    }));

    mocks.db.workOrder.findMany.mockResolvedValue([]);
    mocks.db.workOrder.count.mockResolvedValue(0);
    const listRes = response();
    await handler('get', '/work-orders')({ query: {} }, listRes);
    expect(mocks.db.workOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ facilityId: { in: ['facility-a'] } }),
    }));

    mocks.db.workOrder.findFirst.mockResolvedValue(null);
    const detailRes = response();
    await handler('get', '/work-orders/:id')({ params: { id: 'wo-foreign' } }, detailRes);
    expect(mocks.db.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'wo-foreign', facilityId: { in: ['facility-a'] } }),
    }));
  });

  it('rejects a mutation outside facility scope before any database write', async () => {
    const res = response();
    await handler('post', '/work-orders')({ headers: { 'idempotency-key': 'foreign-1' }, body: { facilityId: 'facility-b', title: 'Foreign write' } }, res);
    expect(res.statusCode).toBe(403);
    expect(res.body?.error?.code).toBe('FACILITY_SCOPE_DENIED');
    expect(mocks.db.workOrder.create).not.toHaveBeenCalled();
  });

  it('rejects equipment that is not in the key-scoped facility before any write', async () => {
    mocks.db.facility.findFirst.mockResolvedValue({ id: 'facility-a' });
    mocks.db.part.findFirst.mockResolvedValue(null);
    const res = response();

    await handler('post', '/work-orders')({
      headers: { 'idempotency-key': 'foreign-part-1' },
      body: { facilityId: 'facility-a', title: 'Inspect pump', equipmentId: 'part-other-tenant' },
    }, res);

    expect(res.statusCode).toBe(404);
    expect(res.body?.error?.code).toBe('EQUIPMENT_NOT_FOUND');
    expect(mocks.db.part.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'part-other-tenant', system: { facilityId: 'facility-a', deletedAt: null } },
    }));
    expect(mocks.db.workOrder.create).not.toHaveBeenCalled();
  });

  it('durably reuses a key-scoped idempotency result and rejects payload drift', async () => {
    const created = {
      id: 'wo-1', workOrderNumber: 'API-123', facilityId: 'facility-a', title: 'Inspect pump',
      description: null, priority: 'HIGH', partId: null, estimatedHours: null,
      status: 'OPEN', createdAt: new Date('2026-08-12T10:00:00Z'),
    };
    mocks.db.facility.findFirst.mockResolvedValue({ id: 'facility-a' });
    mocks.db.user.findFirst.mockResolvedValue({ id: 'admin-1' });
    mocks.db.activityLog.create.mockResolvedValue({});
    mocks.db.workOrder.findFirst.mockResolvedValueOnce(null).mockResolvedValue(created);
    mocks.db.workOrder.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...created, ...data }));
    const request = {
      headers: { 'idempotency-key': 'zap-run-immutable-1' },
      body: { facilityId: 'facility-a', title: 'Inspect pump', priority: 'HIGH' },
    };

    const first = response();
    await handler('post', '/work-orders')(request, first);
    expect(first.statusCode).toBe(201);
    expect(first.body?.data?.replayed).toBe(false);

    const replay = response();
    await handler('post', '/work-orders')(request, replay);
    expect(replay.statusCode).toBe(200);
    expect(replay.body?.data).toEqual(expect.objectContaining({ workOrderId: 'wo-1', replayed: true }));
    expect(mocks.db.workOrder.create).toHaveBeenCalledTimes(1);

    const mismatch = response();
    await handler('post', '/work-orders')({ ...request, body: { ...request.body, title: 'Different command' } }, mismatch);
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.body?.error?.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('facility-scopes a P2002 winner lookup and never returns a foreign winner', async () => {
    const foreignWinner = {
      id: 'wo-foreign', workOrderNumber: 'API-RACE', facilityId: 'facility-b', title: 'Inspect pump',
      description: null, priority: 'HIGH', partId: null, estimatedHours: null,
      status: 'OPEN', createdAt: new Date('2026-08-12T10:00:00Z'),
    };
    mocks.db.facility.findFirst.mockResolvedValue({ id: 'facility-a' });
    mocks.db.user.findFirst.mockResolvedValue({ id: 'admin-1' });
    mocks.db.workOrder.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(foreignWinner);
    mocks.db.workOrder.create.mockRejectedValue({ code: 'P2002' });
    const res = response();

    await handler('post', '/work-orders')({
      headers: { 'idempotency-key': 'race-foreign-winner' },
      body: { facilityId: 'facility-a', title: 'Inspect pump', priority: 'HIGH' },
    }, res);

    expect(res.statusCode).toBe(409);
    expect(res.body).toEqual({
      error: {
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'Idempotency-Key was already used with a different payload',
      },
    });
    expect(mocks.db.workOrder.findFirst).toHaveBeenLastCalledWith({
      where: {
        workOrderNumber: expect.any(String),
        deletedAt: null,
        facilityId: { in: ['facility-a'] },
      },
    });
    expect(res.body).not.toHaveProperty('data');
  });

  it('requires a bounded Idempotency-Key before accepting an external mutation', async () => {
    const res = response();
    await handler('post', '/work-orders')({ headers: {}, body: { facilityId: 'facility-a', title: 'No key' } }, res);
    expect(res.statusCode).toBe(400);
    expect(res.body?.error?.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(mocks.db.workOrder.create).not.toHaveBeenCalled();
  });
});

describe('external API key scope follows the facility lifecycle', () => {
  beforeEach(() => vi.clearAllMocks());

  type Middleware = (req: Record<string, unknown>, res: { locals: Record<string, unknown> }, next: (error?: unknown) => void) => Promise<void>;
  const keyAuth = (externalApiRouter as unknown as { stack: Array<{ route?: unknown; handle: Middleware }> }).stack.find((layer) => !layer.route)!.handle;
  const authenticateAs = (facilityIds: string[]) => vi.mocked(authenticateApiKey).mockImplementation(async (req, _res, next) => {
    Object.assign(req, { user: { companyId: 'company-1' }, apiKeyId: 'key-1', apiKeyName: 'Zapier', apiKeyPermissions: ['read:work-orders'], apiKeyFacilityIds: facilityIds });
    next();
  });

  it('drops a facility that was deactivated or deleted after the key was saved', async () => {
    authenticateAs(['facility-a', 'facility-inactive', 'facility-deleted']);
    mocks.db.facility.findMany.mockResolvedValue([{ id: 'facility-a' }]);
    const res = { locals: {} as Record<string, unknown> };
    const next = vi.fn();

    await keyAuth({ headers: {} }, res, next);

    expect(mocks.db.facility.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['facility-a', 'facility-inactive', 'facility-deleted'] }, isActive: true, deletedAt: null },
      select: { id: true },
    });
    expect(res.locals.apiKeyCtx).toMatchObject({ companyId: 'company-1', facilityIds: ['facility-a'], keyId: 'key-1' });
    expect(next).toHaveBeenCalledWith();
  });

  it('reads nothing once every scoped facility is gone, and a refused key never reaches the lookup', async () => {
    authenticateAs(['facility-inactive']);
    mocks.db.facility.findMany.mockResolvedValue([]);
    const res = { locals: {} as Record<string, unknown> };
    await keyAuth({ headers: {} }, res, vi.fn());
    expect(res.locals.apiKeyCtx).toMatchObject({ facilityIds: [] });

    // With the narrowed scope the list predicate matches no facility.
    mocks.db.workOrder.findMany.mockResolvedValue([]);
    mocks.db.workOrder.count.mockResolvedValue(0);
    const listRes = response();
    listRes.locals.apiKeyCtx.facilityIds = (res.locals.apiKeyCtx as { facilityIds: string[] }).facilityIds;
    await handler('get', '/work-orders')({ query: {} }, listRes);
    expect(mocks.db.workOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ facilityId: { in: [] } }) }));

    mocks.db.facility.findMany.mockClear();
    vi.mocked(authenticateApiKey).mockImplementation(async () => undefined);
    const next = vi.fn();
    await keyAuth({ headers: {} }, { locals: {} }, next);
    expect(next).not.toHaveBeenCalled();
    expect(mocks.db.facility.findMany).not.toHaveBeenCalled();
  });

  it('passes a failed facility lookup to the error handler instead of hanging', async () => {
    authenticateAs(['facility-a']);
    const failure = new Error('pool timeout');
    mocks.db.facility.findMany.mockRejectedValue(failure);
    const next = vi.fn();
    await keyAuth({ headers: {} }, { locals: {} }, next);
    expect(next).toHaveBeenCalledWith(failure);
  });
});
