import DOMPurify from 'isomorphic-dompurify';
import sharp from 'sharp';

export type BrandingAssetKind = 'logo' | 'favicon' | 'login-background';

type BrandingAssetPolicy = {
    maxBytes: number;
    allowedContentTypes: readonly string[];
    maxWidth: number;
    maxHeight: number;
    maxPixels: number;
};

const POLICIES: Record<BrandingAssetKind, BrandingAssetPolicy> = {
    // Logo and favicon limits deliberately stay low because they are rendered in
    // navigation chrome. Login backgrounds need more room but still cap decoded
    // pixels to prevent image-bomb memory pressure in Sharp and browsers.
    logo: {
        maxBytes: 2 * 1024 * 1024,
        allowedContentTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/svg+xml'],
        maxWidth: 4096,
        maxHeight: 4096,
        maxPixels: 16_000_000,
    },
    favicon: {
        maxBytes: 512 * 1024,
        allowedContentTypes: ['image/png', 'image/webp', 'image/svg+xml', 'image/x-icon'],
        maxWidth: 512,
        maxHeight: 512,
        maxPixels: 262_144,
    },
    'login-background': {
        maxBytes: 5 * 1024 * 1024,
        allowedContentTypes: ['image/jpeg', 'image/png', 'image/webp'],
        maxWidth: 4096,
        maxHeight: 4096,
        maxPixels: 16_000_000,
    },
};

const CONTENT_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/svg+xml', 'image/x-icon', 'image/vnd.microsoft.icon']);

export class BrandingAssetValidationError extends Error {
    constructor(
        readonly code: 'BRANDING_ASSET_TYPE_INVALID' | 'BRANDING_ASSET_INVALID_CONTENT' | 'BRANDING_ASSET_DIMENSIONS_INVALID' | 'BRANDING_ASSET_UNSAFE_SVG' | 'BRANDING_ASSET_TOO_LARGE',
        message: string,
    ) {
        super(message);
        this.name = 'BrandingAssetValidationError';
    }
}

export interface ValidatedBrandingAsset {
    buffer: Buffer;
    contentType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/svg+xml' | 'image/x-icon';
    extension: '.jpg' | '.png' | '.webp' | '.svg' | '.ico';
    width: number;
    height: number;
}

function contentTypeFromMagic(buffer: Buffer): ValidatedBrandingAsset['contentType'] | null {
    if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
    if (buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
    if (buffer.length >= 6 && buffer.readUInt16LE(0) === 0 && buffer.readUInt16LE(2) === 1 && buffer.readUInt16LE(4) >= 1) return 'image/x-icon';
    return null;
}

function assertWithinDimensions(policy: BrandingAssetPolicy, width: number, height: number): void {
    if (
        !Number.isSafeInteger(width)
        || !Number.isSafeInteger(height)
        || width < 1
        || height < 1
        || width > policy.maxWidth
        || height > policy.maxHeight
        || width * height > policy.maxPixels
    ) {
        throw new BrandingAssetValidationError('BRANDING_ASSET_DIMENSIONS_INVALID', 'Image dimensions exceed the allowed branding asset limits');
    }
}

function extensionFor(contentType: ValidatedBrandingAsset['contentType']): ValidatedBrandingAsset['extension'] {
    switch (contentType) {
        case 'image/jpeg': return '.jpg';
        case 'image/png': return '.png';
        case 'image/webp': return '.webp';
        case 'image/svg+xml': return '.svg';
        case 'image/x-icon': return '.ico';
    }
}

function decodeSvg(buffer: Buffer): string {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
        throw new BrandingAssetValidationError('BRANDING_ASSET_INVALID_CONTENT', 'SVG must be valid UTF-8');
    }
}

function svgDimensions(svg: string): { width: number; height: number } {
    const root = svg.match(/<svg\b([^>]*)>/i);
    if (!root) throw new BrandingAssetValidationError('BRANDING_ASSET_INVALID_CONTENT', 'SVG root element is missing');
    const attrs = root[1];
    const attr = (name: string) => attrs.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i'))?.[1];
    const parseDimension = (value: string | undefined) => {
        if (!value) return null;
        const match = value.trim().match(/^(\d+(?:\.\d+)?)(?:px)?$/i);
        return match ? Number(match[1]) : null;
    };
    const width = parseDimension(attr('width'));
    const height = parseDimension(attr('height'));
    if (width !== null && height !== null) return { width: Math.ceil(width), height: Math.ceil(height) };

    const viewBox = attr('viewBox')?.trim().split(/[\s,]+/).map(Number);
    if (viewBox?.length === 4 && viewBox.every(Number.isFinite)) {
        return { width: Math.ceil(viewBox[2]), height: Math.ceil(viewBox[3]) };
    }
    throw new BrandingAssetValidationError('BRANDING_ASSET_DIMENSIONS_INVALID', 'SVG must declare numeric width and height or a viewBox');
}

function assertSafeSvg(svg: string): void {
    const activeContent = [
        /<!DOCTYPE|<!ENTITY/i,
        /<\?(?!xml\b)/i,
        /<\s*(?:script|foreignObject|iframe|object|embed|style|animate|set|audio|video)\b/i,
        /\bon[a-z]+\s*=/i,
        /\b(?:javascript:|vbscript:|@import|url\s*\()/i,
        /\b(?:href|xlink:href)\s*=\s*["']\s*(?!#)/i,
        /\b(?:href|xlink:href)\s*=\s*(?!["']|#)/i,
    ];
    if (activeContent.some((pattern) => pattern.test(svg))) {
        throw new BrandingAssetValidationError('BRANDING_ASSET_UNSAFE_SVG', 'SVG contains active or externally referenced content');
    }
}

function parseIcoDimensions(buffer: Buffer): { width: number; height: number } {
    if (buffer.length < 22 || buffer.readUInt16LE(0) !== 0 || buffer.readUInt16LE(2) !== 1) {
        throw new BrandingAssetValidationError('BRANDING_ASSET_INVALID_CONTENT', 'ICO header is invalid');
    }
    const frameCount = buffer.readUInt16LE(4);
    if (frameCount < 1 || frameCount > 16 || buffer.length < 6 + frameCount * 16) {
        throw new BrandingAssetValidationError('BRANDING_ASSET_INVALID_CONTENT', 'ICO frame directory is invalid');
    }
    let largestWidth = 0;
    let largestHeight = 0;
    for (let index = 0; index < frameCount; index += 1) {
        const offset = 6 + index * 16;
        const width = buffer[offset] || 256;
        const height = buffer[offset + 1] || 256;
        const dataLength = buffer.readUInt32LE(offset + 8);
        const dataOffset = buffer.readUInt32LE(offset + 12);
        if (dataLength < 1 || dataOffset < 6 + frameCount * 16 || dataOffset + dataLength > buffer.length) {
            throw new BrandingAssetValidationError('BRANDING_ASSET_INVALID_CONTENT', 'ICO frame data is invalid');
        }
        largestWidth = Math.max(largestWidth, width);
        largestHeight = Math.max(largestHeight, height);
    }
    return { width: largestWidth, height: largestHeight };
}

export async function validateBrandingAsset(input: {
    kind: BrandingAssetKind;
    declaredMimeType: string;
    buffer: Buffer;
}): Promise<ValidatedBrandingAsset> {
    const policy = POLICIES[input.kind];
    const declared = input.declaredMimeType.toLowerCase();
    const normalizedDeclared = declared === 'image/vnd.microsoft.icon' ? 'image/x-icon' : declared;
    if (!CONTENT_TYPES.has(declared) || !policy.allowedContentTypes.includes(normalizedDeclared)) {
        throw new BrandingAssetValidationError('BRANDING_ASSET_TYPE_INVALID', 'This asset type does not allow the supplied image format');
    }
    if (input.buffer.length === 0) {
        throw new BrandingAssetValidationError('BRANDING_ASSET_INVALID_CONTENT', 'Image data is empty');
    }
    if (input.buffer.length > policy.maxBytes) {
        throw new BrandingAssetValidationError('BRANDING_ASSET_TOO_LARGE', 'Image file exceeds the allowed size');
    }

    if (declared === 'image/svg+xml') {
        const svg = decodeSvg(input.buffer);
        if (!/^\s*(?:<\?xml[^>]*>\s*)?<svg\b/i.test(svg)) {
            throw new BrandingAssetValidationError('BRANDING_ASSET_INVALID_CONTENT', 'SVG document is invalid');
        }
        assertSafeSvg(svg);
        const cleaned = DOMPurify.sanitize(svg, {
            USE_PROFILES: { svg: true, svgFilters: false },
            FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed', 'style', 'animate', 'set'],
        });
        if (!cleaned || cleaned.length === 0) {
            throw new BrandingAssetValidationError('BRANDING_ASSET_INVALID_CONTENT', 'SVG sanitization produced empty output');
        }
        const dimensions = svgDimensions(cleaned);
        assertWithinDimensions(policy, dimensions.width, dimensions.height);
        return {
            buffer: Buffer.from(cleaned, 'utf8'),
            contentType: 'image/svg+xml',
            extension: '.svg',
            ...dimensions,
        };
    }

    const detected = contentTypeFromMagic(input.buffer);
    if (!detected || detected !== normalizedDeclared) {
        throw new BrandingAssetValidationError('BRANDING_ASSET_INVALID_CONTENT', 'Image bytes do not match the declared MIME type');
    }
    if (detected === 'image/x-icon') {
        const dimensions = parseIcoDimensions(input.buffer);
        assertWithinDimensions(policy, dimensions.width, dimensions.height);
        return { buffer: input.buffer, contentType: detected, extension: extensionFor(detected), ...dimensions };
    }

    try {
        const metadata = await sharp(input.buffer, { limitInputPixels: policy.maxPixels }).metadata();
        if (!metadata.width || !metadata.height) {
            throw new BrandingAssetValidationError('BRANDING_ASSET_INVALID_CONTENT', 'Image dimensions are missing');
        }
        assertWithinDimensions(policy, metadata.width, metadata.height);
        return { buffer: input.buffer, contentType: detected, extension: extensionFor(detected), width: metadata.width, height: metadata.height };
    } catch (error) {
        if (error instanceof BrandingAssetValidationError) throw error;
        throw new BrandingAssetValidationError('BRANDING_ASSET_INVALID_CONTENT', 'Image bytes could not be decoded safely');
    }
}
