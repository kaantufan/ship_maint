/*
  Warnings:

  - The values [IN_PROGRESS,COMPLETED] on the enum `MaintenanceStatus` will be removed. If these variants are still used in the database, this will fail.
  - The values [COMPANY_ADMIN,CHIEF_ENGINEER,ENGINEER,TECHNICAL_SUPERINTENDENT,AUDITOR] on the enum `UserRole` will be removed. If these variants are still used in the database, this will fail.
  - You are about to drop the column `licenseKey` on the `companies` table. All the data in the column will be lost.
  - You are about to drop the column `equipmentId` on the `maintenance_records` table. All the data in the column will be lost.
  - You are about to drop the column `localVersion` on the `maintenance_records` table. All the data in the column will be lost.
  - You are about to drop the column `runningHours` on the `maintenance_records` table. All the data in the column will be lost.
  - You are about to drop the column `scheduleId` on the `maintenance_records` table. All the data in the column will be lost.
  - You are about to drop the column `syncStatus` on the `maintenance_records` table. All the data in the column will be lost.
  - You are about to drop the column `syncedAt` on the `maintenance_records` table. All the data in the column will be lost.
  - You are about to drop the `equipment` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `maintenance_schedules` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `user_vessel_access` table. If the table is not empty, all the data it contains will be lost.
  - Added the required column `partId` to the `maintenance_records` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "PersonnelRank" AS ENUM ('CHIEF_ENGINEER', 'SECOND_ENGINEER', 'THIRD_ENGINEER', 'ETO', 'JUNIOR_ENGINEER');

-- CreateEnum
CREATE TYPE "CriticalLevel" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "LogAction" AS ENUM ('CREATE', 'UPDATE', 'DELETE', 'LOGIN', 'LOGOUT', 'APPROVE', 'REJECT', 'UPLOAD', 'DOWNLOAD');

-- AlterEnum
BEGIN;
CREATE TYPE "MaintenanceStatus_new" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
ALTER TABLE "maintenance_records" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "maintenance_records" ALTER COLUMN "status" TYPE "MaintenanceStatus_new" USING ("status"::text::"MaintenanceStatus_new");
ALTER TYPE "MaintenanceStatus" RENAME TO "MaintenanceStatus_old";
ALTER TYPE "MaintenanceStatus_new" RENAME TO "MaintenanceStatus";
DROP TYPE "MaintenanceStatus_old";
ALTER TABLE "maintenance_records" ALTER COLUMN "status" SET DEFAULT 'PENDING';
COMMIT;

-- AlterEnum
BEGIN;
CREATE TYPE "UserRole_new" AS ENUM ('SYSTEM_ADMIN', 'PERSONNEL');
ALTER TABLE "users" ALTER COLUMN "role" TYPE "UserRole_new" USING ("role"::text::"UserRole_new");
ALTER TYPE "UserRole" RENAME TO "UserRole_old";
ALTER TYPE "UserRole_new" RENAME TO "UserRole";
DROP TYPE "UserRole_old";
COMMIT;

-- DropForeignKey
ALTER TABLE "equipment" DROP CONSTRAINT "equipment_vesselId_fkey";

-- DropForeignKey
ALTER TABLE "maintenance_records" DROP CONSTRAINT "maintenance_records_equipmentId_fkey";

-- DropForeignKey
ALTER TABLE "maintenance_records" DROP CONSTRAINT "maintenance_records_scheduleId_fkey";

-- DropForeignKey
ALTER TABLE "maintenance_schedules" DROP CONSTRAINT "maintenance_schedules_equipmentId_fkey";

-- DropForeignKey
ALTER TABLE "user_vessel_access" DROP CONSTRAINT "user_vessel_access_userId_fkey";

-- DropForeignKey
ALTER TABLE "user_vessel_access" DROP CONSTRAINT "user_vessel_access_vesselId_fkey";

-- DropIndex
DROP INDEX "companies_licenseKey_key";

-- AlterTable
ALTER TABLE "companies" DROP COLUMN "licenseKey";

-- AlterTable
ALTER TABLE "maintenance_records" DROP COLUMN "equipmentId",
DROP COLUMN "localVersion",
DROP COLUMN "runningHours",
DROP COLUMN "scheduleId",
DROP COLUMN "syncStatus",
DROP COLUMN "syncedAt",
ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "notes" TEXT,
ADD COLUMN     "partId" TEXT NOT NULL,
ADD COLUMN     "performedTime" TEXT,
ADD COLUMN     "reviewComment" TEXT;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "rank" "PersonnelRank",
ALTER COLUMN "role" SET DEFAULT 'PERSONNEL';

-- AlterTable
ALTER TABLE "vessels" ADD COLUMN     "isActive" BOOLEAN NOT NULL DEFAULT true,
ALTER COLUMN "flag" DROP NOT NULL,
ALTER COLUMN "vesselType" DROP NOT NULL;

-- DropTable
DROP TABLE "equipment";

-- DropTable
DROP TABLE "maintenance_schedules";

-- DropTable
DROP TABLE "user_vessel_access";

-- DropEnum
DROP TYPE "SyncStatus";

-- CreateTable
CREATE TABLE "vessel_assignments" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "vesselId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vessel_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "part_assignments" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "partId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "part_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "systems" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "vesselId" TEXT NOT NULL,

    CONSTRAINT "systems_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "machines" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "manufacturer" TEXT,
    "model" TEXT,
    "serialNumber" TEXT,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "systemId" TEXT NOT NULL,

    CONSTRAINT "machines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "parts" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "partNumber" TEXT,
    "description" TEXT,
    "criticality" "CriticalLevel" NOT NULL DEFAULT 'MEDIUM',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "machineId" TEXT NOT NULL,
    "maintenanceIntervalDays" INTEGER NOT NULL DEFAULT 90,
    "warningDaysBefore" INTEGER NOT NULL DEFAULT 7,
    "lastMaintenanceDate" TIMESTAMP(3),
    "nextMaintenanceDate" TIMESTAMP(3),

    CONSTRAINT "parts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "photos" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "filePath" TEXT NOT NULL,
    "caption" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "maintenanceRecordId" TEXT NOT NULL,

    CONSTRAINT "photos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_templates" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "filePath" TEXT NOT NULL,
    "fileType" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "activity_logs" (
    "id" TEXT NOT NULL,
    "action" "LogAction" NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "description" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" TEXT NOT NULL,

    CONSTRAINT "activity_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "vessel_assignments_userId_vesselId_key" ON "vessel_assignments"("userId", "vesselId");

-- CreateIndex
CREATE UNIQUE INDEX "part_assignments_userId_partId_key" ON "part_assignments"("userId", "partId");

-- AddForeignKey
ALTER TABLE "vessel_assignments" ADD CONSTRAINT "vessel_assignments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vessel_assignments" ADD CONSTRAINT "vessel_assignments_vesselId_fkey" FOREIGN KEY ("vesselId") REFERENCES "vessels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "part_assignments" ADD CONSTRAINT "part_assignments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "part_assignments" ADD CONSTRAINT "part_assignments_partId_fkey" FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "systems" ADD CONSTRAINT "systems_vesselId_fkey" FOREIGN KEY ("vesselId") REFERENCES "vessels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "machines" ADD CONSTRAINT "machines_systemId_fkey" FOREIGN KEY ("systemId") REFERENCES "systems"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parts" ADD CONSTRAINT "parts_machineId_fkey" FOREIGN KEY ("machineId") REFERENCES "machines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_records" ADD CONSTRAINT "maintenance_records_partId_fkey" FOREIGN KEY ("partId") REFERENCES "parts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "photos" ADD CONSTRAINT "photos_maintenanceRecordId_fkey" FOREIGN KEY ("maintenanceRecordId") REFERENCES "maintenance_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_logs" ADD CONSTRAINT "activity_logs_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
