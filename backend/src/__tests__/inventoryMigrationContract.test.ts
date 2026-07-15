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

const mappingEnumPath = path.join(migrationsRoot, '20260714123000_inventory_assign_facility_kind', 'migration.sql');
const mappingGuardPath = path.join(migrationsRoot, '20260714123100_inventory_mapping_guard', 'migration.sql');
const bomOperationalGuardPath = path.join(
    migrationsRoot,
    '20260714123300_bom_operational_scope_guard',
    'migration.sql',
);

function stage(name: (typeof stageNames)[number]): string {
    const migration = path.join(migrationsRoot, name, 'migration.sql');
    expect(existsSync(migration), `${name}/migration.sql must exist`).toBe(true);
    return readFileSync(migration, 'utf8');
}

function withoutLineComments(sql: string): string {
    return sql.replace(/^\s*--.*$/gm, '').trim();
}

function functionBody(sql: string, name: string): string {
    const match = sql.match(new RegExp(
        `CREATE OR REPLACE FUNCTION ${name}\\([^)]*\\)[\\s\\S]*?AS \\$\\$([\\s\\S]*?)\\$\\$;`,
        'm',
    ));
    expect(match, `${name} must exist`).not.toBeNull();
    return match![1];
}

type LedgerConstraintSpec = {
    name: string;
    action: 'ON DELETE RESTRICT ON UPDATE NO ACTION' | 'ON DELETE SET NULL ON UPDATE NO ACTION';
    requiresDrop: boolean;
};

const ledgerConstraintSpecs: LedgerConstraintSpec[] = [
    {
        name: 'stock_movements_workOrderId_fkey',
        action: 'ON DELETE RESTRICT ON UPDATE NO ACTION',
        requiresDrop: true,
    },
    {
        name: 'stock_movements_maintenanceRecordId_fkey',
        action: 'ON DELETE RESTRICT ON UPDATE NO ACTION',
        requiresDrop: true,
    },
    {
        name: 'stock_movements_performedById_fkey',
        action: 'ON DELETE SET NULL ON UPDATE NO ACTION',
        requiresDrop: true,
    },
    {
        name: 'inventory_commands_actorId_fkey',
        action: 'ON DELETE SET NULL ON UPDATE NO ACTION',
        requiresDrop: false,
    },
];

function validateLedgerConstraintChains(expansion: string, backfill: string): string[] {
    const errors: string[] = [];

    for (const spec of ledgerConstraintSpecs) {
        const dropToken = `DROP CONSTRAINT IF EXISTS "${spec.name}"`;
        const addToken = `ADD CONSTRAINT "${spec.name}"`;
        const validateToken = `VALIDATE CONSTRAINT "${spec.name}"`;
        const dropAt = expansion.indexOf(dropToken);
        const addAt = expansion.indexOf(addToken);
        const validateAt = backfill.indexOf(validateToken);

        if (spec.requiresDrop && dropAt < 0) errors.push(`${spec.name}:drop`);
        if (addAt < 0) errors.push(`${spec.name}:add`);
        if (validateAt < 0) errors.push(`${spec.name}:validate`);
        if (spec.requiresDrop && dropAt >= addAt) errors.push(`${spec.name}:order`);

        if (addAt >= 0) {
            const blockEnd = expansion.indexOf('END IF;', addAt);
            const addBlock = expansion.slice(addAt, blockEnd);
            if (!addBlock.includes(spec.action)) errors.push(`${spec.name}:action`);
            if (!addBlock.includes('NOT VALID')) errors.push(`${spec.name}:not-valid`);
        }
    }

    return errors;
}

function removeConstraintClause(sql: string, constraint: string, clause: string): string {
    const addAt = sql.indexOf(`ADD CONSTRAINT "${constraint}"`);
    if (addAt < 0) return sql;
    const blockEnd = sql.indexOf('END IF;', addAt);
    const block = sql.slice(addAt, blockEnd);
    return `${sql.slice(0, addAt)}${block.replace(clause, '')}${sql.slice(blockEnd)}`;
}

function validateMappingProofGuards(sql: string): string[] {
    const errors: string[] = [];
    const proof = functionBody(sql, 'inventory_mapping_command_is_valid');
    const movement = functionBody(sql, 'enforce_stock_movement_facility_scope');
    const required: Array<[string, string, string]> = [
        ['proof-command-id', proof, `command."id" = proof_command_id`],
        ['proof-company', proof, `command."companyId" = expected_company_id`],
        ['proof-kind', proof, `command."kind" = 'ASSIGN_FACILITY'`],
        ['proof-status', proof, `command."status" = 'PENDING'`],
        ['proof-item', proof, `command."mappingItemId" = expected_item_id`],
        ['proof-facility', proof, `command."mappingFacilityId" = expected_facility_id`],
        ['approved-actor', proof, `actor."status" = 'APPROVED'`],
        ['mapped-item-read', movement, `SELECT item."companyId", item."facilityId" INTO item_company_id, item_facility_id`],
        ['mapped-item-target', movement, `item_facility_id IS DISTINCT FROM NEW."facilityId"`],
        ['parent-valid', movement, `parent_is_valid IS NOT TRUE`],
        ['parent-target', movement, `parent_facility_id IS DISTINCT FROM NEW."facilityId"`],
        ['command-actor-read', movement, `command."actorId"`],
        ['command-actor-match', movement, `command_actor_id IS DISTINCT FROM NEW."performedById"`],
    ];
    for (const [name, body, token] of required) if (!body.includes(token)) errors.push(name);
    return errors;
}

describe('CP2 staged inventory migration contract', () => {
    it('revalidates every BOM write against active same-tenant operational parents', () => {
        expect(existsSync(bomOperationalGuardPath)).toBe(true);
        const sql = readFileSync(bomOperationalGuardPath, 'utf8');
        const guard = functionBody(sql, 'enforce_bom_inventory_facility_scope');

        for (const token of [
            `part."companyId" = NEW."companyId"`,
            `part."deletedAt" IS NULL`,
            `system."companyId" = NEW."companyId"`,
            `system."deletedAt" IS NULL`,
            `part_facility."companyId" = NEW."companyId"`,
            `part_facility."deletedAt" IS NULL`,
            `part_facility."isActive" = true`,
            `item."companyId" = NEW."companyId"`,
            `item."deletedAt" IS NULL`,
            `item."facilityId" IS NOT NULL`,
            `item_facility."companyId" = NEW."companyId"`,
            `item_facility."deletedAt" IS NULL`,
            `item_facility."isActive" = true`,
            `item."facilityId" = system."facilityId"`,
            `FOR SHARE OF part, system, part_facility, item, item_facility`,
            `BOM_OPERATIONAL_SCOPE_VIOLATION`,
        ]) {
            expect(guard).toContain(token);
        }
        expect(sql).toContain('BEFORE INSERT OR UPDATE');
        expect(sql).not.toContain('UPDATE "bill_of_materials"');
        expect(sql).not.toContain('DELETE FROM "bill_of_materials"');
    });

    it('introduces mapping enum before the transactional guard and mutation-locks proof context', () => {
        expect(existsSync(mappingEnumPath)).toBe(true);
        expect(existsSync(mappingGuardPath)).toBe(true);
        const enumSql = readFileSync(mappingEnumPath, 'utf8');
        const guardSql = readFileSync(mappingGuardPath, 'utf8');
        expect(enumSql).toContain(`ALTER TYPE "InventoryCommandKind" ADD VALUE IF NOT EXISTS 'ASSIGN_FACILITY'`);
        expect(enumSql).not.toMatch(/BEGIN|COMMIT/i);
        expect(guardSql.trim()).toMatch(/^BEGIN\s*;/i);
        expect(guardSql.trim()).toMatch(/COMMIT\s*;$/i);
        expect(guardSql).toContain('mappingItemId');
        expect(guardSql).toContain('mappingFacilityId');
        expect(guardSql).toContain(`current_setting('neryth.inventory_mapping_command_id', true)`);
        expect(guardSql).toContain(`command."kind" = 'ASSIGN_FACILITY'`);
        expect(guardSql).toContain(`command."status" = 'PENDING'`);
        expect(guardSql).toContain(`actor."role" IN ('ADMIN', 'SUPER_ADMIN')`);
        expect(guardSql).toContain(`actor."status" = 'APPROVED'`);
        expect(guardSql).toContain('resolve_inventory_movement_parent_facility');
        expect(guardSql).toContain('inventory_items_active_facility_part_number_uq');
        expect(guardSql).toContain(`jsonb_array_length`);
        expect(guardSql).toContain(`jsonb_object_keys`);
        expect(guardSql).toContain(`adjustment command must own exactly one movement`);
        expect(guardSql).toContain(`NEW."result"->'movementId' IS DISTINCT FROM 'null'::jsonb`);
        expect(guardSql).toContain(`inventory_mapping_command_is_valid`);
        expect(guardSql).toContain(`item_facility_id IS DISTINCT FROM NEW."facilityId"`);
        expect(guardSql).toContain(`parent_is_valid IS NOT TRUE`);
        expect(guardSql).toContain(`parent_facility_id IS DISTINCT FROM NEW."facilityId"`);
        expect(guardSql).toContain(`command_actor_id IS DISTINCT FROM NEW."performedById"`);
        expect(guardSql).toContain(`command-linked movement actor mismatch rejected`);
        expect(guardSql).toContain(`NEW."mappingItemId"`);
        expect(guardSql).toContain(`NEW."mappingFacilityId"`);
        expect(validateMappingProofGuards(guardSql)).toEqual([]);
        for (const [name, token] of [
            ['proof-command-id', `command."id" = proof_command_id`],
            ['proof-company', `command."companyId" = expected_company_id`],
            ['proof-kind', `command."kind" = 'ASSIGN_FACILITY'`],
            ['proof-status', `command."status" = 'PENDING'`],
            ['proof-item', `command."mappingItemId" = expected_item_id`],
            ['proof-facility', `command."mappingFacilityId" = expected_facility_id`],
            ['approved-actor', `actor."status" = 'APPROVED'`],
            ['mapped-item-read', `SELECT item."companyId", item."facilityId" INTO item_company_id, item_facility_id`],
            ['mapped-item-target', `item_facility_id IS DISTINCT FROM NEW."facilityId"`],
            ['parent-valid', `parent_is_valid IS NOT TRUE`],
            ['parent-target', `parent_facility_id IS DISTINCT FROM NEW."facilityId"`],
            ['command-actor-read', `command."actorId"`],
            ['command-actor-match', `command_actor_id IS DISTINCT FROM NEW."performedById"`],
        ]) {
            expect(validateMappingProofGuards(guardSql.split(token).join(`removed_${name}`))).toContain(name);
        }
    });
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
        expect(sql).toContain('ON DELETE SET NULL ON UPDATE NO ACTION NOT VALID');
        expect(sql).not.toMatch(/inventory_commands_actorId_fkey[\s\S]{0,180}\("actorId",\s*"companyId"\)/);
        expect(sql).not.toMatch(/ON DELETE CASCADE/);
        for (const constraint of [
            'stock_movements_workOrderId_fkey',
            'stock_movements_maintenanceRecordId_fkey',
        ]) {
            expect(sql).toMatch(new RegExp(
                `ADD CONSTRAINT "${constraint}"[\\s\\S]{0,220}ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID`,
            ));
        }
        expect(sql).toMatch(/ADD CONSTRAINT "stock_movements_performedById_fkey"[\s\S]{0,220}ON DELETE SET NULL ON UPDATE NO ACTION NOT VALID/);
    });

    it('mutation-locks every immutable-ledger FK replacement chain and action', () => {
        const expansion = stage(stageNames[1]);
        const backfill = stage(stageNames[2]);
        expect(validateLedgerConstraintChains(expansion, backfill)).toEqual([]);

        for (const spec of ledgerConstraintSpecs) {
            if (spec.requiresDrop) {
                const withoutDrop = expansion.replace(
                    `DROP CONSTRAINT IF EXISTS "${spec.name}"`,
                    `DROP CONSTRAINT IF EXISTS "removed_${spec.name}"`,
                );
                expect(validateLedgerConstraintChains(withoutDrop, backfill)).toContain(`${spec.name}:drop`);
            }

            const withoutAdd = expansion.replace(
                `ADD CONSTRAINT "${spec.name}"`,
                `ADD CONSTRAINT "removed_${spec.name}"`,
            );
            expect(validateLedgerConstraintChains(withoutAdd, backfill)).toContain(`${spec.name}:add`);

            const withoutValidate = backfill.replace(
                `VALIDATE CONSTRAINT "${spec.name}"`,
                `VALIDATE CONSTRAINT "removed_${spec.name}"`,
            );
            expect(validateLedgerConstraintChains(expansion, withoutValidate)).toContain(`${spec.name}:validate`);

            const withoutAction = removeConstraintClause(expansion, spec.name, spec.action);
            expect(validateLedgerConstraintChains(withoutAction, backfill)).toContain(`${spec.name}:action`);
        }
    });

    it('makes expansion and backfill atomic while leaving the concurrent index unwrapped', () => {
        const expansion = withoutLineComments(stage(stageNames[1]));
        const backfill = withoutLineComments(stage(stageNames[2]));
        const concurrent = withoutLineComments(stage(stageNames[3]));
        expect(expansion).toMatch(/^BEGIN\s*;/i);
        expect(expansion).toMatch(/COMMIT\s*;$/i);
        expect(expansion.indexOf('DROP CONSTRAINT')).toBeLessThan(expansion.indexOf('ADD CONSTRAINT'));
        expect(backfill).toMatch(/^BEGIN\s*;/i);
        expect(backfill).toMatch(/COMMIT\s*;$/i);
        expect(backfill.indexOf('DROP TRIGGER IF EXISTS "stock_movements_facility_guard"')).toBeLessThan(backfill.indexOf('UPDATE "inventory_items"'));
        expect(backfill.indexOf('UPDATE "inventory_items"')).toBeLessThan(backfill.indexOf('VALIDATE CONSTRAINT'));
        expect(backfill.indexOf('VALIDATE CONSTRAINT')).toBeLessThan(backfill.indexOf('CREATE TRIGGER'));
        expect(concurrent).not.toMatch(/^BEGIN\s*;/i);
        expect(concurrent).not.toMatch(/COMMIT\s*;$/i);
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
        expect(sql).toContain('jsonb_agg(DISTINCT part."id" ORDER BY part."id")');
        expect(sql).toContain('jsonb_agg(DISTINCT facility."id" ORDER BY facility."id")');
    });

    it('uses one fail-closed parent resolver for direct, system, part, and maintenance evidence', () => {
        const sql = stage(stageNames[2]);
        const resolver = functionBody(sql, 'resolve_inventory_movement_parent_facility');
        expect(resolver).toContain('work_order."facilityId"');
        expect(resolver).toContain('work_order."systemId"');
        expect(resolver).toContain('work_order."partId"');
        expect(resolver).toContain('maintenance."partId"');
        expect(resolver).toMatch(/FROM "work_orders" work_order[\s\S]*?;\s*IF NOT FOUND THEN[\s\S]*is_valid := false/);
        expect(resolver).toMatch(/FROM "maintenance_records" maintenance[\s\S]*?;\s*IF NOT FOUND THEN[\s\S]*is_valid := false/);
        expect(resolver).not.toMatch(/(?:work_order_found|maintenance_found)\s*=\s*false/);
        expect(resolver).toContain('internal parent facility disagreement');
        expect(sql).toContain('JOIN LATERAL resolve_inventory_movement_parent_facility');
        expect((sql.match(/resolve_inventory_movement_parent_facility\(/g) ?? []).length).toBeGreaterThanOrEqual(4);
    });

    it('applies resolver semantics to mapping, null history, and every parent mutation path', () => {
        const sql = stage(stageNames[2]);
        const mapping = functionBody(sql, 'enforce_inventory_item_facility_scope');
        expect(mapping).toContain('resolve_inventory_movement_parent_facility');
        expect(mapping).toMatch(/FROM "stock_movements" movement[\s\S]*movement\."inventoryItemId" = NEW\."id"/);
        expect(mapping).not.toMatch(/movement\."facilityId" IS NOT NULL[\s\S]*resolve_inventory_movement_parent_facility/);
        expect(mapping).toContain('facility."isActive" = true');
        expect(sql).toContain('BEFORE UPDATE OF "facilityId", "companyId", "systemId", "partId" ON "work_orders"');
        expect(sql).toContain('BEFORE UPDATE OF "partId", "companyId" ON "maintenance_records"');
        expect(sql).toContain('BEFORE UPDATE OF "systemId", "companyId" ON "parts"');
        expect(sql).toContain('BEFORE UPDATE OF "facilityId", "companyId" ON "systems"');
    });

    it('derives movement scope without rewriting stock, quantities, versions, or snapshots', () => {
        const sql = stage(stageNames[2]);
        expect(sql).toContain('movement_parent_evidence');
        expect(sql).toContain('"workOrderId"');
        expect(sql).toContain('"maintenanceRecordId"');
        expect(sql).toContain('parent_is_valid');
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
        expect(sql).toContain('BEFORE UPDATE OF "facilityId", "companyId", "systemId", "partId" ON "work_orders"');
        expect(sql).toContain('BEFORE UPDATE OF "partId", "companyId" ON "maintenance_records"');
        expect(sql).toContain('cross-tenant inventory command actor rejected');
        expect(sql).toMatch(/RAISE EXCEPTION[\s\S]*cross-facility/i);
        expect(sql).toMatch(/OLD\."facilityId" IS DISTINCT FROM NEW\."facilityId"/);
        expect(sql).not.toMatch(/NEW\."facilityId"\s*:=/);
    });

    it('freezes command identity/result and the complete movement ledger after insert', () => {
        const sql = stage(stageNames[2]);
        const command = functionBody(sql, 'enforce_inventory_command_scope');
        for (const field of ['id', 'companyId', 'actorId', 'actorNameSnapshot', 'idempotencyKey', 'kind', 'payloadHash', 'createdAt']) {
            expect(command).toContain(`OLD."${field}" IS DISTINCT FROM NEW."${field}"`);
        }
        expect(command).toMatch(/OLD\."actorId" IS NOT NULL[\s\S]*NEW\."actorId" IS NULL/);
        expect(command).toMatch(/OLD\."status" = 'PENDING'[\s\S]*NEW\."status" = 'COMPLETED'/);
        expect(command).toMatch(/NEW\."result" IS NOT NULL[\s\S]*NEW\."completedAt" IS NOT NULL/);
        expect(command).toMatch(/OLD\."status" = 'COMPLETED'[\s\S]*result[\s\S]*completedAt[\s\S]*RAISE EXCEPTION/);

        const movement = functionBody(sql, 'enforce_stock_movement_facility_scope');
        for (const field of [
            'id', 'type', 'quantity', 'previousStock', 'newStock', 'reason', 'createdAt',
            'inventoryItemId', 'companyId', 'facilityId', 'inventoryCommandId',
            'workOrderId', 'maintenanceRecordId', 'performedById', 'performedByNameSnapshot',
        ]) {
            expect(movement).toContain(`OLD."${field}" IS DISTINCT FROM NEW."${field}"`);
        }
        expect(movement).toMatch(/OLD\."performedById" IS NOT NULL[\s\S]*NEW\."performedById" IS NULL/);
        expect(sql).toContain('enforce_inventory_actor_company_immutability');
        expect(sql).toContain('BEFORE UPDATE OF "companyId" ON "users"');
    });

    it('creates the normalized active SKU index transactionally for Prisma deploy', () => {
        const sql = stage(stageNames[3]).trim();
        expect(sql).toContain('CREATE UNIQUE INDEX "inventory_items_active_facility_part_number_uq" ON "inventory_items" ("companyId", "facilityId", lower(btrim("partNumber"))) WHERE "facilityId" IS NOT NULL AND "deletedAt" IS NULL AND "partNumber" IS NOT NULL AND btrim("partNumber") <> \'\'');
        expect(sql).not.toContain('CREATE UNIQUE INDEX CONCURRENTLY');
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
