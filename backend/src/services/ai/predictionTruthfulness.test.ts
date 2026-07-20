import { Prisma, UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  workOrderFindFirst: vi.fn(),
  workOrderFindMany: vi.fn(),
  partFindFirst: vi.fn(),
  userFindMany: vi.fn(),
  inventoryFindFirst: vi.fn(),
  facilityFindFirst: vi.fn(),
  logger: { error: vi.fn() },
}));

vi.mock('../../config/tenantPrisma', () => ({
  getTenantPrisma: vi.fn(() => ({
    $queryRaw: mocks.queryRaw,
    workOrder: {
      findFirst: mocks.workOrderFindFirst,
      findMany: mocks.workOrderFindMany,
    },
    part: { findFirst: mocks.partFindFirst },
    user: { findMany: mocks.userFindMany },
    inventoryItem: { findFirst: mocks.inventoryFindFirst },
    facility: { findFirst: mocks.facilityFindFirst },
  })),
}));
vi.mock('../../config/logger', () => ({ default: mocks.logger }));

import { predictFailure } from './failurePrediction';
import { forecastCosts, type CostForecastDatabase } from './costForecast';
import { predictPartsDemand } from './partsDemand';
import { optimizePMInterval } from './optimalPM';
import { matchTechnicians } from './technicianMatching';

const sectors = ['MARITIME', 'MANUFACTURING', 'DEFAULT'] as const;
const actor = { id: 'admin-a', companyId: 'company-a', role: UserRole.ADMIN };
const db = { $queryRaw: mocks.queryRaw } as unknown as CostForecastDatabase;

function datedWorkOrders(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    type: index % 2 === 0 ? 'PLANNED' : 'CORRECTIVE',
    totalCost: new Prisma.Decimal(100 + index),
    completedDate: new Date(Date.UTC(2024, 0, index + 1)),
  }));
}

function monthlyRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    month: new Date(Date.UTC(2025, index, 1)),
    total: 100 + index * 10,
  }));
}

function movementRows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    month: new Date(Date.UTC(2025, index, 1)),
    quantity: new Prisma.Decimal(index + 1),
  }));
}

function expectInsufficient(result: unknown, currentCount: number, requiredCount: number) {
  expect(result).toMatchObject({
    prediction: null,
    isSufficient: false,
    currentCount,
    requiredCount,
  });
}

function expectHonestHeuristic(result: unknown, method: string, dataPointCount: number) {
  expect(result).toMatchObject({
    isSufficient: true,
    estimateKind: 'HEURISTIC',
    method,
    dataPointCount,
  });
  expect(JSON.stringify(result)).not.toMatch(/confidence|reliable/i);
}

describe.each(sectors)('%s prediction truthfulness boundaries', (sector) => {
  const facilityId = `facility-${sector.toLowerCase()}`;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.inventoryFindFirst.mockResolvedValue({
      currentStock: new Prisma.Decimal(0),
      facilityId,
    });
    mocks.facilityFindFirst.mockResolvedValue({ id: facilityId });
    mocks.partFindFirst.mockResolvedValue({ maintenanceIntervalDays: 90 });
    mocks.workOrderFindFirst.mockResolvedValue({
      id: 'wo-a',
      type: 'PLANNED',
      facilityId,
      part: { id: 'part-a', system: { name: 'Pump' } },
    });
    mocks.userFindMany.mockResolvedValue([
      { id: 'tech-a', name: 'Tech A', role: 'TECHNICIAN' },
    ]);
  });

  it('returns exact failure-history counts at required-1 and a labelled heuristic at required', async () => {
    mocks.workOrderFindMany.mockResolvedValueOnce(datedWorkOrders(19));
    expectInsufficient(await predictFailure('company-a', facilityId, 'part-a'), 19, 20);

    mocks.workOrderFindMany.mockResolvedValueOnce(datedWorkOrders(20));
    expectHonestHeuristic(
      await predictFailure('company-a', facilityId, 'part-a'),
      'WEIBULL_APPROXIMATION',
      20,
    );
  });

  it('returns exact cost-history counts at required-1 and a labelled heuristic at required', async () => {
    mocks.queryRaw.mockResolvedValueOnce(monthlyRows(11));
    expectInsufficient(await forecastCosts(db, 'company-a', facilityId, 3), 11, 12);

    mocks.queryRaw.mockResolvedValueOnce(monthlyRows(12));
    const result = await forecastCosts(db, 'company-a', facilityId, 3);
    expectHonestHeuristic(result, 'ORDINARY_LEAST_SQUARES_TREND', 12);
    expect(result).toHaveProperty('residualRange');
    expect(result).not.toHaveProperty('lowerBound');
    expect(result).not.toHaveProperty('upperBound');
  });

  it('returns exact parts-history counts at required-1 and a labelled heuristic at required', async () => {
    mocks.queryRaw.mockResolvedValueOnce(movementRows(5));
    expectInsufficient(await predictPartsDemand(actor, facilityId, 'item-a'), 5, 6);

    mocks.queryRaw.mockResolvedValueOnce(movementRows(6));
    expectHonestHeuristic(
      await predictPartsDemand(actor, facilityId, 'item-a'),
      'HISTORICAL_MEAN_AND_VARIABILITY',
      6,
    );
  });

  it('returns exact PM-history counts at required-1 and a labelled heuristic at required', async () => {
    mocks.workOrderFindMany.mockResolvedValueOnce(datedWorkOrders(29));
    expectInsufficient(await optimizePMInterval('company-a', facilityId, 'part-a'), 29, 30);

    mocks.workOrderFindMany.mockResolvedValueOnce(datedWorkOrders(30));
    expectHonestHeuristic(
      await optimizePMInterval('company-a', facilityId, 'part-a'),
      'COST_RATE_GRID_SEARCH',
      30,
    );
  });

  it('returns exact technician-history counts at required-1 and a labelled heuristic at required', async () => {
    mocks.workOrderFindMany.mockResolvedValueOnce([]);
    expectInsufficient(await matchTechnicians('company-a', facilityId, 'wo-a'), 0, 1);

    mocks.workOrderFindMany.mockResolvedValueOnce([
      {
        id: 'history-a',
        status: 'COMPLETED',
        completedDate: new Date(),
        part: { system: { name: 'Pump' } },
      },
    ]);
    const result = await matchTechnicians('company-a', facilityId, 'wo-a');
    expectHonestHeuristic(result, 'WEIGHTED_RULE_SCORE', 1);
    expect(result).toMatchObject({ matches: [expect.objectContaining({ technicianId: 'tech-a' })] });
  });
});
