-- CP2 inventory scope/idempotency expansion.
-- This stage is deliberately nullable and contains no data backfill.

BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'InventoryCommandKind') THEN
        CREATE TYPE "InventoryCommandKind" AS ENUM ('RESTOCK', 'REMOVE', 'COUNT_CORRECTION');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'InventoryCommandStatus') THEN
        CREATE TYPE "InventoryCommandStatus" AS ENUM ('PENDING', 'COMPLETED');
    END IF;
END
$$;

CREATE TABLE IF NOT EXISTS "inventory_commands" (
    "id" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "kind" "InventoryCommandKind" NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "status" "InventoryCommandStatus" NOT NULL DEFAULT 'PENDING',
    "result" JSONB,
    "actorId" TEXT,
    "actorNameSnapshot" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "companyId" TEXT NOT NULL,
    CONSTRAINT "inventory_commands_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "inventory_items"
    ADD COLUMN IF NOT EXISTS "facilityId" TEXT;

ALTER TABLE "stock_movements"
    ADD COLUMN IF NOT EXISTS "facilityId" TEXT,
    ADD COLUMN IF NOT EXISTS "inventoryCommandId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "inventory_commands_id_companyId_key"
    ON "inventory_commands" ("id", "companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "inventory_commands_companyId_idempotencyKey_key"
    ON "inventory_commands" ("companyId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "inventory_commands_companyId_createdAt_idx"
    ON "inventory_commands" ("companyId", "createdAt");
CREATE INDEX IF NOT EXISTS "inventory_items_companyId_facilityId_deletedAt_idx"
    ON "inventory_items" ("companyId", "facilityId", "deletedAt");
CREATE INDEX IF NOT EXISTS "stock_movements_companyId_facilityId_createdAt_idx"
    ON "stock_movements" ("companyId", "facilityId", "createdAt");
CREATE INDEX IF NOT EXISTS "stock_movements_inventoryCommandId_idx"
    ON "stock_movements" ("inventoryCommandId");

-- Replace the legacy single-column cascading inventory/BOM references with
-- same-tenant restrictive references. Rows are not rewritten.
ALTER TABLE "stock_movements"
    DROP CONSTRAINT IF EXISTS "stock_movements_inventoryItemId_fkey";
ALTER TABLE "bill_of_materials"
    DROP CONSTRAINT IF EXISTS "bill_of_materials_partId_fkey";
ALTER TABLE "bill_of_materials"
    DROP CONSTRAINT IF EXISTS "bill_of_materials_inventoryItemId_fkey";
ALTER TABLE "stock_movements"
    DROP CONSTRAINT IF EXISTS "stock_movements_companyId_fkey";
ALTER TABLE "bill_of_materials"
    DROP CONSTRAINT IF EXISTS "bill_of_materials_companyId_fkey";
ALTER TABLE "stock_movements"
    DROP CONSTRAINT IF EXISTS "stock_movements_workOrderId_fkey";
ALTER TABLE "stock_movements"
    DROP CONSTRAINT IF EXISTS "stock_movements_maintenanceRecordId_fkey";
ALTER TABLE "stock_movements"
    DROP CONSTRAINT IF EXISTS "stock_movements_performedById_fkey";

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_items_facilityId_companyId_fkey') THEN
        ALTER TABLE "inventory_items"
            ADD CONSTRAINT "inventory_items_facilityId_companyId_fkey"
            FOREIGN KEY ("facilityId", "companyId")
            REFERENCES "facilities" ("id", "companyId")
            ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_movements_inventoryItemId_companyId_fkey') THEN
        ALTER TABLE "stock_movements"
            ADD CONSTRAINT "stock_movements_inventoryItemId_companyId_fkey"
            FOREIGN KEY ("inventoryItemId", "companyId")
            REFERENCES "inventory_items" ("id", "companyId")
            ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_movements_facilityId_companyId_fkey') THEN
        ALTER TABLE "stock_movements"
            ADD CONSTRAINT "stock_movements_facilityId_companyId_fkey"
            FOREIGN KEY ("facilityId", "companyId")
            REFERENCES "facilities" ("id", "companyId")
            ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_movements_inventoryCommandId_companyId_fkey') THEN
        ALTER TABLE "stock_movements"
            ADD CONSTRAINT "stock_movements_inventoryCommandId_companyId_fkey"
            FOREIGN KEY ("inventoryCommandId", "companyId")
            REFERENCES "inventory_commands" ("id", "companyId")
            ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bill_of_materials_partId_companyId_fkey') THEN
        ALTER TABLE "bill_of_materials"
            ADD CONSTRAINT "bill_of_materials_partId_companyId_fkey"
            FOREIGN KEY ("partId", "companyId")
            REFERENCES "parts" ("id", "companyId")
            ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bill_of_materials_inventoryItemId_companyId_fkey') THEN
        ALTER TABLE "bill_of_materials"
            ADD CONSTRAINT "bill_of_materials_inventoryItemId_companyId_fkey"
            FOREIGN KEY ("inventoryItemId", "companyId")
            REFERENCES "inventory_items" ("id", "companyId")
            ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_commands_companyId_fkey') THEN
        ALTER TABLE "inventory_commands"
            ADD CONSTRAINT "inventory_commands_companyId_fkey"
            FOREIGN KEY ("companyId") REFERENCES "companies" ("id")
            ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_commands_actorId_fkey') THEN
        ALTER TABLE "inventory_commands"
            ADD CONSTRAINT "inventory_commands_actorId_fkey"
            FOREIGN KEY ("actorId") REFERENCES "users" ("id")
            ON DELETE SET NULL ON UPDATE NO ACTION NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_movements_workOrderId_fkey') THEN
        ALTER TABLE "stock_movements"
            ADD CONSTRAINT "stock_movements_workOrderId_fkey"
            FOREIGN KEY ("workOrderId") REFERENCES "work_orders" ("id")
            ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_movements_maintenanceRecordId_fkey') THEN
        ALTER TABLE "stock_movements"
            ADD CONSTRAINT "stock_movements_maintenanceRecordId_fkey"
            FOREIGN KEY ("maintenanceRecordId") REFERENCES "maintenance_records" ("id")
            ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_movements_performedById_fkey') THEN
        ALTER TABLE "stock_movements"
            ADD CONSTRAINT "stock_movements_performedById_fkey"
            FOREIGN KEY ("performedById") REFERENCES "users" ("id")
            ON DELETE SET NULL ON UPDATE NO ACTION NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_movements_companyId_fkey') THEN
        ALTER TABLE "stock_movements"
            ADD CONSTRAINT "stock_movements_companyId_fkey"
            FOREIGN KEY ("companyId") REFERENCES "companies" ("id")
            ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bill_of_materials_companyId_fkey') THEN
        ALTER TABLE "bill_of_materials"
            ADD CONSTRAINT "bill_of_materials_companyId_fkey"
            FOREIGN KEY ("companyId") REFERENCES "companies" ("id")
            ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'inventory_command_movement_quantity_check') THEN
        ALTER TABLE "stock_movements"
            ADD CONSTRAINT "inventory_command_movement_quantity_check"
            CHECK (
                "inventoryCommandId" IS NULL OR
                (("type" = 'ADJUSTMENT' AND "quantity" <> 0) OR
                 ("type" IN ('IN', 'OUT') AND "quantity" > 0))
            ) NOT VALID;
    END IF;
END
$$;

COMMIT;
