-- CP3-E notification event contract and durable notification delivery keys.
-- This migration is intentionally after the CP3-D procurement contract stage:
-- the new enum values are not referenced by an earlier migration transaction.
BEGIN;

ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'MATERIAL_REQUEST_CONVERTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PURCHASE_ORDER_PARTIALLY_RECEIVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PURCHASE_ORDER_RECEIVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PURCHASE_ORDER_CANCELLED';

ALTER TABLE "notifications"
  ADD COLUMN IF NOT EXISTS "outboxId" TEXT;

ALTER TABLE "notification_outbox"
  ADD COLUMN IF NOT EXISTS "lockToken" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "notifications_company_outbox_key"
  ON "notifications" ("companyId", "outboxId");

CREATE INDEX IF NOT EXISTS "notification_outbox_company_status_available_idx"
  ON "notification_outbox" ("companyId", "status", "availableAt", "createdAt");

COMMIT;
