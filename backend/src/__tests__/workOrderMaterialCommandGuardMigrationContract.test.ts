import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const migrationPath = path.resolve(
    __dirname,
    '../../prisma/migrations/20260714124500_work_order_material_command_guard/migration.sql',
);

const postgresOnly = process.env.NERYTH_CP3_POSTGRES_ONLY === 'NERYTH_GUARDED_RELEASE'
    && process.env.NODE_ENV === 'test'
    && process.env.NERYTH_GUARDED_TEST_NETWORK === 'NERYTH_DISPOSABLE_RELEASE'
    && Boolean(process.env.NERYTH_CP3_INTEGRATION_DATABASE_URL);

if (!postgresOnly) describe('CP3 P0-A work-order command guard migration contract', () => {
    it('is a forward-only transactional migration and leaves the baseline untouched', () => {
        expect(existsSync(migrationPath)).toBe(true);
        const sql = readFileSync(migrationPath, 'utf8');
        expect(sql.trim()).toMatch(/^--[\s\S]*BEGIN;[\s\S]*COMMIT;$/);
        expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS');
        expect(sql).toContain('stock_movements_inventoryCommandId_inventoryItemId_key');
        expect(sql).not.toMatch(/DROP\s+(?:TABLE|COLUMN|CONSTRAINT)/i);
        expect(sql).not.toMatch(/DELETE\s+FROM|TRUNCATE\s+/i);
    });

    it('requires a work-order parent and preserves tenant/facility context', () => {
        const sql = readFileSync(migrationPath, 'utf8');
        expect(sql).toContain('inventory_commands_work_order_context_check');
        expect(sql).toContain("'WORK_ORDER_CONSUME', 'WORK_ORDER_RETURN'");
        expect(sql).toContain('AND "workOrderId" IS NOT NULL');
        expect(sql).toContain('AND "mappingItemId" IS NULL');
        expect(sql).toContain('AND "mappingFacilityId" IS NULL');
        expect(sql).toContain('cross-tenant or missing work-order command parent rejected');
        expect(sql).toContain('work_order_material_lines_scope_guard');
        expect(sql).toContain('work-order material line tenant or facility scope is invalid');
        expect(sql).toContain('inventory_mapping_command_id');
    });

    it('accepts one-or-more consume movements and validates exact result projections', () => {
        const sql = readFileSync(migrationPath, 'utf8');
        expect(sql).toContain("NEW.\"kind\" = 'WORK_ORDER_CONSUME'");
        expect(sql).toContain('movement_count < 1 OR movement_count <> movement_item_count');
        expect(sql).toContain("movement.\"type\" <> 'OUT'");
        expect(sql).toContain("jsonb_typeof(NEW.\"result\"->'movements') <> 'array'");
        expect(sql).toContain("jsonb_typeof(NEW.\"result\"->'lines') <> 'array'");
        expect(sql).toContain("jsonb_array_length(NEW.\"result\"->'movements') <> movement_count");
        expect(sql).toContain("jsonb_array_length(NEW.\"result\"->'lines') <> movement_count");
        expect(sql).toContain('work-order consume result movement projection is invalid');
        expect(sql).toContain('work-order consume ledger and material line totals diverge');
    });

    it('requires exactly one return movement and an outstanding consumed balance', () => {
        const sql = readFileSync(migrationPath, 'utf8');
        expect(sql).toContain("NEW.\"kind\" = 'WORK_ORDER_RETURN'");
        expect(sql).toContain('movement_count <> 1');
        expect(sql).toContain("command_movement_type <> 'IN'");
        expect(sql).toContain('work-order return exceeds the immutable consumed balance');
        expect(sql).toContain('work-order return has no outstanding issued balance');
        expect(sql).toContain("NEW.\"result\"->'movement'->>'id' IS DISTINCT FROM command_movement_id");
        expect(sql).toContain('work-order return result identity is invalid');
        expect(sql).toContain('work-order return ledger and material line totals diverge');
    });

    it('keeps idempotency and immutable status/result transitions guarded', () => {
        const sql = readFileSync(migrationPath, 'utf8');
        expect(sql).toContain('inventory command identity, actor snapshot, and context are immutable');
        expect(sql).toContain('inventory command must start pending without a result');
        expect(sql).toContain('pending inventory command result is immutable until completion');
        expect(sql).toContain('completed inventory command status, result, and completedAt are immutable');
        expect(sql).toContain('stock_movements_inventoryCommandId_inventoryItemId_key');
        expect(sql).toContain('work-order consume movement context is invalid');
        expect(sql).toContain('work-order return movement context is invalid');
    });
});

const integrationUrl = process.env.NERYTH_CP3_INTEGRATION_DATABASE_URL;
const { skip: describeWhenDisabled } = describe;
const integrationDescribe = integrationUrl ? describe : describeWhenDisabled;

integrationDescribe('CP3 P0-A PostgreSQL metadata integration (opt-in)', () => {
    let client: {
        $queryRawUnsafe: <T = unknown>(query: string, ...values: unknown[]) => Promise<T>;
        $disconnect: () => Promise<void>;
    };

    afterAll(async () => {
        if (client) await client.$disconnect();
    });

    it('finds the command guard, line guard, and uniqueness index after migrations', async () => {
        const { PrismaClient } = await import('@prisma/client');
        client = new PrismaClient({
            datasources: { db: { url: integrationUrl } },
        }) as typeof client;
        const rows = await client.$queryRawUnsafe<
            Array<{ name: string }>
        >(`
            SELECT indexname AS name
            FROM pg_indexes
            WHERE indexname = 'stock_movements_inventoryCommandId_inventoryItemId_key'
            UNION ALL
            SELECT tgname AS name
            FROM pg_trigger
            WHERE tgname IN (
                'inventory_commands_scope_guard',
                'stock_movements_facility_guard',
                'work_order_material_lines_scope_guard'
            )
        `);
        const names = rows.map((row) => row.name);
        expect(names).toContain('stock_movements_inventoryCommandId_inventoryItemId_key');
        expect(names).toContain('inventory_commands_scope_guard');
        expect(names).toContain('stock_movements_facility_guard');
        expect(names).toContain('work_order_material_lines_scope_guard');
    });
});
