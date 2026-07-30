import crypto from 'crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const mocks = vi.hoisted(() => ({
  db: {
    facility: { findFirst: vi.fn() },
    externalIntegration: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    user: { findFirst: vi.fn() },
    workOrder: { create: vi.fn() },
    externalWorkOrderMapping: { create: vi.fn() },
  },
  globalPrisma: {
    externalIntegration: { findFirst: vi.fn() },
  },
  redis: { set: vi.fn() },
  getTenantPrisma: vi.fn(),
  getRedisConnection: vi.fn(),
  encryptSecret: vi.fn(),
  decryptSecret: vi.fn(),
  generateWorkOrderNumber: vi.fn(),
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mocks.getTenantPrisma }));
vi.mock('../config/database', () => ({ prisma: mocks.globalPrisma }));
vi.mock('../queues', () => ({ getRedisConnection: mocks.getRedisConnection }));
vi.mock('../utils/encryption', () => ({
  encryptSecret: mocks.encryptSecret,
  decryptSecret: mocks.decryptSecret,
}));
vi.mock('../services/workOrderService', () => ({
  generateWorkOrderNumber: mocks.generateWorkOrderNumber,
}));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('../middleware/auth', () => ({
  authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../middleware/requireRole', () => ({
  requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import router from './integrations';

function handler(method: string, path: string) {
  const layer = (router as any).stack.find(
    (candidate: any) => candidate.route?.path === path && candidate.route.methods[method],
  );
  if (!layer) throw new Error(`Missing route ${method} ${path}`);
  return layer.route.stack.at(-1).handle;
}

function req(overrides: Record<string, unknown> = {}) {
  return createMockReq({
    user: createMockUser({ role: 'ADMIN' as any }),
    params: {},
    query: {},
    body: {},
    headers: {},
    ...overrides,
  } as any);
}

const createIntegration = handler('post', '/facilities/:facilityId/integrations');
const listIntegrations = handler('get', '/facilities/:facilityId/integrations');
const updateIntegration = handler('put', '/:id');
const deleteIntegration = handler('delete', '/:id');
const receiveWebhook = handler('post', '/webhook/receive');

const integration = {
  id: 'integration-1',
  secretHash: 'encrypted-secret',
  companyId: 'company-1',
  facilityId: 'facility-1',
};

function webhookBody(overrides: Record<string, unknown> = {}) {
  return {
    facilityId: 'facility-1',
    externalSystemId: 'bridge',
    action: 'CREATE_WORK_ORDER',
    data: { title: 'Inspect pump' },
    ...overrides,
  };
}

function signedRequest(body: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  const signature = crypto
    .createHmac('sha256', 'plain-secret')
    .update(JSON.stringify(body))
    .digest('hex');
  return req({
    body,
    headers: { 'x-neryth-signature': signature },
    ...overrides,
  });
}

describe('external integration routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-30T10:00:00.000Z'));
    mocks.getTenantPrisma.mockReturnValue(mocks.db);
    mocks.getRedisConnection.mockReturnValue(mocks.redis);
    mocks.redis.set.mockResolvedValue('OK');
    mocks.decryptSecret.mockReturnValue('plain-secret');
    mocks.encryptSecret.mockImplementation((value: string) => `encrypted:${value}`);
    mocks.globalPrisma.externalIntegration.findFirst.mockResolvedValue(integration);
    mocks.db.facility.findFirst.mockResolvedValue({ id: 'facility-1' });
    mocks.db.user.findFirst.mockResolvedValue({ id: 'admin-1' });
    mocks.generateWorkOrderNumber.mockResolvedValue('WO-1');
    mocks.db.workOrder.create.mockResolvedValue({ id: 'wo-1', workOrderNumber: 'WO-1' });
    mocks.db.externalWorkOrderMapping.create.mockResolvedValue({});
  });

  it.each([undefined, 123, '   '])('rejects invalid integration systemName %s', async (systemName) => {
    const res = createMockRes();
    await createIntegration(req({
      params: { facilityId: 'facility-1' },
      body: { systemName },
    }), res);
    expect(res.statusCode).toBe(400);
    expect(mocks.db.facility.findFirst).not.toHaveBeenCalled();
  });

  it('rejects a facility outside tenant scope and duplicate names', async () => {
    mocks.db.facility.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'facility-1' });
    const missing = createMockRes();
    await createIntegration(req({
      params: { facilityId: 'other-facility' },
      body: { systemName: 'Bridge' },
    }), missing);
    expect(missing.statusCode).toBe(404);

    mocks.db.externalIntegration.findFirst.mockResolvedValue({ id: 'existing' });
    const duplicate = createMockRes();
    await createIntegration(req({
      params: { facilityId: 'facility-1' },
      body: { systemName: ' Bridge ' },
    }), duplicate);
    expect(duplicate.statusCode).toBe(409);
    expect(mocks.db.externalIntegration.findFirst).toHaveBeenCalledWith({
      where: { facilityId: 'facility-1', systemName: 'Bridge' },
    });
  });

  it('creates and returns a one-time encrypted-at-rest webhook secret', async () => {
    mocks.db.externalIntegration.findFirst.mockResolvedValue(null);
    mocks.db.externalIntegration.create.mockImplementation(async ({ data }: any) => ({
      id: 'integration-1',
      systemName: data.systemName,
      enabled: true,
      facilityId: data.facilityId,
      createdAt: new Date(),
    }));
    const res = createMockRes();

    await createIntegration(req({
      params: { facilityId: 'facility-1' },
      body: { systemName: ' Bridge ' },
    }), res);

    expect(res.statusCode).toBe(201);
    expect(res.body.data.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(mocks.encryptSecret).toHaveBeenCalledWith(res.body.data.secret);
    expect(mocks.db.externalIntegration.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        systemName: 'Bridge',
        secretHash: `encrypted:${res.body.data.secret}`,
        companyId: 'company-1',
      }),
    }));
  });

  it('maps integration create failures', async () => {
    mocks.db.facility.findFirst.mockRejectedValue(new Error('failed'));
    const res = createMockRes();
    await createIntegration(req({
      params: { facilityId: 'facility-1' },
      body: { systemName: 'Bridge' },
    }), res);
    expect(res.statusCode).toBe(500);
  });

  it('lists only integrations under a tenant-owned facility', async () => {
    mocks.db.externalIntegration.findMany.mockResolvedValue([{ id: 'integration-1' }]);
    const res = createMockRes();
    await listIntegrations(req({ params: { facilityId: 'facility-1' } }), res);
    expect(res.body).toEqual({ success: true, data: [{ id: 'integration-1' }] });

    mocks.db.facility.findFirst.mockResolvedValueOnce(null);
    const missing = createMockRes();
    await listIntegrations(req({ params: { facilityId: 'other' } }), missing);
    expect(missing.statusCode).toBe(404);
  });

  it('maps integration list failures', async () => {
    mocks.db.facility.findFirst.mockRejectedValue(new Error('failed'));
    const res = createMockRes();
    await listIntegrations(req({ params: { facilityId: 'facility-1' } }), res);
    expect(res.statusCode).toBe(500);
  });

  it('rejects missing integration and empty update payloads', async () => {
    mocks.db.externalIntegration.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(integration);
    const missing = createMockRes();
    await updateIntegration(req({ params: { id: 'missing' }, body: { enabled: true } }), missing);
    expect(missing.statusCode).toBe(404);
    const empty = createMockRes();
    await updateIntegration(req({
      params: { id: 'integration-1' },
      body: { systemName: 42, enabled: 'true' },
    }), empty);
    expect(empty.statusCode).toBe(400);
  });

  it.each([
    [{ systemName: ' Updated ' }, { systemName: 'Updated' }],
    [{ enabled: false }, { enabled: false }],
    [{ systemName: 'Both', enabled: true }, { systemName: 'Both', enabled: true }],
  ])('updates accepted integration fields %#', async (body, expected) => {
    mocks.db.externalIntegration.findFirst.mockResolvedValue(integration);
    mocks.db.externalIntegration.update.mockResolvedValue({ id: 'integration-1', ...expected });
    const res = createMockRes();
    await updateIntegration(req({ params: { id: 'integration-1' }, body }), res);
    expect(res.body.data).toMatchObject(expected);
    expect(mocks.db.externalIntegration.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expected,
    }));
  });

  it('maps integration update failures', async () => {
    mocks.db.externalIntegration.findFirst.mockRejectedValue(new Error('failed'));
    const res = createMockRes();
    await updateIntegration(req({ params: { id: 'integration-1' }, body: { enabled: true } }), res);
    expect(res.statusCode).toBe(500);
  });

  it('deletes only an existing tenant integration and maps failures', async () => {
    mocks.db.externalIntegration.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(integration)
      .mockRejectedValueOnce(new Error('failed'));
    const missing = createMockRes();
    await deleteIntegration(req({ params: { id: 'missing' } }), missing);
    expect(missing.statusCode).toBe(404);
    const ok = createMockRes();
    await deleteIntegration(req({ params: { id: 'integration-1' } }), ok);
    expect(ok.body.message).toBe('Integration deleted');
    const failed = createMockRes();
    await deleteIntegration(req({ params: { id: 'integration-1' } }), failed);
    expect(failed.statusCode).toBe(500);
  });

  it.each([
    [{}, {}, 401, 'Missing X-Neryth-Signature'],
    [{ 'x-neryth-signature': 'invalid' }, webhookBody(), 401, 'Invalid signature format'],
    [{ 'x-neryth-signature': '0'.repeat(64) }, {}, 400, 'are required'],
    [{ 'x-neryth-signature': '0'.repeat(64) }, webhookBody({ facilityId: { not: null } }), 400, 'must be strings'],
  ])('rejects malformed public webhook %#', async (headers, body, status, message) => {
    const res = createMockRes();
    await receiveWebhook(req({ headers, body }), res);
    expect(res.statusCode).toBe(status);
    expect(res.body.error).toContain(message);
  });

  it('rejects disabled/missing integration before HMAC processing', async () => {
    mocks.globalPrisma.externalIntegration.findFirst.mockResolvedValue(null);
    const res = createMockRes();
    await receiveWebhook(req({
      headers: { 'x-neryth-signature': '0'.repeat(64) },
      body: webhookBody(),
    }), res);
    expect(res.statusCode).toBe(404);
  });

  it('rejects a well-formed but invalid HMAC signature', async () => {
    const res = createMockRes();
    await receiveWebhook(req({
      headers: { 'x-neryth-signature': '0'.repeat(64) },
      body: webhookBody(),
    }), res);
    expect(res.statusCode).toBe(401);
    expect(mocks.logger.warn).toHaveBeenCalled();
  });

  it.each([
    ['not-a-date'],
    ['2026-07-30T09:54:59.000Z'],
    ['2026-07-30T10:05:01.000Z'],
  ])('rejects invalid/stale signed timestamp %s', async (timestamp) => {
    const body = webhookBody({ timestamp });
    const res = createMockRes();
    await receiveWebhook(signedRequest(body), res);
    expect(res.statusCode).toBe(401);
    expect(res.body.error).toContain('timestamp');
  });

  it('allows a fresh signed timestamp but rejects Redis-detected replay', async () => {
    const body = webhookBody({ action: 'UNKNOWN', timestamp: '2026-07-30T10:00:00.000Z' });
    mocks.redis.set.mockResolvedValue(null);
    const res = createMockRes();
    await receiveWebhook(signedRequest(body), res);
    expect(res.statusCode).toBe(409);
  });

  it('falls back to memory when Redis fails and rejects the second identical delivery', async () => {
    const body = webhookBody({ action: 'MEMORY_FALLBACK' });
    mocks.redis.set.mockRejectedValue(new Error('redis unavailable'));
    const first = createMockRes();
    await receiveWebhook(signedRequest(body), first);
    expect(first.statusCode).toBe(400);
    const replay = createMockRes();
    await receiveWebhook(signedRequest(body), replay);
    expect(replay.statusCode).toBe(409);
    expect(mocks.logger.warn).toHaveBeenCalledWith(
      'Webhook replay check via Redis failed, falling back to memory',
      { error: 'redis unavailable' },
    );
  });

  it('supports the in-memory replay path when Redis is absent', async () => {
    const body = webhookBody({ action: 'NO_REDIS' });
    mocks.getRedisConnection.mockReturnValue(null);
    const res = createMockRes();
    await receiveWebhook(signedRequest(body), res);
    expect(res.statusCode).toBe(400);
  });

  it('rejects CREATE_WORK_ORDER without a title after authentication', async () => {
    const body = webhookBody({ data: {} });
    const res = createMockRes();
    await receiveWebhook(signedRequest(body), res);
    expect(res.statusCode).toBe(400);
  });

  it('rejects webhook work-order creation for missing facility/admin', async () => {
    const bodyOne = webhookBody({ data: { title: 'Missing facility' } });
    mocks.db.facility.findFirst.mockResolvedValueOnce(null);
    const facilityMissing = createMockRes();
    await receiveWebhook(signedRequest(bodyOne), facilityMissing);
    expect(facilityMissing.statusCode).toBe(404);

    const bodyTwo = webhookBody({ data: { title: 'Missing admin' } });
    mocks.db.user.findFirst.mockResolvedValueOnce(null);
    const adminMissing = createMockRes();
    await receiveWebhook(signedRequest(bodyTwo), adminMissing);
    expect(adminMissing.statusCode).toBe(500);
  });

  it.each([
    [
      {
        title: 'T'.repeat(600),
        description: 'D'.repeat(6000),
        priority: 'HIGH',
        externalWOId: 'EXT-1',
      },
      { priority: 'HIGH', externalWOId: 'EXT-1', descriptionLength: 5000 },
    ],
    [
      { title: 'Inspect pump' },
      { priority: 'MEDIUM', externalWOId: 'EXT-1785405600000', descriptionLength: null },
    ],
  ])('creates scoped work order from authenticated webhook %#', async (data, expected) => {
    const body = webhookBody({ data });
    const res = createMockRes();
    await receiveWebhook(signedRequest(body), res);
    expect(res.statusCode).toBe(201);
    const workOrderData = mocks.db.workOrder.create.mock.calls.at(-1)?.[0].data;
    expect(workOrderData).toMatchObject({
      companyId: 'company-1',
      facilityId: 'facility-1',
      createdById: 'admin-1',
      priority: expected.priority,
    });
    expect(workOrderData.title).toHaveLength(Math.min(String(data.title).length, 500));
    expect(workOrderData.description?.length ?? null).toBe(expected.descriptionLength);
    expect(mocks.db.externalWorkOrderMapping.create.mock.calls.at(-1)?.[0].data.externalWOId)
      .toBe(expected.externalWOId);
  });

  it('returns supported actions for unknown action', async () => {
    const body = webhookBody({ action: 'DELETE_EVERYTHING' });
    const res = createMockRes();
    await receiveWebhook(signedRequest(body), res);
    expect(res.statusCode).toBe(400);
    expect(res.body.supportedActions).toEqual(['CREATE_WORK_ORDER']);
  });

  it('maps unexpected webhook processing failures', async () => {
    mocks.globalPrisma.externalIntegration.findFirst.mockRejectedValue(new Error('failed'));
    const res = createMockRes();
    await receiveWebhook(req({
      headers: { 'x-neryth-signature': '0'.repeat(64) },
      body: webhookBody(),
    }), res);
    expect(res.statusCode).toBe(500);
  });
});
