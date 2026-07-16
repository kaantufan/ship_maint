import { NextFunction, Router, Request, Response } from 'express';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, requireRole, checkFacilityAccess, hasPermission } from '../middleware';
import { DocumentCategory } from '@prisma/client';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import logger from '../config/logger';
import { scheduleDocumentProcessing } from '../queues';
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
import { hasExpectedUploadContent } from '../utils/fileContentValidation';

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

async function validateManualUploadContent(req: Request, res: Response, next: NextFunction): Promise<void> {
    if (!req.file) {
        next();
        return;
    }
    try {
        // Multer has already enforced MANUAL_MAX_FILE_SIZE, so reading the complete
        // file here is bounded and lets OOXML validation inspect the central directory.
        const uploadBuffer = await fs.promises.readFile(req.file.path);
        if (hasExpectedUploadContent({
            buffer: uploadBuffer,
            mimetype: req.file.mimetype,
            originalname: req.file.originalname,
        })) {
            next();
            return;
        }
        try { await fs.promises.unlink(req.file.path); } catch { /* best-effort */ }
        res.status(400).json({
            error: {
                code: 'FILE_CONTENT_MISMATCH',
                message: 'File content does not match its declared type',
            },
        });
    } catch {
        try { await fs.promises.unlink(req.file.path); } catch { /* best-effort */ }
        res.status(500).json({
            error: {
                code: 'FILE_CONTENT_VALIDATION_FAILED',
                message: 'File content validation failed',
            },
        });
    }
}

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
    constructor(readonly statusCode: number, message: string) {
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
        if (!facility) throw new ManualRequestError(400, 'Invalid facility reference');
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
        if (!system) throw new ManualRequestError(400, 'Invalid system reference');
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
        if (!part) throw new ManualRequestError(400, 'Invalid part reference');
        if (system && part.systemId !== system.id) {
            throw new ManualRequestError(400, 'Part does not belong to the selected system');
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
            throw new ManualRequestError(400, 'Invalid maintenance record reference');
        }
        if (system && maintenanceRecord.part.systemId !== system.id) {
            throw new ManualRequestError(400, 'Maintenance record does not belong to the selected system');
        }
        if (part && maintenanceRecord.partId !== part.id) {
            throw new ManualRequestError(400, 'Maintenance record does not belong to the selected part');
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
            throw new ManualRequestError(400, 'Invalid work order reference');
        }
        if (system && workOrder.systemId && workOrder.systemId !== system.id) {
            throw new ManualRequestError(400, 'Work order does not belong to the selected system');
        }
        if (part && workOrder.partId && workOrder.partId !== part.id) {
            throw new ManualRequestError(400, 'Work order does not belong to the selected part');
        }
        facilityIds.add(workOrder.facilityId);
    }

    if (facilityIds.size > 1) {
        throw new ManualRequestError(400, 'Manual parent facilities do not match');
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

const toManualResponse = <T extends { filePath?: unknown }>(document: T): Omit<T, 'filePath'> => {
    const safeDocument: any = { ...document };
    delete safeDocument.filePath;
    delete safeDocument.maintenanceRecord;
    delete safeDocument.workOrder;
    if (safeDocument.system) {
        safeDocument.system = {
            id: safeDocument.system.id,
            name: safeDocument.system.name,
        };
    }
    if (safeDocument.part) {
        safeDocument.part = {
            id: safeDocument.part.id,
            name: safeDocument.part.name,
        };
    }
    return safeDocument;
};

const sendManualError = (res: Response, status: number, code: string, message: string): void => {
    res.status(status).json({ error: { code, message } });
};

const router = Router();

// List manuals/documents with optional filters
router.get('/', authenticate, checkFacilityAccess, async (req: Request, res: Response) => {
    try {
        const { category, facilityId, systemId, partId, search } = req.query;
        const db = getTenantPrisma(req.user!.companyId);

        const where: any = {};
        if (category) where.category = category as string;
        if (systemId) where.systemId = systemId as string;
        if (partId) where.partId = partId as string;

        const andConds: any[] = [];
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
        res.status(500).json({ success: false, error: 'Failed to fetch documents' });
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
            res.status(404).json({ success: false, error: 'Document not found' });
            return;
        }
        if (!(await userCanAccessManual(db, req.user!, doc))) {
            res.status(403).json({ success: false, error: 'No access to this document' });
            return;
        }
        res.json({ success: true, data: toManualResponse(doc) });
    } catch {
        res.status(500).json({ success: false, error: 'Failed to fetch document' });
    }
});

// Upload a manual/document
router.post(
    '/',
    authenticate,
    hasPermission('DOCUMENT_MANAGE'),
    manualUploadLimiter,
    upload.single('file'),
    validateManualUploadContent,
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
                res.status(400).json({ success: false, error: 'File is required' });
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
                res.status(400).json({ success: false, error: 'Title and category are required' });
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
                res.status(400).json({ success: false, error: 'Invalid document category' });
                return;
            }

            // Store relative path instead of absolute for portability
            const relativePath = path.relative(path.join(__dirname, '../../'), req.file.path);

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
                    companyId: req.user!.companyId
                },
                include: {
                    uploadedBy: { select: { id: true, name: true } }
                }
            });
            docCreated = true;

            // Trigger RAG pipeline: chunk + embed + store in pgvector.
            // Best-effort enqueue — log on failure but do not fail the upload.
            try {
                if (effectiveFacilityId) {
                    const job = await scheduleDocumentProcessing({
                        documentId: doc.id,
                        companyId: req.user!.companyId,
                        facilityId: effectiveFacilityId,
                        filePath: doc.filePath,
                        fileType: doc.fileType,
                        fileName: doc.fileName,
                        uploadedById: req.user!.id,
                        category: doc.category,
                    });
                    if (job) {
                        logger.info('Document processing job queued', {
                            documentId: doc.id,
                            jobId: job.id,
                        });
                    } else {
                        logger.warn('Document queue not initialized — skipping RAG pipeline', {
                            documentId: doc.id,
                        });
                    }
                } else {
                    logger.info('Organization-wide document is not eligible for facility-scoped RAG', {
                        documentId: doc.id,
                    });
                }
            } catch (queueErr) {
                logger.error('Failed to enqueue document processing job', { documentId: doc.id, error: queueErr });
            }

            res.status(201).json({ success: true, data: toManualResponse(doc) });
        } catch (error) {
            // If the upload failed before the DB row was created, remove the orphaned file.
            if (!docCreated) await cleanupUpload();
            if (error instanceof ManualRequestError || error instanceof FacilityScopeError) {
                res.status(error.statusCode).json({ success: false, error: error.message });
                return;
            }
            logger.error('Manual upload error', { error });
            res.status(500).json({ success: false, error: 'Failed to upload document' });
        }
    }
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
                res.status(404).json({ success: false, error: 'Document not found' });
                return;
            }

            // M2 fix — verify the requester can access the document's CURRENT facility,
            // and allow only admins to move a document to a DIFFERENT facility.
            // (checkFacilityAccess already validated access to the target facilityId in
            // the body; this closes the gap on the document's existing facility.)
            if (!(await userCanAccessManual(db, req.user!, existing))) {
                res.status(403).json({ success: false, error: 'No access to this document' });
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
                res.status(403).json({
                    success: false,
                    error: 'Only admins can move documents between facilities',
                });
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
                }

                return updated;
            });
            res.json({ success: true, data: toManualResponse(doc) });
        } catch (error) {
            if (error instanceof ManualRequestError || error instanceof FacilityScopeError) {
                res.status(error.statusCode).json({ success: false, error: error.message });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to update document' });
        }
    }
);

// Delete document (admin only)
router.delete('/:id', authenticate, requireRole('ADMIN'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const existing = await db.document.findFirst({
                where: { id: req.params.id }
            });
            if (!existing) {
                res.status(404).json({ success: false, error: 'Document not found' });
                return;
            }

            if (existing.filePath) {
                // Resolve relative path to absolute for file deletion
                const absolutePath = resolveManualStoragePath(existing.filePath);
                if (fs.existsSync(absolutePath)) {
                    fs.unlinkSync(absolutePath);
                }
            }

            await db.document.delete({ where: { id: req.params.id } });
            res.json({ success: true, message: 'Document deleted' });
        } catch {
            res.status(500).json({ success: false, error: 'Failed to delete document' });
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
