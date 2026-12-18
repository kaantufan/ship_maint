import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(resolve(
    process.cwd(),
    'prisma/migrations/20261218120000_system_kind/migration.sql',
), 'utf8');
const schema = readFileSync(resolve(process.cwd(), 'prisma/schema.prisma'), 'utf8');

describe('system kind migration contract', () => {
    it('only adds one nullable column to systems: no default, index, backfill or constraint', () => {
        const statements = migration.split('\n').filter((line) => !line.startsWith('--') && line.trim() !== '');
        expect(statements).toEqual(['ALTER TABLE "systems" ADD COLUMN "kind" VARCHAR(32);']);
    });

    it('documents the rollback', () => {
        expect(migration).toContain('-- Rollback: ALTER TABLE "systems" DROP COLUMN "kind";');
    });

    it('mirrors the column on the System Prisma model', () => {
        const model = schema.slice(schema.indexOf('model System {'), schema.indexOf('model Part {'));
        expect(model).toMatch(/kind\s+String\?\s+@db\.VarChar\(32\)/);
    });
});
