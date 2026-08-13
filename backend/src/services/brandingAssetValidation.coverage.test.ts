import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { validateBrandingAsset } from './brandingAssetValidation';

describe('branding asset defensive format coverage', () => {
  it.each([
    ['image/jpeg', '.jpg', 'jpeg'],
    ['image/webp', '.webp', 'webp'],
  ] as const)('accepts decoded %s raster bytes', async (declaredMimeType, extension, format) => {
    const pipeline = sharp({ create: { width: 24, height: 12, channels: 3, background: '#123456' } });
    const buffer = await (format === 'jpeg' ? pipeline.jpeg() : pipeline.webp()).toBuffer();
    await expect(validateBrandingAsset({ kind: 'logo', declaredMimeType, buffer }))
      .resolves.toMatchObject({ contentType: declaredMimeType, extension, width: 24, height: 12 });
  });

  it('accepts a sanitized SVG with viewBox-derived dimensions', async () => {
    const result = await validateBrandingAsset({
      kind: 'favicon', declaredMimeType: 'image/svg+xml',
      buffer: Buffer.from('<?xml version="1.0"?><svg viewBox="0 0 32 16" xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1v1z"/></svg>'),
    });
    expect(result).toMatchObject({ contentType: 'image/svg+xml', extension: '.svg', width: 32, height: 16 });
  });

  it.each([
    [Buffer.alloc(0), 'image/png', 'BRANDING_ASSET_INVALID_CONTENT'],
    [Buffer.alloc(2 * 1024 * 1024 + 1), 'image/png', 'BRANDING_ASSET_TOO_LARGE'],
    [Buffer.from([0xc3, 0x28]), 'image/svg+xml', 'BRANDING_ASSET_INVALID_CONTENT'],
    [Buffer.from('not svg'), 'image/svg+xml', 'BRANDING_ASSET_INVALID_CONTENT'],
    [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml', 'BRANDING_ASSET_DIMENSIONS_INVALID'],
    [Buffer.from('<svg width="0" height="1" xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml', 'BRANDING_ASSET_DIMENSIONS_INVALID'],
    [Buffer.from('<svg width="1" height="1" xmlns="http://www.w3.org/2000/svg"><use href="https://evil.test/x"/></svg>'), 'image/svg+xml', 'BRANDING_ASSET_UNSAFE_SVG'],
  ] as const)('rejects malformed or unsafe content before storage', async (buffer, declaredMimeType, code) => {
    await expect(validateBrandingAsset({ kind: 'logo', declaredMimeType, buffer })).rejects.toMatchObject({ code });
  });

  it('normalizes the Microsoft ICO MIME alias and rejects corrupt frame data', async () => {
    const ico = Buffer.alloc(22);
    ico.writeUInt16LE(1, 2);
    ico.writeUInt16LE(1, 4);
    ico[6] = 16;
    ico[7] = 16;
    ico.writeUInt32LE(2, 14);
    ico.writeUInt32LE(22, 18);
    await expect(validateBrandingAsset({ kind: 'favicon', declaredMimeType: 'image/vnd.microsoft.icon', buffer: ico }))
      .rejects.toMatchObject({ code: 'BRANDING_ASSET_INVALID_CONTENT' });
  });

  it('rejects magic-looking raster bytes that cannot be decoded', async () => {
    await expect(validateBrandingAsset({ kind: 'logo', declaredMimeType: 'image/jpeg', buffer: Buffer.from([0xff, 0xd8, 0xff, 0x00]) }))
      .rejects.toMatchObject({ code: 'BRANDING_ASSET_INVALID_CONTENT' });
  });
});
