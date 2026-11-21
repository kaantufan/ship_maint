import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    deleteObject: vi.fn(),
    writeObject: vi.fn(),
    getTenantPrisma: vi.fn(),
    companyFindMany: vi.fn(),
    loggerWarn: vi.fn(),
    quotaCheck: vi.fn(),
}));

vi.mock('../config/database', () => ({
    prisma: { company: { findMany: mocks.companyFindMany } },
}));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mocks.getTenantPrisma }));
vi.mock('./storageService', () => ({
    getStorageService: () => ({ delete: mocks.deleteObject, write: mocks.writeObject }),
    createStorageObjectKey: (companyId: string, category: string, filename: string) => (
        `${companyId}/${category}/reserved-${filename}`
    ),
    assertTenantOwnedStorageKey: (companyId: string, objectKey: string) => {
        const segment = /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/;
        const parts = objectKey.split('/');
        if (
            parts.length !== 3
            || parts[0] !== companyId
            || parts.some((part) => !segment.test(part))
        ) {
            const error = new Error('STORAGE_OBJECT_KEY_SCOPE_INVALID');
            error.name = 'STORAGE_OBJECT_KEY_SCOPE_INVALID';
            throw error;
        }
    },
}));
vi.mock('../config/logger', () => ({
    default: { warn: mocks.loggerWarn },
}));
vi.mock('./tenantQuotaService', () => ({
    lockAndCheckTenantStorageQuota: mocks.quotaCheck,
}));

import {
    AMBIGUOUS_COMMIT_SETTLEMENT_MS,
    drainStorageDeletionOutbox,
    enforceStorageReferenceWriteDeadline,
    processStorageDeletion,
    queueStorageDeletion,
    reserveStorageUpload,
    reserveStorageUploadsForWrite,
    reserveTemporaryStorageUploadForWrite,
    retireStorageUploadReservation,
    STORAGE_REFERENCE_WRITE_LOCK_TIMEOUT_MS,
    STORAGE_REFERENCE_WRITE_STATEMENT_TIMEOUT_MS,
    STORAGE_REFERENCE_WRITE_TRANSACTION_TIMEOUT_MS,
    STORAGE_UPLOAD_TIMEOUT_MS,
    STORAGE_UPLOAD_VERIFICATION_TIMEOUT_MS,
    MAX_STORAGE_UPLOADS_PER_REQUEST,
    writeReservedStorageUpload,
} from './storageDeletionOutboxService';

function db() {
    const tenantDb = {
        document: { count: vi.fn().mockResolvedValue(0) },
        photo: { count: vi.fn().mockResolvedValue(0) },
        company: { findFirst: vi.fn().mockResolvedValue(null) },
        storageDeletionOutbox: {
            upsert: vi.fn().mockResolvedValue({ id: 'deletion-1', generation: 7 }),
            findFirst: vi.fn().mockResolvedValue({
                id: 'deletion-1',
                objectKey: 'company-1/manuals/file.pdf',
                attempts: 0,
                generation: 7,
                nextAttemptAt: new Date(0),
            }),
            findMany: vi.fn().mockResolvedValue([{ id: 'deletion-1' }]),
            deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        $transaction: vi.fn(),
    };
    tenantDb.$transaction.mockImplementation(async (callback) => callback(tenantDb));
    return tenantDb;
}

function asTenantDb<T>(tenantDb: T): never {
    return tenantDb as never;
}

describe('storage deletion outbox', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.deleteObject.mockResolvedValue(undefined);
        mocks.writeObject.mockResolvedValue(undefined);
        mocks.companyFindMany.mockResolvedValue([]);
        mocks.quotaCheck.mockResolvedValue({
            allowed: true,
            currentBytes: 0n,
            requestedBytes: 0n,
            maxBytes: 250n * 1024n * 1024n,
        });
    });

    it('enforces database-side writer deadlines strictly below the compensation grace', async () => {
        const transaction = { $executeRawUnsafe: vi.fn().mockResolvedValue(0) };

        await enforceStorageReferenceWriteDeadline(asTenantDb(transaction));

        expect(transaction.$executeRawUnsafe).toHaveBeenNthCalledWith(
            1,
            `SET LOCAL lock_timeout = '${STORAGE_REFERENCE_WRITE_LOCK_TIMEOUT_MS}ms'`,
        );
        expect(transaction.$executeRawUnsafe).toHaveBeenNthCalledWith(
            2,
            `SET LOCAL statement_timeout = '${STORAGE_REFERENCE_WRITE_STATEMENT_TIMEOUT_MS}ms'`,
        );
        expect(AMBIGUOUS_COMMIT_SETTLEMENT_MS)
            .toBeGreaterThan(
                STORAGE_REFERENCE_WRITE_TRANSACTION_TIMEOUT_MS
                + STORAGE_REFERENCE_WRITE_STATEMENT_TIMEOUT_MS,
            );
        expect(AMBIGUOUS_COMMIT_SETTLEMENT_MS).toBeGreaterThan(STORAGE_UPLOAD_TIMEOUT_MS);
        expect(AMBIGUOUS_COMMIT_SETTLEMENT_MS).toBeGreaterThan(
            (2 * (
                STORAGE_REFERENCE_WRITE_LOCK_TIMEOUT_MS
                + STORAGE_REFERENCE_WRITE_TRANSACTION_TIMEOUT_MS
            ))
            + STORAGE_UPLOAD_TIMEOUT_MS
            + STORAGE_UPLOAD_VERIFICATION_TIMEOUT_MS,
        );
    });

    it('reserves a bounded upload batch in one deadline-limited transaction', async () => {
        const tenantDb = db();
        tenantDb.storageDeletionOutbox.upsert
            .mockResolvedValueOnce({ id: 'reservation-1', generation: 0 })
            .mockResolvedValueOnce({ id: 'reservation-2', generation: 0 });

        await expect(reserveStorageUploadsForWrite(
            asTenantDb(tenantDb),
            'company-1',
            [
                { category: 'maintenance-photos', filename: 'one.jpg', byteSize: 1024 },
                { category: 'maintenance-photos', filename: 'two.jpg', byteSize: 2048 },
            ],
        )).resolves.toHaveLength(2);

        expect(tenantDb.$transaction).toHaveBeenCalledWith(
            expect.any(Function),
            { maxWait: 10_000, timeout: 60_000 },
        );
        expect(tenantDb.storageDeletionOutbox.upsert).toHaveBeenCalledTimes(2);
        expect(mocks.quotaCheck).toHaveBeenCalledWith(
            tenantDb,
            'company-1',
            3072n,
        );
        expect(tenantDb.storageDeletionOutbox.upsert).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({
                create: expect.objectContaining({ byteSize: 1024n }),
            }),
        );
    });

    it('rejects quota before any external object key is reserved', async () => {
        const tenantDb = db();
        mocks.quotaCheck.mockResolvedValueOnce({
            allowed: false,
            currentBytes: 249n,
            requestedBytes: 2n,
            maxBytes: 250n,
        });

        await expect(reserveStorageUploadsForWrite(
            asTenantDb(tenantDb),
            'company-1',
            [{ category: 'documents', filename: 'blocked.pdf', byteSize: 2 }],
        )).rejects.toMatchObject({
            code: 'SUBSCRIPTION_STORAGE_LIMIT_REACHED',
            currentBytes: 249n,
            requestedBytes: 2n,
            maxBytes: 250n,
        });
        expect(tenantDb.storageDeletionOutbox.upsert).not.toHaveBeenCalled();
        expect(mocks.writeObject).not.toHaveBeenCalled();
    });

    it('rejects upload batches above the request-wide hard bound before opening a transaction', async () => {
        const tenantDb = db();
        tenantDb.$transaction.mockReset();

        await expect(reserveStorageUploadsForWrite(
            asTenantDb(tenantDb),
            'company-1',
            Array.from({ length: MAX_STORAGE_UPLOADS_PER_REQUEST + 1 }, (_, index) => ({
                category: 'maintenance-photos',
                filename: `${index}.jpg`,
                byteSize: 1,
            })),
        )).rejects.toThrow('STORAGE_UPLOAD_RESERVATION_COUNT_INVALID');
        expect(tenantDb.$transaction).not.toHaveBeenCalled();
    });

    it('reserves temporary report storage past its signed-link retention without retiring it', async () => {
        const tenantDb = db();
        const retentionMs = 20 * 60 * 1000;
        const nowMs = 1_786_771_200_000;
        const now = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
        try {
            await reserveTemporaryStorageUploadForWrite(
                asTenantDb(tenantDb),
                'company-1',
                'reports',
                'report.pdf',
                retentionMs,
                4096,
            );
        } finally {
            now.mockRestore();
        }

        const [input] = tenantDb.storageDeletionOutbox.upsert.mock.calls[0];
        expect(input.create.nextAttemptAt).toEqual(new Date(nowMs + retentionMs));
        expect(tenantDb.storageDeletionOutbox.deleteMany).not.toHaveBeenCalled();
    });

    it('persists a deferred deletion reservation before writing a new object', async () => {
        const tenantDb = db();

        const reservation = await reserveStorageUpload(
            asTenantDb(tenantDb),
            'company-1',
            'manuals',
            'manual.pdf',
            6,
        );

        expect(reservation).toEqual({
            id: 'deletion-1',
            generation: 7,
            objectKey: 'company-1/manuals/reserved-manual.pdf',
            byteSize: 6n,
        });
        expect(tenantDb.storageDeletionOutbox.upsert).toHaveBeenCalledWith(
            expect.objectContaining({
                create: expect.objectContaining({ nextAttemptAt: expect.any(Date) }),
                select: { id: true, generation: true },
            }),
        );
        expect(mocks.writeObject).not.toHaveBeenCalled();
    });

    it('writes only the pre-reserved key with a bounded abort signal', async () => {
        const reservation = {
            id: 'deletion-1',
            generation: 7,
            objectKey: 'company-1/manuals/reserved-manual.pdf',
            byteSize: 6n,
        };

        await writeReservedStorageUpload(
            reservation,
            Buffer.from('manual'),
            'application/pdf',
        );

        expect(mocks.writeObject).toHaveBeenCalledWith(
            reservation.objectKey,
            Buffer.from('manual'),
            'application/pdf',
            expect.any(AbortSignal),
        );
    });

    it('aborts an external write at the hard upload deadline while leaving its reservation intact', async () => {
        vi.useFakeTimers();
        const storage = {
            write: vi.fn((_key, _buffer, _contentType, signal?: AbortSignal) => (
                new Promise<void>((_resolve, reject) => {
                    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
                })
            )),
        };
        const pending = writeReservedStorageUpload(
            {
                id: 'deletion-1',
                generation: 7,
                objectKey: 'company-1/manuals/reserved-manual.pdf',
                byteSize: 6n,
            },
            Buffer.from('manual'),
            'application/pdf',
            storage as never,
        );
        const assertion = expect(pending).rejects.toThrow('STORAGE_UPLOAD_TIMEOUT');
        try {
            await vi.advanceTimersByTimeAsync(STORAGE_UPLOAD_TIMEOUT_MS);
            await assertion;
        } finally {
            vi.useRealTimers();
        }
    });

    it('retires the exact upload reservation generation inside the reference transaction', async () => {
        const tenantDb = db();
        const reservation = {
            id: 'deletion-1',
            generation: 7,
            objectKey: 'company-1/manuals/reserved-manual.pdf',
            byteSize: 6n,
        };

        await retireStorageUploadReservation(
            asTenantDb(tenantDb),
            'company-1',
            reservation,
        );

        expect(tenantDb.storageDeletionOutbox.deleteMany).toHaveBeenCalledWith({
            where: {
                id: 'deletion-1',
                companyId: 'company-1',
                objectKey: reservation.objectKey,
                generation: 7,
                byteSize: 6n,
            },
        });
    });

    it('fails the reference transaction when the exact upload reservation was replaced', async () => {
        const tenantDb = db();
        tenantDb.storageDeletionOutbox.deleteMany.mockResolvedValueOnce({ count: 0 });

        await expect(retireStorageUploadReservation(
            asTenantDb(tenantDb),
            'company-1',
            {
                id: 'deletion-1',
                generation: 7,
                objectKey: 'company-1/manuals/reserved-manual.pdf',
                byteSize: 6n,
            },
        )).rejects.toThrow('STORAGE_UPLOAD_RESERVATION_LOST');
    });

    it('queues the object key in the same tenant transaction', async () => {
        const tenantDb = db();

        await queueStorageDeletion(asTenantDb(tenantDb), 'company-1', 'company-1/manuals/file.pdf');

        expect(tenantDb.storageDeletionOutbox.upsert).toHaveBeenCalledWith(
            expect.objectContaining({
                where: {
                    companyId_objectKey: {
                        companyId: 'company-1',
                        objectKey: 'company-1/manuals/file.pdf',
                    },
                },
                update: expect.objectContaining({
                    attempts: 0,
                    generation: { increment: 1 },
                    lastErrorCode: null,
                    nextAttemptAt: expect.any(Date),
                }),
            }),
        );
    });

    it('advances a monotonic generation even when two requeues share the same millisecond', async () => {
        const tenantDb = db();
        const now = vi.spyOn(Date, 'now').mockReturnValue(1_786_771_200_000);
        try {
            await queueStorageDeletion(
                asTenantDb(tenantDb),
                'company-1',
                'company-1/manuals/file.pdf',
            );
            await queueStorageDeletion(
                asTenantDb(tenantDb),
                'company-1',
                'company-1/manuals/file.pdf',
            );
        } finally {
            now.mockRestore();
        }

        expect(tenantDb.storageDeletionOutbox.upsert).toHaveBeenCalledTimes(2);
        for (const [input] of tenantDb.storageDeletionOutbox.upsert.mock.calls) {
            expect(input.update.generation).toEqual({ increment: 1 });
        }
    });

    it('defers ambiguous-commit compensation before the first reference check', async () => {
        const tenantDb = db();
        const nowMs = 1_786_771_200_000;
        const now = vi.spyOn(Date, 'now').mockReturnValue(nowMs);
        try {
            await queueStorageDeletion(
                asTenantDb(tenantDb),
                'company-1',
                'company-1/manuals/file.pdf',
                { deferForCommitSettlement: true },
            );
        } finally {
            now.mockRestore();
        }

        const [input] = tenantDb.storageDeletionOutbox.upsert.mock.calls[0];
        const expected = new Date(nowMs + (5 * 60 * 1000));
        expect(input.create.nextAttemptAt).toEqual(expected);
        expect(input.update.nextAttemptAt).toEqual(expected);
    });

    it('cannot bypass the ambiguous-commit settlement deadline by processing an id directly', async () => {
        const tenantDb = db();
        tenantDb.storageDeletionOutbox.findFirst.mockResolvedValueOnce({
            id: 'deletion-1',
            objectKey: 'company-1/manuals/file.pdf',
            attempts: 0,
            generation: 7,
            nextAttemptAt: new Date(Date.now() + 60_000),
        });

        await expect(processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'))
            .resolves.toBe(false);

        expect(tenantDb.document.count).not.toHaveBeenCalled();
        expect(mocks.deleteObject).not.toHaveBeenCalled();
        expect(tenantDb.storageDeletionOutbox.deleteMany).not.toHaveBeenCalled();
    });

    it('does not acknowledge a newer deletion generation after a stale reference check', async () => {
        const tenantDb = db();
        tenantDb.document.count.mockResolvedValueOnce(1);
        tenantDb.storageDeletionOutbox.deleteMany.mockResolvedValueOnce({ count: 0 });

        await expect(processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'))
            .resolves.toBe(false);

        expect(mocks.deleteObject).not.toHaveBeenCalled();
        expect(tenantDb.storageDeletionOutbox.deleteMany).toHaveBeenCalledWith({
            where: {
                id: 'deletion-1',
                companyId: 'company-1',
                generation: 7,
            },
        });
    });

    it('does not acknowledge a requeued generation after storage deletion', async () => {
        const tenantDb = db();
        tenantDb.storageDeletionOutbox.deleteMany.mockResolvedValueOnce({ count: 0 });

        await expect(processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'))
            .resolves.toBe(false);

        expect(mocks.deleteObject).toHaveBeenCalledWith('company-1/manuals/file.pdf');
        expect(tenantDb.storageDeletionOutbox.deleteMany).toHaveBeenCalledWith({
            where: {
                id: 'deletion-1',
                companyId: 'company-1',
                generation: 7,
            },
        });
    });

    it('rejects an object key owned by a different company before queueing', async () => {
        const tenantDb = db();

        await expect(queueStorageDeletion(
            asTenantDb(tenantDb),
            'company-1',
            'company-2/manuals/file.pdf',
        )).rejects.toThrow('STORAGE_OBJECT_KEY_SCOPE_INVALID');
        expect(tenantDb.storageDeletionOutbox.upsert).not.toHaveBeenCalled();
    });

    it.each([
        '../company-1/manuals/file.pdf',
        'company-1/../file.pdf',
        'company-1/manuals/nested/file.pdf',
        'company-1/manuals/file name.pdf',
    ])('rejects malformed opaque object key %s before queueing', async (objectKey) => {
        const tenantDb = db();

        await expect(queueStorageDeletion(asTenantDb(tenantDb), 'company-1', objectKey))
            .rejects.toThrow('STORAGE_OBJECT_KEY_SCOPE_INVALID');
        expect(tenantDb.storageDeletionOutbox.upsert).not.toHaveBeenCalled();
    });

    it('acknowledges the outbox only after object deletion succeeds', async () => {
        const tenantDb = db();

        await expect(processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'))
            .resolves.toBe(true);
        expect(mocks.deleteObject).toHaveBeenCalledWith('company-1/manuals/file.pdf');
        expect(tenantDb.storageDeletionOutbox.deleteMany).toHaveBeenCalledWith({
            where: {
                id: 'deletion-1',
                companyId: 'company-1',
                generation: 7,
            },
        });
    });

    it('retires a stale deletion intent without deleting an object that is still referenced', async () => {
        const tenantDb = db();
        tenantDb.document.count.mockResolvedValueOnce(1);

        await expect(processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'))
            .resolves.toBe(true);

        expect(tenantDb.document.count).toHaveBeenCalledWith({
            where: { companyId: 'company-1', filePath: 'company-1/manuals/file.pdf' },
        });
        expect(mocks.deleteObject).not.toHaveBeenCalled();
        expect(tenantDb.storageDeletionOutbox.deleteMany).toHaveBeenCalledWith({
            where: {
                id: 'deletion-1',
                companyId: 'company-1',
                generation: 7,
            },
        });
    });

    it('protects a photo reference from a stale compensation intent', async () => {
        const tenantDb = db();
        tenantDb.photo.count.mockResolvedValueOnce(1);

        await expect(processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'))
            .resolves.toBe(true);

        expect(tenantDb.photo.count).toHaveBeenCalledWith({
            where: { companyId: 'company-1', filePath: 'company-1/manuals/file.pdf' },
        });
        expect(mocks.deleteObject).not.toHaveBeenCalled();
        expect(tenantDb.storageDeletionOutbox.deleteMany).toHaveBeenCalledOnce();
    });

    it('protects a branding reference from a stale compensation intent', async () => {
        const tenantDb = db();
        tenantDb.company.findFirst.mockResolvedValueOnce({ id: 'company-1' });

        await expect(processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'))
            .resolves.toBe(true);

        expect(tenantDb.company.findFirst).toHaveBeenCalledWith({
            where: {
                id: 'company-1',
                OR: [
                    { logoUrl: 'company-1/manuals/file.pdf' },
                    { faviconUrl: 'company-1/manuals/file.pdf' },
                    { loginBgImage: 'company-1/manuals/file.pdf' },
                    { emailLogoUrl: 'company-1/manuals/file.pdf' },
                ],
            },
            select: { id: true },
        });
        expect(mocks.deleteObject).not.toHaveBeenCalled();
        expect(tenantDb.storageDeletionOutbox.deleteMany).toHaveBeenCalledOnce();
    });

    it('retains a failed deletion with bounded retry metadata and no key in logs', async () => {
        const tenantDb = db();
        mocks.deleteObject.mockRejectedValue(new Error('provider unavailable'));

        await expect(processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'))
            .resolves.toBe(false);
        expect(tenantDb.storageDeletionOutbox.deleteMany).not.toHaveBeenCalled();
        expect(tenantDb.storageDeletionOutbox.updateMany).toHaveBeenCalledWith({
            where: {
                id: 'deletion-1',
                companyId: 'company-1',
                generation: 7,
            },
            data: expect.objectContaining({
                attempts: { increment: 1 },
                lastErrorCode: 'Error',
                nextAttemptAt: expect.any(Date),
            }),
        });
        expect(JSON.stringify(mocks.loggerWarn.mock.calls)).not.toContain('manuals/file.pdf');
    });

    it('never deletes a stored outbox key owned by a different company', async () => {
        const tenantDb = db();
        tenantDb.storageDeletionOutbox.findFirst.mockResolvedValue({
            id: 'deletion-1',
            objectKey: 'company-2/manuals/file.pdf',
            attempts: 0,
            generation: 7,
            nextAttemptAt: new Date(0),
        });

        await expect(processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'))
            .resolves.toBe(false);
        expect(mocks.deleteObject).not.toHaveBeenCalled();
        expect(tenantDb.storageDeletionOutbox.updateMany).toHaveBeenCalledWith({
            where: {
                id: 'deletion-1',
                companyId: 'company-1',
                generation: 7,
            },
            data: expect.objectContaining({
                attempts: { increment: 1 },
                lastErrorCode: 'STORAGE_OBJECT_KEY_SCOPE_INVALID',
            }),
        });
        expect(JSON.stringify(mocks.loggerWarn.mock.calls)).not.toContain('company-2/manuals/file.pdf');
    });

    it('treats an outbox read failure as advisory', async () => {
        const tenantDb = db();
        tenantDb.storageDeletionOutbox.findFirst.mockRejectedValue(new Error('database unavailable'));

        await expect(processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'))
            .resolves.toBe(false);
        expect(mocks.deleteObject).not.toHaveBeenCalled();
        expect(mocks.loggerWarn).toHaveBeenCalledWith(
            'Storage deletion deferred for retry',
            expect.objectContaining({ companyId: 'company-1', deletionId: 'deletion-1' }),
        );
    });

    it('treats retry metadata persistence failure as advisory', async () => {
        const tenantDb = db();
        mocks.deleteObject.mockRejectedValue(new Error('provider unavailable'));
        tenantDb.storageDeletionOutbox.updateMany.mockRejectedValue(new Error('database unavailable'));

        await expect(processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'))
            .resolves.toBe(false);
        expect(mocks.loggerWarn).toHaveBeenCalled();
        expect(JSON.stringify(mocks.loggerWarn.mock.calls)).not.toContain('manuals/file.pdf');
    });

    it('treats outbox acknowledgement failure as advisory and keeps it retryable', async () => {
        const tenantDb = db();
        tenantDb.storageDeletionOutbox.deleteMany.mockRejectedValue(new Error('database unavailable'));

        await expect(processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'))
            .resolves.toBe(false);
        expect(mocks.deleteObject).toHaveBeenCalledWith('company-1/manuals/file.pdf');
        expect(tenantDb.storageDeletionOutbox.updateMany).toHaveBeenCalledWith({
            where: {
                id: 'deletion-1',
                companyId: 'company-1',
                generation: 7,
            },
            data: expect.objectContaining({ attempts: { increment: 1 } }),
        });
        expect(JSON.stringify(mocks.loggerWarn.mock.calls)).not.toContain('manuals/file.pdf');
    });

    it('remains safe and idempotent when the same deletion is processed concurrently', async () => {
        const tenantDb = db();
        tenantDb.storageDeletionOutbox.deleteMany
            .mockResolvedValueOnce({ count: 1 })
            .mockResolvedValueOnce({ count: 0 });

        await expect(Promise.all([
            processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'),
            processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'),
        ])).resolves.toEqual([true, false]);
        expect(mocks.deleteObject).toHaveBeenCalledTimes(2);
        expect(tenantDb.storageDeletionOutbox.deleteMany).toHaveBeenCalledTimes(2);
    });

    it('discovers company ids globally but processes rows through tenant clients', async () => {
        const tenantDb = db();
        mocks.companyFindMany.mockResolvedValue([{ id: 'company-1' }]);
        mocks.getTenantPrisma.mockReturnValue(tenantDb);

        await drainStorageDeletionOutbox();

        expect(mocks.getTenantPrisma).toHaveBeenCalledWith('company-1');
        expect(tenantDb.storageDeletionOutbox.findMany).toHaveBeenCalledWith(
            expect.objectContaining({
                where: expect.objectContaining({ companyId: 'company-1' }),
            }),
        );
        expect(mocks.companyFindMany).toHaveBeenCalledWith({
            select: { id: true },
            orderBy: { id: 'asc' },
            take: 100,
        });
    });

    it('paginates the global company inventory without globally reading tenant rows', async () => {
        const firstPage = Array.from({ length: 100 }, (_, index) => ({
            id: `company-${String(index).padStart(3, '0')}`,
        }));
        const tenantDb = db();
        tenantDb.storageDeletionOutbox.findMany.mockResolvedValue([]);
        mocks.companyFindMany
            .mockResolvedValueOnce(firstPage)
            .mockResolvedValueOnce([{ id: 'company-100' }]);
        mocks.getTenantPrisma.mockReturnValue(tenantDb);

        await drainStorageDeletionOutbox();

        expect(mocks.companyFindMany).toHaveBeenNthCalledWith(2, {
            select: { id: true },
            orderBy: { id: 'asc' },
            take: 100,
            cursor: { id: 'company-099' },
            skip: 1,
        });
        expect(mocks.getTenantPrisma).toHaveBeenCalledTimes(101);
    });
});
