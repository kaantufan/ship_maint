import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetTenantPrisma } = vi.hoisted(() => ({
  mockGetTenantPrisma: vi.fn(),
}));

vi.mock('../../config/tenantPrisma', () => ({
  getTenantPrisma: mockGetTenantPrisma,
}));

vi.mock('../../config/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

import { generateReport, ReportFilters, ReportType } from './reportEngine';

function createReportDb() {
  return {
    $queryRaw: vi.fn().mockResolvedValue([]),
    part: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    inventoryItem: {
      findMany: vi.fn().mockResolvedValue([]),
    },
  };
}

function queryText(query: Prisma.Sql): string {
  return query.strings.join('?');
}

function rawQueries(db: ReturnType<typeof createReportDb>): Prisma.Sql[] {
  return db.$queryRaw.mock.calls.map(([query]) => query as Prisma.Sql);
}

function expectTenantScope(query: Prisma.Sql, companyId: string): void {
  expect(queryText(query)).toContain('"companyId"');
  expect(query.values).toContain(companyId);
}

function expectFacilityScope(query: Prisma.Sql, facilityId: string): void {
  expect(queryText(query)).toContain('"facilityId"');
  expect(query.values).toContain(facilityId);
}

function expectActiveFacilityJoin(query: Prisma.Sql): void {
  const sql = queryText(query);
  expect(sql).toContain('JOIN facilities f');
  expect(sql).toContain('f."companyId" =');
  expect(sql).toContain('f."deletedAt" IS NULL');
  expect(sql).toContain('f."isActive" = true');
}

const filters: ReportFilters = {
  companyId: 'company-1',
  facilityId: 'facility-a',
  dateFrom: new Date('2026-07-01T00:00:00.000Z'),
  dateTo: new Date('2026-07-11T23:59:59.999Z'),
};

let db: ReturnType<typeof createReportDb>;

beforeEach(() => {
  vi.clearAllMocks();
  db = createReportDb();
  mockGetTenantPrisma.mockReturnValue(db);
});

describe('report engine tenant and facility query contracts', () => {
  it('applies tenant and facility scope to every work-order summary raw query', async () => {
    await generateReport('WO_SUMMARY', filters);

    expect(mockGetTenantPrisma).toHaveBeenCalledWith('company-1');
    expect(rawQueries(db)).toHaveLength(5);
    for (const query of rawQueries(db)) {
      expectTenantScope(query, 'company-1');
      expectFacilityScope(query, 'facility-a');
    }
    const technicianBreakdown = rawQueries(db)[4];
    expect(queryText(technicianBreakdown)).toContain('u."companyId" =');
    expect(queryText(technicianBreakdown)).toContain('u."deletedAt" IS NULL');
    expect(technicianBreakdown.values.filter((value) => value === 'company-1')).toHaveLength(3);
  });

  it('applies technician scope to the technician breakdown as well as summary queries', async () => {
    await generateReport('WO_SUMMARY', { ...filters, technicianId: 'technician-1' });

    expect(rawQueries(db)).toHaveLength(5);
    for (const query of rawQueries(db)) {
      expect(queryText(query)).toContain('"assignedToId"');
      expect(query.values).toContain('technician-1');
    }
  });

  it('keeps completions dated before creation out of both resolution-time averages', async () => {
    await generateReport('WO_SUMMARY', filters);

    const [, overall, , , byTechnician] = rawQueries(db).map(queryText);
    expect(overall).toContain('wo."completedDate" >= wo."createdAt"');
    expect(byTechnician).toContain(`FILTER (WHERE wo.status = 'COMPLETED' AND wo."completedDate" >= wo."createdAt")`);
  });

  it('applies tenant and facility scope to every maintenance-cost raw query', async () => {
    await generateReport('MAINTENANCE_COST', filters);

    expect(rawQueries(db)).toHaveLength(3);
    for (const query of rawQueries(db)) {
      expectTenantScope(query, 'company-1');
      expectFacilityScope(query, 'facility-a');
    }
    const byEquipment = rawQueries(db)[1];
    expect(queryText(byEquipment)).toContain('p."companyId" =');
    expect(queryText(byEquipment)).toContain('p."deletedAt" IS NULL');
    expect(byEquipment.values.filter((value) => value === 'company-1')).toHaveLength(3);
  });

  it('joins work orders and applies facility scope to SLA totals, averages, and by-facility data', async () => {
    await generateReport('SLA_PERFORMANCE', filters);

    expect(rawQueries(db)).toHaveLength(3);
    for (const query of rawQueries(db)) {
      const sql = queryText(query);
      expect(sql).toContain('JOIN work_orders wo');
      expect(sql).toContain('wo."companyId" =');
      expect(sql).toContain('wo."deletedAt" IS NULL');
      expectTenantScope(query, 'company-1');
      expectFacilityScope(query, 'facility-a');
      expect(query.values.filter((value) => value === 'company-1').length).toBeGreaterThanOrEqual(2);
    }
    const byFacility = rawQueries(db)[2];
    expect(queryText(byFacility)).toContain('JOIN facilities f');
    expect(queryText(byFacility)).toContain('f."companyId" =');
    expect(queryText(byFacility)).toContain('f."deletedAt" IS NULL');
    expect(byFacility.values.filter((value) => value === 'company-1')).toHaveLength(3);
  });

  it('applies facility scope to equipment Prisma and every raw query including MTBF', async () => {
    await generateReport('EQUIPMENT_HEALTH', filters);

    expect(db.part.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        deletedAt: null,
        system: {
          is: {
            deletedAt: null,
            facilityId: 'facility-a',
            facility: { is: { deletedAt: null, isActive: true } },
          },
        },
      },
    }));
    expect(rawQueries(db)).toHaveLength(3);
    for (const query of rawQueries(db)) {
      expectTenantScope(query, 'company-1');
      expectFacilityScope(query, 'facility-a');
    }
    const topFailures = rawQueries(db)[1];
    expect(queryText(topFailures)).toContain('p."companyId" =');
    expect(queryText(topFailures)).toContain('p."deletedAt" IS NULL');
    expect(topFailures.values.filter((value) => value === 'company-1')).toHaveLength(3);
    expect(queryText(rawQueries(db)[2])).toContain('WITH ordered_wo');
  });

  it('scopes every inventory reader to the selected active facility', async () => {
    await generateReport('INVENTORY_STATUS', filters, {
      inventoryScope: { companyId: 'company-1', facilityIds: ['facility-a'] },
    });

    expect(db.inventoryItem.findMany).toHaveBeenCalledWith({
      where: {
        deletedAt: null,
        facilityId: { in: ['facility-a'] },
        facility: { deletedAt: null, isActive: true },
      },
      select: { id: true, name: true, currentStock: true, minimumStock: true, unit: true },
    });
    expect(rawQueries(db)).toHaveLength(2);
    for (const query of rawQueries(db)) {
      expectTenantScope(query, 'company-1');
      expect(queryText(query)).toContain('JOIN facilities f');
      expect(queryText(query)).toContain('f."deletedAt" IS NULL');
      expect(queryText(query)).toContain('f."isActive" = true');
      expectFacilityScope(query, 'facility-a');
    }
    const topConsumed = rawQueries(db)[0];
    expect(queryText(topConsumed)).toContain('ii."companyId" =');
    expect(queryText(topConsumed)).toContain('ii."deletedAt" IS NULL');
    expect(topConsumed.values.filter((value) => value === 'company-1')).toHaveLength(2);
  });

  it('returns an empty inventory report without touching inventory tables when the actor has no assignments', async () => {
    const result = await generateReport('INVENTORY_STATUS', { companyId: 'company-1' }, {
      inventoryScope: { companyId: 'company-1', facilityIds: [] },
    });

    expect(db.inventoryItem.findMany).not.toHaveBeenCalled();
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(result.summary).toEqual({ totalItems: 0, lowStockCount: 0, outOfStockCount: 0 });
    expect(result.data).toEqual({ topConsumed: [], byCategory: [] });
  });

  it('fails closed when inventory generation is called without actor-derived scope', async () => {
    await expect(generateReport('INVENTORY_STATUS', { companyId: 'company-1' }))
      .rejects.toThrow('Inventory reader scope is required');
    expect(db.inventoryItem.findMany).not.toHaveBeenCalled();
  });

  it('keeps an administrator no-selector report inside active mapped tenant facilities', async () => {
    await generateReport('INVENTORY_STATUS', { companyId: 'company-1' }, {
      inventoryScope: { companyId: 'company-1', facilityIds: null },
    });

    expect(db.inventoryItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        deletedAt: null,
        facility: { deletedAt: null, isActive: true },
      },
    }));
    for (const query of rawQueries(db)) {
      expect(queryText(query)).toContain('JOIN facilities f');
      expect(queryText(query)).toContain('f."deletedAt" IS NULL');
      expect(queryText(query)).toContain('f."isActive" = true');
      expect(queryText(query)).not.toContain(' IN (');
    }
  });

  it.each<ReportType>([
    'WO_SUMMARY',
    'MAINTENANCE_COST',
    'SLA_PERFORMANCE',
    'EQUIPMENT_HEALTH',
  ])('allows an administrator caller to omit facility scope for %s', async (reportType) => {
    await generateReport(reportType, { companyId: 'company-1' });

    for (const query of rawQueries(db)) {
      expectTenantScope(query, 'company-1');
      expect(query.values).not.toContain('facility-a');
      expect(queryText(query)).not.toContain('AND wo."facilityId"');
    }
    if (reportType === 'EQUIPMENT_HEALTH') {
      expect(db.part.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: {
          deletedAt: null,
          system: {
            is: {
              deletedAt: null,
              facility: { is: { deletedAt: null, isActive: true } },
            },
          },
        },
      }));
    }
  });

  it.each<ReportType>([
    'WO_SUMMARY',
    'MAINTENANCE_COST',
    'SLA_PERFORMANCE',
    'EQUIPMENT_HEALTH',
  ])('keeps administrator org-wide %s data inside active non-deleted facilities', async (reportType) => {
    await generateReport(reportType, { companyId: 'company-1' });

    for (const query of rawQueries(db)) {
      expectActiveFacilityJoin(query);
      expect(query.values).toContain('company-1');
    }
    if (reportType === 'EQUIPMENT_HEALTH') {
      expect(db.part.findMany).toHaveBeenCalledWith(expect.objectContaining({
        where: {
          deletedAt: null,
          system: {
            is: {
              deletedAt: null,
              facility: { is: { deletedAt: null, isActive: true } },
            },
          },
        },
      }));
    }
  });
});
