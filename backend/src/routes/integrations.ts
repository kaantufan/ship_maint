/**
 * External Integration Routes (Incoming Webhooks)
 *
 * POST   /facilities/:facilityId/integrations    — Register external system (ADMIN only)
 * GET    /facilities/:facilityId/integrations    — List integrations for facility
 * PUT    /integrations/:id                       — Update integration (ADMIN only)
 * DELETE /integrations/:id                       — Delete integration (ADMIN only)
 * POST   /integrations/webhook/receive           — Receive incoming webhook (public, HMAC-verified;
 *                                                  mounted at /api/integrations and /api/v1/integrations,
 *                                                  both exempt from CSRF in middleware/csrf.ts)
 */
import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { createRateLimitStore } from '../middleware/redisRateLimitStore';
import { getTenantPrisma } from '../config/tenantPrisma';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { retryOnWorkOrderNumberCollision } from '../services/workOrderService';
import { prisma } from '../config/database';
import { getRedisConnection } from '../queues';
import { encryptSecret, decryptSecret } from '../utils/encryption';
import logger from '../config/logger';
import { COMPANY_AUTHENTICATION_STATE_SELECT, isCompanyAuthenticationEligible } from '../utils/userAuthorizationVersion';

const router = Router();

// ─── H5: incoming-webhook abuse + replay protection ──────────────────────
// Backward-compatible (no change required from existing integrators).

// Rate-limit the public webhook endpoint by source IP.
const webhookReceiveLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
    store: createRateLimitStore('integration-webhook'),
    message: { success: false, error: 'Too many webhook requests. Please slow down.' }
});

// Replay guard: a given (integration, signature) pair is accepted at most once
// within the freshness window. Uses Redis (cross-instance) when available, else a
// bounded in-memory map. Returns true if this key was already seen (i.e. a replay).
const REPLAY_TTL_MS = 10 * 60 * 1000;
const memReplay = new Map<string, number>();
async function isWebhookReplay(key: string): Promise<boolean> {
    const redis = getRedisConnection();
    if (redis) {
        try {
            const ok = await redis.set(key, '1', 'PX', REPLAY_TTL_MS, 'NX');
            return ok === null; // null → key already existed → replay
        } catch (err) {
            logger.warn('Webhook replay check via Redis failed, falling back to memory', { error: (err as Error)?.message });
        }
    }
    const now = Date.now();
    if (memReplay.size > 5000) {
        for (const [k, exp] of memReplay) if (exp < now) memReplay.delete(k);
    }
    const exp = memReplay.get(key);
    if (exp && exp > now) return true;
    memReplay.set(key, now + REPLAY_TTL_MS);
    return false;
}

// Give the key back when processing failed after it was consumed, so the sender's retry is
// processed (idempotently, via the external-id mapping) instead of bounced as a replay.
async function releaseWebhookReplay(key: string): Promise<void> {
    memReplay.delete(key);
    try {
        await getRedisConnection()?.del(key);
    } catch (err) {
        logger.warn('Webhook replay key release via Redis failed', { error: (err as Error)?.message });
    }
}

const WORK_ORDER_PRIORITIES = new Set(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);

function isUniqueViolation(error: unknown, target: string): boolean {
    const candidate = error as { code?: unknown; meta?: { target?: unknown } } | null;
    if (candidate?.code !== 'P2002') return false;
    const t = candidate.meta?.target;
    return (Array.isArray(t) ? t.map(String).join(',') : String(t ?? '')).includes(target);
}

// ─── Authenticated + ADMIN routes ──────────────────────────────────

/**
 * POST /facilities/:facilityId/integrations — Register an external system
 * Generates a shared secret, stores it in plaintext for HMAC verification,
 * and returns the secret ONCE in the response.
 */
router.post(
    '/facilities/:facilityId/integrations',
    authenticate,
    requireRole('ADMIN'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const { facilityId } = req.params;
            const { systemName } = req.body;

            if (!systemName || typeof systemName !== 'string' || systemName.trim().length === 0) {
                res.status(400).json({ success: false, error: 'systemName is required' });
                return;
            }

            // Verify facility belongs to this company
            const facility = await db.facility.findFirst({
                where: { id: facilityId },
                select: { id: true }});
            if (!facility) {
                res.status(404).json({ success: false, error: 'Facility not found' });
                return;
            }

            // Check for duplicate system name within facility
            const existing = await db.externalIntegration.findFirst({
                where: { facilityId, systemName: systemName.trim() }});
            if (existing) {
                res.status(409).json({
                    success: false,
                    error: 'An integration with this system name already exists for this facility'});
                return;
            }

            // Generate shared secret for HMAC verification
            const secret = crypto.randomBytes(32).toString('hex');

            const integration = await db.externalIntegration.create({
                data: {
                    systemName: systemName.trim(),
                    secretHash: encryptSecret(secret), // M6 — encrypted at rest; decrypted on verify
                    facilityId,
                    companyId: req.user!.companyId},
                select: {
                    id: true,
                    systemName: true,
                    enabled: true,
                    facilityId: true,
                    createdAt: true}});

            logger.info('External integration created', {
                integrationId: integration.id,
                systemName: integration.systemName,
                facilityId,
                companyId: req.user!.companyId});

            res.status(201).json({
                success: true,
                data: {
                    ...integration,
                    secret, // Return secret ONCE — user must save it
                },
                warning: 'The webhook secret will not be shown again. Store it in a safe place.'});
        } catch (error) {
            logger.error('Failed to create external integration', { error });
            res.status(500).json({ success: false, error: 'Failed to create integration' });
        }
    }
);

/**
 * GET /facilities/:facilityId/integrations — List integrations for a facility
 */
router.get(
    '/facilities/:facilityId/integrations',
    authenticate,
    requireRole('ADMIN'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const { facilityId } = req.params;

            // Verify facility belongs to this company
            const facility = await db.facility.findFirst({
                where: { id: facilityId },
                select: { id: true }});
            if (!facility) {
                res.status(404).json({ success: false, error: 'Facility not found' });
                return;
            }

            const integrations = await db.externalIntegration.findMany({
                where: { facilityId },
                select: {
                    id: true,
                    systemName: true,
                    enabled: true,
                    facilityId: true,
                    createdAt: true,
                    updatedAt: true},
                orderBy: { createdAt: 'desc' }});

            res.json({ success: true, data: integrations });
        } catch (error) {
            logger.error('Failed to list integrations', { error });
            res.status(500).json({ success: false, error: 'Failed to list integrations' });
        }
    }
);

/**
 * PUT /integrations/:id — Update an integration (ADMIN only)
 */
router.put(
    '/:id',
    authenticate,
    requireRole('ADMIN'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const { id } = req.params;
            const { systemName, enabled } = req.body;

            // Verify integration belongs to this company
            const existing = await db.externalIntegration.findFirst({
                where: { id }});
            if (!existing) {
                res.status(404).json({ success: false, error: 'Integration not found' });
                return;
            }

            const updateData: any = {};
            if (systemName && typeof systemName === 'string') {
                updateData.systemName = systemName.trim();
            }
            if (typeof enabled === 'boolean') {
                updateData.enabled = enabled;
            }

            if (Object.keys(updateData).length === 0) {
                res.status(400).json({ success: false, error: 'No valid fields to update' });
                return;
            }

            const updated = await db.externalIntegration.update({
                where: { id },
                data: updateData,
                select: {
                    id: true,
                    systemName: true,
                    enabled: true,
                    facilityId: true,
                    updatedAt: true}});

            logger.info('External integration updated', {
                integrationId: id,
                companyId: req.user!.companyId,
                changes: Object.keys(updateData)});

            res.json({ success: true, data: updated });
        } catch (error) {
            logger.error('Failed to update integration', { error });
            res.status(500).json({ success: false, error: 'Failed to update integration' });
        }
    }
);

/**
 * DELETE /integrations/:id — Delete an integration (ADMIN only)
 */
router.delete(
    '/:id',
    authenticate,
    requireRole('ADMIN'),
    async (req: Request, res: Response) => {
        try {
            const db = getTenantPrisma(req.user!.companyId);
            const { id } = req.params;

            // Verify integration belongs to this company
            const existing = await db.externalIntegration.findFirst({
                where: { id }});
            if (!existing) {
                res.status(404).json({ success: false, error: 'Integration not found' });
                return;
            }

            await db.externalIntegration.delete({ where: { id } });

            logger.info('External integration deleted', {
                integrationId: id,
                companyId: req.user!.companyId});

            res.json({ success: true, message: 'Integration deleted' });
        } catch (error) {
            logger.error('Failed to delete integration', { error });
            res.status(500).json({ success: false, error: 'Failed to delete integration' });
        }
    }
);

// ─── Public webhook receive endpoint (HMAC-verified) ───────────────

/**
 * POST /integrations/webhook/receive — Receive incoming webhook
 * No authentication middleware — uses HMAC-SHA256 signature verification.
 *
 * Required headers: X-Neryth-Signature
 * Required body fields: facilityId, externalSystemId, action, data
 *
 * Supported actions: CREATE_WORK_ORDER
 */
router.post('/webhook/receive', webhookReceiveLimiter, async (req: Request, res: Response) => {
    let replayKey: string | null = null;
    try {
        const signature = req.headers['x-neryth-signature'] as string;
        if (!signature) {
            res.status(401).json({ success: false, error: 'Missing X-Neryth-Signature header' });
            return;
        }

        // Run-2 #26 — reject malformed signatures up front. A non-64-hex value would make
        // Buffer.from(signature,'hex') a different length than the expected digest and
        // crypto.timingSafeEqual would THROW (RangeError) → 500 DoS on this public route.
        if (!/^[0-9a-f]{64}$/i.test(signature)) {
            res.status(401).json({ success: false, error: 'Invalid signature format' });
            return;
        }

        const { facilityId, externalSystemId, action, data } = req.body;

        if (!facilityId || !externalSystemId || !action) {
            res.status(400).json({
                success: false,
                error: 'facilityId, externalSystemId, and action are required'});
            return;
        }

        // M7 fix — prevent Prisma operator injection: these values flow straight into a
        // Prisma where-clause, so reject non-string inputs (e.g. { "not": null }) that
        // would widen the lookup beyond an exact match.
        if (typeof facilityId !== 'string' || typeof externalSystemId !== 'string' || typeof action !== 'string') {
            res.status(400).json({ success: false, error: 'facilityId, externalSystemId, and action must be strings' });
            return;
        }

        // Look up the integration (unscoped — we don't know the company yet)
        const integration = await prisma.externalIntegration.findFirst({
            where: {
                facilityId,
                systemName: externalSystemId,
                enabled: true},
            select: {
                id: true,
                secretHash: true,
                companyId: true,
                facilityId: true,
                company: { select: COMPANY_AUTHENTICATION_STATE_SELECT }}});

        if (!integration) {
            res.status(404).json({ success: false, error: 'Integration not found or disabled' });
            return;
        }

        // Verify HMAC-SHA256 signature
        const expectedSignature = crypto
            .createHmac('sha256', decryptSecret(integration.secretHash))
            // Raw request bytes (captured in index.ts for this route). The
            // re-serialised fallback only applies when no body was parsed.
            .update((req as Request & { rawBody?: Buffer }).rawBody ?? JSON.stringify(req.body))
            .digest('hex');

        const isValid = crypto.timingSafeEqual(
            Buffer.from(signature, 'hex'),
            Buffer.from(expectedSignature, 'hex')
        );

        if (!isValid) {
            logger.warn('Invalid webhook signature', {
                integrationId: integration.id,
                facilityId});
            res.status(401).json({ success: false, error: 'Invalid signature' });
            return;
        }

        // Same tenant lifecycle gate as interactive login and API keys (checked only after the
        // signature so tenant state is not an oracle for unsigned callers).
        if (!isCompanyAuthenticationEligible(integration.company)) {
            res.status(403).json({ success: false, error: 'Company account is suspended' });
            return;
        }

        // H5 — optional freshness check: when the (signed) body carries a timestamp,
        // reject deliveries older than 5 minutes. Backward-compatible: integrators that
        // do not send a timestamp are unaffected.
        if (req.body.timestamp !== undefined) {
            const ts = new Date(req.body.timestamp).getTime();
            if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 5 * 60 * 1000) {
                res.status(401).json({ success: false, error: 'Webhook timestamp expired or invalid' });
                return;
            }
        }

        // H5 — replay protection: a verified signature is accepted at most once within
        // the freshness window, so a captured-and-replayed request is rejected.
        // Hex is case-insensitive: key on the lower-cased digest so a re-cased copy of a
        // captured signature cannot mint a fresh replay key.
        const key = `webhook:replay:${integration.id}:${signature.toLowerCase()}`;
        if (await isWebhookReplay(key)) {
            res.status(409).json({ success: false, error: 'Duplicate webhook delivery (replay detected)' });
            return;
        }
        replayKey = key;

        // Dispatch based on action
        const companyId = integration.companyId;
        const db = getTenantPrisma(companyId);

        switch (action) {
            case 'CREATE_WORK_ORDER': {
                if (!data || !data.title) {
                    res.status(400).json({
                        success: false,
                        error: 'data.title is required for CREATE_WORK_ORDER'});
                    return;
                }

                // data.priority flows into a Prisma enum column: reject anything else with a 400
                // instead of a 500 after the replay key has been consumed.
                if (data.priority !== undefined && !WORK_ORDER_PRIORITIES.has(data.priority)) {
                    res.status(400).json({ success: false, error: 'data.priority must be one of LOW, MEDIUM, HIGH, CRITICAL' });
                    return;
                }

                // Verify facility exists in company
                const facility = await db.facility.findFirst({
                    where: { id: facilityId },
                    select: { id: true }});
                if (!facility) {
                    res.status(404).json({ success: false, error: 'Facility not found' });
                    return;
                }

                // Idempotency key: the sender's work-order id. Without one, fall back to the
                // (signed) signature so a byte-identical redelivery still maps to the same order.
                const rawExternalId = data.externalWOId;
                const externalWOId = (typeof rawExternalId === 'string' || typeof rawExternalId === 'number') && String(rawExternalId).trim()
                    ? String(rawExternalId).trim().slice(0, 255)
                    : `EXT-${signature.toLowerCase()}`;

                const sendProcessed = async (): Promise<boolean> => {
                    const mapping = await db.externalWorkOrderMapping.findFirst({
                        where: { integrationId: integration.id, externalWOId },
                        select: { nerythWOId: true }});
                    if (!mapping) return false;
                    const existing = await db.workOrder.findFirst({
                        where: { id: mapping.nerythWOId },
                        select: { id: true, workOrderNumber: true }});
                    if (!existing) {
                        res.status(409).json({ success: false, error: 'External work order id is already mapped to a removed work order' });
                        return true;
                    }
                    logger.info('Duplicate external work order delivery; returning existing work order', {
                        workOrderId: existing.id, integrationId: integration.id, externalSystemId });
                    res.status(201).json({
                        success: true,
                        data: { workOrderId: existing.id, workOrderNumber: existing.workOrderNumber }});
                    return true;
                };

                // Re-delivery of an already-processed event (new signature/timestamp, same external id).
                if (await sendProcessed()) return;

                // Find a system user (ADMIN) to attribute the WO creation to
                const systemUser = await db.user.findFirst({
                    where: { role: 'ADMIN' },
                    select: { id: true },
                    orderBy: { createdAt: 'asc' }});
                if (!systemUser) {
                    res.status(500).json({
                        success: false,
                        error: 'No admin user found to attribute work order creation'});
                    return;
                }

                let workOrder: { id: string; workOrderNumber: string };
                try {
                    // Work order and external mapping commit together or not at all.
                    workOrder = await retryOnWorkOrderNumberCollision((workOrderNumber) => db.$transaction(async (tx) => {
                        const created = await tx.workOrder.create({
                            data: {
                                workOrderNumber,
                                title: String(data.title).slice(0, 500),
                                description: data.description
                                    ? String(data.description).slice(0, 5000)
                                    : null,
                                type: 'CORRECTIVE',
                                priority: data.priority || 'MEDIUM',
                                status: 'OPEN',
                                facilityId,
                                createdById: systemUser.id,
                                companyId},
                            select: {
                                id: true,
                                workOrderNumber: true}});

                        await tx.externalWorkOrderMapping.create({
                            data: {
                                nerythWOId: created.id,
                                externalSystemId,
                                externalWOId,
                                integrationId: integration.id,
                                facilityId,
                                companyId}});
                        return created;
                    }));
                } catch (error) {
                    // A concurrent delivery of the same event won the unique
                    // (integrationId, externalWOId): our transaction rolled back, answer with its order.
                    if (isUniqueViolation(error, 'externalWOId') && await sendProcessed()) return;
                    throw error;
                }

                logger.info('Work order created via external webhook', {
                    workOrderId: workOrder.id,
                    workOrderNumber: workOrder.workOrderNumber,
                    integrationId: integration.id,
                    externalSystemId});

                res.status(201).json({
                    success: true,
                    data: {
                        workOrderId: workOrder.id,
                        workOrderNumber: workOrder.workOrderNumber}});
                return;
            }

            default:
                res.status(400).json({
                    success: false,
                    error: `Unknown action: ${action}`,
                    supportedActions: ['CREATE_WORK_ORDER']});
                return;
        }
    } catch (error) {
        if (replayKey) await releaseWebhookReplay(replayKey);
        logger.error('Failed to process incoming webhook', { error });
        res.status(500).json({ success: false, error: 'Failed to process webhook' });
    }
});

export default router;
