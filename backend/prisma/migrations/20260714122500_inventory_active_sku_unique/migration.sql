-- This migration is intentionally transaction-compatible with Prisma's normal
-- `migrate deploy` execution. PostgreSQL cannot run `CREATE INDEX CONCURRENTLY`
-- inside the transaction Prisma opens for each migration. The application is
-- currently pre-sales and this forward-only cutover prefers an atomic unique
-- constraint over a lock-minimising concurrent build. If a legacy interrupted
-- concurrent attempt left an invalid catalog entry, fail explicitly with the
-- operator recovery command below rather than masking the state.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_class index_relation
        JOIN pg_index index_state ON index_state.indexrelid = index_relation.oid
        WHERE index_relation.relname = 'inventory_items_active_facility_part_number_uq'
          AND index_state.indisvalid = false
    ) THEN
        RAISE EXCEPTION 'invalid index inventory_items_active_facility_part_number_uq exists; run DROP INDEX CONCURRENTLY inventory_items_active_facility_part_number_uq before retry';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM pg_class index_relation
        JOIN pg_index index_state ON index_state.indexrelid = index_relation.oid
        WHERE index_relation.relname = 'inventory_items_active_facility_part_number_uq'
          AND index_state.indisvalid = true
    ) THEN
        RAISE EXCEPTION 'valid inventory_items_active_facility_part_number_uq already exists; reconcile migration history before retry';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM "inventory_items"
        WHERE "facilityId" IS NOT NULL
          AND "deletedAt" IS NULL
          AND "partNumber" IS NOT NULL
          AND btrim("partNumber") <> ''
        GROUP BY "companyId", "facilityId", lower(btrim("partNumber"))
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION 'duplicate normalized active inventory part numbers block unique index creation';
    END IF;
END
$$;

CREATE UNIQUE INDEX "inventory_items_active_facility_part_number_uq" ON "inventory_items" ("companyId", "facilityId", lower(btrim("partNumber"))) WHERE "facilityId" IS NOT NULL AND "deletedAt" IS NULL AND "partNumber" IS NOT NULL AND btrim("partNumber") <> '';
