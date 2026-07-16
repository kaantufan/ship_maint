BEGIN;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "purchase_order_items"
        WHERE "quantity" < 1
           OR "receivedQty" < 0
           OR "receivedQty" > "quantity"
    ) THEN
        RAISE EXCEPTION 'PURCHASE_ORDER_ITEM_QUANTITY_CORRUPTION'
            USING ERRCODE = '23514';
    END IF;
END
$$;

ALTER TABLE "purchase_order_items"
    ADD CONSTRAINT "purchase_order_items_quantity_received_check"
    CHECK (
        "quantity" >= 1
        AND "receivedQty" >= 0
        AND "receivedQty" <= "quantity"
    ) NOT VALID;

ALTER TABLE "purchase_order_items"
    VALIDATE CONSTRAINT "purchase_order_items_quantity_received_check";

COMMIT;
