import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../utils/errors';

export type ShiftActor = {
    id: string;
    companyId: string;
    role: string;
};

export type CreateShiftInput = {
    facilityId: string;
    startsAt: string | Date;
    endsAt: string | Date;
    timezone: string;
};

export type ShiftStatusInput = {
    status: 'PLANNED' | 'ACTIVE' | 'HANDED_OVER' | 'CLOSED';
    expectedVersion: number;
};

export type CreateHandoverInput = {
    incomingUserId?: string;
    criticalNote?: string;
    expectedVersion: number;
    idempotencyKey: string;
    /** Deliberately ignored. Open work orders are always computed by the server. */
    openWorkOrderIds?: string[];
};

export type AcknowledgeHandoverInput = {
    expectedVersion: number;
    idempotencyKey: string;
};

const ADMIN_ROLES = new Set(['ADMIN', 'SUPER_ADMIN']);
const SHIFT_READ_ROLES = new Set(['VIEWER', 'TECHNICIAN', 'MANAGER', 'ADMIN', 'SUPER_ADMIN']);
const SHIFT_MANAGER_ROLES = new Set(['MANAGER', 'ADMIN', 'SUPER_ADMIN']);
const SHIFT_OPERATOR_ROLES = new Set(['TECHNICIAN', 'MANAGER', 'ADMIN', 'SUPER_ADMIN']);
const OPEN_WORK_ORDER_STATUSES = ['OPEN', 'IN_PROGRESS', 'ON_HOLD'] as const;

export class ShiftValidationError extends BadRequestError {
    constructor(message: string, code = 'INVALID_SHIFT') {
        super(message, code);
        this.name = 'ShiftValidationError';
    }
}

export class ShiftAccessError extends ForbiddenError {
    constructor(message = 'You do not have access to this facility') {
        super(message, 'FACILITY_ACCESS_DENIED');
        this.name = 'ShiftAccessError';
    }
}

export class ShiftConflictError extends ConflictError {
    constructor(message: string, code = 'SHIFT_CONFLICT') {
        super(message, code);
        this.name = 'ShiftConflictError';
    }
}

export class OptimisticLockError extends ShiftConflictError {
    constructor(message = 'The shift was modified by another user.') {
        super(message, 'OPTIMISTIC_LOCK');
        this.name = 'OptimisticLockError';
    }
}

type TenantDb = any;

function assertRole(actor: ShiftActor, roles: Set<string>, code = 'INSUFFICIENT_ROLE'): void {
    if (!roles.has(actor.role)) {
        throw new ForbiddenError('You do not have permission to manage shift handovers', code);
    }
}

function assertPositiveVersion(value: unknown): asserts value is number {
    if (!Number.isInteger(value) || (value as number) < 1) {
        throw new ShiftValidationError('expectedVersion must be a positive integer', 'INVALID_SHIFT_VERSION');
    }
}

function normalizedIdempotencyKey(value: unknown): string {
    if (typeof value !== 'string') {
        throw new ShiftValidationError('idempotencyKey is required', 'INVALID_IDEMPOTENCY_KEY');
    }
    const key = value.trim();
    if (!key || key.length > 128) {
        throw new ShiftValidationError('idempotencyKey must be between 1 and 128 characters', 'INVALID_IDEMPOTENCY_KEY');
    }
    return key;
}

function normalizeTimezone(timezone: unknown): string {
    if (typeof timezone !== 'string' || !timezone.trim() || timezone.length > 100) {
        throw new ShiftValidationError('A valid IANA timezone is required', 'INVALID_SHIFT_TIME');
    }
    try {
        // Intl is the platform's IANA timezone database. A fixed offset is
        // intentionally not accepted: the facility timezone must model DST.
        return new Intl.DateTimeFormat('en-US', { timeZone: timezone.trim() })
            .resolvedOptions().timeZone;
    } catch {
        throw new ShiftValidationError('A valid IANA timezone is required', 'INVALID_SHIFT_TIME');
    }
}

function assertInstantMatchesTimezone(
    value: string | Date,
    instant: Date,
    timezone: string,
    field: string,
): void {
    if (value instanceof Date) return;
    const match = value.trim().match(
        /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:[zZ]|[+-]\d{2}:?\d{2})$/,
    );
    if (!match) {
        throw new ShiftValidationError(`${field} must be an ISO timestamp with an explicit UTC offset`, 'INVALID_SHIFT_TIME');
    }

    const expected = [match[1], match[2], match[3], match[4], match[5], match[6] ?? '00'];
    const parts = new Intl.DateTimeFormat('en-US-u-ca-iso8601-nu-latn', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
    }).formatToParts(instant);
    const values = new Map(parts.map((part) => [part.type, part.value]));
    const actual = [
        values.get('year'),
        values.get('month'),
        values.get('day'),
        values.get('hour'),
        values.get('minute'),
        values.get('second'),
    ];
    if (expected.some((part, index) => part !== actual[index])) {
        throw new ShiftValidationError(
            `${field} UTC offset does not match timezone ${timezone} at that instant`,
            'INVALID_SHIFT_TIME',
        );
    }
}

function parseUtcInstant(value: string | Date, field: string): Date {
    if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) {
            throw new ShiftValidationError(`${field} must be a valid timestamp`, 'INVALID_SHIFT_TIME');
        }
        return new Date(value.getTime());
    }
    if (typeof value !== 'string' || !/[zZ]|[+-]\d{2}:?\d{2}$/.test(value.trim())) {
        throw new ShiftValidationError(`${field} must include an explicit UTC offset`, 'INVALID_SHIFT_TIME');
    }
    const instant = new Date(value);
    if (Number.isNaN(instant.getTime())) {
        throw new ShiftValidationError(`${field} must be a valid timestamp`, 'INVALID_SHIFT_TIME');
    }
    return instant;
}

async function assertFacilityAccess(db: TenantDb, actor: ShiftActor, facilityId: string): Promise<void> {
    const facility = await db.facility.findFirst({
        where: { id: facilityId, companyId: actor.companyId, isActive: true, deletedAt: null },
        select: { id: true },
    });
    if (!facility) {
        throw new NotFoundError('Facility not found', 'FACILITY_NOT_FOUND');
    }
    if (ADMIN_ROLES.has(actor.role)) return;

    const assignment = await db.facilityAssignment.findFirst({
        where: { userId: actor.id, facilityId, companyId: actor.companyId },
        select: { userId: true },
    });
    if (!assignment) throw new ShiftAccessError();
}

async function getShiftForActor(db: TenantDb, shiftId: string, actor: ShiftActor): Promise<any> {
    const shift = await db.shift.findFirst({
        where: { id: shiftId, companyId: actor.companyId },
    });
    if (!shift) throw new NotFoundError('Shift not found', 'SHIFT_NOT_FOUND');
    await assertFacilityAccess(db, actor, shift.facilityId);
    return shift;
}

function validTransition(from: string, to: string): boolean {
    const allowed: Record<string, Set<string>> = {
        PLANNED: new Set(['ACTIVE', 'CLOSED']),
        ACTIVE: new Set(['CLOSED']),
        HANDED_OVER: new Set(['CLOSED']),
        CLOSED: new Set(),
    };
    return allowed[from]?.has(to) ?? false;
}

export async function listShifts(
    db: TenantDb,
    actor: ShiftActor,
    filters: { facilityId?: string; from?: string; to?: string } = {},
): Promise<any[]> {
    assertRole(actor, SHIFT_READ_ROLES, 'INSUFFICIENT_ROLE');
    const where: Record<string, unknown> = {
        companyId: actor.companyId,
        facility: { isActive: true, deletedAt: null },
    };
    if (filters.facilityId) {
        await assertFacilityAccess(db, actor, filters.facilityId);
        where.facilityId = filters.facilityId;
    } else if (!ADMIN_ROLES.has(actor.role)) {
        const assignments = await db.facilityAssignment.findMany({
            where: { userId: actor.id, companyId: actor.companyId },
            select: { facilityId: true },
        });
        const facilityIds = assignments.map((row: { facilityId: string }) => row.facilityId);
        if (facilityIds.length === 0) return [];
        where.facilityId = { in: facilityIds };
    }
    if (filters.from) where.startsAt = { gte: parseUtcInstant(filters.from, 'from') };
    if (filters.to) where.endsAt = { lte: parseUtcInstant(filters.to, 'to') };

    const rows = await db.shift.findMany({
        where,
        orderBy: { startsAt: 'asc' },
        include: { handovers: { orderBy: { revision: 'desc' }, take: 1 } },
    });
    return rows.map((shift: any) => {
        const { handovers, ...withoutHistory } = shift;
        return {
            ...withoutHistory,
            handover: handovers?.[0] ?? null,
        };
    });
}

export async function createShift(
    db: TenantDb,
    input: CreateShiftInput,
    actor: ShiftActor,
): Promise<any> {
    assertRole(actor, SHIFT_MANAGER_ROLES);
    if (!input || typeof input.facilityId !== 'string' || !input.facilityId.trim()) {
        throw new ShiftValidationError('facilityId is required', 'INVALID_SHIFT');
    }
    const timezone = normalizeTimezone(input.timezone);
    const startsAt = parseUtcInstant(input.startsAt, 'startsAt');
    const endsAt = parseUtcInstant(input.endsAt, 'endsAt');
    assertInstantMatchesTimezone(input.startsAt, startsAt, timezone, 'startsAt');
    assertInstantMatchesTimezone(input.endsAt, endsAt, timezone, 'endsAt');
    if (endsAt <= startsAt) {
        throw new ShiftValidationError('endsAt must be after startsAt', 'INVALID_SHIFT_TIME');
    }
    await assertFacilityAccess(db, actor, input.facilityId);

    // Facility has no canonical timezone column yet. Bind it fail-closed to the
    // canonical timezone already used by any shift at that facility.
    const facilityTimezones = await db.shift.findMany({
        where: { companyId: actor.companyId, facilityId: input.facilityId },
        distinct: ['timezone'],
        select: { timezone: true },
    });
    if (facilityTimezones.some((row: { timezone: string }) => normalizeTimezone(row.timezone) !== timezone)) {
        throw new ShiftValidationError(
            'Shift timezone does not match the timezone already bound to this facility',
            'SHIFT_TIMEZONE_MISMATCH',
        );
    }

    return db.shift.create({
        data: {
            companyId: actor.companyId,
            facilityId: input.facilityId,
            startsAt,
            endsAt,
            timezone,
            version: 1,
            createdById: actor.id,
        },
    });
}

export async function transitionShift(
    db: TenantDb,
    shiftId: string,
    input: ShiftStatusInput,
    actor: ShiftActor,
): Promise<any> {
    assertRole(actor, SHIFT_MANAGER_ROLES);
    assertPositiveVersion(input?.expectedVersion);
    if (!['PLANNED', 'ACTIVE', 'HANDED_OVER', 'CLOSED'].includes(input?.status)) {
        throw new ShiftValidationError('Unknown shift status', 'INVALID_SHIFT_STATUS');
    }
    if (input.status === 'HANDED_OVER') {
        throw new ShiftConflictError(
            'A shift can only enter handed-over state through the handover workflow',
            'HANDOVER_REQUIRED',
        );
    }
    const shift = await getShiftForActor(db, shiftId, actor);
    if (!validTransition(shift.status, input.status)) {
        throw new ShiftConflictError(`Cannot move a ${shift.status} shift to ${input.status}`, 'INVALID_STATUS_TRANSITION');
    }
    const update = await db.shift.updateMany({
        where: {
            id: shiftId,
            companyId: actor.companyId,
            facilityId: shift.facilityId,
            version: input.expectedVersion,
        },
        data: { status: input.status, version: { increment: 1 } },
    });
    if (update.count !== 1) throw new OptimisticLockError();
    return { ...shift, status: input.status, version: input.expectedVersion + 1 };
}

export async function createHandover(
    db: TenantDb,
    shiftId: string,
    input: CreateHandoverInput,
    actor: ShiftActor,
): Promise<any> {
    assertRole(actor, SHIFT_OPERATOR_ROLES);
    assertPositiveVersion(input?.expectedVersion);
    const idempotencyKey = normalizedIdempotencyKey(input?.idempotencyKey);
    const shift = await getShiftForActor(db, shiftId, actor);

    const existing = await db.shiftHandover.findFirst({
        where: { companyId: actor.companyId, shiftId, idempotencyKey },
    });
    if (existing) {
        if (existing.outgoingUserId !== actor.id) {
            throw new ShiftConflictError('The idempotency key belongs to another actor', 'IDEMPOTENCY_KEY_REUSED');
        }
        return { ...existing, replayed: true };
    }

    if (!['PLANNED', 'ACTIVE'].includes(shift.status)) {
        throw new ShiftConflictError('Only planned or active shifts can be handed over', 'INVALID_STATUS_TRANSITION');
    }
    if (shift.version !== input.expectedVersion) throw new OptimisticLockError();

    if (input.incomingUserId !== undefined) {
        if (input.incomingUserId === actor.id) {
            throw new ShiftValidationError(
                'Incoming actor must be different from the outgoing actor',
                'HANDOVER_INCOMING_SAME_AS_OUTGOING',
            );
        }
        const incoming = await db.user.findFirst({
            where: {
                id: input.incomingUserId,
                companyId: actor.companyId,
                isActive: true,
                deletedAt: null,
            },
            select: { id: true, role: true },
        });
        if (!incoming) throw new ShiftValidationError('Incoming actor is not active in this tenant', 'HANDOVER_INCOMING_NOT_ASSIGNED');
        if (!SHIFT_OPERATOR_ROLES.has(incoming.role)) {
            throw new ShiftValidationError(
                'Incoming actor must have at least the technician role to acknowledge',
                'HANDOVER_INCOMING_ROLE_INVALID',
            );
        }
        const incomingAssignment = await db.facilityAssignment.findFirst({
            where: { userId: input.incomingUserId, facilityId: shift.facilityId, companyId: actor.companyId },
            select: { userId: true },
        });
        if (!incomingAssignment) throw new ShiftAccessError('Incoming actor is not assigned to this facility');
    }

    const openWorkOrders = await db.workOrder.findMany({
        where: {
            companyId: actor.companyId,
            facilityId: shift.facilityId,
            status: { in: [...OPEN_WORK_ORDER_STATUSES] },
            deletedAt: null,
        },
        select: { id: true },
        orderBy: { dueDate: 'asc' },
    });
    const openWorkOrderIds = openWorkOrders.map((row: { id: string }) => row.id);
    const latest = await db.shiftHandover.findFirst({
        where: { companyId: actor.companyId, shiftId },
        orderBy: { revision: 'desc' },
        select: { revision: true },
    });
    const revision = (latest?.revision ?? 0) + 1;

    try {
        return await db.$transaction(async (tx: TenantDb) => {
            const shifted = await tx.shift.updateMany({
                where: {
                    id: shiftId,
                    companyId: actor.companyId,
                    facilityId: shift.facilityId,
                    version: input.expectedVersion,
                    status: { in: ['PLANNED', 'ACTIVE'] },
                },
                data: { status: 'HANDED_OVER', version: { increment: 1 } },
            });
            if (shifted.count !== 1) throw new OptimisticLockError();

            const handover = await tx.shiftHandover.create({
                data: {
                    companyId: actor.companyId,
                    facilityId: shift.facilityId,
                    shiftId,
                    revision,
                    version: 1,
                    outgoingUserId: actor.id,
                    incomingUserId: input.incomingUserId ?? null,
                    openWorkOrderIds,
                    criticalNote: typeof input.criticalNote === 'string' ? input.criticalNote.trim().slice(0, 5000) || null : null,
                    idempotencyKey,
                },
            });
            await tx.shiftHandoverAudit.create({
                data: {
                    companyId: actor.companyId,
                    facilityId: shift.facilityId,
                    shiftId,
                    handoverId: handover.id,
                    revision,
                    action: 'CREATED',
                    actorId: actor.id,
                    metadata: { openWorkOrderIds, incomingUserId: input.incomingUserId ?? null },
                },
            });
            return { ...handover, replayed: false };
        });
    } catch (error) {
        if ((error as { code?: string })?.code === 'P2002') {
            const replay = await db.shiftHandover.findFirst({
                where: { companyId: actor.companyId, shiftId, idempotencyKey },
            });
            if (replay?.outgoingUserId === actor.id) return { ...replay, replayed: true };
            throw new ShiftConflictError('The idempotency key belongs to another actor', 'IDEMPOTENCY_KEY_REUSED');
        }
        throw error;
    }
}

export async function acknowledgeHandover(
    db: TenantDb,
    handoverId: string,
    input: AcknowledgeHandoverInput,
    actor: ShiftActor,
): Promise<any> {
    assertRole(actor, SHIFT_OPERATOR_ROLES);
    assertPositiveVersion(input?.expectedVersion);
    const idempotencyKey = normalizedIdempotencyKey(input?.idempotencyKey);
    const handover = await db.shiftHandover.findFirst({
        where: { id: handoverId, companyId: actor.companyId },
    });
    if (!handover) throw new NotFoundError('Handover not found', 'HANDOVER_NOT_FOUND');
    await assertFacilityAccess(db, actor, handover.facilityId);
    if (handover.incomingUserId !== actor.id) {
        throw new ForbiddenError('Only the assigned incoming actor can acknowledge this handover', 'HANDOVER_ACK_ACTOR_REQUIRED');
    }
    if (handover.acknowledgementIdempotencyKey === idempotencyKey) {
        return { ...handover, replayed: true };
    }
    if (handover.acknowledgedAt) {
        throw new ShiftConflictError('This handover has already been acknowledged', 'HANDOVER_ALREADY_ACKNOWLEDGED');
    }

    const acknowledgedAt = new Date();
    await db.$transaction(async (tx: TenantDb) => {
        const update = await tx.shiftHandover.updateMany({
            where: {
                id: handoverId,
                companyId: actor.companyId,
                facilityId: handover.facilityId,
                version: input.expectedVersion,
                acknowledgedAt: null,
            },
            data: {
                acknowledgedAt,
                acknowledgedById: actor.id,
                acknowledgementIdempotencyKey: idempotencyKey,
                version: { increment: 1 },
            },
        });
        if (update.count !== 1) throw new OptimisticLockError('The handover was modified by another user.');

        await tx.shiftHandoverAudit.create({
            data: {
                companyId: actor.companyId,
                facilityId: handover.facilityId,
                shiftId: handover.shiftId,
                handoverId,
                revision: handover.revision,
                action: 'ACKNOWLEDGED',
                actorId: actor.id,
                metadata: { expectedVersion: input.expectedVersion, idempotencyKey },
            },
        });
    });
    return {
        ...handover,
        acknowledgedAt,
        acknowledgedById: actor.id,
        acknowledgementIdempotencyKey: idempotencyKey,
        version: input.expectedVersion + 1,
        replayed: false,
    };
}
