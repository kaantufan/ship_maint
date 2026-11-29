import {
    SurveyType,
    SurveyStatus,
    ClassSociety,
    Prisma,
    SurveyFindingSeverity,
    SurveyFindingStatus,
    UserRole,
    WorkOrderStatus,
} from '@prisma/client';
import { getTenantPrisma } from '../config/tenantPrisma';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import { DOCUMENT_FACILITY_INCLUDE } from './facilityScopeService';
import { isDocumentMalwareResultTrusted } from './documentMalwareTrust';

export interface SurveyFilters {
    facilityId?: string | string[];
    status?: SurveyStatus;
    surveyType?: SurveyType;
    classSociety?: ClassSociety;
    dueDateFrom?: Date;
    dueDateTo?: Date;
    search?: string;
}

export interface CreateSurveyInput {
    surveyType: SurveyType;
    description?: string;
    classSociety: ClassSociety;
    surveyorName?: string;
    surveyorEmail?: string;
    dueDate: Date;
    windowStart?: Date;
    windowEnd?: Date;
    estimatedCost?: number;
    notes?: string;
    facilityId: string;
    findings?: SurveyFinding[];
}

export interface UpdateSurveyInput {
    surveyType?: SurveyType;
    description?: string;
    classSociety?: ClassSociety;
    surveyorName?: string;
    surveyorEmail?: string;
    dueDate?: Date;
    windowStart?: Date;
    windowEnd?: Date;
    completedDate?: Date;
    estimatedCost?: number;
    actualCost?: number;
    notes?: string;
    findings?: SurveyFinding[];
    conditions?: string;
}

export interface SurveyFinding {
    id: string;
    description: string;
    severity: 'minor' | 'major' | 'critical';
    status: 'open' | 'in_progress' | 'resolved';
    resolvedDate?: Date;
    notes?: string;
}

export class SurveyFindingRuleError extends Error {
    constructor(
        public readonly code: string,
        message: string,
        public readonly status = 409,
    ) {
        super(message);
        this.name = 'SurveyFindingRuleError';
    }
}

export interface CreateSurveyFindingInput {
    description: string;
    severity: SurveyFindingSeverity;
    dueDate: Date;
    ownerId: string;
    correctiveWorkOrderId: string;
}

export interface CloseSurveyFindingInput {
    actorId: string;
    closureEvidenceDocumentId: string;
    surveyId?: string;
}

export const SURVEY_DUE_SOON_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Statuses that follow the due date; IN_PROGRESS, COMPLETED and POSTPONED are set by people. */
export const DATE_DERIVED_SURVEY_STATUSES: SurveyStatus[] = [
    SurveyStatus.SCHEDULED,
    SurveyStatus.DUE_SOON,
    SurveyStatus.OVERDUE,
];

/**
 * Query filter for the surveys whose due date puts them in `status`. Overdue starts once a
 * full day has passed since the due date, the same day rule as certificates and the survey list.
 */
export function surveyStatusWhere(status: SurveyStatus, now = new Date()): Prisma.SurveyWhereInput {
    if (!DATE_DERIVED_SURVEY_STATUSES.includes(status)) return { status };
    const overdueBy = new Date(now.getTime() - DAY_MS);
    const soonBy = new Date(now.getTime() + SURVEY_DUE_SOON_DAYS * DAY_MS);
    const dueDate = status === SurveyStatus.OVERDUE
        ? { lte: overdueBy }
        : status === SurveyStatus.DUE_SOON
            ? { gt: overdueBy, lte: soonBy }
            : { gt: soonBy };
    return { status: { in: DATE_DERIVED_SURVEY_STATUSES }, dueDate };
}

/**
 * The status the due date gives a date-derived survey (the rule of surveyStatusWhere);
 * IN_PROGRESS, COMPLETED and POSTPONED are returned as stored.
 */
export function deriveSurveyStatus(status: SurveyStatus, dueDate: Date, now = new Date()): SurveyStatus {
    if (!DATE_DERIVED_SURVEY_STATUSES.includes(status)) return status;
    const days = Math.ceil((dueDate.getTime() - now.getTime()) / DAY_MS);
    if (days < 0) return SurveyStatus.OVERDUE;
    return days <= SURVEY_DUE_SOON_DAYS ? SurveyStatus.DUE_SOON : SurveyStatus.SCHEDULED;
}

/** Shown status: the date decides, so lists, details and filters agree before the daily job runs. */
function withDisplayStatus<T extends { status: SurveyStatus; dueDate: Date }>(survey: T): T {
    return { ...survey, status: deriveSurveyStatus(survey.status, survey.dueDate) };
}

/**
 * Move every date-derived survey of a company to the status its due date implies.
 * Set-based and safe to run twice. Returns the number of surveys changed.
 */
export async function checkSurveyDueStatus(
    db: TenantPrismaClient,
    companyId: string,
    now = new Date(),
): Promise<number> {
    let updated = 0;
    for (const status of DATE_DERIVED_SURVEY_STATUSES) {
        const { count } = await db.survey.updateMany({
            where: {
                companyId,
                ...surveyStatusWhere(status, now),
                status: { in: DATE_DERIVED_SURVEY_STATUSES.filter((other) => other !== status) },
            },
            data: { status },
        });
        updated += count;
    }
    return updated;
}

/**
 * List surveys with filters
 */
export async function listSurveys(
    companyId: string,
    filters: SurveyFilters = {}
): Promise<{ surveys: any[]; total: number }> {
    const db = getTenantPrisma(companyId);

    const where: Prisma.SurveyWhereInput = {
        companyId,
    };

    if (filters.facilityId) {
        where.facilityId = Array.isArray(filters.facilityId)
            ? { in: filters.facilityId }
            : filters.facilityId;
    }

    if (filters.status) {
        Object.assign(where, surveyStatusWhere(filters.status));
    }

    if (filters.surveyType) {
        where.surveyType = filters.surveyType;
    }

    if (filters.classSociety) {
        where.classSociety = filters.classSociety;
    }

    if (filters.dueDateFrom || filters.dueDateTo) {
        where.dueDate = {};
        if (filters.dueDateFrom) {
            where.dueDate.gte = filters.dueDateFrom;
        }
        if (filters.dueDateTo) {
            where.dueDate.lte = filters.dueDateTo;
        }
    }

    if (filters.search) {
        where.OR = [
            { description: { contains: filters.search, mode: 'insensitive' } },
            { surveyorName: { contains: filters.search, mode: 'insensitive' } },
            { notes: { contains: filters.search, mode: 'insensitive' } },
        ];
    }

    const [surveys, total] = await Promise.all([
        db.survey.findMany({
            where,
            include: {
                facility: {
                    select: {
                        id: true,
                        name: true,
                        identifier: true,
                    },
                },
            },
            orderBy: { dueDate: 'asc' },
        }),
        db.survey.count({ where }),
    ]);

    return { surveys: surveys.map(withDisplayStatus), total };
}

/**
 * Get survey by ID
 */
export async function getSurveyById(
    id: string,
    companyId: string
): Promise<any | null> {
    const db = getTenantPrisma(companyId);

    const survey = await db.survey.findFirst({
        where: {
            id,
            companyId,
        },
        include: {
            facility: {
                select: {
                    id: true,
                    name: true,
                    identifier: true,
                    flag: true,
                },
            },
            findingRecords: {
                include: {
                    owner: { select: { id: true, name: true } },
                    correctiveWorkOrder: {
                        select: { id: true, workOrderNumber: true, title: true, status: true },
                    },
                    closureEvidenceDocument: {
                        select: {
                            id: true,
                            title: true,
                            fileName: true,
                            malwareScanStatus: true,
                        },
                    },
                },
                orderBy: [{ status: 'asc' }, { dueDate: 'asc' }],
            },
        },
    });

    return survey ? withDisplayStatus(survey) : null;
}

export async function createSurveyFinding(
    db: TenantPrismaClient,
    companyId: string,
    surveyId: string,
    input: CreateSurveyFindingInput,
) {
    if (!input.description.trim()) {
        throw new SurveyFindingRuleError('FINDING_DESCRIPTION_REQUIRED', 'Finding description is required', 400);
    }
    if (!Number.isFinite(input.dueDate.getTime())) {
        throw new SurveyFindingRuleError('FINDING_DUE_DATE_INVALID', 'Finding due date is invalid', 400);
    }

    return db.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string; facilityId: string }>>(Prisma.sql`
            SELECT "id", "facilityId"
            FROM "surveys"
            WHERE "id" = ${surveyId}
              AND "companyId" = ${companyId}
            FOR UPDATE
        `);
        if (locked.length === 0) {
            throw new SurveyFindingRuleError('SURVEY_NOT_FOUND', 'Survey not found', 404);
        }
        const facilityId = locked[0].facilityId;

        const [owner, correctiveWorkOrder] = await Promise.all([
            tx.user.findFirst({
                where: { id: input.ownerId, companyId, isActive: true, deletedAt: null },
                select: {
                    id: true,
                    facilityAssignments: {
                        where: { facilityId, companyId },
                        select: { id: true },
                    },
                },
            }),
            tx.workOrder.findFirst({
                where: {
                    id: input.correctiveWorkOrderId,
                    companyId,
                    facilityId,
                    deletedAt: null,
                    status: { not: WorkOrderStatus.CANCELLED },
                },
                select: { id: true },
            }),
        ]);
        if (!owner || owner.facilityAssignments.length === 0) {
            throw new SurveyFindingRuleError(
                'FINDING_OWNER_FACILITY_MISMATCH',
                'Finding owner must be assigned to the survey facility',
                400,
            );
        }
        if (!correctiveWorkOrder) {
            throw new SurveyFindingRuleError(
                'CORRECTIVE_WORK_ORDER_SCOPE_INVALID',
                'Corrective work order must belong to the survey facility',
                400,
            );
        }

        return tx.surveyFinding.create({
            data: {
                companyId,
                facilityId,
                surveyId,
                description: input.description.trim(),
                severity: input.severity,
                dueDate: input.dueDate,
                ownerId: input.ownerId,
                correctiveWorkOrderId: input.correctiveWorkOrderId,
            },
            include: {
                owner: { select: { id: true, name: true } },
                correctiveWorkOrder: {
                    select: { id: true, workOrderNumber: true, title: true, status: true },
                },
            },
        });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function closeSurveyFinding(
    db: TenantPrismaClient,
    companyId: string,
    findingId: string,
    input: CloseSurveyFindingInput,
) {
    return db.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT "id"
            FROM "survey_findings"
            WHERE "id" = ${findingId}
              AND "companyId" = ${companyId}
            FOR UPDATE
        `);
        if (locked.length === 0) {
            throw new SurveyFindingRuleError('FINDING_NOT_FOUND', 'Survey finding not found', 404);
        }
        const finding = await tx.surveyFinding.findFirst({
            where: {
                id: findingId,
                companyId,
                ...(input.surveyId ? { surveyId: input.surveyId } : {}),
            },
            include: {
                correctiveWorkOrder: { select: { status: true } },
            },
        });
        if (!finding) {
            throw new SurveyFindingRuleError('FINDING_NOT_FOUND', 'Survey finding not found', 404);
        }
        if (finding.status === SurveyFindingStatus.CLOSED) {
            if (
                finding.closedById === input.actorId
                && finding.closureEvidenceDocumentId === input.closureEvidenceDocumentId
            ) return finding;
            throw new SurveyFindingRuleError('FINDING_ALREADY_CLOSED', 'Survey finding is already closed');
        }

        const actor = await tx.user.findFirst({
            where: { id: input.actorId, companyId, isActive: true, deletedAt: null },
            select: {
                role: true,
                facilityAssignments: {
                    where: { facilityId: finding.facilityId, companyId },
                    select: { id: true },
                },
            },
        });
        if (
            !actor
            || (
                actor.role !== UserRole.ADMIN
                && actor.role !== UserRole.SUPER_ADMIN
                && actor.facilityAssignments.length === 0
            )
        ) {
            throw new SurveyFindingRuleError(
                'FINDING_CLOSE_FACILITY_FORBIDDEN',
                'Actor cannot close findings for this facility',
                403,
            );
        }
        if (finding.correctiveWorkOrder.status !== WorkOrderStatus.COMPLETED) {
            throw new SurveyFindingRuleError(
                'CORRECTIVE_WORK_ORDER_INCOMPLETE',
                'Corrective work order must be completed before finding closure',
            );
        }

        const evidence = await tx.document.findFirst({
            where: {
                id: input.closureEvidenceDocumentId,
                companyId,
                facilityId: finding.facilityId,
            },
            include: DOCUMENT_FACILITY_INCLUDE,
        });
        if (!evidence || !isDocumentMalwareResultTrusted(evidence)) {
            throw new SurveyFindingRuleError(
                'CLOSURE_EVIDENCE_UNVERIFIED',
                'Clean evidence from the survey facility is required for closure',
            );
        }

        const closedAt = new Date();
        return tx.surveyFinding.update({
            where: { id: finding.id },
            data: {
                status: SurveyFindingStatus.CLOSED,
                closedAt,
                closedById: input.actorId,
                closureEvidenceDocumentId: evidence.id,
            },
            include: {
                owner: { select: { id: true, name: true } },
                closedBy: { select: { id: true, name: true } },
                correctiveWorkOrder: {
                    select: { id: true, workOrderNumber: true, title: true, status: true },
                },
                closureEvidenceDocument: {
                    select: { id: true, title: true, fileName: true, malwareScanStatus: true },
                },
            },
        });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

/**
 * Create new survey
 */
export async function createSurvey(
    companyId: string,
    data: CreateSurveyInput
): Promise<any> {
    const db = getTenantPrisma(companyId);

    // Validate facility belongs to company
    const facility = await db.facility.findFirst({
        where: {
            id: data.facilityId,
            companyId,
        },
    });

    if (!facility) {
        throw new Error('Facility not found');
    }

    const findingsData = data.findings?.length
        ? { findings: JSON.stringify(data.findings) }
        : {};

    const survey = await db.survey.create({
        data: {
            surveyType: data.surveyType,
            description: data.description,
            classSociety: data.classSociety,
            surveyorName: data.surveyorName,
            surveyorEmail: data.surveyorEmail,
            dueDate: data.dueDate,
            windowStart: data.windowStart,
            windowEnd: data.windowEnd,
            estimatedCost: data.estimatedCost !== undefined
                ? new Prisma.Decimal(data.estimatedCost)
                : null,
            notes: data.notes,
            facilityId: data.facilityId,
            companyId,
            ...findingsData,
        },
        include: {
            facility: {
                select: {
                    id: true,
                    name: true,
                    identifier: true,
                },
            },
        },
    });

    return survey;
}

/**
 * Update survey
 */
export async function updateSurvey(
    id: string,
    companyId: string,
    data: UpdateSurveyInput
): Promise<any> {
    const db = getTenantPrisma(companyId);

    const existing = await db.survey.findFirst({
        where: {
            id,
            companyId,
        },
    });

    if (!existing) {
        throw new Error('Survey not found');
    }

    const updateData: Prisma.SurveyUpdateInput = {
        surveyType: data.surveyType,
        description: data.description,
        classSociety: data.classSociety,
        surveyorName: data.surveyorName,
        surveyorEmail: data.surveyorEmail,
        dueDate: data.dueDate,
        windowStart: data.windowStart,
        windowEnd: data.windowEnd,
        completedDate: data.completedDate,
        actualCost: data.actualCost !== undefined
            ? new Prisma.Decimal(data.actualCost)
            : undefined,
        estimatedCost: data.estimatedCost !== undefined
            ? new Prisma.Decimal(data.estimatedCost)
            : undefined,
        notes: data.notes,
        conditions: data.conditions,
    };

    // Handle findings update
    if (data.findings !== undefined) {
        updateData.findings = data.findings.length
            ? JSON.stringify(data.findings)
            : null;
    }

    // A new due date (an extension, say) re-derives a date-driven status at once.
    if (data.dueDate) {
        updateData.status = deriveSurveyStatus(existing.status, data.dueDate);
    }

    // Auto-update status based on completedDate
    if (data.completedDate) {
        updateData.status = SurveyStatus.COMPLETED;
    }

    // Clean up undefined values
    Object.keys(updateData).forEach((key) => {
        if (updateData[key as keyof typeof updateData] === undefined) {
            delete (updateData as any)[key];
        }
    });

    const survey = await db.survey.update({
        where: { id },
        data: updateData,
        include: {
            facility: {
                select: {
                    id: true,
                    name: true,
                    identifier: true,
                },
            },
        },
    });

    return survey;
}

/**
 * Update survey status
 */
export async function updateSurveyStatus(
    id: string,
    companyId: string,
    status: SurveyStatus
): Promise<any> {
    const db = getTenantPrisma(companyId);

    const existing = await db.survey.findFirst({
        where: {
            id,
            companyId,
        },
    });

    if (!existing) {
        throw new Error('Survey not found');
    }

    const updateData: Prisma.SurveyUpdateInput = {
        status,
    };

    // Auto-set completed date when status changes to completed
    if (status === SurveyStatus.COMPLETED && !existing.completedDate) {
        updateData.completedDate = new Date();
    }
    // Leaving COMPLETED undoes what completion stamped (only completedDate is stored), so a
    // reopened survey never shows a completed date next to an open status.
    if (existing.status === SurveyStatus.COMPLETED && status !== SurveyStatus.COMPLETED) {
        updateData.completedDate = null;
    }

    const survey = await db.survey.update({
        where: { id },
        data: updateData,
        include: {
            facility: {
                select: {
                    id: true,
                    name: true,
                    identifier: true,
                },
            },
        },
    });

    return survey;
}

/**
 * Delete survey
 */
export async function deleteSurvey(
    id: string,
    companyId: string
): Promise<void> {
    const db = getTenantPrisma(companyId);

    const existing = await db.survey.findFirst({
        where: {
            id,
            companyId,
        },
    });

    if (!existing) {
        throw new Error('Survey not found');
    }

    await db.survey.delete({
        where: { id },
    });
}

/**
 * Get surveys statistics
 */
export async function getSurveyStats(
    companyId: string,
    facilityId?: string | string[]
): Promise<any> {
    const db = getTenantPrisma(companyId);

    const where: Prisma.SurveyWhereInput = {
        companyId,
    };

    if (facilityId) {
        where.facilityId = Array.isArray(facilityId) ? { in: facilityId } : facilityId;
    }
    const now = new Date();

    const [
        total,
        byStatus,
        byType,
        overdue,
        dueSoon,
    ] = await Promise.all([
        db.survey.count({ where }),
        db.survey.groupBy({
            by: ['status'],
            where,
            _count: { status: true },
        }),
        db.survey.groupBy({
            by: ['surveyType'],
            where,
            _count: { surveyType: true },
        }),
        // From the due date, so the counts hold before (and after) the daily job moves statuses.
        db.survey.count({ where: { ...where, ...surveyStatusWhere(SurveyStatus.OVERDUE, now) } }),
        db.survey.count({ where: { ...where, ...surveyStatusWhere(SurveyStatus.DUE_SOON, now) } }),
    ]);

    return {
        total,
        byStatus: byStatus.reduce((acc, item) => {
            acc[item.status] = item._count.status;
            return acc;
        }, {} as Record<string, number>),
        byType: byType.reduce((acc, item) => {
            acc[item.surveyType] = item._count.surveyType;
            return acc;
        }, {} as Record<string, number>),
        overdue,
        dueSoon,
    };
}

/**
 * Get upcoming surveys for dashboard/calendar
 */
export async function getUpcomingSurveys(
    companyId: string,
    facilityId?: string | string[],
    days: number = 90
): Promise<any[]> {
    const db = getTenantPrisma(companyId);

    const where: Prisma.SurveyWhereInput = {
        companyId,
        status: { not: SurveyStatus.COMPLETED },
        dueDate: {
            lte: new Date(Date.now() + days * 24 * 60 * 60 * 1000),
        },
    };

    if (facilityId) {
        where.facilityId = Array.isArray(facilityId) ? { in: facilityId } : facilityId;
    }

    const surveys = await db.survey.findMany({
        where,
        include: {
            facility: {
                select: {
                    id: true,
                    name: true,
                    identifier: true,
                },
            },
        },
        orderBy: { dueDate: 'asc' },
        take: 50,
    });

    return surveys;
}
