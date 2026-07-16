import { Prisma } from '@prisma/client';

/** The only decimal representation accepted by new inventory/material APIs. */
export type DecimalString = string & { readonly __decimalString: unique symbol };

const CANONICAL_UNSIGNED_DECIMAL = /^(0|[1-9]\d*)(?:\.(\d*[1-9]))?$/;
const CANONICAL_SIGNED_DECIMAL = /^-?(0|[1-9]\d*)(?:\.(\d*[1-9]))?$/;
const QUANTITY_MAX = new Prisma.Decimal('999999999999999.999');
const MONEY_MAX = new Prisma.Decimal('999999999999999.9999');

export class DecimalStringError extends Error {
    constructor(readonly code = 'INVALID_DECIMAL', message = 'Decimal value is invalid') {
        super(message);
        this.name = 'DecimalStringError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

function parseCanonical(
    value: unknown,
    options: { scale: number; minimum: Prisma.Decimal; maximum: Prisma.Decimal; signed: boolean },
): DecimalString {
    if (typeof value !== 'string' || value.length === 0) throw new DecimalStringError();
    const pattern = options.signed ? CANONICAL_SIGNED_DECIMAL : CANONICAL_UNSIGNED_DECIMAL;
    const match = pattern.exec(value);
    if (!match || (match[2]?.length ?? 0) > options.scale) throw new DecimalStringError();
    if (value === '-0' || value === '-0.0' || value === '-0.00' || value === '-0.000') {
        throw new DecimalStringError();
    }
    let parsed: Prisma.Decimal;
    try {
        parsed = new Prisma.Decimal(value);
    } catch {
        throw new DecimalStringError();
    }
    if (!parsed.isFinite()
        || parsed.lessThan(options.minimum)
        || parsed.greaterThan(options.maximum)
        || parsed.decimalPlaces() > options.scale
        || parsed.toString() !== value) {
        throw new DecimalStringError();
    }
    return value as DecimalString;
}

export function parseQuantityDecimalString(value: unknown, allowZero = false): DecimalString {
    return parseCanonical(value, {
        scale: 3,
        minimum: allowZero ? new Prisma.Decimal(0) : new Prisma.Decimal('0.001'),
        maximum: QUANTITY_MAX,
        signed: false,
    });
}

export function parseStockDecimalString(value: unknown): DecimalString {
    return parseQuantityDecimalString(value, true);
}

export function parseMoneyDecimalString(value: unknown): DecimalString {
    return parseCanonical(value, {
        scale: 4,
        minimum: new Prisma.Decimal(0),
        maximum: MONEY_MAX,
        signed: false,
    });
}

export function parseAdjustmentDelta(value: unknown): DecimalString {
    return parseCanonical(value, {
        scale: 3,
        minimum: new Prisma.Decimal('-999999999999999.999'),
        maximum: QUANTITY_MAX,
        signed: true,
    });
}

export function toPrismaDecimal(value: DecimalString): Prisma.Decimal {
    // The parser has already rejected exponent/overflow/scale anomalies.
    return new Prisma.Decimal(value);
}

export type DecimalReadValue = Prisma.Decimal | string | number;

/**
 * Read boundary for Decimal columns.  Prisma returns Decimal instances, but
 * legacy rows and older fixtures may still expose strings/numbers.  Convert
 * once at the boundary and keep all comparisons/arithmetic in Prisma.Decimal.
 */
export function decimalReadToPrisma(value: unknown): Prisma.Decimal {
    if (
        typeof value !== 'string'
        && typeof value !== 'number'
        && !(value instanceof Prisma.Decimal)
    ) {
        throw new DecimalStringError('INVALID_DECIMAL_READ', 'Decimal read value is invalid');
    }
    return toPrismaDecimal(decimalToString(value));
}

/**
 * Convert a value read from Prisma (or a legacy test/fixture row) to the
 * canonical wire representation.  New command inputs must still go through
 * the string-only parsers above; accepting a number here is deliberately
 * limited to this read/normalisation boundary so production code never does
 * arithmetic with a JavaScript floating point value.
 */
export function decimalToString(value: Prisma.Decimal | string | number): DecimalString {
    let parsed: Prisma.Decimal;
    try {
        // Decimal.js receives the textual representation of legacy numbers.
        // This avoids doing any arithmetic in binary floating point while
        // keeping old fixtures/read paths readable during the cutover.
        parsed = new Prisma.Decimal(typeof value === 'number' ? String(value) : value);
    } catch {
        throw new DecimalStringError();
    }
    if (!parsed.isFinite() || parsed.isNegative() || parsed.decimalPlaces() > 3) {
        throw new DecimalStringError();
    }
    const candidate = parsed.toFixed(3).replace(/(?:\.\d*?[1-9])0+$/, (match) => match.replace(/0+$/, ''))
        .replace(/\.0+$/, '');
    return parseStockDecimalString(candidate);
}

export function addDecimalStrings(left: DecimalString, right: DecimalString): DecimalString {
    const sum = new Prisma.Decimal(left).plus(new Prisma.Decimal(right));
    return decimalToString(sum);
}

export function subtractDecimalStrings(left: DecimalString, right: DecimalString): DecimalString {
    const difference = new Prisma.Decimal(left).minus(new Prisma.Decimal(right));
    if (difference.lessThan(0)) throw new DecimalStringError('NEGATIVE_RESULT', 'Decimal result cannot be negative');
    return decimalToString(difference);
}
