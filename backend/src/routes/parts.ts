import { Router, Request, Response } from 'express';
import { validationResult } from 'express-validator';
import { getTenantPrisma } from '../config/tenantPrisma';
import {authenticate, requireRole, validatePartCreate, validatePartUpdate} from '../middleware';
import { LogAction, MaintenanceStatus, UserRole } from '@prisma/client';
import logger from '../config/logger';
import {
    FacilityScopeError,
    assertEntityFacilityAccess,
    getAccessibleFacilityIds,
} from '../services/facilityScopeService';
import { buildErrorResponse } from '../utils/errors';
import { lockAndCheckTenantQuota } from '../services/tenantQuotaService';
import { calculateNextMaintenanceDate } from '../services/maintenanceService';
import { maintenanceDueState } from '../utils/maintenanceDue';

const router = Router();

function buildActiveSystemScope(
    accessibleFacilityIds: string[] | null,
    facilityId?: string
): Record<string, unknown> {
    return {
        deletedAt: null,
        ...(facilityId
            ? { facilityId }
            : accessibleFacilityIds !== null
                ? { facilityId: { in: accessibleFacilityIds } }
                : {}),
        facility: { deletedAt: null, isActive: true },
    };
}

type PartUpdateResult =
    | { outcome: 'not_found' }
    | { outcome: 'conflict' }
    | { outcome: 'invalid'; code: string; message: string }
    | { outcome: 'updated'; part: Record<string, unknown> };

export type PartScheduleState = {
    createdAt: Date;
    lastMaintenanceDate: Date | null;
    maintenanceIntervalDays: number;
    runningHoursEnabled: boolean;
    currentRunningHours: number;
    lastMaintenanceHours: number | null;
    maintenanceIntervalHours: number | null;
    nextMaintenanceHours: number | null;
};

const LAST_HOURS_ABOVE_COUNTER = {
    code: 'LAST_MAINTENANCE_HOURS_INVALID',
    message: 'Counter at last maintenance cannot exceed the current counter',
} as const;

/**
 * Next-due values for a part edit, computed the way an approved maintenance
 * record computes them: last maintenance (date or counter) plus the interval.
 * Only recomputes when an input of that schedule actually changed. A part never
 * maintained in Neryth counts its calendar from when it was entered, and its
 * hours from the start of the current hours cycle (or the counter when tracking
 * is switched on now). Switching tracking on drops a stored last-maintenance
 * counter above the counter, so next-due never starts from inconsistent numbers.
 */
export function derivePartSchedule(
    existing: PartScheduleState,
    changes: Record<string, unknown>,
): { data: Record<string, unknown> } | { error: typeof LAST_HOURS_ABOVE_COUNTER } {
    const data: Record<string, unknown> = {};

    const intervalDays = (changes.maintenanceIntervalDays as number | undefined) ?? existing.maintenanceIntervalDays;
    // undefined = unchanged, null = cleared.
    const lastDate = changes.lastMaintenanceDate !== undefined ? (changes.lastMaintenanceDate as Date | null) : existing.lastMaintenanceDate;
    if (
        intervalDays !== existing.maintenanceIntervalDays
        || (lastDate?.getTime() ?? null) !== (existing.lastMaintenanceDate?.getTime() ?? null)
    ) {
        // A cleared date means "unknown", like a part entered today without one: count from today.
        // Only a stored value can be cleared; null on an already-empty field changes nothing.
        const dateCleared = changes.lastMaintenanceDate === null && existing.lastMaintenanceDate !== null;
        const base = lastDate ?? (dateCleared ? new Date() : existing.createdAt);
        data.nextMaintenanceDate = calculateNextMaintenanceDate(base, intervalDays);
    }

    const enabled = (changes.runningHoursEnabled as boolean | undefined) ?? existing.runningHoursEnabled;
    if (enabled) {
        const switchingOn = !existing.runningHoursEnabled;
        // While tracking is off no reading can be recorded, so switching it on may raise the starting counter.
        const counter = switchingOn && changes.currentRunningHours !== undefined
            ? Number(changes.currentRunningHours)
            : existing.currentRunningHours;
        const intervalHours = (changes.maintenanceIntervalHours as number | undefined) ?? existing.maintenanceIntervalHours;
        let lastHours = changes.lastMaintenanceHours !== undefined ? (changes.lastMaintenanceHours as number | null) : existing.lastMaintenanceHours;
        if (changes.lastMaintenanceHours != null && (lastHours as number) > counter) {
            return { error: LAST_HOURS_ABOVE_COUNTER };
        }
        if (switchingOn && lastHours != null && lastHours > counter) {
            lastHours = null;
            data.lastMaintenanceHours = null;
        }
        if (
            switchingOn
            || intervalHours !== existing.maintenanceIntervalHours
            || lastHours !== existing.lastMaintenanceHours
        ) {
            // A cleared counter means "unknown", like a part entered without one: count from the current counter.
            const hoursCleared = changes.lastMaintenanceHours === null && existing.lastMaintenanceHours !== null;
            const cycleStart = !hoursCleared && existing.runningHoursEnabled && existing.nextMaintenanceHours != null && existing.maintenanceIntervalHours
                ? existing.nextMaintenanceHours - existing.maintenanceIntervalHours
                : counter;
            data.nextMaintenanceHours = intervalHours ? (lastHours ?? cycleStart) + intervalHours : null;
        }
    }
    return { data };
}

export type NewPartScheduleInput = {
    maintenanceIntervalDays?: unknown;
    lastMaintenanceDate?: unknown;
    runningHoursEnabled?: unknown;
    currentRunningHours?: unknown;
    maintenanceIntervalHours?: unknown;
    warningHoursBefore?: unknown;
    lastMaintenanceHours?: unknown;
};

export type NewPartSchedule = {
    maintenanceIntervalDays: number;
    lastMaintenanceDate: Date | null;
    nextMaintenanceDate: Date;
    lastMaintenanceHours: number | null;
    runningHoursEnabled: boolean;
    currentRunningHours: number;
    maintenanceIntervalHours: number | null;
    warningHoursBefore: number;
    nextMaintenanceHours: number | null;
};

/**
 * Schedule fields of a newly entered part, from validated create input. Existing equipment counts its
 * first due date from its real last maintenance (else today) and its hours from the counter at last
 * maintenance (else the current counter). Shared by the create endpoint, CSV import and facility copy
 * so a part gets the same next-due however it is entered.
 */
export function buildNewPartSchedule(
    input: NewPartScheduleInput,
): { data: NewPartSchedule } | { error: typeof LAST_HOURS_ABOVE_COUNTER } {
    const { maintenanceIntervalDays, runningHoursEnabled, currentRunningHours, maintenanceIntervalHours, warningHoursBefore } = input;
    const intervalDays = typeof maintenanceIntervalDays === 'number' ? maintenanceIntervalDays : 90;
    const lastMaintenanceDate = input.lastMaintenanceDate ? new Date(input.lastMaintenanceDate as string) : null;
    const isRunningHoursEnabled = runningHoursEnabled === true || runningHoursEnabled === 'true';
    const initialHours = typeof currentRunningHours === 'number' ? currentRunningHours : (Number(currentRunningHours) || 0);
    const intervalHours = typeof maintenanceIntervalHours === 'number' ? maintenanceIntervalHours : (maintenanceIntervalHours ? Number(maintenanceIntervalHours) : null);
    const lastMaintenanceHours = isRunningHoursEnabled && typeof input.lastMaintenanceHours === 'number' ? input.lastMaintenanceHours : null;
    if (lastMaintenanceHours !== null && lastMaintenanceHours > initialHours) {
        return { error: LAST_HOURS_ABOVE_COUNTER };
    }
    return {
        data: {
            maintenanceIntervalDays: intervalDays,
            lastMaintenanceDate,
            nextMaintenanceDate: calculateNextMaintenanceDate(lastMaintenanceDate ?? new Date(), intervalDays),
            lastMaintenanceHours,
            runningHoursEnabled: isRunningHoursEnabled,
            currentRunningHours: initialHours,
            maintenanceIntervalHours: intervalHours,
            warningHoursBefore: typeof warningHoursBefore === 'number' ? warningHoursBefore : (Number(warningHoursBefore) || 50),
            nextMaintenanceHours: isRunningHoursEnabled && intervalHours ? (lastMaintenanceHours ?? initialHours) + intervalHours : null,
        },
    };
}

type PartUpdateDatabase = {
    $transaction<T>(callback: (tx: any) => Promise<T>): Promise<T>;
};

/**
 * Atomically applies a part edit against the caller's observed version.
 *
 * The existence check, compare-and-swap, and authoritative refetch all use the
 * same transaction. Explicit tenant and active-facility predicates keep the
 * mutation safe even when this helper is exercised with a base Prisma client
 * in the PostgreSQL concurrency regression test.
 */
export async function updatePartWithVersion(
    db: PartUpdateDatabase,
    partId: string,
    companyId: string,
    expectedVersion: number,
    changes: Record<string, unknown>,
    actorId: string | null = null,
): Promise<PartUpdateResult> {
    const activePartScope = {
        id: partId,
        companyId,
        deletedAt: null,
        system: {
            companyId,
            deletedAt: null,
            facility: {
                companyId,
                deletedAt: null,
                isActive: true,
            },
        },
    };

    return db.$transaction(async (tx) => {
        const existing = await tx.part.findFirst({
            where: activePartScope,
            select: {
                id: true,
                version: true,
                createdAt: true,
                lastMaintenanceDate: true,
                maintenanceIntervalDays: true,
                runningHoursEnabled: true,
                currentRunningHours: true,
                lastMaintenanceHours: true,
                maintenanceIntervalHours: true,
                nextMaintenanceHours: true,
                system: { select: { facilityId: true } },
            },
        });
        if (!existing) {
            return { outcome: 'not_found' } as const;
        }
        // A stale form gets the refresh flow before any field rule; the CAS below still guards the write.
        if (existing.version !== expectedVersion) {
            return { outcome: 'conflict' } as const;
        }
        // Last-maintenance fields are for entering equipment; once an approved record exists, records own them.
        const sameTime = (a: unknown, b: Date | null) => ((a as Date | null)?.getTime() ?? null) === (b?.getTime() ?? null);
        const lastDateChanged = changes.lastMaintenanceDate !== undefined && !sameTime(changes.lastMaintenanceDate, existing.lastMaintenanceDate);
        const lastHoursChanged = changes.lastMaintenanceHours !== undefined && changes.lastMaintenanceHours !== existing.lastMaintenanceHours;
        if (lastDateChanged || lastHoursChanged) {
            const approvedRecord = await tx.maintenanceRecord.findFirst({
                where: { partId, companyId, status: MaintenanceStatus.APPROVED },
                select: { id: true },
            });
            if (approvedRecord) {
                return {
                    outcome: 'invalid',
                    code: 'LAST_MAINTENANCE_FROM_RECORDS',
                    message: 'Last maintenance comes from approved maintenance records for this part',
                } as const;
            }
        }
        // The counter only moves through a logged reading. The one exception is switching tracking on
        // (readings are refused while it is off): the starting counter may go up and is logged as a reading.
        // A lower counter must use the reading endpoint's admin correction once tracking is on.
        const newCounter = changes.currentRunningHours !== undefined ? Number(changes.currentRunningHours) : existing.currentRunningHours;
        const counterChanged = newCounter !== existing.currentRunningHours;
        const switchingTrackingOn = !existing.runningHoursEnabled && changes.runningHoursEnabled === true;
        if (counterChanged && (!switchingTrackingOn || newCounter < existing.currentRunningHours)) {
            return {
                outcome: 'invalid',
                code: 'RUNNING_HOURS_USE_READING',
                message: 'Change the running-hours counter by recording a reading',
            } as const;
        }
        const schedule = derivePartSchedule(existing, changes);
        if ('error' in schedule) {
            return { outcome: 'invalid', ...schedule.error } as const;
        }

        const finalLastDate = lastDateChanged ? (changes.lastMaintenanceDate as Date | null) : existing.lastMaintenanceDate;
        const finalLastHours = schedule.data.lastMaintenanceHours !== undefined
            ? (schedule.data.lastMaintenanceHours as number | null)
            : lastHoursChanged ? (changes.lastMaintenanceHours as number | null) : existing.lastMaintenanceHours;
        const lastMaintenanceChanged = !sameTime(finalLastDate, existing.lastMaintenanceDate) || finalLastHours !== existing.lastMaintenanceHours;
        // The log rows written after the part update key-share the company, the actor and the facility
        // through their foreign keys. Approvals and record writers hold those for update and then wait
        // for the part, so take the key-share locks first (company, user, facility), as they do.
        // The rows cannot be inserted first: a refused compare-and-set below commits as a conflict.
        if ((counterChanged || lastMaintenanceChanged) && typeof tx.$queryRaw === 'function') {
            await tx.$queryRaw`SELECT "id" FROM "companies" WHERE "id" = ${companyId} FOR KEY SHARE`;
            if (actorId) {
                await tx.$queryRaw`SELECT "id" FROM "users" WHERE "id" = ${actorId} AND "companyId" = ${companyId} FOR KEY SHARE`;
            }
            if (lastMaintenanceChanged && existing.system?.facilityId) {
                await tx.$queryRaw`SELECT "id" FROM "facilities" WHERE "id" = ${existing.system.facilityId} AND "companyId" = ${companyId} FOR KEY SHARE`;
            }
        }

        const updated = await tx.part.updateMany({
            where: {
                ...activePartScope,
                version: expectedVersion,
            },
            data: {
                ...changes,
                currentRunningHours: counterChanged ? newCounter : undefined,
                ...schedule.data,
                version: { increment: 1 },
            },
        });
        if (updated.count !== 1) {
            return { outcome: 'conflict' } as const;
        }
        const recorder = actorId && (counterChanged || lastMaintenanceChanged)
            ? await tx.user.findFirst({ where: { id: actorId }, select: { name: true } })
            : null;
        if (lastMaintenanceChanged) {
            // Same shape as the counter correction log: old and new values, who, when.
            await tx.activityLog.create({
                data: {
                    action: LogAction.UPDATE,
                    entityType: 'Part',
                    entityId: partId,
                    description: 'Part last maintenance changed by hand',
                    facilityId: existing.system?.facilityId ?? null,
                    metadata: {
                        previousLastMaintenanceDate: existing.lastMaintenanceDate?.toISOString() ?? null,
                        lastMaintenanceDate: finalLastDate?.toISOString() ?? null,
                        previousLastMaintenanceHours: existing.lastMaintenanceHours,
                        lastMaintenanceHours: finalLastHours,
                        facilityId: existing.system?.facilityId ?? null,
                    },
                    userId: actorId,
                    userNameSnapshot: recorder?.name ?? null,
                    companyId,
                },
            });
        }
        if (counterChanged) {
            await tx.runningHoursLog.create({
                data: {
                    reading: newCounter,
                    notes: null,
                    partId,
                    recordedById: actorId,
                    recordedByNameSnapshot: recorder?.name ?? null,
                    companyId,
                },
            });
        }

        const part = await tx.part.findFirst({
            where: {
                ...activePartScope,
                version: expectedVersion + 1,
            },
        });
        if (!part) {
            // Throwing before commit rolls the successful CAS back rather than
            // returning an update that the API cannot prove or serialize.
            throw new Error('Updated part could not be refetched');
        }
        return { outcome: 'updated', part } as const;
    });
}

const SAFE_DOCUMENT_SELECT = {
    id: true,
    title: true,
    description: true,
    fileName: true,
    fileType: true,
    fileSize: true,
    category: true,
    createdAt: true,
    maintenanceRecordId: true,
    facilityId: true,
    systemId: true,
    partId: true,
    uploadedById: true,
    companyId: true,
    workOrderId: true,
};

const SAFE_PHOTO_SELECT = {
    id: true,
    fileName: true,
    caption: true,
    createdAt: true,
    maintenanceRecordId: true,
    companyId: true,
};

function toPartMediaResponse(part: Record<string, any>): Record<string, any> {
    if (!Array.isArray(part.maintenanceRecords)) return part;

    return {
        ...part,
        maintenanceRecords: part.maintenanceRecords.map((record: Record<string, any>) => ({
            ...record,
            photos: Array.isArray(record.photos)
                ? record.photos.map((photo: Record<string, unknown> & { id: string }) => {
                    const safePhoto = { ...photo };
                    delete safePhoto.filePath;
                    return {
                        ...safePhoto,
                        url: `/api/maintenance/${encodeURIComponent(record.id)}/photos/${encodeURIComponent(photo.id)}/download`,
                    };
                })
                : record.photos,
            documents: Array.isArray(record.documents)
                ? record.documents.map((document: Record<string, unknown>) => {
                    const safeDocument = { ...document };
                    delete safeDocument.filePath;
                    return safeDocument;
                })
                : record.documents,
        })),
    };
}

// List parts (company-scoped via extension)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const { systemId, facilityId } = req.query;
        const responsibility = req.query.responsibility ?? 'all';
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);

        if (responsibility !== 'all' && responsibility !== 'mine') {
            res.status(400).json({
                error: {
                    code: 'INVALID_RESPONSIBILITY',
                    message: 'Responsibility must be all or mine',
                },
            });
            return;
        }

        const whereClause: any = {
            deletedAt: null,
            system: buildActiveSystemScope(
                accessibleFacilityIds,
                facilityId as string | undefined
            ),
        };

        if (systemId) {
            whereClause.systemId = systemId as string;
        }

        // Same name / part-number match as the inventory list; scoping above still applies.
        const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
        if (search) {
            whereClause.OR = [
                { name: { contains: search, mode: 'insensitive' } },
                { partNumber: { contains: search, mode: 'insensitive' } },
            ];
        }

        if (facilityId) {
            await assertEntityFacilityAccess(db, user, facilityId as string, accessibleFacilityIds);
        }

        if (responsibility === 'mine') {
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

        // Maintenance status from the product-wide rule (utils/maintenanceDue.ts), in this
        // endpoint's OVERDUE / WARNING / OK words.
        const now = new Date();
        const partsWithStatus = parts.map(part => {
            const due = maintenanceDueState(part, now);
            const maintenanceStatus = due.status === 'DUE_SOON' ? 'WARNING' : due.status;
            const daysRemaining = due.daysUntilDue;
            const hoursRemaining = due.hoursRemaining;
            const hoursStatus = due.hoursOverdue ? 'OVERDUE' : due.dueByHours ? 'WARNING' : 'OK';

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
        if (error instanceof FacilityScopeError) {
            res.status(error.status).json({ error: { code: error.code, message: error.message } });
            return;
        }
        logger.error('Error fetching parts', { error });
        res.status(500).json({ error: { code: 'PART_LIST_FAILED', message: 'Failed to fetch parts' } });
    }
});

// Get single part detail (company-scoped)
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);
        const isRequester = user.role === UserRole.REQUESTER;

        const detailInclude: any = {
            system: {
                include: { facility: true }
            },
            maintenanceRecords: {
                include: {
                    ...(!isRequester
                        ? {
                            performedBy: {
                                select: { id: true, name: true, rank: true }
                            },
                            approvedBy: {
                                select: { id: true, name: true }
                            },
                        }
                        : {}),
                    documents: { select: SAFE_DOCUMENT_SELECT },
                    photos: { select: SAFE_PHOTO_SELECT }
                },
                orderBy: { performedDate: 'desc' }
            },
            ...(!isRequester
                ? {
                    assignments: {
                        include: {
                            user: {
                                select: { id: true, name: true, rank: true }
                            }
                        }
                    },
                }
                : {}),
        };

        // REQUESTER must not fetch technician/approver/uploader identity fields
        // from the database at all. Response-time redaction is too late because
        // accidental serialization or logging would still expose assignments.
        const requesterDetailSelect: any = {
            id: true,
            name: true,
            partNumber: true,
            description: true,
            criticality: true,
            version: true,
            createdAt: true,
            updatedAt: true,
            systemId: true,
            maintenanceIntervalDays: true,
            warningDaysBefore: true,
            lastMaintenanceDate: true,
            nextMaintenanceDate: true,
            runningHoursEnabled: true,
            currentRunningHours: true,
            maintenanceIntervalHours: true,
            warningHoursBefore: true,
            lastMaintenanceHours: true,
            nextMaintenanceHours: true,
            substitutePartNumber: true,
            substitutePartNote: true,
            system: { include: { facility: true } },
            maintenanceRecords: {
                select: {
                    id: true,
                    performedDate: true,
                    performedTime: true,
                    workDescription: true,
                    notes: true,
                    status: true,
                    reviewComment: true,
                    runningHoursReading: true,
                    createdAt: true,
                    updatedAt: true,
                    partId: true,
                    maintenanceTypeId: true,
                    approvedAt: true,
                    documents: {
                        select: {
                            id: true,
                            title: true,
                            description: true,
                            fileName: true,
                            fileType: true,
                            fileSize: true,
                            category: true,
                            createdAt: true,
                            maintenanceRecordId: true,
                            facilityId: true,
                            systemId: true,
                            partId: true,
                            workOrderId: true,
                        },
                    },
                    photos: {
                        select: {
                            id: true,
                            fileName: true,
                            caption: true,
                            createdAt: true,
                            maintenanceRecordId: true,
                        },
                    },
                },
                orderBy: { performedDate: 'desc' },
            },
        };

        const part = await db.part.findFirst({
            where: {
                id: req.params.id,
                deletedAt: null,
                system: buildActiveSystemScope(accessibleFacilityIds),
            },
            ...(isRequester
                ? { select: requesterDetailSelect }
                : { include: detailInclude }),
        });

        if (!part) {
            res.status(404).json({ error: { code: 'PART_NOT_FOUND', message: 'Part not found' } });
            return;
        }

        res.json({ success: true, data: toPartMediaResponse(part) });
    } catch (error) {
        if (error instanceof FacilityScopeError) {
            res.status(error.status).json({ error: { code: error.code, message: error.message } });
            return;
        }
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
                    substitutePartNumber: rawSubPN, substitutePartNote: rawSubNote,
                    lastMaintenanceDate: rawLastDate, lastMaintenanceHours: rawLastHours } = req.body;
            const partNumber = rawPartNumber?.trim() || null;
            const description = rawDescription?.trim() || null;
            const substitutePartNumber = rawSubPN?.trim() || null;
            const substitutePartNote = rawSubNote?.trim() || null;

            // Verify system belongs to user's company (extension handles scoping)
            const system = await db.system.findFirst({
                where: {
                    id: systemId,
                    deletedAt: null,
                    facility: { deletedAt: null, isActive: true },
                }
            });
            if (!system) {
                res.status(404).json({ error: { code: 'SYSTEM_NOT_FOUND', message: 'System not found' } });
                return;
            }

            const schedule = buildNewPartSchedule({
                maintenanceIntervalDays, lastMaintenanceDate: rawLastDate, runningHoursEnabled,
                currentRunningHours, maintenanceIntervalHours, warningHoursBefore, lastMaintenanceHours: rawLastHours,
            });
            if ('error' in schedule) {
                res.status(400).json(buildErrorResponse(schedule.error.code, schedule.error.message));
                return;
            }

            const created = await db.$transaction(async (tx: any) => {
                const quota = await lockAndCheckTenantQuota(tx, req.user!.companyId, 'equipment');
                if (!quota.allowed) return { quota, part: null };
                const part = await tx.part.create({
                    data: {
                        name, partNumber, description,
                        criticality: criticality || 'MEDIUM',
                        warningDaysBefore: typeof warningDaysBefore === 'number' ? warningDaysBefore : 7,
                        systemId,
                        ...schedule.data,
                        substitutePartNumber,
                        substitutePartNote,
                        companyId: req.user!.companyId
                    },
                    include: { system: true }
                });
                return { quota, part };
            });
            if (!created.part) {
                const { current, max } = created.quota;
                res.status(403).json(buildErrorResponse(
                    'EQUIPMENT_LIMIT_REACHED',
                    `Equipment limit reached (${max}). Please upgrade your plan.`,
                    { current, max, requested: 1 },
                ));
                return;
            }

            res.status(201).json({ success: true, data: created.part });
        } catch (error: any) {
            logger.error('Error creating part', {
                error: error?.message || error,
                code: error?.code,
                meta: error?.meta,
                stack: error?.stack?.split('\n').slice(0, 5).join('\n')
            });
            res.status(500).json({ error: { code: 'PART_CREATE_FAILED', message: 'Failed to create part' } });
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
                res.status(400).json(buildErrorResponse(
                    'VALIDATION_ERROR',
                    'Validation failed',
                    errors.array(),
                ));
                return;
            }

            const companyId = req.user!.companyId;
            const db = getTenantPrisma(companyId);

            const { name, partNumber: rawPN, description: rawDesc, criticality, maintenanceIntervalDays, warningDaysBefore,
                    runningHoursEnabled, currentRunningHours, maintenanceIntervalHours, warningHoursBefore,
                    substitutePartNumber: rawSubPN, substitutePartNote: rawSubNote, expectedVersion,
                    lastMaintenanceDate: rawLastDate, lastMaintenanceHours } = req.body;

            const partNumber = rawPN !== undefined ? (rawPN?.trim() || null) : undefined;
            const description = rawDesc !== undefined ? (rawDesc?.trim() || null) : undefined;
            const substitutePartNumber = rawSubPN !== undefined ? (rawSubPN?.trim() || null) : undefined;
            const substitutePartNote = rawSubNote !== undefined ? (rawSubNote?.trim() || null) : undefined;

            const result = await updatePartWithVersion(
                db,
                req.params.id,
                companyId,
                expectedVersion,
                {
                    name, partNumber, description, criticality, maintenanceIntervalDays, warningDaysBefore,
                    runningHoursEnabled, currentRunningHours, maintenanceIntervalHours,
                    warningHoursBefore, substitutePartNumber, substitutePartNote,
                    // null clears a value entered by hand (refused once approved records exist).
                    lastMaintenanceDate: rawLastDate === null ? null : rawLastDate ? new Date(rawLastDate) : undefined,
                    lastMaintenanceHours: lastMaintenanceHours === null ? null : typeof lastMaintenanceHours === 'number' ? lastMaintenanceHours : undefined,
                },
                req.user!.id,
            );

            if (result.outcome === 'not_found') {
                res.status(404).json(buildErrorResponse('PART_NOT_FOUND', 'Part not found'));
                return;
            }
            if (result.outcome === 'invalid') {
                res.status(400).json(buildErrorResponse(result.code, result.message));
                return;
            }
            if (result.outcome === 'conflict') {
                res.status(409).json(buildErrorResponse(
                    'OPTIMISTIC_LOCK',
                    'Part changed; refresh and retry',
                ));
                return;
            }

            res.json({ success: true, data: result.part });
        } catch (error) {
            logger.error('Error updating part', { error, partId: req.params.id });
            res.status(500).json(buildErrorResponse(
                'PART_UPDATE_FAILED',
                'Failed to update part',
            ));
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
                where: {
                    id: req.params.id,
                    deletedAt: null,
                    system: buildActiveSystemScope(null),
                }
            });
            if (!existingDel) {
                res.status(404).json({ success: false, error: { code: 'PART_NOT_FOUND', message: 'Part not found' } });
                return;
            }

            await db.part.update({
                where: { id: req.params.id },
                data: { deletedAt: new Date() }
            });
            res.json({ success: true, message: 'Part deleted successfully' });
        } catch {
            res.status(500).json({ success: false, error: 'Failed to delete part' });
        }
    }
);

export default router;
