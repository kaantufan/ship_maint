import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { prisma } from '../config/database';
import { authenticate, hasPermission } from '../middleware';
import { UserRole, WorkOrderStatus } from '@prisma/client';
import { createNotification } from '../utils/notifications';
import {
    validateWorkOrderCreate,
    validateWorkOrderUpdate,
    validateWorkOrderStatusChange,
    validateChecklistItem
} from '../middleware/validators';

const router = Router();

// ============================================
// HELPER: Generate next work order number
// ============================================
async function generateWorkOrderNumber(companyId: string): Promise<string> {
    const year = new Date().getFullYear();
    const prefix = `WO-${year}-`;

    const lastWO = await prisma.workOrder.findFirst({
        where: {
            companyId,
            workOrderNumber: { startsWith: prefix }
        },
        orderBy: { workOrderNumber: 'desc' }
    });

    if (!lastWO) return `${prefix}0001`;

    const lastNum = parseInt(lastWO.workOrderNumber.replace(prefix, ''), 10);
    return `${prefix}${String(lastNum + 1).padStart(4, '0')}`;
}

// ============================================
// LIST work orders
// ============================================
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const {
            status,
            type,
            priority,
            facilityId,
            assignedToId,
            page = 1,
            limit = 20,
            search
        } = req.query;

        const whereClause: any = {
            companyId: user.companyId
        };

        if (status) whereClause.status = status as string;
        if (type) whereClause.type = type as string;
        if (priority) whereClause.priority = priority as string;
        if (facilityId) whereClause.facilityId = facilityId as string;
        if (assignedToId) whereClause.assignedToId = assignedToId as string;

        if (search) {
            whereClause.OR = [
                { title: { contains: search as string, mode: 'insensitive' } },
                { workOrderNumber: { contains: search as string, mode: 'insensitive' } },
                { description: { contains: search as string, mode: 'insensitive' } }
            ];
        }

        // Personnel only see work orders assigned to them or in their facilities
        if (user.role === UserRole.PERSONNEL) {
            const facilityAssignments = await prisma.facilityAssignment.findMany({
                where: { userId: user.id },
                select: { facilityId: true }
            });
            const facilityIds = facilityAssignments.map(a => a.facilityId);

            whereClause.OR = [
                { assignedToId: user.id },
                { facilityId: { in: facilityIds } }
            ];
        }

        const skip = (Number(page) - 1) * Number(limit);

        const [workOrders, total] = await Promise.all([
            prisma.workOrder.findMany({
                where: whereClause,
                include: {
                    facility: { select: { id: true, name: true } },
                    system: { select: { id: true, name: true } },
                    part: { select: { id: true, name: true, partNumber: true } },
                    assignedTo: { select: { id: true, name: true, rank: { select: { name: true } } } },
                    createdBy: { select: { id: true, name: true } },
                    checklist: { orderBy: { sortOrder: 'asc' } },
                    _count: { select: { documents: true, stockMovements: true } }
                },
                orderBy: [
                    { priority: 'desc' },
                    { dueDate: 'asc' },
                    { createdAt: 'desc' }
                ],
                skip,
                take: Number(limit)
            }),
            prisma.workOrder.count({ where: whereClause })
        ]);

        res.json({
            success: true,
            data: workOrders,
            pagination: {
                page: Number(page),
                limit: Number(limit),
                total,
                pages: Math.ceil(total / Number(limit))
            }
        });
    } catch (error) {
        console.error('Error fetching work orders:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch work orders' });
    }
});

// ============================================
// GET single work order
// ============================================
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;

        const workOrder = await prisma.workOrder.findFirst({
            where: {
                id: req.params.id,
                companyId: user.companyId
            },
            include: {
                facility: { select: { id: true, name: true } },
                system: { select: { id: true, name: true } },
                part: {
                    select: {
                        id: true, name: true, partNumber: true, criticality: true,
                        maintenanceIntervalDays: true, lastMaintenanceDate: true, nextMaintenanceDate: true
                    }
                },
                assignedTo: { select: { id: true, name: true, email: true, rank: { select: { name: true } } } },
                createdBy: { select: { id: true, name: true } },
                completedBy: { select: { id: true, name: true } },
                maintenanceRecord: {
                    select: { id: true, performedDate: true, status: true }
                },
                checklist: {
                    orderBy: { sortOrder: 'asc' },
                    include: {
                        completedBy: { select: { id: true, name: true } }
                    }
                },
                documents: true,
                stockMovements: {
                    include: {
                        inventoryItem: { select: { id: true, name: true, unit: true } },
                        performedBy: { select: { id: true, name: true } }
                    }
                }
            }
        });

        if (!workOrder) {
            res.status(404).json({ success: false, error: 'Work order not found' });
            return;
        }

        res.json({ success: true, data: workOrder });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch work order' });
    }
});

// ============================================
// CREATE work order
// ============================================
router.post('/',
    authenticate,
    hasPermission('WORK_ORDER_CREATE'),
    validateWorkOrderCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const {
                type, priority, title, description,
                scheduledDate, dueDate, estimatedHours,
                facilityId, systemId, partId, assignedToId,
                checklist, notes
            } = req.body;

            // Verify facility belongs to company
            if (facilityId) {
                const facility = await prisma.facility.findFirst({
                    where: { id: facilityId, companyId: user.companyId }
                });
                if (!facility) {
                    res.status(404).json({ success: false, error: 'Facility not found' });
                    return;
                }
            }

            const workOrderNumber = await generateWorkOrderNumber(user.companyId);

            const workOrder = await prisma.workOrder.create({
                data: {
                    workOrderNumber,
                    type: type || 'PLANNED',
                    priority: priority || 'MEDIUM',
                    status: 'DRAFT',
                    title,
                    description,
                    scheduledDate: scheduledDate ? new Date(scheduledDate) : null,
                    dueDate: dueDate ? new Date(dueDate) : null,
                    estimatedHours: estimatedHours ? parseFloat(estimatedHours) : null,
                    notes,
                    facilityId: facilityId || null,
                    systemId: systemId || null,
                    partId: partId || null,
                    assignedToId: assignedToId || null,
                    createdById: user.id,
                    companyId: user.companyId,
                    checklist: checklist && checklist.length > 0 ? {
                        create: checklist.map((item: { description: string }, idx: number) => ({
                            description: item.description,
                            sortOrder: idx + 1,
                            companyId: user.companyId
                        }))
                    } : undefined
                },
                include: {
                    facility: { select: { id: true, name: true } },
                    system: { select: { id: true, name: true } },
                    part: { select: { id: true, name: true } },
                    assignedTo: { select: { id: true, name: true } },
                    createdBy: { select: { id: true, name: true } },
                    checklist: { orderBy: { sortOrder: 'asc' } }
                }
            });

            // Notify assigned user
            if (assignedToId && assignedToId !== user.id) {
                try {
                    await createNotification(
                        assignedToId,
                        'WORK_ORDER_ASSIGNED',
                        'Yeni İş Emri Atandı',
                        `${workOrder.workOrderNumber} - ${title}`,
                        {
                            workOrderId: workOrder.id,
                            workOrderNumber: workOrder.workOrderNumber,
                            facilityName: workOrder.facility?.name
                        },
                        user.companyId
                    );
                } catch (e) {
                    console.error('Failed to send work order notification:', e);
                }
            }

            res.status(201).json({ success: true, data: workOrder });
        } catch (error) {
            console.error('Error creating work order:', error);
            res.status(500).json({ success: false, error: 'Failed to create work order' });
        }
    }
);

// ============================================
// UPDATE work order
// ============================================
router.put('/:id',
    authenticate,
    hasPermission('WORK_ORDER_CREATE', 'WORK_ORDER_MANAGE'),
    validateWorkOrderUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const {
                type, priority, title, description,
                scheduledDate, dueDate, estimatedHours,
                facilityId, systemId, partId, assignedToId, notes
            } = req.body;

            const existing = await prisma.workOrder.findFirst({
                where: { id: req.params.id, companyId: user.companyId }
            });

            if (!existing) {
                res.status(404).json({ success: false, error: 'Work order not found' });
                return;
            }

            if (['COMPLETED', 'CANCELLED'].includes(existing.status)) {
                res.status(400).json({ success: false, error: 'Cannot edit completed or cancelled work order' });
                return;
            }

            const updateData: any = {};
            if (type !== undefined) updateData.type = type;
            if (priority !== undefined) updateData.priority = priority;
            if (title !== undefined) updateData.title = title;
            if (description !== undefined) updateData.description = description;
            if (scheduledDate !== undefined) updateData.scheduledDate = scheduledDate ? new Date(scheduledDate) : null;
            if (dueDate !== undefined) updateData.dueDate = dueDate ? new Date(dueDate) : null;
            if (estimatedHours !== undefined) updateData.estimatedHours = estimatedHours ? parseFloat(estimatedHours) : null;
            if (notes !== undefined) updateData.notes = notes;
            if (facilityId !== undefined) updateData.facilityId = facilityId || null;
            if (systemId !== undefined) updateData.systemId = systemId || null;
            if (partId !== undefined) updateData.partId = partId || null;

            // Handle assignee change with notification
            if (assignedToId !== undefined && assignedToId !== existing.assignedToId) {
                updateData.assignedToId = assignedToId || null;
                if (assignedToId && assignedToId !== user.id) {
                    try {
                        await createNotification(
                            assignedToId,
                            'WORK_ORDER_ASSIGNED',
                            'İş Emri Size Atandı',
                            `${existing.workOrderNumber} - ${title || existing.title}`,
                            { workOrderId: existing.id, workOrderNumber: existing.workOrderNumber },
                            user.companyId
                        );
                    } catch (e) {
                        console.error('Failed to send reassignment notification:', e);
                    }
                }
            }

            const updated = await prisma.workOrder.update({
                where: { id: req.params.id },
                data: updateData,
                include: {
                    facility: { select: { id: true, name: true } },
                    system: { select: { id: true, name: true } },
                    part: { select: { id: true, name: true } },
                    assignedTo: { select: { id: true, name: true } },
                    createdBy: { select: { id: true, name: true } },
                    checklist: { orderBy: { sortOrder: 'asc' } }
                }
            });

            res.json({ success: true, data: updated });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to update work order' });
        }
    }
);

// ============================================
// CHANGE work order status
// ============================================
router.patch('/:id/status',
    authenticate,
    validateWorkOrderStatusChange,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const { status } = req.body;

            const existing = await prisma.workOrder.findFirst({
                where: { id: req.params.id, companyId: user.companyId },
                include: { part: true }
            });

            if (!existing) {
                res.status(404).json({ success: false, error: 'Work order not found' });
                return;
            }

            // Validate status transitions
            const validTransitions: Record<string, string[]> = {
                'DRAFT': ['OPEN', 'CANCELLED'],
                'OPEN': ['IN_PROGRESS', 'CANCELLED'],
                'IN_PROGRESS': ['COMPLETED', 'OPEN', 'CANCELLED'],
                'COMPLETED': [],
                'CANCELLED': ['DRAFT']
            };

            if (!validTransitions[existing.status]?.includes(status)) {
                res.status(400).json({
                    success: false,
                    error: `Cannot transition from ${existing.status} to ${status}`
                });
                return;
            }

            const updateData: any = { status };

            if (status === 'COMPLETED') {
                updateData.completedDate = new Date();
                updateData.completedById = user.id;
            }

            const updated = await prisma.workOrder.update({
                where: { id: req.params.id },
                data: updateData,
                include: {
                    facility: { select: { id: true, name: true } },
                    part: { select: { id: true, name: true } },
                    assignedTo: { select: { id: true, name: true } },
                    createdBy: { select: { id: true, name: true } },
                    checklist: { orderBy: { sortOrder: 'asc' } }
                }
            });

            // Notify creator when completed by someone else
            if (status === 'COMPLETED' && existing.createdById !== user.id) {
                try {
                    await createNotification(
                        existing.createdById,
                        'WORK_ORDER_COMPLETED',
                        'İş Emri Tamamlandı',
                        `${existing.workOrderNumber} - ${existing.title}`,
                        { workOrderId: existing.id, workOrderNumber: existing.workOrderNumber },
                        user.companyId
                    );
                } catch (e) {
                    console.error('Failed to send completion notification:', e);
                }
            }

            res.json({ success: true, data: updated });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to update work order status' });
        }
    }
);

// ============================================
// COMPLETE work order (with maintenance record creation)
// ============================================
router.post('/:id/complete',
    authenticate,
    async (req: Request, res: Response) => {
        try {
            const user = req.user!;
            const { workDescription, actualHours, notes } = req.body;

            const existing = await prisma.workOrder.findFirst({
                where: { id: req.params.id, companyId: user.companyId },
                include: { part: true, checklist: true }
            });

            if (!existing) {
                res.status(404).json({ success: false, error: 'Work order not found' });
                return;
            }

            if (existing.status !== 'IN_PROGRESS') {
                res.status(400).json({ success: false, error: 'Work order must be IN_PROGRESS to complete' });
                return;
            }

            // Create maintenance record if part is linked
            let maintenanceRecordId: string | null = null;

            if (existing.partId) {
                const record = await prisma.maintenanceRecord.create({
                    data: {
                        partId: existing.partId,
                        performedDate: new Date(),
                        workDescription: workDescription || existing.title,
                        notes: notes || existing.description,
                        performedById: user.id,
                        status: 'PENDING',
                        companyId: user.companyId
                    }
                });
                maintenanceRecordId = record.id;
            }

            // Update work order
            const updated = await prisma.workOrder.update({
                where: { id: req.params.id },
                data: {
                    status: 'COMPLETED',
                    completedDate: new Date(),
                    completedById: user.id,
                    actualHours: actualHours ? parseFloat(actualHours) : null,
                    notes: notes || existing.notes,
                    maintenanceRecordId
                },
                include: {
                    facility: { select: { id: true, name: true } },
                    system: { select: { id: true, name: true } },
                    part: { select: { id: true, name: true } },
                    assignedTo: { select: { id: true, name: true } },
                    createdBy: { select: { id: true, name: true } },
                    maintenanceRecord: true,
                    checklist: { orderBy: { sortOrder: 'asc' } }
                }
            });

            // Notify creator
            if (existing.createdById !== user.id) {
                try {
                    await createNotification(
                        existing.createdById,
                        'WORK_ORDER_COMPLETED',
                        'İş Emri Tamamlandı',
                        `${existing.workOrderNumber} - ${existing.title}`,
                        { workOrderId: existing.id },
                        user.companyId
                    );
                } catch (e) {
                    console.error('Failed to send completion notification:', e);
                }
            }

            res.json({ success: true, data: updated });
        } catch (error) {
            console.error('Error completing work order:', error);
            res.status(500).json({ success: false, error: 'Failed to complete work order' });
        }
    }
);

// ============================================
// ASSIGN work order
// ============================================
router.patch('/:id/assign',
    authenticate,
    hasPermission('WORK_ORDER_MANAGE'),
    async (req: Request, res: Response) => {
        try {
            const user = req.user!;
            const { assignedToId } = req.body;

            const existing = await prisma.workOrder.findFirst({
                where: { id: req.params.id, companyId: user.companyId }
            });

            if (!existing) {
                res.status(404).json({ success: false, error: 'Work order not found' });
                return;
            }

            if (['COMPLETED', 'CANCELLED'].includes(existing.status)) {
                res.status(400).json({ success: false, error: 'Cannot assign completed or cancelled work order' });
                return;
            }

            const updated = await prisma.workOrder.update({
                where: { id: req.params.id },
                data: {
                    assignedToId: assignedToId || null,
                    status: assignedToId && existing.status === 'DRAFT' ? 'OPEN' : existing.status
                },
                include: {
                    facility: { select: { id: true, name: true } },
                    assignedTo: { select: { id: true, name: true } },
                    createdBy: { select: { id: true, name: true } }
                }
            });

            if (assignedToId && assignedToId !== user.id) {
                try {
                    await createNotification(
                        assignedToId,
                        'WORK_ORDER_ASSIGNED',
                        'İş Emri Size Atandı',
                        `${existing.workOrderNumber} - ${existing.title}`,
                        { workOrderId: existing.id, workOrderNumber: existing.workOrderNumber },
                        user.companyId
                    );
                } catch (e) {
                    console.error('Failed to send assignment notification:', e);
                }
            }

            res.json({ success: true, data: updated });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to assign work order' });
        }
    }
);

// ============================================
// ADD checklist item
// ============================================
router.post('/:id/checklist',
    authenticate,
    validateChecklistItem,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const { description } = req.body;

            const workOrder = await prisma.workOrder.findFirst({
                where: { id: req.params.id, companyId: user.companyId }
            });

            if (!workOrder) {
                res.status(404).json({ success: false, error: 'Work order not found' });
                return;
            }

            // Get max sort order
            const maxSort = await prisma.workOrderChecklist.findFirst({
                where: { workOrderId: req.params.id },
                orderBy: { sortOrder: 'desc' },
                select: { sortOrder: true }
            });

            const item = await prisma.workOrderChecklist.create({
                data: {
                    description,
                    sortOrder: (maxSort?.sortOrder || 0) + 1,
                    workOrderId: req.params.id,
                    companyId: user.companyId
                }
            });

            res.status(201).json({ success: true, data: item });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to add checklist item' });
        }
    }
);

// ============================================
// TOGGLE checklist item completion
// ============================================
router.patch('/:id/checklist/:checklistId',
    authenticate,
    async (req: Request, res: Response) => {
        try {
            const user = req.user!;

            const workOrder = await prisma.workOrder.findFirst({
                where: { id: req.params.id, companyId: user.companyId }
            });

            if (!workOrder) {
                res.status(404).json({ success: false, error: 'Work order not found' });
                return;
            }

            const item = await prisma.workOrderChecklist.findFirst({
                where: { id: req.params.checklistId, workOrderId: req.params.id }
            });

            if (!item) {
                res.status(404).json({ success: false, error: 'Checklist item not found' });
                return;
            }

            const updated = await prisma.workOrderChecklist.update({
                where: { id: req.params.checklistId },
                data: {
                    isCompleted: !item.isCompleted,
                    completedById: !item.isCompleted ? user.id : null,
                    completedAt: !item.isCompleted ? new Date() : null
                },
                include: {
                    completedBy: { select: { id: true, name: true } }
                }
            });

            res.json({ success: true, data: updated });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to update checklist item' });
        }
    }
);

// ============================================
// DELETE checklist item
// ============================================
router.delete('/:id/checklist/:checklistId',
    authenticate,
    async (req: Request, res: Response) => {
        try {
            const user = req.user!;

            const workOrder = await prisma.workOrder.findFirst({
                where: { id: req.params.id, companyId: user.companyId }
            });

            if (!workOrder) {
                res.status(404).json({ success: false, error: 'Work order not found' });
                return;
            }

            await prisma.workOrderChecklist.delete({
                where: { id: req.params.checklistId }
            });

            res.json({ success: true, message: 'Checklist item deleted' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to delete checklist item' });
        }
    }
);

// ============================================
// DELETE work order
// ============================================
router.delete('/:id',
    authenticate,
    hasPermission('WORK_ORDER_MANAGE'),
    async (req: Request, res: Response) => {
        try {
            const user = req.user!;

            const workOrder = await prisma.workOrder.findFirst({
                where: { id: req.params.id, companyId: user.companyId }
            });

            if (!workOrder) {
                res.status(404).json({ success: false, error: 'Work order not found' });
                return;
            }

            if (workOrder.status === 'COMPLETED') {
                res.status(400).json({ success: false, error: 'Cannot delete completed work order' });
                return;
            }

            // Delete checklist items first (cascade should handle, but being explicit)
            await prisma.workOrderChecklist.deleteMany({
                where: { workOrderId: req.params.id }
            });

            await prisma.workOrder.delete({ where: { id: req.params.id } });
            res.json({ success: true, message: 'Work order deleted' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to delete work order' });
        }
    }
);

// ============================================
// GET work order stats (for dashboard)
// ============================================
router.get('/stats/summary', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;

        const [draft, open, inProgress, completed, overdue] = await Promise.all([
            prisma.workOrder.count({ where: { companyId: user.companyId, status: 'DRAFT' } }),
            prisma.workOrder.count({ where: { companyId: user.companyId, status: 'OPEN' } }),
            prisma.workOrder.count({ where: { companyId: user.companyId, status: 'IN_PROGRESS' } }),
            prisma.workOrder.count({
                where: {
                    companyId: user.companyId,
                    status: 'COMPLETED',
                    completedDate: { gte: new Date(new Date().setDate(new Date().getDate() - 30)) }
                }
            }),
            prisma.workOrder.count({
                where: {
                    companyId: user.companyId,
                    status: { in: ['OPEN', 'IN_PROGRESS'] },
                    dueDate: { lt: new Date() }
                }
            })
        ]);

        res.json({
            success: true,
            data: { draft, open, inProgress, completed, overdue }
        });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch work order stats' });
    }
});

export default router;
