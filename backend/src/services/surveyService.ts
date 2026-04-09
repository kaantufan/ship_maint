import { SurveyType, SurveyStatus, ClassSociety, Prisma } from '@prisma/client';
import { getTenantPrisma } from '../config/tenantPrisma';

export interface SurveyFilters {
    facilityId?: string;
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
        where.facilityId = filters.facilityId;
    }

    if (filters.status) {
        where.status = filters.status;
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

    return { surveys, total };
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
        },
    });

    return survey;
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
    facilityId?: string
): Promise<any> {
    const db = getTenantPrisma(companyId);

    const where: Prisma.SurveyWhereInput = {
        companyId,
    };

    if (facilityId) {
        where.facilityId = facilityId;
    }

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
        db.survey.count({
            where: {
                ...where,
                status: { in: [SurveyStatus.SCHEDULED, SurveyStatus.DUE_SOON] },
                dueDate: { lt: new Date() },
            },
        }),
        db.survey.count({
            where: {
                ...where,
                status: SurveyStatus.SCHEDULED,
                dueDate: {
                    gte: new Date(),
                    lte: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), // 30 days
                },
            },
        }),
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
    facilityId?: string,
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
        where.facilityId = facilityId;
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
