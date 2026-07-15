-- CP3 draft PO command boundary.
-- PostgreSQL enum values are intentionally staged in an independent
-- migration: the following transactional application code can then safely
-- persist idempotent draft create/update commands.
ALTER TYPE "ProcurementCommandType" ADD VALUE IF NOT EXISTS 'PURCHASE_ORDER_CREATE';
ALTER TYPE "ProcurementCommandType" ADD VALUE IF NOT EXISTS 'PURCHASE_ORDER_UPDATE';
ALTER TYPE "ProcurementAuditAction" ADD VALUE IF NOT EXISTS 'UPDATE';
