/**
 * External Integration Routes (Incoming Webhooks)
 *
 * POST   /facilities/:facilityId/integrations    — Register external system (ADMIN only)
 * GET    /facilities/:facilityId/integrations    — List integrations for facility
 * PUT    /integrations/:id                       — Update integration (ADMIN only)
 * DELETE /integrations/:id                       — Delete integration (ADMIN only)
 * POST   /integrations/webhook/receive           — Receive incoming webhook (public, HMAC-verified)
 */
import { Router, Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { getTenantPrisma, type TenantPrismaClient } from '../config/tenantPrisma';
import { authenticate } from '../middleware/auth';
import { requireRole } from '../middleware/requireRole';
import { generateWorkOrderNumber } from '../services/workOrderService';
import { prisma } from '../config/database';
import { encryptSecret, decryptSecret } from '../utils/encryption';
import logger from '../config/logger';

const router = Router();

// ─── Incoming-webhook abuse protection ───────────────────────────────────

// Rate-limit the public webhook endpoint by source IP.
const webhookReceiveLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    validate: false,
    message: { success: false, error: 'Too many webhook requests. Please slow down.' }
});

// ─── Authenticated + ADMIN routes ──────────────────────────────────

/**
 * POST /facilities/:facilityId/integrations — Register an external system
 * Generates a shared secret, stores it encrypted for HMAC verification,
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
                facilityId: true}});

        if (!integration) {
            res.status(404).json({ success: false, error: 'Integration not found or disabled' });
            return;
        }

        // Verify HMAC-SHA256 signature
        const expectedSignature = crypto
            .createHmac('sha256', decryptSecret(integration.secretHash))
            .update(JSON.stringify(req.body))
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

        // The timestamp is part of the signed body and is mandatory. Without it a
        // captured delivery remains usable indefinitely.
        if (typeof req.body.timestamp !== 'string') {
            res.status(400).json({ success: false, error: 'timestamp is required and must be an ISO date string' });
            return;
        }
        const ts = new Date(req.body.timestamp).getTime();
        if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 5 * 60 * 1000) {
            res.status(401).json({ success: false, error: 'Webhook timestamp expired or invalid' });
            return;
        }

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
                if (
                    typeof data.externalWOId !== 'string'
                    || data.externalWOId.trim().length === 0
                    || data.externalWOId.trim().length > 200
                ) {
                    res.status(400).json({
                        success: false,
                        error: 'data.externalWOId is required and must be at most 200 characters for CREATE_WORK_ORDER'});
                    return;
                }
                const externalWOId = data.externalWOId.trim();

                type CreatedWorkOrder = {
                    workOrderId: string;
                    workOrderNumber: string;
                    replayed: boolean;
                };

                type PriorResultClient = Pick<TenantPrismaClient, 'externalWorkOrderMapping' | 'workOrder'>;
                const loadPriorResult = async (client: PriorResultClient): Promise<CreatedWorkOrder | null> => {
                    const priorMapping = await client.externalWorkOrderMapping.findFirst({
                        where: { integrationId: integration.id, externalWOId },
                        select: { nerythWOId: true },
                    });
                    if (!priorMapping) return null;
                    const priorWorkOrder = await client.workOrder.findFirst({
                        where: { id: priorMapping.nerythWOId },
                        select: { id: true, workOrderNumber: true },
                    });
                    if (!priorWorkOrder) {
                        throw new Error('External work-order mapping points to a missing work order');
                    }
                    return {
                        workOrderId: priorWorkOrder.id,
                        workOrderNumber: priorWorkOrder.workOrderNumber,
                        replayed: true,
                    };
                };

                // Return a completed durable receipt before re-evaluating creation-only
                // dependencies. A retry remains idempotent even if the attributing admin
                // was later deactivated.
                const completed = await loadPriorResult(db);
                if (completed) {
                    res.status(200).json({ success: true, data: completed });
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

                let result: CreatedWorkOrder;
                try {
                    result = await db.$transaction(async (tx) => {
                        const prior = await loadPriorResult(tx);
                        if (prior) return prior;

                        const workOrderNumber = await generateWorkOrderNumber(tx, companyId);
                        const workOrder = await tx.workOrder.create({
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

                        // The existing unique(integrationId, externalWOId) claim and
                        // work-order write now share one transaction. A concurrent
                        // loser rolls back its work order instead of orphaning it.
                        await tx.externalWorkOrderMapping.create({
                            data: {
                                nerythWOId: workOrder.id,
                                externalSystemId,
                                externalWOId,
                                integrationId: integration.id,
                                facilityId,
                                companyId}});

                        return {
                            workOrderId: workOrder.id,
                            workOrderNumber: workOrder.workOrderNumber,
                            replayed: false,
                        };
                    });
                } catch (error) {
                    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
                        throw error;
                    }
                    const prior = await loadPriorResult(db);
                    if (!prior) throw error;
                    result = prior;
                }

                logger.info('Work order created via external webhook', {
                    workOrderId: result.workOrderId,
                    workOrderNumber: result.workOrderNumber,
                    integrationId: integration.id,
                    externalSystemId,
                    replayed: result.replayed});

                res.status(result.replayed ? 200 : 201).json({
                    success: true,
                    data: {
                        workOrderId: result.workOrderId,
                        workOrderNumber: result.workOrderNumber,
                        replayed: result.replayed}});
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
        logger.error('Failed to process incoming webhook', { error });
        res.status(500).json({ success: false, error: 'Failed to process webhook' });
    }
});

export default router;
