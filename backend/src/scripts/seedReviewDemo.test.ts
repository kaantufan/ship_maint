import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockDisconnect, mockQuota } = vi.hoisted(() => ({
    mockDisconnect: vi.fn().mockResolvedValue(undefined),
    // Free plan: one site, 100 equipment; the real helper locks the company row and counts.
    mockQuota: vi.fn(async (_tx: unknown, _companyId: string, resource: string) => (
        { allowed: true, current: 0, max: resource === 'facility' ? 1 : 100 }
    )),
}));

vi.mock('../config/database', () => ({ prisma: { $disconnect: mockDisconnect, company: { findUnique: vi.fn() } } }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: vi.fn() }));
vi.mock('../services/qrCodeService', () => ({ buildScanUrl: vi.fn() }));
vi.mock('../services/tenantQuotaService', () => ({ lockAndCheckTenantQuota: mockQuota }));

import {
    REVIEW_DEMO_MAX_AGE_MS,
    REVIEW_DEMO_NUMBER_PREFIX,
    REVIEW_DEMO_PLAN,
    ReviewDemoRefusedError,
    assertReviewDemoEligible,
    main,
    parseReviewDemoArgs,
    seedReviewDemo,
    type ReviewDemoDependencies,
    type ReviewDemoGuardInput,
} from './seedReviewDemo';

const NOW = new Date('2026-11-15T09:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

const eligible: ReviewDemoGuardInput = {
    plan: 'free',
    status: 'active',
    isActive: true,
    createdAt: new Date(NOW.getTime() - 3 * DAY_MS),
    now: NOW,
    workOrderCount: 0,
    facilityCount: 0,
};

const refusalOf = (input: ReviewDemoGuardInput) => {
    try {
        assertReviewDemoEligible(input);
    } catch (error) {
        return error instanceof ReviewDemoRefusedError ? error.code : 'OTHER';
    }
    return null;
};

describe('review demo guard', () => {
    it('accepts a young active Free tenant with no work orders and at most one facility', () => {
        expect(refusalOf(eligible)).toBeNull();
        expect(refusalOf({ ...eligible, facilityCount: 1 })).toBeNull();
        expect(refusalOf({ ...eligible, createdAt: new Date(NOW.getTime() - REVIEW_DEMO_MAX_AGE_MS + 1) })).toBeNull();
    });

    it.each([
        ['a paid or evaluation plan', { plan: 'basic' }, 'TENANT_NOT_FREE_PLAN'],
        ['an evaluation plan', { plan: 'evaluation' }, 'TENANT_NOT_FREE_PLAN'],
        ['a suspended tenant', { status: 'suspended' }, 'TENANT_NOT_ACTIVE'],
        ['an inactive tenant', { isActive: false }, 'TENANT_NOT_ACTIVE'],
        ['a tenant of exactly 30 days', { createdAt: new Date(NOW.getTime() - REVIEW_DEMO_MAX_AGE_MS) }, 'TENANT_TOO_OLD'],
        ['an old tenant', { createdAt: new Date(NOW.getTime() - 400 * DAY_MS) }, 'TENANT_TOO_OLD'],
        ['a creation date in the future', { createdAt: new Date(NOW.getTime() + DAY_MS) }, 'TENANT_TOO_OLD'],
        ['an invalid creation date', { createdAt: new Date(Number.NaN) }, 'TENANT_TOO_OLD'],
        ['a tenant with a work order', { workOrderCount: 1 }, 'TENANT_HAS_WORK_ORDERS'],
        ['a tenant with two facilities', { facilityCount: 2 }, 'TENANT_HAS_MULTIPLE_FACILITIES'],
    ] as const)('refuses %s', (_label, override, code) => {
        expect(refusalOf({ ...eligible, ...override })).toBe(code);
    });
});

describe('review demo data plan', () => {
    const { assets, workOrders } = REVIEW_DEMO_PLAN;

    it('describes one facility with nine assets, four of them metered, and eight work orders', () => {
        expect(REVIEW_DEMO_PLAN.systems).toHaveLength(3);
        expect(assets).toHaveLength(9);
        expect(assets.filter((asset) => asset.meterHours !== undefined)).toHaveLength(4);
        expect(workOrders).toHaveLength(8);
        expect(new Set(assets.map((asset) => asset.partNumber)).size).toBe(9);
        expect(new Set(workOrders.map((workOrder) => workOrder.number)).size).toBe(8);
        for (const asset of assets) {
            expect(asset.partNumber.startsWith(REVIEW_DEMO_NUMBER_PREFIX)).toBe(true);
            expect(REVIEW_DEMO_PLAN.systems[asset.systemIndex]).toBeDefined();
        }
    });

    it('mixes overdue, due-today, upcoming and completed work, each with a yes/no checklist', () => {
        const open = workOrders.filter((workOrder) => !workOrder.completed);
        expect(workOrders.filter((workOrder) => workOrder.completed)).toHaveLength(2);
        expect(open.filter((workOrder) => workOrder.dueInHours < 0)).toHaveLength(2);
        expect(open.filter((workOrder) => workOrder.dueInHours >= 0 && workOrder.dueInHours < 6)).toHaveLength(2);
        expect(open.filter((workOrder) => workOrder.dueInHours >= 24)).toHaveLength(2);
        for (const workOrder of workOrders) {
            expect(workOrder.number.startsWith(REVIEW_DEMO_NUMBER_PREFIX)).toBe(true);
            expect(assets[workOrder.assetIndex]).toBeDefined();
            expect(workOrder.checklist.length).toBeGreaterThanOrEqual(2);
            for (const question of workOrder.checklist) expect(question.endsWith('?')).toBe(true);
        }
        // The meter step appears for open work on a metered asset.
        expect(open.some((workOrder) => assets[workOrder.assetIndex].meterHours !== undefined)).toBe(true);
    });
});

describe('review demo arguments', () => {
    it('accepts a workspace and the dry-run switch', () => {
        expect(parseReviewDemoArgs(['--company', 'Acme-Review'])).toEqual({ company: 'acme-review', dryRun: false });
        expect(parseReviewDemoArgs(['--dry-run', '--company', 'acme'])).toEqual({ company: 'acme', dryRun: true });
    });

    it.each([
        [[], '--company must be a workspace subdomain'],
        [['--company'], '--company requires a value'],
        [['--company', '--dry-run'], '--company requires a value'],
        [['--company', 'a b'], '--company must be a workspace subdomain'],
        [['--company', 'a', '--company', 'b'], 'Duplicate option: --company'],
        [['--company', 'a', '--dry-run', '--dry-run'], 'Duplicate option: --dry-run'],
        [['--company', 'a', '--apply'], 'Unknown command-line argument'],
    ] as const)('rejects %j', (args, message) => {
        expect(() => parseReviewDemoArgs([...args])).toThrow(message);
    });
});

interface FakeState {
    company: { id: string; subdomain: string; plan: string; status: string; isActive: boolean; createdAt: Date; maxFacilities: number } | null;
    workOrderCount: number;
    seededCount: number;
    facilities: Array<{ id: string; name: string }>;
    owner: { id: string; name: string } | null;
}

interface WorkOrderData {
    status: string;
    dueDate: Date;
    completedById?: string;
    checklist: { create: Array<{ isCompleted?: boolean }> };
    [field: string]: unknown;
}

function fake(overrides: Partial<FakeState> = {}) {
    const state: FakeState = {
        company: { id: 'company-1', subdomain: 'review-co', plan: 'free', status: 'active', isActive: true, createdAt: new Date(NOW.getTime() - 2 * DAY_MS), maxFacilities: 1 },
        workOrderCount: 0,
        seededCount: 0,
        facilities: [],
        owner: { id: 'owner-1', name: 'Review Owner' },
        ...overrides,
    };
    const created = { facility: [] as unknown[], system: [] as unknown[], part: [] as Array<Record<string, unknown>>, workOrder: [] as WorkOrderData[] };
    const client = {
        workOrder: {
            count: vi.fn(async (args?: { where?: unknown }) => (args?.where ? state.seededCount : state.workOrderCount)),
            create: vi.fn(async ({ data }: { data: WorkOrderData }) => { created.workOrder.push(data); return { id: `wo-${created.workOrder.length}` }; }),
        },
        facility: {
            findMany: vi.fn(async () => state.facilities),
            count: vi.fn(async () => state.facilities.length),
            create: vi.fn(async ({ data }: { data: { name: string } }) => { created.facility.push(data); return { id: 'facility-new', name: data.name }; }),
        },
        user: { findFirst: vi.fn(async () => state.owner) },
        system: {
            create: vi.fn(async ({ data }: { data: unknown }) => { created.system.push(data); return { id: `system-${created.system.length}` }; }),
        },
        part: {
            create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
                created.part.push(data);
                return { id: `part-${created.part.length}`, partNumber: data.partNumber, name: data.name };
            }),
            findMany: vi.fn(async () => [{ id: 'part-existing', partNumber: 'RVW-A01', name: 'Circulation pump P-101' }]),
        },
        $transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) => callback({ ...client, $queryRaw: vi.fn() })),
    };
    const platformDb = { company: { findUnique: vi.fn(async () => state.company) } };
    const dependencies = {
        platformDb,
        getTenantDb: vi.fn(() => client),
        scanUrl: vi.fn((id: string, subdomain: string) => `https://${subdomain}.example.test/scan/part/${id}`),
        now: () => NOW,
    } as unknown as ReviewDemoDependencies;
    return { client, created, dependencies, platformDb, state };
}

const writes = (client: ReturnType<typeof fake>['client']) => [
    client.$transaction, client.facility.create, client.system.create, client.part.create, client.workOrder.create,
].reduce((total, mock) => total + mock.mock.calls.length, 0);

describe('seedReviewDemo', () => {
    it('writes nothing on a dry run', async () => {
        const { client, dependencies } = fake();
        const summary = await seedReviewDemo({ company: 'review-co', dryRun: true }, dependencies);
        expect(summary).toMatchObject({ status: 'DRY_RUN', company: 'review-co', facility: 'Main Plant', assets: 9, workOrders: 8, scanUrls: [] });
        expect(writes(client)).toBe(0);
    });

    it('creates the facility, assets and assigned work in one transaction for an eligible tenant', async () => {
        const { client, created, dependencies } = fake();
        const summary = await seedReviewDemo({ company: 'review-co', dryRun: false }, dependencies);

        expect(client.$transaction).toHaveBeenCalledTimes(1);
        expect(mockQuota).toHaveBeenCalledWith(expect.anything(), 'company-1', 'facility');
        expect(mockQuota).toHaveBeenCalledWith(expect.anything(), 'company-1', 'equipment', 9);
        expect(created.facility).toHaveLength(1);
        expect(created.system).toHaveLength(3);
        expect(created.part).toHaveLength(9);
        expect(created.part.filter((part) => part.runningHoursEnabled === true)).toHaveLength(4);
        expect(created.workOrder).toHaveLength(8);
        for (const workOrder of created.workOrder) {
            expect(workOrder).toMatchObject({ assignedToId: 'owner-1', createdById: 'owner-1', companyId: 'company-1', facilityId: 'facility-new' });
            expect(workOrder.checklist.create.length).toBeGreaterThanOrEqual(2);
        }
        const completed = created.workOrder.filter((workOrder) => workOrder.status === 'COMPLETED');
        expect(completed).toHaveLength(2);
        for (const workOrder of completed) {
            expect(workOrder.completedById).toBe('owner-1');
            expect(workOrder.checklist.create.every((item: { isCompleted?: boolean }) => item.isCompleted === true)).toBe(true);
        }
        const open = created.workOrder.filter((workOrder) => workOrder.status === 'OPEN');
        expect(open.filter((workOrder) => workOrder.dueDate < NOW)).toHaveLength(2);
        expect(summary.status).toBe('SEEDED');
        expect(summary.scanUrls).toHaveLength(9);
        expect(summary.scanUrls[0]).toEqual({ partNumber: 'RVW-A01', name: 'Circulation pump P-101', url: 'https://review-co.example.test/scan/part/part-1' });
    });

    it('reuses the single existing facility instead of creating another', async () => {
        const { client, dependencies } = fake({ facilities: [{ id: 'facility-1', name: 'Own Plant' }] });
        const summary = await seedReviewDemo({ company: 'review-co', dryRun: false }, dependencies);
        expect(client.facility.create).not.toHaveBeenCalled();
        expect(summary.facility).toBe('Own Plant');
    });

    it('is idempotent: a tenant that already carries exactly this data is left untouched', async () => {
        const { client, dependencies } = fake({ workOrderCount: 8, seededCount: 8, facilities: [{ id: 'facility-1', name: 'Main Plant' }] });
        const summary = await seedReviewDemo({ company: 'review-co', dryRun: false }, dependencies);
        expect(summary.status).toBe('ALREADY_SEEDED');
        expect(summary.scanUrls).toHaveLength(1);
        expect(writes(client)).toBe(0);
    });

    it.each([
        ['an unknown workspace', { company: null }, 'TENANT_NOT_FOUND'],
        ['a tenant with real work orders', { workOrderCount: 3 }, 'TENANT_HAS_WORK_ORDERS'],
        ['a tenant with eight work orders that are not the demo set', { workOrderCount: 8, seededCount: 2 }, 'TENANT_HAS_WORK_ORDERS'],
        ['a tenant without an approved administrator', { owner: null }, 'TENANT_HAS_NO_OWNER'],
        ['a tenant with two facilities', { facilities: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }, 'TENANT_HAS_MULTIPLE_FACILITIES'],
    ] as const)('refuses %s before any write', async (_label, override, code) => {
        const { client, dependencies } = fake(override as Partial<FakeState>);
        await expect(seedReviewDemo({ company: 'review-co', dryRun: false }, dependencies)).rejects.toMatchObject({ code });
        expect(writes(client)).toBe(0);
    });

    it('refuses a paid, suspended or older tenant before any write', async () => {
        for (const company of [
            { plan: 'basic' }, { status: 'suspended' }, { createdAt: new Date(NOW.getTime() - 31 * DAY_MS) },
        ]) {
            const base = fake().state.company!;
            const { client, dependencies } = fake({ company: { ...base, ...company } });
            await expect(seedReviewDemo({ company: 'review-co', dryRun: false }, dependencies)).rejects.toBeInstanceOf(ReviewDemoRefusedError);
            expect(writes(client)).toBe(0);
        }
    });

    it('re-checks the guard under the tenant lock and aborts when work orders appeared meanwhile', async () => {
        const { client, dependencies, state } = fake();
        client.$transaction.mockImplementationOnce(async (callback: (tx: unknown) => Promise<unknown>) => {
            state.workOrderCount = 1;
            return callback({ ...client, $queryRaw: vi.fn() });
        });
        await expect(seedReviewDemo({ company: 'review-co', dryRun: false }, dependencies)).rejects.toMatchObject({ code: 'TENANT_HAS_WORK_ORDERS' });
        expect(client.workOrder.create).not.toHaveBeenCalled();
    });

    it('aborts when the owner disappears under the lock or the facility limit leaves no room', async () => {
        const gone = fake();
        gone.client.$transaction.mockImplementationOnce(async (callback: (tx: unknown) => Promise<unknown>) => {
            gone.state.owner = null;
            return callback({ ...gone.client, $queryRaw: vi.fn() });
        });
        await expect(seedReviewDemo({ company: 'review-co', dryRun: false }, gone.dependencies)).rejects.toMatchObject({ code: 'TENANT_HAS_NO_OWNER' });

        const full = fake();
        mockQuota.mockResolvedValueOnce({ allowed: false, current: 1, max: 1 });
        await expect(seedReviewDemo({ company: 'review-co', dryRun: false }, full.dependencies)).rejects.toMatchObject({ code: 'FACILITY_LIMIT_REACHED' });
        expect(full.client.facility.create).not.toHaveBeenCalled();
    });

    it('refuses before any system or asset when the nine assets do not fit the equipment limit', async () => {
        const { client, dependencies } = fake({ facilities: [{ id: 'facility-1', name: 'Own Plant' }] });
        mockQuota
            .mockResolvedValueOnce({ allowed: true, current: 1, max: 1 })
            .mockResolvedValueOnce({ allowed: false, current: 95, max: 100 });
        await expect(seedReviewDemo({ company: 'review-co', dryRun: false }, dependencies)).rejects.toMatchObject({ code: 'EQUIPMENT_LIMIT_REACHED' });
        expect(mockQuota).toHaveBeenLastCalledWith(expect.anything(), 'company-1', 'equipment', 9);
        expect(client.system.create).not.toHaveBeenCalled();
        expect(client.part.create).not.toHaveBeenCalled();
    });
});

describe('seedReviewDemo CLI', () => {
    let stdout: ReturnType<typeof vi.spyOn>;
    let stderr: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.clearAllMocks();
        stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('prints the summary and exits 0 on a dry run', async () => {
        const { dependencies } = fake();
        const disconnect = vi.fn(async () => undefined);
        expect(await main(['--company', 'review-co', '--dry-run'], dependencies, disconnect)).toBe(0);
        expect(JSON.parse(String(stdout.mock.calls[0][0]))).toMatchObject({ status: 'DRY_RUN' });
        expect(disconnect).toHaveBeenCalledTimes(1);
    });

    it('prints only the refusal code and exits 1 for a refused tenant', async () => {
        const { dependencies } = fake({ workOrderCount: 5 });
        expect(await main(['--company', 'review-co'], dependencies, vi.fn(async () => undefined))).toBe(1);
        expect(JSON.parse(String(stderr.mock.calls[0][0]))).toEqual({ error: { code: 'TENANT_HAS_WORK_ORDERS', message: 'TENANT_HAS_WORK_ORDERS' } });
    });

    it('prints a usage message for a bad command line and a generic code for anything else', async () => {
        const { dependencies } = fake();
        expect(await main(['--bogus'], dependencies, vi.fn(async () => undefined))).toBe(1);
        expect(JSON.parse(String(stderr.mock.calls[0][0]))).toEqual({ error: { code: 'REVIEW_DEMO_USAGE', message: 'Unknown command-line argument' } });

        const broken = { ...dependencies, getTenantDb: vi.fn(() => { throw new Error('connection string postgres://secret'); }) } as ReviewDemoDependencies;
        expect(await main(['--company', 'review-co'], broken, vi.fn(async () => undefined))).toBe(1);
        const printed = String(stderr.mock.calls[1][0]);
        expect(JSON.parse(printed)).toEqual({ error: { code: 'REVIEW_DEMO_ABORTED', message: 'REVIEW_DEMO_ABORTED' } });
        expect(printed).not.toContain('secret');
    });
});
