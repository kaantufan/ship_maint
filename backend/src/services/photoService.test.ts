import path from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
    mockMkdir,
    mockUnlink,
    mockWriteFile,
    mockSharp,
    mockToBuffer,
    mockMetadata,
} = vi.hoisted(() => ({
    mockMkdir: vi.fn(),
    mockUnlink: vi.fn(),
    mockWriteFile: vi.fn(),
    mockSharp: vi.fn(),
    mockToBuffer: vi.fn(),
    mockMetadata: vi.fn(),
}));

vi.mock('sharp', () => ({ default: mockSharp }));

vi.mock('fs/promises', () => ({
    default: {
        mkdir: mockMkdir,
        unlink: mockUnlink,
        writeFile: mockWriteFile,
    },
}));

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { PhotoService } from './photoService';

describe('PhotoService.deletePhoto', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockMkdir.mockResolvedValue(undefined);
        mockUnlink.mockResolvedValue(undefined);
        mockWriteFile.mockResolvedValue(undefined);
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

    it('deletes only the generated basename from the configured upload directory', async () => {
        const service = new PhotoService();

        await service.deletePhoto('/untrusted/path/photo-1.jpg');

        expect(mockUnlink).toHaveBeenCalledWith(
            path.resolve('./uploads/photos', 'photo-1.jpg')
        );
    });

    it('treats an already-missing object as an idempotent success', async () => {
        const missing = Object.assign(new Error('missing'), { code: 'ENOENT' });
        mockUnlink.mockRejectedValue(missing);
        const service = new PhotoService();

        await expect(service.deletePhoto('/uploads/photos/photo-1.jpg')).resolves.toBeUndefined();
    });

    it('rethrows storage failures so the route can retain the database row', async () => {
        const unavailable = Object.assign(new Error('storage unavailable'), { code: 'EIO' });
        mockUnlink.mockRejectedValue(unavailable);
        const service = new PhotoService();

        await expect(service.deletePhoto('/uploads/photos/photo-1.jpg')).rejects.toBe(unavailable);
    });

    it('removes the written image when metadata extraction fails', async () => {
        mockMetadata.mockRejectedValue(new Error('metadata failure'));
        const service = new PhotoService();

        await expect(service.processImage(Buffer.from('image'), 'source.png'))
            .rejects.toThrow('Image processing failed');

        expect(mockWriteFile).toHaveBeenCalledOnce();
        expect(mockUnlink).toHaveBeenCalledWith(
            expect.stringMatching(/uploads\/photos\/.+\.jpg$/),
        );
    });

    it('attempts cleanup when writeFile rejects after a partial filesystem write', async () => {
        mockWriteFile.mockRejectedValue(new Error('partial write failure'));
        const service = new PhotoService();

        await expect(service.processImage(Buffer.from('image'), 'source.png'))
            .rejects.toThrow('Image processing failed');

        expect(mockUnlink).toHaveBeenCalledWith(
            expect.stringMatching(/uploads\/photos\/.+\.jpg$/),
        );
    });
});
