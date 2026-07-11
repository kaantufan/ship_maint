import { beforeEach, describe, expect, it, vi } from 'vitest';

const { queryRaw, inventoryFindFirst, logger } = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  inventoryFindFirst: vi.fn(),
  logger: { error: vi.fn() },
}));

vi.mock('../../config/database', () => ({
  prisma: { $queryRaw: queryRaw },
}));

vi.mock('../../config/tenantPrisma', () => ({
  getTenantPrisma: vi.fn(() => ({
    inventoryItem: { findFirst: inventoryFindFirst },
  })),
}));

vi.mock('../../config/logger', () => ({ default: logger }));

import { predictPartsDemand } from './partsDemand';

function queryContract(call: unknown[]): { sql: string; values: unknown[] } {
  const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
  return { sql: Array.from(strings).join('$PARAM'), values };
}

describe('predictPartsDemand ownership and SQL contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    inventoryFindFirst.mockResolvedValue({ currentStock: 8 });
    queryRaw.mockResolvedValue([]);
  });

  it('verifies company ownership before querying demand history', async () => {
    inventoryFindFirst.mockResolvedValue(null);

    const result = await predictPartsDemand('company-a', 'facility-a', 'item-a');

    expect(result).toMatchObject({
      prediction: null,
      isSufficient: false,
      message: 'Inventory item not found.',
    });
    expect(inventoryFindFirst).toHaveBeenCalledWith({
      where: { id: 'item-a', companyId: 'company-a', deletedAt: null },
      select: { currentStock: true },
    });
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('uses quoted baseline columns and scopes movements through facility ownership chains', async () => {
    await predictPartsDemand('company-a', 'facility-a', 'item-a');

    expect(queryRaw).toHaveBeenCalledTimes(1);
    const { sql, values } = queryContract(queryRaw.mock.calls[0]);
    expect(sql).toContain('DATE_TRUNC(\'month\', sm."createdAt")');
    expect(sql).toContain('sm."inventoryItemId"');
    expect(sql).toContain('wo.id = sm."workOrderId"');
    expect(sql).toContain('COALESCE(wo."facilityId", s."facilityId") = $PARAM');
    expect(sql).toMatch(/WHERE\s+sm\."companyId"\s*=\s*\$PARAM/);
    expect(sql).toContain('LEFT JOIN maintenance_records');
    expect(sql).not.toMatch(/\b(?:company_id|facility_id|inventory_item_id|created_at)\b/);
    expect(values).toEqual(['company-a', 'item-a', 'facility-a']);
  });

  it('rethrows unexpected query failures after logging them', async () => {
    const databaseError = new Error('movement query failed');
    queryRaw.mockRejectedValue(databaseError);

    await expect(
      predictPartsDemand('company-a', 'facility-a', 'item-a')
    ).rejects.toBe(databaseError);
    expect(logger.error).toHaveBeenCalledWith(
      'Parts demand prediction error',
      expect.objectContaining({ error: databaseError, companyId: 'company-a', facilityId: 'facility-a' })
    );
  });
});
