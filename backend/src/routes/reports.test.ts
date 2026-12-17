import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers/mockExpress';

const {
  mockAssertEntityFacilityAccess,
  mockGetAccessibleFacilityIds,
  mockGetTenantPrisma,
  mockGenerateReport,
  mockExportToCSV,
  mockExportToJSON,
  mockExportToPDF,
  mockResolveInventoryReaderScope,
  mockActivityLogCreate,
} = vi.hoisted(() => ({
  mockActivityLogCreate: vi.fn(),
  mockAssertEntityFacilityAccess: vi.fn(),
  mockGetAccessibleFacilityIds: vi.fn(),
  mockGetTenantPrisma: vi.fn(),
  mockGenerateReport: vi.fn(),
  mockExportToCSV: vi.fn(),
  mockExportToJSON: vi.fn(),
  mockExportToPDF: vi.fn(),
  mockResolveInventoryReaderScope: vi.fn(),
}));

vi.mock('../middleware', () => ({
  authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

vi.mock('../config/tenantPrisma', () => ({
  getTenantPrisma: mockGetTenantPrisma,
}));

vi.mock('../services/facilityScopeService', () => ({
  FacilityScopeError: class FacilityScopeError extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message: string) {
      super(message);
      this.status = status;
      this.code = code;
    }
  },
  assertEntityFacilityAccess: mockAssertEntityFacilityAccess,
  getAccessibleFacilityIds: mockGetAccessibleFacilityIds,
  resolveInventoryReaderScope: mockResolveInventoryReaderScope,
}));

vi.mock('../services/reporting/reportEngine', () => ({
  generateReport: mockGenerateReport,
}));

vi.mock('../services/reporting/reportExporter', () => ({
  ReportExportLimitError: class ReportExportLimitError extends Error {
    readonly code = 'REPORT_EXPORT_TOO_LARGE';
  },
  exportToCSV: mockExportToCSV,
  exportToJSON: mockExportToJSON,
  exportToPDF: mockExportToPDF,
}));

vi.mock('../services/reporting/pdfGenerator', () => ({
  PdfCapacityError: class PdfCapacityError extends Error {
    readonly code = 'PDF_CAPACITY_EXCEEDED';
  },
}));

vi.mock('../config/logger', () => ({
  default: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

vi.mock('../config/database', () => ({
  prisma: { activityLog: { create: mockActivityLogCreate } },
}));

import reportsRouter from './reports';
import { FacilityScopeError } from '../services/facilityScopeService';
import { ReportExportLimitError } from '../services/reporting/reportExporter';
import { PdfCapacityError } from '../services/reporting/pdfGenerator';

function createReportDb() {
  return {
    report: {
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
      create: vi.fn().mockResolvedValue({ id: 'report-new' }),
      findFirst: vi.fn().mockResolvedValue(null),
      delete: vi.fn().mockResolvedValue({ id: 'report-1' }),
    },
  };
}

function getRouteStack(method: string, path: string): Array<(...args: any[]) => any> {
  for (const layer of (reportsRouter as any).stack) {
    if (layer.route?.path === path && layer.route.methods[method]) {
      return layer.route.stack.map((entry: any) => entry.handle);
    }
  }
  throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
}

function getHandler(method: string, path: string): (...args: any[]) => any {
  const stack = getRouteStack(method, path);
  return stack[stack.length - 1];
}

function createResponse(): ReturnType<typeof createMockRes> & { send: ReturnType<typeof vi.fn> } {
  const res = createMockRes() as ReturnType<typeof createMockRes> & { send: ReturnType<typeof vi.fn> };
  res.send = vi.fn((body: unknown) => {
    res.body = body;
    return res;
  });
  return res;
}

function savedReport(overrides: Record<string, unknown> = {}) {
  return {
    id: 'report-1',
    reportType: 'WO_SUMMARY',
    title: 'Work Order Summary Report',
    generatedAt: new Date('2026-07-11T10:00:00.000Z'),
    filters: { facilityId: 'facility-a' },
    ...overrides,
  };
}

const generatedResult = {
  reportType: 'WO_SUMMARY',
  title: 'Work Order Summary Report',
  generatedAt: new Date('2026-07-11T10:00:00.000Z'),
  filters: { companyId: 'company-1', facilityId: 'facility-a' },
  summary: { totalWOs: 2, completedCount: 1, nested: { ignored: true } },
  data: {
    byStatus: { OPEN: 1, COMPLETED: 1 },
    byTechnician: [{ name: 'Tech One', assigned: 2 }],
  },
};

let db: ReturnType<typeof createReportDb>;

beforeEach(() => {
  vi.clearAllMocks();
  db = createReportDb();
  mockGetTenantPrisma.mockReturnValue(db);
  mockAssertEntityFacilityAccess.mockResolvedValue(undefined);
  mockGetAccessibleFacilityIds.mockResolvedValue(['facility-a']);
  mockGenerateReport.mockResolvedValue(generatedResult);
  mockExportToCSV.mockReturnValue('name,count\nopen,1');
  mockExportToJSON.mockReturnValue('{"ok":true}');
  mockExportToPDF.mockResolvedValue(Buffer.from('pdf'));
  mockResolveInventoryReaderScope.mockImplementation((_db, user, facilityId) => Promise.resolve({
    companyId: user.companyId,
    facilityIds: facilityId ? [facilityId] : ['facility-a'],
  }));
});

describe('reports route access control', () => {
  it.each([
    [UserRole.SUPER_ADMIN, true],
    [UserRole.ADMIN, true],
    [UserRole.MANAGER, true],
    [UserRole.TECHNICIAN, false],
    [UserRole.VIEWER, false],
    [UserRole.REQUESTER, false],
  ])('locks report generation minimum role for %s', (role, allowed) => {
    const roleMiddleware = getRouteStack('post', '/generate')[1];
    const req = createMockReq({ user: createMockUser({ role }) });
    const res = createResponse();
    const next = vi.fn();

    roleMiddleware(req, res, next);

    if (allowed) {
      expect(next).toHaveBeenCalledOnce();
    } else {
      expect(next).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(403);
      expect(res.body.error).toEqual({
        code: 'INSUFFICIENT_ROLE',
        message: 'This action requires at least MANAGER role',
      });
    }
  });

  it.each([
    [UserRole.SUPER_ADMIN, true],
    [UserRole.ADMIN, true],
    [UserRole.MANAGER, true],
    [UserRole.TECHNICIAN, true],
    [UserRole.VIEWER, true],
    [UserRole.REQUESTER, false],
  ])('locks saved report regeneration/export minimum role for %s', (role, allowed) => {
    for (const [method, path] of [
      ['get', '/:id'],
      ['get', '/:id/export/:format'],
    ] as const) {
      const roleMiddleware = getRouteStack(method, path)[1];
      const req = createMockReq({ user: createMockUser({ role }) });
      const res = createResponse();
      const next = vi.fn();

      roleMiddleware(req, res, next);

      if (allowed) {
        expect(next).toHaveBeenCalledOnce();
      } else {
        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('INSUFFICIENT_ROLE');
      }
    }
  });

  it.each([
    [UserRole.SUPER_ADMIN, null],
    [UserRole.ADMIN, null],
    [UserRole.MANAGER, ['facility-a']],
  ])('derives non-persisted generation scope for %s', async (role, facilityIds) => {
    mockResolveInventoryReaderScope.mockResolvedValueOnce({ companyId: 'company-1', facilityIds });
    const handler = getHandler('post', '/generate');
    const req = createMockReq({
      user: createMockUser({ role }),
      body: { reportType: 'INVENTORY_STATUS', filters: {} },
    });
    const res = createResponse();

    await handler(req, res);

    expect(mockResolveInventoryReaderScope).toHaveBeenCalledWith(db, req.user, undefined);
    expect(mockGenerateReport).toHaveBeenCalledWith(
      'INVENTORY_STATUS',
      expect.objectContaining({ companyId: 'company-1', facilityId: undefined }),
      { inventoryScope: { companyId: 'company-1', facilityIds } },
    );
    expect(db.report.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ filters: {} }),
    }));
  });

  it.each([
    ['get', '/'],
    ['get', '/:id'],
    ['get', '/:id/export/:format'],
  ])('requires at least VIEWER for %s %s', (method, path) => {
    const roleMiddleware = getRouteStack(method, path)[1];
    const req = createMockReq({
      user: createMockUser({ role: UserRole.REQUESTER }),
    });
    const res = createResponse();
    const next = vi.fn();

    roleMiddleware(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({
      error: {
        code: 'INSUFFICIENT_ROLE',
        message: 'This action requires at least VIEWER role',
      },
    });
  });

  it('rejects a non-admin generation request without a facility scope', async () => {
    const handler = getHandler('post', '/generate');
    const req = createMockReq({
      user: createMockUser({ role: UserRole.MANAGER }),
      body: { reportType: 'WO_SUMMARY', filters: {} },
    });
    const res = createResponse();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      error: {
        code: 'FACILITY_SCOPE_REQUIRED',
        message: 'A facilityId is required for non-administrator reports',
      },
    });
    expect(mockGenerateReport).not.toHaveBeenCalled();
  });

  it('rejects a cross-facility generation request', async () => {
    mockAssertEntityFacilityAccess.mockRejectedValueOnce(
      new FacilityScopeError(403, 'FACILITY_ACCESS_DENIED', 'No access to this facility'),
    );
    const handler = getHandler('post', '/generate');
    const req = createMockReq({
      user: createMockUser({ role: UserRole.MANAGER }),
      body: { reportType: 'WO_SUMMARY', filters: { facilityId: 'facility-b' } },
    });
    const res = createResponse();

    await handler(req, res);

    expect(mockAssertEntityFacilityAccess).toHaveBeenCalledWith(db, req.user, 'facility-b');
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FACILITY_ACCESS_DENIED');
    expect(mockGenerateReport).not.toHaveBeenCalled();
  });

  it('allows a manager to generate inventory for an assigned selected facility', async () => {
    const handler = getHandler('post', '/generate');
    const req = createMockReq({
      user: createMockUser({ role: UserRole.MANAGER }),
      body: { reportType: 'INVENTORY_STATUS', filters: { facilityId: 'facility-a' } },
    });
    const res = createResponse();

    await handler(req, res);

    expect(mockResolveInventoryReaderScope).toHaveBeenCalledWith(db, req.user, 'facility-a');
    expect(mockGenerateReport).toHaveBeenCalledWith(
      'INVENTORY_STATUS',
      expect.objectContaining({ companyId: 'company-1', facilityId: 'facility-a' }),
      { inventoryScope: { companyId: 'company-1', facilityIds: ['facility-a'] } },
    );
    expect(res.statusCode).toBe(200);
  });

  it('rejects a revoked inventory selector before generation', async () => {
    mockResolveInventoryReaderScope.mockRejectedValueOnce(
      new FacilityScopeError(403, 'FACILITY_ACCESS_DENIED', 'You do not have access to this facility'),
    );
    const handler = getHandler('post', '/generate');
    const req = createMockReq({
      user: createMockUser({ role: UserRole.MANAGER }),
      body: { reportType: 'INVENTORY_STATUS', filters: { facilityId: 'facility-revoked' } },
    });
    const res = createResponse();

    await handler(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FACILITY_ACCESS_DENIED');
    expect(mockGenerateReport).not.toHaveBeenCalled();
  });

  it('rejects structured facility selectors before scope resolution', async () => {
    const handler = getHandler('post', '/generate');
    const req = createMockReq({
      user: createMockUser({ role: UserRole.MANAGER }),
      body: { reportType: 'INVENTORY_STATUS', filters: { facilityId: ['facility-a'] } },
    });
    const res = createResponse();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toEqual({
      code: 'INVALID_REPORT_FILTERS',
      message: 'facilityId must be a non-empty string',
    });
    expect(mockResolveInventoryReaderScope).not.toHaveBeenCalled();
  });

  it('allows an admin company-wide report and returns backward-compatible presentation aliases', async () => {
    const handler = getHandler('post', '/generate');
    const req = createMockReq({
      user: createMockUser({ role: UserRole.ADMIN }),
      body: { reportType: 'WO_SUMMARY', filters: {} },
    });
    const res = createResponse();

    await handler(req, res);

    expect(mockGenerateReport).toHaveBeenCalledWith('WO_SUMMARY', expect.objectContaining({
      companyId: 'company-1',
      facilityId: undefined,
    }));
    expect(res.body.data.summary).toEqual(generatedResult.summary);
    expect(res.body.data.reportData).toEqual(generatedResult.data);
    expect(res.body.data.metrics).toEqual([
      { label: 'totalWOs', value: 2 },
      { label: 'completedCount', value: 1 },
    ]);
    expect(res.body.data.rows).toEqual([{ name: 'Tech One', assigned: 2 }]);
    expect(res.body.data.columns).toEqual(['name', 'assigned']);
  });

  it('persists only canonical filters and applies every accepted WO filter', async () => {
    const handler = getHandler('post', '/generate');
    const req = createMockReq({
      user: createMockUser({ role: UserRole.MANAGER }),
      body: {
        reportType: 'WO_SUMMARY',
        filters: {
          facilityId: 'facility-a',
          technicianId: 'technician-1',
          dateFrom: '2026-07-01T00:00:00.000Z',
          dateTo: '2026-07-11T23:59:59.999Z',
        },
      },
    });
    const res = createResponse();

    await handler(req, res);

    expect(mockGenerateReport).toHaveBeenCalledWith('WO_SUMMARY', {
      companyId: 'company-1',
      facilityId: 'facility-a',
      technicianId: 'technician-1',
      equipmentType: undefined,
      dateFrom: new Date('2026-07-01T00:00:00.000Z'),
      dateTo: new Date('2026-07-11T23:59:59.999Z'),
    });
    expect(db.report.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        filters: {
          facilityId: 'facility-a',
          technicianId: 'technician-1',
          dateFrom: '2026-07-01T00:00:00.000Z',
          dateTo: '2026-07-11T23:59:59.999Z',
        },
      }),
    }));
    expect(res.statusCode).toBe(200);
  });

  it('rejects invalid dates with the API error contract', async () => {
    const handler = getHandler('post', '/generate');
    const req = createMockReq({
      user: createMockUser(),
      body: { reportType: 'WO_SUMMARY', filters: { dateFrom: 'not-a-date' } },
    });
    const res = createResponse();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      error: { code: 'INVALID_REPORT_FILTERS', message: 'dateFrom must be a valid date' },
    });
  });

  it('treats a date-only dateTo as an inclusive end-of-day boundary', async () => {
    const handler = getHandler('post', '/generate');
    const req = createMockReq({
      user: createMockUser(),
      body: {
        reportType: 'WO_SUMMARY',
        filters: { dateFrom: '2026-07-01', dateTo: '2026-07-11' },
      },
    });
    const res = createResponse();

    await handler(req, res);

    expect(mockGenerateReport).toHaveBeenCalledWith('WO_SUMMARY', expect.objectContaining({
      dateFrom: new Date('2026-07-01T00:00:00.000Z'),
      dateTo: new Date('2026-07-11T23:59:59.999Z'),
    }));
  });

  it('rejects impossible calendar dates instead of normalizing them silently', async () => {
    const handler = getHandler('post', '/generate');
    const req = createMockReq({
      user: createMockUser(),
      body: { reportType: 'WO_SUMMARY', filters: { dateFrom: '2026-02-31' } },
    });
    const res = createResponse();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toEqual({
      code: 'INVALID_REPORT_FILTERS',
      message: 'dateFrom must be a valid date',
    });
    expect(mockGenerateReport).not.toHaveBeenCalled();
  });

  it('rejects unknown and legacy request filters instead of silently broadening a report', async () => {
    const handler = getHandler('post', '/generate');
    const req = createMockReq({
      user: createMockUser(),
      body: { reportType: 'WO_SUMMARY', filters: { dateRange: 'last30d' } },
    });
    const res = createResponse();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body.error).toEqual({
      code: 'INVALID_REPORT_FILTERS',
      message: 'Unsupported filter keys: dateRange',
    });
    expect(mockGenerateReport).not.toHaveBeenCalled();
  });

  it.each([
    [
      'WO_SUMMARY',
      { equipmentType: 'engine' },
      'equipmentType is not supported because equipment has no type field',
    ],
    [
      'MAINTENANCE_COST',
      { technicianId: 'technician-1' },
      'technicianId is not supported for MAINTENANCE_COST',
    ],
  ])('rejects filters that %s cannot apply instead of silently ignoring them', async (
    reportType,
    requestFilters,
    message,
  ) => {
    const handler = getHandler('post', '/generate');
    const req = createMockReq({
      user: createMockUser({ role: UserRole.ADMIN }),
      body: { reportType, filters: requestFilters },
    });
    const res = createResponse();

    await handler(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({
      error: { code: 'INVALID_REPORT_FILTERS', message },
    });
    expect(mockGenerateReport).not.toHaveBeenCalled();
  });
});

describe('saved report isolation', () => {
  it.each([
    [UserRole.SUPER_ADMIN, null],
    [UserRole.ADMIN, null],
    [UserRole.MANAGER, ['facility-a']],
    [UserRole.TECHNICIAN, ['facility-a']],
    [UserRole.VIEWER, ['facility-a']],
  ])('re-derives current inventory scope for saved report reads as %s', async (role, facilityIds) => {
    db.report.findFirst.mockResolvedValue(savedReport({
      reportType: 'INVENTORY_STATUS',
      filters: {},
    }));
    mockResolveInventoryReaderScope.mockResolvedValueOnce({ companyId: 'company-1', facilityIds });
    const handler = getHandler('get', '/:id');
    const req = createMockReq({
      user: createMockUser({ role }),
      params: { id: 'report-1' },
    });
    const res = createResponse();

    await handler(req, res);

    expect(mockGenerateReport).toHaveBeenCalledWith(
      'INVENTORY_STATUS',
      expect.objectContaining({ companyId: 'company-1' }),
      { inventoryScope: { companyId: 'company-1', facilityIds } },
    );
    expect(res.statusCode).toBe(200);
  });

  it.each([
    [UserRole.SUPER_ADMIN, null],
    [UserRole.ADMIN, null],
    [UserRole.MANAGER, ['facility-a']],
    [UserRole.TECHNICIAN, ['facility-a']],
    [UserRole.VIEWER, ['facility-a']],
  ])('re-derives current inventory scope for saved report exports as %s', async (role, facilityIds) => {
    db.report.findFirst.mockResolvedValue(savedReport({
      reportType: 'INVENTORY_STATUS',
      filters: {},
    }));
    mockResolveInventoryReaderScope.mockResolvedValueOnce({ companyId: 'company-1', facilityIds });
    const handler = getHandler('get', '/:id/export/:format');
    const req = createMockReq({
      user: createMockUser({ role }),
      params: { id: 'report-1', format: 'json' },
    });
    const res = createResponse();

    await handler(req, res);

    expect(mockGenerateReport).toHaveBeenCalledWith(
      'INVENTORY_STATUS',
      expect.objectContaining({ companyId: 'company-1' }),
      { inventoryScope: { companyId: 'company-1', facilityIds } },
    );
    expect(mockExportToJSON).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(200);
  });

  it.each([
    UserRole.MANAGER,
    UserRole.TECHNICIAN,
    UserRole.VIEWER,
  ])('passes an empty current assignment scope to saved inventory reads for %s', async (role) => {
    db.report.findFirst.mockResolvedValue(savedReport({
      reportType: 'INVENTORY_STATUS',
      filters: {},
    }));
    mockResolveInventoryReaderScope.mockResolvedValueOnce({
      companyId: 'company-1',
      facilityIds: [],
    });
    const handler = getHandler('get', '/:id');
    const req = createMockReq({
      user: createMockUser({ role }),
      params: { id: 'report-1' },
    });
    const res = createResponse();

    await handler(req, res);

    expect(mockGenerateReport).toHaveBeenCalledWith(
      'INVENTORY_STATUS',
      expect.objectContaining({ companyId: 'company-1' }),
      { inventoryScope: { companyId: 'company-1', facilityIds: [] } },
    );
    expect(res.statusCode).toBe(200);
  });

  it('lists only canonical assigned-facility reports for non-admin users', async () => {
    const generatedAt = new Date('2026-07-11T10:00:00.000Z');
    mockGetAccessibleFacilityIds.mockResolvedValue(['facility-a', 'facility-b']);
    db.report.findMany.mockResolvedValue([{
      id: 'report-1',
      reportType: 'WO_SUMMARY',
      title: 'Summary',
      format: 'json',
      fileSize: null,
      generatedAt,
      expiresAt: null,
    }]);
    db.report.count.mockResolvedValue(1);
    const handler = getHandler('get', '/');
    const req = createMockReq({
      user: createMockUser({ role: UserRole.MANAGER }),
      query: { page: '1', limit: '20' },
    });
    const res = createResponse();

    await handler(req, res);

    const expectedWhere = {
      companyId: 'company-1',
      reportType: { not: 'INVENTORY_STATUS' },
      OR: [
        { filters: { path: ['facilityId'], equals: 'facility-a' } },
        { filters: { path: ['facilityId'], equals: 'facility-b' } },
      ],
    };
    expect(db.report.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expectedWhere }));
    expect(db.report.count).toHaveBeenCalledWith({ where: expectedWhere });
    expect(res.body.data[0]).toEqual(expect.objectContaining({
      fileSize: 0,
      generatedAt,
      createdAt: generatedAt,
    }));
  });

  it('returns no reports for a non-admin with no assigned facilities', async () => {
    mockGetAccessibleFacilityIds.mockResolvedValue([]);
    const handler = getHandler('get', '/');
    const req = createMockReq({ user: createMockUser({ role: UserRole.VIEWER }) });
    const res = createResponse();

    await handler(req, res);

    expect(db.report.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyId: 'company-1', id: { in: [] } },
    }));
  });

  it.each([
    ['get', '/:id', { id: 'report-1' }, {}, 403, 'FACILITY_SCOPE_REQUIRED'],
    ['get', '/:id/export/:format', { id: 'report-1', format: 'json' }, {}, 403, 'FACILITY_SCOPE_REQUIRED'],
    ['get', '/:id', { id: 'report-1' }, { facility: 'facility-a' }, 422, 'REPORT_DATA_INVALID'],
    [
      'get',
      '/:id/export/:format',
      { id: 'report-1', format: 'json' },
      { facility: 'facility-a' },
      422,
      'REPORT_DATA_INVALID',
    ],
  ])('rejects a saved report with missing or legacy scope on %s %s', async (
    method,
    path,
    params,
    storedFilters,
    expectedStatus,
    expectedCode,
  ) => {
    db.report.findFirst.mockResolvedValue(savedReport({ filters: storedFilters }));
    const handler = getHandler(method, path);
    const req = createMockReq({
      user: createMockUser({ role: UserRole.MANAGER }),
      params,
    });
    const res = createResponse();

    await handler(req, res);

    expect(res.statusCode).toBe(expectedStatus);
    expect(res.body.error.code).toBe(expectedCode);
    expect(mockGenerateReport).not.toHaveBeenCalled();
  });

  it.each([
    ['get', '/:id', { id: 'report-1' }],
    ['get', '/:id/export/:format', { id: 'report-1', format: 'json' }],
  ])('re-checks current assignment before %s %s', async (method, path, params) => {
    db.report.findFirst.mockResolvedValue(savedReport());
    mockAssertEntityFacilityAccess.mockRejectedValueOnce(
      new FacilityScopeError(403, 'FACILITY_ACCESS_DENIED', 'No access to this facility'),
    );
    const handler = getHandler(method, path);
    const req = createMockReq({
      user: createMockUser({ role: UserRole.MANAGER }),
      params,
    });
    const res = createResponse();

    await handler(req, res);

    expect(mockAssertEntityFacilityAccess).toHaveBeenCalledWith(db, req.user, 'facility-a');
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FACILITY_ACCESS_DENIED');
    expect(mockGenerateReport).not.toHaveBeenCalled();
  });

  it('fails closed when an assigned saved-report facility is now inactive', async () => {
    db.report.findFirst.mockResolvedValue(savedReport());
    mockAssertEntityFacilityAccess.mockRejectedValueOnce(
      new FacilityScopeError(403, 'FACILITY_ACCESS_DENIED', 'No access to this facility'),
    );
    const handler = getHandler('get', '/:id');
    const req = createMockReq({
      user: createMockUser({ role: UserRole.MANAGER }),
      params: { id: 'report-1' },
    });
    const res = createResponse();

    await handler(req, res);

    expect(mockAssertEntityFacilityAccess).toHaveBeenCalledWith(db, req.user, 'facility-a');
    expect(res.statusCode).toBe(403);
    expect(res.body.error.code).toBe('FACILITY_ACCESS_DENIED');
    expect(mockGenerateReport).not.toHaveBeenCalled();
  });

  it('regenerates an assigned-facility saved report with tenant-controlled filters', async () => {
    const persistedFilters = {
      companyId: 'company-1',
      facilityId: 'facility-a',
      dateFrom: '2026-07-01T00:00:00.000Z',
    };
    db.report.findFirst.mockResolvedValue(savedReport({ filters: persistedFilters }));
    const handler = getHandler('get', '/:id');
    const req = createMockReq({
      user: createMockUser({ role: UserRole.VIEWER }),
      params: { id: 'report-1' },
    });
    const res = createResponse();

    await handler(req, res);

    expect(mockGenerateReport).toHaveBeenCalledWith('WO_SUMMARY', expect.objectContaining({
      companyId: 'company-1',
      facilityId: 'facility-a',
      dateFrom: new Date('2026-07-01T00:00:00.000Z'),
    }));
    expect(persistedFilters.companyId).toBe('company-1');
    expect(res.body.data.metrics).toHaveLength(2);
    expect(res.body.data.rows).toEqual([{ name: 'Tech One', assigned: 2 }]);
  });

  it('re-resolves current actor scope before regenerating a saved inventory report', async () => {
    db.report.findFirst.mockResolvedValue(savedReport({ reportType: 'INVENTORY_STATUS' }));
    const handler = getHandler('get', '/:id');
    const req = createMockReq({
      user: createMockUser({ role: UserRole.VIEWER }),
      params: { id: 'report-1' },
    });
    const res = createResponse();

    await handler(req, res);

    expect(mockResolveInventoryReaderScope).toHaveBeenCalledWith(db, req.user, 'facility-a');
    expect(mockGenerateReport).toHaveBeenCalledWith(
      'INVENTORY_STATUS',
      expect.objectContaining({ facilityId: 'facility-a' }),
      { inventoryScope: { companyId: 'company-1', facilityIds: ['facility-a'] } },
    );
    expect(res.statusCode).toBe(200);
  });

  it('rejects a saved report whose legacy filter is unsupported by its report type', async () => {
    db.report.findFirst.mockResolvedValue(savedReport({
      reportType: 'MAINTENANCE_COST',
      filters: { facilityId: 'facility-a', technicianId: 'technician-1' },
    }));
    const handler = getHandler('get', '/:id');
    const req = createMockReq({
      user: createMockUser({ role: UserRole.VIEWER }),
      params: { id: 'report-1' },
    });
    const res = createResponse();

    await handler(req, res);

    expect(res.statusCode).toBe(422);
    expect(res.body.error).toEqual({
      code: 'REPORT_DATA_INVALID',
      message: 'The saved report filters are invalid: technicianId is not supported for MAINTENANCE_COST',
    });
    expect(mockGenerateReport).not.toHaveBeenCalled();
  });

  it('rejects corrupt saved filters carrying another tenant id', async () => {
    db.report.findFirst.mockResolvedValue(savedReport({
      filters: { companyId: 'company-2', facilityId: 'facility-a' },
    }));
    const handler = getHandler('get', '/:id');
    const req = createMockReq({
      user: createMockUser(),
      params: { id: 'report-1' },
    });
    const res = createResponse();

    await handler(req, res);

    expect(res.statusCode).toBe(422);
    expect(res.body.error).toEqual({
      code: 'REPORT_DATA_INVALID',
      message: 'The saved report filters are invalid: Stored companyId does not match the report tenant',
    });
    expect(mockGenerateReport).not.toHaveBeenCalled();
  });

  it('returns structured errors for corrupt saved filters and invalid export formats', async () => {
    db.report.findFirst.mockResolvedValue(savedReport({ filters: [] }));
    const getHandlerFn = getHandler('get', '/:id');
    const getReq = createMockReq({ user: createMockUser(), params: { id: 'report-1' } });
    const getRes = createResponse();

    await getHandlerFn(getReq, getRes);

    expect(getRes.statusCode).toBe(422);
    expect(getRes.body.error.code).toBe('REPORT_DATA_INVALID');

    const exportHandler = getHandler('get', '/:id/export/:format');
    const exportReq = createMockReq({
      user: createMockUser(),
      params: { id: 'report-1', format: 'xlsx' },
    });
    const exportRes = createResponse();

    await exportHandler(exportReq, exportRes);

    expect(exportRes.statusCode).toBe(400);
    expect(exportRes.body).toEqual({
      error: {
        code: 'INVALID_EXPORT_FORMAT',
        message: 'Supported formats: csv, json, pdf',
      },
    });
  });

  it('uses the API error contract when listing fails', async () => {
    db.report.findMany.mockRejectedValue(new Error('database unavailable'));
    const handler = getHandler('get', '/');
    const req = createMockReq({ user: createMockUser() });
    const res = createResponse();

    await handler(req, res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({
      error: { code: 'REPORT_LIST_FAILED', message: 'Failed to list reports' },
    });
  });

  it('returns 413 for a bounded export rejection without leaking worker details', async () => {
    db.report.findFirst.mockResolvedValue(savedReport());
    mockExportToCSV.mockImplementationOnce(() => {
      throw new ReportExportLimitError('internal size detail');
    });
    const handler = getHandler('get', '/:id/export/:format');
    const req = createMockReq({
      user: createMockUser({ role: UserRole.VIEWER }),
      params: { id: 'report-1', format: 'csv' },
    });
    const res = createResponse();

    await handler(req, res);

    expect(res.statusCode).toBe(413);
    expect(res.body).toEqual({
      error: {
        code: 'REPORT_EXPORT_TOO_LARGE',
        message: 'Report export exceeds the supported size boundary',
      },
    });
    expect(JSON.stringify(res.body)).not.toContain('internal size detail');
  });

  it('records who exported which saved report, and nothing when the export fails', async () => {
    mockActivityLogCreate.mockResolvedValue({});
    db.report.findFirst.mockResolvedValue(savedReport());
    const handler = getHandler('get', '/:id/export/:format');
    const req = createMockReq({
      user: createMockUser({ role: UserRole.VIEWER }),
      params: { id: 'report-1', format: 'csv' },
    });
    const res = createResponse();
    res.setHeader = vi.fn();

    await handler(req, res);

    expect(res.statusCode).toBe(200);
    expect(mockActivityLogCreate).toHaveBeenCalledOnce();
    expect(mockActivityLogCreate.mock.calls[0][0].data).toMatchObject({
      action: 'DOWNLOAD',
      eventCode: 'DATA_EXPORTED',
      category: 'REPORT',
      entityType: 'Report',
      entityId: 'report-1',
      companyId: 'company-1',
      outcome: 'SUCCESS',
      metadata: expect.objectContaining({ format: 'csv', reportType: 'WO_SUMMARY' }),
    });

    mockActivityLogCreate.mockClear();
    mockExportToCSV.mockImplementationOnce(() => {
      throw new ReportExportLimitError('too large');
    });
    await handler(req, createResponse());
    expect(mockActivityLogCreate).not.toHaveBeenCalled();
  });

  it('returns 503 with Retry-After when the PDF browser pool is saturated', async () => {
    db.report.findFirst.mockResolvedValue(savedReport());
    mockExportToPDF.mockRejectedValueOnce(new (PdfCapacityError as new () => Error)());
    const handler = getHandler('get', '/:id/export/:format');
    const req = createMockReq({
      user: createMockUser({ role: UserRole.VIEWER }),
      params: { id: 'report-1', format: 'pdf' },
    });
    const res = createResponse();
    res.setHeader = vi.fn();

    await handler(req, res);

    expect(res.statusCode).toBe(503);
    expect(res.body.error.code).toBe('PDF_CAPACITY_EXCEEDED');
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '5');
  });
});
