import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InvalidManualFileError } from '../services/manualFileValidation';

const {
    mockGetTenantPrisma,
    mockExistsSync,
    mockHasPermission,
    capturedMulterOptions,
    capturedRateLimitOptions,
    mockScheduleDocumentProcessing,
    mockStorageUpload,
    mockStorageRead,
    mockStorageDelete,
    mockQueueStorageDeletion,
    mockProcessStorageDeletion,
} = vi.hoisted(() => ({
    mockGetTenantPrisma: vi.fn(),
    mockExistsSync: vi.fn().mockReturnValue(true),
    mockHasPermission: vi.fn((...permissions: string[]) => {
        function documentManageGuard(
            _req: unknown,
            _res: unknown,
            next: () => void,
        ) { next(); }
        Object.assign(documentManageGuard, { requiredPermissions: permissions });
        return documentManageGuard;
    }),
    capturedMulterOptions: { current: null as any },
    capturedRateLimitOptions: { current: null as any },
    mockScheduleDocumentProcessing: vi.fn(),
    mockStorageUpload: vi.fn().mockResolvedValue('company-1/manuals/stored.pdf'),
    mockStorageRead: vi.fn().mockResolvedValue(Buffer.from('manual-bytes')),
    mockStorageDelete: vi.fn().mockResolvedValue(undefined),
    mockQueueStorageDeletion: vi.fn().mockResolvedValue({ id: 'deletion-1' }),
    mockProcessStorageDeletion: vi.fn().mockResolvedValue(true),
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('../config/database', () => ({ prisma: {} }));
vi.mock('../config/logger', () => ({
    default: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock('../queues', () => ({
    scheduleDocumentProcessing: mockScheduleDocumentProcessing,
    isDocumentRagFileTypeSupported: (fileType: string) => [
        'application/pdf',
        'text/plain',
        'text/markdown',
    ].includes(fileType),
}));
vi.mock('../services/storageService', () => ({
    assertTenantOwnedStorageKey: (companyId: string, key: string, category?: string) => {
        const segments = key.split('/');
        if (segments.length !== 3 || segments[0] !== companyId || (category && segments[1] !== category)) {
            const error = new Error('STORAGE_OBJECT_KEY_SCOPE_INVALID');
            error.name = 'STORAGE_OBJECT_KEY_SCOPE_INVALID';
            throw error;
        }
    },
    getStorageService: () => ({
        upload: mockStorageUpload,
        read: mockStorageRead,
        delete: mockStorageDelete,
    }),
    StorageObjectTooLargeError: class StorageObjectTooLargeError extends Error {},
}));
vi.mock('../services/storageDeletionOutboxService', () => ({
    queueStorageDeletion: mockQueueStorageDeletion,
    processStorageDeletion: mockProcessStorageDeletion,
}));
vi.mock('../middleware', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
    requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
    checkFacilityAccess: (_req: unknown, _res: unknown, next: () => void) => next(),
    hasPermission: mockHasPermission,
}));
vi.mock('multer', () => {
    const middleware = (_req: unknown, _res: unknown, next: () => void) => next();
    const multer: any = (options: unknown) => {
        capturedMulterOptions.current = options;
        return { single: () => middleware };
    };
    multer.diskStorage = vi.fn(() => ({}));
    multer.memoryStorage = vi.fn(() => ({}));
    multer.MulterError = class MulterError extends Error {
        constructor(readonly code: string) {
            super(code);
            this.name = 'MulterError';
        }
    };
    return { default: multer };
});
vi.mock('express-rate-limit', () => ({
    default: vi.fn((options: unknown) => {
        capturedRateLimitOptions.current = options;
        return function manualUploadRateLimiter(
            _req: unknown,
            _res: unknown,
            next: () => void,
        ) { next(); };
    }),
}));
vi.mock('fs', () => ({
    default: {
        existsSync: mockExistsSync,
        mkdirSync: vi.fn(),
        unlinkSync: vi.fn(),
    },
}));

import manualsRouter from './manuals';

function routeHandler(method: string, routePath: string) {
    const layer = (manualsRouter as any).stack.find(
        (entry: any) => entry.route?.path === routePath && entry.route.methods[method],
    );
    if (!layer) throw new Error(`Route ${method} ${routePath} not found`);
    return layer.route.stack[layer.route.stack.length - 1].handle;
}

function response() {
    const res: any = { statusCode: 200, body: undefined, headersSent: false };
    res.status = vi.fn((status: number) => {
        res.statusCode = status;
        return res;
    });
    res.json = vi.fn((body: unknown) => {
        res.body = body;
        return res;
    });
    res.setHeader = vi.fn();
    res.attachment = vi.fn(() => res);
    res.type = vi.fn(() => res);
    res.send = vi.fn((body: unknown) => {
        res.body = body;
        return res;
    });
    res.download = vi.fn((_path: string, _name: string, callback: (error?: Error) => void) => {
        callback();
        return res;
    });
    return res;
}

function user(role: UserRole = UserRole.ADMIN) {
    return {
        id: 'user-1',
        companyId: 'company-1',
        role,
        name: 'User',
        email: 'user@example.com',
    };
}

function database() {
    const db = {
        document: {
            findMany: vi.fn(),
            findFirst: vi.fn(),
            create: vi.fn(),
            update: vi.fn(),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            delete: vi.fn().mockResolvedValue({ id: 'manual-1' }),
        },
        system: { findFirst: vi.fn().mockResolvedValue(null) },
        part: { findFirst: vi.fn().mockResolvedValue(null) },
        maintenanceRecord: { findFirst: vi.fn().mockResolvedValue(null) },
        workOrder: { findFirst: vi.fn().mockResolvedValue(null) },
        facilityAssignment: { findMany: vi.fn().mockResolvedValue([]) },
        facility: { findFirst: vi.fn().mockResolvedValue(null) },
        documentEmbedding: {
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        $transaction: vi.fn(),
    } as any;
    db.$transaction.mockImplementation(async (callback: (tx: typeof db) => unknown) => callback(db));
    return db;
}

describe('manual authenticated media containment', () => {
    let db: ReturnType<typeof database>;

    beforeEach(() => {
        vi.clearAllMocks();
        mockExistsSync.mockReturnValue(true);
        db = database();
        mockGetTenantPrisma.mockReturnValue(db);
        mockScheduleDocumentProcessing.mockResolvedValue({ id: 'doc-manual-a' });
    });

    it('removes raw storage paths from manual list and detail responses', async () => {
        const manual = {
            id: 'manual-1',
            title: 'Pump manual',
            fileName: 'pump.pdf',
            filePath: 'company-1/manuals/private-pump.pdf',
            facilityId: null,
        };
        db.document.findMany.mockResolvedValue([manual]);
        db.document.findFirst.mockResolvedValue(manual);

        const listRes = response();
        await routeHandler('get', '/')(
            { user: user(), query: {}, params: {} } as any,
            listRes,
        );
        const detailRes = response();
        await routeHandler('get', '/:id')(
            { user: user(), query: {}, params: { id: 'manual-1' } } as any,
            detailRes,
        );

        expect(listRes.body.data[0]).not.toHaveProperty('filePath');
        expect(detailRes.body.data).not.toHaveProperty('filePath');
        expect(JSON.stringify([listRes.body, detailRes.body])).not.toContain('private-pump.pdf');
    });

    it('downloads an authorized manual with private no-store headers', async () => {
        db.document.findFirst.mockResolvedValue({
            id: 'manual-1',
            fileName: 'pump.pdf',
            filePath: 'company-1/manuals/private-pump.pdf',
            facilityId: null,
        });
        const res = response();

        await routeHandler('get', '/:id/download')(
            { user: user(), params: { id: 'manual-1' } } as any,
            res,
        );

        expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
        expect(res.setHeader).toHaveBeenCalledWith('Pragma', 'no-cache');
        expect(mockStorageRead).toHaveBeenCalledWith(
            'company-1/manuals/private-pump.pdf',
            10 * 1024 * 1024,
        );
        expect(res.attachment).toHaveBeenCalledWith('pump.pdf');
        expect(res.body).toEqual(Buffer.from('manual-bytes'));
    });

    it('does not expose another tenant manual metadata', async () => {
        db.document.findFirst.mockResolvedValue(null);
        const res = response();

        await routeHandler('get', '/:id/download')(
            { user: user(), params: { id: 'foreign-manual' } } as any,
            res,
        );

        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({
            error: { code: 'MANUAL_NOT_FOUND', message: 'Document not found' },
        });
        expect(JSON.stringify(res.body)).not.toContain('foreign-manual');
    });

    it('rejects a stored manual path that escapes the private upload directory', async () => {
        db.document.findFirst.mockResolvedValue({
            id: 'manual-1',
            fileName: 'secrets.txt',
            filePath: '../../etc/passwd',
            facilityId: null,
        });
        const res = response();

        await routeHandler('get', '/:id/download')(
            { user: user(), params: { id: 'manual-1' } } as any,
            res,
        );

        expect(res.statusCode).toBe(404);
        expect(mockStorageRead).not.toHaveBeenCalled();
        expect(res.send).not.toHaveBeenCalled();
        expect(JSON.stringify(res.body)).not.toContain('passwd');
    });

    it('uses linked parent facility scope when direct facilityId is null', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-b' }]);
        db.document.findFirst.mockResolvedValue({
            id: 'manual-a',
            facilityId: null,
            systemId: 'system-a',
            system: { id: 'system-a', name: 'System A', facilityId: 'facility-a' },
            partId: null,
            maintenanceRecordId: null,
            workOrderId: null,
        });
        const res = response();

        await routeHandler('get', '/:id')(
            { user: user(UserRole.TECHNICIAN), params: { id: 'manual-a' } } as never,
            res,
        );

        expect(res.statusCode).toBe(403);
        expect(res.body.error).toEqual({
            code: 'MANUAL_ACCESS_DENIED',
            message: 'No access to this document',
        });
    });

    it('denies a cross-facility manual download before reading object storage', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-b' }]);
        db.document.findFirst.mockResolvedValue({
            id: 'manual-a',
            fileName: 'engine.pdf',
            fileType: 'application/pdf',
            filePath: 'company-1/manuals/engine.pdf',
            facilityId: null,
            systemId: 'system-a',
            system: { id: 'system-a', name: 'System A', facilityId: 'facility-a' },
            partId: null,
            maintenanceRecordId: null,
            workOrderId: null,
        });
        const res = response();

        await routeHandler('get', '/:id/download')(
            { user: user(UserRole.TECHNICIAN), params: { id: 'manual-a' } } as never,
            res,
        );

        expect(res.statusCode).toBe(403);
        expect(mockStorageRead).not.toHaveBeenCalled();
    });

    it.each([
        {
            label: 'part',
            links: {
                partId: 'part-a',
                part: { systemId: 'system-a', system: { facilityId: 'facility-a' } },
            },
        },
        {
            label: 'maintenance record',
            links: {
                maintenanceRecordId: 'maintenance-a',
                maintenanceRecord: {
                    part: { system: { facilityId: 'facility-a' } },
                },
            },
        },
        {
            label: 'work order',
            links: {
                workOrderId: 'work-order-a',
                workOrder: { facilityId: 'facility-a' },
            },
        },
    ])('enforces the effective facility inherited from a $label', async ({ links }) => {
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-b' }]);
        db.document.findFirst.mockResolvedValue({
            id: 'manual-a',
            facilityId: null,
            systemId: null,
            partId: null,
            maintenanceRecordId: null,
            workOrderId: null,
            ...links,
        });
        const res = response();

        await routeHandler('get', '/:id')(
            { user: user(UserRole.TECHNICIAN), params: { id: 'manual-a' } } as any,
            res,
        );

        expect(res.statusCode).toBe(403);
    });

    it('keeps a truly unlinked organization-wide manual readable', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([]);
        db.document.findFirst.mockResolvedValue({
            id: 'org-manual',
            facilityId: null,
            systemId: null,
            partId: null,
            maintenanceRecordId: null,
            workOrderId: null,
        });
        const res = response();

        await routeHandler('get', '/:id')(
            { user: user(UserRole.TECHNICIAN), params: { id: 'org-manual' } } as any,
            res,
        );

        expect(res.statusCode).toBe(200);
        expect(res.body.data.id).toBe('org-manual');
    });

    it('fails closed when a linked parent cannot resolve an effective facility', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-b' }]);
        db.document.findFirst.mockResolvedValue({
            id: 'manual-orphan',
            facilityId: null,
            systemId: 'missing-system',
            system: null,
            partId: null,
            maintenanceRecordId: null,
            workOrderId: null,
        });
        const res = response();

        await routeHandler('get', '/:id')(
            { user: user(UserRole.TECHNICIAN), params: { id: 'manual-orphan' } } as any,
            res,
        );

        expect(res.statusCode).toBe(403);
    });

    it('rejects a manual whose direct facility conflicts with its system parent', async () => {
        db.facility.findFirst.mockResolvedValue({ id: 'facility-a' });
        db.system.findFirst.mockResolvedValue({ id: 'system-b', facilityId: 'facility-b' });
        const req: any = {
            user: user(UserRole.ADMIN),
            body: {
                title: 'Conflicting manual',
                category: 'TECHNICAL_MANUAL',
                facilityId: 'facility-a',
                systemId: 'system-b',
            },
            file: {
                originalname: 'manual.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                path: '/uploads/manuals/conflict.pdf',
            },
        };
        const res = response();

        await routeHandler('post', '/')(req, res);

        expect(res.statusCode).toBe(400);
        expect(db.document.create).not.toHaveBeenCalled();
    });

    it('rejects an indirect parent outside the uploader facility scope', async () => {
        db.system.findFirst.mockResolvedValue({ id: 'system-a', facilityId: 'facility-a' });
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-b' }]);
        const req: any = {
            user: user(UserRole.TECHNICIAN),
            body: {
                title: 'Scoped manual',
                category: 'TECHNICAL_MANUAL',
                systemId: 'system-a',
            },
            file: {
                originalname: 'manual.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                path: '/uploads/manuals/scoped.pdf',
            },
        };
        const res = response();

        await routeHandler('post', '/')(req, res);

        expect(res.statusCode).toBe(403);
        expect(db.document.create).not.toHaveBeenCalled();
    });

    it('rejects a part that does not belong to the selected system', async () => {
        db.system.findFirst.mockResolvedValue({ id: 'system-a', facilityId: 'facility-a' });
        db.part.findFirst.mockResolvedValue({
            id: 'part-b',
            systemId: 'system-b',
            system: { facilityId: 'facility-b' },
        });
        const req: any = {
            user: user(UserRole.ADMIN),
            body: {
                title: 'Conflicting parent manual',
                category: 'TECHNICAL_MANUAL',
                systemId: 'system-a',
                partId: 'part-b',
            },
            file: {
                originalname: 'manual.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                path: '/uploads/manuals/parent-conflict.pdf',
            },
        };
        const res = response();

        await routeHandler('post', '/')(req, res);

        expect(res.statusCode).toBe(400);
        expect(db.document.create).not.toHaveBeenCalled();
    });

    it('validates merged parent coherence on metadata updates', async () => {
        db.document.findFirst.mockResolvedValue({
            id: 'manual-a',
            facilityId: null,
            systemId: 'system-a',
            partId: null,
            maintenanceRecordId: null,
            workOrderId: null,
            system: { id: 'system-a', facilityId: 'facility-a' },
        });
        db.facility.findFirst.mockResolvedValue({ id: 'facility-b' });
        db.system.findFirst.mockResolvedValue({ id: 'system-a', facilityId: 'facility-a' });
        const res = response();

        await routeHandler('put', '/:id')(
            {
                user: user(UserRole.ADMIN),
                params: { id: 'manual-a' },
                body: { facilityId: 'facility-b' },
            } as any,
            res,
        );

        expect(res.statusCode).toBe(400);
        expect(db.document.update).not.toHaveBeenCalled();
    });

    it('prevents a non-admin from moving an indirect manual between accessible facilities', async () => {
        db.document.findFirst.mockResolvedValue({
            id: 'manual-a',
            facilityId: null,
            systemId: 'system-a',
            partId: null,
            maintenanceRecordId: null,
            workOrderId: null,
            system: { id: 'system-a', facilityId: 'facility-a' },
        });
        db.system.findFirst.mockResolvedValue({ id: 'system-b', facilityId: 'facility-b' });
        db.facilityAssignment.findMany.mockResolvedValue([
            { facilityId: 'facility-a' },
            { facilityId: 'facility-b' },
        ]);
        const res = response();

        await routeHandler('put', '/:id')(
            {
                user: user(UserRole.TECHNICIAN),
                params: { id: 'manual-a' },
                body: { systemId: 'system-b' },
            } as any,
            res,
        );

        expect(res.statusCode).toBe(403);
        expect(db.document.update).not.toHaveBeenCalled();
    });

    it('lets an in-scope document manager update metadata on a maintenance-linked manual', async () => {
        db.document.findFirst.mockResolvedValue({
            id: 'maintenance-manual',
            facilityId: null,
            systemId: null,
            partId: null,
            maintenanceRecordId: 'maintenance-a',
            workOrderId: null,
            maintenanceRecord: {
                part: { system: { facilityId: 'facility-a' } },
            },
        });
        db.maintenanceRecord.findFirst.mockResolvedValue({
            id: 'maintenance-a',
            partId: 'part-a',
            part: {
                systemId: 'system-a',
                system: { facilityId: 'facility-a' },
            },
        });
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-a' }]);
        db.document.update.mockResolvedValue({
            id: 'maintenance-manual',
            title: 'Updated',
        });
        const res = response();

        await routeHandler('put', '/:id')(
            {
                user: user(UserRole.TECHNICIAN),
                params: { id: 'maintenance-manual' },
                body: { title: 'Updated' },
            } as any,
            res,
        );

        expect(res.statusCode).toBe(200);
        expect(db.document.update).toHaveBeenCalledOnce();
    });

    it('queues an indirect manual with its effective parent facility', async () => {
        db.system.findFirst.mockResolvedValue({ id: 'system-a', facilityId: 'facility-a' });
        db.facility.findFirst.mockResolvedValue({ id: 'facility-a' });
        db.document.create.mockResolvedValue({
            id: 'manual-a',
            title: 'System manual',
            category: 'TECHNICAL_MANUAL',
            facilityId: null,
            systemId: 'system-a',
            filePath: 'uploads/manuals/system.pdf',
            fileType: 'application/pdf',
            fileName: 'system.pdf',
        });
        const res = response();

        await routeHandler('post', '/')({
            user: user(UserRole.ADMIN),
            body: {
                title: 'System manual',
                category: 'TECHNICAL_MANUAL',
                systemId: 'system-a',
            },
            file: {
                originalname: 'system.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('%PDF-1.7'),
                path: '/uploads/manuals/system.pdf',
            },
        }, res);

        expect(res.statusCode).toBe(201);
        expect(mockScheduleDocumentProcessing).toHaveBeenCalledWith(
            expect.objectContaining({
                documentId: 'manual-a',
                facilityId: 'facility-a',
            }),
            { jobId: expect.stringMatching(/^doc-attempt-[0-9a-f-]{36}$/) },
        );
    });

    it('rejects content confusion before object storage or database persistence', async () => {
        const res = response();

        await routeHandler('post', '/')({
            user: user(UserRole.ADMIN),
            body: { title: 'Disguised payload', category: 'GENERAL' },
            file: {
                originalname: 'manual.pdf',
                mimetype: 'application/pdf',
                size: 13,
                buffer: Buffer.from('MZ executable'),
            },
        }, res);

        expect(res.statusCode).toBe(415);
        expect(res.body.error.code).toBe('MANUAL_FILE_INVALID');
        expect(mockStorageUpload).not.toHaveBeenCalled();
        expect(db.document.create).not.toHaveBeenCalled();
    });

    it('durably queues an orphaned manual when database persistence and immediate cleanup fail', async () => {
        db.document.create.mockRejectedValueOnce(new Error('database unavailable'));
        mockStorageDelete.mockRejectedValueOnce(new Error('object storage unavailable'));
        const res = response();

        await routeHandler('post', '/')({
            user: user(UserRole.ADMIN),
            body: { title: 'Pump manual', category: 'GENERAL' },
            file: {
                originalname: 'manual.pdf',
                mimetype: 'application/pdf',
                size: 8,
                buffer: Buffer.from('%PDF-1.7'),
            },
        }, res);

        expect(mockStorageDelete).toHaveBeenCalledWith(
            'company-1/manuals/stored.pdf',
        );
        expect(mockQueueStorageDeletion).toHaveBeenCalledWith(
            db,
            'company-1',
            'company-1/manuals/stored.pdf',
        );
        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('MANUAL_UPLOAD_FAILED');
    });

    it('does not enqueue a truly organization-wide manual for RAG', async () => {
        db.document.create.mockResolvedValue({
            id: 'org-manual',
            title: 'Company policy',
            category: 'GENERAL',
            facilityId: null,
            systemId: null,
            filePath: 'uploads/manuals/policy.pdf',
            fileType: 'application/pdf',
            fileName: 'policy.pdf',
        });
        const res = response();

        await routeHandler('post', '/')({
            user: user(UserRole.ADMIN),
            body: { title: 'Company policy', category: 'GENERAL' },
            file: {
                originalname: 'policy.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('%PDF-1.7'),
                path: '/uploads/manuals/policy.pdf',
            },
        }, res);

        expect(res.statusCode).toBe(201);
        expect(mockScheduleDocumentProcessing).not.toHaveBeenCalled();
    });

    it('returns the stored document when post-create queue persistence throws', async () => {
        db.facility.findFirst.mockResolvedValue({ id: 'facility-a' });
        const created = {
            id: 'manual-queue-failure',
            title: 'Stored manual',
            category: 'TECHNICAL_MANUAL',
            facilityId: 'facility-a',
            systemId: null,
            filePath: 'uploads/manuals/stored.pdf',
            fileType: 'application/pdf',
            fileName: 'stored.pdf',
            ragStatus: 'NOT_INDEXED',
            ragLastAttemptErrorCode: null,
            ragChunkCount: 0,
            ragPageCount: null,
            ragQueuedAt: null,
            ragStartedAt: null,
            ragIndexedAt: null,
            ragLastAttemptAt: null,
            ragAttemptCount: 0,
        };
        db.document.create.mockResolvedValue(created);
        db.document.updateMany
            .mockResolvedValueOnce({ count: 1 })
            .mockRejectedValueOnce(new Error('state persistence unavailable'));
        db.document.findFirst.mockResolvedValue(created);
        mockScheduleDocumentProcessing.mockRejectedValueOnce(new Error('queue unavailable'));
        const res = response();

        await routeHandler('post', '/')({
            user: user(UserRole.ADMIN),
            body: {
                title: 'Stored manual',
                category: 'TECHNICAL_MANUAL',
                facilityId: 'facility-a',
            },
            file: {
                originalname: 'stored.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('%PDF-1.7'),
                path: '/uploads/manuals/stored.pdf',
            },
        }, res);

        expect(res.statusCode).toBe(201);
        expect(res.body).toEqual({
            success: true,
            data: expect.objectContaining({
                id: 'manual-queue-failure',
                ragStatus: 'NOT_INDEXED',
            }),
        });
        expect(db.document.create).toHaveBeenCalledTimes(1);
        expect(res.body.data).not.toHaveProperty('filePath');
    });

    it('returns a QUEUED fallback when the post-create status refresh fails', async () => {
        db.facility.findFirst.mockResolvedValue({ id: 'facility-a' });
        const created = {
            id: 'manual-refetch-failure',
            title: 'Queued manual',
            category: 'TECHNICAL_MANUAL',
            facilityId: 'facility-a',
            systemId: null,
            filePath: 'uploads/manuals/queued.pdf',
            fileType: 'application/pdf',
            fileName: 'queued.pdf',
            ragStatus: 'NOT_INDEXED',
            ragLastAttemptErrorCode: null,
            ragChunkCount: 0,
            ragPageCount: null,
            ragQueuedAt: null,
            ragStartedAt: null,
            ragIndexedAt: null,
            ragLastAttemptAt: null,
            ragAttemptCount: 0,
        };
        db.document.create.mockResolvedValue(created);
        db.document.findFirst.mockRejectedValue(new Error('read replica unavailable'));
        const res = response();

        await routeHandler('post', '/')({
            user: user(UserRole.ADMIN),
            body: {
                title: 'Queued manual',
                category: 'TECHNICAL_MANUAL',
                facilityId: 'facility-a',
            },
            file: {
                originalname: 'queued.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('%PDF-1.7'),
                path: '/uploads/manuals/queued.pdf',
            },
        }, res);

        expect(res.statusCode).toBe(201);
        expect(res.body.data).toEqual(expect.objectContaining({
            id: 'manual-refetch-failure',
            ragStatus: 'QUEUED',
            ragLastAttemptErrorCode: null,
            ragQueuedAt: expect.any(Date),
            ragAttemptCount: 1,
            ragIsStale: false,
        }));
        expect(db.document.create).toHaveBeenCalledTimes(1);
        expect(res.body.data).not.toHaveProperty('filePath');
    });

    it('updates existing embedding scope in the same transaction as a facility move', async () => {
        db.document.findFirst.mockResolvedValue({
            id: 'manual-a',
            facilityId: 'facility-a',
            systemId: null,
            partId: null,
            maintenanceRecordId: null,
            workOrderId: null,
        });
        db.facility.findFirst.mockImplementation(async ({ where }: any) => ({ id: where.id }));
        db.document.update.mockResolvedValue({ id: 'manual-a', facilityId: 'facility-b' });
        const res = response();

        await routeHandler('put', '/:id')({
            user: user(UserRole.ADMIN),
            params: { id: 'manual-a' },
            body: { facilityId: 'facility-b' },
        } as never, res);

        expect(res.statusCode).toBe(200);
        expect(db.$transaction).toHaveBeenCalledOnce();
        expect(db.documentEmbedding.updateMany).toHaveBeenCalledWith({
            where: { documentId: 'manual-a', companyId: 'company-1' },
            data: { facilityId: 'facility-b' },
        });
        expect(db.documentEmbedding.deleteMany).not.toHaveBeenCalled();
    });

    it('quarantines embeddings when a manual becomes organization-wide', async () => {
        db.document.findFirst.mockResolvedValue({
            id: 'manual-a',
            facilityId: 'facility-a',
            systemId: null,
            partId: null,
            maintenanceRecordId: null,
            workOrderId: null,
        });
        db.facility.findFirst.mockImplementation(async ({ where }: any) => ({ id: where.id }));
        db.document.update.mockResolvedValue({ id: 'manual-a', facilityId: null });
        const res = response();

        await routeHandler('put', '/:id')({
            user: user(UserRole.ADMIN),
            params: { id: 'manual-a' },
            body: { facilityId: null },
        } as any, res);

        expect(res.statusCode).toBe(200);
        expect(db.documentEmbedding.deleteMany).toHaveBeenCalledWith({
            where: { documentId: 'manual-a', companyId: 'company-1' },
        });
        expect(db.documentEmbedding.updateMany).not.toHaveBeenCalled();
    });

    it('wires DOCUMENT_MANAGE, bounded file size, and a pre-upload rate limiter', () => {
        const layer = (manualsRouter as any).stack.find(
            (entry: any) => entry.route?.path === '/' && entry.route.methods.post,
        );
        const middlewareNames = layer.route.stack.map((entry: any) => entry.handle.name);
        const documentGuard = layer.route.stack.find(
            (entry: any) => entry.handle.name === 'documentManageGuard',
        )?.handle;

        expect(documentGuard?.requiredPermissions).toEqual(['DOCUMENT_MANAGE']);
        expect(capturedMulterOptions.current.limits.fileSize).toBe(10 * 1024 * 1024);
        expect(capturedRateLimitOptions.current).toMatchObject({
            windowMs: 15 * 60 * 1000,
            max: 10,
        });
        expect(capturedRateLimitOptions.current.keyGenerator({
            user: user(UserRole.TECHNICIAN),
        })).toBe('user-1');
        expect(middlewareNames.indexOf('manualUploadRateLimiter')).toBeLessThan(
            middlewareNames.indexOf('middleware'),
        );
    });

    it('scopes filtered lists to assigned facilities plus organization-wide manuals', async () => {
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-a' }]);
        db.document.findMany.mockResolvedValue([
            {
                id: 'facility-manual',
                facilityId: 'facility-a',
                systemId: null,
                partId: null,
                maintenanceRecordId: null,
                workOrderId: null,
            },
            {
                id: 'org-manual',
                facilityId: null,
                systemId: null,
                partId: null,
                maintenanceRecordId: null,
                workOrderId: null,
            },
            {
                id: 'foreign-manual',
                facilityId: 'facility-b',
                systemId: null,
                partId: null,
                maintenanceRecordId: null,
                workOrderId: null,
            },
        ]);
        const res = response();

        await routeHandler('get', '/')({
            user: user(UserRole.TECHNICIAN),
            query: {
                category: 'TECHNICAL_MANUAL',
                systemId: 'system-a',
                partId: 'part-a',
                search: 'engine',
            },
        }, res);

        expect(db.document.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                category: 'TECHNICAL_MANUAL',
                systemId: 'system-a',
                partId: 'part-a',
                AND: expect.any(Array),
            }),
        }));
        expect(res.body.data.map((document: any) => document.id)).toEqual([
            'facility-manual',
            'org-manual',
        ]);
    });

    it('requires an exact effective facility match for explicit facility lists', async () => {
        db.document.findMany.mockResolvedValue([
            {
                id: 'direct-match',
                facilityId: 'facility-a',
                systemId: null,
                partId: null,
                maintenanceRecordId: null,
                workOrderId: null,
            },
            {
                id: 'org-wide',
                facilityId: null,
                systemId: null,
                partId: null,
                maintenanceRecordId: null,
                workOrderId: null,
            },
            {
                id: 'invalid-conflict',
                facilityId: 'facility-a',
                systemId: 'system-b',
                system: { facilityId: 'facility-b' },
                partId: null,
                maintenanceRecordId: null,
                workOrderId: null,
            },
        ]);
        const res = response();

        await routeHandler('get', '/')({
            user: user(UserRole.ADMIN),
            query: { facilityId: 'facility-a' },
        }, res);

        expect(res.body.data.map((document: any) => document.id)).toEqual(['direct-match']);
    });

    it('maps list and detail persistence failures to bounded errors', async () => {
        db.document.findMany.mockRejectedValueOnce(new Error('tenant table detail'));
        const list = response();
        await routeHandler('get', '/')({ user: user(), query: {} }, list);
        expect(list.statusCode).toBe(500);
        expect(list.body.error.code).toBe('MANUAL_LIST_FAILED');

        db.document.findFirst.mockRejectedValueOnce(new Error('tenant table detail'));
        const detail = response();
        await routeHandler('get', '/:id')({
            user: user(),
            params: { id: 'manual' },
        }, detail);
        expect(detail.statusCode).toBe(500);
        expect(detail.body.error.code).toBe('MANUAL_FETCH_FAILED');
        expect(JSON.stringify([list.body, detail.body])).not.toContain('tenant table detail');
    });

    it('returns not-found without disclosing a missing manual identifier', async () => {
        db.document.findFirst.mockResolvedValueOnce(null);
        const res = response();
        await routeHandler('get', '/:id')({
            user: user(),
            params: { id: 'foreign-secret-manual' },
        }, res);
        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('MANUAL_NOT_FOUND');
        expect(JSON.stringify(res.body)).not.toContain('foreign-secret-manual');
    });

    it('rejects uploads without a file or required metadata before persistence', async () => {
        const missingFile = response();
        await routeHandler('post', '/')({
            user: user(),
            body: { title: 'Manual', category: 'GENERAL' },
        }, missingFile);
        expect(missingFile.statusCode).toBe(400);
        expect(missingFile.body.error.code).toBe('MANUAL_FILE_REQUIRED');

        const missingFields = response();
        await routeHandler('post', '/')({
            user: user(),
            body: { title: '', category: '' },
            file: {
                originalname: 'manual.pdf',
                mimetype: 'application/pdf',
                size: 1,
                path: '/uploads/manuals/manual.pdf',
            },
        }, missingFields);
        expect(missingFields.statusCode).toBe(400);
        expect(missingFields.body.error.code).toBe('MANUAL_FIELDS_REQUIRED');
        expect(db.document.create).not.toHaveBeenCalled();
    });

    it.each([
        ['facilityId', 'facility-a', 'INVALID_FACILITY'],
        ['systemId', 'system-a', 'INVALID_SYSTEM'],
        ['partId', 'part-a', 'INVALID_PART'],
    ])('rejects an invalid %s upload reference', async (field, value, expectedCode) => {
        const res = response();
        await routeHandler('post', '/')({
            user: user(),
            body: {
                title: 'Manual',
                category: 'GENERAL',
                [field]: value,
            },
            file: {
                originalname: 'manual.pdf',
                mimetype: 'application/pdf',
                size: 1,
                path: '/uploads/manuals/manual.pdf',
            },
        }, res);
        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe(expectedCode);
    });

    it('rejects invalid categories after validating facility scope', async () => {
        db.facility.findFirst.mockResolvedValue({ id: 'facility-a' });
        const res = response();
        await routeHandler('post', '/')({
            user: user(),
            body: {
                title: 'Manual',
                category: 'EXECUTABLE',
                facilityId: 'facility-a',
            },
            file: {
                originalname: 'manual.pdf',
                mimetype: 'application/pdf',
                size: 1,
                path: '/uploads/manuals/manual.pdf',
            },
        }, res);
        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('INVALID_DOCUMENT_CATEGORY');
        expect(db.document.create).not.toHaveBeenCalled();
    });

    it('stores unsupported facility media without scheduling false RAG work', async () => {
        db.facility.findFirst.mockResolvedValue({ id: 'facility-a' });
        db.document.create.mockResolvedValueOnce({
            id: 'image-manual',
            title: 'Diagram',
            fileName: 'diagram.jpg',
            fileType: 'image/jpeg',
            filePath: 'uploads/manuals/diagram.jpg',
            facilityId: 'facility-a',
            ragStatus: 'NOT_INDEXED',
            ragLastAttemptErrorCode: 'UNSUPPORTED_FORMAT',
        });
        const res = response();

        await routeHandler('post', '/')({
            user: user(),
            body: {
                title: 'Diagram',
                category: 'GENERAL',
                facilityId: 'facility-a',
            },
            file: {
                originalname: 'diagram.jpg',
                mimetype: 'image/jpeg',
                size: 1,
                buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
                path: '/uploads/manuals/diagram.jpg',
            },
        }, res);

        expect(res.statusCode).toBe(201);
        expect(mockScheduleDocumentProcessing).not.toHaveBeenCalled();
        expect(db.document.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                ragLastAttemptErrorCode: 'UNSUPPORTED_FORMAT',
            }),
        }));
    });

    it('cleans up and returns a bounded error when document creation fails', async () => {
        db.document.create.mockRejectedValueOnce(new Error('database failure'));
        const res = response();
        await routeHandler('post', '/')({
            user: user(),
            body: { title: 'Manual', category: 'GENERAL' },
            file: {
                originalname: 'manual.pdf',
                mimetype: 'application/pdf',
                size: 1,
                path: '/uploads/manuals/manual.pdf',
            },
        }, res);
        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('MANUAL_UPLOAD_FAILED');
    });

    it('returns update not-found and current-scope denial before metadata writes', async () => {
        db.document.findFirst.mockResolvedValueOnce(null);
        const missing = response();
        await routeHandler('put', '/:id')({
            user: user(),
            params: { id: 'missing' },
            body: {},
        }, missing);
        expect(missing.statusCode).toBe(404);

        db.document.findFirst.mockResolvedValueOnce({
            id: 'manual-a',
            facilityId: 'facility-a',
            systemId: null,
            partId: null,
            maintenanceRecordId: null,
            workOrderId: null,
        });
        db.facilityAssignment.findMany.mockResolvedValueOnce([{ facilityId: 'facility-b' }]);
        const denied = response();
        await routeHandler('put', '/:id')({
            user: user(UserRole.TECHNICIAN),
            params: { id: 'manual-a' },
            body: {},
        }, denied);
        expect(denied.statusCode).toBe(403);
        expect(denied.body.error.code).toBe('MANUAL_ACCESS_DENIED');
    });

    it('fails update atomically if the updated row disappears', async () => {
        db.document.findFirst
            .mockResolvedValueOnce({
                id: 'manual-a',
                facilityId: null,
                systemId: null,
                partId: null,
                maintenanceRecordId: null,
                workOrderId: null,
            })
            .mockResolvedValueOnce(null);
        db.document.update.mockResolvedValueOnce({
            id: 'manual-a',
            title: 'Updated',
        });
        const res = response();

        await routeHandler('put', '/:id')({
            user: user(UserRole.SUPER_ADMIN),
            params: { id: 'manual-a' },
            body: { title: 'Updated', category: '' },
        }, res);

        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('MANUAL_UPDATE_FAILED');
    });

    it('denies out-of-scope downloads and reports missing owned files', async () => {
        db.document.findFirst.mockResolvedValueOnce({
            id: 'manual-a',
            fileName: 'manual.pdf',
            filePath: 'uploads/manuals/manual.pdf',
            facilityId: 'facility-a',
            systemId: null,
            partId: null,
            maintenanceRecordId: null,
            workOrderId: null,
        });
        db.facilityAssignment.findMany.mockResolvedValueOnce([{ facilityId: 'facility-b' }]);
        const denied = response();
        await routeHandler('get', '/:id/download')({
            user: user(UserRole.TECHNICIAN),
            params: { id: 'manual-a' },
        }, denied);
        expect(denied.statusCode).toBe(403);

        db.document.findFirst.mockResolvedValueOnce({
            id: 'manual-b',
            fileName: 'manual.pdf',
            filePath: 'uploads/manuals/manual.pdf',
            facilityId: null,
        });
        mockExistsSync.mockReturnValueOnce(false);
        const missing = response();
        await routeHandler('get', '/:id/download')({
            user: user(),
            params: { id: 'manual-b' },
        }, missing);
        expect(missing.statusCode).toBe(404);
        expect(missing.body.error.code).toBe('MANUAL_FILE_NOT_FOUND');
    });

    it('handles storage read errors before and after headers are sent', async () => {
        db.document.findFirst.mockResolvedValue({
            id: 'manual-a',
            fileName: 'manual.pdf',
            filePath: 'company-1/manuals/manual.pdf',
            facilityId: null,
        });

        const beforeHeaders = response();
        mockStorageRead.mockRejectedValueOnce(new Error('stream failed'));
        await routeHandler('get', '/:id/download')({
            user: user(),
            params: { id: 'manual-a' },
        }, beforeHeaders);
        expect(beforeHeaders.statusCode).toBe(500);
        expect(beforeHeaders.body.error.code).toBe('MANUAL_DOWNLOAD_FAILED');

        const afterHeaders = response();
        afterHeaders.headersSent = true;
        mockStorageRead.mockRejectedValueOnce(new Error('stream failed'));
        await routeHandler('get', '/:id/download')({
            user: user(),
            params: { id: 'manual-a' },
        }, afterHeaders);
        expect(afterHeaders.body).toBeUndefined();
    });

    it('fails closed on download lookup errors without double-writing sent headers', async () => {
        db.document.findFirst.mockRejectedValue(new Error('database unavailable'));

        const beforeHeaders = response();
        await routeHandler('get', '/:id/download')({
            user: user(),
            params: { id: 'manual-a' },
        }, beforeHeaders);
        expect(beforeHeaders.statusCode).toBe(500);
        expect(beforeHeaders.body.error.code).toBe('MANUAL_DOWNLOAD_FAILED');

        const afterHeaders = response();
        afterHeaders.headersSent = true;
        await routeHandler('get', '/:id/download')({
            user: user(),
            params: { id: 'manual-a' },
        }, afterHeaders);
        expect(afterHeaders.body).toBeUndefined();
    });

    it('formats multipart validation errors before the upload handler runs', () => {
        type ErrorMiddleware = (
            error: unknown,
            req: unknown,
            res: ReturnType<typeof response>,
            next: () => void,
        ) => void;
        type RouterLayer = {
            route?: {
                path: string;
                methods: Record<string, boolean>;
                stack: Array<{ handle: ErrorMiddleware & { name: string } }>;
            };
        };
        const layer = (manualsRouter as unknown as { stack: RouterLayer[] }).stack.find(
            (entry) => entry.route?.path === '/' && entry.route.methods.post,
        );
        if (!layer?.route) throw new Error('POST / route not found');
        const errorMiddleware = layer.route.stack.find(
            (entry) => entry.handle.name === 'manualUploadErrorMiddleware',
        )?.handle;
        if (!errorMiddleware) throw new Error('manual upload error middleware not found');
        const invalidRes = response();
        const invalidNext = vi.fn();

        errorMiddleware(new InvalidManualFileError('declaration mismatch'), {}, invalidRes, invalidNext);

        expect(invalidRes.statusCode).toBe(415);
        expect(invalidRes.body).toEqual({
            error: { code: 'MANUAL_FILE_INVALID', message: 'declaration mismatch' },
        });
        expect(invalidNext).not.toHaveBeenCalled();

        const emptyRes = response();
        const emptyNext = vi.fn();
        errorMiddleware(undefined, {}, emptyRes, emptyNext);
        expect(emptyNext).toHaveBeenCalledOnce();
    });

    it.each([
        'outbox read unavailable',
        'outbox retry update unavailable',
    ])('keeps committed manual deletion successful when %s', async (failure) => {
        db.$queryRaw = vi.fn().mockResolvedValue([{
            id: 'manual-1',
            filePath: 'company-1/manuals/manual.pdf',
        }]);
        mockProcessStorageDeletion.mockRejectedValueOnce(new Error(failure));
        const res = response();

        await routeHandler('delete', '/:id')({
            user: user(UserRole.ADMIN),
            params: { id: 'manual-1' },
        } as never, res);

        expect(db.document.delete).toHaveBeenCalledWith({ where: { id: 'manual-1' } });
        expect(res.statusCode).toBe(202);
        expect(res.body).toEqual({
            success: true,
            message: 'Document deletion queued',
            data: { deletionPending: true },
        });
    });
});
