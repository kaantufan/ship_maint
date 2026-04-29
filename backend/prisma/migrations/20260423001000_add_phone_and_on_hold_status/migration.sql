-- B-11 + Schema repair: User.phone + WorkOrderStatus.ON_HOLD + PurchaseOrderStatus enum + purchase_order_items
-- Required by:
--   * whatsappService.handleRejectWorkOrder() (status → ON_HOLD)
--   * WhatsApp notification dispatcher (needs user phone)
--   * purchaseOrderService.ts (PurchaseOrderStatus enum + line items)
--
-- Note: PurchaseOrder model existed but its enum + line items table were missing
-- (Kimi K2.5 truncation damage — see NERYTH_V7_UPDATED_PLAN.md). This migration repairs.

-- ============================================
-- 1) WorkOrderStatus: add ON_HOLD value
-- ============================================
-- ALTER TYPE ... ADD VALUE requires its own transaction in some PG versions.
-- IF NOT EXISTS guards against re-run.
ALTER TYPE "WorkOrderStatus" ADD VALUE IF NOT EXISTS 'ON_HOLD' BEFORE 'COMPLETED';

-- ============================================
-- 2) PurchaseOrderStatus enum (yeni — Kimi truncation onarımı)
-- ============================================
DO $$ BEGIN
  CREATE TYPE "PurchaseOrderStatus" AS ENUM (
    'DRAFT',
    'PENDING_APPROVAL',
    'APPROVED',
    'SENT',
    'PARTIALLY_RECEIVED',
    'RECEIVED',
    'CANCELLED'
  );
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- ============================================
-- 3) purchase_order_items tablosu (yeni — Kimi truncation onarımı)
-- ============================================
CREATE TABLE IF NOT EXISTS "purchase_order_items" (
  "id"              TEXT NOT NULL,
  "purchaseOrderId" TEXT NOT NULL,
  "partId"          TEXT,
  "description"     TEXT NOT NULL,
  "quantity"        INTEGER NOT NULL,
  "unitPrice"       DOUBLE PRECISION NOT NULL,
  "totalPrice"      DOUBLE PRECISION,
  "receivedQty"     INTEGER NOT NULL DEFAULT 0,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"       TIMESTAMP(3) NOT NULL,

  CONSTRAINT "purchase_order_items_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "purchase_order_items_purchaseOrderId_idx"
  ON "purchase_order_items"("purchaseOrderId");
CREATE INDEX IF NOT EXISTS "purchase_order_items_partId_idx"
  ON "purchase_order_items"("partId");

-- Foreign keys (CASCADE delete with parent PO)
ALTER TABLE "purchase_order_items"
  ADD CONSTRAINT "purchase_order_items_purchaseOrderId_fkey"
  FOREIGN KEY ("purchaseOrderId") REFERENCES "purchase_orders"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "purchase_order_items"
  ADD CONSTRAINT "purchase_order_items_partId_fkey"
  FOREIGN KEY ("partId") REFERENCES "parts"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- ============================================
-- 4) User.phone + verification kolonları
-- ============================================
ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "phone" TEXT,
  ADD COLUMN IF NOT EXISTS "phoneVerified" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "phoneVerificationCode" TEXT,
  ADD COLUMN IF NOT EXISTS "phoneVerificationExpires" TIMESTAMP(3);

-- Partial index — WhatsApp lookup performansı için sadece dolu phone'lara index
CREATE INDEX IF NOT EXISTS "users_phone_idx" ON "users"("phone") WHERE "phone" IS NOT NULL;
