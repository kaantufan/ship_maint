import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockSharp, mockToBuffer, mockMetadata } = vi.hoisted(() => ({
    mockSharp: vi.fn(),
    mockToBuffer: vi.fn(),
    mockMetadata: vi.fn(),
}));

vi.mock('sharp', () => ({ default: mockSharp }));
vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { PhotoService } from './photoService';
import type { IStorageService } from './storageService';

function storage(): IStorageService {
    return {
        upload: vi.fn().mockResolvedValue('tenant-1/maintenance-photos/stored.jpg'),
        write: vi.fn().mockResolvedValue(undefined),
        read: vi.fn().mockResolvedValue(Buffer.from('stored')),
        getSignedUrl: vi.fn(),
        delete: vi.fn().mockResolvedValue(undefined),
        getFileSize: vi.fn(),
    };
}

describe('PhotoService object storage', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockToBuffer.mockResolvedValue(Buffer.from('processed'));
        mockMetadata.mockResolvedValue({ width: 100, height: 100 });
        mockSharp
            .mockReturnValueOnce({
                resize: vi.fn().mockReturnThis(),
                jpeg: vi.fn().mockReturnThis(),
                toBuffer: mockToBuffer,
            })
            .mockReturnValueOnce({ metadata: mockMetadata });
    });

    it('stores the processed image under the tenant photo category', async () => {
        const adapter = storage();
        const service = new PhotoService(adapter);

        const result = await service.processImage(Buffer.from('image'), 'source.png', 'tenant-1');

        expect(adapter.upload).toHaveBeenCalledWith(
            'tenant-1',
            'maintenance-photos',
            expect.stringMatching(/\.jpg$/),
            Buffer.from('processed'),
            'image/jpeg',
        );
        expect(result.filePath).toBe('tenant-1/maintenance-photos/stored.jpg');
    });

    it('delegates deletion using the opaque storage key', async () => {
        const adapter = storage();
        const service = new PhotoService(adapter);

        await service.deletePhoto('tenant-1/maintenance-photos/photo-1.jpg', 'tenant-1');

        expect(adapter.delete).toHaveBeenCalledWith('tenant-1/maintenance-photos/photo-1.jpg');
    });

    it('treats an already-missing object as an idempotent success', async () => {
        const adapter = storage();
        vi.mocked(adapter.delete).mockRejectedValueOnce(
            Object.assign(new Error('missing'), { code: 'ENOENT' }),
        );
        const service = new PhotoService(adapter);

        await expect(service.deletePhoto('tenant-1/maintenance-photos/photo-1.jpg', 'tenant-1'))
            .resolves.toBeUndefined();
    });

    it('rethrows storage failures so the route can retain the database row', async () => {
        const adapter = storage();
        const unavailable = Object.assign(new Error('storage unavailable'), { code: 'EIO' });
        vi.mocked(adapter.delete).mockRejectedValueOnce(unavailable);
        const service = new PhotoService(adapter);

        await expect(service.deletePhoto('tenant-1/maintenance-photos/photo-1.jpg', 'tenant-1'))
            .rejects.toBe(unavailable);
    });

    it('validates processed metadata before issuing the external write', async () => {
        const adapter = storage();
        mockMetadata.mockRejectedValue(new Error('metadata failure'));
        const service = new PhotoService(adapter);

        await expect(service.processImage(Buffer.from('image'), 'source.png', 'tenant-1'))
            .rejects.toThrow('Image processing failed');

        expect(adapter.upload).not.toHaveBeenCalled();
        expect(adapter.delete).not.toHaveBeenCalled();
    });

    it('does not issue a blind delete when object upload fails', async () => {
        const adapter = storage();
        vi.mocked(adapter.upload).mockRejectedValueOnce(new Error('upload failed'));
        const service = new PhotoService(adapter);

        await expect(service.processImage(Buffer.from('image'), 'source.png', 'tenant-1'))
            .rejects.toThrow('Image processing failed');

        expect(adapter.delete).not.toHaveBeenCalled();
    });

    it('reads stored photos through the bounded storage adapter', async () => {
        const adapter = storage();
        const service = new PhotoService(adapter);

        await expect(service.readPhoto('tenant-1/maintenance-photos/photo-1.jpg', 'tenant-1'))
            .resolves.toEqual(Buffer.from('stored'));
        expect(adapter.read).toHaveBeenCalledWith(
            'tenant-1/maintenance-photos/photo-1.jpg',
            10 * 1024 * 1024,
        );
    });

    it('rejects cross-tenant and wrong-category keys before storage access', async () => {
        const adapter = storage();
        const service = new PhotoService(adapter);

        await expect(service.readPhoto(
            'tenant-2/maintenance-photos/photo-1.jpg',
            'tenant-1',
        )).rejects.toThrow('STORAGE_OBJECT_KEY_SCOPE_INVALID');
        await expect(service.deletePhoto(
            'tenant-1/manuals/photo-1.jpg',
            'tenant-1',
        )).rejects.toThrow('STORAGE_OBJECT_KEY_SCOPE_INVALID');
        expect(adapter.read).not.toHaveBeenCalled();
        expect(adapter.delete).not.toHaveBeenCalled();
    });
});
