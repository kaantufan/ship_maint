import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { ConflictError, NotFoundError } from '../utils/errors';
import {
    SENDGRID_INVITATION_OUTBOX_EVENT_TYPE,
    SENDGRID_TRANSACTIONAL_OUTBOX_EVENT_TYPES,
    sendGridTransactionalStreamFor,
} from './sendgridTransactionalStreams';

export const SENDGRID_PROVIDER_STATE_ID = 'sendgrid:tenant-access-invitation';
const SENDGRID_INVITATION_EVENT_TYPE = SENDGRID_INVITATION_OUTBOX_EVENT_TYPE;
export const SENDGRID_PRIMARY_ROUTE_ROLE_ID = 'NERYTH_PRODUCTION_ON_CALL';
export const SENDGRID_BACKUP_ROUTE_ROLE_ID = 'NERYTH_SECURITY_ON_CALL';
export const SENDGRID_MONITOR_MAX_STALENESS_MS = 10 * 60 * 1000;

export const SENDGRID_MONITOR_WINDOWS_MS = Object.freeze({
    FIFTEEN_MINUTES: 15 * 60 * 1000,
    HOUR: 60 * 60 * 1000,
    DAY: 24 * 60 * 60 * 1000,
});

export type SendGridIncidentTrigger =
    | 'HARD_BOUNCE_COUNT_1H'
    | 'BOUNCE_RATE_24H'
    | 'DEFERRED_DROPPED_RATE_15M'
    | 'SPAM_REPORT'
    | 'MIXED_STREAM';

export type SendGridImmediateSignalType = 'SPAM_REPORT' | 'MIXED_STREAM';

export interface SendGridHealthEvent {
    status: string;
    occurredAt: Date;
    eventType?: string;
}

export interface SendGridHealthEvaluation {
    windowStart: Date;
    windowEnd: Date;
    triggers: SendGridIncidentTrigger[];
    metrics: {
        hardBounces1h: number;
        processed24h: number;
        bounces24h: number;
        bounceRate24h: number;
        processed15m: number;
        deferredDropped15m: number;
        deferredDroppedRate15m: number;
        transactionalEvents24h: number;
        transactionalProcessed24h: number;
        transactionalDelivered24h: number;
        transactionalDeferred24h: number;
        transactionalBounced24h: number;
        transactionalDropped24h: number;
        transactionalComplained24h: number;
        invitationEvents24h: number;
        securityEvents24h: number;
        procurementEvents24h: number;
    };
}

export interface SendGridProviderMutationSnapshot {
    changed: boolean;
    before: { incidentStatus: string; senderDisabled: boolean };
    after: { incidentStatus: string; senderDisabled: boolean };
}

type ProviderDb = typeof prisma;
type ProviderTransaction = Prisma.TransactionClient;

function validDate(value: Date): boolean {
    return value instanceof Date && Number.isFinite(value.getTime());
}

function freezeNow(value: Date): Date {
    if (!validDate(value)) throw new Error('SENDGRID_MONITOR_NOW_INVALID');
    return new Date(value.getTime());
}

function inHalfOpenWindow(occurredAt: Date, start: Date, end: Date): boolean {
    return validDate(occurredAt) && occurredAt >= start && occurredAt < end;
}

function monitorIsFresh(lastMonitorAt: Date | null | undefined, now: Date): boolean {
    if (!lastMonitorAt || !validDate(lastMonitorAt)) return false;
    const age = now.getTime() - lastMonitorAt.getTime();
    return age >= 0 && age <= SENDGRID_MONITOR_MAX_STALENESS_MS;
}

export function evaluateSendGridHealth(
    nowInput: Date,
    events: readonly SendGridHealthEvent[],
): SendGridHealthEvaluation {
    if (!validDate(nowInput)) throw new Error('SENDGRID_MONITOR_NOW_INVALID');
    const now = new Date(nowInput.getTime());
    const hourStart = new Date(now.getTime() - SENDGRID_MONITOR_WINDOWS_MS.HOUR);
    const dayStart = new Date(now.getTime() - SENDGRID_MONITOR_WINDOWS_MS.DAY);
    const fifteenMinuteStart = new Date(now.getTime() - SENDGRID_MONITOR_WINDOWS_MS.FIFTEEN_MINUTES);

    // Historical callers without an event type are invitation-only. Native
    // provider queries always include the server-owned outbox event type.
    const invitationEvents = events.filter((event) =>
        event.eventType === undefined || event.eventType === SENDGRID_INVITATION_EVENT_TYPE);
    const hardBounces1h = invitationEvents.filter((event) =>
        event.status === 'BOUNCED'
        && inHalfOpenWindow(event.occurredAt, hourStart, now)).length;
    const dayEvents = invitationEvents.filter((event) => inHalfOpenWindow(event.occurredAt, dayStart, now));
    const processed24h = dayEvents.filter((event) => event.status === 'SMTP_ACCEPTED').length;
    const bounces24h = dayEvents.filter((event) => event.status === 'BOUNCED').length;
    const bounceRate24h = bounces24h / Math.max(processed24h, 1);

    const fifteenMinuteEvents = invitationEvents.filter((event) =>
        inHalfOpenWindow(event.occurredAt, fifteenMinuteStart, now));
    const processed15m = fifteenMinuteEvents.filter((event) =>
        event.status === 'SMTP_ACCEPTED').length;
    const deferredDropped15m = fifteenMinuteEvents.filter((event) =>
        event.status === 'DEFERRED'
        || event.status === 'DROPPED').length;
    const deferredDroppedRate15m = deferredDropped15m / Math.max(processed15m, 1);

    const triggers: SendGridIncidentTrigger[] = [];
    if (hardBounces1h >= 3) triggers.push('HARD_BOUNCE_COUNT_1H');
    if (bounceRate24h >= 0.05) triggers.push('BOUNCE_RATE_24H');
    if (deferredDroppedRate15m >= 0.05) triggers.push('DEFERRED_DROPPED_RATE_15M');

    const transactionalDayEvents = events.filter((event) =>
        inHalfOpenWindow(event.occurredAt, dayStart, now)
        && (event.eventType === undefined || sendGridTransactionalStreamFor(event.eventType) !== null));
    const statusCount = (status: string) => transactionalDayEvents.filter((event) => event.status === status).length;
    const streamCount = (stream: 'invitation' | 'security' | 'procurement') => transactionalDayEvents.filter((event) =>
        event.eventType === undefined
            ? stream === 'invitation'
            : sendGridTransactionalStreamFor(event.eventType) === stream).length;

    return {
        windowStart: dayStart,
        windowEnd: now,
        triggers,
        metrics: {
            hardBounces1h,
            processed24h,
            bounces24h,
            bounceRate24h,
            processed15m,
            deferredDropped15m,
            deferredDroppedRate15m,
            transactionalEvents24h: transactionalDayEvents.length,
            transactionalProcessed24h: statusCount('SMTP_ACCEPTED'),
            transactionalDelivered24h: statusCount('PROVIDER_DELIVERED'),
            transactionalDeferred24h: statusCount('DEFERRED'),
            transactionalBounced24h: statusCount('BOUNCED'),
            transactionalDropped24h: statusCount('DROPPED'),
            transactionalComplained24h: statusCount('COMPLAINED'),
            invitationEvents24h: streamCount('invitation'),
            securityEvents24h: streamCount('security'),
            procurementEvents24h: streamCount('procurement'),
        },
    };
}

async function lockProviderState(tx: ProviderTransaction): Promise<any> {
    const locked = await tx.$queryRaw(Prisma.sql`
        SELECT "id"
          FROM "platform_provider_states"
         WHERE "id" = ${SENDGRID_PROVIDER_STATE_ID}
         FOR UPDATE
    `) as Array<{ id: string }>;
    if (locked.length !== 1) throw new Error('SENDGRID_PROVIDER_STATE_MISSING');
    const state = await tx.platformProviderState.findUnique({
        where: { id: SENDGRID_PROVIDER_STATE_ID },
    });
    if (!state) throw new Error('SENDGRID_PROVIDER_STATE_MISSING');
    return state;
}

async function raiseOrRefreshIncident(
    tx: ProviderTransaction,
    state: any,
    input: {
        triggers: readonly SendGridIncidentTrigger[];
        metrics: Record<string, number>;
        windowStart: Date;
        windowEnd: Date;
        now: Date;
    },
): Promise<any> {
    const active = state.activeIncidentId
        ? await tx.platformProviderIncident.findFirst({
            where: {
                id: state.activeIncidentId,
                stateId: SENDGRID_PROVIDER_STATE_ID,
                status: { in: ['ACTIVE', 'ACKNOWLEDGED'] },
            },
        })
        : null;

    if (!active) {
        const incident = await tx.platformProviderIncident.create({
            data: {
                stateId: SENDGRID_PROVIDER_STATE_ID,
                severity: 'P1',
                status: 'ACTIVE',
                triggerCodes: [...new Set(input.triggers)],
                metrics: input.metrics,
                windowStart: input.windowStart,
                windowEnd: input.windowEnd,
                primaryRouteRoleId: SENDGRID_PRIMARY_ROUTE_ROLE_ID,
                backupRouteRoleId: SENDGRID_BACKUP_ROUTE_ROLE_ID,
                escalationStage: 1,
                openedAt: input.now,
                lastTriggeredAt: input.now,
            },
        });
        await tx.platformProviderState.update({
            where: { id: SENDGRID_PROVIDER_STATE_ID },
            data: { senderDisabled: true, activeIncidentId: incident.id },
        });
        return incident;
    }

    const existingMetrics: Record<string, number> = {};
    if (active.metrics && typeof active.metrics === 'object' && !Array.isArray(active.metrics)) {
        for (const [key, value] of Object.entries(active.metrics)) {
            if (typeof value === 'number' && Number.isFinite(value)) existingMetrics[key] = value;
        }
    }
    const metrics = { ...existingMetrics, ...input.metrics };
    if (typeof input.metrics.immediateSignalCount === 'number') {
        metrics.immediateSignalCount = (existingMetrics.immediateSignalCount ?? 0)
            + input.metrics.immediateSignalCount;
    }
    const reopensAcknowledgedIncident = active.status === 'ACKNOWLEDGED'
        && input.triggers.some((trigger) => trigger === 'SPAM_REPORT' || trigger === 'MIXED_STREAM');
    return tx.platformProviderIncident.update({
        where: { id: active.id },
        data: {
            triggerCodes: [...new Set([...active.triggerCodes, ...input.triggers])],
            metrics,
            windowStart: input.windowStart,
            windowEnd: input.windowEnd,
            lastTriggeredAt: input.now,
            ...(reopensAcknowledgedIncident
                ? { status: 'ACTIVE', acknowledgedAt: null, acknowledgedBy: null }
                : {}),
        },
    });
}

async function queryHealthEvents(db: Pick<ProviderDb, 'emailDeliveryEvent'>, now: Date): Promise<SendGridHealthEvent[]> {
    return db.emailDeliveryEvent.findMany({
        where: {
            provider: 'sendgrid',
            outbox: { eventType: { in: [...SENDGRID_TRANSACTIONAL_OUTBOX_EVENT_TYPES] } },
            occurredAt: {
                gte: new Date(now.getTime() - SENDGRID_MONITOR_WINDOWS_MS.DAY),
                lt: now,
            },
        },
        select: { normalizedStatus: true, occurredAt: true, outbox: { select: { eventType: true } } },
    }).then((rows: Array<{ normalizedStatus: string; occurredAt: Date; outbox?: { eventType: string } }>) => rows.map((row) => ({
        status: row.normalizedStatus,
        occurredAt: row.occurredAt,
        eventType: row.outbox?.eventType ?? SENDGRID_INVITATION_EVENT_TYPE,
    })));
}

export async function runSendGridDeliverabilityMonitor(
    nowInput = new Date(),
    db: ProviderDb = prisma,
): Promise<SendGridHealthEvaluation> {
    const now = freezeNow(nowInput);
    const evaluation = evaluateSendGridHealth(now, await queryHealthEvents(db, now));

    await db.$transaction(async (tx) => {
        const state = await lockProviderState(tx);
        await tx.platformProviderState.update({
            where: { id: SENDGRID_PROVIDER_STATE_ID },
            data: {
                lastMonitorAt: now,
                ...(
                    evaluation.triggers.length === 0
                    && state.senderDisabled
                    && !state.activeIncidentId
                    && (state.lastMonitorAt === null || !state.monitorReady)
                        ? { senderDisabled: false }
                        : {}
                ),
            },
        });
        if (evaluation.triggers.length) {
            await raiseOrRefreshIncident(tx, state, {
                ...evaluation,
                now,
                metrics: evaluation.metrics,
            });
            return;
        }
    });
    return evaluation;
}

export async function recordSendGridImmediateSignal(
    input: {
        signalType: SendGridImmediateSignalType;
        eventIdentityHash: string;
        occurredAt: Date;
        receivedAt: Date;
    },
    db: ProviderDb = prisma,
): Promise<{ duplicate: boolean; incidentId: string }> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(input.eventIdentityHash)) {
        throw new Error('SENDGRID_SIGNAL_IDENTITY_INVALID');
    }
    if (!validDate(input.occurredAt) || !validDate(input.receivedAt)) {
        throw new Error('SENDGRID_SIGNAL_TIMESTAMP_INVALID');
    }
    return db.$transaction(async (tx) => {
        const state = await lockProviderState(tx);
        const existing = await tx.platformProviderSignal.findUnique({
            where: {
                stateId_signalType_eventIdentityHash: {
                    stateId: SENDGRID_PROVIDER_STATE_ID,
                    signalType: input.signalType,
                    eventIdentityHash: input.eventIdentityHash,
                },
            },
        });
        if (existing) {
            return { duplicate: true, incidentId: state.activeIncidentId ?? '' };
        }
        await tx.platformProviderSignal.create({
            data: {
                stateId: SENDGRID_PROVIDER_STATE_ID,
                signalType: input.signalType,
                eventIdentityHash: input.eventIdentityHash,
                occurredAt: input.occurredAt,
                receivedAt: input.receivedAt,
            },
        });
        const incident = await raiseOrRefreshIncident(tx, state, {
            triggers: [input.signalType],
            metrics: { immediateSignalCount: 1 },
            windowStart: input.occurredAt,
            windowEnd: input.receivedAt,
            now: input.receivedAt,
        });
        return { duplicate: false, incidentId: incident.id };
    });
}

export async function runSendGridDailyEscalation(
    nowInput = new Date(),
    db: ProviderDb = prisma,
): Promise<SendGridHealthEvaluation> {
    const now = freezeNow(nowInput);
    const evaluation = await runSendGridDeliverabilityMonitor(now, db);
    await db.$transaction(async (tx) => {
        const state = await lockProviderState(tx);
        if (!state.activeIncidentId) return;
        const incident = await tx.platformProviderIncident.findUnique({ where: { id: state.activeIncidentId } });
        if (!incident || incident.status !== 'ACTIVE') return;
        await tx.platformProviderIncident.update({
            where: { id: incident.id },
            data: { escalationStage: 2, escalatedAt: now },
        });
        await tx.platformProviderState.update({
            where: { id: SENDGRID_PROVIDER_STATE_ID },
            data: { lastDailyEscalationAt: now },
        });
    });
    return evaluation;
}

export async function acknowledgeSendGridIncident(
    incidentId: string,
    adminUserId: string,
    nowInput = new Date(),
    db: ProviderDb = prisma,
): Promise<void> {
    const now = freezeNow(nowInput);
    await db.$transaction((tx) => acknowledgeSendGridIncidentInTransaction(
        incidentId,
        adminUserId,
        tx,
        now,
    ));
}

export async function acknowledgeSendGridIncidentInTransaction(
    incidentId: string,
    adminUserId: string,
    tx: ProviderTransaction,
    nowInput = new Date(),
): Promise<SendGridProviderMutationSnapshot> {
    const now = freezeNow(nowInput);
    const state = await lockProviderState(tx);
    if (state.activeIncidentId !== incidentId) {
        throw new NotFoundError('Provider incident not found', 'PROVIDER_INCIDENT_NOT_FOUND');
    }
    const incident = await tx.platformProviderIncident.findUnique({ where: { id: incidentId } });
    if (!incident || incident.status === 'RECOVERED') {
        throw new NotFoundError('Provider incident not found', 'PROVIDER_INCIDENT_NOT_FOUND');
    }
    if (incident.status === 'ACTIVE') {
        await tx.platformProviderIncident.update({
            where: { id: incidentId },
            data: { status: 'ACKNOWLEDGED', acknowledgedAt: now, acknowledgedBy: adminUserId },
        });
    }
    // Deliberately do not update senderDisabled. ACK is not recovery.
    return {
        changed: incident.status === 'ACTIVE',
        before: { incidentStatus: incident.status, senderDisabled: state.senderDisabled },
        after: {
            incidentStatus: incident.status === 'ACTIVE' ? 'ACKNOWLEDGED' : incident.status,
            senderDisabled: state.senderDisabled,
        },
    };
}

export async function recoverSendGridSender(
    incidentId: string,
    adminUserId: string,
    nowInput = new Date(),
    db: ProviderDb = prisma,
): Promise<void> {
    const operationStartedAt = freezeNow(nowInput);
    await db.$transaction((tx) => recoverSendGridSenderInTransaction(
        incidentId,
        adminUserId,
        tx,
        operationStartedAt,
    ));
}

export async function recoverSendGridSenderInTransaction(
    incidentId: string,
    adminUserId: string,
    tx: ProviderTransaction,
    nowInput = new Date(),
): Promise<SendGridProviderMutationSnapshot> {
    const operationStartedAt = freezeNow(nowInput);
    const state = await lockProviderState(tx);
    if (!state.monitorReady) {
        throw new ConflictError('Provider monitor is unavailable', 'PROVIDER_MONITOR_UNAVAILABLE');
    }
    const evaluation = evaluateSendGridHealth(
        operationStartedAt,
        await queryHealthEvents(tx, operationStartedAt),
    );
    if (evaluation.triggers.length) {
        throw new ConflictError('Provider health thresholds are still breached', 'PROVIDER_RECOVERY_UNSAFE');
    }
    if (state.activeIncidentId !== incidentId || !state.senderDisabled) {
        throw new NotFoundError('Provider incident not found', 'PROVIDER_INCIDENT_NOT_FOUND');
    }
    const incident = await tx.platformProviderIncident.findUnique({ where: { id: incidentId } });
    if (!incident || incident.status !== 'ACKNOWLEDGED') {
        throw new ConflictError('Provider incident must be acknowledged before recovery', 'PROVIDER_INCIDENT_ACK_REQUIRED');
    }
    if (!(incident.lastTriggeredAt instanceof Date) || incident.lastTriggeredAt >= operationStartedAt) {
        throw new ConflictError('Provider incident changed during recovery', 'PROVIDER_RECOVERY_RACED');
    }
    await tx.platformProviderIncident.update({
        where: { id: incidentId },
        data: { status: 'RECOVERED', recoveredAt: operationStartedAt, recoveredBy: adminUserId },
    });
    await tx.platformProviderState.update({
        where: { id: SENDGRID_PROVIDER_STATE_ID },
        data: { senderDisabled: false, activeIncidentId: null },
    });
    return {
        changed: true,
        before: { incidentStatus: incident.status, senderDisabled: state.senderDisabled },
        after: { incidentStatus: 'RECOVERED', senderDisabled: false },
    };
}

export async function isSendGridInvitationSenderDisabled(db: ProviderDb = prisma): Promise<boolean> {
    try {
        const state = await db.platformProviderState.findUnique({
            where: { id: SENDGRID_PROVIDER_STATE_ID },
            select: {
                senderDisabled: true,
                monitorReady: true,
                activeIncidentId: true,
                lastMonitorAt: true,
            },
        });
        return !state
            || state.senderDisabled
            || !state.monitorReady
            || !monitorIsFresh(state.lastMonitorAt, new Date())
            || Boolean(state.activeIncidentId);
    } catch {
        return true;
    }
}

/**
 * Final SMTP linearization gate. The shared row lock is held by the caller's
 * transaction through submission; incident/recovery writers take FOR UPDATE.
 */
export async function isSendGridInvitationSenderDisabledForSubmission(
    db: any,
    nowInput = new Date(),
): Promise<boolean> {
    const now = freezeNow(nowInput);
    try {
        const rows = await db.$queryRaw(Prisma.sql`
            SELECT "senderDisabled", "monitorReady", "activeIncidentId", "lastMonitorAt"
              FROM "platform_provider_states"
             WHERE "id" = ${SENDGRID_PROVIDER_STATE_ID}
             FOR SHARE
        `) as Array<{
            senderDisabled: boolean;
            monitorReady: boolean;
            activeIncidentId: string | null;
            lastMonitorAt: Date | null;
        }>;
        return rows.length !== 1
            || rows[0].senderDisabled
            || !rows[0].monitorReady
            || !monitorIsFresh(rows[0].lastMonitorAt, now)
            || Boolean(rows[0].activeIncidentId);
    } catch {
        return true;
    }
}

export async function setSendGridMonitorReady(
    ready: boolean,
    db: ProviderDb = prisma,
): Promise<void> {
    const updated = await db.platformProviderState.updateMany({
        where: { id: SENDGRID_PROVIDER_STATE_ID },
        data: {
            monitorReady: ready,
            ...(!ready ? { senderDisabled: true } : {}),
        },
    });
    if (updated.count !== 1) throw new Error('SENDGRID_PROVIDER_STATE_MISSING');
}

export async function getSendGridProviderState(db: ProviderDb = prisma): Promise<any> {
    return db.platformProviderState.findUnique({
        where: { id: SENDGRID_PROVIDER_STATE_ID },
        include: { activeIncident: true },
    });
}
