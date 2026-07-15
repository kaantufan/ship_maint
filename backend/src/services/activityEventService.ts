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

const SENSITIVE_KEY = /^(?:password|.*password|token|.*token|authorization|cookie|secret|.*secret|api[-_]?key|descriptionbody|prompt|completion|recoverycode|privatekey)$/i;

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

function normalizeContext(context: ActivityContext): ActivityContext {
    const eventCode = normalizeActivityEventCode(context.eventCode);
    const definition = ACTIVITY_EVENT_REGISTRY[eventCode];

    return {
        eventCode,
        category: context.category || definition.category,
        entityType: context.entityType || definition.entityType,
        entityId: context.entityId || null,
        entityLabel: sanitizeLabel(context.entityLabel),
        facilityId: context.facilityId || null,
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

export async function writeActivityEvent(req: Request, outcome: ActivityOutcome = 'SUCCESS'): Promise<void> {
    if (!req.user) return;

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

    try {
        await prisma.activityLog.create({
            data: {
                userId: req.user.id,
                userNameSnapshot: req.user.name,
                action: actionForEvent(eventCode, req.method),
                entityType: context.entityType || definition.entityType,
                entityId: context.entityId || null,
                description: activityDescription({ ...context, eventCode }),
                metadata,
                companyId: req.user.companyId,
                ipAddress: requestIp(req),
                eventCode,
                category: context.category || definition.category,
                entityLabel: context.entityLabel || null,
                facilityId: context.facilityId || null,
                requestId: req.requestId,
                outcome,
            },
        });
    } catch (error) {
        logger.error('Activity event write failed', { error });
    }
}
