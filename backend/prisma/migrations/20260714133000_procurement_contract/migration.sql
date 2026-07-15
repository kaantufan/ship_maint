-- CP3-D contract stage.  Constraints are added only after the legacy shadow
-- columns and tenant/facility values have been verified by backfill.
BEGIN;

-- Dynamic helper makes the contract migration safe to re-run after a failed
-- deployment rehearsal.  Definitions are static migration literals; the
-- helper only avoids duplicate-constraint errors.
CREATE OR REPLACE FUNCTION _neryth_add_constraint_if_missing(
  target_table TEXT, constraint_name TEXT, definition TEXT
) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    WHERE t.relname = target_table AND c.conname = constraint_name
  ) THEN
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I %s', target_table, constraint_name, definition);
  END IF;
END $$;

-- Composite reference targets must exist before the FK declarations below.
CREATE UNIQUE INDEX IF NOT EXISTS "procurement_commands_id_company_key"
  ON "procurement_commands" ("id", "companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_receipts_id_company_key"
  ON "purchase_receipts" ("id", "companyId");

SELECT _neryth_add_constraint_if_missing('purchase_orders', 'purchase_orders_version_check', $c$CHECK ("version" >= 1) NOT VALID$c$);
SELECT _neryth_add_constraint_if_missing('purchase_order_items', 'purchase_order_items_decimal_quantity_check', $c$CHECK ("quantityDecimal" > 0 AND "quantityDecimal" <= 999999999999999.999) NOT VALID$c$);
SELECT _neryth_add_constraint_if_missing('purchase_order_items', 'purchase_order_items_decimal_money_check', $c$CHECK ("unitPriceDecimal" >= 0 AND "unitPriceDecimal" <= 999999999999999.9999 AND "totalPriceDecimal" >= 0 AND "totalPriceDecimal" <= 999999999999999.9999) NOT VALID$c$);
SELECT _neryth_add_constraint_if_missing('purchase_order_items', 'purchase_order_items_received_decimal_check', $c$CHECK ("receivedQuantityDecimal" >= 0 AND "receivedQuantityDecimal" <= "quantityDecimal") NOT VALID$c$);
SELECT _neryth_add_constraint_if_missing('purchase_order_items', 'purchase_order_items_inventory_disposition_check', $c$CHECK (("inventoryDisposition" = 'STOCK' AND "inventoryItemId" IS NOT NULL) OR ("inventoryDisposition" IN ('UNRESOLVED', 'NON_STOCK') AND "inventoryItemId" IS NULL)) NOT VALID$c$);
SELECT _neryth_add_constraint_if_missing('purchase_order_items', 'purchase_order_items_version_check', $c$CHECK ("version" >= 1) NOT VALID$c$);
SELECT _neryth_add_constraint_if_missing('procurement_commands', 'procurement_commands_parent_check', $c$CHECK (num_nonnulls("materialRequestId", "purchaseOrderId") = 1) NOT VALID$c$);
SELECT _neryth_add_constraint_if_missing('procurement_commands', 'procurement_commands_key_check', $c$CHECK (length(trim("idempotencyKey")) BETWEEN 1 AND 200 AND length("payloadHash") = 64) NOT VALID$c$);
SELECT _neryth_add_constraint_if_missing('procurement_audits', 'procurement_audits_parent_check', $c$CHECK (num_nonnulls("materialRequestId", "purchaseOrderId") = 1) NOT VALID$c$);
SELECT _neryth_add_constraint_if_missing('notification_outbox', 'notification_outbox_action_url_check', $c$CHECK (left("actionUrl", 1) = '/' AND left("actionUrl", 2) <> '//') NOT VALID$c$);
SELECT _neryth_add_constraint_if_missing('notification_outbox', 'notification_outbox_attempt_check', $c$CHECK ("attemptCount" >= 0) NOT VALID$c$);
SELECT _neryth_add_constraint_if_missing('notification_outbox', 'notification_outbox_timestamps_check', $c$CHECK (("status" = 'PROCESSING' AND "lockExpiresAt" IS NOT NULL) OR ("status" <> 'PROCESSING')) NOT VALID$c$);
SELECT _neryth_add_constraint_if_missing('purchase_receipt_lines', 'purchase_receipt_lines_quantity_check', $c$CHECK ("quantity" > 0) NOT VALID$c$);
SELECT _neryth_add_constraint_if_missing('purchase_receipt_lines', 'purchase_receipt_lines_disposition_check', $c$CHECK (("inventoryDisposition" = 'STOCK' AND "inventoryItemId" IS NOT NULL) OR ("inventoryDisposition" = 'NON_STOCK' AND "inventoryItemId" IS NULL)) NOT VALID$c$);

SELECT _neryth_add_constraint_if_missing('purchase_orders', 'purchase_orders_facility_company_fkey', $c$FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('purchase_order_items', 'purchase_order_items_company_fkey', $c$FOREIGN KEY ("companyId") REFERENCES "companies" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('purchase_order_items', 'purchase_order_items_purchase_order_company_fkey', $c$FOREIGN KEY ("purchaseOrderId", "companyId") REFERENCES "purchase_orders" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('purchase_order_items', 'purchase_order_items_facility_company_fkey', $c$FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('purchase_order_items', 'purchase_order_items_inventory_company_fkey', $c$FOREIGN KEY ("inventoryItemId", "companyId") REFERENCES "inventory_items" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('material_requests', 'material_requests_converted_by_company_fkey', $c$FOREIGN KEY ("convertedById", "companyId") REFERENCES "users" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('procurement_commands', 'procurement_commands_company_fkey', $c$FOREIGN KEY ("companyId") REFERENCES "companies" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('procurement_commands', 'procurement_commands_facility_company_fkey', $c$FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('procurement_commands', 'procurement_commands_request_company_fkey', $c$FOREIGN KEY ("materialRequestId", "companyId") REFERENCES "material_requests" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('procurement_commands', 'procurement_commands_po_company_fkey', $c$FOREIGN KEY ("purchaseOrderId", "companyId") REFERENCES "purchase_orders" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('procurement_commands', 'procurement_commands_actor_company_fkey', $c$FOREIGN KEY ("actorId", "companyId") REFERENCES "users" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('procurement_audits', 'procurement_audits_company_fkey', $c$FOREIGN KEY ("companyId") REFERENCES "companies" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('procurement_audits', 'procurement_audits_facility_company_fkey', $c$FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('procurement_audits', 'procurement_audits_request_company_fkey', $c$FOREIGN KEY ("materialRequestId", "companyId") REFERENCES "material_requests" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('procurement_audits', 'procurement_audits_po_company_fkey', $c$FOREIGN KEY ("purchaseOrderId", "companyId") REFERENCES "purchase_orders" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('procurement_audits', 'procurement_audits_actor_company_fkey', $c$FOREIGN KEY ("actorId", "companyId") REFERENCES "users" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('notification_outbox', 'notification_outbox_company_fkey', $c$FOREIGN KEY ("companyId") REFERENCES "companies" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('notification_outbox', 'notification_outbox_facility_company_fkey', $c$FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notification_outbox_recipient_company_fkey') THEN
    ALTER TABLE "notification_outbox" DROP CONSTRAINT "notification_outbox_recipient_company_fkey";
  END IF;
END $$;
SELECT _neryth_add_constraint_if_missing('notification_outbox', 'notification_outbox_recipient_fkey', $c$FOREIGN KEY ("recipientId") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('purchase_receipts', 'purchase_receipts_company_fkey', $c$FOREIGN KEY ("companyId") REFERENCES "companies" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('purchase_receipts', 'purchase_receipts_facility_company_fkey', $c$FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('purchase_receipts', 'purchase_receipts_po_company_fkey', $c$FOREIGN KEY ("purchaseOrderId", "companyId") REFERENCES "purchase_orders" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('purchase_receipts', 'purchase_receipts_command_company_fkey', $c$FOREIGN KEY ("procurementCommandId", "companyId") REFERENCES "procurement_commands" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('purchase_receipts', 'purchase_receipts_actor_company_fkey', $c$FOREIGN KEY ("receivedById", "companyId") REFERENCES "users" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('purchase_receipt_lines', 'purchase_receipt_lines_company_fkey', $c$FOREIGN KEY ("companyId") REFERENCES "companies" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('purchase_receipt_lines', 'purchase_receipt_lines_facility_company_fkey', $c$FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('purchase_receipt_lines', 'purchase_receipt_lines_receipt_company_fkey', $c$FOREIGN KEY ("purchaseReceiptId", "companyId") REFERENCES "purchase_receipts" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('purchase_receipt_lines', 'purchase_receipt_lines_po_item_company_fkey', $c$FOREIGN KEY ("purchaseOrderItemId", "companyId") REFERENCES "purchase_order_items" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('purchase_receipt_lines', 'purchase_receipt_lines_inventory_company_fkey', $c$FOREIGN KEY ("inventoryItemId", "companyId") REFERENCES "inventory_items" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('purchase_receipt_lines', 'purchase_receipt_lines_movement_company_fkey', $c$FOREIGN KEY ("stockMovementId", "companyId") REFERENCES "stock_movements" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);
SELECT _neryth_add_constraint_if_missing('stock_movements', 'stock_movements_procurement_command_company_fkey', $c$FOREIGN KEY ("procurementCommandId", "companyId") REFERENCES "procurement_commands" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION$c$);

CREATE OR REPLACE FUNCTION enforce_notification_outbox_recipient_company()
RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW."recipientId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "users" u WHERE u."id" = NEW."recipientId" AND u."companyId" = NEW."companyId"
  ) THEN
    RAISE EXCEPTION 'notification recipient must belong to the outbox company';
  END IF;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS "notification_outbox_recipient_company_guard" ON "notification_outbox";
CREATE TRIGGER "notification_outbox_recipient_company_guard"
  BEFORE INSERT OR UPDATE OF "recipientId", "companyId" ON "notification_outbox"
  FOR EACH ROW EXECUTE FUNCTION enforce_notification_outbox_recipient_company();

CREATE UNIQUE INDEX IF NOT EXISTS "procurement_commands_company_key_key"
  ON "procurement_commands" ("companyId", "idempotencyKey");
CREATE UNIQUE INDEX IF NOT EXISTS "procurement_commands_id_company_key"
  ON "procurement_commands" ("id", "companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_receipts_id_company_key"
  ON "purchase_receipts" ("id", "companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "notification_outbox_event_recipient_channel_key"
  ON "notification_outbox" ("domainEventId", "recipientId", "channel");
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_receipts_procurement_command_key"
  ON "purchase_receipts" ("procurementCommandId");
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_receipt_lines_receipt_item_key"
  ON "purchase_receipt_lines" ("purchaseReceiptId", "purchaseOrderItemId");
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_receipt_lines_stock_movement_key"
  ON "purchase_receipt_lines" ("stockMovementId") WHERE "stockMovementId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "notification_outbox_pending_ready_idx"
  ON "notification_outbox" ("availableAt", "createdAt") WHERE "status" = 'PENDING';
CREATE INDEX IF NOT EXISTS "notification_outbox_processing_expired_idx"
  ON "notification_outbox" ("lockExpiresAt", "createdAt") WHERE "status" = 'PROCESSING';

ALTER TABLE "purchase_orders" VALIDATE CONSTRAINT "purchase_orders_version_check";
ALTER TABLE "purchase_order_items" VALIDATE CONSTRAINT "purchase_order_items_decimal_quantity_check";
ALTER TABLE "purchase_order_items" VALIDATE CONSTRAINT "purchase_order_items_decimal_money_check";
ALTER TABLE "purchase_order_items" VALIDATE CONSTRAINT "purchase_order_items_received_decimal_check";
ALTER TABLE "purchase_order_items" VALIDATE CONSTRAINT "purchase_order_items_inventory_disposition_check";
ALTER TABLE "purchase_order_items" VALIDATE CONSTRAINT "purchase_order_items_version_check";
ALTER TABLE "procurement_commands" VALIDATE CONSTRAINT "procurement_commands_parent_check";
ALTER TABLE "procurement_commands" VALIDATE CONSTRAINT "procurement_commands_key_check";
ALTER TABLE "procurement_audits" VALIDATE CONSTRAINT "procurement_audits_parent_check";
ALTER TABLE "notification_outbox" VALIDATE CONSTRAINT "notification_outbox_action_url_check";
ALTER TABLE "notification_outbox" VALIDATE CONSTRAINT "notification_outbox_attempt_check";
ALTER TABLE "notification_outbox" VALIDATE CONSTRAINT "notification_outbox_timestamps_check";
ALTER TABLE "purchase_receipt_lines" VALIDATE CONSTRAINT "purchase_receipt_lines_quantity_check";
ALTER TABLE "purchase_receipt_lines" VALIDATE CONSTRAINT "purchase_receipt_lines_disposition_check";

DROP FUNCTION IF EXISTS _neryth_add_constraint_if_missing(TEXT, TEXT, TEXT);

COMMIT;
