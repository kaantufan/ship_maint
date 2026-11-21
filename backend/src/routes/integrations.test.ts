import { beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import type { Request } from 'express';

const mocks = vi.hoisted(() => ({
  db: {
    facility: { findFirst: vi.fn() },
    user: { findFirst: vi.fn() },
    workOrder: { create: vi.fn(), findFirst: vi.fn() },
    externalWorkOrderMapping: { create: vi.fn(), findFirst: vi.fn() },
    $transaction: vi.fn(),
    externalIntegration: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  },
  prisma: { externalIntegration: { findFirst: vi.fn() } },
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: () => mocks.db }));
vi.mock('../config/database', () => ({ prisma: mocks.prisma }));
vi.mock('../middleware/auth', () => ({ authenticate: (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../middleware/requireRole', () => ({ requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
vi.mock('../queues', () => ({ getRedisConnection: () => null }));
vi.mock('../services/workOrderService', () => ({
  retryOnWorkOrderNumberCollision: async (attempt: (n: string) => Promise<unknown>) => attempt('WO-1'),
}));
vi.mock('../utils/encryption', () => ({ encryptSecret: (v: string) => v, decryptSecret: (v: string) => v }));
vi.mock('../config/logger', () => ({ default: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));

import integrationsRouter from './integrations';
import { csrfProtection } from '../middleware/csrf';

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
    mocks.db.externalWorkOrderMapping.findFirst.mockResolvedValue(null);
    mocks.db.workOrder.findFirst.mockResolvedValue(null);
    mocks.db.$transaction.mockImplementation(async (fn: (tx: typeof mocks.db) => unknown) => fn(mocks.db));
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

  it.each(['/api/integrations/webhook/receive', '/api/v1/integrations/webhook/receive'])(
    'is not blocked by CSRF at %s, yet is still rejected without a valid signature (INT-02)',
    async (path) => {
      const csrfNext = vi.fn();
      const csrfRes = response() as Res & { cookie?: unknown };
      await csrfProtection({ method: 'POST', path, cookies: {}, headers: {} } as unknown as Request, csrfRes as never, csrfNext);
      expect(csrfNext).toHaveBeenCalledOnce();

      const unsigned = response();
      await receiveHandler()({ headers: {}, body: { ...body } }, unsigned);
      expect(unsigned.statusCode).toBe(401);
      expect((await send('0'.repeat(64))).statusCode).toBe(401);
      expect(mocks.db.workOrder.create).not.toHaveBeenCalled();
    },
  );

  it('verifies the HMAC over the raw request bytes, not the re-serialised body (INT-03)', async () => {
    const raw = Buffer.from(`{ "facilityId":"fac-1",  "externalSystemId":"sys-1","action":"CREATE_WORK_ORDER","data":{"title":"Pump leak"} }`);
    const rawSignature = crypto.createHmac('sha256', secret).update(raw).digest('hex');
    const deliver = async (sig: string): Promise<Res> => {
      const res = response();
      await receiveHandler()({ headers: { 'x-neryth-signature': sig }, body: { ...body }, rawBody: raw } as never, res);
      return res;
    };
    // A signature over the canonical re-serialisation no longer matches what was sent.
    expect((await deliver(signature)).statusCode).toBe(401);
    expect((await deliver(rawSignature)).statusCode).toBe(201);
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

describe('incoming webhook idempotency (INT-04 / DB-06)', () => {
  const secret = 'integration-secret';
  const activeCompany = { isActive: true, status: 'active', subscriptionEndDate: null, trialEndsAt: null };
  const uniqueViolation = () => Object.assign(new Error('unique'), { code: 'P2002', meta: { target: ['integrationId', 'externalWOId'] } });

  // The in-memory replay guard is module-level, so every delivery in this file needs a unique signature.
  let uniqueMs = 0;
  /** A signed delivery; `n` (plus a file-wide counter) makes the timestamp, and so the signature, unique. */
  function delivery(externalWOId: string | undefined, n: number, extra: Record<string, unknown> = {}) {
    const body = {
      facilityId: 'fac-1', externalSystemId: 'sys-1', action: 'CREATE_WORK_ORDER',
      data: { title: 'Pump leak', ...(externalWOId ? { externalWOId } : {}), ...extra },
      timestamp: new Date(Date.now() + n + (uniqueMs += 10)).toISOString(),
    };
    const signature = crypto.createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex');
    return { headers: { 'x-neryth-signature': signature }, body };
  }
  async function deliver(d: ReturnType<typeof delivery>): Promise<Res> {
    const res = response();
    await receiveHandler()(d, res);
    return res;
  }

  // Minimal stateful stand-in for the two tables, with the unique (integrationId, externalWOId).
  function fakeStore() {
    const workOrders = new Map<string, { id: string; workOrderNumber: string }>();
    const mappings = new Map<string, string>();
    let seq = 0;
    mocks.db.externalWorkOrderMapping.findFirst.mockImplementation(async ({ where }: { where: { externalWOId: string } }) => {
      await Promise.resolve();
      const id = mappings.get(where.externalWOId);
      return id ? { nerythWOId: id } : null;
    });
    mocks.db.workOrder.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) => workOrders.get(where.id) ?? null);
    mocks.db.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      const created: string[] = [];
      const addedMappings: string[] = [];
      const tx = {
        workOrder: {
          create: async () => {
            await Promise.resolve();
            const wo = { id: `wo-${++seq}`, workOrderNumber: `WO-${seq}` };
            workOrders.set(wo.id, wo); created.push(wo.id);
            return wo;
          },
        },
        externalWorkOrderMapping: {
          create: async ({ data }: { data: { externalWOId: string; nerythWOId: string } }) => {
            if (mappings.has(data.externalWOId)) throw uniqueViolation();
            mappings.set(data.externalWOId, data.nerythWOId); addedMappings.push(data.externalWOId);
            return {};
          },
        },
      };
      try { return await fn(tx); } catch (error) {
        created.forEach((id) => workOrders.delete(id));
        addedMappings.forEach((k) => mappings.delete(k));
        throw error;
      }
    });
    return { workOrders, mappings };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.prisma.externalIntegration.findFirst.mockResolvedValue({ id: 'int-fixed', secretHash: secret, companyId: 'co-1', facilityId: 'fac-1', company: activeCompany });
    mocks.db.facility.findFirst.mockResolvedValue({ id: 'fac-1' });
    mocks.db.user.findFirst.mockResolvedValue({ id: 'admin-1' });
    mocks.db.workOrder.create.mockResolvedValue({ id: 'wo-1', workOrderNumber: 'WO-1' });
    mocks.db.externalWorkOrderMapping.create.mockResolvedValue({});
    mocks.db.externalWorkOrderMapping.findFirst.mockResolvedValue(null);
    mocks.db.workOrder.findFirst.mockResolvedValue(null);
    mocks.db.$transaction.mockImplementation(async (fn: (tx: typeof mocks.db) => unknown) => fn(mocks.db));
  });

  it('creates the work order and its mapping inside one transaction', async () => {
    const res = await deliver(delivery('EXT-1', 1));
    expect(res.statusCode).toBe(201);
    expect(mocks.db.$transaction).toHaveBeenCalledTimes(1);
    expect(mocks.db.externalWorkOrderMapping.create.mock.calls[0][0].data).toMatchObject({
      nerythWOId: 'wo-1', externalWOId: 'EXT-1', integrationId: 'int-fixed', companyId: 'co-1',
    });
  });

  it('rolls the work order back when the mapping cannot be written (no orphan duplicate)', async () => {
    const { workOrders } = fakeStore();
    mocks.db.externalWorkOrderMapping.findFirst.mockResolvedValue(null);
    const original = mocks.db.$transaction.getMockImplementation()!;
    mocks.db.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => original(async (tx: { externalWorkOrderMapping: { create: () => Promise<unknown> } }) => {
      tx.externalWorkOrderMapping.create = async () => { throw new Error('db down'); };
      return fn(tx);
    }));
    const res = await deliver(delivery('EXT-1', 1));
    expect(res.statusCode).toBe(500);
    expect(workOrders.size).toBe(0);
  });

  it('answers a re-delivery (new signature, same external id) with the existing work order and creates nothing', async () => {
    const { workOrders } = fakeStore();
    const first = await deliver(delivery('EXT-1', 1));
    const second = await deliver(delivery('EXT-1', 2));
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(workOrders.size).toBe(1);
    expect(mocks.db.$transaction).toHaveBeenCalledTimes(1);
  });

  it('creates exactly one work order when the same event is delivered concurrently', async () => {
    const { workOrders } = fakeStore();
    const results = await Promise.all([deliver(delivery('EXT-1', 1)), deliver(delivery('EXT-1', 2)), deliver(delivery('EXT-1', 3))]);
    expect(results.map((r) => r.statusCode)).toEqual([201, 201, 201]);
    expect(new Set(results.map((r) => r.body?.data?.workOrderId)).size).toBe(1);
    expect(workOrders.size).toBe(1);
  });

  it('keeps different external ids separate', async () => {
    const { workOrders } = fakeStore();
    await deliver(delivery('EXT-1', 1));
    await deliver(delivery('EXT-2', 2));
    expect(workOrders.size).toBe(2);
  });

  it('falls back to a signature-derived external id, stable for a byte-identical redelivery', async () => {
    const d = delivery(undefined, 1);
    await deliver(d);
    expect(mocks.db.externalWorkOrderMapping.create.mock.calls[0][0].data.externalWOId).toBe(`EXT-${d.headers['x-neryth-signature']}`);
  });

  it('releases the replay key when processing fails, so the sender retry is processed instead of bounced', async () => {
    mocks.db.externalWorkOrderMapping.create.mockRejectedValueOnce(new Error('db down'));
    const d = delivery('EXT-1', 1);
    expect((await deliver(d)).statusCode).toBe(500);
    expect((await deliver(d)).statusCode).toBe(201);
  });

  it('rejects an invalid priority with 400 instead of failing in the database', async () => {
    const res = await deliver(delivery('EXT-1', 1, { priority: 'URGENT!' }));
    expect(res.statusCode).toBe(400);
    expect(mocks.db.$transaction).not.toHaveBeenCalled();
  });
});
