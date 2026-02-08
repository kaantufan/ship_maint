import { Router, Request, Response } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { v4 as uuidv4 } from 'uuid';
import { prisma } from '../config/database';
import { authenticate } from '../middleware/auth';
import { UserRole } from '@prisma/client';

const router = Router();

// Ensure uploads directory exists
const uploadsDir = path.join(process.cwd(), 'uploads');
if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
}

// Configure multer storage
const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
        cb(null, uploadsDir);
    },
    filename: (_req, file, cb) => {
        const uniqueName = `${uuidv4()}${path.extname(file.originalname)}`;
        cb(null, uniqueName);
    }
});

// File filter - only allow specific file types
const fileFilter = (_req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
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
};

const upload = multer({
    storage,
    fileFilter,
    limits: {
        fileSize: 10 * 1024 * 1024 // 10MB max
    }
});

// Upload document for a maintenance record
router.post(
    '/upload/:maintenanceRecordId',
    authenticate,
    upload.single('file'),
    async (req: Request, res: Response) => {
        try {
            const { maintenanceRecordId } = req.params;
            const file = req.file;
            const user = req.user!;

            if (!file) {
                res.status(400).json({ success: false, error: 'No file uploaded' });
                return;
            }

            // Verify maintenance record exists
            const record = await prisma.maintenanceRecord.findUnique({
                where: { id: maintenanceRecordId },
                include: {
                    part: {
                        include: {
                            machine: {
                                include: {
                                    system: {
                                        include: { vessel: true }
                                    }
                                }
                            }
                        }
                    }
                }
            });

            if (!record) {
                fs.unlinkSync(file.path);
                res.status(404).json({ success: false, error: 'Maintenance record not found' });
                return;
            }

            // Check company access
            if (record.part.machine.system.vessel.companyId !== user.companyId) {
                fs.unlinkSync(file.path);
                res.status(403).json({ success: false, error: 'No access to this record' });
                return;
            }

            // Create document record
            const document = await prisma.document.create({
                data: {
                    maintenanceRecordId,
                    fileName: file.originalname,
                    filePath: file.filename,
                    fileType: file.mimetype,
                    fileSize: file.size
                }
            });

            res.status(201).json({
                success: true,
                data: document
            });
        } catch (error) {
            console.error('Upload error:', error);
            res.status(500).json({ success: false, error: 'Failed to upload file' });
        }
    }
);

// Get document by ID (view/preview)
router.get('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const { id } = req.params;

        const document = await prisma.document.findUnique({
            where: { id },
            include: {
                maintenanceRecord: {
                    include: {
                        part: {
                            include: {
                                machine: {
                                    include: {
                                        system: {
                                            include: { vessel: true }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });

        if (!document) {
            res.status(404).json({ success: false, error: 'Document not found' });
            return;
        }

        // Check company access
        if (document.maintenanceRecord.part.machine.system.vessel.companyId !== req.user!.companyId) {
            res.status(403).json({ success: false, error: 'No access to this document' });
            return;
        }

        const filePath = path.join(uploadsDir, document.filePath);

        if (!fs.existsSync(filePath)) {
            res.status(404).json({ success: false, error: 'File not found on disk' });
            return;
        }

        res.setHeader('Content-Type', document.fileType);
        res.setHeader('Content-Disposition', `inline; filename="${document.fileName}"`);
        res.sendFile(filePath);
    } catch (error) {
        console.error('View error:', error);
        res.status(500).json({ success: false, error: 'Failed to view file' });
    }
});

// Download document
router.get('/:id/download', authenticate, async (req: Request, res: Response) => {
    try {
        const { id } = req.params;

        const document = await prisma.document.findUnique({
            where: { id },
            include: {
                maintenanceRecord: {
                    include: {
                        part: {
                            include: {
                                machine: {
                                    include: {
                                        system: {
                                            include: { vessel: true }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });

        if (!document) {
            res.status(404).json({ success: false, error: 'Document not found' });
            return;
        }

        if (document.maintenanceRecord.part.machine.system.vessel.companyId !== req.user!.companyId) {
            res.status(403).json({ success: false, error: 'No access to this document' });
            return;
        }

        const filePath = path.join(uploadsDir, document.filePath);

        if (!fs.existsSync(filePath)) {
            res.status(404).json({ success: false, error: 'File not found on disk' });
            return;
        }

        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${document.fileName}"`);
        res.sendFile(filePath);
    } catch (error) {
        console.error('Download error:', error);
        res.status(500).json({ success: false, error: 'Failed to download file' });
    }
});

// Delete document (own record or admin)
router.delete('/:id', authenticate, async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const user = req.user!;

        const document = await prisma.document.findUnique({
            where: { id },
            include: {
                maintenanceRecord: {
                    include: {
                        part: {
                            include: {
                                machine: {
                                    include: {
                                        system: {
                                            include: { vessel: true }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });

        if (!document) {
            res.status(404).json({ success: false, error: 'Document not found' });
            return;
        }

        if (document.maintenanceRecord.part.machine.system.vessel.companyId !== user.companyId) {
            res.status(403).json({ success: false, error: 'No access to this document' });
            return;
        }

        // Only record owner or admin can delete
        if (document.maintenanceRecord.performedById !== user.id && user.role !== UserRole.SYSTEM_ADMIN) {
            res.status(403).json({ success: false, error: 'Cannot delete this document' });
            return;
        }

        // Delete file from disk
        const filePath = path.join(uploadsDir, document.filePath);
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }

        // Delete database record
        await prisma.document.delete({
            where: { id }
        });

        res.json({ success: true, message: 'Document deleted' });
    } catch (error) {
        console.error('Delete error:', error);
        res.status(500).json({ success: false, error: 'Failed to delete document' });
    }
});

export default router;
