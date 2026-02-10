import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { authenticate, authorize, validateFacilityCreate, validateFacilityUpdate } from '../middleware';
import { UserRole } from '@prisma/client';

const router = Router();

// List all facilities (company-scoped)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;

        let whereClause: any = {
            companyId: user.companyId
        };

        // Personnel only see assigned facilities
        if (user.role === UserRole.PERSONNEL) {
            whereClause.assignments = {
                some: { userId: user.id }
            };
        }

        const facilities = await prisma.facility.findMany({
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
        console.error('Error fetching facilities:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch facilities' });
    }
});

// Get single facility detail (company-scoped)
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;

        const facility = await prisma.facility.findFirst({
            where: {
                id: req.params.id,
                companyId: user.companyId
            },
            include: {
                facilityType: true,
                systems: {
                    include: {
                        parts: {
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
            const hasAccess = await prisma.facilityAssignment.findUnique({
                where: {
                    userId_facilityId: {
                        userId: user.id,
                        facilityId: facility.id
                    }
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
    validateFacilityCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const { name, identifier, flag, facilityTypeId } = req.body;

            const facility = await prisma.facility.create({
                data: {
                    name,
                    identifier,
                    flag,
                    facilityTypeId,
                    companyId: req.user!.companyId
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
            console.error('Error creating facility:', error);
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

            const existing = await prisma.facility.findFirst({
                where: { id: req.params.id, companyId: req.user!.companyId }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Facility not found' });
                return;
            }

            const { name, identifier, flag, facilityTypeId, isActive } = req.body;

            const facility = await prisma.facility.update({
                where: { id: req.params.id },
                data: { name, identifier, flag, facilityTypeId, isActive },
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

// Delete facility (admin only, company-scoped)
router.delete('/:id',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    async (req: Request, res: Response) => {
        try {
            const existing = await prisma.facility.findFirst({
                where: { id: req.params.id, companyId: req.user!.companyId }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Facility not found' });
                return;
            }

            await prisma.facility.delete({
                where: { id: req.params.id }
            });

            res.json({ success: true, message: 'Facility deleted successfully' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to delete facility' });
        }
    }
);

export default router;
