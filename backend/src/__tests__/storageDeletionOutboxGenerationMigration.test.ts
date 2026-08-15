import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const migrationPath = path.resolve(
    process.cwd(),
    'prisma/migrations/20260815100000_storage_deletion_outbox_generation/migration.sql',
);

describe('storage deletion outbox generation migration', () => {
    it('adds a non-null monotonic generation without rewriting existing rows', () => {
        const sql = fs.readFileSync(migrationPath, 'utf8');

        expect(sql).toMatch(/ALTER TABLE "storage_deletion_outbox"/);
        expect(sql).toMatch(/ADD COLUMN "generation" INTEGER NOT NULL DEFAULT 0/);
        expect(sql).not.toMatch(/DROP\s+(?:TABLE|COLUMN)/i);
        expect(sql).not.toMatch(/TRUNCATE|DELETE\s+FROM/i);
    });
});
