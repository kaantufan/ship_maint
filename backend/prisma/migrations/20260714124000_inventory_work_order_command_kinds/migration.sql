-- CP3-A enum stage.  Keep this migration outside a transaction so PostgreSQL
-- commits the values before the transactional decimal cutover references them.
ALTER TYPE "InventoryCommandKind" ADD VALUE IF NOT EXISTS 'WORK_ORDER_CONSUME';
ALTER TYPE "InventoryCommandKind" ADD VALUE IF NOT EXISTS 'WORK_ORDER_RETURN';

-- Notification values are staged here for the CP3 request workflow as well.
-- No table or row is touched by this migration.
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'MATERIAL_REQUEST_SUBMITTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'MATERIAL_REQUEST_APPROVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'MATERIAL_REQUEST_REJECTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PURCHASE_ORDER_APPROVAL_REQUIRED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PURCHASE_ORDER_APPROVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PURCHASE_ORDER_REJECTED';
