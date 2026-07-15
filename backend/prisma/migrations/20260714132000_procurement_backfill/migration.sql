-- CP3-D data backfill.  Legacy commercial columns remain in place for
-- rollback/read compatibility; new decimal columns become the authoritative
-- contract only after this stage completes without drift.
BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "purchase_order_items"
    WHERE "quantity" < 1 OR "receivedQty" < 0 OR "receivedQty" > "quantity"
  ) THEN
    RAISE EXCEPTION 'procurement backfill failed: invalid legacy quantity/receivedQty';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "purchase_order_items"
    WHERE "unitPrice" <> "unitPrice" OR "unitPrice" < 0
       OR "totalPrice" <> "totalPrice" OR "totalPrice" < 0
  ) THEN
    RAISE EXCEPTION 'procurement backfill failed: non-finite or negative legacy money';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "purchase_order_items" item
    WHERE "totalPrice" IS NOT NULL
      AND abs("totalPrice"::numeric - ("quantity"::numeric * "unitPrice"::numeric)) > 0.0001
  ) THEN
    RAISE EXCEPTION 'procurement backfill failed: line total drift exceeds tolerance';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "purchase_order_items" item
    LEFT JOIN "purchase_orders" po ON po."id" = item."purchaseOrderId"
    WHERE po."id" IS NULL OR po."companyId" IS NULL OR po."facilityId" IS NULL
  ) THEN
    RAISE EXCEPTION 'procurement backfill failed: orphan purchase-order item';
  END IF;
END $$;

UPDATE "purchase_order_items" item
SET
  "companyId" = po."companyId",
  "facilityId" = po."facilityId",
  "quantityDecimal" = item."quantity"::numeric(18,3),
  "unitPriceDecimal" = round(item."unitPrice"::numeric, 4)::numeric(19,4),
  "totalPriceDecimal" = round(coalesce(item."totalPrice"::numeric, item."quantity"::numeric * item."unitPrice"::numeric), 4)::numeric(19,4),
  "receivedQuantityDecimal" = item."receivedQty"::numeric(18,3),
  "inventoryDisposition" = coalesce(item."inventoryDisposition", 'UNRESOLVED'::"InventoryDisposition"),
  "version" = greatest(coalesce(item."version", 1), 1)
FROM "purchase_orders" po
WHERE po."id" = item."purchaseOrderId";

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "purchase_order_items" WHERE "companyId" IS NULL OR "facilityId" IS NULL
      OR "quantityDecimal" IS NULL OR "unitPriceDecimal" IS NULL OR "totalPriceDecimal" IS NULL
      OR "receivedQuantityDecimal" IS NULL) THEN
    RAISE EXCEPTION 'procurement backfill failed: shadow column is incomplete';
  END IF;
END $$;

ALTER TABLE "purchase_order_items"
  ALTER COLUMN "companyId" SET NOT NULL,
  ALTER COLUMN "facilityId" SET NOT NULL,
  ALTER COLUMN "quantityDecimal" SET NOT NULL,
  ALTER COLUMN "unitPriceDecimal" SET NOT NULL,
  ALTER COLUMN "totalPriceDecimal" SET NOT NULL,
  ALTER COLUMN "receivedQuantityDecimal" SET NOT NULL;

-- Preserve the currently known actor as a snapshot without fabricating an
-- actor relation from the legacy free-text approvedBy field.
UPDATE "purchase_orders"
SET "approvedByNameSnapshot" = coalesce("approvedByNameSnapshot", "approvedBy")
WHERE "approvedBy" IS NOT NULL AND "approvedByNameSnapshot" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "purchase_order_items_id_companyId_key"
  ON "purchase_order_items" ("id", "companyId");
CREATE INDEX IF NOT EXISTS "purchase_order_items_company_facility_disposition_idx"
  ON "purchase_order_items" ("companyId", "facilityId", "inventoryDisposition");
CREATE INDEX IF NOT EXISTS "purchase_order_items_company_inventory_idx"
  ON "purchase_order_items" ("companyId", "inventoryItemId");
CREATE INDEX IF NOT EXISTS "procurement_commands_company_facility_type_created_idx"
  ON "procurement_commands" ("companyId", "facilityId", "commandType", "createdAt");
CREATE INDEX IF NOT EXISTS "procurement_commands_company_request_idx"
  ON "procurement_commands" ("companyId", "materialRequestId");
CREATE INDEX IF NOT EXISTS "procurement_commands_company_po_idx"
  ON "procurement_commands" ("companyId", "purchaseOrderId");
CREATE INDEX IF NOT EXISTS "procurement_audits_company_facility_created_idx"
  ON "procurement_audits" ("companyId", "facilityId", "createdAt");
CREATE INDEX IF NOT EXISTS "procurement_audits_company_request_created_idx"
  ON "procurement_audits" ("companyId", "materialRequestId", "createdAt");
CREATE INDEX IF NOT EXISTS "procurement_audits_company_po_created_idx"
  ON "procurement_audits" ("companyId", "purchaseOrderId", "createdAt");
CREATE INDEX IF NOT EXISTS "purchase_receipts_company_facility_received_idx"
  ON "purchase_receipts" ("companyId", "facilityId", "receivedAt");
CREATE INDEX IF NOT EXISTS "purchase_receipt_lines_company_facility_item_idx"
  ON "purchase_receipt_lines" ("companyId", "facilityId", "purchaseOrderItemId");

COMMIT;
