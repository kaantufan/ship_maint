CREATE TABLE "ai_usage_quotas" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "userId" TEXT,
    "monthlyTokenLimit" INTEGER,
    "monthlyCostLimitUsd" DOUBLE PRECISION,
    "hardStop" BOOLEAN NOT NULL DEFAULT true,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdByAdminId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ai_usage_quotas_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ai_usage_quotas_companyId_userId_key" ON "ai_usage_quotas"("companyId", "userId");
CREATE INDEX "ai_usage_quotas_companyId_enabled_idx" ON "ai_usage_quotas"("companyId", "enabled");
CREATE INDEX "ai_usage_quotas_companyId_userId_enabled_idx" ON "ai_usage_quotas"("companyId", "userId", "enabled");
ALTER TABLE "ai_usage_quotas" ADD CONSTRAINT "ai_usage_quotas_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
