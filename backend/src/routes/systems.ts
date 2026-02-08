import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { authenticate, authorize, validateSystemCreate, validateSystemUpdate } from '../middleware';
import { UserRole } from '@prisma/client';

const router = Router();

// List systems (company-scoped via vessel)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const { vesselId } = req.query;

        const whereClause: any = {
            vessel: {
                companyId: user.companyId
            }
        };

        if (vesselId) {
            whereClause.vesselId = vesselId as string;
        }

        // Personnel only see systems on assigned vessels
        if (user.role === UserRole.PERSONNEL) {
            whereClause.vessel.assignments = {
                some: { userId: user.id }
            };
        }

        const systems = await prisma.system.findMany({
            where: whereClause,
            include: {
                vessel: {
                    select: { id: true, name: true }
                },
                machines: {
                    select: { id: true, name: true }
                }
            },
            orderBy: { name: 'asc' }
        });

        res.json({ success: true, data: systems });
    } catch (error) {
        console.error('Error fetching systems:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch systems' });
    }
});

// Get single system (company-scoped)
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;

        const system = await prisma.system.findFirst({
            where: {
                id: req.params.id,
                vessel: {
                    companyId: user.companyId
                }
            },
            include: {
                vessel: true,
                machines: {
                    include: {
                        parts: true
                    }
                }
            }
        });

        if (!system) {
            res.status(404).json({ success: false, error: 'System not found' });
            return;
        }

        res.json({ success: true, data: system });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch system' });
    }
});

// Create system (admin only, verify vessel belongs to company)
router.post('/',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    validateSystemCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const { name, description, vesselId } = req.body;

            // Verify vessel belongs to user's company
            const vessel = await prisma.vessel.findFirst({
                where: { id: vesselId, companyId: req.user!.companyId }
            });
            if (!vessel) {
                res.status(404).json({ success: false, error: 'Vessel not found' });
                return;
            }

            const system = await prisma.system.create({
                data: {
                    name,
                    description,
                    vesselId
                },
                include: {
                    vessel: true
                }
            });

            res.status(201).json({ success: true, data: system });
        } catch (error) {
            console.error('Error creating system:', error);
            res.status(500).json({ success: false, error: 'Failed to create system' });
        }
    }
);

// Update system (admin only, company-scoped)
router.put('/:id',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    validateSystemUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            // Verify system belongs to user's company
            const existing = await prisma.system.findFirst({
                where: { id: req.params.id, vessel: { companyId: req.user!.companyId } }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'System not found' });
                return;
            }

            const { name, description } = req.body;

            const system = await prisma.system.update({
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
    authorize(UserRole.SYSTEM_ADMIN),
    async (req: Request, res: Response) => {
        try {
            const existing = await prisma.system.findFirst({
                where: { id: req.params.id, vessel: { companyId: req.user!.companyId } }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'System not found' });
                return;
            }

            await prisma.system.delete({
                where: { id: req.params.id }
            });

            res.json({ success: true, message: 'System deleted successfully' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to delete system' });
        }
    }
);

export default router;
