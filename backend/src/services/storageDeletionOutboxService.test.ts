import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    deleteObject: vi.fn(),
    getTenantPrisma: vi.fn(),
    companyFindMany: vi.fn(),
    loggerWarn: vi.fn(),
}));

vi.mock('../config/database', () => ({
    prisma: { company: { findMany: mocks.companyFindMany } },
}));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mocks.getTenantPrisma }));
vi.mock('./storageService', () => ({
    getStorageService: () => ({ delete: mocks.deleteObject }),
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

import {
    drainStorageDeletionOutbox,
    processStorageDeletion,
    queueStorageDeletion,
} from './storageDeletionOutboxService';

function db() {
    return {
        storageDeletionOutbox: {
            upsert: vi.fn().mockResolvedValue({ id: 'deletion-1' }),
            findFirst: vi.fn().mockResolvedValue({
                id: 'deletion-1',
                objectKey: 'company-1/manuals/file.pdf',
                attempts: 0,
            }),
            findMany: vi.fn().mockResolvedValue([{ id: 'deletion-1' }]),
            deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
    };
}

function asTenantDb<T>(tenantDb: T): never {
    return tenantDb as never;
}

describe('storage deletion outbox', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.deleteObject.mockResolvedValue(undefined);
        mocks.companyFindMany.mockResolvedValue([]);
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
            }),
        );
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
            where: { id: 'deletion-1', companyId: 'company-1' },
        });
    });

    it('retains a failed deletion with bounded retry metadata and no key in logs', async () => {
        const tenantDb = db();
        mocks.deleteObject.mockRejectedValue(new Error('provider unavailable'));

        await expect(processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'))
            .resolves.toBe(false);
        expect(tenantDb.storageDeletionOutbox.deleteMany).not.toHaveBeenCalled();
        expect(tenantDb.storageDeletionOutbox.updateMany).toHaveBeenCalledWith({
            where: { id: 'deletion-1', companyId: 'company-1' },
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
        });

        await expect(processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'))
            .resolves.toBe(false);
        expect(mocks.deleteObject).not.toHaveBeenCalled();
        expect(tenantDb.storageDeletionOutbox.updateMany).toHaveBeenCalledWith({
            where: { id: 'deletion-1', companyId: 'company-1' },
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
            where: { id: 'deletion-1', companyId: 'company-1' },
            data: expect.objectContaining({ attempts: { increment: 1 } }),
        });
        expect(JSON.stringify(mocks.loggerWarn.mock.calls)).not.toContain('manuals/file.pdf');
    });

    it('remains safe and idempotent when the same deletion is processed concurrently', async () => {
        const tenantDb = db();

        await expect(Promise.all([
            processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'),
            processStorageDeletion(asTenantDb(tenantDb), 'company-1', 'deletion-1'),
        ])).resolves.toEqual([true, true]);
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
