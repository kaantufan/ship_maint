import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const migrationPath = path.resolve(
    __dirname,
    '../../prisma/migrations/20260715110000_work_order_bom_apply_marker/migration.sql',
);
const guardPath = path.resolve(
    __dirname,
    '../../prisma/migrations/20260714124500_work_order_material_command_guard/migration.sql',
);

describe('CP3 BOM Apply command marker migration contract', () => {
    it('uses a forward-only transactional patch and preserves the original guard migration', () => {
        expect(existsSync(migrationPath)).toBe(true);
        const sql = readFileSync(migrationPath, 'utf8');
        const original = readFileSync(guardPath, 'utf8');

        expect(sql.trim()).toMatch(/^--[\s\S]*BEGIN;[\s\S]*COMMIT;$/);
        expect(sql).toContain("pg_get_functiondef('public.enforce_inventory_command_scope()'::regprocedure)");
        expect(sql).toContain("NEW.\"result\"->>''commandSource'' = ''BOM_APPLY''");
        expect(sql).toContain('result_key_count = 7');
        expect(sql).not.toMatch(/DROP\s+(?:TABLE|COLUMN|CONSTRAINT)/i);
        expect(original).toContain('IF result_key_count <> 6');
    });

    it('allows only the BOM_APPLY marker as the seventh consume-result key', () => {
        const sql = readFileSync(migrationPath, 'utf8');
        expect(sql).toContain('result_key_count <> 6 AND NOT');
        expect(sql).toContain("commandSource'' = ''BOM_APPLY");
        expect(sql).not.toContain('result_key_count >= 6');
    });
});
