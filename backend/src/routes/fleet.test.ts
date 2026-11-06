import express from 'express';
import type { AddressInfo } from 'node:net';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const COMPANY_ID = 'company-a';
const FACILITY_A = 'facility-a';
const FACILITY_B = 'facility-b';

const mocks = vi.hoisted(() => {
    const cacheStore = new Map<string, unknown>();
    const featureGate = vi.fn((
        _feature: string,
        req: any,
        res: any,
        next: () => void,
    ) => {
        if (!req.facility) {
            res.status(400).json({
                error: {
                    code: 'NO_FACILITY_CONTEXT',
                    message: 'Facility context is required for this endpoint.',
                },
            });
            return;
        }
        next();
    });
    const db = {
        facility: {
            count: vi.fn(),
            findMany: vi.fn(),
        },
        system: {
            count: vi.fn(),
            findMany: vi.fn(),
        },
        part: {
            count: vi.fn(),
            findMany: vi.fn(),
        },
        certificate: {
            count: vi.fn(),
            findMany: vi.fn(),
        },
        survey: {
            count: vi.fn(),
            findMany: vi.fn(),
        },
        workOrder: {
            count: vi.fn(),
        },
        maintenanceRecord: {
            count: vi.fn(),
        },
    };

    return {
        cacheStore,
        db,
        getTenantPrisma: vi.fn(() => db),
        globalFacilityAssignments: vi.fn(),
        authenticate: vi.fn((req: any, _res: unknown, next: () => void) => {
            req.user ??= { id: 'http-user', companyId: 'company-a', role: 'ADMIN' };
            next();
        }),
        facilityResolver: vi.fn((req: any, _res: unknown, next: () => void) => {
            const facilityId = req.headers?.['x-facility-id'];
            if (typeof facilityId === 'string') {
                req.facility = {
                    id: facilityId,
                    name: 'Facility A',
                    sector: 'MARITIME',
                    companyId: 'company-a',
                    isActive: true,
                    slaEnabled: false,
                };
            }
            next();
        }),
        checkFacilityFeature: vi.fn((feature: string) => (
            req: any,
            res: any,
            next: () => void,
        ) => featureGate(feature, req, res, next)),
        featureGate,
        cacheGet: vi.fn((key: string) => cacheStore.get(key)),
        cacheSet: vi.fn((key: string, data: unknown) => cacheStore.set(key, data)),
        cacheKey: vi.fn((companyId: string, ...parts: string[]) =>
            `tenant:${companyId}:${parts.join(':')}`),
        logger: { error: vi.fn() },
    };
});

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mocks.getTenantPrisma,
}));

vi.mock('../config/database', () => ({
    prisma: {
        facilityAssignment: { findMany: mocks.globalFacilityAssignments },
        errorTrackingLog: { create: vi.fn() },
        $queryRaw: vi.fn(),
    },
}));

vi.mock('../middleware', async (importOriginal) => ({
    ...await importOriginal<typeof import('../middleware')>(),
    authenticate: mocks.authenticate,
    facilityResolver: mocks.facilityResolver,
    checkFacilityFeature: mocks.checkFacilityFeature,
}));

vi.mock('../config/cache', () => ({
    default: {
        get: mocks.cacheGet,
        set: mocks.cacheSet,
        clear: vi.fn(),
        invalidate: vi.fn(),
        invalidateTenant: vi.fn(),
    },
    cache: {
        get: mocks.cacheGet,
        set: mocks.cacheSet,
        clear: vi.fn(),
        invalidate: vi.fn(),
        invalidateTenant: vi.fn(),
    },
    cacheKey: mocks.cacheKey,
}));

vi.mock('../config/logger', () => ({
    default: {
        ...mocks.logger,
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
    },
}));

import fleetRouter from './fleet';
import apiRouter from './index';

function getHandler(path: string): Function {
    const layer = (fleetRouter as any).stack.find((candidate: any) =>
        candidate.route?.path === path && candidate.route?.methods.get);
    if (!layer) throw new Error(`Missing GET ${path}`);
    return layer.route.stack[layer.route.stack.length - 1].handle;
}

function request(
    facilityId: string | null = FACILITY_A,
    role = 'ADMIN',
    userId = 'admin-a',
): any {
    return {
        user: { id: userId, companyId: COMPANY_ID, role },
        facility: facilityId ? { id: facilityId } : undefined,
        headers: facilityId ? { 'x-facility-id': facilityId } : {},
        params: {},
        query: {},
        body: {},
    };
}

function response(): any {
    return {
        statusCode: 200,
        body: undefined,
        status(code: number) {
            this.statusCode = code;
            return this;
        },
        json(body: unknown) {
            this.body = body;
            return this;
        },
    };
}

async function fetchMountedFleetOverview(facilityId?: string) {
    const app = express();
    app.use(apiRouter);
    const server = app.listen(0);
    await new Promise<void>((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
    });

    try {
        const { port } = server.address() as AddressInfo;
        const headers = facilityId ? { 'X-Facility-ID': facilityId } : undefined;
        const mountedResponse = await fetch(
            `http://127.0.0.1:${port}/v1/fleet/overview`,
            { headers },
        );
        return {
            status: mountedResponse.status,
            body: await mountedResponse.json() as any,
        };
    } finally {
        await new Promise<void>((resolve, reject) => {
            server.close((error) => error ? reject(error) : resolve());
        });
    }
}

function selectedFacilityFromWhere(where: any): string | undefined {
    if (typeof where?.id === 'string') return where.id;
    if (Array.isArray(where?.id?.in)) return where.id.in[0];
    return undefined;
}

function facilityFixture(facilityId: string) {
    return {
        id: facilityId,
        name: facilityId === FACILITY_A ? 'Facility A' : 'Facility B',
        identifier: facilityId.toUpperCase(),
        facilityType: { name: 'Vessel' },
        isActive: true,
        systems: [{ id: facilityId === FACILITY_A ? 'system-a' : 'system-b' }],
        _count: { systems: 1, certificates: 0, surveys: 0, workOrders: 0 },
    };
}

function expectEveryCallScopedTo(mock: ReturnType<typeof vi.fn>, facilityId: string): void {
    expect(mock).toHaveBeenCalled();
    for (const [args] of mock.mock.calls) {
        expect(JSON.stringify(args?.where)).toContain(facilityId);
    }
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.cacheStore.clear();

    mocks.getTenantPrisma.mockReturnValue(mocks.db);
    mocks.globalFacilityAssignments.mockImplementation(async ({ where }: any) => [{
        facilityId: where.userId.includes('b') ? FACILITY_B : FACILITY_A,
    }]);

    mocks.db.facility.count.mockImplementation(async ({ where }: any) => {
        const facilityId = selectedFacilityFromWhere(where);
        if (facilityId === FACILITY_A) return 101;
        if (facilityId === FACILITY_B) return 202;
        return 999;
    });
    mocks.db.facility.findMany.mockImplementation(async ({ where }: any) => [
        facilityFixture(selectedFacilityFromWhere(where) ?? FACILITY_B),
    ]);
    mocks.db.system.count.mockResolvedValue(1);
    mocks.db.system.findMany.mockResolvedValue([{ id: 'system-a' }]);
    mocks.db.part.count.mockResolvedValue(0);
    mocks.db.part.findMany.mockResolvedValue([]);
    mocks.db.certificate.count.mockResolvedValue(0);
    mocks.db.certificate.findMany.mockResolvedValue([]);
    mocks.db.survey.count.mockResolvedValue(0);
    mocks.db.survey.findMany.mockResolvedValue([]);
    mocks.db.workOrder.count.mockResolvedValue(0);
    mocks.db.maintenanceRecord.count.mockResolvedValue(0);
});

describe('fleet selected-facility isolation', () => {
    it('rejects missing facility context in the real mounted chain before feature, handler or cache', async () => {
        const mountedResponse = await fetchMountedFleetOverview();

        expect(mountedResponse.status).toBe(400);
        expect(mountedResponse.body).toEqual({
            error: {
                code: 'FACILITY_CONTEXT_REQUIRED',
                message: expect.any(String),
            },
        });
        expect(mocks.authenticate).toHaveBeenCalledOnce();
        expect(mocks.facilityResolver).toHaveBeenCalledOnce();
        expect(mocks.featureGate).not.toHaveBeenCalled();
        expect(mocks.cacheGet).not.toHaveBeenCalled();
        expect(mocks.getTenantPrisma).not.toHaveBeenCalled();
    });

    it('runs the FLEET feature gate before handler/cache for a selected facility in the mounted chain', async () => {
        const mountedResponse = await fetchMountedFleetOverview(FACILITY_A);

        expect(mountedResponse.status).toBe(200);
        expect(mountedResponse.body.data.totalFacilities).toBe(101);
        expect(mocks.authenticate).toHaveBeenCalledTimes(2);
        expect(mocks.featureGate).toHaveBeenCalledWith(
            'FLEET',
            expect.objectContaining({ facility: expect.objectContaining({ id: FACILITY_A }) }),
            expect.anything(),
            expect.any(Function),
        );
        expect(mocks.facilityResolver.mock.invocationCallOrder[0])
            .toBeLessThan(mocks.featureGate.mock.invocationCallOrder[0]);
        expect(mocks.featureGate.mock.invocationCallOrder[0])
            .toBeLessThan(mocks.cacheGet.mock.invocationCallOrder[0]);
        expect(mocks.getTenantPrisma).toHaveBeenCalledWith(COMPANY_ID);
    });

    it('rejects REQUESTER in the mounted chain before facility resolution or cache', async () => {
        mocks.authenticate.mockImplementationOnce((req: { user?: unknown }, _res: unknown, next: () => void) => {
            req.user = { id: 'requester-a', companyId: COMPANY_ID, role: 'REQUESTER' };
            next();
        });

        const mountedResponse = await fetchMountedFleetOverview(FACILITY_A);

        expect(mountedResponse.status).toBe(403);
        expect(mocks.facilityResolver).not.toHaveBeenCalled();
        expect(mocks.cacheGet).not.toHaveBeenCalled();
        expect(mocks.getTenantPrisma).not.toHaveBeenCalled();
    });

    it('scopes every overview, health, alerts and comparison read to resolved X-Facility-ID=A', async () => {
        for (const path of ['/overview', '/health-scores', '/alerts', '/comparison']) {
            const res = response();
            await getHandler(path)(request(FACILITY_A), res);
            expect(res.statusCode).toBe(200);
        }

        expect(mocks.getTenantPrisma).toHaveBeenCalledWith(COMPANY_ID);
        expectEveryCallScopedTo(mocks.db.facility.count, FACILITY_A);
        expectEveryCallScopedTo(mocks.db.facility.findMany, FACILITY_A);
        expectEveryCallScopedTo(mocks.db.system.count, FACILITY_A);
        expectEveryCallScopedTo(mocks.db.system.findMany, FACILITY_A);
        expectEveryCallScopedTo(mocks.db.part.count, FACILITY_A);
        expectEveryCallScopedTo(mocks.db.part.findMany, FACILITY_A);
        expectEveryCallScopedTo(mocks.db.certificate.count, FACILITY_A);
        expectEveryCallScopedTo(mocks.db.certificate.findMany, FACILITY_A);
        expectEveryCallScopedTo(mocks.db.survey.count, FACILITY_A);
        expectEveryCallScopedTo(mocks.db.survey.findMany, FACILITY_A);
        expectEveryCallScopedTo(mocks.db.workOrder.count, FACILITY_A);
        expectEveryCallScopedTo(mocks.db.maintenanceRecord.count, FACILITY_A);

        expect(mocks.cacheKey).toHaveBeenCalledWith(
            COMPANY_ID, 'fleet', 'v1', 'overview', FACILITY_A,
        );
        expect(mocks.cacheKey).toHaveBeenCalledWith(
            COMPANY_ID, 'fleet', 'v1', 'health-scores', FACILITY_A,
        );
        expect(mocks.cacheKey).toHaveBeenCalledWith(
            COMPANY_ID, 'fleet', 'v1', 'comparison', FACILITY_A,
        );
    });

    it.each([
        {
            order: 'admin -> technician',
            first: { facilityId: FACILITY_A, role: 'ADMIN', userId: 'admin-a', total: 101 },
            second: { facilityId: FACILITY_B, role: 'TECHNICIAN', userId: 'technician-b', total: 202 },
        },
        {
            order: 'technician -> admin',
            first: { facilityId: FACILITY_A, role: 'TECHNICIAN', userId: 'technician-a', total: 101 },
            second: { facilityId: FACILITY_B, role: 'ADMIN', userId: 'admin-b', total: 202 },
        },
    ])('keeps overview cache facility-local in $order order', async ({ first, second }) => {
        const firstResponse = response();
        await getHandler('/overview')(
            request(first.facilityId, first.role, first.userId),
            firstResponse,
        );

        const secondResponse = response();
        await getHandler('/overview')(
            request(second.facilityId, second.role, second.userId),
            secondResponse,
        );

        expect(firstResponse.body.data.totalFacilities).toBe(first.total);
        expect(secondResponse.body.data.totalFacilities).toBe(second.total);
        expect(mocks.cacheKey).toHaveBeenCalledWith(
            COMPANY_ID, 'fleet', 'v1', 'overview', first.facilityId,
        );
        expect(mocks.cacheKey).toHaveBeenCalledWith(
            COMPANY_ID, 'fleet', 'v1', 'overview', second.facilityId,
        );
        expect(mocks.globalFacilityAssignments).not.toHaveBeenCalled();
    });

    it('ranks critical alerts ahead of older high-severity alerts', async () => {
        const day = 24 * 60 * 60 * 1000;
        mocks.db.part.findMany.mockResolvedValue([{
            id: 'part-a', name: 'Pump', criticality: 'MEDIUM',
            nextMaintenanceDate: new Date(Date.now() - 20 * day),
            system: { name: 'Cooling', facility: { id: FACILITY_A, name: 'Facility A' } },
        }]);
        mocks.db.certificate.findMany.mockResolvedValue([{
            id: 'cert-a', name: 'Class certificate', category: 'CLASS',
            expiryDate: new Date(Date.now() - 1 * day),
            facility: { id: FACILITY_A, name: 'Facility A' },
        }]);
        const res = response();

        await getHandler('/alerts')(request(FACILITY_A), res);

        expect(res.statusCode).toBe(200);
        expect(res.body.data.map((alert: { severity: string }) => alert.severity)).toEqual(['critical', 'high']);
    });

    it.each(['/overview', '/health-scores', '/alerts', '/comparison'])(
        'rejects GET %s without resolved facility context before database or cache access',
        async (path) => {
            const res = response();
            await getHandler(path)(request(null), res);

            expect(res.statusCode).toBe(400);
            expect(res.body).toEqual({
                error: {
                    code: 'FACILITY_CONTEXT_REQUIRED',
                    message: expect.any(String),
                },
            });
            expect(mocks.getTenantPrisma).not.toHaveBeenCalled();
            expect(mocks.cacheGet).not.toHaveBeenCalled();
        },
    );

    it.each([
        {
            path: '/overview',
            fail: () => mocks.db.facility.count.mockRejectedValueOnce(new Error('boom')),
            code: 'FLEET_OVERVIEW_ERROR',
        },
        {
            path: '/health-scores',
            fail: () => mocks.db.facility.findMany.mockRejectedValueOnce(new Error('boom')),
            code: 'FLEET_HEALTH_SCORES_ERROR',
        },
        {
            path: '/alerts',
            fail: () => mocks.db.part.findMany.mockRejectedValueOnce(new Error('boom')),
            code: 'FLEET_ALERTS_ERROR',
        },
        {
            path: '/comparison',
            fail: () => mocks.db.facility.findMany.mockRejectedValueOnce(new Error('boom')),
            code: 'FLEET_COMPARISON_ERROR',
        },
    ])('returns the standard error envelope for GET $path failures', async ({ path, fail, code }) => {
        fail();
        const res = response();

        await getHandler(path)(request(FACILITY_A), res);

        expect(res.statusCode).toBe(500);
        expect(res.body).toEqual({
            error: {
                code,
                message: expect.any(String),
            },
        });
    });
});
