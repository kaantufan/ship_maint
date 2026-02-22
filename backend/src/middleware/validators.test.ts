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

describe('validateStockMovement', () => {
    it('passes with valid IN movement', async () => {
        const result = await runValidation(validateStockMovement, {
            type: 'IN',
            quantity: 10,
            expectedVersion: 0,
        });
        expect(result.isEmpty()).toBe(true);
    });

    it('fails with invalid type', async () => {
        const result = await runValidation(validateStockMovement, {
            type: 'INVALID',
            quantity: 10,
            expectedVersion: 0,
        });
        expect(result.isEmpty()).toBe(false);
    });

    it('fails with negative quantity', async () => {
        const result = await runValidation(validateStockMovement, {
            type: 'IN',
            quantity: -5,
            expectedVersion: 0,
        });
        expect(result.isEmpty()).toBe(false);
    });

    it('fails without expectedVersion', async () => {
        const result = await runValidation(validateStockMovement, {
            type: 'IN',
            quantity: 10,
        });
        expect(result.isEmpty()).toBe(false);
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
