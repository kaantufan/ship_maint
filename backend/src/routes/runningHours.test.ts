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
vi.mock('../services/facilityScopeService', () => ({
    getAccessibleFacilityIds: vi.fn().mockResolvedValue(null),
}));

import runningHoursRouter from './runningHours';

function postHandler() {
    for (const layer of (runningHoursRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (req: unknown, res: unknown) => Promise<void> }> } }> }).stack) {
        if (layer.route?.path === '/:partId/running-hours' && layer.route.methods.post) {
            return layer.route.stack[layer.route.stack.length - 1].handle;
        }
    }
    throw new Error('POST running-hours route not found');
}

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
        expect(db.activityLog.create).not.toHaveBeenCalled();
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
