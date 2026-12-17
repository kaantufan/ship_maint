import { Prisma, UserRole } from '@prisma/client';
import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware';
import { requireRole } from '../middleware/requireRole';
import { getTenantPrisma } from '../config/tenantPrisma';
import { generateReport, ReportType, ReportFilters } from '../services/reporting/reportEngine';
import {
  FacilityScopeError,
  assertEntityFacilityAccess,
  getAccessibleFacilityIds,
  resolveInventoryReaderScope,
  type InventoryReaderScope,
} from '../services/facilityScopeService';
import {
  ReportExportLimitError,
  exportToCSV,
  exportToJSON,
  exportToPDF,
} from '../services/reporting/reportExporter';
import { PdfCapacityError } from '../services/reporting/pdfGenerator';
import logger from '../config/logger';
import { setActivityContext, writeActivityEvent } from '../services/activityEventService';
import { parsePositiveInteger } from '../utils/queryParams';

const router = Router();

const VALID_REPORT_TYPES: readonly ReportType[] = [
  'WO_SUMMARY',
  'MAINTENANCE_COST',
  'INVENTORY_STATUS',
  'SLA_PERFORMANCE',
  'EQUIPMENT_HEALTH',
];

const VALID_EXPORT_FORMATS = ['csv', 'json', 'pdf'] as const;
type ExportFormat = typeof VALID_EXPORT_FORMATS[number];
type AuthenticatedUser = NonNullable<Request['user']>;

type FilterParseResult =
  | { ok: true; filters: ReportFilters }
  | { ok: false; message: string };

type ScopeCheckResult =
  | { ok: true; inventoryScope?: InventoryReaderScope }
  | { ok: false; status: number; code: string; message: string };

type SavedReportResolution =
  | {
    ok: true;
    report: {
      id: string;
      reportType: string;
      title: string;
      generatedAt: Date;
      filters: Prisma.JsonValue | null;
    };
    reportType: ReportType;
    filters: ReportFilters;
    inventoryScope?: InventoryReaderScope;
  }
  | { ok: false; status: number; code: string; message: string };

function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
): Response {
  return res.status(status).json({ error: { code, message } });
}

function isAdminRole(role: UserRole): boolean {
  return role === UserRole.ADMIN || role === UserRole.SUPER_ADMIN;
}

function isReportType(value: unknown): value is ReportType {
  return typeof value === 'string' && VALID_REPORT_TYPES.includes(value as ReportType);
}

function isExportFormat(value: string): value is ExportFormat {
  return VALID_EXPORT_FORMATS.includes(value as ExportFormat);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function parseOptionalString(
  raw: Record<string, unknown>,
  key: 'facilityId' | 'equipmentType' | 'technicianId',
): { ok: true; value?: string } | { ok: false; message: string } {
  const value = raw[key];
  if (value === undefined || value === null || value === '') return { ok: true };
  if (typeof value !== 'string' || !value.trim() || value.length > 255) {
    return { ok: false, message: `${key} must be a non-empty string` };
  }
  return { ok: true, value: value.trim() };
}

function parseOptionalDate(
  raw: Record<string, unknown>,
  key: 'dateFrom' | 'dateTo',
): { ok: true; value?: Date } | { ok: false; message: string } {
  const value = raw[key];
  if (value === undefined || value === null || value === '') return { ok: true };
  if (typeof value !== 'string' && !(value instanceof Date)) {
    return { ok: false, message: `${key} must be an ISO date string` };
  }

  let parsed: Date;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    parsed = new Date(`${value}T00:00:00.000Z`);
    if (parsed.toISOString().slice(0, 10) !== value) {
      return { ok: false, message: `${key} must be a valid date` };
    }
    // HTML date inputs represent an inclusive reporting range. Without this,
    // a dateTo such as 2026-07-11 would exclude the entire day after midnight.
    if (key === 'dateTo') parsed.setUTCHours(23, 59, 59, 999);
  } else {
    parsed = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  }
  if (!Number.isFinite(parsed.getTime())) {
    return { ok: false, message: `${key} must be a valid date` };
  }
  return { ok: true, value: parsed };
}

function parseReportFilters(
  rawValue: unknown,
  companyId: string,
  allowStoredCompanyId = false,
): FilterParseResult {
  if (rawValue !== undefined && rawValue !== null && !isPlainObject(rawValue)) {
    return { ok: false, message: 'filters must be an object' };
  }
  const raw = isPlainObject(rawValue) ? rawValue : {};
  const allowedKeys = new Set([
    'facilityId',
    'dateFrom',
    'dateTo',
    'equipmentType',
    'technicianId',
    ...(allowStoredCompanyId ? ['companyId'] : []),
  ]);
  const unsupportedKeys = Object.keys(raw).filter((key) => !allowedKeys.has(key));
  if (unsupportedKeys.length > 0) {
    return { ok: false, message: `Unsupported filter keys: ${unsupportedKeys.join(', ')}` };
  }
  if (
    allowStoredCompanyId
    && raw.companyId !== undefined
    && raw.companyId !== companyId
  ) {
    return { ok: false, message: 'Stored companyId does not match the report tenant' };
  }

  const facilityId = parseOptionalString(raw, 'facilityId');
  if (!facilityId.ok) return facilityId;
  const equipmentType = parseOptionalString(raw, 'equipmentType');
  if (!equipmentType.ok) return equipmentType;
  const technicianId = parseOptionalString(raw, 'technicianId');
  if (!technicianId.ok) return technicianId;
  const dateFrom = parseOptionalDate(raw, 'dateFrom');
  if (!dateFrom.ok) return dateFrom;
  const dateTo = parseOptionalDate(raw, 'dateTo');
  if (!dateTo.ok) return dateTo;

  if (dateFrom.value && dateTo.value && dateFrom.value > dateTo.value) {
    return { ok: false, message: 'dateFrom must be before or equal to dateTo' };
  }

  return {
    ok: true,
    filters: {
      companyId,
      facilityId: facilityId.value,
      dateFrom: dateFrom.value,
      dateTo: dateTo.value,
      equipmentType: equipmentType.value,
      technicianId: technicianId.value,
    },
  };
}

function serializeReportFilters(filters: ReportFilters): Prisma.InputJsonObject {
  return {
    ...(filters.facilityId ? { facilityId: filters.facilityId } : {}),
    ...(filters.dateFrom ? { dateFrom: filters.dateFrom.toISOString() } : {}),
    ...(filters.dateTo ? { dateTo: filters.dateTo.toISOString() } : {}),
    ...(filters.equipmentType ? { equipmentType: filters.equipmentType } : {}),
    ...(filters.technicianId ? { technicianId: filters.technicianId } : {}),
  };
}

function buildPresentationAliases(result: Awaited<ReturnType<typeof generateReport>>): {
  metrics: Array<{ label: string; value: string | number }>;
  rows: Array<Record<string, unknown>>;
  columns: string[];
} {
  const metrics = Object.entries(result.summary)
    .filter((entry): entry is [string, string | number] => (
      typeof entry[1] === 'string' || typeof entry[1] === 'number'
    ))
    .map(([label, value]) => ({ label, value }));

  const reportData = isPlainObject(result.data) ? result.data : {};
  const arrayCandidates = Object.values(reportData).filter(Array.isArray);
  const selectedArray = arrayCandidates.find((candidate) => candidate.length > 0)
    ?? arrayCandidates[0];

  let rows = (selectedArray ?? []).filter(isPlainObject);
  if (rows.length === 0) {
    const groupedData = Object.values(reportData).find((value) => (
      isPlainObject(value) && Object.keys(value).length > 0
    ));
    if (isPlainObject(groupedData)) {
      rows = Object.entries(groupedData).map(([category, value]) => ({ category, value }));
    }
  }

  const columns = Array.from(new Set(rows.flatMap((row) => Object.keys(row))));
  return { metrics, rows, columns };
}

function generateScopedReport(
  reportType: ReportType,
  filters: ReportFilters,
  inventoryScope?: InventoryReaderScope,
) {
  return inventoryScope
    ? generateReport(reportType, filters, { inventoryScope })
    : generateReport(reportType, filters);
}

function getUnsupportedFilterMessage(
  reportType: ReportType,
  filters: ReportFilters,
): string | null {
  if (filters.equipmentType) {
    return 'equipmentType is not supported because equipment has no type field';
  }
  if (filters.technicianId && reportType !== 'WO_SUMMARY') {
    return `technicianId is not supported for ${reportType}`;
  }
  return null;
}

async function checkReportScope(
  user: AuthenticatedUser,
  reportType: ReportType,
  filters: ReportFilters,
  savedReport: boolean,
): Promise<ScopeCheckResult> {
  if (reportType === 'INVENTORY_STATUS') {
    try {
      const db = getTenantPrisma(user.companyId);
      const inventoryScope = await resolveInventoryReaderScope(db, user, filters.facilityId);
      return { ok: true, inventoryScope };
    } catch (error) {
      if (!(error instanceof FacilityScopeError)) throw error;
      return {
        ok: false,
        status: error.status,
        code: error.code,
        message: error.message,
      };
    }
  }

  if (!filters.facilityId && !isAdminRole(user.role)) {
    return {
      ok: false,
      status: savedReport ? 403 : 400,
      code: 'FACILITY_SCOPE_REQUIRED',
      message: 'A facilityId is required for non-administrator reports',
    };
  }

  if (filters.facilityId) {
    try {
      await assertEntityFacilityAccess(getTenantPrisma(user.companyId), user, filters.facilityId);
    } catch (error) {
      if (!(error instanceof FacilityScopeError)) throw error;
      return {
        ok: false,
        status: error.status,
        code: error.code,
        message: error.message,
      };
    }
  }

  return { ok: true };
}

async function resolveSavedReport(
  user: AuthenticatedUser,
  reportId: string,
): Promise<SavedReportResolution> {
  const report = await getTenantPrisma(user.companyId).report.findFirst({
    where: { id: reportId, companyId: user.companyId },
    select: {
      id: true,
      reportType: true,
      title: true,
      generatedAt: true,
      filters: true,
    },
  });

  if (!report) {
    return { ok: false, status: 404, code: 'REPORT_NOT_FOUND', message: 'Report not found' };
  }
  if (!isReportType(report.reportType)) {
    return {
      ok: false,
      status: 422,
      code: 'REPORT_DATA_INVALID',
      message: 'The saved report has an unsupported report type',
    };
  }

  const parsed = parseReportFilters(report.filters, user.companyId, true);
  if (!parsed.ok) {
    return {
      ok: false,
      status: 422,
      code: 'REPORT_DATA_INVALID',
      message: `The saved report filters are invalid: ${parsed.message}`,
    };
  }

  const scope = await checkReportScope(user, report.reportType, parsed.filters, true);
  if (!scope.ok) return scope;

  const unsupportedFilter = getUnsupportedFilterMessage(report.reportType, parsed.filters);
  if (unsupportedFilter) {
    return {
      ok: false,
      status: 422,
      code: 'REPORT_DATA_INVALID',
      message: `The saved report filters are invalid: ${unsupportedFilter}`,
    };
  }

  return {
    ok: true,
    report,
    reportType: report.reportType,
    filters: parsed.filters,
    inventoryScope: scope.inventoryScope,
  };
}

// ─── List saved reports ─────────────────────────────────────────────────
router.get('/', authenticate, requireRole('VIEWER'), async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const page = parsePositiveInteger(req.query.page, 1, 1_000_000);
    const take = parsePositiveInteger(req.query.limit, 20, 100);
    const skip = (page - 1) * take;
    const db = getTenantPrisma(user.companyId);

    let where: Prisma.ReportWhereInput = { companyId: user.companyId };
    if (!isAdminRole(user.role)) {
      const facilityIds = await getAccessibleFacilityIds(db, user) ?? [];
      where = facilityIds.length === 0
        ? { companyId: user.companyId, id: { in: [] } }
        : {
          companyId: user.companyId,
          reportType: { not: 'INVENTORY_STATUS' },
          OR: facilityIds.map((facilityId) => ({
            filters: { path: ['facilityId'], equals: facilityId },
          })),
        };
    }

    const [reports, total] = await Promise.all([
      db.report.findMany({
        where,
        select: {
          id: true,
          reportType: true,
          title: true,
          format: true,
          fileSize: true,
          generatedAt: true,
          expiresAt: true,
        },
        orderBy: { generatedAt: 'desc' },
        skip,
        take,
      }),
      db.report.count({ where }),
    ]);

    res.json({
      success: true,
      data: reports.map((report) => ({
        ...report,
        fileSize: report.fileSize ?? 0,
        // The frontend historically consumed createdAt while the Report model
        // calls the field generatedAt. Keep both during contract convergence.
        createdAt: report.generatedAt,
      })),
      pagination: { page, limit: take, total },
    });
  } catch (error) {
    logger.error('Failed to list reports', { error });
    sendError(res, 500, 'REPORT_LIST_FAILED', 'Failed to list reports');
  }
});

// ─── Generate a report ──────────────────────────────────────────────────
router.post('/generate', authenticate, requireRole('MANAGER'), async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const { reportType, filters: rawFilters } = isPlainObject(req.body) ? req.body : {};

    if (!isReportType(reportType)) {
      return sendError(
        res,
        400,
        'INVALID_REPORT_TYPE',
        `Invalid reportType. Must be one of: ${VALID_REPORT_TYPES.join(', ')}`,
      );
    }

    const parsed = parseReportFilters(rawFilters, user.companyId);
    if (!parsed.ok) {
      return sendError(res, 400, 'INVALID_REPORT_FILTERS', parsed.message);
    }

    const scope = await checkReportScope(user, reportType, parsed.filters, false);
    if (!scope.ok) {
      return sendError(res, scope.status, scope.code, scope.message);
    }

    const unsupportedFilter = getUnsupportedFilterMessage(reportType, parsed.filters);
    if (unsupportedFilter) {
      return sendError(res, 400, 'INVALID_REPORT_FILTERS', unsupportedFilter);
    }

    const result = await generateScopedReport(reportType, parsed.filters, scope.inventoryScope);
    const presentation = buildPresentationAliases(result);
    const savedReport = await getTenantPrisma(user.companyId).report.create({
      data: {
        reportType,
        title: result.title,
        format: 'json',
        filters: serializeReportFilters(parsed.filters),
        generatedById: user.id,
        companyId: user.companyId,
      },
      select: { id: true },
    });

    res.json({
      success: true,
      data: {
        id: savedReport.id,
        reportType: result.reportType,
        title: result.title,
        generatedAt: result.generatedAt,
        filters: result.filters,
        summary: result.summary,
        reportData: result.data,
        ...presentation,
      },
    });
  } catch (error) {
    logger.error('Failed to generate report', { error });
    sendError(res, 500, 'REPORT_GENERATION_FAILED', 'Failed to generate report');
  }
});

// ─── Get a saved report ─────────────────────────────────────────────────
router.get('/:id', authenticate, requireRole('VIEWER'), async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const resolved = await resolveSavedReport(user, req.params.id);
    if (!resolved.ok) {
      return sendError(res, resolved.status, resolved.code, resolved.message);
    }

    const result = await generateScopedReport(
      resolved.reportType,
      resolved.filters,
      resolved.inventoryScope,
    );
    const presentation = buildPresentationAliases(result);
    res.json({
      success: true,
      data: {
        id: resolved.report.id,
        reportType: resolved.reportType,
        title: resolved.report.title,
        generatedAt: resolved.report.generatedAt,
        filters: result.filters,
        summary: result.summary,
        reportData: result.data,
        ...presentation,
      },
    });
  } catch (error) {
    logger.error('Failed to get report', { error });
    sendError(res, 500, 'REPORT_RETRIEVAL_FAILED', 'Failed to get report');
  }
});

// ─── Export a report ────────────────────────────────────────────────────
router.get('/:id/export/:format', authenticate, requireRole('VIEWER'), async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const { format } = req.params;

    if (!isExportFormat(format)) {
      return sendError(
        res,
        400,
        'INVALID_EXPORT_FORMAT',
        `Supported formats: ${VALID_EXPORT_FORMATS.join(', ')}`,
      );
    }

    const resolved = await resolveSavedReport(user, req.params.id);
    if (!resolved.ok) {
      return sendError(res, resolved.status, resolved.code, resolved.message);
    }

    const result = await generateScopedReport(
      resolved.reportType,
      resolved.filters,
      resolved.inventoryScope,
    );
    const filenameBase = `${resolved.reportType}_${new Date().toISOString().slice(0, 10)}`;
    // GET is outside the audit middleware, so the export row is written here, once the file exists.
    const recordExport = () => {
      setActivityContext(req, {
        eventCode: 'DATA_EXPORTED', category: 'REPORT', entityType: 'Report', entityId: req.params.id,
        safeMetadata: { format, reportType: resolved.reportType },
      });
      void writeActivityEvent(req, 'SUCCESS');
    };

    if (format === 'csv') {
      const csv = exportToCSV(result);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.csv"`);
      recordExport();
      return res.send(csv);
    }

    if (format === 'pdf') {
      const pdfBuffer = await exportToPDF(result, {
        headerText: `${result.title} - ${new Date().toLocaleDateString('tr-TR')}`,
        format: 'A4',
      });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.pdf"`);
      recordExport();
      return res.send(pdfBuffer);
    }

    const json = exportToJSON(result);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.json"`);
    recordExport();
    return res.send(json);
  } catch (error) {
    if (error instanceof PdfCapacityError) {
      res.setHeader('Retry-After', '5');
      return sendError(res, 503, error.code, error.message);
    }
    if (error instanceof ReportExportLimitError) {
      return sendError(
        res,
        413,
        error.code,
        'Report export exceeds the supported size boundary',
      );
    }
    logger.error('Failed to export report', { error });
    return sendError(res, 500, 'REPORT_EXPORT_FAILED', 'Failed to export report');
  }
});

// ─── Delete a report ────────────────────────────────────────────────────
router.delete('/:id', authenticate, requireRole('ADMIN'), async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const db = getTenantPrisma(user.companyId);
    const report = await db.report.findFirst({
      where: { id: req.params.id, companyId: user.companyId },
      select: { id: true },
    });

    if (!report) {
      return sendError(res, 404, 'REPORT_NOT_FOUND', 'Report not found');
    }

    await db.report.delete({ where: { id: report.id } });
    return res.json({ success: true, message: 'Report deleted' });
  } catch (error) {
    logger.error('Failed to delete report', { error });
    return sendError(res, 500, 'REPORT_DELETE_FAILED', 'Failed to delete report');
  }
});

export default router;
