import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const db = {
    workOrder: { groupBy: vi.fn() },
    part: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
    inventoryItem: { findFirst: vi.fn() },
    facilityAssignment: { findMany: vi.fn() },
    facility: { findFirst: vi.fn() },
  };

  return {
    db,
    authenticate: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
    facilityResolver: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
    getTenantPrisma: vi.fn(() => db),
    getAccessiblePartFacilityId: vi.fn(),
    assertWorkOrderAccess: vi.fn(),
    predictFailure: vi.fn(),
    forecastCosts: vi.fn(),
    predictPartsDemand: vi.fn(),
    optimizePMInterval: vi.fn(),
    matchTechnicians: vi.fn(),
    cacheGet: vi.fn(),
    cacheSet: vi.fn(),
    logger: { error: vi.fn() },
  };
});

vi.mock('../middleware', () => ({
  authenticate: mocks.authenticate,
  facilityResolver: mocks.facilityResolver,
}));

vi.mock('../middleware/facilityAccess', () => ({
  getAccessiblePartFacilityId: mocks.getAccessiblePartFacilityId,
  assertWorkOrderAccess: mocks.assertWorkOrderAccess,
}));

vi.mock('../services/ai/failurePrediction', () => ({
  predictFailure: mocks.predictFailure,
  REQUIRED_FAILURE_WORK_ORDERS: 20,
}));
vi.mock('../services/ai/costForecast', () => ({ forecastCosts: mocks.forecastCosts }));
vi.mock('../services/ai/partsDemand', () => ({ predictPartsDemand: mocks.predictPartsDemand }));
vi.mock('../services/ai/optimalPM', () => ({
  optimizePMInterval: mocks.optimizePMInterval,
  REQUIRED_PM_RECORDS: 30,
}));
vi.mock('../services/ai/technicianMatching', () => ({ matchTechnicians: mocks.matchTechnicians }));

vi.mock('../config/cache', () => ({
  cache: { get: mocks.cacheGet, set: mocks.cacheSet },
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mocks.getTenantPrisma }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));

import router, {
  requirePredictionFacility,
  validatePredictionFacilitySelector,
} from './predictions';
import { FacilityScopeError } from '../services/facilityScopeService';

function getHandler(method: string, path: string): Function {
  const layer = (router as any).stack.find((candidate: any) =>
    candidate.route?.path === path && candidate.route?.methods[method]
  );
  if (!layer) throw new Error(`Missing ${method.toUpperCase()} ${path}`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function getRouteStack(method: string, path: string): Function[] {
  const layer = (router as any).stack.find((candidate: any) =>
    candidate.route?.path === path && candidate.route?.methods[method]
  );
  if (!layer) throw new Error(`Missing ${method.toUpperCase()} ${path}`);
  return layer.route.stack.map((entry: any) => entry.handle);
}

function request(overrides: Record<string, unknown> = {}): any {
  return {
    user: { id: 'user-a', companyId: 'company-a', role: 'MANAGER' },
    facility: { id: 'facility-a' },
    params: {},
    query: {},
    body: {},
    ...overrides,
  };
}

function response(): any {
  return {
    statusCode: 200,
    body: undefined,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
  };
}

describe('prediction route facility isolation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cacheGet.mockReturnValue(undefined);
    mocks.getAccessiblePartFacilityId.mockResolvedValue('facility-a');
    mocks.assertWorkOrderAccess.mockResolvedValue(true);
    mocks.predictFailure.mockResolvedValue({ prediction: null });
    mocks.forecastCosts.mockResolvedValue({ prediction: null });
    mocks.predictPartsDemand.mockResolvedValue({ prediction: null });
    mocks.optimizePMInterval.mockResolvedValue({ prediction: null });
    mocks.matchTechnicians.mockResolvedValue([]);
    mocks.db.workOrder.groupBy.mockResolvedValue([]);
    mocks.db.part.findMany.mockResolvedValue([]);
    mocks.db.user.findMany.mockResolvedValue([]);
    mocks.db.inventoryItem.findFirst.mockResolvedValue({ id: 'item-a', facilityId: 'facility-a' });
    mocks.db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-a' }]);
    mocks.db.facility.findFirst.mockResolvedValue({ id: 'facility-a' });
  });

  it('registers authenticate then facilityResolver at router scope', () => {
    const handles = (router as any).stack.map((layer: any) => layer.handle);
    expect(handles).toContain(mocks.authenticate);
    expect(handles).toContain(mocks.facilityResolver);
    expect(handles.indexOf(mocks.authenticate)).toBeLessThan(handles.indexOf(mocks.facilityResolver));
    expect(handles.indexOf(validatePredictionFacilitySelector))
      .toBeLessThan(handles.indexOf(mocks.facilityResolver));
  });

  it.each([
    [['facility-a']],
    [{ nested: 'facility-a' }],
    ['   '],
  ])('rejects a structured or blank query selector before facility/database/cache access', (facilityId) => {
    const req = request({ query: { facilityId } });
    const res = response();
    const next = vi.fn();

    validatePredictionFacilitySelector(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      error: {
        code: 'INVALID_FACILITY_SELECTOR',
        message: 'facilityId must be a non-empty scalar string',
      },
    });
    expect(mocks.facilityResolver).not.toHaveBeenCalled();
    expect(mocks.db.facility.findFirst).not.toHaveBeenCalled();
    expect(mocks.db.inventoryItem.findFirst).not.toHaveBeenCalled();
    expect(mocks.cacheGet).not.toHaveBeenCalled();
  });

  it.each([
    [UserRole.SUPER_ADMIN, true],
    [UserRole.ADMIN, true],
    [UserRole.MANAGER, true],
    [UserRole.TECHNICIAN, true],
    [UserRole.VIEWER, true],
    [UserRole.REQUESTER, false],
  ])('locks parts-demand minimum role for %s', (role, allowed) => {
    const roleMiddleware = getRouteStack('get', '/parts-demand/:inventoryItemId')[0];
    const req = request({ user: { id: 'user-a', companyId: 'company-a', role } });
    const res = response();
    const next = vi.fn();

    roleMiddleware(req, res, next);

    if (allowed) {
      expect(next).toHaveBeenCalledOnce();
      expect(res.statusCode).toBe(200);
    } else {
      expect(next).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(403);
      expect(res.body.error.code).toBe('INSUFFICIENT_ROLE');
    }
  });

  it('rejects requests without an authorized facility using the error contract', () => {
    const req = request({ facility: undefined });
    const res = response();
    const next = vi.fn();

    requirePredictionFacility(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      error: {
        code: 'NO_FACILITY_CONTEXT',
        message: expect.any(String),
      },
    });
  });

  it('denies a part that belongs to a different selected facility', async () => {
    mocks.getAccessiblePartFacilityId.mockResolvedValue('facility-b');
    const handler = getHandler('get', '/failure/:partId');
    const res = response();

    await handler(request({ params: { partId: 'part-b' } }), res);

    expect(res.statusCode).toBe(404);
    expect(res.body.error.code).toBe('PART_NOT_FOUND');
    expect(mocks.predictFailure).not.toHaveBeenCalled();
  });

  it('denies technician matching when work-order ownership is not accessible', async () => {
    mocks.assertWorkOrderAccess.mockResolvedValue(false);
    const handler = getHandler('get', '/technician-match/:workOrderId');
    const res = response();

    await handler(request({ params: { workOrderId: 'wo-b' } }), res);

    expect(res.statusCode).toBe(404);
    expect(res.body.error.code).toBe('WORK_ORDER_NOT_FOUND');
    expect(mocks.assertWorkOrderAccess).toHaveBeenCalledWith(
      expect.objectContaining({ companyId: 'company-a' }),
      'wo-b',
      'facility-a'
    );
    expect(mocks.matchTechnicians).not.toHaveBeenCalled();
  });

  it('separates cost forecast cache keys and service calls by facility', async () => {
    const handler = getHandler('get', '/cost-forecast');

    await handler(request(), response());
    await handler(request({ facility: { id: 'facility-b' } }), response());

    expect(mocks.getTenantPrisma).toHaveBeenNthCalledWith(1, 'company-a');
    expect(mocks.getTenantPrisma).toHaveBeenNthCalledWith(2, 'company-a');
    expect(mocks.forecastCosts).toHaveBeenNthCalledWith(1, mocks.db, 'company-a', 'facility-a', 3);
    expect(mocks.forecastCosts).toHaveBeenNthCalledWith(2, mocks.db, 'company-a', 'facility-b', 3);
    expect(mocks.cacheSet).toHaveBeenNthCalledWith(
      1,
      'prediction:cost:v2:company-a:facility-a:3',
      expect.anything(),
      86400
    );
    expect(mocks.cacheSet).toHaveBeenNthCalledWith(
      2,
      'prediction:cost:v2:company-a:facility-b:3',
      expect.anything(),
      86400
    );
  });

  it('authorizes an inventory item before reading or writing the parts-demand cache', async () => {
    mocks.cacheGet.mockReturnValue({ cached: true });
    const handler = getHandler('get', '/parts-demand/:inventoryItemId');
    const req = request({ params: { inventoryItemId: 'item-a' } });
    const res = response();

    await handler(req, res);

    expect(mocks.db.inventoryItem.findFirst).toHaveBeenCalledWith({
      where: {
        id: 'item-a',
        companyId: 'company-a',
        facilityId: 'facility-a',
        deletedAt: null,
        facility: { deletedAt: null, isActive: true },
      },
      select: { id: true, facilityId: true },
    });
    expect(mocks.db.inventoryItem.findFirst.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.cacheGet.mock.invocationCallOrder[0]);
    expect(mocks.predictPartsDemand).not.toHaveBeenCalled();
  });

  it.each([
    [UserRole.SUPER_ADMIN, false],
    [UserRole.ADMIN, false],
    [UserRole.MANAGER, true],
    [UserRole.TECHNICIAN, true],
    [UserRole.VIEWER, true],
  ])('re-authorizes current facility scope before cache hits for %s', async (
    role,
    expectsAssignmentLookup,
  ) => {
    mocks.cacheGet.mockReturnValue({ cached: true });
    const handler = getHandler('get', '/parts-demand/:inventoryItemId');
    const req = request({
      user: { id: 'user-a', companyId: 'company-a', role },
      params: { inventoryItemId: 'item-a' },
    });
    const res = response();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(mocks.cacheGet).toHaveBeenCalledOnce();
    expect(mocks.db.facilityAssignment.findMany)
      .toHaveBeenCalledTimes(expectsAssignmentLookup ? 1 : 0);
    expect(mocks.db.facility.findFirst)
      .toHaveBeenCalledTimes(expectsAssignmentLookup ? 0 : 1);
    expect(mocks.predictPartsDemand).not.toHaveBeenCalled();
  });

  it('returns the same 404 for foreign, quarantined, deleted, inactive, or cross-facility inventory items', async () => {
    mocks.db.inventoryItem.findFirst.mockResolvedValue(null);
    mocks.cacheGet.mockReturnValue({ leaked: true });
    const handler = getHandler('get', '/parts-demand/:inventoryItemId');
    const res = response();

    await handler(request({ params: { inventoryItemId: 'hidden-item' } }), res);

    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'INVENTORY_ITEM_NOT_FOUND', message: 'Inventory item not found' },
    });
    expect(mocks.cacheGet).not.toHaveBeenCalled();
    expect(mocks.predictPartsDemand).not.toHaveBeenCalled();
    expect(mocks.cacheSet).not.toHaveBeenCalled();
  });

  it('normalizes a post-authorization assignment revocation to the same inventory 404', async () => {
    mocks.predictPartsDemand.mockRejectedValue(
      new FacilityScopeError(403, 'FACILITY_ACCESS_DENIED', 'revoked'),
    );
    const handler = getHandler('get', '/parts-demand/:inventoryItemId');
    const res = response();

    await handler(request({ params: { inventoryItemId: 'item-a' } }), res);

    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'INVENTORY_ITEM_NOT_FOUND', message: 'Inventory item not found' },
    });
    expect(mocks.cacheSet).not.toHaveBeenCalled();
  });

  it.each([
    UserRole.MANAGER,
    UserRole.TECHNICIAN,
    UserRole.VIEWER,
  ])('rechecks current %s assignment before a pre-seeded cache hit', async (role) => {
    mocks.db.facilityAssignment.findMany.mockResolvedValue([]);
    mocks.cacheGet.mockReturnValue({ leaked: 'cached demand' });
    const handler = getHandler('get', '/parts-demand/:inventoryItemId');
    const res = response();

    await handler(request({
      user: { id: 'user-a', companyId: 'company-a', role },
      params: { inventoryItemId: 'item-a' },
    }), res);

    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({
      error: { code: 'INVENTORY_ITEM_NOT_FOUND', message: 'Inventory item not found' },
    });
    expect(mocks.db.inventoryItem.findFirst).not.toHaveBeenCalled();
    expect(mocks.cacheGet).not.toHaveBeenCalled();
    expect(mocks.predictPartsDemand).not.toHaveBeenCalled();
    expect(mocks.cacheSet).not.toHaveBeenCalled();
  });

  it('rejects malformed forecast horizons before executing the service', async () => {
    const handler = getHandler('get', '/cost-forecast');
    const res = response();

    await handler(request({ query: { horizonMonths: '3months' } }), res);

    expect(res.statusCode).toBe(400);
    expect(res.body.error.code).toBe('INVALID_HORIZON');
    expect(mocks.forecastCosts).not.toHaveBeenCalled();
  });

  it('returns the structured 500 contract when a direct forecast query fails', async () => {
    mocks.forecastCosts.mockRejectedValue(new Error('database failed'));
    const handler = getHandler('get', '/cost-forecast');
    const res = response();

    await handler(request(), res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      error: {
        code: 'PREDICTION_ERROR',
        message: 'Could not generate cost forecast',
      },
    });
    expect(mocks.cacheSet).not.toHaveBeenCalled();
  });

  it('scopes every dashboard query, prediction call, and cache entry to the selected facility', async () => {
    mocks.db.workOrder.groupBy
      .mockResolvedValueOnce([{ partId: 'part-a', _count: { partId: 4 } }])
      .mockResolvedValueOnce([{ assignedToId: 'tech-a', _count: 2 }]);
    mocks.db.part.findMany.mockResolvedValue([{ id: 'part-a', name: 'Pump' }]);
    mocks.db.user.findMany.mockResolvedValue([{ id: 'tech-a', name: 'Tech A' }]);
    mocks.predictFailure.mockResolvedValue({
      failureRisk: 72,
      isSufficient: true,
      estimateKind: 'HEURISTIC',
      method: 'WEIBULL_APPROXIMATION',
      dataPointCount: 25,
    });
    mocks.forecastCosts.mockResolvedValue({
      forecastedCost: 1200,
      trend: 'up',
      isSufficient: true,
      estimateKind: 'HEURISTIC',
      method: 'ORDINARY_LEAST_SQUARES_TREND',
      dataPointCount: 14,
    });
    mocks.optimizePMInterval.mockResolvedValue({
      optimalInterval: 60,
      currentInterval: 90,
      costSavings: 400,
      isSufficient: true,
      estimateKind: 'HEURISTIC',
      method: 'COST_RATE_GRID_SEARCH',
      dataPointCount: 35,
    });

    const handler = getHandler('get', '/dashboard-summary');
    const res = response();
    await handler(request(), res);

    expect(mocks.logger.error).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(mocks.db.workOrder.groupBy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ where: expect.objectContaining({ facilityId: 'facility-a' }) })
    );
    expect(mocks.db.workOrder.groupBy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ where: expect.objectContaining({ facilityId: 'facility-a' }) })
    );
    expect(mocks.db.part.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ system: { facilityId: 'facility-a' } }) })
    );
    expect(mocks.predictFailure).toHaveBeenCalledWith('company-a', 'facility-a', 'part-a');
    expect(mocks.forecastCosts).toHaveBeenCalledWith(mocks.db, 'company-a', 'facility-a', 3);
    expect(mocks.optimizePMInterval).toHaveBeenCalledWith('company-a', 'facility-a', 'part-a');
    expect(res.body.data.highRiskParts[0]).toMatchObject({
      estimateKind: 'HEURISTIC',
      method: 'WEIBULL_APPROXIMATION',
      dataPointCount: 25,
    });
    expect(res.body.data.costForecast).toMatchObject({
      estimateKind: 'HEURISTIC',
      method: 'ORDINARY_LEAST_SQUARES_TREND',
      dataPointCount: 14,
    });
    expect(res.body.data.pmRecommendations[0]).toMatchObject({
      estimateKind: 'HEURISTIC',
      method: 'COST_RATE_GRID_SEARCH',
      dataPointCount: 35,
    });
    expect(JSON.stringify(res.body.data)).not.toMatch(/confidence|reliable/i);
    expect(mocks.cacheSet).toHaveBeenCalledWith(
      'prediction:dashboard:v5:company-a:facility-a',
      expect.anything(),
      3600
    );
  });

  it('preserves exact structured insufficiency counts in the dashboard summary', async () => {
    mocks.db.workOrder.groupBy
      .mockResolvedValueOnce([{ partId: 'part-a', _count: { partId: 19 } }])
      .mockResolvedValueOnce([]);
    mocks.db.part.findMany.mockResolvedValue([{ id: 'part-a', name: 'Pump' }]);
    mocks.predictFailure.mockResolvedValue({
      prediction: null,
      isSufficient: false,
      currentCount: 19,
      requiredCount: 20,
      message: 'Need more history',
    });
    mocks.forecastCosts.mockResolvedValue({
      prediction: null,
      isSufficient: false,
      currentCount: 11,
      requiredCount: 12,
      message: 'Need more history',
    });
    mocks.optimizePMInterval.mockResolvedValue({
      prediction: null,
      isSufficient: false,
      currentCount: 29,
      requiredCount: 30,
      message: 'Need more history',
    });

    const handler = getHandler('get', '/dashboard-summary');
    const res = response();
    await handler(request(), res);

    expect(mocks.logger.error).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toMatchObject({
      highRiskParts: [],
      costForecast: null,
      pmRecommendations: [],
      dataSufficiency: {
        failure: { isSufficient: false, currentCount: 19, requiredCount: 20 },
        cost: { isSufficient: false, currentCount: 11, requiredCount: 12 },
        pm: { isSufficient: false, currentCount: 29, requiredCount: 30 },
      },
    });
  });

  it('keeps dashboard degradation isolated when one prediction service fails', async () => {
    mocks.forecastCosts.mockRejectedValue(new Error('cost forecast unavailable'));
    const handler = getHandler('get', '/dashboard-summary');
    const res = response();

    await handler(request(), res);

    expect(res.statusCode).toBe(200);
    expect(res.body.data.costForecast).toBeNull();
    expect(mocks.cacheSet).toHaveBeenCalledWith(
      'prediction:dashboard:v5:company-a:facility-a',
      expect.objectContaining({ costForecast: null }),
      3600
    );
  });
});
