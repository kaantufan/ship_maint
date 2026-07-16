-- Redis is the best-effort request-time collector. This additive table is the
-- tenant-scoped durable bucket used by the later flush/API/threshold tasks.
CREATE TABLE "usage_metering_buckets" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "bucketStart" TIMESTAMP(3) NOT NULL,
    "routeTemplate" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "facilityId" TEXT,
    "userId" TEXT,
    "attributionKey" TEXT NOT NULL,
    "requestCount" INTEGER NOT NULL DEFAULT 0,
    "errorCount" INTEGER NOT NULL DEFAULT 0,
    "blockedCount" INTEGER NOT NULL DEFAULT 0,
    "requestBytes" BIGINT NOT NULL DEFAULT 0,
    "responseBytes" BIGINT NOT NULL DEFAULT 0,
    "latencyCount" INTEGER NOT NULL DEFAULT 0,
    "latencySumMs" BIGINT NOT NULL DEFAULT 0,
    "latencyReservoir" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "usage_metering_buckets_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "usage_metering_buckets_companyId_bucketStart_routeTemplate_method_attributionKey_key"
    ON "usage_metering_buckets"("companyId", "bucketStart", "routeTemplate", "method", "attributionKey");

CREATE INDEX "usage_metering_buckets_companyId_bucketStart_idx"
    ON "usage_metering_buckets"("companyId", "bucketStart");

CREATE INDEX "usage_metering_buckets_companyId_facilityId_bucketStart_idx"
    ON "usage_metering_buckets"("companyId", "facilityId", "bucketStart");

CREATE INDEX "usage_metering_buckets_companyId_userId_bucketStart_idx"
    ON "usage_metering_buckets"("companyId", "userId", "bucketStart");

ALTER TABLE "usage_metering_buckets"
    ADD CONSTRAINT "usage_metering_buckets_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE CASCADE;
