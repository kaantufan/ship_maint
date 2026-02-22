import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

// ─── Module mocks (must be before imports of modules under test) ────────────

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn(),
}));

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('../middleware', () => ({
    authenticate: vi.fn((_req: any, _res: any, next: any) => next()),
    authorize: vi.fn(() => (_req: any, _res: any, next: any) => next()),
}));

vi.mock('../middleware/auth', () => ({
    authenticate: vi.fn((_req: any, _res: any, next: any) => next()),
}));

vi.mock('express-validator', () => ({
    validationResult: vi.fn(() => ({
        isEmpty: () => true,
        array: () => [],
    })),
}));

vi.mock('@prisma/client', () => ({
    UserRole: {
        SYSTEM_ADMIN: 'SYSTEM_ADMIN',
        PERSONNEL: 'PERSONNEL',
    },
    DocumentCategory: {
        MAINTENANCE_RECORD: 'MAINTENANCE_RECORD',
        MANUAL: 'MANUAL',
        CERTIFICATE: 'CERTIFICATE',
        REPORT: 'REPORT',
        OTHER: 'OTHER',
    },
}));

vi.mock('../services/storageService', () => ({
    getStorageService: vi.fn().mockReturnValue({
        upload: vi.fn().mockResolvedValue('tenant/documents/abc-123.pdf'),
        delete: vi.fn().mockResolvedValue(undefined),
        getSignedUrl: vi.fn().mockResolvedValue('https://signed-url.com/file'),
    }),
    LocalStorageService: vi.fn(),
}));

vi.mock('../config/database', () => {
    const mockDeviceSession = {
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn().mockResolvedValue(null),
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({}),
        update: vi.fn().mockResolvedValue({}),
        delete: vi.fn().mockResolvedValue({}),
    };
    const mockRefreshToken = {
        findUnique: vi.fn().mockResolvedValue(null),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    };
    const mockUser = {
        findUnique: vi.fn().mockResolvedValue(null),
    };
    return {
        prisma: {
            deviceSession: mockDeviceSession,
            refreshToken: mockRefreshToken,
            user: mockUser,
        },
    };
});

vi.mock('../services/emailService', () => ({
    sendDeviceDeletionConfirmation: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('multer', () => {
    const multerMock: any = () => ({
        single: () => (_req: any, _res: any, next: any) => next(),
    });
    multerMock.memoryStorage = vi.fn().mockReturnValue({});
    multerMock.diskStorage = vi.fn().mockReturnValue({});
    return { default: multerMock };
});

vi.mock('fs', () => ({
    default: {
        existsSync: vi.fn().mockReturnValue(true),
        mkdirSync: vi.fn(),
        unlinkSync: vi.fn(),
    },
    existsSync: vi.fn().mockReturnValue(true),
    mkdirSync: vi.fn(),
    unlinkSync: vi.fn(),
}));

// ─── Now import modules under test ──────────────────────────────────────────

import { getTenantPrisma } from '../config/tenantPrisma';
import { prisma } from '../config/database';
import { sendDeviceDeletionConfirmation } from '../services/emailService';

import documentsRouter from './documents';
import manualsRouter from './manuals';
import certificatesRouter from './certificates';
import surveysRouter from './surveys';
import devicesRouter from './devices';

// ─── Utility to extract the final route handler from Express Router stack ───

function getRouteHandler(router: any, method: string, path: string) {
    for (const layer of router.stack) {
        if (layer.route && layer.route.path === path && layer.route.methods[method]) {
            const stack = layer.route.stack;
            return stack[stack.length - 1].handle;
        }
    }
    throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
}

// ─── Build a mock tenant prisma with certificate / survey / document models ─

function buildTenantPrisma() {
    return {
        document: {
            findMany: vi.fn().mockResolvedValue([]),
            findFirst: vi.fn().mockResolvedValue(null),
            findUnique: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({}),
            update: vi.fn().mockResolvedValue({}),
            delete: vi.fn().mockResolvedValue({}),
            count: vi.fn().mockResolvedValue(0),
        },
        maintenanceRecord: {
            findFirst: vi.fn().mockResolvedValue(null),
        },
        certificate: {
            findMany: vi.fn().mockResolvedValue([]),
            findFirst: vi.fn().mockResolvedValue(null),
            findUnique: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({}),
            update: vi.fn().mockResolvedValue({}),
            delete: vi.fn().mockResolvedValue({}),
            count: vi.fn().mockResolvedValue(0),
        },
        survey: {
            findMany: vi.fn().mockResolvedValue([]),
            findFirst: vi.fn().mockResolvedValue(null),
            findUnique: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({}),
            update: vi.fn().mockResolvedValue({}),
            delete: vi.fn().mockResolvedValue({}),
            count: vi.fn().mockResolvedValue(0),
        },
        facility: {
            findUnique: vi.fn().mockResolvedValue(null),
        },
        $transaction: vi.fn().mockImplementation((arr: any) => Promise.all(arr)),
    };
}

// ─── Shared setup ───────────────────────────────────────────────────────────

let mockDb: ReturnType<typeof buildTenantPrisma>;

beforeEach(() => {
    vi.clearAllMocks();
    mockDb = buildTenantPrisma();
    (getTenantPrisma as any).mockReturnValue(mockDb);
});

// ═══════════════════════════════════════════════════════════════════════════
// DOCUMENTS ROUTE TESTS (documents.ts — upload-centric file management)
// ═══════════════════════════════════════════════════════════════════════════

describe('Documents Routes', () => {
    // ── POST /upload/:maintenanceRecordId ─────────────────────────────
    describe('POST /upload/:maintenanceRecordId', () => {
        const handler = getRouteHandler(documentsRouter, 'post', '/upload/:maintenanceRecordId');

        it('uploads a document for a valid maintenance record', async () => {
            const record = { id: 'mr-1', companyId: 'company-1' };
            mockDb.maintenanceRecord.findFirst.mockResolvedValue(record);
            const createdDoc = {
                id: 'doc-1',
                maintenanceRecordId: 'mr-1',
                fileName: 'report.pdf',
                filePath: 'tenant/documents/abc-123.pdf',
                fileType: 'application/pdf',
                fileSize: 1024,
                category: 'MAINTENANCE_RECORD',
                uploadedById: 'user-1',
                companyId: 'company-1',
            };
            mockDb.document.create.mockResolvedValue(createdDoc);

            const req = createMockReq({
                user: createMockUser(),
                params: { maintenanceRecordId: 'mr-1' },
            } as any);
            (req as any).file = {
                originalname: 'report.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('pdf data'),
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.id).toBe('doc-1');
            expect(mockDb.document.create).toHaveBeenCalled();
        });

        it('returns 400 when no file is uploaded', async () => {
            const req = createMockReq({
                user: createMockUser(),
                params: { maintenanceRecordId: 'mr-1' },
            } as any);
            // No req.file set
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('No file uploaded');
        });

        it('returns 404 when maintenance record not found', async () => {
            mockDb.maintenanceRecord.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { maintenanceRecordId: 'nonexistent' },
            } as any);
            (req as any).file = {
                originalname: 'report.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('pdf data'),
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Maintenance record not found');
        });

        it('returns 500 on internal error during upload', async () => {
            mockDb.maintenanceRecord.findFirst.mockResolvedValue({ id: 'mr-1' });
            mockDb.document.create.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { maintenanceRecordId: 'mr-1' },
            } as any);
            (req as any).file = {
                originalname: 'report.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('data'),
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to upload file');
        });
    });

    // ── GET /:id (view/preview) ──────────────────────────────────────
    describe('GET /:id', () => {
        const handler = getRouteHandler(documentsRouter, 'get', '/:id');

        it('redirects to signed URL for existing document', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1',
                filePath: 'tenant/documents/abc.pdf',
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'doc-1' },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(302);
            expect(res.redirectUrl).toBe('https://signed-url.com/file');
        });

        it('returns 404 when document not found', async () => {
            mockDb.document.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Document not found');
        });

        it('returns 500 on internal error', async () => {
            mockDb.document.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'doc-1' },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to view file');
        });
    });

    // ── DELETE /:id ──────────────────────────────────────────────────
    describe('DELETE /:id', () => {
        const handler = getRouteHandler(documentsRouter, 'delete', '/:id');

        it('deletes a document when user is the uploader', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1',
                uploadedById: 'user-1',
                filePath: 'tenant/documents/abc.pdf',
            });

            const req = createMockReq({
                user: createMockUser({ id: 'user-1' }),
                params: { id: 'doc-1' },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Document deleted');
            expect(mockDb.document.delete).toHaveBeenCalledWith({ where: { id: 'doc-1' } });
        });

        it('deletes a document when user is admin (not uploader)', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1',
                uploadedById: 'other-user',
                filePath: 'tenant/documents/abc.pdf',
            });

            const req = createMockReq({
                user: createMockUser({ id: 'admin-1', role: 'SYSTEM_ADMIN' as any }),
                params: { id: 'doc-1' },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Document deleted');
        });

        it('returns 403 when non-uploader non-admin tries to delete', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1',
                uploadedById: 'other-user',
                filePath: 'tenant/documents/abc.pdf',
            });

            const req = createMockReq({
                user: createMockUser({ id: 'user-3', role: 'PERSONNEL' as any }),
                params: { id: 'doc-1' },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body.error).toBe('Cannot delete this document');
        });

        it('returns 404 when document to delete not found', async () => {
            mockDb.document.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Document not found');
        });

        it('returns 500 on internal error during delete', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1',
                uploadedById: 'user-1',
                filePath: 'tenant/documents/abc.pdf',
            });
            mockDb.document.delete.mockRejectedValue(new Error('DB failure'));

            const req = createMockReq({
                user: createMockUser({ id: 'user-1' }),
                params: { id: 'doc-1' },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to delete document');
        });
    });

    // ── GET /:id/download ────────────────────────────────────────────
    describe('GET /:id/download', () => {
        const handler = getRouteHandler(documentsRouter, 'get', '/:id/download');

        it('redirects to signed URL for download', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1',
                filePath: 'tenant/documents/abc.pdf',
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'doc-1' },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(302);
            expect(res.redirectUrl).toBe('https://signed-url.com/file');
        });

        it('returns 404 when document not found for download', async () => {
            mockDb.document.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Document not found');
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// MANUALS ROUTE TESTS (manuals.ts — document/manual CRUD)
// ═══════════════════════════════════════════════════════════════════════════

describe('Manuals Routes', () => {
    // ── GET / ────────────────────────────────────────────────────────
    describe('GET /', () => {
        const handler = getRouteHandler(manualsRouter, 'get', '/');

        it('returns all documents/manuals', async () => {
            const docs = [
                { id: 'doc-1', title: 'Engine Manual', category: 'MANUAL' },
                { id: 'doc-2', title: 'Safety Report', category: 'REPORT' },
            ];
            mockDb.document.findMany.mockResolvedValue(docs);

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(2);
        });

        it('applies filters from query params', async () => {
            mockDb.document.findMany.mockResolvedValue([]);

            const req = createMockReq({
                user: createMockUser(),
                params: {},
                query: { category: 'MANUAL', facilityId: 'f1' },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(mockDb.document.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        category: 'MANUAL',
                        facilityId: 'f1',
                    }),
                })
            );
        });

        it('returns 500 on error', async () => {
            mockDb.document.findMany.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to fetch documents');
        });
    });

    // ── GET /:id ─────────────────────────────────────────────────────
    describe('GET /:id', () => {
        const handler = getRouteHandler(manualsRouter, 'get', '/:id');

        it('returns a single document by id', async () => {
            const doc = { id: 'doc-1', title: 'Engine Manual', category: 'MANUAL' };
            mockDb.document.findFirst.mockResolvedValue(doc);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'doc-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.id).toBe('doc-1');
        });

        it('returns 404 when document not found', async () => {
            mockDb.document.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Document not found');
        });
    });

    // ── POST / ───────────────────────────────────────────────────────
    describe('POST /', () => {
        const handler = getRouteHandler(manualsRouter, 'post', '/');

        it('creates a new manual/document successfully', async () => {
            const createdDoc = {
                id: 'doc-new',
                title: 'New Manual',
                category: 'MANUAL',
                fileName: 'manual.pdf',
            };
            mockDb.document.create.mockResolvedValue(createdDoc);

            const req = createMockReq({
                user: createMockUser(),
                body: { title: 'New Manual', category: 'MANUAL', description: 'A manual' },
                params: {},
                query: {},
            });
            (req as any).file = {
                originalname: 'manual.pdf',
                mimetype: 'application/pdf',
                size: 2048,
                path: '/uploads/manuals/1234.pdf',
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.title).toBe('New Manual');
        });

        it('returns 400 when no file is provided', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: { title: 'No File Manual', category: 'MANUAL' },
                params: {},
                query: {},
            });
            // No req.file
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('File is required');
        });

        it('returns 400 when title or category is missing', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: { description: 'some description' },
                params: {},
                query: {},
            });
            (req as any).file = {
                originalname: 'manual.pdf',
                mimetype: 'application/pdf',
                size: 2048,
                path: '/uploads/manuals/1234.pdf',
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Title and category are required');
        });

        it('returns 400 when category is invalid', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: { title: 'Doc', category: 'INVALID_CATEGORY' },
                params: {},
                query: {},
            });
            (req as any).file = {
                originalname: 'manual.pdf',
                mimetype: 'application/pdf',
                size: 2048,
                path: '/uploads/manuals/1234.pdf',
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Invalid document category');
        });

        it('returns 500 on creation error', async () => {
            mockDb.document.create.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                body: { title: 'Doc', category: 'MANUAL' },
                params: {},
                query: {},
            });
            (req as any).file = {
                originalname: 'manual.pdf',
                mimetype: 'application/pdf',
                size: 2048,
                path: '/uploads/manuals/1234.pdf',
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to upload document');
        });
    });

    // ── PUT /:id ─────────────────────────────────────────────────────
    describe('PUT /:id', () => {
        const handler = getRouteHandler(manualsRouter, 'put', '/:id');

        it('updates document metadata successfully', async () => {
            mockDb.document.findFirst.mockResolvedValue({ id: 'doc-1', title: 'Old Title' });
            mockDb.document.update.mockResolvedValue({ id: 'doc-1', title: 'Updated Title' });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'doc-1' },
                body: { title: 'Updated Title' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.title).toBe('Updated Title');
        });

        it('returns 404 when document to update not found', async () => {
            mockDb.document.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                body: { title: 'X' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Document not found');
        });
    });

    // ── DELETE /:id ──────────────────────────────────────────────────
    describe('DELETE /:id', () => {
        const handler = getRouteHandler(manualsRouter, 'delete', '/:id');

        it('deletes a document successfully', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1',
                filePath: 'uploads/manuals/1234.pdf',
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'doc-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Document deleted');
            expect(mockDb.document.delete).toHaveBeenCalledWith({ where: { id: 'doc-1' } });
        });

        it('returns 404 when document to delete not found', async () => {
            mockDb.document.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Document not found');
        });

        it('returns 500 on delete error', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1',
                filePath: 'uploads/manuals/1234.pdf',
            });
            mockDb.document.delete.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'doc-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to delete document');
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// CERTIFICATES ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Certificates Routes', () => {
    // ── GET / ────────────────────────────────────────────────────────
    describe('GET /', () => {
        const handler = getRouteHandler(certificatesRouter, 'get', '/');

        it('returns paginated certificates with effectiveStatus', async () => {
            const futureDate = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
            const certs = [
                { id: 'cert-1', name: 'Safety Cert', expiryDate: futureDate, status: 'ACTIVE', facility: { id: 'f1', name: 'Ship A' } },
            ];
            mockDb.certificate.findMany.mockResolvedValue(certs);
            mockDb.certificate.count.mockResolvedValue(1);

            const req = createMockReq({
                user: createMockUser(),
                params: {},
                query: { page: '1', limit: '20' },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(1);
            expect(res.body.data[0].effectiveStatus).toBe('ACTIVE');
            expect(res.body.pagination).toEqual({
                page: 1,
                limit: 20,
                total: 1,
                pages: 1,
            });
        });

        it('returns 500 on error', async () => {
            mockDb.certificate.findMany.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to fetch certificates');
        });
    });

    // ── GET /:id ─────────────────────────────────────────────────────
    describe('GET /:id', () => {
        const handler = getRouteHandler(certificatesRouter, 'get', '/:id');

        it('returns certificate detail with effectiveStatus', async () => {
            const futureDate = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
            mockDb.certificate.findUnique.mockResolvedValue({
                id: 'cert-1',
                name: 'Safety Cert',
                expiryDate: futureDate,
                status: 'ACTIVE',
                facility: { id: 'f1', name: 'Ship A' },
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'cert-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.id).toBe('cert-1');
            expect(res.body.data.effectiveStatus).toBe('ACTIVE');
        });

        it('returns 404 when certificate not found', async () => {
            mockDb.certificate.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Certificate not found');
        });

        it('returns 500 on error', async () => {
            mockDb.certificate.findUnique.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'cert-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to fetch certificate');
        });
    });

    // ── POST / ───────────────────────────────────────────────────────
    describe('POST /', () => {
        const handler = getRouteHandler(certificatesRouter, 'post', '/');

        it('creates a certificate successfully', async () => {
            const futureDate = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
            mockDb.facility.findUnique.mockResolvedValue({ id: 'f1', name: 'Ship A' });
            const created = {
                id: 'cert-new',
                name: 'New Certificate',
                expiryDate: futureDate,
                status: 'ACTIVE',
                facility: { id: 'f1', name: 'Ship A' },
            };
            mockDb.certificate.create.mockResolvedValue(created);

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    name: 'New Certificate',
                    issuedBy: 'DNV',
                    issuedDate: '2025-01-01',
                    expiryDate: futureDate.toISOString(),
                    facilityId: 'f1',
                    category: 'statutory',
                },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.name).toBe('New Certificate');
        });

        it('returns 400 when required fields are missing', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: { name: 'Cert Only' },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('required');
        });

        it('returns 400 when expiryDate is before issuedDate', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: {
                    name: 'Bad Dates',
                    issuedBy: 'DNV',
                    issuedDate: '2025-12-01',
                    expiryDate: '2025-01-01',
                    facilityId: 'f1',
                },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('expiryDate must be after issuedDate');
        });

        it('returns 400 for invalid category', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: {
                    name: 'Cert',
                    issuedBy: 'DNV',
                    issuedDate: '2025-01-01',
                    expiryDate: '2027-01-01',
                    facilityId: 'f1',
                    category: 'INVALID',
                },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Invalid category');
        });

        it('returns 404 when facility not found for certificate', async () => {
            mockDb.facility.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    name: 'Cert',
                    issuedBy: 'DNV',
                    issuedDate: '2025-01-01',
                    expiryDate: '2027-01-01',
                    facilityId: 'nonexistent',
                },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Facility not found');
        });

        it('returns 500 on create error', async () => {
            mockDb.facility.findUnique.mockResolvedValue({ id: 'f1' });
            mockDb.certificate.create.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    name: 'Cert',
                    issuedBy: 'DNV',
                    issuedDate: '2025-01-01',
                    expiryDate: '2027-01-01',
                    facilityId: 'f1',
                },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to create certificate');
        });
    });

    // ── DELETE /:id ──────────────────────────────────────────────────
    describe('DELETE /:id', () => {
        const handler = getRouteHandler(certificatesRouter, 'delete', '/:id');

        it('deletes a certificate successfully', async () => {
            mockDb.certificate.findUnique.mockResolvedValue({ id: 'cert-1', name: 'Old Cert' });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'cert-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Certificate deleted');
            expect(mockDb.certificate.delete).toHaveBeenCalledWith({ where: { id: 'cert-1' } });
        });

        it('returns 404 when certificate to delete not found', async () => {
            mockDb.certificate.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Certificate not found');
        });

        it('returns 500 on delete error', async () => {
            mockDb.certificate.findUnique.mockResolvedValue({ id: 'cert-1' });
            mockDb.certificate.delete.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'cert-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to delete certificate');
        });
    });

    // ── GET /summary ─────────────────────────────────────────────────
    describe('GET /summary', () => {
        const handler = getRouteHandler(certificatesRouter, 'get', '/summary');

        it('returns certificate summary counts', async () => {
            mockDb.certificate.count
                .mockResolvedValueOnce(10)  // total
                .mockResolvedValueOnce(2)   // expired
                .mockResolvedValueOnce(3)   // expiringSoon
                .mockResolvedValueOnce(5);  // active

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.total).toBe(10);
            expect(res.body.data.expired).toBe(2);
            expect(res.body.data.expiringSoon).toBe(3);
            expect(res.body.data.active).toBe(5);
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// SURVEYS ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Surveys Routes', () => {
    // ── GET / ────────────────────────────────────────────────────────
    describe('GET /', () => {
        const handler = getRouteHandler(surveysRouter, 'get', '/');

        it('returns paginated surveys with effectiveStatus', async () => {
            const futureDate = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
            const surveys = [
                { id: 'srv-1', surveyType: 'ANNUAL', dueDate: futureDate, status: 'SCHEDULED', facility: { id: 'f1', name: 'Ship A' } },
            ];
            mockDb.survey.findMany.mockResolvedValue(surveys);
            mockDb.survey.count.mockResolvedValue(1);

            const req = createMockReq({
                user: createMockUser(),
                params: {},
                query: { page: '1', limit: '20' },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(1);
            expect(res.body.data[0].effectiveStatus).toBe('SCHEDULED');
            expect(res.body.pagination.total).toBe(1);
        });

        it('returns 500 on error', async () => {
            mockDb.survey.findMany.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to fetch surveys');
        });
    });

    // ── GET /:id ─────────────────────────────────────────────────────
    describe('GET /:id', () => {
        const handler = getRouteHandler(surveysRouter, 'get', '/:id');

        it('returns survey detail with effectiveStatus', async () => {
            const futureDate = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
            mockDb.survey.findUnique.mockResolvedValue({
                id: 'srv-1',
                surveyType: 'ANNUAL',
                dueDate: futureDate,
                status: 'SCHEDULED',
                facility: { id: 'f1', name: 'Ship A' },
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'srv-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.id).toBe('srv-1');
            expect(res.body.data.effectiveStatus).toBe('SCHEDULED');
        });

        it('returns 404 when survey not found', async () => {
            mockDb.survey.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Survey not found');
        });

        it('returns 500 on error', async () => {
            mockDb.survey.findUnique.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'srv-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to fetch survey');
        });
    });

    // ── POST / ───────────────────────────────────────────────────────
    describe('POST /', () => {
        const handler = getRouteHandler(surveysRouter, 'post', '/');

        it('creates a survey successfully', async () => {
            const futureDate = new Date(Date.now() + 180 * 24 * 60 * 60 * 1000);
            mockDb.facility.findUnique.mockResolvedValue({ id: 'f1', name: 'Ship A' });
            mockDb.survey.create.mockResolvedValue({
                id: 'srv-new',
                surveyType: 'ANNUAL',
                dueDate: futureDate,
                status: 'SCHEDULED',
                facility: { id: 'f1', name: 'Ship A' },
            });

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    surveyType: 'ANNUAL',
                    classSociety: 'DNV',
                    dueDate: futureDate.toISOString(),
                    facilityId: 'f1',
                },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.surveyType).toBe('ANNUAL');
        });

        it('returns 400 when required fields are missing', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: { surveyType: 'ANNUAL' },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toContain('required');
        });

        it('returns 400 for invalid surveyType', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: {
                    surveyType: 'INVALID_TYPE',
                    classSociety: 'DNV',
                    dueDate: '2027-01-01',
                    facilityId: 'f1',
                },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Invalid surveyType');
        });

        it('returns 400 for invalid classSociety', async () => {
            const req = createMockReq({
                user: createMockUser(),
                body: {
                    surveyType: 'ANNUAL',
                    classSociety: 'INVALID_SOCIETY',
                    dueDate: '2027-01-01',
                    facilityId: 'f1',
                },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Invalid classSociety');
        });

        it('returns 404 when facility not found for survey', async () => {
            mockDb.facility.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    surveyType: 'ANNUAL',
                    classSociety: 'DNV',
                    dueDate: '2027-01-01',
                    facilityId: 'nonexistent',
                },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Facility not found');
        });

        it('returns 500 on create error', async () => {
            mockDb.facility.findUnique.mockResolvedValue({ id: 'f1' });
            mockDb.survey.create.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                body: {
                    surveyType: 'ANNUAL',
                    classSociety: 'DNV',
                    dueDate: '2027-01-01',
                    facilityId: 'f1',
                },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to create survey');
        });
    });

    // ── DELETE /:id ──────────────────────────────────────────────────
    describe('DELETE /:id', () => {
        const handler = getRouteHandler(surveysRouter, 'delete', '/:id');

        it('deletes a survey successfully', async () => {
            mockDb.survey.findUnique.mockResolvedValue({ id: 'srv-1', surveyType: 'ANNUAL' });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'srv-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Survey deleted');
            expect(mockDb.survey.delete).toHaveBeenCalledWith({ where: { id: 'srv-1' } });
        });

        it('returns 404 when survey to delete not found', async () => {
            mockDb.survey.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Survey not found');
        });

        it('returns 500 on delete error', async () => {
            mockDb.survey.findUnique.mockResolvedValue({ id: 'srv-1' });
            mockDb.survey.delete.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'srv-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to delete survey');
        });
    });

    // ── GET /summary ─────────────────────────────────────────────────
    describe('GET /summary', () => {
        const handler = getRouteHandler(surveysRouter, 'get', '/summary');

        it('returns survey summary counts', async () => {
            mockDb.survey.count
                .mockResolvedValueOnce(15)  // total
                .mockResolvedValueOnce(3)   // overdue
                .mockResolvedValueOnce(4)   // dueSoon
                .mockResolvedValueOnce(6)   // scheduled
                .mockResolvedValueOnce(2);  // completed

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data.total).toBe(15);
            expect(res.body.data.overdue).toBe(3);
            expect(res.body.data.dueSoon).toBe(4);
            expect(res.body.data.scheduled).toBe(6);
            expect(res.body.data.completed).toBe(2);
        });
    });

    // ── POST /:id/postpone ───────────────────────────────────────────
    describe('POST /:id/postpone', () => {
        const handler = getRouteHandler(surveysRouter, 'post', '/:id/postpone');

        it('postpones a survey successfully', async () => {
            mockDb.survey.findUnique.mockResolvedValue({
                id: 'srv-1',
                notes: 'Original notes',
            });
            mockDb.survey.update.mockResolvedValue({
                id: 'srv-1',
                status: 'POSTPONED',
                dueDate: new Date('2027-06-01'),
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'srv-1' },
                body: { newDueDate: '2027-06-01', reason: 'Delayed parts' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Survey postponed');
        });

        it('returns 400 when newDueDate is missing', async () => {
            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'srv-1' },
                body: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('New due date is required');
        });

        it('returns 404 when survey to postpone not found', async () => {
            mockDb.survey.findUnique.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                body: { newDueDate: '2027-06-01' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Survey not found');
        });
    });
});

// ═══════════════════════════════════════════════════════════════════════════
// DEVICES ROUTE TESTS
// ═══════════════════════════════════════════════════════════════════════════

describe('Devices Routes', () => {
    // ── GET / ────────────────────────────────────────────────────────
    describe('GET /', () => {
        const handler = getRouteHandler(devicesRouter, 'get', '/');

        it('returns active device sessions for the user', async () => {
            const sessions = [
                {
                    id: 'ds-1',
                    deviceName: 'Chrome Windows',
                    deviceType: 'desktop',
                    browser: 'Chrome',
                    os: 'Windows',
                    ipAddress: '192.168.1.1',
                    lastIpAddress: '192.168.1.1',
                    lastActiveAt: new Date(),
                    createdAt: new Date(),
                },
            ];
            (prisma.deviceSession.findMany as any).mockResolvedValue(sessions);

            const req = createMockReq({
                user: createMockUser(),
                params: {},
                query: {},
                cookies: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.data).toHaveLength(1);
            expect(res.body.data[0].deviceName).toBe('Chrome Windows');
        });

        it('returns 500 on error', async () => {
            (prisma.deviceSession.findMany as any).mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: {},
                query: {},
                cookies: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to fetch devices');
        });
    });

    // ── DELETE /:id ──────────────────────────────────────────────────
    describe('DELETE /:id', () => {
        const handler = getRouteHandler(devicesRouter, 'delete', '/:id');

        it('sends confirmation email for device deletion', async () => {
            const session = {
                id: 'ds-1',
                userId: 'user-1',
                isActive: true,
                browser: 'Chrome',
                os: 'Windows',
                deviceType: 'desktop',
            };
            (prisma.deviceSession.findFirst as any).mockResolvedValue(session);
            (prisma.deviceSession.update as any).mockResolvedValue({});
            (prisma.user.findUnique as any).mockResolvedValue({
                email: 'test@example.com',
                name: 'Test User',
            });

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ds-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toContain('Confirmation email sent');
            expect(prisma.deviceSession.update).toHaveBeenCalled();
            expect(sendDeviceDeletionConfirmation).toHaveBeenCalled();
        });

        it('returns 404 when device session not found', async () => {
            (prisma.deviceSession.findFirst as any).mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Device session not found');
        });

        it('returns 500 on error', async () => {
            (prisma.deviceSession.findFirst as any).mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ds-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to request device removal');
        });
    });

    // ── POST /confirm-delete ─────────────────────────────────────────
    describe('POST /confirm-delete', () => {
        const handler = getRouteHandler(devicesRouter, 'post', '/confirm-delete');

        it('confirms device deletion with valid token', async () => {
            const session = {
                id: 'ds-1',
                userId: 'user-1',
                isActive: true,
                refreshTokenId: 'rt-1',
                deleteConfirmToken: 'valid-token',
                deleteConfirmExpires: new Date(Date.now() + 60 * 60 * 1000),
            };
            (prisma.deviceSession.findFirst as any).mockResolvedValue(session);
            (prisma.refreshToken.updateMany as any).mockResolvedValue({ count: 1 });
            (prisma.deviceSession.update as any).mockResolvedValue({});

            const req = createMockReq({
                body: { token: 'valid-token' },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toContain('removed and logged out');
            expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
            expect(prisma.deviceSession.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'ds-1' },
                    data: expect.objectContaining({ isActive: false }),
                })
            );
        });

        it('returns 400 when token is missing', async () => {
            const req = createMockReq({
                body: {},
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Token is required');
        });

        it('returns 400 for invalid or expired token', async () => {
            (prisma.deviceSession.findFirst as any).mockResolvedValue(null);

            const req = createMockReq({
                body: { token: 'expired-token' },
                params: {},
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('Invalid or expired confirmation token');
        });
    });

    // ── POST /:id/force-remove ───────────────────────────────────────
    describe('POST /:id/force-remove', () => {
        const handler = getRouteHandler(devicesRouter, 'post', '/:id/force-remove');

        it('force-removes a device session', async () => {
            const session = {
                id: 'ds-1',
                userId: 'user-1',
                isActive: true,
                refreshTokenId: 'rt-1',
            };
            (prisma.deviceSession.findFirst as any).mockResolvedValue(session);
            (prisma.refreshToken.updateMany as any).mockResolvedValue({ count: 1 });
            (prisma.deviceSession.update as any).mockResolvedValue({});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ds-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Device removed successfully.');
            expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
            expect(prisma.deviceSession.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'ds-1' },
                    data: { isActive: false },
                })
            );
        });

        it('returns 404 when device session not found for force-remove', async () => {
            (prisma.deviceSession.findFirst as any).mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Device session not found');
        });

        it('returns 500 on force-remove error', async () => {
            (prisma.deviceSession.findFirst as any).mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ds-1' },
                query: {},
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to remove device');
        });
    });
});
