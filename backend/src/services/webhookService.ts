import crypto from 'crypto';
import { getTenantPrisma } from '../config/tenantPrisma';
import { enqueueJob, boss } from './jobQueue';
import { decryptSecret } from '../utils/encryption';
import { classifyOutboundStatus, postToPublicUrl, SafeOutboundRequestError } from '../utils/safeOutboundRequest';
import logger from '../config/logger';
import { signWebhookDelivery } from './webhookSignature';

export { signWebhookDelivery, verifyWebhookDelivery } from './webhookSignature';

const WEBHOOK_JOB = 'webhook-delivery';
const WEBHOOK_DEAD_LETTER_JOB = 'webhook-delivery-dead';

export const WEBHOOK_EVENTS = [
  'maintenance.created', 'maintenance.updated', 'maintenance.completed', 'maintenance.overdue',
  'work-order.created', 'work-order.assigned', 'work-order.completed',
  'inventory.low-stock', 'inventory.movement',
  'certificate.created', 'certificate.expiring', 'certificate.expired', 'certificate.renewed',
  'survey.scheduled', 'survey.due-soon', 'survey.completed', 'survey.overdue',
] as const;

export type WebhookEvent = typeof WEBHOOK_EVENTS[number];

interface WebhookPayload {
  event: string;
  timestamp: string;
  data: Record<string, unknown>;
}

interface DeliveryResult {
  subscriptionId: string;
  success: boolean;
  statusCode?: number;
  errorCode?: string;
  duration?: number;
  deliveryId: string;
}

interface WebhookDeliveryJob {
  companyId: string;
  subscriptionId: string;
  deliveryId: string;
  url: string;
  secret: string;
  payload: WebhookPayload;
  attempt: number;
  maxAttempts: number;
}

type WebhookFailure = { statusCode?: number; code?: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWebhookEventList(value: unknown): value is Array<WebhookEvent | '*'> {
  return Array.isArray(value) && value.every((event) => (
    typeof event === 'string'
    && (event === '*' || new Set<string>(WEBHOOK_EVENTS).has(event))
  ));
}

function isWebhookDeliveryJob(value: unknown): value is WebhookDeliveryJob {
  if (!isRecord(value) || !isRecord(value.payload) || !isRecord(value.payload.data)) return false;
  return typeof value.companyId === 'string'
    && typeof value.subscriptionId === 'string'
    && typeof value.deliveryId === 'string'
    && typeof value.url === 'string'
    && typeof value.secret === 'string'
    && typeof value.attempt === 'number'
    && typeof value.maxAttempts === 'number'
    && typeof value.payload.event === 'string'
    && typeof value.payload.timestamp === 'string';
}

function webhookJobData(job: WebhookDeliveryJob): Record<string, unknown> {
  return { ...job };
}

export function isRetryableWebhookFailure(failure: WebhookFailure): boolean {
  if (typeof failure.statusCode === 'number') return classifyOutboundStatus(failure.statusCode).retryable;
  return new Set(['WEBHOOK_TOTAL_TIMEOUT', 'WEBHOOK_INACTIVITY_TIMEOUT', 'WEBHOOK_NETWORK_ERROR', 'WEBHOOK_RATE_LIMITED', 'WEBHOOK_REMOTE_5XX']).has(failure.code || '');
}

function deliveryIdentity(subscriptionId: string, event: string, data: Record<string, unknown>): string {
  const eventIdentity = [data.eventId, data.id, data.workOrderId, data.inventoryItemId]
    .find((value) => typeof value === 'string' && value.length > 0);
  if (!eventIdentity) return crypto.randomUUID();
  return crypto.createHash('sha256').update(`${subscriptionId}\0${event}\0${eventIdentity}`).digest('hex');
}

export async function dispatchWebhook(companyId: string, event: string, data: Record<string, unknown>): Promise<void> {
  try {
    const db = getTenantPrisma(companyId);
    const subscriptions = await db.webhookSubscription.findMany({ where: { isActive: true } });
    const payload: WebhookPayload = { event, timestamp: new Date().toISOString(), data };
    for (const subscription of subscriptions.filter((item) => {
      if (!isWebhookEventList(item.events)) return false;
      const events = item.events;
      return events.some((subscriptionEvent) => subscriptionEvent === event || subscriptionEvent === '*');
    })) {
      const job: WebhookDeliveryJob = {
        companyId,
        subscriptionId: subscription.id,
        deliveryId: deliveryIdentity(subscription.id, event, data),
        url: subscription.url,
        secret: subscription.secret,
        payload,
        attempt: 1,
        maxAttempts: 3,
      };
      await enqueueJob(WEBHOOK_JOB, webhookJobData(job), { retryLimit: 0 });
    }
    logger.info('Webhook events dispatched', { event, companyId, subscriptionCount: subscriptions.length });
  } catch (error) {
    logger.error('Webhook dispatch error', { companyId, event, errorCode: error instanceof Error ? error.name : 'UNKNOWN' });
  }
}

async function deadLetter(job: WebhookDeliveryJob, errorCode: string): Promise<string | null> {
  return enqueueJob(WEBHOOK_DEAD_LETTER_JOB, {
    ...job,
    errorCode,
    deadLetteredAt: new Date().toISOString(),
  }, { retryLimit: 0 });
}

async function recordFailure(job: WebhookDeliveryJob, failure: WebhookFailure): Promise<void> {
  const db = getTenantPrisma(job.companyId);
  const subscription = await db.webhookSubscription.findFirst({ where: { id: job.subscriptionId } });
  if (!subscription) return;
  const errorCode = failure.code || (failure.statusCode ? classifyOutboundStatus(failure.statusCode).code : 'WEBHOOK_REQUEST_FAILED');
  const failCount = (subscription.failCount || 0) + 1;
  const retryable = isRetryableWebhookFailure(failure);
  let deadLetterId: string | null = null;

  if (retryable && job.attempt < job.maxAttempts && failCount < 5) {
    const delaySeconds = [5, 30, 120][job.attempt - 1] || 120;
    await enqueueJob(WEBHOOK_JOB, webhookJobData({ ...job, attempt: job.attempt + 1 }), {
      retryLimit: 0,
      startAfter: new Date(Date.now() + delaySeconds * 1000),
    });
  } else {
    deadLetterId = await deadLetter(job, errorCode);
  }

  await db.webhookSubscription.update({
    where: { id: job.subscriptionId },
    data: {
      failCount,
      lastError: deadLetterId ? `${errorCode};deadLetterId=${deadLetterId}` : errorCode,
      ...(failCount >= 5 ? { isActive: false } : {}),
    },
  });
  logger.warn('Webhook delivery failed', {
    companyId: job.companyId,
    subscriptionId: job.subscriptionId,
    deliveryId: job.deliveryId,
    attempt: job.attempt,
    errorCode,
    deadLettered: Boolean(deadLetterId),
  });
}

async function deliverWebhook(job: WebhookDeliveryJob): Promise<DeliveryResult> {
  const startedAt = Date.now();
  const body = JSON.stringify(job.payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = signWebhookDelivery(decryptSecret(job.secret), timestamp, job.deliveryId, body);
  try {
    const response = await postToPublicUrl(job.url, {
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Signature': `sha256=${signature}`,
        'X-Webhook-Event': job.payload.event,
        'X-Webhook-Delivery': job.deliveryId,
        'X-Webhook-Timestamp': timestamp,
        'User-Agent': 'Neryth-Webhook/1.0',
      },
      body,
      totalTimeoutMs: 10_000,
      inactivityTimeoutMs: 3_000,
    });
    const classification = classifyOutboundStatus(response.status);
    if (!classification.ok) {
      await recordFailure(job, { statusCode: response.status, code: classification.code });
      return { subscriptionId: job.subscriptionId, deliveryId: job.deliveryId, success: false, statusCode: response.status, errorCode: classification.code, duration: Date.now() - startedAt };
    }
    const db = getTenantPrisma(job.companyId);
    await db.webhookSubscription.update({ where: { id: job.subscriptionId }, data: { failCount: 0, lastError: null } });
    logger.info('Webhook delivered', { companyId: job.companyId, subscriptionId: job.subscriptionId, deliveryId: job.deliveryId, event: job.payload.event, statusCode: response.status, duration: Date.now() - startedAt, attempt: job.attempt });
    return { subscriptionId: job.subscriptionId, deliveryId: job.deliveryId, success: true, statusCode: response.status, duration: Date.now() - startedAt };
  } catch (error) {
    const failure = error instanceof SafeOutboundRequestError
      ? { code: error.code }
      : { code: 'WEBHOOK_NETWORK_ERROR' };
    await recordFailure(job, failure);
    return { subscriptionId: job.subscriptionId, deliveryId: job.deliveryId, success: false, errorCode: failure.code, duration: Date.now() - startedAt };
  }
}

export async function sendTestWebhook(companyId: string, subscriptionId: string): Promise<DeliveryResult> {
  const db = getTenantPrisma(companyId);
  const subscription = await db.webhookSubscription.findFirst({ where: { id: subscriptionId } });
  if (!subscription) return { subscriptionId, deliveryId: '', success: false, errorCode: 'WEBHOOK_NOT_FOUND' };
  return deliverWebhook({
    companyId,
    subscriptionId,
    deliveryId: crypto.randomUUID(),
    url: subscription.url,
    secret: subscription.secret,
    payload: { event: 'test', timestamp: new Date().toISOString(), data: { subscriptionId } },
    attempt: 1,
    maxAttempts: 1,
  });
}

export async function replayDeadLetter(companyId: string, subscriptionId: string, deadLetterId: string): Promise<{ jobId: string; deliveryId: string }> {
  if (!boss) throw new Error('WEBHOOK_QUEUE_UNAVAILABLE');
  const db = getTenantPrisma(companyId);
  const subscription = await db.webhookSubscription.findFirst({ where: { id: subscriptionId, isActive: true } });
  if (!subscription) throw new Error('WEBHOOK_NOT_FOUND');
  const archived = await boss.getJobById<WebhookDeliveryJob>(WEBHOOK_DEAD_LETTER_JOB, deadLetterId);
  const data = archived?.data;
  if (!isWebhookDeliveryJob(data) || data.companyId !== companyId || data.subscriptionId !== subscriptionId) throw new Error('WEBHOOK_DEAD_LETTER_NOT_FOUND');
  const replay: WebhookDeliveryJob = { ...data, url: subscription.url, secret: subscription.secret, attempt: 1 };
  const jobId = await enqueueJob(WEBHOOK_JOB, webhookJobData(replay), { retryLimit: 0 });
  if (!jobId) throw new Error('WEBHOOK_QUEUE_UNAVAILABLE');
  logger.info('Webhook dead letter replayed', { companyId, subscriptionId, deliveryId: replay.deliveryId, deadLetterId, jobId });
  return { jobId, deliveryId: replay.deliveryId };
}

export async function registerWebhookWorker(): Promise<void> {
  if (!boss) {
    logger.warn('pg-boss not available — webhook worker not registered');
    return;
  }
  await boss.work<WebhookDeliveryJob>(WEBHOOK_JOB, { localConcurrency: 5 }, async ([job]) => {
    if (!job.data?.payload) {
      logger.warn('Webhook job missing payload', { subscriptionId: job.data?.subscriptionId });
      return;
    }
    // The queued copy of url/secret is a snapshot: re-read the live subscription so a
    // delete, disable or repoint stops/redirects already queued first attempts and retries.
    const live = await getTenantPrisma(job.data.companyId).webhookSubscription.findFirst({
      where: { id: job.data.subscriptionId, isActive: true },
    });
    if (!live) {
      logger.info('Webhook delivery skipped: subscription deleted or inactive', {
        companyId: job.data.companyId,
        subscriptionId: job.data.subscriptionId,
        deliveryId: job.data.deliveryId,
      });
      return;
    }
    await deliverWebhook({ ...job.data, url: live.url, secret: live.secret });
  });
  logger.info('Webhook delivery worker registered');
}
