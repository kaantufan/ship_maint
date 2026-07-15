BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = '"facilities"'::regclass AND attname = 'slaEnabled' AND NOT attisdropped
  ) THEN
    ALTER TABLE "facilities" ADD COLUMN "slaEnabled" BOOLEAN NOT NULL DEFAULT false;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = '"sla_configs"'::regclass AND attname = 'legacySourceConfigId' AND NOT attisdropped
  ) THEN
    ALTER TABLE "sla_configs" ADD COLUMN "legacySourceConfigId" TEXT;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid = '"work_order_sla"'::regclass AND attname = 'facilityId' AND NOT attisdropped
  ) THEN
    ALTER TABLE "work_order_sla" ADD COLUMN "facilityId" TEXT;
  END IF;
END $$;

-- Corrupt non-null facility references or cross-tenant ownership must be repaired explicitly.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "sla_configs" sc
    LEFT JOIN "facilities" f ON f."id" = sc."facilityId" AND f."companyId" = sc."companyId"
    WHERE sc."facilityId" IS NOT NULL AND f."id" IS NULL
  ) THEN RAISE EXCEPTION 'SLA_CONFIG_FACILITY_SCOPE_CORRUPTION'; END IF;

  IF EXISTS (
    SELECT 1 FROM "work_order_sla" ws
    LEFT JOIN "work_orders" wo ON wo."id" = ws."workOrderId" AND wo."companyId" = ws."companyId"
    LEFT JOIN "sla_configs" sc ON sc."id" = ws."slaConfigId" AND sc."companyId" = ws."companyId"
    WHERE wo."id" IS NULL OR sc."id" IS NULL OR wo."facilityId" IS NULL
  ) THEN RAISE EXCEPTION 'SLA_TRACKING_PARENT_SCOPE_CORRUPTION'; END IF;

  IF EXISTS (
    SELECT 1
    FROM "work_order_sla" ws
    JOIN "work_orders" wo
      ON wo."id" = ws."workOrderId" AND wo."companyId" = ws."companyId"
    JOIN "sla_configs" sc
      ON sc."id" = ws."slaConfigId" AND sc."companyId" = ws."companyId"
    WHERE sc."facilityId" IS NOT NULL AND sc."facilityId" <> wo."facilityId"
  ) THEN RAISE EXCEPTION 'SLA_TRACKING_PARENT_SCOPE_CORRUPTION'; END IF;

  IF EXISTS (
    SELECT 1
    FROM "sla_configs"
    WHERE "facilityId" IS NOT NULL AND "isActive" = true
    GROUP BY "companyId", "facilityId"
    HAVING COUNT(*) > 1
  ) THEN RAISE EXCEPTION 'SLA_ACTIVE_CONFIG_COLLISION'; END IF;

  IF EXISTS (
    WITH projected AS (
      SELECT sc."companyId", wo."facilityId", COUNT(DISTINCT sc."id")::int AS clone_count
      FROM "work_order_sla" ws
      JOIN "sla_configs" sc ON sc."id" = ws."slaConfigId" AND sc."companyId" = ws."companyId"
      JOIN "work_orders" wo ON wo."id" = ws."workOrderId" AND wo."companyId" = ws."companyId"
      WHERE sc."facilityId" IS NULL AND sc."isActive" = true
      GROUP BY sc."companyId", wo."facilityId"
    ), existing AS (
      SELECT "companyId", "facilityId", COUNT(*)::int AS active_count
      FROM "sla_configs"
      WHERE "facilityId" IS NOT NULL AND "isActive" = true
      GROUP BY "companyId", "facilityId"
    )
    SELECT 1 FROM projected p
    LEFT JOIN existing e USING ("companyId", "facilityId")
    WHERE p.clone_count + COALESCE(e.active_count, 0) > 1
  ) THEN RAISE EXCEPTION 'SLA_ACTIVE_CONFIG_COLLISION'; END IF;

END $$;

-- `CREATE INDEX IF NOT EXISTS` is not enough for the migration contract: use
-- pg_catalog checks so a rerun never emits a duplicate DDL operation.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.relname = 'sla_configs_active_facility_unique' AND c.relkind = 'i') THEN
    CREATE UNIQUE INDEX "sla_configs_active_facility_unique"
      ON "sla_configs" ("companyId", "facilityId")
      WHERE "facilityId" IS NOT NULL AND "isActive" = true;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.relname = 'sla_configs_legacy_source_facility_unique' AND c.relkind = 'i') THEN
    CREATE UNIQUE INDEX "sla_configs_legacy_source_facility_unique"
      ON "sla_configs" ("legacySourceConfigId", "facilityId")
      WHERE "legacySourceConfigId" IS NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.relname = 'sla_configs_id_companyId_key' AND c.relkind = 'i') THEN
    CREATE UNIQUE INDEX "sla_configs_id_companyId_key" ON "sla_configs" ("id", "companyId");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.relname = 'sla_configs_id_facilityId_companyId_key' AND c.relkind = 'i') THEN
    CREATE UNIQUE INDEX "sla_configs_id_facilityId_companyId_key" ON "sla_configs" ("id", "facilityId", "companyId");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.relname = 'work_orders_id_facilityId_companyId_key' AND c.relkind = 'i') THEN
    CREATE UNIQUE INDEX "work_orders_id_facilityId_companyId_key" ON "work_orders" ("id", "facilityId", "companyId");
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.relname = 'work_order_sla_workOrderId_facilityId_companyId_key' AND c.relkind = 'i') THEN
    CREATE UNIQUE INDEX "work_order_sla_workOrderId_facilityId_companyId_key"
      ON "work_order_sla" ("workOrderId", "facilityId", "companyId");
  END IF;
END $$;

-- Clone each used legacy config once per linked work-order facility. IDs are deterministic for retry safety.
INSERT INTO "sla_configs" (
  "id", "name", "responseTimeMin", "resolutionTimeMin", "escalation1Pct",
  "escalation2Pct", "escalation3Pct", "isActive", "createdAt", "updatedAt",
  "facilityId", "companyId", "legacySourceConfigId"
)
SELECT DISTINCT
  substr(md5(sc."id" || ':' || wo."facilityId"), 1, 8) || '-' ||
  substr(md5(sc."id" || ':' || wo."facilityId"), 9, 4) || '-4' ||
  substr(md5(sc."id" || ':' || wo."facilityId"), 14, 3) || '-8' ||
  substr(md5(sc."id" || ':' || wo."facilityId"), 18, 3) || '-' ||
  substr(md5(sc."id" || ':' || wo."facilityId"), 21, 12),
  sc."name", sc."responseTimeMin", sc."resolutionTimeMin", sc."escalation1Pct",
  sc."escalation2Pct", sc."escalation3Pct", sc."isActive", sc."createdAt", CURRENT_TIMESTAMP,
  wo."facilityId", sc."companyId", sc."id"
FROM "work_order_sla" ws
JOIN "sla_configs" sc ON sc."id" = ws."slaConfigId" AND sc."companyId" = ws."companyId"
JOIN "work_orders" wo ON wo."id" = ws."workOrderId" AND wo."companyId" = ws."companyId"
WHERE sc."facilityId" IS NULL
ON CONFLICT ("legacySourceConfigId", "facilityId") WHERE "legacySourceConfigId" IS NOT NULL DO NOTHING;

UPDATE "work_order_sla" ws
SET "slaConfigId" = clone."id"
FROM "work_orders" wo, "sla_configs" source, "sla_configs" clone
WHERE wo."id" = ws."workOrderId"
  AND wo."companyId" = ws."companyId"
  AND source."id" = ws."slaConfigId"
  AND source."companyId" = ws."companyId"
  AND source."facilityId" IS NULL
  AND clone."legacySourceConfigId" = source."id"
  AND clone."facilityId" = wo."facilityId"
  AND clone."companyId" = ws."companyId";

UPDATE "work_order_sla" ws
SET "facilityId" = wo."facilityId"
FROM "work_orders" wo
WHERE wo."id" = ws."workOrderId" AND wo."companyId" = ws."companyId";

INSERT INTO "activity_logs" ("id", "action", "entityType", "entityId", "description", "metadata", "companyId")
SELECT
  substr(md5('sla-migration:' || c."id"), 1, 8) || '-' || substr(md5('sla-migration:' || c."id"), 9, 4) ||
  '-4' || substr(md5('sla-migration:' || c."id"), 14, 3) || '-8' ||
  substr(md5('sla-migration:' || c."id"), 18, 3) || '-' || substr(md5('sla-migration:' || c."id"), 21, 12),
  'CREATE'::"LogAction", 'SLAConfig', c."id", 'Cloned legacy SLA config for facility scope',
  jsonb_build_object('legacySourceConfigId', c."legacySourceConfigId", 'facilityId', c."facilityId"), c."companyId"
FROM "sla_configs" c
WHERE c."legacySourceConfigId" IS NOT NULL
ON CONFLICT ("id") DO NOTHING;

DO $$ BEGIN
  ALTER TABLE "work_order_sla" ALTER COLUMN "facilityId" SET NOT NULL;
EXCEPTION WHEN others THEN RAISE; END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = '"work_order_sla"'::regclass AND conname = 'work_order_sla_workOrderId_fkey') THEN
    ALTER TABLE "work_order_sla" DROP CONSTRAINT "work_order_sla_workOrderId_fkey";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = '"work_order_sla"'::regclass AND conname = 'work_order_sla_slaConfigId_fkey') THEN
    ALTER TABLE "work_order_sla" DROP CONSTRAINT "work_order_sla_slaConfigId_fkey";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid = '"sla_configs"'::regclass AND conname = 'sla_configs_legacySourceConfigId_companyId_fkey') THEN
    ALTER TABLE "sla_configs" DROP CONSTRAINT "sla_configs_legacySourceConfigId_companyId_fkey";
  END IF;
END $$;

-- PostgreSQL does not support `ADD CONSTRAINT IF NOT EXISTS`.  Keep the
-- migration rerunnable by consulting pg_catalog before every add/validate.
-- The guards are intentionally name-scoped: an existing constraint with a
-- different definition is not silently accepted.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'sla_configs_facility_scope_fkey'
      AND conrelid = '"sla_configs"'::regclass
  ) THEN
    ALTER TABLE "sla_configs" ADD CONSTRAINT "sla_configs_facility_scope_fkey"
      FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities"("id", "companyId") ON DELETE RESTRICT NOT VALID;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'sla_configs_legacy_source_scope_fkey'
      AND conrelid = '"sla_configs"'::regclass
  ) THEN
    ALTER TABLE "sla_configs" ADD CONSTRAINT "sla_configs_legacy_source_scope_fkey"
      FOREIGN KEY ("legacySourceConfigId", "companyId") REFERENCES "sla_configs"("id", "companyId") ON DELETE RESTRICT NOT VALID;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'work_order_sla_facility_scope_fkey'
      AND conrelid = '"work_order_sla"'::regclass
  ) THEN
    ALTER TABLE "work_order_sla" ADD CONSTRAINT "work_order_sla_facility_scope_fkey"
      FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities"("id", "companyId") ON DELETE RESTRICT NOT VALID;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'work_order_sla_work_order_scope_fkey'
      AND conrelid = '"work_order_sla"'::regclass
  ) THEN
    ALTER TABLE "work_order_sla" ADD CONSTRAINT "work_order_sla_work_order_scope_fkey"
      FOREIGN KEY ("workOrderId", "facilityId", "companyId") REFERENCES "work_orders"("id", "facilityId", "companyId") ON DELETE CASCADE NOT VALID;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conname = 'work_order_sla_config_scope_fkey'
      AND conrelid = '"work_order_sla"'::regclass
  ) THEN
    ALTER TABLE "work_order_sla" ADD CONSTRAINT "work_order_sla_config_scope_fkey"
      FOREIGN KEY ("slaConfigId", "facilityId", "companyId") REFERENCES "sla_configs"("id", "facilityId", "companyId") ON DELETE RESTRICT NOT VALID;
  END IF;
END $$;

DO $$
DECLARE
  constraint_record RECORD;
BEGIN
  FOR constraint_record IN
    SELECT * FROM (VALUES
      ('sla_configs', 'sla_configs_facility_scope_fkey'),
      ('sla_configs', 'sla_configs_legacy_source_scope_fkey'),
      ('work_order_sla', 'work_order_sla_facility_scope_fkey'),
      ('work_order_sla', 'work_order_sla_work_order_scope_fkey'),
      ('work_order_sla', 'work_order_sla_config_scope_fkey')
    ) AS requested(table_name, constraint_name)
  LOOP
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_class r ON r.oid = c.conrelid
      WHERE r.relname = constraint_record.table_name
        AND c.conname = constraint_record.constraint_name
        AND NOT c.convalidated
    ) THEN
      EXECUTE format(
        'ALTER TABLE %I VALIDATE CONSTRAINT %I',
        constraint_record.table_name,
        constraint_record.constraint_name
      );
    END IF;
  END LOOP;
END $$;

COMMIT;
