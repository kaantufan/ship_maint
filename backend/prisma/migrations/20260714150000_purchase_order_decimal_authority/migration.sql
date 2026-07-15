-- CP3 commercial decimal boundary.
--
-- PurchaseOrderItem.quantity/receivedQty are retained as nullable integer
-- mirrors for old readers.  Decimal columns are the source of truth; a
-- fractional quantity must never be rounded into those legacy columns.
-- This is deliberately a forward-only additive migration after the CP3-D
-- backfill/contract stages; the baseline and previous migrations stay intact.
BEGIN;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM "purchase_order_items"
     WHERE "quantityDecimal" IS NULL
        OR "receivedQuantityDecimal" IS NULL
        OR "quantityDecimal" <= 0
        OR "receivedQuantityDecimal" < 0
        OR "receivedQuantityDecimal" > "quantityDecimal"
  ) THEN
    RAISE EXCEPTION 'purchase-order decimal preflight failed: invalid authoritative quantity';
  END IF;
END
$$;

-- NULL is the explicit compatibility value when the exact Decimal cannot be
-- represented by the historical INT mirror.  Existing integer rows remain
-- untouched and continue to satisfy the nullable mirror check.
-- The earlier integer-only guard would reject those intentional NULL mirrors,
-- so remove it before installing the nullable compatibility contract.  The
-- named drop is safe on both fresh and partially-applied databases.
ALTER TABLE "purchase_order_items"
  DROP CONSTRAINT IF EXISTS "purchase_order_items_quantity_received_check";

ALTER TABLE "purchase_order_items"
  ALTER COLUMN "quantity" DROP NOT NULL,
  ALTER COLUMN "receivedQty" DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'purchase_order_items_legacy_mirror_check'
  ) THEN
    ALTER TABLE "purchase_order_items"
      ADD CONSTRAINT "purchase_order_items_legacy_mirror_check"
      CHECK (
        ("quantity" IS NULL OR "quantity" >= 1)
        AND ("receivedQty" IS NULL OR "receivedQty" >= 0)
        AND ("quantity" IS NULL OR "receivedQty" IS NULL OR "receivedQty" <= "quantity")
      ) NOT VALID;
  END IF;
END
$$;

ALTER TABLE "purchase_order_items"
  VALIDATE CONSTRAINT "purchase_order_items_legacy_mirror_check";

COMMIT;
