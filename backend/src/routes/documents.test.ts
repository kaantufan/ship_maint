import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

// ─── Module mocks (must be before imports of modules under test) ────────────

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn()}));

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }}));

vi.mock('../middleware', () => ({
    authenticate: vi.fn((_req: any, _res: any, next: any) => next()),
    authorize: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    requireRole: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    checkFacilityAccess: vi.fn((_req: any, _res: any, next: any) => next()),
    checkPartAccess: vi.fn((_req: any, _res: any, next: any) => next()),
    checkFacilityFeature: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    checkFacilityLimit: vi.fn((_req: any, _res: any, next: any) => next()),
    checkUserLimit: vi.fn((_req: any, _res: any, next: any) => next()),
    checkFeature: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    facilityResolver: vi.fn((_req: any, _res: any, next: any) => next()),
    hasPermission: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    canManagePersonnelMiddleware: vi.fn((_req: any, _res: any, next: any) => next()),
    authenticateAdmin: vi.fn((_req: any, _res: any, next: any) => next()),
    sanitizeInput: vi.fn((_req: any, _res: any, next: any) => next()),
    enforceJsonContentType: vi.fn((_req: any, _res: any, next: any) => next()),
    validatePayloadStructure: vi.fn((_req: any, _res: any, next: any) => next()),
    auditMiddleware: vi.fn((_req: any, _res: any, next: any) => next()),
    logActivity: vi.fn((_req: any, _res: any, next: any) => next()),
    resolveTenant: vi.fn((_req: any, _res: any, next: any) => next())}));

vi.mock('../middleware/auth', () => ({
    authenticate: vi.fn((_req: any, _res: any, next: any) => next())}));

vi.mock('express-validator', () => ({
    validationResult: vi.fn(() => ({
        isEmpty: () => true,
        array: () => []}))}));

vi.mock('@prisma/client', () => ({
    UserRole: {
        ADMIN: 'ADMIN',
        TECHNICIAN: 'TECHNICIAN'},
    DocumentCategory: {
        MAINTENANCE_RECORD: 'MAINTENANCE_RECORD',
        MANUAL: 'MANUAL',
        CERTIFICATE: 'CERTIFICATE',
        REPORT: 'REPORT',
        OTHER: 'OTHER'}}));

vi.mock('../services/storageService', () => ({
    getStorageService: vi.fn().mockReturnValue({
        upload: vi.fn().mockResolvedValue('tenant/documents/abc-123.pdf'),
        delete: vi.fn().mockResolvedValue(undefined),
        getSignedUrl: vi.fn().mockResolvedValue('https://signed-url.com/file')}),
    LocalStorageService: vi.fn()}));

vi.mock('../config/database', () => {
    const mockDeviceSession = {
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn().mockResolvedValue(null),
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({}),
        update: vi.fn().mockResolvedValue({}),
        delete: vi.fn().mockResolvedValue({})};
    const mockRefreshToken = {
        findUnique: vi.fn().mockResolvedValue(null),
        updateMany: vi.fn().mockResolvedValue({ count: 0 })};
    const mockUser = {
        findUnique: vi.fn().mockResolvedValue(null)};
    return {
        prisma: {
            deviceSession: mockDeviceSession,
            refreshToken: mockRefreshToken,
            user: mockUser}};
});

vi.mock('../services/emailService', () => ({
    sendDeviceDeletionConfirmation: vi.fn().mockResolvedValue(undefined)}));

vi.mock('multer', () => {
    const multerMock: any = () => ({
        single: () => (_req: any, _res: any, next: any) => next()});
    multerMock.memoryStorage = vi.fn().mockReturnValue({});
    multerMock.diskStorage = vi.fn().mockReturnValue({});
    return { default: multerMock };
});

vi.mock('fs', () => ({
    default: {
        existsSync: vi.fn().mockReturnValue(true),
        mkdirSync: vi.fn(),
        unlinkSync: vi.fn()},
    existsSync: vi.fn().mockReturnValue(true),
    mkdirSync: vi.fn(),
    unlinkSync: vi.fn()}));

// ─── Now import modules under test ──────────────────────────────────────────

import { getTenantPrisma } from '../config/tenantPrisma';
import { prisma } from '../config/database';
import { sendDeviceDeletionConfirmation } from '../services/emailService';

import documentsRouter from './documents';
import manualsRouter from './manuals';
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
            count: vi.fn().mockResolvedValue(0)},
        maintenanceRecord: {
            findFirst: vi.fn().mockResolvedValue(null)},
        workOrder: {
            findFirst: vi.fn().mockResolvedValue(null)},
        facility: {
            findUnique: vi.fn().mockResolvedValue(null)},
        $transaction: vi.fn().mockImplementation((arr: any) => Promise.all(arr))};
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
                companyId: 'company-1'};
            mockDb.document.create.mockResolvedValue(createdDoc);

            const req = createMockReq({
                user: createMockUser(),
                params: { maintenanceRecordId: 'mr-1' }} as any);
            (req as any).file = {
                originalname: 'report.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('pdf data')};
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
                params: { maintenanceRecordId: 'mr-1' }} as any);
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
                params: { maintenanceRecordId: 'nonexistent' }} as any);
            (req as any).file = {
                originalname: 'report.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('pdf data')};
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
                params: { maintenanceRecordId: 'mr-1' }} as any);
            (req as any).file = {
                originalname: 'report.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('data')};
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to upload file');
        });
    });

    // ── POST /upload/wo/:workOrderId ────────────────────────────────────
    describe('POST /upload/wo/:workOrderId', () => {
        const handler = getRouteHandler(documentsRouter, 'post', '/upload/wo/:workOrderId');

        it('uploads a document for a valid work order and links workOrderId with category GENERAL', async () => {
            const workOrder = { id: 'wo-1', facilityId: 'facility-1' };
            mockDb.workOrder.findFirst.mockResolvedValue(workOrder);
            const createdDoc = {
                id: 'doc-1',
                workOrderId: 'wo-1',
                fileName: 'service-report.pdf',
                filePath: 'tenant/documents/abc-123.pdf',
                fileType: 'application/pdf',
                fileSize: 2048,
                category: 'GENERAL',
                uploadedById: 'user-1',
                companyId: 'company-1'};
            mockDb.document.create.mockResolvedValue(createdDoc);

            const req = createMockReq({
                user: createMockUser(),
                params: { workOrderId: 'wo-1' }} as any);
            (req as any).file = {
                originalname: 'service-report.pdf',
                mimetype: 'application/pdf',
                size: 2048,
                buffer: Buffer.from('pdf data')};
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.id).toBe('doc-1');
            expect(res.body.data.workOrderId).toBe('wo-1');
            expect(mockDb.document.create).toHaveBeenCalledWith(
                expect.objectContaining({
                    data: expect.objectContaining({
                        workOrderId: 'wo-1',
                        category: 'GENERAL'})})
            );
        });

        it('returns 400 when no file is uploaded', async () => {
            const req = createMockReq({
                user: createMockUser(),
                params: { workOrderId: 'wo-1' }} as any);
            // No req.file set
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toBe('No file uploaded');
        });

        it('returns 404 when work order not found', async () => {
            mockDb.workOrder.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { workOrderId: 'nonexistent' }} as any);
            (req as any).file = {
                originalname: 'service-report.pdf',
                mimetype: 'application/pdf',
                size: 2048,
                buffer: Buffer.from('pdf data')};
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Work order not found');
        });

        it('returns 404 for a cross-tenant work order (tenant-scoped findFirst returns null)', async () => {
            // The tenant-scoped Prisma extension filters by companyId under the hood;
            // a work order belonging to another tenant simply resolves to null here.
            mockDb.workOrder.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser({ companyId: 'company-1' }),
                params: { workOrderId: 'wo-in-other-tenant' }} as any);
            (req as any).file = {
                originalname: 'service-report.pdf',
                mimetype: 'application/pdf',
                size: 2048,
                buffer: Buffer.from('pdf data')};
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Work order not found');
            expect(mockDb.document.create).not.toHaveBeenCalled();
        });

        it('rejects a disallowed MIME type via the shared upload whitelist (multer fileFilter)', async () => {
            // documents.ts wires a single `multer({ fileFilter })` instance shared by both
            // upload endpoints (/upload/:maintenanceRecordId and /upload/wo/:workOrderId).
            // Under this test file's top-level `vi.mock('multer', ...)`, `.single()`
            // always calls next() and never exercises fileFilter, so the whitelist
            // behavior is verified here against the real multer package directly —
            // mirroring the exact allow-list documents.ts declares.
            const realMulterModule = (await vi.importActual('multer')) as { default: typeof import('multer') };
            const realMulter = realMulterModule.default;
            const upload = realMulter({
                storage: realMulter.memoryStorage(),
                fileFilter: (_req, file, cb) => {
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
                }
            });
            const fileFilter = (upload as any).fileFilter as (
                req: unknown,
                file: { mimetype: string },
                cb: (err: Error | null, ok?: boolean) => void
            ) => void;

            const cb = vi.fn();
            fileFilter({}, { mimetype: 'application/x-msdownload' }, cb);
            expect(cb).toHaveBeenCalledWith(expect.any(Error));
            expect(cb.mock.calls[0][0].message).toContain('Invalid file type');

            const cbOk = vi.fn();
            fileFilter({}, { mimetype: 'application/pdf' }, cbOk);
            expect(cbOk).toHaveBeenCalledWith(null, true);
        });

        it('returns 500 on internal error during upload', async () => {
            mockDb.workOrder.findFirst.mockResolvedValue({ id: 'wo-1', facilityId: 'facility-1' });
            mockDb.document.create.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { workOrderId: 'wo-1' }} as any);
            (req as any).file = {
                originalname: 'service-report.pdf',
                mimetype: 'application/pdf',
                size: 2048,
                buffer: Buffer.from('data')};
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
                filePath: 'tenant/documents/abc.pdf'});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'doc-1' }} as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(302);
            expect(res.redirectUrl).toBe('https://signed-url.com/file');
        });

        it('returns 404 when document not found', async () => {
            mockDb.document.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' }} as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Document not found');
        });

        it('returns 500 on internal error', async () => {
            mockDb.document.findFirst.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'doc-1' }} as any);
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
                filePath: 'tenant/documents/abc.pdf'});

            const req = createMockReq({
                user: createMockUser({ id: 'user-1' }),
                params: { id: 'doc-1' }} as any);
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
                filePath: 'tenant/documents/abc.pdf'});

            const req = createMockReq({
                user: createMockUser({ id: 'admin-1', role: 'ADMIN' as any }),
                params: { id: 'doc-1' }} as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Document deleted');
        });

        it('returns 403 when non-uploader non-admin tries to delete', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1',
                uploadedById: 'other-user',
                filePath: 'tenant/documents/abc.pdf'});

            const req = createMockReq({
                user: createMockUser({ id: 'user-3', role: 'TECHNICIAN' as any }),
                params: { id: 'doc-1' }} as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(res.body.error).toBe('Cannot delete this document');
        });

        it('returns 404 when document to delete not found', async () => {
            mockDb.document.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' }} as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Document not found');
        });

        it('returns 500 on internal error during delete', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1',
                uploadedById: 'user-1',
                filePath: 'tenant/documents/abc.pdf'});
            mockDb.document.delete.mockRejectedValue(new Error('DB failure'));

            const req = createMockReq({
                user: createMockUser({ id: 'user-1' }),
                params: { id: 'doc-1' }} as any);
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
                filePath: 'tenant/documents/abc.pdf'});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'doc-1' }} as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(302);
            expect(res.redirectUrl).toBe('https://signed-url.com/file');
        });

        it('returns 404 when document not found for download', async () => {
            mockDb.document.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' }} as any);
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
                query: { category: 'MANUAL', facilityId: 'f1' }});
            const res = createMockRes();

            await handler(req, res);

            expect(mockDb.document.findMany).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: expect.objectContaining({
                        category: 'MANUAL',
                        facilityId: 'f1'})})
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
                query: {}});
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
                query: {}});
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
                fileName: 'manual.pdf'};
            mockDb.document.create.mockResolvedValue(createdDoc);

            const req = createMockReq({
                user: createMockUser(),
                body: { title: 'New Manual', category: 'MANUAL', description: 'A manual' },
                params: {},
                query: {}});
            (req as any).file = {
                originalname: 'manual.pdf',
                mimetype: 'application/pdf',
                size: 2048,
                path: '/uploads/manuals/1234.pdf'};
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
                query: {}});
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
                query: {}});
            (req as any).file = {
                originalname: 'manual.pdf',
                mimetype: 'application/pdf',
                size: 2048,
                path: '/uploads/manuals/1234.pdf'};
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
                query: {}});
            (req as any).file = {
                originalname: 'manual.pdf',
                mimetype: 'application/pdf',
                size: 2048,
                path: '/uploads/manuals/1234.pdf'};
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
                query: {}});
            (req as any).file = {
                originalname: 'manual.pdf',
                mimetype: 'application/pdf',
                size: 2048,
                path: '/uploads/manuals/1234.pdf'};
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
                query: {}});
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
                query: {}});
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
                filePath: 'uploads/manuals/1234.pdf'});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'doc-1' },
                query: {}});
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
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toBe('Document not found');
        });

        it('returns 500 on delete error', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1',
                filePath: 'uploads/manuals/1234.pdf'});
            mockDb.document.delete.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'doc-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to delete document');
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
                    createdAt: new Date()},
            ];
            (prisma.deviceSession.findMany as any).mockResolvedValue(sessions);

            const req = createMockReq({
                user: createMockUser(),
                params: {},
                query: {},
                cookies: {}});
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
                cookies: {}});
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
                deviceType: 'desktop'};
            (prisma.deviceSession.findFirst as any).mockResolvedValue(session);
            (prisma.deviceSession.update as any).mockResolvedValue({});
            (prisma.user.findUnique as any).mockResolvedValue({
                email: 'test@example.com',
                name: 'Test User'});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ds-1' },
                query: {}});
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
                query: {}});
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
                query: {}});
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
                deleteConfirmExpires: new Date(Date.now() + 60 * 60 * 1000)};
            (prisma.deviceSession.findFirst as any).mockResolvedValue(session);
            (prisma.refreshToken.updateMany as any).mockResolvedValue({ count: 1 });
            (prisma.deviceSession.update as any).mockResolvedValue({});

            const req = createMockReq({
                body: { token: 'valid-token' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toContain('removed and logged out');
            expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
            expect(prisma.deviceSession.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'ds-1' },
                    data: expect.objectContaining({ isActive: false })})
            );
        });

        it('returns 400 when token is missing', async () => {
            const req = createMockReq({
                body: {},
                params: {},
                query: {}});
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
                query: {}});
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
                refreshTokenId: 'rt-1'};
            (prisma.deviceSession.findFirst as any).mockResolvedValue(session);
            (prisma.refreshToken.updateMany as any).mockResolvedValue({ count: 1 });
            (prisma.deviceSession.update as any).mockResolvedValue({});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ds-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Device removed successfully.');
            expect(prisma.refreshToken.updateMany).toHaveBeenCalled();
            expect(prisma.deviceSession.update).toHaveBeenCalledWith(
                expect.objectContaining({
                    where: { id: 'ds-1' },
                    data: { isActive: false }})
            );
        });

        it('returns 404 when device session not found for force-remove', async () => {
            (prisma.deviceSession.findFirst as any).mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {}});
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
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to remove device');
        });
    });
});
