import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserRole } from '@prisma/client';
import {
    acknowledgeHandover,
    createHandover,
    createShift,
    listShifts,
    transitionShift,
} from './shiftHandoverService';

const companyId = 'company-1';
const facilityId = 'facility-1';
const shiftId = 'shift-1';
const handoverId = 'handover-1';
const actor = {
    id: 'user-1',
    companyId,
    role: UserRole.MANAGER,
};

function mockDb() {
    const db: any = {
        facility: {
            findFirst: vi.fn().mockResolvedValue({
                id: facilityId,
                companyId,
                isActive: true,
                deletedAt: null,
                timezone: 'America/New_York',
            }),
        },
        facilityAssignment: {
            findFirst: vi.fn().mockResolvedValue({
                userId: actor.id,
                facilityId,
                companyId,
                isActive: true,
            }),
        },
        user: {
            findFirst: vi.fn().mockResolvedValue({
                id: 'incoming-1',
                companyId,
                role: UserRole.TECHNICIAN,
                isActive: true,
                deletedAt: null,
            }),
        },
        shift: {
            findFirst: vi.fn().mockResolvedValue({
                id: shiftId,
                companyId,
                facilityId,
                startsAt: new Date('2026-11-01T04:00:00.000Z'),
                endsAt: new Date('2026-11-01T12:00:00.000Z'),
                timezone: 'America/New_York',
                status: 'ACTIVE',
                version: 4,
            }),
            findMany: vi.fn().mockResolvedValue([]),
            create: vi.fn().mockResolvedValue({
                id: shiftId,
                companyId,
                facilityId,
                version: 1,
            }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        shiftHandover: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({
                id: handoverId,
                companyId,
                facilityId,
                shiftId,
                revision: 1,
                version: 1,
                incomingUserId: 'incoming-1',
                acknowledgedAt: null,
            }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        shiftHandoverAudit: {
            create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
        },
        workOrder: {
            findMany: vi.fn().mockResolvedValue([
                { id: 'wo-1' },
                { id: 'wo-2' },
            ]),
        },
        $transaction: vi.fn().mockImplementation(async (callback: any) => callback(db)),
    };
    return db;
}

describe('shift handover service contract', () => {
    let db: any;

    beforeEach(() => {
        db = mockDb();
    });

    it('rejects a timezone-less local timestamp instead of guessing the server timezone', async () => {
        await expect(createShift(db, {
            facilityId,
            startsAt: '2026-11-01T00:00:00',
            endsAt: '2026-11-01T08:00:00-05:00',
            timezone: 'America/New_York',
        }, actor)).rejects.toMatchObject({ code: 'INVALID_SHIFT_TIME' });
        expect(db.shift.create).not.toHaveBeenCalled();
    });

    it('stores UTC instants while retaining the facility IANA timezone for DST interpretation', async () => {
        await createShift(db, {
            facilityId,
            startsAt: '2026-11-01T00:00:00-04:00',
            endsAt: '2026-11-01T08:00:00-05:00',
            timezone: 'America/New_York',
        }, actor);

        expect(db.shift.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                companyId,
                facilityId,
                timezone: 'America/New_York',
                startsAt: new Date('2026-11-01T04:00:00.000Z'),
                endsAt: new Date('2026-11-01T13:00:00.000Z'),
                createdById: actor.id,
                version: 1,
            }),
        }));
    });

    it('rejects an explicit offset that does not match the IANA timezone at the DST instant', async () => {
        await expect(createShift(db, {
            facilityId,
            // New York is still UTC-04:00 at local midnight before the fall-back.
            startsAt: '2026-11-01T00:00:00-05:00',
            endsAt: '2026-11-01T08:00:00-05:00',
            timezone: 'America/New_York',
        }, actor)).rejects.toMatchObject({ code: 'INVALID_SHIFT_TIME' });

        expect(db.shift.create).not.toHaveBeenCalled();
    });

    it('fails closed when a facility already has shifts bound to a different timezone', async () => {
        db.shift.findMany.mockResolvedValueOnce([{ timezone: 'Europe/Istanbul' }]);

        await expect(createShift(db, {
            facilityId,
            startsAt: '2026-11-01T00:00:00-04:00',
            endsAt: '2026-11-01T08:00:00-05:00',
            timezone: 'America/New_York',
        }, actor)).rejects.toMatchObject({ code: 'SHIFT_TIMEZONE_MISMATCH' });

        expect(db.shift.create).not.toHaveBeenCalled();
    });

    it.each([UserRole.VIEWER, UserRole.REQUESTER])(
        'denies %s from creating a shift even when direct service entry bypasses middleware',
        async (role) => {
            await expect(createShift(db, {
                facilityId,
                startsAt: '2026-11-01T00:00:00-04:00',
                endsAt: '2026-11-01T08:00:00-05:00',
                timezone: 'America/New_York',
            }, { ...actor, role })).rejects.toMatchObject({
                statusCode: 403,
                code: 'INSUFFICIENT_ROLE',
            });
            expect(db.shift.create).not.toHaveBeenCalled();
        },
    );

    it('fails closed for a deleted or foreign facility before reading or writing shifts', async () => {
        db.facility.findFirst.mockResolvedValue(null);
        await expect(createShift(db, {
            facilityId,
            startsAt: '2026-11-01T00:00:00-04:00',
            endsAt: '2026-11-01T08:00:00-05:00',
            timezone: 'America/New_York',
        }, actor)).rejects.toMatchObject({ statusCode: 404, code: 'FACILITY_NOT_FOUND' });
        expect(db.shift.create).not.toHaveBeenCalled();
    });

    it('denies a technician with no assignment even when the facility is in the same tenant', async () => {
        db.facilityAssignment.findFirst.mockResolvedValue(null);
        await expect(createHandover(db, shiftId, {
            expectedVersion: 4,
            idempotencyKey: 'handover-unassigned',
        }, { ...actor, role: UserRole.TECHNICIAN })).rejects.toMatchObject({
            statusCode: 403,
            code: 'FACILITY_ACCESS_DENIED',
        });
        expect(db.shiftHandover.create).not.toHaveBeenCalled();
    });

    it('denies a requester from reading shift handovers even when assigned to the facility', async () => {
        await expect(listShifts(db, { ...actor, role: UserRole.REQUESTER }, { facilityId }))
            .rejects.toMatchObject({ statusCode: 403, code: 'INSUFFICIENT_ROLE' });
        expect(db.shift.findMany).not.toHaveBeenCalled();
    });

    it('returns only the current immutable handover revision in the client contract', async () => {
        db.shift.findMany.mockResolvedValueOnce([{
            id: shiftId,
            companyId,
            facilityId,
            handovers: [{ id: handoverId, revision: 2 }],
        }]);
        const rows = await listShifts(db, actor, { facilityId });
        expect(rows).toEqual([expect.objectContaining({ handover: { id: handoverId, revision: 2 } })]);
        expect(rows[0]).not.toHaveProperty('handovers');
    });

    it('filters organization-wide shift lists through active, non-deleted facilities', async () => {
        await listShifts(db, { ...actor, role: UserRole.ADMIN });

        expect(db.shift.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                companyId,
                facility: { isActive: true, deletedAt: null },
            }),
        }));
    });

    it('rejects assigning the outgoing actor as the incoming actor before a transaction starts', async () => {
        await expect(createHandover(db, shiftId, {
            incomingUserId: actor.id,
            expectedVersion: 4,
            idempotencyKey: 'handover-self',
        }, actor)).rejects.toMatchObject({ code: 'HANDOVER_INCOMING_SAME_AS_OUTGOING' });

        expect(db.$transaction).not.toHaveBeenCalled();
        expect(db.shift.updateMany).not.toHaveBeenCalled();
    });

    it.each([UserRole.VIEWER, UserRole.REQUESTER])(
        'rejects an incoming %s who cannot acknowledge before a transaction starts',
        async (role) => {
            db.user.findFirst.mockResolvedValueOnce({
                id: 'incoming-1',
                companyId,
                role,
                isActive: true,
                deletedAt: null,
            });

            await expect(createHandover(db, shiftId, {
                incomingUserId: 'incoming-1',
                expectedVersion: 4,
                idempotencyKey: `handover-role-${role}`,
            }, actor)).rejects.toMatchObject({ code: 'HANDOVER_INCOMING_ROLE_INVALID' });

            expect(db.$transaction).not.toHaveBeenCalled();
            expect(db.shift.updateMany).not.toHaveBeenCalled();
        },
    );

    it('rejects a stale handover version before a transaction can make the shift irreversible', async () => {
        await expect(createHandover(db, shiftId, {
            expectedVersion: 3,
            idempotencyKey: 'handover-stale-preflight',
        }, actor)).rejects.toMatchObject({ code: 'OPTIMISTIC_LOCK' });

        expect(db.$transaction).not.toHaveBeenCalled();
        expect(db.shift.updateMany).not.toHaveBeenCalled();
        expect(db.shiftHandover.create).not.toHaveBeenCalled();
    });

    it('computes open work orders from the server facility scope and ignores client work-order ids', async () => {
        const result = await createHandover(db, shiftId, {
            incomingUserId: 'incoming-1',
            criticalNote: 'Keep pump watch.',
            expectedVersion: 4,
            idempotencyKey: 'handover-key-1',
            openWorkOrderIds: ['foreign-client-id'],
        } as any, actor);

        expect(result).toEqual(expect.objectContaining({ id: handoverId }));
        expect(db.workOrder.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                companyId,
                facilityId,
                status: { in: ['OPEN', 'IN_PROGRESS', 'ON_HOLD'] },
            }),
            select: { id: true },
        }));
        expect(db.shiftHandover.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                openWorkOrderIds: ['wo-1', 'wo-2'],
                outgoingUserId: actor.id,
                idempotencyKey: 'handover-key-1',
            }),
        }));
        expect(db.shiftHandover.create.mock.calls[0][0].data.openWorkOrderIds)
            .not.toContain('foreign-client-id');
    });

    it('uses a version predicate for handover creation and writes an immutable audit actor', async () => {
        await createHandover(db, shiftId, {
            expectedVersion: 4,
            idempotencyKey: 'handover-key-2',
        }, actor);

        expect(db.shift.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({ id: shiftId, companyId, version: 4 }),
            data: expect.objectContaining({ version: { increment: 1 } }),
        }));
        expect(db.shiftHandoverAudit.create).toHaveBeenCalledWith(expect.objectContaining({
            data: expect.objectContaining({
                companyId,
                facilityId,
                shiftId,
                handoverId,
                actorId: actor.id,
                action: 'CREATED',
            }),
        }));
    });

    it('replays a completed handover only for the same tenant actor and key', async () => {
        db.shift.findFirst.mockResolvedValue({
            id: shiftId,
            companyId,
            facilityId,
            status: 'HANDED_OVER',
            version: 5,
        });
        db.shiftHandover.findFirst.mockResolvedValue({
            id: handoverId,
            companyId,
            facilityId,
            shiftId,
            outgoingUserId: actor.id,
            idempotencyKey: 'handover-replay',
            revision: 1,
            version: 1,
        });
        const replay = await createHandover(db, shiftId, {
            expectedVersion: 4,
            idempotencyKey: 'handover-replay',
        }, actor);
        expect(replay.replayed).toBe(true);
        expect(db.workOrder.findMany).not.toHaveBeenCalled();
        expect(db.shiftHandover.create).not.toHaveBeenCalled();

        db.shiftHandover.findFirst.mockResolvedValue({
            id: handoverId,
            companyId,
            facilityId,
            shiftId,
            outgoingUserId: 'other-user',
            idempotencyKey: 'handover-replay',
        });
        await expect(createHandover(db, shiftId, {
            expectedVersion: 4,
            idempotencyKey: 'handover-replay',
        }, actor)).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    });

    it('rejects a stale handover version before writing or accepting an acknowledgement', async () => {
        db.shiftHandover.findFirst.mockResolvedValue({
            id: handoverId,
            companyId,
            facilityId,
            shiftId,
            incomingUserId: 'incoming-1',
            version: 1,
            acknowledgedAt: null,
            acknowledgementIdempotencyKey: null,
        });
        db.shiftHandover.updateMany.mockResolvedValue({ count: 0 });
        await expect(acknowledgeHandover(db, handoverId, {
            expectedVersion: 1,
            idempotencyKey: 'ack-key-1',
        }, { ...actor, id: 'incoming-1', role: UserRole.TECHNICIAN })).rejects.toMatchObject({
            statusCode: 409,
            code: 'OPTIMISTIC_LOCK',
        });
        expect(db.shiftHandoverAudit.create).not.toHaveBeenCalled();
    });

    it('requires the assigned incoming actor and replays an acknowledgement by key only', async () => {
        db.shiftHandover.findFirst.mockResolvedValue({
            id: handoverId,
            companyId,
            facilityId,
            shiftId,
            incomingUserId: 'incoming-1',
            version: 1,
            acknowledgedAt: null,
            acknowledgementIdempotencyKey: null,
        });
        await expect(acknowledgeHandover(db, handoverId, {
            expectedVersion: 1,
            idempotencyKey: 'ack-key-1',
        }, { ...actor, id: 'not-incoming', role: UserRole.TECHNICIAN })).rejects.toMatchObject({
            statusCode: 403,
            code: 'HANDOVER_ACK_ACTOR_REQUIRED',
        });

        db.shiftHandover.findFirst.mockResolvedValue({
            id: handoverId,
            companyId,
            facilityId,
            shiftId,
            incomingUserId: 'incoming-1',
            version: 2,
            acknowledgedAt: new Date('2026-08-12T10:00:00.000Z'),
            acknowledgementIdempotencyKey: 'ack-key-1',
        });
        const replay = await acknowledgeHandover(db, handoverId, {
            expectedVersion: 2,
            idempotencyKey: 'ack-key-1',
        }, { ...actor, id: 'incoming-1', role: UserRole.TECHNICIAN });
        expect(replay.replayed).toBe(true);
        expect(db.shiftHandover.updateMany).not.toHaveBeenCalled();
    });

    it('does not allow a client to move a shift backwards through an invalid status transition', async () => {
        db.shift.findFirst.mockResolvedValue({
            id: shiftId,
            companyId,
            facilityId,
            status: 'HANDED_OVER',
            version: 5,
        });
        await expect(transitionShift(db, shiftId, {
            status: 'ACTIVE',
            expectedVersion: 5,
        }, actor)).rejects.toMatchObject({
            statusCode: 409,
            code: 'INVALID_STATUS_TRANSITION',
        });
        expect(db.shift.updateMany).not.toHaveBeenCalled();
    });

    it('does not allow the generic status endpoint to bypass handover validation', async () => {
        await expect(transitionShift(db, shiftId, {
            status: 'HANDED_OVER',
            expectedVersion: 4,
        }, actor)).rejects.toMatchObject({
            statusCode: 409,
            code: 'HANDOVER_REQUIRED',
        });

        expect(db.shift.updateMany).not.toHaveBeenCalled();
        expect(db.$transaction).not.toHaveBeenCalled();
    });
});
