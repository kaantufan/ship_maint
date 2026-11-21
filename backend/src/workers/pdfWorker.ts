import { Worker, Job } from 'bullmq';
import { Prisma, UserRole } from '@prisma/client';
import { queueConnection, PDFJobData, QUEUE_NAMES } from '../queues';
import { generatePDF, buildReportHtml, PDFOptions } from '../services/reporting/pdfGenerator';
import { getTenantPrisma } from '../config/tenantPrisma';
import { getStorageService } from '../services/storageService';
import logger from '../config/logger';
import { getWorkerConcurrency } from './workerConfig';
import {
    assertEntityFacilityAccess,
    FacilityScopeError,
    isTenantAdmin,
    resolveInventoryReaderScope,
    type InventoryReaderScope,
} from '../services/facilityScopeService';
import { isRoleAtLeast } from '../config/rbac';
import { decimalReadToPrisma, decimalToString } from '../lib/decimalString';
import {
    reserveTemporaryStorageUploadForWrite,
    writeReservedStorageUpload,
} from '../services/storageDeletionOutboxService';

// Worker configuration
const WORKER_CONFIG = {
    concurrency: getWorkerConcurrency('pdf'),
    limiter: {
        max: parseInt(process.env.PDF_WORKER_RATE_MAX || '5', 10),
        duration: parseInt(process.env.PDF_WORKER_RATE_DURATION || '60000', 10), // 5 PDFs per minute
    },
};

// Hard resource boundaries. A warning after allocating an oversized buffer is
// not a safety control; the job must fail before storage or signed URL issue.
const LARGE_REPORT_THRESHOLD = 10 * 1024 * 1024;
const MAX_PDF_SOURCE_BYTES = 5 * 1024 * 1024;
const REPORT_SIGNED_URL_TTL_SECONDS = 15 * 60;
const REPORT_STORAGE_RETENTION_MS = (REPORT_SIGNED_URL_TTL_SECONDS + 60) * 1_000;

function escapeReportHtml(value: unknown): string {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

interface PDFGenerationResult {
    success: boolean;
    fileKey?: string;
    signedUrl?: string;
    signedUrlExpiresAt?: Date;
    fileSize: number;
    pageCount?: number;
    generatedAt: Date;
    processingTimeMs: number;
    error?: string;
}

/**
 * Generate HTML content based on report type
 */
async function generateReportContent(
    jobData: PDFJobData,
    db: ReturnType<typeof getTenantPrisma>,
    inventoryScope?: InventoryReaderScope,
): Promise<string> {
    const { reportType } = jobData;

    switch (reportType) {
        case 'work-order': {
            return generateWorkOrderReport(jobData, db);
        }

        case 'maintenance': {
            return generateMaintenanceReport(jobData, db);
        }

        case 'inventory': {
            if (!inventoryScope) throw new Error('Inventory reader scope is required');
            return generateInventoryReport(jobData, db, inventoryScope);
        }

        case 'custom': {
            // Use provided HTML content
            return jobData.htmlContent || '<p>No content provided</p>';
        }

        default:
            throw new Error(`Unknown report type: ${reportType}`);
    }
}

/**
 * Generate work order report HTML
 */
async function generateWorkOrderReport(
    jobData: PDFJobData,
    db: ReturnType<typeof getTenantPrisma>
): Promise<string> {
    const { companyId, facilityId, filters } = jobData;

    // Build query conditions
    const where: Prisma.WorkOrderWhereInput = {
        companyId,
        deletedAt: null,
        facility: { is: { deletedAt: null, isActive: true } },
    };
    if (facilityId) where.facilityId = facilityId;
    if (filters?.status) where.status = filters.status;
    if (filters?.priority) where.priority = filters.priority;
    if (filters?.dateFrom || filters?.dateTo) {
        where.createdAt = {};
        if (filters.dateFrom) where.createdAt.gte = new Date(filters.dateFrom);
        if (filters.dateTo) where.createdAt.lte = new Date(filters.dateTo);
    }

    // Fetch work orders with related data
    const workOrders = await db.workOrder.findMany({
        where,
        include: {
            part: { select: { name: true, partNumber: true } },
            system: { select: { name: true } },
            facility: { select: { name: true } },
            assignedTo: { select: { id: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 1000, // Limit to prevent memory issues
    });

    // Calculate summary statistics
    const summary = {
        total: workOrders.length,
        completed: workOrders.filter(wo => wo.status === 'COMPLETED').length,
        inProgress: workOrders.filter(wo => wo.status === 'IN_PROGRESS').length,
        open: workOrders.filter(wo => wo.status === 'OPEN').length,
        overdue: workOrders.filter(wo =>
            wo.dueDate && new Date(wo.dueDate) < new Date() && wo.status !== 'COMPLETED'
        ).length,
        totalCost: workOrders.reduce((sum, wo) => sum + (wo.totalCost || 0), 0),
    };

    // Build HTML table
    const rows = workOrders.map(wo => `
        <tr>
            <td>#${escapeReportHtml(wo.workOrderNumber)}</td>
            <td>${escapeReportHtml(wo.title)}</td>
            <td><span class="badge badge-${wo.status.toLowerCase()}">${escapeReportHtml(wo.status)}</span></td>
            <td><span class="badge badge-${wo.priority.toLowerCase()}">${escapeReportHtml(wo.priority)}</span></td>
            <td>${escapeReportHtml(wo.part?.name || 'N/A')}</td>
            <td>${escapeReportHtml(wo.facility?.name || 'N/A')}</td>
            <td>${wo.assignedTo ? 'Assigned' : 'Unassigned'}</td>
            <td>${wo.dueDate ? new Date(wo.dueDate).toLocaleDateString('tr-TR') : 'N/A'}</td>
            <td>${wo.totalCost ? `₺${wo.totalCost.toFixed(2)}` : '-'}</td>
        </tr>
    `).join('');

    const content = `
        <div class="metrics-grid">
            <div class="metric-card">
                <div class="metric-value">${summary.total}</div>
                <div class="metric-label">Toplam İş Emri</div>
            </div>
            <div class="metric-card">
                <div class="metric-value" style="color: #16a34a;">${summary.completed}</div>
                <div class="metric-label">Tamamlanan</div>
            </div>
            <div class="metric-card">
                <div class="metric-value" style="color: #2563eb;">${summary.inProgress}</div>
                <div class="metric-label">Devam Eden</div>
            </div>
            <div class="metric-card">
                <div class="metric-value" style="color: #dc2626;">${summary.overdue}</div>
                <div class="metric-label">Geciken</div>
            </div>
        </div>

        <h3>İş Emirleri Listesi</h3>
        <table>
            <thead>
                <tr>
                    <th>NO</th>
                    <th>BAŞLIK</th>
                    <th>DURUM</th>
                    <th>ÖNCELİK</th>
                    <th>PARÇA</th>
                    <th>FACİLİTE</th>
                    <th>ATANAN</th>
                    <th>SON TARİH</th>
                    <th>MAALİYET</th>
                </tr>
            </thead>
            <tbody>
                ${rows || '<tr><td colspan="9" style="text-align: center;">Kayıt bulunamadı</td></tr>'}
            </tbody>
        </table>

        <div style="margin-top: 20px; padding: 15px; background: #f3f4f6; border-radius: 8px;">
            <strong>Toplam Maliyet:</strong> ₺${summary.totalCost.toFixed(2)}
        </div>
    `;

    return content;
}

/**
 * Generate maintenance report HTML
 */
async function generateMaintenanceReport(
    jobData: PDFJobData,
    db: ReturnType<typeof getTenantPrisma>
): Promise<string> {
    const { companyId, facilityId, filters } = jobData;

    const where: Prisma.MaintenanceRecordWhereInput = {
        companyId,
        part: {
            is: {
                deletedAt: null,
                system: {
                    is: {
                        deletedAt: null,
                        ...(facilityId ? { facilityId } : {}),
                        facility: { is: { deletedAt: null, isActive: true } },
                    },
                },
            },
        },
    };
    if (filters?.status) where.status = filters.status;
    if (filters?.dateFrom || filters?.dateTo) {
        where.performedDate = {};
        if (filters.dateFrom) where.performedDate.gte = new Date(filters.dateFrom);
        if (filters.dateTo) where.performedDate.lte = new Date(filters.dateTo);
    }

    const maintenanceRecords = await db.maintenanceRecord.findMany({
        where,
        include: {
            part: { select: { name: true, partNumber: true } },
            maintenanceType: { select: { name: true } },
        },
        orderBy: { performedDate: 'desc' },
        take: 1000,
    });

    const summary = {
        total: maintenanceRecords.length,
        approved: maintenanceRecords.filter(mr => mr.status === 'APPROVED').length,
        pending: maintenanceRecords.filter(mr => mr.status === 'PENDING').length,
        rejected: maintenanceRecords.filter(mr => mr.status === 'REJECTED').length,
    };

    const rows = maintenanceRecords.map(mr => `
        <tr>
            <td>${escapeReportHtml(mr.part?.name || 'N/A')}</td>
            <td>${escapeReportHtml(mr.part?.partNumber || 'N/A')}</td>
            <td>${escapeReportHtml(mr.maintenanceType?.name || 'N/A')}</td>
            <td><span class="badge badge-${mr.status.toLowerCase()}">${escapeReportHtml(mr.status)}</span></td>
            <td>${new Date(mr.performedDate).toLocaleDateString('tr-TR')}</td>
            <td>${mr.performedById || 'N/A'}</td>
            <td>${mr.runningHoursReading || '-'}</td>
        </tr>
    `).join('');

    const content = `
        <div class="metrics-grid">
            <div class="metric-card">
                <div class="metric-value">${summary.total}</div>
                <div class="metric-label">Toplam Bakım</div>
            </div>
            <div class="metric-card">
                <div class="metric-value" style="color: #16a34a;">${summary.approved}</div>
                <div class="metric-label">Onaylanan</div>
            </div>
            <div class="metric-card">
                <div class="metric-value" style="color: #d97706;">${summary.pending}</div>
                <div class="metric-label">Bekleyen</div>
            </div>
            <div class="metric-card">
                <div class="metric-value" style="color: #dc2626;">${summary.rejected}</div>
                <div class="metric-label">Reddedilen</div>
            </div>
        </div>

        <h3>Bakım Kayıtları</h3>
        <table>
            <thead>
                <tr>
                    <th>PARÇA</th>
                    <th>SİSTEM</th>
                    <th>BAKIM TİPİ</th>
                    <th>DURUM</th>
                    <th>TARİH</th>
                    <th>PERFORMAN</th>
                    <th>Ç.SAATİ</th>
                </tr>
            </thead>
            <tbody>
                ${rows || '<tr><td colspan="7" style="text-align: center;">Kayıt bulunamadı</td></tr>'}
            </tbody>
        </table>
    `;

    return content;
}

/**
 * Generate inventory report HTML
 */
async function generateInventoryReport(
    jobData: PDFJobData,
    db: ReturnType<typeof getTenantPrisma>,
    scope: InventoryReaderScope,
): Promise<string> {
    const { companyId, filters } = jobData;

    if (scope.companyId !== companyId) {
        throw new Error('Inventory reader scope tenant mismatch');
    }

    const noAccessibleFacilities = scope.facilityIds?.length === 0;
    const facilitySql = scope.facilityIds === null || noAccessibleFacilities
        ? Prisma.empty
        : Prisma.sql`AND ii."facilityId" IN (${Prisma.join(scope.facilityIds)})`;

    // Prisma cannot express a column-to-column comparison in a normal `where`
    // clause. Resolve a bounded, tenant-scoped ID set in SQL first so healthy
    // rows cannot consume the 1,000-row report limit before filtering.
    const lowStockRows = filters?.lowStock && !noAccessibleFacilities
        ? await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT ii.id
            FROM inventory_items ii
            JOIN facilities f ON f.id = ii."facilityId"
              AND f."companyId" = ii."companyId"
            WHERE ii."companyId" = ${companyId}
              AND ii."deletedAt" IS NULL
              AND f."deletedAt" IS NULL
              AND f."isActive" = true
              ${facilitySql}
              AND ii."currentStock" <= ii."minimumStock"
            ORDER BY ii.name ASC
            LIMIT 1000
        `)
        : null;

    const inventoryItems = noAccessibleFacilities ? [] : await db.inventoryItem.findMany({
        where: {
            companyId,
            deletedAt: null,
            ...(scope.facilityIds === null ? {} : { facilityId: { in: scope.facilityIds } }),
            facility: { deletedAt: null, isActive: true },
            ...(lowStockRows ? { id: { in: lowStockRows.map(row => row.id) } } : {}),
        },
        include: {
            supplier: { select: { name: true } },
        },
        orderBy: { name: 'asc' },
        take: 1000,
    });

    // Prisma Decimal is the production shape.  The read boundary also accepts
    // legacy string/number fixtures, then immediately normalises them to
    // Decimal so no report calculation uses JavaScript floating point math.
    const normalizedItems = inventoryItems.map((item) => ({
        item,
        currentStock: decimalReadToPrisma(item.currentStock),
        minimumStock: decimalReadToPrisma(item.minimumStock),
    }));

    const summary = {
        total: normalizedItems.length,
        lowStock: normalizedItems.filter(({ currentStock, minimumStock }) => currentStock.lessThanOrEqualTo(minimumStock)).length,
        outOfStock: normalizedItems.filter(({ currentStock }) => currentStock.isZero()).length,
        totalValue: '0', // Cost per unit is intentionally not part of the inventory ledger.
    };

    const rows = normalizedItems.map(({ item, currentStock, minimumStock }) => {
        const isLowStock = currentStock.lessThanOrEqualTo(minimumStock);
        const isOutOfStock = currentStock.isZero();
        let stockClass: string;
        if (isOutOfStock) stockClass = 'badge-danger';
        else if (isLowStock) stockClass = 'badge-warning';
        else stockClass = 'badge-success';

        return `
            <tr>
                <td>${escapeReportHtml(item.name)}</td>
                <td>${escapeReportHtml(item.partNumber || 'N/A')}</td>
                <td><span class="badge ${stockClass}">${decimalToString(currentStock)}</span></td>
                <td>${decimalToString(minimumStock)}</td>
                <td>${escapeReportHtml(item.unit)}</td>
                <td>${escapeReportHtml(item.location || 'N/A')}</td>
                <td>${escapeReportHtml(item.supplier?.name || 'N/A')}</td>
            </tr>
        `;
    }).join('');

    const content = `
        <div class="metrics-grid">
            <div class="metric-card">
                <div class="metric-value">${summary.total}</div>
                <div class="metric-label">Toplam Ürün</div>
            </div>
            <div class="metric-card">
                <div class="metric-value" style="color: #d97706;">${summary.lowStock}</div>
                <div class="metric-label">Düşük Stok</div>
            </div>
            <div class="metric-card">
                <div class="metric-value" style="color: #dc2626;">${summary.outOfStock}</div>
                <div class="metric-label">Stok Tükendi</div>
            </div>
        </div>

        <h3>Envanter Listesi</h3>
        <table>
            <thead>
                <tr>
                    <th>ÜRÜN</th>
                    <th>PARÇA NO</th>
                    <th>MEVCUT STOK</th>
                    <th>MIN. STOK</th>
                    <th>BİRİM</th>
                    <th>KONUM</th>
                    <th> TEDARİKÇİ</th>
                </tr>
            </thead>
            <tbody>
                ${rows || '<tr><td colspan="7" style="text-align: center;">Kayıt bulunamadı</td></tr>'}
            </tbody>
        </table>
    `;

    return content;
}

/**
 * Upload generated PDF to storage
 */
async function uploadPDFToStorage(
    buffer: Buffer,
    companyId: string,
    category: string,
    fileName: string,
    db: ReturnType<typeof getTenantPrisma>,
): Promise<{ fileKey: string; signedUrl: string; signedUrlExpiresAt: Date }> {
    const storage = getStorageService();
    const reservation = await reserveTemporaryStorageUploadForWrite(
        db,
        companyId,
        category,
        fileName,
        REPORT_STORAGE_RETENTION_MS,
        buffer.byteLength,
    );
    await writeReservedStorageUpload(
        reservation,
        buffer,
        'application/pdf',
        storage,
    );
    const fileKey = reservation.objectKey;

    const signedUrlExpiresAt = new Date(Date.now() + REPORT_SIGNED_URL_TTL_SECONDS * 1_000);
    const signedUrl = await storage.getSignedUrl(fileKey, REPORT_SIGNED_URL_TTL_SECONDS);

    return { fileKey, signedUrl, signedUrlExpiresAt };
}

/**
 * Main PDF processing handler
 */
async function processPDFJob(job: Job<PDFJobData>): Promise<PDFGenerationResult> {
    const startTime = Date.now();
    const { reportType, companyId, facilityId, options, storageConfig } = job.data;

    logger.info('Starting PDF generation', {
        jobId: job.id,
        reportType,
        companyId,
        facilityId,
    });

    try {
        // Get tenant-scoped database
        const db = getTenantPrisma(companyId);

        const actor = await db.user.findFirst({
            where: {
                id: job.data.generatedBy,
                companyId,
                deletedAt: null,
                isActive: true,
                status: 'APPROVED',
            },
            select: { id: true, companyId: true, role: true },
        });
        if (!actor) {
            throw new Error('PDF report actor is not active and approved');
        }
        if (!isRoleAtLeast(actor.role, UserRole.VIEWER)) {
            throw new FacilityScopeError(
                403,
                'INSUFFICIENT_ROLE',
                'PDF generation requires at least VIEWER role',
            );
        }

        let inventoryScope: InventoryReaderScope | undefined;
        if (reportType === 'inventory') {
            inventoryScope = await resolveInventoryReaderScope(db, actor, facilityId);
        } else {
            if (!facilityId && !isTenantAdmin(actor.role)) {
                throw new FacilityScopeError(
                    403,
                    'FACILITY_SCOPE_REQUIRED',
                    'A facility scope is required for this PDF report',
                );
            }
            if (facilityId) await assertEntityFacilityAccess(db, actor, facilityId);
        }

        if (
            reportType === 'custom'
            && Buffer.byteLength(job.data.htmlContent ?? '', 'utf8') > MAX_PDF_SOURCE_BYTES
        ) {
            throw new Error('PDF_REPORT_SOURCE_TOO_LARGE');
        }

        await job.updateProgress(10);

        // Generate report content
        const reportContent = await generateReportContent(job.data, db, inventoryScope);
        if (Buffer.byteLength(reportContent, 'utf8') > MAX_PDF_SOURCE_BYTES) {
            throw new Error('PDF_REPORT_SOURCE_TOO_LARGE');
        }

        await job.updateProgress(40);

        // Build full HTML with styling
        const htmlContent = buildReportHtml({
            title: options?.title || `${reportType.replace('-', ' ').toUpperCase()} Report`,
            content: reportContent,
            summary: {
                'Report Type': reportType,
                'Generated At': new Date().toLocaleString('tr-TR'),
                'Company ID': companyId.substring(0, 8) + '...',
                ...(facilityId && { 'Facility ID': facilityId.substring(0, 8) + '...' }),
            },
        });
        if (Buffer.byteLength(htmlContent, 'utf8') > MAX_PDF_SOURCE_BYTES) {
            throw new Error('PDF_REPORT_SOURCE_TOO_LARGE');
        }

        await job.updateProgress(60);

        // Generate PDF
        const pdfOptions: PDFOptions = {
            companyName: options?.companyName,
            companyLogo: options?.companyLogo,
            headerText: options?.headerText,
            format: options?.format || 'A4',
            footerText: options?.footerText || `Generated by Neryth CMMS — ${new Date().toLocaleDateString('tr-TR')}`,
        };

        const pdfBuffer = await generatePDF(htmlContent, pdfOptions);

        await job.updateProgress(80);

        const fileSize = pdfBuffer.length;
        if (fileSize > LARGE_REPORT_THRESHOLD) throw new Error('PDF_REPORT_OUTPUT_TOO_LARGE');

        // Upload to storage if configured
        let fileKey: string | undefined;
        let signedUrl: string | undefined;
        let signedUrlExpiresAt: Date | undefined;

        if (storageConfig?.saveToStorage !== false) {
            const fileName = storageConfig?.fileName || `${reportType}-report-${Date.now()}.pdf`;
            const category = storageConfig?.category || 'reports';

            const uploadResult = await uploadPDFToStorage(
                pdfBuffer,
                companyId,
                category,
                fileName,
                db,
            );
            fileKey = uploadResult.fileKey;
            signedUrl = uploadResult.signedUrl;
            signedUrlExpiresAt = uploadResult.signedUrlExpiresAt;

            // Could save report record to database here
        }

        await job.updateProgress(100);

        const processingTimeMs = Date.now() - startTime;

        logger.info('PDF generation completed', {
            jobId: job.id,
            reportType,
            fileSize,
            fileKey,
            processingTimeMs,
        });

        return {
            success: true,
            fileKey,
            signedUrl,
            signedUrlExpiresAt,
            fileSize,
            generatedAt: new Date(),
            processingTimeMs,
        };

    } catch (error) {
        const processingTimeMs = Date.now() - startTime;
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';

        logger.error('PDF generation failed', {
            jobId: job.id,
            reportType,
            error: errorMessage,
            processingTimeMs,
        });

        throw error;
    }
}

/**
 * Create and configure the PDF processing worker
 */
export function createPDFWorker(): Worker<PDFJobData> {
    const worker = new Worker<PDFJobData>(
        QUEUE_NAMES.PDF_GENERATION,
        processPDFJob,
        {
            connection: queueConnection,
            concurrency: WORKER_CONFIG.concurrency,
            limiter: WORKER_CONFIG.limiter,
            autorun: false,
            // Large memory for PDF generation
            lockDuration: 60000, // 1 minute lock
            stalledInterval: 30000, // Check for stalled jobs every 30s
        }
    );

    // Event handlers
    worker.on('completed', (job, result) => {
        logger.info('PDF worker job completed', {
            jobId: job.id,
            reportType: job.data.reportType,
            fileSize: result.fileSize,
            processingTimeMs: result.processingTimeMs,
        });
    });

    worker.on('failed', (job, err) => {
        logger.error('PDF worker job failed', {
            jobId: job?.id,
            reportType: job?.data.reportType,
            error: err.message,
            attempts: job?.attemptsMade,
        });
    });

    worker.on('error', (err) => {
        logger.error('PDF worker error', { error: err.message });
    });

    worker.on('stalled', (jobId) => {
        logger.warn('PDF job stalled', { jobId });
    });

    worker.on('progress', (job, progress) => {
        logger.debug('PDF job progress', {
            jobId: job.id,
            reportType: job.data.reportType,
            progress,
        });
    });

    return worker;
}

// Export for testing
export {
    processPDFJob,
    WORKER_CONFIG,
    generateReportContent,
    generateWorkOrderReport,
    generateMaintenanceReport,
    generateInventoryReport,
    uploadPDFToStorage,
    LARGE_REPORT_THRESHOLD,
    MAX_PDF_SOURCE_BYTES,
    REPORT_SIGNED_URL_TTL_SECONDS,
    REPORT_STORAGE_RETENTION_MS,
};
