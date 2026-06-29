import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import {authenticate, requireRole, validatePartCreate, validatePartUpdate} from '../middleware';
import { assertFacilityAccess } from '../middleware/facilityAccess';
import { UserRole } from '@prisma/client';
import logger from '../config/logger';

const router = Router();

// List parts (company-scoped via extension)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const { systemId, facilityId } = req.query;
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);

        const whereClause: any = { deletedAt: null };

        if (systemId) {
            whereClause.systemId = systemId as string;
        }

        if (facilityId) {
            whereClause.system = { facilityId: facilityId as string };
        }

        // Personnel only see assigned parts
        if (user.role === UserRole.TECHNICIAN) {
            whereClause.assignments = {
                some: { userId: user.id }
            };
        }

        const parts = await db.part.findMany({
            where: whereClause,
            include: {
                system: {
                    include: {
                        facility: {
                            select: { id: true, name: true }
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

            // Running hours status
            let hoursRemaining = null;
            let hoursStatus = 'OK';
            if ((part as any).runningHoursEnabled && (part as any).nextMaintenanceHours != null) {
                hoursRemaining = (part as any).nextMaintenanceHours - (part as any).currentRunningHours;
                if (hoursRemaining < 0) {
                    hoursStatus = 'OVERDUE';
                    if (maintenanceStatus !== 'OVERDUE') maintenanceStatus = 'OVERDUE';
                } else if (hoursRemaining <= ((part as any).warningHoursBefore || 50)) {
                    hoursStatus = 'WARNING';
                    if (maintenanceStatus === 'OK') maintenanceStatus = 'WARNING';
                }
            }

            return {
                ...part,
                maintenanceStatus,
                daysRemaining,
                hoursRemaining: hoursRemaining !== null ? Math.round(hoursRemaining) : null,
                hoursStatus
            };
        });

        res.json({ success: true, data: partsWithStatus });
    } catch (error) {
        logger.error('Error fetching parts', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch parts' });
    }
});

// Get single part detail (company-scoped)
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);

        const part = await db.part.findFirst({
            where: { id: req.params.id, deletedAt: null },
            include: {
                system: {
                    include: { facility: true }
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
            res.status(404).json({ error: { code: 'PART_NOT_FOUND', message: 'Part not found' } });
            return;
        }

        // run-2 #6 — facility isolation on single-part fetch (part → system → facility)
        const isAdmin = req.user!.role === UserRole.SUPER_ADMIN || req.user!.role === UserRole.ADMIN;
        const partFacilityId = part.system?.facilityId ?? null;
        if (!isAdmin && partFacilityId && !(await assertFacilityAccess(req.user!, partFacilityId))) {
            res.status(403).json({ error: { code: 'PART_FORBIDDEN', message: 'No access to this part' } });
            return;
        }

        res.json({ success: true, data: part });
    } catch (error) {
        res.status(500).json({ error: { code: 'PART_FETCH_FAILED', message: 'Failed to fetch part' } });
    }
});

// Create part (admin only, verify system belongs to company)
router.post('/',
    authenticate,
    requireRole('ADMIN'),
    validatePartCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const { name, partNumber: rawPartNumber, description: rawDescription, criticality, maintenanceIntervalDays, warningDaysBefore, systemId,
                    runningHoursEnabled, currentRunningHours, maintenanceIntervalHours, warningHoursBefore,
                    substitutePartNumber: rawSubPN, substitutePartNote: rawSubNote } = req.body;
            const partNumber = rawPartNumber?.trim() || null;
            const description = rawDescription?.trim() || null;
            const substitutePartNumber = rawSubPN?.trim() || null;
            const substitutePartNote = rawSubNote?.trim() || null;

            // Verify system belongs to user's company (extension handles scoping)
            const system = await db.system.findFirst({
                where: { id: systemId, deletedAt: null }
            });
            if (!system) {
                res.status(404).json({ error: { code: 'SYSTEM_NOT_FOUND', message: 'System not found' } });
                return;
            }

            const intervalDays = typeof maintenanceIntervalDays === 'number' ? maintenanceIntervalDays : 90;
            const initialNextDate = new Date();
            initialNextDate.setDate(initialNextDate.getDate() + intervalDays);

            // Calculate initial next maintenance hours if running hours enabled
            const isRunningHoursEnabled = runningHoursEnabled === true || runningHoursEnabled === 'true';
            const initialHours = typeof currentRunningHours === 'number' ? currentRunningHours : (Number(currentRunningHours) || 0);
            const intervalHours = typeof maintenanceIntervalHours === 'number' ? maintenanceIntervalHours : (maintenanceIntervalHours ? Number(maintenanceIntervalHours) : null);
            const warnHoursBefore = typeof warningHoursBefore === 'number' ? warningHoursBefore : (Number(warningHoursBefore) || 50);
            let nextMaintenanceHours = null;
            if (isRunningHoursEnabled && intervalHours) {
                nextMaintenanceHours = initialHours + intervalHours;
            }

            const part = await db.part.create({
                data: {
                    name, partNumber, description,
                    criticality: criticality || 'MEDIUM',
                    maintenanceIntervalDays: intervalDays,
                    warningDaysBefore: typeof warningDaysBefore === 'number' ? warningDaysBefore : 7,
                    systemId,
                    nextMaintenanceDate: initialNextDate,
                    runningHoursEnabled: isRunningHoursEnabled,
                    currentRunningHours: initialHours,
                    maintenanceIntervalHours: intervalHours,
                    warningHoursBefore: warnHoursBefore,
                    nextMaintenanceHours,
                    substitutePartNumber,
                    substitutePartNote,
                    companyId: req.user!.companyId
                },
                include: { system: true }
            });

            res.status(201).json({ success: true, data: part });
        } catch (error: any) {
            logger.error('Error creating part', {
                error: error?.message || error,
                code: error?.code,
                meta: error?.meta,
                stack: error?.stack?.split('\n').slice(0, 5).join('\n')
            });
            res.status(500).json({ success: false, error: 'Failed to create part', details: error?.message });
        }
    }
);

// Update part (admin only, company-scoped)
router.put('/:id',
    authenticate,
    requireRole('ADMIN'),
    validatePartUpdate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);

            const existing = await db.part.findFirst({
                where: { id: req.params.id, deletedAt: null }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Part not found' });
                return;
            }

            const { name, partNumber: rawPN, description: rawDesc, criticality, maintenanceIntervalDays, warningDaysBefore,
                    runningHoursEnabled, currentRunningHours, maintenanceIntervalHours, warningHoursBefore,
                    substitutePartNumber: rawSubPN, substitutePartNote: rawSubNote } = req.body;

            const partNumber = rawPN !== undefined ? (rawPN?.trim() || null) : undefined;
            const description = rawDesc !== undefined ? (rawDesc?.trim() || null) : undefined;
            const substitutePartNumber = rawSubPN !== undefined ? (rawSubPN?.trim() || null) : undefined;
            const substitutePartNote = rawSubNote !== undefined ? (rawSubNote?.trim() || null) : undefined;

            const part = await db.part.update({
                where: { id: req.params.id },
                data: {
                    name, partNumber, description, criticality, maintenanceIntervalDays, warningDaysBefore,
                    runningHoursEnabled, currentRunningHours, maintenanceIntervalHours,
                    warningHoursBefore, substitutePartNumber, substitutePartNote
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
    requireRole('ADMIN'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);

            const existingDel = await db.part.findFirst({
                where: { id: req.params.id, deletedAt: null }
            });
            if (!existingDel) {
                res.status(404).json({ success: false, error: 'Part not found' });
                return;
            }

            await db.part.update({
                where: { id: req.params.id },
                data: { deletedAt: new Date() }
            });
            res.json({ success: true, message: 'Part deleted successfully' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to delete part' });
        }
    }
);

export default router;
