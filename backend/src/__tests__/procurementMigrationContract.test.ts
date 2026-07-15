import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const migrationRoot = path.resolve(process.cwd(), 'prisma/migrations');
const read = (name: string) => fs.readFileSync(path.join(migrationRoot, name, 'migration.sql'), 'utf8');

describe('CP3-D procurement migration contract', () => {
  it('keeps enum, expand, backfill and contract stages ordered', () => {
    const names = fs.readdirSync(migrationRoot).filter((name) => name.startsWith('2026071413')).sort();
    expect(names).toEqual([
      '20260714130000_purchase_order_status_rejected',
      '20260714131000_procurement_expand',
      '20260714132000_procurement_backfill',
      '20260714133000_procurement_contract',
      '20260714133500_procurement_notification_events',
      '20260714133600_procurement_receipt_reconciliation_contract',
    ]);
    expect(read(names[0])).toContain("ADD VALUE IF NOT EXISTS 'REJECTED'");
  });

  it('makes integer mirrors nullable after the Decimal backfill', () => {
    const migration = read('20260714150000_purchase_order_decimal_authority');
    const schema = fs.readFileSync(path.resolve(process.cwd(), 'prisma/schema.prisma'), 'utf8');
    expect(migration).toContain('ALTER COLUMN "quantity" DROP NOT NULL');
    expect(migration).toContain('ALTER COLUMN "receivedQty" DROP NOT NULL');
    expect(migration).toContain('DROP CONSTRAINT IF EXISTS "purchase_order_items_quantity_received_check"');
    expect(migration).toContain('purchase_order_items_legacy_mirror_check');
    expect(migration).not.toMatch(/DROP\s+(?:TABLE|COLUMN)/i);
    expect(schema).toMatch(/quantity\s+Int\?/);
    expect(schema).toMatch(/receivedQty\s+Int\?/);
  });

  it('has durable parent FKs, disposition constraints and outbox uniqueness', () => {
    const expand = read('20260714131000_procurement_expand');
    const backfill = read('20260714132000_procurement_backfill');
    const contract = read('20260714133000_procurement_contract');
    expect(expand).toContain('procurement_commands');
    expect(expand).toContain('notification_outbox');
    expect(backfill).toContain('inventoryDisposition');
    expect(contract).toContain('procurement_commands_parent_check');
    // The create-command fix must satisfy this FK, never weaken it or leave a
    // dangling polymorphic parent.  The service now creates the request in the
    // same transaction before inserting the command row.
    expect(contract).toContain('procurement_commands_request_company_fkey');
    expect(contract).toContain('REFERENCES "material_requests" ("id", "companyId")');
    expect(contract).toContain('purchase_order_items_inventory_disposition_check');
    expect(contract).toContain('notification_outbox_event_recipient_channel_key');
    expect(contract).toContain('_neryth_add_constraint_if_missing');
    expect(contract).toContain('DROP FUNCTION IF EXISTS _neryth_add_constraint_if_missing');
  });

  it('stages draft PO command and audit enum values before application code uses them', () => {
    const migration = read('20260715100000_procurement_draft_commands');
    const schema = fs.readFileSync(path.resolve(process.cwd(), 'prisma/schema.prisma'), 'utf8');
    expect(migration).toContain("ADD VALUE IF NOT EXISTS 'PURCHASE_ORDER_CREATE'");
    expect(migration).toContain("ADD VALUE IF NOT EXISTS 'PURCHASE_ORDER_UPDATE'");
    expect(migration).toContain("ADD VALUE IF NOT EXISTS 'UPDATE'");
    expect(schema).toMatch(/PURCHASE_ORDER_CREATE/);
    expect(schema).toMatch(/PURCHASE_ORDER_UPDATE/);
  });
});
