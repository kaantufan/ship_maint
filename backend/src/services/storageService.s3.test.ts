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
    };
});

vi.mock('@aws-sdk/s3-request-presigner', () => ({
    getSignedUrl: mockPresign,
}));

vi.mock('../config', () => ({
    config: {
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

import { S3StorageService } from './storageService';

describe('S3StorageService protected media cache metadata', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockSend.mockResolvedValue({});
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
});
