import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { authenticate, authorize, validateMachineCreate, validateMachineUpdate } from '../middleware';
import { UserRole } from '@prisma/client';

const router = Router();

// List machines (company-scoped via system → vessel)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const { systemId } = req.query;

        const whereClause: any = {
            system: {
                vessel: {
                    companyId: user.companyId
                }
            }
        };

        if (systemId) {
            whereClause.systemId = systemId as string;
        }

        const machines = await prisma.machine.findMany({
            where: whereClause,
            include: {
                system: {
                    include: {
                        vessel: {
                            select: { id: true, name: true }
                        }
                    }
                },
                parts: {
                    select: { id: true, name: true, criticality: true }
                }
            },
            orderBy: { name: 'asc' }
        });

        res.json({ success: true, data: machines });
    } catch (error) {
        console.error('Error fetching machines:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch machines' });
    }
});

// Get single machine (company-scoped)
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;

        const machine = await prisma.machine.findFirst({
            where: {
                id: req.params.id,
                system: {
                    vessel: {
                        companyId: user.companyId
                    }
                }
            },
            include: {
                system: {
                    include: { vessel: true }
                },
                parts: {
                    include: {
                        maintenanceRecords: {
                            take: 5,
                            orderBy: { performedDate: 'desc' }
                        }
                    }
                }
            }
        });

        if (!machine) {
            res.status(404).json({ success: false, error: 'Machine not found' });
            return;
        }

        res.json({ success: true, data: machine });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch machine' });
    }
});

// Create machine (admin only, verify system belongs to company)
router.post('/',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    validateMachineCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const { name, manufacturer, model, serialNumber, description, systemId } = req.body;

            // Verify system belongs to user's company
            const system = await prisma.system.findFirst({
                where: { id: systemId, vessel: { companyId: req.user!.companyId } }
            });
            if (!system) {
                res.status(404).json({ success: false, error: 'System not found' });
                return;
            }

            const machine = await prisma.machine.create({
                data: {
                    name,
                    manufacturer,
                    model,
                    serialNumber,
                    description,
                    systemId
                },
                include: {
                    system: true
                }
            });

            res.status(201).json({ success: true, data: machine });
        } catch (error) {
            console.error('Error creating machine:', error);
            res.status(500).json({ success: false, error: 'Failed to create machine' });
        }
    }
);

// Update machine (admin only, company-scoped)
router.put('/:id',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    validateMachineUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const existing = await prisma.machine.findFirst({
                where: { id: req.params.id, system: { vessel: { companyId: req.user!.companyId } } }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Machine not found' });
                return;
            }

            const { name, manufacturer, model, serialNumber, description } = req.body;

            const machine = await prisma.machine.update({
                where: { id: req.params.id },
                data: { name, manufacturer, model, serialNumber, description }
            });

            res.json({ success: true, data: machine });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to update machine' });
        }
    }
);

// Delete machine (admin only, company-scoped)
router.delete('/:id',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    async (req: Request, res: Response) => {
        try {
            const existing = await prisma.machine.findFirst({
                where: { id: req.params.id, system: { vessel: { companyId: req.user!.companyId } } }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Machine not found' });
                return;
            }

            await prisma.machine.delete({
                where: { id: req.params.id }
            });

            res.json({ success: true, message: 'Machine deleted successfully' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to delete machine' });
        }
    }
);

export default router;
