import { describe, expect, it, vi } from 'vitest';
import { seedInventoryItemWithOpeningBalance } from './seedInventoryLedger';

type State = {
    items: any[];
    commands: any[];
    movements: any[];
};

const baseInput = {
    companyId: 'company-a',
    facilityId: 'facility-a',
    actorId: 'admin-a',
    actorName: 'Seed Admin',
    name: 'Oil Filter',
    partNumber: 'OF-001',
    description: 'Filter',
    unit: 'pcs',
    openingStock: 5,
    minimumStock: 2,
    location: 'A1',
    supplierId: null,
};

function buildDb(options: {
    failStage?: 'command' | 'movement' | 'complete';
    invalidActor?: boolean;
} = {}) {
    const state: State = { items: [], commands: [], movements: [] };
    const db: any = {};
    db.facility = {
        findFirst: vi.fn(async ({ where }: any) => (
            where.companyId === 'company-a' && ['facility-a', 'facility-b'].includes(where.id)
                ? { id: where.id }
                : null
        )),
    };
    db.user = {
        findFirst: vi.fn(async () => options.invalidActor ? null : ({
            id: 'admin-a', name: 'Seed Admin', role: 'ADMIN', status: 'APPROVED', isActive: true,
        })),
    };
    db.inventoryItem = {
        findFirst: vi.fn(async ({ where }: any) => state.items.find(item => (
            item.companyId === where.companyId
            && item.facilityId === where.facilityId
            && item.partNumber.toLowerCase() === where.partNumber.equals.toLowerCase()
        )) ?? null),
        create: vi.fn(async ({ data }: any) => {
            const item = { id: `item-${state.items.length + 1}`, version: 1, ...data };
            state.items.push(item);
            return item;
        }),
        updateMany: vi.fn(async ({ where, data }: any) => {
            const item = state.items.find(candidate => candidate.id === where.id && candidate.version === where.version);
            if (!item) return { count: 0 };
            item.currentStock = data.currentStock;
            item.version += data.version.increment;
            return { count: 1 };
        }),
    };
    db.inventoryCommand = {
        findFirst: vi.fn(async ({ where }: any) => state.commands.find(command => (
            command.companyId === where.companyId && command.idempotencyKey === where.idempotencyKey
        )) ?? null),
        create: vi.fn(async ({ data }: any) => {
            if (options.failStage === 'command') throw new Error('command insert failed');
            const command = { id: `command-${state.commands.length + 1}`, result: null, completedAt: null, ...data };
            state.commands.push(command);
            return command;
        }),
        update: vi.fn(async ({ where, data }: any) => {
            if (options.failStage === 'complete') throw new Error('command completion failed');
            const command = state.commands.find(candidate => candidate.id === where.id);
            Object.assign(command, data);
            return command;
        }),
    };
    db.stockMovement = {
        findMany: vi.fn(async ({ where, take }: any) => state.movements.filter(movement => (
            movement.companyId === where.companyId
            && movement.inventoryCommandId === where.inventoryCommandId
        )).slice(0, take)),
        create: vi.fn(async ({ data }: any) => {
            if (options.failStage === 'movement') throw new Error('movement insert failed');
            const movement = { id: `movement-${state.movements.length + 1}`, ...data };
            state.movements.push(movement);
            return movement;
        }),
    };
    db.$transaction = vi.fn(async (callback: any) => {
        const snapshot = structuredClone(state);
        try {
            return await callback(db);
        } catch (error) {
            state.items.splice(0, state.items.length, ...snapshot.items);
            state.commands.splice(0, state.commands.length, ...snapshot.commands);
            state.movements.splice(0, state.movements.length, ...snapshot.movements);
            throw error;
        }
    });
    return { db, state };
}

describe('seedInventoryItemWithOpeningBalance', () => {
    it('persists an exact RESTOCK command lifecycle and one opening IN movement', async () => {
        const { db, state } = buildDb();

        const item = await seedInventoryItemWithOpeningBalance(db, baseInput);

        expect(item).toMatchObject({ currentStock: 5, version: 2, facilityId: 'facility-a' });
        expect(state.items).toHaveLength(1);
        expect(state.commands).toHaveLength(1);
        expect(state.movements).toHaveLength(1);
        expect(state.movements[0]).toMatchObject({
            type: 'IN', quantity: 5, previousStock: 0, newStock: 5,
            inventoryItemId: state.items[0].id, facilityId: 'facility-a',
            inventoryCommandId: state.commands[0].id,
            performedById: 'admin-a', performedByNameSnapshot: 'Seed Admin', companyId: 'company-a',
        });
        expect(state.commands[0]).toMatchObject({
            kind: 'RESTOCK', status: 'COMPLETED', actorId: 'admin-a',
            actorNameSnapshot: 'Seed Admin', companyId: 'company-a',
            payloadHash: expect.stringMatching(/^[a-f0-9]{64}$/),
            idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
            result: {
                kind: 'ADJUSTMENT', commandId: state.commands[0].id,
                movementId: state.movements[0].id, itemId: state.items[0].id,
                facilityId: 'facility-a', previousStock: 0, newStock: 5,
                version: 2, replayed: false,
            },
            completedAt: expect.any(Date),
        });
        expect(Object.keys(state.commands[0].result)).toHaveLength(9);
        const signedLedger = state.movements.reduce((sum, movement) => (
            sum + (movement.type === 'IN' ? movement.quantity : -movement.quantity)
        ), 0);
        expect(state.items[0].currentStock).toBe(signedLedger);
    });

    it('keeps zero opening stock at version one without command or movement', async () => {
        const { db, state } = buildDb();

        const item = await seedInventoryItemWithOpeningBalance(db, { ...baseInput, openingStock: 0 });

        expect(item).toMatchObject({ currentStock: 0, version: 1 });
        expect(state.commands).toHaveLength(0);
        expect(state.movements).toHaveLength(0);
    });

    it('is idempotent on rerun and does not duplicate item, command, or movement', async () => {
        const { db, state } = buildDb();

        await seedInventoryItemWithOpeningBalance(db, baseInput);
        await seedInventoryItemWithOpeningBalance(db, baseInput);

        expect(state.items).toHaveLength(1);
        expect(state.commands).toHaveLength(1);
        expect(state.movements).toHaveLength(1);
    });

    it('rejects a rerun when the persisted opening movement snapshots do not match', async () => {
        const { db, state } = buildDb();
        await seedInventoryItemWithOpeningBalance(db, baseInput);
        state.movements[0].performedByNameSnapshot = 'Wrong Actor';

        await expect(seedInventoryItemWithOpeningBalance(db, baseInput))
            .rejects.toThrow('Stored seed inventory opening command failed integrity validation');
        expect(state.items).toHaveLength(1);
        expect(state.commands).toHaveLength(1);
        expect(state.movements).toHaveLength(1);
    });

    it('uses facility-specific deterministic identities for the same SKU', async () => {
        const { db, state } = buildDb();

        await seedInventoryItemWithOpeningBalance(db, baseInput);
        await seedInventoryItemWithOpeningBalance(db, { ...baseInput, facilityId: 'facility-b' });

        expect(state.items).toHaveLength(2);
        expect(new Set(state.commands.map(command => command.idempotencyKey)).size).toBe(2);
        expect(state.movements.map(movement => movement.facilityId)).toEqual(['facility-a', 'facility-b']);
    });

    it.each([
        ['command', 'command insert failed'],
        ['movement', 'movement insert failed'],
        ['complete', 'command completion failed'],
    ] as const)('rolls back item/opening ledger when %s persistence fails', async (failStage, message) => {
        const { db, state } = buildDb({ failStage });

        await expect(seedInventoryItemWithOpeningBalance(db, baseInput))
            .rejects.toThrow(message);

        expect(state).toEqual({ items: [], commands: [], movements: [] });
    });

    it('rejects a seed actor that is not current active approved ADMIN/SUPER_ADMIN', async () => {
        const { db, state } = buildDb({ invalidActor: true });

        await expect(seedInventoryItemWithOpeningBalance(db, baseInput))
            .rejects.toThrow('Seed inventory actor must be an active approved administrator');
        expect(state).toEqual({ items: [], commands: [], movements: [] });
    });
});
