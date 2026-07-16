import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate } from '../middleware';
import { generateQRPng, generateQRSvg, batchGenerateQR, QREntityType, buildScanUrl } from '../services/qrCodeService';
import archiver from 'archiver';
import logger from '../config/logger';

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
const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function isValidQrItem(value: unknown): value is { entityType: QREntityType; entityId: string } {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const item = value as Record<string, unknown>;
    return typeof item.entityType === 'string' &&
        VALID_ENTITY_TYPES.includes(item.entityType as QREntityType) &&
        typeof item.entityId === 'string' &&
        UUID_PATTERN.test(item.entityId);
}

function setQrMediaHeaders(res: Response, contentType: string, filename: string): void {
    res.set({
        'Content-Type': contentType,
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Content-Type-Options': 'nosniff',
    });
}

/**
 * Resolve entity name for labeling (used in batch/labels)
 */
async function resolveEntityName(db: any, entityType: QREntityType, entityId: string): Promise<string | null> {
    try {
        // Use findFirst instead of findUnique to ensure tenant-scoped Prisma extension applies
        switch (entityType) {
            case 'facility': {
                const f = await db.facility.findFirst({ where: { id: entityId }, select: { name: true } });
                return f?.name || null;
            }
            case 'system': {
                const s = await db.system.findFirst({ where: { id: entityId }, select: { name: true } });
                return s?.name || null;
            }
            case 'part': {
                const p = await db.part.findFirst({ where: { id: entityId }, select: { name: true } });
                return p?.name || null;
            }
            default:
                return null;
        }
    } catch {
        return null;
    }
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
            return res.status(400).json({ error: `Invalid entity type. Valid types: ${VALID_ENTITY_TYPES.join(', ')}` });
        }
        if (!UUID_PATTERN.test(entityId)) {
            return res.status(400).json({
                error: { code: 'INVALID_QR_ENTITY_ID', message: 'Invalid entity identifier' },
            });
        }

        // Verify entity exists
        const db = getTenantPrisma(user.companyId) as any;
        const name = await resolveEntityName(db, entityType as QREntityType, entityId);
        if (!name) {
            return res.status(404).json({ error: 'Record not found' });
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

        setQrMediaHeaders(res, 'image/png', `${entityType}-${entityId.substring(0, 8)}.png`);
        res.send(buffer);
    } catch (error) {
        logger.error('Failed to generate QR PNG', { error });
        res.status(500).json({ error: 'Failed to generate QR code' });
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
            return res.status(400).json({ error: `Invalid entity type` });
        }
        if (!UUID_PATTERN.test(entityId)) {
            return res.status(400).json({
                error: { code: 'INVALID_QR_ENTITY_ID', message: 'Invalid entity identifier' },
            });
        }

        const db = getTenantPrisma(user.companyId) as any;
        const name = await resolveEntityName(db, entityType as QREntityType, entityId);
        if (!name) {
            return res.status(404).json({ error: 'Record not found' });
        }

        const company = await db.company.findFirst({
            where: { id: user.companyId },
            select: { subdomain: true }});

        const svg = await generateQRSvg(entityType as QREntityType, entityId, company?.subdomain);

        setQrMediaHeaders(res, 'image/svg+xml', `${entityType}-${entityId.substring(0, 8)}.svg`);
        res.send(svg);
    } catch (error) {
        logger.error('Failed to generate QR SVG', { error });
        res.status(500).json({ error: 'Failed to generate QR code' });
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
            return res.status(400).json({ error: 'items array is required' });
        }

        if (items.length > 200) {
            return res.status(400).json({ error: 'Maximum of 200 QR codes can be generated at once' });
        }
        if (!items.every(isValidQrItem)) {
            return res.status(400).json({
                error: { code: 'INVALID_QR_BATCH_ITEM', message: 'Every item must contain a valid entity type and UUID' },
            });
        }
        const uniqueItems = new Set(items.map((item) => `${item.entityType}:${item.entityId}`));
        if (uniqueItems.size !== items.length) {
            return res.status(400).json({
                error: { code: 'DUPLICATE_QR_BATCH_ITEM', message: 'Duplicate QR items are not allowed' },
            });
        }

        const db = getTenantPrisma(user.companyId) as any;
        const company = await db.company.findFirst({
            where: { id: user.companyId },
            select: { subdomain: true }});

        // Resolve labels
        const enrichedItems = await Promise.all(
            items.map(async (item: any) => {
                const name = await resolveEntityName(db, item.entityType, item.entityId);
                return {
                    entityType: item.entityType as QREntityType,
                    entityId: item.entityId,
                    label: name || `${item.entityType}-${item.entityId.substring(0, 8)}`};
            })
        );

        const qrResults = await batchGenerateQR(enrichedItems, company?.subdomain);

        // Stream ZIP
        res.set({
            'Content-Type': 'application/zip',
            'Content-Disposition': 'attachment; filename="qr-codes.zip"',
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
        });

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
            res.status(500).json({ error: 'Failed to generate batch QR codes' });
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
        if (!UUID_PATTERN.test(facilityId)) {
            return res.status(400).json({
                error: { code: 'INVALID_QR_FACILITY_ID', message: 'Invalid facility identifier' },
            });
        }
        const db = getTenantPrisma(user.companyId) as any;

        const facility = await db.facility.findFirst({
            where: { id: facilityId },
            select: { id: true, name: true, identifier: true }});
        if (!facility) {
            return res.status(404).json({ error: 'Facility not found' });
        }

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
        res.set('Cache-Control', 'private, no-store');
        res.json({
            facility: { id: facility.id, name: facility.name, identifier: facility.identifier },
            labels,
            totalCount: labels.length});
    } catch (error) {
        logger.error('Failed to generate QR labels', { error });
        res.status(500).json({ error: 'Failed to generate QR labels' });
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
            return res.status(400).json({ error: `Invalid entity type` });
        }
        if (!UUID_PATTERN.test(entityId)) {
            return res.status(400).json({
                error: { code: 'INVALID_QR_ENTITY_ID', message: 'Invalid entity identifier' },
            });
        }

        const db = getTenantPrisma(user.companyId) as any;
        const name = await resolveEntityName(db, entityType as QREntityType, entityId);
        if (!name) {
            return res.status(404).json({ error: 'Record not found' });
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

        res.set('Cache-Control', 'private, no-store');
        res.json({
            entityType,
            entityId,
            entityName: name,
            scanUrl,
            pngDataUrl,
            svgContent});
    } catch (error) {
        logger.error('Failed to get QR info', { error });
        res.status(500).json({ error: 'Failed to get QR info' });
    }
});

export default router;
