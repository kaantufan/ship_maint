-- Forward-only attachment provider lifecycle and cleanup fencing hardening.
ALTER TABLE "mobile_attachment_uploads"
  ADD COLUMN "providerLifecycle" TEXT,
  ADD COLUMN "cleanupAction" TEXT,
  ADD COLUMN "cleanupReason" TEXT,
  ADD COLUMN "providerAbsentConfirmedAt" TIMESTAMP(3);

UPDATE "mobile_attachment_uploads"
SET "providerLifecycle" = CASE
      WHEN "storageDeletedAt" IS NOT NULL THEN 'ABSENT'
      WHEN "finalizedObjectAt" IS NOT NULL
        OR "state" IN ('UPLOADED', 'PENDING_SCAN', 'AVAILABLE', 'QUARANTINED')
        OR ("state" = 'REJECTED' AND "completedAt" IS NOT NULL) THEN 'OBJECT'
      WHEN "state" = 'UPLOADING' THEN 'MULTIPART'
      ELSE 'ALLOCATING'
    END,
    "finalizedObjectAt" = CASE
      WHEN "storageDeletedAt" IS NULL
       AND ("finalizedObjectAt" IS NOT NULL
         OR "state" IN ('UPLOADED', 'PENDING_SCAN', 'AVAILABLE', 'QUARANTINED')
         OR ("state" = 'REJECTED' AND "completedAt" IS NOT NULL))
        THEN COALESCE("finalizedObjectAt", "completedAt", "updatedAt")
      ELSE "finalizedObjectAt"
    END,
    "cleanupAction" = CASE
      WHEN "storageDeletedAt" IS NOT NULL OR "state" IN ('PENDING_SCAN', 'AVAILABLE', 'QUARANTINED') THEN NULL
      WHEN "finalizedObjectAt" IS NOT NULL OR "state" = 'UPLOADED'
        OR ("state" = 'REJECTED' AND "completedAt" IS NOT NULL) THEN 'DELETE'
      ELSE 'ABORT'
    END,
    "cleanupReason" = CASE
      WHEN "storageDeletedAt" IS NOT NULL OR "state" IN ('PENDING_SCAN', 'AVAILABLE', 'QUARANTINED') THEN NULL
      WHEN "finalizedObjectAt" IS NOT NULL OR "state" = 'UPLOADED'
        OR ("state" = 'REJECTED' AND "completedAt" IS NOT NULL) THEN 'LEGACY_FINALIZED_RECOVERY'
      ELSE 'LEGACY_MULTIPART_RECOVERY'
    END,
    "providerAbsentConfirmedAt" = "storageDeletedAt";

ALTER TABLE "mobile_attachment_uploads"
  ALTER COLUMN "providerLifecycle" SET NOT NULL,
  ALTER COLUMN "providerLifecycle" SET DEFAULT 'ALLOCATING',
  ADD CONSTRAINT "mobile_attachment_provider_lifecycle_check"
    CHECK ("providerLifecycle" IN ('ALLOCATING', 'MULTIPART', 'OBJECT', 'ABSENT')),
  ADD CONSTRAINT "mobile_attachment_cleanup_action_check"
    CHECK ("cleanupAction" IS NULL OR "cleanupAction" IN ('ABORT', 'DELETE')),
  ADD CONSTRAINT "mobile_attachment_cleanup_action_phase_check"
    CHECK (
      "cleanupAction" IS NULL
      OR ("cleanupAction" = 'ABORT' AND "providerLifecycle" IN ('ALLOCATING', 'MULTIPART', 'ABSENT'))
      OR ("cleanupAction" = 'DELETE' AND "providerLifecycle" IN ('OBJECT', 'ABSENT'))
    ),
  ADD CONSTRAINT "mobile_attachment_cleanup_reason_check"
    CHECK ("cleanupAction" IS NULL OR "cleanupReason" IS NOT NULL),
  ADD CONSTRAINT "mobile_attachment_provider_upload_metadata_check"
    CHECK ("state" <> 'UPLOADING' OR ("providerUploadHash" IS NOT NULL AND "providerUploadIdCiphertext" IS NOT NULL)),
  ADD CONSTRAINT "mobile_attachment_state_provider_phase_check"
    CHECK (
      ("state" = 'STAGED' AND "providerLifecycle" IN ('ALLOCATING', 'ABSENT'))
      OR ("state" = 'UPLOADING' AND "providerLifecycle" IN ('MULTIPART', 'ABSENT'))
      OR ("state" IN ('UPLOADED', 'PENDING_SCAN', 'AVAILABLE', 'QUARANTINED') AND "providerLifecycle" = 'OBJECT')
      OR "state" = 'REJECTED'
    ),
  ADD CONSTRAINT "mobile_attachment_finalized_evidence_check"
    CHECK ("providerLifecycle" <> 'OBJECT' OR "finalizedObjectAt" IS NOT NULL),
  ADD CONSTRAINT "mobile_attachment_cleanup_lease_pair_check"
    CHECK (("cleanupLeaseToken" IS NULL) = ("cleanupLeaseExpiresAt" IS NULL)),
  ADD CONSTRAINT "mobile_attachment_provider_absence_check"
    CHECK (
      ("providerAbsentConfirmedAt" IS NULL OR "providerLifecycle" = 'ABSENT')
      AND ("providerLifecycle" <> 'ABSENT' OR "providerAbsentConfirmedAt" IS NOT NULL)
      AND ("storageDeletedAt" IS NULL OR "providerAbsentConfirmedAt" IS NOT NULL)
    );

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
  IF OLD."providerAbsentConfirmedAt" IS NOT NULL
     AND NEW."providerAbsentConfirmedAt" IS DISTINCT FROM OLD."providerAbsentConfirmedAt" THEN
    RAISE EXCEPTION 'mobile attachment provider absence evidence is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."providerLifecycle" IS DISTINCT FROM NEW."providerLifecycle" AND NOT (
    (OLD."providerLifecycle" = 'ALLOCATING' AND NEW."providerLifecycle" IN ('MULTIPART', 'OBJECT', 'ABSENT'))
    OR (OLD."providerLifecycle" = 'MULTIPART' AND NEW."providerLifecycle" IN ('OBJECT', 'ABSENT'))
    OR (OLD."providerLifecycle" = 'OBJECT' AND NEW."providerLifecycle" = 'ABSENT')
  ) THEN
    RAISE EXCEPTION 'mobile attachment provider lifecycle transition is invalid' USING ERRCODE = '23514';
  END IF;
  IF OLD."cleanupAction" = 'DELETE' AND NEW."cleanupAction" = 'ABORT' THEN
    RAISE EXCEPTION 'mobile attachment cleanup action transition is invalid' USING ERRCODE = '23514';
  END IF;
  IF OLD."cleanupAction" = 'ABORT' AND NEW."cleanupAction" = 'DELETE'
     AND NEW."providerLifecycle" <> 'OBJECT' THEN
    RAISE EXCEPTION 'mobile attachment cleanup action transition is invalid' USING ERRCODE = '23514';
  END IF;
  IF NEW."state" = 'UPLOADING' AND (NEW."providerUploadHash" IS NULL OR NEW."providerUploadIdCiphertext" IS NULL) THEN
    RAISE EXCEPTION 'mobile attachment provider upload metadata is required' USING ERRCODE = '23514';
  END IF;
  IF (NEW."cleanupLeaseToken" IS NULL) <> (NEW."cleanupLeaseExpiresAt" IS NULL) THEN
    RAISE EXCEPTION 'mobile attachment cleanup lease pair is invalid' USING ERRCODE = '23514';
  END IF;
  IF OLD."cleanupLeaseToken" IS NOT NULL
     AND (OLD."providerLifecycle", OLD."cleanupAction", OLD."cleanupAttemptCount", OLD."providerAbsentConfirmedAt", OLD."storageDeletedAt")
         IS DISTINCT FROM
         (NEW."providerLifecycle", NEW."cleanupAction", NEW."cleanupAttemptCount", NEW."providerAbsentConfirmedAt", NEW."storageDeletedAt")
     AND NEW."cleanupLeaseToken" IS DISTINCT FROM OLD."cleanupLeaseToken" THEN
    RAISE EXCEPTION 'mobile attachment cleanup owner fencing is invalid' USING ERRCODE = '23514';
  END IF;
  IF NEW."storageDeletedAt" IS NOT NULL
     AND (NEW."cleanupAttemptedAt" IS NULL OR NEW."providerAbsentConfirmedAt" IS NULL OR NEW."providerLifecycle" <> 'ABSENT') THEN
    RAISE EXCEPTION 'mobile attachment storage deletion requires provider absence evidence' USING ERRCODE = '23514';
  END IF;
  IF NEW."cleanupAttemptCount" < OLD."cleanupAttemptCount" THEN
    RAISE EXCEPTION 'mobile attachment cleanup attempts are monotonic' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
