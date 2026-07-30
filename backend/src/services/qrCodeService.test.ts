import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    config: {
        appDomain: '',
        appUrl: 'http://localhost:5173',
        cookieSecure: false,
    },
}));

const mocks = vi.hoisted(() => ({
    toBuffer: vi.fn(),
    toString: vi.fn(),
    toDataURL: vi.fn(),
    logger: { info: vi.fn() },
}));

vi.mock('qrcode', () => ({
    default: {
        toBuffer: mocks.toBuffer,
        toString: mocks.toString,
        toDataURL: mocks.toDataURL,
    },
}));
vi.mock('../config', () => ({ config: state.config }));
vi.mock('../config/logger', () => ({ default: mocks.logger }));

import {
    batchGenerateQR,
    buildScanUrl,
    generateQRDataUrl,
    generateQRPng,
    generateQRSvg,
} from './qrCodeService';

describe('qrCodeService', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        state.config.appDomain = '';
        state.config.appUrl = 'http://localhost:5173';
        state.config.cookieSecure = false;
        mocks.toBuffer.mockResolvedValue(Buffer.from('png'));
        mocks.toString.mockResolvedValue('<svg />');
        mocks.toDataURL.mockResolvedValue('data:image/png;base64,cG5n');
    });

    it('builds fallback, HTTP tenant, and HTTPS tenant scan URLs', () => {
        expect(buildScanUrl('part', 'part-1', 'acme')).toBe(
            'http://localhost:5173/scan/part/part-1',
        );

        state.config.appDomain = 'neryth.example';
        expect(buildScanUrl('system', 'system-1')).toBe(
            'http://localhost:5173/scan/system/system-1',
        );
        expect(buildScanUrl('system', 'system-1', 'acme')).toBe(
            'http://acme.neryth.example/scan/system/system-1',
        );

        state.config.cookieSecure = true;
        expect(buildScanUrl('facility', 'facility-1', 'acme')).toBe(
            'https://acme.neryth.example/scan/facility/facility-1',
        );
    });

    it('generates PNG with defaults and explicit zero-safe options', async () => {
        await expect(generateQRPng('part', 'part-1')).resolves.toEqual(Buffer.from('png'));
        expect(mocks.toBuffer).toHaveBeenNthCalledWith(
            1,
            'http://localhost:5173/scan/part/part-1',
            {
                type: 'png',
                width: 200,
                margin: 2,
                color: { dark: '#000000', light: '#FFFFFF' },
                errorCorrectionLevel: 'M',
            },
        );

        await generateQRPng('part', 'part-2', undefined, {
            width: 512,
            margin: 0,
            color: { dark: '#111111', light: '#eeeeee' },
        });
        expect(mocks.toBuffer).toHaveBeenNthCalledWith(
            2,
            expect.stringContaining('/part/part-2'),
            expect.objectContaining({
                width: 512,
                margin: 0,
                color: { dark: '#111111', light: '#eeeeee' },
            }),
        );
    });

    it('generates SVG with default and partial custom colors', async () => {
        await expect(generateQRSvg('system', 'system-1')).resolves.toBe('<svg />');
        expect(mocks.toString).toHaveBeenNthCalledWith(
            1,
            expect.stringContaining('/system/system-1'),
            {
                type: 'svg',
                margin: 2,
                color: { dark: '#000000', light: '#FFFFFF' },
                errorCorrectionLevel: 'M',
            },
        );

        await generateQRSvg('system', 'system-2', undefined, {
            margin: 0,
            color: { dark: '#222222' },
        });
        expect(mocks.toString).toHaveBeenNthCalledWith(
            2,
            expect.any(String),
            expect.objectContaining({
                margin: 0,
                color: { dark: '#222222', light: '#FFFFFF' },
            }),
        );
    });

    it('generates data URLs with default and partial custom options', async () => {
        await expect(generateQRDataUrl('facility', 'facility-1')).resolves.toBe(
            'data:image/png;base64,cG5n',
        );
        expect(mocks.toDataURL).toHaveBeenNthCalledWith(
            1,
            expect.stringContaining('/facility/facility-1'),
            expect.objectContaining({
                width: 200,
                margin: 2,
                color: { dark: '#000000', light: '#FFFFFF' },
            }),
        );

        await generateQRDataUrl('facility', 'facility-2', undefined, {
            width: 640,
            margin: 0,
            color: { light: '#fafafa' },
        });
        expect(mocks.toDataURL).toHaveBeenNthCalledWith(
            2,
            expect.any(String),
            expect.objectContaining({
                width: 640,
                margin: 0,
                color: { dark: '#000000', light: '#fafafa' },
            }),
        );
    });

    it('batch-generates sanitized, bounded, and fallback filenames', async () => {
        const longLabel = `Engine / fuel filter ${'x'.repeat(80)}`;
        const result = await batchGenerateQR([
            { entityType: 'part', entityId: '12345678-aaaa', label: longLabel },
            { entityType: 'system', entityId: 'abcdefgh-1234' },
        ], 'acme', { width: 300 });

        expect(result).toHaveLength(2);
        expect(result[0]).toEqual(expect.objectContaining({
            entityType: 'part',
            entityId: '12345678-aaaa',
            filename: expect.stringMatching(/^[a-zA-Z0-9_-]{1,50}\.png$/),
            buffer: Buffer.from('png'),
        }));
        expect(result[0].filename.length).toBeLessThanOrEqual(54);
        expect(result[1].filename).toBe('system-abcdefgh.png');
        expect(mocks.toBuffer).toHaveBeenCalledTimes(2);
        expect(mocks.logger.info).toHaveBeenCalledWith(
            'Batch QR generation complete',
            { count: 2 },
        );
    });

    it('supports an empty batch without invoking the QR library', async () => {
        await expect(batchGenerateQR([])).resolves.toEqual([]);
        expect(mocks.toBuffer).not.toHaveBeenCalled();
        expect(mocks.logger.info).toHaveBeenCalledWith(
            'Batch QR generation complete',
            { count: 0 },
        );
    });
});
