import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validationResult } from 'express-validator';
import { describe, expect, it } from 'vitest';
import { SYSTEM_KINDS, validateSystemCreate, validateSystemUpdate } from './validators';

async function validate(chains: typeof validateSystemCreate, body: Record<string, unknown>) {
    const req = { body, params: {}, query: {}, headers: {}, cookies: {} };
    for (const chain of chains) await chain.run(req);
    return validationResult(req);
}

const createBody = (kind?: unknown) => ({
    name: 'Main engine',
    facilityId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    ...(kind === undefined ? {} : { kind }),
});

describe('system kind validation', () => {
    it.each(SYSTEM_KINDS)('accepts %s on create and update', async (kind) => {
        expect((await validate(validateSystemCreate, createBody(kind))).isEmpty()).toBe(true);
        expect((await validate(validateSystemUpdate, { kind })).isEmpty()).toBe(true);
    });

    it.each([undefined, null, ''])('accepts %j (kind not set or cleared)', async (kind) => {
        expect((await validate(validateSystemCreate, createBody(kind))).isEmpty()).toBe(true);
        expect((await validate(validateSystemUpdate, kind === undefined ? {} : { kind })).isEmpty()).toBe(true);
    });

    // Wrapped so an array case is one argument, not spread into several.
    it.each(['submarine', 'DIZEL', ' dizel', 'constructor', 5, 0, true, false, ['dizel'], [], { kind: 'dizel' }].map((kind) => [kind]))(
        'rejects %j',
        async (kind) => {
            const create = await validate(validateSystemCreate, createBody(kind));
            expect(Object.keys(create.mapped())).toEqual(['kind']);
            const update = await validate(validateSystemUpdate, { kind });
            expect(Object.keys(update.mapped())).toEqual(['kind']);
        },
    );
});

describe('SYSTEM_KINDS copy', () => {
    it('equals the list in shared/types, in the same order', () => {
        const source = readFileSync(resolve(process.cwd(), '../shared/types/index.ts'), 'utf8');
        const block = source.match(/export const SYSTEM_KINDS = \[([^\]]*)\] as const;/);
        expect(block).not.toBeNull();
        const shared = [...block![1].matchAll(/'([a-z0-9]+)'/g)].map((match) => match[1]);
        expect(shared).toHaveLength(19);
        expect([...SYSTEM_KINDS]).toEqual(shared);
    });

    it('fits the VARCHAR(32) column', () => {
        expect(Math.max(...SYSTEM_KINDS.map((kind) => kind.length))).toBeLessThanOrEqual(32);
    });
});
