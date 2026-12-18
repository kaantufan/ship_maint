import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { redactSafeMetadata } from './activityEventService';
import { AdminActivityEvent, AdminActivityPage } from '../types/adminActivity';

export interface AdminActivityFilters {
    companyId?: string;
    userId?: string;
    facilityId?: string;
    eventCode?: string;
    category?: string;
    startDate?: Date;
    endDate?: Date;
    cursor?: string;
    pageSize?: number;
}

interface Cursor { createdAt: string; id: string }

function decodeCursor(value?: string): Cursor | null {
    if (!value) return null;
    try {
        const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Partial<Cursor>;
        if (typeof parsed.createdAt !== 'string' || typeof parsed.id !== 'string') return null;
        const date = new Date(parsed.createdAt);
        return Number.isNaN(date.getTime()) ? null : { createdAt: date.toISOString(), id: parsed.id };
    } catch {
        return null;
    }
}

export function encodeActivityCursor(cursor: Cursor): string {
    return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function safeVariables(metadata: Prisma.JsonValue | null, privileged: boolean): Record<string, string | number | boolean | null> {
    if (!privileged || !metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return {};
    const redacted = redactSafeMetadata(metadata);
    if (!redacted || typeof redacted !== 'object' || Array.isArray(redacted)) return {};
    const variables: Record<string, string | number | boolean | null> = {};
    for (const [key, value] of Object.entries(redacted)) {
        if (key !== 'debug' && (value === null || ['string', 'number', 'boolean'].includes(typeof value))) {
            variables[key] = value as string | number | boolean | null;
        }
    }
    return variables;
}

export async function listAdminActivity(filters: AdminActivityFilters, options?: { privileged?: boolean }): Promise<AdminActivityPage> {
    const pageSize = Math.max(1, Math.min(100, Number(filters.pageSize) || 50));
    const cursor = decodeCursor(filters.cursor);
    if (filters.cursor && !cursor) throw new Error('INVALID_CURSOR');

    const where: Prisma.ActivityLogWhereInput = {
        ...(filters.companyId ? { companyId: filters.companyId } : {}),
        ...(filters.userId ? { userId: filters.userId } : {}),
        ...(filters.facilityId ? { facilityId: filters.facilityId } : {}),
        ...(filters.eventCode ? { eventCode: filters.eventCode } : {}),
        ...(filters.category ? { category: filters.category } : {}),
        ...((filters.startDate || filters.endDate) ? { createdAt: { ...(filters.startDate ? { gte: filters.startDate } : {}), ...(filters.endDate ? { lte: filters.endDate } : {}) } } : {}),
        ...(cursor ? { OR: [{ createdAt: { lt: new Date(cursor.createdAt) } }, { createdAt: new Date(cursor.createdAt), id: { lt: cursor.id } }] } : {}),
    };

    const rows = await prisma.activityLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: pageSize + 1,
        select: {
            id: true, eventCode: true, category: true, createdAt: true, outcome: true,
            userId: true, userNameSnapshot: true, entityType: true, entityId: true, entityLabel: true,
            metadata: true,
            user: { select: { name: true, role: true } },
            company: { select: { id: true, name: true } },
            facilityId: true,
        },
    });
    const hasMore = rows.length > pageSize;
    const pageRows = hasMore ? rows.slice(0, pageSize) : rows;
    const facilityIds = [...new Set(pageRows.map((row) => row.facilityId).filter((id): id is string => Boolean(id)))];
    // A row's facility name is only ever its own tenant's facility.
    const facilities = facilityIds.length ? await prisma.facility.findMany({ where: { id: { in: facilityIds } }, select: { id: true, name: true, companyId: true } }) : [];
    const facilityMap = new Map(facilities.map((facility) => [`${facility.companyId}:${facility.id}`, { id: facility.id, name: facility.name }]));
    const privileged = options?.privileged !== false;

    const items: AdminActivityEvent[] = pageRows.map((row) => ({
        id: row.id,
        eventCode: privileged ? (row.eventCode || 'GENERIC_MUTATION') : 'GENERIC_MUTATION',
        category: row.category || 'SYSTEM',
        occurredAt: row.createdAt.toISOString(),
        outcome: row.outcome === 'FAILURE' ? 'FAILURE' : 'SUCCESS',
        actor: { id: row.userId, name: row.userNameSnapshot || row.user?.name || 'A user', role: row.user?.role || null },
        company: row.company,
        facility: row.facilityId ? facilityMap.get(`${row.company.id}:${row.facilityId}`) || null : null,
        entity: { type: row.entityType, id: row.entityId, label: row.entityLabel },
        variables: safeVariables(row.metadata, privileged),
    }));
    const last = pageRows.at(-1);
    return { items, nextCursor: hasMore && last ? encodeActivityCursor({ createdAt: last.createdAt.toISOString(), id: last.id }) : null };
}
