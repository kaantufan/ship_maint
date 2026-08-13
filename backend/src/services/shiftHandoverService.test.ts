import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { type Shift, type ShiftHandover, UserRole } from '@prisma/client';
import {
    acknowledgeHandover,
    createHandover,
    createShift,
    listShifts,
    transitionShift,
    type HandoverReplay,
    type LockedShift,
    type PublicHandover,
    type CreateHandoverInput,
    type ShiftDb,
    type ShiftListItem,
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

function createRequestFingerprint(expectedVersion: number, criticalNote: string | null = null): string {
    return createHash('sha256').update(JSON.stringify({
        shiftId,
        expectedVersion,
        incomingUserId: 'incoming-1',
        criticalNote,
    })).digest('hex');
}

function expectPublicHandoverShape(value: unknown): void {
    expect(value).not.toHaveProperty('requestFingerprint');
    expect(value).not.toHaveProperty('acknowledgementRequestFingerprint');
    expect(value).not.toHaveProperty('idempotencyKey');
    expect(value).not.toHaveProperty('acknowledgementIdempotencyKey');
}

function sqlText(query: unknown): string {
    if (Array.isArray(query) && query.every((part) => typeof part === 'string')) {
        return query.join(' ');
    }
    if (typeof query === 'object' && query !== null) {
        const strings = Reflect.get(query, 'strings');
        if (Array.isArray(strings) && strings.every((part) => typeof part === 'string')) {
            return strings.join(' ');
        }
    }
    throw new TypeError('Expected a Prisma SQL fixture');
}

function sqlValue(query: unknown, index: number): unknown {
    if (typeof query !== 'object' || query === null) return undefined;
    const values = Reflect.get(query, 'values');
    return Array.isArray(values) ? values[index] : undefined;
}

function mockDb() {
    const db = {
        lockTrace: [] as string[],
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
                idempotencyKey: 'internal-create-key',
                requestFingerprint: 'request-fingerprint',
                acknowledgedAt: null,
                acknowledgementIdempotencyKey: null,
                acknowledgementRequestFingerprint: null,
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
        $queryRaw: vi.fn(),
        $transaction: vi.fn(),
    };
    db.$queryRaw.mockImplementation(async (query: unknown) => {
            const sql = sqlText(query);
            db.lockTrace.push(sql);
            if (sql.includes('pg_advisory_xact_lock')) return [];
            if (sql.includes('FROM "facilities"')) {
                return [await db.facility.findFirst()].filter(Boolean);
            }
            if (sql.includes('FROM "users"')) {
                if (sql.includes('AND "id" =')) {
                    const userId = sqlValue(query, 1) ?? actor.id;
                    return [{
                        id: userId,
                        role: userId === 'incoming-1' ? UserRole.TECHNICIAN : actor.role,
                        isActive: true,
                        deletedAt: null,
                    }];
                }
                const incoming = await db.user.findFirst();
                return [
                    { id: actor.id, role: actor.role, isActive: true, deletedAt: null },
                    incoming,
                ].sort((left, right) => left.id.localeCompare(right.id));
            }
            if (sql.includes('FROM "facility_assignments"')) {
                const assignment = await db.facilityAssignment.findFirst();
                if (!assignment) return [];
                return [actor.id, 'incoming-1']
                    .sort()
                    .map((userId) => ({ userId }));
            }
            if (sql.includes('FROM "shifts"')) return [await db.shift.findFirst()];
            if (sql.includes('FROM "shift_handovers"')) return [await db.shiftHandover.findFirst()].filter(Boolean);
            return [];
        });
    db.$transaction.mockImplementation(async (callback: (transaction: ShiftDb) => unknown) => (
        callback(db as unknown as ShiftDb)
    ));
    return db as typeof db & ShiftDb;
}

describe('shift handover service contract', () => {
    let db: ReturnType<typeof mockDb>;

    beforeEach(() => {
        db = mockDb();
    });

    it('publishes concrete database and public result contracts for every entry point', () => {
        expectTypeOf<Parameters<typeof listShifts>[0]>().toEqualTypeOf<ShiftDb>();
        expectTypeOf(listShifts).returns.resolves.toEqualTypeOf<ShiftListItem[]>();
        expectTypeOf(createShift).returns.resolves.toEqualTypeOf<Shift>();
        expectTypeOf(transitionShift).returns.resolves.toEqualTypeOf<LockedShift>();
        expectTypeOf(createHandover).returns.resolves.toEqualTypeOf<HandoverReplay>();
        expectTypeOf(acknowledgeHandover).returns.resolves.toEqualTypeOf<HandoverReplay>();
        expectTypeOf<PublicHandover>().toEqualTypeOf<Omit<
            ShiftHandover,
            | 'requestFingerprint'
            | 'acknowledgementRequestFingerprint'
            | 'idempotencyKey'
            | 'acknowledgementIdempotencyKey'
        >>();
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

    it('serializes facility timezone binding and shift creation in one transaction', async () => {
        await createShift(db, {
            facilityId,
            startsAt: '2026-11-01T00:00:00-04:00',
            endsAt: '2026-11-01T08:00:00-05:00',
            timezone: 'America/New_York',
        }, actor);

        expect(db.$transaction).toHaveBeenCalledTimes(1);
        expect(db.lockTrace.join('\n')).toContain('pg_advisory_xact_lock');
        expect(db.lockTrace.join('\n')).toMatch(/FROM "facilities"[\s\S]*FOR UPDATE/);
        expect(db.shift.findMany.mock.invocationCallOrder[0])
            .toBeLessThan(db.shift.create.mock.invocationCallOrder[0]);
    });

    it('rechecks the creating actor live role under a user row lock before inserting', async () => {
        db.$queryRaw.mockImplementation(async (query: unknown) => {
            const sql = sqlText(query);
            db.lockTrace.push(sql);
            if (sql.includes('pg_advisory_xact_lock')) return [];
            if (sql.includes('FROM "facilities"')) return [{ id: facilityId }];
            if (sql.includes('FROM "users"')) {
                return [{ id: actor.id, role: UserRole.VIEWER, isActive: true, deletedAt: null }];
            }
            return [];
        });

        await expect(createShift(db, {
            facilityId,
            startsAt: '2026-11-01T00:00:00-04:00',
            endsAt: '2026-11-01T08:00:00-05:00',
            timezone: 'America/New_York',
        }, actor)).rejects.toMatchObject({ code: 'INSUFFICIENT_ROLE' });

        expect(db.shift.create).not.toHaveBeenCalled();
        expect(db.lockTrace.join('\n')).toMatch(/FROM "users"[\s\S]*FOR UPDATE/);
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
            incomingUserId: 'incoming-1',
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
            handovers: [{
                id: handoverId,
                revision: 2,
                idempotencyKey: 'internal-create-key',
                acknowledgementIdempotencyKey: 'internal-ack-key',
                requestFingerprint: 'internal-create-fingerprint',
                acknowledgementRequestFingerprint: 'internal-ack-fingerprint',
            }],
        }]);
        const rows = await listShifts(db, actor, { facilityId });
        expect(rows).toEqual([expect.objectContaining({
            handover: expect.objectContaining({ id: handoverId, revision: 2 }),
        })]);
        expect(rows[0]).not.toHaveProperty('handovers');
        expect(rows[0].handover).not.toHaveProperty('requestFingerprint');
        expect(rows[0].handover).not.toHaveProperty('acknowledgementRequestFingerprint');
        expect(rows[0].handover).not.toHaveProperty('idempotencyKey');
        expect(rows[0].handover).not.toHaveProperty('acknowledgementIdempotencyKey');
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

    it('rejects a null incoming actor before entering the irreversible handover transaction', async () => {
        await expect(createHandover(db, shiftId, {
            incomingUserId: null as unknown as string,
            expectedVersion: 4,
            idempotencyKey: 'handover-missing-incoming',
        }, actor)).rejects.toMatchObject({ code: 'HANDOVER_INCOMING_REQUIRED' });

        expect(db.$transaction).not.toHaveBeenCalled();
        expect(db.shift.updateMany).not.toHaveBeenCalled();
        expect(db.shiftHandover.create).not.toHaveBeenCalled();
    });

    it('rechecks locked active users, assignments and shift before the irreversible CAS', async () => {
        db.$queryRaw.mockImplementation(async (query: unknown) => {
            const sql = sqlText(query);
            db.lockTrace.push(sql);
            if (sql.includes('pg_advisory_xact_lock')) return [];
            if (sql.includes('FROM "facilities"')) return [{ id: facilityId }];
            if (sql.includes('FROM "users"')) return [{
                id: actor.id,
                role: actor.role,
                isActive: true,
                deletedAt: null,
            }];
            if (sql.includes('FROM "facility_assignments"')) return [{ userId: actor.id }];
            if (sql.includes('FROM "shifts"')) return [await db.shift.findFirst()];
            return [];
        });

        await expect(createHandover(db, shiftId, {
            incomingUserId: 'incoming-1',
            expectedVersion: 4,
            idempotencyKey: 'handover-revoked-in-transaction',
        }, actor)).rejects.toMatchObject({ code: 'HANDOVER_INCOMING_NOT_ASSIGNED' });

        expect(db.shift.updateMany).not.toHaveBeenCalled();
        expect(db.shiftHandover.create).not.toHaveBeenCalled();
        expect(db.shiftHandoverAudit.create).not.toHaveBeenCalled();
    });

    it('rechecks the active facility inside the handover transaction', async () => {
        db.facility.findFirst.mockResolvedValueOnce(null);

        await expect(createHandover(db, shiftId, {
            incomingUserId: 'incoming-1',
            expectedVersion: 4,
            idempotencyKey: 'handover-inactive-facility',
        }, actor)).rejects.toMatchObject({ code: 'FACILITY_NOT_FOUND' });

        expect(db.$transaction).toHaveBeenCalledTimes(1);
        expect(db.shift.updateMany).not.toHaveBeenCalled();
        expect(db.shiftHandover.create).not.toHaveBeenCalled();
    });

    it('rechecks the outgoing actor role and active state inside the handover transaction', async () => {
        db.$queryRaw.mockImplementation(async (query: unknown) => {
            const sql = sqlText(query);
            if (sql.includes('pg_advisory_xact_lock')) return [];
            if (sql.includes('FROM "facilities"')) return [{ id: facilityId }];
            if (sql.includes('FROM "users"')) return [
                { id: 'incoming-1', role: UserRole.TECHNICIAN, isActive: true, deletedAt: null },
                { id: actor.id, role: UserRole.VIEWER, isActive: true, deletedAt: null },
            ];
            return [];
        });

        await expect(createHandover(db, shiftId, {
            incomingUserId: 'incoming-1',
            expectedVersion: 4,
            idempotencyKey: 'handover-stale-outgoing-role',
        }, actor)).rejects.toMatchObject({ code: 'HANDOVER_OUTGOING_INVALID' });

        expect(db.shift.updateMany).not.toHaveBeenCalled();
        expect(db.shiftHandover.create).not.toHaveBeenCalled();
    });

    it('rechecks the incoming facility assignment inside the handover transaction', async () => {
        db.$queryRaw.mockImplementation(async (query: unknown) => {
            const sql = sqlText(query);
            if (sql.includes('pg_advisory_xact_lock')) return [];
            if (sql.includes('FROM "facilities"')) return [{ id: facilityId }];
            if (sql.includes('FROM "users"')) return [
                { id: 'incoming-1', role: UserRole.TECHNICIAN, isActive: true, deletedAt: null },
                { id: actor.id, role: actor.role, isActive: true, deletedAt: null },
            ];
            if (sql.includes('FROM "facility_assignments"')) return [{ userId: actor.id }];
            return [];
        });

        await expect(createHandover(db, shiftId, {
            incomingUserId: 'incoming-1',
            expectedVersion: 4,
            idempotencyKey: 'handover-revoked-incoming-assignment',
        }, actor)).rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });

        expect(db.shift.updateMany).not.toHaveBeenCalled();
        expect(db.shiftHandover.create).not.toHaveBeenCalled();
    });

    it('uses the required deterministic lock order before CAS, handover and audit', async () => {
        await createHandover(db, shiftId, {
            incomingUserId: 'incoming-1',
            expectedVersion: 4,
            idempotencyKey: 'handover-lock-order',
        }, actor);

        const trace = db.lockTrace.join('\n');
        expect(trace.indexOf('pg_advisory_xact_lock')).toBeLessThan(trace.indexOf('FROM "facilities"'));
        expect(trace.indexOf('FROM "facilities"')).toBeLessThan(trace.indexOf('FROM "users"'));
        expect(trace.indexOf('FROM "users"')).toBeLessThan(trace.indexOf('FROM "facility_assignments"'));
        expect(trace.indexOf('FROM "facility_assignments"')).toBeLessThan(trace.indexOf('FROM "shifts"'));
        expect(db.lockTrace.find((sql: string) => sql.includes('FROM "users"'))).toContain('ORDER BY "id"');
        expect(db.lockTrace.find((sql: string) => sql.includes('FROM "facility_assignments"')))
            .toContain('ORDER BY "userId"');
        expect(db.shift.updateMany.mock.invocationCallOrder[0])
            .toBeLessThan(db.shiftHandover.create.mock.invocationCallOrder[0]);
        expect(db.shiftHandover.create.mock.invocationCallOrder[0])
            .toBeLessThan(db.shiftHandoverAudit.create.mock.invocationCallOrder[0]);
    });

    it.each([UserRole.VIEWER, UserRole.REQUESTER])(
        'rejects an incoming %s who cannot acknowledge inside the locked transaction',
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

            expect(db.$transaction).toHaveBeenCalledTimes(1);
            expect(db.shift.updateMany).not.toHaveBeenCalled();
        },
    );

    it('rejects a stale handover version inside the transaction before irreversible writes', async () => {
        await expect(createHandover(db, shiftId, {
            incomingUserId: 'incoming-1',
            expectedVersion: 3,
            idempotencyKey: 'handover-stale-preflight',
        }, actor)).rejects.toMatchObject({ code: 'OPTIMISTIC_LOCK' });

        expect(db.$transaction).toHaveBeenCalledTimes(2);
        expect(db.shift.updateMany).not.toHaveBeenCalled();
        expect(db.shiftHandover.create).not.toHaveBeenCalled();
    });

    it('computes open work orders from the server facility scope and ignores client work-order ids', async () => {
        const input = {
            incomingUserId: 'incoming-1',
            criticalNote: 'Keep pump watch.',
            expectedVersion: 4,
            idempotencyKey: 'handover-key-1',
            openWorkOrderIds: ['foreign-client-id'],
        } satisfies CreateHandoverInput;
        const result = await createHandover(db, shiftId, input, actor);

        expect(result).toEqual(expect.objectContaining({ id: handoverId }));
        expectPublicHandoverShape(result);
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
            incomingUserId: 'incoming-1',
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
            incomingUserId: 'incoming-1',
            criticalNote: null,
            requestFingerprint: createRequestFingerprint(4),
            idempotencyKey: 'handover-replay',
            acknowledgementRequestFingerprint: 'internal-ack-fingerprint',
            acknowledgementIdempotencyKey: 'internal-ack-key',
            revision: 1,
            version: 1,
        });
        const replay = await createHandover(db, shiftId, {
            incomingUserId: 'incoming-1',
            expectedVersion: 4,
            idempotencyKey: 'handover-replay',
        }, actor);
        expect(replay.replayed).toBe(true);
        expectPublicHandoverShape(replay);
        expect(db.workOrder.findMany).not.toHaveBeenCalled();
        expect(db.shiftHandover.create).not.toHaveBeenCalled();

        db.shiftHandover.findFirst.mockResolvedValue({
            id: handoverId,
            companyId,
            facilityId,
            shiftId,
            outgoingUserId: 'other-user',
            incomingUserId: 'incoming-1',
            criticalNote: null,
            requestFingerprint: createRequestFingerprint(4),
            idempotencyKey: 'handover-replay',
        });
        await expect(createHandover(db, shiftId, {
            incomingUserId: 'incoming-1',
            expectedVersion: 4,
            idempotencyKey: 'handover-replay',
        }, actor)).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    });

    it('fails closed when a handover idempotency key is reused with different payload', async () => {
        db.shiftHandover.findFirst.mockResolvedValue({
            id: handoverId,
            companyId,
            facilityId,
            shiftId,
            outgoingUserId: actor.id,
            incomingUserId: 'incoming-1',
            criticalNote: 'Original note',
            requestFingerprint: createRequestFingerprint(4, 'Original note'),
            idempotencyKey: 'handover-payload-key',
            revision: 1,
            version: 1,
        });

        await expect(createHandover(db, shiftId, {
            incomingUserId: 'incoming-1',
            criticalNote: 'Different note',
            expectedVersion: 4,
            idempotencyKey: 'handover-payload-key',
        }, actor)).rejects.toMatchObject({ code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' });
    });

    it('turns a same-key handover CAS loser into the committed replay', async () => {
        db.shift.updateMany.mockResolvedValueOnce({ count: 0 });
        db.shiftHandover.findFirst
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({
                id: handoverId,
                companyId,
                facilityId,
                shiftId,
                outgoingUserId: actor.id,
                incomingUserId: 'incoming-1',
                criticalNote: null,
                requestFingerprint: createRequestFingerprint(4),
                idempotencyKey: 'handover-cas-replay',
                revision: 1,
                version: 1,
            });

        await expect(createHandover(db, shiftId, {
            incomingUserId: 'incoming-1',
            expectedVersion: 4,
            idempotencyKey: 'handover-cas-replay',
        }, actor)).resolves.toMatchObject({ id: handoverId, replayed: true });
    });

    it('rechecks live facility assignment before returning a handover catch replay', async () => {
        let transactionCount = 0;
        db.$transaction.mockImplementation(async (callback: (transaction: ShiftDb) => unknown) => {
            transactionCount += 1;
            if (transactionCount === 2) {
                db.facilityAssignment.findFirst.mockResolvedValue(null);
            }
            return callback(db);
        });
        db.shift.updateMany.mockResolvedValueOnce({ count: 0 });
        db.shiftHandover.findFirst
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({
                id: handoverId,
                companyId,
                facilityId,
                shiftId,
                outgoingUserId: actor.id,
                incomingUserId: 'incoming-1',
                criticalNote: null,
                requestFingerprint: createRequestFingerprint(4),
                idempotencyKey: 'handover-catch-revoked',
                revision: 1,
                version: 1,
            });

        await expect(createHandover(db, shiftId, {
            incomingUserId: 'incoming-1',
            expectedVersion: 4,
            idempotencyKey: 'handover-catch-revoked',
        }, actor)).rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });
        expect(db.$transaction).toHaveBeenCalledTimes(2);
    });

    it('propagates a late audit failure so the enclosing transaction can roll back every write', async () => {
        db.shiftHandoverAudit.create.mockRejectedValueOnce(new Error('injected audit failure'));

        await expect(createHandover(db, shiftId, {
            incomingUserId: 'incoming-1',
            expectedVersion: 4,
            idempotencyKey: 'handover-audit-rollback',
        }, actor)).rejects.toThrow('injected audit failure');

        expect(db.shift.updateMany).toHaveBeenCalledTimes(1);
        expect(db.shiftHandover.create).toHaveBeenCalledTimes(1);
        expect(db.shiftHandoverAudit.create).toHaveBeenCalledTimes(1);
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
            idempotencyKey: 'internal-create-key',
            requestFingerprint: 'internal-create-fingerprint',
            acknowledgementIdempotencyKey: 'ack-key-1',
            acknowledgementRequestFingerprint: createHash('sha256').update(JSON.stringify({
                handoverId,
                expectedVersion: 1,
            })).digest('hex'),
        });
        const replay = await acknowledgeHandover(db, handoverId, {
            expectedVersion: 1,
            idempotencyKey: 'ack-key-1',
        }, { ...actor, id: 'incoming-1', role: UserRole.TECHNICIAN });
        expect(replay.replayed).toBe(true);
        expectPublicHandoverShape(replay);
        expect(db.shiftHandover.updateMany).not.toHaveBeenCalled();
    });

    it('rechecks live facility assignment before returning a completed acknowledgement replay', async () => {
        const incomingActor = { ...actor, id: 'incoming-1', role: UserRole.TECHNICIAN };
        db.facilityAssignment.findFirst.mockResolvedValue(null);
        db.shiftHandover.findFirst.mockResolvedValue({
            id: handoverId,
            companyId,
            facilityId,
            shiftId,
            incomingUserId: incomingActor.id,
            version: 2,
            acknowledgedAt: new Date('2026-08-12T10:00:00.000Z'),
            acknowledgementIdempotencyKey: 'ack-revoked-replay',
            acknowledgementRequestFingerprint: null,
        });

        await expect(acknowledgeHandover(db, handoverId, {
            expectedVersion: 1,
            idempotencyKey: 'ack-revoked-replay',
        }, incomingActor)).rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });
    });

    it('turns a same-key acknowledgement CAS loser into the committed replay', async () => {
        const incomingActor = { ...actor, id: 'incoming-1', role: UserRole.TECHNICIAN };
        db.shiftHandover.updateMany.mockResolvedValueOnce({ count: 0 });
        db.shiftHandover.findFirst
            .mockResolvedValueOnce({
                id: handoverId,
                companyId,
                facilityId,
                shiftId,
                incomingUserId: incomingActor.id,
                version: 1,
                acknowledgedAt: null,
                acknowledgementIdempotencyKey: null,
            })
            .mockResolvedValueOnce({
                id: handoverId,
                companyId,
                facilityId,
                shiftId,
                incomingUserId: incomingActor.id,
                version: 2,
                acknowledgedAt: new Date('2026-08-12T10:00:00.000Z'),
                acknowledgementIdempotencyKey: 'ack-cas-replay',
                acknowledgementRequestFingerprint: null,
            });

        await expect(acknowledgeHandover(db, handoverId, {
            expectedVersion: 1,
            idempotencyKey: 'ack-cas-replay',
        }, incomingActor)).resolves.toMatchObject({ id: handoverId, replayed: true });
    });

    it('locks the handover before ACK authorization and persists audit after its CAS', async () => {
        const incomingActor = { ...actor, id: 'incoming-1', role: UserRole.TECHNICIAN };
        db.shiftHandover.findFirst.mockResolvedValue({
            id: handoverId,
            companyId,
            facilityId,
            shiftId,
            revision: 1,
            incomingUserId: incomingActor.id,
            version: 1,
            acknowledgedAt: null,
            acknowledgementIdempotencyKey: null,
        });

        const result = await acknowledgeHandover(db, handoverId, {
            expectedVersion: 1,
            idempotencyKey: 'ack-lock-order',
        }, incomingActor);

        expectPublicHandoverShape(result);
        const trace = db.lockTrace.join('\n');
        expect(trace.indexOf('FROM "shift_handovers"')).toBeLessThan(trace.indexOf('pg_advisory_xact_lock'));
        expect(db.shiftHandover.updateMany.mock.invocationCallOrder[0])
            .toBeLessThan(db.shiftHandoverAudit.create.mock.invocationCallOrder[0]);
    });

    it('fails closed when an acknowledgement key is replayed with another expected version', async () => {
        const incomingActor = { ...actor, id: 'incoming-1', role: UserRole.TECHNICIAN };
        db.shiftHandover.findFirst.mockResolvedValue({
            id: handoverId,
            companyId,
            facilityId,
            shiftId,
            revision: 1,
            incomingUserId: incomingActor.id,
            version: 2,
            acknowledgedAt: new Date('2026-08-12T10:00:00.000Z'),
            acknowledgementIdempotencyKey: 'ack-payload-key',
            acknowledgementRequestFingerprint: null,
        });

        await expect(acknowledgeHandover(db, handoverId, {
            expectedVersion: 2,
            idempotencyKey: 'ack-payload-key',
        }, incomingActor)).rejects.toMatchObject({ code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' });
    });

    it('rechecks the transitioning actor live role under the facility and user locks', async () => {
        db.$queryRaw.mockImplementation(async (query: unknown) => {
            const sql = sqlText(query);
            db.lockTrace.push(sql);
            if (sql.includes('pg_advisory_xact_lock')) return [];
            if (sql.includes('FROM "facilities"')) return [{ id: facilityId }];
            if (sql.includes('FROM "users"')) {
                return [{ id: actor.id, role: UserRole.VIEWER, isActive: true, deletedAt: null }];
            }
            if (sql.includes('FROM "facility_assignments"')) return [{ userId: actor.id }];
            if (sql.includes('FROM "shifts"')) return [await db.shift.findFirst()];
            return [];
        });

        await expect(transitionShift(db, shiftId, {
            status: 'CLOSED',
            expectedVersion: 4,
        }, actor)).rejects.toMatchObject({ code: 'INSUFFICIENT_ROLE' });

        expect(db.shift.updateMany).not.toHaveBeenCalled();
        expect(db.$transaction).toHaveBeenCalledTimes(1);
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
