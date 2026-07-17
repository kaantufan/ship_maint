import { beforeEach, describe, expect, it, vi } from 'vitest';

const COMPANY_ID = 'company-a';
const FACILITY_A = 'facility-a';
const FACILITY_B = 'facility-b';

const mocks = vi.hoisted(() => {
    const cacheStore = new Map<string, unknown>();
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
        authenticate: vi.fn((_req: unknown, _res: unknown, next: () => void) => next()),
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
    },
}));

vi.mock('../middleware', () => ({
    authenticate: mocks.authenticate,
}));

vi.mock('../config/cache', () => ({
    default: {
        get: mocks.cacheGet,
        set: mocks.cacheSet,
    },
    cacheKey: mocks.cacheKey,
}));

vi.mock('../config/logger', () => ({ default: mocks.logger }));

import fleetRouter from './fleet';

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
