import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const migrationPath = path.resolve(
    __dirname,
    '../../prisma/migrations/20260714123400_purchase_order_item_quantity_guard/migration.sql',
);

describe('purchase order item quantity migration contract', () => {
    it('preflights corruption and validates the persisted quantity invariant in one forward migration', () => {
        expect(existsSync(migrationPath)).toBe(true);
        const sql = readFileSync(migrationPath, 'utf8');
        expect(sql.trim()).toMatch(/^BEGIN\s*;/i);
        expect(sql.trim()).toMatch(/COMMIT\s*;$/i);
        expect(sql).toContain(`"quantity" < 1`);
        expect(sql).toContain(`"receivedQty" < 0`);
        expect(sql).toContain(`"receivedQty" > "quantity"`);
        expect(sql).toContain('PURCHASE_ORDER_ITEM_QUANTITY_CORRUPTION');
        expect(sql).toContain('purchase_order_items_quantity_received_check');
        expect(sql).toMatch(/CHECK\s*\(\s*"quantity"\s*>=\s*1\s+AND\s+"receivedQty"\s*>=\s*0\s+AND\s+"receivedQty"\s*<=\s*"quantity"\s*\)\s*NOT VALID/is);
        expect(sql).toContain('VALIDATE CONSTRAINT "purchase_order_items_quantity_received_check"');
        expect(sql).not.toMatch(/UPDATE\s+"purchase_order_items"|DELETE\s+FROM\s+"purchase_order_items"/i);
    });
});
