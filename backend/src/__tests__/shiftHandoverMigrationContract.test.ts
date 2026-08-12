import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const migrationPath = path.resolve(
    __dirname,
    '../../prisma/migrations/20260812140000_shift_handover/migration.sql',
);

describe('shift handover migration contract', () => {
    it('creates each referenced composite unique key before its foreign key', () => {
        const sql = readFileSync(migrationPath, 'utf8');
        const shiftUnique = sql.indexOf('CREATE UNIQUE INDEX IF NOT EXISTS "shifts_id_companyId_key"');
        const shiftReference = sql.indexOf('REFERENCES "shifts"("id", "companyId")');
        const handoverUnique = sql.indexOf('CREATE UNIQUE INDEX IF NOT EXISTS "shift_handovers_id_companyId_key"');
        const handoverReference = sql.indexOf('REFERENCES "shift_handovers"("id", "companyId")');

        expect(shiftUnique).toBeGreaterThan(-1);
        expect(shiftUnique).toBeLessThan(shiftReference);
        expect(handoverUnique).toBeGreaterThan(-1);
        expect(handoverUnique).toBeLessThan(handoverReference);
    });

    it('keeps the reordered unique indexes idempotent and non-destructive', () => {
        const sql = readFileSync(migrationPath, 'utf8');

        expect(sql.match(/CREATE UNIQUE INDEX IF NOT EXISTS "shifts_id_companyId_key"/g)).toHaveLength(1);
        expect(sql.match(/CREATE UNIQUE INDEX IF NOT EXISTS "shift_handovers_id_companyId_key"/g)).toHaveLength(1);
        expect(sql).not.toMatch(/DROP\s+(?:TABLE|COLUMN|INDEX)|TRUNCATE\s+/i);
    });
});
