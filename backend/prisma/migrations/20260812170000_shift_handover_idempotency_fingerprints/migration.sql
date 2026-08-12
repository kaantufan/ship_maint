ALTER TABLE "shift_handovers"
  ADD COLUMN IF NOT EXISTS "requestFingerprint" TEXT,
  ADD COLUMN IF NOT EXISTS "acknowledgementRequestFingerprint" TEXT;

UPDATE "shift_handovers"
SET "requestFingerprint" = 'legacy-unavailable'
WHERE "requestFingerprint" IS NULL;

ALTER TABLE "shift_handovers"
  ALTER COLUMN "requestFingerprint" SET NOT NULL;
