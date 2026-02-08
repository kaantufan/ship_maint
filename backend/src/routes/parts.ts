import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { authenticate, authorize, validatePartCreate, validatePartUpdate } from '../middleware';
import { UserRole } from '@prisma/client';

const router = Router();

// List parts (company-scoped via machine → system → vessel)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const { machineId, vesselId } = req.query;
        const user = req.user!;

        let whereClause: any = {
            machine: {
                system: {
                    vessel: {
                        companyId: user.companyId
                    }
                }
            }
        };

        if (machineId) {
            whereClause.machineId = machineId as string;
        }

        if (vesselId) {
            whereClause.machine = {
                ...whereClause.machine,
                system: {
                    ...whereClause.machine.system,
                    vesselId: vesselId as string
                }
            };
        }

        // Personnel only see assigned parts
        if (user.role === UserRole.PERSONNEL) {
            whereClause.assignments = {
                some: { userId: user.id }
            };
        }

        const parts = await prisma.part.findMany({
            where: whereClause,
            include: {
                machine: {
                    include: {
                        system: {
                            include: {
                                vessel: {
                                    select: { id: true, name: true }
                                }
                            }
                        }
                    }
                },
                maintenanceRecords: {
                    take: 1,
                    orderBy: { performedDate: 'desc' },
                    select: { performedDate: true, status: true }
                }
            },
            orderBy: { name: 'asc' }
        });

        // Calculate maintenance status
        const partsWithStatus = parts.map(part => {
            const now = new Date();
            const nextDue = part.nextMaintenanceDate;
            let maintenanceStatus = 'OK';
            let daysRemaining = null;

            if (nextDue) {
                const diff = Math.ceil((nextDue.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
                daysRemaining = diff;

                if (diff < 0) {
                    maintenanceStatus = 'OVERDUE';
                } else if (diff <= part.warningDaysBefore) {
                    maintenanceStatus = 'WARNING';
                }
            }

            return {
                ...part,
                maintenanceStatus,
                daysRemaining
            };
        });

        res.json({ success: true, data: partsWithStatus });
    } catch (error) {
        console.error('Error fetching parts:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch parts' });
    }
});

// Get single part detail (company-scoped)
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;

        const part = await prisma.part.findFirst({
            where: {
                id: req.params.id,
                machine: {
                    system: {
                        vessel: {
                            companyId: user.companyId
                        }
                    }
                }
            },
            include: {
                machine: {
                    include: {
                        system: {
                            include: { vessel: true }
                        }
                    }
                },
                maintenanceRecords: {
                    include: {
                        performedBy: {
                            select: { id: true, name: true, rank: true }
                        },
                        approvedBy: {
                            select: { id: true, name: true }
                        },
                        documents: true,
                        photos: true
                    },
                    orderBy: { performedDate: 'desc' }
                },
                assignments: {
                    include: {
                        user: {
                            select: { id: true, name: true, rank: true }
                        }
                    }
                }
            }
        });

        if (!part) {
            res.status(404).json({ success: false, error: 'Part not found' });
            return;
        }

        res.json({ success: true, data: part });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch part' });
    }
});

// Create part (admin only, verify machine belongs to company)
router.post('/',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    validatePartCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const {
                name,
                partNumber,
                description,
                criticality,
                maintenanceIntervalDays,
                warningDaysBefore,
                machineId
            } = req.body;

            // Verify machine belongs to user's company
            const machine = await prisma.machine.findFirst({
                where: { id: machineId, system: { vessel: { companyId: req.user!.companyId } } }
            });
            if (!machine) {
                res.status(404).json({ success: false, error: 'Machine not found' });
                return;
            }

            const part = await prisma.part.create({
                data: {
                    name,
                    partNumber,
                    description,
                    criticality: criticality || 'MEDIUM',
                    maintenanceIntervalDays: maintenanceIntervalDays || 90,
                    warningDaysBefore: warningDaysBefore || 7,
                    machineId
                },
                include: {
                    machine: true
                }
            });

            res.status(201).json({ success: true, data: part });
        } catch (error) {
            console.error('Error creating part:', error);
            res.status(500).json({ success: false, error: 'Failed to create part' });
        }
    }
);

// Update part (admin only, company-scoped)
router.put('/:id',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    validatePartUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const existing = await prisma.part.findFirst({
                where: { id: req.params.id, machine: { system: { vessel: { companyId: req.user!.companyId } } } }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Part not found' });
                return;
            }

            const {
                name,
                partNumber,
                description,
                criticality,
                maintenanceIntervalDays,
                warningDaysBefore
            } = req.body;

            const part = await prisma.part.update({
                where: { id: req.params.id },
                data: {
                    name,
                    partNumber,
                    description,
                    criticality,
                    maintenanceIntervalDays,
                    warningDaysBefore
                }
            });

            res.json({ success: true, data: part });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to update part' });
        }
    }
);

// Delete part (admin only, company-scoped)
router.delete('/:id',
    authenticate,
    authorize(UserRole.SYSTEM_ADMIN),
    async (req: Request, res: Response) => {
        try {
            const existing = await prisma.part.findFirst({
                where: { id: req.params.id, machine: { system: { vessel: { companyId: req.user!.companyId } } } }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Part not found' });
                return;
            }

            await prisma.part.delete({
                where: { id: req.params.id }
            });

            res.json({ success: true, message: 'Part deleted successfully' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to delete part' });
        }
    }
);

export default router;
