ALTER TABLE "admin_audit_logs"
  ADD COLUMN "requestId" TEXT,
  ADD COLUMN "sessionId" TEXT,
  ADD COLUMN "userAgent" TEXT,
  ADD COLUMN "authLevel" "AdminAuthLevel",
  ADD COLUMN "result" JSONB,
  ADD COLUMN "beforeAfter" JSONB;

CREATE INDEX "admin_audit_logs_sessionId_createdAt_idx"
  ON "admin_audit_logs"("sessionId", "createdAt");

CREATE INDEX "admin_audit_logs_targetCompanyId_createdAt_idx"
  ON "admin_audit_logs"("targetCompanyId", "createdAt");
