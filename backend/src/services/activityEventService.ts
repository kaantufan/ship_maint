import { Request } from 'express';
import { LogAction, Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import {
    ACTIVITY_EVENT_REGISTRY,
    ActivityEventCode,
    normalizeActivityEventCode,
} from '../config/activityEventRegistry';
import logger from '../config/logger';

export interface ActivityContext {
    eventCode: string;
    category: string;
    entityType: string;
    entityId?: string | null;
    entityLabel?: string | null;
    facilityId?: string | null;
    safeMetadata?: unknown;
}

export type ActivityOutcome = 'SUCCESS' | 'FAILURE' | 'DENIED' | string;

/**
 * Who the row is attributed to; defaults to the authenticated `req.user`.
 * `id: null` is a platform operator, who has no user row in the tenant.
 */
export interface ActivityActor {
    id: string | null;
    name?: string | null;
    companyId: string;
}

const SENSITIVE_KEY = /^(?:password|.*password|token|.*token|authorization|cookie|secret|.*secret|api[-_]?key|descriptionbody|prompt|completion|recoverycode|privatekey|.*tax[-_]?id)$/i;

type JsonCompatible = Prisma.InputJsonValue;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sanitizeJson(value: unknown, depth = 0): JsonCompatible | undefined {
    if (depth > 8 || value === undefined) return undefined;
    if (value === null) return null as unknown as JsonCompatible;
    if (typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
    if (value instanceof Date) return value.toISOString();

    if (Array.isArray(value)) {
        return value
            .map((item) => sanitizeJson(item, depth + 1))
            .filter((item): item is JsonCompatible => item !== undefined);
    }

    if (isRecord(value)) {
        const result: Record<string, JsonCompatible> = {};
        for (const [key, item] of Object.entries(value)) {
            if (SENSITIVE_KEY.test(key)) continue;
            const sanitized = sanitizeJson(item, depth + 1);
            if (sanitized !== undefined) result[key] = sanitized;
        }
        return result;
    }

    return undefined;
}

export function redactSafeMetadata(value: unknown): JsonCompatible | undefined {
    return sanitizeJson(value);
}

function sanitizeLabel(value: string | null | undefined): string | null | undefined {
    if (value === null || value === undefined) return value;
    const label = Array.from(value)
        .filter((character) => {
            const code = character.charCodeAt(0);
            return code > 0x1f && code !== 0x7f;
        })
        .join('')
        .trim();
    return label ? label.slice(0, 200) : null;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Ids can come from a path parameter or a response body: keep only plausible ids, never free text. */
function boundedId(value: string | null | undefined): string | null {
    return typeof value === 'string' && value.length > 0 && value.length <= 64 ? value : null;
}

function normalizeContext(context: ActivityContext): ActivityContext {
    const eventCode = normalizeActivityEventCode(context.eventCode);
    const definition = ACTIVITY_EVENT_REGISTRY[eventCode];

    return {
        eventCode,
        category: context.category || definition.category,
        entityType: context.entityType || definition.entityType,
        entityId: boundedId(context.entityId),
        entityLabel: sanitizeLabel(context.entityLabel),
        // Facilities are UUID rows; anything else would point the row at nothing (or at a guess).
        facilityId: typeof context.facilityId === 'string' && UUID_PATTERN.test(context.facilityId) ? context.facilityId : null,
        safeMetadata: redactSafeMetadata(context.safeMetadata),
    };
}

export function setActivityContext(req: Request, context: ActivityContext): void {
    req.activityContext = normalizeContext(context);
}

export function getActivityContext(req: Request): ActivityContext | undefined {
    return req.activityContext;
}

function defaultActivityContext(): ActivityContext {
    return normalizeContext({
        eventCode: 'GENERIC_MUTATION',
        category: 'SYSTEM',
        entityType: 'Mutation',
        safeMetadata: {},
    });
}

function actionForEvent(eventCode: ActivityEventCode, method: string): LogAction {
    if (eventCode === 'GENERIC_MUTATION') {
        if (method === 'POST') return LogAction.CREATE;
        if (method === 'DELETE') return LogAction.DELETE;
    }
    if (eventCode === 'USER_LOGIN') return LogAction.LOGIN;
    if (eventCode === 'USER_LOGOUT') return LogAction.LOGOUT;
    if (eventCode === 'DOCUMENT_UPLOADED') return LogAction.UPLOAD;
    if (eventCode === 'DATA_EXPORTED') return LogAction.DOWNLOAD;
    if (eventCode.endsWith('_APPROVED')) return LogAction.APPROVE;
    if (eventCode.endsWith('_DELETED')) return LogAction.DELETE;
    if (eventCode.endsWith('_CREATED')) return LogAction.CREATE;
    return LogAction.UPDATE;
}

function requestIp(req: Request): string | undefined {
    const forwarded = req.headers['x-forwarded-for'];
    if (forwarded) {
        const first = Array.isArray(forwarded) ? forwarded[0] : forwarded.split(',')[0];
        return first.trim();
    }
    return req.ip || req.socket?.remoteAddress;
}

function activityDescription(context: ActivityContext): string {
    return context.entityLabel
        ? `${context.eventCode} (${context.entityLabel})`
        : context.eventCode;
}

/** The activity row for this request and actor, from its activity context; throws only on a broken context. */
export function buildActivityEventData(
    req: Request,
    outcome: ActivityOutcome,
    actor: ActivityActor,
): Prisma.ActivityLogUncheckedCreateInput {
    const context = normalizeContext(req.activityContext ?? defaultActivityContext());
    const eventCode = normalizeActivityEventCode(context.eventCode);
    const definition = ACTIVITY_EVENT_REGISTRY[eventCode];
    const metadata = redactSafeMetadata({
        ...(isRecord(context.safeMetadata) ? context.safeMetadata : {}),
        debug: {
            method: req.method,
            route: `${req.baseUrl || ''}${req.path || ''}`,
        },
        isGodSession: req.isGodSession || false,
        godAdminId: req.godAdminId,
    });

    return {
        userId: actor.id,
        userNameSnapshot: actor.name ?? null,
        action: actionForEvent(eventCode, req.method),
        entityType: context.entityType || definition.entityType,
        entityId: context.entityId || null,
        description: activityDescription({ ...context, eventCode }),
        metadata,
        companyId: actor.companyId,
        // A platform operator (no user row) is not one of the tenant's people; their address stays out of its log.
        ipAddress: actor.id === null ? null : requestIp(req),
        eventCode,
        category: context.category || definition.category,
        entityLabel: context.entityLabel || null,
        facilityId: context.facilityId || null,
        requestId: req.requestId,
        outcome,
    };
}

export async function writeActivityEvent(
    req: Request,
    outcome: ActivityOutcome = 'SUCCESS',
    actor: ActivityActor | undefined = req.user,
): Promise<void> {
    if (!actor) return;

    let data: Prisma.ActivityLogUncheckedCreateInput | undefined;
    // Callers fire and forget (`void`), so nothing here may reject: building the row is inside the try too.
    try {
        data = buildActivityEventData(req, outcome, actor);
        await prisma.activityLog.create({ data });
    } catch (error) {
        // Written off the response path, so nobody else sees the failure. Ids only:
        // names, labels, the IP and the database error text (which can echo the row) stay out of logs.
        logger.error('Activity event write failed', {
            errorName: error instanceof Error ? error.name : 'unknown',
            errorCode: isRecord(error) && typeof error.code === 'string' ? error.code : undefined,
            activityEvent: data && {
                eventCode: data.eventCode,
                outcome: data.outcome,
                userId: data.userId,
                companyId: data.companyId,
                entityType: data.entityType,
                entityId: data.entityId,
                facilityId: data.facilityId,
                requestId: data.requestId,
            },
        });
    }
}
