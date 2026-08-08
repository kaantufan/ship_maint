import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { updatePartWithVersion } from '../../routes/parts';
import { createSystemInActiveFacility } from '../../routes/systems';

// Opt in only with a URL produced by an isolated disposable pgvector:pg16
// container. This suite never falls back to DATABASE_URL.
const integrationUrl = process.env.NERYTH_PART_UPDATE_TEST_DATABASE_URL;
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

function pauseAfterFacilityLock(db: PrismaClient) {
    const observed = deferred();
    const release = deferred();
    let paused = false;
    const client = new Proxy(db as any, {
        get(target, property) {
            if (property === '$transaction') {
                return (callback: (tx: any) => unknown, options?: unknown) =>
                    target.$transaction(async (tx: any) => callback(new Proxy(tx, {
                        get(txTarget, txProperty) {
                            if (txProperty === '$queryRaw') {
                                return async (query: any) => {
                                    const result = await txTarget.$queryRaw(query);
                                    const sql = Array.isArray(query?.strings)
                                        ? query.strings.join(' ')
                                        : '';
                                    if (!paused && sql.includes('FROM "facilities"') && sql.includes('FOR UPDATE')) {
                                        paused = true;
                                        observed.resolve();
                                        await release.promise;
                                    }
                                    return result;
                                };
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
    return { client, observed: observed.promise, release: release.resolve };
}

integrationDescribe('part update CAS against disposable PostgreSQL', () => {
    let db: PrismaClient;
    let secondDb: PrismaClient;
    const companyId = randomUUID();
    const facilityId = randomUUID();
    const systemId = randomUUID();
    const partId = randomUUID();

    beforeAll(async () => {
        db = new PrismaClient({ datasources: { db: { url: integrationUrl! } } });
        secondDb = new PrismaClient({ datasources: { db: { url: integrationUrl! } } });
        await db.company.create({
            data: {
                id: companyId,
                name: 'Part update CAS tenant',
                subdomain: `part-cas-${randomUUID()}`,
            },
        });
        await db.facility.create({
            data: { id: facilityId, companyId, name: 'Part update CAS facility' },
        });
        await db.system.create({
            data: { id: systemId, companyId, facilityId, name: 'Part update CAS system' },
        });
        await db.part.create({
            data: { id: partId, companyId, systemId, name: 'Original part' },
        });
    });

    afterAll(async () => {
        try {
            if (db) {
                await db.company.delete({ where: { id: companyId } });
                expect(await db.company.count({ where: { id: companyId } })).toBe(0);
            }
        } finally {
            await Promise.all([db?.$disconnect(), secondDb?.$disconnect()]);
        }
    });

    it('persists one edit at version 2 and rejects the competing version-1 edit', async () => {
        const attempts = await Promise.all([
            updatePartWithVersion(db, partId, companyId, 1, { name: 'First edit' }),
            updatePartWithVersion(db, partId, companyId, 1, { name: 'Second edit' }),
        ]);

        expect(attempts.filter((attempt) => attempt.outcome === 'updated')).toHaveLength(1);
        expect(attempts.filter((attempt) => attempt.outcome === 'conflict')).toHaveLength(1);
        const persisted = await db.part.findUniqueOrThrow({ where: { id: partId } });
        expect(persisted.version).toBe(2);
        expect(['First edit', 'Second edit']).toContain(persisted.name);
    });

    it('waits for a deactivation that locked first, then returns not-found with zero inserts', async () => {
        const targetFacilityId = randomUUID();
        await db.facility.create({
            data: { id: targetFacilityId, companyId, name: 'Deactivate-first facility' },
        });
        const deactivationLocked = deferred();
        const releaseDeactivation = deferred();
        const deactivation = secondDb.$transaction(async (tx) => {
            await tx.facility.update({
                where: { id: targetFacilityId },
                data: { isActive: false },
            });
            deactivationLocked.resolve();
            await releaseDeactivation.promise;
        });
        await deactivationLocked.promise;

        const create = createSystemInActiveFacility(db, companyId, {
            name: 'Must not exist',
            description: null,
            facilityId: targetFacilityId,
        });
        try {
            await expectStillPending(create);
        } finally {
            releaseDeactivation.resolve();
        }

        await deactivation;
        await expect(create).resolves.toEqual({ outcome: 'not_found' });
        expect(await db.system.count({
            where: { companyId, facilityId: targetFacilityId },
        })).toBe(0);
    });

    it('linearizes create-first while active and makes deactivation wait for its commit', async () => {
        const targetFacilityId = randomUUID();
        await db.facility.create({
            data: { id: targetFacilityId, companyId, name: 'Create-first facility' },
        });
        const pausedCreate = pauseAfterFacilityLock(db);
        const create = createSystemInActiveFacility(pausedCreate.client, companyId, {
            name: 'Linearized before deactivation',
            description: null,
            facilityId: targetFacilityId,
        });
        await pausedCreate.observed;

        const deactivation = secondDb.facility.update({
            where: { id: targetFacilityId },
            data: { isActive: false },
        });
        try {
            await expectStillPending(deactivation);
        } finally {
            pausedCreate.release();
        }

        const created = await create;
        expect(created.outcome).toBe('created');
        await deactivation;
        expect(await db.facility.findUniqueOrThrow({
            where: { id: targetFacilityId },
        })).toMatchObject({ isActive: false });
        expect(await db.system.count({
            where: { companyId, facilityId: targetFacilityId },
        })).toBe(1);
    });
});
