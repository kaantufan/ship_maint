import { UserRole } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockPrisma, type MockPrismaClient } from '../__tests__/helpers/mockPrisma';
import { createMockPersonnel, createMockReq, createMockRes } from '../__tests__/helpers';

const { mockGetTenantPrisma, mockGenerateForPart } = vi.hoisted(() => ({
    mockGetTenantPrisma: vi.fn(),
    mockGenerateForPart: vi.fn(),
}));

vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('../config/logger', () => ({
    default: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('../middleware', () => ({
    authenticate: (_req: unknown, _res: unknown, next: () => void) => next(),
    validateRunningHoursLog: [],
}));
vi.mock('../middleware/requireRole', () => ({
    requireRole: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('express-validator', () => ({
    validationResult: vi.fn(() => ({ isEmpty: () => true, array: () => [] })),
}));
vi.mock('../utils/notifications', () => ({ createBulkNotifications: vi.fn() }));
vi.mock('../utils/workOrderScheduler', () => ({ generatePlannedWorkOrderForPart: mockGenerateForPart }));
vi.mock('../services/facilityScopeService', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../services/facilityScopeService')>()),
    getAccessibleFacilityIds: vi.fn().mockResolvedValue(null),
    assertEntityFacilityAccess: vi.fn().mockResolvedValue(undefined),
}));

import runningHoursRouter from './runningHours';
import { createBulkNotifications } from '../utils/notifications';
import { FacilityScopeError, assertEntityFacilityAccess } from '../services/facilityScopeService';

function routeHandler(method: 'get' | 'post', path: string) {
    for (const layer of (runningHoursRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (req: unknown, res: unknown) => Promise<void> }> } }> }).stack) {
        if (layer.route?.path === path && layer.route.methods[method]) {
            return layer.route.stack[layer.route.stack.length - 1].handle;
        }
    }
    throw new Error(`${method} ${path} route not found`);
}

const postHandler = () => routeHandler('post', '/:partId/running-hours');

let db: MockPrismaClient & { runningHoursLog: { create: ReturnType<typeof vi.fn> } };

const part = {
    id: 'part-1',
    name: 'Main engine',
    runningHoursEnabled: true,
    currentRunningHours: 1250,
    nextMaintenanceHours: null,
    warningHoursBefore: 50,
    system: { name: 'Propulsion', facility: { id: 'facility-1', name: 'MV One' } },
    assignments: [],
};

function post(role: UserRole, body: Record<string, unknown>) {
    const res = createMockRes();
    const req = createMockReq({ user: createMockPersonnel({ role }), params: { partId: 'part-1' }, body });
    return postHandler()(req, res).then(() => res);
}

beforeEach(() => {
    vi.clearAllMocks();
    db = Object.assign(createMockPrisma(), {
        runningHoursLog: { create: vi.fn().mockResolvedValue({ id: 'log-1', reading: 125 }) },
    });
    db.part.findFirst.mockResolvedValue(part);
    db.part.updateMany.mockResolvedValue({ count: 1 });
    db.user.findFirst.mockResolvedValue({ name: 'Ada Admin' });
    mockGetTenantPrisma.mockReturnValue(db);
});

describe('POST /parts/:partId/running-hours downward correction (audit item 3)', () => {
    it('still rejects a lower reading that is not marked as a correction', async () => {
        const res = await post(UserRole.ADMIN, { reading: 125 });

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('RUNNING_HOURS_READING_INVALID');
        expect(db.part.updateMany).not.toHaveBeenCalled();
    });

    it('does not let a technician correct the counter downwards', async () => {
        const res = await post(UserRole.TECHNICIAN, { reading: 125, notes: 'typo', correction: true, expectedCurrent: 1250 });

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('RUNNING_HOURS_CORRECTION_FORBIDDEN');
        expect(db.part.updateMany).not.toHaveBeenCalled();
    });

    it('requires a reason for a correction', async () => {
        const res = await post(UserRole.ADMIN, { reading: 125, notes: '  ', correction: true, expectedCurrent: 1250 });

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('RUNNING_HOURS_CORRECTION_REASON_REQUIRED');
        expect(db.runningHoursLog.create).not.toHaveBeenCalled();
    });

    it('records an admin correction as a reading plus an activity log with the previous value', async () => {
        const res = await post(UserRole.ADMIN, { reading: 125, notes: 'Entered 1250 instead of 125', correction: true, expectedCurrent: 1250 });

        expect(res.statusCode).toBe(201);
        expect(db.runningHoursLog.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({ reading: 125, notes: 'Entered 1250 instead of 125', partId: 'part-1' }),
        }));
        expect(db.part.updateMany).toHaveBeenCalledWith({
            where: { id: 'part-1', currentRunningHours: 1250 },
            data: { currentRunningHours: 125 },
        });
        expect(db.activityLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                action: 'UPDATE',
                entityType: 'Part',
                entityId: 'part-1',
                facilityId: 'facility-1',
                userNameSnapshot: 'Ada Admin',
                metadata: expect.objectContaining({
                    previousReading: 1250,
                    newReading: 125,
                    reason: 'Entered 1250 instead of 125',
                    runningHoursLogId: 'log-1',
                }),
            }),
        });
    });

    it('answers 409 when the counter moved before the correction committed', async () => {
        db.part.updateMany.mockResolvedValue({ count: 0 });

        const res = await post(UserRole.ADMIN, { reading: 125, notes: 'typo', correction: true, expectedCurrent: 1250 });

        expect(res.statusCode).toBe(409);
        // The audit row is written before the part lock; the refused write fails the transaction,
        // so the row is rolled back with it.
        expect(db.activityLog.create).toHaveBeenCalledTimes(1);
        await expect(db.$transaction.mock.results[0].value).rejects.toThrow();
    });

    it('writes a forward reading log before it locks the part', async () => {
        const steps: string[] = [];
        db.runningHoursLog.create.mockImplementation(async () => { steps.push('reading log'); return { id: 'log-1', reading: 1300 }; });
        db.part.updateMany.mockImplementation(async () => { steps.push('update part'); return { count: 1 }; });

        await post(UserRole.TECHNICIAN, { reading: 1300 });

        expect(steps).toEqual(['reading log', 'update part']);
    });

    it('keeps forward readings on the monotonic path without a correction log', async () => {
        const res = await post(UserRole.TECHNICIAN, { reading: 1300 });

        expect(res.statusCode).toBe(201);
        expect(db.part.updateMany).toHaveBeenCalledWith({
            where: { id: 'part-1', currentRunningHours: { lte: 1300 } },
            data: { currentRunningHours: 1300 },
        });
        expect(db.activityLog.create).not.toHaveBeenCalled();
    });
});

describe('a downward correction below the last-maintenance reading', () => {
    // A mistyped approved reading (15000 for 1500) raised the counter; the admin corrects it.
    const typo = { ...part, currentRunningHours: 15000, lastMaintenanceHours: 15000, nextMaintenanceHours: 15500, maintenanceIntervalHours: 500 };
    const correct = (reading: number) => post(UserRole.ADMIN, { reading, notes: 'Typed 15000 instead of 1500', correction: true, expectedCurrent: 15000 });

    it('brings the last-maintenance reading and the hours due point down in the same guarded write', async () => {
        db.part.findFirst.mockResolvedValue(typo);

        const res = await correct(1500);

        expect(res.statusCode).toBe(201);
        expect(db.part.updateMany).toHaveBeenCalledWith({
            where: { id: 'part-1', currentRunningHours: 15000, lastMaintenanceHours: 15000 },
            data: { currentRunningHours: 1500, lastMaintenanceHours: 1500, nextMaintenanceHours: 2000 },
        });
        expect(db.activityLog.create).toHaveBeenCalledWith({
            data: expect.objectContaining({
                metadata: expect.objectContaining({ lastMaintenanceHoursLowered: { from: 15000, to: 1500 } }),
            }),
        });
    });

    it('writes both log rows before it locks the part, so it never waits for the facility while holding it', async () => {
        db.part.findFirst.mockResolvedValue(typo);
        const steps: string[] = [];
        db.runningHoursLog.create.mockImplementation(async () => { steps.push('reading log'); return { id: 'log-1', reading: 1500 }; });
        db.activityLog.create.mockImplementation(async () => { steps.push('activity log'); return {}; });
        db.part.updateMany.mockImplementation(async () => { steps.push('update part'); return { count: 1 }; });

        expect((await correct(1500)).statusCode).toBe(201);
        expect(steps).toEqual(['reading log', 'activity log', 'update part']);

        // A refused compare-and-set still answers 409 (its transaction, with the log rows, rolls back).
        db.part.updateMany.mockResolvedValueOnce({ count: 0 });
        expect((await correct(1500)).statusCode).toBe(409);
    });

    it('changes nothing else when the corrected counter stays at or above the last-maintenance reading', async () => {
        db.part.findFirst.mockResolvedValue({ ...typo, lastMaintenanceHours: 1200, nextMaintenanceHours: 1700 });

        await correct(1500);

        expect(db.part.updateMany).toHaveBeenCalledWith({
            where: { id: 'part-1', currentRunningHours: 15000, lastMaintenanceHours: 1200 },
            data: { currentRunningHours: 1500 },
        });
        expect(db.activityLog.create.mock.calls[0][0].data.metadata).not.toHaveProperty('lastMaintenanceHoursLowered');
    });

    it('lowers the last-maintenance reading but leaves the due point of a part without an hours interval', async () => {
        db.part.findFirst.mockResolvedValue({ ...typo, maintenanceIntervalHours: null, nextMaintenanceHours: null });

        await correct(1500);

        expect(db.part.updateMany).toHaveBeenCalledWith({
            where: { id: 'part-1', currentRunningHours: 15000, lastMaintenanceHours: 15000 },
            data: { currentRunningHours: 1500, lastMaintenanceHours: 1500 },
        });
    });

    it('still refuses a non-admin before anything is written', async () => {
        db.part.findFirst.mockResolvedValue(typo);

        const res = await post(UserRole.MANAGER, { reading: 1500, notes: 'typo', correction: true, expectedCurrent: 15000 });

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('RUNNING_HOURS_CORRECTION_FORBIDDEN');
        expect(db.part.updateMany).not.toHaveBeenCalled();
    });

    it('warns and opens the planned order on the lowered due point, not the one read before the correction', async () => {
        // Interval 40 is inside the 50-hour warning window: once lowered, the part is due at once.
        db.part.findFirst.mockResolvedValue({ ...typo, maintenanceIntervalHours: 40, nextMaintenanceHours: 15040 });
        db.user.findMany.mockResolvedValue([{ id: 'admin-1' }]);
        mockGenerateForPart.mockResolvedValue({ id: 'wo-1', workOrderNumber: 'WO-1' });

        await correct(1500);

        expect(createBulkNotifications).toHaveBeenCalledWith(
            ['admin-1'], 'RUNNING_HOURS_DUE', expect.any(String), expect.any(String),
            expect.objectContaining({ currentHours: 1500, nextMaintenanceHours: 1540, hoursRemaining: 40 }),
            expect.any(String),
        );
        expect(mockGenerateForPart).toHaveBeenCalledWith(expect.any(String), 'part-1');
    });

    it('refuses a correction decided on a stale last-maintenance reading, and the retry lowers it', async () => {
        // Read: last 1000. An approval then commits reading 14000 (counter 15000 unchanged): the write must not match.
        db.part.findFirst.mockResolvedValue({ ...typo, lastMaintenanceHours: 1000, nextMaintenanceHours: 1500 });
        db.part.updateMany.mockResolvedValueOnce({ count: 0 });

        const stale = await post(UserRole.ADMIN, { reading: 1200, notes: 'typo', correction: true, expectedCurrent: 15000 });

        expect(stale.statusCode).toBe(409);
        expect(db.part.updateMany).toHaveBeenCalledWith({
            where: { id: 'part-1', currentRunningHours: 15000, lastMaintenanceHours: 1000 },
            data: { currentRunningHours: 1200 },
        });

        db.part.findFirst.mockResolvedValue({ ...typo, lastMaintenanceHours: 14000, nextMaintenanceHours: 14500 });
        db.part.updateMany.mockResolvedValue({ count: 1 });
        const retry = await post(UserRole.ADMIN, { reading: 1200, notes: 'typo', correction: true, expectedCurrent: 15000 });

        expect(retry.statusCode).toBe(201);
        expect(db.part.updateMany).toHaveBeenLastCalledWith({
            where: { id: 'part-1', currentRunningHours: 15000, lastMaintenanceHours: 14000 },
            data: { currentRunningHours: 1200, lastMaintenanceHours: 1200, nextMaintenanceHours: 1700 },
        });
    });

    it('answers 409 when the last-maintenance reading changed meanwhile', async () => {
        db.part.findFirst.mockResolvedValue(typo);
        db.part.updateMany.mockResolvedValue({ count: 0 });

        const res = await correct(1500);

        expect(res.statusCode).toBe(409);
        // The audit row is written before the part lock; the refused write fails the transaction,
        // so the row is rolled back with it.
        expect(db.activityLog.create).toHaveBeenCalledTimes(1);
        await expect(db.$transaction.mock.results[0].value).rejects.toThrow();
    });
});

describe('correction against the counter the admin saw (review point 2)', () => {
    it('refuses a correction based on a counter that moved since the dialog opened', async () => {
        db.part.findFirst.mockResolvedValue({ ...part, currentRunningHours: 1600 });

        const res = await post(UserRole.ADMIN, { reading: 1450, notes: 'typo', correction: true, expectedCurrent: 1500 });

        expect(res.statusCode).toBe(409);
        expect(res.body.error.code).toBe('RUNNING_HOURS_CONFLICT');
        expect(db.runningHoursLog.create).not.toHaveBeenCalled();
        expect(db.part.updateMany).not.toHaveBeenCalled();
    });

    it('requires the shown counter for a correction', async () => {
        const res = await post(UserRole.ADMIN, { reading: 125, notes: 'typo', correction: true });

        expect(res.statusCode).toBe(400);
        expect(res.body.error.code).toBe('RUNNING_HOURS_EXPECTED_CURRENT_REQUIRED');
    });

    it('applies the correction only while the counter still holds the shown value', async () => {
        await post(UserRole.ADMIN, { reading: 125, notes: 'typo', correction: true, expectedCurrent: 1250 });

        expect(db.part.updateMany).toHaveBeenCalledWith({
            where: { id: 'part-1', currentRunningHours: 1250 },
            data: { currentRunningHours: 125 },
        });
        expect(db.part.updateMany.mock.calls[0][0].data).not.toHaveProperty('nextMaintenanceHours');
    });
});

describe('a reading that makes the part due opens the planned work order (audit finding 22)', () => {
    beforeEach(() => {
        db.user.findMany.mockResolvedValue([]);
    });

    it('runs the scheduler for this part when the reading enters the warning window', async () => {
        db.part.findFirst.mockResolvedValue({ ...part, nextMaintenanceHours: 1500 });

        const res = await post(UserRole.TECHNICIAN, { reading: 1460 });

        expect(res.statusCode).toBe(201);
        expect(mockGenerateForPart).toHaveBeenCalledWith(expect.any(String), 'part-1');
    });

    it('leaves the scheduler alone while the part is not due', async () => {
        db.part.findFirst.mockResolvedValue({ ...part, nextMaintenanceHours: 1500 });

        await post(UserRole.TECHNICIAN, { reading: 1300 });

        expect(mockGenerateForPart).not.toHaveBeenCalled();
    });

    it('still records the reading when opening the work order fails', async () => {
        db.part.findFirst.mockResolvedValue({ ...part, nextMaintenanceHours: 1500 });
        mockGenerateForPart.mockRejectedValueOnce(new Error('queue down'));

        const res = await post(UserRole.TECHNICIAN, { reading: 1600 });

        expect(res.statusCode).toBe(201);
    });
});

describe('hours notices only when a reading crosses a threshold', () => {
    // Part counter 1250, due at 1500 with a 50-hour warning window (due soon from 1450).
    beforeEach(() => {
        db.user.findMany.mockResolvedValue([{ id: 'admin-1' }]);
    });
    const at = (currentRunningHours: number) => db.part.findFirst.mockResolvedValue({ ...part, currentRunningHours, nextMaintenanceHours: 1500 });
    const noticeTypes = () => vi.mocked(createBulkNotifications).mock.calls.map((call) => call[1]);

    it('notifies nobody and runs no planned-order check for a re-sent reading equal to the counter', async () => {
        at(1600);
        expect((await post(UserRole.TECHNICIAN, { reading: 1600 })).statusCode).toBe(201);
        at(1460);
        expect((await post(UserRole.TECHNICIAN, { reading: 1460 })).statusCode).toBe(201);

        expect(createBulkNotifications).not.toHaveBeenCalled();
        expect(mockGenerateForPart).not.toHaveBeenCalled();
    });

    it('notifies once when a reading crosses into the warning window or past the due point', async () => {
        at(1400);
        await post(UserRole.TECHNICIAN, { reading: 1460 });
        at(1460);
        await post(UserRole.TECHNICIAN, { reading: 1520 });

        expect(noticeTypes()).toEqual(['RUNNING_HOURS_DUE', 'RUNNING_HOURS_OVERDUE']);
        expect(mockGenerateForPart).toHaveBeenCalledTimes(2);
    });

    it('does not notify again for a later reading already past the threshold', async () => {
        at(1460);
        await post(UserRole.TECHNICIAN, { reading: 1470 });
        at(1520);
        await post(UserRole.TECHNICIAN, { reading: 1600 });

        expect(createBulkNotifications).not.toHaveBeenCalled();
        // The counter moved, so the planned-order rule still runs (it de-duplicates itself).
        expect(mockGenerateForPart).toHaveBeenCalledTimes(2);
    });

    it('applies the same rule to bulk rows: a re-sent request notifies nobody', async () => {
        at(1600);
        const req = createMockReq({
            user: createMockPersonnel({ role: UserRole.TECHNICIAN }),
            body: { facilityId: 'facility-1', readings: [{ partId: 'part-1', reading: 1600 }] },
        });
        const res = createMockRes();
        await routeHandler('post', '/running-hours/bulk')(req, res);

        expect(res.statusCode).toBe(200);
        expect(createBulkNotifications).not.toHaveBeenCalled();
        expect(mockGenerateForPart).not.toHaveBeenCalled();
    });
});

describe('bulk running-hours entry (UX task 5)', () => {
    const bulkHandler = () => routeHandler('post', '/running-hours/bulk');
    function bulk(body: Record<string, unknown>, role: UserRole = UserRole.TECHNICIAN) {
        const res = createMockRes();
        const req = createMockReq({ user: createMockPersonnel({ role }), body });
        return bulkHandler()(req, res).then(() => res);
    }

    beforeEach(() => {
        db.user.findMany.mockResolvedValue([]);
        db.part.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) => (
            where.id === 'missing' ? null : { ...part, id: where.id, nextMaintenanceHours: 1500 }
        ));
        db.runningHoursLog.create.mockImplementation(async ({ data }: { data: { reading: number } }) => ({ id: 'log', reading: data.reading }));
        mockGenerateForPart.mockResolvedValue({ id: 'wo-1', workOrderNumber: 'WO-1' });
    });

    it('records each row with the single-reading rules and reports every row on its own', async () => {
        const res = await bulk({
            facilityId: 'facility-1',
            readings: [
                { partId: 'part-a', reading: 1300 },
                { partId: 'part-b', reading: 1000 },
                { partId: 'missing', reading: 1400 },
                { partId: 'part-c', reading: 1480, notes: 'Noon reading' },
            ],
        });

        expect(res.statusCode).toBe(200);
        expect(res.body.data.results).toEqual([
            { partId: 'part-a', ok: true, reading: 1300, hoursRemaining: 200, due: false, workOrder: null },
            expect.objectContaining({ partId: 'part-b', ok: false, code: 'RUNNING_HOURS_READING_INVALID' }),
            expect.objectContaining({ partId: 'missing', ok: false, code: 'PART_NOT_FOUND' }),
            { partId: 'part-c', ok: true, reading: 1480, hoursRemaining: 20, due: true, workOrder: { id: 'wo-1', workOrderNumber: 'WO-1' } },
        ]);
        expect(db.runningHoursLog.create).toHaveBeenCalledTimes(2);
        expect(mockGenerateForPart).toHaveBeenCalledTimes(1);
    });

    it('pins every row to the requested facility on top of the actor scope', async () => {
        await bulk({ facilityId: 'facility-1', readings: [{ partId: 'part-a', reading: 1300 }] });

        expect(assertEntityFacilityAccess).toHaveBeenCalledWith(db, expect.anything(), 'facility-1', null);
        expect(db.part.findFirst.mock.calls[0][0].where.system).toMatchObject({ AND: [{ facilityId: 'facility-1' }] });
    });

    it('never lets a bulk row correct a counter downwards, even for an admin', async () => {
        const res = await bulk({ facilityId: 'facility-1', readings: [{ partId: 'part-a', reading: 10, correction: true }] }, UserRole.ADMIN);

        expect(res.body.data.results[0]).toMatchObject({ ok: false, code: 'RUNNING_HOURS_READING_INVALID' });
        expect(db.part.updateMany).not.toHaveBeenCalled();
    });

    it('rejects invalid and duplicate rows without stopping the others', async () => {
        const res = await bulk({
            facilityId: 'facility-1',
            readings: [
                { partId: 'part-a', reading: 'abc' },
                { partId: 'part-b', reading: 1300 },
                { partId: 'part-b', reading: 1310 },
                null,
            ],
        });

        expect(res.body.data.results.map((row: { ok: boolean; code?: string }) => row.code ?? 'ok')).toEqual([
            'VALIDATION_ERROR', 'ok', 'RUNNING_HOURS_DUPLICATE_ROW', 'VALIDATION_ERROR',
        ]);
    });

    it('reports a row whose counter moved meanwhile, and an unexpected failure, per row', async () => {
        db.part.updateMany.mockResolvedValueOnce({ count: 0 });
        db.runningHoursLog.create
            .mockImplementationOnce(async () => ({ id: 'log', reading: 1300 }))
            .mockRejectedValueOnce(new Error('db down'));

        const res = await bulk({
            facilityId: 'facility-1',
            readings: [{ partId: 'part-a', reading: 1300 }, { partId: 'part-b', reading: 1300 }],
        });

        expect(res.body.data.results).toEqual([
            expect.objectContaining({ partId: 'part-a', ok: false, code: 'RUNNING_HOURS_CONFLICT' }),
            expect.objectContaining({ partId: 'part-b', ok: false, code: 'RUNNING_HOURS_WRITE_FAILED' }),
        ]);
    });

    it('refuses a request without a facility or with too many rows', async () => {
        expect((await bulk({ readings: [{ partId: 'part-a', reading: 1 }] })).statusCode).toBe(400);
        expect((await bulk({ facilityId: 'facility-1', readings: [] })).statusCode).toBe(400);
        const tooMany = Array.from({ length: 201 }, (_, i) => ({ partId: `p-${i}`, reading: 1 }));
        expect((await bulk({ facilityId: 'facility-1', readings: tooMany })).statusCode).toBe(400);
        expect(db.part.findFirst).not.toHaveBeenCalled();
    });

    it('answers the facility scope error for a facility the actor cannot reach', async () => {
        vi.mocked(assertEntityFacilityAccess).mockRejectedValueOnce(
            new FacilityScopeError(403, 'FACILITY_ACCESS_DENIED', 'You do not have access to this facility'),
        );

        const res = await bulk({ facilityId: 'other', readings: [{ partId: 'part-a', reading: 1300 }] });

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('FACILITY_ACCESS_DENIED');
        expect(db.runningHoursLog.create).not.toHaveBeenCalled();
    });

    it('answers 500 when the scope lookup itself fails', async () => {
        vi.mocked(assertEntityFacilityAccess).mockRejectedValueOnce(new Error('db down'));

        const res = await bulk({ facilityId: 'facility-1', readings: [{ partId: 'part-a', reading: 1300 }] });

        expect(res.statusCode).toBe(500);
    });
});

describe('running-hours overview for one facility (UX task 5)', () => {
    const overviewHandler = () => routeHandler('get', '/running-hours/overview');
    function overview(query: Record<string, string | string[]>) {
        const res = createMockRes();
        const req = createMockReq({ user: createMockPersonnel({ role: UserRole.TECHNICIAN }), query });
        return overviewHandler()(req, res).then(() => res);
    }

    it('lists tracked parts of the facility with counter, last reading and hours left', async () => {
        const readAt = new Date('2026-11-28T08:00:00Z');
        db.part.findMany.mockResolvedValue([
            {
                id: 'part-a', name: 'Main engine', partNumber: 'ME-1', currentRunningHours: 1480,
                nextMaintenanceHours: 1500, warningHoursBefore: 50,
                system: { id: 'sys-1', name: 'Propulsion' }, runningHoursLogs: [{ recordedAt: readAt }],
            },
            {
                id: 'part-b', name: 'Generator', partNumber: null, currentRunningHours: 10,
                nextMaintenanceHours: null, warningHoursBefore: 50,
                system: { id: 'sys-2', name: 'Power' }, runningHoursLogs: [],
            },
        ]);

        const res = await overview({ facilityId: 'facility-1' });

        expect(res.body.data).toEqual([
            expect.objectContaining({ id: 'part-a', systemName: 'Propulsion', hoursRemaining: 20, lastReadingAt: readAt }),
            expect.objectContaining({ id: 'part-b', hoursRemaining: null, lastReadingAt: null }),
        ]);
        expect(db.part.findMany.mock.calls[0][0].where).toMatchObject({
            runningHoursEnabled: true,
            deletedAt: null,
            system: { facilityId: 'facility-1', deletedAt: null, facility: { deletedAt: null, isActive: true } },
        });
    });

    it('rejects an array facility selector', async () => {
        expect((await overview({ facilityId: ['a', 'b'] })).statusCode).toBe(400);
        expect(db.part.findMany).not.toHaveBeenCalled();
    });

    it('answers 500 when the read fails', async () => {
        db.part.findMany.mockRejectedValue(new Error('db down'));

        expect((await overview({ facilityId: 'facility-1' })).statusCode).toBe(500);
    });
});

describe('running-hours history of one part', () => {
    const historyHandler = () => routeHandler('get', '/:partId/running-hours');
    function history(role: UserRole) {
        const res = createMockRes();
        const req = createMockReq({ user: createMockPersonnel({ role }), params: { partId: 'part-1' }, query: {} });
        return historyHandler()(req, res).then(() => res);
    }

    beforeEach(() => {
        Object.assign(db.runningHoursLog, {
            findMany: vi.fn().mockResolvedValue([{ id: 'log-1', reading: 1250 }]),
            count: vi.fn().mockResolvedValue(1),
        });
    });

    it('hides who recorded each reading from a REQUESTER without fetching it', async () => {
        const res = await history(UserRole.REQUESTER);

        expect(res.statusCode).toBe(200);
        const query = (db.runningHoursLog as unknown as { findMany: ReturnType<typeof vi.fn> }).findMany.mock.calls[0][0];
        expect(query.include).toBeUndefined();
        expect(query.select).toEqual({
            id: true, reading: true, notes: true, recordedAt: true, createdAt: true, partId: true, companyId: true,
        });
    });

    it('shows the recorder to the other roles', async () => {
        await history(UserRole.TECHNICIAN);

        const query = (db.runningHoursLog as unknown as { findMany: ReturnType<typeof vi.fn> }).findMany.mock.calls[0][0];
        expect(query.include).toEqual({ recordedBy: { select: { id: true, name: true } } });
    });

    it('answers 404 for a part outside the actor scope, like the part detail', async () => {
        db.part.findFirst.mockResolvedValueOnce(null);

        const res = await history(UserRole.REQUESTER);

        expect(res.statusCode).toBe(404);
        expect(res.body.error.code).toBe('PART_NOT_FOUND');
    });

    it('answers a refused scope with its own code instead of 500', async () => {
        db.part.findFirst.mockRejectedValueOnce(
            new FacilityScopeError(403, 'FACILITY_ACCESS_DENIED', 'You do not have access to this facility'),
        );

        const res = await history(UserRole.TECHNICIAN);

        expect(res.statusCode).toBe(403);
        expect(res.body.error.code).toBe('FACILITY_ACCESS_DENIED');
    });
});
