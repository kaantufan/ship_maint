import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Job } from 'bullmq';
import type { PDFJobData } from '../queues';

const mocks = vi.hoisted(() => ({
  inventoryFindMany: vi.fn(),
  workOrderFindMany: vi.fn(),
  maintenanceFindMany: vi.fn(),
  queryRaw: vi.fn(),
  userFindFirst: vi.fn(),
  assignmentFindMany: vi.fn(),
  facilityFindFirst: vi.fn(),
  generatePDF: vi.fn(),
  buildReportHtml: vi.fn(),
  getStorageService: vi.fn(),
  storageUpload: vi.fn(),
  storageGetSignedUrl: vi.fn(),
  reserveTemporaryStorageUploadForWrite: vi.fn(),
  writeReservedStorageUpload: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('bullmq', () => ({ Worker: vi.fn() }));
vi.mock('../queues', () => ({
  queueConnection: {},
  QUEUE_NAMES: { PDF_GENERATION: 'pdf-generation' },
}));
vi.mock('../services/reporting/pdfGenerator', () => ({
  generatePDF: mocks.generatePDF,
  buildReportHtml: mocks.buildReportHtml,
}));
vi.mock('../config/tenantPrisma', () => ({
  getTenantPrisma: vi.fn(() => ({
    inventoryItem: { findMany: mocks.inventoryFindMany },
    workOrder: { findMany: mocks.workOrderFindMany },
    maintenanceRecord: { findMany: mocks.maintenanceFindMany },
    user: { findFirst: mocks.userFindFirst },
    facilityAssignment: { findMany: mocks.assignmentFindMany },
    facility: { findFirst: mocks.facilityFindFirst },
    $queryRaw: mocks.queryRaw,
  })),
}));
vi.mock('../services/storageService', () => ({ getStorageService: mocks.getStorageService }));
vi.mock('../services/storageDeletionOutboxService', () => ({
  reserveTemporaryStorageUploadForWrite: mocks.reserveTemporaryStorageUploadForWrite,
  writeReservedStorageUpload: mocks.writeReservedStorageUpload,
}));
vi.mock('../config/logger', () => ({ default: mocks.logger }));
vi.mock('./workerConfig', () => ({ getWorkerConcurrency: vi.fn(() => 2) }));

import {
  LARGE_REPORT_THRESHOLD,
  MAX_PDF_SOURCE_BYTES,
  REPORT_SIGNED_URL_TTL_SECONDS,
  REPORT_STORAGE_RETENTION_MS,
  generateInventoryReport,
  generateMaintenanceReport,
  generateWorkOrderReport,
  processPDFJob,
} from './pdfWorker';

function pdfJob(id: string, data: PDFJobData): Job<PDFJobData> {
  const fixture: Pick<Job<PDFJobData>, 'id' | 'data' | 'updateProgress'> = {
    id,
    data,
    updateProgress: vi.fn(),
  };
  return fixture as unknown as Job<PDFJobData>;
}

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
    mocks.workOrderFindMany.mockResolvedValue([]);
    mocks.maintenanceFindMany.mockResolvedValue([]);
    mocks.userFindFirst.mockResolvedValue({
      id: 'user-a',
      companyId: 'company-a',
      role: 'MANAGER',
    });
    mocks.assignmentFindMany.mockResolvedValue([{ facilityId: 'facility-a' }]);
    mocks.facilityFindFirst.mockResolvedValue({ id: 'facility-a' });
    mocks.generatePDF.mockResolvedValue(Buffer.from('pdf'));
    mocks.buildReportHtml.mockReturnValue('<html>report</html>');
    mocks.storageUpload.mockResolvedValue('company-a/reports/report.pdf');
    mocks.reserveTemporaryStorageUploadForWrite.mockResolvedValue({
      id: 'report-reservation',
      generation: 0,
      objectKey: 'company-a/reports/report.pdf',
      byteSize: 3n,
    });
    mocks.writeReservedStorageUpload.mockResolvedValue(undefined);
    mocks.storageGetSignedUrl.mockResolvedValue('https://storage.test/signed');
    mocks.getStorageService.mockReturnValue({
      upload: mocks.storageUpload,
      getSignedUrl: mocks.storageGetSignedUrl,
    });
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
      db,
      { companyId: 'company-a', facilityIds: ['facility-a'] },
    );

    const query = mocks.queryRaw.mock.calls[0][0];
    const sql = query.strings.join('$PARAM');
    const values = query.values;
    expect(sql).toContain('FROM inventory_items');
    expect(sql).toContain('JOIN facilities f');
    expect(sql).toContain('WHERE ii."companyId" = $PARAM');
    expect(sql).toContain('AND ii."deletedAt" IS NULL');
    expect(sql).toContain('AND ii."currentStock" <= ii."minimumStock"');
    expect(sql).toContain('f."deletedAt" IS NULL');
    expect(sql).toContain('f."isActive" = true');
    expect(sql).toContain('ii."facilityId" IN ($PARAM)');
    expect(sql).toContain('LIMIT 1000');
    expect(values).toEqual(['company-a', 'facility-a']);

    expect(mocks.inventoryFindMany).toHaveBeenCalledWith({
      where: {
        companyId: 'company-a',
        deletedAt: null,
        facilityId: { in: ['facility-a'] },
        facility: { deletedAt: null, isActive: true },
        id: { in: ['low'] },
      },
      include: { supplier: { select: { name: true } } },
      orderBy: { name: 'asc' },
      take: 1000,
    });
    expect(html).toContain('Low Item');
  });

  it('escapes tenant-controlled inventory values before building PDF HTML', async () => {
    mocks.inventoryFindMany.mockResolvedValueOnce([{
      id: 'hostile',
      name: '<img src=x onerror=alert(1)>',
      partNumber: '<script>alert(1)</script>',
      currentStock: 2,
      minimumStock: 5,
      unit: '<b>pcs</b>',
      location: 'A&B',
      supplier: { name: '<svg onload=alert(1)>' },
    }]);

    const html = await generateInventoryReport(
      {
        reportType: 'inventory',
        companyId: 'company-a',
        facilityId: 'facility-a',
        generatedBy: 'user-a',
      },
      { inventoryItem: { findMany: mocks.inventoryFindMany } } as unknown as Parameters<
        typeof generateInventoryReport
      >[1],
      { companyId: 'company-a', facilityIds: ['facility-a'] },
    );

    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('A&amp;B');
  });

  it('escapes every tenant-controlled work-order identifier and label in PDF HTML', async () => {
    mocks.workOrderFindMany.mockResolvedValueOnce([{
      workOrderNumber: '<img src=x onerror=alert(1)>',
      title: '<script>alert(1)</script>',
      status: 'OPEN',
      priority: 'HIGH',
      part: { name: '<b>unsafe</b>' },
      facility: { name: 'A&B' },
      assignedTo: null,
      dueDate: null,
      totalCost: null,
    }]);

    const html = await generateWorkOrderReport(
      {
        reportType: 'work-order',
        companyId: 'company-a',
        facilityId: 'facility-a',
        generatedBy: 'user-a',
      },
      { workOrder: { findMany: mocks.workOrderFindMany } } as unknown as Parameters<
        typeof generateWorkOrderReport
      >[1],
    );

    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<script>');
    expect(html).toContain('#&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('A&amp;B');
  });

  it('excludes deleted work orders and work orders in inactive facilities', async () => {
    await generateWorkOrderReport(
      {
        reportType: 'work-order',
        companyId: 'company-a',
        facilityId: 'facility-a',
        generatedBy: 'user-a',
      },
      { workOrder: { findMany: mocks.workOrderFindMany } } as unknown as Parameters<
        typeof generateWorkOrderReport
      >[1],
    );

    expect(mocks.workOrderFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        companyId: 'company-a',
        deletedAt: null,
        facilityId: 'facility-a',
        facility: { is: { deletedAt: null, isActive: true } },
      },
    }));
  });

  it('keeps tenant-wide work-order PDF reads limited to active facilities', async () => {
    await generateWorkOrderReport(
      {
        reportType: 'work-order',
        companyId: 'company-a',
        generatedBy: 'admin-a',
      },
      { workOrder: { findMany: mocks.workOrderFindMany } } as unknown as Parameters<
        typeof generateWorkOrderReport
      >[1],
    );

    expect(mocks.workOrderFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        companyId: 'company-a',
        deletedAt: null,
        facility: { is: { deletedAt: null, isActive: true } },
      },
    }));
  });

  it('excludes maintenance records whose asset graph is deleted or belongs to an inactive facility', async () => {
    await generateMaintenanceReport(
      {
        reportType: 'maintenance',
        companyId: 'company-a',
        facilityId: 'facility-a',
        generatedBy: 'user-a',
      },
      { maintenanceRecord: { findMany: mocks.maintenanceFindMany } } as unknown as Parameters<
        typeof generateMaintenanceReport
      >[1],
    );

    expect(mocks.maintenanceFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        companyId: 'company-a',
        part: {
          is: {
            deletedAt: null,
            system: {
              is: {
                deletedAt: null,
                facilityId: 'facility-a',
                facility: { is: { deletedAt: null, isActive: true } },
              },
            },
          },
        },
      },
    }));
  });

  it('reloads and validates generatedBy before trusting a queued inventory job', async () => {
    mocks.userFindFirst.mockResolvedValue(null);
    const job = {
      id: 'job-a',
      data: {
        reportType: 'inventory',
        companyId: 'company-a',
        facilityId: 'facility-a',
        generatedBy: 'deleted-user',
        storageConfig: { saveToStorage: false },
      },
      updateProgress: vi.fn(),
    } as any;

    await expect(processPDFJob(job)).rejects.toThrow('PDF report actor is not active and approved');

    expect(mocks.userFindFirst).toHaveBeenCalledWith({
      where: {
        id: 'deleted-user',
        companyId: 'company-a',
        deletedAt: null,
        isActive: true,
        status: 'APPROVED',
      },
      select: { id: true, companyId: true, role: true },
    });
    expect(mocks.queryRaw).not.toHaveBeenCalled();
    expect(mocks.inventoryFindMany).not.toHaveBeenCalled();
  });

  it('fails a stale selected-facility job after the manager assignment is revoked', async () => {
    mocks.assignmentFindMany.mockResolvedValue([]);
    const job = {
      id: 'job-a',
      data: {
        reportType: 'inventory',
        companyId: 'company-a',
        facilityId: 'facility-a',
        generatedBy: 'user-a',
        storageConfig: { saveToStorage: false },
      },
      updateProgress: vi.fn(),
    } as any;

    await expect(processPDFJob(job)).rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });
    expect(mocks.queryRaw).not.toHaveBeenCalled();
    expect(mocks.inventoryFindMany).not.toHaveBeenCalled();
  });

  it('re-authorizes a queued work-order report facility after membership revocation', async () => {
    mocks.assignmentFindMany.mockResolvedValue([]);
    const job = pdfJob('job-work-order-revoked', {
        reportType: 'work-order',
        companyId: 'company-a',
        facilityId: 'facility-a',
        generatedBy: 'user-a',
        storageConfig: { saveToStorage: false },
    });

    await expect(processPDFJob(job)).rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });
    expect(mocks.generatePDF).not.toHaveBeenCalled();
  });

  it('rejects a non-admin queued report whose facility snapshot is missing', async () => {
    const job = pdfJob('job-unscoped', {
        reportType: 'work-order',
        companyId: 'company-a',
        generatedBy: 'user-a',
        storageConfig: { saveToStorage: false },
    });

    await expect(processPDFJob(job)).rejects.toMatchObject({ code: 'FACILITY_SCOPE_REQUIRED' });
    expect(mocks.generatePDF).not.toHaveBeenCalled();
  });

  it('rejects oversized custom source and generated output before storage', async () => {
    const customJob = pdfJob('job-custom-oversize', {
        reportType: 'custom',
        companyId: 'company-a',
        facilityId: 'facility-a',
        generatedBy: 'user-a',
        htmlContent: 'x'.repeat(MAX_PDF_SOURCE_BYTES + 1),
        storageConfig: { saveToStorage: true },
    });

    await expect(processPDFJob(customJob)).rejects.toThrow('PDF_REPORT_SOURCE_TOO_LARGE');
    expect(mocks.generatePDF).not.toHaveBeenCalled();
    expect(mocks.writeReservedStorageUpload).not.toHaveBeenCalled();

    mocks.generatePDF.mockResolvedValue(Buffer.alloc(LARGE_REPORT_THRESHOLD + 1));
    await expect(processPDFJob(pdfJob(
      'job-output-oversize',
      { ...customJob.data, htmlContent: '<p>bounded</p>' },
    ))).rejects.toThrow('PDF_REPORT_OUTPUT_TOO_LARGE');
    expect(mocks.writeReservedStorageUpload).not.toHaveBeenCalled();
  });

  it('uses a short signed-download TTL and returns its expiry boundary', async () => {
    const before = Date.now();
    const result = await processPDFJob(pdfJob('job-signed-expiry', {
        reportType: 'inventory',
        companyId: 'company-a',
        facilityId: 'facility-a',
        generatedBy: 'user-a',
        storageConfig: { saveToStorage: true },
    }));
    const after = Date.now();

    expect(mocks.storageGetSignedUrl).toHaveBeenCalledWith(
      'company-a/reports/report.pdf',
      REPORT_SIGNED_URL_TTL_SECONDS,
    );
    expect(mocks.reserveTemporaryStorageUploadForWrite).toHaveBeenCalledWith(
      expect.any(Object),
      'company-a',
      'reports',
      expect.any(String),
      REPORT_STORAGE_RETENTION_MS,
      3,
    );
    expect(REPORT_STORAGE_RETENTION_MS)
      .toBeGreaterThan(REPORT_SIGNED_URL_TTL_SECONDS * 1_000);
    expect(mocks.reserveTemporaryStorageUploadForWrite.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.writeReservedStorageUpload.mock.invocationCallOrder[0]);
    expect(mocks.writeReservedStorageUpload.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.storageGetSignedUrl.mock.invocationCallOrder[0]);
    expect(result.signedUrlExpiresAt?.getTime()).toBeGreaterThanOrEqual(
      before + REPORT_SIGNED_URL_TTL_SECONDS * 1_000,
    );
    expect(result.signedUrlExpiresAt?.getTime()).toBeLessThanOrEqual(
      after + REPORT_SIGNED_URL_TTL_SECONDS * 1_000,
    );
  });

  it.each([
    [UserRole.SUPER_ADMIN, true, false],
    [UserRole.ADMIN, true, false],
    [UserRole.MANAGER, true, true],
    [UserRole.TECHNICIAN, true, true],
    [UserRole.VIEWER, true, true],
    [UserRole.REQUESTER, false, false],
  ])('re-authorizes current inventory PDF role and facility semantics for %s', async (
    role,
    allowed,
    expectsAssignmentLookup,
  ) => {
    mocks.userFindFirst.mockResolvedValue({ id: 'user-a', companyId: 'company-a', role });
    const job = {
      id: `job-${role}`,
      data: {
        reportType: 'inventory',
        companyId: 'company-a',
        facilityId: 'facility-a',
        generatedBy: 'user-a',
        storageConfig: { saveToStorage: false },
      },
      updateProgress: vi.fn(),
    } as any;

    if (allowed) {
      await expect(processPDFJob(job)).resolves.toMatchObject({ success: true });
      expect(mocks.generatePDF).toHaveBeenCalledOnce();
      expect(mocks.inventoryFindMany).toHaveBeenCalledOnce();
      expect(mocks.assignmentFindMany).toHaveBeenCalledTimes(expectsAssignmentLookup ? 1 : 0);
      expect(mocks.facilityFindFirst).toHaveBeenCalledTimes(expectsAssignmentLookup ? 0 : 1);
    } else {
      await expect(processPDFJob(job)).rejects.toMatchObject({ code: 'INSUFFICIENT_ROLE' });
      expect(mocks.assignmentFindMany).not.toHaveBeenCalled();
      expect(mocks.facilityFindFirst).not.toHaveBeenCalled();
      expect(mocks.queryRaw).not.toHaveBeenCalled();
      expect(mocks.inventoryFindMany).not.toHaveBeenCalled();
      expect(mocks.generatePDF).not.toHaveBeenCalled();
      expect(mocks.getStorageService).not.toHaveBeenCalled();
    }
  });

  it.each([UserRole.SUPER_ADMIN, UserRole.ADMIN])(
    'keeps %s no-selector PDF scope tenant-wide but active-mapped only',
    async (role) => {
      mocks.userFindFirst.mockResolvedValue({ id: 'user-a', companyId: 'company-a', role });
      const job = {
        id: `job-${role}`,
        data: {
          reportType: 'inventory',
          companyId: 'company-a',
          generatedBy: 'user-a',
          storageConfig: { saveToStorage: false },
        },
        updateProgress: vi.fn(),
      } as any;

      await expect(processPDFJob(job)).resolves.toMatchObject({ success: true });

      expect(mocks.assignmentFindMany).not.toHaveBeenCalled();
      expect(mocks.facilityFindFirst).not.toHaveBeenCalled();
      expect(mocks.inventoryFindMany).toHaveBeenCalledWith(expect.objectContaining({
        where: {
          companyId: 'company-a',
          deletedAt: null,
          facility: { deletedAt: null, isActive: true },
        },
      }));
    },
  );

  it('does not issue raw or Prisma inventory reads for a no-assignment runtime scope', async () => {
    const db = {
      inventoryItem: { findMany: mocks.inventoryFindMany },
      $queryRaw: mocks.queryRaw,
    } as any;

    const html = await generateInventoryReport(
      {
        reportType: 'inventory',
        companyId: 'company-a',
        generatedBy: 'user-a',
        filters: { lowStock: true },
      },
      db,
      { companyId: 'company-a', facilityIds: [] },
    );

    expect(mocks.queryRaw).not.toHaveBeenCalled();
    expect(mocks.inventoryFindMany).not.toHaveBeenCalled();
    expect(html).toContain('Kayıt bulunamadı');
  });
});
