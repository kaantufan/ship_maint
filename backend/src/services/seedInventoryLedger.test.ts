import { describe, expect, it, vi } from 'vitest';
import { seedInventoryItemWithOpeningBalance } from './seedInventoryLedger';

type State = {
    items: any[];
    commands: any[];
    movements: any[];
};

type EvidenceMutation = {
    label: string;
    mutate: (state: State) => void;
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
    facilityOverride?: Record<string, unknown>;
    actorOverride?: Record<string, unknown>;
    supplierRows?: Array<{ id: string; name: string }>;
} = {}) {
    const state: State = { items: [], commands: [], movements: [] };
    const db: any = {};
    const facilityA = {
        id: 'facility-a', companyId: 'company-a', isActive: true, deletedAt: null,
        ...options.facilityOverride,
    };
    const facilityB = {
        id: 'facility-b', companyId: 'company-a', isActive: true, deletedAt: null,
    };
    const actor = {
        id: 'admin-a', companyId: 'company-a', name: 'Seed Admin', role: 'ADMIN',
        status: 'APPROVED', isActive: true, deletedAt: null,
        ...options.actorOverride,
    };
    const matchesFilter = (actual: unknown, expected: any): boolean => {
        if (expected === undefined) return true;
        if (expected !== null && typeof expected === 'object' && !(expected instanceof Date)) {
            if ('equals' in expected) return actual === expected.equals;
            if ('in' in expected) return expected.in.includes(actual);
            if ('not' in expected) return actual !== expected.not;
        }
        return actual === expected;
    };
    db.facility = {
        findFirst: vi.fn(async ({ where }: any) => [facilityA, facilityB].find(candidate => (
            matchesFilter(candidate.id, where.id)
            && matchesFilter(candidate.companyId, where.companyId)
            && matchesFilter(candidate.isActive, where.isActive)
            && matchesFilter(candidate.deletedAt, where.deletedAt)
        )) ?? null),
    };
    db.user = {
        findFirst: vi.fn(async ({ where }: any) => (
            matchesFilter(actor.id, where.id)
            && matchesFilter(actor.companyId, where.companyId)
            && matchesFilter(actor.isActive, where.isActive)
            && matchesFilter(actor.deletedAt, where.deletedAt)
            && matchesFilter(actor.status, where.status)
            && matchesFilter(actor.role, where.role)
                ? actor
                : null
        )),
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
            const command = {
                id: `command-${state.commands.length + 1}`,
                result: null,
                completedAt: null,
                mappingItemId: null,
                mappingFacilityId: null,
                ...data,
            };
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
            matchesFilter(movement.companyId, where.companyId)
            && matchesFilter(movement.inventoryCommandId, where.inventoryCommandId)
            && matchesFilter(movement.inventoryItemId, where.inventoryItemId)
            && matchesFilter(movement.facilityId, where.facilityId)
        )).slice(0, take)),
        create: vi.fn(async ({ data }: any) => {
            if (options.failStage === 'movement') throw new Error('movement insert failed');
            const movement = {
                id: `movement-${state.movements.length + 1}`,
                maintenanceRecordId: null,
                workOrderId: null,
                ...data,
            };
            state.movements.push(movement);
            return movement;
        }),
    };
    db.$queryRaw = vi.fn(async () => options.supplierRows ?? [{
        id: 'supplier-a',
        name: 'Seed Supplier',
    }]);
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

function writeCounts(db: any) {
    return {
        itemCreate: db.inventoryItem.create.mock.calls.length,
        itemUpdate: db.inventoryItem.updateMany.mock.calls.length,
        commandCreate: db.inventoryCommand.create.mock.calls.length,
        commandUpdate: db.inventoryCommand.update.mock.calls.length,
        movementCreate: db.stockMovement.create.mock.calls.length,
    };
}

async function expectEvidenceConflictWithoutWrites(db: any, before: ReturnType<typeof writeCounts>) {
    await expect(seedInventoryItemWithOpeningBalance(db, baseInput))
        .rejects.toThrow('Stored seed inventory evidence conflict');
    expect(writeCounts(db)).toEqual(before);
}

const commandEvidenceMutations: EvidenceMutation[] = [
    { label: 'null completedAt', mutate: state => { state.commands[0].completedAt = null; } },
    { label: 'missing completedAt', mutate: state => { delete state.commands[0].completedAt; } },
    { label: 'wrong command id', mutate: state => { state.commands[0].id = 'wrong-command'; } },
    { label: 'wrong company', mutate: state => { state.commands[0].companyId = 'company-b'; } },
    { label: 'wrong idempotency key', mutate: state => { state.commands[0].idempotencyKey = 'wrong-key'; } },
    { label: 'wrong kind', mutate: state => { state.commands[0].kind = 'REMOVE'; } },
    { label: 'pending status', mutate: state => { state.commands[0].status = 'PENDING'; } },
    { label: 'wrong payload hash', mutate: state => { state.commands[0].payloadHash = 'wrong-hash'; } },
    { label: 'wrong actor id', mutate: state => { state.commands[0].actorId = 'other-admin'; } },
    { label: 'wrong actor snapshot', mutate: state => { state.commands[0].actorNameSnapshot = 'Other Admin'; } },
    { label: 'non-null mapping item', mutate: state => { state.commands[0].mappingItemId = 'item-1'; } },
    { label: 'non-null mapping facility', mutate: state => { state.commands[0].mappingFacilityId = 'facility-a'; } },
    { label: 'missing mapping item context', mutate: state => { delete state.commands[0].mappingItemId; } },
    { label: 'missing mapping facility context', mutate: state => { delete state.commands[0].mappingFacilityId; } },
    { label: 'null result', mutate: state => { state.commands[0].result = null; } },
    { label: 'array result', mutate: state => { state.commands[0].result = []; } },
    { label: 'extra result key', mutate: state => { state.commands[0].result.extra = true; } },
    { label: 'missing result key', mutate: state => { delete state.commands[0].result.version; } },
    { label: 'wrong result kind', mutate: state => { state.commands[0].result.kind = 'RESTOCK'; } },
    { label: 'wrong result command', mutate: state => { state.commands[0].result.commandId = 'wrong-command'; } },
    { label: 'wrong result movement', mutate: state => { state.commands[0].result.movementId = 'wrong-movement'; } },
    { label: 'wrong result item', mutate: state => { state.commands[0].result.itemId = 'wrong-item'; } },
    { label: 'wrong result facility', mutate: state => { state.commands[0].result.facilityId = 'facility-b'; } },
    { label: 'wrong result previous stock', mutate: state => { state.commands[0].result.previousStock = 1; } },
    { label: 'wrong result new stock', mutate: state => { state.commands[0].result.newStock = 6; } },
    { label: 'wrong result version', mutate: state => { state.commands[0].result.version = 3; } },
    { label: 'replayed result', mutate: state => { state.commands[0].result.replayed = true; } },
];

const movementEvidenceMutations: EvidenceMutation[] = [
    { label: 'zero movements', mutate: state => { state.movements.splice(0); } },
    { label: 'two movements', mutate: state => { state.movements.push({ ...state.movements[0], id: 'movement-2' }); } },
    { label: 'wrong movement id', mutate: state => { state.movements[0].id = 'wrong-movement'; } },
    { label: 'wrong movement type', mutate: state => { state.movements[0].type = 'OUT'; } },
    { label: 'wrong movement quantity', mutate: state => { state.movements[0].quantity = 4; } },
    { label: 'wrong movement previous stock', mutate: state => { state.movements[0].previousStock = 1; } },
    { label: 'wrong movement new stock', mutate: state => { state.movements[0].newStock = 6; } },
    { label: 'wrong movement item', mutate: state => { state.movements[0].inventoryItemId = 'wrong-item'; } },
    { label: 'wrong movement facility', mutate: state => { state.movements[0].facilityId = 'facility-b'; } },
    { label: 'wrong movement command', mutate: state => { state.movements[0].inventoryCommandId = 'wrong-command'; } },
    { label: 'wrong movement actor', mutate: state => { state.movements[0].performedById = 'other-admin'; } },
    { label: 'wrong movement actor snapshot', mutate: state => { state.movements[0].performedByNameSnapshot = 'Other Admin'; } },
    { label: 'wrong movement company', mutate: state => { state.movements[0].companyId = 'company-b'; } },
    { label: 'wrong movement reason', mutate: state => { state.movements[0].reason = 'Manual restock'; } },
    { label: 'maintenance parent attached', mutate: state => { state.movements[0].maintenanceRecordId = 'maintenance-1'; } },
    { label: 'work-order parent attached', mutate: state => { state.movements[0].workOrderId = 'work-order-1'; } },
];

const itemEvidenceMutations: EvidenceMutation[] = [
    { label: 'wrong item current stock', mutate: state => { state.items[0].currentStock = 4; } },
    { label: 'wrong item version', mutate: state => { state.items[0].version = 3; } },
    { label: 'wrong item facility', mutate: state => { state.items[0].facilityId = 'facility-b'; } },
];

describe('seedInventoryItemWithOpeningBalance', () => {
    it('takes a tenant-scoped key-share lock before creating a supplier-linked item', async () => {
        const { db, state } = buildDb();

        await seedInventoryItemWithOpeningBalance(db, {
            ...baseInput,
            supplierId: 'supplier-a',
        });

        const lockQuery = db.$queryRaw.mock.calls[0][0];
        expect(lockQuery.strings.join('?')).toContain('FOR KEY SHARE');
        expect(lockQuery.strings.join('?')).toContain('"companyId"');
        expect(lockQuery.values).toEqual(['supplier-a', 'company-a']);
        expect(db.$queryRaw.mock.invocationCallOrder[0])
            .toBeLessThan(db.inventoryItem.create.mock.invocationCallOrder[0]);
        expect(state.items[0]).toMatchObject({
            supplierId: 'supplier-a',
            supplierNameSnapshot: 'Seed Supplier',
        });
    });

    it('fails closed before item creation when the scoped supplier lock finds no active row', async () => {
        const { db, state } = buildDb({ supplierRows: [] });

        await expect(seedInventoryItemWithOpeningBalance(db, {
            ...baseInput,
            supplierId: 'missing-or-deleted',
        })).rejects.toThrow('Seed inventory supplier must be active in the same tenant');

        expect(state).toEqual({ items: [], commands: [], movements: [] });
        expect(db.inventoryItem.create).not.toHaveBeenCalled();
    });

    it('persists an exact RESTOCK command lifecycle and one opening IN movement', async () => {
        const { db, state } = buildDb();

        const item = await seedInventoryItemWithOpeningBalance(db, baseInput);

        expect(item).toMatchObject({ currentStock: 5, version: 2, facilityId: 'facility-a' });
        expect(state.items).toHaveLength(1);
        expect(state.commands).toHaveLength(1);
        expect(state.movements).toHaveLength(1);
        expect(state.movements[0]).toMatchObject({
            type: 'IN', quantity: 5, previousStock: 0, newStock: 5,
            reason: 'Seed opening balance',
            inventoryItemId: state.items[0].id, facilityId: 'facility-a',
            inventoryCommandId: state.commands[0].id,
            maintenanceRecordId: null, workOrderId: null,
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

    it('accepts decimal-compatible values returned by a PostgreSQL client on rerun', async () => {
        const { db, state } = buildDb();

        await seedInventoryItemWithOpeningBalance(db, baseInput);
        // Decimal.js instances are serialized as canonical strings at the
        // Prisma boundary; the production helper also accepts Decimal
        // instances (covered by the disposable PostgreSQL seed rehearsal).
        state.items[0].currentStock = '5.000';
        state.movements[0].quantity = '5.000';
        state.movements[0].previousStock = '0.000';
        state.movements[0].newStock = '5.000';

        await seedInventoryItemWithOpeningBalance(db, baseInput);

        expect(state.items).toHaveLength(1);
        expect(state.commands).toHaveLength(1);
        expect(state.movements).toHaveLength(1);
    });

    it.each(commandEvidenceMutations)('rejects mutated command evidence: $label', async ({ mutate }) => {
        const { db, state } = buildDb();
        await seedInventoryItemWithOpeningBalance(db, baseInput);
        const before = writeCounts(db);
        mutate(state);

        await expectEvidenceConflictWithoutWrites(db, before);
    });

    it.each(movementEvidenceMutations)('rejects mutated movement evidence: $label', async ({ mutate }) => {
        const { db, state } = buildDb();
        await seedInventoryItemWithOpeningBalance(db, baseInput);
        const before = writeCounts(db);
        mutate(state);

        await expectEvidenceConflictWithoutWrites(db, before);
    });

    it.each(itemEvidenceMutations)('rejects mutated item evidence: $label', async ({ mutate }) => {
        const { db, state } = buildDb();
        await seedInventoryItemWithOpeningBalance(db, baseInput);
        const before = writeCounts(db);
        mutate(state);

        await expectEvidenceConflictWithoutWrites(db, before);
    });

    it('requires pristine zero-opening evidence on rerun', async () => {
        const { db, state } = buildDb();
        const zeroInput = { ...baseInput, openingStock: 0 };
        await seedInventoryItemWithOpeningBalance(db, zeroInput);
        const before = writeCounts(db);

        await seedInventoryItemWithOpeningBalance(db, zeroInput);

        expect(writeCounts(db)).toEqual(before);
        expect(state).toMatchObject({
            items: [{ currentStock: 0, version: 1, facilityId: 'facility-a' }],
            commands: [],
            movements: [],
        });
    });

    it.each([
        ['non-zero item stock', (state: State) => { state.items[0].currentStock = 1; }],
        ['non-initial item version', (state: State) => { state.items[0].version = 2; }],
        ['matching command', (state: State, db: any) => {
            const idempotencyKey = db.inventoryCommand.findFirst.mock.calls.at(-1)[0].where.idempotencyKey;
            state.commands.push({ id: 'rogue-command', companyId: 'company-a', idempotencyKey });
        }],
        ['matching movement', (state: State) => {
            state.movements.push({
                id: 'rogue-movement', companyId: 'company-a', inventoryItemId: state.items[0].id,
                facilityId: 'facility-a', inventoryCommandId: null,
            });
        }],
    ] as const)('rejects dirty zero-opening evidence: %s', async (_label, mutate) => {
        const { db, state } = buildDb();
        const zeroInput = { ...baseInput, openingStock: 0 };
        await seedInventoryItemWithOpeningBalance(db, zeroInput);
        const before = writeCounts(db);
        mutate(state, db);

        await expect(seedInventoryItemWithOpeningBalance(db, zeroInput))
            .rejects.toThrow('Stored seed inventory evidence conflict');
        expect(writeCounts(db)).toEqual(before);
    });

    it.each([
        ['wrong id', { id: 'facility-x' }],
        ['foreign tenant', { companyId: 'company-b' }],
        ['inactive', { isActive: false }],
        ['deleted', { deletedAt: new Date('2026-01-01T00:00:00.000Z') }],
    ])('rejects a tempting facility row when %s predicate does not match', async (_label, facilityOverride) => {
        const { db, state } = buildDb({ facilityOverride });

        await expect(seedInventoryItemWithOpeningBalance(db, baseInput))
            .rejects.toThrow('Seed inventory facility must be active in the same tenant');
        expect(state).toEqual({ items: [], commands: [], movements: [] });
        expect(writeCounts(db)).toEqual({
            itemCreate: 0, itemUpdate: 0, commandCreate: 0, commandUpdate: 0, movementCreate: 0,
        });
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

    it.each([
        ['wrong id', { id: 'admin-x' }],
        ['foreign tenant', { companyId: 'company-b' }],
        ['inactive', { isActive: false }],
        ['deleted', { deletedAt: new Date('2026-01-01T00:00:00.000Z') }],
        ['unapproved', { status: 'PENDING' }],
        ['manager role', { role: 'MANAGER' }],
        ['technician role', { role: 'TECHNICIAN' }],
        ['viewer role', { role: 'VIEWER' }],
        ['requester role', { role: 'REQUESTER' }],
    ])('rejects a tempting actor row when %s predicate does not match', async (_label, actorOverride) => {
        const { db, state } = buildDb({ actorOverride });

        await expect(seedInventoryItemWithOpeningBalance(db, baseInput))
            .rejects.toThrow('Seed inventory actor must be an active approved administrator');
        expect(state).toEqual({ items: [], commands: [], movements: [] });
        expect(writeCounts(db)).toEqual({
            itemCreate: 0, itemUpdate: 0, commandCreate: 0, commandUpdate: 0, movementCreate: 0,
        });
    });

    it('accepts SUPER_ADMIN as the other exact canonical opening actor role', async () => {
        const { db, state } = buildDb({ actorOverride: { role: 'SUPER_ADMIN' } });

        await seedInventoryItemWithOpeningBalance(db, baseInput);

        expect(state.commands[0]).toMatchObject({ actorId: 'admin-a', actorNameSnapshot: 'Seed Admin' });
    });
});
