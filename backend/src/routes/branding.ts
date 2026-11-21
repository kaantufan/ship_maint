/**
 * Branding Routes — White-Label Branding API
 * 
 * Public:
 *   GET  /api/branding/public  — Host-resolved branding for login page (no auth required)
 * 
 * Authenticated (ADMIN):
 *   GET  /api/branding           — Get branding settings for own company
 *   PUT  /api/branding           — Update branding settings
 *   POST /api/branding/logo      — Logo upload
 *   POST /api/branding/favicon   — Favicon upload
 *   POST /api/branding/login-bg  — Login background image upload
 *   DELETE /api/branding/logo    — Delete logo
 */
import { Router, Request, Response } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { createRateLimitStore } from '../middleware/redisRateLimitStore';
import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { getStorageService } from '../services/storageService';
import logger from '../config/logger';
import {
    BrandingAssetKind,
    BrandingAssetValidationError,
    validateBrandingAsset,
} from '../services/brandingAssetValidation';
import { parseOrganizationCode } from '../utils/organizationCode';
import {
    enforceStorageReferenceWriteDeadline,
    processStorageDeletion,
    queueStorageDeletion,
    reserveStorageUploadsForWrite,
    retireStorageUploadReservation,
    STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS,
    writeReservedStorageUpload,
} from '../services/storageDeletionOutboxService';

const router = Router();
const storageService = getStorageService();

const getTenantCompany = (companyId: string) => getTenantPrisma(companyId).company;

// Rate limiter for branding uploads (10 per 15 minutes)
const brandingUploadLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    store: createRateLimitStore('branding-upload'),
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many branding upload requests. Please try again later.' } }});

// Multer for image uploads (branding assets)
const upload = multer({
    storage: multer.memoryStorage(),
    fileFilter: (_req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
        const allowedTypes = ['image/jpeg', 'image/png', 'image/svg+xml', 'image/webp', 'image/x-icon', 'image/vnd.microsoft.icon'];
        if (allowedTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error('Invalid file type. Allowed: JPEG, PNG, SVG, WebP, ICO'));
        }
    },
    limits: { fileSize: 5 * 1024 * 1024 }, // 5MB max
});

// Hex color validation
const HEX_COLOR_REGEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

// Default branding values
const DEFAULT_BRANDING = {
    primaryColor: '#0f766e',
    secondaryColor: '#09090b',
    accentColor: '#06B6D4',
    appTitle: 'Neryth',
    logoUrl: null,
    faviconUrl: null,
    loginBgImage: null,
    emailLogoUrl: null,
    supportEmail: null,
    supportUrl: null};

type BrandingRecord = {
    id?: string;
    name?: string;
    subdomain: string | null;
    logoUrl: string | null;
    logoFileSize?: bigint | null;
    faviconUrl: string | null;
    faviconFileSize?: bigint | null;
    loginBgImage: string | null;
    loginBgImageFileSize?: bigint | null;
    emailLogoUrl?: string | null;
    emailLogoFileSize?: bigint | null;
    appTitle: string | null;
    primaryColor?: string | null;
    secondaryColor?: string | null;
    accentColor?: string | null;
    supportEmail?: string | null;
    supportUrl?: string | null;
    updatedAt: Date;
};

function brandingVersion(company: BrandingRecord): string {
    return crypto.createHash('sha256').update(JSON.stringify({
        updatedAt: company.updatedAt.toISOString(),
        logoUrl: company.logoUrl,
        faviconUrl: company.faviconUrl,
        loginBgImage: company.loginBgImage,
        appTitle: company.appTitle,
    })).digest('base64url');
}

function publicCacheHeaders(res: Response, version: string): Response {
    return res.set({
        // Signed media URLs are short-lived and each asset key is immutable.
        // Revalidation keeps a newly uploaded tenant identity from lingering on
        // the public login page behind a one-hour CDN/browser cache.
        'Cache-Control': 'public, max-age=0, must-revalidate',
        ETag: `W/"branding-${version}"`,
        Vary: 'Host',
    });
}

function sendValidationError(res: Response, error: BrandingAssetValidationError): void {
    res.status(400).json({ success: false, error: { code: error.code, message: error.message } });
}

function sendStorageQuotaError(res: Response, error: unknown): boolean {
    if (!error || typeof error !== 'object' || !('code' in error)
        || error.code !== 'SUBSCRIPTION_STORAGE_LIMIT_REACHED') return false;
    res.status(413).json({
        success: false,
        error: {
            code: String(error.code),
            message: 'The subscription storage allowance would be exceeded.',
        },
    });
    return true;
}

async function replaceBrandingAsset(
    companyId: string,
    field: 'logoUrl' | 'faviconUrl' | 'loginBgImage',
    kind: BrandingAssetKind,
    file: Express.Multer.File,
): Promise<{
    key: string;
    url: string | null;
    subdomain: string | null;
    brandingVersion: string;
    deletionPending: boolean;
}> {
    const sizeField = {
        logoUrl: 'logoFileSize',
        faviconUrl: 'faviconFileSize',
        loginBgImage: 'loginBgImageFileSize',
    }[field] as 'logoFileSize' | 'faviconFileSize' | 'loginBgImageFileSize';
    const validated = await validateBrandingAsset({
        kind,
        declaredMimeType: file.mimetype,
        buffer: file.buffer,
    });
    const db = getTenantPrisma(companyId);
    const [uploadReservation] = await reserveStorageUploadsForWrite(
        db,
        companyId,
        [{
            category: 'branding',
            filename: `${kind}${validated.extension}`,
            byteSize: validated.buffer.byteLength,
        }],
    );
    await writeReservedStorageUpload(
        uploadReservation,
        validated.buffer,
        validated.contentType,
        storageService,
    );
    const key = uploadReservation.objectKey;
    const mutation = await db.$transaction(async (tx) => {
            await enforceStorageReferenceWriteDeadline(tx);
            await tx.$queryRaw(Prisma.sql`
                SELECT "id"
                FROM "companies"
                WHERE "id" = ${companyId}
                FOR UPDATE
            `);
            const existing = await tx.company.findUnique({
                where: { id: companyId },
                select: { [field]: true, [sizeField]: true },
            }) as (Pick<BrandingRecord, typeof field> & Pick<BrandingRecord, typeof sizeField>) | null;
            const updated = await tx.company.update({
                where: { id: companyId },
                data: {
                    [field]: key,
                    [sizeField]: BigInt(validated.buffer.byteLength),
                },
                select: {
                    subdomain: true,
                    logoUrl: true,
                    faviconUrl: true,
                    loginBgImage: true,
                    appTitle: true,
                    updatedAt: true,
                },
            }) as BrandingRecord;
            const previousKey = existing?.[field];
            const deletion = previousKey && previousKey !== key
                ? await queueStorageDeletion(tx, companyId, previousKey, {
                    byteSize: existing?.[sizeField] ?? null,
                })
                : null;
            await retireStorageUploadReservation(tx, companyId, uploadReservation);
            return { updated, deletionId: deletion?.id ?? null };
        }, STORAGE_REFERENCE_WRITE_TRANSACTION_OPTIONS);

    const deletionCompleted = mutation.deletionId
        ? await processStorageDeletion(db, companyId, mutation.deletionId)
        : true;
    let url: string | null = null;
    try { url = await storageService.getSignedUrl(key, 7200); } catch (error) { logger.warn('Branding asset URL signing failed', { companyId, key, error }); }
    return {
        key,
        url,
        subdomain: mutation.updated.subdomain,
        brandingVersion: brandingVersion(mutation.updated),
        deletionPending: !deletionCompleted,
    };
}

async function processBrandingDeletions(
    db: ReturnType<typeof getTenantPrisma>,
    companyId: string,
    deletionIds: string[],
): Promise<boolean> {
    let complete = true;
    for (const deletionId of deletionIds) {
        if (!(await processStorageDeletion(db, companyId, deletionId))) complete = false;
    }
    return complete;
}

/**
 * Public branding payload for a host without a resolved tenant. Support
 * contact details are deliberately absent from every public response.
 */
const PUBLIC_DEFAULT_BRANDING = {
    primaryColor: DEFAULT_BRANDING.primaryColor,
    secondaryColor: DEFAULT_BRANDING.secondaryColor,
    accentColor: DEFAULT_BRANDING.accentColor,
    appTitle: DEFAULT_BRANDING.appTitle,
    logoUrl: null,
    faviconUrl: null,
    loginBgImage: null,
    supportUrl: null,
};

function sendDefaultPublicBranding(res: Response): void {
    publicCacheHeaders(res, 'default-v1').json({
        success: true,
        data: { ...PUBLIC_DEFAULT_BRANDING, brandingVersion: 'default-v1' }});
}

/**
 * GET /branding/public[?subdomain=xxx]
 * Public endpoint — no auth required.
 * Returns branding data for login page rendering.
 *
 * Tenant identity is resolved ONLY from the request Host (req.tenantId set by
 * tenantResolver). The optional `subdomain` query label is a consistency
 * check for tenant hosts and is never used as a lookup key: on the shared
 * app host (no host-resolved tenant) default branding is returned, so the
 * endpoint cannot be used to enumerate tenants. Inactive or suspended
 * tenants fall back to default branding, and supportEmail is never exposed
 * unauthenticated (it is available from the authenticated GET /branding).
 * Cache-Control: must revalidate (responses contain time-bounded signed URLs).
 */
router.get('/public', async (req: Request, res: Response) => {
    try {
        if (!req.tenantId) {
            return sendDefaultPublicBranding(res);
        }

        const rawSubdomain = typeof req.query.subdomain === 'string'
            ? req.query.subdomain
            : undefined;
        const requestedSubdomain = rawSubdomain === undefined
            ? undefined
            : parseOrganizationCode(rawSubdomain) || undefined;

        if (
            requestedSubdomain
            && requestedSubdomain !== req.tenantSubdomain?.toLowerCase()
        ) {
            // Never let a tenant host render another tenant's identity. This
            // closes the same branding/phishing boundary as authenticated login.
            return res.status(404).json({ success: false, error: { code: 'BRANDING_NOT_FOUND', message: 'Branding not found' } });
        }

        const company = await prisma.company.findFirst({
            where: { id: req.tenantId, isActive: true, status: { not: 'suspended' } },
            select: {
                name: true,
                subdomain: true,
                logoUrl: true,
                primaryColor: true,
                secondaryColor: true,
                accentColor: true,
                loginBgImage: true,
                faviconUrl: true,
                appTitle: true,
                supportUrl: true,
                updatedAt: true}}) as BrandingRecord | null;

        if (!company) {
            return sendDefaultPublicBranding(res);
        }

        const version = brandingVersion(company);
        if (req.headers['if-none-match'] === `W/"branding-${version}"`) {
            publicCacheHeaders(res, version).status(304).end();
            return;
        }

        // Generate signed URLs for stored assets
        let logoSignedUrl = null;
        let faviconSignedUrl = null;
        let loginBgSignedUrl = null;

        if (company.logoUrl) {
            try { logoSignedUrl = await storageService.getSignedUrl(company.logoUrl, 7200); } catch (e) { logger.warn("Storage operation failed", { error: e }); }
        }
        if (company.faviconUrl) {
            try { faviconSignedUrl = await storageService.getSignedUrl(company.faviconUrl, 7200); } catch (e) { logger.warn("Storage operation failed", { error: e }); }
        }
        if (company.loginBgImage) {
            try { loginBgSignedUrl = await storageService.getSignedUrl(company.loginBgImage, 7200); } catch (e) { logger.warn("Storage operation failed", { error: e }); }
        }

        publicCacheHeaders(res, version).json({
            success: true,
            data: {
                companyName: company.name,
                subdomain: company.subdomain,
                primaryColor: company.primaryColor || DEFAULT_BRANDING.primaryColor,
                secondaryColor: company.secondaryColor || DEFAULT_BRANDING.secondaryColor,
                accentColor: company.accentColor || DEFAULT_BRANDING.accentColor,
                appTitle: company.appTitle || DEFAULT_BRANDING.appTitle,
                logoUrl: logoSignedUrl,
                faviconUrl: faviconSignedUrl,
                loginBgImage: loginBgSignedUrl,
                supportUrl: company.supportUrl,
                brandingVersion: version}});
    } catch (error) {
        logger.error('Error fetching public branding:', error);
        res.status(500).json({ success: false, error: { code: 'BRANDING_FETCH_FAILED', message: 'Could not retrieve branding data' } });
    }
});

/**
 * GET /branding
 * Authenticated — returns current company's branding settings.
 */
router.get('/', authenticate, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const company = await getTenantCompany(user.companyId).findUnique({
            where: { id: user.companyId },
            select: {
                name: true,
                subdomain: true,
                logoUrl: true,
                primaryColor: true,
                secondaryColor: true,
                accentColor: true,
                loginBgImage: true,
                faviconUrl: true,
                emailLogoUrl: true,
                appTitle: true,
                supportEmail: true,
                supportUrl: true,
                updatedAt: true}}) as BrandingRecord | null;

        if (!company) {
            return res.status(404).json({ success: false, error: 'Company not found' });
        }

        // Generate signed URLs
        let logoSignedUrl = null;
        let faviconSignedUrl = null;
        let loginBgSignedUrl = null;
        let emailLogoSignedUrl = null;

        if (company.logoUrl) {
            try { logoSignedUrl = await storageService.getSignedUrl(company.logoUrl, 7200); } catch (e) { logger.warn("Storage operation failed", { error: e }); }
        }
        if (company.faviconUrl) {
            try { faviconSignedUrl = await storageService.getSignedUrl(company.faviconUrl, 7200); } catch (e) { logger.warn("Storage operation failed", { error: e }); }
        }
        if (company.loginBgImage) {
            try { loginBgSignedUrl = await storageService.getSignedUrl(company.loginBgImage, 7200); } catch (e) { logger.warn("Storage operation failed", { error: e }); }
        }
        if (company.emailLogoUrl) {
            try { emailLogoSignedUrl = await storageService.getSignedUrl(company.emailLogoUrl, 7200); } catch (e) { logger.warn("Storage operation failed", { error: e }); }
        }

        res.json({
            success: true,
            data: {
                companyName: company.name,
                subdomain: company.subdomain,
                primaryColor: company.primaryColor || DEFAULT_BRANDING.primaryColor,
                secondaryColor: company.secondaryColor || DEFAULT_BRANDING.secondaryColor,
                accentColor: company.accentColor || DEFAULT_BRANDING.accentColor,
                appTitle: company.appTitle || DEFAULT_BRANDING.appTitle,
                logoUrl: company.logoUrl, // raw key
                logoSignedUrl,
                faviconUrl: company.faviconUrl,
                faviconSignedUrl,
                loginBgImage: company.loginBgImage,
                loginBgSignedUrl,
                emailLogoUrl: company.emailLogoUrl,
                emailLogoSignedUrl,
                supportEmail: company.supportEmail,
                supportUrl: company.supportUrl,
                brandingVersion: brandingVersion(company)}});
    } catch (error) {
        logger.error('Error fetching branding:', error);
        res.status(500).json({ success: false, error: 'Could not retrieve branding data' });
    }
});

/**
 * PUT /branding
 * ADMIN only — update branding settings (colors, title, support info).
 */
router.put('/', authenticate, requireRole('ADMIN'), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const { primaryColor, secondaryColor, accentColor, appTitle, supportEmail, supportUrl } = req.body;

        // Validate hex colors
        const updates: Record<string, any> = {};

        if (primaryColor !== undefined) {
            if (primaryColor && !HEX_COLOR_REGEX.test(primaryColor)) {
                return res.status(400).json({ success: false, error: 'primaryColor must be a valid hex color (#RRGGBB)' });
            }
            updates.primaryColor = primaryColor || null;
        }
        if (secondaryColor !== undefined) {
            if (secondaryColor && !HEX_COLOR_REGEX.test(secondaryColor)) {
                return res.status(400).json({ success: false, error: 'secondaryColor must be a valid hex color (#RRGGBB)' });
            }
            updates.secondaryColor = secondaryColor || null;
        }
        if (accentColor !== undefined) {
            if (accentColor && !HEX_COLOR_REGEX.test(accentColor)) {
                return res.status(400).json({ success: false, error: 'accentColor must be a valid hex color (#RRGGBB)' });
            }
            updates.accentColor = accentColor || null;
        }
        if (appTitle !== undefined) {
            updates.appTitle = appTitle?.trim() || null;
        }
        if (supportEmail !== undefined) {
            updates.supportEmail = supportEmail?.trim() || null;
        }
        if (supportUrl !== undefined) {
            updates.supportUrl = supportUrl?.trim() || null;
        }

        if (Object.keys(updates).length === 0) {
            return res.status(400).json({ success: false, error: 'No fields to update' });
        }

        const updated = await getTenantCompany(user.companyId).update({
            where: { id: user.companyId },
            data: updates,
            select: {
                primaryColor: true,
                secondaryColor: true,
                accentColor: true,
                appTitle: true,
                supportEmail: true,
                supportUrl: true,
                subdomain: true,
                logoUrl: true,
                faviconUrl: true,
                loginBgImage: true,
                updatedAt: true}}) as BrandingRecord;

        logger.info(`Branding updated for company ${user.companyId}`);
        res.json({ success: true, data: { ...updated, brandingVersion: brandingVersion(updated) } });
    } catch (error) {
        logger.error('Error updating branding:', error);
        res.status(500).json({ success: false, error: 'Could not update branding' });
    }
});

/**
 * POST /branding/logo
 * ADMIN only — upload company logo.
 */
router.post('/logo', brandingUploadLimiter, authenticate, requireRole('ADMIN'), upload.single('file'), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const file = req.file;
        if (!file) {
            return res.status(400).json({ success: false, error: 'File is required' });
        }
        const asset = await replaceBrandingAsset(user.companyId, 'logoUrl', 'logo', file);
        logger.info(`Logo uploaded for company ${user.companyId}: ${asset.key}`);
        res.json({ success: true, data: asset });
    } catch (error) {
        if (sendStorageQuotaError(res, error)) return;
        if (error instanceof BrandingAssetValidationError) return sendValidationError(res, error);
        logger.error('Error uploading logo:', error);
        res.status(500).json({ success: false, error: 'Could not upload logo' });
    }
});

/**
 * POST /branding/favicon
 * ADMIN only — upload favicon.
 */
router.post('/favicon', brandingUploadLimiter, authenticate, requireRole('ADMIN'), upload.single('file'), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const file = req.file;
        if (!file) {
            return res.status(400).json({ success: false, error: 'File is required' });
        }
        const asset = await replaceBrandingAsset(user.companyId, 'faviconUrl', 'favicon', file);
        res.json({ success: true, data: asset });
    } catch (error) {
        if (sendStorageQuotaError(res, error)) return;
        if (error instanceof BrandingAssetValidationError) return sendValidationError(res, error);
        logger.error('Error uploading favicon:', error);
        res.status(500).json({ success: false, error: 'Could not upload favicon' });
    }
});

/**
 * POST /branding/login-bg
 * ADMIN only — upload login background image.
 */
router.post('/login-bg', brandingUploadLimiter, authenticate, requireRole('ADMIN'), upload.single('file'), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const file = req.file;
        if (!file) {
            return res.status(400).json({ success: false, error: 'File is required' });
        }
        const asset = await replaceBrandingAsset(user.companyId, 'loginBgImage', 'login-background', file);
        res.json({ success: true, data: asset });
    } catch (error) {
        if (sendStorageQuotaError(res, error)) return;
        if (error instanceof BrandingAssetValidationError) return sendValidationError(res, error);
        logger.error('Error uploading login background:', error);
        res.status(500).json({ success: false, error: 'Could not upload background image' });
    }
});

/**
 * DELETE /branding/logo
 * ADMIN only — remove logo, revert to default.
 */
router.delete('/logo', authenticate, requireRole('ADMIN'), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const deletionId = await db.$transaction(async (tx) => {
            await tx.$queryRaw(Prisma.sql`
                SELECT "id"
                FROM "companies"
                WHERE "id" = ${user.companyId}
                FOR UPDATE
            `);
            const existing = await tx.company.findUnique({
                where: { id: user.companyId },
                select: { logoUrl: true, logoFileSize: true },
            });
            const deletion = existing?.logoUrl
                ? await queueStorageDeletion(tx, user.companyId, existing.logoUrl, {
                    byteSize: existing.logoFileSize,
                })
                : null;
            await tx.company.update({
                where: { id: user.companyId },
                data: { logoUrl: null, logoFileSize: null },
            });
            return deletion?.id ?? null;
        });
        const complete = deletionId
            ? await processStorageDeletion(db, user.companyId, deletionId)
            : true;
        res.status(complete ? 200 : 202).json({
            success: true,
            message: complete ? 'Logo deleted' : 'Logo deletion queued',
            data: { deletionPending: !complete },
        });
    } catch (error) {
        logger.error('Error deleting logo:', error);
        res.status(500).json({ success: false, error: 'Could not delete logo' });
    }
});

/**
 * PUT /branding/reset
 * ADMIN only — reset all branding to defaults.
 */
router.put('/reset', authenticate, requireRole('ADMIN'), async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        const db = getTenantPrisma(user.companyId);
        const deletionIds = await db.$transaction(async (tx) => {
            await tx.$queryRaw(Prisma.sql`
                SELECT "id"
                FROM "companies"
                WHERE "id" = ${user.companyId}
                FOR UPDATE
            `);
            const existing = await tx.company.findUnique({
                where: { id: user.companyId },
                select: {
                    logoUrl: true,
                    logoFileSize: true,
                    faviconUrl: true,
                    faviconFileSize: true,
                    loginBgImage: true,
                    loginBgImageFileSize: true,
                    emailLogoUrl: true,
                    emailLogoFileSize: true,
                },
            });
            const objects: Array<{ key: string; byteSize: bigint | null | undefined }> = [];
            if (existing?.logoUrl) objects.push({ key: existing.logoUrl, byteSize: existing.logoFileSize });
            if (existing?.faviconUrl) objects.push({ key: existing.faviconUrl, byteSize: existing.faviconFileSize });
            if (existing?.loginBgImage) objects.push({ key: existing.loginBgImage, byteSize: existing.loginBgImageFileSize });
            if (existing?.emailLogoUrl) objects.push({ key: existing.emailLogoUrl, byteSize: existing.emailLogoFileSize });
            const uniqueObjects = [...new Map(objects.map(({ key, byteSize }) => (
                [key, { key, byteSize }]
            ))).values()];
            const queued = [];
            for (const object of uniqueObjects) {
                queued.push(await queueStorageDeletion(tx, user.companyId, object.key, {
                    byteSize: object.byteSize ?? null,
                }));
            }
            await tx.company.update({
                where: { id: user.companyId },
                data: {
                    primaryColor: DEFAULT_BRANDING.primaryColor,
                    secondaryColor: DEFAULT_BRANDING.secondaryColor,
                    accentColor: DEFAULT_BRANDING.accentColor,
                    appTitle: DEFAULT_BRANDING.appTitle,
                    logoUrl: null,
                    logoFileSize: null,
                    faviconUrl: null,
                    faviconFileSize: null,
                    loginBgImage: null,
                    loginBgImageFileSize: null,
                    emailLogoUrl: null,
                    emailLogoFileSize: null,
                    supportEmail: null,
                    supportUrl: null,
                },
            });
            return queued.map(({ id }) => id);
        });
        const complete = await processBrandingDeletions(db, user.companyId, deletionIds);

        logger.info(`Branding reset to defaults for company ${user.companyId}`);
        res.status(complete ? 200 : 202).json({
            success: true,
            data: { ...DEFAULT_BRANDING, deletionPending: !complete },
        });
    } catch (error) {
        logger.error('Error resetting branding:', error);
        res.status(500).json({ success: false, error: 'Could not reset branding' });
    }
});

export default router;
