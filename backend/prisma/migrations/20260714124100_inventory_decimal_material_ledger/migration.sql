-- CP3-A exact decimal ledger cutover.
--
-- This forward-only stage is deliberately separate from the enum migration.
-- It does not rewrite the baseline or any prior migration.  The opening
-- checkpoint is captured before the numeric ALTERs and is immutable afterwards.
BEGIN;

DO $$
DECLARE
    max_quantity NUMERIC(18,3) := 999999999999999.999::NUMERIC(18,3);
BEGIN
    IF EXISTS (
        SELECT 1 FROM "inventory_items"
        WHERE "currentStock" < 0 OR "minimumStock" < 0
           OR "currentStock" > max_quantity OR "minimumStock" > max_quantity
    ) THEN
        RAISE EXCEPTION 'inventory stock preflight failed: value outside Decimal(18,3)';
    END IF;
    IF EXISTS (
        SELECT 1 FROM "bill_of_materials"
        WHERE "quantity" < 1 OR "quantity" > max_quantity
    ) THEN
        RAISE EXCEPTION 'BOM quantity preflight failed: value outside positive Decimal(18,3)';
    END IF;
    IF EXISTS (
        SELECT 1 FROM "stock_movements"
        WHERE "previousStock" < 0 OR "newStock" < 0
           OR "previousStock" > max_quantity OR "newStock" > max_quantity
           OR ("type" = 'ADJUSTMENT' AND ("quantity" = 0 OR abs("quantity") > max_quantity))
           OR ("type" <> 'ADJUSTMENT' AND ("quantity" <= 0 OR "quantity" > max_quantity))
    ) THEN
        RAISE EXCEPTION 'stock movement preflight failed: value outside Decimal(18,3)';
    END IF;
END
$$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_type WHERE typname = 'StockMovementSource'
    ) THEN
        CREATE TYPE "StockMovementSource" AS ENUM (
            'LEGACY', 'LEGACY_MAINTENANCE_BOM', 'ADJUSTMENT',
            'WORK_ORDER_USE', 'WORK_ORDER_RETURN', 'PURCHASE_RECEIPT'
        );
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_type WHERE typname = 'MaterialRequestStatus'
    ) THEN
        CREATE TYPE "MaterialRequestStatus" AS ENUM (
            'DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'CANCELLED', 'CONVERTED'
        );
    END IF;
END
$$;

-- Required composite reference targets for tenant-safe children.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_id_companyId_key') THEN
        ALTER TABLE "users" ADD CONSTRAINT "users_id_companyId_key"
            UNIQUE ("id", "companyId");
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'work_orders_id_companyId_key') THEN
        ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_id_companyId_key"
            UNIQUE ("id", "companyId");
    END IF;
END
$$;

-- The CP2 scope migration exposes the tenant key for work orders, while the
-- work-order/facility FK below also needs the facility discriminator.  Keep
-- this additive and idempotent so the ledger cutover works against both a
-- baseline database and a database that already has the composite key.
CREATE UNIQUE INDEX IF NOT EXISTS "work_orders_id_facilityId_companyId_key"
    ON "work_orders" ("id", "facilityId", "companyId");

-- Capture one deterministic opening balance for every item before changing
-- storage types.  A second run is allowed only when the complete checkpoint
-- already exists; partial checkpoints fail closed instead of being silently
-- filled with silently missing rows.
CREATE TABLE IF NOT EXISTS "inventory_balance_checkpoints" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "facilityId" TEXT,
    "inventoryItemId" TEXT NOT NULL,
    "cutoverKey" TEXT NOT NULL,
    "openingStock" NUMERIC(18,3) NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "inventory_balance_checkpoints_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "inventory_balance_checkpoints_opening_check"
        CHECK ("openingStock" >= 0 AND "openingStock" <= 999999999999999.999)
);
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_balance_checkpoints_company_item_key"
    ON "inventory_balance_checkpoints" ("companyId", "inventoryItemId", "cutoverKey");
CREATE INDEX IF NOT EXISTS "inventory_balance_checkpoints_company_facility_idx"
    ON "inventory_balance_checkpoints" ("companyId", "facilityId");

DO $$
DECLARE
    cutover_key TEXT := 'cp3-inventory-decimal-v1';
    item_count BIGINT;
    checkpoint_count BIGINT;
BEGIN
    SELECT COUNT(*) INTO item_count FROM "inventory_items";
    SELECT COUNT(*) INTO checkpoint_count
      FROM "inventory_balance_checkpoints" WHERE "cutoverKey" = cutover_key;
    IF checkpoint_count NOT IN (0, item_count) THEN
        RAISE EXCEPTION 'inventory balance checkpoint preflight failed: partial checkpoint';
    END IF;
    IF checkpoint_count = 0 THEN
        INSERT INTO "inventory_balance_checkpoints" (
            "id", "companyId", "facilityId", "inventoryItemId", "cutoverKey", "openingStock"
        )
        SELECT
            md5(cutover_key || ':' || item."id"), item."companyId", item."facilityId",
            item."id", cutover_key, item."currentStock"::NUMERIC(18,3)
        FROM "inventory_items" item;
    END IF;
    SELECT COUNT(*) INTO checkpoint_count
      FROM "inventory_balance_checkpoints" WHERE "cutoverKey" = cutover_key;
    IF checkpoint_count <> item_count THEN
        RAISE EXCEPTION 'inventory balance checkpoint count mismatch';
    END IF;
END
$$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_balance_checkpoints_company_fkey') THEN
        ALTER TABLE "inventory_balance_checkpoints" ADD CONSTRAINT "inventory_balance_checkpoints_company_fkey"
            FOREIGN KEY ("companyId") REFERENCES "companies" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_balance_checkpoints_facility_company_fkey') THEN
        ALTER TABLE "inventory_balance_checkpoints" ADD CONSTRAINT "inventory_balance_checkpoints_facility_company_fkey"
            FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_balance_checkpoints_item_company_fkey') THEN
        ALTER TABLE "inventory_balance_checkpoints" ADD CONSTRAINT "inventory_balance_checkpoints_item_company_fkey"
            FOREIGN KEY ("inventoryItemId", "companyId") REFERENCES "inventory_items" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
END
$$;

-- Nullable expansion precedes deterministic source classification.
ALTER TABLE "inventory_commands"
    ADD COLUMN IF NOT EXISTS "workOrderId" TEXT,
    ADD COLUMN IF NOT EXISTS "workOrderFacilityId" TEXT;
CREATE INDEX IF NOT EXISTS "inventory_commands_companyId_workOrderId_idx"
    ON "inventory_commands" ("companyId", "workOrderId");
CREATE INDEX IF NOT EXISTS "inventory_commands_companyId_workOrderFacilityId_idx"
    ON "inventory_commands" ("companyId", "workOrderFacilityId");

ALTER TABLE "stock_movements"
    ADD COLUMN IF NOT EXISTS "source" "StockMovementSource",
    ADD COLUMN IF NOT EXISTS "workOrderMaterialLineId" TEXT,
    ADD COLUMN IF NOT EXISTS "reversalOfMovementId" TEXT;

UPDATE "stock_movements" movement
SET "source" = CASE
    WHEN movement."type" = 'ADJUSTMENT' THEN 'ADJUSTMENT'::"StockMovementSource"
    WHEN movement."maintenanceRecordId" IS NOT NULL THEN 'LEGACY_MAINTENANCE_BOM'::"StockMovementSource"
    ELSE 'LEGACY'::"StockMovementSource"
END
WHERE movement."source" IS NULL;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM "stock_movements" WHERE "source" IS NULL) THEN
        RAISE EXCEPTION 'stock movement source backfill is incomplete';
    END IF;
END
$$;

-- Explicit numeric conversion.  PostgreSQL rejects a value that cannot fit;
-- no rounding or clamping is performed by this migration.
ALTER TABLE "inventory_items"
    ALTER COLUMN "currentStock" TYPE NUMERIC(18,3) USING "currentStock"::NUMERIC(18,3),
    ALTER COLUMN "minimumStock" TYPE NUMERIC(18,3) USING "minimumStock"::NUMERIC(18,3);
ALTER TABLE "bill_of_materials"
    ALTER COLUMN "quantity" TYPE NUMERIC(18,3) USING "quantity"::NUMERIC(18,3);
ALTER TABLE "stock_movements"
    ALTER COLUMN "quantity" TYPE NUMERIC(18,3) USING "quantity"::NUMERIC(18,3),
    ALTER COLUMN "previousStock" TYPE NUMERIC(18,3) USING "previousStock"::NUMERIC(18,3),
    ALTER COLUMN "newStock" TYPE NUMERIC(18,3) USING "newStock"::NUMERIC(18,3),
    ALTER COLUMN "source" SET NOT NULL;
ALTER TABLE "stock_movements" ALTER COLUMN "source" DROP DEFAULT;

CREATE TABLE IF NOT EXISTS "work_order_material_lines" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "workOrderId" TEXT NOT NULL,
    "inventoryItemId" TEXT NOT NULL,
    "issuedQuantity" NUMERIC(18,3) NOT NULL DEFAULT 0,
    "returnedQuantity" NUMERIC(18,3) NOT NULL DEFAULT 0,
    "unitSnapshot" TEXT NOT NULL,
    "itemNameSnapshot" TEXT NOT NULL,
    "partNumberSnapshot" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "work_order_material_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "work_order_material_lines_quantity_check"
        CHECK ("issuedQuantity" >= 0 AND "returnedQuantity" >= 0
            AND "returnedQuantity" <= "issuedQuantity"),
    CONSTRAINT "work_order_material_lines_version_check" CHECK ("version" >= 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS "work_order_material_lines_id_company_key"
    ON "work_order_material_lines" ("id", "companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "work_order_material_lines_company_work_order_item_key"
    ON "work_order_material_lines" ("companyId", "workOrderId", "inventoryItemId");
CREATE INDEX IF NOT EXISTS "work_order_material_lines_company_facility_work_order_idx"
    ON "work_order_material_lines" ("companyId", "facilityId", "workOrderId");
CREATE INDEX IF NOT EXISTS "work_order_material_lines_company_item_idx"
    ON "work_order_material_lines" ("companyId", "inventoryItemId");

CREATE TABLE IF NOT EXISTS "material_requests" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "approvedById" TEXT,
    "status" "MaterialRequestStatus" NOT NULL DEFAULT 'DRAFT',
    "reason" TEXT NOT NULL,
    "rejectionReason" TEXT,
    "approvedAt" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "material_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "material_requests_version_check" CHECK ("version" >= 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS "material_requests_id_company_key"
    ON "material_requests" ("id", "companyId");
CREATE INDEX IF NOT EXISTS "material_requests_company_facility_status_created_idx"
    ON "material_requests" ("companyId", "facilityId", "status", "createdAt");

CREATE TABLE IF NOT EXISTS "material_request_items" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "materialRequestId" TEXT NOT NULL,
    "inventoryItemId" TEXT NOT NULL,
    "quantity" NUMERIC(18,3) NOT NULL,
    "unitSnapshot" TEXT NOT NULL,
    "itemNameSnapshot" TEXT NOT NULL,
    "partNumberSnapshot" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "material_request_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "material_request_items_quantity_check"
        CHECK ("quantity" > 0 AND "quantity" <= 999999999999999.999)
);
CREATE UNIQUE INDEX IF NOT EXISTS "material_request_items_request_item_key"
    ON "material_request_items" ("materialRequestId", "inventoryItemId");
CREATE INDEX IF NOT EXISTS "material_request_items_company_request_idx"
    ON "material_request_items" ("companyId", "materialRequestId");

-- Replace the old single-column work-order history FK with a same-tenant key.
ALTER TABLE "stock_movements"
    DROP CONSTRAINT IF EXISTS "stock_movements_workOrderId_fkey";
CREATE UNIQUE INDEX IF NOT EXISTS "stock_movements_id_company_key"
    ON "stock_movements" ("id", "companyId");
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_movements_workOrderId_companyId_fkey') THEN
        ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_workOrderId_companyId_fkey"
            FOREIGN KEY ("workOrderId", "companyId") REFERENCES "work_orders" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_commands_workOrderId_companyId_fkey') THEN
        ALTER TABLE "inventory_commands" ADD CONSTRAINT "inventory_commands_workOrderId_companyId_fkey"
            FOREIGN KEY ("workOrderId", "companyId") REFERENCES "work_orders" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_commands_workOrder_scope_fkey') THEN
        ALTER TABLE "inventory_commands" ADD CONSTRAINT "inventory_commands_workOrder_scope_fkey"
            FOREIGN KEY ("workOrderId", "workOrderFacilityId", "companyId")
            REFERENCES "work_orders" ("id", "facilityId", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_movements_material_line_company_fkey') THEN
        ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_material_line_company_fkey"
            FOREIGN KEY ("workOrderMaterialLineId", "companyId") REFERENCES "work_order_material_lines" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_movements_reversal_company_fkey') THEN
        ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_reversal_company_fkey"
            FOREIGN KEY ("reversalOfMovementId", "companyId") REFERENCES "stock_movements" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'work_order_material_lines_company_fkey') THEN
        ALTER TABLE "work_order_material_lines" ADD CONSTRAINT "work_order_material_lines_company_fkey"
            FOREIGN KEY ("companyId") REFERENCES "companies" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'work_order_material_lines_facility_company_fkey') THEN
        ALTER TABLE "work_order_material_lines" ADD CONSTRAINT "work_order_material_lines_facility_company_fkey"
            FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'work_order_material_lines_work_order_company_fkey') THEN
        ALTER TABLE "work_order_material_lines" ADD CONSTRAINT "work_order_material_lines_work_order_company_fkey"
            FOREIGN KEY ("workOrderId", "companyId") REFERENCES "work_orders" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'work_order_material_lines_item_company_fkey') THEN
        ALTER TABLE "work_order_material_lines" ADD CONSTRAINT "work_order_material_lines_item_company_fkey"
            FOREIGN KEY ("inventoryItemId", "companyId") REFERENCES "inventory_items" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'material_requests_company_fkey') THEN
        ALTER TABLE "material_requests" ADD CONSTRAINT "material_requests_company_fkey"
            FOREIGN KEY ("companyId") REFERENCES "companies" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'material_requests_facility_company_fkey') THEN
        ALTER TABLE "material_requests" ADD CONSTRAINT "material_requests_facility_company_fkey"
            FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'material_requests_requested_by_company_fkey') THEN
        ALTER TABLE "material_requests" ADD CONSTRAINT "material_requests_requested_by_company_fkey"
            FOREIGN KEY ("requestedById", "companyId") REFERENCES "users" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'material_requests_approved_by_company_fkey') THEN
        ALTER TABLE "material_requests" ADD CONSTRAINT "material_requests_approved_by_company_fkey"
            FOREIGN KEY ("approvedById", "companyId") REFERENCES "users" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'material_request_items_company_fkey') THEN
        ALTER TABLE "material_request_items" ADD CONSTRAINT "material_request_items_company_fkey"
            FOREIGN KEY ("companyId") REFERENCES "companies" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'material_request_items_request_company_fkey') THEN
        ALTER TABLE "material_request_items" ADD CONSTRAINT "material_request_items_request_company_fkey"
            FOREIGN KEY ("materialRequestId", "companyId") REFERENCES "material_requests" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'material_request_items_item_company_fkey') THEN
        ALTER TABLE "material_request_items" ADD CONSTRAINT "material_request_items_item_company_fkey"
            FOREIGN KEY ("inventoryItemId", "companyId") REFERENCES "inventory_items" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
END
$$;

ALTER TABLE "purchase_orders" ADD COLUMN IF NOT EXISTS "materialRequestId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "purchase_orders_materialRequestId_companyId_key"
    ON "purchase_orders" ("materialRequestId", "companyId");
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'purchase_orders_materialRequestId_companyId_fkey') THEN
        ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_materialRequestId_companyId_fkey"
            FOREIGN KEY ("materialRequestId", "companyId") REFERENCES "material_requests" ("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;
    END IF;
END
$$;

-- Context is mutually exclusive: mapping, work-order, or ordinary adjustment.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_commands_material_context_check') THEN
        ALTER TABLE "inventory_commands" ADD CONSTRAINT "inventory_commands_material_context_check"
        CHECK (
            ("kind" = 'ASSIGN_FACILITY'
                AND "mappingItemId" IS NOT NULL AND "mappingFacilityId" IS NOT NULL
                AND "workOrderId" IS NULL AND "workOrderFacilityId" IS NULL)
            OR ("kind" IN ('WORK_ORDER_CONSUME', 'WORK_ORDER_RETURN')
                AND "workOrderId" IS NOT NULL AND "workOrderFacilityId" IS NOT NULL
                AND "mappingItemId" IS NULL AND "mappingFacilityId" IS NULL)
            OR ("kind" NOT IN ('ASSIGN_FACILITY', 'WORK_ORDER_CONSUME', 'WORK_ORDER_RETURN')
                AND "mappingItemId" IS NULL AND "mappingFacilityId" IS NULL
                AND "workOrderId" IS NULL AND "workOrderFacilityId" IS NULL)
        ) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_items_decimal_stock_check') THEN
        ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_decimal_stock_check"
        CHECK ("currentStock" >= 0 AND "minimumStock" >= 0
            AND "currentStock" <= 999999999999999.999
            AND "minimumStock" <= 999999999999999.999) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bill_of_materials_decimal_quantity_check') THEN
        ALTER TABLE "bill_of_materials" ADD CONSTRAINT "bill_of_materials_decimal_quantity_check"
        CHECK ("quantity" > 0 AND "quantity" <= 999999999999999.999) NOT VALID;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_movements_decimal_balance_check') THEN
        ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_decimal_balance_check"
        CHECK ("previousStock" >= 0 AND "newStock" >= 0
            AND "previousStock" <= 999999999999999.999
            AND "newStock" <= 999999999999999.999
            AND (("type" = 'ADJUSTMENT' AND "quantity" <> 0)
              OR ("type" <> 'ADJUSTMENT' AND "quantity" > 0))) NOT VALID;
    END IF;
END
$$;

ALTER TABLE "inventory_commands" VALIDATE CONSTRAINT "inventory_commands_material_context_check";
ALTER TABLE "inventory_items" VALIDATE CONSTRAINT "inventory_items_decimal_stock_check";
ALTER TABLE "bill_of_materials" VALIDATE CONSTRAINT "bill_of_materials_decimal_quantity_check";
ALTER TABLE "stock_movements" VALIDATE CONSTRAINT "stock_movements_decimal_balance_check";

CREATE OR REPLACE FUNCTION prevent_inventory_balance_checkpoint_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'inventory balance checkpoints are immutable';
END
$$;
DROP TRIGGER IF EXISTS "inventory_balance_checkpoints_immutable" ON "inventory_balance_checkpoints";
CREATE TRIGGER "inventory_balance_checkpoints_immutable"
BEFORE UPDATE OR DELETE ON "inventory_balance_checkpoints"
FOR EACH ROW EXECUTE FUNCTION prevent_inventory_balance_checkpoint_mutation();

COMMIT;
