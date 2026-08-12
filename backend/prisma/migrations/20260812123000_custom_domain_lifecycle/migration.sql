ALTER TABLE "tenant_domains"
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'PENDING_OWNERSHIP',
  ADD COLUMN IF NOT EXISTS "challengeHash" TEXT,
  ADD COLUMN IF NOT EXISTS "challengeExpiresAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "revokedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "failureReason" TEXT;

UPDATE "tenant_domains"
SET "status" = CASE
  WHEN "verified" = TRUE THEN 'ACTIVE'
  ELSE 'PENDING_OWNERSHIP'
END
WHERE "status" = 'PENDING_OWNERSHIP';

CREATE INDEX IF NOT EXISTS "tenant_domains_status_idx" ON "tenant_domains"("status");
