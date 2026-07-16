import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';

const mocks = vi.hoisted(() => ({
  db: {
    facility: { findFirst: vi.fn() },
    facilityAssignment: { findFirst: vi.fn() },
    sLAConfig: { create: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    workOrder: { findFirst: vi.fn() },
    workOrderSLA: { create: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: () => mocks.db }));
vi.mock('../config/logger', () => ({ default: { info: vi.fn(), error: vi.fn() } }));

import {
  SLAServiceError,
  attachSLAToWorkOrder,
  createSLAConfig,
  getSLAConfigById,
  getActiveSLAConfigForFacility,
  listSLAConfigs,
  updateSLAConfig,
  getWorkOrderSLA,
  checkSLABreaches,
} from './slaService';

const facility = { id: 'facility-1', companyId: 'company-1', slaEnabled: true, deletedAt: null };
const config = {
  id: 'sla-1', companyId: 'company-1', facilityId: 'facility-1', isActive: true,
  responseTimeMin: 30, resolutionTimeMin: 120,
};

const trackingWithConfig = {
  id: 'tracking-1', workOrderId: 'wo-1', facilityId: 'facility-1',
  responseDeadline: new Date(1), resolutionDeadline: new Date(2),
  respondedAt: null, resolvedAt: null, escalationLevel: 1,
  lastEscalatedAt: null, createdAt: new Date(0),
  // These values are deliberately sensitive: the regression tests must prove
  // that non-ADMIN status readers never receive the thresholds.
  slaConfig: {
    id: 'sla-secret', responseTimeMin: 30, resolutionTimeMin: 120,
    escalation1Pct: 80, escalation2Pct: 100, escalation3Pct: 120,
  },
};

describe('slaService progressive disclosure', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.db.$transaction.mockImplementation(async (fn: any) => fn(mocks.db));
  });

  it('requires an enabled concrete facility and persists isActive on create', async () => {
    mocks.db.facility.findFirst.mockResolvedValue(facility);
    mocks.db.sLAConfig.create.mockResolvedValue(config);

    await createSLAConfig('company-1', {
      facilityId: 'facility-1', name: 'Plant SLA', responseTimeMin: 30,
      resolutionTimeMin: 120, isActive: false,
    });

    expect(mocks.db.sLAConfig.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ facilityId: 'facility-1', isActive: false, companyId: 'company-1' }),
    }));

    mocks.db.facility.findFirst.mockResolvedValue({ ...facility, slaEnabled: false });
    await expect(createSLAConfig('company-1', {
      facilityId: 'facility-1', responseTimeMin: 30, resolutionTimeMin: 120,
    })).rejects.toMatchObject({ code: 'FEATURE_DISABLED', status: 403 });
    expect(mocks.db.sLAConfig.create).toHaveBeenCalledTimes(1);
  });

  it('looks up a config by exact config ID and never falls back to a null-facility config', async () => {
    mocks.db.sLAConfig.findFirst.mockResolvedValue(config);
    mocks.db.facility.findFirst.mockResolvedValue(facility);

    await expect(getSLAConfigById('company-1', 'sla-1')).resolves.toEqual(config);
    expect(mocks.db.sLAConfig.findFirst).toHaveBeenCalledWith({ where: { id: 'sla-1', companyId: 'company-1', facilityId: { not: null } } });

    mocks.db.sLAConfig.findFirst.mockResolvedValue(null);
    await expect(getActiveSLAConfigForFacility('company-1', 'facility-1')).resolves.toBeNull();
    expect(mocks.db.sLAConfig.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { facilityId: 'facility-1', companyId: 'company-1', isActive: true },
    }));
  });

  it('uses the normalized facility ID when reading the active config', async () => {
    mocks.db.facility.findFirst.mockResolvedValue(facility);
    mocks.db.sLAConfig.findFirst.mockResolvedValue(config);

    await expect(getActiveSLAConfigForFacility('company-1', '  facility-1  ')).resolves.toEqual(config);

    expect(mocks.db.facility.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'facility-1' }),
    }));
    expect(mocks.db.sLAConfig.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { facilityId: 'facility-1', companyId: 'company-1', isActive: true },
    }));
  });

  it('persists isActive updates only for an enabled same-tenant facility', async () => {
    mocks.db.sLAConfig.findFirst.mockResolvedValue(config);
    mocks.db.facility.findFirst.mockResolvedValue(facility);
    mocks.db.sLAConfig.updateMany.mockResolvedValue({ count: 1 });
    mocks.db.sLAConfig.findFirst.mockResolvedValueOnce(config).mockResolvedValueOnce({ ...config, isActive: false });

    await expect(updateSLAConfig('company-1', 'sla-1', { isActive: false }))
      .resolves.toMatchObject({ isActive: false });
    expect(mocks.db.sLAConfig.updateMany).toHaveBeenCalledWith({
      where: { id: 'sla-1', companyId: 'company-1', facilityId: 'facility-1' },
      data: { isActive: false },
    });
  });

  it('rejects cross-facility attach metadata-safely before creating tracking', async () => {
    mocks.db.workOrder.findFirst.mockResolvedValue({
      id: 'wo-1', facilityId: 'facility-1', companyId: 'company-1', createdAt: new Date(0), status: 'OPEN',
    });
    mocks.db.sLAConfig.findFirst.mockResolvedValue({ ...config, facilityId: 'facility-2' });
    mocks.db.facility.findFirst.mockResolvedValue(facility);

    await expect(attachSLAToWorkOrder('company-1', 'wo-1', 'sla-1'))
      .rejects.toBeInstanceOf(SLAServiceError);
    await expect(attachSLAToWorkOrder('company-1', 'wo-1', 'sla-1'))
      .rejects.toMatchObject({ code: 'SLA_CONFIG_NOT_FOUND', status: 404 });
    expect(mocks.db.workOrderSLA.create).not.toHaveBeenCalled();
  });

  it('rejects attach for a soft-deleted work order before facility resolution', async () => {
    const manager = { id: 'manager-1', companyId: 'company-1', role: UserRole.MANAGER };
    mocks.db.workOrder.findFirst.mockResolvedValue(null);

    await expect(attachSLAToWorkOrder(manager, 'wo-deleted', 'sla-1'))
      .rejects.toMatchObject({ code: 'WORK_ORDER_NOT_FOUND', status: 404 });

    expect(mocks.db.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'wo-deleted',
        companyId: 'company-1',
        deletedAt: null,
      }),
    }));
    expect(mocks.db.facility.findFirst).not.toHaveBeenCalled();
    expect(mocks.db.workOrderSLA.create).not.toHaveBeenCalled();
  });

  it.each([
    ['negative response', { responseTimeMin: -1 }],
    ['NaN response', { responseTimeMin: Number.NaN }],
    ['Infinity response', { responseTimeMin: Number.POSITIVE_INFINITY }],
    ['fractional response', { responseTimeMin: 1.5 }],
    ['unknown field', { responseTimeMin: 30, unexpected: true }],
  ])('rejects invalid create input: %s', async (_label, overrides) => {
    await expect(createSLAConfig('company-1', {
      ...overrides,
      facilityId: 'facility-1', responseTimeMin: (overrides as any).responseTimeMin ?? 30, resolutionTimeMin: 120,
    } as any)).rejects.toMatchObject({ code: 'VALIDATION_ERROR', status: 400 });
    expect(mocks.db.facility.findFirst).not.toHaveBeenCalled();
    expect(mocks.db.sLAConfig.create).not.toHaveBeenCalled();
  });

  it('returns only the parent-authorized status projection to a viewer', async () => {
    const viewer = { id: 'viewer-1', companyId: 'company-1', role: UserRole.VIEWER };
    mocks.db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
    mocks.db.facility.findFirst.mockResolvedValue(facility);
    mocks.db.workOrder.findFirst.mockResolvedValue({ facilityId: 'facility-1' });
    mocks.db.workOrderSLA.findFirst.mockResolvedValue({
      id: 'tracking-1', workOrderId: 'wo-1', facilityId: 'facility-1',
      responseDeadline: new Date(1), resolutionDeadline: new Date(2),
      respondedAt: null, resolvedAt: null, escalationLevel: 1,
      lastEscalatedAt: null, createdAt: new Date(0), slaConfig: { id: 'secret', responseTimeMin: 30 },
    });

    const result = await getWorkOrderSLA(viewer, 'wo-1');
    expect(result).toEqual(expect.objectContaining({ id: 'tracking-1', workOrderId: 'wo-1' }));
    expect(result).not.toHaveProperty('slaConfig');
  });

  it('rejects status lookup for a soft-deleted work order before facility resolution', async () => {
    const viewer = { id: 'viewer-1', companyId: 'company-1', role: UserRole.VIEWER };
    mocks.db.workOrder.findFirst.mockResolvedValue(null);

    await expect(getWorkOrderSLA(viewer, 'wo-deleted'))
      .rejects.toMatchObject({ code: 'WORK_ORDER_NOT_FOUND', status: 404 });

    expect(mocks.db.workOrder.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        id: 'wo-deleted',
        companyId: 'company-1',
        deletedAt: null,
      }),
    }));
    expect(mocks.db.facility.findFirst).not.toHaveBeenCalled();
    expect(mocks.db.workOrderSLA.findFirst).not.toHaveBeenCalled();
  });

  it.each([UserRole.MANAGER, UserRole.SUPER_ADMIN])(
    'redacts SLA thresholds from %s work-order status projections',
    async (role) => {
      const user = { id: `${role.toLowerCase()}-1`, companyId: 'company-1', role };
      if (role === UserRole.MANAGER) {
        mocks.db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
      }
      mocks.db.facility.findFirst.mockResolvedValue(facility);
      mocks.db.workOrder.findFirst.mockResolvedValue({ facilityId: 'facility-1' });
      mocks.db.workOrderSLA.findFirst.mockResolvedValue(trackingWithConfig);

      const result = await getWorkOrderSLA(user, 'wo-1');

      expect(result).toEqual(expect.objectContaining({ id: 'tracking-1', workOrderId: 'wo-1' }));
      expect(result).not.toHaveProperty('slaConfig');
    },
  );

  it('retains SLA thresholds for the exact tenant ADMIN status projection', async () => {
    const admin = { id: 'admin-1', companyId: 'company-1', role: UserRole.ADMIN };
    mocks.db.facility.findFirst.mockResolvedValue(facility);
    mocks.db.workOrder.findFirst.mockResolvedValue({ facilityId: 'facility-1' });
    mocks.db.workOrderSLA.findFirst.mockResolvedValue(trackingWithConfig);

    const result = await getWorkOrderSLA(admin, 'wo-1');

    expect(result).toEqual(expect.objectContaining({
      id: 'tracking-1',
      slaConfig: trackingWithConfig.slaConfig,
    }));
  });

  it('projects manager breach reads and excludes terminal work orders in the query', async () => {
    const manager = { id: 'manager-1', companyId: 'company-1', role: UserRole.MANAGER };
    mocks.db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
    mocks.db.facility.findFirst.mockResolvedValue(facility);
    mocks.db.workOrderSLA.findMany.mockResolvedValue([]);

    await expect(checkSLABreaches(manager, 'facility-1')).resolves.toEqual([]);
    expect(mocks.db.workOrderSLA.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        facilityId: 'facility-1',
        workOrder: { is: { status: { notIn: ['COMPLETED', 'CANCELLED'] }, deletedAt: null } },
      }),
      include: { slaConfig: true },
    }));
  });

  it.each([UserRole.MANAGER, UserRole.SUPER_ADMIN])(
    'redacts SLA thresholds from %s breach projections',
    async (role) => {
      const user = { id: `${role.toLowerCase()}-1`, companyId: 'company-1', role };
      if (role === UserRole.MANAGER) {
        mocks.db.facilityAssignment.findFirst.mockResolvedValue({ id: 'assignment-1' });
      }
      mocks.db.facility.findFirst.mockResolvedValue(facility);
      mocks.db.workOrderSLA.findMany.mockResolvedValue([trackingWithConfig]);

      const result = await checkSLABreaches(user, 'facility-1');

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual(expect.objectContaining({ id: 'tracking-1', workOrderId: 'wo-1' }));
      expect(result[0]).not.toHaveProperty('slaConfig');
    },
  );

  it('retains SLA thresholds for the exact tenant ADMIN breach projection', async () => {
    const admin = { id: 'admin-1', companyId: 'company-1', role: UserRole.ADMIN };
    mocks.db.facility.findFirst.mockResolvedValue(facility);
    mocks.db.workOrderSLA.findMany.mockResolvedValue([trackingWithConfig]);

    const result = await checkSLABreaches(admin, 'facility-1');

    expect(result[0]).toEqual(expect.objectContaining({
      id: 'tracking-1',
      slaConfig: trackingWithConfig.slaConfig,
    }));
  });

  it('denies manager configuration access and reports duplicate config as deterministic conflict', async () => {
    const manager = { id: 'manager-1', companyId: 'company-1', role: UserRole.MANAGER };
    await expect(getSLAConfigById(manager, 'sla-1')).rejects.toMatchObject({ code: 'INSUFFICIENT_ROLE', status: 403 });

    mocks.db.facility.findFirst.mockResolvedValue(facility);
    mocks.db.sLAConfig.create.mockRejectedValue({ code: 'P2002' });
    await expect(createSLAConfig('company-1', {
      facilityId: 'facility-1', responseTimeMin: 30, resolutionTimeMin: 120,
    })).rejects.toMatchObject({ code: 'SLA_CONFIG_CONFLICT', status: 409 });
  });

  it('denies every direct SLA configuration operation to SUPER_ADMIN before any tenant lookup', async () => {
    const superAdmin = { id: 'super-admin-1', companyId: 'company-1', role: UserRole.SUPER_ADMIN };
    const input = { facilityId: 'facility-1', responseTimeMin: 30, resolutionTimeMin: 120 };

    await expect(createSLAConfig(superAdmin, input))
      .rejects.toMatchObject({ code: 'INSUFFICIENT_CAPABILITY', status: 403 });
    await expect(listSLAConfigs(superAdmin, 'facility-1'))
      .rejects.toMatchObject({ code: 'INSUFFICIENT_CAPABILITY', status: 403 });
    await expect(getActiveSLAConfigForFacility(superAdmin, 'facility-1'))
      .rejects.toMatchObject({ code: 'INSUFFICIENT_CAPABILITY', status: 403 });
    await expect(getSLAConfigById(superAdmin, 'sla-1'))
      .rejects.toMatchObject({ code: 'INSUFFICIENT_CAPABILITY', status: 403 });
    await expect(updateSLAConfig(superAdmin, 'sla-1', { isActive: false }))
      .rejects.toMatchObject({ code: 'INSUFFICIENT_CAPABILITY', status: 403 });

    expect(mocks.db.facility.findFirst).not.toHaveBeenCalled();
    expect(mocks.db.sLAConfig.create).not.toHaveBeenCalled();
    expect(mocks.db.sLAConfig.findFirst).not.toHaveBeenCalled();
    expect(mocks.db.sLAConfig.findMany).not.toHaveBeenCalled();
    expect(mocks.db.sLAConfig.updateMany).not.toHaveBeenCalled();
  });

  it('allows the exact tenant ADMIN to execute every SLA configuration operation', async () => {
    const admin = { id: 'admin-1', companyId: 'company-1', role: UserRole.ADMIN };
    const input = { facilityId: 'facility-1', responseTimeMin: 30, resolutionTimeMin: 120 };
    mocks.db.facility.findFirst.mockResolvedValue(facility);
    mocks.db.sLAConfig.create.mockResolvedValue(config);
    mocks.db.sLAConfig.findFirst.mockResolvedValue(config);
    mocks.db.sLAConfig.findMany.mockResolvedValue([config]);
    mocks.db.sLAConfig.updateMany.mockResolvedValue({ count: 1 });

    await expect(createSLAConfig(admin, input)).resolves.toEqual(config);
    await expect(listSLAConfigs(admin, 'facility-1')).resolves.toEqual([config]);
    await expect(getActiveSLAConfigForFacility(admin, 'facility-1')).resolves.toEqual(config);
    await expect(getSLAConfigById(admin, 'sla-1')).resolves.toEqual(config);
    await expect(updateSLAConfig(admin, 'sla-1', { isActive: false })).resolves.toEqual(config);

    expect(mocks.db.sLAConfig.create).toHaveBeenCalledTimes(1);
    expect(mocks.db.sLAConfig.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { facilityId: 'facility-1', companyId: 'company-1' },
    }));
    expect(mocks.db.sLAConfig.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'sla-1', companyId: 'company-1', facilityId: 'facility-1' },
    }));
  });
});
