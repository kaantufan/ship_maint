import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const migrationsRoot = path.resolve(__dirname, '../../prisma/migrations');
const stageNames = [
    '20260714120000_scope_reference_keys',
    '20260714121000_inventory_scope_idempotency_expand',
    '20260714122000_inventory_scope_backfill',
    '20260714122500_inventory_active_sku_unique',
] as const;

function stage(name: (typeof stageNames)[number]): string {
    const migration = path.join(migrationsRoot, name, 'migration.sql');
    expect(existsSync(migration), `${name}/migration.sql must exist`).toBe(true);
    return readFileSync(migration, 'utf8');
}

describe('CP2 staged inventory migration contract', () => {
    it('adds only same-tenant reference keys in the first stage', () => {
        const sql = stage(stageNames[0]);
        expect(sql).toContain('"facilities_id_companyId_key"');
        expect(sql).toContain('"inventory_items_id_companyId_key"');
        expect(sql).toContain('"parts_id_companyId_key"');
        expect(sql).not.toMatch(/ADD COLUMN|CREATE TABLE|UPDATE\s+"|DELETE\s+FROM|DROP (?:TABLE|COLUMN)/i);
    });

    it('expands nullable scope and idempotency without doing a backfill', () => {
        const sql = stage(stageNames[1]);
        expect(sql).toMatch(/CREATE TYPE "InventoryCommandKind"/);
        expect(sql).toMatch(/CREATE TYPE "InventoryCommandStatus"/);
        expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS "inventory_commands"/);
        expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS "facilityId" TEXT/);
        expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS "inventoryCommandId" TEXT/);
        expect(sql).toContain('"inventory_commands_companyId_idempotencyKey_key"');
        expect(sql).toContain('"stock_movements_inventoryCommandId_idx"');
        expect(sql).toContain('"stock_movements_companyId_facilityId_createdAt_idx"');
        expect(sql).toContain('"inventory_items_companyId_facilityId_deletedAt_idx"');
        expect(sql).toContain('NOT VALID');
        expect(sql).toContain('"inventoryCommandId" IS NULL OR');
        expect(sql).toContain("\"type\" = 'ADJUSTMENT' AND \"quantity\" <> 0");
        expect(sql).toContain("\"type\" IN ('IN', 'OUT') AND \"quantity\" > 0");
        expect(sql).not.toMatch(/UPDATE\s+"(?:inventory_items|stock_movements)"/i);
        expect(sql).not.toMatch(/SET\s+NOT\s+NULL/i);
        expect(sql).toContain('ON DELETE SET NULL ON UPDATE CASCADE NOT VALID');
        expect(sql).not.toMatch(/inventory_commands_actorId_fkey[\s\S]{0,180}\("actorId",\s*"companyId"\)/);
        expect(sql).not.toMatch(/ON DELETE CASCADE/);
    });

    it('backfills only deterministic non-duplicate candidates and writes one audit per item', () => {
        const sql = stage(stageNames[2]);
        expect(sql).toContain('active_facility_counts');
        expect(sql).toContain('bom_facility_evidence');
        expect(sql).toContain('normalized_sku_conflicts');
        expect(sql).toMatch(/COUNT\(DISTINCT facility\."id"\) AS facility_count/i);
        expect(sql).toMatch(/WHEN bom\.facility_count = 1 THEN bom\.facility_id/i);
        expect(sql).toContain('"facilityId" IS NULL');
        expect(sql).toContain('UPDATE "inventory_items"');
        expect(sql).toContain('UPDATE "stock_movements"');
        expect(sql).toContain('INSERT INTO "activity_logs"');
        expect(sql).toContain("'UPDATE'::\"LogAction\"");
        expect(sql).toContain("'InventoryItem'");
        expect(sql).toContain("'cp2-inventory-scope-v1:'");
        expect(sql).toContain("'oldFacilityId'");
        expect(sql).toContain("'newFacilityId'");
        expect(sql).toContain("'algorithm'");
        expect(sql).toContain("'evidence'");
        expect(sql).toContain('NULL AS "userId"');
        expect(sql).toMatch(/NOT EXISTS[\s\S]*cutoverKey/);
        expect(sql).toContain('protect_inventory_scope_cutover_log');
        expect(sql).toContain('BEFORE UPDATE OR DELETE ON "activity_logs"');
    });

    it('derives movement scope without rewriting stock, quantities, versions, or snapshots', () => {
        const sql = stage(stageNames[2]);
        expect(sql).toContain('movement_parent_evidence');
        expect(sql).toContain('"workOrderId"');
        expect(sql).toContain('"maintenanceRecordId"');
        expect(sql).toContain('parent_conflict');
        expect(sql).not.toMatch(/SET[\s\S]{0,120}"(?:currentStock|version|updatedAt|quantity|previousStock|newStock)"\s*=/i);
        expect(sql).not.toMatch(/DELETE\s+FROM\s+"(?:inventory_items|stock_movements|activity_logs)"/i);
        expect(sql).not.toMatch(/DROP (?:TABLE|COLUMN)/i);
    });

    it('validates preflighted constraints and installs tenant-aware reject-only guards', () => {
        const sql = stage(stageNames[2]);
        expect(sql).toContain('VALIDATE CONSTRAINT');
        expect(sql).toContain('inventory_command_movement_quantity_check');
        expect(sql).toContain('enforce_bom_inventory_facility_scope');
        expect(sql).toContain('enforce_inventory_item_facility_scope');
        expect(sql).toContain('enforce_inventory_command_scope');
        expect(sql).toContain('enforce_stock_movement_facility_scope');
        expect(sql).toContain('enforce_inventory_parent_bom_scope');
        expect(sql).toContain('enforce_movement_parent_scope_mutation');
        expect(sql).toContain('BEFORE UPDATE OF "systemId", "companyId" ON "parts"');
        expect(sql).toContain('BEFORE UPDATE OF "facilityId", "companyId" ON "systems"');
        expect(sql).toContain('BEFORE UPDATE OF "facilityId", "companyId" ON "work_orders"');
        expect(sql).toContain('BEFORE UPDATE OF "partId", "companyId" ON "maintenance_records"');
        expect(sql).toContain('cross-tenant inventory command actor rejected');
        expect(sql).toMatch(/RAISE EXCEPTION[\s\S]*cross-facility/i);
        expect(sql).toMatch(/OLD\."facilityId" IS DISTINCT FROM NEW\."facilityId"/);
        expect(sql).not.toMatch(/NEW\."facilityId"\s*:=/);
    });

    it('creates the normalized active SKU index concurrently in its own stage', () => {
        const sql = stage(stageNames[3]).trim();
        expect(sql).toContain('CREATE UNIQUE INDEX CONCURRENTLY "inventory_items_active_facility_part_number_uq" ON "inventory_items" ("companyId", "facilityId", lower(btrim("partNumber"))) WHERE "facilityId" IS NOT NULL AND "deletedAt" IS NULL AND "partNumber" IS NOT NULL AND btrim("partNumber") <> \'\'');
        expect(sql).not.toMatch(/^\s*(?:BEGIN|COMMIT)\s*;/im);
        expect(sql).toContain('index_state.indisvalid = false');
        expect(sql).toContain('DROP INDEX CONCURRENTLY inventory_items_active_facility_part_number_uq before retry');
        expect(sql).not.toMatch(/CREATE TABLE|ALTER TABLE|UPDATE\s+"/i);
    });

    it('never destructively rewrites the legacy baseline in any CP2 stage', () => {
        const all = stageNames.map(stage).join('\n');
        expect(all).not.toMatch(/DROP\s+(?:TABLE|COLUMN)\b/i);
        expect(all).not.toMatch(/TRUNCATE\b/i);
        expect(all).not.toMatch(/ALTER\s+TYPE\s+"StockMovementType"/i);
    });
});
