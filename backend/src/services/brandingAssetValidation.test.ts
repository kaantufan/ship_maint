import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { validateBrandingAsset } from './brandingAssetValidation';

async function png(width = 256, height = 128): Promise<Buffer> {
    return sharp({
        create: { width, height, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } },
    }).png().toBuffer();
}

describe('validateBrandingAsset', () => {
    it('accepts a decoded PNG logo and derives its canonical MIME type', async () => {
        await expect(validateBrandingAsset({
            kind: 'logo',
            declaredMimeType: 'image/png',
            buffer: await png(),
        })).resolves.toMatchObject({ contentType: 'image/png', extension: '.png', width: 256, height: 128 });
    });

    it('rejects a MIME claim whose bytes are not an image of the declared type', async () => {
        await expect(validateBrandingAsset({
            kind: 'logo',
            declaredMimeType: 'image/png',
            buffer: Buffer.from('not an image'),
        })).rejects.toMatchObject({ code: 'BRANDING_ASSET_INVALID_CONTENT' });
    });

    it('rejects an oversized raster dimension before storage', async () => {
        await expect(validateBrandingAsset({
            kind: 'logo',
            declaredMimeType: 'image/png',
            buffer: await png(4097, 1),
        })).rejects.toMatchObject({ code: 'BRANDING_ASSET_DIMENSIONS_INVALID' });
    });

    it('rejects SVG active content instead of silently stripping it', async () => {
        await expect(validateBrandingAsset({
            kind: 'logo',
            declaredMimeType: 'image/svg+xml',
            buffer: Buffer.from('<svg width="64" height="64" xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
        })).rejects.toMatchObject({ code: 'BRANDING_ASSET_UNSAFE_SVG' });
    });

    it('rejects SVG as a login background even when it contains no active content', async () => {
        await expect(validateBrandingAsset({
            kind: 'login-background',
            declaredMimeType: 'image/svg+xml',
            buffer: Buffer.from('<svg width="64" height="64" xmlns="http://www.w3.org/2000/svg"/>'),
        })).rejects.toMatchObject({ code: 'BRANDING_ASSET_TYPE_INVALID' });
    });

    it('accepts a bounded ICO favicon only when its header and frame dimensions are valid', async () => {
        const ico = Buffer.alloc(23);
        ico.writeUInt16LE(0, 0);
        ico.writeUInt16LE(1, 2);
        ico.writeUInt16LE(1, 4);
        ico[6] = 32;
        ico[7] = 32;
        ico.writeUInt32LE(1, 14);
        ico.writeUInt32LE(22, 18);
        ico[22] = 0;
        await expect(validateBrandingAsset({
            kind: 'favicon',
            declaredMimeType: 'image/x-icon',
            buffer: ico,
        })).resolves.toMatchObject({ contentType: 'image/x-icon', extension: '.ico', width: 32, height: 32 });
    });
});
