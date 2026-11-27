import { CertificateStatus, ClassSociety, Prisma } from '@prisma/client';
import { TenantPrismaClient } from '../config/tenantPrisma';
import logger from '../config/logger';
import { DOCUMENT_RAG_ERROR_CODES, DOCUMENT_RAG_STATUS } from './ai/documentRagIndexState';
import { queueDocumentMalwareScan, resetDocumentMalwareScanData } from './documentMalwareScanService';
import { processStorageDeletion, queueStorageDeletion } from './storageDeletionOutboxService';
import { lockTenantQuotaBoundary } from './tenantQuotaService';
import { isCertificateImmutable } from './facilityScopeService';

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

/** An attached document is evidence elsewhere (compliance check, survey finding or revision). */
export class CertificateDocumentsReferencedError extends Error {
    constructor() {
        super('Attached documents are used as evidence or have revisions; remove those references first');
        this.name = 'CertificateDocumentsReferencedError';
    }
}

/** An attached document is also linked to another parent, so a facility move is ambiguous. */
export class CertificateDocumentConflictError extends Error {
    constructor() {
        super('Attached documents are linked to other records; detach them before changing the facility');
        this.name = 'CertificateDocumentConflictError';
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

/**
 * Calculate certificate status based on expiry date
 */
export function calculateCertificateStatus(expiryDate: Date): CertificateStatus {
    const now = new Date();
    const daysUntilExpiry = Math.ceil((expiryDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

    if (daysUntilExpiry < 0) {
        return CertificateStatus.EXPIRED;
    } else if (daysUntilExpiry <= 30) {
        return CertificateStatus.EXPIRING_SOON;
    } else {
        return CertificateStatus.ACTIVE;
    }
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
        whereClause.status = status as CertificateStatus;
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

        return {
            ...cert,
            calculatedStatus,
            daysUntilExpiry,
            needsUpdate: cert.status !== calculatedStatus
                && cert.status !== CertificateStatus.RENEWED
                && cert.status !== CertificateStatus.SUSPENDED,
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
            // Explicit safe fields: never the storage key or any attempt token.
            documents: {
                select: {
                    id: true,
                    title: true,
                    fileName: true,
                    fileType: true,
                    fileSize: true,
                    createdAt: true,
                    malwareScanStatus: true,
                },
                orderBy: { createdAt: 'desc' },
            },
        },
    });

    if (!certificate) {
        throw new CertificateNotFoundError(id);
    }

    const calculatedStatus = calculateCertificateStatus(certificate.expiryDate);
    const daysUntilExpiry = getDaysUntilExpiry(certificate.expiryDate);

    return {
        ...certificate,
        calculatedStatus,
        daysUntilExpiry,
        needsUpdate: certificate.status !== calculatedStatus,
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
 *
 * Everything that decides the outcome (renewal immutability, the facility
 * move, the document handling) is read after the certificate row lock, never
 * from an earlier unlocked read.
 */
export async function updateCertificate(
    prisma: TenantPrismaClient,
    id: string,
    companyId: string,
    data: UpdateCertificateData
) {
    const { updated, documentIds } = await prisma.$transaction(async (tx) => {
        // Document rows first, then the certificate: the lock order of the
        // document delete and indexing paths.
        await tx.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "documents"
            WHERE "certificateId" = ${id}
              AND "companyId" = ${companyId}
            ORDER BY "id"
            FOR UPDATE
        `);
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
        if (isCertificateImmutable(existing)) {
            throw new BusinessRuleError('Renewed certificate history is immutable');
        }

        // Validate dates if both provided
        const issuedDate = data.issuedDate || existing.issuedDate;
        const expiryDate = data.expiryDate || existing.expiryDate;

        if (expiryDate <= issuedDate) {
            throw new BusinessRuleError('Expiry date must be after issued date');
        }

        // Verify new facility if changed
        const facilityMoved = Boolean(data.facilityId) && data.facilityId !== existing.facilityId;
        if (data.facilityId && facilityMoved) {
            const facility = await tx.facility.findFirst({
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

        const updateArgs = {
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
        };

        if (!facilityMoved || !data.facilityId) {
            return { updated: await tx.certificate.update(updateArgs), documentIds: [] as string[] };
        }

        // The attached documents are authorized through the certificate's facility
        // and carry a facility-bound malware-scan verdict, so they move with it in
        // this transaction (same treatment as a work-order facility move). The
        // locked pass also covers a document committed after the first pass.
        const linked = await tx.$queryRaw<Array<{
            id: string;
            facilityId: string | null;
            systemId: string | null;
            partId: string | null;
            maintenanceRecordId: string | null;
            workOrderId: string | null;
        }>>(Prisma.sql`
            SELECT "id", "facilityId", "systemId", "partId", "maintenanceRecordId", "workOrderId"
            FROM "documents"
            WHERE "certificateId" = ${id}
              AND "companyId" = ${companyId}
            ORDER BY "id"
            FOR UPDATE
        `);
        if (linked.some((document) => document.facilityId || document.systemId || document.partId
            || document.maintenanceRecordId || document.workOrderId)) {
            throw new CertificateDocumentConflictError();
        }

        const ids = linked.map((document) => document.id);
        if (ids.length > 0) {
            // Embeddings carry the old facility; drop them and rescan under the new one.
            await tx.documentEmbedding.deleteMany({
                where: { companyId, documentId: { in: ids } },
            });
            await tx.document.updateMany({
                where: { companyId, id: { in: ids } },
                data: {
                    ...resetDocumentMalwareScanData(data.facilityId),
                    ragStatus: DOCUMENT_RAG_STATUS.NOT_INDEXED,
                    ragLastAttemptErrorCode: DOCUMENT_RAG_ERROR_CODES.MALWARE_SCAN_REQUIRED,
                    ragAttemptToken: null,
                    ragChunkCount: 0,
                    ragPageCount: null,
                    ragQueuedAt: null,
                    ragStartedAt: null,
                    ragIndexedAt: null,
                },
            });
        }
        return { updated: await tx.certificate.update(updateArgs), documentIds: ids };
    });

    for (const documentId of documentIds) {
        try {
            await queueDocumentMalwareScan({ db: prisma, companyId, documentId });
        } catch (error) {
            // The document stays quarantined (NOT_SCANNED); the reconciliation sweep retries it.
            logger.warn('Certificate document rescan could not be queued', { documentId, companyId, error });
        }
    }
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
    const deletions = await prisma.$transaction(async (tx) => {
        await lockTenantQuotaBoundary(tx, companyId);
        // Document rows first, then the certificate, then the documents again:
        // the first pass fixes the lock order shared with the document delete
        // path, the second picks up an upload that committed in between.
        await tx.$queryRaw(Prisma.sql`
            SELECT "id"
            FROM "documents"
            WHERE "certificateId" = ${id}
              AND "companyId" = ${companyId}
            ORDER BY "id"
            FOR UPDATE
        `);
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
        if (existing.previousCertificateId || existing.renewedCertificate) {
            throw new BusinessRuleError('Certificate renewal lineage cannot be deleted');
        }

        const documents = await tx.$queryRaw<Array<{ id: string; filePath: string; fileSize: number }>>(Prisma.sql`
            SELECT "id", "filePath", "fileSize"
            FROM "documents"
            WHERE "certificateId" = ${id}
              AND "companyId" = ${companyId}
            ORDER BY "id"
            FOR UPDATE
        `);

        // RESTRICT foreign keys protect evidence and revision history; say so
        // instead of failing the whole delete with a bare database error.
        const documentIds = documents.map((document) => document.id);
        if (documentIds.length > 0) {
            const referenced = (await tx.complianceCheck.count({
                where: { evidenceDocumentId: { in: documentIds } },
            })) + (await tx.surveyFinding.count({
                where: { closureEvidenceDocumentId: { in: documentIds } },
            })) + (await tx.document.count({
                where: { supersedesDocumentId: { in: documentIds } },
            }));
            if (referenced > 0) throw new CertificateDocumentsReferencedError();
        }

        // Deleting the rows alone would orphan the stored objects and free their
        // quota; the outbox keeps the bytes counted until storage confirms deletion.
        const queued: Array<{ id: string }> = [];
        for (const document of documents) {
            queued.push(await queueStorageDeletion(
                tx,
                companyId,
                document.filePath,
                { byteSize: document.fileSize },
            ));
        }
        await tx.documentEmbedding.deleteMany({
            where: { companyId, document: { certificateId: id } },
        });
        await tx.document.deleteMany({ where: { companyId, certificateId: id } });
        await tx.certificate.delete({ where: { id } });
        return queued;
    });

    for (const deletion of deletions) {
        try {
            await processStorageDeletion(prisma, companyId, deletion.id);
        } catch (error) {
            // Row and durable deletion intent are committed; the outbox retries.
            logger.warn('Certificate document storage deletion deferred', { companyId, error });
        }
    }

    return { id, deleted: true };
}

/**
 * Check and update expiry status for all certificates in a company
 * Returns count of updated certificates
 */
export async function checkExpiryStatus(
    prisma: TenantPrismaClient,
    companyId: string
): Promise<number> {
    // RENEWED and SUSPENDED are set by people, not derived from the expiry date.
    const certificates = await prisma.certificate.findMany({
        where: { companyId, status: { notIn: [CertificateStatus.RENEWED, CertificateStatus.SUSPENDED] } },
    });

    let updatedCount = 0;

    for (const cert of certificates) {
        const calculatedStatus = calculateCertificateStatus(cert.expiryDate);

        if (cert.status !== calculatedStatus) {
            await prisma.certificate.update({
                where: { id: cert.id },
                data: { status: calculatedStatus },
            });
            updatedCount++;
        }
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

    const [
        total,
        active,
        expiringSoon,
        expired,
        byClassSociety,
    ] = await Promise.all([
        prisma.certificate.count({ where: whereClause }),
        prisma.certificate.count({
            where: { ...whereClause, status: CertificateStatus.ACTIVE },
        }),
        prisma.certificate.count({
            where: { ...whereClause, status: CertificateStatus.EXPIRING_SOON },
        }),
        prisma.certificate.count({
            where: { ...whereClause, status: CertificateStatus.EXPIRED },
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
