import { Prisma, UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  inventoryFindFirst: vi.fn(),
  assignmentFindMany: vi.fn(),
  facilityFindFirst: vi.fn(),
  logger: { error: vi.fn() },
}));

vi.mock('../../config/tenantPrisma', () => ({
  getTenantPrisma: vi.fn(() => ({
    $queryRaw: mocks.queryRaw,
    inventoryItem: { findFirst: mocks.inventoryFindFirst },
    facilityAssignment: { findMany: mocks.assignmentFindMany },
    facility: { findFirst: mocks.facilityFindFirst },
  })),
}));

vi.mock('../../config/logger', () => ({ default: mocks.logger }));

import { predictPartsDemand } from './partsDemand';

const actor = { id: 'manager-a', companyId: 'company-a', role: UserRole.MANAGER };

function queryContract(call: unknown[]): { sql: string; values: unknown[] } {
  const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
  return { sql: Array.from(strings).join('$PARAM'), values };
}

describe('predictPartsDemand inventory reader scope', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assignmentFindMany.mockResolvedValue([{ facilityId: 'facility-a' }]);
    mocks.facilityFindFirst.mockResolvedValue({ id: 'facility-a' });
    mocks.inventoryFindFirst.mockResolvedValue({ currentStock: 8, facilityId: 'facility-a' });
    mocks.queryRaw.mockResolvedValue([]);
  });

  it('fails closed before raw history when the selected item is outside current active assignments', async () => {
    mocks.assignmentFindMany.mockResolvedValue([]);

    await expect(predictPartsDemand(actor, 'facility-a', 'item-a'))
      .rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });

    expect(mocks.inventoryFindFirst).not.toHaveBeenCalled();
    expect(mocks.queryRaw).not.toHaveBeenCalled();
  });

  it('authorizes the item inside its mapped active facility before reading history', async () => {
    mocks.inventoryFindFirst.mockResolvedValue(null);

    await expect(predictPartsDemand(actor, 'facility-a', 'item-a'))
      .rejects.toMatchObject({ code: 'INVENTORY_ITEM_NOT_FOUND', status: 404 });

    expect(mocks.inventoryFindFirst).toHaveBeenCalledWith({
      where: {
        id: 'item-a',
        companyId: 'company-a',
        facilityId: 'facility-a',
        deletedAt: null,
        facility: { deletedAt: null, isActive: true },
      },
      select: { currentStock: true, facilityId: true },
    });
    expect(mocks.queryRaw).not.toHaveBeenCalled();
  });

  it('uses only immutable movement facility scope and OUT consumption on the tenant client', async () => {
    await predictPartsDemand(actor, 'facility-a', 'item-a');

    expect(mocks.queryRaw).toHaveBeenCalledTimes(1);
    const { sql, values } = queryContract(mocks.queryRaw.mock.calls[0]);
    expect(sql).toContain('DATE_TRUNC(\'month\', sm."createdAt")');
    expect(sql).toContain('sm."inventoryItemId" = $PARAM');
    expect(sql).toContain('sm."facilityId" = $PARAM');
    expect(sql).toContain("sm.type = 'OUT'");
    expect(sql).toContain('JOIN inventory_items ii');
    expect(sql).toContain('JOIN facilities f');
    expect(sql).toContain('f."deletedAt" IS NULL');
    expect(sql).toContain('f."isActive" = true');
    expect(sql).not.toContain('work_orders');
    expect(sql).not.toContain('maintenance_records');
    expect(sql).not.toContain('COALESCE(wo.');
    expect(values).toEqual(['company-a', 'item-a', 'facility-a']);
  });

  it('rethrows unexpected tenant query failures after logging actor scope', async () => {
    const databaseError = new Error('movement query failed');
    mocks.queryRaw.mockRejectedValue(databaseError);

    await expect(predictPartsDemand(actor, 'facility-a', 'item-a')).rejects.toBe(databaseError);
    expect(mocks.logger.error).toHaveBeenCalledWith(
      'Parts demand prediction error',
      expect.objectContaining({
        error: databaseError,
        companyId: 'company-a',
        facilityId: 'facility-a',
        inventoryItemId: 'item-a',
      }),
    );
  });

  it('calculates decimal demand, safety stock, recommendation, and history from six months', async () => {
    mocks.inventoryFindFirst.mockResolvedValue({ currentStock: new Prisma.Decimal('1.5'), facilityId: 'facility-a' });
    mocks.queryRaw.mockResolvedValue([
      { month: new Date('2026-01-01T00:00:00.000Z'), quantity: new Prisma.Decimal('2.25') },
      { month: new Date('2026-02-01T00:00:00.000Z'), quantity: new Prisma.Decimal('3.75') },
      { month: new Date('2026-03-01T00:00:00.000Z'), quantity: new Prisma.Decimal('1.5') },
      { month: new Date('2026-04-01T00:00:00.000Z'), quantity: new Prisma.Decimal('4.25') },
      { month: new Date('2026-05-01T00:00:00.000Z'), quantity: new Prisma.Decimal('2.0') },
      { month: new Date('2026-06-01T00:00:00.000Z'), quantity: new Prisma.Decimal('3.0') },
    ]);

    const result = await predictPartsDemand(actor, 'facility-a', 'item-a');

    expect(result).toEqual(expect.objectContaining({
      demandPerMonth: '2.792',
      isSufficient: true,
      estimateKind: 'HEURISTIC',
      method: 'HISTORICAL_MEAN_AND_VARIABILITY',
      dataPointCount: 6,
      monthlyHistory: expect.arrayContaining([
        { month: '2026-01', quantity: '2.25' },
        { month: '2026-06', quantity: '3' },
      ]),
    }));
    expect((result as any).safetyStock).toMatch(/^\d+(?:\.\d+)?$/);
    expect((result as any).recommendedOrder).toMatch(/^\d+(?:\.\d+)?$/);
    expect(result).not.toHaveProperty('confidence');
  });
});
