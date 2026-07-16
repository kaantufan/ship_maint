import Decimal from 'decimal.js';
import type { DecimalString } from '@shared/types';

// Re-export the shared wire contract so every frontend surface brands values
// identically.  Parsing remains local because the browser uses decimal.js.
export type { DecimalString } from '@shared/types';

const UNSIGNED = /^(0|[1-9]\d*)(?:\.(\d*[1-9]))?$/;
const SIGNED = /^-?(0|[1-9]\d*)(?:\.(\d*[1-9]))?$/;
const MAX_QUANTITY = new Decimal('999999999999999.999');
const MAX_MONEY = new Decimal('999999999999999.9999');

export class DecimalStringError extends Error {
    readonly code = 'INVALID_DECIMAL';

    constructor(message = 'Decimal value is invalid') {
        super(message);
        this.name = 'DecimalStringError';
    }
}

function parse(value: unknown, scale: number, minimum: Decimal, maximum: Decimal, signed: boolean): DecimalString {
    if (typeof value !== 'string' || value.length === 0) throw new DecimalStringError();
    const match = (signed ? SIGNED : UNSIGNED).exec(value);
    if (!match || (match[2]?.length ?? 0) > scale || /^-0(?:\.0+)?$/.test(value)) {
        throw new DecimalStringError();
    }
    let parsed: Decimal;
    try {
        parsed = new Decimal(value);
    } catch {
        throw new DecimalStringError();
    }
    if (!parsed.isFinite() || parsed.lessThan(minimum) || parsed.greaterThan(maximum)
        || parsed.decimalPlaces() > scale || parsed.toString() !== value) {
        throw new DecimalStringError();
    }
    return value as DecimalString;
}

export function parseQuantityDecimalString(value: unknown, allowZero = false): DecimalString {
    return parse(value, 3, allowZero ? new Decimal(0) : new Decimal('0.001'), MAX_QUANTITY, false);
}

export function parseStockDecimalString(value: unknown): DecimalString {
    return parseQuantityDecimalString(value, true);
}

export function parseMoneyDecimalString(value: unknown): DecimalString {
    return parse(value, 4, new Decimal(0), MAX_MONEY, false);
}

export function parseAdjustmentDelta(value: unknown): DecimalString {
    return parse(value, 3, new Decimal('-999999999999999.999'), MAX_QUANTITY, true);
}

export function normalizeDecimalString(value: Decimal | string): DecimalString {
    let parsed: Decimal;
    try {
        parsed = new Decimal(value);
    } catch {
        throw new DecimalStringError();
    }
    if (!parsed.isFinite() || parsed.isNegative() || parsed.decimalPlaces() > 3) throw new DecimalStringError();
    const normalized = parsed.toFixed(3).replace(/(?:\.\d*?[1-9])0+$/, (match) => match.replace(/0+$/, ''))
        .replace(/\.0+$/, '');
    return parseStockDecimalString(normalized);
}

export function addDecimalStrings(left: DecimalString, right: DecimalString): DecimalString {
    return normalizeDecimalString(new Decimal(left).plus(new Decimal(right)));
}

export function subtractDecimalStrings(left: DecimalString, right: DecimalString): DecimalString {
    const result = new Decimal(left).minus(new Decimal(right));
    if (result.isNegative()) throw new DecimalStringError('Decimal result cannot be negative');
    return normalizeDecimalString(result);
}
