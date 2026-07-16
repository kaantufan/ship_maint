/**
 * Branding Routes — White-Label Branding API
 * 
 * Public:
 *   GET  /api/branding/public?subdomain=xxx  — Branding data for login page (no auth required)
 * 
 * Authenticated (ADMIN):
 *   GET  /api/branding           — Get branding settings for own company
 *   PUT  /api/branding           — Update branding settings
 *   POST /api/branding/logo      — Logo upload
 *   POST /api/branding/favicon   — Favicon upload
 *   POST /api/branding/login-bg  — Login background image upload
 *   DELETE /api/branding/logo    — Delete logo
 */
import { NextFunction, Router, Request, Response } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { prisma } from '../config/database';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { getStorageService } from '../services/storageService';
import logger from '../config/logger';
import DOMPurify from 'isomorphic-dompurify';
import { hasExpectedUploadContent } from '../utils/fileContentValidation';


// P0-6: Sanitize SVG uploads — strip <script>, event handlers, javascript: URIs.
// Returns { ok: false, reason } on rejection or { ok: true, buffer } with cleaned SVG bytes.
async function sanitizeSvgBuffer(buf: Buffer): Promise<{ ok: true; buffer: Buffer } | { ok: false; reason: string }> {
    const text = buf.toString('utf8');
    // Reject if not a real SVG (avoids passing non-SVG xml as image/svg+xml)
    if (!/^\s*<\?xml|^\s*<svg/i.test(text)) {
        return { ok: false, reason: 'Not an SVG document' };
    }
    const cleaned = DOMPurify.sanitize(text, {
        USE_PROFILES: { svg: true, svgFilters: true },
        FORBID_TAGS: ['script', 'foreignObject', 'iframe', 'object', 'embed'],
        FORBID_ATTR: ['onload', 'onclick', 'onerror', 'onmouseover', 'onmousedown', 'onmouseup', 'onfocus', 'onblur'],
    });
    if (!cleaned || cleaned.length === 0) {
        return { ok: false, reason: 'SVG sanitization produced empty output' };
    }
    return { ok: true, buffer: Buffer.from(cleaned, 'utf8') };
}

const router = Router();
const storageService = getStorageService();

const getTenantCompany = (companyId: string) => getTenantPrisma(companyId).company;

// Rate limiter for branding uploads (10 per 15 minutes)
const brandingUploadLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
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

function validateBrandingUploadContent(req: Request, res: Response, next: NextFunction): void {
    if (!req.file || hasExpectedUploadContent(req.file)) {
        next();
        return;
    }
    res.status(400).json({
        error: {
            code: 'FILE_CONTENT_MISMATCH',
            message: 'File content does not match its declared type',
        },
    });
}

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

/**
 * GET /branding/public?subdomain=xxx
 * Public endpoint — no auth required.
 * Returns branding data for login page rendering.
 * Cache-Control: 1 hour (branding rarely changes).
 */
router.get('/public', async (req: Request, res: Response) => {
    try {
        const { subdomain } = req.query;

        if (!subdomain || typeof subdomain !== 'string') {
            // Return default branding
            return res.set('Cache-Control', 'public, max-age=3600').json({
                success: true,
                data: DEFAULT_BRANDING});
        }

        const company = await prisma.company.findUnique({
            where: { subdomain: subdomain.toLowerCase() },
            select: {
                name: true,
                logoUrl: true,
                primaryColor: true,
                secondaryColor: true,
                accentColor: true,
                loginBgImage: true,
                faviconUrl: true,
                appTitle: true,
                supportEmail: true,
                supportUrl: true}});

        if (!company) {
            return res.set('Cache-Control', 'public, max-age=300').json({
                success: true,
                data: DEFAULT_BRANDING});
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

        res.set('Cache-Control', 'public, max-age=3600').json({
            success: true,
            data: {
                companyName: company.name,
                primaryColor: company.primaryColor || DEFAULT_BRANDING.primaryColor,
                secondaryColor: company.secondaryColor || DEFAULT_BRANDING.secondaryColor,
                accentColor: company.accentColor || DEFAULT_BRANDING.accentColor,
                appTitle: company.appTitle || DEFAULT_BRANDING.appTitle,
                logoUrl: logoSignedUrl,
                faviconUrl: faviconSignedUrl,
                loginBgImage: loginBgSignedUrl,
                supportEmail: company.supportEmail,
                supportUrl: company.supportUrl}});
    } catch (error) {
        logger.error('Error fetching public branding:', error);
        res.status(500).json({ success: false, error: 'Could not retrieve branding data' });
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
                logoUrl: true,
                primaryColor: true,
                secondaryColor: true,
                accentColor: true,
                loginBgImage: true,
                faviconUrl: true,
                emailLogoUrl: true,
                appTitle: true,
                supportEmail: true,
                supportUrl: true}});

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
                supportUrl: company.supportUrl}});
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
                supportUrl: true}});

        logger.info(`Branding updated for company ${user.companyId}`);
        res.json({ success: true, data: updated });
    } catch (error) {
        logger.error('Error updating branding:', error);
        res.status(500).json({ success: false, error: 'Could not update branding' });
    }
});

/**
 * POST /branding/logo
 * ADMIN only — upload company logo.
 */
router.post('/logo', brandingUploadLimiter, authenticate, requireRole('ADMIN'), upload.single('file'), validateBrandingUploadContent, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        let file = req.file;
        if (!file) {
            return res.status(400).json({ success: false, error: 'File is required' });
        }
        // P0-6: sanitize SVG uploads
        if (file.mimetype === 'image/svg+xml') {
            const result = await sanitizeSvgBuffer(file.buffer);
            if (!result.ok) {
                return res.status(400).json({ success: false, error: { code: 'INVALID_SVG', message: result.reason } });
            }
            file = { ...file, buffer: result.buffer, size: result.buffer.length } as typeof file;
        }

        // Delete existing logo if any
        const existing = await getTenantCompany(user.companyId).findUnique({ where: { id: user.companyId }, select: { logoUrl: true } });
        if (existing?.logoUrl) {
            try { await storageService.delete(existing.logoUrl); } catch (e) { logger.warn("Storage operation failed", { error: e }); }
        }

        const key = await storageService.upload(user.companyId, 'branding', `logo${getExtension(file.originalname)}`, file.buffer, file.mimetype);

        await getTenantCompany(user.companyId).update({
            where: { id: user.companyId },
            data: { logoUrl: key }});

        const signedUrl = await storageService.getSignedUrl(key, 7200);

        logger.info(`Logo uploaded for company ${user.companyId}: ${key}`);
        res.json({ success: true, data: { key, url: signedUrl } });
    } catch (error) {
        logger.error('Error uploading logo:', error);
        res.status(500).json({ success: false, error: 'Could not upload logo' });
    }
});

/**
 * POST /branding/favicon
 * ADMIN only — upload favicon.
 */
router.post('/favicon', brandingUploadLimiter, authenticate, requireRole('ADMIN'), upload.single('file'), validateBrandingUploadContent, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        let file = req.file;
        if (!file) {
            return res.status(400).json({ success: false, error: 'File is required' });
        }
        // P0-6: sanitize SVG uploads
        if (file.mimetype === 'image/svg+xml') {
            const result = await sanitizeSvgBuffer(file.buffer);
            if (!result.ok) {
                return res.status(400).json({ success: false, error: { code: 'INVALID_SVG', message: result.reason } });
            }
            file = { ...file, buffer: result.buffer, size: result.buffer.length } as typeof file;
        }

        const existing = await getTenantCompany(user.companyId).findUnique({ where: { id: user.companyId }, select: { faviconUrl: true } });
        if (existing?.faviconUrl) {
            try { await storageService.delete(existing.faviconUrl); } catch (e) { logger.warn("Storage operation failed", { error: e }); }
        }

        const key = await storageService.upload(user.companyId, 'branding', `favicon${getExtension(file.originalname)}`, file.buffer, file.mimetype);

        await getTenantCompany(user.companyId).update({
            where: { id: user.companyId },
            data: { faviconUrl: key }});

        const signedUrl = await storageService.getSignedUrl(key, 7200);
        res.json({ success: true, data: { key, url: signedUrl } });
    } catch (error) {
        logger.error('Error uploading favicon:', error);
        res.status(500).json({ success: false, error: 'Could not upload favicon' });
    }
});

/**
 * POST /branding/login-bg
 * ADMIN only — upload login background image.
 */
router.post('/login-bg', brandingUploadLimiter, authenticate, requireRole('ADMIN'), upload.single('file'), validateBrandingUploadContent, async (req: Request, res: Response) => {
    try {
        const user = req.user!;
        let file = req.file;
        if (!file) {
            return res.status(400).json({ success: false, error: 'File is required' });
        }
        // P0-6: sanitize SVG uploads
        if (file.mimetype === 'image/svg+xml') {
            const result = await sanitizeSvgBuffer(file.buffer);
            if (!result.ok) {
                return res.status(400).json({ success: false, error: { code: 'INVALID_SVG', message: result.reason } });
            }
            file = { ...file, buffer: result.buffer, size: result.buffer.length } as typeof file;
        }

        const existing = await getTenantCompany(user.companyId).findUnique({ where: { id: user.companyId }, select: { loginBgImage: true } });
        if (existing?.loginBgImage) {
            try { await storageService.delete(existing.loginBgImage); } catch (e) { logger.warn("Storage operation failed", { error: e }); }
        }

        const key = await storageService.upload(user.companyId, 'branding', `login-bg${getExtension(file.originalname)}`, file.buffer, file.mimetype);

        await getTenantCompany(user.companyId).update({
            where: { id: user.companyId },
            data: { loginBgImage: key }});

        const signedUrl = await storageService.getSignedUrl(key, 7200);
        res.json({ success: true, data: { key, url: signedUrl } });
    } catch (error) {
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
        const existing = await getTenantCompany(user.companyId).findUnique({ where: { id: user.companyId }, select: { logoUrl: true } });
        if (existing?.logoUrl) {
            await storageService.delete(existing.logoUrl);
        }
        await getTenantCompany(user.companyId).update({ where: { id: user.companyId }, data: { logoUrl: null } });
        res.json({ success: true, message: 'Logo deleted' });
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

        // Delete stored files
        const existing = await getTenantCompany(user.companyId).findUnique({
            where: { id: user.companyId },
            select: { logoUrl: true, faviconUrl: true, loginBgImage: true, emailLogoUrl: true }});
        if (existing) {
            const keys = [existing.logoUrl, existing.faviconUrl, existing.loginBgImage, existing.emailLogoUrl].filter(Boolean);
            for (const key of keys) {
                try { await storageService.delete(key!); } catch (e) { logger.warn("Storage operation failed", { error: e }); }
            }
        }

        await getTenantCompany(user.companyId).update({
            where: { id: user.companyId },
            data: {
                primaryColor: DEFAULT_BRANDING.primaryColor,
                secondaryColor: DEFAULT_BRANDING.secondaryColor,
                accentColor: DEFAULT_BRANDING.accentColor,
                appTitle: DEFAULT_BRANDING.appTitle,
                logoUrl: null,
                faviconUrl: null,
                loginBgImage: null,
                emailLogoUrl: null,
                supportEmail: null,
                supportUrl: null}});

        logger.info(`Branding reset to defaults for company ${user.companyId}`);
        res.json({ success: true, data: DEFAULT_BRANDING });
    } catch (error) {
        logger.error('Error resetting branding:', error);
        res.status(500).json({ success: false, error: 'Could not reset branding' });
    }
});

function getExtension(filename: string): string {
    const ext = filename.lastIndexOf('.');
    return ext >= 0 ? filename.substring(ext) : '.png';
}

export default router;
