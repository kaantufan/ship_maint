import { NextFunction, Router, Request, Response } from 'express';
import multer from 'multer';
import { extname } from 'path';
import rateLimit from 'express-rate-limit';
import { createRateLimitStore } from '../middleware/redisRateLimitStore';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, requireRole, hasPermission } from '../middleware';
import { MaintenanceStatus, Prisma, UserRole } from '@prisma/client';
import logger from '../config/logger';
import { getStorageService } from '../services/storageService';
import {
    DOCUMENT_FACILITY_INCLUDE,
    FacilityScopeError,
    assertDocumentFacilityAccess,
    isCertificateImmutable,
    isTenantAdmin,
    resolveCertificateParent,
    resolveMaintenanceParent,
    resolveWorkOrderParent,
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
    initialDocumentMalwareScanData,
    isDocumentMalwareDownloadSafe,
    queueDocumentMalwareScan,
    readDocumentMalwareTrustedBytes,
} from '../services/documentMalwareScanService';
import {
    enforceStorageReferenceWriteDeadline,
    processStorageDeletion,
    queueStorageDeletion,
    reserveStorageUploadsForWrite,
    retireStorageUploadReservation,
    STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS,
    writeReservedStorageUpload,
} from '../services/storageDeletionOutboxService';
import { lockTenantQuotaBoundary } from '../services/tenantQuotaService';

const router = Router();
const storageService = getStorageService();
const DOCUMENT_MAX_FILE_SIZE = 10 * 1024 * 1024;

const DOCUMENT_DECLARATIONS: Readonly<Record<string, readonly string[]>> = {
    '.pdf': ['application/pdf'],
    '.jpg': ['image/jpeg'],
    '.jpeg': ['image/jpeg'],
    '.png': ['image/png'],
    '.gif': ['image/gif'],
    '.webp': ['image/webp'],
    '.doc': ['application/msword'],
    '.docx': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    '.xls': ['application/vnd.ms-excel'],
    '.xlsx': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
};

class DocumentUploadValidationError extends Error {
    readonly code = 'INVALID_DOCUMENT_CONTENT';
}

class DocumentStorageQuotaError extends Error {
    readonly code = 'SUBSCRIPTION_STORAGE_LIMIT_REACHED';
}

function hasDocumentMagic(extension: string, buffer: Buffer): boolean {
    if (extension === '.pdf') return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
    if (extension === '.jpg' || extension === '.jpeg') {
        return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    }
    if (extension === '.png') {
        return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    }
    if (extension === '.gif') {
        const magic = buffer.subarray(0, 6).toString('ascii');
        return magic === 'GIF87a' || magic === 'GIF89a';
    }
    if (extension === '.webp') {
        return buffer.subarray(0, 4).toString('ascii') === 'RIFF'
            && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
    }
    if (extension === '.doc' || extension === '.xls') {
        return buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
    }
    if (extension === '.docx' || extension === '.xlsx') {
        return buffer.length >= 4
            && buffer[0] === 0x50
            && buffer[1] === 0x4b
            && [0x03, 0x05, 0x07].includes(buffer[2])
            && [0x04, 0x06, 0x08].includes(buffer[3]);
    }
    return false;
}

function assertValidDocumentUpload(file: Express.Multer.File): void {
    const extension = extname(file.originalname).toLowerCase();
    const allowedMimeTypes = DOCUMENT_DECLARATIONS[extension];
    if (!allowedMimeTypes?.includes(file.mimetype) || !hasDocumentMagic(extension, file.buffer)) {
        throw new DocumentUploadValidationError('The file declaration does not match its content');
    }
}

function sendDocumentUploadValidationError(res: Response, error: unknown): boolean {
    if (!(error instanceof DocumentUploadValidationError)) return false;
    res.status(400).json({
        error: {
            code: error.code,
            message: error.message,
        },
    });
    return true;
}

function sendDocumentStorageQuotaError(res: Response, error: unknown): boolean {
    const quotaCode = error && typeof error === 'object' && 'code' in error
        ? String(error.code)
        : null;
    if (!(error instanceof DocumentStorageQuotaError)
        && quotaCode !== 'SUBSCRIPTION_STORAGE_LIMIT_REACHED') return false;
    res.status(413).json({
        error: {
            code: quotaCode,
            message: 'The subscription storage allowance would be exceeded.',
        },
    });
    return true;
}

function toDocumentUploadResponse<
    T extends { filePath?: unknown; ragAttemptToken?: unknown; malwareScanAttemptToken?: unknown },
>(document: T): Omit<T, 'filePath' | 'ragAttemptToken' | 'malwareScanAttemptToken'> {
    const safeDocument = { ...document };
    delete safeDocument.filePath;
    delete safeDocument.ragAttemptToken;
    delete safeDocument.malwareScanAttemptToken;
    return safeDocument;
}

// Rate limiter for file uploads (10 uploads per 15 minutes per user)
const uploadLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    keyGenerator: (req) => req.user!.id,
    store: createRateLimitStore('document-upload'),
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many upload requests. Please try again later.' } }});

// Multer uses memory buffer for StorageService upload
const upload = multer({
    storage: multer.memoryStorage(),
    fileFilter: (_req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
        const allowedTypes = [
            'application/pdf',
            'image/jpeg',
            'image/png',
            'image/gif',
            'image/webp',
            'application/msword',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.ms-excel',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        ];

        if (allowedTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new DocumentUploadValidationError('Invalid file type. Allowed: PDF, images, Word, Excel'));
        }
    },
    limits: { fileSize: DOCUMENT_MAX_FILE_SIZE }
});

function documentUploadErrorMiddleware(error: unknown, _req: Request, res: Response, next: NextFunction): void {
    if (!error) {
        next();
        return;
    }
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: { code: 'DOCUMENT_FILE_TOO_LARGE', message: 'File must be 10 MB or smaller' } });
        return;
    }
    if (sendDocumentUploadValidationError(res, error)) return;
    res.status(400).json({ error: { code: 'DOCUMENT_UPLOAD_INVALID', message: 'Invalid document upload' } });
}

type AuthenticatedUser = NonNullable<Request['user']>;

function hasRankPermission(user: AuthenticatedUser, permission: string): boolean {
    return user.rank?.permissions?.includes(permission) ?? false;
}

function sendDocumentScopeError(res: Response, error: unknown, fallback: string): boolean {
    if (!(error instanceof FacilityScopeError)) return false;
    res.status(error.status).json({ success: false, error: error.message || fallback });
    return true;
}

function assertMaintenanceDocumentWrite(
    user: AuthenticatedUser,
    parent: Awaited<ReturnType<typeof resolveMaintenanceParent>>
): void {
    if (isTenantAdmin(user.role)) return;
    if (user.role === UserRole.VIEWER || user.role === UserRole.REQUESTER) {
        throw new FacilityScopeError(403, 'DOCUMENT_WRITE_FORBIDDEN', 'Document upload is not permitted');
    }
    if (parent.status === MaintenanceStatus.APPROVED) {
        throw new FacilityScopeError(409, 'MAINTENANCE_IMMUTABLE', 'Approved maintenance records cannot be modified');
    }
    if (parent.performedById === user.id || hasRankPermission(user, 'MAINTENANCE_MANAGE')) return;
    throw new FacilityScopeError(403, 'DOCUMENT_WRITE_FORBIDDEN', 'Document upload is not permitted');
}

function assertWorkOrderDocumentWrite(
    user: AuthenticatedUser,
    parent: Awaited<ReturnType<typeof resolveWorkOrderParent>>
): void {
    if (isTenantAdmin(user.role)) return;
    if (user.role === UserRole.VIEWER || user.role === UserRole.REQUESTER) {
        throw new FacilityScopeError(403, 'DOCUMENT_WRITE_FORBIDDEN', 'Document upload is not permitted');
    }
    if (parent.assignedToId === user.id || hasRankPermission(user, 'WORK_ORDER_MANAGE')) return;
    throw new FacilityScopeError(403, 'DOCUMENT_WRITE_FORBIDDEN', 'Document upload is not permitted');
}

function assertCertificateDocumentWrite(user: AuthenticatedUser): void {
    if (isTenantAdmin(user.role)) return;
    if (user.role === UserRole.VIEWER || user.role === UserRole.REQUESTER) {
        throw new FacilityScopeError(403, 'DOCUMENT_WRITE_FORBIDDEN', 'Document upload is not permitted');
    }
    if (hasRankPermission(user, 'CERTIFICATE_UPDATE')) return;
    throw new FacilityScopeError(403, 'DOCUMENT_WRITE_FORBIDDEN', 'Document upload is not permitted');
}

function assertCertificateUploadAllowed(
    user: AuthenticatedUser,
    parent: Awaited<ReturnType<typeof resolveCertificateParent>>
): void {
    assertCertificateDocumentWrite(user);
    if (parent.immutable) {
        throw new FacilityScopeError(409, 'CERTIFICATE_IMMUTABLE', 'Renewed certificate history is immutable');
    }
}

async function authorizeMaintenanceDocumentUpload(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const parent = await resolveMaintenanceParent(
            db,
            user,
            req.params.maintenanceRecordId,
            'write'
        );
        assertMaintenanceDocumentWrite(user, parent);
        next();
    } catch (error) {
        if (sendDocumentScopeError(res, error, 'Failed to authorize document upload')) return;
        logger.error('Maintenance document pre-upload authorization failed', {
            error,
            userId: req.user?.id,
        });
        res.status(500).json({ success: false, error: 'Failed to authorize document upload' });
    }
}

async function authorizeWorkOrderDocumentUpload(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const parent = await resolveWorkOrderParent(db, user, req.params.workOrderId);
        assertWorkOrderDocumentWrite(user, parent);
        next();
    } catch (error) {
        if (sendDocumentScopeError(res, error, 'Failed to authorize document upload')) return;
        logger.error('Work-order document pre-upload authorization failed', {
            error,
            userId: req.user?.id,
        });
        res.status(500).json({ success: false, error: 'Failed to authorize document upload' });
    }
}

async function authorizeCertificateDocumentUpload(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const parent = await resolveCertificateParent(db, user, req.params.certificateId);
        assertCertificateUploadAllowed(user, parent);
        next();
    } catch (error) {
        if (sendDocumentScopeError(res, error, 'Failed to authorize document upload')) return;
        logger.error('Certificate document pre-upload authorization failed', {
            error,
            userId: req.user?.id,
        });
        res.status(500).json({ success: false, error: 'Failed to authorize document upload' });
    }
}

// Upload document for a maintenance record
router.post(
    '/upload/:maintenanceRecordId',
    authenticate,
    requireRole('TECHNICIAN'),
    uploadLimiter,
    authorizeMaintenanceDocumentUpload,
    upload.single('file'),
    documentUploadErrorMiddleware,
    async (req: Request, res: Response) => {
        try {
            const { maintenanceRecordId } = req.params;
            const file = req.file;
            const user = req.user!;
            const db = getTenantPrisma(user.companyId);

            if (!file) {
                res.status(400).json({ success: false, error: 'No file uploaded' });
                return;
            }

            assertValidDocumentUpload(file);

            const parent = await resolveMaintenanceParent(db, user, maintenanceRecordId, 'write');
            assertMaintenanceDocumentWrite(user, parent);
            const [uploadReservation] = await reserveStorageUploadsForWrite(
                db,
                user.companyId,
                [{ category: 'documents', filename: file.originalname, byteSize: file.size }],
            );
            await writeReservedStorageUpload(
                uploadReservation,
                file.buffer,
                file.mimetype,
                storageService,
            );

            const document = await db.$transaction(async (tx: any) => {
                await enforceStorageReferenceWriteDeadline(tx);
                await lockTenantQuotaBoundary(tx, user.companyId);
                const lockedRows = await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "maintenance_records"
                    WHERE "id" = ${maintenanceRecordId}
                      AND "companyId" = ${user.companyId}
                    FOR UPDATE
                `) as Array<{ id: string }>;
                if (lockedRows.length === 0) {
                    throw new FacilityScopeError(
                        404,
                        'MAINTENANCE_NOT_FOUND',
                        'Maintenance record not found'
                    );
                }

                // Storage is external to PostgreSQL. Re-authorize only after it
                // succeeds, under the same parent lock as the document insert.
                const commitParent = await resolveMaintenanceParent(
                    tx,
                    user,
                    maintenanceRecordId,
                    'write'
                );
                assertMaintenanceDocumentWrite(user, commitParent);

                const created = await tx.document.create({
                    data: {
                        maintenanceRecordId,
                        fileName: file.originalname,
                        filePath: uploadReservation.objectKey,
                        fileType: file.mimetype,
                        fileSize: file.size,
                        category: 'MAINTENANCE_RECORD',
                        uploadedById: user.id,
                        companyId: user.companyId,
                        ...initialDocumentMalwareScanData(file.buffer, commitParent.facilityId),
                    }
                });
                await retireStorageUploadReservation(
                    tx,
                    user.companyId,
                    uploadReservation,
                );
                return created;
            }, STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS);
            const scanResult = await queueDocumentMalwareScan({
                db, companyId: user.companyId, documentId: document.id,
            });

            const responseDocument = 'state' in scanResult
                ? { ...document, ...scanResult.state }
                : document;
            res.status(201).json({ success: true, data: toDocumentUploadResponse(responseDocument) });
        } catch (error) {
            if (sendDocumentUploadValidationError(res, error)) return;
            if (sendDocumentStorageQuotaError(res, error)) return;
            if (sendDocumentScopeError(res, error, 'Failed to authorize document upload')) return;
            logger.error('Upload error', { error, userId: req.user?.id, path: req.path, method: req.method });
            res.status(500).json({ success: false, error: 'Failed to upload file' });
        }
    }
);

// Upload document for a work order (service report, PDF attachment, etc.)
router.post(
    '/upload/wo/:workOrderId',
    authenticate,
    requireRole('TECHNICIAN'),
    uploadLimiter,
    authorizeWorkOrderDocumentUpload,
    upload.single('file'),
    documentUploadErrorMiddleware,
    async (req: Request, res: Response) => {
        try {
            const { workOrderId } = req.params;
            const file = req.file;
            const user = req.user!;
            const db = getTenantPrisma(user.companyId);

            if (!file) {
                res.status(400).json({ success: false, error: 'No file uploaded' });
                return;
            }

            assertValidDocumentUpload(file);

            const parent = await resolveWorkOrderParent(db, user, workOrderId);
            assertWorkOrderDocumentWrite(user, parent);
            const [uploadReservation] = await reserveStorageUploadsForWrite(
                db,
                user.companyId,
                [{ category: 'documents', filename: file.originalname, byteSize: file.size }],
            );
            await writeReservedStorageUpload(
                uploadReservation,
                file.buffer,
                file.mimetype,
                storageService,
            );

            const document = await db.$transaction(async (tx: any) => {
                await enforceStorageReferenceWriteDeadline(tx);
                await lockTenantQuotaBoundary(tx, user.companyId);
                const lockedRows = await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "work_orders"
                    WHERE "id" = ${workOrderId}
                      AND "companyId" = ${user.companyId}
                    FOR UPDATE
                `) as Array<{ id: string }>;
                if (lockedRows.length === 0) {
                    throw new FacilityScopeError(
                        404,
                        'WORK_ORDER_NOT_FOUND',
                        'Work order not found'
                    );
                }

                const commitParent = await resolveWorkOrderParent(tx, user, workOrderId);
                assertWorkOrderDocumentWrite(user, commitParent);

                const created = await tx.document.create({
                    data: {
                        workOrderId,
                        fileName: file.originalname,
                        filePath: uploadReservation.objectKey,
                        fileType: file.mimetype,
                        fileSize: file.size,
                        category: 'GENERAL',
                        uploadedById: user.id,
                        companyId: user.companyId,
                        ...initialDocumentMalwareScanData(file.buffer, commitParent.facilityId),
                    }
                });
                await retireStorageUploadReservation(
                    tx,
                    user.companyId,
                    uploadReservation,
                );
                return created;
            }, STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS);
            const scanResult = await queueDocumentMalwareScan({
                db, companyId: user.companyId, documentId: document.id,
            });

            const responseDocument = 'state' in scanResult
                ? { ...document, ...scanResult.state }
                : document;
            res.status(201).json({ success: true, data: toDocumentUploadResponse(responseDocument) });
        } catch (error) {
            if (sendDocumentUploadValidationError(res, error)) return;
            if (sendDocumentStorageQuotaError(res, error)) return;
            if (sendDocumentScopeError(res, error, 'Failed to authorize document upload')) return;
            logger.error('Upload error', { error, userId: req.user?.id, path: req.path, method: req.method });
            res.status(500).json({ success: false, error: 'Failed to upload file' });
        }
    }
);

// Upload a scan or attachment for a certificate
router.post(
    '/upload/certificate/:certificateId',
    authenticate,
    requireRole('TECHNICIAN'),
    hasPermission('CERTIFICATE_UPDATE'),
    uploadLimiter,
    authorizeCertificateDocumentUpload,
    upload.single('file'),
    documentUploadErrorMiddleware,
    async (req: Request, res: Response) => {
        try {
            const { certificateId } = req.params;
            const file = req.file;
            const user = req.user!;
            const db = getTenantPrisma(user.companyId);

            if (!file) {
                res.status(400).json({ success: false, error: 'No file uploaded' });
                return;
            }

            assertValidDocumentUpload(file);

            const parent = await resolveCertificateParent(db, user, certificateId);
            assertCertificateUploadAllowed(user, parent);
            const [uploadReservation] = await reserveStorageUploadsForWrite(
                db,
                user.companyId,
                [{ category: 'documents', filename: file.originalname, byteSize: file.size }],
            );
            await writeReservedStorageUpload(
                uploadReservation,
                file.buffer,
                file.mimetype,
                storageService,
            );

            const document = await db.$transaction(async (tx) => {
                await enforceStorageReferenceWriteDeadline(tx);
                await lockTenantQuotaBoundary(tx, user.companyId);
                const lockedRows = await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "certificates"
                    WHERE "id" = ${certificateId}
                      AND "companyId" = ${user.companyId}
                    FOR UPDATE
                `) as Array<{ id: string }>;
                if (lockedRows.length === 0) {
                    throw new FacilityScopeError(
                        404,
                        'CERTIFICATE_NOT_FOUND',
                        'Certificate not found'
                    );
                }

                // Re-authorize under the parent lock, so a facility change that
                // committed while the object was being written is honoured.
                const commitParent = await resolveCertificateParent(
                    tx as unknown as ReturnType<typeof getTenantPrisma>,
                    user,
                    certificateId,
                );
                assertCertificateUploadAllowed(user, commitParent);

                const created = await tx.document.create({
                    data: {
                        certificateId,
                        fileName: file.originalname,
                        filePath: uploadReservation.objectKey,
                        fileType: file.mimetype,
                        fileSize: file.size,
                        category: 'GENERAL',
                        uploadedById: user.id,
                        companyId: user.companyId,
                        ...initialDocumentMalwareScanData(file.buffer, commitParent.facilityId),
                    }
                });
                await retireStorageUploadReservation(
                    tx,
                    user.companyId,
                    uploadReservation,
                );
                return created;
            }, STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS);
            const scanResult = await queueDocumentMalwareScan({
                db, companyId: user.companyId, documentId: document.id,
            });

            const responseDocument = 'state' in scanResult
                ? { ...document, ...scanResult.state }
                : document;
            res.status(201).json({ success: true, data: toDocumentUploadResponse(responseDocument) });
        } catch (error) {
            if (sendDocumentUploadValidationError(res, error)) return;
            if (sendDocumentStorageQuotaError(res, error)) return;
            if (sendDocumentScopeError(res, error, 'Failed to authorize document upload')) return;
            logger.error('Upload error', { error, userId: req.user?.id, path: req.path, method: req.method });
            res.status(500).json({ success: false, error: 'Failed to upload file' });
        }
    }
);

router.post(
    '/:id/malware-scan-retry',
    authenticate,
    hasPermission('DOCUMENT_MANAGE'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const document = await db.document.findFirst({
                where: { id: req.params.id }, include: DOCUMENT_FACILITY_INCLUDE,
            });
            if (!document) {
                res.status(404).json({ error: { code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' } });
                return;
            }
            await assertDocumentFacilityAccess(db, req.user!, document);
            const result = await queueDocumentMalwareScan({
                db, companyId: req.user!.companyId, documentId: document.id,
            });
            if (result.kind === 'already_active') {
                res.status(409).json({ error: { code: 'MALWARE_SCAN_ACTIVE', message: 'Document malware scanning is already active' } });
                return;
            }
            if (result.kind === 'terminal') {
                res.status(409).json({ error: { code: 'MALWARE_SCAN_TERMINAL', message: 'A terminal malware scan cannot be retried' } });
                return;
            }
            if (result.kind === 'unscannable') {
                res.status(409).json({ error: { code: result.errorCode, message: 'Document content is not ready for malware scanning' } });
                return;
            }
            res.status(result.kind === 'queued' ? 202 : 503).json({
                success: result.kind === 'queued',
                data: result.state,
                ...('errorCode' in result ? { error: { code: result.errorCode, message: 'Malware scan queue is unavailable' } } : {}),
            });
        } catch (error) {
            if (sendDocumentScopeError(res, error, 'No access to this document')) return;
            logger.error('Document malware scan retry failed', { documentId: req.params.id });
            res.status(500).json({ error: { code: 'MALWARE_SCAN_RETRY_FAILED', message: 'Failed to retry malware scanning' } });
        }
    },
);

// Get document by ID (view/preview)
router.get(
    '/:id',
    protectedMediaHeaders,
    authenticate,
    documentDownloadRateLimiter,
    documentDownloadConcurrencyGuard,
    createDocumentDownloadHandler(async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const db = getTenantPrisma(req.user!.companyId);

        const document = await db.document.findFirst({
            where: { id },
            include: DOCUMENT_FACILITY_INCLUDE
        });

        if (!document) {
            res.status(404).json({ success: false, error: 'Document not found' });
            return;
        }

        try {
            await assertDocumentFacilityAccess(db, req.user!, document);
        } catch (error) {
            if (sendDocumentScopeError(res, error, 'No access to this document')) return;
            throw error;
        }

        if (!isDocumentMalwareDownloadSafe(document)) {
            res.status(423).json({
                error: {
                    code: 'DOCUMENT_MALWARE_SCAN_REQUIRED',
                    message: 'Document is quarantined until malware scanning passes',
                },
            });
            return;
        }

        const content = await readDocumentMalwareTrustedBytes({
            db,
            companyId: req.user!.companyId,
            document,
            maxBytes: DOCUMENT_MAX_FILE_SIZE,
            signal: getDocumentDownloadAbortSignal(req),
        });
        if (content.kind !== 'trusted') {
            res.status(423).json({
                error: {
                    code: 'DOCUMENT_MALWARE_SCAN_REQUIRED',
                    message: 'Document content changed after malware scanning',
                },
            });
            return;
        }
        res.type(document.fileType || 'application/octet-stream');
        res.send(content.bytes);
    } catch (error) {
        if (handleDocumentDownloadAbort(req, res)) return;
        logger.error('View error', { error });
        res.status(500).json({ success: false, error: 'Failed to view file' });
    }
    }),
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
        const { id } = req.params;
        const db = getTenantPrisma(req.user!.companyId);

        const document = await db.document.findFirst({
            where: { id },
            include: DOCUMENT_FACILITY_INCLUDE
        });

        if (!document) {
            res.status(404).json({ success: false, error: 'Document not found' });
            return;
        }

        try {
            await assertDocumentFacilityAccess(db, req.user!, document);
        } catch (error) {
            if (sendDocumentScopeError(res, error, 'No access to this document')) return;
            throw error;
        }

        if (!isDocumentMalwareDownloadSafe(document)) {
            res.status(423).json({
                error: {
                    code: 'DOCUMENT_MALWARE_SCAN_REQUIRED',
                    message: 'Document is quarantined until malware scanning passes',
                },
            });
            return;
        }

        const content = await readDocumentMalwareTrustedBytes({
            db,
            companyId: req.user!.companyId,
            document,
            maxBytes: DOCUMENT_MAX_FILE_SIZE,
            signal: getDocumentDownloadAbortSignal(req),
        });
        if (content.kind !== 'trusted') {
            res.status(423).json({
                error: {
                    code: 'DOCUMENT_MALWARE_SCAN_REQUIRED',
                    message: 'Document content changed after malware scanning',
                },
            });
            return;
        }
        res.attachment(document.fileName);
        res.type(document.fileType || 'application/octet-stream');
        res.send(content.bytes);
    } catch (error) {
        if (handleDocumentDownloadAbort(req, res)) return;
        logger.error('Download error', { error });
        res.status(500).json({ success: false, error: 'Failed to download file' });
    }
    }),
);

// Delete document (own record or admin)
router.delete('/:id', authenticate, requireRole('TECHNICIAN'), async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);

        const deletion = await db.$transaction(async (tx) => {
            await lockTenantQuotaBoundary(tx, user.companyId);
            const locked = await tx.$queryRaw(Prisma.sql`
                SELECT "id", "maintenanceRecordId", "workOrderId", "certificateId"
                FROM "documents"
                WHERE "id" = ${id}
                  AND "companyId" = ${user.companyId}
                FOR UPDATE
            `) as Array<{
                id: string;
                maintenanceRecordId: string | null;
                workOrderId: string | null;
                certificateId: string | null;
            }>;
            if (locked.length === 0) {
                throw new FacilityScopeError(
                    404,
                    'DOCUMENT_NOT_FOUND',
                    'Document not found',
                );
            }

            // Parent state is part of delete authorization. Lock in the same
            // document -> maintenance -> work-order order as the indexing
            // worker so approval/reassignment cannot race the policy check.
            if (locked[0].maintenanceRecordId) {
                await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "maintenance_records"
                    WHERE "id" = ${locked[0].maintenanceRecordId}
                      AND "companyId" = ${user.companyId}
                    FOR UPDATE
                `);
            }
            if (locked[0].workOrderId) {
                await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "work_orders"
                    WHERE "id" = ${locked[0].workOrderId}
                      AND "companyId" = ${user.companyId}
                    FOR UPDATE
                `);
            }

            if (locked[0].certificateId) {
                await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "certificates"
                    WHERE "id" = ${locked[0].certificateId}
                      AND "companyId" = ${user.companyId}
                    FOR UPDATE
                `);
            }

            const document = await tx.document.findFirst({
                where: { id },
                include: DOCUMENT_FACILITY_INCLUDE,
            });
            if (!document) {
                throw new FacilityScopeError(
                    404,
                    'DOCUMENT_NOT_FOUND',
                    'Document not found',
                );
            }

            await assertDocumentFacilityAccess(
                tx as unknown as ReturnType<typeof getTenantPrisma>,
                user,
                document,
            );
            // Preserve ownership as the first mutation boundary so a caller who
            // does not own the row cannot infer its parent/action policy.
            if (document.uploadedById !== user.id && !isTenantAdmin(user.role)) {
                throw new FacilityScopeError(
                    403,
                    'DOCUMENT_DELETE_FORBIDDEN',
                    'Cannot delete this document'
                );
            }
            if (
                !isTenantAdmin(user.role)
                && !document.maintenanceRecord
                && !document.workOrder
                && !document.certificate
            ) {
                throw new FacilityScopeError(
                    403,
                    'DOCUMENT_DELETE_FORBIDDEN',
                    'Only admins can delete manuals and organization-wide documents'
                );
            }
            if (document.maintenanceRecord) {
                assertMaintenanceDocumentWrite(user, {
                    id: document.maintenanceRecord.id,
                    status: document.maintenanceRecord.status,
                    performedById: document.maintenanceRecord.performedById,
                    facilityId: document.maintenanceRecord.part.system.facilityId,
                });
            }
            if (document.workOrder) {
                assertWorkOrderDocumentWrite(user, {
                    id: document.workOrder.id,
                    assignedToId: document.workOrder.assignedToId,
                    facilityId: document.workOrder.facilityId!,
                });
            }
            if (document.certificate) {
                assertCertificateDocumentWrite(user);
                // Renewed certificates are immutable history; only admins may still
                // remove a mistaken or unlawful upload from them.
                if (!isTenantAdmin(user.role) && isCertificateImmutable(document.certificate)) {
                    throw new FacilityScopeError(
                        409,
                        'CERTIFICATE_IMMUTABLE',
                        'Renewed certificate history is immutable',
                    );
                }
            }

            await tx.documentEmbedding.deleteMany({
                where: {
                    documentId: id,
                    companyId: user.companyId,
                },
            });
            const queued = await queueStorageDeletion(
                tx,
                user.companyId,
                document.filePath,
                { byteSize: document.fileSize ?? null },
            );
            await tx.document.delete({ where: { id } });
            return queued;
        });

        let storageDeleted = false;
        try {
            storageDeleted = await processStorageDeletion(
                db,
                user.companyId,
                deletion.id,
            );
        } catch (error) {
            // The document row and durable deletion intent have committed.
            // Keep immediate cleanup advisory so the outbox can retry it.
            logger.warn('Document storage deletion deferred after database commit', {
                documentId: id,
                companyId: user.companyId,
                errorCode: error instanceof Error ? error.name.slice(0, 80) : 'UNKNOWN',
            });
        }
        res.status(storageDeleted ? 200 : 202).json({
            success: true,
            message: storageDeleted ? 'Document deleted' : 'Document deletion queued',
            data: { deletionPending: !storageDeleted },
        });
    } catch (error) {
        if (sendDocumentScopeError(res, error, 'No access to this document')) return;
        logger.error('Delete error', { error });
        res.status(500).json({ success: false, error: 'Failed to delete document' });
    }
});

export default router;
