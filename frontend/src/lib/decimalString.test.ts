import { describe, expect, it } from 'vitest';
import Decimal from 'decimal.js';
import {
    addDecimalStrings,
    DecimalStringError,
    normalizeDecimalString,
    parseAdjustmentDelta,
    parseMoneyDecimalString,
    parseQuantityDecimalString,
    parseStockDecimalString,
    subtractDecimalStrings,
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

    it('enforces canonical scale, sign, and configured bounds', () => {
        expect(parseQuantityDecimalString('999999999999999.999')).toBe('999999999999999.999');
        expect(parseMoneyDecimalString('999999999999999.9999')).toBe('999999999999999.9999');
        expect(parseAdjustmentDelta('-999999999999999.999')).toBe('-999999999999999.999');
        expect(parseQuantityDecimalString('0', true)).toBe('0');
        expect(() => parseQuantityDecimalString('0')).toThrow(DecimalStringError);
        expect(() => parseQuantityDecimalString('1000000000000000')).toThrow(DecimalStringError);
        expect(() => parseMoneyDecimalString('0.00001')).toThrow(DecimalStringError);
        expect(() => parseAdjustmentDelta('-1000000000000000')).toThrow(DecimalStringError);
        expect(() => parseAdjustmentDelta('1.0000')).toThrow(DecimalStringError);
    });

    it('rejects invalid normalization and negative arithmetic results', () => {
        expect(() => normalizeDecimalString(new Decimal('NaN'))).toThrow(DecimalStringError);
        expect(() => normalizeDecimalString('-0.1')).toThrow(DecimalStringError);
        expect(() => normalizeDecimalString('1.2345')).toThrow(DecimalStringError);
        expect(() => subtractDecimalStrings('0.1' as never, '0.2' as never)).toThrow('Decimal result cannot be negative');
    });
});
