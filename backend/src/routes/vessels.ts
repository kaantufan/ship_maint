import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { authenticate, authorize, validateVesselCreate, validateVesselUpdate } from '../middleware';
import { UserRole } from '@prisma/client';

const router = Router();

// List all vessels (company-scoped)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;

        let whereClause: any = {
            companyId: user.companyId
        };

        // Personnel only see assigned vessels
        if (user.role === UserRole.PERSONNEL) {
            whereClause.assignments = {
                some: { userId: user.id }
            };
        }

        const vessels = await prisma.vessel.findMany({
            where: whereClause,
            include: {
                systems: {
                    select: { id: true, name: true }
                },
                _count: {
                    select: { systems: true }
                }
            },
            orderBy: { name: 'asc' }
        });

        res.json({ success: true, data: vessels });
    } catch (error) {
        console.error('Error fetching vessels:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch vessels' });
    }
});

// Get single vessel detail (company-scoped)
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;

        const vessel = await prisma.vessel.findFirst({
            where: {
                id: req.params.id,
                companyId: user.companyId
            },
            include: {
                systems: {
                    include: {
                        machines: {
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
                }
            }
        });

        if (!vessel) {
            res.status(404).json({ success: false, error: 'Vessel not found' });
            return;
        }

        // Personnel must be assigned to this vessel
        if (user.role === UserRole.PERSONNEL) {
            const hasAccess = await prisma.vesselAssignment.findUnique({
                where: {
                    userId_vesselId: {
                        userId: user.id,
                        vesselId: vessel.id
                    }
                }
            });
            if (!hasAccess) {
                res.status(403).json({ success: false, error: 'No access to this vessel' });
                return;
            }
        }

        res.json({ success: true, data: vessel });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch vessel' });
    }
});

// Create vessel (admin only)
router.post('/',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    validateVesselCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const { name, imoNumber, flag, vesselType } = req.body;

            const vessel = await prisma.vessel.create({
                data: {
                    name,
                    imoNumber,
                    flag,
                    vesselType,
                    companyId: req.user!.companyId
                }
            });

            res.status(201).json({ success: true, data: vessel });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: 'IMO number already exists' });
                return;
            }
            console.error('Error creating vessel:', error);
            res.status(500).json({ success: false, error: 'Failed to create vessel' });
        }
    }
);

// Update vessel (admin only, company-scoped)
router.put('/:id',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    validateVesselUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            // Verify vessel belongs to user's company
            const existing = await prisma.vessel.findFirst({
                where: { id: req.params.id, companyId: req.user!.companyId }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Vessel not found' });
                return;
            }

            const { name, imoNumber, flag, vesselType, isActive } = req.body;

            const vessel = await prisma.vessel.update({
                where: { id: req.params.id },
                data: { name, imoNumber, flag, vesselType, isActive }
            });

            res.json({ success: true, data: vessel });
        } catch (error: any) {
            if (error.code === 'P2002') {
                res.status(400).json({ success: false, error: 'IMO number already exists' });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to update vessel' });
        }
    }
);

// Delete vessel (admin only, company-scoped)
router.delete('/:id',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    async (req: Request, res: Response) => {
        try {
            // Verify vessel belongs to user's company
            const existing = await prisma.vessel.findFirst({
                where: { id: req.params.id, companyId: req.user!.companyId }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Vessel not found' });
                return;
            }

            await prisma.vessel.delete({
                where: { id: req.params.id }
            });

            res.json({ success: true, message: 'Vessel deleted successfully' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to delete vessel' });
        }
    }
);

export default router;
