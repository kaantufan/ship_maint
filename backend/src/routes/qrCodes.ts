import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { createRateLimitStore } from '../middleware/redisRateLimitStore';
import { getTenantPrisma, type TenantPrismaClient } from '../config/tenantPrisma';
import { authenticate } from '../middleware';
import { generateQRPng, generateQRSvg, batchGenerateQR, QREntityType, buildScanUrl } from '../services/qrCodeService';
import archiver from 'archiver';
import logger from '../config/logger';
import { getAccessibleFacilityIds, type FacilityScopeUser } from '../services/facilityScopeService';

const router = Router();

// Rate limiter for QR generation (CPU-intensive)
const qrRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 50,
    store: createRateLimitStore('qr'),
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many QR requests. Please try again later.' } }});

// Stricter limiter for batch operations
const qrBatchLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    store: createRateLimitStore('qr-batch'),
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many batch QR requests. Please try again later.' } }});

// Apply QR rate limiter to all routes
router.use(qrRateLimiter);

const VALID_ENTITY_TYPES: QREntityType[] = ['facility', 'system', 'part'];

/**
 * Resolve entity name for labeling (used in batch/labels)
 */
async function resolveEntityName(
    db: TenantPrismaClient,
    user: FacilityScopeUser,
    entityType: QREntityType,
    entityId: string,
): Promise<string | null> {
    try {
        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);
        const facilityScope = accessibleFacilityIds === null
            ? { isActive: true, deletedAt: null }
            : { id: { in: accessibleFacilityIds }, isActive: true, deletedAt: null };
        // Use findFirst instead of findUnique to ensure tenant-scoped Prisma extension applies
        switch (entityType) {
            case 'facility': {
                const f = await db.facility.findFirst({
                    // AND, not a spread: facilityScope carries its own `id` filter and would replace this one.
                    where: { AND: [{ id: entityId }, facilityScope] },
                    select: { name: true },
                });
                return f?.name || null;
            }
            case 'system': {
                const s = await db.system.findFirst({
                    where: { id: entityId, deletedAt: null, facility: facilityScope },
                    select: { name: true },
                });
                return s?.name || null;
            }
            case 'part': {
                const p = await db.part.findFirst({
                    where: {
                        id: entityId,
                        deletedAt: null,
                        system: { deletedAt: null, facility: facilityScope },
                    },
                    select: { name: true },
                });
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

        // Verify entity exists
        const db = getTenantPrisma(user.companyId);
        const name = await resolveEntityName(db, user, entityType as QREntityType, entityId);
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

        res.set({
            'Content-Type': 'image/png',
            'Content-Disposition': `inline; filename="${entityType}-${entityId.substring(0, 8)}.png"`,
            'Cache-Control': 'private, no-store'});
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

        const db = getTenantPrisma(user.companyId);
        const name = await resolveEntityName(db, user, entityType as QREntityType, entityId);
        if (!name) {
            return res.status(404).json({ error: 'Record not found' });
        }

        const company = await db.company.findFirst({
            where: { id: user.companyId },
            select: { subdomain: true }});

        const svg = await generateQRSvg(entityType as QREntityType, entityId, company?.subdomain);

        res.set({
            'Content-Type': 'image/svg+xml',
            'Content-Disposition': `inline; filename="${entityType}-${entityId.substring(0, 8)}.svg"`,
            'Cache-Control': 'private, no-store'});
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

        const db = getTenantPrisma(user.companyId);
        const company = await db.company.findFirst({
            where: { id: user.companyId },
            select: { subdomain: true }});

        // Resolve labels
        const enrichedItems = await Promise.all(
            items.map(async (item: any) => {
                if (!VALID_ENTITY_TYPES.includes(item.entityType) || typeof item.entityId !== 'string') {
                    throw new Error('Invalid QR entity');
                }
                const name = await resolveEntityName(db, user, item.entityType, item.entityId);
                if (!name) throw new Error('QR entity not found');
                return {
                    entityType: item.entityType as QREntityType,
                    entityId: item.entityId,
                    label: name};
            })
        );

        const qrResults = await batchGenerateQR(enrichedItems, company?.subdomain);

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
        const db = getTenantPrisma(user.companyId);

        const authorizedFacilityName = await resolveEntityName(db, user, 'facility', facilityId);
        if (!authorizedFacilityName) {
            return res.status(404).json({ error: { code: 'FACILITY_NOT_FOUND', message: 'Facility not found' } });
        }

        const facility = await db.facility.findFirst({
            where: { id: facilityId, isActive: true, deletedAt: null },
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

        const db = getTenantPrisma(user.companyId);
        const name = await resolveEntityName(db, user, entityType as QREntityType, entityId);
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
