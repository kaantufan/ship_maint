import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const enumMigrationPath = path.resolve(
    __dirname,
    '../../prisma/migrations/20260714124000_inventory_work_order_command_kinds/migration.sql',
);
const migrationPath = path.resolve(
    __dirname,
    '../../prisma/migrations/20260714124100_inventory_decimal_material_ledger/migration.sql',
);
const schemaPath = path.resolve(__dirname, '../../prisma/schema.prisma');
const tenantPrismaPath = path.resolve(__dirname, '../config/tenantPrisma.ts');

describe('CP3 work-order material/procurement migration contract', () => {
    it('keeps enum labels in a standalone idempotent stage', () => {
        expect(existsSync(enumMigrationPath)).toBe(true);
        const sql = readFileSync(enumMigrationPath, 'utf8');
        expect(sql).toContain('ALTER TYPE "InventoryCommandKind" ADD VALUE IF NOT EXISTS \'WORK_ORDER_CONSUME\'');
        expect(sql).toContain('ALTER TYPE "InventoryCommandKind" ADD VALUE IF NOT EXISTS \'WORK_ORDER_RETURN\'');
        expect(sql).not.toContain('BEGIN;');
        expect(sql).not.toContain('COMMIT;');
    });

    it('is present, additive, transactional, and idempotent', () => {
        expect(existsSync(migrationPath)).toBe(true);
        const sql = readFileSync(migrationPath, 'utf8');
        expect(sql.trim()).toMatch(/^--[\s\S]*BEGIN;[\s\S]*COMMIT;$/);
        expect(sql).toContain('CREATE TABLE IF NOT EXISTS "work_order_material_lines"');
        expect(sql).toContain('CREATE TABLE IF NOT EXISTS "material_requests"');
        expect(sql).toContain('CREATE TABLE IF NOT EXISTS "material_request_items"');
        expect(sql).toContain('CREATE TABLE IF NOT EXISTS "inventory_balance_checkpoints"');
        expect(sql).toContain('NUMERIC(18,3)');
        expect(sql).toContain("cutover_key TEXT := 'cp3-inventory-decimal-v1'");
        expect(sql).toContain('inventory balance checkpoint preflight failed: partial checkpoint');
        expect(sql).toContain('ALTER COLUMN "currentStock" TYPE NUMERIC(18,3)');
        expect(sql).toContain('ALTER COLUMN "quantity" TYPE NUMERIC(18,3)');
        expect(sql).toContain('ON DELETE RESTRICT ON UPDATE NO ACTION');
        expect(sql).toContain('ALTER TABLE "purchase_orders"');
        expect(sql).not.toMatch(/DROP\s+(?:TABLE|COLUMN)/i);
        expect(sql).not.toMatch(/ON\s+CONFLICT/i);
        expect(sql).not.toMatch(/DELETE\s+FROM|TRUNCATE\s+/i);
    });

    it('enforces tenant/facility/work-order/item ownership and restrictive history', () => {
        const sql = readFileSync(migrationPath, 'utf8');
        for (const token of [
            'FOREIGN KEY ("workOrderId", "companyId")',
            'REFERENCES "work_orders" ("id", "companyId")',
            'FOREIGN KEY ("facilityId", "companyId")',
            'REFERENCES "facilities" ("id", "companyId")',
            'FOREIGN KEY ("inventoryItemId", "companyId")',
            'REFERENCES "inventory_items" ("id", "companyId")',
            'FOREIGN KEY ("requestedById", "companyId")',
            'FOREIGN KEY ("approvedById", "companyId")',
            'ON DELETE RESTRICT ON UPDATE NO ACTION',
        ]) {
            expect(sql).toContain(token);
        }
        expect(sql).toContain('FOREIGN KEY ("workOrderId", "workOrderFacilityId", "companyId")');
        expect(sql).toContain('REFERENCES "work_orders" ("id", "facilityId", "companyId")');
        expect(sql).toContain('"source" SET NOT NULL');
        expect(sql).toContain('"inventory_commands_material_context_check"');
        expect(sql).toContain('"returnedQuantity" <= "issuedQuantity"');
        expect(sql).toContain('"version" >= 1');
    });

    it('keeps Prisma and the tenant-scoped client aligned with the migration', () => {
        const schema = readFileSync(schemaPath, 'utf8');
        const tenantPrisma = readFileSync(tenantPrismaPath, 'utf8');
        for (const model of ['WorkOrderMaterialLine', 'MaterialRequest', 'MaterialRequestItem']) {
            expect(schema).toContain(`model ${model} {`);
        }
        expect(schema).toContain('@@unique([id, companyId])');
        expect(schema).toContain('fields: [requestedById, companyId]');
        expect(schema).toContain('fields: [approvedById, companyId]');
        for (const delegate of ['workOrderMaterialLine', 'materialRequest', 'materialRequestItem']) {
            expect(tenantPrisma).toMatch(new RegExp(`['"]${delegate}['"]`));
        }
    });
});
