import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { getTenantPrisma, type TenantPrismaClient } from '../config/tenantPrisma';
import { authenticate } from '../middleware';
import { generateQRPng, generateQRSvg, batchGenerateQR, QREntityType, buildScanUrl } from '../services/qrCodeService';
import archiver from 'archiver';
import logger from '../config/logger';
import {
    FacilityScopeError,
    type FacilityScopeUser,
    assertEntityFacilityAccess,
} from '../services/facilityScopeService';

const router = Router();

// Rate limiter for QR generation (CPU-intensive)
const qrRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 50,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many QR requests. Please try again later.' } }});

// Stricter limiter for batch operations
const qrBatchLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many batch QR requests. Please try again later.' } }});

// Apply QR rate limiter to all routes
router.use(qrRateLimiter);

const VALID_ENTITY_TYPES: QREntityType[] = ['facility', 'system', 'part'];

/**
 * Resolve entity name for labeling (used in batch/labels)
 */
async function resolveAuthorizedEntityName(
    db: TenantPrismaClient,
    user: FacilityScopeUser,
    entityType: QREntityType,
    entityId: string,
): Promise<string | null> {
    let entity: { name: string; facilityId: string } | null = null;

    // Use findFirst instead of findUnique to ensure tenant-scoped Prisma extension applies.
    switch (entityType) {
        case 'facility': {
            const facility = await db.facility.findFirst({
                where: { id: entityId, deletedAt: null, isActive: true },
                select: { id: true, name: true },
            });
            entity = facility ? { name: facility.name, facilityId: facility.id } : null;
            break;
        }
        case 'system': {
            entity = await db.system.findFirst({
                where: {
                    id: entityId,
                    deletedAt: null,
                    facility: { deletedAt: null, isActive: true },
                },
                select: { name: true, facilityId: true },
            });
            break;
        }
        case 'part': {
            const part = await db.part.findFirst({
                where: {
                    id: entityId,
                    deletedAt: null,
                    system: {
                        deletedAt: null,
                        facility: { deletedAt: null, isActive: true },
                    },
                },
                select: { name: true, system: { select: { facilityId: true } } },
            });
            entity = part ? { name: part.name, facilityId: part.system.facilityId } : null;
            break;
        }
    }

    if (!entity) return null;
    await assertEntityFacilityAccess(db, user, entity.facilityId);
    return entity.name;
}

function sendFacilityScopeError(res: Response, error: unknown): boolean {
    if (!(error instanceof FacilityScopeError)) return false;
    sendQrError(res, error.status, error.code, error.message);
    return true;
}

function sendQrError(res: Response, status: number, code: string, message: string): Response {
    return res.status(status).json({ error: { code, message } });
}

// ==============================
// Single QR Code — PNG
// ==============================

// Keep the static two-segment route ahead of /:entityType/:entityId so Express
// cannot interpret "labels" as an entity type.
router.get('/labels/:facilityId', authenticate, getFacilityLabels);

// GET /:entityType/:entityId — Returns QR as PNG image
router.get('/:entityType/:entityId', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const { entityType, entityId } = req.params;
        const { width } = req.query;

        if (!VALID_ENTITY_TYPES.includes(entityType as QREntityType)) {
            return sendQrError(res, 400, 'INVALID_QR_ENTITY_TYPE', `Invalid entity type. Valid types: ${VALID_ENTITY_TYPES.join(', ')}`);
        }

        // Verify entity exists
        const db = getTenantPrisma(user.companyId) as any;
        const name = await resolveAuthorizedEntityName(db, user, entityType as QREntityType, entityId);
        if (!name) {
            return sendQrError(res, 404, 'QR_ENTITY_NOT_FOUND', 'Record not found');
        }

        // Get company subdomain
        const company = await db.company.findFirst({
            where: { id: user.companyId },
            select: { subdomain: true }});

        const buffer = await generateQRPng(
            entityType as QREntityType,
            entityId,
            company?.subdomain,
            { width: width ? Math.max(50, Math.min(2000, Number(width) || 200)) : 200 }
        );

        res.set({
            'Content-Type': 'image/png',
            'Content-Disposition': `inline; filename="${entityType}-${entityId.substring(0, 8)}.png"`,
            'Cache-Control': 'public, max-age=86400'});
        res.send(buffer);
    } catch (error) {
        logger.error('Failed to generate QR PNG', { error });
        if (sendFacilityScopeError(res, error)) return;
        sendQrError(res, 500, 'QR_GENERATION_FAILED', 'Failed to generate QR code');
    }
});

// ==============================
// Single QR Code — SVG
// ==============================

// GET /:entityType/:entityId/svg — Returns QR as SVG
router.get('/:entityType/:entityId/svg', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const { entityType, entityId } = req.params;

        if (!VALID_ENTITY_TYPES.includes(entityType as QREntityType)) {
            return sendQrError(res, 400, 'INVALID_QR_ENTITY_TYPE', 'Invalid entity type');
        }

        const db = getTenantPrisma(user.companyId) as any;
        const name = await resolveAuthorizedEntityName(db, user, entityType as QREntityType, entityId);
        if (!name) {
            return sendQrError(res, 404, 'QR_ENTITY_NOT_FOUND', 'Record not found');
        }

        const company = await db.company.findFirst({
            where: { id: user.companyId },
            select: { subdomain: true }});

        const svg = await generateQRSvg(entityType as QREntityType, entityId, company?.subdomain);

        res.set({
            'Content-Type': 'image/svg+xml',
            'Content-Disposition': `inline; filename="${entityType}-${entityId.substring(0, 8)}.svg"`,
            'Cache-Control': 'public, max-age=86400'});
        res.send(svg);
    } catch (error) {
        logger.error('Failed to generate QR SVG', { error });
        if (sendFacilityScopeError(res, error)) return;
        sendQrError(res, 500, 'QR_GENERATION_FAILED', 'Failed to generate QR code');
    }
});

// ==============================
// Batch QR — ZIP
// ==============================

// POST /batch — Batch generate QR codes as ZIP
router.post('/batch', qrBatchLimiter, authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const { items } = req.body;

        if (!items || !Array.isArray(items) || items.length === 0) {
            return sendQrError(res, 400, 'INVALID_QR_BATCH', 'items array is required');
        }

        if (items.length > 200) {
            return sendQrError(res, 400, 'INVALID_QR_BATCH', 'Maximum of 200 QR codes can be generated at once');
        }

        const db = getTenantPrisma(user.companyId) as any;
        const company = await db.company.findFirst({
            where: { id: user.companyId },
            select: { subdomain: true }});

        for (const item of items) {
            if (!item || typeof item !== 'object'
                || !VALID_ENTITY_TYPES.includes(item.entityType)
                || typeof item.entityId !== 'string'
                || item.entityId.trim().length === 0) {
                return sendQrError(res, 400, 'INVALID_QR_BATCH', 'Every item must contain a valid entityType and entityId');
            }
        }

        // Resolve canonical entity facilities before generating any QR output.
        const validatedItems = items as Array<{ entityType: QREntityType; entityId: string }>;
        const enrichedItems = await Promise.all(validatedItems.map(async (item) => {
            const name = await resolveAuthorizedEntityName(db, user, item.entityType, item.entityId);
            if (!name) return null;
            return {
                entityType: item.entityType as QREntityType,
                entityId: item.entityId,
                label: name,
            };
        }));
        if (enrichedItems.some((item) => item === null)) {
            return sendQrError(res, 404, 'QR_ENTITY_NOT_FOUND', 'Record not found');
        }

        const qrResults = await batchGenerateQR(enrichedItems as Array<{
            entityType: QREntityType;
            entityId: string;
            label: string;
        }>, company?.subdomain);

        // Stream ZIP
        res.set({
            'Content-Type': 'application/zip',
            'Content-Disposition': 'attachment; filename="qr-codes.zip"'});

        const archive = archiver('zip', { zlib: { level: 6 } });
        // run-2 #16 — an unhandled archive 'error' event crashes the whole process.
        // Headers are already streaming here, so destroy the response instead.
        archive.on('error', (err) => {
            logger.error('QR ZIP archive stream error', { error: err?.message });
            res.destroy(err);
        });
        archive.pipe(res);

        for (const qr of qrResults) {
            archive.append(qr.buffer, { name: qr.filename });
        }

        await archive.finalize();
    } catch (error) {
        logger.error('Failed to generate batch QR', { error });
        if (!res.headersSent) {
            if (sendFacilityScopeError(res, error)) return;
            sendQrError(res, 500, 'QR_BATCH_GENERATION_FAILED', 'Failed to generate batch QR codes');
        } else {
            res.destroy();
        }
    }
});

// ==============================
// QR Labels for a Facility — HTML printable page
// ==============================

// GET /labels/:facilityId — Print-ready QR labels for all parts/systems of a facility
async function getFacilityLabels(req: Request, res: Response) {
    try {
        const user = req.user!;
        const { facilityId } = req.params;
        const db = getTenantPrisma(user.companyId) as any;

        const facility = await db.facility.findFirst({
            where: { id: facilityId, deletedAt: null, isActive: true },
            select: { id: true, name: true, identifier: true }});
        if (!facility) {
            return sendQrError(res, 404, 'FACILITY_NOT_FOUND', 'Facility not found');
        }
        await assertEntityFacilityAccess(db, user, facility.id);

        const company = await db.company.findFirst({
            where: { id: user.companyId },
            select: { subdomain: true }});

        // Get systems
        const systems = await db.system.findMany({
            where: { facilityId },
            select: { id: true, name: true },
            orderBy: { name: 'asc' }});

        // Get parts (through systems)
        const parts = await db.part.findMany({
            where: { system: { facilityId } },
            select: { id: true, name: true, partNumber: true, system: { select: { name: true } } },
            orderBy: { name: 'asc' }});

        // Build label data — collect all items as { type, id, name, subtitle }
        const labels: { type: QREntityType; id: string; name: string; subtitle: string; scanUrl: string }[] = [];

        // Facility itself
        labels.push({
            type: 'facility',
            id: facility.id,
            name: facility.name,
            subtitle: facility.identifier || '',
            scanUrl: buildScanUrl('facility', facility.id, company?.subdomain)});

        for (const sys of systems) {
            labels.push({
                type: 'system',
                id: sys.id,
                name: sys.name,
                subtitle: facility.name,
                scanUrl: buildScanUrl('system', sys.id, company?.subdomain)});
        }

        for (const part of parts) {
            labels.push({
                type: 'part',
                id: part.id,
                name: part.name,
                subtitle: part.partNumber ? `P/N: ${part.partNumber}` : (part.system?.name || ''),
                scanUrl: buildScanUrl('part', part.id, company?.subdomain)});
        }

        // Return JSON data (frontend will render the print view)
        res.json({
            facility: { id: facility.id, name: facility.name, identifier: facility.identifier },
            labels,
            totalCount: labels.length});
    } catch (error) {
        logger.error('Failed to generate QR labels', { error });
        if (sendFacilityScopeError(res, error)) return;
        sendQrError(res, 500, 'QR_LABEL_GENERATION_FAILED', 'Failed to generate QR labels');
    }
}

// ==============================
// QR Info — returns data URL + metadata
// ==============================

// GET /:entityType/:entityId/info — Returns QR as data URL + metadata
router.get('/:entityType/:entityId/info', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const { entityType, entityId } = req.params;

        if (!VALID_ENTITY_TYPES.includes(entityType as QREntityType)) {
            return sendQrError(res, 400, 'INVALID_QR_ENTITY_TYPE', 'Invalid entity type');
        }

        const db = getTenantPrisma(user.companyId) as any;
        const name = await resolveAuthorizedEntityName(db, user, entityType as QREntityType, entityId);
        if (!name) {
            return sendQrError(res, 404, 'QR_ENTITY_NOT_FOUND', 'Record not found');
        }

        const company = await db.company.findFirst({
            where: { id: user.companyId },
            select: { subdomain: true }});

        const scanUrl = buildScanUrl(entityType as QREntityType, entityId, company?.subdomain);

        // Generate both PNG data URL and SVG for the modal
        const [pngDataUrl, svgContent] = await Promise.all([
            (async () => {
                const QRCodeLib = await import('qrcode');
                return QRCodeLib.toDataURL(scanUrl, { width: 300, margin: 2, errorCorrectionLevel: 'M' });
            })(),
            generateQRSvg(entityType as QREntityType, entityId, company?.subdomain),
        ]);

        res.json({
            entityType,
            entityId,
            entityName: name,
            scanUrl,
            pngDataUrl,
            svgContent});
    } catch (error) {
        logger.error('Failed to get QR info', { error });
        if (sendFacilityScopeError(res, error)) return;
        sendQrError(res, 500, 'QR_INFO_FAILED', 'Failed to get QR info');
    }
});

export default router;
