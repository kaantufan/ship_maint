import { Prisma, UserRole } from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';
import { DOCUMENT_RAG_ERROR_CODES, DOCUMENT_RAG_STATUS } from './ai/documentRagIndexState';
import {
    DOCUMENT_FACILITY_INCLUDE,
    resolveDocumentFacilityScope,
} from './facilityScopeService';
import {
    enforceStorageReferenceWriteDeadline,
    retireStorageUploadReservation,
    STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS,
    type StorageUploadReservation,
} from './storageDeletionOutboxService';
import { lockTenantQuotaBoundary } from './tenantQuotaService';

export class DocumentEvidenceError extends Error {
    constructor(
        public readonly code: string,
        message: string,
        public readonly status = 409,
    ) {
        super(message);
        this.name = 'DocumentEvidenceError';
    }
}

export interface CreateDocumentRevisionInput {
    actorId: string;
    fileName: string;
    filePath: string;
    fileType: string;
    fileSize: number;
    contentSha256: string;
    scanFacilityId: string | null;
    uploadReservation: StorageUploadReservation;
}

/**
 * Persists a new immutable manual revision. Malware status deliberately starts
 * at NOT_SCANNED and RAG remains disabled until an approved scanner records a
 * clean result; file signature validation is not represented as a malware scan.
 */
export async function createDocumentRevision(
    db: TenantPrismaClient,
    companyId: string,
    documentId: string,
    input: CreateDocumentRevisionInput,
) {
    if (!input.fileName || !input.filePath || !input.fileType || input.fileSize <= 0
        || input.filePath !== input.uploadReservation.objectKey
        || !/^[0-9a-f]{64}$/.test(input.contentSha256)) {
        throw new DocumentEvidenceError(
            'DOCUMENT_REVISION_FILE_INVALID',
            'A non-empty revision file is required',
            400,
        );
    }

    return db.$transaction(async (tx) => {
        await enforceStorageReferenceWriteDeadline(tx);
        await lockTenantQuotaBoundary(tx, companyId);
        const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
            SELECT "id"
            FROM "documents"
            WHERE "id" = ${documentId}
              AND "companyId" = ${companyId}
            FOR UPDATE
        `);
        if (locked.length === 0) {
            throw new DocumentEvidenceError('DOCUMENT_NOT_FOUND', 'Document not found', 404);
        }
        const original = await tx.document.findFirst({
            where: { id: documentId, companyId },
            include: {
                ...DOCUMENT_FACILITY_INCLUDE,
                revisions: { select: { id: true }, take: 1 },
            },
        });
        if (!original) {
            throw new DocumentEvidenceError('DOCUMENT_NOT_FOUND', 'Document not found', 404);
        }
        if (original.maintenanceRecordId || original.workOrderId || original.certificateId) {
            throw new DocumentEvidenceError(
                'DOCUMENT_REVISION_PARENT_UNSUPPORTED',
                'Work evidence must be appended through its parent workflow',
                400,
            );
        }
        if (original.revisions.length > 0) {
            throw new DocumentEvidenceError(
                'DOCUMENT_REVISION_ALREADY_EXISTS',
                'Create the next revision from the latest document revision',
            );
        }

        const currentScope = resolveDocumentFacilityScope(original);
        if (currentScope.kind === 'invalid' || input.scanFacilityId !== currentScope.facilityId) {
            throw new DocumentEvidenceError(
                'DOCUMENT_REVISION_SCOPE_CHANGED',
                'Document facility scope changed before the revision was committed',
            );
        }
        const effectiveFacilityId = currentScope.facilityId;

        const actor = await tx.user.findFirst({
            where: { id: input.actorId, companyId, isActive: true, deletedAt: null },
            select: {
                role: true,
                facilityAssignments: effectiveFacilityId ? {
                    where: { facilityId: effectiveFacilityId, companyId },
                    select: { id: true },
                } : false,
            },
        });
        const admin = actor?.role === UserRole.ADMIN || actor?.role === UserRole.SUPER_ADMIN;
        const assigned = actor && Array.isArray(actor.facilityAssignments)
            && actor.facilityAssignments.length > 0;
        if (!actor || (effectiveFacilityId && !admin && !assigned)) {
            throw new DocumentEvidenceError(
                'DOCUMENT_REVISION_FACILITY_FORBIDDEN',
                'Actor cannot revise this facility document',
                403,
            );
        }

        const revision = await tx.document.create({
            data: {
                title: original.title,
                description: original.description,
                fileName: input.fileName,
                filePath: input.filePath,
                fileType: input.fileType,
                fileSize: input.fileSize,
                category: original.category,
                facilityId: original.facilityId,
                systemId: original.systemId,
                partId: original.partId,
                uploadedById: input.actorId,
                companyId,
                revision: original.revision + 1,
                supersedesDocumentId: original.id,
                malwareScanStatus: 'NOT_SCANNED',
                malwareScanErrorCode: null,
                malwareScannedAt: null,
                contentSha256: input.contentSha256,
                scanFacilityId: input.scanFacilityId,
                scannedSha256: null,
                malwareScanAttemptToken: null,
                malwareScanQueuedAt: null,
                malwareScanStartedAt: null,
                malwareScannerEngine: null,
                malwareScannerVersion: null,
                malwareSignatureVersion: null,
                malwareScanFindingName: null,
                ragStatus: DOCUMENT_RAG_STATUS.NOT_INDEXED,
                ragLastAttemptErrorCode: DOCUMENT_RAG_ERROR_CODES.MALWARE_SCAN_REQUIRED,
                ragChunkCount: 0,
                ragPageCount: null,
                ragQueuedAt: null,
                ragStartedAt: null,
                ragIndexedAt: null,
            },
            include: {
                uploadedBy: { select: { id: true, name: true } },
                supersedesDocument: {
                    select: { id: true, revision: true, title: true, fileName: true },
                },
            },
        });
        await retireStorageUploadReservation(tx, companyId, input.uploadReservation);
        return revision;
    }, {
        ...STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS,
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
}
