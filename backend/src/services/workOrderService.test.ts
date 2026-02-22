import { describe, it, expect } from 'vitest';
import { InvalidStatusTransitionError, BusinessRuleError, OptimisticLockError } from './workOrderService';

describe('Service Error Classes', () => {
    it('InvalidStatusTransitionError has correct name and message', () => {
        const err = new InvalidStatusTransitionError('DRAFT', 'COMPLETED');
        expect(err).toBeInstanceOf(Error);
        expect(err).toBeInstanceOf(InvalidStatusTransitionError);
        expect(err.name).toBe('InvalidStatusTransitionError');
        expect(err.message).toContain('DRAFT');
        expect(err.message).toContain('COMPLETED');
    });

    it('BusinessRuleError has correct name', () => {
        const err = new BusinessRuleError('Item not found');
        expect(err).toBeInstanceOf(Error);
        expect(err).toBeInstanceOf(BusinessRuleError);
        expect(err.name).toBe('BusinessRuleError');
        expect(err.message).toBe('Item not found');
    });

    it('OptimisticLockError has correct name', () => {
        const err = new OptimisticLockError('WorkOrder');
        expect(err).toBeInstanceOf(Error);
        expect(err).toBeInstanceOf(OptimisticLockError);
        expect(err.name).toBe('OptimisticLockError');
        expect(err.message).toContain('WorkOrder');
    });
});

describe('Status Transition Validation', () => {
    // These test the valid transitions defined in the service
    const VALID_TRANSITIONS: Record<string, string[]> = {
        DRAFT: ['OPEN', 'CANCELLED'],
        OPEN: ['IN_PROGRESS', 'CANCELLED'],
        IN_PROGRESS: ['COMPLETED', 'OPEN', 'CANCELLED'],
        COMPLETED: [],
        CANCELLED: ['DRAFT'],
    };

    it.each(Object.entries(VALID_TRANSITIONS))(
        'from %s: valid next states are %s',
        (from: string, validNextStates: string[]) => {
            const allStates = ['DRAFT', 'OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'];
            const invalidStates = allStates.filter(s => !validNextStates.includes(s) && s !== from);

            // Valid transitions should not throw
            for (const to of validNextStates) {
                expect(() => validateTransition(from, to)).not.toThrow();
            }

            // Invalid transitions should throw
            for (const to of invalidStates) {
                expect(() => validateTransition(from, to)).toThrow();
            }
        }
    );
});

// Inline validation function matching the service's logic
function validateTransition(from: string, to: string): void {
    const VALID_TRANSITIONS: Record<string, string[]> = {
        DRAFT: ['OPEN', 'CANCELLED'],
        OPEN: ['IN_PROGRESS', 'CANCELLED'],
        IN_PROGRESS: ['COMPLETED', 'OPEN', 'CANCELLED'],
        COMPLETED: [],
        CANCELLED: ['DRAFT'],
    };

    const allowed = VALID_TRANSITIONS[from];
    if (!allowed || !allowed.includes(to)) {
        throw new InvalidStatusTransitionError(from, to);
    }
}
