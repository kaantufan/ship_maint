-- Add canonical, nullable activity context without changing existing rows.
ALTER TABLE "activity_logs"
  ADD COLUMN "eventCode" TEXT,
  ADD COLUMN "category" TEXT,
  ADD COLUMN "entityLabel" TEXT,
  ADD COLUMN "facilityId" TEXT,
  ADD COLUMN "requestId" TEXT,
  ADD COLUMN "outcome" TEXT;

CREATE INDEX "activity_logs_companyId_createdAt_idx"
  ON "activity_logs"("companyId", "createdAt");

CREATE INDEX "activity_logs_companyId_userId_createdAt_idx"
  ON "activity_logs"("companyId", "userId", "createdAt");

CREATE INDEX "activity_logs_companyId_eventCode_createdAt_idx"
  ON "activity_logs"("companyId", "eventCode", "createdAt");

CREATE INDEX "activity_logs_facilityId_createdAt_idx"
  ON "activity_logs"("facilityId", "createdAt");
