import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockSend, mockPresign } = vi.hoisted(() => ({
    mockSend: vi.fn().mockResolvedValue({}),
    mockPresign: vi.fn().mockResolvedValue('https://signed.example/object'),
}));

vi.mock('@aws-sdk/client-s3', () => {
    class Command {
        constructor(readonly input: Record<string, unknown>) {}
    }
    class S3Client {
        send = mockSend;
    }
    return {
        S3Client,
        PutObjectCommand: Command,
        GetObjectCommand: Command,
        DeleteObjectCommand: Command,
        HeadObjectCommand: Command,
        ListObjectVersionsCommand: Command,
    };
});

vi.mock('@aws-sdk/s3-request-presigner', () => ({
    getSignedUrl: mockPresign,
}));

vi.mock('../config', () => ({
    config: {
        nodeEnv: 'test',
        storageProvider: 's3',
        storageBudgetHardLimitBytes: null,
        uploadDir: '/tmp/uploads',
        jwtSecret: 'test-secret',
        s3: {
            bucket: 'private-bucket',
            region: 'eu-central-1',
            endpoint: 'https://objects.example',
            accessKeyId: 'key',
            secretAccessKey: 'secret',
        },
    },
}));

import {
    assertTenantOwnedStorageKey,
    getS3PrivateObjectStore,
    getStorageService,
    S3StorageService,
    StorageBudgetExceededError,
} from './storageService';
import { config } from '../config';

describe('storage provider factory', () => {
    it('selects S3 from the explicit provider instead of bucket presence', () => {
        expect(getStorageService()).toBeInstanceOf(S3StorageService);
    });
});

describe('tenant-owned storage key contract', () => {
    it('accepts only the exact tenant/category/object shape', () => {
        expect(() => assertTenantOwnedStorageKey(
            'tenant-1',
            'tenant-1/manuals/file.pdf',
            'manuals',
        )).not.toThrow();

        for (const key of [
            'tenant-2/manuals/file.pdf',
            'tenant-1/photos/file.pdf',
            'tenant-1/manuals/nested/file.pdf',
            'tenant-1/manuals/../secret.pdf',
            '/tenant-1/manuals/file.pdf',
        ]) {
            expect(() => assertTenantOwnedStorageKey('tenant-1', key, 'manuals'))
                .toThrow('STORAGE_OBJECT_KEY_SCOPE_INVALID');
        }
    });
});

describe('S3StorageService protected media cache metadata', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockSend.mockResolvedValue({});
        config.storageBudgetHardLimitBytes = null;
    });

    it.each(['documents', 'manuals', 'photos', 'reports', 'future-category'])(
        'sets private no-store on %s objects',
        async (category) => {
            const service = new S3StorageService();

            await service.upload(
                'tenant-1',
                category,
                'private.pdf',
                Buffer.from('private-bytes'),
                'application/pdf'
            );

            expect(mockSend).toHaveBeenCalledOnce();
            expect(mockSend.mock.calls[0][0].input).toMatchObject({
                Bucket: 'private-bucket',
                CacheControl: 'private, no-store',
            });
        }
    );

    it('does not force the protected policy onto public branding assets', async () => {
        const service = new S3StorageService();

        await service.upload(
            'tenant-1',
            'branding',
            'logo.png',
            Buffer.from('public-logo'),
            'image/png'
        );

        expect(mockSend.mock.calls[0][0].input).not.toHaveProperty('CacheControl');
    });

    it('writes a deterministic migration key with protected cache metadata', async () => {
        const service = new S3StorageService();

        await service.write(
            'tenant-1/manuals/legacy-document.pdf',
            Buffer.from('private-bytes'),
            'application/pdf',
        );

        expect(mockSend.mock.calls[0][0].input).toMatchObject({
            Bucket: 'private-bucket',
            Key: 'tenant-1/manuals/legacy-document.pdf',
            CacheControl: 'private, no-store',
            ContentType: 'application/pdf',
        });
    });

    it('allows a write whose exact bucket inventory remains inside the pilot budget', async () => {
        config.storageBudgetHardLimitBytes = 10;
        mockSend
            .mockResolvedValueOnce({
                Versions: [{ Key: 'tenant-1/manuals/existing.pdf', Size: 5 }],
                IsTruncated: false,
            })
            .mockResolvedValueOnce({});
        const service = new S3StorageService();

        await service.write(
            'tenant-1/manuals/new.pdf',
            Buffer.from('1234'),
            'application/pdf',
        );

        expect(mockSend).toHaveBeenCalledTimes(2);
        expect(mockSend.mock.calls[0][0].input).toMatchObject({
            Bucket: 'private-bucket',
            MaxKeys: 1000,
        });
        expect(mockSend.mock.calls[1][0].input).toMatchObject({
            Key: 'tenant-1/manuals/new.pdf',
            Body: Buffer.from('1234'),
        });
    });

    it('fails closed before upload when the pilot storage budget would be exceeded', async () => {
        config.storageBudgetHardLimitBytes = 10;
        mockSend.mockResolvedValueOnce({
            Versions: [{ Key: 'tenant-1/manuals/existing.pdf', Size: 8 }],
            IsTruncated: false,
        });
        const service = new S3StorageService();

        await expect(service.write(
            'tenant-1/manuals/new.pdf',
            Buffer.from('1234'),
            'application/pdf',
        )).rejects.toBeInstanceOf(StorageBudgetExceededError);

        expect(mockSend).toHaveBeenCalledOnce();
    });

    it('counts a same-key replacement as another billable provider version', async () => {
        config.storageBudgetHardLimitBytes = 10;
        mockSend.mockResolvedValueOnce({
            Versions: [{ Key: 'tenant-1/manuals/file.pdf', Size: 8 }],
            IsTruncated: false,
        });
        const service = new S3StorageService();

        await expect(service.write(
            'tenant-1/manuals/file.pdf',
            Buffer.from('1234567890'),
            'application/pdf',
        )).rejects.toBeInstanceOf(StorageBudgetExceededError);

        expect(mockSend).toHaveBeenCalledOnce();
    });

    it.each([
        { NextKeyMarker: undefined, NextVersionIdMarker: undefined },
        { NextKeyMarker: 'next-key', NextVersionIdMarker: undefined },
        { NextKeyMarker: undefined, NextVersionIdMarker: 'next-version' },
    ])('rejects a truncated inventory with incomplete continuation tokens: %j', async (markers) => {
        config.storageBudgetHardLimitBytes = 10;
        mockSend.mockResolvedValueOnce({ IsTruncated: true, ...markers });
        const service = new S3StorageService();

        await expect(service.write(
            'tenant-1/manuals/file.pdf',
            Buffer.from('1'),
            'application/pdf',
        )).rejects.toThrow('STORAGE_BUDGET_INVENTORY_INVALID');
        expect(mockSend).toHaveBeenCalledOnce();
    });

    it('serializes budgeted writes so each list runs after the prior upload', async () => {
        config.storageBudgetHardLimitBytes = 10;
        let releaseFirstPut: (() => void) | undefined;
        mockSend
            .mockResolvedValueOnce({ Versions: [], IsTruncated: false })
            .mockImplementationOnce(() => new Promise<void>((resolve) => {
                releaseFirstPut = resolve;
            }))
            .mockResolvedValueOnce({
                Versions: [{ Key: 'tenant-1/manuals/first.pdf', Size: 5 }],
                IsTruncated: false,
            })
            .mockResolvedValueOnce({});
        const service = new S3StorageService();

        const first = service.write(
            'tenant-1/manuals/first.pdf',
            Buffer.from('12345'),
            'application/pdf',
        );
        const second = service.write(
            'tenant-1/manuals/second.pdf',
            Buffer.from('12345'),
            'application/pdf',
        );
        await vi.waitFor(() => expect(mockSend).toHaveBeenCalledTimes(2));
        expect(mockSend).toHaveBeenCalledTimes(2);

        releaseFirstPut?.();
        await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
        expect(mockSend).toHaveBeenCalledTimes(4);
    });

    it.each(['documents', 'manuals', 'photos', 'reports', 'future-category'])(
        'overrides historical %s object downloads with private no-store',
        async (category) => {
            const service = new S3StorageService();

            await service.getSignedUrl(`tenant-1/${category}/historical.bin`);

            expect(mockPresign.mock.calls[0][1].input).toMatchObject({
                Bucket: 'private-bucket',
                ResponseCacheControl: 'private, no-store',
            });
        }
    );

    it('does not override signed branding response caching', async () => {
        const service = new S3StorageService();

        await service.getSignedUrl('tenant-1/branding/logo.png');

        expect(mockPresign.mock.calls[0][1].input)
            .not.toHaveProperty('ResponseCacheControl');
    });

    it('reads an object through the S3 client with a hard byte bound', async () => {
        mockSend.mockResolvedValueOnce({
            ContentLength: 4,
            Body: { transformToByteArray: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3, 4])) },
        });
        const service = new S3StorageService();

        await expect(service.read('tenant-1/manuals/file.pdf', 4))
            .resolves.toEqual(Buffer.from([1, 2, 3, 4]));
    });

    it('binds the request abort signal to the S3 transport and stops the body', async () => {
        const controller = new AbortController();
        mockSend.mockImplementationOnce((_command, options?: { abortSignal?: AbortSignal }) => (
            new Promise((_resolve, reject) => {
                options?.abortSignal?.addEventListener('abort', () => {
                    reject(options.abortSignal?.reason);
                }, { once: true });
            })
        ));
        const service = new S3StorageService();
        const reading = service.read('tenant-1/manuals/file.pdf', 4, controller.signal);

        controller.abort(new Error('bounded deadline'));

        await expect(reading).rejects.toThrow('bounded deadline');
        expect(mockSend.mock.calls[0][1]).toEqual({ abortSignal: controller.signal });
    });

    it('destroys an opened S3 body when the bounded read is aborted', async () => {
        const controller = new AbortController();
        const destroy = vi.fn();
        mockSend.mockResolvedValueOnce({
            ContentLength: 4,
            Body: {
                destroy,
                transformToByteArray: vi.fn(() => new Promise<Uint8Array>(() => undefined)),
            },
        });
        const service = new S3StorageService();
        const reading = service.read('tenant-1/manuals/file.pdf', 4, controller.signal);

        await vi.waitFor(() => expect(mockSend).toHaveBeenCalledOnce());
        controller.abort(new Error('bounded deadline'));

        await expect(reading).rejects.toThrow('bounded deadline');
        expect(destroy).toHaveBeenCalledOnce();
    });

    it('rejects an object whose declared length exceeds the bound', async () => {
        const destroy = vi.fn();
        mockSend.mockResolvedValueOnce({ ContentLength: 5, Body: { destroy } });
        const service = new S3StorageService();

        await expect(service.read('tenant-1/manuals/file.pdf', 4))
            .rejects.toThrow('Stored object exceeds the allowed size');
        expect(destroy).toHaveBeenCalledOnce();
    });

    it('stops an undeclared-length stream once the bound is exceeded', async () => {
        const destroy = vi.fn();
        const body = {
            destroy,
            async *[Symbol.asyncIterator]() {
                yield Buffer.from([1, 2, 3]);
                yield Buffer.from([4, 5]);
            },
        };
        mockSend.mockResolvedValueOnce({ Body: body });
        const service = new S3StorageService();

        await expect(service.read('tenant-1/manuals/file.pdf', 4))
            .rejects.toThrow('Stored object exceeds the allowed size');
        expect(destroy).toHaveBeenCalledOnce();
    });

    it('deletes an object using the configured private bucket', async () => {
        const service = new S3StorageService();

        await service.delete('tenant-1/manuals/file.pdf');

        expect(mockSend.mock.calls[0][0].input).toEqual({
            Bucket: 'private-bucket',
            Key: 'tenant-1/manuals/file.pdf',
        });
    });
});

describe('S3 private write budget for mobile attachments', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockSend.mockResolvedValue({});
        config.storageBudgetHardLimitBytes = null;
    });

    it('exposes the shared client, bucket and budget for private custody', async () => {
        const store = getS3PrivateObjectStore();
        expect(store.bucket).toBe('private-bucket');
        expect(store.client.send).toBe(mockSend);
        await expect(store.withWriteBudget(5, async () => 'written')).resolves.toBe('written');
    });

    it('rejects invalid reservations and honours cancellation without growth checks', async () => {
        const service = new S3StorageService();
        for (const bytes of [-1, 1.5, Number.NaN]) {
            await expect(service.withPrivateWriteBudget(bytes, async () => 'x')).rejects.toThrow('S3_STORAGE_BUDGET_INPUT_INVALID');
        }
        const controller = new AbortController();
        controller.abort();
        await expect(service.withPrivateWriteBudget(0, async () => 'x', controller.signal)).rejects.toThrow();
    });

    it('allows growth inside the hard limit and blocks it beyond, while zero-growth work always runs', async () => {
        config.storageBudgetHardLimitBytes = 10;
        const service = new S3StorageService();
        mockSend.mockResolvedValueOnce({ Versions: [{ Key: 'a', Size: 5 }], IsTruncated: false });
        await expect(service.withPrivateWriteBudget(5, async () => 'ok')).resolves.toBe('ok');
        mockSend.mockResolvedValueOnce({ Versions: [{ Key: 'a', Size: 6 }], IsTruncated: false });
        const write = vi.fn(async () => 'never');
        await expect(service.withPrivateWriteBudget(5, write)).rejects.toBeInstanceOf(StorageBudgetExceededError);
        expect(write).not.toHaveBeenCalled();
        mockSend.mockClear();
        await expect(service.withPrivateWriteBudget(0, async () => 'cleanup')).resolves.toBe('cleanup');
        expect(mockSend).not.toHaveBeenCalled();
    });

    it('serializes budgeted writers and releases the mutex after a failure', async () => {
        config.storageBudgetHardLimitBytes = 100;
        const service = new S3StorageService();
        mockSend.mockResolvedValue({ Versions: [], IsTruncated: false });
        const order: string[] = [];
        const first = service.withPrivateWriteBudget(1, async () => {
            order.push('first:start');
            await new Promise((resolve) => setTimeout(resolve, 10));
            order.push('first:end');
            throw new Error('boom');
        });
        const second = service.withPrivateWriteBudget(1, async () => { order.push('second'); });
        await expect(first).rejects.toThrow('boom');
        await second;
        expect(order).toEqual(['first:start', 'first:end', 'second']);
    });
});
