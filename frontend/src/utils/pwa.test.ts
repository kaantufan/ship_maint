import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    canShare,
    compressImage,
    compressImages,
    enterFullscreen,
    exitFullscreen,
    formatFileSize,
    getConnectionInfo,
    getConnectionQuality,
    getStorageEstimate,
    hapticFeedback,
    isFullscreen,
    lockOrientation,
    requestPersistentStorage,
    setAppBadge,
    share,
    unlockOrientation,
} from './pwa';

function setNavigatorProperty(name: string, value: unknown) {
    Object.defineProperty(navigator, name, {
        configurable: true,
        value,
    });
}

describe('PWA utilities', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        for (const property of [
            'vibrate',
            'storage',
            'share',
            'canShare',
            'setAppBadge',
            'clearAppBadge',
            'connection',
        ]) {
            delete (navigator as unknown as Record<string, unknown>)[property];
        }
        Object.defineProperty(navigator, 'onLine', {
            configurable: true,
            value: true,
        });
    });

    it('uses the selected haptic pattern and tolerates unsupported or blocked vibration', () => {
        const vibrate = vi.fn();
        setNavigatorProperty('vibrate', vibrate);

        hapticFeedback();
        hapticFeedback('success');
        expect(vibrate).toHaveBeenNthCalledWith(1, 10);
        expect(vibrate).toHaveBeenNthCalledWith(2, [10, 30, 10]);

        vibrate.mockImplementation(() => {
            throw new Error('gesture required');
        });
        expect(() => hapticFeedback('heavy')).not.toThrow();

        delete (navigator as unknown as { vibrate?: unknown }).vibrate;
        expect(() => hapticFeedback('error')).not.toThrow();
    });

    it.each([
        [0, '0 B'],
        [1, '1 B'],
        [1024, '1 KB'],
        [1536, '1.5 KB'],
        [1024 * 1024, '1 MB'],
        [1024 * 1024 * 1024, '1 GB'],
    ] as const)('formats %s bytes as %s', (bytes, expected) => {
        expect(formatFileSize(bytes)).toBe(expected);
    });

    it('requests persistence and handles missing, denied, and failed storage APIs', async () => {
        setNavigatorProperty('storage', {});
        await expect(requestPersistentStorage()).resolves.toBe(false);

        const persist = vi.fn().mockResolvedValue(false);
        setNavigatorProperty('storage', { persist });
        await expect(requestPersistentStorage()).resolves.toBe(false);

        persist.mockResolvedValueOnce(true);
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await expect(requestPersistentStorage()).resolves.toBe(true);
        expect(log).toHaveBeenCalledWith('[PWA] Persistent storage granted');

        persist.mockRejectedValueOnce(new Error('denied'));
        await expect(requestPersistentStorage()).resolves.toBe(false);
    });

    it('reports storage usage with safe defaults and failure handling', async () => {
        setNavigatorProperty('storage', {});
        await expect(getStorageEstimate()).resolves.toBeNull();

        const estimate = vi.fn()
            .mockResolvedValueOnce({ usage: 1536, quota: 4096 })
            .mockResolvedValueOnce({})
            .mockRejectedValueOnce(new Error('unavailable'));
        setNavigatorProperty('storage', { estimate });

        await expect(getStorageEstimate()).resolves.toEqual({
            usage: 1536,
            quota: 4096,
            usagePercent: 38,
            usageFormatted: '1.5 KB',
            quotaFormatted: '4 KB',
        });
        await expect(getStorageEstimate()).resolves.toEqual({
            usage: 0,
            quota: 0,
            usagePercent: 0,
            usageFormatted: '0 B',
            quotaFormatted: '0 B',
        });
        await expect(getStorageEstimate()).resolves.toBeNull();
    });

    it('checks file-share support and distinguishes cancellation from real errors', async () => {
        const files = [new File(['x'], 'photo.jpg')];
        expect(canShare()).toBe(false);
        await expect(share({ title: 'No API' })).resolves.toBe(false);

        const shareApi = vi.fn().mockResolvedValue(undefined);
        const canShareApi = vi.fn().mockReturnValue(false);
        setNavigatorProperty('share', shareApi);
        setNavigatorProperty('canShare', canShareApi);
        expect(canShare({ files })).toBe(false);
        expect(canShare({ title: 'Text only' })).toBe(true);

        canShareApi.mockReturnValue(true);
        expect(canShare({ files })).toBe(true);
        await expect(share({ files })).resolves.toBe(true);

        shareApi.mockRejectedValueOnce(new DOMException('cancelled', 'AbortError'));
        await expect(share({ title: 'Cancelled' })).resolves.toBe(false);

        const realFailure = new DOMException('blocked', 'NotAllowedError');
        shareApi.mockRejectedValueOnce(realFailure);
        await expect(share({ title: 'Blocked' })).rejects.toBe(realFailure);
    });

    it('sets and clears app badges while swallowing partial browser failures', async () => {
        await expect(setAppBadge(2)).resolves.toBeUndefined();

        const setBadge = vi.fn().mockResolvedValue(undefined);
        const clearBadge = vi.fn().mockResolvedValue(undefined);
        setNavigatorProperty('setAppBadge', setBadge);
        setNavigatorProperty('clearAppBadge', clearBadge);

        await setAppBadge(3);
        await setAppBadge(0);
        expect(setBadge).toHaveBeenCalledWith(3);
        expect(clearBadge).toHaveBeenCalledOnce();

        setBadge.mockRejectedValueOnce(new Error('unsupported'));
        await expect(setAppBadge(1)).resolves.toBeUndefined();
    });

    it.each([
        [false, undefined, 'offline'],
        [true, undefined, 'good'],
        [true, '4g', 'excellent'],
        [true, '3g', 'good'],
        [true, '2g', 'fair'],
        [true, 'slow-2g', 'poor'],
        [true, 'satellite', 'good'],
    ] as const)('classifies online=%s effectiveType=%s as %s', (online, effectiveType, expected) => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: online });
        if (effectiveType) {
            setNavigatorProperty('connection', { effectiveType });
        }
        expect(getConnectionQuality()).toBe(expected);
    });

    it('returns a stable connection snapshot when available', () => {
        expect(getConnectionInfo()).toBeNull();
        setNavigatorProperty('connection', {
            effectiveType: '4g',
            downlink: 12.5,
            rtt: 45,
            saveData: true,
        });
        expect(getConnectionInfo()).toEqual({
            effectiveType: '4g',
            downlink: 12.5,
            rtt: 45,
            saveData: true,
        });
    });

    it('locks and unlocks orientation with unsupported and rejection fallbacks', async () => {
        const lock = vi.fn().mockResolvedValue(undefined);
        const unlock = vi.fn();
        vi.stubGlobal('screen', { orientation: { lock, unlock } });

        await expect(lockOrientation()).resolves.toBe(true);
        expect(lock).toHaveBeenCalledWith('portrait-primary');
        unlockOrientation();
        expect(unlock).toHaveBeenCalledOnce();

        lock.mockRejectedValueOnce(new Error('fullscreen required'));
        await expect(lockOrientation('landscape')).resolves.toBe(false);
        unlock.mockImplementationOnce(() => {
            throw new Error('not locked');
        });
        expect(() => unlockOrientation()).not.toThrow();

        vi.stubGlobal('screen', { orientation: {} });
        await expect(lockOrientation()).resolves.toBe(false);
        expect(() => unlockOrientation()).not.toThrow();
    });

    it('enters, exits, and reports fullscreen state', async () => {
        const element = document.createElement('section');
        const requestFullscreen = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(element, 'requestFullscreen', {
            configurable: true,
            value: requestFullscreen,
        });

        await expect(enterFullscreen(element)).resolves.toBe(true);
        expect(requestFullscreen).toHaveBeenCalledOnce();

        requestFullscreen.mockRejectedValueOnce(new Error('blocked'));
        await expect(enterFullscreen(element)).resolves.toBe(false);

        const exit = vi.fn();
        Object.defineProperty(document, 'exitFullscreen', {
            configurable: true,
            value: exit,
        });
        exitFullscreen();
        expect(exit).toHaveBeenCalledOnce();

        Object.defineProperty(document, 'fullscreenElement', {
            configurable: true,
            value: element,
        });
        expect(isFullscreen()).toBe(true);
        Object.defineProperty(document, 'fullscreenElement', {
            configurable: true,
            value: null,
        });
        expect(isFullscreen()).toBe(false);
    });

    it('compresses an image with bounded dimensions and privacy-safe canvas output', async () => {
        const blob = new Blob(['compressed']);
        const drawImage = vi.fn();
        const context = {
            imageSmoothingEnabled: false,
            imageSmoothingQuality: 'low',
            drawImage,
        };
        const canvas = {
            width: 0,
            height: 0,
            getContext: vi.fn(() => context),
            toBlob: vi.fn((callback: BlobCallback, type?: string, quality?: number) => {
                expect(type).toBe('image/webp');
                expect(quality).toBe(0.7);
                callback(blob);
            }),
        };
        const originalCreateElement = document.createElement.bind(document);
        vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => (
            tagName === 'canvas' ? canvas : originalCreateElement(tagName)
        )) as typeof document.createElement);
        const revoke = vi.fn();
        vi.stubGlobal('URL', {
            createObjectURL: vi.fn(() => 'blob:test'),
            revokeObjectURL: revoke,
        });
        class MockImage {
            width = 4000;
            height = 2000;
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            set src(_value: string) {
                this.onload?.();
            }
        }
        class MockFileReader {
            result: string | ArrayBuffer | null = null;
            onloadend: (() => void) | null = null;
            readAsDataURL() {
                this.result = 'data:image/webp;base64,YQ==';
                this.onloadend?.();
            }
        }
        vi.stubGlobal('Image', MockImage);
        vi.stubGlobal('FileReader', MockFileReader);
        const file = new File(['x'.repeat(100)], 'source.jpg', { type: 'image/jpeg' });

        await expect(compressImage(file, {
            maxWidth: 1000,
            maxHeight: 400,
            quality: 0.7,
            mimeType: 'image/webp',
        })).resolves.toMatchObject({
            blob,
            dataUrl: 'data:image/webp;base64,YQ==',
            width: 800,
            height: 400,
            originalSize: 100,
            compressedSize: blob.size,
        });
        expect(drawImage).toHaveBeenCalledWith(expect.any(MockImage), 0, 0, 800, 400);
        expect(context.imageSmoothingEnabled).toBe(true);
        expect(context.imageSmoothingQuality).toBe('high');
        expect(revoke).toHaveBeenCalledWith('blob:test');
    });

    it('rejects image load, missing canvas context, and empty canvas output', async () => {
        const originalCreateElement = document.createElement.bind(document);
        vi.stubGlobal('URL', {
            createObjectURL: vi.fn(() => 'blob:test'),
            revokeObjectURL: vi.fn(),
        });
        const file = new File(['source'], 'source.jpg');

        class FailedImage {
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            set src(_value: string) {
                this.onerror?.();
            }
        }
        vi.stubGlobal('Image', FailedImage);
        await expect(compressImage(file)).rejects.toThrow('Failed to load image');

        class LoadedImage {
            width = 100;
            height = 100;
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            set src(_value: string) {
                this.onload?.();
            }
        }
        vi.stubGlobal('Image', LoadedImage);
        vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => (
            tagName === 'canvas'
                ? { width: 0, height: 0, getContext: () => null }
                : originalCreateElement(tagName)
        )) as typeof document.createElement);
        await expect(compressImage(file)).rejects.toThrow('Canvas 2D context not available');

        vi.restoreAllMocks();
        vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => (
            tagName === 'canvas'
                ? {
                    width: 0,
                    height: 0,
                    getContext: () => ({
                        imageSmoothingEnabled: false,
                        imageSmoothingQuality: 'low',
                        drawImage: vi.fn(),
                    }),
                    toBlob: (callback: BlobCallback) => callback(null),
                }
                : originalCreateElement(tagName)
        )) as typeof document.createElement);
        await expect(compressImage(file)).rejects.toThrow('Failed to compress image');
    });

    it('compresses files in batches and reports completed progress', async () => {
        const canvas = {
            width: 0,
            height: 0,
            getContext: () => ({
                imageSmoothingEnabled: false,
                imageSmoothingQuality: 'low',
                drawImage: vi.fn(),
            }),
            toBlob: (callback: BlobCallback) => callback(new Blob(['x'])),
        };
        const originalCreateElement = document.createElement.bind(document);
        vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => (
            tagName === 'canvas' ? canvas : originalCreateElement(tagName)
        )) as typeof document.createElement);
        vi.stubGlobal('URL', {
            createObjectURL: vi.fn(() => 'blob:test'),
            revokeObjectURL: vi.fn(),
        });
        class MockImage {
            width = 10;
            height = 10;
            onload: (() => void) | null = null;
            set src(_value: string) {
                this.onload?.();
            }
        }
        class MockFileReader {
            result = 'data:image/jpeg;base64,eA==';
            onloadend: (() => void) | null = null;
            readAsDataURL() {
                this.onloadend?.();
            }
        }
        vi.stubGlobal('Image', MockImage);
        vi.stubGlobal('FileReader', MockFileReader);
        const files = Array.from({ length: 4 }, (_, index) => new File(['x'], `${index}.jpg`));
        const progress = vi.fn();

        const results = await compressImages(files, {}, progress);

        expect(results).toHaveLength(4);
        expect(progress).toHaveBeenNthCalledWith(1, 3, 4);
        expect(progress).toHaveBeenNthCalledWith(2, 4, 4);
    });
});
