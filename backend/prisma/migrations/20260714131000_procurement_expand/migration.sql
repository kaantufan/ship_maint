-- CP3-D expand stage.  All new columns are nullable/shadow columns until the
-- following backfill and contract stages have proved legacy data safe.
BEGIN;

DO $$ BEGIN
  CREATE TYPE "ProcurementCommandType" AS ENUM (
    'MATERIAL_REQUEST_CREATE', 'MATERIAL_REQUEST_SUBMIT', 'MATERIAL_REQUEST_APPROVE',
    'MATERIAL_REQUEST_REJECT', 'MATERIAL_REQUEST_CANCEL',
    'MATERIAL_REQUEST_CONVERT', 'PURCHASE_ORDER_SUBMIT',
    'PURCHASE_ORDER_APPROVE', 'PURCHASE_ORDER_REJECT',
    'PURCHASE_ORDER_SEND', 'PURCHASE_ORDER_CANCEL',
    'PURCHASE_RECEIPT_CREATE'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ProcurementCommandStatus" AS ENUM ('PENDING', 'COMPLETED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "ProcurementAuditAction" AS ENUM (
    'CREATE', 'SUBMIT', 'APPROVE', 'REJECT', 'CANCEL', 'CONVERT',
    'SEND', 'RECEIVE', 'MAP_INVENTORY'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "InventoryDisposition" AS ENUM ('UNRESOLVED', 'STOCK', 'NON_STOCK');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "NotificationOutboxChannel" AS ENUM ('IN_APP', 'EMAIL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE "NotificationOutboxStatus" AS ENUM ('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'DEAD_LETTER');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "material_requests"
  ADD COLUMN IF NOT EXISTS "submittedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "convertedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "convertedById" TEXT;

ALTER TABLE "purchase_orders"
  ADD COLUMN IF NOT EXISTS "createdById" TEXT,
  ADD COLUMN IF NOT EXISTS "createdByNameSnapshot" TEXT,
  ADD COLUMN IF NOT EXISTS "submittedById" TEXT,
  ADD COLUMN IF NOT EXISTS "submittedByNameSnapshot" TEXT,
  ADD COLUMN IF NOT EXISTS "approvedById" TEXT,
  ADD COLUMN IF NOT EXISTS "approvedByNameSnapshot" TEXT,
  ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1;

CREATE UNIQUE INDEX IF NOT EXISTS "purchase_orders_id_companyId_key"
  ON "purchase_orders" ("id", "companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "users_id_companyId_key"
  ON "users" ("id", "companyId");

ALTER TABLE "purchase_order_items"
  ADD COLUMN IF NOT EXISTS "companyId" TEXT,
  ADD COLUMN IF NOT EXISTS "facilityId" TEXT,
  ADD COLUMN IF NOT EXISTS "quantityDecimal" NUMERIC(18,3),
  ADD COLUMN IF NOT EXISTS "unitPriceDecimal" NUMERIC(19,4),
  ADD COLUMN IF NOT EXISTS "totalPriceDecimal" NUMERIC(19,4),
  ADD COLUMN IF NOT EXISTS "receivedQuantityDecimal" NUMERIC(18,3),
  ADD COLUMN IF NOT EXISTS "inventoryItemId" TEXT,
  ADD COLUMN IF NOT EXISTS "inventoryDisposition" "InventoryDisposition" NOT NULL DEFAULT 'UNRESOLVED',
  ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS "procurement_commands" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "facilityId" TEXT NOT NULL,
  "materialRequestId" TEXT,
  "purchaseOrderId" TEXT,
  "purchaseReceiptId" TEXT,
  "commandType" "ProcurementCommandType" NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "payloadHash" TEXT NOT NULL,
  "status" "ProcurementCommandStatus" NOT NULL DEFAULT 'PENDING',
  "result" JSONB,
  "errorCode" TEXT,
  "actorId" TEXT,
  "actorNameSnapshot" TEXT NOT NULL,
  "actorRoleSnapshot" "UserRole" NOT NULL,
  "expectedVersion" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "procurement_commands_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "procurement_audits" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "facilityId" TEXT NOT NULL,
  "materialRequestId" TEXT,
  "purchaseOrderId" TEXT,
  "action" "ProcurementAuditAction" NOT NULL,
  "fromState" TEXT,
  "toState" TEXT,
  "reason" TEXT,
  "metadata" JSONB,
  "actorId" TEXT,
  "actorNameSnapshot" TEXT NOT NULL,
  "actorRoleSnapshot" "UserRole" NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "procurement_audits_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "notification_outbox" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "facilityId" TEXT,
  "domainEventId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "recipientId" TEXT,
  "recipientNameSnapshot" TEXT NOT NULL,
  "recipientEmailSnapshot" TEXT,
  "channel" "NotificationOutboxChannel" NOT NULL,
  "actionUrl" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "payload" JSONB,
  "status" "NotificationOutboxStatus" NOT NULL DEFAULT 'PENDING',
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lockExpiresAt" TIMESTAMP(3),
  "processedAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notification_outbox_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "purchase_receipts" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "facilityId" TEXT NOT NULL,
  "purchaseOrderId" TEXT NOT NULL,
  "procurementCommandId" TEXT NOT NULL,
  "receivedById" TEXT,
  "receivedByNameSnapshot" TEXT NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "purchase_receipts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "purchase_receipt_lines" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "facilityId" TEXT NOT NULL,
  "purchaseReceiptId" TEXT NOT NULL,
  "purchaseOrderItemId" TEXT NOT NULL,
  "quantity" NUMERIC(18,3) NOT NULL,
  "itemNameSnapshot" TEXT NOT NULL,
  "unitSnapshot" TEXT NOT NULL,
  "inventoryDisposition" "InventoryDisposition" NOT NULL,
  "inventoryItemId" TEXT,
  "stockMovementId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "purchase_receipt_lines_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "stock_movements"
  ADD COLUMN IF NOT EXISTS "procurementCommandId" TEXT;

COMMIT;
