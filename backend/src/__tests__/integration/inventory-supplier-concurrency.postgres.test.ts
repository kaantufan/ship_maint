import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient, UserRole } from '@prisma/client';
import {
    createInventoryItem,
    deleteSupplierWithInventoryCleanup,
    InventoryServiceError,
    updateInventoryItem,
} from '../../services/inventoryService';
import { seedInventoryItemWithOpeningBalance } from '../../services/seedInventoryLedger';

// Opt in only with a URL produced by an isolated disposable pgvector:pg16
// container. This suite never falls back to DATABASE_URL.
const integrationUrl = process.env.NERYTH_INVENTORY_SUPPLIER_TEST_DATABASE_URL;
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

function pauseAfterLock(db: PrismaClient, clause: 'FOR KEY SHARE' | 'FOR UPDATE') {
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
                                return async (query: any, ...args: unknown[]) => {
                                    const result = await txTarget.$queryRaw(query, ...args);
                                    const sql = Array.isArray(query?.strings) ? query.strings.join(' ') : '';
                                    if (!paused && sql.includes(clause)) {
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

function pauseBeforeInventoryCreate(db: PrismaClient) {
    const observed = deferred();
    const release = deferred();
    let paused = false;
    const client = new Proxy(db as any, {
        get(target, property) {
            if (property === '$transaction') {
                return (callback: (tx: any) => unknown, options?: unknown) =>
                    target.$transaction(async (tx: any) => callback(new Proxy(tx, {
                        get(txTarget, txProperty) {
                            if (txProperty === 'inventoryItem') {
                                return new Proxy(txTarget.inventoryItem, {
                                    get(delegate, operation) {
                                        if (!paused && operation === 'create') {
                                            return async (...args: unknown[]) => {
                                                paused = true;
                                                observed.resolve();
                                                await release.promise;
                                                return delegate.create(...args);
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
    return { client, observed: observed.promise, release: release.resolve };
}

function failSupplierUpdate(db: PrismaClient) {
    return new Proxy(db as any, {
        get(target, property) {
            if (property === '$transaction') {
                return (callback: (tx: any) => unknown, options?: unknown) =>
                    target.$transaction(async (tx: any) => callback(new Proxy(tx, {
                        get(txTarget, txProperty) {
                            if (txProperty === 'supplier') {
                                return new Proxy(txTarget.supplier, {
                                    get(delegate, operation) {
                                        if (operation === 'update') {
                                            return async () => {
                                                throw new Error('injected supplier update failure');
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

integrationDescribe('inventory supplier locking against disposable PostgreSQL', () => {
    let db: PrismaClient;
    const suffix = `inventory-supplier-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const companyId = crypto.randomUUID();
    const facilityId = crypto.randomUUID();
    const actorId = crypto.randomUUID();
    const actor = {
        id: actorId,
        companyId,
        name: 'Inventory supplier admin',
        role: UserRole.ADMIN,
    };

    beforeAll(async () => {
        db = new PrismaClient({ datasources: { db: { url: integrationUrl! } } });
        await db.company.create({
            data: { id: companyId, name: 'Inventory supplier locking', subdomain: suffix },
        });
        await db.facility.create({
            data: { id: facilityId, companyId, name: 'Inventory supplier facility' },
        });
        await db.user.create({
            data: {
                id: actorId,
                companyId,
                email: `${suffix}@example.test`,
                passwordHash: 'not-used',
                name: actor.name,
                role: actor.role,
                status: 'APPROVED',
            },
        });
    });

    afterAll(async () => {
        try {
            await db.company.delete({ where: { id: companyId } });
        } finally {
            await db.$disconnect();
        }
    });

    async function createSupplier(name: string) {
        return db.supplier.create({
            data: { id: crypto.randomUUID(), companyId, name },
        });
    }

    async function createUnlinkedItem(name: string) {
        return db.inventoryItem.create({
            data: {
                id: crypto.randomUUID(),
                companyId,
                facilityId,
                name,
                currentStock: 0,
                minimumStock: 0,
            },
        });
    }

    function seedInput(partNumber: string, supplierId: string) {
        return {
            companyId,
            facilityId,
            actorId,
            actorName: actor.name,
            name: `Seed ${partNumber}`,
            partNumber,
            unit: 'piece',
            openingStock: 0,
            minimumStock: 0,
            supplierId,
        };
    }

    it('rolls inventory unlinking back when the later supplier update fails', async () => {
        const supplier = await createSupplier('Rollback supplier');
        const item = await db.inventoryItem.create({
            data: {
                id: crypto.randomUUID(),
                companyId,
                facilityId,
                name: 'Rollback item',
                supplierId: supplier.id,
                supplierNameSnapshot: 'Original snapshot',
                currentStock: 0,
                minimumStock: 0,
            },
        });

        await expect(deleteSupplierWithInventoryCleanup(
            failSupplierUpdate(db),
            supplier.id,
            actor,
        )).rejects.toThrow('injected supplier update failure');

        const [persistedSupplier, persistedItem] = await Promise.all([
            db.supplier.findUniqueOrThrow({ where: { id: supplier.id } }),
            db.inventoryItem.findUniqueOrThrow({ where: { id: item.id } }),
        ]);
        expect(persistedSupplier.deletedAt).toBeNull();
        expect(persistedItem).toMatchObject({
            supplierId: supplier.id,
            supplierNameSnapshot: 'Original snapshot',
        });
    });

    it('lets a locked create finish, then deletes and cleans its new supplier link', async () => {
        const supplier = await createSupplier('Create race supplier');
        const pausedCreate = pauseAfterLock(db, 'FOR KEY SHARE');
        const createPromise = createInventoryItem(pausedCreate.client, {
            name: 'Create race item',
            facilityId,
            supplierId: supplier.id,
        }, actor);
        await pausedCreate.observed;

        const deletePromise = deleteSupplierWithInventoryCleanup(db as any, supplier.id, actor);
        try {
            await expectStillPending(deletePromise);
        } finally {
            pausedCreate.release();
        }

        const [created] = await Promise.all([createPromise, deletePromise]);
        const persistedItem = await db.inventoryItem.findUniqueOrThrow({
            where: { id: created.id },
        });
        expect(persistedItem).toMatchObject({
            supplierId: null,
            supplierNameSnapshot: supplier.name,
        });
        expect((await db.supplier.findUniqueOrThrow({ where: { id: supplier.id } })).deletedAt)
            .toBeInstanceOf(Date);
    });

    it('rejects an update association after deletion wins the supplier lock', async () => {
        const supplier = await createSupplier('Update race supplier');
        const item = await createUnlinkedItem('Update race item');
        const pausedDelete = pauseAfterLock(db, 'FOR UPDATE');
        const deletePromise = deleteSupplierWithInventoryCleanup(
            pausedDelete.client,
            supplier.id,
            actor,
        );
        await pausedDelete.observed;

        const updatePromise = updateInventoryItem(db as any, item.id, {
            supplierId: supplier.id,
            expectedVersion: item.version,
        }, actor);
        try {
            await expectStillPending(updatePromise);
        } finally {
            pausedDelete.release();
        }

        await deletePromise;
        await expect(updatePromise).rejects.toMatchObject({
            status: 404,
            code: 'SUPPLIER_NOT_FOUND',
        });
        const persistedItem = await db.inventoryItem.findUniqueOrThrow({
            where: { id: item.id },
        });
        expect(persistedItem).toMatchObject({
            supplierId: null,
            supplierNameSnapshot: null,
            version: item.version,
        });
    });

    it('returns one success and one controlled not-found for concurrent deletes', async () => {
        const supplier = await createSupplier('Double delete supplier');
        const item = await db.inventoryItem.create({
            data: {
                id: crypto.randomUUID(),
                companyId,
                facilityId,
                name: 'Double delete item',
                supplierId: supplier.id,
                supplierNameSnapshot: supplier.name,
                currentStock: 0,
                minimumStock: 0,
            },
        });

        const results = await Promise.allSettled([
            deleteSupplierWithInventoryCleanup(db as any, supplier.id, actor),
            deleteSupplierWithInventoryCleanup(db as any, supplier.id, actor),
        ]);
        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        const rejected = results.find((result) => result.status === 'rejected');
        expect(rejected).toMatchObject({
            status: 'rejected',
            reason: expect.objectContaining({
                status: 404,
                code: 'SUPPLIER_NOT_FOUND',
            }),
        });
        expect((rejected as PromiseRejectedResult).reason).toBeInstanceOf(InventoryServiceError);
        expect(await db.inventoryItem.findUniqueOrThrow({ where: { id: item.id } }))
            .toMatchObject({ supplierId: null, supplierNameSnapshot: supplier.name });
    });

    it('lets a locked demo seed finish, then deletes and cleans its supplier link', async () => {
        const supplier = await createSupplier('Seed wins supplier');
        const partNumber = `SEED-WINS-${crypto.randomUUID()}`;
        const pausedSeed = pauseBeforeInventoryCreate(db);
        const seedPromise = seedInventoryItemWithOpeningBalance(
            pausedSeed.client,
            seedInput(partNumber, supplier.id),
        );
        await pausedSeed.observed;

        const deletePromise = deleteSupplierWithInventoryCleanup(db as any, supplier.id, actor);
        try {
            await expectStillPending(deletePromise);
        } finally {
            pausedSeed.release();
        }

        const [seeded] = await Promise.all([seedPromise, deletePromise]);
        expect(await db.inventoryItem.findUniqueOrThrow({ where: { id: seeded.id } }))
            .toMatchObject({
                supplierId: null,
                supplierNameSnapshot: supplier.name,
            });
        expect(await db.inventoryItem.count({
            where: { companyId, supplierId: supplier.id, deletedAt: null },
        })).toBe(0);
    });

    it('rejects demo seed association after deletion wins the supplier lock', async () => {
        const supplier = await createSupplier('Delete wins seed supplier');
        const partNumber = `DELETE-WINS-${crypto.randomUUID()}`;
        const pausedDelete = pauseAfterLock(db, 'FOR UPDATE');
        const deletePromise = deleteSupplierWithInventoryCleanup(
            pausedDelete.client,
            supplier.id,
            actor,
        );
        await pausedDelete.observed;

        const seedPromise = seedInventoryItemWithOpeningBalance(
            db,
            seedInput(partNumber, supplier.id),
        );
        try {
            await expectStillPending(seedPromise);
        } finally {
            pausedDelete.release();
        }

        await deletePromise;
        await expect(seedPromise)
            .rejects.toThrow('Seed inventory supplier must be active in the same tenant');
        expect(await db.inventoryItem.count({
            where: {
                companyId,
                partNumber,
                deletedAt: null,
            },
        })).toBe(0);
        expect(await db.inventoryItem.count({
            where: { companyId, supplierId: supplier.id, deletedAt: null },
        })).toBe(0);
    });
});
