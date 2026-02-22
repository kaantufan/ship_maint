-- AlterTable: Add substitute part fields to parts table
ALTER TABLE "parts" ADD COLUMN IF NOT EXISTS "substitutePartNumber" TEXT;
ALTER TABLE "parts" ADD COLUMN IF NOT EXISTS "substitutePartNote" TEXT;

-- AlterTable: Add wait reason fields to work_orders table
DO $$ BEGIN
  IF to_regclass('public.work_orders') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE "work_orders" ADD COLUMN IF NOT EXISTS "waitReasonCode" TEXT';
    EXECUTE 'ALTER TABLE "work_orders" ADD COLUMN IF NOT EXISTS "waitReasonNote" TEXT';
    EXECUTE 'ALTER TABLE "work_orders" ADD COLUMN IF NOT EXISTS "waitingSince" TIMESTAMP(3)';
  END IF;
END $$;
