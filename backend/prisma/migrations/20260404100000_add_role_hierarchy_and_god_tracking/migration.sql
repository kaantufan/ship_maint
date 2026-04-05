-- AlterTable: Add hierarchical role delegation fields to ranks
ALTER TABLE "ranks" ADD COLUMN     "canAssignPermissions" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "canCreateRanks" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "canManagePersonnel" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "maxManageableLevel" INTEGER;

-- CreateTable: God-only audit log (invisible to tenants)
CREATE TABLE "god_audit_logs" (
    "id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "adminUserId" TEXT NOT NULL,
    "targetCompanyId" TEXT,
    "targetUserId" TEXT,
    "description" TEXT NOT NULL,
    "metadata" JSONB,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "sessionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "god_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable: Error tracking log (God-only visibility)
CREATE TABLE "error_tracking_logs" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'info',
    "message" TEXT NOT NULL,
    "stackTrace" TEXT,
    "endpoint" TEXT,
    "method" TEXT,
    "statusCode" INTEGER,
    "userId" TEXT,
    "companyId" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "error_tracking_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "god_audit_logs_adminUserId_idx" ON "god_audit_logs"("adminUserId");

-- CreateIndex
CREATE INDEX "god_audit_logs_targetCompanyId_idx" ON "god_audit_logs"("targetCompanyId");

-- CreateIndex
CREATE INDEX "god_audit_logs_createdAt_idx" ON "god_audit_logs"("createdAt");

-- CreateIndex
CREATE INDEX "error_tracking_logs_companyId_idx" ON "error_tracking_logs"("companyId");

-- CreateIndex
CREATE INDEX "error_tracking_logs_type_idx" ON "error_tracking_logs"("type");

-- CreateIndex
CREATE INDEX "error_tracking_logs_severity_idx" ON "error_tracking_logs"("severity");

-- CreateIndex
CREATE INDEX "error_tracking_logs_createdAt_idx" ON "error_tracking_logs"("createdAt");

-- CreateIndex
CREATE INDEX "error_tracking_logs_companyId_type_createdAt_idx" ON "error_tracking_logs"("companyId", "type", "createdAt");

-- AddForeignKey
ALTER TABLE "god_audit_logs" ADD CONSTRAINT "god_audit_logs_adminUserId_fkey" FOREIGN KEY ("adminUserId") REFERENCES "admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
