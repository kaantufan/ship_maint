import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const migrations = path.resolve(__dirname, '../../prisma/migrations');
const expandPath = path.join(
    migrations,
    '20260718140000_asset_hierarchy_tenant_expand/migration.sql',
);
const contractPath = path.join(
    migrations,
    '20260718141000_asset_hierarchy_tenant_contract/migration.sql',
);
const schemaPath = path.resolve(__dirname, '../../prisma/schema.prisma');

function modelBody(schema: string, model: string): string {
    return schema.match(new RegExp(`model ${model} \\{([\\s\\S]*?)\\n\\}`))?.[1] ?? '';
}

describe('asset hierarchy tenant constraint migration', () => {
    it('keeps expand additive while enforcing all new writes', () => {
        expect(existsSync(expandPath)).toBe(true);
        const sql = readFileSync(expandPath, 'utf8');

        expect(sql).toMatch(/BEGIN;[\s\S]*COMMIT;/);
        expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "systems_id_companyId_key"');
        expect(sql).toContain('CREATE INDEX IF NOT EXISTS "systems_companyId_facilityId_idx"');
        expect(sql).toContain('CONSTRAINT "systems_facility_company_fkey"');
        expect(sql).toContain('FOREIGN KEY ("facilityId", "companyId")');
        expect(sql).toContain('REFERENCES "facilities" ("id", "companyId")');
        expect(sql).toContain('CONSTRAINT "parts_system_company_fkey"');
        expect(sql).toContain('FOREIGN KEY ("systemId", "companyId")');
        expect(sql).toContain('REFERENCES "systems" ("id", "companyId")');
        expect(sql.match(/NOT VALID/g)).toHaveLength(2);
        expect(sql).toContain('pg_get_constraintdef');
        expect(sql).not.toMatch(/DROP CONSTRAINT|DELETE\s+FROM|TRUNCATE\s+|UPDATE\s+"/i);
    });

    it('fails closed on contamination before validating or removing legacy constraints', () => {
        expect(existsSync(contractPath)).toBe(true);
        const sql = readFileSync(contractPath, 'utf8');
        const preflight = sql.indexOf('ASSET_HIERARCHY_TENANT_RECONCILIATION_REQUIRED');
        const validateSystem = sql.indexOf(
            'VALIDATE CONSTRAINT "systems_facility_company_fkey"',
        );
        const validatePart = sql.indexOf('VALIDATE CONSTRAINT "parts_system_company_fkey"');
        const dropSystem = sql.indexOf('DROP CONSTRAINT IF EXISTS "systems_facilityId_fkey"');
        const dropPart = sql.indexOf('DROP CONSTRAINT IF EXISTS "parts_systemId_fkey"');

        expect(preflight).toBeGreaterThan(-1);
        expect(validateSystem).toBeGreaterThan(preflight);
        expect(validatePart).toBeGreaterThan(preflight);
        expect(dropSystem).toBeGreaterThan(validateSystem);
        expect(dropPart).toBeGreaterThan(validatePart);
        for (const token of [
            'systems=',
            'parts=',
            'MISSING_FACILITY',
            'CROSS_TENANT_FACILITY',
            'MISSING_SYSTEM',
            'CROSS_TENANT_SYSTEM',
        ]) {
            expect(sql).toContain(token);
        }
        expect(sql).not.toMatch(/DELETE\s+FROM|TRUNCATE\s+|UPDATE\s+"/i);
    });

    it('models Facility -> System -> Part ownership with composite tenant keys', () => {
        const schema = readFileSync(schemaPath, 'utf8');
        const system = modelBody(schema, 'System');
        const part = modelBody(schema, 'Part');

        expect(system).toContain(
            'fields: [facilityId, companyId], references: [id, companyId], onDelete: Cascade, onUpdate: Cascade',
        );
        expect(system).toContain('map: "systems_facility_company_fkey"');
        expect(system).toContain('@@unique([id, companyId])');
        expect(system).toContain('@@index([companyId, facilityId])');
        expect(part).toContain(
            'fields: [systemId, companyId], references: [id, companyId], onDelete: Cascade, onUpdate: Cascade',
        );
        expect(part).toContain('map: "parts_system_company_fkey"');
    });
});
