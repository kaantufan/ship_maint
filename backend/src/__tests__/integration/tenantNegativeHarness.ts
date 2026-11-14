/** Fixtures and HTTP client for the real-Postgres tenant suites (heavy imports: load only after the gate in tenantNegativeGate.ts). */
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { SubscriptionSource, SubscriptionStatus, UserRole } from '@prisma/client';
import { prisma } from './tenantNegativeDb';

export const uuid = (): string => crypto.randomUUID();

export interface SeededTenant {
    label: string;
    companyId: string;
    subdomain: string;
    /** Marker embedded in every seeded name/title so a leak is greppable in response bodies. */
    marker: string;
    f1: string;
    f2: string;
    users: Record<'ADMIN' | 'MANAGER' | 'TECHNICIAN' | 'VIEWER' | 'REQUESTER', string>;
}

/**
 * Two facilities per tenant (F1, F2) and one user per tenant role. MANAGER, TECHNICIAN,
 * VIEWER and REQUESTER are assigned to F1 only, which is what makes F2 a cross-facility target.
 */
export async function seedTenant(label: string, runId: string): Promise<SeededTenant> {
    const companyId = uuid();
    const marker = `TN${label}${runId}`;
    const subdomain = `tn-${label.toLowerCase()}-${runId}`;
    await prisma.company.create({
        data: { id: companyId, name: `${marker} company`, subdomain, isActive: true, status: 'active', plan: 'enterprise' },
    });
    await prisma.subscription.create({
        data: {
            companyId, planCode: 'enterprise', status: SubscriptionStatus.ACTIVE, source: SubscriptionSource.ADMIN,
            trialStartedAt: null, trialEndsAt: null, readOnlyEndsAt: null, currentPeriodEnd: null,
            canceledAt: null, endedAt: null, version: 1,
        },
    });
    const f1 = uuid();
    const f2 = uuid();
    await prisma.facility.createMany({
        data: [
            { id: f1, companyId, name: `${marker} facility one`, sector: 'MARITIME', isActive: true },
            { id: f2, companyId, name: `${marker} facility two`, sector: 'MARITIME', isActive: true },
        ],
    });
    const users = {} as SeededTenant['users'];
    for (const role of ['ADMIN', 'MANAGER', 'TECHNICIAN', 'VIEWER', 'REQUESTER'] as const) {
        const id = uuid();
        users[role] = id;
        await prisma.user.create({
            data: {
                id, companyId, email: `${marker.toLowerCase()}-${role.toLowerCase()}@example.test`,
                name: `${marker} ${role}`, role: role as UserRole, passwordHash: 'fixture-only',
                status: 'APPROVED', isActive: true, emailVerified: true,
            },
        });
        if (role !== 'ADMIN') {
            await prisma.facilityAssignment.create({ data: { companyId, facilityId: f1, userId: id } });
        }
    }
    return { label, companyId, subdomain, marker, f1, f2, users };
}

/** Mint a real access token for a seeded user (authzVersion is read from the DB row). */
export async function mintToken(companyId: string, userId: string): Promise<string> {
    // Lazy: these modules need JWT_SECRET/DATABASE_URL at import time.
    const { config } = await import('../../config');
    const { getTenantPrisma } = await import('../../config/tenantPrisma');
    const { _clearUserCacheForTesting } = await import('../../middleware/auth');
    const { buildUserAuthorizationVersion, USER_AUTHORIZATION_STATE_SELECT } = await import('../../utils/userAuthorizationVersion');
    const state = await getTenantPrisma(companyId).user.findFirst({
        where: { id: userId }, select: USER_AUTHORIZATION_STATE_SELECT,
    });
    if (!state) throw new Error(`seeded user ${userId} missing`);
    _clearUserCacheForTesting();
    return jwt.sign(
        {
            userId, email: state.email, role: state.role, companyId, type: 'user',
            authzVersion: buildUserAuthorizationVersion(state), securityVersion: state.securityVersion,
        },
        config.jwtSecret,
        { algorithm: 'HS256', expiresIn: '1h' },
    );
}

/** The `{ data: { ... } }` envelope the tenant-negative tests read from success responses. */
export interface ApiBody { data: { id: string; facilityTypeId?: string | null } }
export interface ApiResult { status: number; body: ApiBody | null; text: string }

export function makeClient(baseUrl: string) {
    return async function call(token: string | null, method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<ApiResult> {
        const csrf = 'tn-csrf-token-0123456789abcdef0123';
        const headers: Record<string, string> = { 'content-type': 'application/json', cookie: `csrf-token=${csrf}`, 'x-csrf-token': csrf, ...extraHeaders };
        if (token) headers.authorization = `Bearer ${token}`;
        const response = await fetch(`${baseUrl}${path}`, {
            method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        const parse = (): ApiBody | null => { try { return text ? JSON.parse(text) : null; } catch { return null; } };
        return { status: response.status, body: parse(), text };
    };
}

/** Extra user for a tenant, optionally assigned to some of its facilities. */
export async function addUser(t: SeededTenant, role: UserRole, facilityIds: string[], tag = uuid().slice(0, 6)): Promise<string> {
    const id = uuid();
    await prisma.user.create({
        data: {
            id, companyId: t.companyId, email: `${t.marker.toLowerCase()}-${tag}@example.test`, name: `${t.marker} ${role} ${tag}`,
            role, passwordHash: 'fixture-only', status: 'APPROVED', isActive: true, emailVerified: true,
        },
    });
    for (const facilityId of facilityIds) {
        await prisma.facilityAssignment.create({ data: { companyId: t.companyId, facilityId, userId: id } });
    }
    return id;
}

/** Plain work order row in `facilityId` (title carries the tenant marker). */
export async function addWorkOrder(
    t: SeededTenant, facilityId: string, extra: Partial<{ assignedToId: string; title: string; id: string }> = {},
): Promise<{ id: string; title: string }> {
    const id = extra.id ?? uuid();
    const title = extra.title ?? `${t.marker} wo ${id.slice(0, 6)}`;
    await prisma.workOrder.create({
        data: {
            id, companyId: t.companyId, facilityId, workOrderNumber: `WO-${id.slice(0, 12)}`, title,
            assignedToId: extra.assignedToId ?? null, createdById: t.users.ADMIN,
        },
    });
    return { id, title };
}
