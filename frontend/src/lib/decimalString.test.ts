import { describe, expect, it } from 'vitest';
import {
    addDecimalStrings,
    DecimalStringError,
    normalizeDecimalString,
    parseAdjustmentDelta,
    parseMoneyDecimalString,
    parseQuantityDecimalString,
    parseStockDecimalString,
} from './decimalString';

describe('frontend DecimalString contract', () => {
    it.each([undefined, null, '', '01', '+1', '1.', '.1', '1e3', '-0', '1.230', '0.000', '0.0001', 2])(
        'rejects %p',
        (value) => expect(() => parseQuantityDecimalString(value)).toThrow(DecimalStringError),
    );

    it('accepts canonical quantities and stock zero', () => {
        expect(parseQuantityDecimalString('0.1')).toBe('0.1');
        expect(parseStockDecimalString('0')).toBe('0');
        expect(parseMoneyDecimalString('0.0001')).toBe('0.0001');
    });

    it('uses exact arithmetic', () => {
        expect(addDecimalStrings('0.1' as never, '0.2' as never)).toBe('0.3');
        expect(normalizeDecimalString('1.500')).toBe('1.5');
        expect(parseAdjustmentDelta('-0.1')).toBe('-0.1');
    });
});
