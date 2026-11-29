import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import multer from 'multer';
import { InvalidManualFileError } from '../services/manualFileValidation';
import { createMockReq } from '../__tests__/helpers';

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
    mockReserveStorageUpload,
    mockRetireStorageUploadReservation,
    mockWriteReservedStorageUpload,
    mockCreateDocumentRevision,
    mockQueueDocumentMalwareScan,
    mockReadDocumentMalwareTrustedBytes,
    mockLockTenantQuotaBoundary,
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
    mockReserveStorageUpload: vi.fn().mockResolvedValue([{
        id: 'reservation-1',
        generation: 0,
        objectKey: 'company-1/manuals/stored.pdf',
        byteSize: 1024n,
    }]),
    mockRetireStorageUploadReservation: vi.fn().mockResolvedValue(undefined),
    mockWriteReservedStorageUpload: vi.fn().mockResolvedValue(undefined),
    mockCreateDocumentRevision: vi.fn(),
    mockQueueDocumentMalwareScan: vi.fn(),
    mockReadDocumentMalwareTrustedBytes: vi.fn(),
    mockLockTenantQuotaBoundary: vi.fn().mockResolvedValue(undefined),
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
    enforceStorageReferenceWriteDeadline: vi.fn().mockResolvedValue(undefined),
    STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS: { maxWait: 10_000, timeout: 60_000 },
    queueStorageDeletion: mockQueueStorageDeletion,
    processStorageDeletion: mockProcessStorageDeletion,
    reserveStorageUploadsForWrite: mockReserveStorageUpload,
    retireStorageUploadReservation: mockRetireStorageUploadReservation,
    writeReservedStorageUpload: mockWriteReservedStorageUpload,
}));
vi.mock('../services/tenantQuotaService', () => ({
    lockTenantQuotaBoundary: mockLockTenantQuotaBoundary,
}));
vi.mock('../services/documentMalwareScanService', () => ({
    initialDocumentMalwareScanData: (_bytes: Buffer, scanFacilityId: string | null) => ({
        contentSha256: 'a'.repeat(64), scanFacilityId, malwareScanStatus: 'NOT_SCANNED',
    }),
    resetDocumentMalwareScanData: (scanFacilityId: string | null) => ({
        scanFacilityId, malwareScanStatus: 'NOT_SCANNED', malwareScanAttemptToken: null,
    }),
    isDocumentMalwareDownloadSafe: (document: { malwareScanStatus?: string }) =>
        document.malwareScanStatus === 'CLEAN',
    queueDocumentMalwareScan: mockQueueDocumentMalwareScan,
    readDocumentMalwareTrustedBytes: mockReadDocumentMalwareTrustedBytes,
}));
vi.mock('../services/documentEvidenceService', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../services/documentEvidenceService')>();
    return { ...actual, createDocumentRevision: mockCreateDocumentRevision };
});
vi.mock('../middleware', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
    requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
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
        mockCreateDocumentRevision.mockResolvedValue({
            id: 'manual-revision-2',
            revision: 2,
            fileName: 'pump-v2.pdf',
            filePath: 'company-1/manuals/stored.pdf',
        });
        mockQueueDocumentMalwareScan.mockResolvedValue({
            kind: 'queued', state: { malwareScanStatus: 'PENDING' },
        });
        mockReadDocumentMalwareTrustedBytes.mockImplementation(async (input: {
            document: { filePath: string };
            maxBytes: number;
        }) => ({
            kind: 'trusted',
            bytes: await mockStorageRead(input.document.filePath, input.maxBytes),
        }));
    });

    it('creates an authorized immutable revision without exposing its storage key', async () => {
        const original = {
            id: 'manual-1',
            facilityId: null,
            systemId: null,
            partId: null,
            maintenanceRecordId: null,
            workOrderId: null,
        };
        db.document.findFirst.mockResolvedValue(original);
        const res = response();

        await routeHandler('post', '/:id/revisions')({
            user: user(UserRole.ADMIN),
            params: { id: 'manual-1' },
            file: {
                originalname: 'pump-v2.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('%PDF-1.7'),
            },
        } as never, res);

        expect(res.statusCode).toBe(201);
        expect(mockReserveStorageUpload).toHaveBeenCalledWith(
            db, 'company-1', [{ category: 'manuals', filename: 'pump-v2.pdf', byteSize: 1024 }],
        );
        expect(mockWriteReservedStorageUpload).toHaveBeenCalledWith(
            expect.objectContaining({ objectKey: 'company-1/manuals/stored.pdf' }),
            Buffer.from('%PDF-1.7'),
            'application/pdf',
            expect.any(Object),
        );
        expect(mockCreateDocumentRevision).toHaveBeenCalledWith(db, 'company-1', 'manual-1', {
            actorId: 'user-1',
            fileName: 'pump-v2.pdf',
            filePath: 'company-1/manuals/stored.pdf',
            fileType: 'application/pdf',
            fileSize: 1024,
            contentSha256: 'a'.repeat(64),
            scanFacilityId: null,
            uploadReservation: {
                id: 'reservation-1',
                generation: 0,
                objectKey: 'company-1/manuals/stored.pdf',
                byteSize: 1024n,
            },
        });
        expect(res.body.data).not.toHaveProperty('filePath');
        expect(res.body.data.malwareScanStatus).toBe('PENDING');
    });

    it('preserves a committed revision object when malware enqueue throws', async () => {
        db.document.findFirst.mockResolvedValue({
            id: 'manual-1', facilityId: null, systemId: null, partId: null,
            maintenanceRecordId: null, workOrderId: null,
        });
        mockQueueDocumentMalwareScan.mockRejectedValueOnce(new Error('scanner db unavailable'));
        const res = response();

        await routeHandler('post', '/:id/revisions')({
            user: user(UserRole.ADMIN),
            params: { id: 'manual-1' },
            file: {
                originalname: 'pump-v2.pdf', mimetype: 'application/pdf',
                size: 1024, buffer: Buffer.from('%PDF-1.7'),
            },
        } as never, res);

        expect(res.statusCode).toBe(201);
        expect(res.body.data.id).toBe('manual-revision-2');
        expect(mockStorageDelete).not.toHaveBeenCalled();
    });

    it('uses the reference-aware outbox when revision persistence fails ambiguously', async () => {
        db.document.findFirst.mockResolvedValue({
            id: 'manual-1', facilityId: null, systemId: null, partId: null,
            maintenanceRecordId: null, workOrderId: null,
        });
        mockCreateDocumentRevision.mockRejectedValueOnce(new Error('database unavailable'));
        const res = response();

        await routeHandler('post', '/:id/revisions')({
            user: user(UserRole.ADMIN),
            params: { id: 'manual-1' },
            file: {
                originalname: 'pump-v2.pdf', mimetype: 'application/pdf',
                size: 1024, buffer: Buffer.from('%PDF-1.7'),
            },
        } as never, res);

        expect(mockReserveStorageUpload).toHaveBeenCalled();
        expect(mockRetireStorageUploadReservation).not.toHaveBeenCalled();
        expect(mockQueueStorageDeletion).not.toHaveBeenCalled();
        expect(mockProcessStorageDeletion).not.toHaveBeenCalled();
        expect(mockStorageDelete).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('MANUAL_REVISION_FAILED');
    });

    it('rejects a revision without a file before tenant or storage work', async () => {
        const res = response();

        await routeHandler('post', '/:id/revisions')({
            user: user(UserRole.ADMIN),
            params: { id: 'manual-1' },
        } as never, res);

        expect(res.statusCode).toBe(400);
        expect(res.body).toEqual({
            error: { code: 'MANUAL_FILE_REQUIRED', message: 'File is required' },
        });
        expect(mockGetTenantPrisma).not.toHaveBeenCalled();
        expect(mockStorageUpload).not.toHaveBeenCalled();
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

    it('re-checks the listed facility itself, whatever facility the middleware was shown', async () => {
        // Assigned to facility-a only; the body said facility-a, the query asks for facility-b.
        db.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-a' }]);
        const res = response();

        await routeHandler('get', '/')(
            { user: user(UserRole.TECHNICIAN), query: { facilityId: 'facility-b' }, body: { facilityId: 'facility-a' }, params: {} } as never,
            res,
        );

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('FACILITY_ACCESS_DENIED');
        expect(db.document.findMany).not.toHaveBeenCalled();

        db.document.findMany.mockResolvedValue([]);
        const own = response();
        await routeHandler('get', '/')(
            { user: user(UserRole.TECHNICIAN), query: { facilityId: 'facility-a' }, params: {} } as never,
            own,
        );
        expect(own.statusCode).toBe(200);
    });

    it('lets an admin list a facility of the tenant in any state and refuses an unknown one', async () => {
        db.document.findMany.mockResolvedValue([]);
        db.facility.findFirst.mockResolvedValueOnce({ id: 'facility-archived' });
        const known = response();
        await routeHandler('get', '/')({ user: user(), query: { facilityId: 'facility-archived' }, params: {} } as never, known);
        expect(known.statusCode).toBe(200);
        // Deleted and inactive facilities stay visible to admins, as with the old middleware.
        expect(db.facility.findFirst).toHaveBeenCalledWith({
            where: { id: 'facility-archived', _includeDeleted: true },
            select: { id: true },
        });

        db.document.findMany.mockClear();
        db.facility.findFirst.mockResolvedValueOnce(null);
        const unknown = response();
        await routeHandler('get', '/')({ user: user(), query: { facilityId: 'facility-elsewhere' }, params: {} } as never, unknown);
        expect(unknown.statusCode).toBe(403);
        expect(unknown.body.error.code).toBe('FACILITY_ACCESS_DENIED');
        expect(db.document.findMany).not.toHaveBeenCalled();

        const array = response();
        await routeHandler('get', '/')({ user: user(), query: { facilityId: ['a', 'b'] }, params: {} } as never, array);
        expect(array.statusCode).toBe(403);
    });

    it('refuses a non-admin an inactive, deleted or unassigned facility before listing', async () => {
        // getAccessibleFacilityIds only returns active, non-deleted assigned facilities.
        db.facilityAssignment.findMany.mockResolvedValue([]);
        const res = response();
        await routeHandler('get', '/')(
            { user: user(UserRole.VIEWER), query: { facilityId: 'facility-inactive' }, params: {} } as never,
            res,
        );
        expect(res.statusCode).toBe(403);
        expect(db.facilityAssignment.findMany).toHaveBeenCalledWith({
            where: { userId: 'user-1', facility: { deletedAt: null, isActive: true } },
            select: { facilityId: true },
        });
        expect(db.document.findMany).not.toHaveBeenCalled();
    });

    it('downloads an authorized manual with private no-store headers', async () => {
        db.document.findFirst.mockResolvedValue({
            id: 'manual-1',
            fileName: 'pump.pdf',
            filePath: 'company-1/manuals/private-pump.pdf',
            facilityId: null,
            malwareScanStatus: 'CLEAN',
        });
        const res = response();

        await routeHandler('get', '/:id/download')(
            createMockReq({ user: user(), params: { id: 'manual-1' } }),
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

    it.each(['NOT_SCANNED', 'PENDING', 'FAILED', 'INFECTED'])(
        'blocks %s manual downloads before reading object storage',
        async (malwareScanStatus) => {
            db.document.findFirst.mockResolvedValue({
                id: 'manual-1',
                fileName: 'pump.pdf',
                filePath: 'company-1/manuals/private-pump.pdf',
                facilityId: null,
                malwareScanStatus,
            });
            const res = response();

            await routeHandler('get', '/:id/download')(
                createMockReq({ user: user(), params: { id: 'manual-1' } }),
                res,
            );

            expect(res.statusCode).toBe(423);
            expect(res.body.error.code).toBe('DOCUMENT_MALWARE_SCAN_REQUIRED');
            expect(mockStorageRead).not.toHaveBeenCalled();
        },
    );

    it('returns 423 without sending bytes when stored manual integrity is invalidated', async () => {
        db.document.findFirst.mockResolvedValue({
            id: 'manual-1',
            fileName: 'pump.pdf',
            filePath: 'company-1/manuals/private-pump.pdf',
            facilityId: null,
            malwareScanStatus: 'CLEAN',
        });
        mockReadDocumentMalwareTrustedBytes.mockResolvedValueOnce({ kind: 'quarantined' });
        const res = response();

        await routeHandler('get', '/:id/download')(
            createMockReq({ user: user(), params: { id: 'manual-1' } }),
            res,
        );

        expect(res.statusCode).toBe(423);
        expect(res.body.error.code).toBe('DOCUMENT_MALWARE_SCAN_REQUIRED');
        expect(res.attachment).not.toHaveBeenCalled();
        expect(res.send).not.toHaveBeenCalled();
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
            malwareScanStatus: 'CLEAN',
        });
        const res = response();
        mockStorageRead.mockRejectedValueOnce(
            Object.assign(new Error('invalid key'), { code: 'ENOENT' }),
        );

        await routeHandler('get', '/:id/download')(
            { user: user(), params: { id: 'manual-1' } } as any,
            res,
        );

        expect(res.statusCode).toBe(404);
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

    it('keeps an indirect manual out of RAG until malware scanning passes', async () => {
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
            malwareScanStatus: 'NOT_SCANNED',
            ragStatus: 'NOT_INDEXED',
            ragLastAttemptErrorCode: 'MALWARE_SCAN_REQUIRED',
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
        expect(db.$transaction).toHaveBeenCalledWith(
            expect.any(Function),
            { maxWait: 10_000, timeout: 60_000 },
        );
        expect(mockScheduleDocumentProcessing).not.toHaveBeenCalled();
        expect(db.document.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                ragStatus: 'NOT_INDEXED',
                ragLastAttemptErrorCode: 'MALWARE_SCAN_REQUIRED',
            }),
        }));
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

    it('uses the reference-aware outbox when manual persistence fails ambiguously', async () => {
        db.document.create.mockRejectedValueOnce(new Error('database unavailable'));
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

        expect(mockReserveStorageUpload).toHaveBeenCalled();
        expect(mockRetireStorageUploadReservation).not.toHaveBeenCalled();
        expect(mockQueueStorageDeletion).not.toHaveBeenCalled();
        expect(mockProcessStorageDeletion).not.toHaveBeenCalled();
        expect(mockStorageDelete).not.toHaveBeenCalled();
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

    it('returns a truthful unscanned fallback when the post-create status refresh fails', async () => {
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
            ragLastAttemptErrorCode: 'MALWARE_SCAN_REQUIRED',
            malwareScanStatus: 'NOT_SCANNED',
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
            ragStatus: 'NOT_INDEXED',
            ragLastAttemptErrorCode: 'MALWARE_SCAN_REQUIRED',
            malwareScanStatus: 'NOT_SCANNED',
            ragQueuedAt: null,
            ragAttemptCount: 0,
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
        expect(db.documentEmbedding.deleteMany).toHaveBeenCalledWith({
            where: { documentId: 'manual-a', companyId: 'company-1' },
        });
        expect(db.document.update).toHaveBeenCalledWith(expect.objectContaining({
            where: { id: 'manual-a' },
            data: expect.objectContaining({
                scanFacilityId: 'facility-b',
                malwareScanStatus: 'NOT_SCANNED',
            }),
        }));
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

        const oversizedRes = response();
        errorMiddleware(new multer.MulterError('LIMIT_FILE_SIZE'), {}, oversizedRes, vi.fn());
        expect(oversizedRes.statusCode).toBe(413);
        expect(oversizedRes.body).toEqual({
            error: { code: 'MANUAL_FILE_TOO_LARGE', message: 'File must be 10 MB or smaller' },
        });

        const malformedRes = response();
        errorMiddleware(new Error('unexpected multipart failure'), {}, malformedRes, vi.fn());
        expect(malformedRes.statusCode).toBe(400);
        expect(malformedRes.body).toEqual({
            error: { code: 'MANUAL_UPLOAD_INVALID', message: 'Invalid manual upload' },
        });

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
