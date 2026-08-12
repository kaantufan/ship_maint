ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "pendingEmail" TEXT,
  ADD COLUMN IF NOT EXISTS "pendingEmailChangeToken" TEXT,
  ADD COLUMN IF NOT EXISTS "pendingEmailChangeExpires" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "pendingEmailChangeIntentId" TEXT;

CREATE INDEX IF NOT EXISTS "users_companyId_pendingEmail_idx"
  ON "users"("companyId", "pendingEmail");
