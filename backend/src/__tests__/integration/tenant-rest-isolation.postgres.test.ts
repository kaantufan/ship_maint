import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient, UserRole, UserStatus } from '@prisma/client';
import bcrypt from 'bcryptjs';

// This suite is deliberately unable to fall back to the ordinary DATABASE_URL.
// The guarded release launcher supplies both values from one owned, disposable
// PostgreSQL runtime and an attested loopback-only backend process.
const integrationUrl = process.env.NERYTH_TENANT_REST_ISOLATION_TEST_DATABASE_URL;
const integrationBaseUrl = process.env.NERYTH_TENANT_REST_ISOLATION_TEST_BASE_URL;
const turnstileToken = process.env.NERYTH_TENANT_REST_ISOLATION_TURNSTILE_TOKEN;
const disposableRuntimeGuard = process.env.NERYTH_TENANT_REST_ISOLATION_DISPOSABLE_GUARD;

function assertLoopbackOptIn(): void {
    if (!integrationUrl && !integrationBaseUrl && !disposableRuntimeGuard) return;
    if (!integrationUrl || !integrationBaseUrl) {
        throw new Error('Tenant REST isolation requires both its dedicated database URL and backend base URL');
    }
    if (disposableRuntimeGuard !== 'NERYTH_DISPOSABLE_RELEASE') {
        throw new Error('Tenant REST isolation requires the guarded disposable-runtime sentinel');
    }
    if (process.env.NODE_ENV !== 'test') {
        throw new Error('Tenant REST isolation may run only with NODE_ENV=test');
    }

    const database = new URL(integrationUrl);
    const backend = new URL(integrationBaseUrl);
    const loopbackHosts = new Set(['127.0.0.1', 'localhost', '::1']);
    if (!loopbackHosts.has(database.hostname) || !loopbackHosts.has(backend.hostname)) {
        throw new Error('Tenant REST isolation requires loopback-only disposable dependencies');
    }
    if (backend.protocol !== 'http:' || backend.pathname !== '/') {
        throw new Error('Tenant REST isolation backend URL must be a loopback HTTP origin');
    }
}

assertLoopbackOptIn();
const integrationDescribe = integrationUrl && integrationBaseUrl ? describe : describe.skip;

type JsonRecord = Record<string, unknown>;

function isJsonRecord(value: unknown): value is JsonRecord {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface AuthenticatedSession {
    accessToken: string;
    cookie: string;
    csrfToken: string;
}

interface SeededWorkOrder {
    id: string;
    title: string;
    companyId: string;
    facilityId: string | null;
    version: number;
    deletedAt: Date | null;
    updatedAt: Date;
}

integrationDescribe('tenant/facility hostile REST isolation against disposable PostgreSQL (opt-in)', () => {
    const owner = new PrismaClient({
        datasources: {
            db: {
                url: integrationUrl ?? 'postgresql://unused:unused@127.0.0.1:1/unused',
            },
        },
    });
    const suffix = randomUUID().replace(/-/g, '');
    const password = 'Neryth-Rest-Hostile-42!';
    const companyAId = randomUUID();
    const companyBId = randomUUID();
    const facilityA1Id = randomUUID();
    const facilityA2Id = randomUUID();
    const facilityB1Id = randomUUID();
    const adminAId = randomUUID();
    const technicianAId = randomUUID();
    const adminBId = randomUUID();
    const technicianRankId = randomUUID();
    const workOrderA1Id = randomUUID();
    const workOrderA2Id = randomUUID();
    const workOrderB1Id = randomUUID();
    const companyASubdomain = `rest-a-${suffix}`;
    const companyBSubdomain = `rest-b-${suffix}`;
    const adminAEmail = `rest-admin-a-${suffix}@example.test`;
    const technicianAEmail = `rest-tech-a-${suffix}@example.test`;
    const adminBEmail = `rest-admin-b-${suffix}@example.test`;
    const a2SecretTitle = `A2 restricted work order ${suffix}`;
    const tenantBSecretTitle = `Tenant B restricted work order ${suffix}`;
    let adminASession: AuthenticatedSession;
    let technicianASession: AuthenticatedSession;

    const workOrderSnapshotSelect = {
        id: true,
        title: true,
        companyId: true,
        facilityId: true,
        version: true,
        deletedAt: true,
        updatedAt: true,
    } as const;

    async function readJson(response: Response): Promise<JsonRecord> {
        const body = await response.text();
        try {
            const parsed: unknown = JSON.parse(body);
            if (!isJsonRecord(parsed)) throw new Error('JSON response was not an object');
            return parsed;
        } catch {
            throw new Error(`Expected JSON from ${response.url}, received status ${response.status}`);
        }
    }

    async function login(identifier: string, organization: string): Promise<AuthenticatedSession> {
        const response = await fetch(`${integrationBaseUrl}/api/v1/auth/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                identifier,
                password,
                organization,
                ...(turnstileToken ? { turnstileToken } : {}),
            }),
        });
        const payload = await readJson(response);
        expect(response.status, JSON.stringify(payload)).toBe(200);
        expect(payload).toMatchObject({
            success: true,
            data: { accessToken: expect.any(String) },
        });
        if (!isJsonRecord(payload.data) || typeof payload.data.accessToken !== 'string') {
            throw new Error('Login response did not contain an access token');
        }

        const setCookies = response.headers.getSetCookie();
        const csrfCookie = setCookies.find((cookie) => cookie.startsWith('csrf-token='));
        expect(csrfCookie).toBeDefined();
        return {
            accessToken: payload.data.accessToken,
            cookie: setCookies.map((cookie) => cookie.split(';', 1)[0]).join('; '),
            csrfToken: decodeURIComponent(csrfCookie!.split(';', 1)[0].slice('csrf-token='.length)),
        };
    }

    async function apiRequest(
        session: AuthenticatedSession,
        method: 'GET' | 'PUT' | 'DELETE',
        path: string,
        body?: JsonRecord,
    ): Promise<{ response: Response; payload: JsonRecord }> {
        const response = await fetch(`${integrationBaseUrl}/api/v1${path}`, {
            method,
            headers: {
                authorization: `Bearer ${session.accessToken}`,
                cookie: session.cookie,
                ...(method === 'GET' ? {} : { 'x-csrf-token': session.csrfToken }),
                ...(body ? { 'content-type': 'application/json' } : {}),
            },
            ...(body ? { body: JSON.stringify(body) } : {}),
        });
        return { response, payload: await readJson(response) };
    }

    function expectGenericDenial(
        response: Response,
        payload: JsonRecord,
        forbiddenValues: string[],
    ): void {
        expect([403, 404]).toContain(response.status);
        expect(payload).toEqual({
            error: {
                code: expect.any(String),
                message: expect.any(String),
            },
        });
        const serialized = JSON.stringify(payload);
        for (const value of forbiddenValues) expect(serialized).not.toContain(value);
    }

    function responseRowIds(payload: JsonRecord): string[] {
        expect(payload.data).toEqual(expect.any(Array));
        if (!Array.isArray(payload.data)) throw new Error('List response data was not an array');
        return payload.data.map((row) => {
            if (!isJsonRecord(row) || typeof row.id !== 'string') {
                throw new Error('List response contained a row without an id');
            }
            return row.id;
        });
    }

    async function expectHostileMutationsDenied(
        session: AuthenticatedSession,
        target: SeededWorkOrder,
        forbiddenValues: string[],
    ): Promise<void> {
        const hostileTitle = `hostile-overwrite-${suffix}`;
        const read = await apiRequest(session, 'GET', `/work-orders/${target.id}`);
        expectGenericDenial(read.response, read.payload, forbiddenValues);

        const update = await apiRequest(session, 'PUT', `/work-orders/${target.id}`, {
            title: hostileTitle,
            version: target.version,
        });
        expectGenericDenial(update.response, update.payload, forbiddenValues);

        const deletion = await apiRequest(session, 'DELETE', `/work-orders/${target.id}`);
        expectGenericDenial(deletion.response, deletion.payload, forbiddenValues);

        expect(await owner.workOrder.findUniqueOrThrow({
            where: { id: target.id },
            select: workOrderSnapshotSelect,
        })).toEqual(target);
    }

    beforeAll(async () => {
        await owner.$connect();
        const passwordHash = await bcrypt.hash(password, 8);
        await owner.$transaction(async (tx) => {
            await tx.company.createMany({
                data: [
                    { id: companyAId, name: `REST tenant A ${suffix}`, subdomain: companyASubdomain },
                    { id: companyBId, name: `REST tenant B ${suffix}`, subdomain: companyBSubdomain },
                ],
            });
            await tx.facility.createMany({
                data: [
                    { id: facilityA1Id, companyId: companyAId, name: `Assigned A1 ${suffix}` },
                    { id: facilityA2Id, companyId: companyAId, name: `Restricted A2 ${suffix}` },
                    { id: facilityB1Id, companyId: companyBId, name: `Foreign B1 ${suffix}` },
                ],
            });
            await tx.rank.create({
                data: {
                    id: technicianRankId,
                    companyId: companyAId,
                    name: `REST technician ${suffix}`,
                    permissions: ['WORK_ORDER_CREATE', 'WORK_ORDER_MANAGE'],
                },
            });
            await tx.user.createMany({
                data: [
                    {
                        id: adminAId,
                        companyId: companyAId,
                        email: adminAEmail,
                        passwordHash,
                        name: 'REST tenant A admin',
                        role: UserRole.ADMIN,
                        status: UserStatus.APPROVED,
                        emailVerified: true,
                    },
                    {
                        id: technicianAId,
                        companyId: companyAId,
                        email: technicianAEmail,
                        passwordHash,
                        name: 'REST tenant A technician',
                        role: UserRole.TECHNICIAN,
                        rankId: technicianRankId,
                        status: UserStatus.APPROVED,
                        emailVerified: true,
                    },
                    {
                        id: adminBId,
                        companyId: companyBId,
                        email: adminBEmail,
                        passwordHash,
                        name: 'REST tenant B admin',
                        role: UserRole.ADMIN,
                        status: UserStatus.APPROVED,
                        emailVerified: true,
                    },
                ],
            });
            await tx.facilityAssignment.create({
                data: {
                    companyId: companyAId,
                    userId: technicianAId,
                    facilityId: facilityA1Id,
                },
            });
            await tx.workOrder.createMany({
                data: [
                    {
                        id: workOrderA1Id,
                        companyId: companyAId,
                        facilityId: facilityA1Id,
                        assignedToId: technicianAId,
                        createdById: adminAId,
                        workOrderNumber: `WO-A1-${suffix}`,
                        title: `Assigned A1 work order ${suffix}`,
                        status: 'OPEN',
                    },
                    {
                        id: workOrderA2Id,
                        companyId: companyAId,
                        facilityId: facilityA2Id,
                        createdById: adminAId,
                        workOrderNumber: `WO-A2-${suffix}`,
                        title: a2SecretTitle,
                        status: 'OPEN',
                    },
                    {
                        id: workOrderB1Id,
                        companyId: companyBId,
                        facilityId: facilityB1Id,
                        createdById: adminBId,
                        workOrderNumber: `WO-B1-${suffix}`,
                        title: tenantBSecretTitle,
                        status: 'OPEN',
                    },
                ],
            });
        });

        [adminASession, technicianASession] = await Promise.all([
            login(adminAEmail, companyASubdomain),
            login(technicianAEmail, companyASubdomain),
        ]);
    }, 30_000);

    afterAll(async () => {
        try {
            await owner.$transaction(async (tx) => {
                await tx.notificationOutbox.deleteMany({
                    where: { companyId: { in: [companyAId, companyBId] } },
                });
                await tx.company.deleteMany({
                    where: { id: { in: [companyAId, companyBId] } },
                });
            });
        } finally {
            await owner.$disconnect();
        }
    });

    it('keeps tenant-B rows out of tenant-A REST lists and the tenant-scoped Prisma client', async () => {
        const list = await apiRequest(adminASession, 'GET', '/work-orders?limit=100');
        expect(list.response.status, JSON.stringify(list.payload)).toBe(200);
        const ids = responseRowIds(list.payload);
        expect(ids).toContain(workOrderA1Id);
        expect(ids).toContain(workOrderA2Id);
        expect(ids).not.toContain(workOrderB1Id);
        expect(JSON.stringify(list.payload)).not.toContain(tenantBSecretTitle);

        const { getTenantPrisma } = await import('../../config/tenantPrisma');
        const tenantA = getTenantPrisma(companyAId);
        await expect(tenantA.workOrder.findUnique({
            where: { id: workOrderB1Id },
            select: { id: true },
        })).resolves.toBeNull();
        await expect(tenantA.workOrder.count({ where: { id: workOrderB1Id } })).resolves.toBe(0);
    });

    it('returns generic denial for tenant-A read/update/delete attempts on tenant-B and preserves the row', async () => {
        const target = await owner.workOrder.findUniqueOrThrow({
            where: { id: workOrderB1Id },
            select: workOrderSnapshotSelect,
        });
        await expectHostileMutationsDenied(adminASession, target, [
            tenantBSecretTitle,
            companyBId,
            facilityB1Id,
        ]);
    });

    it('keeps unassigned A2 and tenant-B rows out of the A1 technician REST list', async () => {
        const list = await apiRequest(technicianASession, 'GET', '/work-orders?limit=100');
        expect(list.response.status, JSON.stringify(list.payload)).toBe(200);
        const ids = responseRowIds(list.payload);
        expect(ids).toContain(workOrderA1Id);
        expect(ids).not.toContain(workOrderA2Id);
        expect(ids).not.toContain(workOrderB1Id);
        expect(JSON.stringify(list.payload)).not.toContain(a2SecretTitle);
        expect(JSON.stringify(list.payload)).not.toContain(tenantBSecretTitle);
    });

    it('returns generic denial for the A1 technician read/update/delete attempts on A2 and preserves the row', async () => {
        const target = await owner.workOrder.findUniqueOrThrow({
            where: { id: workOrderA2Id },
            select: workOrderSnapshotSelect,
        });
        await expectHostileMutationsDenied(technicianASession, target, [
            a2SecretTitle,
            companyAId,
            facilityA2Id,
        ]);
    });
});
