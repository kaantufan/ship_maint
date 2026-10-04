import { MaintenanceStatus, UserRole } from '@prisma/client';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
    mockGetTenantPrisma,
    mockValidationResult,
    mockProcessImage,
    mockPrepareImage,
    mockDeletePhoto,
    mockCompressionRatio,
    mockReadPhoto,
    mockQueueStorageDeletion,
    mockProcessStorageDeletion,
    mockReserveStorageUploadsForWrite,
    mockRetireStorageUploadReservation,
    mockWriteReservedStorageUpload,
    mockLockTenantQuotaBoundary,
} = vi.hoisted(() => ({
    mockGetTenantPrisma: vi.fn(),
    mockValidationResult: vi.fn(),
    mockProcessImage: vi.fn(),
    mockPrepareImage: vi.fn(),
    mockDeletePhoto: vi.fn(),
    mockCompressionRatio: vi.fn(),
    mockReadPhoto: vi.fn(),
    mockQueueStorageDeletion: vi.fn(),
    mockProcessStorageDeletion: vi.fn(),
    mockReserveStorageUploadsForWrite: vi.fn(),
    mockRetireStorageUploadReservation: vi.fn(),
    mockWriteReservedStorageUpload: vi.fn(),
    mockLockTenantQuotaBoundary: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('../config/logger', () => ({
    default: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

function passThrough(_req: any, _res: any, next: any) {
    next?.();
}

vi.mock('../middleware', () => ({
    authenticate: passThrough,
    validateMaintenanceCreate: passThrough,
    validateMaintenanceReview: passThrough,
    validateMaintenanceUpdate: passThrough,
}));

vi.mock('../middleware/requireRole', () => ({ requireRole: () => passThrough }));

vi.mock('express-validator', () => {
    const body = () => {
        const chain: any = (_req: any, _res: any, next: any) => next?.();
        chain.isString = () => chain;
        chain.trim = () => chain;
        chain.isLength = () => chain;
        return chain;
    };
    return { body, validationResult: mockValidationResult };
});

vi.mock('../services/maintenanceService', () => ({
    createMaintenanceRecord: vi.fn(),
    updateMaintenanceRecord: vi.fn(),
    reviewMaintenanceRecord: vi.fn(),
    deleteMaintenanceRecord: vi.fn(),
}));

vi.mock('../services/workOrderService', () => {
    class BusinessRuleError extends Error {}
    class OptimisticLockError extends Error {}
    return { BusinessRuleError, OptimisticLockError };
});

vi.mock('../services/photoService', () => ({
    photoService: {
        processImage: mockProcessImage,
        prepareImage: mockPrepareImage,
        deletePhoto: mockDeletePhoto,
        getCompressionRatio: mockCompressionRatio,
        readPhoto: mockReadPhoto,
    },
}));
vi.mock('../services/storageDeletionOutboxService', () => ({
    enforceStorageReferenceWriteDeadline: vi.fn().mockResolvedValue(undefined),
    STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS: { maxWait: 10_000, timeout: 60_000 },
    queueStorageDeletion: mockQueueStorageDeletion,
    processStorageDeletion: mockProcessStorageDeletion,
    reserveStorageUploadsForWrite: mockReserveStorageUploadsForWrite,
    retireStorageUploadReservation: mockRetireStorageUploadReservation,
    writeReservedStorageUpload: mockWriteReservedStorageUpload,
}));
vi.mock('../services/storageService', () => ({ getStorageService: () => ({ write: vi.fn() }) }));
vi.mock('../services/tenantQuotaService', () => ({
    LEGACY_MAINTENANCE_PHOTO_RESERVATION_BYTES: 10n * 1024n * 1024n,
    lockTenantQuotaBoundary: mockLockTenantQuotaBoundary,
}));

import maintenanceRouter from './maintenance';

function getRouteHandler(method: string, path: string) {
    for (const layer of (maintenanceRouter as any).stack) {
        if (layer.route?.path === path && layer.route.methods[method]) {
            return layer.route.stack[layer.route.stack.length - 1].handle;
        }
    }
    throw new Error(`Route ${method} ${path} not found`);
}

function getRouteStack(method: string, path: string) {
    for (const layer of (maintenanceRouter as any).stack) {
        if (layer.route?.path === path && layer.route.methods[method]) {
            return layer.route.stack;
        }
    }
    throw new Error(`Route ${method} ${path} not found`);
}

async function runPhotoWriteRoute(
    method: 'post' | 'patch' | 'delete',
    path: string,
    req: any,
    res: any
) {
    const stack = getRouteStack(method, path);
    let authorized = false;
    await stack[1].handle(req, res, () => {
        authorized = true;
    });
    if (authorized) {
        await stack[stack.length - 1].handle(req, res);
    }
}

async function postMultipartPhoto(
    user: ReturnType<typeof makeUser>,
    file: { bytes: Uint8Array; type: string; name: string }
) {
    const app = express();
    app.use((req, _res, next) => {
        req.user = user as any;
        next();
    });
    app.use(maintenanceRouter);

    const server = app.listen(0);
    await new Promise<void>((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
    });

    try {
        const address = server.address() as AddressInfo;
        const form = new (globalThis as any).FormData();
        form.append(
            'photos',
            new (globalThis as any).Blob([file.bytes], { type: file.type }),
            file.name
        );
        const response = await (globalThis as any).fetch(
            `http://127.0.0.1:${address.port}/maintenance-1/photos`,
            { method: 'POST', body: form }
        );
        return { status: response.status, body: await response.json() };
    } finally {
        await new Promise<void>((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
        });
    }
}

function makeResponse() {
    const res: any = { statusCode: 200, body: undefined, locals: {} };
    res.status = vi.fn((status: number) => {
        res.statusCode = status;
        return res;
    });
    res.json = vi.fn((body: unknown) => {
        res.body = body;
        return res;
    });
    res.send = vi.fn((body: unknown) => {
        res.body = body;
        return res;
    });
    res.setHeader = vi.fn();
    return res;
}

function makeUser(
    role: UserRole = UserRole.TECHNICIAN,
    overrides: Record<string, unknown> = {}
) {
    return {
        id: 'user-1',
        companyId: 'company-1',
        role,
        name: 'User',
        email: 'user@example.com',
        rank: null,
        ...overrides,
    };
}

function parent(overrides: Record<string, unknown> = {}) {
    return {
        id: 'maintenance-1',
        status: MaintenanceStatus.PENDING,
        performedById: 'user-1',
        part: { system: { facilityId: 'facility-1' } },
        ...overrides,
    };
}

function makeDb() {
    const db = {
        facilityAssignment: {
            findMany: vi.fn().mockResolvedValue([{ facilityId: 'facility-1' }]),
        },
        facility: { findFirst: vi.fn().mockResolvedValue({ id: 'facility-1' }) },
        maintenanceRecord: {
            findFirst: vi.fn().mockResolvedValue(parent()),
            findMany: vi.fn().mockResolvedValue([]),
            count: vi.fn().mockResolvedValue(0),
        },
        photo: {
            findMany: vi.fn().mockResolvedValue([]),
            findFirst: vi.fn().mockResolvedValue({
                id: 'photo-1',
                filePath: 'company-1/maintenance-photos/photo-1.jpg',
                fileSize: 15n,
            }),
            count: vi.fn().mockResolvedValue(0),
            create: vi.fn().mockResolvedValue({ id: 'photo-1' }),
            update: vi.fn().mockResolvedValue({ id: 'photo-1', caption: 'caption' }),
            delete: vi.fn().mockResolvedValue({ id: 'photo-1' }),
        },
        $queryRaw: vi.fn().mockResolvedValue([{ id: 'maintenance-1' }]),
        $transaction: vi.fn(),
    } as any;
    db.$transaction.mockImplementation(async (callback: (tx: any) => unknown) => callback(db));
    return db;
}

let db: ReturnType<typeof makeDb>;

beforeEach(() => {
    vi.clearAllMocks();
    db = makeDb();
    mockGetTenantPrisma.mockReturnValue(db);
    mockValidationResult.mockReturnValue({ isEmpty: () => true, array: () => [] });
    mockProcessImage.mockResolvedValue({
        fileName: 'photo-1.jpg',
        filePath: 'company-1/maintenance-photos/photo-1.jpg',
        originalSize: 200,
        processedSize: 100,
    });
    mockPrepareImage.mockResolvedValue({
        fileName: 'photo-1.jpg',
        buffer: Buffer.from('processed-image'),
        contentType: 'image/jpeg',
        originalSize: 200,
        processedSize: 100,
        width: 100,
        height: 100,
    });
    mockReserveStorageUploadsForWrite.mockImplementation(async (_db, companyId, uploads) => (
        uploads.map((upload: { filename: string; byteSize: number | bigint }) => ({
            id: `reservation-${upload.filename}`,
            generation: 0,
            objectKey: `${companyId}/maintenance-photos/${upload.filename}`,
            byteSize: BigInt(upload.byteSize),
        }))
    ));
    mockRetireStorageUploadReservation.mockResolvedValue(undefined);
    mockWriteReservedStorageUpload.mockResolvedValue(undefined);
    mockLockTenantQuotaBoundary.mockResolvedValue(undefined);
    mockCompressionRatio.mockReturnValue('50.0%');
    mockDeletePhoto.mockResolvedValue(undefined);
    mockReadPhoto.mockResolvedValue(Buffer.from('photo-bytes'));
    mockQueueStorageDeletion.mockResolvedValue({ id: 'deletion-1' });
    mockProcessStorageDeletion.mockResolvedValue(true);
});

describe('maintenance photo authorization and compensation', () => {
    it('removes nested photo and document storage paths from maintenance responses', async () => {
        const record = {
            id: 'maintenance-1',
            photos: [{
                id: 'photo-1',
                fileName: 'photo-1.jpg',
                filePath: 'company-1/maintenance-photos/photo-1.jpg',
            }],
            documents: [{
                id: 'document-1',
                fileName: 'manual.pdf',
                filePath: 'uploads/manuals/private-manual.pdf',
            }],
        };
        db.maintenanceRecord.findMany.mockResolvedValue([record]);
        db.maintenanceRecord.findFirst.mockResolvedValue(record);

        const listRes = makeResponse();
        await getRouteHandler('get', '/')(
            { user: makeUser(UserRole.MANAGER), query: {}, params: {} } as any,
            listRes,
        );
        const detailRes = makeResponse();
        await getRouteHandler('get', '/:id')(
            { user: makeUser(UserRole.MANAGER), query: {}, params: { id: 'maintenance-1' } } as any,
            detailRes,
        );

        for (const response of [listRes.body.data[0], detailRes.body.data]) {
            expect(response.photos[0]).not.toHaveProperty('filePath');
            expect(response.photos[0].url).toBe(
                '/api/maintenance/maintenance-1/photos/photo-1/download',
            );
            expect(response.documents[0]).not.toHaveProperty('filePath');
            expect(JSON.stringify(response)).not.toContain('/uploads/');
        }
    });

    it('returns protected photo URLs without exposing storage paths', async () => {
        db.photo.findMany.mockResolvedValue([{
            id: 'photo-1',
            fileName: 'photo-1.jpg',
            filePath: 'company-1/maintenance-photos/photo-1.jpg',
            caption: null,
            createdAt: new Date('2026-07-14T10:00:00.000Z'),
        }]);
        const req: any = {
            user: makeUser(),
            params: { id: 'maintenance-1' },
        };
        const res = makeResponse();

        await getRouteHandler('get', '/:id/photos')(req, res);

        expect(res.body.data).toEqual([expect.objectContaining({
            id: 'photo-1',
            url: '/api/maintenance/maintenance-1/photos/photo-1/download',
        })]);
        expect(res.body.data[0]).not.toHaveProperty('filePath');
    });

    it('streams an authorized photo privately without exposing its storage path', async () => {
        db.photo.findFirst.mockResolvedValue({
            id: 'photo-1',
            fileName: 'photo-1.jpg',
            filePath: 'company-1/maintenance-photos/photo-1.jpg',
        });
        const req: any = {
            user: makeUser(),
            params: { id: 'maintenance-1', photoId: 'photo-1' },
        };
        const res: any = makeResponse();
        res.setHeader = vi.fn();
        res.type = vi.fn(() => res);

        await getRouteHandler('get', '/:id/photos/:photoId/download')(req, res);

        expect(db.photo.findFirst).toHaveBeenCalledWith({
            where: {
                id: 'photo-1',
                maintenanceRecordId: 'maintenance-1',
                companyId: 'company-1',
            },
            select: { id: true, fileName: true, filePath: true },
        });
        expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
        expect(res.setHeader).toHaveBeenCalledWith('Pragma', 'no-cache');
        expect(mockReadPhoto).toHaveBeenCalledWith(
            'company-1/maintenance-photos/photo-1.jpg',
            'company-1',
        );
        expect(res.body).toEqual(Buffer.from('photo-bytes'));
    });

    it('does not query photo metadata when the parent facility is inaccessible', async () => {
        db.maintenanceRecord.findFirst.mockResolvedValue(null);
        const req: any = {
            user: makeUser(),
            params: { id: 'foreign-maintenance', photoId: 'foreign-photo' },
        };
        const res: any = makeResponse();

        await getRouteHandler('get', '/:id/photos/:photoId/download')(req, res);

        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({
            error: {
                code: 'MAINTENANCE_NOT_FOUND',
                message: 'Maintenance record not found',
            },
        });
        expect(db.photo.findFirst).not.toHaveBeenCalled();
        expect(JSON.stringify(res.body)).not.toContain('foreign-photo');
    });

    it('places write authorization before Multer parses the request body', () => {
        const stack = getRouteStack('post', '/:id/photos');

        expect(stack[1].handle.name).toBe('authorizeMaintenancePhotoWriteMiddleware');
        expect(stack[2].handle.name).toBe('multerMiddleware');
    });

    it('rejects an unauthorized multipart request before validating its file type', async () => {
        const result = await postMultipartPhoto(makeUser(UserRole.VIEWER), {
            bytes: new TextEncoder().encode('not-an-image'),
            type: 'text/plain',
            name: 'payload.txt',
        });

        expect(result.status).toBe(403);
        expect(result.body).toEqual({
            error: {
                code: 'MAINTENANCE_PHOTO_WRITE_FORBIDDEN',
                message: 'You do not have permission to modify maintenance photos',
            },
        });
        expect(mockPrepareImage).not.toHaveBeenCalled();
    });

    it('returns the standard 415 contract for an unsupported multipart file', async () => {
        const result = await postMultipartPhoto(makeUser(), {
            bytes: new TextEncoder().encode('not-an-image'),
            type: 'text/plain',
            name: 'payload.txt',
        });

        expect(result.status).toBe(415);
        expect(result.body).toEqual({
            error: {
                code: 'UNSUPPORTED_PHOTO_TYPE',
                message: 'Invalid file type. Allowed: JPEG, PNG, WebP',
            },
        });
    });

    it('returns the standard 413 contract when a multipart file exceeds 10 MB', async () => {
        const result = await postMultipartPhoto(makeUser(), {
            bytes: new Uint8Array((10 * 1024 * 1024) + 1),
            type: 'image/jpeg',
            name: 'oversized.jpg',
        });

        expect(result.status).toBe(413);
        expect(result.body).toEqual({
            error: {
                code: 'PHOTO_TOO_LARGE',
                message: 'Photo must be 10 MB or smaller',
            },
        });
    });

    it('hides photos when the maintenance parent is outside the assigned facility', async () => {
        db.maintenanceRecord.findFirst.mockResolvedValue(null);
        const res = makeResponse();

        await getRouteHandler('get', '/:id/photos')(
            {
                user: makeUser(UserRole.VIEWER),
                params: { id: 'foreign-maintenance' },
            } as any,
            res
        );

        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({
            error: { code: 'MAINTENANCE_NOT_FOUND', message: 'Maintenance record not found' },
        });
        expect(db.photo.findMany).not.toHaveBeenCalled();
    });

    it.each([UserRole.VIEWER, UserRole.REQUESTER])(
        'denies photo writes to %s even when the user owns the record',
        async (role) => {
            const res = makeResponse();

            await runPhotoWriteRoute('post', '/:id/photos',
                {
                    user: makeUser(role),
                    params: { id: 'maintenance-1' },
                    files: [{ buffer: Buffer.from('image'), originalname: 'photo.jpg' }],
                } as any, res
            );

            expect(res.statusCode).toBe(403);
            expect(res.body.error.code).toBe('MAINTENANCE_PHOTO_WRITE_FORBIDDEN');
            expect(mockPrepareImage).not.toHaveBeenCalled();
        }
    );

    it('allows a pending record owner to upload a photo', async () => {
        const res = makeResponse();

        await runPhotoWriteRoute('post', '/:id/photos',
            {
                user: makeUser(),
                params: { id: 'maintenance-1' },
                files: [{ buffer: Buffer.from('image'), originalname: 'photo.jpg' }],
            } as never, res
        );

        expect(res.statusCode).toBe(201);
        expect(db.$transaction).toHaveBeenCalledWith(
            expect.any(Function),
            { maxWait: 10_000, timeout: 60_000 },
        );
        expect(db.photo.create).toHaveBeenCalledOnce();
        expect(mockReserveStorageUploadsForWrite).toHaveBeenCalledWith(
            db,
            'company-1',
            [{ category: 'maintenance-photos', filename: 'photo-1.jpg', byteSize: 15 }],
        );
        expect(db.photo.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ fileSize: 15n, companyId: 'company-1' }),
        });
    });

    it('keeps the durable upload reservation and rejects the reference when the subscription storage limit is reached', async () => {
        mockReserveStorageUploadsForWrite.mockRejectedValueOnce(Object.assign(
            new Error('The subscription storage allowance would be exceeded.'),
            { code: 'SUBSCRIPTION_STORAGE_LIMIT_REACHED' },
        ));
        const res = makeResponse();

        await runPhotoWriteRoute('post', '/:id/photos', {
            user: makeUser(),
            params: { id: 'maintenance-1' },
            files: [{ buffer: Buffer.from('image'), originalname: 'photo.jpg' }],
        } as never, res);

        expect(res.statusCode).toBe(413);
        expect(res.body.error.code).toBe('SUBSCRIPTION_STORAGE_LIMIT_REACHED');
        expect(db.photo.create).not.toHaveBeenCalled();
        expect(mockRetireStorageUploadReservation).not.toHaveBeenCalled();
    });

    it('prepares the full batch before one reservation transaction and completes every write before reference commit', async () => {
        const releaseWrites: Array<() => void> = [];
        mockPrepareImage
            .mockResolvedValueOnce({
                fileName: 'photo-1.jpg', buffer: Buffer.from('one'), contentType: 'image/jpeg',
                originalSize: 200, processedSize: 100, width: 100, height: 100,
            })
            .mockResolvedValueOnce({
                fileName: 'photo-2.jpg', buffer: Buffer.from('two'), contentType: 'image/jpeg',
                originalSize: 200, processedSize: 100, width: 100, height: 100,
            });
        mockWriteReservedStorageUpload.mockImplementation(() => new Promise<void>((resolve) => {
            releaseWrites.push(resolve);
        }));
        const res = makeResponse();

        const request = runPhotoWriteRoute('post', '/:id/photos', {
            user: makeUser(),
            params: { id: 'maintenance-1' },
            files: [
                { buffer: Buffer.from('image-1'), originalname: 'one.jpg' },
                { buffer: Buffer.from('image-2'), originalname: 'two.jpg' },
            ],
        } as never, res);

        await vi.waitFor(() => expect(mockWriteReservedStorageUpload).toHaveBeenCalledTimes(2));
        expect(mockPrepareImage.mock.invocationCallOrder[1])
            .toBeLessThan(mockReserveStorageUploadsForWrite.mock.invocationCallOrder[0]);
        expect(mockReserveStorageUploadsForWrite.mock.invocationCallOrder[0])
            .toBeLessThan(mockWriteReservedStorageUpload.mock.invocationCallOrder[0]);
        expect(db.$transaction).not.toHaveBeenCalled();

        releaseWrites.forEach((resolve) => resolve());
        await request;

        expect(db.$transaction).toHaveBeenCalledOnce();
        expect(res.statusCode).toBe(201);
    });

    it('denies a non-owner technician without a maintenance capability', async () => {
        db.maintenanceRecord.findFirst.mockResolvedValue(parent({ performedById: 'owner-2' }));
        const res = makeResponse();

        await runPhotoWriteRoute('post', '/:id/photos',
            {
                user: makeUser(),
                params: { id: 'maintenance-1' },
                files: [{ buffer: Buffer.from('image'), originalname: 'photo.jpg' }],
            } as never, res
        );

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('MAINTENANCE_PHOTO_WRITE_FORBIDDEN');
        expect(db.photo.create).not.toHaveBeenCalled();
    });

    it('allows MAINTENANCE_MANAGE permission to edit another user record', async () => {
        db.maintenanceRecord.findFirst.mockResolvedValue(parent({ performedById: 'owner-2' }));
        db.photo.update.mockResolvedValue({
            id: 'photo-1',
            fileName: 'photo-1.jpg',
            filePath: 'company-1/maintenance-photos/photo-1.jpg',
            caption: 'caption',
        });
        const res = makeResponse();

        await runPhotoWriteRoute('patch', '/:id/photos/:photoId',
            {
                user: makeUser(UserRole.MANAGER, {
                    rank: { permissions: ['MAINTENANCE_MANAGE'] },
                }),
                params: { id: 'maintenance-1', photoId: 'photo-1' },
                body: { caption: 'caption' },
            } as any, res
        );

        expect(res.statusCode).toBe(200);
        expect(db.photo.findFirst).toHaveBeenCalledWith({
            where: {
                id: 'photo-1',
                maintenanceRecordId: 'maintenance-1',
                companyId: 'company-1',
            },
            select: { id: true },
        });
        expect(db.photo.update).toHaveBeenCalledWith({
            where: { id: 'photo-1' },
            data: { caption: 'caption' },
        });
        expect(res.body.data).not.toHaveProperty('filePath');
        expect(res.body.data.url).toBe(
            '/api/maintenance/maintenance-1/photos/photo-1/download',
        );
    });

    it('does not treat MAINTENANCE_APPROVE as photo-management authority', async () => {
        db.maintenanceRecord.findFirst.mockResolvedValue(parent({ performedById: 'owner-2' }));
        const res = makeResponse();

        await runPhotoWriteRoute('patch', '/:id/photos/:photoId',
            {
                user: makeUser(UserRole.MANAGER, {
                    rank: { permissions: ['MAINTENANCE_APPROVE'] },
                }),
                params: { id: 'maintenance-1', photoId: 'photo-1' },
                body: { caption: 'caption' },
            } as any, res
        );

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('MAINTENANCE_PHOTO_WRITE_FORBIDDEN');
        expect(db.photo.update).not.toHaveBeenCalled();
    });

    it('keeps approved records immutable for non-admin owners', async () => {
        db.maintenanceRecord.findFirst.mockResolvedValue(parent({ status: MaintenanceStatus.APPROVED }));
        const res = makeResponse();

        await runPhotoWriteRoute('delete', '/:id/photos/:photoId',
            {
                user: makeUser(),
                params: { id: 'maintenance-1', photoId: 'photo-1' },
            } as any, res
        );

        expect(res.statusCode).toBe(409);
        expect(res.body.error.code).toBe('MAINTENANCE_IMMUTABLE');
        expect(mockDeletePhoto).not.toHaveBeenCalled();
    });

    it('allows an admin to repair photos on an approved record', async () => {
        db.maintenanceRecord.findFirst.mockResolvedValue(parent({
            status: MaintenanceStatus.APPROVED,
            performedById: 'owner-2',
        }));
        const res = makeResponse();

        await runPhotoWriteRoute('delete', '/:id/photos/:photoId',
            {
                user: makeUser(UserRole.ADMIN),
                params: { id: 'maintenance-1', photoId: 'photo-1' },
            } as any, res
        );

        expect(res.statusCode).toBe(200);
        expect(db.photo.delete).toHaveBeenCalledWith({ where: { id: 'photo-1' } });
    });

    it.each([
        ['delete', '/:id/photos/:photoId'],
        ['patch', '/:id/photos/:photoId'],
    ] as const)(
        'rechecks immutable status under the parent lock before %s',
        async (method, path) => {
            db.maintenanceRecord.findFirst
                .mockResolvedValueOnce(parent())
                .mockResolvedValueOnce(parent({ status: MaintenanceStatus.APPROVED }));
            const res = makeResponse();

            await runPhotoWriteRoute(
                method,
                path,
                {
                    user: makeUser(),
                    params: { id: 'maintenance-1', photoId: 'photo-1' },
                    body: { caption: 'caption' },
                } as never,
                res,
            );

            expect(res.statusCode).toBe(409);
            expect(res.body.error.code).toBe('MAINTENANCE_IMMUTABLE');
            expect(db.$queryRaw).toHaveBeenCalledOnce();
            expect(db.photo.delete).not.toHaveBeenCalled();
            expect(db.photo.update).not.toHaveBeenCalled();
            expect(mockQueueStorageDeletion).not.toHaveBeenCalled();
        },
    );

    it('rechecks facility access under the parent lock before deleting a photo', async () => {
        db.maintenanceRecord.findFirst
            .mockResolvedValueOnce(parent())
            .mockResolvedValueOnce(null);
        const res = makeResponse();

        await runPhotoWriteRoute('delete', '/:id/photos/:photoId', {
            user: makeUser(),
            params: { id: 'maintenance-1', photoId: 'photo-1' },
        } as never, res);

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('MAINTENANCE_NOT_FOUND');
        expect(db.photo.delete).not.toHaveBeenCalled();
        expect(mockQueueStorageDeletion).not.toHaveBeenCalled();
    });

    it('retains the pre-upload reservation when the database insert fails', async () => {
        db.photo.create.mockRejectedValue(new Error('database unavailable'));
        const res = makeResponse();

        await runPhotoWriteRoute('post', '/:id/photos',
            {
                user: makeUser(),
                params: { id: 'maintenance-1' },
                files: [{ buffer: Buffer.from('image'), originalname: 'photo.jpg' }],
            } as any, res
        );

        expect(mockReserveStorageUploadsForWrite).toHaveBeenCalledOnce();
        expect(mockWriteReservedStorageUpload).toHaveBeenCalledOnce();
        expect(mockRetireStorageUploadReservation).not.toHaveBeenCalled();
        expect(mockQueueStorageDeletion).not.toHaveBeenCalled();
        expect(mockProcessStorageDeletion).not.toHaveBeenCalled();
        expect(mockDeletePhoto).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('PHOTO_SAVE_FAILED');
    });

    it('does not upload bytes when pre-upload reservation persistence fails', async () => {
        mockReserveStorageUploadsForWrite.mockRejectedValueOnce(new Error('outbox unavailable'));
        const res = makeResponse();

        await runPhotoWriteRoute('post', '/:id/photos',
            {
                user: makeUser(),
                params: { id: 'maintenance-1' },
                files: [{ buffer: Buffer.from('image'), originalname: 'photo.jpg' }],
            } as never, res
        );

        expect(mockReserveStorageUploadsForWrite).toHaveBeenCalledOnce();
        expect(mockWriteReservedStorageUpload).not.toHaveBeenCalled();
        expect(db.photo.create).not.toHaveBeenCalled();
        expect(mockQueueStorageDeletion).not.toHaveBeenCalled();
        expect(mockProcessStorageDeletion).not.toHaveBeenCalled();
        expect(mockDeletePhoto).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(500);
        expect(res.body.error.code).toBe('PHOTO_SAVE_FAILED');
    });

    it('retains every pre-upload reservation when the second database insert fails in a batch', async () => {
        mockPrepareImage
            .mockResolvedValueOnce({
                fileName: 'photo-1.jpg',
                buffer: Buffer.from('processed-1'),
                contentType: 'image/jpeg',
                originalSize: 200,
                processedSize: 100,
                width: 100,
                height: 100,
            })
            .mockResolvedValueOnce({
                fileName: 'photo-2.jpg',
                buffer: Buffer.from('processed-2'),
                contentType: 'image/jpeg',
                originalSize: 200,
                processedSize: 100,
                width: 100,
                height: 100,
            });
        db.photo.create
            .mockResolvedValueOnce({ id: 'photo-1' })
            .mockRejectedValueOnce(new Error('second insert failed'));
        const res = makeResponse();

        await runPhotoWriteRoute('post', '/:id/photos',
            {
                user: makeUser(),
                params: { id: 'maintenance-1' },
                files: [
                    { buffer: Buffer.from('image-1'), originalname: 'one.jpg' },
                    { buffer: Buffer.from('image-2'), originalname: 'two.jpg' },
                ],
            } as any, res
        );

        expect(mockReserveStorageUploadsForWrite).toHaveBeenCalledOnce();
        expect(mockWriteReservedStorageUpload).toHaveBeenCalledTimes(2);
        expect(mockQueueStorageDeletion).not.toHaveBeenCalled();
        expect(mockProcessStorageDeletion).not.toHaveBeenCalled();
        expect(mockDeletePhoto).not.toHaveBeenCalled();
        expect(db.$transaction).toHaveBeenCalledOnce();
        expect(res.statusCode).toBe(500);
    });

    it('serializes concurrent batches so the five-photo limit cannot be exceeded', async () => {
        const persistedPhotos: Array<{ id: string }> = [];
        let processedIndex = 0;
        mockPrepareImage.mockImplementation(async () => {
            processedIndex += 1;
            return {
                fileName: `photo-${processedIndex}.jpg`,
                buffer: Buffer.from(`processed-${processedIndex}`),
                contentType: 'image/jpeg',
                originalSize: 200,
                processedSize: 100,
                width: 100,
                height: 100,
            };
        });
        db.photo.count.mockImplementation(async () => persistedPhotos.length);
        db.photo.create.mockImplementation(async () => {
            const row = { id: `row-${persistedPhotos.length + 1}` };
            persistedPhotos.push(row);
            return row;
        });

        let transactionTail = Promise.resolve();
        db.$transaction.mockImplementation((callback: (tx: any) => Promise<unknown>) => {
            const result = transactionTail.then(() => callback(db));
            transactionTail = result.then(() => undefined, () => undefined);
            return result;
        });

        const request = () => ({
            user: makeUser(),
            params: { id: 'maintenance-1' },
            files: [1, 2, 3].map((index) => ({
                buffer: Buffer.from(`image-${index}`),
                originalname: `${index}.jpg`,
            })),
        });
        const firstResponse = makeResponse();
        const secondResponse = makeResponse();

        await Promise.all([
            runPhotoWriteRoute('post', '/:id/photos', request(), firstResponse),
            runPhotoWriteRoute('post', '/:id/photos', request(), secondResponse),
        ]);

        expect([firstResponse.statusCode, secondResponse.statusCode].sort()).toEqual([201, 400]);
        expect(persistedPhotos).toHaveLength(3);
        expect(db.$queryRaw).toHaveBeenCalledTimes(2);
        expect(mockReserveStorageUploadsForWrite).toHaveBeenCalledTimes(2);
        expect(mockWriteReservedStorageUpload).toHaveBeenCalledTimes(6);
        expect(mockQueueStorageDeletion).not.toHaveBeenCalled();
        expect(mockProcessStorageDeletion).not.toHaveBeenCalled();
        expect(mockDeletePhoto).not.toHaveBeenCalled();
        const rejected = firstResponse.statusCode === 400 ? firstResponse : secondResponse;
        expect(rejected.body.error.code).toBe('MAX_PHOTOS_EXCEEDED');
    });

    it('commits the row deletion and reports the durable object retry as pending', async () => {
        mockProcessStorageDeletion.mockResolvedValue(false);
        const res = makeResponse();

        await runPhotoWriteRoute('delete', '/:id/photos/:photoId',
            {
                user: makeUser(),
                params: { id: 'maintenance-1', photoId: 'photo-1' },
            } as any, res
        );

        expect(mockQueueStorageDeletion).toHaveBeenCalledWith(
            db,
            'company-1',
            'company-1/maintenance-photos/photo-1.jpg',
            { byteSize: 15n },
        );
        expect(db.photo.delete).toHaveBeenCalledWith({ where: { id: 'photo-1' } });
        expect(res.statusCode).toBe(202);
        expect(res.body).toEqual({
            success: true,
            message: 'Photo deletion queued',
            data: { deletionPending: true },
        });
    });

    it.each([
        'outbox read unavailable',
        'outbox retry update unavailable',
    ])('keeps committed photo deletion successful when %s', async (failure) => {
        mockProcessStorageDeletion.mockRejectedValueOnce(new Error(failure));
        const res = makeResponse();

        await runPhotoWriteRoute('delete', '/:id/photos/:photoId',
            {
                user: makeUser(),
                params: { id: 'maintenance-1', photoId: 'photo-1' },
            } as never, res
        );

        expect(db.photo.delete).toHaveBeenCalledWith({ where: { id: 'photo-1' } });
        expect(res.statusCode).toBe(202);
        expect(res.body).toEqual({
            success: true,
            message: 'Photo deletion queued',
            data: { deletionPending: true },
        });
    });
});
