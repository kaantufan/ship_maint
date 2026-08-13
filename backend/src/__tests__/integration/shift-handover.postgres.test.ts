import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient, type Prisma, UserRole } from '@prisma/client';
import {
    acknowledgeHandover,
    createHandover,
    createShift,
    OptimisticLockError,
    type ShiftDb,
    transitionShift,
} from '../../services/shiftHandoverService';

// Opt in only with a URL produced by an isolated disposable PostgreSQL 16
// container with all migrations deployed. This suite never falls back to
// DATABASE_URL or the production tunnel.
const integrationUrl = process.env.NERYTH_SHIFT_HANDOVER_TEST_DATABASE_URL;
const integrationDescribe = integrationUrl ? describe : describe.skip;

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

async function expectStillPending(promise: Promise<unknown>) {
    const state = await Promise.race([
        promise.then(() => 'settled', () => 'settled'),
        new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 100)),
    ]);
    expect(state).toBe('pending');
}

function expectPublicHandoverShape(value: unknown): void {
    expect(value).not.toHaveProperty('requestFingerprint');
    expect(value).not.toHaveProperty('acknowledgementRequestFingerprint');
    expect(value).not.toHaveProperty('idempotencyKey');
    expect(value).not.toHaveProperty('acknowledgementIdempotencyKey');
}

type TransactionOptions = {
    maxWait?: number;
    timeout?: number;
    isolationLevel?: Prisma.TransactionIsolationLevel;
};

type TransactionRunner = {
    $transaction<T>(
        callback: (tx: Prisma.TransactionClient) => Promise<T>,
        options?: TransactionOptions,
    ): Promise<T>;
};

function failHandoverAudit(db: PrismaClient): ShiftDb {
    const targetDb = db as unknown as ShiftDb;
    const transactionRunner = targetDb as unknown as TransactionRunner;
    return new Proxy<ShiftDb>(targetDb, {
        get(target, property) {
            if (property === '$transaction') {
                return <T>(callback: (tx: Prisma.TransactionClient) => Promise<T>, options?: TransactionOptions) =>
                    transactionRunner.$transaction(async (tx) => callback(new Proxy(tx, {
                        get(txTarget, txProperty) {
                            if (txProperty === 'shiftHandoverAudit') {
                                return new Proxy(txTarget.shiftHandoverAudit, {
                                    get(delegate, operation) {
                                        if (operation === 'create') {
                                            return async () => {
                                                throw new Error('injected shift audit failure');
                                            };
                                        }
                                        const value = Reflect.get(delegate, operation);
                                        return typeof value === 'function' ? value.bind(delegate) : value;
                                    },
                                });
                            }
                            const value = Reflect.get(txTarget, txProperty);
                            return typeof value === 'function' ? value.bind(txTarget) : value;
                        },
                    })), options);
            }
            const value = Reflect.get(target, property);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
}

function forceHandoverCatch(db: PrismaClient): ShiftDb {
    let transactionCount = 0;
    const targetDb = db as unknown as ShiftDb;
    const transactionRunner = targetDb as unknown as TransactionRunner;
    return new Proxy<ShiftDb>(targetDb, {
        get(target, property) {
            if (property === '$transaction') {
                return <T>(callback: (tx: Prisma.TransactionClient) => Promise<T>, options?: TransactionOptions) => {
                    transactionCount += 1;
                    if (transactionCount === 1) {
                        return Promise.reject(new OptimisticLockError());
                    }
                    return transactionRunner.$transaction(callback, options);
                };
            }
            const value = Reflect.get(target, property);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
}

integrationDescribe('shift handover PostgreSQL lock and idempotency contract (opt-in)', () => {
    let db: PrismaClient;
    let secondDb: PrismaClient;
    const shiftDb = (client: PrismaClient): ShiftDb => client as unknown as ShiftDb;
    const companyId = randomUUID();
    const suffix = `shift-handover-${Date.now()}-${randomUUID()}`;

    beforeAll(async () => {
        db = new PrismaClient({ datasources: { db: { url: integrationUrl! } } });
        secondDb = new PrismaClient({ datasources: { db: { url: integrationUrl! } } });
        const [role] = await db.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
            SELECT "rolsuper", "rolbypassrls"
            FROM "pg_roles"
            WHERE "rolname" = CURRENT_USER
        `;
        expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
        await db.company.create({
            data: { id: companyId, name: 'Shift handover concurrency', subdomain: suffix },
        });
    });

    afterAll(async () => {
        await db?.company.delete({ where: { id: companyId } }).catch(() => undefined);
        await Promise.all([db?.$disconnect(), secondDb?.$disconnect()]);
    });

    async function seedShift(label: string) {
        const facilityId = randomUUID();
        const outgoingUserId = randomUUID();
        const incomingUserId = randomUUID();
        await db.facility.create({
            data: { id: facilityId, companyId, name: `${label} facility` },
        });
        await db.user.createMany({
            data: [
                {
                    id: outgoingUserId,
                    companyId,
                    email: `${label}-outgoing-${randomUUID()}@example.test`,
                    passwordHash: 'not-used',
                    name: `${label} outgoing`,
                    role: UserRole.MANAGER,
                    status: 'APPROVED',
                },
                {
                    id: incomingUserId,
                    companyId,
                    email: `${label}-incoming-${randomUUID()}@example.test`,
                    passwordHash: 'not-used',
                    name: `${label} incoming`,
                    role: UserRole.TECHNICIAN,
                    status: 'APPROVED',
                },
            ],
        });
        await db.facilityAssignment.createMany({
            data: [
                { id: randomUUID(), companyId, facilityId, userId: outgoingUserId },
                { id: randomUUID(), companyId, facilityId, userId: incomingUserId },
            ],
        });
        const shift = await db.shift.create({
            data: {
                id: randomUUID(),
                companyId,
                facilityId,
                startsAt: new Date('2026-11-01T04:00:00.000Z'),
                endsAt: new Date('2026-11-01T13:00:00.000Z'),
                timezone: 'America/New_York',
                status: 'ACTIVE',
                version: 1,
                createdById: outgoingUserId,
            },
        });
        return {
            facilityId,
            shift,
            outgoingUserId,
            incomingUserId,
            outgoing: { id: outgoingUserId, companyId, role: UserRole.MANAGER },
            incoming: { id: incomingUserId, companyId, role: UserRole.TECHNICIAN },
        };
    }

    async function assertNoHandover(shiftId: string) {
        const persisted = await db.shift.findUniqueOrThrow({ where: { id: shiftId } });
        expect(persisted).toMatchObject({ status: 'ACTIVE', version: 1 });
        expect(await db.shiftHandover.count({ where: { companyId, shiftId } })).toBe(0);
        expect(await db.shiftHandoverAudit.count({ where: { companyId, shiftId } })).toBe(0);
    }

    it('serializes two first-shift timezone bindings so only one timezone commits', async () => {
        const seeded = await seedShift('timezone-race');
        await db.shift.delete({ where: { id: seeded.shift.id } });

        const attempts = await Promise.allSettled([
            createShift(shiftDb(db), {
                facilityId: seeded.facilityId,
                startsAt: '2026-11-01T00:00:00-04:00',
                endsAt: '2026-11-01T08:00:00-05:00',
                timezone: 'America/New_York',
            }, seeded.outgoing),
            createShift(shiftDb(secondDb), {
                facilityId: seeded.facilityId,
                startsAt: '2026-11-01T00:00:00+03:00',
                endsAt: '2026-11-01T08:00:00+03:00',
                timezone: 'Europe/Istanbul',
            }, seeded.outgoing),
        ]);

        expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1);
        expect(attempts.filter((attempt) => attempt.status === 'rejected')).toHaveLength(1);
        const persisted = await db.shift.findMany({
            where: { companyId, facilityId: seeded.facilityId },
            select: { timezone: true },
        });
        expect(persisted).toHaveLength(1);
        expect(['America/New_York', 'Europe/Istanbul']).toContain(persisted[0].timezone);
    });

    it('waits for an assignment revocation and then fails without HANDED_OVER', async () => {
        const seeded = await seedShift('assignment-revoke');
        const mutationLocked = deferred();
        const releaseMutation = deferred();
        const mutation = secondDb.$transaction(async (tx) => {
            await tx.facilityAssignment.delete({
                where: {
                    userId_facilityId: {
                        userId: seeded.incomingUserId,
                        facilityId: seeded.facilityId,
                    },
                },
            });
            mutationLocked.resolve();
            await releaseMutation.promise;
        });
        await mutationLocked.promise;

        const handover = createHandover(shiftDb(db), seeded.shift.id, {
            incomingUserId: seeded.incomingUserId,
            expectedVersion: 1,
            idempotencyKey: `revoke-${randomUUID()}`,
        }, seeded.outgoing);
        try {
            await expectStillPending(handover);
        } finally {
            releaseMutation.resolve();
        }
        await mutation;
        await expect(handover).rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });
        await assertNoHandover(seeded.shift.id);
    });

    it('waits for facility deactivation and then fails without HANDED_OVER', async () => {
        const seeded = await seedShift('facility-deactivate');
        const mutationLocked = deferred();
        const releaseMutation = deferred();
        const mutation = secondDb.$transaction(async (tx) => {
            await tx.facility.update({
                where: { id: seeded.facilityId },
                data: { isActive: false },
            });
            mutationLocked.resolve();
            await releaseMutation.promise;
        });
        await mutationLocked.promise;

        const handover = createHandover(shiftDb(db), seeded.shift.id, {
            incomingUserId: seeded.incomingUserId,
            expectedVersion: 1,
            idempotencyKey: `deactivate-${randomUUID()}`,
        }, seeded.outgoing);
        try {
            await expectStillPending(handover);
        } finally {
            releaseMutation.resolve();
        }
        await mutation;
        await expect(handover).rejects.toMatchObject({ code: 'FACILITY_NOT_FOUND' });
        await assertNoHandover(seeded.shift.id);
    });

    it('waits for incoming-user deletion and then fails without HANDED_OVER', async () => {
        const seeded = await seedShift('incoming-delete');
        const mutationLocked = deferred();
        const releaseMutation = deferred();
        const mutation = secondDb.$transaction(async (tx) => {
            await tx.user.update({
                where: { id: seeded.incomingUserId },
                data: { deletedAt: new Date() },
            });
            mutationLocked.resolve();
            await releaseMutation.promise;
        });
        await mutationLocked.promise;

        const handover = createHandover(shiftDb(db), seeded.shift.id, {
            incomingUserId: seeded.incomingUserId,
            expectedVersion: 1,
            idempotencyKey: `delete-${randomUUID()}`,
        }, seeded.outgoing);
        try {
            await expectStillPending(handover);
        } finally {
            releaseMutation.resolve();
        }
        await mutation;
        await expect(handover).rejects.toMatchObject({ code: 'HANDOVER_INCOMING_NOT_ASSIGNED' });
        await assertNoHandover(seeded.shift.id);
    });

    it('waits for actor assignment revocation before rejecting a shift transition', async () => {
        const seeded = await seedShift('transition-assignment-revoke');
        const mutationLocked = deferred();
        const releaseMutation = deferred();
        const mutation = secondDb.$transaction(async (tx) => {
            await tx.facilityAssignment.delete({
                where: {
                    userId_facilityId: {
                        userId: seeded.outgoingUserId,
                        facilityId: seeded.facilityId,
                    },
                },
            });
            mutationLocked.resolve();
            await releaseMutation.promise;
        });
        await mutationLocked.promise;

        const transition = transitionShift(shiftDb(db), seeded.shift.id, {
            status: 'CLOSED',
            expectedVersion: 1,
        }, seeded.outgoing);
        try {
            await expectStillPending(transition);
        } finally {
            releaseMutation.resolve();
        }
        await mutation;
        await expect(transition).rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });
        expect(await db.shift.findUniqueOrThrow({ where: { id: seeded.shift.id } }))
            .toMatchObject({ status: 'ACTIVE', version: 1 });
    });

    it('waits for actor role downgrade before rejecting a shift transition', async () => {
        const seeded = await seedShift('transition-role-downgrade');
        const mutationLocked = deferred();
        const releaseMutation = deferred();
        const mutation = secondDb.$transaction(async (tx) => {
            await tx.user.update({
                where: { id: seeded.outgoingUserId },
                data: { role: UserRole.VIEWER },
            });
            mutationLocked.resolve();
            await releaseMutation.promise;
        });
        await mutationLocked.promise;

        const transition = transitionShift(shiftDb(db), seeded.shift.id, {
            status: 'CLOSED',
            expectedVersion: 1,
        }, seeded.outgoing);
        try {
            await expectStillPending(transition);
        } finally {
            releaseMutation.resolve();
        }
        await mutation;
        await expect(transition).rejects.toMatchObject({ code: 'INSUFFICIENT_ROLE' });
        expect(await db.shift.findUniqueOrThrow({ where: { id: seeded.shift.id } }))
            .toMatchObject({ status: 'ACTIVE', version: 1 });
    });

    it('waits for facility deactivation before rejecting a shift transition', async () => {
        const seeded = await seedShift('transition-facility-deactivate');
        const mutationLocked = deferred();
        const releaseMutation = deferred();
        const mutation = secondDb.$transaction(async (tx) => {
            await tx.facility.update({
                where: { id: seeded.facilityId },
                data: { isActive: false },
            });
            mutationLocked.resolve();
            await releaseMutation.promise;
        });
        await mutationLocked.promise;

        const transition = transitionShift(shiftDb(db), seeded.shift.id, {
            status: 'CLOSED',
            expectedVersion: 1,
        }, seeded.outgoing);
        try {
            await expectStillPending(transition);
        } finally {
            releaseMutation.resolve();
        }
        await mutation;
        await expect(transition).rejects.toMatchObject({ code: 'FACILITY_NOT_FOUND' });
        expect(await db.shift.findUniqueOrThrow({ where: { id: seeded.shift.id } }))
            .toMatchObject({ status: 'ACTIVE', version: 1 });
    });

    it('waits for actor role downgrade before rejecting shift creation', async () => {
        const seeded = await seedShift('create-role-downgrade');
        const initialCount = await db.shift.count({ where: { companyId, facilityId: seeded.facilityId } });
        const mutationLocked = deferred();
        const releaseMutation = deferred();
        const mutation = secondDb.$transaction(async (tx) => {
            await tx.user.update({
                where: { id: seeded.outgoingUserId },
                data: { role: UserRole.VIEWER },
            });
            mutationLocked.resolve();
            await releaseMutation.promise;
        });
        await mutationLocked.promise;

        const creation = createShift(shiftDb(db), {
            facilityId: seeded.facilityId,
            startsAt: '2026-11-02T00:00:00-05:00',
            endsAt: '2026-11-02T08:00:00-05:00',
            timezone: 'America/New_York',
        }, seeded.outgoing);
        try {
            await expectStillPending(creation);
        } finally {
            releaseMutation.resolve();
        }
        await mutation;
        await expect(creation).rejects.toMatchObject({ code: 'INSUFFICIENT_ROLE' });
        expect(await db.shift.count({ where: { companyId, facilityId: seeded.facilityId } })).toBe(initialCount);
    });

    it('replays concurrent same-key creates once and rejects another payload', async () => {
        const seeded = await seedShift('create-idempotency');
        const idempotencyKey = `create-${randomUUID()}`;
        const command = {
            incomingUserId: seeded.incomingUserId,
            criticalNote: 'Stable payload',
            expectedVersion: 1,
            idempotencyKey,
        };
        const [first, second] = await Promise.all([
            createHandover(shiftDb(db), seeded.shift.id, command, seeded.outgoing),
            createHandover(shiftDb(secondDb), seeded.shift.id, command, seeded.outgoing),
        ]);

        expect(first.id).toBe(second.id);
        expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
        expectPublicHandoverShape(first);
        expectPublicHandoverShape(second);
        expect(await db.shiftHandover.count({ where: { companyId, shiftId: seeded.shift.id } })).toBe(1);
        expect(await db.shiftHandoverAudit.count({
            where: { companyId, shiftId: seeded.shift.id, action: 'CREATED' },
        })).toBe(1);
        await expect(createHandover(shiftDb(db), seeded.shift.id, {
            ...command,
            criticalNote: 'Changed payload',
        }, seeded.outgoing)).rejects.toMatchObject({ code: 'IDEMPOTENCY_PAYLOAD_MISMATCH' });
    });

    it('replays concurrent same-key acknowledgements with one audit row', async () => {
        const seeded = await seedShift('ack-idempotency');
        const handover = await createHandover(shiftDb(db), seeded.shift.id, {
            incomingUserId: seeded.incomingUserId,
            expectedVersion: 1,
            idempotencyKey: `create-for-ack-${randomUUID()}`,
        }, seeded.outgoing);
        const command = { expectedVersion: 1, idempotencyKey: `ack-${randomUUID()}` };

        const [first, second] = await Promise.all([
            acknowledgeHandover(shiftDb(db), handover.id, command, seeded.incoming),
            acknowledgeHandover(shiftDb(secondDb), handover.id, command, seeded.incoming),
        ]);

        expect(first.id).toBe(second.id);
        expect(first.acknowledgedAt?.toISOString()).toBe(second.acknowledgedAt?.toISOString());
        expect([first.replayed, second.replayed].sort()).toEqual([false, true]);
        expect(await db.shiftHandoverAudit.count({
            where: { companyId, handoverId: handover.id, action: 'ACKNOWLEDGED' },
        })).toBe(1);
        for (const response of [first, second]) {
            expectPublicHandoverShape(response);
        }
    });

    it('waits for assignment revocation before refusing an acknowledgement replay', async () => {
        const seeded = await seedShift('ack-replay-revoke');
        const handover = await createHandover(shiftDb(db), seeded.shift.id, {
            incomingUserId: seeded.incomingUserId,
            expectedVersion: 1,
            idempotencyKey: `create-for-replay-${randomUUID()}`,
        }, seeded.outgoing);
        const command = { expectedVersion: 1, idempotencyKey: `ack-replay-${randomUUID()}` };
        await acknowledgeHandover(shiftDb(db), handover.id, command, seeded.incoming);

        const mutationLocked = deferred();
        const releaseMutation = deferred();
        const mutation = secondDb.$transaction(async (tx) => {
            await tx.facilityAssignment.delete({
                where: {
                    userId_facilityId: {
                        userId: seeded.incomingUserId,
                        facilityId: seeded.facilityId,
                    },
                },
            });
            mutationLocked.resolve();
            await releaseMutation.promise;
        });
        await mutationLocked.promise;

        const replay = acknowledgeHandover(shiftDb(db), handover.id, command, seeded.incoming);
        try {
            await expectStillPending(replay);
        } finally {
            releaseMutation.resolve();
        }
        await mutation;
        await expect(replay).rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });
        expect(await db.shiftHandoverAudit.count({
            where: { companyId, handoverId: handover.id, action: 'ACKNOWLEDGED' },
        })).toBe(1);
    });

    it('waits for assignment revocation before refusing a handover catch replay', async () => {
        const seeded = await seedShift('handover-catch-replay-revoke');
        const command = {
            incomingUserId: seeded.incomingUserId,
            expectedVersion: 1,
            idempotencyKey: `handover-catch-replay-${randomUUID()}`,
        };
        const handover = await createHandover(shiftDb(db), seeded.shift.id, command, seeded.outgoing);

        const mutationLocked = deferred();
        const releaseMutation = deferred();
        const mutation = secondDb.$transaction(async (tx) => {
            await tx.facilityAssignment.delete({
                where: {
                    userId_facilityId: {
                        userId: seeded.incomingUserId,
                        facilityId: seeded.facilityId,
                    },
                },
            });
            mutationLocked.resolve();
            await releaseMutation.promise;
        });
        await mutationLocked.promise;

        const replay = createHandover(
            forceHandoverCatch(db),
            seeded.shift.id,
            command,
            seeded.outgoing,
        );
        try {
            await expectStillPending(replay);
        } finally {
            releaseMutation.resolve();
        }
        await mutation;
        await expect(replay).rejects.toMatchObject({ code: 'FACILITY_ACCESS_DENIED' });
        expect(await db.shiftHandover.count({
            where: { companyId, id: handover.id },
        })).toBe(1);
        expect(await db.shiftHandoverAudit.count({
            where: { companyId, handoverId: handover.id, action: 'CREATED' },
        })).toBe(1);
    });

    it('rolls the shift CAS and handover row back when audit creation fails', async () => {
        const seeded = await seedShift('audit-rollback');

        await expect(createHandover(failHandoverAudit(db), seeded.shift.id, {
            incomingUserId: seeded.incomingUserId,
            expectedVersion: 1,
            idempotencyKey: `audit-failure-${randomUUID()}`,
        }, seeded.outgoing)).rejects.toThrow('injected shift audit failure');

        await assertNoHandover(seeded.shift.id);
    });
});
