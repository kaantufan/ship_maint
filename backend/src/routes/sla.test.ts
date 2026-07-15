import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';

const mocks = vi.hoisted(() => ({
  db: {
    facility: { findFirst: vi.fn() },
    sLAConfig: { findFirst: vi.fn() },
    workOrder: { findFirst: vi.fn() },
  },
  service: {
    listSLAConfigs: vi.fn(),
    checkSLABreaches: vi.fn(),
    getWorkOrderSLA: vi.fn(),
    getSLAConfigById: vi.fn(),
    createSLAConfig: vi.fn(),
    updateSLAConfig: vi.fn(),
    attachSLAToWorkOrder: vi.fn(),
  },
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: () => mocks.db }));
vi.mock('../services/slaService', () => {
  class SLAServiceError extends Error {
    constructor(public readonly code: string, public readonly status: number, message: string) {
      super(message);
    }
  }
  return { SLAServiceError, ...mocks.service };
});
vi.mock('../services/capabilityService', () => ({
  CAPABILITY_KEYS: { SLA_READ: 'sla.read', SLA_CONFIGURE: 'sla.configure' },
  getFacilityCapabilities: (actor: any) => ({
    'sla.read': actor.role !== UserRole.REQUESTER,
    // Tenant SLA configuration is intentionally exact-ADMIN. SUPER_ADMIN is
    // allowed to inspect operational status, not to receive setup/edit UI.
    'sla.configure': actor.role === UserRole.ADMIN,
  }),
}));

vi.mock('../middleware', () => ({
  authenticate: (_req: any, _res: any, next: any) => next(),
  requireRole: (minimum: string) => (req: any, res: any, next: any) => {
    const roleLevel: Record<string, number> = {
      REQUESTER: 0, VIEWER: 1, TECHNICIAN: 2, MANAGER: 3, ADMIN: 4, SUPER_ADMIN: 5,
    };
    if (!req.user || roleLevel[req.user.role] < roleLevel[minimum]) {
      res.status(403).json({ error: { code: 'INSUFFICIENT_ROLE', message: 'Insufficient role' } });
      return;
    }
    next();
  },
  facilityResolver: (_req: any, _res: any, next: any) => next(),
  checkFacilityModule: () => (req: any, res: any, next: any) => {
    if (!req.facility) {
      res.status(400).json({ error: { code: 'NO_FACILITY_CONTEXT', message: 'Facility context is required' } });
      return;
    }
    if (!req.facility.slaEnabled) {
      res.status(403).json({ error: { code: 'FEATURE_DISABLED', message: 'SLA is not enabled' } });
      return;
    }
    next();
  },
}));

import router from './sla';
import * as slaService from '../services/slaService';

function response() {
  const res: any = { statusCode: 200, body: undefined };
  res.status = vi.fn((code: number) => { res.statusCode = code; return res; });
  res.json = vi.fn((body: unknown) => { res.body = body; return res; });
  return res;
}

function stack(method: string, path: string): any[] {
  const layer: any = (router as any).stack.find((entry: any) => entry.route?.path === path && entry.route.methods[method]);
  if (!layer) throw new Error(`Route ${method} ${path} not found`);
  return layer.route.stack;
}

async function run(stackItems: any[], req: any, res: any): Promise<void> {
  let index = 0;
  const next = async () => {
    const item = stackItems[index++];
    if (!item) return;
    await item.handle(req, res, next);
  };
  await next();
}

const facility = {
  id: 'facility-1', name: 'Plant', sector: 'MANUFACTURING',
  companyId: 'company-1', isActive: true, slaEnabled: true,
};

function request(role: UserRole, overrides: Record<string, unknown> = {}) {
  return {
    user: { id: `${role.toLowerCase()}-1`, companyId: 'company-1', role },
    facility,
    params: {},
    query: { facilityId: facility.id },
    body: {},
    ...overrides,
  };
}

describe('SLA route authorization and error contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.db.facility.findFirst.mockResolvedValue(facility);
    mocks.db.sLAConfig.findFirst.mockResolvedValue({ facilityId: facility.id });
    mocks.db.workOrder.findFirst.mockResolvedValue({ facilityId: facility.id });
    mocks.service.getWorkOrderSLA.mockResolvedValue({ id: 'tracking-1', workOrderId: 'wo-1', facilityId: facility.id });
  });

  it('blocks manager config listing before the facility/config handler', async () => {
    const res = response();
    await run(stack('get', '/'), request(UserRole.MANAGER), res);
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('INSUFFICIENT_ROLE');
    expect(mocks.service.listSLAConfigs).not.toHaveBeenCalled();
  });

  it('blocks SUPER_ADMIN config listing even though the role passes the admin floor', async () => {
    const res = response();
    await run(stack('get', '/'), request(UserRole.SUPER_ADMIN), res);
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('INSUFFICIENT_CAPABILITY');
    expect(mocks.service.listSLAConfigs).not.toHaveBeenCalled();
    expect(mocks.db.facility.findFirst).not.toHaveBeenCalled();
    expect(mocks.db.sLAConfig.findFirst).not.toHaveBeenCalled();
  });

  it.each(['sla-existing', 'sla-missing'])(
    'does not let SUPER_ADMIN distinguish an existing or missing config by URL: %s',
    async (configId) => {
      const res = response();
      await run(stack('get', '/:id'), request(UserRole.SUPER_ADMIN, { params: { id: configId } }), res);
      expect(res.statusCode).toBe(403);
      expect(res.body.error.code).toBe('INSUFFICIENT_CAPABILITY');
      expect(mocks.db.sLAConfig.findFirst).not.toHaveBeenCalled();
      expect(mocks.db.facility.findFirst).not.toHaveBeenCalled();
      expect(mocks.service.getSLAConfigById).not.toHaveBeenCalled();
    },
  );

  it('preserves a metadata-safe 404 for an ADMIN requesting a missing config', async () => {
    mocks.db.sLAConfig.findFirst.mockResolvedValue(null);
    const res = response();
    await run(stack('get', '/:id'), request(UserRole.ADMIN, { params: { id: 'sla-missing' } }), res);
    expect(res.statusCode).toBe(404);
    expect(res.body.error.code).toBe('SLA_RESOURCE_NOT_FOUND');
    expect(mocks.db.sLAConfig.findFirst).toHaveBeenCalledTimes(1);
    expect(mocks.service.getSLAConfigById).not.toHaveBeenCalled();
  });

  it('allows an assigned manager to read breach projections without config listing', async () => {
    mocks.service.checkSLABreaches.mockResolvedValue([{ id: 'tracking-1', workOrderId: 'wo-1' }]);
    const res = response();
    await run(stack('get', '/breaches'), request(UserRole.MANAGER), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual([{ id: 'tracking-1', workOrderId: 'wo-1' }]);
    expect(mocks.service.checkSLABreaches).toHaveBeenCalledWith(
      expect.objectContaining({ role: UserRole.MANAGER }),
      facility.id,
    );
    expect(mocks.service.listSLAConfigs).not.toHaveBeenCalled();
  });

  it('allows requester status only through the projection route', async () => {
    const res = response();
    await run(stack('get', '/work-orders/:woId'), request(UserRole.REQUESTER, { params: { woId: 'wo-1' } }), res);
    expect(res.statusCode).toBe(200);
    expect(mocks.service.getWorkOrderSLA).toHaveBeenCalledWith(expect.objectContaining({ role: UserRole.REQUESTER }), 'wo-1');
    expect(res.body.data).not.toHaveProperty('slaConfig');
  });

  it('returns FEATURE_DISABLED before service access for disabled facilities', async () => {
    mocks.db.facility.findFirst.mockResolvedValue({ ...facility, slaEnabled: false });
    const res = response();
    await run(stack('get', '/work-orders/:woId'), request(UserRole.VIEWER, {
      facility: { ...facility, slaEnabled: false }, params: { woId: 'wo-1' },
    }), res);
    expect(res.statusCode).toBe(403);
    expect(res.body.error).toEqual(expect.objectContaining({ code: 'FEATURE_DISABLED' }));
    expect(mocks.service.getWorkOrderSLA).not.toHaveBeenCalled();
  });

  it('returns metadata-safe 404 for an SLA resource in an unassigned facility', async () => {
    mocks.db.facility.findFirst.mockResolvedValue(null);
    const res = response();
    await run(stack('get', '/work-orders/:woId'), request(UserRole.MANAGER, { params: { woId: 'wo-foreign-facility' } }), res);
    expect(res.statusCode).toBe(404);
    expect(res.body.error.code).toBe('SLA_RESOURCE_NOT_FOUND');
    expect(mocks.service.getWorkOrderSLA).not.toHaveBeenCalled();
  });

  it('returns metadata-safe 404 for an unassigned facility selector', async () => {
    mocks.db.facility.findFirst.mockResolvedValue(null);
    const res = response();
    await run(stack('get', '/breaches'), request(UserRole.MANAGER, {
      query: { facilityId: 'facility-foreign' },
    }), res);
    expect(res.statusCode).toBe(404);
    expect(res.body.error.code).toBe('FACILITY_NOT_FOUND');
    expect(mocks.service.checkSLABreaches).not.toHaveBeenCalled();
  });

  it('returns metadata-safe 404 for a deleted work-order status parent', async () => {
    mocks.db.workOrder.findFirst.mockResolvedValue(null);
    const res = response();
    await run(stack('get', '/work-orders/:woId'), request(UserRole.MANAGER, {
      params: { woId: 'wo-deleted' },
    }), res);

    expect(res.statusCode).toBe(404);
    expect(res.body.error.code).toBe('SLA_RESOURCE_NOT_FOUND');
    expect(mocks.db.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'wo-deleted',
        companyId: 'company-1',
        deletedAt: null,
      }),
    }));
    expect(mocks.service.getWorkOrderSLA).not.toHaveBeenCalled();
  });

  it('rejects SLA attach for a deleted work-order parent without revealing it', async () => {
    mocks.db.workOrder.findFirst.mockResolvedValue(null);
    const res = response();
    await run(stack('post', '/attach'), request(UserRole.MANAGER, {
      body: { workOrderId: 'wo-deleted', slaConfigId: 'sla-1' },
    }), res);

    expect(res.statusCode).toBe(404);
    expect(res.body.error.code).toBe('SLA_RESOURCE_NOT_FOUND');
    expect(mocks.db.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'wo-deleted',
        companyId: 'company-1',
        deletedAt: null,
      }),
    }));
    expect(mocks.service.attachSLAToWorkOrder).not.toHaveBeenCalled();
  });

  it('returns metadata-safe 404 for a config owned by an unassigned facility', async () => {
    mocks.db.sLAConfig.findFirst.mockResolvedValue({ facilityId: 'facility-foreign' });
    mocks.db.facility.findFirst.mockResolvedValue(null);
    const res = response();
    await run(stack('get', '/:id'), request(UserRole.ADMIN, { params: { id: 'sla-foreign' } }), res);
    expect(res.statusCode).toBe(404);
    expect(res.body.error.code).toBe('SLA_RESOURCE_NOT_FOUND');
    expect(mocks.service.getSLAConfigById).not.toHaveBeenCalled();
  });

  it('rejects missing attach IDs as canonical 400 before parent lookup', async () => {
    const res = response();
    await run(stack('post', '/attach'), request(UserRole.MANAGER, { body: {} }), res);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toEqual(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    expect(mocks.db.workOrder.findFirst).not.toHaveBeenCalled();
    expect(mocks.service.attachSLAToWorkOrder).not.toHaveBeenCalled();
  });

  it('maps duplicate active config errors to deterministic 409', async () => {
    const error: any = { code: 'P2002' };
    mocks.service.createSLAConfig.mockRejectedValue(error);
    const res = response();
    await run(stack('post', '/'), request(UserRole.ADMIN, {
      body: { responseTimeMin: 30, resolutionTimeMin: 120 },
    }), res);
    // The mocked service is not responsible for Prisma mapping; this test
    // proves the route keeps unknown duplicate wrappers from becoming 500.
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('SLA_CONFIG_CONFLICT');
  });

  it('serves and mutates the tenant ADMIN SLA configuration through the scoped facility', async () => {
    mocks.service.listSLAConfigs.mockResolvedValue([{ id: 'sla-1', facilityId: facility.id }]);
    mocks.service.getSLAConfigById.mockResolvedValue({ id: 'sla-1', facilityId: facility.id });
    mocks.service.createSLAConfig.mockResolvedValue({ id: 'sla-new', facilityId: facility.id });
    mocks.service.updateSLAConfig.mockResolvedValue({ id: 'sla-1', responseTimeMin: 30 });

    const list = response();
    await run(stack('get', '/'), request(UserRole.ADMIN), list);
    expect(list.statusCode).toBe(200);
    expect(mocks.service.listSLAConfigs).toHaveBeenCalledWith(expect.objectContaining({ role: UserRole.ADMIN }), facility.id);

    const detail = response();
    await run(stack('get', '/:id'), request(UserRole.ADMIN, { params: { id: 'sla-1' } }), detail);
    expect(detail.statusCode).toBe(200);
    expect(mocks.service.getSLAConfigById).toHaveBeenCalledWith(expect.objectContaining({ role: UserRole.ADMIN }), 'sla-1');

    const created = response();
    await run(stack('post', '/'), request(UserRole.ADMIN, { body: { responseTimeMin: 30 } }), created);
    expect(created.statusCode).toBe(201);
    expect(mocks.service.createSLAConfig).toHaveBeenCalledWith(expect.objectContaining({ role: UserRole.ADMIN }), expect.objectContaining({ facilityId: facility.id }));

    const updated = response();
    await run(stack('put', '/:id'), request(UserRole.ADMIN, { params: { id: 'sla-1' }, body: { responseTimeMin: 45 } }), updated);
    expect(updated.statusCode).toBe(200);
    expect(mocks.service.updateSLAConfig).toHaveBeenCalledWith(expect.objectContaining({ role: UserRole.ADMIN }), 'sla-1', { responseTimeMin: 45 });
  });

  it('attaches SLA tracking and returns a not-found projection when tracking is absent', async () => {
    mocks.service.attachSLAToWorkOrder.mockResolvedValue({ id: 'tracking-1', workOrderId: 'wo-1' });
    const attached = response();
    await run(stack('post', '/attach'), request(UserRole.MANAGER, {
      body: { workOrderId: 'wo-1', slaConfigId: 'sla-1' },
    }), attached);
    await new Promise((resolve) => setImmediate(resolve));
    expect(attached.statusCode).toBe(201);
    expect(mocks.service.attachSLAToWorkOrder).toHaveBeenCalledWith(expect.objectContaining({ role: UserRole.MANAGER }), 'wo-1', 'sla-1');

    mocks.service.getWorkOrderSLA.mockResolvedValue(null);
    const missing = response();
    await run(stack('get', '/work-orders/:woId'), request(UserRole.MANAGER, { params: { woId: 'wo-1' } }), missing);
    await new Promise((resolve) => setImmediate(resolve));
    expect(missing.statusCode).toBe(404);
    expect(missing.body.error.code).toBe('SLA_TRACKING_NOT_FOUND');
  });

  it('maps service errors and unknown failures to the stable SLA error contract', async () => {
    mocks.service.listSLAConfigs.mockRejectedValue(new slaService.SLAServiceError('SLA_NOT_FOUND', 404, 'No config'));
    const serviceError = response();
    await run(stack('get', '/'), request(UserRole.ADMIN), serviceError);
    expect(serviceError.statusCode).toBe(404);
    expect(serviceError.body.error).toEqual({ code: 'SLA_NOT_FOUND', message: 'No config' });

    mocks.service.checkSLABreaches.mockRejectedValue({ code: 'P2025' });
    const prismaError = response();
    await run(stack('get', '/breaches'), request(UserRole.MANAGER), prismaError);
    expect(prismaError.statusCode).toBe(404);
    expect(prismaError.body.error.code).toBe('SLA_RESOURCE_NOT_FOUND');

    mocks.service.checkSLABreaches.mockRejectedValue(new Error('boom'));
    const unknown = response();
    await run(stack('get', '/breaches'), request(UserRole.MANAGER), unknown);
    expect(unknown.statusCode).toBe(500);
    expect(unknown.body.error.code).toBe('SLA_OPERATION_FAILED');
  });
});
