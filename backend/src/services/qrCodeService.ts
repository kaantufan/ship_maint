import QRCode from 'qrcode';
import { config } from '../config';
import logger from '../config/logger';

export type QREntityType = 'facility' | 'system' | 'part';

const COMPANY_SUBDOMAIN_PATTERN = /^(?!-)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const FORBIDDEN_SVG_MARKUP = /<(?:script|foreignObject|iframe|object|embed)\b|\bon[a-z]+\s*=|\b(?:href|xlink:href)\s*=/i;

interface QRGenerateOptions {
    width?: number;
    margin?: number;
    color?: { dark?: string; light?: string };
}

/**
 * Build the deep-link URL for a QR scan.
 * If APP_DOMAIN is set: https://{subdomain}.{domain}/scan/{entityType}/{entityId}
 * Otherwise:            {APP_URL}/scan/{entityType}/{entityId}
 */
export function buildScanUrl(entityType: QREntityType, entityId: string, companySubdomain?: string): string {
    const scanPath = `/scan/${entityType}/${encodeURIComponent(entityId)}`;
    if (config.appDomain && companySubdomain && COMPANY_SUBDOMAIN_PATTERN.test(companySubdomain)) {
        const protocol = config.cookieSecure ? 'https' : 'http';
        return new URL(scanPath, `${protocol}://${companySubdomain}.${config.appDomain}`).toString();
    }
    return new URL(scanPath, config.appUrl).toString();
}

function assertSafeGeneratedSvg(svg: string): string {
    const trimmed = svg.trimStart();
    if (!trimmed.startsWith('<svg') || FORBIDDEN_SVG_MARKUP.test(trimmed)) {
        throw new Error('QR SVG generator returned unsafe markup');
    }
    return svg;
}

/**
 * Generate a QR code as PNG Buffer
 */
export async function generateQRPng(
    entityType: QREntityType,
    entityId: string,
    companySubdomain?: string,
    options: QRGenerateOptions = {}
): Promise<Buffer> {
    const url = buildScanUrl(entityType, entityId, companySubdomain);
    const width = options.width || 200;
    const margin = options.margin ?? 2;

    const buffer = await QRCode.toBuffer(url, {
        type: 'png',
        width,
        margin,
        color: {
            dark: options.color?.dark || '#000000',
            light: options.color?.light || '#FFFFFF',
        },
        errorCorrectionLevel: 'M',
    });

    return buffer;
}

/**
 * Generate a QR code as SVG string
 */
export async function generateQRSvg(
    entityType: QREntityType,
    entityId: string,
    companySubdomain?: string,
    options: QRGenerateOptions = {}
): Promise<string> {
    const url = buildScanUrl(entityType, entityId, companySubdomain);
    const margin = options.margin ?? 2;

    const svg = await QRCode.toString(url, {
        type: 'svg',
        margin,
        color: {
            dark: options.color?.dark || '#000000',
            light: options.color?.light || '#FFFFFF',
        },
        errorCorrectionLevel: 'M',
    });

    return assertSafeGeneratedSvg(svg);
}

/**
 * Generate a QR code as data URL (base64 embedded PNG)
 */
export async function generateQRDataUrl(
    entityType: QREntityType,
    entityId: string,
    companySubdomain?: string,
    options: QRGenerateOptions = {}
): Promise<string> {
    const url = buildScanUrl(entityType, entityId, companySubdomain);
    const width = options.width || 200;
    const margin = options.margin ?? 2;

    const dataUrl = await QRCode.toDataURL(url, {
        width,
        margin,
        color: {
            dark: options.color?.dark || '#000000',
            light: options.color?.light || '#FFFFFF',
        },
        errorCorrectionLevel: 'M',
    });

    return dataUrl;
}

/**
 * Batch generate QR codes as PNG buffers.
 * Returns an array of { entityType, entityId, filename, buffer }.
 */
export async function batchGenerateQR(
    items: { entityType: QREntityType; entityId: string; label?: string }[],
    companySubdomain?: string,
    options: QRGenerateOptions = {}
): Promise<{ entityType: string; entityId: string; filename: string; buffer: Buffer }[]> {
    const results = await Promise.all(
        items.map(async (item) => {
            const buffer = await generateQRPng(item.entityType, item.entityId, companySubdomain, options);
            const label = item.label
                ? item.label.replace(/[^a-zA-Z0-9_-]/g, '_').substring(0, 50)
                : `${item.entityType}-${item.entityId.substring(0, 8)}`;
            return {
                entityType: item.entityType,
                entityId: item.entityId,
                filename: `${label}.png`,
                buffer,
            };
        })
    );

    logger.info('Batch QR generation complete', { count: results.length });
    return results;
}
