-- AlterTable: Add substitute part fields to parts table
ALTER TABLE "parts" ADD COLUMN "substitutePartNumber" TEXT;
ALTER TABLE "parts" ADD COLUMN "substitutePartNote" TEXT;

-- AlterTable: Add wait reason fields to work_orders table
ALTER TABLE "work_orders" ADD COLUMN "waitReasonCode" TEXT;
ALTER TABLE "work_orders" ADD COLUMN "waitReasonNote" TEXT;
ALTER TABLE "work_orders" ADD COLUMN "waitingSince" TIMESTAMP(3);
