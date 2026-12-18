import { Router, Request, Response, NextFunction } from 'express';
import { body, validationResult } from 'express-validator';
import multer from 'multer';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, validateMaintenanceCreate, validateMaintenanceReview, validateMaintenanceUpdate } from '../middleware';
import { requireRole } from '../middleware/requireRole';
import { Prisma, UserRole, MaintenanceStatus } from '@prisma/client';
import logger from '../config/logger';
import { parsePositiveInteger } from '../utils/queryParams';
import { overdueCutoff } from '../utils/maintenanceDue';
import {
    createMaintenanceRecord,
    updateMaintenanceRecord,
    reviewMaintenanceRecord,
    deleteMaintenanceRecord
} from '../services/maintenanceService';
import { BusinessRuleError, OptimisticLockError } from '../services/workOrderService';
import { InventoryServiceError } from '../services/inventoryService';
import { photoService } from '../services/photoService';
import {
    FacilityScopeError,
    assertEntityFacilityAccess,
    getAccessibleFacilityIds,
    isTenantAdmin,
    resolveMaintenanceParent,
} from '../services/facilityScopeService';
import type { AuthorizedMaintenanceRecord } from '../services/facilityScopeService';
import { protectedMediaHeaders } from '../middleware/protectedUploads';
import {
    enforceStorageReferenceWriteDeadline,
    processStorageDeletion,
    queueStorageDeletion,
    reserveStorageUploadsForWrite,
    retireStorageUploadReservation,
    STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS,
    type StorageUploadReservation,
    writeReservedStorageUpload,
} from '../services/storageDeletionOutboxService';
import { getStorageService } from '../services/storageService';
import {
    LEGACY_MAINTENANCE_PHOTO_RESERVATION_BYTES,
    lockTenantQuotaBoundary,
} from '../services/tenantQuotaService';

const router = Router();

function buildActivePartScope(
    accessibleFacilityIds: string[] | null,
    facilityId?: string
): Record<string, unknown> {
    return {
        deletedAt: null,
        system: {
            deletedAt: null,
            ...(facilityId
                ? { facilityId }
                : accessibleFacilityIds !== null
                    ? { facilityId: { in: accessibleFacilityIds } }
                    : {}),
            facility: { deletedAt: null, isActive: true },
        },
    };
}

const REQUESTER_DOCUMENT_SELECT = {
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
    companyId: true,
    workOrderId: true,
} as const;

class UnsupportedPhotoTypeError extends Error {
    constructor() {
        super('Invalid file type. Allowed: JPEG, PNG, WebP');
        this.name = 'UnsupportedPhotoTypeError';
    }
}

// Multer config for photo uploads
const photoUpload = multer({
    storage: multer.memoryStorage(),
    fileFilter: (_req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
        const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
        if (allowedTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new UnsupportedPhotoTypeError());
        }
    },
    limits: { fileSize: 10 * 1024 * 1024 }, // 10MB max per file
});

// List maintenance records (company-scoped via extension)
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const {
            partId,
            facilityId,
            status,
            maintenanceTypeId,
            performedById,
            q,
            fromDate,
            toDate,
            page: rawPage,
            limit: rawLimit
        } = req.query;
        const isRequester = user.role === UserRole.REQUESTER;
        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);

        const whereClause: any = {
            part: buildActivePartScope(
                accessibleFacilityIds,
                facilityId as string | undefined
            ),
        };

        if (partId) whereClause.partId = partId as string;
        if (performedById && isRequester) {
            res.status(403).json({
                error: {
                    code: 'MAINTENANCE_PERSONNEL_FILTER_FORBIDDEN',
                    message: 'Personnel filters are not available for this role',
                },
            });
            return;
        }
        if (performedById) whereClause.performedById = performedById as string;

        if (facilityId) {
            await assertEntityFacilityAccess(db, user, facilityId as string, accessibleFacilityIds);
        }

        if (maintenanceTypeId) {
            whereClause.maintenanceTypeId = maintenanceTypeId as string;
        }

        if (status && status !== 'OVERDUE') {
            whereClause.status = status as MaintenanceStatus;
        }

        if (status === 'OVERDUE') {
            whereClause.part = {
                ...whereClause.part,
                nextMaintenanceDate: { lte: overdueCutoff(new Date()) }
            };
        }

        if (fromDate || toDate) {
            const performedDateFilter: any = {};

            if (fromDate) {
                const parsedFrom = new Date(fromDate as string);
                if (Number.isNaN(parsedFrom.getTime())) {
                    res.status(400).json({ error: { code: 'INVALID_DATE', message: 'Invalid fromDate' } });
                    return;
                }
                performedDateFilter.gte = parsedFrom;
            }

            if (toDate) {
                const parsedTo = new Date(toDate as string);
                if (Number.isNaN(parsedTo.getTime())) {
                    res.status(400).json({ error: { code: 'INVALID_DATE', message: 'Invalid toDate' } });
                    return;
                }
                parsedTo.setHours(23, 59, 59, 999);
                performedDateFilter.lte = parsedTo;
            }

            whereClause.performedDate = performedDateFilter;
        }

        if (typeof q === 'string' && q.trim()) {
            const searchTerm = q.trim();
            whereClause.OR = [
                { workDescription: { contains: searchTerm, mode: 'insensitive' } },
                { notes: { contains: searchTerm, mode: 'insensitive' } },
                ...(!isRequester
                    ? [{ performedBy: { name: { contains: searchTerm, mode: 'insensitive' } } }]
                    : []),
                { part: { name: { contains: searchTerm, mode: 'insensitive' } } },
                { part: { system: { name: { contains: searchTerm, mode: 'insensitive' } } } },
                { part: { system: { facility: { name: { contains: searchTerm, mode: 'insensitive' } } } } }
            ];
        }

        const page = parsePositiveInteger(rawPage, 1, 1_000_000);
        const limit = parsePositiveInteger(rawLimit, 20, 100);
        const skip = (page - 1) * limit;

        const [records, total] = await Promise.all([
            db.maintenanceRecord.findMany({
                where: whereClause,
                include: {
                    part: {
                        include: {
                            system: {
                                include: {
                                    facility: { select: { id: true, name: true } }
                                }
                            }
                        }
                    },
                    maintenanceType: { select: { id: true, name: true, color: true } },
                    ...(!isRequester ? {
                        performedBy: { select: { id: true, name: true, rank: true } },
                        approvedBy: { select: { id: true, name: true } },
                    } : {}),
                    documents: isRequester
                        ? { select: REQUESTER_DOCUMENT_SELECT }
                        : true,
                    photos: true
                },
                orderBy: { performedDate: 'desc' },
                skip,
                take: Number(limit)
            }),
            db.maintenanceRecord.count({ where: whereClause })
        ]);

        res.json({
            success: true,
            data: records.map((record) => toMaintenanceRecordResponse(record, isRequester)),
            pagination: {
                page: Number(page),
                limit: Number(limit),
                total,
                pages: Math.ceil(total / Number(limit))
            }
        });
    } catch (error) {
        if (error instanceof FacilityScopeError) {
            res.status(error.status).json({ error: { code: error.code, message: error.message } });
            return;
        }
        logger.error('Error fetching maintenance records', { error });
        res.status(500).json({
            error: { code: 'MAINTENANCE_LIST_FAILED', message: 'Failed to fetch maintenance records' },
        });
    }
});

// Get single maintenance record
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const isRequester = user.role === UserRole.REQUESTER;
        const accessibleFacilityIds = await getAccessibleFacilityIds(db, user);

        const record = await db.maintenanceRecord.findFirst({
            where: {
                id: req.params.id,
                part: buildActivePartScope(accessibleFacilityIds),
            },
            include: {
                part: {
                    include: {
                        system: { include: { facility: true } }
                    }
                },
                maintenanceType: true,
                ...(!isRequester ? {
                    performedBy: { select: { id: true, name: true, rank: true, email: true } },
                    approvedBy: { select: { id: true, name: true } },
                } : {}),
                documents: isRequester
                    ? { select: REQUESTER_DOCUMENT_SELECT }
                    : true,
                photos: true
            }
        });

        if (!record) {
            res.status(404).json({
                error: { code: 'MAINTENANCE_NOT_FOUND', message: 'Maintenance record not found' },
            });
            return;
        }

        res.json({ success: true, data: toMaintenanceRecordResponse(record, isRequester) });
    } catch (error) {
        if (error instanceof FacilityScopeError) {
            res.status(error.status).json({ error: { code: error.code, message: error.message } });
            return;
        }
        res.status(500).json({
            error: { code: 'MAINTENANCE_FETCH_FAILED', message: 'Failed to fetch maintenance record' },
        });
    }
});

// shortcut: keyed by the maintenance service's English BusinessRuleError text, so a reworded message
// falls back to the generic code; move the codes onto the service errors when it is next changed.
const MAINTENANCE_RULE_CODES: Record<string, string> = {
    'Record not found': 'MAINTENANCE_NOT_FOUND',
    'No access to this facility': 'FACILITY_ACCESS_DENIED',
    'Cannot edit this record': 'MAINTENANCE_NOT_OWN_RECORD',
    'Cannot delete this record': 'MAINTENANCE_NOT_OWN_RECORD',
    'Cannot edit a reviewed record': 'MAINTENANCE_ALREADY_REVIEWED',
    'Edit window has expired (24 hours)': 'MAINTENANCE_EDIT_WINDOW_EXPIRED',
    'Cannot delete approved record': 'MAINTENANCE_IMMUTABLE',
};

const maintenanceRuleCode = (message: string, fallback: string): string => MAINTENANCE_RULE_CODES[message] ?? fallback;

// Create maintenance record
router.post('/',
    authenticate,
    requireRole('TECHNICIAN'),
    validateMaintenanceCreate,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const record = await createMaintenanceRecord(db, req.body, {
                id: user.id,
                companyId: user.companyId,
                role: user.role as UserRole,
                name: user.name,
                rank: user.rank as any
            });
            res.status(201).json({ success: true, data: toMaintenanceRecordResponse(record) });
        } catch (error) {
            if (error instanceof BusinessRuleError) {
                const msg = error.message;
                if (msg.includes('not found')) {
                    res.status(404).json({
                        error: { code: 'PART_NOT_FOUND', message: 'Part not found' },
                    });
                } else if (msg.includes('No access')) {
                    res.status(403).json({ success: false, error: { code: maintenanceRuleCode(msg, 'FORBIDDEN'), message: msg } });
                } else {
                    res.status(400).json({ success: false, error: { code: maintenanceRuleCode(msg, 'BUSINESS_RULE'), message: msg } });
                }
                return;
            }
            logger.error('Error creating maintenance record', { error });
            res.status(500).json({ success: false, error: 'Failed to create maintenance record' });
        }
    }
);

// Update maintenance record (within 24h edit window, own records only)
router.put('/:id', authenticate, requireRole('TECHNICIAN'), validateMaintenanceUpdate, async (req: Request, res: Response) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
            return;
        }

        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const updated = await updateMaintenanceRecord(db, req.params.id, req.body, {
            id: user.id,
            companyId: user.companyId,
            role: user.role as UserRole,
            name: user.name,
            rank: user.rank as any
        });
        res.json({ success: true, data: toMaintenanceRecordResponse(updated) });
    } catch (error) {
        if (error instanceof BusinessRuleError) {
            const msg = error.message;
            if (msg.includes('not found')) {
                res.status(404).json({ success: false, error: { code: maintenanceRuleCode(msg, 'NOT_FOUND'), message: msg } });
            } else if (msg.includes('Cannot edit') || msg.includes('No access')) {
                res.status(403).json({ success: false, error: { code: maintenanceRuleCode(msg, 'FORBIDDEN'), message: msg } });
            } else {
                res.status(400).json({ success: false, error: { code: maintenanceRuleCode(msg, 'BUSINESS_RULE'), message: msg } });
            }
            return;
        }
        res.status(500).json({ success: false, error: 'Failed to update maintenance record' });
    }
});

// Review maintenance record (approve/reject)
router.patch('/:id/review',
    authenticate,
    requireRole('TECHNICIAN'),
    validateMaintenanceReview,
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
                return;
            }

            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const record = await reviewMaintenanceRecord(db, req.params.id, req.body, {
                id: user.id,
                companyId: user.companyId,
                role: user.role as UserRole,
                name: user.name,
                rank: user.rank as any
            });
            res.json({ success: true, data: toMaintenanceRecordResponse(record) });
        } catch (error) {
            const inventoryError = error as InventoryServiceError;
            if (error instanceof InventoryServiceError || (
                inventoryError?.name === 'InventoryServiceError'
                && Number.isInteger(inventoryError.status)
                && typeof inventoryError.code === 'string'
            )) {
                res.status(inventoryError.status).json({
                    error: { code: inventoryError.code, message: inventoryError.message },
                });
                return;
            }
            if (error instanceof BusinessRuleError) {
                const msg = error.message;
                if (msg.includes('not found')) {
                    res.status(404).json({ error: { code: 'MAINTENANCE_NOT_FOUND', message: msg } });
                } else if (msg.includes('No approval')) {
                    res.status(403).json({ error: { code: 'FORBIDDEN', message: msg } });
                } else if (msg.includes('already')) {
                    res.status(409).json({ error: { code: 'MAINTENANCE_ALREADY_REVIEWED', message: msg } });
                } else if (msg.includes('Inventory mapping unavailable')) {
                    res.status(409).json({ error: { code: 'INVENTORY_MAPPING_UNAVAILABLE', message: msg } });
                } else {
                    res.status(400).json({ error: { code: 'BUSINESS_RULE', message: msg } });
                }
                return;
            }
            if (error instanceof OptimisticLockError) {
                res.status(409).json({ error: { code: 'OPTIMISTIC_LOCK', message: error.message } });
                return;
            }
            res.status(500).json({ success: false, error: 'Failed to update maintenance record' });
        }
    }
);

// Delete maintenance record
router.delete('/:id', authenticate, requireRole('TECHNICIAN'), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        await deleteMaintenanceRecord(db, req.params.id, {
            id: user.id,
            companyId: user.companyId,
            role: user.role as UserRole,
            name: user.name,
            rank: user.rank as any
        });
        res.json({ success: true, message: 'Record deleted successfully' });
    } catch (error) {
        if (error instanceof BusinessRuleError) {
            const msg = error.message;
            if (msg.includes('not found')) {
                res.status(404).json({ success: false, error: { code: maintenanceRuleCode(msg, 'NOT_FOUND'), message: msg } });
            } else {
                res.status(403).json({ success: false, error: { code: maintenanceRuleCode(msg, 'FORBIDDEN'), message: msg } });
            }
            return;
        }
        res.status(500).json({ success: false, error: 'Failed to delete maintenance record' });
    }
});

// ============================================
// PHOTO UPLOAD — Max 5 photos per maintenance record
// ============================================

type AuthenticatedUser = NonNullable<Express.Request['user']>;

const sendPhotoError = (
    res: Response,
    status: number,
    code: string,
    message: string
): void => {
    res.status(status).json({ error: { code, message } });
};

const sendFacilityScopeError = (res: Response, error: unknown): boolean => {
    if (!(error instanceof FacilityScopeError)) return false;
    sendPhotoError(res, error.status, error.code, error.message);
    return true;
};

class PhotoRouteError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
        message: string
    ) {
        super(message);
        this.name = 'PhotoRouteError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

const canManageMaintenancePhotos = (
    user: AuthenticatedUser,
    parent: AuthorizedMaintenanceRecord
): boolean => {
    if (isTenantAdmin(user.role)) return true;
    if (parent.performedById === user.id) return true;

    const permissions = user.rank?.permissions ?? [];
    return permissions.includes('MAINTENANCE_MANAGE');
};

const authorizePhotoWrite = async (
    db: ReturnType<typeof getTenantPrisma>,
    user: AuthenticatedUser,
    maintenanceRecordId: string
): Promise<AuthorizedMaintenanceRecord> => {
    const parent = await resolveMaintenanceParent(db, user, maintenanceRecordId, 'write');

    if (user.role === UserRole.VIEWER || user.role === UserRole.REQUESTER) {
        throw new FacilityScopeError(
            403,
            'MAINTENANCE_PHOTO_WRITE_FORBIDDEN',
            'You do not have permission to modify maintenance photos'
        );
    }

    if (!isTenantAdmin(user.role) && parent.status === MaintenanceStatus.APPROVED) {
        throw new FacilityScopeError(
            409,
            'MAINTENANCE_IMMUTABLE',
            'Approved maintenance records cannot be modified'
        );
    }

    if (!canManageMaintenancePhotos(user, parent)) {
        throw new FacilityScopeError(
            403,
            'MAINTENANCE_PHOTO_WRITE_FORBIDDEN',
            'You do not have permission to modify maintenance photos'
        );
    }

    return parent;
};

async function authorizeMaintenancePhotoWriteMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
): Promise<void> {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const parent = await authorizePhotoWrite(db, user, req.params.id);
        res.locals.maintenanceParent = parent;
        next();
    } catch (error) {
        if (sendFacilityScopeError(res, error)) return;
        logger.error('Photo authorization error', { error, maintenanceId: req.params.id });
        sendPhotoError(res, 500, 'PHOTO_AUTHORIZATION_FAILED', 'Failed to authorize photo action');
    }
}

function photoUploadErrorMiddleware(
    error: unknown,
    _req: Request,
    res: Response,
    next: NextFunction
): void {
    if (!error) {
        next();
        return;
    }

    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
        sendPhotoError(res, 413, 'PHOTO_TOO_LARGE', 'Photo must be 10 MB or smaller');
        return;
    }
    if (error instanceof UnsupportedPhotoTypeError) {
        sendPhotoError(res, 415, 'UNSUPPORTED_PHOTO_TYPE', error.message);
        return;
    }

    logger.warn('Photo multipart parsing failed', { error });
    sendPhotoError(res, 400, 'PHOTO_UPLOAD_INVALID', 'Invalid photo upload');
}

const photoDownloadUrl = (maintenanceRecordId: string, photoId: string): string =>
    `/api/maintenance/${encodeURIComponent(maintenanceRecordId)}/photos/${encodeURIComponent(photoId)}/download`;

const toPhotoResponse = (
    photo: Record<string, unknown> & { id: string; filePath?: unknown },
    maintenanceRecordId: string
) => {
    const safePhoto = { ...photo };
    delete safePhoto.filePath;
    delete safePhoto.fileSize;
    return {
        ...safePhoto,
        url: photoDownloadUrl(maintenanceRecordId, photo.id),
    };
};

const toMaintenanceRecordResponse = (
    record: Record<string, any>,
    redactPersonnelIdentities = false,
): Record<string, any> => {
    const safeRecord = { ...record };
    if (redactPersonnelIdentities) {
        delete safeRecord.performedBy;
        delete safeRecord.approvedBy;
        delete safeRecord.performedById;
        delete safeRecord.approvedById;
        delete safeRecord.performedByNameSnapshot;
        delete safeRecord.approvedByNameSnapshot;
    }
    if (Array.isArray(record.photos)) {
        safeRecord.photos = record.photos.map((photo: Record<string, unknown> & { id: string }) =>
            toPhotoResponse(photo, String(record.id))
        );
    }
    if (Array.isArray(record.documents)) {
        safeRecord.documents = record.documents.map((document: Record<string, unknown>) => {
            const safeDocument = { ...document };
            delete safeDocument.filePath;
            delete safeDocument.ragAttemptToken;
            delete safeDocument.malwareScanAttemptToken;
            if (redactPersonnelIdentities) {
                delete safeDocument.uploadedById;
                delete safeDocument.uploadedBy;
            }
            return safeDocument;
        });
    }
    return safeRecord;
};

// Get photos for a maintenance record
router.get('/:id/photos', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const { id } = req.params;

        await resolveMaintenanceParent(db, req.user!, id, 'read');

        const photos = await db.photo.findMany({
            where: { maintenanceRecordId: id, companyId: req.user!.companyId },
            orderBy: { createdAt: 'asc' }
        });

        res.json({
            success: true,
            data: photos.map((photo) => toPhotoResponse(photo, id)),
        });
    } catch (error) {
        if (sendFacilityScopeError(res, error)) return;
        logger.error('Get photos error', { error });
        sendPhotoError(res, 500, 'PHOTO_LIST_FAILED', 'Failed to load photos');
    }
});

// Stream a single photo only after resolving the tenant/facility-scoped parent.
router.get(
    '/:id/photos/:photoId/download',
    protectedMediaHeaders,
    authenticate,
    async (req: Request, res: Response) => {
    try {
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Pragma', 'no-cache');
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const { id, photoId } = req.params;

        // This scoped predicate intentionally runs before the photo lookup so a
        // foreign facility/tenant ID cannot be used as a metadata oracle.
        await resolveMaintenanceParent(db, user, id, 'read');

        const photo = await db.photo.findFirst({
            where: {
                id: photoId,
                maintenanceRecordId: id,
                companyId: user.companyId,
            },
            select: { id: true, fileName: true, filePath: true },
        });
        if (!photo) {
            sendPhotoError(res, 404, 'PHOTO_NOT_FOUND', 'Photo not found');
            return;
        }

        let photoBytes: Buffer;
        try {
            photoBytes = await photoService.readPhoto(photo.filePath, user.companyId);
        } catch (storageError) {
            const storageCode = (storageError as NodeJS.ErrnoException).code;
            if (storageCode === 'ENOENT' || storageCode === 'NoSuchKey') {
                sendPhotoError(res, 404, 'PHOTO_FILE_NOT_FOUND', 'Photo file not found');
                return;
            }
            if (storageError instanceof Error
                && storageError.name === 'STORAGE_OBJECT_KEY_SCOPE_INVALID') {
                sendPhotoError(res, 404, 'PHOTO_FILE_NOT_FOUND', 'Photo file not found');
                return;
            }
            throw storageError;
        }

        res.setHeader('Content-Disposition', `inline; filename="${photo.id}.jpg"`);
        res.type('image/jpeg');
        res.send(photoBytes);
    } catch (error) {
        if (sendFacilityScopeError(res, error)) return;
        logger.error('Photo download error', { error, photoId: req.params.photoId });
        if (!res.headersSent) {
            sendPhotoError(res, 500, 'PHOTO_DOWNLOAD_FAILED', 'Failed to download photo');
        }
    }
    }
);

// Upload photos (max 5 total per record)
router.post('/:id/photos', 
    authenticate,
    authorizeMaintenancePhotoWriteMiddleware,
    photoUpload.array('photos', 5), // Max 5 files at once
    photoUploadErrorMiddleware,
    async (req: Request, res: Response) => {
        try {
            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const { id } = req.params;
            const files = req.files as Express.Multer.File[];

            const authorizedParent = res.locals.maintenanceParent as AuthorizedMaintenanceRecord | undefined;
            if (!authorizedParent || authorizedParent.id !== id) {
                sendPhotoError(
                    res,
                    500,
                    'PHOTO_AUTHORIZATION_CONTEXT_MISSING',
                    'Photo authorization context is missing'
                );
                return;
            }

            if (!files || files.length === 0) {
                sendPhotoError(res, 400, 'PHOTO_REQUIRED', 'No files uploaded');
                return;
            }

            // Complete every fallible CPU transform before creating any external
            // object or reservation. This keeps the request-wide deadline bounded.
            const preparedPhotos = await Promise.all(files.map((file) => (
                photoService.prepareImage(
                    file.buffer,
                    file.originalname,
                )
            )));
            const uploadReservations = await reserveStorageUploadsForWrite(
                db,
                user.companyId,
                preparedPhotos.map((prepared) => ({
                    category: 'maintenance-photos',
                    filename: prepared.fileName,
                    byteSize: prepared.buffer.byteLength,
                })),
            );
            const processedPhotos: Array<
                Awaited<ReturnType<typeof photoService.prepareImage>> & {
                    filePath: string;
                    uploadReservation: StorageUploadReservation;
                }
            > = await Promise.all(preparedPhotos.map(async (prepared, index) => {
                const uploadReservation = uploadReservations[index];
                await writeReservedStorageUpload(
                    uploadReservation,
                    prepared.buffer,
                    prepared.contentType,
                    getStorageService(),
                );
                return {
                    ...prepared,
                    filePath: uploadReservation.objectKey,
                    uploadReservation,
                };
            }));

            // Serialize uploads on the maintenance parent row. Count + all inserts
            // commit together, so concurrent requests cannot exceed the limit.
            const createdPhotos = await db.$transaction(async (tx: any) => {
                await enforceStorageReferenceWriteDeadline(tx);
                await lockTenantQuotaBoundary(tx, user.companyId);
                const lockedRows = await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "maintenance_records"
                    WHERE "id" = ${id}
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

                // Re-check assignment, ownership, capability, and immutable status
                // under the same record lock used by the insert transaction.
                await authorizePhotoWrite(tx, user, id);

                const existingCount = await tx.photo.count({
                    where: { maintenanceRecordId: id, companyId: user.companyId }
                });
                if (existingCount + processedPhotos.length > 5) {
                    throw new PhotoRouteError(
                        400,
                        'MAX_PHOTOS_EXCEEDED',
                        `Maximum 5 photos allowed. You already have ${existingCount}.`
                    );
                }

                const rows = [];
                for (const processed of processedPhotos) {
                    rows.push(await tx.photo.create({
                        data: {
                            fileName: processed.fileName,
                            filePath: processed.filePath,
                            fileSize: BigInt(processed.buffer.byteLength),
                            maintenanceRecordId: id,
                            companyId: user.companyId
                        }
                    }));
                    await retireStorageUploadReservation(
                        tx,
                        user.companyId,
                        processed.uploadReservation,
                    );
                }
                return rows;
            }, STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS);

            const savedPhotos = createdPhotos.map((photo: any, index: number) => ({
                    ...toPhotoResponse(photo, id),
                    compression: photoService.getCompressionRatio(
                        processedPhotos[index].originalSize,
                        processedPhotos[index].processedSize
                    )
                }));

            logger.info('Photos uploaded', { 
                maintenanceId: id, 
                count: files.length,
                userId: user.id
            });

            res.status(201).json({ 
                success: true, 
                data: savedPhotos,
                message: `${files.length} photos uploaded successfully`
            });
        } catch (error: unknown) {
            if (sendFacilityScopeError(res, error)) return;
            if (error && typeof error === 'object' && 'code' in error
                && error.code === 'SUBSCRIPTION_STORAGE_LIMIT_REACHED') {
                sendPhotoError(
                    res,
                    413,
                    String(error.code),
                    'Subscription storage allowance would be exceeded',
                );
                return;
            }
            if (error instanceof PhotoRouteError) {
                sendPhotoError(res, error.status, error.code, error.message);
                return;
            }
            logger.error('Photo upload error', { error });
            sendPhotoError(res, 500, 'PHOTO_SAVE_FAILED', 'Failed to upload photos');
        }
    }
);

// Delete a photo
router.delete(
    '/:id/photos/:photoId',
    authenticate,
    authorizeMaintenancePhotoWriteMiddleware,
    async (req: Request, res: Response) => {
        try {
            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const { id, photoId } = req.params;

            const deletion = await db.$transaction(async (tx) => {
                await lockTenantQuotaBoundary(tx, user.companyId);
                const lockedRows = await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "maintenance_records"
                    WHERE "id" = ${id}
                      AND "companyId" = ${user.companyId}
                    FOR UPDATE
                `) as Array<{ id: string }>;
                if (lockedRows.length === 0) return null;

                await authorizePhotoWrite(
                    tx as unknown as ReturnType<typeof getTenantPrisma>,
                    user,
                    id,
                );
                const photo = await tx.photo.findFirst({
                    where: {
                        id: photoId,
                        maintenanceRecordId: id,
                        companyId: user.companyId,
                    },
                });
                if (!photo) return null;

                const queued = await queueStorageDeletion(
                    tx,
                    user.companyId,
                    photo.filePath,
                    {
                        byteSize: photo.fileSize > 0n
                            ? photo.fileSize
                            : LEGACY_MAINTENANCE_PHOTO_RESERVATION_BYTES,
                    },
                );
                await tx.photo.delete({ where: { id: photoId } });
                return queued;
            });

            if (!deletion) {
                sendPhotoError(res, 404, 'PHOTO_NOT_FOUND', 'Photo not found');
                return;
            }
            let storageDeleted = false;
            try {
                storageDeleted = await processStorageDeletion(
                    db,
                    user.companyId,
                    deletion.id,
                );
            } catch (error) {
                // The photo row and durable deletion intent have committed. Any
                // immediate cleanup failure is advisory and must stay retryable.
                logger.warn('Photo storage deletion deferred after database commit', {
                    photoId,
                    maintenanceId: id,
                    companyId: user.companyId,
                    errorCode: error instanceof Error ? error.name.slice(0, 80) : 'UNKNOWN',
                });
            }

            logger.info('Photo deleted', { photoId, maintenanceId: id });
            res.status(storageDeleted ? 200 : 202).json({
                success: true,
                message: storageDeleted ? 'Photo deleted' : 'Photo deletion queued',
                data: { deletionPending: !storageDeleted },
            });
        } catch (error) {
            if (sendFacilityScopeError(res, error)) return;
            logger.error('Photo delete error', { error });
            sendPhotoError(res, 500, 'PHOTO_DELETE_FAILED', 'Failed to delete photo');
        }
    }
);

// Update photo caption
router.patch('/:id/photos/:photoId', 
    authenticate,
    authorizeMaintenancePhotoWriteMiddleware,
    body('caption').isString().trim().isLength({ max: 200 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                sendPhotoError(res, 400, 'INVALID_PHOTO_CAPTION', 'Invalid caption');
                return;
            }

            const user = req.user!;
            const db = getTenantPrisma(user.companyId);
            const { id, photoId } = req.params;
            const { caption } = req.body;

            const photo = await db.$transaction(async (tx) => {
                const lockedRows = await tx.$queryRaw(Prisma.sql`
                    SELECT "id"
                    FROM "maintenance_records"
                    WHERE "id" = ${id}
                      AND "companyId" = ${user.companyId}
                    FOR UPDATE
                `) as Array<{ id: string }>;
                if (lockedRows.length === 0) return null;

                await authorizePhotoWrite(
                    tx as unknown as ReturnType<typeof getTenantPrisma>,
                    user,
                    id,
                );
                const existing = await tx.photo.findFirst({
                    where: {
                        id: photoId,
                        maintenanceRecordId: id,
                        companyId: user.companyId,
                    },
                    select: { id: true },
                });
                if (!existing) return null;

                return tx.photo.update({
                    where: { id: photoId },
                    data: { caption }
                });
            });
            if (!photo) {
                sendPhotoError(res, 404, 'PHOTO_NOT_FOUND', 'Photo not found');
                return;
            }

            res.json({ success: true, data: toPhotoResponse(photo, id) });
        } catch (error) {
            if (sendFacilityScopeError(res, error)) return;
            logger.error('Photo caption update error', { error });
            sendPhotoError(res, 500, 'PHOTO_CAPTION_UPDATE_FAILED', 'Failed to update caption');
        }
    }
);

export default router;
