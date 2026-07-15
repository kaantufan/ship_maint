-- CP3-D stage 1: introduce the rejected PO state before any application code
-- emits it.  Keep this migration independent because PostgreSQL enum values
-- become usable by subsequent migration transactions only after commit.
ALTER TYPE "PurchaseOrderStatus" ADD VALUE IF NOT EXISTS 'REJECTED';
