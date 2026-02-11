import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { authenticate, authorize, validateSystemCreate, validateSystemUpdate } from '../middleware';
import { UserRole } from '@prisma/client';

const router = Router();

// List systems (company-scoped via facility)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const { facilityId } = req.query;

        const whereClause: any = {
            facility: {
                companyId: user.companyId
            }
        };

        if (facilityId) {
            whereClause.facilityId = facilityId as string;
        }

        // Personnel only see systems on assigned facilities
        if (user.role === UserRole.PERSONNEL) {
            whereClause.facility.assignments = {
                some: { userId: user.id }
            };
        }

        const systems = await prisma.system.findMany({
            where: whereClause,
            include: {
                facility: {
                    select: { id: true, name: true }
                },
                parts: {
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
                facility: {
                    companyId: user.companyId
                }
            },
            include: {
                facility: true,
                parts: true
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

// Create system (admin only, verify facility belongs to company)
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

            const { name, description, facilityId } = req.body;

            // Verify facility belongs to user's company
            const facility = await prisma.facility.findFirst({
                where: { id: facilityId, companyId: req.user!.companyId }
            });
            if (!facility) {
                res.status(404).json({ success: false, error: 'Facility not found' });
                return;
            }

            const system = await prisma.system.create({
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
                where: { id: req.params.id, facility: { companyId: req.user!.companyId } }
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
                where: { id: req.params.id, facility: { companyId: req.user!.companyId } }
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
