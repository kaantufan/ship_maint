import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(resolve(
    process.cwd(),
    'prisma/migrations/20261118120000_ai_quota_per_seat_allowance/migration.sql',
), 'utf8');
const schema = readFileSync(resolve(process.cwd(), 'prisma/schema.prisma'), 'utf8');

describe('AI per-seat allowance migration contract', () => {
    it('only adds two nullable columns to ai_usage_quotas', () => {
        expect(migration).toContain('ALTER TABLE "ai_usage_quotas"');
        expect(migration).toContain('ADD COLUMN "aiAssistsPerUserOverride" INTEGER,');
        expect(migration).toContain('ADD COLUMN "aiAssistsCompanyCap" INTEGER;');
        expect(migration).not.toMatch(/\bNOT NULL\b|\bDEFAULT\b|^\s*(UPDATE|DELETE)\b/m);
    });

    it('mirrors the columns on the AiUsageQuota Prisma model', () => {
        const model = schema.slice(schema.indexOf('model AiUsageQuota'));
        expect(model).toMatch(/aiAssistsPerUserOverride\s+Int\?/);
        expect(model).toMatch(/aiAssistsCompanyCap\s+Int\?/);
    });
});
