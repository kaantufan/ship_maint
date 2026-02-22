import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, authorize, validateFacilityCreate, validateFacilityUpdate, checkFacilityLimit } from '../middleware';
import { UserRole } from '@prisma/client';
import logger from '../config/logger';

const router = Router();

// List all facilities (company-scoped)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);

        let whereClause: any = { deletedAt: null };

        // Personnel only see assigned facilities
        if (user.role === UserRole.PERSONNEL) {
            whereClause.assignments = {
                some: { userId: user.id }
            };
        }

        const facilities = await db.facility.findMany({
            where: whereClause,
            include: {
                facilityType: {
                    select: { id: true, name: true }
                },
                systems: {
                    select: { id: true, name: true }
                },
                _count: {
                    select: { systems: true }
                }
            },
            orderBy: { name: 'asc' }
        });

        res.json({ success: true, data: facilities });
    } catch (error) {
        logger.error('Error fetching facilities', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch facilities' });
    }
});

// Get single facility detail (company-scoped)
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);

        const facility = await db.facility.findFirst({
            where: { id: req.params.id, deletedAt: null },
            include: {
                facilityType: true,
                systems: {
                    where: { deletedAt: null },
                    include: {
                        parts: {
                            where: { deletedAt: null },
                            select: {
                                id: true,
                                name: true,
                                criticality: true,
                                nextMaintenanceDate: true,
                                warningDaysBefore: true,
                                maintenanceIntervalDays: true,
                                partNumber: true
                            }
                        }
                    }
                }
            }
        });

        if (!facility) {
            res.status(404).json({ success: false, error: 'Facility not found' });
            return;
        }

        // Personnel must be assigned to this facility
        if (user.role === UserRole.PERSONNEL) {
            const hasAccess = await db.facilityAssignment.findFirst({
                where: {
                    userId: user.id,
                    facilityId: facility.id
                }
            });
            if (!hasAccess) {
                res.status(403).json({ success: false, error: 'No access to this facility' });
                return;
            }
        }

        res.json({ success: true, data: facility });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch facility' });
    }
});

// Create facility (admin only)
router.post('/',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    checkFacilityLimit,
    validateFacilityCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const { name, identifier, flag, facilityTypeId } = req.body;

            const facility = await db.facility.create({
                data: {
                    name,
                    identifier: identifier?.trim() || null,
                    flag: flag?.trim() || null,
                    facilityTypeId: facilityTypeId || null,
                    companyId: req.user!.companyId,
                },
                include: {
                    facilityType: true
                }
            });

            res.status(201).json({ success: true, data: facility });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: 'Identifier already exists' });
                return;
            }
            logger.error('Error creating facility', { error });
            res.status(500).json({ success: false, error: 'Failed to create facility' });
        }
    }
);

// Update facility (admin only, company-scoped)
router.put('/:id',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    validateFacilityUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);

            const existing = await db.facility.findFirst({
                where: { id: req.params.id, deletedAt: null }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Facility not found' });
                return;
            }

            const { name, identifier, flag, facilityTypeId, isActive } = req.body;

            const facility = await db.facility.update({
                where: { id: req.params.id },
                data: {
                    name,
                    identifier: identifier !== undefined ? (identifier?.trim() || null) : undefined,
                    flag: flag !== undefined ? (flag?.trim() || null) : undefined,
                    facilityTypeId: facilityTypeId !== undefined ? (facilityTypeId || null) : undefined,
                    isActive,
                },
                include: { facilityType: true }
            });

            res.json({ success: true, data: facility });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: 'Identifier already exists' });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to update facility' });
        }
    }
);

// Delete facility (admin only, company-scoped) — soft delete
router.delete('/:id',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);

            const existing = await db.facility.findFirst({
                where: { id: req.params.id, deletedAt: null },
                include: {
                    _count: { select: { systems: true } }
                }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Facility not found' });
                return;
            }

            // Warn about cascading impact
            if (existing._count.systems > 0) {
                const systemCount = existing._count.systems;
                logger.warn(`Soft-deleting facility ${existing.id} with ${systemCount} systems`);
            }

            // Soft delete instead of hard delete
            await db.facility.update({
                where: { id: req.params.id },
                data: { deletedAt: new Date() }
            });

            res.json({ success: true, message: 'Facility deleted successfully' });
        } catch (error) {
            logger.error('Error deleting facility', { error });
            res.status(500).json({ success: false, error: 'Failed to delete facility' });
        }
    }
);

export default router;
