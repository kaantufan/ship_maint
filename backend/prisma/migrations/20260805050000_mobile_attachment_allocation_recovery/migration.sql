-- Durable attachment allocation and recovery. This migration is forward-only.
ALTER TABLE "mobile_attachment_uploads"
  ADD COLUMN "clientAllocationId" TEXT,
  ADD COLUMN "finalizedObjectAt" TIMESTAMP(3),
  ADD COLUMN "cleanupAttemptCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "cleanupAvailableAt" TIMESTAMP(3),
  ADD COLUMN "cleanupLeaseToken" TEXT,
  ADD COLUMN "cleanupLeaseExpiresAt" TIMESTAMP(3);

UPDATE "mobile_attachment_uploads"
SET "clientAllocationId" = 'legacy-' || "id";

ALTER TABLE "mobile_attachment_uploads"
  ALTER COLUMN "clientAllocationId" SET NOT NULL,
  ALTER COLUMN "providerUploadHash" DROP NOT NULL,
  ALTER COLUMN "providerUploadIdCiphertext" DROP NOT NULL;

CREATE UNIQUE INDEX "mobile_attachment_uploads_clientAllocationId_key"
  ON "mobile_attachment_uploads"("clientAllocationId");
CREATE INDEX "mobile_attachment_uploads_company_principal_device_reservation_idx"
  ON "mobile_attachment_uploads"("companyId", "userId", "deviceId", "state", "storageDeletedAt");
CREATE INDEX "mobile_attachment_uploads_company_cleanup_recovery_idx"
  ON "mobile_attachment_uploads"("companyId", "storageDeletedAt", "cleanupAvailableAt", "cleanupLeaseExpiresAt", "createdAt", "id");

CREATE OR REPLACE FUNCTION "mobile_attachment_upload_immutable_guard"() RETURNS trigger AS $$
BEGIN
  IF OLD."id" IS DISTINCT FROM NEW."id"
     OR OLD."companyId" IS DISTINCT FROM NEW."companyId"
     OR OLD."facilityId" IS DISTINCT FROM NEW."facilityId"
     OR OLD."userId" IS DISTINCT FROM NEW."userId"
     OR OLD."deviceId" IS DISTINCT FROM NEW."deviceId"
     OR OLD."clientAllocationId" IS DISTINCT FROM NEW."clientAllocationId"
     OR OLD."objectKey" IS DISTINCT FROM NEW."objectKey" THEN
    RAISE EXCEPTION 'mobile attachment allocation identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."finalizedObjectAt" IS NOT NULL AND NEW."finalizedObjectAt" IS DISTINCT FROM OLD."finalizedObjectAt" THEN
    RAISE EXCEPTION 'mobile attachment finalized phase is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW."storageDeletedAt" IS NOT NULL AND NEW."cleanupAttemptedAt" IS NULL THEN
    RAISE EXCEPTION 'mobile attachment storage deletion requires cleanup evidence' USING ERRCODE = '23514';
  END IF;
  IF NEW."cleanupAttemptCount" < OLD."cleanupAttemptCount" THEN
    RAISE EXCEPTION 'mobile attachment cleanup attempts are monotonic' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "mobile_attachment_upload_immutable_trigger"
BEFORE UPDATE ON "mobile_attachment_uploads"
FOR EACH ROW EXECUTE FUNCTION "mobile_attachment_upload_immutable_guard"();
