import { Router, Request, Response } from 'express';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, authorize } from '../middleware';
import { UserRole } from '@prisma/client';
import logger from '../config/logger';

const router = Router();

const VALID_CATEGORIES = ['statutory', 'class', 'flag_state', 'p_and_i'];
const VALID_CLASS_SOCIETIES = [
    'DNV', 'LLOYDS_REGISTER', 'BUREAU_VERITAS', 'ABS', 'NIPPON_KAIJI',
    'CCS', 'RINA', 'KOREAN_REGISTER', 'INDIAN_REGISTER', 'TURKISH_LLOYD', 'OTHER'
];

function computeStatus(cert: { expiryDate: Date; status: string }): string {
    if (cert.status === 'RENEWED' || cert.status === 'SUSPENDED') return cert.status;
    const now = new Date();
    const daysUntilExpiry = Math.ceil((cert.expiryDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
    if (daysUntilExpiry <= 0) return 'EXPIRED';
    if (daysUntilExpiry <= 90) return 'EXPIRING_SOON';
    return 'ACTIVE';
}

// GET / — List certificates
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;
        const { facilityId, status, category, classSociety, page = 1, limit = 20 } = req.query;

        const where: any = {};
        if (facilityId) where.facilityId = facilityId as string;
        if (status) where.status = status as string;
        if (category) where.category = category as string;
        if (classSociety) where.classSociety = classSociety as string;

        const skip = (Number(page) - 1) * Number(limit);

        const [certificates, total] = await Promise.all([
            db.certificate.findMany({
                where,
                include: { facility: { select: { id: true, name: true, identifier: true } } },
                orderBy: { expiryDate: 'asc' },
                skip,
                take: Number(limit),
            }),
            db.certificate.count({ where }),
        ]);

        const enriched = certificates.map((cert: any) => ({
            ...cert,
            effectiveStatus: computeStatus(cert),
        }));

        res.json({
            success: true,
            data: enriched,
            pagination: { page: Number(page), limit: Number(limit), total, pages: Math.ceil(total / Number(limit)) },
        });
    } catch (error) {
        logger.error('Error fetching certificates', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch certificates' });
    }
});

// GET /expiring — Certificates expiring within N days
router.get('/expiring', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;
        const daysAhead = Number(req.query.days) || 90;
        const futureDate = new Date();
        futureDate.setDate(futureDate.getDate() + daysAhead);

        const certificates = await db.certificate.findMany({
            where: { expiryDate: { lte: futureDate }, status: { notIn: ['RENEWED', 'SUSPENDED'] } },
            include: { facility: { select: { id: true, name: true } } },
            orderBy: { expiryDate: 'asc' },
        });

        res.json({ success: true, data: certificates });
    } catch (error) {
        logger.error('Error fetching expiring certificates', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch expiring certificates' });
    }
});

// GET /summary — Aggregate summary
router.get('/summary', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;
        const { facilityId } = req.query;

        const where: any = {};
        if (facilityId) where.facilityId = facilityId as string;

        const now = new Date();
        const soon = new Date();
        soon.setDate(soon.getDate() + 90);

        const [total, expired, expiringSoon, active] = await Promise.all([
            db.certificate.count({ where }),
            db.certificate.count({ where: { ...where, expiryDate: { lt: now }, status: { notIn: ['RENEWED', 'SUSPENDED'] } } }),
            db.certificate.count({ where: { ...where, expiryDate: { gte: now, lte: soon }, status: { notIn: ['RENEWED', 'SUSPENDED'] } } }),
            db.certificate.count({ where: { ...where, expiryDate: { gt: soon }, status: { notIn: ['RENEWED', 'SUSPENDED'] } } }),
        ]);

        res.json({ success: true, data: { total, active, expiringSoon, expired } });
    } catch (error) {
        logger.error('Error fetching certificate summary', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch certificate summary' });
    }
});

// GET /:id — Certificate detail
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;

        const certificate = await db.certificate.findUnique({
            where: { id: req.params.id },
            include: { facility: { select: { id: true, name: true, identifier: true } } },
        });

        if (!certificate) {
            res.status(404).json({ success: false, error: 'Certificate not found' });
            return;
        }

        res.json({ success: true, data: { ...certificate, effectiveStatus: computeStatus(certificate) } });
    } catch (error) {
        logger.error('Error fetching certificate', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch certificate' });
    }
});

// POST / — Create certificate
router.post('/', authenticate, authorize(UserRole.SYSTEM_ADMIN), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;
        const { name, certificateNo, category, issuedBy, classSociety, issuedDate, expiryDate, lastEndorsement, nextEndorsement, facilityId, documentUrl, notes } = req.body;

        if (!name || !issuedBy || !issuedDate || !expiryDate || !facilityId) {
            res.status(400).json({ success: false, error: 'name, issuedBy, issuedDate, expiryDate, facilityId are required' });
            return;
        }
        if (category && !VALID_CATEGORIES.includes(category)) {
            res.status(400).json({ success: false, error: `Invalid category` });
            return;
        }
        if (classSociety && !VALID_CLASS_SOCIETIES.includes(classSociety)) {
            res.status(400).json({ success: false, error: 'Invalid classSociety' });
            return;
        }
        if (new Date(expiryDate) <= new Date(issuedDate)) {
            res.status(400).json({ success: false, error: 'expiryDate must be after issuedDate' });
            return;
        }

        const facility = await db.facility.findUnique({ where: { id: facilityId } });
        if (!facility) {
            res.status(404).json({ success: false, error: 'Facility not found' });
            return;
        }

        const parsedExpiry = new Date(expiryDate);
        const certificate = await db.certificate.create({
            data: {
                name,
                certificateNo: certificateNo || null,
                category: category || 'statutory',
                issuedBy,
                classSociety: classSociety || null,
                issuedDate: new Date(issuedDate),
                expiryDate: parsedExpiry,
                lastEndorsement: lastEndorsement ? new Date(lastEndorsement) : null,
                nextEndorsement: nextEndorsement ? new Date(nextEndorsement) : null,
                documentUrl: documentUrl || null,
                notes: notes || null,
                facilityId,
                companyId: user.companyId,
                status: computeStatus({ expiryDate: parsedExpiry, status: 'ACTIVE' }),
            },
            include: { facility: { select: { id: true, name: true } } },
        });

        res.status(201).json({ success: true, data: certificate });
    } catch (error) {
        logger.error('Error creating certificate', { error });
        res.status(500).json({ success: false, error: 'Failed to create certificate' });
    }
});

// PUT /:id — Update certificate
router.put('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;

        const existing = await db.certificate.findUnique({ where: { id: req.params.id } });
        if (!existing) {
            res.status(404).json({ success: false, error: 'Certificate not found' });
            return;
        }

        const { name, certificateNo, category, issuedBy, classSociety, issuedDate, expiryDate, lastEndorsement, nextEndorsement, documentUrl, notes, status } = req.body;

        if (category && !VALID_CATEGORIES.includes(category)) {
            res.status(400).json({ success: false, error: 'Invalid category' });
            return;
        }

        const updateData: any = {};
        if (name !== undefined) updateData.name = name;
        if (certificateNo !== undefined) updateData.certificateNo = certificateNo;
        if (category !== undefined) updateData.category = category;
        if (issuedBy !== undefined) updateData.issuedBy = issuedBy;
        if (classSociety !== undefined) updateData.classSociety = classSociety;
        if (issuedDate !== undefined) updateData.issuedDate = new Date(issuedDate);
        if (expiryDate !== undefined) updateData.expiryDate = new Date(expiryDate);
        if (lastEndorsement !== undefined) updateData.lastEndorsement = lastEndorsement ? new Date(lastEndorsement) : null;
        if (nextEndorsement !== undefined) updateData.nextEndorsement = nextEndorsement ? new Date(nextEndorsement) : null;
        if (documentUrl !== undefined) updateData.documentUrl = documentUrl;
        if (notes !== undefined) updateData.notes = notes;
        if (status !== undefined) updateData.status = status;

        if (expiryDate) {
            updateData.status = computeStatus({ expiryDate: new Date(expiryDate), status: existing.status });
        }

        const certificate = await db.certificate.update({
            where: { id: req.params.id },
            data: updateData,
            include: { facility: { select: { id: true, name: true } } },
        });

        res.json({ success: true, data: certificate });
    } catch (error) {
        logger.error('Error updating certificate', { error });
        res.status(500).json({ success: false, error: 'Failed to update certificate' });
    }
});

// POST /:id/renew — Renew certificate
router.post('/:id/renew', authenticate, authorize(UserRole.SYSTEM_ADMIN), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;
        const { expiryDate, issuedDate, documentUrl, certificateNo } = req.body;

        if (!expiryDate) {
            res.status(400).json({ success: false, error: 'New expiryDate is required' });
            return;
        }

        const existing = await db.certificate.findUnique({ where: { id: req.params.id } });
        if (!existing) {
            res.status(404).json({ success: false, error: 'Certificate not found' });
            return;
        }

        const [_old, newCert] = await db.$transaction([
            db.certificate.update({ where: { id: req.params.id }, data: { status: 'RENEWED' } }),
            db.certificate.create({
                data: {
                    name: existing.name,
                    certificateNo: certificateNo || existing.certificateNo,
                    category: existing.category,
                    issuedBy: existing.issuedBy,
                    classSociety: existing.classSociety,
                    issuedDate: issuedDate ? new Date(issuedDate) : new Date(),
                    expiryDate: new Date(expiryDate),
                    documentUrl: documentUrl || null,
                    notes: `Renewed from certificate ${existing.certificateNo || existing.id}`,
                    facilityId: existing.facilityId,
                    companyId: existing.companyId,
                    status: computeStatus({ expiryDate: new Date(expiryDate), status: 'ACTIVE' }),
                },
                include: { facility: { select: { id: true, name: true } } },
            }),
        ]);

        res.json({ success: true, data: newCert, message: 'Certificate renewed successfully' });
    } catch (error) {
        logger.error('Error renewing certificate', { error });
        res.status(500).json({ success: false, error: 'Failed to renew certificate' });
    }
});

// DELETE /:id — Delete certificate
router.delete('/:id', authenticate, authorize(UserRole.SYSTEM_ADMIN), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId) as any;

        const existing = await db.certificate.findUnique({ where: { id: req.params.id } });
        if (!existing) {
            res.status(404).json({ success: false, error: 'Certificate not found' });
            return;
        }

        await db.certificate.delete({ where: { id: req.params.id } });
        res.json({ success: true, message: 'Certificate deleted' });
    } catch (error) {
        logger.error('Error deleting certificate', { error });
        res.status(500).json({ success: false, error: 'Failed to delete certificate' });
    }
});

export default router;
