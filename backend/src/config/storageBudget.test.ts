import { describe, expect, it } from 'vitest';
import { resolveStorageBudgetHardLimit } from './index';

describe('storage budget hard limit', () => {
    it('is opt-in outside the production composition', () => {
        expect(resolveStorageBudgetHardLimit(undefined)).toBeNull();
    });

    it('accepts a positive safe integer byte ceiling', () => {
        expect(resolveStorageBudgetHardLimit('536870912')).toBe(536870912);
    });

    it.each(['', '0', '-1', '1.5', 'NaN', '9007199254740992'])(
        'rejects invalid value %s',
        (value) => {
            expect(() => resolveStorageBudgetHardLimit(value))
                .toThrow('STORAGE_BUDGET_HARD_LIMIT_BYTES must be a positive safe integer');
        },
    );
});
