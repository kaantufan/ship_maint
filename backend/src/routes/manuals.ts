import { Router, Request, Response } from 'express';
import { getTenantPrisma } from '../config/tenantPrisma';
import { prisma } from '../config/database';
import {authenticate, requireRole, checkFacilityAccess} from '../middleware';
import { DocumentCategory } from '@prisma/client';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import logger from '../config/logger';
import { documentQueue } from '../queues';

// Multer config for manual uploads
const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
        const dir = path.join(__dirname, '../../uploads/manuals');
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
    limits: { fileSize: 50 * 1024 * 1024 },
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


// Helper — verify user has access to a specific facility (used for routes that fetch by doc id)
async function userCanAccessFacility(userId: string, companyId: string, role: string, facilityId: string | null): Promise<boolean> {
    // Org-wide docs (no facility) accessible to all authenticated users in the tenant
    if (!facilityId) return true;
    // Admins (SUPER_ADMIN, ADMIN) — all facilities in their company
    if (role === 'SUPER_ADMIN' || role === 'ADMIN') return true;
    // Non-admin — must be in facility_assignments
    const { prisma } = await import('../config/database');
    const assignment = await prisma.facilityAssignment.findUnique({
        where: { userId_facilityId: { userId, facilityId } }
    });
    return !!assignment;
}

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
        const isAdmin = req.user!.role === 'SUPER_ADMIN' || req.user!.role === 'ADMIN';
        if (facilityId) {
            where.facilityId = facilityId as string;
        } else if (!isAdmin) {
            const assigned = await prisma.facilityAssignment.findMany({
                where: { userId: req.user!.id },
                select: { facilityId: true }
            });
            const ids = assigned.map((a) => a.facilityId);
            andConds.push({ OR: [{ facilityId: { in: ids } }, { facilityId: null }] });
        }

        if (andConds.length) where.AND = andConds;

        const documents = await db.document.findMany({
            where,
            include: {
                uploadedBy: { select: { id: true, name: true } },
                facility: { select: { id: true, name: true } },
                system: { select: { id: true, name: true } },
                part: { select: { id: true, name: true } }
            },
            orderBy: { createdAt: 'desc' }
        });

        res.json({ success: true, data: documents });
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
                system: { select: { id: true, name: true } },
                part: { select: { id: true, name: true } }
            }
        });
        if (!doc) {
            res.status(404).json({ success: false, error: 'Document not found' });
            return;
        }
        if (!(await userCanAccessFacility(req.user!.id, req.user!.companyId, req.user!.role, doc.facilityId))) {
            res.status(403).json({ success: false, error: 'No access to this document' });
            return;
        }
        res.json({ success: true, data: doc });
    } catch (error) {
        res.status(500).json({ success: false, error: 'Failed to fetch document' });
    }
});

// Upload a manual/document
router.post('/', authenticate, upload.single('file'),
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
            if (!(await userCanAccessFacility(req.user!.id, req.user!.companyId, req.user!.role, facilityId || null))) {
                await cleanupUpload();
                res.status(403).json({ success: false, error: 'No access to this facility' });
                return;
            }

            if (!title || !category) {
                await cleanupUpload();
                res.status(400).json({ success: false, error: 'Title and category are required' });
                return;
            }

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
                if (documentQueue) {
                    await documentQueue.add('process-document', {
                        documentId: doc.id,
                        companyId: req.user!.companyId,
                        facilityId: doc.facilityId || undefined,
                        filePath: doc.filePath,
                        fileType: doc.fileType,
                        fileName: doc.fileName,
                        uploadedById: req.user!.id,
                        category: doc.category}, {
                        jobId: `doc-${doc.id}`,
                        attempts: 3,
                        backoff: { type: 'exponential', delay: 5000 }});
                    logger.info('Document processing job queued', { documentId: doc.id });
                } else {
                    logger.warn('Document queue not initialized — skipping RAG pipeline', { documentId: doc.id });
                }
            } catch (queueErr) {
                logger.error('Failed to enqueue document processing job', { documentId: doc.id, error: queueErr });
            }

            res.status(201).json({ success: true, data: doc });
        } catch (error) {
            // If the upload failed before the DB row was created, remove the orphaned file.
            if (!docCreated) await cleanupUpload();
            logger.error('Manual upload error', { error });
            res.status(500).json({ success: false, error: 'Failed to upload document' });
        }
    }
);

// Update document metadata
router.put('/:id', authenticate, checkFacilityAccess,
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

            // M2 fix — verify the requester can access the document's CURRENT facility,
            // and allow only admins to move a document to a DIFFERENT facility.
            // (checkFacilityAccess already validated access to the target facilityId in
            // the body; this closes the gap on the document's existing facility.)
            if (!(await userCanAccessFacility(req.user!.id, req.user!.companyId, req.user!.role, existing.facilityId))) {
                res.status(403).json({ success: false, error: 'No access to this document' });
                return;
            }
            const isAdmin = req.user!.role === 'SUPER_ADMIN' || req.user!.role === 'ADMIN';
            const targetFacilityId = req.body.facilityId;
            if (targetFacilityId !== undefined && targetFacilityId !== existing.facilityId) {
                if (!isAdmin) {
                    res.status(403).json({ success: false, error: 'Only admins can move documents between facilities' });
                    return;
                }
                if (targetFacilityId && !(await userCanAccessFacility(req.user!.id, req.user!.companyId, req.user!.role, targetFacilityId))) {
                    res.status(403).json({ success: false, error: 'No access to the target facility' });
                    return;
                }
            }

            const { title, description, category, facilityId, systemId, partId } = req.body;
            const doc = await db.document.update({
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
            res.json({ success: true, data: doc });
        } catch (error) {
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
                const absolutePath = path.isAbsolute(existing.filePath)
                    ? existing.filePath
                    : path.join(__dirname, '../../', existing.filePath);
                if (fs.existsSync(absolutePath)) {
                    fs.unlinkSync(absolutePath);
                }
            }

            await db.document.delete({ where: { id: req.params.id } });
            res.json({ success: true, message: 'Document deleted' });
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to delete document' });
        }
    }
);

// Download document
router.get('/:id/download', authenticate, async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const doc = await db.document.findFirst({
            where: { id: req.params.id }
        });
        if (!doc) {
            res.status(404).json({ success: false, error: 'Document not found' });
            return;
        }
        if (!(await userCanAccessFacility(req.user!.id, req.user!.companyId, req.user!.role, doc.facilityId))) {
            res.status(403).json({ success: false, error: 'No access to this document' });
            return;
        }
        // Resolve relative path to absolute for download
        const absolutePath = path.isAbsolute(doc.filePath)
            ? doc.filePath
            : path.join(__dirname, '../../', doc.filePath);
        if (!fs.existsSync(absolutePath)) {
            res.status(404).json({ success: false, error: 'File not found on server' });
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
                res.status(500).json({ success: false, error: 'Failed to download document' });
            }
        });
    } catch (error) {
        if (!res.headersSent) {
            res.status(500).json({ success: false, error: 'Failed to download document' });
        }
    }
});

export default router;
