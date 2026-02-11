import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { authenticate, validateMaintenanceCreate, validateMaintenanceReview } from '../middleware';
import { UserRole, MaintenanceStatus } from '@prisma/client';
import { notifyMaintenanceReview } from '../utils/notifications';

const router = Router();

// List maintenance records (company-scoped)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const { partId, facilityId, status, maintenanceTypeId, page = 1, limit = 20 } = req.query;

        let whereClause: any = {
            part: {
                system: {
                    facility: {
                        companyId: user.companyId
                    }
                }
            }
        };

        if (partId) whereClause.partId = partId as string;

        if (facilityId) {
            whereClause.part = {
                ...whereClause.part,
                system: {
                    ...whereClause.part.system,
                    facilityId: facilityId as string
                }
            };
        }

        if (maintenanceTypeId) {
            whereClause.maintenanceTypeId = maintenanceTypeId as string;
        }

        if (status && status !== 'OVERDUE') {
            whereClause.status = status as MaintenanceStatus;
        }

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
                assignments: { some: { userId: user.id } }
            };
        }

        const skip = (Number(page) - 1) * Number(limit);

        const [records, total] = await Promise.all([
            prisma.maintenanceRecord.findMany({
                where: whereClause,
                include: {
                    part: {
                        include: {
                            system: {
                                include: {
                                    facility: { select: { id: true, name: true } }
                                }
                            }
                        }
                    },
                    maintenanceType: { select: { id: true, name: true, color: true } },
                    performedBy: { select: { id: true, name: true, rank: true } },
                    approvedBy: { select: { id: true, name: true } },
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

// Get single maintenance record
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;

        const record = await prisma.maintenanceRecord.findFirst({
            where: {
                id: req.params.id,
                part: { system: { facility: { companyId: user.companyId } } }
            },
            include: {
                part: {
                    include: {
                        system: { include: { facility: true } }
                    }
                },
                maintenanceType: true,
                performedBy: { select: { id: true, name: true, rank: true, email: true } },
                approvedBy: { select: { id: true, name: true } },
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

// Create maintenance record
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
            const { partId, performedDate, performedTime, workDescription, notes, maintenanceTypeId } = req.body;

            // Verify part belongs to user's company
            const part = await prisma.part.findFirst({
                where: {
                    id: partId,
                    system: { facility: { companyId: user.companyId } }
                }
            });

            if (!part) {
                res.status(404).json({ success: false, error: 'Part not found' });
                return;
            }

            // Personnel must have part assignment
            if (user.role === UserRole.PERSONNEL) {
                const hasAccess = await prisma.partAssignment.findUnique({
                    where: { userId_partId: { userId: user.id, partId } }
                });
                if (!hasAccess) {
                    res.status(403).json({ success: false, error: 'No access to this part' });
                    return;
                }
            }

            const record = await prisma.maintenanceRecord.create({
                data: {
                    partId,
                    performedDate: new Date(performedDate),
                    performedTime,
                    workDescription,
                    notes,
                    maintenanceTypeId: maintenanceTypeId || null,
                    performedById: user.id,
                    status: MaintenanceStatus.PENDING,
                    companyId: user.companyId
                },
                include: {
                    part: true,
                    maintenanceType: true,
                    performedBy: { select: { id: true, name: true } }
                }
            });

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
        const { workDescription, notes, performedDate, performedTime, maintenanceTypeId } = req.body;

        const record = await prisma.maintenanceRecord.findFirst({
            where: {
                id: req.params.id,
                part: { system: { facility: { companyId: user.companyId } } }
            }
        });

        if (!record) {
            res.status(404).json({ success: false, error: 'Record not found' });
            return;
        }

        if (record.performedById !== user.id && user.role !== UserRole.SYSTEM_ADMIN) {
            res.status(403).json({ success: false, error: 'Cannot edit this record' });
            return;
        }

        if (record.status !== MaintenanceStatus.PENDING) {
            res.status(403).json({ success: false, error: 'Cannot edit a reviewed record' });
            return;
        }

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
        if (maintenanceTypeId !== undefined) updateData.maintenanceTypeId = maintenanceTypeId;

        const updated = await prisma.maintenanceRecord.update({
            where: { id: req.params.id },
            data: updateData,
            include: {
                part: true,
                maintenanceType: true,
                performedBy: { select: { id: true, name: true } }
            }
        });

        res.json({ success: true, data: updated });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to update maintenance record' });
    }
});

// Review maintenance record (approve/reject)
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

            // Dynamic approval rights: admin or rank with canApprove
            const hasApprovalRights =
                user.role === UserRole.SYSTEM_ADMIN ||
                (user.rank && (user.rank as any).canApprove === true);

            if (!hasApprovalRights) {
                res.status(403).json({ success: false, error: 'No approval rights' });
                return;
            }

            const existing = await prisma.maintenanceRecord.findFirst({
                where: {
                    id: req.params.id,
                    part: { system: { facility: { companyId: user.companyId } } }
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
                    maintenanceType: true,
                    performedBy: { select: { id: true, name: true } },
                    approvedBy: { select: { id: true, name: true } }
                }
            });

            // Update part dates when APPROVED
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

            try {
                await notifyMaintenanceReview(req.params.id, status as 'APPROVED' | 'REJECTED', user.name);
            } catch (notifErr) {
                console.error('Failed to send review notification:', notifErr);
            }

            res.json({ success: true, data: record });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to update maintenance record' });
        }
    }
);

// Delete maintenance record
router.delete('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;

        const record = await prisma.maintenanceRecord.findFirst({
            where: {
                id: req.params.id,
                part: { system: { facility: { companyId: user.companyId } } }
            }
        });

        if (!record) {
            res.status(404).json({ success: false, error: 'Record not found' });
            return;
        }

        if (record.performedById !== user.id && user.role !== UserRole.SYSTEM_ADMIN) {
            res.status(403).json({ success: false, error: 'Cannot delete this record' });
            return;
        }

        if (record.status === MaintenanceStatus.APPROVED && user.role !== UserRole.SYSTEM_ADMIN) {
            res.status(403).json({ success: false, error: 'Cannot delete approved record' });
            return;
        }

        await prisma.maintenanceRecord.delete({ where: { id: req.params.id } });
        res.json({ success: true, message: 'Record deleted successfully' });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to delete maintenance record' });
    }
});

export default router;
