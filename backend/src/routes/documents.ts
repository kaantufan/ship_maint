import { Router, Request, Response } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import path from 'path';
import fs from 'fs';
import { v4 as uuidv4 } from 'uuid';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate } from '../middleware/auth';
import { assertFacilityAccess } from '../middleware/facilityAccess';
import { UserRole } from '@prisma/client';
import logger from '../config/logger';
import { getStorageService, LocalStorageService } from '../services/storageService';

const router = Router();
const storageService = getStorageService();

// H2 fix — a document's facility is not always stored directly: maintenance-record
// uploads carry only maintenanceRecordId. Resolve the owning facility by walking the
// relations so facility isolation can be enforced on view/download.
const DOC_FACILITY_INCLUDE = {
    system: { select: { facilityId: true } },
    part: { select: { system: { select: { facilityId: true } } } },
    maintenanceRecord: { select: { part: { select: { system: { select: { facilityId: true } } } } } },
    workOrder: { select: { facilityId: true } }
} as const;

function resolveDocumentFacilityId(doc: any): string | null {
    return (
        doc.facilityId ||
        doc.system?.facilityId ||
        doc.part?.system?.facilityId ||
        doc.maintenanceRecord?.part?.system?.facilityId ||
        doc.workOrder?.facilityId ||
        null
    );
}

// Rate limiter for file uploads (10 uploads per 15 minutes per user)
const uploadLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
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
            cb(new Error('Invalid file type. Allowed: PDF, images, Word, Excel'));
        }
    },
    limits: { fileSize: 10 * 1024 * 1024 }
});

// Upload document for a maintenance record
router.post(
    '/upload/:maintenanceRecordId',
    uploadLimiter,
    authenticate,
    upload.single('file'),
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

            // Verify maintenance record exists (extension scopes to company)
            const record = await db.maintenanceRecord.findFirst({
                where: { id: maintenanceRecordId },
                include: { part: { select: { system: { select: { facilityId: true } } } } }
            });

            if (!record) {
                res.status(404).json({ success: false, error: 'Maintenance record not found' });
                return;
            }

            // run-2 #8/#12 — facility isolation: only upload to a maintenance record in a
            // facility the user can access (record → part → system → facility).
            const isAdmin = user.role === UserRole.SUPER_ADMIN || user.role === UserRole.ADMIN;
            const recordFacilityId = record.part?.system?.facilityId ?? null;
            if (!isAdmin && recordFacilityId && !(await assertFacilityAccess(user, recordFacilityId))) {
                res.status(403).json({ success: false, error: 'No access to this facility' });
                return;
            }

            // Upload via StorageService (S3 or local)
            const storageKey = await storageService.upload(
                user.companyId,
                'documents',
                file.originalname,
                file.buffer,
                file.mimetype
            );

            const document = await db.document.create({
                data: {
                    maintenanceRecordId,
                    fileName: file.originalname,
                    filePath: storageKey,
                    fileType: file.mimetype,
                    fileSize: file.size,
                    category: 'MAINTENANCE_RECORD',
                    uploadedById: user.id,
                    companyId: user.companyId
                }
            });

            res.status(201).json({ success: true, data: document });
        } catch (error) {
            logger.error('Upload error', { error, userId: req.user?.id, path: req.path, method: req.method });
            res.status(500).json({ success: false, error: 'Failed to upload file' });
        }
    }
);

// Upload document for a work order (service report, PDF attachment, etc.)
router.post(
    '/upload/wo/:workOrderId',
    uploadLimiter,
    authenticate,
    upload.single('file'),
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

            // Verify work order exists (extension scopes to company)
            const workOrder = await db.workOrder.findFirst({
                where: { id: workOrderId },
                select: { id: true, facilityId: true }
            });

            if (!workOrder) {
                res.status(404).json({ success: false, error: 'Work order not found' });
                return;
            }

            // H2-fix pattern — facility isolation: only upload to a work order in a
            // facility the user can access.
            const isAdmin = user.role === UserRole.SUPER_ADMIN || user.role === UserRole.ADMIN;
            if (!isAdmin && workOrder.facilityId && !(await assertFacilityAccess(user, workOrder.facilityId))) {
                res.status(403).json({ success: false, error: 'No access to this facility' });
                return;
            }

            // Upload via StorageService (S3 or local)
            const storageKey = await storageService.upload(
                user.companyId,
                'documents',
                file.originalname,
                file.buffer,
                file.mimetype
            );

            const document = await db.document.create({
                data: {
                    workOrderId,
                    fileName: file.originalname,
                    filePath: storageKey,
                    fileType: file.mimetype,
                    fileSize: file.size,
                    category: 'GENERAL',
                    uploadedById: user.id,
                    companyId: user.companyId
                }
            });

            res.status(201).json({ success: true, data: document });
        } catch (error) {
            logger.error('Upload error', { error, userId: req.user?.id, path: req.path, method: req.method });
            res.status(500).json({ success: false, error: 'Failed to upload file' });
        }
    }
);

// Get document by ID (view/preview)
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const db = getTenantPrisma(req.user!.companyId);

        const document = await db.document.findFirst({
            where: { id },
            include: DOC_FACILITY_INCLUDE
        });

        if (!document) {
            res.status(404).json({ success: false, error: 'Document not found' });
            return;
        }

        // H2 fix — facility isolation: resolve the document's facility and verify
        // non-admin access before issuing a signed URL.
        const facilityId = resolveDocumentFacilityId(document);
        const isAdmin = req.user!.role === UserRole.SUPER_ADMIN || req.user!.role === UserRole.ADMIN;
        if (!isAdmin && facilityId && !(await assertFacilityAccess(req.user!, facilityId))) {
            res.status(403).json({ success: false, error: 'No access to this document' });
            return;
        }

        // Generate a signed download URL
        const signedUrl = await storageService.getSignedUrl(document.filePath, 300);
        res.redirect(signedUrl);
    } catch (error) {
        logger.error('View error', { error });
        res.status(500).json({ success: false, error: 'Failed to view file' });
    }
});

// Download document
router.get('/:id/download', authenticate, async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const db = getTenantPrisma(req.user!.companyId);

        const document = await db.document.findFirst({
            where: { id },
            include: DOC_FACILITY_INCLUDE
        });

        if (!document) {
            res.status(404).json({ success: false, error: 'Document not found' });
            return;
        }

        // H2 fix — facility isolation: resolve the document's facility and verify
        // non-admin access before issuing a signed download URL.
        const facilityId = resolveDocumentFacilityId(document);
        const isAdmin = req.user!.role === UserRole.SUPER_ADMIN || req.user!.role === UserRole.ADMIN;
        if (!isAdmin && facilityId && !(await assertFacilityAccess(req.user!, facilityId))) {
            res.status(403).json({ success: false, error: 'No access to this document' });
            return;
        }

        // Generate a signed download URL
        const signedUrl = await storageService.getSignedUrl(document.filePath, 600);
        res.redirect(signedUrl);
    } catch (error) {
        logger.error('Download error', { error });
        res.status(500).json({ success: false, error: 'Failed to download file' });
    }
});

// Delete document (own record or admin)
router.delete('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);

        const document = await db.document.findFirst({ where: { id }, include: DOC_FACILITY_INCLUDE });

        if (!document) {
            res.status(404).json({ success: false, error: 'Document not found' });
            return;
        }

        // run-2 #7 — facility isolation on delete, in addition to the ownership check
        const isAdmin = user.role === UserRole.SUPER_ADMIN || user.role === UserRole.ADMIN;
        const docFacilityId = resolveDocumentFacilityId(document);
        if (!isAdmin && docFacilityId && !(await assertFacilityAccess(user, docFacilityId))) {
            res.status(403).json({ success: false, error: 'No access to this document' });
            return;
        }

        // Only uploader or admin can delete
        if (document.uploadedById !== user.id && user.role !== UserRole.ADMIN) {
            res.status(403).json({ success: false, error: 'Cannot delete this document' });
            return;
        }

        // Delete file from storage
        try {
            await storageService.delete(document.filePath);
        } catch (storageErr) {
            logger.warn('Failed to delete file from storage', { key: document.filePath, error: storageErr });
        }

        await db.document.delete({ where: { id } });
        res.json({ success: true, message: 'Document deleted' });
    } catch (error) {
        logger.error('Delete error', { error });
        res.status(500).json({ success: false, error: 'Failed to delete document' });
    }
});

export default router;
