-- DataSource enum -> MANUAL-only (donanimsiz yazilim ilkesi)
-- Tam korumali: enum/tablo yoksa no-op. PG'de enum DEGERI silinemez -> type-swap deseni.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'DataSource') THEN
    RAISE NOTICE 'DataSource enum yok, atlandi'; RETURN;
  END IF;
  -- 1) Mevcut API/MQTT satirlarini MANUAL'a migrate et (::text karsilastirmasi: eksik label'da parse hatasi vermez)
  IF to_regclass('"sensor_readings"') IS NOT NULL THEN
    UPDATE "sensor_readings" SET "source" = 'MANUAL' WHERE "source"::text <> 'MANUAL';
  END IF;
  -- 2) Enum'u yeniden kur
  IF EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'DataSource' AND e.enumlabel <> 'MANUAL') THEN
    CREATE TYPE "DataSource_new" AS ENUM ('MANUAL');
    IF to_regclass('"sensor_readings"') IS NOT NULL THEN
      ALTER TABLE "sensor_readings" ALTER COLUMN "source" DROP DEFAULT;
      ALTER TABLE "sensor_readings" ALTER COLUMN "source" TYPE "DataSource_new" USING ("source"::text::"DataSource_new");
      ALTER TABLE "sensor_readings" ALTER COLUMN "source" SET DEFAULT 'MANUAL';
    END IF;
    DROP TYPE "DataSource";
    ALTER TYPE "DataSource_new" RENAME TO "DataSource";
  END IF;
END $$;
