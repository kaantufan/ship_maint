-- DB-09: index the work-order foreign keys that the work-order list/detail
-- queries filter on. PostgreSQL does not index FK columns, and none of the
-- existing indexes on these tables has "workOrderId" as a leading column.
--
-- Locking assumption: plain CREATE INDEX takes a SHARE lock (blocks writes to
-- that table while it builds) and CONCURRENTLY cannot run inside the
-- transaction Prisma wraps migrations in. Production row counts for these
-- three tables are in the dozens, so the lock is held for milliseconds.
-- Re-evaluate (build CONCURRENTLY out-of-band first; this migration is
-- IF NOT EXISTS and would then be a no-op) if the tables grow materially.
--
-- Rollback:
--   DROP INDEX IF EXISTS "work_order_checklists_workOrderId_sortOrder_idx";
--   DROP INDEX IF EXISTS "documents_companyId_workOrderId_idx";
--   DROP INDEX IF EXISTS "stock_movements_companyId_workOrderId_createdAt_idx";

CREATE INDEX IF NOT EXISTS "work_order_checklists_workOrderId_sortOrder_idx"
  ON "work_order_checklists" ("workOrderId", "sortOrder");

CREATE INDEX IF NOT EXISTS "documents_companyId_workOrderId_idx"
  ON "documents" ("companyId", "workOrderId");

CREATE INDEX IF NOT EXISTS "stock_movements_companyId_workOrderId_createdAt_idx"
  ON "stock_movements" ("companyId", "workOrderId", "createdAt");
