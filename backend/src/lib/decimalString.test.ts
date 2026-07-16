import { describe, expect, it } from 'vitest';
import {
    addDecimalStrings,
    decimalToString,
    decimalReadToPrisma,
    DecimalStringError,
    parseAdjustmentDelta,
    parseMoneyDecimalString,
    parseQuantityDecimalString,
    parseStockDecimalString,
} from './decimalString';

describe('canonical DecimalString', () => {
    it.each([
        undefined, null, '', ' ', 1, 1.25, '01', '+1', '1.', '.1', '1e3', '1E-3',
        '-0', '-0.0', '1.230', '0.000', '0.0001', '1000000000000000',
    ])('rejects %p', (value) => {
        expect(() => parseQuantityDecimalString(value)).toThrow(DecimalStringError);
    });

    it.each(['0', '0.001', '0.1', '1', '1.25', '999999999999999.999'])('accepts %s', (value) => {
        expect(parseStockDecimalString(value)).toBe(value);
    });

    it('rejects JSON numbers for new commands', () => {
        expect(() => parseQuantityDecimalString(2)).toThrow(DecimalStringError);
        expect(() => parseMoneyDecimalString(0.1)).toThrow(DecimalStringError);
    });

    it('accepts signed non-zero adjustment deltas only', () => {
        expect(parseAdjustmentDelta('-0.1')).toBe('-0.1');
        expect(parseAdjustmentDelta('0.1')).toBe('0.1');
        expect(() => parseAdjustmentDelta('-0')).toThrow(DecimalStringError);
    });

    it('keeps 0.1 + 0.2 exact', () => {
        expect(addDecimalStrings('0.1' as never, '0.2' as never)).toBe('0.3');
        expect(decimalToString('1.500')).toBe('1.5');
    });

    it('normalizes legacy numeric reads without using native float arithmetic', () => {
        expect(decimalToString(2)).toBe('2');
        expect(decimalReadToPrisma(0.1).toString()).toBe('0.1');
        expect(decimalReadToPrisma('1.500').toString()).toBe('1.5');
        expect(() => decimalReadToPrisma({ value: '1' })).toThrow(DecimalStringError);
    });
});
