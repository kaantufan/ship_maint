import { Router, Request, Response } from 'express';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, requireRole, checkFacilityAccess, hasPermission } from '../middleware';
import { DocumentCategory, DocumentRagStatus, Prisma } from '@prisma/client';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { createRateLimitStore } from '../middleware/redisRateLimitStore';
import path from 'path';
import logger from '../config/logger';
import { getStorageService, StorageObjectTooLargeError } from '../services/storageService';
import {
    assertValidManualFile,
    InvalidManualFileError,
    isAllowedManualDeclaration,
} from '../services/manualFileValidation';
import {
    enforceStorageReferenceWriteDeadline,
    processStorageDeletion,
    queueStorageDeletion,
    reserveStorageUploadsForWrite,
    retireStorageUploadReservation,
    STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS,
    writeReservedStorageUpload,
} from '../services/storageDeletionOutboxService';
import {
    DOCUMENT_FACILITY_INCLUDE,
    DocumentFacilityLinks,
    assertDocumentFacilityAccess,
    assertEntityFacilityAccess,
    FacilityScopeError,
    getAccessibleFacilityIds,
    isTenantAdmin,
    resolveDocumentFacilityScope,
} from '../services/facilityScopeService';
import { protectedMediaHeaders } from '../middleware/protectedUploads';
import {
    documentDownloadConcurrencyGuard,
    documentDownloadRateLimiter,
    createDocumentDownloadHandler,
    getDocumentDownloadAbortSignal,
    handleDocumentDownloadAbort,
} from '../middleware/documentDownloadProtection';
import {
    DOCUMENT_RAG_ERROR_CODES,
    DOCUMENT_RAG_STATUS,
    isDocumentRagEligible,
    isDocumentRagActiveStale,
    queueDocumentRagIndex,
} from '../services/ai/documentRagIndexState';
import {
    aiRateLimitBurst,
    aiRateLimitDaily,
} from '../middleware/aiRateLimits';
import { requireAIRuntimeEnabled } from '../middleware/aiRuntimeAvailability';
import {
    createDocumentRevision,
    DocumentEvidenceError,
} from '../services/documentEvidenceService';
import {
    initialDocumentMalwareScanData,
    isDocumentMalwareDownloadSafe,
    queueDocumentMalwareScan,
    readDocumentMalwareTrustedBytes,
    resetDocumentMalwareScanData,
} from '../services/documentMalwareScanService';
import { lockTenantQuotaBoundary } from '../services/tenantQuotaService';

const MANUAL_MAX_FILE_SIZE = 10 * 1024 * 1024;
const MANUAL_STORAGE_CATEGORY = 'manuals';

const MANUAL_SCOPE_INCLUDE = DOCUMENT_FACILITY_INCLUDE;

// Multer config for manual uploads
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MANUAL_MAX_FILE_SIZE },
    fileFilter: (_req, file, cb) => {
        if (isAllowedManualDeclaration(file.originalname, file.mimetype)) {
            cb(null, true);
        } else {
            cb(new InvalidManualFileError('Manual filename and MIME type are not allowed'));
        }
    }
});

const manualUploadLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    // Authentication runs before this limiter, so quota uploads per actor
    // instead of letting users behind one NAT consume each other's allowance.
    keyGenerator: (req) => req.user!.id,
    store: createRateLimitStore('manual-upload'),
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        error: {
            code: 'RATE_LIMIT_EXCEEDED',
            message: 'Too many upload requests. Please try again later.',
        },
    },
});

class ManualRequestError extends Error {
    constructor(
        readonly statusCode: number,
        readonly code: string,
        message: string,
    ) {
        super(message);
        this.name = 'ManualRequestError';
    }
}

function manualEffectiveFacilityWhere(
    facilityIds: string[],
    includeOrganizationWide: boolean,
): Record<string, unknown> {
    const inScope = { in: facilityIds };
    const conditions: Record<string, unknown>[] = [
        { facilityId: inScope },
        {
            facilityId: null,
            systemId: { not: null },
            system: { facilityId: inScope },
        },
        {
            facilityId: null,
            systemId: null,
            partId: { not: null },
            part: { system: { facilityId: inScope } },
        },
        {
            facilityId: null,
            systemId: null,
            partId: null,
            maintenanceRecordId: { not: null },
            maintenanceRecord: { part: { system: { facilityId: inScope } } },
        },
        {
            facilityId: null,
            systemId: null,
            partId: null,
            maintenanceRecordId: null,
            workOrderId: { not: null },
            workOrder: { facilityId: inScope },
        },
        {
            facilityId: null,
            systemId: null,
            partId: null,
            maintenanceRecordId: null,
            workOrderId: null,
            certificateId: { not: null },
            certificate: { facilityId: inScope },
        },
    ];
    if (includeOrganizationWide) {
        conditions.push({
            facilityId: null,
            systemId: null,
            partId: null,
            maintenanceRecordId: null,
            workOrderId: null,
            certificateId: null,
        });
    }
    return { OR: conditions };
}


async function userCanAccessManual(
    db: ReturnType<typeof getTenantPrisma>,
    user: NonNullable<Request['user']>,
    document: DocumentFacilityLinks,
): Promise<boolean> {
    try {
        await assertDocumentFacilityAccess(db, user, document);
        return true;
    } catch (error) {
        if (error instanceof FacilityScopeError) return false;
        throw error;
    }
}

async function resolveManualWriteFacility(
    db: ReturnType<typeof getTenantPrisma>,
    links: Pick<
        DocumentFacilityLinks,
        'facilityId' | 'systemId' | 'partId' | 'maintenanceRecordId' | 'workOrderId' | 'certificateId'
    >,
): Promise<string | null> {
    const facilityIds = new Set<string>();
    let system: { id: string; facilityId: string } | null = null;
    let part: { id: string; systemId: string; system: { facilityId: string } } | null = null;

    if (links.facilityId) {
        const facility = await db.facility.findFirst({
            where: { id: links.facilityId, deletedAt: null, isActive: true },
            select: { id: true },
        });
        if (!facility) throw new ManualRequestError(400, 'INVALID_FACILITY', 'Invalid facility reference');
        facilityIds.add(links.facilityId);
    }
    if (links.systemId) {
        system = await db.system.findFirst({
            where: {
                id: links.systemId,
                deletedAt: null,
                facility: { deletedAt: null, isActive: true },
            },
            select: { id: true, facilityId: true },
        });
        if (!system) throw new ManualRequestError(400, 'INVALID_SYSTEM', 'Invalid system reference');
        facilityIds.add(system.facilityId);
    }
    if (links.partId) {
        part = await db.part.findFirst({
            where: {
                id: links.partId,
                deletedAt: null,
                system: {
                    deletedAt: null,
                    facility: { deletedAt: null, isActive: true },
                },
            },
            select: {
                id: true,
                systemId: true,
                system: { select: { facilityId: true } },
            },
        });
        if (!part) throw new ManualRequestError(400, 'INVALID_PART', 'Invalid part reference');
        if (system && part.systemId !== system.id) {
            throw new ManualRequestError(400, 'PART_SYSTEM_MISMATCH', 'Part does not belong to the selected system');
        }
        facilityIds.add(part.system.facilityId);
    }
    if (links.maintenanceRecordId) {
        const maintenanceRecord = await db.maintenanceRecord.findFirst({
            where: {
                id: links.maintenanceRecordId,
                part: {
                    deletedAt: null,
                    system: {
                        deletedAt: null,
                        facility: { deletedAt: null, isActive: true },
                    },
                },
            },
            select: {
                id: true,
                partId: true,
                part: {
                    select: {
                        systemId: true,
                        system: { select: { facilityId: true } },
                    },
                },
            },
        });
        if (!maintenanceRecord) {
            throw new ManualRequestError(400, 'INVALID_MAINTENANCE_RECORD', 'Invalid maintenance record reference');
        }
        if (system && maintenanceRecord.part.systemId !== system.id) {
            throw new ManualRequestError(400, 'MAINTENANCE_SYSTEM_MISMATCH', 'Maintenance record does not belong to the selected system');
        }
        if (part && maintenanceRecord.partId !== part.id) {
            throw new ManualRequestError(400, 'MAINTENANCE_PART_MISMATCH', 'Maintenance record does not belong to the selected part');
        }
        facilityIds.add(maintenanceRecord.part.system.facilityId);
    }
    if (links.workOrderId) {
        const workOrder = await db.workOrder.findFirst({
            where: {
                id: links.workOrderId,
                facilityId: { not: null },
                facility: { deletedAt: null, isActive: true },
            },
            select: { id: true, facilityId: true, systemId: true, partId: true },
        });
        if (!workOrder?.facilityId) {
            throw new ManualRequestError(400, 'INVALID_WORK_ORDER', 'Invalid work order reference');
        }
        if (system && workOrder.systemId && workOrder.systemId !== system.id) {
            throw new ManualRequestError(400, 'WORK_ORDER_SYSTEM_MISMATCH', 'Work order does not belong to the selected system');
        }
        if (part && workOrder.partId && workOrder.partId !== part.id) {
            throw new ManualRequestError(400, 'WORK_ORDER_PART_MISMATCH', 'Work order does not belong to the selected part');
        }
        facilityIds.add(workOrder.facilityId);
    }
    if (links.certificateId) {
        const certificate = await db.certificate.findFirst({
            where: { id: links.certificateId, facility: { deletedAt: null, isActive: true } },
            select: { facilityId: true },
        });
        if (!certificate) {
            throw new ManualRequestError(400, 'INVALID_CERTIFICATE', 'Invalid certificate reference');
        }
        facilityIds.add(certificate.facilityId);
    }

    if (facilityIds.size > 1) {
        throw new ManualRequestError(400, 'MANUAL_FACILITY_MISMATCH', 'Manual parent facilities do not match');
    }
    return facilityIds.values().next().value ?? null;
}

async function assertManualWriteScope(
    db: ReturnType<typeof getTenantPrisma>,
    user: NonNullable<Request['user']>,
    links: Pick<
        DocumentFacilityLinks,
        'facilityId' | 'systemId' | 'partId' | 'maintenanceRecordId' | 'workOrderId' | 'certificateId'
    >,
): Promise<string | null> {
    const facilityId = await resolveManualWriteFacility(db, links);
    if (facilityId) await assertEntityFacilityAccess(db, user, facilityId);
    return facilityId;
}

function isNamedEntity(value: unknown): value is { id: string; name: string } {
    if (!value || typeof value !== 'object') return false;
    const entity = value as { id?: unknown; name?: unknown };
    return typeof entity.id === 'string' && typeof entity.name === 'string';
}

const toManualResponse = <T extends object>(document: T): Record<string, unknown> => {
    const safeDocument = { ...document } as Record<string, unknown>;
    delete safeDocument.filePath;
    delete safeDocument.ragAttemptToken;
    delete safeDocument.malwareScanAttemptToken;
    delete safeDocument.maintenanceRecord;
    delete safeDocument.workOrder;
    delete safeDocument.certificate;
    const ragStatus = safeDocument.ragStatus;
    if (
        typeof ragStatus === 'string'
        && Object.values(DOCUMENT_RAG_STATUS).includes(
            ragStatus as typeof DOCUMENT_RAG_STATUS[keyof typeof DOCUMENT_RAG_STATUS],
        )
    ) {
        safeDocument.ragIsStale = isDocumentRagActiveStale({
            ragStatus: ragStatus as typeof DOCUMENT_RAG_STATUS[keyof typeof DOCUMENT_RAG_STATUS],
            ragQueuedAt: safeDocument.ragQueuedAt instanceof Date
                ? safeDocument.ragQueuedAt
                : null,
            ragStartedAt: safeDocument.ragStartedAt instanceof Date
                ? safeDocument.ragStartedAt
                : null,
        });
    }
    if (isNamedEntity(safeDocument.system)) {
        safeDocument.system = {
            id: safeDocument.system.id,
            name: safeDocument.system.name,
        };
    }
    if (isNamedEntity(safeDocument.part)) {
        safeDocument.part = {
            id: safeDocument.part.id,
            name: safeDocument.part.name,
        };
    }
    return safeDocument;
};

type ManualRagStatusDocument = {
    id: string;
    ragStatus: DocumentRagStatus;
    ragLastAttemptErrorCode: string | null;
    ragChunkCount: number;
    ragPageCount: number | null;
    ragQueuedAt: Date | null;
    ragStartedAt: Date | null;
    ragIndexedAt: Date | null;
    ragLastAttemptAt: Date | null;
    ragAttemptCount: number;
};

function toManualRagStatusProjection(document: ManualRagStatusDocument) {
    return {
        documentId: document.id,
        status: document.ragStatus,
        lastAttemptErrorCode: document.ragLastAttemptErrorCode,
        chunkCount: document.ragChunkCount,
        pageCount: document.ragPageCount,
        queuedAt: document.ragQueuedAt,
        startedAt: document.ragStartedAt,
        indexedAt: document.ragIndexedAt,
        lastAttemptAt: document.ragLastAttemptAt,
        attemptCount: document.ragAttemptCount,
        isStale: isDocumentRagActiveStale(document),
    };
}

const sendManualError = (res: Response, status: number, code: string, message: string): void => {
    res.status(status).json({ error: { code, message } });
};

function manualUploadErrorMiddleware(
    error: unknown,
    _req: Request,
    res: Response,
    next: (error?: unknown) => void,
): void {
    if (!error) {
        next();
        return;
    }
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
        sendManualError(res, 413, 'MANUAL_FILE_TOO_LARGE', 'File must be 10 MB or smaller');
        return;
    }
    if (error instanceof InvalidManualFileError) {
        sendManualError(res, 415, 'MANUAL_FILE_INVALID', error.message);
        return;
    }
    sendManualError(res, 400, 'MANUAL_UPLOAD_INVALID', 'Invalid manual upload');
}

const router = Router();

// List manuals/documents with optional filters
router.get('/', authenticate, checkFacilityAccess, async (req: Request, res: Response) => {
    try {
        const { category, facilityId, systemId, partId, search } = req.query;
        const db = getTenantPrisma(req.user!.companyId);

        const where: Prisma.DocumentWhereInput = {};
        if (category) where.category = category as DocumentCategory;
        if (systemId) where.systemId = systemId as string;
        if (partId) where.partId = partId as string;

        const andConds: Prisma.DocumentWhereInput[] = [];
        if (search) {
            andConds.push({
                OR: [
                    { title: { contains: search as string, mode: 'insensitive' } },
                    { fileName: { contains: search as string, mode: 'insensitive' } }
                ]
            });
        }

        // SB2 fix — facility isolation on the list endpoint.
        // checkFacilityAccess already rejects a non-admin who passes a facilityId they
        // are not assigned to; the gap was the NO-facilityId case, which returned every
        // document across every facility in the tenant. Scope non-admins to their
        // assigned facilities (plus org-wide documents that have no facilityId).
        const isAdmin = isTenantAdmin(req.user!.role);
        let visibleFacilityIds: string[] | null = isAdmin ? null : [];
        if (facilityId) {
            visibleFacilityIds = [facilityId as string];
            andConds.push(manualEffectiveFacilityWhere([facilityId as string], false));
        } else if (!isAdmin) {
            const ids = await getAccessibleFacilityIds(db, req.user!) ?? [];
            visibleFacilityIds = ids;
            andConds.push(manualEffectiveFacilityWhere(ids, true));
        }

        if (andConds.length) where.AND = andConds;

        const documents = await db.document.findMany({
            where,
            include: {
                uploadedBy: { select: { id: true, name: true } },
                facility: { select: { id: true, name: true } },
                ...MANUAL_SCOPE_INCLUDE,
            },
            orderBy: { createdAt: 'desc' }
        });

        const accessibleDocuments = documents.filter((document) => {
            const scope = resolveDocumentFacilityScope(document);
            if (scope.kind === 'invalid') return false;
            if (facilityId) {
                return scope.kind === 'facility' && scope.facilityId === facilityId;
            }
            if (visibleFacilityIds === null) return true;
            return scope.kind === 'organization-wide'
                || visibleFacilityIds.includes(scope.facilityId);
        });

        res.json({ success: true, data: accessibleDocuments.map(toManualResponse) });
    } catch (error) {
        logger.error('Manuals fetch error', { error });
        sendManualError(res, 500, 'MANUAL_LIST_FAILED', 'Failed to fetch documents');
    }
});

// Get single document
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const doc = await db.document.findFirst({
            where: { id: req.params.id },
            include: {
                uploadedBy: { select: { id: true, name: true } },
                facility: { select: { id: true, name: true } },
                ...MANUAL_SCOPE_INCLUDE,
            }
        });
        if (!doc) {
            sendManualError(res, 404, 'MANUAL_NOT_FOUND', 'Document not found');
            return;
        }
        if (!(await userCanAccessManual(db, req.user!, doc))) {
            sendManualError(res, 403, 'MANUAL_ACCESS_DENIED', 'No access to this document');
            return;
        }
        res.json({ success: true, data: toManualResponse(doc) });
    } catch {
        sendManualError(res, 500, 'MANUAL_FETCH_FAILED', 'Failed to fetch document');
    }
});

router.get('/:id/rag-status', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const document = await db.document.findFirst({
            where: { id: req.params.id },
            include: MANUAL_SCOPE_INCLUDE,
        });
        if (!document) {
            sendManualError(res, 404, 'MANUAL_NOT_FOUND', 'Document not found');
            return;
        }
        if (!(await userCanAccessManual(db, req.user!, document))) {
            sendManualError(res, 403, 'MANUAL_ACCESS_DENIED', 'No access to this document');
            return;
        }

        res.json({
            success: true,
            data: toManualRagStatusProjection(document),
        });
    } catch (error) {
        logger.error('Manual RAG status fetch failed', {
            documentId: req.params.id,
            companyId: req.user!.companyId,
            error: error instanceof Error ? error.message : String(error),
        });
        sendManualError(res, 500, 'MANUAL_RAG_STATUS_FAILED', 'Failed to fetch document indexing status');
    }
});

// Upload a manual/document
router.post(
    '/',
    authenticate,
    hasPermission('DOCUMENT_MANAGE'),
    manualUploadLimiter,
    upload.single('file'),
    manualUploadErrorMiddleware,
    async (req: Request, res: Response) => {
        try {
            if (!req.file) {
                sendManualError(res, 400, 'MANUAL_FILE_REQUIRED', 'File is required');
                return;
            }
            const db = getTenantPrisma(req.user!.companyId);
            const { title, description, category, facilityId, systemId, partId } = req.body;

            // Validate all tenant/facility and metadata constraints before writing
            // the object. Multer keeps the bounded upload in memory until this point.
            if (!title || !category) {
                sendManualError(res, 400, 'MANUAL_FIELDS_REQUIRED', 'Title and category are required');
                return;
            }

            const effectiveFacilityId = await assertManualWriteScope(db, req.user!, {
                facilityId: facilityId || null,
                systemId: systemId || null,
                partId: partId || null,
                maintenanceRecordId: null,
                workOrderId: null,
            });

            if (!Object.values(DocumentCategory).includes(category as DocumentCategory)) {
                sendManualError(res, 400, 'INVALID_DOCUMENT_CATEGORY', 'Invalid document category');
                return;
            }

            assertValidManualFile(req.file.originalname, req.file.mimetype, req.file.buffer);
            const malwareState = initialDocumentMalwareScanData(req.file.buffer, effectiveFacilityId);

            const [uploadReservation] = await reserveStorageUploadsForWrite(
                db,
                req.user!.companyId,
                [{
                    category: MANUAL_STORAGE_CATEGORY,
                    filename: req.file.originalname,
                    byteSize: req.file.size,
                }],
            );
            await writeReservedStorageUpload(
                uploadReservation,
                req.file.buffer,
                req.file.mimetype,
                getStorageService(),
            );
            const persistedFile = {
                fileName: req.file.originalname,
                filePath: uploadReservation.objectKey,
                fileType: req.file.mimetype,
                fileSize: req.file.size,
            };

            const ragEligible = isDocumentRagEligible(req.file.originalname, req.file.mimetype);
            const doc = await db.$transaction(async (tx) => {
                await enforceStorageReferenceWriteDeadline(tx);
                await lockTenantQuotaBoundary(tx, req.user!.companyId);
                const created = await tx.document.create({
                    data: {
                        title,
                        description,
                        ...persistedFile,
                        category: category as DocumentCategory,
                        facilityId: facilityId || null,
                        systemId: systemId || null,
                        partId: partId || null,
                        uploadedById: req.user!.id,
                        companyId: req.user!.companyId,
                        ragStatus: DOCUMENT_RAG_STATUS.NOT_INDEXED,
                        ragLastAttemptErrorCode: !effectiveFacilityId
                            ? DOCUMENT_RAG_ERROR_CODES.FACILITY_REQUIRED
                            : ragEligible
                                ? DOCUMENT_RAG_ERROR_CODES.MALWARE_SCAN_REQUIRED
                                : DOCUMENT_RAG_ERROR_CODES.UNSUPPORTED_FORMAT,
                        ...malwareState,
                    },
                    include: {
                        uploadedBy: { select: { id: true, name: true } }
                    }
                });
                await retireStorageUploadReservation(
                    tx,
                    req.user!.companyId,
                    uploadReservation,
                );
                return created;
            }, STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS);
            await queueDocumentMalwareScan({
                db,
                companyId: req.user!.companyId,
                documentId: doc.id,
            });

            let responseDocument = doc;
            logger.info('Document stored without RAG indexing', {
                documentId: doc.id,
                reason: !effectiveFacilityId
                    ? DOCUMENT_RAG_ERROR_CODES.FACILITY_REQUIRED
                    : ragEligible
                        ? DOCUMENT_RAG_ERROR_CODES.MALWARE_SCAN_REQUIRED
                        : DOCUMENT_RAG_ERROR_CODES.UNSUPPORTED_FORMAT,
            });

            try {
                const persisted = await db.document.findFirst({
                    where: { id: doc.id },
                    include: {
                        uploadedBy: { select: { id: true, name: true } },
                    },
                });
                if (persisted) responseDocument = persisted;
            } catch (error) {
                // A post-commit read is not required for upload durability. The
                // create snapshot plus the queue helper's state is a safe,
                // storage-independent public fallback.
                logger.warn('Post-create document status refresh failed', {
                    documentId: doc.id,
                    companyId: req.user!.companyId,
                    error: error instanceof Error ? error.message : String(error),
                });
            }
            res.status(201).json({
                success: true,
                data: toManualResponse(responseDocument),
            });
        } catch (error) {
            if (error && typeof error === 'object' && 'code' in error
                && error.code === 'SUBSCRIPTION_STORAGE_LIMIT_REACHED') {
                sendManualError(
                    res,
                    413,
                    String(error.code),
                    'The subscription storage allowance would be exceeded.',
                );
                return;
            }
            if (error instanceof ManualRequestError || error instanceof FacilityScopeError) {
                const code = error instanceof ManualRequestError
                    ? error.code
                    : 'FACILITY_ACCESS_DENIED';
                sendManualError(res, error.statusCode, code, error.message);
                return;
            }
            if (error instanceof InvalidManualFileError) {
                sendManualError(res, 415, 'MANUAL_FILE_INVALID', error.message);
                return;
            }
            logger.error('Manual upload error', { error });
            sendManualError(res, 500, 'MANUAL_UPLOAD_FAILED', 'Failed to upload document');
        }
    }
);

router.post(
    '/:id/revisions',
    authenticate,
    hasPermission('DOCUMENT_MANAGE'),
    manualUploadLimiter,
    upload.single('file'),
    manualUploadErrorMiddleware,
    async (req: Request, res: Response) => {
        try {
            if (!req.file) {
                sendManualError(res, 400, 'MANUAL_FILE_REQUIRED', 'File is required');
                return;
            }
            const db = getTenantPrisma(req.user!.companyId);
            const original = await db.document.findFirst({
                where: { id: req.params.id },
                include: MANUAL_SCOPE_INCLUDE,
            });
            if (!original) {
                sendManualError(res, 404, 'MANUAL_NOT_FOUND', 'Document not found');
                return;
            }
            if (!(await userCanAccessManual(db, req.user!, original))) {
                sendManualError(res, 403, 'MANUAL_ACCESS_DENIED', 'No access to this document');
                return;
            }
            assertValidManualFile(req.file.originalname, req.file.mimetype, req.file.buffer);
            const originalScope = resolveDocumentFacilityScope(original);
            if (originalScope.kind === 'invalid') {
                sendManualError(res, 409, 'DOCUMENT_SCOPE_INVALID', 'Document facility scope could not be verified');
                return;
            }
            const malwareState = initialDocumentMalwareScanData(
                req.file.buffer,
                originalScope.facilityId,
            );
            const [uploadReservation] = await reserveStorageUploadsForWrite(
                db,
                req.user!.companyId,
                [{
                    category: MANUAL_STORAGE_CATEGORY,
                    filename: req.file.originalname,
                    byteSize: req.file.size,
                }],
            );
            await writeReservedStorageUpload(
                uploadReservation,
                req.file.buffer,
                req.file.mimetype,
                getStorageService(),
            );
            const revision = await createDocumentRevision(
                db,
                req.user!.companyId,
                original.id,
                {
                    actorId: req.user!.id,
                    fileName: req.file.originalname,
                    filePath: uploadReservation.objectKey,
                    fileType: req.file.mimetype,
                    fileSize: req.file.size,
                    contentSha256: malwareState.contentSha256,
                    scanFacilityId: malwareState.scanFacilityId,
                    uploadReservation,
                },
            );
            let responseDocument = revision;
            try {
                const scanResult = await queueDocumentMalwareScan({
                    db,
                    companyId: req.user!.companyId,
                    documentId: revision.id,
                });
                if ('state' in scanResult) {
                    responseDocument = { ...revision, ...scanResult.state };
                }
            } catch (error) {
                // The immutable revision and object are already committed.
                // Preserve both and expose the durable NOT_SCANNED fallback so
                // the authenticated retry route can recover the scan later.
                logger.warn('Manual revision malware scan enqueue failed after commit', {
                    documentId: revision.id,
                    companyId: req.user!.companyId,
                    error: error instanceof Error ? error.name.slice(0, 80) : 'UNKNOWN',
                });
            }
            res.status(201).json({ success: true, data: toManualResponse(responseDocument) });
        } catch (error) {
            if (error && typeof error === 'object' && 'code' in error
                && error.code === 'SUBSCRIPTION_STORAGE_LIMIT_REACHED') {
                sendManualError(
                    res,
                    413,
                    String(error.code),
                    'The subscription storage allowance would be exceeded.',
                );
                return;
            }
            if (error instanceof DocumentEvidenceError) {
                sendManualError(res, error.status, error.code, error.message);
                return;
            }
            if (error instanceof InvalidManualFileError) {
                sendManualError(res, 415, 'MANUAL_FILE_INVALID', error.message);
                return;
            }
            logger.error('Manual revision upload failed', { error, documentId: req.params.id });
            sendManualError(res, 500, 'MANUAL_REVISION_FAILED', 'Failed to create document revision');
        }
    },
);

router.post(
    '/:id/malware-scan-retry',
    authenticate,
    hasPermission('DOCUMENT_MANAGE'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const document = await db.document.findFirst({
                where: { id: req.params.id },
                include: MANUAL_SCOPE_INCLUDE,
            });
            if (!document) {
                sendManualError(res, 404, 'MANUAL_NOT_FOUND', 'Document not found');
                return;
            }
            await assertDocumentFacilityAccess(db, req.user!, document);
            const result = await queueDocumentMalwareScan({
                db, companyId: req.user!.companyId, documentId: document.id,
            });
            if (result.kind === 'already_active') {
                sendManualError(res, 409, 'MALWARE_SCAN_ACTIVE', 'Document malware scanning is already active');
                return;
            }
            if (result.kind === 'terminal') {
                sendManualError(res, 409, 'MALWARE_SCAN_TERMINAL', 'A terminal malware scan cannot be retried');
                return;
            }
            if (result.kind === 'unscannable') {
                sendManualError(res, 409, result.errorCode, 'Document content is not ready for malware scanning');
                return;
            }
            res.status(result.kind === 'queued' ? 202 : 503).json({
                success: result.kind === 'queued',
                data: 'state' in result ? result.state : undefined,
                ...('errorCode' in result ? { error: { code: result.errorCode, message: 'Malware scan queue is unavailable' } } : {}),
            });
        } catch (error) {
            if (error instanceof FacilityScopeError) {
                sendManualError(res, 403, 'MANUAL_ACCESS_DENIED', 'No access to this document');
                return;
            }
            logger.error('Manual malware scan retry failed', { documentId: req.params.id });
            sendManualError(res, 500, 'MALWARE_SCAN_RETRY_FAILED', 'Failed to retry malware scanning');
        }
    },
);

router.post(
    '/:id/rag-retry',
    authenticate,
    requireAIRuntimeEnabled,
    hasPermission('DOCUMENT_MANAGE'),
    aiRateLimitBurst,
    aiRateLimitDaily,
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const document = await db.document.findFirst({
                where: { id: req.params.id },
                include: MANUAL_SCOPE_INCLUDE,
            });
            if (!document) {
                sendManualError(res, 404, 'MANUAL_NOT_FOUND', 'Document not found');
                return;
            }

            let facilityId: string | null;
            try {
                facilityId = await assertDocumentFacilityAccess(db, req.user!, document);
            } catch (error) {
                if (!(error instanceof FacilityScopeError)) throw error;
                sendManualError(res, 403, 'MANUAL_ACCESS_DENIED', 'No access to this document');
                return;
            }
            if (!facilityId) {
                await db.document.updateMany({
                    where: { id: document.id },
                    data: {
                        ragStatus: DOCUMENT_RAG_STATUS.NOT_INDEXED,
                        ragLastAttemptErrorCode: DOCUMENT_RAG_ERROR_CODES.FACILITY_REQUIRED,
                    },
                });
                sendManualError(
                    res,
                    409,
                    'FACILITY_REQUIRED_FOR_EMBEDDING',
                    'Document must belong to a facility before indexing',
                );
                return;
            }
            if (document.malwareScanStatus !== 'CLEAN') {
                await db.document.updateMany({
                    where: { id: document.id },
                    data: {
                        ragStatus: DOCUMENT_RAG_STATUS.NOT_INDEXED,
                        ragLastAttemptErrorCode: DOCUMENT_RAG_ERROR_CODES.MALWARE_SCAN_REQUIRED,
                        ragChunkCount: 0,
                        ragPageCount: null,
                        ragQueuedAt: null,
                        ragStartedAt: null,
                        ragIndexedAt: null,
                    },
                });
                sendManualError(
                    res,
                    409,
                    'MANUAL_MALWARE_SCAN_REQUIRED',
                    'Document must pass malware scanning before indexing',
                );
                return;
            }
            if (!isDocumentRagEligible(document.fileName, document.fileType)) {
                const hasUsableIndex = document.ragChunkCount > 0
                    && document.ragIndexedAt !== null;
                await db.document.updateMany({
                    where: { id: document.id },
                    data: {
                        ragStatus: hasUsableIndex
                            ? DOCUMENT_RAG_STATUS.READY
                            : DOCUMENT_RAG_STATUS.NOT_INDEXED,
                        ragLastAttemptErrorCode: DOCUMENT_RAG_ERROR_CODES.UNSUPPORTED_FORMAT,
                    },
                });
                sendManualError(
                    res,
                    409,
                    'UNSUPPORTED_DOCUMENT_FORMAT',
                    'Document format is not supported for indexing',
                );
                return;
            }

            const result = await queueDocumentRagIndex({
                db,
                document,
                companyId: req.user!.companyId,
                facilityId,
                actorId: req.user!.id,
            });
            if (result.kind === 'blocked') {
                if (result.errorCode === DOCUMENT_RAG_ERROR_CODES.AI_RUNTIME_DISABLED) {
                    sendManualError(
                        res,
                        503,
                        'AI_RUNTIME_DISABLED',
                        'AI services are not enabled for this deployment',
                    );
                    return;
                }
                sendManualError(
                    res,
                    409,
                    'MANUAL_MALWARE_SCAN_REQUIRED',
                    'Document must pass malware scanning before indexing',
                );
                return;
            }
            if (result.kind === 'already_active') {
                sendManualError(
                    res,
                    409,
                    'RAG_INDEX_ALREADY_ACTIVE',
                    'Document indexing is already queued or processing',
                );
                return;
            }
            const status = await db.document.findFirst({
                where: { id: document.id },
                select: {
                    id: true,
                    ragStatus: true,
                    ragLastAttemptErrorCode: true,
                    ragChunkCount: true,
                    ragPageCount: true,
                    ragQueuedAt: true,
                    ragStartedAt: true,
                    ragIndexedAt: true,
                    ragLastAttemptAt: true,
                    ragAttemptCount: true,
                },
            });
            if (result.kind === 'unavailable') {
                res.status(503).json({
                    error: {
                        code: status?.ragLastAttemptErrorCode
                            ?? result.errorCode,
                        message: 'Document processing queue is not available',
                    },
                });
                return;
            }

            if (!status) {
                sendManualError(res, 404, 'MANUAL_NOT_FOUND', 'Document not found');
                return;
            }
            res.status(202).json({
                success: true,
                data: toManualRagStatusProjection(status),
            });
        } catch (error) {
            if (error instanceof ManualRequestError) {
                sendManualError(res, error.statusCode, error.code, error.message);
                return;
            }
            logger.error('Manual RAG retry failed', {
                documentId: req.params.id,
                companyId: req.user!.companyId,
                error: error instanceof Error ? error.message : String(error),
            });
            sendManualError(res, 500, 'MANUAL_RAG_RETRY_FAILED', 'Failed to retry document indexing');
        }
    },
);

// Update document metadata
router.put('/:id', authenticate, hasPermission('DOCUMENT_MANAGE'), checkFacilityAccess,
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const existing = await db.document.findFirst({
                where: { id: req.params.id },
                include: MANUAL_SCOPE_INCLUDE,
            });
            if (!existing) {
                sendManualError(res, 404, 'MANUAL_NOT_FOUND', 'Document not found');
                return;
            }

            // M2 fix — verify the requester can access the document's CURRENT facility,
            // and allow only admins to move a document to a DIFFERENT facility.
            // (checkFacilityAccess already validated access to the target facilityId in
            // the body; this closes the gap on the document's existing facility.)
            if (!(await userCanAccessManual(db, req.user!, existing))) {
                sendManualError(res, 403, 'MANUAL_ACCESS_DENIED', 'No access to this document');
                return;
            }
            // A certificate document is scoped through its certificate; a second
            // facility, system or part link would make every later move ambiguous.
            if (existing.certificateId && (['facilityId', 'systemId', 'partId'] as const)
                .some((link) => req.body[link] !== undefined && req.body[link] !== existing[link])) {
                sendManualError(
                    res,
                    400,
                    'MANUAL_PARENT_LINK_LOCKED',
                    'Certificate documents cannot be linked to a facility, system or part',
                );
                return;
            }
            const isAdmin = req.user!.role === 'SUPER_ADMIN' || req.user!.role === 'ADMIN';
            const targetLinks = {
                facilityId: req.body.facilityId !== undefined
                    ? req.body.facilityId || null
                    : existing.facilityId,
                systemId: req.body.systemId !== undefined
                    ? req.body.systemId || null
                    : existing.systemId,
                partId: req.body.partId !== undefined
                    ? req.body.partId || null
                    : existing.partId,
                maintenanceRecordId: existing.maintenanceRecordId,
                workOrderId: existing.workOrderId,
                certificateId: existing.certificateId,
            };
            const currentScope = resolveDocumentFacilityScope(existing);
            const currentFacilityId = currentScope.kind === 'facility'
                ? currentScope.facilityId
                : null;
            const targetFacilityId = await assertManualWriteScope(db, req.user!, targetLinks);
            if (!isAdmin && targetFacilityId !== currentFacilityId) {
                sendManualError(
                    res,
                    403,
                    'MANUAL_MOVE_ADMIN_REQUIRED',
                    'Only admins can move documents between facilities',
                );
                return;
            }

            const { title, description, category, facilityId, systemId, partId } = req.body;
            const facilityChanged = targetFacilityId !== currentFacilityId;
            const doc = await db.$transaction(async (tx) => {
                const updated = await tx.document.update({
                    where: { id: req.params.id },
                    data: {
                        title, description,
                        category: category as DocumentCategory || undefined,
                        facilityId, systemId, partId,
                        ...(facilityChanged ? resetDocumentMalwareScanData(targetFacilityId) : {}),
                    },
                    include: {
                        uploadedBy: { select: { id: true, name: true } }
                    }
                });

                if (facilityChanged) {
                    await tx.documentEmbedding.deleteMany({
                        where: {
                            documentId: req.params.id,
                            companyId: req.user!.companyId,
                        },
                    });
                    await tx.document.update({
                        where: { id: req.params.id },
                        data: {
                            ragStatus: DOCUMENT_RAG_STATUS.NOT_INDEXED,
                            ragLastAttemptErrorCode: targetFacilityId
                                ? DOCUMENT_RAG_ERROR_CODES.MALWARE_SCAN_REQUIRED
                                : DOCUMENT_RAG_ERROR_CODES.FACILITY_REQUIRED,
                            ragAttemptToken: null,
                            ragChunkCount: 0,
                            ragPageCount: null,
                            ragQueuedAt: null,
                            ragStartedAt: null,
                            ragIndexedAt: null,
                        },
                    });
                } else if (targetFacilityId) {
                    await tx.documentEmbedding.updateMany({
                        where: {
                            documentId: req.params.id,
                            companyId: req.user!.companyId,
                        },
                        data: { facilityId: targetFacilityId },
                    });
                } else {
                    // Organization-wide documents remain downloadable, but the
                    // RAG invariant forbids globally visible NULL embeddings.
                    await tx.documentEmbedding.deleteMany({
                        where: {
                            documentId: req.params.id,
                            companyId: req.user!.companyId,
                        },
                    });
                    await tx.document.update({
                        where: { id: req.params.id },
                        data: {
                            ragStatus: DOCUMENT_RAG_STATUS.NOT_INDEXED,
                            ragLastAttemptErrorCode: DOCUMENT_RAG_ERROR_CODES.FACILITY_REQUIRED,
                            ragChunkCount: 0,
                            ragPageCount: null,
                            ragQueuedAt: null,
                            ragStartedAt: null,
                            ragIndexedAt: null,
                        },
                    });
                }

                const persisted = await tx.document.findFirst({
                    where: { id: updated.id },
                    include: {
                        uploadedBy: { select: { id: true, name: true } },
                    },
                });
                if (!persisted) {
                    throw new Error('Updated document disappeared before transaction commit');
                }
                return persisted;
            });
            res.json({ success: true, data: toManualResponse(doc) });
        } catch (error) {
            if (error instanceof ManualRequestError || error instanceof FacilityScopeError) {
                const code = error instanceof ManualRequestError
                    ? error.code
                    : 'FACILITY_ACCESS_DENIED';
                sendManualError(res, error.statusCode, code, error.message);
                return;
            }
            sendManualError(res, 500, 'MANUAL_UPDATE_FAILED', 'Failed to update document');
        }
    }
);

// Delete document (admin only)
router.delete('/:id', authenticate, requireRole('ADMIN'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const deletion = await db.$transaction(async (tx) => {
                await lockTenantQuotaBoundary(tx, req.user!.companyId);
                const locked = await tx.$queryRaw(Prisma.sql`
                    SELECT d."id", d."filePath", d."fileSize",
                           (
                             d."supersedesDocumentId" IS NOT NULL
                             OR EXISTS (
                               SELECT 1
                               FROM "documents" successor
                               WHERE successor."supersedesDocumentId" = d."id"
                                 AND successor."companyId" = d."companyId"
                             )
                           ) AS "inRevisionLineage"
                    FROM "documents" d
                    WHERE d."id" = ${req.params.id}
                      AND d."companyId" = ${req.user!.companyId}
                    FOR UPDATE
                `) as Array<{
                    id: string;
                    filePath: string;
                    fileSize: number;
                    inRevisionLineage: boolean;
                }>;
                if (locked.length === 0) {
                    throw new ManualRequestError(404, 'MANUAL_NOT_FOUND', 'Document not found');
                }
                if (locked[0].inRevisionLineage) {
                    throw new ManualRequestError(
                        409,
                        'DOCUMENT_REVISION_IMMUTABLE',
                        'Document revision lineage cannot be deleted',
                    );
                }

                await tx.documentEmbedding.deleteMany({
                    where: {
                        documentId: req.params.id,
                        companyId: req.user!.companyId,
                    },
                });
                const queued = await queueStorageDeletion(
                    tx,
                    req.user!.companyId,
                    locked[0].filePath,
                    { byteSize: locked[0].fileSize ?? null },
                );
                await tx.document.delete({ where: { id: req.params.id } });
                return queued;
            });
            let storageDeleted = false;
            try {
                storageDeleted = await processStorageDeletion(
                    db,
                    req.user!.companyId,
                    deletion.id,
                );
            } catch (error) {
                // The document row and durable deletion intent have committed.
                // Keep immediate cleanup advisory so the outbox can retry it.
                logger.warn('Manual storage deletion deferred after database commit', {
                    documentId: req.params.id,
                    companyId: req.user!.companyId,
                    errorCode: error instanceof Error ? error.name.slice(0, 80) : 'UNKNOWN',
                });
            }
            res.status(storageDeleted ? 200 : 202).json({
                success: true,
                message: storageDeleted ? 'Document deleted' : 'Document deletion queued',
                data: { deletionPending: !storageDeleted },
            });
        } catch (error) {
            if (error instanceof ManualRequestError) {
                sendManualError(res, error.statusCode, error.code, error.message);
                return;
            }
            logger.error('Manual delete failed before storage cleanup', {
                documentId: req.params.id,
                companyId: req.user!.companyId,
                error: error instanceof Error ? error.message : String(error),
            });
            sendManualError(res, 500, 'MANUAL_DELETE_FAILED', 'Failed to delete document');
        }
    }
);

// Download document
router.get(
    '/:id/download',
    protectedMediaHeaders,
    authenticate,
    documentDownloadRateLimiter,
    documentDownloadConcurrencyGuard,
    createDocumentDownloadHandler(async (req: Request, res: Response) => {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Pragma', 'no-cache');
        const db = getTenantPrisma(req.user!.companyId);
        const doc = await db.document.findFirst({
            where: { id: req.params.id },
            include: MANUAL_SCOPE_INCLUDE,
        });
        if (!doc) {
            sendManualError(res, 404, 'MANUAL_NOT_FOUND', 'Document not found');
            return;
        }
        if (!(await userCanAccessManual(db, req.user!, doc))) {
            sendManualError(res, 403, 'MANUAL_ACCESS_DENIED', 'No access to this document');
            return;
        }
        if (!isDocumentMalwareDownloadSafe(doc)) {
            sendManualError(
                res,
                423,
                'DOCUMENT_MALWARE_SCAN_REQUIRED',
                'Document is quarantined until malware scanning passes',
            );
            return;
        }
        const content = await readDocumentMalwareTrustedBytes({
            db,
            companyId: req.user!.companyId,
            document: doc,
            maxBytes: MANUAL_MAX_FILE_SIZE,
            expectedCategory: MANUAL_STORAGE_CATEGORY,
            signal: getDocumentDownloadAbortSignal(req),
        });
        if (content.kind !== 'trusted') {
            sendManualError(
                res,
                423,
                'DOCUMENT_MALWARE_SCAN_REQUIRED',
                'Document content changed after malware scanning',
            );
            return;
        }
        res.attachment(path.basename(doc.fileName));
        res.type(doc.fileType || 'application/octet-stream');
        res.send(content.bytes);
    } catch (error) {
        if (handleDocumentDownloadAbort(req, res)) return;
        const storageCode = (error as NodeJS.ErrnoException).code;
        if (storageCode === 'ENOENT' || storageCode === 'NoSuchKey') {
            sendManualError(res, 404, 'MANUAL_FILE_NOT_FOUND', 'File not found on server');
            return;
        }
        if (error instanceof StorageObjectTooLargeError) {
            sendManualError(res, 413, 'MANUAL_FILE_TOO_LARGE', 'Stored file exceeds the download limit');
            return;
        }
        if (error instanceof Error && error.name === 'STORAGE_OBJECT_KEY_SCOPE_INVALID') {
            logger.warn('Rejected manual download with an invalid tenant storage key', {
                documentId: req.params.id,
                companyId: req.user!.companyId,
            });
            sendManualError(res, 404, 'MANUAL_FILE_NOT_FOUND', 'File not found on server');
            return;
        }
        if (!res.headersSent) {
            sendManualError(res, 500, 'MANUAL_DOWNLOAD_FAILED', 'Failed to download document');
        }
    }
    }),
);

export default router;
