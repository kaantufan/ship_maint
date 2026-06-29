import { Router, Request, Response } from 'express';
import { authenticate } from '../middleware';
import { requireRole } from '../middleware/requireRole';
import { assertFacilityAccess } from '../middleware/facilityAccess';
import { getTenantPrisma } from '../config/tenantPrisma';
import { generateReport, ReportType, ReportFilters } from '../services/reporting/reportEngine';
import { exportToCSV, exportToJSON, exportToPDF } from '../services/reporting/reportExporter';
import logger from '../config/logger';

const router = Router();

const VALID_REPORT_TYPES: ReportType[] = ['WO_SUMMARY', 'MAINTENANCE_COST', 'INVENTORY_STATUS', 'SLA_PERFORMANCE', 'EQUIPMENT_HEALTH'];

// ─── List saved reports ─────────────────────────────────────────────────
router.get('/', authenticate, requireRole('VIEWER'), async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const { page = '1', limit = '20' } = req.query;
    const take = Math.min(Number(limit) || 20, 100);
    const skip = (Math.max(Number(page) || 1, 1) - 1) * take;
    const where = { companyId: user.companyId };

    const [reports, total] = await Promise.all([
      getTenantPrisma(user.companyId).report.findMany({
        where,
        orderBy: { generatedAt: 'desc' },
        skip,
        take}),
      getTenantPrisma(user.companyId).report.count({ where }),
    ]);

    res.json({ success: true, data: reports, pagination: { page: Number(page) || 1, limit: take, total } });
  } catch (error) {
    logger.error('Failed to list reports', { error });
    res.status(500).json({ success: false, error: 'Failed to list reports' });
  }
});

// ─── Generate a report ──────────────────────────────────────────────────
router.post('/generate', authenticate, requireRole('MANAGER'), async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const { reportType, filters: rawFilters } = req.body;

    if (!reportType || !VALID_REPORT_TYPES.includes(reportType)) {
      return res.status(400).json({ success: false, error: `Invalid reportType. Must be one of: ${VALID_REPORT_TYPES.join(', ')}` });
    }

    const filters: ReportFilters = {
      companyId: user.companyId,
      facilityId: rawFilters?.facilityId,
      dateFrom: rawFilters?.dateFrom ? new Date(rawFilters.dateFrom) : undefined,
      dateTo: rawFilters?.dateTo ? new Date(rawFilters.dateTo) : undefined,
      equipmentType: rawFilters?.equipmentType,
      technicianId: rawFilters?.technicianId};

    // H3 fix — facility isolation: a non-admin (e.g. MANAGER) may only generate a
    // report for a facility they are assigned to. No facilityId = company-wide,
    // which the report engine already scopes to the caller's companyId.
    if (filters.facilityId && !(await assertFacilityAccess(user, filters.facilityId))) {
      return res.status(403).json({ success: false, error: 'No access to this facility' });
    }

    const result = await generateReport(reportType, filters);

    // Save report metadata
    const savedReport = await getTenantPrisma(user.companyId).report.create({
      data: {
        reportType,
        title: result.title,
        format: 'json',
        filters: filters as any,
        generatedById: user.id,
        companyId: user.companyId}});

    res.json({
      success: true,
      data: {
        id: savedReport.id,
        reportType: result.reportType,
        title: result.title,
        generatedAt: result.generatedAt,
        filters: result.filters,
        summary: result.summary,
        reportData: result.data}});
  } catch (error) {
    logger.error('Failed to generate report', { error });
    res.status(500).json({ success: false, error: 'Failed to generate report' });
  }
});

// ─── Get a saved report ─────────────────────────────────────────────────
router.get('/:id', authenticate, async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const report = await getTenantPrisma(user.companyId).report.findFirst({
      where: { id: req.params.id, companyId: user.companyId }});

    if (!report) {
      return res.status(404).json({ success: false, error: 'Report not found' });
    }

    // Re-generate report data from saved filters
    const filters = report.filters as any as ReportFilters;
    filters.companyId = user.companyId;
    if (filters.dateFrom) filters.dateFrom = new Date(filters.dateFrom as any);
    if (filters.dateTo) filters.dateTo = new Date(filters.dateTo as any);

    // H3 fix — re-generating a saved report must also enforce facility access for non-admins.
    if (filters.facilityId && !(await assertFacilityAccess(user, filters.facilityId))) {
      return res.status(403).json({ success: false, error: 'No access to this facility' });
    }

    const result = await generateReport(report.reportType as ReportType, filters);

    res.json({
      success: true,
      data: {
        id: report.id,
        reportType: report.reportType,
        title: report.title,
        generatedAt: report.generatedAt,
        filters: result.filters,
        summary: result.summary,
        reportData: result.data}});
  } catch (error) {
    logger.error('Failed to get report', { error });
    res.status(500).json({ success: false, error: 'Failed to get report' });
  }
});

// ─── Export a report ────────────────────────────────────────────────────
router.get('/:id/export/:format', authenticate, async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const { format } = req.params;

    if (!['csv', 'json', 'pdf'].includes(format)) {
      return res.status(400).json({ success: false, error: 'Supported formats: csv, json, pdf' });
    }

    const report = await getTenantPrisma(user.companyId).report.findFirst({
      where: { id: req.params.id, companyId: user.companyId }});

    if (!report) {
      return res.status(404).json({ success: false, error: 'Report not found' });
    }

    const filters = report.filters as any as ReportFilters;
    filters.companyId = user.companyId;
    if (filters.dateFrom) filters.dateFrom = new Date(filters.dateFrom as any);
    if (filters.dateTo) filters.dateTo = new Date(filters.dateTo as any);

    // H3 fix — re-generating a saved report must also enforce facility access for non-admins.
    if (filters.facilityId && !(await assertFacilityAccess(user, filters.facilityId))) {
      return res.status(403).json({ success: false, error: 'No access to this facility' });
    }

    const result = await generateReport(report.reportType as ReportType, filters);
    const filenameBase = `${report.reportType}_${new Date().toISOString().slice(0, 10)}`;

    if (format === 'csv') {
      const csv = exportToCSV(result);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.csv"`);
      return res.send(csv);
    }

    if (format === 'pdf') {
      const pdfBuffer = await exportToPDF(result, {
        headerText: `${result.title} - ${new Date().toLocaleDateString('tr-TR')}`,
        format: 'A4'});
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.pdf"`);
      return res.send(pdfBuffer);
    }

    const json = exportToJSON(result);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.json"`);
    return res.send(json);
  } catch (error) {
    logger.error('Failed to export report', { error });
    res.status(500).json({ success: false, error: 'Failed to export report' });
  }
});

// ─── Delete a report ────────────────────────────────────────────────────
router.delete('/:id', authenticate, requireRole('ADMIN'), async (req: Request, res: Response) => {
  try {
    const user = req.user!;

    const report = await getTenantPrisma(user.companyId).report.findFirst({
      where: { id: req.params.id, companyId: user.companyId }});

    if (!report) {
      return res.status(404).json({ success: false, error: 'Report not found' });
    }

    await getTenantPrisma(user.companyId).report.delete({ where: { id: report.id } });

    res.json({ success: true, message: 'Report deleted' });
  } catch (error) {
    logger.error('Failed to delete report', { error });
    res.status(500).json({ success: false, error: 'Failed to delete report' });
  }
});

export default router;
