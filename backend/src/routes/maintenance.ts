import { Router, Request, Response } from 'express';
import { body, validationResult } from 'express-validator';
import multer from 'multer';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, validateMaintenanceCreate, validateMaintenanceReview, validateMaintenanceUpdate } from '../middleware';
import { requireRole } from '../middleware/requireRole';
import { assertFacilityAccess } from '../middleware/facilityAccess';
import { UserRole, MaintenanceStatus } from '@prisma/client';
import logger from '../config/logger';
import {
    createMaintenanceRecord,
    updateMaintenanceRecord,
    reviewMaintenanceRecord,
    deleteMaintenanceRecord
} from '../services/maintenanceService';
import { BusinessRuleError, OptimisticLockError } from '../services/workOrderService';
import { photoService } from '../services/photoService';

const router = Router();

// Multer config for photo uploads
const photoUpload = multer({
    storage: multer.memoryStorage(),
    fileFilter: (_req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
        const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
        if (allowedTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error('Invalid file type. Allowed: JPEG, PNG, WebP'));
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
            page = 1,
            limit = 20
        } = req.query;

        const whereClause: any = {};

        if (partId) whereClause.partId = partId as string;
        if (performedById) whereClause.performedById = performedById as string;

        if (facilityId) {
            whereClause.part = {
                ...whereClause.part,
                system: { facilityId: facilityId as string }
            };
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
                nextMaintenanceDate: { lt: new Date() }
            };
        }

        if (fromDate || toDate) {
            const performedDateFilter: any = {};

            if (fromDate) {
                const parsedFrom = new Date(fromDate as string);
                if (Number.isNaN(parsedFrom.getTime())) {
                    res.status(400).json({ success: false, error: 'Invalid fromDate' });
                    return;
                }
                performedDateFilter.gte = parsedFrom;
            }

            if (toDate) {
                const parsedTo = new Date(toDate as string);
                if (Number.isNaN(parsedTo.getTime())) {
                    res.status(400).json({ success: false, error: 'Invalid toDate' });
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
                { performedBy: { name: { contains: searchTerm, mode: 'insensitive' } } },
                { part: { name: { contains: searchTerm, mode: 'insensitive' } } },
                { part: { system: { name: { contains: searchTerm, mode: 'insensitive' } } } },
                { part: { system: { facility: { name: { contains: searchTerm, mode: 'insensitive' } } } } }
            ];
        }

        // Personnel only see records for assigned parts
        if (user.role === UserRole.TECHNICIAN) {
            whereClause.part = {
                ...whereClause.part,
                assignments: { some: { userId: user.id } }
            };
        } else if (user.role === UserRole.VIEWER || user.role === UserRole.REQUESTER) {
            // run-3 #6 — scope VIEWER/REQUESTER to maintenance records in their assigned
            // facilities (resolved via part → system → facility), mirroring the work
            // order list. They have facility (not part-level) assignments.
            whereClause.part = {
                ...whereClause.part,
                system: {
                    ...((whereClause.part && whereClause.part.system) || {}),
                    facility: { assignments: { some: { userId: user.id } } }
                }
            };
        }

        const skip = (Number(page) - 1) * Number(limit);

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
                    performedBy: { select: { id: true, name: true, rank: true } },
                    approvedBy: { select: { id: true, name: true } },
                    documents: true,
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
            data: records,
            pagination: {
                page: Number(page),
                limit: Number(limit),
                total,
                pages: Math.ceil(total / Number(limit))
            }
        });
    } catch (error) {
        logger.error('Error fetching maintenance records', { error });
        res.status(500).json({ success: false, error: 'Failed to fetch maintenance records' });
    }
});

// Get single maintenance record
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);

        const record = await db.maintenanceRecord.findFirst({
            where: {
                id: req.params.id},
            include: {
                part: {
                    include: {
                        system: { include: { facility: true } }
                    }
                },
                maintenanceType: true,
                performedBy: { select: { id: true, name: true, rank: true, email: true } },
                approvedBy: { select: { id: true, name: true } },
                documents: true,
                photos: true
            }
        });

        if (!record) {
            res.status(404).json({ success: false, error: 'Maintenance record not found' });
            return;
        }

        // SB (V7.5 run-2) — facility isolation: a maintenance record belongs to a
        // facility via part → system → facility. Non-admins may only read records in
        // a facility they are assigned to.
        const isAdmin = user.role === UserRole.SUPER_ADMIN || user.role === UserRole.ADMIN;
        const recordFacilityId = record.part?.system?.facilityId ?? null;
        if (!isAdmin && recordFacilityId && !(await assertFacilityAccess(user, recordFacilityId))) {
            res.status(403).json({ success: false, error: 'No access to this maintenance record' });
            return;
        }

        res.json({ success: true, data: record });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch maintenance record' });
    }
});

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
            res.status(201).json({ success: true, data: record });
        } catch (error) {
            if (error instanceof BusinessRuleError) {
                const msg = error.message;
                if (msg.includes('not found')) {
                    res.status(404).json({ success: false, error: msg });
                } else if (msg.includes('No access')) {
                    res.status(403).json({ success: false, error: msg });
                } else {
                    res.status(400).json({ success: false, error: msg });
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
        res.json({ success: true, data: updated });
    } catch (error) {
        if (error instanceof BusinessRuleError) {
            const msg = error.message;
            if (msg.includes('not found')) {
                res.status(404).json({ success: false, error: msg });
            } else if (msg.includes('Cannot edit') || msg.includes('No access')) {
                res.status(403).json({ success: false, error: msg });
            } else {
                res.status(400).json({ success: false, error: msg });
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
            res.json({ success: true, data: record });
        } catch (error) {
            if (error instanceof BusinessRuleError) {
                const msg = error.message;
                if (msg.includes('not found')) {
                    res.status(404).json({ success: false, error: msg });
                } else if (msg.includes('No approval') || msg.includes('already')) {
                    res.status(403).json({ success: false, error: msg });
                } else {
                    res.status(400).json({ success: false, error: msg });
                }
                return;
            }
            if (error instanceof OptimisticLockError) {
                res.status(409).json({ success: false, error: error.message });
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
                res.status(404).json({ success: false, error: msg });
            } else {
                res.status(403).json({ success: false, error: msg });
            }
            return;
        }
        res.status(500).json({ success: false, error: 'Failed to delete maintenance record' });
    }
});

// ============================================
// PHOTO UPLOAD — Max 5 photos per maintenance record
// ============================================

// Get photos for a maintenance record
router.get('/:id/photos', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const { id } = req.params;

        const photos = await db.photo.findMany({
            where: { maintenanceRecordId: id, companyId: req.user!.companyId },
            orderBy: { createdAt: 'asc' }
        });

        res.json({ success: true, data: photos });
    } catch (error) {
        logger.error('Get photos error', { error });
        res.status(500).json({ success: false, error: 'Failed to load photos' });
    }
});

// Upload photos (max 5 total per record)
router.post('/:id/photos', 
    authenticate,
    photoUpload.array('photos', 5), // Max 5 files at once
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const { id } = req.params;
            const files = req.files as Express.Multer.File[];

            if (!files || files.length === 0) {
                res.status(400).json({ success: false, error: 'No files uploaded' });
                return;
            }

            // Check existing photo count
            const existingCount = await db.photo.count({
                where: { maintenanceRecordId: id, companyId: req.user!.companyId }
            });

            if (existingCount + files.length > 5) {
                res.status(400).json({ 
                    success: false, 
                    error: `Maximum 5 photos allowed. You already have ${existingCount}.`,
                    code: 'MAX_PHOTOS_EXCEEDED'
                });
                return;
            }

            // Process and save each photo
            const savedPhotos = [];
            for (const file of files) {
                const processed = await photoService.processImage(file.buffer, file.originalname);
                
                const photo = await db.photo.create({
                    data: {
                        fileName: processed.fileName,
                        filePath: processed.filePath,
                        maintenanceRecordId: id,
                        companyId: req.user!.companyId
                    }
                });

                savedPhotos.push({
                    ...photo,
                    compression: photoService.getCompressionRatio(
                        processed.originalSize, 
                        processed.processedSize
                    )
                });
            }

            logger.info('Photos uploaded', { 
                maintenanceId: id, 
                count: files.length,
                userId: req.user!.id 
            });

            res.status(201).json({ 
                success: true, 
                data: savedPhotos,
                message: `${files.length} photos uploaded successfully`
            });
        } catch (error: any) {
            logger.error('Photo upload error', { error });
            res.status(500).json({ 
                success: false, 
                error: error.message || 'Failed to upload photos' 
            });
        }
    }
);

// Delete a photo
router.delete('/:id/photos/:photoId', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const { id, photoId } = req.params;

        const photo = await db.photo.findFirst({
            where: { 
                id: photoId, 
                maintenanceRecordId: id,
                companyId: req.user!.companyId 
            }
        });

        if (!photo) {
            res.status(404).json({ success: false, error: 'Photo not found' });
            return;
        }

        // Delete file from storage
        await photoService.deletePhoto(photo.filePath);

        // Delete from database
        await db.photo.delete({ where: { id: photoId } });

        logger.info('Photo deleted', { photoId, maintenanceId: id });
        res.json({ success: true, message: 'Photo deleted' });
    } catch (error) {
        logger.error('Photo delete error', { error });
        res.status(500).json({ success: false, error: 'Failed to delete photo' });
    }
});

// Update photo caption
router.patch('/:id/photos/:photoId', 
    authenticate,
    body('caption').isString().trim().isLength({ max: 200 }),
    async (req: Request, res: Response) => {
        try {
            const errors = validationResult(req);
            if (!errors.isEmpty()) {
                res.status(400).json({ success: false, error: 'Invalid caption' });
                return;
            }

            const db = getTenantPrisma(req.user!.companyId);
            const { id, photoId } = req.params;
            const { caption } = req.body;

            const photo = await db.photo.update({
                where: { 
                    id: photoId,
                    maintenanceRecordId: id,
                    companyId: req.user!.companyId
                },
                data: { caption }
            });

            res.json({ success: true, data: photo });
        } catch (error) {
            logger.error('Photo caption update error', { error });
            res.status(500).json({ success: false, error: 'Failed to update caption' });
        }
    }
);

export default router;
