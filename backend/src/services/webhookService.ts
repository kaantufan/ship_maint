/**
 * Webhook Service
 * Dispatches event payloads to customer-registered webhook URLs.
 *
 * Features:
 * - HMAC-SHA256 signature (X-Webhook-Signature header)
 * - Async delivery via pg-boss job queue
 * - Retry logic: 3 attempts with exponential backoff (5s, 30s, 120s)
 * - Auto-disable after 5 consecutive failures
 * - Delivery logging
 */
import crypto from 'crypto';
import { prisma } from '../config/database';
import { getTenantPrisma } from '../config/tenantPrisma';
import { enqueueJob, boss } from './jobQueue';
import { validatePublicUrlEx } from '../utils/urlValidator';
import { decryptSecret } from '../utils/encryption';
import logger from '../config/logger';

// B-03 audit note: Global `prisma` is kept ONLY inside internal delivery paths
// (deliverWebhook, handleFailure, sendTestWebhook). These receive an already-validated
// `subscriptionId` (UUID, unpredictable). Route-level `/webhooks/:id/test` performs
// tenant ownership check with `getTenantPrisma(companyId).findFirst` BEFORE calling
// these functions (see routes/webhooks.ts:305). Dispatch path uses tenant-scoped db.
// Moving internal calls to getTenantPrisma would require an extra lookup just to obtain
// companyId for an already-owned record — net-negative on performance with no security gain.

// Add webhook job name to JOBS constant
const WEBHOOK_JOB = 'webhook-delivery';

// Available webhook events
export const WEBHOOK_EVENTS = [
    'maintenance.created',
    'maintenance.updated',
    'maintenance.completed',
    'maintenance.overdue',
    'work-order.created',
    'work-order.assigned',
    'work-order.completed',
    'inventory.low-stock',
    'inventory.movement',
    'certificate.created',
    'certificate.expiring',
    'certificate.expired',
    'certificate.renewed',
    'survey.scheduled',
    'survey.due-soon',
    'survey.completed',
    'survey.overdue',
] as const;

export type WebhookEvent = typeof WEBHOOK_EVENTS[number];

interface WebhookPayload {
    event: string;
    timestamp: string;
    data: Record<string, any>;
}

interface DeliveryResult {
    subscriptionId: string;
    url: string;
    success: boolean;
    statusCode?: number;
    error?: string;
    duration?: number;
}

interface WebhookDeliveryJob {
    subscriptionId: string;
    url: string;
    secret: string;
    payload: WebhookPayload;
    attempt: number;
    maxAttempts: number;
}

/**
 * Generate HMAC-SHA256 signature for webhook payload.
 */
function signPayload(payload: string, secret: string): string {
    return crypto
        .createHmac('sha256', secret)
        .update(payload, 'utf8')
        .digest('hex');
}

/**
 * Dispatch a webhook event to all active subscriptions for a company.
 * Uses pg-boss for async, non-blocking delivery.
 *
 * @param companyId - The company that triggered the event
 * @param event - Event type (e.g. 'maintenance.created')
 * @param data - Event payload data
 */
export async function dispatchWebhook(
    companyId: string,
    event: string,
    data: Record<string, any>
): Promise<void> {
    try {
        const db = getTenantPrisma(companyId);

        // Find all active subscriptions for this company that listen to this event
        const subscriptions = await db.webhookSubscription.findMany({
            where: {
                isActive: true,
            },
        });

        if (!subscriptions || subscriptions.length === 0) return;

        const payload: WebhookPayload = {
            event,
            timestamp: new Date().toISOString(),
            data,
        };

        // Filter subscriptions by event match
        const matching = subscriptions.filter((sub: any) => {
            const events = sub.events as string[];
            return events.includes(event) || events.includes('*');
        });

        if (matching.length === 0) return;

        // Enqueue delivery jobs (one per subscription)
        for (const sub of matching) {
            await enqueueJob(WEBHOOK_JOB, {
                subscriptionId: sub.id,
                url: sub.url,
                secret: sub.secret,
                payload,
                attempt: 1,
                maxAttempts: 3,
            }, {
                retryLimit: 0, // We handle retries ourselves with increasing delay
            });
        }

        logger.info('Webhook events dispatched', {
            event,
            companyId,
            subscriptionCount: matching.length,
        });
    } catch (error) {
        // Never let webhook dispatch failure break the main flow
        logger.error('Webhook dispatch error', { error, companyId, event });
    }
}

/**
 * Deliver a single webhook — called by pg-boss worker.
 */
async function deliverWebhook(job: WebhookDeliveryJob): Promise<DeliveryResult> {
    const { subscriptionId, url, secret, payload, attempt, maxAttempts } = job;
    const bodyStr = JSON.stringify(payload);
    // M6 — the job carries the secret encrypted-at-rest; decrypt only here to sign.
    const signature = signPayload(bodyStr, decryptSecret(secret));
    const startTime = Date.now();

    // P2-01 hardening (12 May 2026): re-validate the URL right before delivery.
    // Closes the DNS rebinding TOCTOU window between create-time validation and
    // actual outbound request. If DNS now resolves to a private/internal IP, abort.
    const revalidation = await validatePublicUrlEx(url);
    if (revalidation.error) {
        const errMsg = `URL revalidation failed: ${revalidation.error}`;
        await handleFailure(subscriptionId, errMsg, attempt, maxAttempts, payload);
        logger.warn('Webhook delivery aborted: revalidation failed', {
            subscriptionId,
            url,
            reason: revalidation.error,
            attempt,
        });
        return {
            subscriptionId,
            url,
            success: false,
            error: errMsg,
            duration: Date.now() - startTime,
        };
    }

    try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000); // 10s timeout

        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Webhook-Signature': `sha256=${signature}`,
                'X-Webhook-Event': payload.event,
                'X-Webhook-Delivery': crypto.randomUUID(),
                'X-Webhook-Timestamp': payload.timestamp,
                'User-Agent': 'Neryth-Webhook/1.0',
            },
            body: bodyStr,
            signal: controller.signal,
        });

        clearTimeout(timeout);
        const duration = Date.now() - startTime;
        const success = response.status >= 200 && response.status < 300;

        if (success) {
            // Reset fail count on success
            await prisma.webhookSubscription.update({
                where: { id: subscriptionId },
                data: { failCount: 0, lastError: null },
            });
        } else {
            await handleFailure(subscriptionId, `HTTP ${response.status}`, attempt, maxAttempts, payload);
        }

        logger.info('Webhook delivered', {
            subscriptionId,
            event: payload.event,
            statusCode: response.status,
            duration,
            success,
            attempt,
        });

        return { subscriptionId, url, success, statusCode: response.status, duration };
    } catch (error: any) {
        const duration = Date.now() - startTime;
        const errorMsg = error.name === 'AbortError' ? 'Timeout (10s)' : error.message;

        await handleFailure(subscriptionId, errorMsg, attempt, maxAttempts, payload);

        logger.warn('Webhook delivery failed', {
            subscriptionId,
            event: payload.event,
            error: errorMsg,
            attempt,
            duration,
        });

        return { subscriptionId, url, success: false, error: errorMsg, duration };
    }
}

/**
 * Handle delivery failure — increment failCount, schedule retry or auto-disable.
 */
async function handleFailure(
    subscriptionId: string,
    errorMsg: string,
    attempt: number,
    maxAttempts: number,
    payload: WebhookPayload
): Promise<void> {
    try {
        const sub = await prisma.webhookSubscription.findUnique({
            where: { id: subscriptionId },
        });

        if (!sub) return;

        const newFailCount = (sub.failCount || 0) + 1;
        const shouldDisable = newFailCount >= 5;

        await prisma.webhookSubscription.update({
            where: { id: subscriptionId },
            data: {
                failCount: newFailCount,
                lastError: errorMsg,
                ...(shouldDisable ? { isActive: false } : {}),
            },
        });

        if (shouldDisable) {
            logger.warn('Webhook subscription auto-disabled after 5 consecutive failures', {
                subscriptionId,
                url: sub.url,
                companyId: sub.companyId,
            });
            return;
        }

        // Schedule retry with exponential backoff
        if (attempt < maxAttempts) {
            const delaySeconds = [5, 30, 120][attempt - 1] || 120;
            await enqueueJob(WEBHOOK_JOB, {
                subscriptionId,
                url: sub.url,
                secret: sub.secret,
                payload, // Pass original payload to retry job
                attempt: attempt + 1,
                maxAttempts,
            }, {
                startAfter: new Date(Date.now() + delaySeconds * 1000),
            });
        }
    } catch (err) {
        logger.error('Failed to handle webhook failure', { err, subscriptionId });
    }
}

/**
 * Send a test event to a specific webhook subscription.
 */
export async function sendTestWebhook(subscriptionId: string): Promise<DeliveryResult> {
    const sub = await prisma.webhookSubscription.findUnique({
        where: { id: subscriptionId },
    });

    if (!sub) {
        return { subscriptionId, url: '', success: false, error: 'Subscription not found' };
    }

    const testPayload: WebhookPayload = {
        event: 'test',
        timestamp: new Date().toISOString(),
        data: {
            message: 'Bu bir test webhook bildirimidir',
            subscriptionId: sub.id,
        },
    };

    return deliverWebhook({
        subscriptionId: sub.id,
        url: sub.url,
        secret: sub.secret,
        payload: testPayload,
        attempt: 1,
        maxAttempts: 1, // No retry for test
    });
}

/**
 * Register webhook delivery worker with pg-boss.
 * Call this from jobQueue.ts during initialization.
 */
export async function registerWebhookWorker(): Promise<void> {
    if (!boss) {
        logger.warn('pg-boss not available — webhook worker not registered');
        return;
    }

    await boss.work<WebhookDeliveryJob>(WEBHOOK_JOB, { localConcurrency: 5 }, async ([job]) => {
        const data = job.data;
        if (!data.payload) {
            logger.warn('Webhook job missing payload, skipping', { subscriptionId: data.subscriptionId });
            return;
        }
        await deliverWebhook(data);
    });

    logger.info('Webhook delivery worker registered');
}
