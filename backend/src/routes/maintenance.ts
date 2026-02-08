import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { authenticate, validateMaintenanceCreate, validateMaintenanceReview } from '../middleware';
import { UserRole, MaintenanceStatus, PersonnelRank } from '@prisma/client';

const router = Router();

// List maintenance records (company-scoped)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const { partId, vesselId, status, page = 1, limit = 20 } = req.query;

        let whereClause: any = {
            part: {
                machine: {
                    system: {
                        vessel: {
                            companyId: user.companyId
                        }
                    }
                }
            }
        };

        if (partId) {
            whereClause.partId = partId as string;
        }

        if (vesselId) {
            whereClause.part = {
                ...whereClause.part,
                machine: {
                    ...whereClause.part.machine,
                    system: {
                        ...whereClause.part.machine.system,
                        vesselId: vesselId as string
                    }
                }
            };
        }

        if (status && status !== 'OVERDUE') {
            whereClause.status = status as MaintenanceStatus;
        }

        // OVERDUE is not a DB status — filter by parts whose nextMaintenanceDate is past
        if (status === 'OVERDUE') {
            whereClause.part = {
                ...whereClause.part,
                nextMaintenanceDate: { lt: new Date() }
            };
        }

        // Personnel only see records for assigned parts
        if (user.role === UserRole.PERSONNEL) {
            whereClause.part = {
                ...whereClause.part,
                assignments: {
                    some: { userId: user.id }
                }
            };
        }

        const skip = (Number(page) - 1) * Number(limit);

        const [records, total] = await Promise.all([
            prisma.maintenanceRecord.findMany({
                where: whereClause,
                include: {
                    part: {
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
                            }
                        }
                    },
                    performedBy: {
                        select: { id: true, name: true, rank: true }
                    },
                    approvedBy: {
                        select: { id: true, name: true }
                    },
                    documents: true,
                    photos: true
                },
                orderBy: { performedDate: 'desc' },
                skip,
                take: Number(limit)
            }),
            prisma.maintenanceRecord.count({ where: whereClause })
        ]);

        res.json({
            success: true,
            data: records,
            pagination: {
                page: Number(page),
                limit: Number(limit),
                total,
                pages: Math.ceil(total / Number(limit))
            }
        });
    } catch (error) {
        console.error('Error fetching maintenance records:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch maintenance records' });
    }
});

// Get single maintenance record (company-scoped)
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;

        const record = await prisma.maintenanceRecord.findFirst({
            where: {
                id: req.params.id,
                part: {
                    machine: {
                        system: {
                            vessel: {
                                companyId: user.companyId
                            }
                        }
                    }
                }
            },
            include: {
                part: {
                    include: {
                        machine: {
                            include: {
                                system: {
                                    include: { vessel: true }
                                }
                            }
                        }
                    }
                },
                performedBy: {
                    select: { id: true, name: true, rank: true, email: true }
                },
                approvedBy: {
                    select: { id: true, name: true }
                },
                documents: true,
                photos: true
            }
        });

        if (!record) {
            res.status(404).json({ success: false, error: 'Maintenance record not found' });
            return;
        }

        res.json({ success: true, data: record });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch maintenance record' });
    }
});

// Create maintenance record (company-scoped + part access check)
router.post('/',
    authenticate,
    validateMaintenanceCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const { partId, performedDate, performedTime, workDescription, notes } = req.body;

            // Verify part belongs to user's company
            const part = await prisma.part.findFirst({
                where: {
                    id: partId,
                    machine: { system: { vessel: { companyId: user.companyId } } }
                }
            });

            if (!part) {
                res.status(404).json({ success: false, error: 'Part not found' });
                return;
            }

            // Personnel must have part assignment
            if (user.role === UserRole.PERSONNEL) {
                const hasAccess = await prisma.partAssignment.findUnique({
                    where: {
                        userId_partId: {
                            userId: user.id,
                            partId
                        }
                    }
                });

                if (!hasAccess) {
                    res.status(403).json({ success: false, error: 'No access to this part' });
                    return;
                }
            }

            // Create maintenance record
            const record = await prisma.maintenanceRecord.create({
                data: {
                    partId,
                    performedDate: new Date(performedDate),
                    performedTime,
                    workDescription,
                    notes,
                    performedById: user.id,
                    status: MaintenanceStatus.PENDING
                },
                include: {
                    part: true,
                    performedBy: {
                        select: { id: true, name: true }
                    }
                }
            });

            // NOTE: Do NOT update part dates on creation.
            // Dates are only updated when the record is APPROVED via review.

            res.status(201).json({ success: true, data: record });
        } catch (error) {
            console.error('Error creating maintenance record:', error);
            res.status(500).json({ success: false, error: 'Failed to create maintenance record' });
        }
    }
);

// Update maintenance record (within 24h edit window, own records only)
router.put('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const { workDescription, notes, performedDate, performedTime } = req.body;

        const record = await prisma.maintenanceRecord.findFirst({
            where: {
                id: req.params.id,
                part: { machine: { system: { vessel: { companyId: user.companyId } } } }
            }
        });

        if (!record) {
            res.status(404).json({ success: false, error: 'Record not found' });
            return;
        }

        // Only own records can be edited (admin can edit any within company)
        if (record.performedById !== user.id && user.role !== UserRole.SYSTEM_ADMIN) {
            res.status(403).json({ success: false, error: 'Cannot edit this record' });
            return;
        }

        // Cannot edit approved/rejected records
        if (record.status !== MaintenanceStatus.PENDING) {
            res.status(403).json({ success: false, error: 'Cannot edit a reviewed record' });
            return;
        }

        // 24-hour edit window check (admin exempt)
        if (user.role !== UserRole.SYSTEM_ADMIN) {
            const hoursSinceCreation = (Date.now() - record.createdAt.getTime()) / (1000 * 60 * 60);
            if (hoursSinceCreation > 24) {
                res.status(403).json({ success: false, error: 'Edit window has expired (24 hours)' });
                return;
            }
        }

        const updateData: any = {};
        if (workDescription !== undefined) updateData.workDescription = workDescription;
        if (notes !== undefined) updateData.notes = notes;
        if (performedDate !== undefined) updateData.performedDate = new Date(performedDate);
        if (performedTime !== undefined) updateData.performedTime = performedTime;

        const updated = await prisma.maintenanceRecord.update({
            where: { id: req.params.id },
            data: updateData,
            include: {
                part: true,
                performedBy: { select: { id: true, name: true } }
            }
        });

        res.json({ success: true, data: updated });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to update maintenance record' });
    }
});

// Review maintenance record (approve/reject — Chief Engineer or Admin only)
router.patch('/:id/review',
    authenticate,
    validateMaintenanceReview,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const { status, reviewComment } = req.body;

            // Authorization check
            const hasApprovalRights =
                user.role === UserRole.SYSTEM_ADMIN ||
                (user.role === UserRole.PERSONNEL && user.rank === PersonnelRank.CHIEF_ENGINEER);

            if (!hasApprovalRights) {
                res.status(403).json({ success: false, error: 'No approval rights' });
                return;
            }

            // Verify record belongs to company
            const existing = await prisma.maintenanceRecord.findFirst({
                where: {
                    id: req.params.id,
                    part: { machine: { system: { vessel: { companyId: user.companyId } } } }
                },
                include: { part: true }
            });

            if (!existing) {
                res.status(404).json({ success: false, error: 'Record not found' });
                return;
            }

            const record = await prisma.maintenanceRecord.update({
                where: { id: req.params.id },
                data: {
                    status: status as MaintenanceStatus,
                    reviewComment,
                    approvedById: user.id,
                    approvedAt: new Date()
                },
                include: {
                    part: true,
                    performedBy: {
                        select: { id: true, name: true }
                    },
                    approvedBy: {
                        select: { id: true, name: true }
                    }
                }
            });

            // Only update part dates when APPROVED
            if (status === 'APPROVED') {
                const nextDate = new Date(existing.performedDate);
                nextDate.setDate(nextDate.getDate() + existing.part.maintenanceIntervalDays);

                await prisma.part.update({
                    where: { id: existing.partId },
                    data: {
                        lastMaintenanceDate: existing.performedDate,
                        nextMaintenanceDate: nextDate
                    }
                });
            }

            res.json({ success: true, data: record });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to update maintenance record' });
        }
    }
);

// Delete maintenance record (own record or admin, company-scoped)
router.delete('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;

        const record = await prisma.maintenanceRecord.findFirst({
            where: {
                id: req.params.id,
                part: { machine: { system: { vessel: { companyId: user.companyId } } } }
            }
        });

        if (!record) {
            res.status(404).json({ success: false, error: 'Record not found' });
            return;
        }

        // Only own record or admin can delete
        if (record.performedById !== user.id && user.role !== UserRole.SYSTEM_ADMIN) {
            res.status(403).json({ success: false, error: 'Cannot delete this record' });
            return;
        }

        // Cannot delete approved records (except admin)
        if (record.status === MaintenanceStatus.APPROVED && user.role !== UserRole.SYSTEM_ADMIN) {
            res.status(403).json({ success: false, error: 'Cannot delete approved record' });
            return;
        }

        await prisma.maintenanceRecord.delete({
            where: { id: req.params.id }
        });

        res.json({ success: true, message: 'Record deleted successfully' });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to delete maintenance record' });
    }
});

export default router;
