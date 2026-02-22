/**
 * API Keys Management Routes
 * CRUD for API keys — enterprise plan only, SYSTEM_ADMIN only.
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
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate, authorize } from '../middleware/auth';
import { planService } from '../services/planService';
import { API_PERMISSIONS } from '../middleware/apiKeyAuth';
import { UserRole } from '@prisma/client';
import logger from '../config/logger';

const router = Router();

// All routes require authentication + SYSTEM_ADMIN
router.use(authenticate, authorize(UserRole.SYSTEM_ADMIN));

// ─── Middleware: check apiAccess feature flag ─────────────────────
router.use(async (req: Request, res: Response, next) => {
    try {
        const companyId = req.user!.companyId;
        const hasAccess = await planService.canUseFeature(companyId, 'apiAccess');
        if (!hasAccess) {
            res.status(403).json({
                success: false,
                error: 'API access is not available in your current plan',
                upgrade: 'Upgrade to Enterprise plan',
            });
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
                updatedAt: true,
            },
            orderBy: { createdAt: 'desc' },
        });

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
router.post('/', async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const { name, permissions, expiresAt, rateLimit } = req.body;

        // Validation
        if (!name || typeof name !== 'string' || name.trim().length === 0) {
            res.status(400).json({ success: false, error: 'API key name is required' });
            return;
        }

        // Validate permissions
        const validPerms = permissions && Array.isArray(permissions)
            ? permissions.filter((p: string) => (API_PERMISSIONS as readonly string[]).includes(p))
            : [...API_PERMISSIONS]; // Default: all permissions

        // Limit: max 10 active keys per company
        const activeCount = await db.apiKey.count({
            where: { isActive: true },
        });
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
                rateLimit: rateLimit && Number(rateLimit) > 0 ? Number(rateLimit) : 1000,
                companyId: req.user!.companyId,
            },
            select: {
                id: true,
                name: true,
                prefix: true,
                permissions: true,
                expiresAt: true,
                rateLimit: true,
                createdAt: true,
            },
        });

        logger.info('API key created', {
            keyId: apiKey.id,
            name: apiKey.name,
            companyId: req.user!.companyId,
            prefix,
        });

        res.status(201).json({
            success: true,
            data: {
                ...apiKey,
                key: rawKey, // ⚠️ PLAIN KEY — SHOWN ONLY ONCE
            },
            warning: 'This API key will not be shown again. Store it in a safe place.',
        });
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
            where: { id },
        });
        if (!existing) {
            res.status(404).json({ success: false, error: 'API key not found' });
            return;
        }

        const updateData: any = {};
        if (name && typeof name === 'string') updateData.name = name.trim();
        if (permissions && Array.isArray(permissions)) {
            updateData.permissions = permissions.filter(
                (p: string) => (API_PERMISSIONS as readonly string[]).includes(p)
            );
        }
        if (rateLimit !== undefined && Number(rateLimit) > 0) {
            updateData.rateLimit = Number(rateLimit);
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
                updatedAt: true,
            },
        });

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
            where: { id },
        });
        if (!existing) {
            res.status(404).json({ success: false, error: 'API key not found' });
            return;
        }

        await db.apiKey.update({
            where: { id },
            data: { isActive: false },
        });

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
                createdAt: true,
            },
        });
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
                totalRequests: 0,
            },
        });
    } catch (error) {
        logger.error('Failed to get API key usage', { error });
        res.status(500).json({ success: false, error: 'Could not retrieve usage data' });
    }
});

export default router;
