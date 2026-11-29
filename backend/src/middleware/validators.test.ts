import { describe, it, expect } from 'vitest';
import { validationResult } from 'express-validator';
import {
    validateWorkOrderCreate,
    validateWorkOrderComplete,
    validateWorkOrderAssign,
    validateStockMovement,
    validateRankUpdate,
    validateSupplierUpdate,
    validateFacilityTypeUpdate,
    validateMaintenanceTypeUpdate,
    validateInventoryItemCreate,
    validateInventoryItemUpdate,
    validateInventoryAdjustment,
    validateInventoryDelete,
    validateInventoryFacilityAssignment,
    validateBomCreate,
    validateBomUpdate,
    validatePartCreate,
    validatePartUpdate,
    validateRunningHoursLog,
} from './validators';

/**
 * Helper to run express-validator chains against a mock request.
 */
async function runValidation(
    chains: any[],
    body: Record<string, any> = {},
    params: Record<string, any> = {}
) {
    const req: any = {
        body,
        params,
        query: {},
        headers: {},
        cookies: {},
    };
    const res: any = {};
    
    for (const chain of chains) {
        await chain.run(req);
    }
    
    return validationResult(req);
}

describe('validateWorkOrderCreate', () => {
    it('passes with valid title', async () => {
        const result = await runValidation(validateWorkOrderCreate, {
            title: 'Fix engine pump',
        });
        expect(result.isEmpty()).toBe(true);
    });

    it('fails when title is missing', async () => {
        const result = await runValidation(validateWorkOrderCreate, {});
        expect(result.isEmpty()).toBe(false);
        const errors = result.array();
        expect(errors.some((e: any) => e.path === 'title')).toBe(true);
    });

    it('fails when title is empty string', async () => {
        const result = await runValidation(validateWorkOrderCreate, { title: '  ' });
        expect(result.isEmpty()).toBe(false);
    });

    it('fails with invalid type', async () => {
        const result = await runValidation(validateWorkOrderCreate, {
            title: 'Test',
            type: 'INVALID_TYPE',
        });
        expect(result.isEmpty()).toBe(false);
        const errors = result.array();
        expect(errors.some((e: any) => e.path === 'type')).toBe(true);
    });

    it('accepts valid optional fields', async () => {
        const result = await runValidation(validateWorkOrderCreate, {
            title: 'Fix pump',
            type: 'PLANNED',
            priority: 'HIGH',
            estimatedHours: 5,
        });
        expect(result.isEmpty()).toBe(true);
    });
});

describe('validateWorkOrderComplete', () => {
    it('passes with valid workDescription', async () => {
        const result = await runValidation(validateWorkOrderComplete, {
            workDescription: 'Replaced the pump seal',
            version: 1,
        });
        expect(result.isEmpty()).toBe(true);
    });

    it('fails when version is missing', async () => {
        const result = await runValidation(validateWorkOrderComplete, {
            workDescription: 'Did work',
        });
        expect(result.isEmpty()).toBe(false);
    });

    it('accepts a counter reading and rejects a negative one', async () => {
        expect((await runValidation(validateWorkOrderComplete, { version: 1, runningHoursReading: 1520.5 })).isEmpty()).toBe(true);
        expect((await runValidation(validateWorkOrderComplete, { version: 1, runningHoursReading: -1 })).isEmpty()).toBe(false);
    });
});

describe('validateWorkOrderAssign', () => {
    it('passes with valid assignedToId', async () => {
        const result = await runValidation(validateWorkOrderAssign, {
            assignedToId: 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11',
        });
        expect(result.isEmpty()).toBe(true);
    });

    it('fails when assignedToId is not a UUID', async () => {
        const result = await runValidation(validateWorkOrderAssign, {
            assignedToId: 'not-a-uuid',
        });
        expect(result.isEmpty()).toBe(false);
    });
});

describe('validatePartUpdate', () => {
    it('requires a positive integer expectedVersion and normalizes a numeric string', async () => {
        expect((await runValidation(validatePartUpdate, {
            name: 'Cooling pump',
            expectedVersion: 1,
        })).isEmpty()).toBe(true);

        const numericString = { name: 'Cooling pump', expectedVersion: '2' as any };
        expect((await runValidation(validatePartUpdate, numericString)).isEmpty()).toBe(true);
        expect(numericString.expectedVersion).toBe(2);

        for (const expectedVersion of [undefined, 0, -1, 1.5, '1.5']) {
            const result = await runValidation(validatePartUpdate, {
                name: 'Cooling pump',
                ...(expectedVersion === undefined ? {} : { expectedVersion }),
            });
            expect(result.isEmpty()).toBe(false);
        }
    });

    it('accepts a past last maintenance date and a zero counter reading, rejects a future date', async () => {
        const body = { expectedVersion: 1, lastMaintenanceDate: '2026-09-10', lastMaintenanceHours: 0 };
        expect((await runValidation(validatePartUpdate, body)).isEmpty()).toBe(true);
        expect(body.lastMaintenanceHours).toBe(0);

        const future = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
        for (const bad of [{ lastMaintenanceDate: future }, { lastMaintenanceDate: 'yesterday' }, { lastMaintenanceHours: -1 }, { lastMaintenanceHours: '' }]) {
            expect((await runValidation(validatePartUpdate, { expectedVersion: 1, ...bad })).isEmpty()).toBe(false);
        }
    });
});

describe('part interval bounds', () => {
    const systemId = '00000000-0000-4000-8000-000000000000';

    it.each([
        ['create', validatePartCreate, { name: 'Pump', systemId }],
        ['update', validatePartUpdate, { expectedVersion: 1 }],
    ])('accepts 100 years and refuses more on %s, so next-due stays a valid date', async (_label, chains, base) => {
        expect((await runValidation(chains, { ...base, maintenanceIntervalDays: 36_500, maintenanceIntervalHours: 876_000 })).isEmpty()).toBe(true);
        const days = (await runValidation(chains, { ...base, maintenanceIntervalDays: 99_980_000 })).array();
        expect(days).toEqual([expect.objectContaining({ path: 'maintenanceIntervalDays', msg: 'maintenanceIntervalDays must be 36500 or less' })]);
        const hours = (await runValidation(chains, { ...base, maintenanceIntervalHours: 876_001 })).array();
        expect(hours).toEqual([expect.objectContaining({ path: 'maintenanceIntervalHours', msg: 'maintenanceIntervalHours must be 876000 or less' })]);
    });
});

describe('validateRunningHoursLog', () => {
    it('accepts an explicit boolean correction flag only', async () => {
        expect((await runValidation(validateRunningHoursLog, { reading: 10, correction: true })).isEmpty()).toBe(true);
        expect((await runValidation(validateRunningHoursLog, { reading: 10 })).isEmpty()).toBe(true);
        expect((await runValidation(validateRunningHoursLog, { reading: 10, correction: 'yes' })).isEmpty()).toBe(false);
        const shown = { reading: 10, correction: true, expectedCurrent: '1250.5' as unknown as number };
        expect((await runValidation(validateRunningHoursLog, shown)).isEmpty()).toBe(true);
        expect(shown.expectedCurrent).toBe(1250.5);
        expect((await runValidation(validateRunningHoursLog, { reading: 10, expectedCurrent: -1 })).isEmpty()).toBe(false);
    });
});

describe('validateStockMovement', () => {
    const idempotencyKey = 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22';
    it('passes with valid RESTOCK command', async () => {
        const result = await runValidation(validateStockMovement, {
            type: 'RESTOCK',
            quantity: '10',
            expectedVersion: 1,
            idempotencyKey,
        });
        expect(result.isEmpty()).toBe(true);
    });

    it('fails with invalid type', async () => {
        const result = await runValidation(validateStockMovement, {
            type: 'INVALID',
            quantity: '10',
            expectedVersion: 1,
            idempotencyKey,
        });
        expect(result.isEmpty()).toBe(false);
    });

    it('fails with negative quantity', async () => {
        const result = await runValidation(validateStockMovement, {
            type: 'RESTOCK',
            quantity: '-5',
            expectedVersion: 1,
            idempotencyKey,
        });
        expect(result.isEmpty()).toBe(false);
    });

    it('fails without expectedVersion', async () => {
        const result = await runValidation(validateStockMovement, {
            type: 'RESTOCK',
            quantity: '10',
            idempotencyKey,
        });
        expect(result.isEmpty()).toBe(false);
    });
});

describe('canonical BOM decimal quantity validators', () => {
    const inventoryItemId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

    it('accepts a positive canonical decimal string and leaves it as a string', async () => {
        const body = { inventoryItemId, quantity: '0.125' };
        const result = await runValidation(validateBomCreate, body);
        expect(result.isEmpty()).toBe(true);
        expect(body.quantity).toBe('0.125');
    });

    it.each([2, '1e3', '01', '1.230', '0', '0.0001', '9999999999999999'])('rejects non-canonical BOM quantity %p', async (quantity) => {
        const result = await runValidation(validateBomCreate, { inventoryItemId, quantity });
        expect(result.isEmpty()).toBe(false);
    });

    it('allows notes-only updates but rejects an invalid quantity when present', async () => {
        expect((await runValidation(validateBomUpdate, { notes: 'replace filter' })).isEmpty()).toBe(true);
        expect((await runValidation(validateBomUpdate, { quantity: '0.5' })).isEmpty()).toBe(true);
        expect((await runValidation(validateBomUpdate, { quantity: 1 })).isEmpty()).toBe(false);
    });
});

describe('CP2 inventory command validators', () => {
    const facilityId = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
    const key = 'b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22';

    it('accepts canonical decimal minimum stock and rejects caller-owned opening stock on create', async () => {
        expect((await runValidation(validateInventoryItemCreate, { name: '  Bolt  ', facilityId })).isEmpty()).toBe(true);
        expect((await runValidation(validateInventoryItemCreate, { name: 'Bolt' })).isEmpty()).toBe(false);
        expect((await runValidation(validateInventoryItemCreate, { name: 'Bolt', facilityId, currentStock: 2 })).isEmpty()).toBe(false);
        expect((await runValidation(validateInventoryItemCreate, { name: 'Bolt', facilityId, minimumStock: '2' })).isEmpty()).toBe(true);
        expect((await runValidation(validateInventoryItemCreate, { name: 'Bolt', facilityId, minimumStock: '2.125' })).isEmpty()).toBe(true);
        expect((await runValidation(validateInventoryItemCreate, { name: 'Bolt', facilityId, minimumStock: 2 })).isEmpty()).toBe(false);
        expect((await runValidation(validateInventoryItemCreate, { name: 'Bolt', facilityId, minimumStock: '02' })).isEmpty()).toBe(false);
        expect((await runValidation(validateInventoryItemCreate, { name: false, facilityId })).isEmpty()).toBe(false);
        expect((await runValidation(validateInventoryItemCreate, { name: 'Bolt', facilityId, partNumber: 0 })).isEmpty()).toBe(false);
        expect((await runValidation(validateInventoryItemCreate, { name: 'Bolt', facilityId, description: false })).isEmpty()).toBe(false);
        expect((await runValidation(validateInventoryItemCreate, { name: 'Bolt', facilityId, unit: 0 })).isEmpty()).toBe(false);
        expect((await runValidation(validateInventoryItemCreate, { name: 'Bolt', facilityId, location: false })).isEmpty()).toBe(false);
    });

    it('requires a catalog field plus an in-range integer version and rejects canonical fields', async () => {
        expect((await runValidation(validateInventoryItemUpdate, { name: 'Bolt', expectedVersion: 1 })).isEmpty()).toBe(true);
        expect((await runValidation(validateInventoryItemUpdate, { minimumStock: '2.125', expectedVersion: 1 })).isEmpty()).toBe(true);
        for (const body of [
            { expectedVersion: 1 },
            { name: 'Bolt', expectedVersion: '1' },
            { minimumStock: 2, expectedVersion: 1 },
            { minimumStock: '02', expectedVersion: 1 },
            { name: 'Bolt', expectedVersion: 1, facilityId },
            { name: 'Bolt', expectedVersion: 1, surprise: true },
        ]) expect((await runValidation(validateInventoryItemUpdate, body)).isEmpty()).toBe(false);
        expect((await runValidation(validateInventoryItemUpdate, {
            partNumber: null, description: null, location: null, supplierId: null, expectedVersion: 1,
        })).isEmpty()).toBe(true);
        expect((await runValidation(validateInventoryItemUpdate, { name: false, expectedVersion: 1 })).isEmpty()).toBe(false);
        expect((await runValidation(validateInventoryItemUpdate, { description: 0, expectedVersion: 1 })).isEmpty()).toBe(false);
        expect((await runValidation(validateInventoryItemUpdate, { name: 'Bolt', expectedVersion: 2_147_483_647 })).isEmpty()).toBe(true);
    });

    it('accepts only the exact RESTOCK, REMOVE and COUNT_CORRECTION shapes', async () => {
        expect((await runValidation(validateInventoryAdjustment, { type: 'RESTOCK', quantity: '2.125', expectedVersion: 1, idempotencyKey: key })).isEmpty()).toBe(true);
        expect((await runValidation(validateInventoryAdjustment, { type: 'REMOVE', quantity: '2', reason: ' used ', expectedVersion: 1, idempotencyKey: key })).isEmpty()).toBe(true);
        expect((await runValidation(validateInventoryAdjustment, { type: 'COUNT_CORRECTION', newQuantity: '0', reason: ' count ', expectedVersion: 1, idempotencyKey: key })).isEmpty()).toBe(true);
        for (const body of [
            { type: 'IN', quantity: '2', expectedVersion: 1, idempotencyKey: key },
            { type: 'RESTOCK', quantity: 2, expectedVersion: 1, idempotencyKey: key },
            { type: 'RESTOCK', quantity: 1.5, expectedVersion: 1, idempotencyKey: key },
            { type: 'RESTOCK', quantity: '02', expectedVersion: 1, idempotencyKey: key },
            { type: 'REMOVE', quantity: '2', reason: ' ', expectedVersion: 1, idempotencyKey: key },
            { type: 'COUNT_CORRECTION', quantity: '2', newQuantity: '2', reason: 'count', expectedVersion: 1, idempotencyKey: key },
            { type: 'RESTOCK', quantity: '2', expectedVersion: 1, idempotencyKey: key, workOrderId: facilityId },
        ]) expect((await runValidation(validateInventoryAdjustment, body)).isEmpty()).toBe(false);
    });

    it('locks delete and mapping bodies to exact safe shapes', async () => {
        expect((await runValidation(validateInventoryDelete, { expectedVersion: 1 })).isEmpty()).toBe(true);
        expect((await runValidation(validateInventoryDelete, { expectedVersion: 1, force: true })).isEmpty()).toBe(false);
        expect((await runValidation(validateInventoryFacilityAssignment, { facilityId, expectedVersion: 1, idempotencyKey: key, reason: 'legacy reconciliation' })).isEmpty()).toBe(true);
        expect((await runValidation(validateInventoryFacilityAssignment, { facilityId, expectedVersion: 1, idempotencyKey: key, reason: ' ' })).isEmpty()).toBe(false);
        expect((await runValidation(validateInventoryDelete, { expectedVersion: 2_147_483_647 })).isEmpty()).toBe(true);
        expect((await runValidation(validateInventoryFacilityAssignment, { facilityId, expectedVersion: 2_147_483_647, idempotencyKey: key, reason: 'map' })).isEmpty()).toBe(true);
    });
});

describe('validateRankUpdate', () => {
    it('passes with valid name', async () => {
        const result = await runValidation(validateRankUpdate, {
            name: 'Senior Tech',
        });
        expect(result.isEmpty()).toBe(true);
    });

    it('fails with invalid level', async () => {
        const result = await runValidation(validateRankUpdate, {
            level: -1,
        });
        expect(result.isEmpty()).toBe(false);
    });
});

describe('validateSupplierUpdate', () => {
    it('passes with valid name', async () => {
        const result = await runValidation(validateSupplierUpdate, {
            name: 'Acme Corp',
        });
        expect(result.isEmpty()).toBe(true);
    });

    it('fails with invalid email', async () => {
        const result = await runValidation(validateSupplierUpdate, {
            email: 'not-an-email',
        });
        expect(result.isEmpty()).toBe(false);
    });
});

describe('validateFacilityTypeUpdate', () => {
    it('passes with valid name', async () => {
        const result = await runValidation(validateFacilityTypeUpdate, {
            name: 'Engine Room',
        });
        expect(result.isEmpty()).toBe(true);
    });
});

describe('validateMaintenanceTypeUpdate', () => {
    it('passes with valid name', async () => {
        const result = await runValidation(validateMaintenanceTypeUpdate, {
            name: 'Oil Change',
        });
        expect(result.isEmpty()).toBe(true);
    });
});
