import { Router, Request, Response } from 'express';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, requireRole, checkFacilityAccess, hasPermission } from '../middleware';
import { DocumentCategory, DocumentRagStatus, Prisma } from '@prisma/client';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import logger from '../config/logger';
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

const MANUAL_UPLOAD_DIR = path.resolve(__dirname, '../../uploads/manuals');
const MANUAL_MAX_FILE_SIZE = 10 * 1024 * 1024;

const MANUAL_SCOPE_INCLUDE = DOCUMENT_FACILITY_INCLUDE;

class InvalidManualStoragePathError extends Error {
    constructor() {
        super('Invalid manual storage path');
        this.name = 'InvalidManualStoragePathError';
    }
}

function resolveManualStoragePath(filePath: string): string {
    const candidate = path.resolve(
        path.isAbsolute(filePath) ? filePath : path.join(__dirname, '../../', filePath)
    );
    if (candidate !== MANUAL_UPLOAD_DIR && !candidate.startsWith(`${MANUAL_UPLOAD_DIR}${path.sep}`)) {
        throw new InvalidManualStoragePathError();
    }
    return candidate;
}

// Multer config for manual uploads
const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
        const dir = MANUAL_UPLOAD_DIR;
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        cb(null, dir);
    },
    filename: (_req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + crypto.randomUUID();
        cb(null, uniqueSuffix + path.extname(file.originalname));
    }
});
const upload = multer({
    storage,
    limits: { fileSize: MANUAL_MAX_FILE_SIZE },
    fileFilter: (_req, file, cb) => {
        const allowed = ['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.txt', '.md', '.jpg', '.jpeg', '.png'];
        const ext = path.extname(file.originalname).toLowerCase();
        if (allowed.includes(ext)) {
            cb(null, true);
        } else {
            cb(new Error('File type not allowed'));
        }
    }
});

const manualUploadLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    // Authentication runs before this limiter, so quota uploads per actor
    // instead of letting users behind one NAT consume each other's allowance.
    keyGenerator: (req) => req.user!.id,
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
    ];
    if (includeOrganizationWide) {
        conditions.push({
            facilityId: null,
            systemId: null,
            partId: null,
            maintenanceRecordId: null,
            workOrderId: null,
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
        'facilityId' | 'systemId' | 'partId' | 'maintenanceRecordId' | 'workOrderId'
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
        'facilityId' | 'systemId' | 'partId' | 'maintenanceRecordId' | 'workOrderId'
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
    delete safeDocument.maintenanceRecord;
    delete safeDocument.workOrder;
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
    async (req: Request, res: Response) => {
        let docCreated = false;
        const cleanupUpload = async () => {
            // Synchronous unlink keeps parity with the rest of this file's fs usage and
            // runs only on the cold error/rejection path, so it never blocks the hot path.
            if (req.file?.path) {
                try { fs.unlinkSync(req.file.path); } catch { /* best-effort */ }
            }
        };
        try {
            if (!req.file) {
                sendManualError(res, 400, 'MANUAL_FILE_REQUIRED', 'File is required');
                return;
            }
            const db = getTenantPrisma(req.user!.companyId);
            const { title, description, category, facilityId, systemId, partId } = req.body;

            // H4/M1 fix — facility isolation + orphaned-file cleanup.
            // Multer writes the file to disk before this handler runs, so the access
            // check must live here: req.body (and thus facilityId) is only populated
            // after multer parses the multipart body — reordering checkFacilityAccess
            // before multer would read an undefined facilityId and silently pass.
            // On any rejection we unlink the just-written file so a denied/invalid
            // upload cannot leave an orphan on disk (disk-exhaustion DoS).
            if (!title || !category) {
                await cleanupUpload();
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
                await cleanupUpload();
                sendManualError(res, 400, 'INVALID_DOCUMENT_CATEGORY', 'Invalid document category');
                return;
            }

            // Store relative path instead of absolute for portability
            const relativePath = path.relative(path.join(__dirname, '../../'), req.file.path);

            const ragEligible = isDocumentRagEligible(req.file.originalname, req.file.mimetype);
            const doc = await db.document.create({
                data: {
                    title,
                    description,
                    fileName: req.file.originalname,
                    filePath: relativePath,
                    fileType: req.file.mimetype,
                    fileSize: req.file.size,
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
                            ? null
                            : DOCUMENT_RAG_ERROR_CODES.UNSUPPORTED_FORMAT,
                },
                include: {
                    uploadedBy: { select: { id: true, name: true } }
                }
            });
            docCreated = true;

            let responseDocument = doc;
            if (effectiveFacilityId && ragEligible) {
                try {
                    const queueResult = await queueDocumentRagIndex({
                        db,
                        document: doc,
                        companyId: req.user!.companyId,
                        facilityId: effectiveFacilityId,
                        actorId: req.user!.id,
                    });
                    if (queueResult.kind !== 'already_active') {
                        responseDocument = {
                            ...doc,
                            ...queueResult.state,
                        };
                    }
                } catch (error) {
                    // The durable document and its file have already committed.
                    // Queue state is ancillary: never turn a successful storage
                    // write into a retry-inducing upload 500.
                    logger.error('Post-create document indexing setup failed', {
                        documentId: doc.id,
                        companyId: req.user!.companyId,
                        error: error instanceof Error ? error.message : String(error),
                    });
                }
            } else {
                logger.info('Document stored without RAG indexing', {
                    documentId: doc.id,
                    reason: effectiveFacilityId
                        ? DOCUMENT_RAG_ERROR_CODES.UNSUPPORTED_FORMAT
                        : DOCUMENT_RAG_ERROR_CODES.FACILITY_REQUIRED,
                });
            }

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
            // If the upload failed before the DB row was created, remove the orphaned file.
            if (!docCreated) await cleanupUpload();
            if (error instanceof ManualRequestError || error instanceof FacilityScopeError) {
                const code = error instanceof ManualRequestError
                    ? error.code
                    : 'FACILITY_ACCESS_DENIED';
                sendManualError(res, error.statusCode, code, error.message);
                return;
            }
            logger.error('Manual upload error', { error });
            sendManualError(res, 500, 'MANUAL_UPLOAD_FAILED', 'Failed to upload document');
        }
    }
);

router.post(
    '/:id/rag-retry',
    authenticate,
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
            const doc = await db.$transaction(async (tx) => {
                const updated = await tx.document.update({
                    where: { id: req.params.id },
                    data: {
                        title, description,
                        category: category as DocumentCategory || undefined,
                        facilityId, systemId, partId
                    },
                    include: {
                        uploadedBy: { select: { id: true, name: true } }
                    }
                });

                if (targetFacilityId) {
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
            const deletedFilePath = await db.$transaction(async (tx) => {
                const locked = await tx.$queryRaw(Prisma.sql`
                    SELECT "id", "filePath"
                    FROM "documents"
                    WHERE "id" = ${req.params.id}
                      AND "companyId" = ${req.user!.companyId}
                    FOR UPDATE
                `) as Array<{ id: string; filePath: string }>;
                if (locked.length === 0) {
                    throw new ManualRequestError(404, 'MANUAL_NOT_FOUND', 'Document not found');
                }

                await tx.documentEmbedding.deleteMany({
                    where: {
                        documentId: req.params.id,
                        companyId: req.user!.companyId,
                    },
                });
                await tx.document.delete({ where: { id: req.params.id } });
                return locked[0].filePath;
            });

            try {
                const absolutePath = resolveManualStoragePath(deletedFilePath);
                await fs.promises.unlink(absolutePath);
            } catch (error) {
                const errorCode = (error as NodeJS.ErrnoException).code;
                if (errorCode !== 'ENOENT') {
                    logger.warn('Manual row deleted but owned file cleanup failed', {
                        documentId: req.params.id,
                        error: error instanceof Error ? error.message : String(error),
                    });
                }
            }
            res.json({ success: true, message: 'Document deleted' });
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
router.get('/:id/download', protectedMediaHeaders, authenticate, async (req: Request, res: Response) => {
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
        // Resolve relative path to absolute for download
        const absolutePath = resolveManualStoragePath(doc.filePath);
        if (!fs.existsSync(absolutePath)) {
            sendManualError(res, 404, 'MANUAL_FILE_NOT_FOUND', 'File not found on server');
            return;
        }
        // L1 fix — pass the completion callback so a mid-stream file error (after
        // headers are flushed) is logged instead of silently destroying the socket,
        // and guard against a secondary ERR_HTTP_HEADERS_SENT.
        res.download(absolutePath, doc.fileName, (err) => {
            if (!err) return;
            if (res.headersSent) {
                logger.warn('Manual download stream error', { docId: doc.id, error: err.message });
            } else {
                sendManualError(res, 500, 'MANUAL_DOWNLOAD_FAILED', 'Failed to download document');
            }
        });
    } catch (error) {
        if (error instanceof InvalidManualStoragePathError) {
            logger.warn('Rejected manual download outside storage root', {
                documentId: req.params.id,
            });
            sendManualError(res, 404, 'MANUAL_FILE_NOT_FOUND', 'File not found on server');
            return;
        }
        if (!res.headersSent) {
            sendManualError(res, 500, 'MANUAL_DOWNLOAD_FAILED', 'Failed to download document');
        }
    }
});

export default router;
