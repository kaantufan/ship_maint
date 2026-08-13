import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  db: {
    facility: { findMany: vi.fn(), findFirst: vi.fn() },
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

function handler(method: string, path: string) {
  const layer = (externalApiRouter as any).stack.find((entry: any) => entry.route?.path === path && entry.route.methods[method]);
  if (!layer) throw new Error(`Missing ${method} ${path}`);
  return layer.route.stack.at(-1).handle;
}

function response() {
  return {
    locals: { apiKeyCtx: { companyId: 'company-1', permissions: ['read:facilities', 'read:work-orders', 'write:work-orders'], facilityIds: ['facility-a'], keyId: 'key-1', keyName: 'Zapier' } },
    statusCode: 200,
    body: undefined as any,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; return this; },
  };
}

describe('external API facility boundary', () => {
  beforeEach(() => vi.clearAllMocks());

  it('authenticates against a scoped endpoint and returns identity/scopes without secrets', async () => {
    const res = response();
    await handler('get', '/auth')({} as any, res);
    expect(res.body).toEqual({ success: true, data: {
      tenantId: 'company-1', apiKeyId: 'key-1', name: 'Zapier',
      permissions: ['read:facilities', 'read:work-orders', 'write:work-orders'], facilityIds: ['facility-a'],
    } });
    expect(JSON.stringify(res.body)).not.toMatch(/secret|keyHash|authorization/i);
  });

  it('filters facility and work-order list/detail predicates by the API key facility scope', async () => {
    mocks.db.facility.findMany.mockResolvedValue([]);
    const facilityRes = response();
    await handler('get', '/facilities')({} as any, facilityRes);
    expect(mocks.db.facility.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: { in: ['facility-a'] } }),
    }));

    mocks.db.workOrder.findMany.mockResolvedValue([]);
    mocks.db.workOrder.count.mockResolvedValue(0);
    const listRes = response();
    await handler('get', '/work-orders')({ query: {} } as any, listRes);
    expect(mocks.db.workOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ facilityId: { in: ['facility-a'] } }),
    }));

    mocks.db.workOrder.findFirst.mockResolvedValue(null);
    const detailRes = response();
    await handler('get', '/work-orders/:id')({ params: { id: 'wo-foreign' } } as any, detailRes);
    expect(mocks.db.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'wo-foreign', facilityId: { in: ['facility-a'] } }),
    }));
  });

  it('rejects a mutation outside facility scope before any database write', async () => {
    const res = response();
    await handler('post', '/work-orders')({ headers: { 'idempotency-key': 'foreign-1' }, body: { facilityId: 'facility-b', title: 'Foreign write' } } as any, res);
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FACILITY_SCOPE_DENIED');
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
    mocks.db.workOrder.create.mockImplementation(async ({ data }: any) => ({ ...created, ...data }));
    const request = {
      headers: { 'idempotency-key': 'zap-run-immutable-1' },
      body: { facilityId: 'facility-a', title: 'Inspect pump', priority: 'HIGH' },
    } as any;

    const first = response();
    await handler('post', '/work-orders')(request, first);
    expect(first.statusCode).toBe(201);
    expect(first.body.data.replayed).toBe(false);

    const replay = response();
    await handler('post', '/work-orders')(request, replay);
    expect(replay.statusCode).toBe(200);
    expect(replay.body.data).toEqual(expect.objectContaining({ workOrderId: 'wo-1', replayed: true }));
    expect(mocks.db.workOrder.create).toHaveBeenCalledTimes(1);

    const mismatch = response();
    await handler('post', '/work-orders')({ ...request, body: { ...request.body, title: 'Different command' } }, mismatch);
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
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
    await handler('post', '/work-orders')({ headers: {}, body: { facilityId: 'facility-a', title: 'No key' } } as any, res);
    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(mocks.db.workOrder.create).not.toHaveBeenCalled();
  });
});
