-- CP3-E receipt source-of-truth and same-facility contract.
-- Receipt lines are authoritative; received aggregates and stock movements are
-- checked at commit and reconciliation reports never repair drift silently.
BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS "purchase_receipts_id_facility_company_key"
  ON "purchase_receipts" ("id", "facilityId", "companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_order_items_id_facility_company_key"
  ON "purchase_order_items" ("id", "facilityId", "companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_items_id_facility_company_key"
  ON "inventory_items" ("id", "facilityId", "companyId");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_receipt_lines_receipt_facility_company_fkey') THEN
    ALTER TABLE "purchase_receipt_lines"
      ADD CONSTRAINT "purchase_receipt_lines_receipt_facility_company_fkey"
      FOREIGN KEY ("purchaseReceiptId", "facilityId", "companyId")
      REFERENCES "purchase_receipts" ("id", "facilityId", "companyId")
      ON DELETE RESTRICT ON UPDATE NO ACTION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_receipt_lines_po_item_facility_company_fkey') THEN
    ALTER TABLE "purchase_receipt_lines"
      ADD CONSTRAINT "purchase_receipt_lines_po_item_facility_company_fkey"
      FOREIGN KEY ("purchaseOrderItemId", "facilityId", "companyId")
      REFERENCES "purchase_order_items" ("id", "facilityId", "companyId")
      ON DELETE RESTRICT ON UPDATE NO ACTION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_receipt_lines_inventory_facility_company_fkey') THEN
    ALTER TABLE "purchase_receipt_lines"
      ADD CONSTRAINT "purchase_receipt_lines_inventory_facility_company_fkey"
      FOREIGN KEY ("inventoryItemId", "facilityId", "companyId")
      REFERENCES "inventory_items" ("id", "facilityId", "companyId")
      ON DELETE RESTRICT ON UPDATE NO ACTION;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION enforce_purchase_receipt_line_reconciliation()
RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE
  movement_count INTEGER;
  movement_inventory TEXT;
  movement_facility TEXT;
  movement_source TEXT;
  receipt_command TEXT;
  movement_command TEXT;
  item_inventory TEXT;
BEGIN
  SELECT "inventoryItemId" INTO item_inventory
    FROM "purchase_order_items"
   WHERE "id" = NEW."purchaseOrderItemId"
     AND "companyId" = NEW."companyId"
     AND "facilityId" = NEW."facilityId";

  IF NEW."inventoryDisposition" = 'UNRESOLVED' THEN
    RAISE EXCEPTION 'unresolved purchase receipt lines are not allowed';
  END IF;
  IF NEW."inventoryDisposition" = 'NON_STOCK' AND NEW."stockMovementId" IS NOT NULL THEN
    RAISE EXCEPTION 'non-stock receipt lines cannot have stock movements';
  END IF;
  IF NEW."inventoryDisposition" = 'STOCK' THEN
    IF NEW."stockMovementId" IS NULL OR NEW."inventoryItemId" IS NULL THEN
      RAISE EXCEPTION 'stock receipt lines require one inventory item and movement';
    END IF;
    IF item_inventory IS NOT NULL AND item_inventory <> NEW."inventoryItemId" THEN
      RAISE EXCEPTION 'receipt inventory mapping differs from the audited PO item';
    END IF;
    SELECT COUNT(*), max("inventoryItemId"), max("facilityId"), max("source"::text), max("procurementCommandId")
      INTO movement_count, movement_inventory, movement_facility, movement_source, movement_command
      FROM "stock_movements"
     WHERE "id" = NEW."stockMovementId"
       AND "companyId" = NEW."companyId";
    SELECT "procurementCommandId" INTO receipt_command
      FROM "purchase_receipts"
     WHERE "id" = NEW."purchaseReceiptId"
       AND "companyId" = NEW."companyId";
    IF movement_count <> 1
       OR movement_source <> 'PURCHASE_RECEIPT'
       OR movement_inventory <> NEW."inventoryItemId"
       OR movement_facility <> NEW."facilityId"
       OR movement_command IS DISTINCT FROM receipt_command THEN
      RAISE EXCEPTION 'stock receipt line must map to exactly one matching purchase receipt movement';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;

DROP TRIGGER IF EXISTS "purchase_receipt_line_reconciliation_guard" ON "purchase_receipt_lines";
CREATE CONSTRAINT TRIGGER "purchase_receipt_line_reconciliation_guard"
  AFTER INSERT OR UPDATE OF "inventoryDisposition", "inventoryItemId", "stockMovementId", "facilityId", "companyId", "purchaseReceiptId", "purchaseOrderItemId"
  ON "purchase_receipt_lines"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION enforce_purchase_receipt_line_reconciliation();

COMMIT;
