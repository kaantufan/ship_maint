import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  inventoryFindMany: vi.fn(),
  queryRaw: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('bullmq', () => ({ Worker: vi.fn() }));
vi.mock('../queues', () => ({
  queueConnection: {},
  QUEUE_NAMES: { PDF_GENERATION: 'pdf-generation' },
}));
vi.mock('../services/reporting/pdfGenerator', () => ({
  generatePDF: vi.fn(),
  buildReportHtml: vi.fn(),
}));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn() }));
vi.mock('../services/storageService', () => ({ getStorageService: vi.fn() }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('./workerConfig', () => ({ getWorkerConcurrency: vi.fn(() => 2) }));

import { generateInventoryReport } from './pdfWorker';

describe('PDF inventory report low-stock filter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.queryRaw.mockResolvedValue([{ id: 'low' }]);
    mocks.inventoryFindMany.mockResolvedValue([
      {
        id: 'low',
        name: 'Low Item',
        partNumber: 'LOW-1',
        currentStock: 2,
        minimumStock: 5,
        unit: 'pcs',
        location: 'A',
        supplier: null,
      },
    ]);
  });

  it('uses a valid tenant query then applies the column-to-column comparison in memory', async () => {
    const db = {
      inventoryItem: { findMany: mocks.inventoryFindMany },
      $queryRaw: mocks.queryRaw,
    } as any;

    const html = await generateInventoryReport(
      {
        reportType: 'inventory',
        companyId: 'company-a',
        facilityId: 'facility-a',
        generatedBy: 'user-a',
        filters: { lowStock: true },
      },
      db
    );

    const [strings, ...values] = mocks.queryRaw.mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    const sql = Array.from(strings).join('$PARAM');
    expect(sql).toContain('FROM inventory_items');
    expect(sql).toContain('WHERE "companyId" = $PARAM');
    expect(sql).toContain('AND "deletedAt" IS NULL');
    expect(sql).toContain('AND "currentStock" <= "minimumStock"');
    expect(sql).toContain('LIMIT 1000');
    expect(values).toEqual(['company-a']);

    expect(mocks.inventoryFindMany).toHaveBeenCalledWith({
      where: {
        companyId: 'company-a',
        deletedAt: null,
        id: { in: ['low'] },
      },
      include: { supplier: { select: { name: true } } },
      orderBy: { name: 'asc' },
      take: 1000,
    });
    expect(html).toContain('Low Item');
  });
});
