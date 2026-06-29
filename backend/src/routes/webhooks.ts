/**
 * Webhook Management Routes
 * CRUD for webhook subscriptions — enterprise plan only, ADMIN only.
 *
 * GET    /webhooks             — List subscriptions
 * POST   /webhooks             — Create subscription (with URL verification)
 * PUT    /webhooks/:id         — Update URL/events
 * DELETE /webhooks/:id         — Delete subscription
 * POST   /webhooks/:id/test    — Send test event
 */
import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { getTenantPrisma } from '../config/tenantPrisma';
import { encryptSecret } from '../utils/encryption';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { planService } from '../services/planService';
import { WEBHOOK_EVENTS, sendTestWebhook } from '../services/webhookService';
import { validatePublicUrl } from '../utils/urlValidator';
import logger from '../config/logger';
import { validationResult } from 'express-validator';
import { validateWebhookCreate } from '../middleware/validators';

const router = Router();

// All routes require authentication + ADMIN
router.use(authenticate, requireRole('ADMIN'));

// ─── Check apiAccess feature flag ─────────────────────────────────
router.use(async (req: Request, res: Response, next) => {
    try {
        const companyId = req.user!.companyId;
        const hasAccess = await planService.canUseFeature(companyId, 'apiAccess');
        if (!hasAccess) {
            res.status(403).json({
                success: false,
                error: 'Webhook access is not available on your current plan',
                upgrade: 'Upgrade to Enterprise plan'});
            return;
        }
        next();
    } catch (error) {
        next(error);
    }
});

/**
 * GET /webhooks — List all webhook subscriptions
 */
router.get('/', async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);

        const subscriptions = await db.webhookSubscription.findMany({
            select: {
                id: true,
                url: true,
                events: true,
                isActive: true,
                failCount: true,
                lastError: true,
                createdAt: true,
                updatedAt: true},
            orderBy: { createdAt: 'desc' }});

        res.json({
            success: true,
            data: subscriptions,
            availableEvents: WEBHOOK_EVENTS});
    } catch (error) {
        logger.error('Failed to list webhooks', { error });
        res.status(500).json({ success: false, error: 'Failed to list webhooks' });
    }
});

/**
 * POST /webhooks — Create a new webhook subscription
 * Optionally verifies URL with a test POST.
 */
router.post('/', ...validateWebhookCreate, async (req: Request, res: Response) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            res.status(400).json({ success: false, error: errors.array()[0].msg });
            return;
        }

        const db = getTenantPrisma(req.user!.companyId);
        const { url, events, skipVerification } = req.body;

        const urlError = await validatePublicUrl(url);
        if (urlError) {
            res.status(400).json({ success: false, error: urlError });
            return;
        }

        // Validate events
        if (!events || !Array.isArray(events) || events.length === 0) {
            res.status(400).json({ success: false, error: 'At least one event must be selected' });
            return;
        }
        const validEvents = events.filter((e: string) =>
            (WEBHOOK_EVENTS as readonly string[]).includes(e)
        );
        if (validEvents.length === 0) {
            res.status(400).json({
                success: false,
                error: 'No valid events found',
                availableEvents: WEBHOOK_EVENTS});
            return;
        }

        // Limit: max 20 subscriptions per company
        const count = await db.webhookSubscription.count({});
        if (count >= 20) {
            res.status(400).json({ success: false, error: 'Maximum of 20 webhook subscriptions allowed' });
            return;
        }

        // Generate HMAC secret
        const secret = crypto.randomBytes(32).toString('hex');

        // URL verification — P2-03 hardening (12 May 2026):
        // verification now BLOCKS creation by default if the URL is unreachable
        // or returns a non-2xx response. Callers that knowingly want to register
        // an offline URL (e.g. staging endpoint not yet deployed) must pass
        // `skipVerification: true` explicitly.
        if (!skipVerification) {
            try {
                const controller = new AbortController();
                const timeout = setTimeout(() => controller.abort(), 5000);

                const testResponse = await fetch(url, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-Webhook-Event': 'verification',
                        'User-Agent': 'Neryth-Webhook/1.0'},
                    body: JSON.stringify({
                        event: 'verification',
                        timestamp: new Date().toISOString(),
                        data: { message: 'Webhook URL verification' }}),
                    signal: controller.signal});

                clearTimeout(timeout);

                if (!testResponse.ok) {
                    logger.warn('Webhook URL verification failed', { url, status: testResponse.status });
                    res.status(400).json({
                        success: false,
                        error: `Webhook URL returned HTTP ${testResponse.status} on verification. Pass skipVerification: true to register anyway.`,
                    });
                    return;
                }
            } catch (verifyErr: any) {
                logger.warn('Webhook URL unreachable during verification', { url, error: verifyErr.message });
                res.status(400).json({
                    success: false,
                    error: `Webhook URL was unreachable during verification (${verifyErr.message}). Pass skipVerification: true to register anyway.`,
                });
                return;
            }
        }

        const subscription = await db.webhookSubscription.create({
            data: {
                url,
                events: validEvents,
                secret: encryptSecret(secret), // M6 — encrypted at rest; decrypted only when signing
                companyId: req.user!.companyId},
            select: {
                id: true,
                url: true,
                events: true,
                isActive: true,
                createdAt: true}});

        logger.info('Webhook subscription created', {
            subscriptionId: subscription.id,
            url,
            companyId: req.user!.companyId,
            eventCount: validEvents.length});

        res.status(201).json({
            success: true,
            data: {
                ...subscription,
                secret, // Show secret only at creation time
            },
            warning: 'The webhook secret will not be shown again. Store it in a safe place.'});
    } catch (error) {
        logger.error('Failed to create webhook', { error });
        res.status(500).json({ success: false, error: 'Failed to create webhook' });
    }
});

/**
 * PUT /webhooks/:id — Update subscription URL/events
 */
router.put('/:id', async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const { id } = req.params;
        const { url, events, isActive } = req.body;

        // Verify subscription belongs to company (defence-in-depth)
        const existing = await db.webhookSubscription.findFirst({
            where: { id }});
        if (!existing) {
            res.status(404).json({ success: false, error: 'Webhook not found' });
            return;
        }

        const updateData: any = {};

        if (url && typeof url === 'string') {
            try {
                new URL(url);
            } catch {
                res.status(400).json({ success: false, error: 'Invalid URL format' });
                return;
            }
            // run-2 #13/#25 — SSRF: validate the updated URL exactly as POST does so a
            // subscription cannot be repointed at an internal/private address.
            const urlError = await validatePublicUrl(url);
            if (urlError) {
                res.status(400).json({ success: false, error: urlError });
                return;
            }
            updateData.url = url;
        }

        if (events && Array.isArray(events)) {
            const validEvents = events.filter((e: string) =>
                (WEBHOOK_EVENTS as readonly string[]).includes(e)
            );
            if (validEvents.length > 0) {
                updateData.events = validEvents;
            }
        }

        if (typeof isActive === 'boolean') {
            updateData.isActive = isActive;
            // Reset fail count when re-enabling
            if (isActive) {
                updateData.failCount = 0;
                updateData.lastError = null;
            }
        }

        const updated = await db.webhookSubscription.update({
            where: { id },
            data: updateData,
            select: {
                id: true,
                url: true,
                events: true,
                isActive: true,
                failCount: true,
                lastError: true,
                updatedAt: true}});

        res.json({ success: true, data: updated });
    } catch (error) {
        logger.error('Failed to update webhook', { error });
        res.status(500).json({ success: false, error: 'Failed to update webhook' });
    }
});

/**
 * DELETE /webhooks/:id — Delete a subscription
 */
router.delete('/:id', async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const { id } = req.params;

        // Verify subscription belongs to company (defence-in-depth)
        const existing = await db.webhookSubscription.findFirst({
            where: { id }});
        if (!existing) {
            res.status(404).json({ success: false, error: 'Webhook not found' });
            return;
        }

        await db.webhookSubscription.delete({
            where: { id }});

        logger.info('Webhook subscription deleted', { subscriptionId: id, companyId: req.user!.companyId });

        res.json({ success: true, message: 'Webhook deleted' });
    } catch (error) {
        logger.error('Failed to delete webhook', { error });
        res.status(500).json({ success: false, error: 'Failed to delete webhook' });
    }
});

/**
 * POST /webhooks/:id/test — Send a test event
 */
router.post('/:id/test', async (req: Request, res: Response) => {
    try {
        const db = getTenantPrisma(req.user!.companyId);
        const { id } = req.params;

        // Verify subscription belongs to company (defence-in-depth)
        const existing = await db.webhookSubscription.findFirst({
            where: { id }});
        if (!existing) {
            res.status(404).json({ success: false, error: 'Webhook not found' });
            return;
        }

        const result = await sendTestWebhook(id);

        res.json({
            success: result.success,
            data: {
                statusCode: result.statusCode,
                duration: result.duration,
                error: result.error}});
    } catch (error) {
        logger.error('Failed to send test webhook', { error });
        res.status(500).json({ success: false, error: 'Failed to send test webhook' });
    }
});

export default router;
