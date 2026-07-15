import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const migration = fs.readFileSync(path.resolve(process.cwd(), 'prisma/migrations/20260714133500_procurement_notification_events/migration.sql'), 'utf8');
const receiptMigration = fs.readFileSync(path.resolve(process.cwd(), 'prisma/migrations/20260714133600_procurement_receipt_reconciliation_contract/migration.sql'), 'utf8');

describe('CP3-E notification migration contract', () => {
  it('stages notification enum values after the CP3-D contract and adds durable delivery keys', () => {
    expect(migration).toContain("ADD VALUE IF NOT EXISTS 'MATERIAL_REQUEST_CONVERTED'");
    expect(migration).toContain("ADD VALUE IF NOT EXISTS 'PURCHASE_ORDER_PARTIALLY_RECEIVED'");
    expect(migration).toContain('"outboxId" TEXT');
    expect(migration).toContain('"lockToken" TEXT');
    expect(migration).toContain('notifications_company_outbox_key');
  });

  it('enforces same-facility receipt references and deferred stock movement matching', () => {
    expect(receiptMigration).toContain('purchase_receipt_lines_receipt_facility_company_fkey');
    expect(receiptMigration).toContain('purchase_receipt_lines_po_item_facility_company_fkey');
    expect(receiptMigration).toContain('purchase_receipt_line_reconciliation_guard');
    expect(receiptMigration).toContain('DEFERRABLE INITIALLY DEFERRED');
    expect(receiptMigration).toContain("movement_source <> 'PURCHASE_RECEIPT'");
  });
});
