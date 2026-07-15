import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const migrationPath = path.resolve(
  __dirname,
  '../../prisma/migrations/20260714140000_sla_progressive_disclosure/migration.sql',
);

describe('CP4 SLA progressive-disclosure migration contract', () => {
  it('is additive, transactional, and never rewrites the baseline', () => {
    expect(existsSync(migrationPath)).toBe(true);
    const sql = readFileSync(migrationPath, 'utf8');
    expect(sql.trim()).toMatch(/^BEGIN;[\s\S]*COMMIT;$/);
    expect(sql).toContain('pg_catalog.pg_attribute');
    expect(sql).toContain('pg_catalog.pg_class');
    expect(sql).not.toContain('CREATE UNIQUE INDEX IF NOT EXISTS');
    expect(sql).not.toMatch(/DROP\s+(?:TABLE|COLUMN)/i);
    expect(sql).not.toMatch(/DELETE\s+FROM|TRUNCATE\s+/i);
  });

  it('guards every SLA foreign-key add and validation through pg_catalog', () => {
    const sql = readFileSync(migrationPath, 'utf8');
    for (const name of [
      'sla_configs_facility_scope_fkey',
      'sla_configs_legacy_source_scope_fkey',
      'work_order_sla_facility_scope_fkey',
      'work_order_sla_work_order_scope_fkey',
      'work_order_sla_config_scope_fkey',
    ]) {
      expect(sql).toContain(`conname = '${name}'`);
    }
    expect(sql).toContain('FROM pg_catalog.pg_constraint');
    expect(sql).toContain('NOT c.convalidated');
    // `ADD CONSTRAINT` appears inside guarded DO blocks only. PostgreSQL has
    // no native `ADD CONSTRAINT IF NOT EXISTS` syntax, so the catalog checks
    // above are the idempotency contract.
    expect((sql.match(/conname = '[^']+_scope_fkey'/g) ?? []).length).toBeGreaterThanOrEqual(5);
  });

  it('keeps clone retry deterministic and tenant/facility scoped', () => {
    const sql = readFileSync(migrationPath, 'utf8');
    expect(sql).toContain('ON CONFLICT ("legacySourceConfigId", "facilityId")');
    expect(sql).toContain('"companyId" = ws."companyId"');
    expect(sql).toContain('"facilityId" = wo."facilityId"');
    expect(sql).toContain('ON CONFLICT ("id") DO NOTHING');
    expect(sql).toContain('"workOrderId", "facilityId", "companyId"');
  });
});
