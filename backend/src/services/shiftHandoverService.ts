import { createHash } from 'node:crypto';
import type {
    Facility,
    FacilityAssignment,
    Shift,
    ShiftHandover,
    User,
} from '@prisma/client';
import type { TenantPrismaClient } from '../config/tenantPrisma';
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
    incomingUserId: string;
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

type ShiftTransaction = Pick<
    TenantPrismaClient,
    '$queryRaw' | 'shift' | 'shiftHandover' | 'shiftHandoverAudit' | 'workOrder'
>;

export type ShiftDb = Pick<
    TenantPrismaClient,
    '$transaction' | 'facility' | 'facilityAssignment' | 'shift'
>;

export type LockedShift = Pick<
    Shift,
    | 'id'
    | 'companyId'
    | 'facilityId'
    | 'startsAt'
    | 'endsAt'
    | 'timezone'
    | 'status'
    | 'version'
    | 'createdById'
    | 'createdAt'
    | 'updatedAt'
>;

export type PublicHandover = Omit<
    ShiftHandover,
    | 'requestFingerprint'
    | 'acknowledgementRequestFingerprint'
    | 'idempotencyKey'
    | 'acknowledgementIdempotencyKey'
>;

export type HandoverReplay = PublicHandover & { replayed: boolean };

export type ShiftListItem = Shift & { handover: PublicHandover | null };

type AdvisoryLockRow = { lock: string };
type LockedFacility = Pick<Facility, 'id'>;
type LockedUser = Pick<User, 'id' | 'role' | 'isActive' | 'deletedAt'>;
type LockedFacilityAssignment = Pick<FacilityAssignment, 'userId'>;

function assertRole(actor: ShiftActor, roles: Set<string>, code = 'INSUFFICIENT_ROLE'): void {
    if (!roles.has(actor.role)) {
        throw new ForbiddenError('You do not have permission to manage shift handovers', code);
    }
}

function assertPositiveVersion(value: unknown): asserts value is number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
        throw new ShiftValidationError('expectedVersion must be a positive integer', 'INVALID_SHIFT_VERSION');
    }
}

function hasErrorCode(error: unknown, code: string): boolean {
    return typeof error === 'object'
        && error !== null
        && 'code' in error
        && error.code === code;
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

function normalizedCriticalNote(value: unknown): string | null {
    return typeof value === 'string' ? value.trim().slice(0, 5000) || null : null;
}

function requestFingerprint(value: Record<string, unknown>): string {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function publicHandover(handover: ShiftHandover): PublicHandover {
    return {
        id: handover.id,
        companyId: handover.companyId,
        facilityId: handover.facilityId,
        shiftId: handover.shiftId,
        revision: handover.revision,
        version: handover.version,
        outgoingUserId: handover.outgoingUserId,
        incomingUserId: handover.incomingUserId,
        openWorkOrderIds: handover.openWorkOrderIds,
        criticalNote: handover.criticalNote,
        acknowledgedAt: handover.acknowledgedAt,
        acknowledgedById: handover.acknowledgedById,
        createdAt: handover.createdAt,
        updatedAt: handover.updatedAt,
    };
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

async function assertFacilityAccess(db: ShiftDb, actor: ShiftActor, facilityId: string): Promise<void> {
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

async function lockFacilityBoundary(tx: ShiftTransaction, companyId: string, facilityId: string): Promise<void> {
    await tx.$queryRaw<AdvisoryLockRow[]>`
        SELECT pg_advisory_xact_lock(
            hashtextextended(${companyId} || ':' || ${facilityId}, 0)
        )::text AS "lock"
    `;
    const facilities = await tx.$queryRaw<LockedFacility[]>`
        SELECT "id"
        FROM "facilities"
        WHERE "companyId" = ${companyId}
          AND "id" = ${facilityId}
          AND "isActive" = TRUE
          AND "deletedAt" IS NULL
        FOR UPDATE
    `;
    if (facilities.length !== 1) {
        throw new NotFoundError('Facility not found', 'FACILITY_NOT_FOUND');
    }
}

async function lockHandoverUsers(
    tx: ShiftTransaction,
    companyId: string,
    outgoingUserId: string,
    incomingUserId: string,
): Promise<Map<string, LockedUser>> {
    const users = await tx.$queryRaw<LockedUser[]>`
        SELECT "id", "role"::text AS "role", "isActive", "deletedAt"
        FROM "users"
        WHERE "companyId" = ${companyId}
          AND "id" IN (${outgoingUserId}, ${incomingUserId})
        ORDER BY "id"
        FOR UPDATE
    `;
    return new Map(users.map((user) => [user.id, user]));
}

async function lockSingleUser(tx: ShiftTransaction, companyId: string, userId: string): Promise<LockedUser | null> {
    const users = await tx.$queryRaw<LockedUser[]>`
        SELECT "id", "role"::text AS "role", "isActive", "deletedAt"
        FROM "users"
        WHERE "companyId" = ${companyId}
          AND "id" = ${userId}
        ORDER BY "id"
        FOR UPDATE
    `;
    return users[0] ?? null;
}

async function lockFacilityAssignments(
    tx: ShiftTransaction,
    companyId: string,
    facilityId: string,
    userIds: string[],
): Promise<Set<string>> {
    const ordered = [...userIds].sort();
    const firstUserId = ordered[0];
    const secondUserId = ordered[1] ?? ordered[0];
    const assignments = await tx.$queryRaw<LockedFacilityAssignment[]>`
        SELECT "userId"
        FROM "facility_assignments"
        WHERE "companyId" = ${companyId}
          AND "facilityId" = ${facilityId}
          AND "userId" IN (${firstUserId}, ${secondUserId})
        ORDER BY "userId"
        FOR UPDATE
    `;
    return new Set(assignments.map((assignment) => assignment.userId));
}

function isActiveOperator(user: LockedUser | null | undefined): user is LockedUser {
    return Boolean(user && user.isActive && !user.deletedAt && SHIFT_OPERATOR_ROLES.has(user.role));
}

function assertActiveRole(user: LockedUser | null, roles: Set<string>): asserts user is LockedUser {
    if (!user || !user.isActive || user.deletedAt || !roles.has(user.role)) {
        throw new ForbiddenError('You do not have permission to manage shift handovers', 'INSUFFICIENT_ROLE');
    }
}

async function authorizeLockedActor(
    tx: ShiftTransaction,
    actor: ShiftActor,
    facilityId: string,
    roles: Set<string>,
): Promise<LockedUser> {
    await lockFacilityBoundary(tx, actor.companyId, facilityId);
    const lockedActor = await lockSingleUser(tx, actor.companyId, actor.id);
    assertActiveRole(lockedActor, roles);
    if (!ADMIN_ROLES.has(lockedActor.role)) {
        const assignments = await lockFacilityAssignments(
            tx,
            actor.companyId,
            facilityId,
            [actor.id],
        );
        if (!assignments.has(actor.id)) throw new ShiftAccessError();
    }
    return lockedActor;
}

async function lockShift(
    tx: ShiftTransaction,
    companyId: string,
    facilityId: string,
    shiftId: string,
): Promise<LockedShift> {
    const shifts = await tx.$queryRaw<LockedShift[]>`
        SELECT "id", "companyId", "facilityId", "startsAt", "endsAt", "timezone",
               "status"::text AS "status", "version", "createdById", "createdAt", "updatedAt"
        FROM "shifts"
        WHERE "companyId" = ${companyId}
          AND "facilityId" = ${facilityId}
          AND "id" = ${shiftId}
        FOR UPDATE
    `;
    if (shifts.length !== 1) throw new NotFoundError('Shift not found', 'SHIFT_NOT_FOUND');
    return shifts[0];
}

async function lockHandover(
    tx: ShiftTransaction,
    companyId: string,
    handoverId: string,
): Promise<ShiftHandover> {
    const handovers = await tx.$queryRaw<ShiftHandover[]>`
        SELECT *
        FROM "shift_handovers"
        WHERE "companyId" = ${companyId}
          AND "id" = ${handoverId}
        FOR UPDATE
    `;
    if (handovers.length !== 1) throw new NotFoundError('Handover not found', 'HANDOVER_NOT_FOUND');
    return handovers[0];
}

function replayHandover(
    existing: ShiftHandover,
    actorId: string,
    fingerprint: string,
): HandoverReplay {
    if (existing.outgoingUserId !== actorId) {
        throw new ShiftConflictError('The idempotency key belongs to another actor', 'IDEMPOTENCY_KEY_REUSED');
    }
    if (existing.requestFingerprint !== fingerprint) {
        throw new ShiftConflictError('The idempotency key was reused with a different payload', 'IDEMPOTENCY_PAYLOAD_MISMATCH');
    }
    return { ...publicHandover(existing), replayed: true };
}

async function authorizeLockedHandoverActors(
    tx: ShiftTransaction,
    actor: ShiftActor,
    facilityId: string,
    incomingUserId: string,
): Promise<void> {
    await lockFacilityBoundary(tx, actor.companyId, facilityId);
    const users = await lockHandoverUsers(tx, actor.companyId, actor.id, incomingUserId);
    const outgoing = users.get(actor.id);
    if (!isActiveOperator(outgoing)) {
        throw new ForbiddenError('Outgoing actor is not an active shift operator', 'HANDOVER_OUTGOING_INVALID');
    }
    const incoming = users.get(incomingUserId);
    if (!incoming || !incoming.isActive || incoming.deletedAt) {
        throw new ShiftValidationError(
            'Incoming actor is not active in this tenant',
            'HANDOVER_INCOMING_NOT_ASSIGNED',
        );
    }
    if (!SHIFT_OPERATOR_ROLES.has(incoming.role)) {
        throw new ShiftValidationError(
            'Incoming actor must have at least the technician role to acknowledge',
            'HANDOVER_INCOMING_ROLE_INVALID',
        );
    }

    const assignments = await lockFacilityAssignments(
        tx,
        actor.companyId,
        facilityId,
        [actor.id, incomingUserId],
    );
    if (!ADMIN_ROLES.has(outgoing.role) && !assignments.has(actor.id)) {
        throw new ShiftAccessError();
    }
    if (!assignments.has(incomingUserId)) {
        throw new ShiftAccessError('Incoming actor is not assigned to this facility');
    }
}

async function replayHandoverWithLiveAuthorization(
    db: ShiftDb,
    shiftId: string,
    facilityId: string,
    incomingUserId: string,
    idempotencyKey: string,
    fingerprint: string,
    actor: ShiftActor,
): Promise<HandoverReplay | null> {
    return db.$transaction(async (tx) => {
        await authorizeLockedHandoverActors(tx, actor, facilityId, incomingUserId);
        await lockShift(tx, actor.companyId, facilityId, shiftId);
        const replay = await tx.shiftHandover.findFirst({
            where: { companyId: actor.companyId, shiftId, idempotencyKey },
        });
        return replay ? replayHandover(replay, actor.id, fingerprint) : null;
    });
}

function replayAcknowledgement(
    existing: ShiftHandover,
    actorId: string,
    fingerprint: string,
    expectedVersion: number,
): HandoverReplay {
    if (existing.incomingUserId !== actorId) {
        throw new ForbiddenError('Only the assigned incoming actor can acknowledge this handover', 'HANDOVER_ACK_ACTOR_REQUIRED');
    }
    const payloadMatches = existing.acknowledgementRequestFingerprint
        ? existing.acknowledgementRequestFingerprint === fingerprint
        : existing.version === expectedVersion + 1;
    if (!payloadMatches) {
        throw new ShiftConflictError('The idempotency key was reused with a different payload', 'IDEMPOTENCY_PAYLOAD_MISMATCH');
    }
    return { ...publicHandover(existing), replayed: true };
}

async function authorizeLockedAcknowledgementActor(
    tx: ShiftTransaction,
    handover: ShiftHandover,
    actor: ShiftActor,
): Promise<void> {
    await lockFacilityBoundary(tx, actor.companyId, handover.facilityId);
    const lockedActor = await lockSingleUser(tx, actor.companyId, actor.id);
    if (!isActiveOperator(lockedActor)) {
        throw new ForbiddenError('Incoming actor is not an active shift operator', 'HANDOVER_ACK_ACTOR_INVALID');
    }
    if (!ADMIN_ROLES.has(lockedActor.role)) {
        const assignments = await lockFacilityAssignments(
            tx,
            actor.companyId,
            handover.facilityId,
            [actor.id],
        );
        if (!assignments.has(actor.id)) throw new ShiftAccessError();
    }
}

async function replayAcknowledgementWithLiveAuthorization(
    db: ShiftDb,
    handoverId: string,
    idempotencyKey: string,
    fingerprint: string,
    expectedVersion: number,
    actor: ShiftActor,
): Promise<HandoverReplay | null> {
    return db.$transaction(async (tx) => {
        const handover = await lockHandover(tx, actor.companyId, handoverId);
        if (handover.incomingUserId !== actor.id) {
            throw new ForbiddenError(
                'Only the assigned incoming actor can acknowledge this handover',
                'HANDOVER_ACK_ACTOR_REQUIRED',
            );
        }
        await authorizeLockedAcknowledgementActor(tx, handover, actor);
        return handover.acknowledgementIdempotencyKey === idempotencyKey
            ? replayAcknowledgement(handover, actor.id, fingerprint, expectedVersion)
            : null;
    });
}

function validTransition(from: Shift['status'], to: Shift['status']): boolean {
    const allowed: Record<string, Set<string>> = {
        PLANNED: new Set(['ACTIVE', 'CLOSED']),
        ACTIVE: new Set(['CLOSED']),
        HANDED_OVER: new Set(['CLOSED']),
        CLOSED: new Set(),
    };
    return allowed[from]?.has(to) ?? false;
}

export async function listShifts(
    db: ShiftDb,
    actor: ShiftActor,
    filters: { facilityId?: string; from?: string; to?: string } = {},
): Promise<ShiftListItem[]> {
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
    return rows.map((shift) => {
        const { handovers, ...withoutHistory } = shift;
        return {
            ...withoutHistory,
            handover: handovers[0] ? publicHandover(handovers[0]) : null,
        };
    });
}

export async function createShift(
    db: ShiftDb,
    input: CreateShiftInput,
    actor: ShiftActor,
): Promise<Shift> {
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
    return db.$transaction(async (tx) => {
        await authorizeLockedActor(tx, actor, input.facilityId, SHIFT_MANAGER_ROLES);

        // The locked facility row serializes the first binding and every later
        // check without introducing a second source of timezone truth.
        const facilityTimezones = await tx.shift.findMany({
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

        return tx.shift.create({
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
    });
}

export async function transitionShift(
    db: ShiftDb,
    shiftId: string,
    input: ShiftStatusInput,
    actor: ShiftActor,
): Promise<LockedShift> {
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
    const shiftHint = await db.shift.findFirst({
        where: { id: shiftId, companyId: actor.companyId },
        select: { facilityId: true },
    });
    if (!shiftHint) throw new NotFoundError('Shift not found', 'SHIFT_NOT_FOUND');

    return db.$transaction(async (tx) => {
        await authorizeLockedActor(tx, actor, shiftHint.facilityId, SHIFT_MANAGER_ROLES);
        const shift = await lockShift(tx, actor.companyId, shiftHint.facilityId, shiftId);
        if (!validTransition(shift.status, input.status)) {
            throw new ShiftConflictError(`Cannot move a ${shift.status} shift to ${input.status}`, 'INVALID_STATUS_TRANSITION');
        }
        if (shift.version !== input.expectedVersion) throw new OptimisticLockError();

        const update = await tx.shift.updateMany({
            where: {
                id: shiftId,
                companyId: actor.companyId,
                facilityId: shift.facilityId,
                version: input.expectedVersion,
                status: shift.status,
            },
            data: { status: input.status, version: { increment: 1 } },
        });
        if (update.count !== 1) throw new OptimisticLockError();
        return { ...shift, status: input.status, version: input.expectedVersion + 1 };
    });
}

export async function createHandover(
    db: ShiftDb,
    shiftId: string,
    input: CreateHandoverInput,
    actor: ShiftActor,
): Promise<HandoverReplay> {
    assertRole(actor, SHIFT_OPERATOR_ROLES);
    assertPositiveVersion(input?.expectedVersion);
    const idempotencyKey = normalizedIdempotencyKey(input?.idempotencyKey);
    if (typeof input?.incomingUserId !== 'string' || !input.incomingUserId.trim()) {
        throw new ShiftValidationError('incomingUserId is required', 'HANDOVER_INCOMING_REQUIRED');
    }
    const incomingUserId = input.incomingUserId.trim();
    if (incomingUserId === actor.id) {
        throw new ShiftValidationError(
            'Incoming actor must be different from the outgoing actor',
            'HANDOVER_INCOMING_SAME_AS_OUTGOING',
        );
    }
    const criticalNote = normalizedCriticalNote(input.criticalNote);
    const fingerprint = requestFingerprint({
        shiftId,
        expectedVersion: input.expectedVersion,
        incomingUserId,
        criticalNote,
    });
    const shiftHint = await db.shift.findFirst({
        where: { id: shiftId, companyId: actor.companyId },
        select: { facilityId: true },
    });
    if (!shiftHint) throw new NotFoundError('Shift not found', 'SHIFT_NOT_FOUND');

    try {
        return await db.$transaction(async (tx) => {
            await authorizeLockedHandoverActors(tx, actor, shiftHint.facilityId, incomingUserId);
            const shift = await lockShift(tx, actor.companyId, shiftHint.facilityId, shiftId);
            const existing = await tx.shiftHandover.findFirst({
                where: { companyId: actor.companyId, shiftId, idempotencyKey },
            });
            if (existing) {
                return replayHandover(existing, actor.id, fingerprint);
            }
            if (!['PLANNED', 'ACTIVE'].includes(shift.status)) {
                throw new ShiftConflictError('Only planned or active shifts can be handed over', 'INVALID_STATUS_TRANSITION');
            }
            if (shift.version !== input.expectedVersion) throw new OptimisticLockError();

            const openWorkOrders = await tx.workOrder.findMany({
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
            const latest = await tx.shiftHandover.findFirst({
                where: { companyId: actor.companyId, shiftId },
                orderBy: { revision: 'desc' },
                select: { revision: true },
            });
            const revision = (latest?.revision ?? 0) + 1;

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
                    incomingUserId,
                    openWorkOrderIds,
                    criticalNote,
                    idempotencyKey,
                    requestFingerprint: fingerprint,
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
                    metadata: { openWorkOrderIds, incomingUserId },
                },
            });
            return { ...publicHandover(handover), replayed: false };
        });
    } catch (error) {
        if (hasErrorCode(error, 'P2002') || error instanceof OptimisticLockError) {
            const replay = await replayHandoverWithLiveAuthorization(
                db,
                shiftId,
                shiftHint.facilityId,
                incomingUserId,
                idempotencyKey,
                fingerprint,
                actor,
            );
            if (replay) return replay;
            if (hasErrorCode(error, 'P2002')) {
                throw new ShiftConflictError('The idempotency key belongs to another command', 'IDEMPOTENCY_KEY_REUSED');
            }
        }
        throw error;
    }
}

export async function acknowledgeHandover(
    db: ShiftDb,
    handoverId: string,
    input: AcknowledgeHandoverInput,
    actor: ShiftActor,
): Promise<HandoverReplay> {
    assertRole(actor, SHIFT_OPERATOR_ROLES);
    assertPositiveVersion(input?.expectedVersion);
    const idempotencyKey = normalizedIdempotencyKey(input?.idempotencyKey);
    const fingerprint = requestFingerprint({ handoverId, expectedVersion: input.expectedVersion });

    try {
        return await db.$transaction(async (tx) => {
            const handover = await lockHandover(tx, actor.companyId, handoverId);
            if (handover.incomingUserId !== actor.id) {
                throw new ForbiddenError(
                    'Only the assigned incoming actor can acknowledge this handover',
                    'HANDOVER_ACK_ACTOR_REQUIRED',
                );
            }
            await authorizeLockedAcknowledgementActor(tx, handover, actor);
            if (handover.acknowledgementIdempotencyKey === idempotencyKey) {
                return replayAcknowledgement(handover, actor.id, fingerprint, input.expectedVersion);
            }
            if (handover.acknowledgedAt) {
                throw new ShiftConflictError('This handover has already been acknowledged', 'HANDOVER_ALREADY_ACKNOWLEDGED');
            }

            if (handover.version !== input.expectedVersion) {
                throw new OptimisticLockError('The handover was modified by another user.');
            }

            const acknowledgedAt = new Date();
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
                    acknowledgementRequestFingerprint: fingerprint,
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
            return {
                ...publicHandover({
                    ...handover,
                    acknowledgedAt,
                    acknowledgedById: actor.id,
                    acknowledgementIdempotencyKey: idempotencyKey,
                    acknowledgementRequestFingerprint: fingerprint,
                    version: input.expectedVersion + 1,
                }),
                replayed: false,
            };
        });
    } catch (error) {
        if (hasErrorCode(error, 'P2002') || error instanceof OptimisticLockError) {
            const replay = await replayAcknowledgementWithLiveAuthorization(
                db,
                handoverId,
                idempotencyKey,
                fingerprint,
                input.expectedVersion,
                actor,
            );
            if (replay) return replay;
            if (hasErrorCode(error, 'P2002')) {
                throw new ShiftConflictError('The idempotency key belongs to another command', 'IDEMPOTENCY_KEY_REUSED');
            }
        }
        throw error;
    }
}
