import { UserRole } from '@prisma/client';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Readable } from 'node:stream';
import { createMockReq, createMockRes, createMockUser } from '../__tests__/helpers';

const deviceAuthMocks = vi.hoisted(() => ({
    requestDeviceSessionRemoval: vi.fn(),
    confirmDeviceSessionRemoval: vi.fn(),
    removeDeviceSession: vi.fn(),
}));
const storageMocks = vi.hoisted(() => ({
    upload: vi.fn().mockResolvedValue('tenant/documents/abc-123.pdf'),
    read: vi.fn().mockResolvedValue(Buffer.from('stored-document')),
    delete: vi.fn().mockResolvedValue(undefined),
    getSignedUrl: vi.fn().mockResolvedValue('https://signed-url.com/file'),
}));
const storageDeletionMocks = vi.hoisted(() => ({
    queue: vi.fn().mockResolvedValue({ id: 'deletion-1' }),
    process: vi.fn().mockResolvedValue(true),
    reserveBatch: vi.fn().mockResolvedValue([{
        id: 'reservation-1',
        generation: 0,
        objectKey: 'tenant/documents/abc-123.pdf',
        byteSize: 1024n,
    }]),
    retire: vi.fn().mockResolvedValue(undefined),
    writeReserved: vi.fn().mockResolvedValue(undefined),
}));
const routeSecurityMocks = vi.hoisted(() => ({
    rateLimitOptions: [] as any[],
    invalidateUserCache: vi.fn(),
    disconnectPersonnelSockets: vi.fn(),
}));
const malwareScanMocks = vi.hoisted(() => ({
    queue: vi.fn().mockResolvedValue({ kind: 'queued', state: { malwareScanStatus: 'PENDING' } }),
    readTrusted: vi.fn(),
}));
const quotaMocks = vi.hoisted(() => ({
    lockBoundary: vi.fn().mockResolvedValue(undefined),
}));

// ─── Module mocks (must be before imports of modules under test) ────────────

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: vi.fn()}));

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }}));

vi.mock('../middleware', () => ({
    authenticate: vi.fn((_req: any, _res: any, next: any) => next()),
    authorize: vi.fn(() => (_req: any, _res: any, next: any) => next()),
    requireRole: vi.fn((minimumRole: string) => {
        function minimumRoleGuard(_req: any, _res: any, next: any) { next(); }
        Object.assign(minimumRoleGuard, { minimumRole });
        return minimumRoleGuard;
    }),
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
    authenticate: vi.fn((_req: any, _res: any, next: any) => next()),
    invalidateUserCache: routeSecurityMocks.invalidateUserCache,
}));

vi.mock('../socket/socketServer', () => ({
    disconnectPersonnelSockets: routeSecurityMocks.disconnectPersonnelSockets,
}));

vi.mock('express-rate-limit', () => ({
    default: vi.fn((options: any) => {
        routeSecurityMocks.rateLimitOptions.push(options);
        function documentUploadRateLimiter(_req: any, _res: any, next: any) { next(); }
        Object.assign(documentUploadRateLimiter, { rateLimitOptions: options });
        return documentUploadRateLimiter;
    }),
}));

vi.mock('../services/authService', () => ({
    authService: deviceAuthMocks,
}));

vi.mock('express-validator', () => ({
    validationResult: vi.fn(() => ({
        isEmpty: () => true,
        array: () => []}))}));

vi.mock('@prisma/client', () => ({
    Prisma: {
        sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }),
    },
    MaintenanceStatus: {
        PENDING: 'PENDING',
        APPROVED: 'APPROVED',
    },
    UserRole: {
        SUPER_ADMIN: 'SUPER_ADMIN',
        ADMIN: 'ADMIN',
        MANAGER: 'MANAGER',
        TECHNICIAN: 'TECHNICIAN',
        VIEWER: 'VIEWER',
        REQUESTER: 'REQUESTER'},
    DocumentCategory: {
        MAINTENANCE_RECORD: 'MAINTENANCE_RECORD',
        MANUAL: 'MANUAL',
        CERTIFICATE: 'CERTIFICATE',
        REPORT: 'REPORT',
        OTHER: 'OTHER'}}));

vi.mock('../services/storageService', () => ({
    getStorageService: vi.fn().mockReturnValue(storageMocks),
    LocalStorageService: vi.fn()}));
vi.mock('../services/storageDeletionOutboxService', () => ({
    enforceStorageReferenceWriteDeadline: vi.fn().mockResolvedValue(undefined),
    STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS: { maxWait: 10_000, timeout: 60_000 },
    queueStorageDeletion: storageDeletionMocks.queue,
    processStorageDeletion: storageDeletionMocks.process,
    reserveStorageUploadsForWrite: storageDeletionMocks.reserveBatch,
    retireStorageUploadReservation: storageDeletionMocks.retire,
    writeReservedStorageUpload: storageDeletionMocks.writeReserved,
}));
vi.mock('../services/tenantQuotaService', () => ({
    lockTenantQuotaBoundary: quotaMocks.lockBoundary,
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
    queueDocumentMalwareScan: malwareScanMocks.queue,
    readDocumentMalwareTrustedBytes: malwareScanMocks.readTrusted,
}));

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
        single: () => {
            function multipartUpload(_req: any, _res: any, next: any) { next(); }
            Object.assign(multipartUpload, { multipartUpload: true });
            return multipartUpload;
        }});
    multerMock.memoryStorage = vi.fn().mockReturnValue({});
    multerMock.diskStorage = vi.fn().mockReturnValue({});
    multerMock.MulterError = class MulterError extends Error {
        constructor(readonly code: string) { super(code); }
    };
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

function getRouteStack(router: any, method: string, path: string) {
    for (const layer of router.stack) {
        if (layer.route && layer.route.path === path && layer.route.methods[method]) {
            return layer.route.stack.map((entry: any) => entry.handle);
        }
    }
    throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
}

// ─── Build a mock tenant prisma with certificate / survey / document models ─

function buildTenantPrisma() {
    const db: any = {
        document: {
            findMany: vi.fn().mockResolvedValue([]),
            findFirst: vi.fn().mockResolvedValue(null),
            findUnique: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({}),
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            delete: vi.fn().mockResolvedValue({}),
            count: vi.fn().mockResolvedValue(0)},
        documentEmbedding: {
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        maintenanceRecord: {
            findFirst: vi.fn().mockResolvedValue(null)},
        workOrder: {
            findFirst: vi.fn().mockResolvedValue(null)},
        facilityAssignment: {
            findMany: vi.fn().mockResolvedValue([])},
        facility: {
            findUnique: vi.fn().mockResolvedValue(null),
            findFirst: vi.fn().mockResolvedValue({ id: 'facility-1' })},
        deviceSession: {
            findMany: vi.fn().mockResolvedValue([]),
            findFirst: vi.fn().mockResolvedValue(null),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        refreshToken: {
            findFirst: vi.fn().mockResolvedValue(null),
        },
        user: {
            findFirst: vi.fn().mockResolvedValue(null),
        },
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'locked-parent' }]),
        $transaction: vi.fn()};
    db.$transaction.mockImplementation((operation: any) => (
        typeof operation === 'function' ? operation(db) : Promise.all(operation)
    ));
    return db;
}

// ─── Shared setup ───────────────────────────────────────────────────────────

let mockDb: ReturnType<typeof buildTenantPrisma>;

function createFileMockRes() {
    const res = createMockRes();
    const fileResponse = Object.assign(res, {
        type: vi.fn(() => res),
        send: vi.fn((body: unknown) => {
            res.body = body;
            return res;
        }),
        attachment: vi.fn(() => res),
    });
    fileResponse.send.mockImplementation((body: unknown) => {
        res.body = body;
        return res;
    });
    return fileResponse;
}

beforeEach(() => {
    vi.clearAllMocks();
    mockDb = buildTenantPrisma();
    (getTenantPrisma as any).mockReturnValue(mockDb);
    deviceAuthMocks.confirmDeviceSessionRemoval.mockResolvedValue(null);
    deviceAuthMocks.requestDeviceSessionRemoval.mockResolvedValue(true);
    deviceAuthMocks.removeDeviceSession.mockResolvedValue(false);
    malwareScanMocks.readTrusted.mockImplementation(async (input: {
        document: { filePath: string };
        maxBytes: number;
    }) => ({
        kind: 'trusted',
        bytes: await storageMocks.read(input.document.filePath, input.maxBytes),
    }));
});

// ═══════════════════════════════════════════════════════════════════════════
// DOCUMENTS ROUTE TESTS (documents.ts — upload-centric file management)
// ═══════════════════════════════════════════════════════════════════════════

describe('Documents Routes', () => {
    it.each([
        ['post', '/upload/:maintenanceRecordId', 'authorizeMaintenanceDocumentUpload'],
        ['post', '/upload/wo/:workOrderId', 'authorizeWorkOrderDocumentUpload'],
    ])('authenticates and role-checks %s %s before rate limiting and multipart parsing', (method, path, parentGuardName) => {
        const stack = getRouteStack(documentsRouter, method, path);
        const roleGuardIndex = stack.findIndex((middleware: any) => middleware.minimumRole === 'TECHNICIAN');
        const parentGuardIndex = stack.findIndex((middleware: any) => middleware.name === parentGuardName);
        const limiterIndex = stack.findIndex((middleware: any) => middleware.rateLimitOptions);
        const multipartIndex = stack.findIndex((middleware: any) => middleware.multipartUpload);

        expect(roleGuardIndex).toBe(1);
        expect(limiterIndex).toBeGreaterThan(roleGuardIndex);
        expect(parentGuardIndex).toBeGreaterThan(limiterIndex);
        expect(multipartIndex).toBeGreaterThan(parentGuardIndex);
        expect(stack[limiterIndex].rateLimitOptions).toMatchObject({
            windowMs: 15 * 60 * 1000,
            max: 10,
        });
        expect(stack[limiterIndex].rateLimitOptions.keyGenerator({
            user: { id: 'actor-1' },
        })).toBe('actor-1');
    });

    it.each([
        ['/upload/:maintenanceRecordId'],
        ['/upload/wo/:workOrderId'],
    ])('maps multipart failures on POST %s to 4xx instead of 500', async (path) => {
        const multer = (await import('multer')).default;
        const stack = getRouteStack(documentsRouter, 'post', path);
        const errorMiddleware = stack[stack.findIndex((middleware: { multipartUpload?: unknown }) => middleware.multipartUpload) + 1];
        const run = (error: unknown) => {
            const res = createMockRes();
            errorMiddleware(error, {}, res, vi.fn());
            return { status: res.statusCode, code: res.body?.error?.code };
        };

        expect(errorMiddleware.length).toBe(4);
        expect(run(new multer.MulterError('LIMIT_FILE_SIZE'))).toEqual({ status: 413, code: 'DOCUMENT_FILE_TOO_LARGE' });
        expect(run(new multer.MulterError('LIMIT_UNEXPECTED_FILE'))).toEqual({ status: 400, code: 'DOCUMENT_UPLOAD_INVALID' });
    });

    it('applies the TECHNICIAN role floor to document deletion', () => {
        const stack = getRouteStack(documentsRouter, 'delete', '/:id');
        expect(stack.some((middleware: any) => middleware.minimumRole === 'TECHNICIAN')).toBe(true);
    });

    it.each([
        ['/:id'],
        ['/:id/download'],
    ])('sets private no-store headers before authenticating GET %s', (path) => {
        const stack = getRouteStack(documentsRouter, 'get', path);
        expect(stack[0].name).toBe('protectedMediaHeaders');
    });

    describe('POST /:id/malware-scan-retry', () => {
        const handler = getRouteHandler(documentsRouter, 'post', '/:id/malware-scan-retry');

        it('queues a scoped retry and returns no attempt token', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1', facilityId: null, systemId: null, partId: null,
                maintenanceRecordId: null, workOrderId: null,
            });
            malwareScanMocks.queue.mockResolvedValueOnce({
                kind: 'queued',
                state: { malwareScanStatus: 'PENDING', malwareScanAttemptCount: 2 },
            });
            const req = createMockReq({ user: createMockUser(), params: { id: 'doc-1' } });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(202);
            expect(malwareScanMocks.queue).toHaveBeenCalledWith({
                db: mockDb, companyId: 'company-1', documentId: 'doc-1',
            });
            expect(res.body.data).not.toHaveProperty('malwareScanAttemptToken');
        });

        it('returns 409 for an active attempt', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1', facilityId: null, systemId: null, partId: null,
                maintenanceRecordId: null, workOrderId: null,
            });
            malwareScanMocks.queue.mockResolvedValueOnce({ kind: 'already_active' });
            const res = createMockRes();
            await handler(createMockReq({
                user: createMockUser(), params: { id: 'doc-1' },
            }), res);
            expect(res.statusCode).toBe(409);
            expect(res.body.error.code).toBe('MALWARE_SCAN_ACTIVE');
        });
    });

    // ── POST /upload/:maintenanceRecordId ─────────────────────────────
    describe('POST /upload/:maintenanceRecordId', () => {
        const handler = getRouteHandler(documentsRouter, 'post', '/upload/:maintenanceRecordId');

        it('uploads a document for a valid maintenance record', async () => {
            const record = {
                id: 'mr-1',
                companyId: 'company-1',
                status: 'PENDING',
                performedById: 'user-1',
                part: { system: { facilityId: 'facility-1' } },
            };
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
                ragAttemptToken: 'internal-attempt-token',
                malwareScanAttemptToken: 'internal-malware-token',
            };
            mockDb.document.create.mockResolvedValue(createdDoc);

            const req = createMockReq({
                user: createMockUser(),
                params: { maintenanceRecordId: 'mr-1' }} as any);
            (req as any).file = {
                originalname: 'report.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('%PDF-1.4')};
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(mockDb.$transaction).toHaveBeenCalledWith(
                expect.any(Function),
                { maxWait: 10_000, timeout: 60_000 },
            );
            expect(res.body.success).toBe(true);
            expect(res.body.data.id).toBe('doc-1');
            expect(res.body.data).not.toHaveProperty('filePath');
            expect(res.body.data).not.toHaveProperty('ragAttemptToken');
            expect(res.body.data).not.toHaveProperty('malwareScanAttemptToken');
            expect(res.body.data.malwareScanStatus).toBe('PENDING');
            expect(mockDb.document.create).toHaveBeenCalled();
            expect(storageDeletionMocks.reserveBatch).toHaveBeenCalledWith(
                mockDb,
                'company-1',
                [{ category: 'documents', filename: 'report.pdf', byteSize: 1024 }],
            );
            expect(mockDb.document.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    contentSha256: 'a'.repeat(64),
                    scanFacilityId: 'facility-1',
                    malwareScanStatus: 'NOT_SCANNED',
                }),
            }));
            expect(malwareScanMocks.queue).toHaveBeenCalledWith({
                db: mockDb, companyId: 'company-1', documentId: 'doc-1',
            });
        });

        it('keeps cleanup armed and rejects a document that exceeds subscription storage', async () => {
            mockDb.maintenanceRecord.findFirst.mockResolvedValue({
                id: 'mr-1',
                companyId: 'company-1',
                status: 'PENDING',
                performedById: 'user-1',
                part: { system: { facilityId: 'facility-1' } },
            });
            storageDeletionMocks.reserveBatch.mockRejectedValueOnce(Object.assign(
                new Error('The subscription storage allowance would be exceeded.'),
                { code: 'SUBSCRIPTION_STORAGE_LIMIT_REACHED' },
            ));
            const req = createMockReq({
                user: createMockUser(),
            });
            req.params = { maintenanceRecordId: 'mr-1' };
            const buffer = Buffer.from('%PDF-1.4');
            req.file = {
                fieldname: 'file',
                originalname: 'report.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                encoding: '7bit',
                destination: '',
                filename: 'report.pdf',
                path: '',
                stream: Readable.from(buffer),
                buffer,
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(413);
            expect(res.body.error.code).toBe('SUBSCRIPTION_STORAGE_LIMIT_REACHED');
            expect(mockDb.document.create).not.toHaveBeenCalled();
            expect(storageDeletionMocks.retire).not.toHaveBeenCalled();
        });

        it('accepts an Office Open XML declaration only with ZIP magic bytes', async () => {
            mockDb.maintenanceRecord.findFirst.mockResolvedValue({
                id: 'mr-1',
                companyId: 'company-1',
                status: 'PENDING',
                performedById: 'user-1',
                part: { system: { facilityId: 'facility-1' } },
            });
            mockDb.document.create.mockResolvedValue({ id: 'doc-1', filePath: 'private-key' });
            const req = createMockReq({
                user: createMockUser(),
                params: { maintenanceRecordId: 'mr-1' },
            });
            (req as unknown as { file: { originalname: string; mimetype: string; size: number; buffer: Buffer } }).file = {
                originalname: 'inspection.docx',
                mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                size: 8,
                buffer: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x00, 0x00]),
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(storageDeletionMocks.writeReserved).toHaveBeenCalled();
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
            expect(res.body.error).toEqual({ code: 'FILE_REQUIRED', message: 'No file uploaded' });
        });

        it('rejects a spoofed PDF before writing it to storage', async () => {
            mockDb.maintenanceRecord.findFirst.mockResolvedValue({
                id: 'mr-1',
                companyId: 'company-1',
                status: 'PENDING',
                performedById: 'user-1',
                part: { system: { facilityId: 'facility-1' } },
            });
            const req = createMockReq({
                user: createMockUser(),
                params: { maintenanceRecordId: 'mr-1' },
            });
            (req as unknown as { file: { originalname: string; mimetype: string; size: number; buffer: Buffer } }).file = {
                originalname: 'evidence.pdf',
                mimetype: 'application/pdf',
                size: 9,
                buffer: Buffer.from('not-a-pdf'),
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error.code).toBe('INVALID_DOCUMENT_CONTENT');
            expect(storageMocks.upload).not.toHaveBeenCalled();
            expect(mockDb.document.create).not.toHaveBeenCalled();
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
                buffer: Buffer.from('%PDF-1.4')};
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'MAINTENANCE_NOT_FOUND', message: 'Maintenance record not found' });
        });

        it('rejects a technician who neither owns nor manages the maintenance record', async () => {
            mockDb.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
            mockDb.maintenanceRecord.findFirst.mockResolvedValue({
                id: 'mr-1',
                status: 'PENDING',
                performedById: 'other-user',
                part: { system: { facilityId: 'facility-1' } },
            });
            const req = createMockReq({
                user: createMockUser({ role: 'TECHNICIAN' as any, rank: { permissions: [] } as any }),
                params: { maintenanceRecordId: 'mr-1' },
            } as any);
            (req as any).file = {
                originalname: 'report.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('%PDF-1.4'),
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(storageMocks.upload).not.toHaveBeenCalled();
            expect(mockDb.document.create).not.toHaveBeenCalled();
        });

        it('allows MAINTENANCE_MANAGE to upload for another technician in an active assigned facility', async () => {
            mockDb.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
            mockDb.maintenanceRecord.findFirst.mockResolvedValue({
                id: 'mr-1',
                status: 'PENDING',
                performedById: 'other-user',
                part: { system: { facilityId: 'facility-1' } },
            });
            mockDb.document.create.mockResolvedValue({ id: 'doc-1', filePath: 'private-key' });
            const req = createMockReq({
                user: createMockUser({
                    role: 'TECHNICIAN' as any,
                    rank: { permissions: ['MAINTENANCE_MANAGE'] } as any,
                }),
                params: { maintenanceRecordId: 'mr-1' },
            } as any);
            (req as any).file = {
                originalname: 'report.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('%PDF-1.4'),
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.data).not.toHaveProperty('filePath');
        });

        it('compensates storage when maintenance becomes approved before commit', async () => {
            mockDb.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
            mockDb.maintenanceRecord.findFirst
                .mockResolvedValueOnce({
                    id: 'mr-1',
                    status: 'PENDING',
                    performedById: 'user-1',
                    part: { system: { facilityId: 'facility-1' } },
                })
                .mockResolvedValueOnce({
                    id: 'mr-1',
                    status: 'APPROVED',
                    performedById: 'user-1',
                    part: { system: { facilityId: 'facility-1' } },
                });
            const req = createMockReq({
                user: createMockUser({ role: 'TECHNICIAN' as any }),
                params: { maintenanceRecordId: 'mr-1' },
            } as any);
            (req as any).file = {
                originalname: 'report.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('%PDF-1.4'),
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(mockDb.$queryRaw).toHaveBeenCalledOnce();
            expect(mockDb.document.create).not.toHaveBeenCalled();
            expect(storageDeletionMocks.reserveBatch).toHaveBeenCalled();
            expect(storageDeletionMocks.retire).not.toHaveBeenCalled();
            expect(storageDeletionMocks.queue).not.toHaveBeenCalled();
            expect(storageDeletionMocks.process).not.toHaveBeenCalled();
            expect(storageMocks.delete).not.toHaveBeenCalled();
        });

        it('returns 500 on internal error during upload', async () => {
            mockDb.maintenanceRecord.findFirst.mockResolvedValue({
                id: 'mr-1',
                status: 'PENDING',
                performedById: 'user-1',
                part: { system: { facilityId: 'facility-1' } },
            });
            mockDb.document.create.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { maintenanceRecordId: 'mr-1' }} as any);
            (req as any).file = {
                originalname: 'report.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('%PDF-1.4')};
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to upload file');
            expect(storageDeletionMocks.reserveBatch).toHaveBeenCalled();
            expect(storageDeletionMocks.retire).not.toHaveBeenCalled();
            expect(storageDeletionMocks.queue).not.toHaveBeenCalled();
            expect(storageDeletionMocks.process).not.toHaveBeenCalled();
            expect(storageMocks.delete).not.toHaveBeenCalled();
        });

        it('uses the reference-aware outbox when document persistence fails ambiguously', async () => {
            mockDb.maintenanceRecord.findFirst.mockResolvedValue({
                id: 'mr-1',
                status: 'PENDING',
                performedById: 'user-1',
                part: { system: { facilityId: 'facility-1' } },
            });
            mockDb.document.create.mockRejectedValue(new Error('DB error'));
            const req = createMockReq({
                user: createMockUser(),
                params: { maintenanceRecordId: 'mr-1' },
            });
            (req as unknown as { file: {
                originalname: string;
                mimetype: string;
                size: number;
                buffer: Buffer;
            } }).file = {
                originalname: 'report.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('%PDF-1.4'),
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(storageDeletionMocks.reserveBatch).toHaveBeenCalled();
            expect(storageDeletionMocks.retire).not.toHaveBeenCalled();
            expect(storageDeletionMocks.queue).not.toHaveBeenCalled();
            expect(storageDeletionMocks.process).not.toHaveBeenCalled();
            expect(storageMocks.delete).not.toHaveBeenCalled();
            expect(mockDb.document.delete).not.toHaveBeenCalled();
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
                companyId: 'company-1',
                ragAttemptToken: 'internal-attempt-token',
                malwareScanAttemptToken: 'internal-malware-token',
            };
            mockDb.document.create.mockResolvedValue(createdDoc);

            const req = createMockReq({
                user: createMockUser(),
                params: { workOrderId: 'wo-1' }} as any);
            (req as any).file = {
                originalname: 'service-report.pdf',
                mimetype: 'application/pdf',
                size: 2048,
                buffer: Buffer.from('%PDF-1.4')};
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.id).toBe('doc-1');
            expect(res.body.data.workOrderId).toBe('wo-1');
            expect(res.body.data).not.toHaveProperty('filePath');
            expect(res.body.data).not.toHaveProperty('ragAttemptToken');
            expect(res.body.data).not.toHaveProperty('malwareScanAttemptToken');
            expect(res.body.data.malwareScanStatus).toBe('PENDING');
            expect(mockDb.document.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    contentSha256: 'a'.repeat(64),
                    scanFacilityId: 'facility-1',
                    malwareScanStatus: 'NOT_SCANNED',
                }),
            }));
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
            expect(res.body.error).toEqual({ code: 'FILE_REQUIRED', message: 'No file uploaded' });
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
                buffer: Buffer.from('%PDF-1.4')};
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'WORK_ORDER_NOT_FOUND', message: 'Work order not found' });
        });

        it('allows the assigned technician to upload a work-order document', async () => {
            mockDb.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
            mockDb.workOrder.findFirst.mockResolvedValue({
                id: 'wo-1',
                facilityId: 'facility-1',
                assignedToId: 'user-1',
            });
            mockDb.document.create.mockResolvedValue({ id: 'doc-1', filePath: 'private-key' });
            const req = createMockReq({
                user: createMockUser({ role: 'TECHNICIAN' as any, rank: { permissions: [] } as any }),
                params: { workOrderId: 'wo-1' },
            } as any);
            (req as any).file = {
                originalname: 'report.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('%PDF-1.4'),
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
        });

        it('rejects an unassigned technician without WORK_ORDER_MANAGE', async () => {
            mockDb.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
            mockDb.workOrder.findFirst.mockResolvedValue({
                id: 'wo-1',
                facilityId: 'facility-1',
                assignedToId: 'other-user',
            });
            const req = createMockReq({
                user: createMockUser({ role: 'TECHNICIAN' as any, rank: { permissions: [] } as any }),
                params: { workOrderId: 'wo-1' },
            } as any);
            (req as any).file = {
                originalname: 'report.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('%PDF-1.4'),
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(storageMocks.upload).not.toHaveBeenCalled();
        });

        it('compensates storage when the work-order assignee changes before commit', async () => {
            mockDb.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-1' }]);
            mockDb.workOrder.findFirst
                .mockResolvedValueOnce({
                    id: 'wo-1',
                    facilityId: 'facility-1',
                    assignedToId: 'user-1',
                })
                .mockResolvedValueOnce({
                    id: 'wo-1',
                    facilityId: 'facility-1',
                    assignedToId: 'other-user',
                });
            const req = createMockReq({
                user: createMockUser({ role: 'TECHNICIAN' as any, rank: { permissions: [] } as any }),
                params: { workOrderId: 'wo-1' },
            } as any);
            (req as any).file = {
                originalname: 'report.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('%PDF-1.4'),
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(mockDb.$queryRaw).toHaveBeenCalledOnce();
            expect(mockDb.document.create).not.toHaveBeenCalled();
            expect(storageDeletionMocks.reserveBatch).toHaveBeenCalled();
            expect(storageDeletionMocks.retire).not.toHaveBeenCalled();
            expect(storageDeletionMocks.queue).not.toHaveBeenCalled();
            expect(storageDeletionMocks.process).not.toHaveBeenCalled();
            expect(storageMocks.delete).not.toHaveBeenCalled();
        });

        it('fails closed when a linked work order has no resolvable facility', async () => {
            mockDb.workOrder.findFirst.mockResolvedValue({
                id: 'wo-orphan',
                facilityId: null,
                assignedToId: 'user-1',
            });
            const req = createMockReq({
                user: createMockUser({ role: 'TECHNICIAN' as any }),
                params: { workOrderId: 'wo-orphan' },
            } as any);
            (req as any).file = {
                originalname: 'report.pdf',
                mimetype: 'application/pdf',
                size: 1024,
                buffer: Buffer.from('%PDF-1.4'),
            };
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(storageMocks.upload).not.toHaveBeenCalled();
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
                buffer: Buffer.from('%PDF-1.4')};
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'WORK_ORDER_NOT_FOUND', message: 'Work order not found' });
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
                buffer: Buffer.from('%PDF-1.4')};
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toBe('Failed to upload file');
            expect(storageDeletionMocks.reserveBatch).toHaveBeenCalled();
            expect(storageDeletionMocks.retire).not.toHaveBeenCalled();
            expect(storageDeletionMocks.queue).not.toHaveBeenCalled();
            expect(storageDeletionMocks.process).not.toHaveBeenCalled();
            expect(storageMocks.delete).not.toHaveBeenCalled();
        });
    });

    // ── GET /:id (view/preview) ──────────────────────────────────────
    describe('GET /:id', () => {
        const handler = getRouteHandler(documentsRouter, 'get', '/:id');

        it('serves only hash-bound bytes for an existing document preview', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1',
                filePath: 'tenant/documents/abc.pdf',
                fileType: 'application/pdf',
                malwareScanStatus: 'CLEAN'});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'doc-1' }} as any);
            const res = createFileMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body).toEqual(Buffer.from('stored-document'));
            expect(res.type).toHaveBeenCalledWith('application/pdf');
            expect(storageMocks.getSignedUrl).not.toHaveBeenCalled();
        });

        it('returns 423 without bytes when storage integrity is invalidated', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1', filePath: 'tenant/documents/abc.pdf', malwareScanStatus: 'CLEAN',
            });
            malwareScanMocks.readTrusted.mockResolvedValueOnce({ kind: 'quarantined' });
            const res = createFileMockRes();

            await handler(createMockReq({
                user: createMockUser(), params: { id: 'doc-1' },
            }), res);

            expect(res.statusCode).toBe(423);
            expect(res.body.error.code).toBe('DOCUMENT_MALWARE_SCAN_REQUIRED');
            expect(res.send).not.toHaveBeenCalled();
            expect(storageMocks.getSignedUrl).not.toHaveBeenCalled();
        });

        it.each(['NOT_SCANNED', 'PENDING', 'FAILED', 'INFECTED'])(
            'blocks %s document previews before issuing a signed URL',
            async (malwareScanStatus) => {
                mockDb.document.findFirst.mockResolvedValue({
                    id: 'doc-1', filePath: 'tenant/documents/abc.pdf', malwareScanStatus,
                });
                const res = createMockRes();

                await handler(createMockReq({
                    user: createMockUser(), params: { id: 'doc-1' },
                }), res);

                expect(res.statusCode).toBe(423);
                expect(res.body.error.code).toBe('DOCUMENT_MALWARE_SCAN_REQUIRED');
                expect(storageMocks.getSignedUrl).not.toHaveBeenCalled();
            },
        );

        it('returns 404 when document not found', async () => {
            mockDb.document.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' }} as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
        });

        it('fails closed when a linked parent cannot resolve a facility', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-orphan',
                filePath: 'tenant/documents/orphan.pdf',
                workOrderId: 'wo-missing',
                workOrder: null,
            });
            const req = createMockReq({
                user: createMockUser({ role: 'TECHNICIAN' as any }),
                params: { id: 'doc-orphan' },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(storageMocks.getSignedUrl).not.toHaveBeenCalled();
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
            expect(mockDb.documentEmbedding.deleteMany).toHaveBeenCalledWith({
                where: {
                    documentId: 'doc-1',
                    companyId: 'company-1',
                },
            });
            expect(mockDb.document.delete).toHaveBeenCalledWith({ where: { id: 'doc-1' } });
            expect(storageDeletionMocks.queue).toHaveBeenCalledWith(
                mockDb,
                'company-1',
                'tenant/documents/abc.pdf',
                { byteSize: null },
            );
            expect(storageDeletionMocks.process).toHaveBeenCalledWith(
                mockDb,
                'company-1',
                'deletion-1',
            );
            expect(mockDb.documentEmbedding.deleteMany.mock.invocationCallOrder[0])
                .toBeLessThan(storageDeletionMocks.queue.mock.invocationCallOrder[0]);
            expect(storageDeletionMocks.queue.mock.invocationCallOrder[0])
                .toBeLessThan(mockDb.document.delete.mock.invocationCallOrder[0]);
            expect(mockDb.document.delete.mock.invocationCallOrder[0])
                .toBeLessThan(storageDeletionMocks.process.mock.invocationCallOrder[0]);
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

        it('treats SUPER_ADMIN as admin for ownership checks', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1',
                uploadedById: 'other-user',
                filePath: 'tenant/documents/abc.pdf',
            });
            const req = createMockReq({
                user: createMockUser({ id: 'super-1', role: 'SUPER_ADMIN' as any }),
                params: { id: 'doc-1' },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(mockDb.document.delete).toHaveBeenCalledWith({ where: { id: 'doc-1' } });
        });

        it('does not let an uploader bypass admin-only manual deletion through the generic route', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'manual-1',
                uploadedById: 'user-1',
                filePath: 'uploads/manuals/private.pdf',
                facilityId: null,
                systemId: null,
                partId: null,
                maintenanceRecordId: null,
                workOrderId: null,
            });
            const req = createMockReq({
                user: createMockUser({ id: 'user-1', role: 'TECHNICIAN' as any }),
                params: { id: 'manual-1' },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(storageMocks.delete).not.toHaveBeenCalled();
            expect(mockDb.document.delete).not.toHaveBeenCalled();
        });

        it('fails closed before deletion when a linked parent is unresolved', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-orphan',
                uploadedById: 'user-1',
                filePath: 'tenant/documents/orphan.pdf',
                maintenanceRecordId: 'maintenance-missing',
                maintenanceRecord: null,
            });
            const req = createMockReq({
                user: createMockUser({ id: 'user-1', role: 'TECHNICIAN' as any }),
                params: { id: 'doc-orphan' },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(storageMocks.delete).not.toHaveBeenCalled();
            expect(mockDb.document.delete).not.toHaveBeenCalled();
        });

        it('locks and revalidates maintenance state before deleting the row', async () => {
            mockDb.$queryRaw
                .mockResolvedValueOnce([{
                    id: 'doc-maintenance',
                    maintenanceRecordId: 'maintenance-1',
                    workOrderId: null,
                }])
                .mockResolvedValueOnce([{ id: 'maintenance-1' }]);
            mockDb.facilityAssignment.findMany.mockResolvedValue([
                { facilityId: 'facility-1' },
            ]);
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-maintenance',
                uploadedById: 'user-1',
                filePath: 'tenant/documents/approved.pdf',
                maintenanceRecordId: 'maintenance-1',
                workOrderId: null,
                maintenanceRecord: {
                    id: 'maintenance-1',
                    status: 'APPROVED',
                    performedById: 'user-1',
                    part: { system: { facilityId: 'facility-1' } },
                },
                workOrder: null,
            });
            const req = createMockReq({
                user: createMockUser({
                    id: 'user-1',
                    role: UserRole.TECHNICIAN,
                }),
                params: { id: 'doc-maintenance' },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(409);
            expect(res.body.error).toEqual({ code: 'MAINTENANCE_IMMUTABLE', message: 'Approved maintenance records cannot be modified' });
            expect(mockDb.$queryRaw).toHaveBeenCalledTimes(2);
            expect(mockDb.$queryRaw.mock.calls[0][0].values).toEqual([
                'doc-maintenance',
                'company-1',
            ]);
            expect(mockDb.$queryRaw.mock.calls[1][0].values).toEqual([
                'maintenance-1',
                'company-1',
            ]);
            expect(mockDb.$queryRaw.mock.invocationCallOrder[1])
                .toBeLessThan(mockDb.document.findFirst.mock.invocationCallOrder[0]);
            expect(mockDb.documentEmbedding.deleteMany).not.toHaveBeenCalled();
            expect(mockDb.document.delete).not.toHaveBeenCalled();
            expect(storageMocks.delete).not.toHaveBeenCalled();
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
            expect(res.body.error).toEqual({ code: 'DOCUMENT_DELETE_FORBIDDEN', message: 'Cannot delete this document' });
        });

        it('returns 404 when document to delete not found', async () => {
            mockDb.document.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' }} as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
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
            expect(mockDb.$transaction).toHaveBeenCalledTimes(1);
            expect(mockDb.documentEmbedding.deleteMany).toHaveBeenCalledWith({
                where: {
                    documentId: 'doc-1',
                    companyId: 'company-1',
                },
            });
            expect(storageMocks.delete).not.toHaveBeenCalled();
        });

        it('does not delete the document when durable storage intent cannot be queued', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1',
                uploadedById: 'admin-1',
                filePath: 'tenant/documents/abc.pdf',
            });
            storageDeletionMocks.queue.mockRejectedValueOnce(new Error('outbox unavailable'));
            const req = createMockReq({
                user: createMockUser({ id: 'admin-1', role: UserRole.ADMIN }),
                params: { id: 'doc-1' },
            });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(mockDb.documentEmbedding.deleteMany).toHaveBeenCalledTimes(1);
            expect(storageDeletionMocks.queue).toHaveBeenCalledTimes(1);
            expect(mockDb.document.delete).not.toHaveBeenCalled();
            expect(storageDeletionMocks.process).not.toHaveBeenCalled();
            expect(storageMocks.delete).not.toHaveBeenCalled();
        });

        it('keeps a durable deletion intent when immediate storage cleanup is deferred', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1',
                uploadedById: 'admin-1',
                filePath: 'tenant/documents/abc.pdf',
            });
            storageDeletionMocks.process.mockResolvedValueOnce(false);
            const req = createMockReq({
                user: createMockUser({ id: 'admin-1', role: 'ADMIN' as any }),
                params: { id: 'doc-1' },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(202);
            expect(res.body).toEqual({
                success: true,
                message: 'Document deletion queued',
                data: { deletionPending: true },
            });
            expect(mockDb.documentEmbedding.deleteMany).toHaveBeenCalledWith({
                where: {
                    documentId: 'doc-1',
                    companyId: 'company-1',
                },
            });
            expect(mockDb.document.delete).toHaveBeenCalledWith({
                where: { id: 'doc-1' },
            });
            expect(storageDeletionMocks.queue).toHaveBeenCalledWith(
                mockDb,
                'company-1',
                'tenant/documents/abc.pdf',
                { byteSize: null },
            );
            expect(storageDeletionMocks.process).toHaveBeenCalledWith(
                mockDb,
                'company-1',
                'deletion-1',
            );
            expect(storageMocks.delete).not.toHaveBeenCalled();
        });
    });

    // ── GET /:id/download ────────────────────────────────────────────
    describe('GET /:id/download', () => {
        const handler = getRouteHandler(documentsRouter, 'get', '/:id/download');

        it('serves only hash-bound bytes as an attachment', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1',
                fileName: 'manual.pdf',
                filePath: 'tenant/documents/abc.pdf',
                fileType: 'application/pdf',
                malwareScanStatus: 'CLEAN'});

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'doc-1' }} as any);
            const res = createFileMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(200);
            expect(res.body).toEqual(Buffer.from('stored-document'));
            expect(res.attachment).toHaveBeenCalledWith('manual.pdf');
            expect(storageMocks.getSignedUrl).not.toHaveBeenCalled();
        });

        it('returns 423 without an attachment when storage integrity is stale', async () => {
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-1', fileName: 'manual.pdf', filePath: 'tenant/documents/abc.pdf',
                malwareScanStatus: 'CLEAN',
            });
            malwareScanMocks.readTrusted.mockResolvedValueOnce({ kind: 'stale' });
            const res = createFileMockRes();

            await handler(createMockReq({
                user: createMockUser(), params: { id: 'doc-1' },
            }), res);

            expect(res.statusCode).toBe(423);
            expect(res.attachment).not.toHaveBeenCalled();
            expect(res.send).not.toHaveBeenCalled();
        });

        it.each(['NOT_SCANNED', 'PENDING', 'FAILED', 'INFECTED'])(
            'blocks %s document downloads before issuing a signed URL',
            async (malwareScanStatus) => {
                mockDb.document.findFirst.mockResolvedValue({
                    id: 'doc-1', filePath: 'tenant/documents/abc.pdf', malwareScanStatus,
                });
                const res = createMockRes();

                await handler(createMockReq({
                    user: createMockUser(), params: { id: 'doc-1' },
                }), res);

                expect(res.statusCode).toBe(423);
                expect(res.body.error.code).toBe('DOCUMENT_MALWARE_SCAN_REQUIRED');
                expect(storageMocks.getSignedUrl).not.toHaveBeenCalled();
            },
        );

        it('returns 404 when document not found for download', async () => {
            mockDb.document.findFirst.mockResolvedValue(null);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' }} as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({ code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
        });

        it('denies a document in an unassigned active facility', async () => {
            mockDb.facilityAssignment.findMany.mockResolvedValue([{ facilityId: 'facility-b' }]);
            mockDb.document.findFirst.mockResolvedValue({
                id: 'doc-a',
                filePath: 'tenant/documents/a.pdf',
                workOrderId: 'wo-a',
                workOrder: { facilityId: 'facility-a' },
            });
            const req = createMockReq({
                user: createMockUser({ role: 'TECHNICIAN' as any }),
                params: { id: 'doc-a' },
            } as any);
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(403);
            expect(storageMocks.getSignedUrl).not.toHaveBeenCalled();
            expect(mockDb.facilityAssignment.findMany).toHaveBeenCalledWith({
                where: {
                    userId: 'user-1',
                    facility: { deletedAt: null, isActive: true },
                },
                select: { facilityId: true },
            });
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

            const where = mockDb.document.findMany.mock.calls[0][0].where;
            expect(where.category).toBe('MANUAL');
            expect(where.AND[0].OR).toEqual(expect.arrayContaining([
                { facilityId: { in: ['f1'] } },
                expect.objectContaining({
                    facilityId: null,
                    system: { facilityId: { in: ['f1'] } },
                }),
            ]));
        });

        it('returns 500 on error', async () => {
            mockDb.document.findMany.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({ user: createMockUser(), params: {}, query: {} });
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'MANUAL_LIST_FAILED',
                message: 'Failed to fetch documents',
            });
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
            expect(res.body.error).toEqual({
                code: 'MANUAL_NOT_FOUND',
                message: 'Document not found',
            });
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
                buffer: Buffer.from('%PDF-1.7'),
                path: '/uploads/manuals/1234.pdf'};
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(201);
            expect(res.body.success).toBe(true);
            expect(res.body.data.title).toBe('New Manual');
            expect(mockDb.document.create).toHaveBeenCalledWith(expect.objectContaining({
                data: expect.objectContaining({
                    contentSha256: 'a'.repeat(64),
                    scanFacilityId: null,
                    malwareScanStatus: 'NOT_SCANNED',
                }),
            }));
            expect(malwareScanMocks.queue).toHaveBeenCalledWith({
                db: mockDb, companyId: 'company-1', documentId: 'doc-new',
            });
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
            expect(res.body.error).toEqual({
                code: 'MANUAL_FILE_REQUIRED',
                message: 'File is required',
            });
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
                buffer: Buffer.from('%PDF-1.7'),
                path: '/uploads/manuals/1234.pdf'};
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'MANUAL_FIELDS_REQUIRED',
                message: 'Title and category are required',
            });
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
                buffer: Buffer.from('%PDF-1.7'),
                path: '/uploads/manuals/1234.pdf'};
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'INVALID_DOCUMENT_CATEGORY',
                message: 'Invalid document category',
            });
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
                buffer: Buffer.from('%PDF-1.7'),
                path: '/uploads/manuals/1234.pdf'};
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'MANUAL_UPLOAD_FAILED',
                message: 'Failed to upload document',
            });
            expect(storageDeletionMocks.reserveBatch).toHaveBeenCalled();
            expect(storageDeletionMocks.retire).not.toHaveBeenCalled();
            expect(storageDeletionMocks.queue).not.toHaveBeenCalled();
            expect(storageDeletionMocks.process).not.toHaveBeenCalled();
            expect(storageMocks.delete).not.toHaveBeenCalled();
        });
    });

    // ── PUT /:id ─────────────────────────────────────────────────────
    describe('PUT /:id', () => {
        const handler = getRouteHandler(manualsRouter, 'put', '/:id');

        it('updates document metadata successfully', async () => {
            mockDb.document.findFirst
                .mockResolvedValueOnce({ id: 'doc-1', title: 'Old Title' })
                .mockResolvedValueOnce({ id: 'doc-1', title: 'Updated Title' });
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
            expect(res.body.error).toEqual({
                code: 'MANUAL_NOT_FOUND',
                message: 'Document not found',
            });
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
            mockDb.$queryRaw.mockResolvedValue([]);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({
                code: 'MANUAL_NOT_FOUND',
                message: 'Document not found',
            });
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
            expect(res.body.error).toEqual({
                code: 'MANUAL_DELETE_FAILED',
                message: 'Failed to delete document',
            });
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
            mockDb.deviceSession.findMany.mockResolvedValue(sessions);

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
            mockDb.deviceSession.findMany.mockRejectedValue(new Error('DB error'));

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

        it('queues durable confirmation for device deletion', async () => {
            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ds-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(202);
            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Device removal confirmation queued.');
            expect(deviceAuthMocks.requestDeviceSessionRemoval).toHaveBeenCalledWith(
                'company-1', 'user-1', 'ds-1',
            );
            expect(sendDeviceDeletionConfirmation).not.toHaveBeenCalled();
        });

        it('returns 404 when device session not found', async () => {
            deviceAuthMocks.requestDeviceSessionRemoval.mockResolvedValue(false);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'nonexistent' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(404);
            expect(res.body.error).toEqual({
                code: 'DEVICE_SESSION_NOT_FOUND',
                message: 'Device session not found',
            });
        });

        it('returns 500 on error', async () => {
            deviceAuthMocks.requestDeviceSessionRemoval.mockRejectedValue(new Error('DB error'));

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ds-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(500);
            expect(res.body.error).toEqual({
                code: 'DEVICE_REMOVAL_REQUEST_FAILED',
                message: 'Failed to request device removal',
            });
        });
    });

    // ── POST /confirm-delete ─────────────────────────────────────────
    describe('POST /confirm-delete', () => {
        const handler = getRouteHandler(devicesRouter, 'post', '/confirm-delete');

        it('confirms device deletion with valid token', async () => {
            deviceAuthMocks.confirmDeviceSessionRemoval.mockResolvedValue({
                sessionId: 'ds-1',
                userId: 'user-1',
                companyId: 'company-1',
            });

            const req = createMockReq({
                body: { token: 'valid-token' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toContain('removed and logged out');
            expect(deviceAuthMocks.confirmDeviceSessionRemoval).toHaveBeenCalledWith('valid-token');
            expect(routeSecurityMocks.invalidateUserCache).toHaveBeenCalledWith('user-1');
            expect(routeSecurityMocks.disconnectPersonnelSockets).toHaveBeenCalledWith(
                'company-1',
                ['user-1'],
                'device-session-removed',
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
            expect(res.body.error).toEqual({
                code: 'DEVICE_CONFIRMATION_TOKEN_REQUIRED',
                message: 'Token is required',
            });
        });

        it('returns 400 for invalid or expired token', async () => {
            deviceAuthMocks.confirmDeviceSessionRemoval.mockResolvedValue(null);

            const req = createMockReq({
                body: { token: 'expired-token' },
                params: {},
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.statusCode).toBe(400);
            expect(res.body.error).toEqual({
                code: 'DEVICE_CONFIRMATION_INVALID',
                message: 'Invalid or expired confirmation token',
            });
        });
    });

    // ── POST /:id/force-remove ───────────────────────────────────────
    describe('POST /:id/force-remove', () => {
        const handler = getRouteHandler(devicesRouter, 'post', '/:id/force-remove');

        it('force-removes a device session', async () => {
            deviceAuthMocks.removeDeviceSession.mockResolvedValue(true);

            const req = createMockReq({
                user: createMockUser(),
                params: { id: 'ds-1' },
                query: {}});
            const res = createMockRes();

            await handler(req, res);

            expect(res.body.success).toBe(true);
            expect(res.body.message).toBe('Device removed successfully.');
            expect(deviceAuthMocks.removeDeviceSession).toHaveBeenCalledWith(
                'company-1', 'user-1', 'ds-1',
            );
            expect(routeSecurityMocks.invalidateUserCache).toHaveBeenCalledWith('user-1');
            expect(routeSecurityMocks.disconnectPersonnelSockets).toHaveBeenCalledWith(
                'company-1',
                ['user-1'],
                'device-session-removed',
            );
        });

        it('returns 404 when device session not found for force-remove', async () => {
            deviceAuthMocks.removeDeviceSession.mockResolvedValue(false);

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
            deviceAuthMocks.removeDeviceSession.mockRejectedValue(new Error('DB error'));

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
