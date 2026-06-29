import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import {authenticate, requireRole, validateSystemCreate, validateSystemUpdate} from '../middleware';
import { assertFacilityAccess } from '../middleware/facilityAccess';
import { UserRole } from '@prisma/client';
import logger from '../config/logger';

const router = Router();

// List systems (company-scoped via extension)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const { facilityId } = req.query;

        const whereClause: any = { deletedAt: null };

        if (facilityId) {
            whereClause.facilityId = facilityId as string;
        }

        // Personnel only see systems on assigned facilities (VIEWER/REQUESTER too, run-2)
        if (user.role === UserRole.TECHNICIAN || user.role === UserRole.VIEWER || user.role === UserRole.REQUESTER) {
            whereClause.facility = {
                assignments: {
                    some: { userId: user.id }
                }
            };
        }

        const systems = await db.system.findMany({
            where: whereClause,
            include: {
                facility: {
                    select: { id: true, name: true }
                },
                parts: {
                    where: { deletedAt: null },
                    select: { id: true, name: true }
                }
            },
            orderBy: { name: 'asc' }
        });

        res.json({ success: true, data: systems });
    } catch (error) {
        logger.error('Error fetching systems', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch systems' });
    }
});

// Get single system (company-scoped)
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);

        const system = await db.system.findFirst({
            where: { id: req.params.id, deletedAt: null },
            include: {
                facility: true,
                parts: { where: { deletedAt: null } }
            }
        });

        if (!system) {
            res.status(404).json({ success: false, error: 'System not found' });
            return;
        }

        // run-2 #5 — facility isolation on single-system fetch
        const isAdmin = req.user!.role === UserRole.SUPER_ADMIN || req.user!.role === UserRole.ADMIN;
        if (!isAdmin && system.facilityId && !(await assertFacilityAccess(req.user!, system.facilityId))) {
            res.status(403).json({ success: false, error: 'No access to this system' });
            return;
        }

        res.json({ success: true, data: system });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch system' });
    }
});

// Create system (admin only, verify facility belongs to company)
router.post('/',
    authenticate,
    requireRole('ADMIN'),
    validateSystemCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const { name, description: rawDesc, facilityId } = req.body;

            // Verify facility belongs to user's company (extension handles scoping)
            const facility = await db.facility.findFirst({
                where: { id: facilityId, deletedAt: null }
            });
            if (!facility) {
                res.status(404).json({ success: false, error: 'Facility not found' });
                return;
            }

            const description = rawDesc?.trim() || null;

            const system = await db.system.create({
                data: {
                    name,
                    description,
                    facilityId,
                    companyId: req.user!.companyId
                },
                include: {
                    facility: true
                }
            });

            res.status(201).json({ success: true, data: system });
        } catch (error) {
            logger.error('Error creating system', { error });
            res.status(500).json({ success: false, error: 'Failed to create system' });
        }
    }
);

// Update system (admin only, company-scoped)
router.put('/:id',
    authenticate,
    requireRole('ADMIN'),
    validateSystemUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);

            const existing = await db.system.findFirst({
                where: { id: req.params.id, deletedAt: null }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'System not found' });
                return;
            }

            const { name, description: rawDesc } = req.body;
            const description = rawDesc !== undefined ? (rawDesc?.trim() || null) : undefined;

            const system = await db.system.update({
                where: { id: req.params.id },
                data: { name, description }
            });

            res.json({ success: true, data: system });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to update system' });
        }
    }
);

// Delete system (admin only, company-scoped)
router.delete('/:id',
    authenticate,
    requireRole('ADMIN'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);

            const existing = await db.system.findFirst({
                where: { id: req.params.id, deletedAt: null }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'System not found' });
                return;
            }

            await db.system.update({
                where: { id: req.params.id },
                data: { deletedAt: new Date() }
            });

            res.json({ success: true, message: 'System deleted successfully' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to delete system' });
        }
    }
);

export default router;
