CREATE TYPE "UsageThresholdScope" AS ENUM ('COMPANY', 'USER', 'FACILITY', 'ROUTE');
CREATE TYPE "UsageMetric" AS ENUM ('REQUEST_COUNT', 'ERROR_RATE', 'P95_LATENCY_MS', 'REQUEST_BYTES', 'RESPONSE_BYTES', 'BLOCKED_REQUEST_COUNT');
CREATE TYPE "UsageWindow" AS ENUM ('MINUTE', 'HOUR', 'DAY');
CREATE TYPE "UsageAlertSeverity" AS ENUM ('WARNING', 'CRITICAL');
CREATE TYPE "UsageAlertStatus" AS ENUM ('OPEN', 'ACKNOWLEDGED', 'RESOLVED');

CREATE TABLE "usage_thresholds" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "scope" "UsageThresholdScope" NOT NULL,
    "metric" "UsageMetric" NOT NULL,
    "window" "UsageWindow" NOT NULL,
    "limit" DOUBLE PRECISION NOT NULL,
    "userId" TEXT,
    "facilityId" TEXT,
    "routeTemplate" TEXT,
    "severity" "UsageAlertSeverity" NOT NULL DEFAULT 'WARNING',
    "cooldownSeconds" INTEGER NOT NULL DEFAULT 3600,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastTriggeredAt" TIMESTAMP(3),
    "createdByAdminId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "usage_thresholds_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "usage_thresholds_companyId_enabled_idx" ON "usage_thresholds"("companyId", "enabled");
CREATE INDEX "usage_thresholds_companyId_userId_enabled_idx" ON "usage_thresholds"("companyId", "userId", "enabled");
CREATE INDEX "usage_thresholds_companyId_facilityId_enabled_idx" ON "usage_thresholds"("companyId", "facilityId", "enabled");
ALTER TABLE "usage_thresholds" ADD CONSTRAINT "usage_thresholds_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "usage_alerts" (
    "id" TEXT NOT NULL,
    "thresholdId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "userId" TEXT,
    "facilityId" TEXT,
    "metric" "UsageMetric" NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "limit" DOUBLE PRECISION NOT NULL,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "windowEnd" TIMESTAMP(3) NOT NULL,
    "severity" "UsageAlertSeverity" NOT NULL,
    "status" "UsageAlertStatus" NOT NULL DEFAULT 'OPEN',
    "dedupeKey" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "acknowledgedAt" TIMESTAMP(3),
    "acknowledgedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "usage_alerts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "usage_alerts_dedupeKey_key" ON "usage_alerts"("dedupeKey");
CREATE INDEX "usage_alerts_companyId_status_createdAt_idx" ON "usage_alerts"("companyId", "status", "createdAt");
CREATE INDEX "usage_alerts_thresholdId_createdAt_idx" ON "usage_alerts"("thresholdId", "createdAt");
ALTER TABLE "usage_alerts" ADD CONSTRAINT "usage_alerts_thresholdId_fkey" FOREIGN KEY ("thresholdId") REFERENCES "usage_thresholds"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "usage_alerts" ADD CONSTRAINT "usage_alerts_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
