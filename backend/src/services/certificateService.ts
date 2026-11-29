import { CertificateStatus, ClassSociety, Prisma } from '@prisma/client';
import { TenantPrismaClient } from '../config/tenantPrisma';
import logger from '../config/logger';

// Business errors
export class CertificateNotFoundError extends Error {
    constructor(id: string) {
        super(`Certificate with ID ${id} not found`);
        this.name = 'CertificateNotFoundError';
    }
}

export class BusinessRuleError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'BusinessRuleError';
    }
}

// Filter types
export interface CertificateFilters {
    classSociety?: string;
    status?: string;
    facilityId?: string | string[];
    search?: string;
    page?: number;
    limit?: number;
}

// Certificate data types
export interface CreateCertificateData {
    name: string;
    certificateNo?: string;
    category?: string;
    issuedBy: string;
    classSociety?: ClassSociety;
    issuedDate: Date;
    expiryDate: Date;
    lastEndorsement?: Date;
    nextEndorsement?: Date;
    notes?: string;
    facilityId: string;
    documentUrl?: string;
    metadata?: Record<string, any>;
}

export interface UpdateCertificateData {
    name?: string;
    certificateNo?: string;
    category?: string;
    issuedBy?: string;
    classSociety?: ClassSociety | null;
    issuedDate?: Date;
    expiryDate?: Date;
    lastEndorsement?: Date | null;
    nextEndorsement?: Date | null;
    notes?: string;
    facilityId?: string;
    documentUrl?: string | null;
    metadata?: Record<string, any>;
}

export interface RenewCertificateData {
    certificateNo?: string;
    issuedBy?: string;
    classSociety?: ClassSociety | null;
    issuedDate: Date;
    expiryDate: Date;
    lastEndorsement?: Date | null;
    nextEndorsement?: Date | null;
    notes?: string;
    documentUrl?: string | null;
    metadata?: Record<string, unknown>;
}

export const CERTIFICATE_EXPIRING_SOON_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Statuses that follow the expiry date; RENEWED and SUSPENDED are set by people. */
export const DATE_DERIVED_CERTIFICATE_STATUSES: CertificateStatus[] = [
    CertificateStatus.ACTIVE,
    CertificateStatus.EXPIRING_SOON,
    CertificateStatus.EXPIRED,
];

/**
 * Query filter for the certificates calculateCertificateStatus maps to `status`, so counts,
 * filters and the daily job agree with the dates even when the stored status is stale.
 */
export function certificateStatusWhere(status: CertificateStatus, now = new Date()): Prisma.CertificateWhereInput {
    if (!DATE_DERIVED_CERTIFICATE_STATUSES.includes(status)) return { status };
    // ceil(days) < 0 means a full day has passed since the expiry date.
    const expiredBy = new Date(now.getTime() - DAY_MS);
    const soonBy = new Date(now.getTime() + CERTIFICATE_EXPIRING_SOON_DAYS * DAY_MS);
    const expiryDate = status === CertificateStatus.EXPIRED
        ? { lte: expiredBy }
        : status === CertificateStatus.EXPIRING_SOON
            ? { gt: expiredBy, lte: soonBy }
            : { gt: soonBy };
    return { status: { in: DATE_DERIVED_CERTIFICATE_STATUSES }, expiryDate };
}

/**
 * Calculate certificate status based on expiry date
 */
export function calculateCertificateStatus(expiryDate: Date): CertificateStatus {
    const now = new Date();
    const daysUntilExpiry = Math.ceil((expiryDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

    if (daysUntilExpiry < 0) {
        return CertificateStatus.EXPIRED;
    } else if (daysUntilExpiry <= CERTIFICATE_EXPIRING_SOON_DAYS) {
        return CertificateStatus.EXPIRING_SOON;
    } else {
        return CertificateStatus.ACTIVE;
    }
}

/**
 * The status to show: the expiry date decides ACTIVE / EXPIRING_SOON / EXPIRED (same rule as
 * certificateStatusWhere), so a badge never disagrees with the cards and filters while the
 * stored value waits for the daily job. RENEWED and SUSPENDED come from storage.
 */
export function displayCertificateStatus(status: CertificateStatus, expiryDate: Date): CertificateStatus {
    return DATE_DERIVED_CERTIFICATE_STATUSES.includes(status) ? calculateCertificateStatus(expiryDate) : status;
}

/**
 * Get days until expiry
 */
export function getDaysUntilExpiry(expiryDate: Date): number {
    const now = new Date();
    return Math.ceil((expiryDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
}

/**
 * List certificates with filters and pagination
 */
export async function listCertificates(
    prisma: TenantPrismaClient,
    companyId: string,
    filters: CertificateFilters
) {
    const { classSociety, status, facilityId, search, page = 1, limit = 20 } = filters;

    const whereClause: Prisma.CertificateWhereInput = {
        companyId,
    };

    if (classSociety) {
        whereClause.classSociety = classSociety as ClassSociety;
    }

    if (status) {
        // Same date rule as the statistic cards, so a filter shows what its card counts.
        Object.assign(whereClause, certificateStatusWhere(status as CertificateStatus));
    }

    if (facilityId) {
        whereClause.facilityId = Array.isArray(facilityId) ? { in: facilityId } : facilityId;
    }

    if (search) {
        whereClause.OR = [
            { name: { contains: search, mode: 'insensitive' } },
            { certificateNo: { contains: search, mode: 'insensitive' } },
            { issuedBy: { contains: search, mode: 'insensitive' } },
        ];
    }

    const skip = (page - 1) * limit;

    const [certificates, total] = await Promise.all([
        prisma.certificate.findMany({
            where: whereClause,
            include: {
                facility: { select: { id: true, name: true, identifier: true } },
            },
            orderBy: [
                { expiryDate: 'asc' },
                { createdAt: 'desc' },
            ],
            skip,
            take: limit,
        }),
        prisma.certificate.count({ where: whereClause }),
    ]);

    // Auto-update status based on dates
    const updatedCertificates = certificates.map(cert => {
        const calculatedStatus = calculateCertificateStatus(cert.expiryDate);
        const daysUntilExpiry = getDaysUntilExpiry(cert.expiryDate);

        const status = displayCertificateStatus(cert.status, cert.expiryDate);
        return {
            ...cert,
            status,
            calculatedStatus,
            daysUntilExpiry,
            needsUpdate: cert.status !== status,
        };
    });

    return {
        certificates: updatedCertificates,
        pagination: {
            page,
            limit,
            total,
            pages: Math.ceil(total / limit),
        },
    };
}

/**
 * Get single certificate by ID
 */
export async function getCertificateById(
    prisma: TenantPrismaClient,
    id: string,
    companyId: string
) {
    const certificate = await prisma.certificate.findFirst({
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
            company: {
                select: {
                    id: true,
                    name: true,
                },
            },
            previousCertificate: {
                select: {
                    id: true,
                    certificateNo: true,
                    issuedDate: true,
                    expiryDate: true,
                    status: true,
                },
            },
            renewedCertificate: {
                select: {
                    id: true,
                    certificateNo: true,
                    issuedDate: true,
                    expiryDate: true,
                    status: true,
                },
            },
        },
    });

    if (!certificate) {
        throw new CertificateNotFoundError(id);
    }

    const calculatedStatus = calculateCertificateStatus(certificate.expiryDate);
    const daysUntilExpiry = getDaysUntilExpiry(certificate.expiryDate);

    const status = displayCertificateStatus(certificate.status, certificate.expiryDate);
    return {
        ...certificate,
        status,
        calculatedStatus,
        daysUntilExpiry,
        // Stored value is stale until the daily job runs; never true for RENEWED or SUSPENDED.
        needsUpdate: certificate.status !== status,
    };
}

/**
 * Create new certificate
 */
export async function createCertificate(
    prisma: TenantPrismaClient,
    companyId: string,
    data: CreateCertificateData
) {
    // Validate dates
    if (data.expiryDate <= data.issuedDate) {
        throw new BusinessRuleError('Expiry date must be after issued date');
    }

    // Verify facility belongs to company
    const facility = await prisma.facility.findFirst({
        where: {
            id: data.facilityId,
            companyId,
        },
    });

    if (!facility) {
        throw new BusinessRuleError('Facility not found or access denied');
    }

    // Calculate initial status
    const status = calculateCertificateStatus(data.expiryDate);

    const certificate = await prisma.certificate.create({
        data: {
            name: data.name,
            certificateNo: data.certificateNo,
            category: data.category || 'statutory',
            issuedBy: data.issuedBy,
            classSociety: data.classSociety,
            issuedDate: data.issuedDate,
            expiryDate: data.expiryDate,
            lastEndorsement: data.lastEndorsement,
            nextEndorsement: data.nextEndorsement,
            status,
            notes: data.notes,
            documentUrl: data.documentUrl,
            metadata: data.metadata || {},
            facilityId: data.facilityId,
            companyId,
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

    return certificate;
}

/**
 * Update certificate
 */
export async function updateCertificate(
    prisma: TenantPrismaClient,
    id: string,
    companyId: string,
    data: UpdateCertificateData
) {
    // Check certificate exists
    const existing = await prisma.certificate.findFirst({
        where: { id, companyId },
        include: { renewedCertificate: { select: { id: true } } },
    });

    if (!existing) {
        throw new CertificateNotFoundError(id);
    }
    if (existing.status === CertificateStatus.RENEWED || existing.renewedCertificate) {
        throw new BusinessRuleError('Renewed certificate history is immutable');
    }

    // Validate dates if both provided
    const issuedDate = data.issuedDate || existing.issuedDate;
    const expiryDate = data.expiryDate || existing.expiryDate;

    if (expiryDate <= issuedDate) {
        throw new BusinessRuleError('Expiry date must be after issued date');
    }

    // Verify new facility if changed
    if (data.facilityId && data.facilityId !== existing.facilityId) {
        const facility = await prisma.facility.findFirst({
            where: {
                id: data.facilityId,
                companyId,
            },
        });

        if (!facility) {
            throw new BusinessRuleError('Facility not found or access denied');
        }
    }

    // Recalculate status if expiry date changed
    let newStatus: CertificateStatus = existing.status;
    if (data.expiryDate) {
        newStatus = calculateCertificateStatus(data.expiryDate);
    }

    const updated = await prisma.certificate.update({
        where: { id },
        data: {
            ...(data.name && { name: data.name }),
            ...(data.certificateNo !== undefined && { certificateNo: data.certificateNo }),
            ...(data.category && { category: data.category }),
            ...(data.issuedBy && { issuedBy: data.issuedBy }),
            ...(data.classSociety !== undefined && { classSociety: data.classSociety }),
            ...(data.issuedDate && { issuedDate: data.issuedDate }),
            ...(data.expiryDate && { expiryDate: data.expiryDate }),
            ...(data.lastEndorsement !== undefined && { lastEndorsement: data.lastEndorsement }),
            ...(data.nextEndorsement !== undefined && { nextEndorsement: data.nextEndorsement }),
            status: newStatus,
            ...(data.notes !== undefined && { notes: data.notes }),
            ...(data.documentUrl !== undefined && { documentUrl: data.documentUrl }),
            ...(data.metadata && { metadata: data.metadata }),
            ...(data.facilityId && { facilityId: data.facilityId }),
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

    return updated;
}

/**
 * Creates a new certificate row for a renewal while preserving the previous
 * certificate as immutable historical evidence. The source row is locked so
 * two concurrent renewal requests cannot create competing successors.
 */
export async function renewCertificate(
    prisma: TenantPrismaClient,
    id: string,
    companyId: string,
    data: RenewCertificateData,
) {
    if (data.expiryDate <= data.issuedDate) {
        throw new BusinessRuleError('Expiry date must be after issued date');
    }

    return prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT "id"
            FROM "certificates"
            WHERE "id" = ${id}
              AND "companyId" = ${companyId}
            FOR UPDATE
        `);
        if (locked.length === 0) throw new CertificateNotFoundError(id);

        const existing = await tx.certificate.findFirst({
            where: { id, companyId },
            include: { renewedCertificate: { select: { id: true } } },
        });
        if (!existing) throw new CertificateNotFoundError(id);
        if (existing.status === CertificateStatus.RENEWED || existing.renewedCertificate) {
            throw new BusinessRuleError('Certificate already has a renewal successor');
        }

        const successor = await tx.certificate.create({
            data: {
                name: existing.name,
                certificateNo: data.certificateNo,
                category: existing.category,
                issuedBy: data.issuedBy ?? existing.issuedBy,
                classSociety: data.classSociety === undefined
                    ? existing.classSociety
                    : data.classSociety,
                issuedDate: data.issuedDate,
                expiryDate: data.expiryDate,
                lastEndorsement: data.lastEndorsement,
                nextEndorsement: data.nextEndorsement,
                status: calculateCertificateStatus(data.expiryDate),
                notes: data.notes,
                documentUrl: data.documentUrl,
                metadata: (data.metadata ?? {}) as Prisma.InputJsonValue,
                previousCertificateId: existing.id,
                facilityId: existing.facilityId,
                companyId,
            },
            include: {
                previousCertificate: {
                    select: { id: true, certificateNo: true, expiryDate: true },
                },
                facility: {
                    select: { id: true, name: true, identifier: true },
                },
            },
        });

        await tx.certificate.update({
            where: { id: existing.id },
            data: { status: CertificateStatus.RENEWED },
        });
        return successor;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

/**
 * Delete certificate
 */
export async function deleteCertificate(
    prisma: TenantPrismaClient,
    id: string,
    companyId: string
) {
    const existing = await prisma.certificate.findFirst({
        where: { id, companyId },
        include: { renewedCertificate: { select: { id: true } } },
    });

    if (!existing) {
        throw new CertificateNotFoundError(id);
    }
    if (existing.previousCertificateId || existing.renewedCertificate) {
        throw new BusinessRuleError('Certificate renewal lineage cannot be deleted');
    }

    await prisma.certificate.delete({
        where: { id },
    });

    return { id, deleted: true };
}

/**
 * Move every date-derived certificate of a company to the status its expiry date implies.
 * Set-based, so it loads nothing into memory and running it twice changes nothing.
 * Returns count of updated certificates
 */
export async function checkExpiryStatus(
    prisma: TenantPrismaClient,
    companyId: string,
    now = new Date(),
): Promise<number> {
    let updatedCount = 0;
    for (const status of DATE_DERIVED_CERTIFICATE_STATUSES) {
        const { count } = await prisma.certificate.updateMany({
            where: {
                companyId,
                ...certificateStatusWhere(status, now),
                status: { in: DATE_DERIVED_CERTIFICATE_STATUSES.filter((other) => other !== status) },
            },
            data: { status },
        });
        updatedCount += count;
    }

    logger.info(`Updated ${updatedCount} certificate statuses for company ${companyId}`);
    return updatedCount;
}

/**
 * Get certificate statistics for a company
 */
export async function getCertificateStats(
    prisma: TenantPrismaClient,
    companyId: string,
    facilityId?: string | string[]
) {
    // V7.5 M4: accepts an array so non-admins can be scoped to ALL their assigned
    // facilities (an empty array intentionally matches nothing → all-zero stats).
    const whereClause: Prisma.CertificateWhereInput = {
        companyId,
        ...(facilityId && { facilityId: Array.isArray(facilityId) ? { in: facilityId } : facilityId }),
    };
    // Counted from the expiry date, so the cards are right before the daily job has run.
    const now = new Date();

    const [
        total,
        active,
        expiringSoon,
        expired,
        byClassSociety,
    ] = await Promise.all([
        prisma.certificate.count({ where: whereClause }),
        prisma.certificate.count({
            where: { ...whereClause, ...certificateStatusWhere(CertificateStatus.ACTIVE, now) },
        }),
        prisma.certificate.count({
            where: { ...whereClause, ...certificateStatusWhere(CertificateStatus.EXPIRING_SOON, now) },
        }),
        prisma.certificate.count({
            where: { ...whereClause, ...certificateStatusWhere(CertificateStatus.EXPIRED, now) },
        }),
        prisma.certificate.groupBy({
            by: ['classSociety'],
            where: whereClause,
            _count: { id: true },
        }),
    ]);

    return {
        total,
        active,
        expiringSoon,
        expired,
        byClassSociety: byClassSociety.map(item => ({
            classSociety: item.classSociety || 'OTHER',
            count: item._count.id,
        })),
    };
}

/**
 * Get expiring certificates (for notifications)
 */
export async function getExpiringCertificates(
    prisma: TenantPrismaClient,
    companyId: string,
    daysThreshold: number = 30
) {
    const thresholdDate = new Date();
    thresholdDate.setDate(thresholdDate.getDate() + daysThreshold);

    const certificates = await prisma.certificate.findMany({
        where: {
            companyId,
            expiryDate: {
                lte: thresholdDate,
                gte: new Date(),
            },
            status: {
                in: [CertificateStatus.ACTIVE, CertificateStatus.EXPIRING_SOON],
            },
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
        orderBy: { expiryDate: 'asc' },
    });

    return certificates.map(cert => ({
        ...cert,
        daysUntilExpiry: getDaysUntilExpiry(cert.expiryDate),
    }));
}
