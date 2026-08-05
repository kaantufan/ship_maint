import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(resolve(
    process.cwd(),
    'prisma/migrations/20260805170000_user_session_security_version/migration.sql',
), 'utf8');

describe('user session security-version migration contract', () => {
    it('adds a positive, non-null epoch without rewriting the V7.6 baseline', () => {
        expect(migration).toContain('ALTER TABLE "users"');
        expect(migration).toContain('ADD COLUMN "securityVersion" INTEGER NOT NULL DEFAULT 1');
        expect(migration).toContain('CHECK ("securityVersion" >= 1)');
        expect(migration).not.toMatch(/DROP\s+(?:TABLE|COLUMN)/i);
    });
});
