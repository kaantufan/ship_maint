import { beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import type { Request } from 'express';

const mocks = vi.hoisted(() => ({
  db: {
    facility: { findFirst: vi.fn() },
    user: { findFirst: vi.fn() },
    workOrder: { create: vi.fn() },
    externalWorkOrderMapping: { create: vi.fn() },
    externalIntegration: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  },
  prisma: { externalIntegration: { findFirst: vi.fn() } },
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: () => mocks.db }));
vi.mock('../config/database', () => ({ prisma: mocks.prisma }));
vi.mock('../middleware/auth', () => ({ authenticate: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../middleware/requireRole', () => ({ requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../queues', () => ({ getRedisConnection: () => null }));
vi.mock('../services/workOrderService', () => ({ generateWorkOrderNumber: vi.fn().mockResolvedValue('WO-1') }));
vi.mock('../utils/encryption', () => ({ encryptSecret: (v: string) => v, decryptSecret: (v: string) => v }));
vi.mock('../config/logger', () => ({ default: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));

import integrationsRouter from './integrations';

type Res = { statusCode: number; body?: { success?: boolean; data?: Record<string, unknown> }; status(c: number): Res; json(b: { success?: boolean; data?: Record<string, unknown> }): Res };
type Handler = (req: Partial<Request>, res: Res) => Promise<void>;

function routeHandler(method: string, path: string): Handler {
  const router = integrationsRouter as unknown as {
    stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: Handler }> } }>;
  };
  const layer = router.stack.find((entry) => entry.route?.path === path && entry.route.methods[method]);
  const handle = layer?.route?.stack.at(-1)?.handle;
  if (!handle) throw new Error(`Missing ${method} ${path}`);
  return handle;
}
const receiveHandler = () => routeHandler('post', '/webhook/receive');

function response(): Res {
  return {
    statusCode: 200,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

describe('incoming integration webhook replay protection', () => {
  const secret = 'integration-secret';
  const body = { facilityId: 'fac-1', externalSystemId: 'sys-1', action: 'CREATE_WORK_ORDER', data: { title: 'Pump leak' } };
  const activeCompany = { isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null };
  const signature = crypto.createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex');

  async function send(sig: string): Promise<Res> {
    const res = response();
    await receiveHandler()({ headers: { 'x-neryth-signature': sig }, body: { ...body } }, res);
    return res;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.externalIntegration.findFirst.mockResolvedValue({ id: `int-${crypto.randomUUID()}`, secretHash: secret, companyId: 'co-1', facilityId: 'fac-1', company: activeCompany });
    mocks.db.facility.findFirst.mockResolvedValue({ id: 'fac-1' });
    mocks.db.user.findFirst.mockResolvedValue({ id: 'admin-1' });
    mocks.db.workOrder.create.mockResolvedValue({ id: 'wo-1', workOrderNumber: 'WO-1' });
    mocks.db.externalWorkOrderMapping.create.mockResolvedValue({});
  });

  it('rejects an exact replay and a re-cased copy of the same valid signature', async () => {
    mocks.prisma.externalIntegration.findFirst.mockResolvedValue({ id: 'int-fixed', secretHash: secret, companyId: 'co-1', facilityId: 'fac-1', company: activeCompany });
    expect((await send(signature)).statusCode).toBe(201);
    expect((await send(signature)).statusCode).toBe(409);
    expect((await send(signature.toUpperCase())).statusCode).toBe(409);
    const mixed = signature.split('').map((c, i) => (i % 2 ? c.toUpperCase() : c)).join('');
    expect((await send(mixed)).statusCode).toBe(409);
    expect(mocks.db.workOrder.create).toHaveBeenCalledTimes(1);
  });

  it('rejects a wrong signature before any work is created', async () => {
    expect((await send('0'.repeat(64))).statusCode).toBe(401);
    expect(mocks.db.workOrder.create).not.toHaveBeenCalled();
  });

  it.each([
    ['suspended', { isActive: true, status: 'suspended', subscriptionEndDate: null, trialEndsAt: null }],
    ['inactive', { isActive: false, status: 'active', subscriptionEndDate: null, trialEndsAt: null }],
    ['subscription expired', { isActive: true, status: 'active', subscriptionEndDate: new Date(Date.now() - 1000), trialEndsAt: null }],
    ['trial expired', { isActive: true, status: 'trial', subscriptionEndDate: null, trialEndsAt: new Date(Date.now() - 1000) }],
  ])('refuses a validly signed delivery for a %s tenant without creating work', async (_label, company) => {
    mocks.prisma.externalIntegration.findFirst.mockResolvedValue({ id: 'int-gated', secretHash: secret, companyId: 'co-1', facilityId: 'fac-1', company });
    expect((await send(signature)).statusCode).toBe(403);
    expect(mocks.db.workOrder.create).not.toHaveBeenCalled();
  });
});

describe('integration management routes', () => {
  const user = { companyId: 'co-1' };
  const call = async (method: string, path: string, req: Partial<Request>) => {
    const res = response();
    await routeHandler(method, path)({ user, ...req } as Partial<Request>, res);
    return res;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.db.facility.findFirst.mockResolvedValue({ id: 'fac-1' });
    mocks.db.externalIntegration.findFirst.mockResolvedValue(null);
  });

  it('creates an integration and returns the generated secret once', async () => {
    mocks.db.externalIntegration.create.mockResolvedValue({ id: 'int-1', systemName: 'ERP', enabled: true, facilityId: 'fac-1' });
    const res = await call('post', '/facilities/:facilityId/integrations', { params: { facilityId: 'fac-1' }, body: { systemName: ' ERP ' } });
    expect(res.statusCode).toBe(201);
    expect(res.body?.data?.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(mocks.db.externalIntegration.create.mock.calls[0][0].data).toMatchObject({ systemName: 'ERP', facilityId: 'fac-1', companyId: 'co-1' });
  });

  it('rejects create without a name, for an unknown facility and for a duplicate name', async () => {
    const create = (body: unknown) => call('post', '/facilities/:facilityId/integrations', { params: { facilityId: 'fac-1' }, body });
    expect((await create({})).statusCode).toBe(400);
    mocks.db.facility.findFirst.mockResolvedValueOnce(null);
    expect((await create({ systemName: 'ERP' })).statusCode).toBe(404);
    mocks.db.externalIntegration.findFirst.mockResolvedValueOnce({ id: 'dup' });
    expect((await create({ systemName: 'ERP' })).statusCode).toBe(409);
    expect(mocks.db.externalIntegration.create).not.toHaveBeenCalled();
  });

  it('lists integrations of an existing facility only', async () => {
    mocks.db.externalIntegration.findMany.mockResolvedValue([{ id: 'int-1' }]);
    expect((await call('get', '/facilities/:facilityId/integrations', { params: { facilityId: 'fac-1' } })).statusCode).toBe(200);
    mocks.db.facility.findFirst.mockResolvedValueOnce(null);
    expect((await call('get', '/facilities/:facilityId/integrations', { params: { facilityId: 'nope' } })).statusCode).toBe(404);
  });

  it('updates only valid fields and 404s for another tenant\'s id', async () => {
    const put = (body: unknown) => call('put', '/:id', { params: { id: 'int-1' }, body });
    expect((await put({ enabled: true })).statusCode).toBe(404);
    mocks.db.externalIntegration.findFirst.mockResolvedValue({ id: 'int-1' });
    expect((await put({ enabled: 'yes' })).statusCode).toBe(400);
    mocks.db.externalIntegration.update.mockResolvedValue({ id: 'int-1', enabled: false });
    expect((await put({ enabled: false, systemName: ' New ' })).statusCode).toBe(200);
    expect(mocks.db.externalIntegration.update.mock.calls[0][0].data).toEqual({ systemName: 'New', enabled: false });
  });

  it('deletes an existing integration and 404s otherwise', async () => {
    expect((await call('delete', '/:id', { params: { id: 'int-1' } })).statusCode).toBe(404);
    mocks.db.externalIntegration.findFirst.mockResolvedValue({ id: 'int-1' });
    mocks.db.externalIntegration.delete.mockResolvedValue({});
    expect((await call('delete', '/:id', { params: { id: 'int-1' } })).statusCode).toBe(200);
    expect(mocks.db.externalIntegration.delete).toHaveBeenCalledWith({ where: { id: 'int-1' } });
  });

  it('maps a database failure to the standard 500', async () => {
    mocks.db.facility.findFirst.mockRejectedValueOnce(new Error('db down'));
    expect((await call('get', '/facilities/:facilityId/integrations', { params: { facilityId: 'fac-1' } })).statusCode).toBe(500);
  });
});
