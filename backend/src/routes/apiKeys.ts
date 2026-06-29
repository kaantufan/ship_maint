/**
 * API Keys Management Routes
 * CRUD for API keys — enterprise plan only, ADMIN only.
 *
 * GET    /api-keys           — List active keys (prefix + name, never hash)
 * POST   /api-keys           — Create key (plain key returned ONLY here)
 * PUT    /api-keys/:id       — Update name/permissions/rateLimit
 * DELETE /api-keys/:id       — Revoke key
 * GET    /api-keys/:id/usage — Usage stats placeholder
 */
import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { planService } from '../services/planService';
import { API_PERMISSIONS } from '../middleware/apiKeyAuth';
import logger from '../config/logger';
import { validationResult } from 'express-validator';
import { validateApiKeyCreate } from '../middleware/validators';

const router = Router();

// Rate limiter for API key management (5 key ops per hour)
const apiKeyLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many API key operations. Please try again later.' } }});

// All routes require authentication + ADMIN
router.use(authenticate, requireRole('ADMIN'));

// ─── Middleware: check apiAccess feature flag ─────────────────────
router.use(async (req: Request, res: Response, next) => {
    try {
        const companyId = req.user!.companyId;
        const hasAccess = await planService.canUseFeature(companyId, 'apiAccess');
        if (!hasAccess) {
            res.status(403).json({
                success: false,
                error: 'API access is not available in your current plan',
                upgrade: 'Upgrade to Enterprise plan'});
            return;
        }
        next();
    } catch (error) {
        next(error);
    }
});

/**
 * GET /api-keys — List all API keys for the company
 * NEVER returns keyHash. Shows prefix, name, metadata only.
 */
router.get('/', async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);

        const keys = await db.apiKey.findMany({
            select: {
                id: true,
                name: true,
                prefix: true,
                permissions: true,
                lastUsedAt: true,
                expiresAt: true,
                isActive: true,
                rateLimit: true,
                createdAt: true,
                updatedAt: true},
            orderBy: { createdAt: 'desc' }});

        res.json({ success: true, data: keys });
    } catch (error) {
        logger.error('Failed to list API keys', { error });
        res.status(500).json({ success: false, error: 'Could not list API keys' });
    }
});

/**
 * POST /api-keys — Create a new API key
 * The plain text key is returned ONLY in this response.
 */
router.post('/', apiKeyLimiter, ...validateApiKeyCreate, async (req: Request, res: Response) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            res.status(400).json({ success: false, error: errors.array()[0].msg });
            return;
        }

        const db = getTenantPrisma(req.user!.companyId);
        const { name, permissions, expiresAt, rateLimit } = req.body;

        // Validate permissions — reject if any invalid values provided
        let validPerms: string[];
        if (permissions && Array.isArray(permissions)) {
            const invalid = permissions.filter((p: string) => !(API_PERMISSIONS as readonly string[]).includes(p));
            if (invalid.length > 0) {
                res.status(400).json({ success: false, error: `Invalid permissions: ${invalid.join(', ')}` });
                return;
            }
            validPerms = permissions.filter((p: string) => (API_PERMISSIONS as readonly string[]).includes(p));
            if (validPerms.length === 0) {
                res.status(400).json({ success: false, error: 'At least one valid permission is required' });
                return;
            }
        } else {
            validPerms = [...API_PERMISSIONS]; // Default: all permissions
        }

        // Limit: max 10 active keys per company
        const activeCount = await db.apiKey.count({
            where: { isActive: true }});
        if (activeCount >= 10) {
            res.status(400).json({ success: false, error: 'Maximum 10 active API keys can be created' });
            return;
        }

        // Generate key: gemi_ prefix + 32 random bytes hex
        const rawBytes = crypto.randomBytes(32);
        const rawKey = `gemi_${rawBytes.toString('hex')}`;
        const prefix = rawKey.substring(0, 12); // "gemi_" + 7 chars

        // Hash the full key
        const keyHash = await bcrypt.hash(rawKey, 10);

        // Create in database
        const apiKey = await db.apiKey.create({
            data: {
                name: name.trim(),
                keyHash,
                prefix,
                permissions: validPerms,
                expiresAt: expiresAt ? new Date(expiresAt) : null,
                rateLimit: rateLimit ? Math.max(1, Math.min(10000, Number(rateLimit) || 1000)) : 1000,
                companyId: req.user!.companyId},
            select: {
                id: true,
                name: true,
                prefix: true,
                permissions: true,
                expiresAt: true,
                rateLimit: true,
                createdAt: true}});

        logger.info('API key created', {
            keyId: apiKey.id,
            name: apiKey.name,
            companyId: req.user!.companyId,
            prefix});

        res.status(201).json({
            success: true,
            data: {
                ...apiKey,
                key: rawKey, // ⚠️ PLAIN KEY — SHOWN ONLY ONCE
            },
            warning: 'This API key will not be shown again. Store it in a safe place.'});
    } catch (error) {
        logger.error('Failed to create API key', { error });
        res.status(500).json({ success: false, error: 'Could not create API key' });
    }
});

/**
 * PUT /api-keys/:id — Update key name, permissions, rateLimit
 */
router.put('/:id', async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const { id } = req.params;
        const { name, permissions, rateLimit, expiresAt } = req.body;

        // Verify key belongs to company (defence-in-depth)
        const existing = await db.apiKey.findFirst({
            where: { id }});
        if (!existing) {
            res.status(404).json({ success: false, error: 'API key not found' });
            return;
        }

        const updateData: any = {};
        if (name && typeof name === 'string') updateData.name = name.trim();
        if (permissions && Array.isArray(permissions)) {
            const validPerms = permissions.filter(
                (p: string) => (API_PERMISSIONS as readonly string[]).includes(p)
            );
            // run-2 #30 — reject if filtering removed everything (would silently lock the key out)
            if (validPerms.length === 0) {
                res.status(400).json({ success: false, error: 'At least one valid permission is required' });
                return;
            }
            updateData.permissions = validPerms;
        }
        if (rateLimit !== undefined && Number(rateLimit) > 0) {
            // run-2 #15 — clamp to the same 10,000/hour cap enforced at creation
            updateData.rateLimit = Math.min(10000, Number(rateLimit));
        }
        if (expiresAt !== undefined) {
            updateData.expiresAt = expiresAt ? new Date(expiresAt) : null;
        }

        const updated = await db.apiKey.update({
            where: { id },
            data: updateData,
            select: {
                id: true,
                name: true,
                prefix: true,
                permissions: true,
                expiresAt: true,
                rateLimit: true,
                isActive: true,
                lastUsedAt: true,
                updatedAt: true}});

        res.json({ success: true, data: updated });
    } catch (error) {
        logger.error('Failed to update API key', { error });
        res.status(500).json({ success: false, error: 'Could not update API key' });
    }
});

/**
 * DELETE /api-keys/:id — Revoke (soft-delete by setting isActive=false)
 */
router.delete('/:id', async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const { id } = req.params;

        // Verify key belongs to company (defence-in-depth)
        const existing = await db.apiKey.findFirst({
            where: { id }});
        if (!existing) {
            res.status(404).json({ success: false, error: 'API key not found' });
            return;
        }

        await db.apiKey.update({
            where: { id },
            data: { isActive: false }});

        logger.info('API key revoked', { keyId: id, companyId: req.user!.companyId });

        res.json({ success: true, message: 'API key revoked' });
    } catch (error) {
        logger.error('Failed to revoke API key', { error });
        res.status(500).json({ success: false, error: 'Could not revoke API key' });
    }
});

/**
 * GET /api-keys/:id/usage — Usage stats for a specific key
 * Shows request counts (placeholder — real analytics would use a separate counter table)
 */
router.get('/:id/usage', async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const { id } = req.params;

        const existing = await db.apiKey.findFirst({
            where: { id },
            select: {
                id: true,
                name: true,
                prefix: true,
                lastUsedAt: true,
                rateLimit: true,
                createdAt: true}});
        if (!existing) {
            res.status(404).json({ success: false, error: 'API key not found' });
            return;
        }

        // Generate last 30 days usage data (placeholder)
        const days: Array<{ date: string; requests: number }> = [];
        for (let i = 29; i >= 0; i--) {
            const d = new Date();
            d.setDate(d.getDate() - i);
            days.push({
                date: d.toISOString().split('T')[0],
                requests: 0, // Real implementation would query a request log table
            });
        }

        res.json({
            success: true,
            data: {
                key: existing,
                usage: days,
                totalRequests: 0}});
    } catch (error) {
        logger.error('Failed to get API key usage', { error });
        res.status(500).json({ success: false, error: 'Could not retrieve usage data' });
    }
});

export default router;
