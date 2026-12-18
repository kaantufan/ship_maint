import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';

const mocks = vi.hoisted(() => ({
    getTenantPrisma: vi.fn(),
    generateWorkOrderNumber: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({
    getTenantPrisma: mocks.getTenantPrisma,
}));

vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

vi.mock('./workOrderService', () => ({
    generateWorkOrderNumber: mocks.generateWorkOrderNumber,
}));

import {
    checkAndTriggerPM,
    createPMThreshold,
    deletePMThreshold,
    listPMThresholds,
    updatePMThreshold,
} from './pmTriggerService';

const COMPANY_ID = 'company-1';
const USER_ID = 'user-1';
const PART_ID = '11111111-1111-4111-8111-111111111111';
const FACILITY_ID = '22222222-2222-4222-8222-222222222222';
const FOREIGN_FACILITY_ID = '33333333-3333-4333-8333-333333333333';
const THRESHOLD_ID = '44444444-4444-4444-8444-444444444444';

const manager = {
    id: USER_ID,
    companyId: COMPANY_ID,
    role: UserRole.MANAGER,
};

const technician = {
    ...manager,
    role: UserRole.TECHNICIAN,
};

const part = {
    id: PART_ID,
    name: 'Main engine',
    system: {
        id: 'system-1',
        facilityId: FACILITY_ID,
        facility: { id: FACILITY_ID, name: 'Vessel A' },
    },
};

const threshold = {
    id: THRESHOLD_ID,
    companyId: COMPANY_ID,
    partId: PART_ID,
    facilityId: FACILITY_ID,
    name: 'Engine oil',
    triggerValue: 5000,
    unit: 'hours',
    enabled: true,
    lastTriggeredAt: null,
    lastTriggeredVal: null,
    part: { id: PART_ID, system: { facilityId: FACILITY_ID } },
};

function createDb() {
    const db: any = {
        part: { findFirst: vi.fn().mockResolvedValue(part) },
        pMThreshold: {
            create: vi.fn().mockResolvedValue(threshold),
            findFirst: vi.fn().mockResolvedValue(threshold),
            findMany: vi.fn().mockResolvedValue([]),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            update: vi.fn(),
        },
        user: {
            findFirst: vi.fn().mockResolvedValue({
                id: USER_ID,
                name: 'Ada Engineer',
                role: UserRole.MANAGER,
                rankId: 'rank-1',
            }),
        },
        rank: {
            findFirst: vi.fn().mockResolvedValue({ permissions: ['WORK_ORDER_CREATE'] }),
        },
        facilityAssignment: { findFirst: vi.fn().mockResolvedValue({ id: 'assignment-1' }) },
        workOrder: {
            create: vi.fn().mockImplementation(async ({ data }: any) => ({ id: 'wo-1', ...data })),
            findFirst: vi.fn().mockResolvedValue(null),
        },
        $transaction: vi.fn(),
    };
    db.$transaction.mockImplementation(async (callback: (tx: any) => unknown) => callback(db));
    return db;
}

let db: ReturnType<typeof createDb>;

beforeEach(() => {
    vi.clearAllMocks();
    db = createDb();
    mocks.getTenantPrisma.mockReturnValue(db);
    mocks.generateWorkOrderNumber.mockResolvedValue('WO-2026-ABC123');
});

describe('PM threshold service facility isolation', () => {
    it('scopes list queries through the canonical active facility assignment graph', async () => {
        await listPMThresholds(manager);

        expect(db.pMThreshold.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                companyId: COMPANY_ID,
                enabled: true,
                part: expect.objectContaining({
                    companyId: COMPANY_ID,
                    system: expect.objectContaining({
                        companyId: COMPANY_ID,
                        facility: expect.objectContaining({
                            companyId: COMPANY_ID,
                            deletedAt: null,
                            isActive: true,
                            assignments: {
                                some: { userId: USER_ID, companyId: COMPANY_ID },
                            },
                        }),
                    }),
                }),
            }),
        }));
    });

    it('gives an ADMIN tenant-wide visibility only through active in-tenant facilities', async () => {
        db.user.findFirst.mockResolvedValue({
            id: USER_ID,
            name: 'Ada Admin',
            role: UserRole.ADMIN,
            rankId: null,
        });
        await listPMThresholds({ ...manager, role: UserRole.ADMIN });

        const where = db.pMThreshold.findMany.mock.calls[0][0].where;
        expect(where.part.system.facility).toMatchObject({
            companyId: COMPANY_ID,
            deletedAt: null,
            isActive: true,
        });
        expect(where.part.system.facility).not.toHaveProperty('assignments');
    });

    it('uses the live demoted role instead of a stale ADMIN role from the request', async () => {
        db.user.findFirst.mockResolvedValue({
            id: USER_ID,
            name: 'Ada Manager',
            role: UserRole.MANAGER,
            rankId: 'rank-1',
        });

        await listPMThresholds({ ...manager, role: UserRole.ADMIN });

        const facilityWhere = db.pMThreshold.findMany.mock.calls[0][0]
            .where.part.system.facility;
        expect(facilityWhere.assignments).toEqual({
            some: { userId: USER_ID, companyId: COMPANY_ID },
        });
    });

    it('rejects an inaccessible or foreign Part before threshold creation', async () => {
        db.part.findFirst.mockResolvedValue(null);

        await expect(createPMThreshold(manager, {
            partId: PART_ID,
            name: 'Engine oil',
            triggerValue: 5000,
        })).rejects.toMatchObject({ status: 404, code: 'PART_NOT_FOUND' });

        expect(db.pMThreshold.create).not.toHaveBeenCalled();
    });

    it('rejects a stale manager token after the live role is demoted', async () => {
        db.user.findFirst.mockResolvedValue({
            id: USER_ID,
            name: 'Ada Technician',
            role: UserRole.TECHNICIAN,
            rankId: 'rank-1',
        });

        await expect(createPMThreshold(manager, {
            partId: PART_ID,
            name: 'Engine oil',
            triggerValue: 5000,
        })).rejects.toMatchObject({ status: 403, code: 'INSUFFICIENT_ROLE' });

        expect(db.part.findFirst).not.toHaveBeenCalled();
        expect(db.pMThreshold.create).not.toHaveBeenCalled();
    });

    it('derives facilityId from the Part and rejects a conflicting client assertion', async () => {
        await expect(createPMThreshold(manager, {
            partId: PART_ID,
            facilityId: FOREIGN_FACILITY_ID,
            name: 'Engine oil',
            triggerValue: 5000,
        })).rejects.toMatchObject({ status: 400, code: 'PM_FACILITY_MISMATCH' });
        expect(db.pMThreshold.create).not.toHaveBeenCalled();

        await createPMThreshold(manager, {
            partId: PART_ID,
            facilityId: FACILITY_ID,
            name: 'Engine oil',
            triggerValue: 5000,
        });
        expect(db.pMThreshold.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                companyId: COMPANY_ID,
                partId: PART_ID,
                facilityId: FACILITY_ID,
            }),
        }));
    });

    it('uses an atomic scoped update and re-arms only when triggerValue changes', async () => {
        await updatePMThreshold(manager, THRESHOLD_ID, { triggerValue: 6000 });

        expect(db.pMThreshold.update).not.toHaveBeenCalled();
        expect(db.pMThreshold.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: THRESHOLD_ID,
                companyId: COMPANY_ID,
                enabled: true,
                partId: PART_ID,
                part: expect.any(Object),
            }),
            data: expect.objectContaining({
                triggerValue: 6000,
                facilityId: FACILITY_ID,
                lastTriggeredAt: null,
                lastTriggeredVal: null,
            }),
        }));
    });

    it('rejects facility reassignment during update before the mutation', async () => {
        await expect(updatePMThreshold(manager, THRESHOLD_ID, { facilityId: FOREIGN_FACILITY_ID }))
            .rejects.toMatchObject({ status: 400, code: 'PM_FACILITY_MISMATCH' });

        expect(db.pMThreshold.updateMany).not.toHaveBeenCalled();
    });

    it('preserves trigger tracking when an update retries the same triggerValue', async () => {
        await updatePMThreshold(manager, THRESHOLD_ID, { triggerValue: threshold.triggerValue });

        const data = db.pMThreshold.updateMany.mock.calls[0][0].data;
        expect(data.triggerValue).toBe(threshold.triggerValue);
        expect(data).not.toHaveProperty('lastTriggeredAt');
        expect(data).not.toHaveProperty('lastTriggeredVal');
    });

    it('returns a metadata-safe 404 without mutating an out-of-scope threshold', async () => {
        db.pMThreshold.findFirst.mockResolvedValue(null);

        await expect(deletePMThreshold(manager, THRESHOLD_ID))
            .rejects.toMatchObject({ status: 404, code: 'PM_THRESHOLD_NOT_FOUND' });

        expect(db.pMThreshold.updateMany).not.toHaveBeenCalled();
    });

    it('enforces the minimum trigger role again at the service boundary', async () => {
        await expect(checkAndTriggerPM({ ...technician, role: UserRole.VIEWER }, PART_ID, 5000))
            .rejects.toMatchObject({ status: 403, code: 'INSUFFICIENT_ROLE' });

        expect(mocks.getTenantPrisma).not.toHaveBeenCalled();
        expect(db.workOrder.create).not.toHaveBeenCalled();
    });

    it('revalidates the canonical assigned Part inside the trigger transaction', async () => {
        db.part.findFirst.mockResolvedValue(null);
        db.pMThreshold.findMany.mockResolvedValue([threshold]);

        await expect(checkAndTriggerPM(technician, PART_ID, 5000))
            .rejects.toMatchObject({ status: 404, code: 'PART_NOT_FOUND' });

        expect(db.pMThreshold.updateMany).not.toHaveBeenCalled();
        expect(db.workOrder.create).not.toHaveBeenCalled();
    });

    it('revalidates WORK_ORDER_CREATE from the live rank inside the transaction', async () => {
        db.rank.findFirst.mockResolvedValue({ permissions: [] });

        await expect(checkAndTriggerPM(technician, PART_ID, 5000))
            .rejects.toMatchObject({ status: 403, code: 'INSUFFICIENT_PERMISSION' });

        expect(db.part.findFirst).not.toHaveBeenCalled();
        expect(db.pMThreshold.updateMany).not.toHaveBeenCalled();
        expect(db.workOrder.create).not.toHaveBeenCalled();
    });
});

describe('PM trigger atomicity and idempotency', () => {
    beforeEach(() => {
        db.pMThreshold.findMany.mockResolvedValue([threshold]);
    });

    it('creates the work order in the canonical Part facility after winning the CAS claim', async () => {
        const result = await checkAndTriggerPM(technician, PART_ID, 5000);

        expect(result).toMatchObject({ breached: 1, triggered: [{ id: 'wo-1' }] });
        expect(db.$transaction).toHaveBeenCalledTimes(1);
        expect(db.pMThreshold.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                id: THRESHOLD_ID,
                facilityId: FACILITY_ID,
                lastTriggeredAt: null,
                part: expect.any(Object),
            }),
        }));
        expect(db.workOrder.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                workOrderNumber: 'WO-2026-ABC123',
                status: 'OPEN',
                partId: PART_ID,
                facilityId: FACILITY_ID,
                companyId: COMPANY_ID,
            }),
        }));
    });

    it('does not create work when another concurrent request wins the claim', async () => {
        db.pMThreshold.updateMany
            .mockResolvedValueOnce({ count: 1 })
            .mockResolvedValueOnce({ count: 0 });

        const [first, second] = await Promise.all([
            checkAndTriggerPM(technician, PART_ID, 5000),
            checkAndTriggerPM(technician, PART_ID, 5000),
        ]);

        expect(first.breached + second.breached).toBe(1);
        expect(db.workOrder.create).toHaveBeenCalledTimes(1);
    });

    it('turns an exact replay into a no-op after the threshold is already claimed', async () => {
        db.pMThreshold.findMany
            .mockResolvedValueOnce([threshold])
            .mockResolvedValueOnce([]);

        const first = await checkAndTriggerPM(technician, PART_ID, 5000);
        const replay = await checkAndTriggerPM(technician, PART_ID, 5000);

        expect(first.breached).toBe(1);
        expect(replay).toEqual({ breached: 0, triggered: [] });
        expect(db.workOrder.create).toHaveBeenCalledTimes(1);
    });

    it('keeps the tracking claim and work-order write inside the same transaction callback', async () => {
        db.workOrder.create.mockRejectedValueOnce(new Error('write failed'));

        await expect(checkAndTriggerPM(technician, PART_ID, 5000)).rejects.toThrow('write failed');

        expect(db.$transaction).toHaveBeenCalledTimes(1);
        expect(db.pMThreshold.updateMany).toHaveBeenCalledTimes(1);
        expect(db.workOrder.create).toHaveBeenCalledTimes(1);
    });

    it('retries the whole transaction once when the random work-order number collides', async () => {
        db.workOrder.create
            .mockRejectedValueOnce({
                code: 'P2002',
                meta: { target: ['workOrderNumber', 'companyId'] },
            })
            .mockImplementationOnce(async ({ data }: any) => ({ id: 'wo-2', ...data }));
        mocks.generateWorkOrderNumber
            .mockResolvedValueOnce('WO-2026-COLLIDE')
            .mockResolvedValueOnce('WO-2026-NEW123');

        const result = await checkAndTriggerPM(technician, PART_ID, 5000);

        expect(db.$transaction).toHaveBeenCalledTimes(2);
        expect(db.workOrder.create).toHaveBeenCalledTimes(2);
        expect(result.triggered[0]).toMatchObject({ id: 'wo-2', workOrderNumber: 'WO-2026-NEW123' });
    });

    it('opens one planned order per part even when several thresholds are breached', async () => {
        db.pMThreshold.findMany.mockResolvedValue([threshold, { ...threshold, id: 'threshold-2' }]);

        const result = await checkAndTriggerPM(technician, PART_ID, 5000);

        expect(result.breached).toBe(1);
        expect(db.pMThreshold.updateMany).toHaveBeenCalledTimes(1);
        expect(db.workOrder.create).toHaveBeenCalledTimes(1);
    });

    it('skips without claiming when an open or awaiting-approval planned order covers the part', async () => {
        db.workOrder.findFirst.mockResolvedValue({ id: 'scheduler-wo' });

        const result = await checkAndTriggerPM(technician, PART_ID, 5000);

        expect(result).toEqual({ breached: 0, triggered: [] });
        expect(db.workOrder.findFirst).toHaveBeenCalledWith({
            where: {
                companyId: COMPANY_ID,
                partId: PART_ID,
                deletedAt: null,
                type: 'PLANNED',
                OR: [
                    { status: { in: ['DRAFT', 'OPEN', 'IN_PROGRESS', 'ON_HOLD'] } },
                    { status: 'COMPLETED', maintenanceRecord: { companyId: COMPANY_ID, status: 'PENDING' } },
                ],
            },
            select: { id: true },
        });
        expect(db.pMThreshold.updateMany).not.toHaveBeenCalled();
        expect(db.workOrder.create).not.toHaveBeenCalled();
    });

    describe('with row locks', () => {
        let locks: string[];
        const sqlOf = (strings: TemplateStringsArray) => strings.join('?').replace(/\s+/g, ' ').trim();

        beforeEach(() => {
            locks = [];
            db.$executeRaw = vi.fn(async (strings: TemplateStringsArray) => { locks.push(sqlOf(strings)); return 1; });
            db.$queryRaw = vi.fn(async (strings: TemplateStringsArray) => { locks.push(sqlOf(strings)); return []; });
            db.workOrder.findFirst.mockImplementation(async () => { locks.push('covering-order check'); return null; });
        });

        it('takes the scheduler advisory lock first, then user, facility, assignment, system and part last', async () => {
            await checkAndTriggerPM(technician, PART_ID, 5000);

            expect(locks).toEqual([
                'SELECT pg_advisory_xact_lock(hashtextextended(?, 0))',
                'SELECT "id" FROM "users" WHERE "id" = ? AND "companyId" = ? FOR UPDATE',
                'SELECT "id" FROM "ranks" WHERE "id" = ? AND "companyId" = ? FOR UPDATE',
                'SELECT "id" FROM "facilities" WHERE "id" = ? AND "companyId" = ? FOR UPDATE',
                'SELECT "id" FROM "facility_assignments" WHERE "userId" = ? AND "facilityId" = ? AND "companyId" = ? FOR UPDATE',
                'SELECT "id" FROM "systems" WHERE "id" = ? AND "companyId" = ? FOR UPDATE',
                'SELECT "id" FROM "parts" WHERE "id" = ? AND "companyId" = ? FOR NO KEY UPDATE',
                'covering-order check',
            ]);
            expect(db.$executeRaw.mock.calls[0][1]).toBe(`planned-work-order:${COMPANY_ID}:${PART_ID}`);
            expect(db.workOrder.create).toHaveBeenCalledTimes(1);
        });

        it('fails closed when the part moved to another facility before its lock was taken', async () => {
            db.part.findFirst
                .mockResolvedValueOnce(part)
                .mockResolvedValueOnce({ ...part, system: { ...part.system, facilityId: FOREIGN_FACILITY_ID } });

            await expect(checkAndTriggerPM(technician, PART_ID, 5000))
                .rejects.toMatchObject({ status: 404, code: 'PART_NOT_FOUND' });

            expect(db.pMThreshold.updateMany).not.toHaveBeenCalled();
            expect(db.workOrder.create).not.toHaveBeenCalled();
        });

        it('locks a new threshold in the same top-down order without the scheduler lock', async () => {
            await createPMThreshold(manager, { partId: PART_ID, name: 'Oil', triggerValue: 10 });

            expect(db.$executeRaw).not.toHaveBeenCalled();
            expect(locks.slice(-4)).toEqual([
                'SELECT "id" FROM "facilities" WHERE "id" = ? AND "companyId" = ? FOR UPDATE',
                'SELECT "id" FROM "facility_assignments" WHERE "userId" = ? AND "facilityId" = ? AND "companyId" = ? FOR UPDATE',
                'SELECT "id" FROM "systems" WHERE "id" = ? AND "companyId" = ? FOR UPDATE',
                'SELECT "id" FROM "parts" WHERE "id" = ? AND "companyId" = ? FOR NO KEY UPDATE',
            ]);
        });
    });

    it('fails closed for corrupt legacy threshold facility data', async () => {
        db.pMThreshold.findMany.mockResolvedValue([]);

        const result = await checkAndTriggerPM(technician, PART_ID, 5000);

        expect(result).toEqual({ breached: 0, triggered: [] });
        expect(db.pMThreshold.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ facilityId: FACILITY_ID }),
        }));
        expect(db.workOrder.create).not.toHaveBeenCalled();
    });
});
