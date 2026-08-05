-- A provider call may ignore AbortSignal and materialize after an earlier
-- allocation cleanup proved ABSENT. Permit only an exactly cleanup-owned,
-- evidence-bound reopen so quota becomes reserved again before compensation.
CREATE OR REPLACE FUNCTION "mobile_attachment_upload_immutable_guard"() RETURNS trigger AS $$
DECLARE
  current_clock TIMESTAMP(3);
  late_initialization_reopen_disallowed_changed BOOLEAN;
  late_initialization_reopen BOOLEAN;
BEGIN
  current_clock := clock_timestamp();
  late_initialization_reopen_disallowed_changed :=
    (to_jsonb(OLD) - ARRAY[
      'providerLifecycle', 'providerUploadHash', 'providerUploadIdCiphertext',
      'uploadExpiresAt', 'providerAbsentConfirmedAt', 'storageDeletedAt', 'updatedAt'
    ]::text[])
      IS DISTINCT FROM
    (to_jsonb(NEW) - ARRAY[
      'providerLifecycle', 'providerUploadHash', 'providerUploadIdCiphertext',
      'uploadExpiresAt', 'providerAbsentConfirmedAt', 'storageDeletedAt', 'updatedAt'
    ]::text[]);
  late_initialization_reopen :=
    OLD."state" = 'REJECTED' AND NEW."state" = 'REJECTED'
    AND OLD."providerLifecycle" = 'ABSENT' AND NEW."providerLifecycle" = 'MULTIPART'
    AND OLD."providerAbsentConfirmedAt" IS NOT NULL AND NEW."providerAbsentConfirmedAt" IS NULL
    AND OLD."storageDeletedAt" IS NOT NULL AND NEW."storageDeletedAt" IS NULL
    AND NEW."providerUploadHash" IS NOT NULL AND NEW."providerUploadIdCiphertext" IS NOT NULL
    AND OLD."cleanupLeaseToken" IS NOT NULL
    AND OLD."cleanupLeaseExpiresAt" > current_clock
    AND NEW."cleanupLeaseToken" = OLD."cleanupLeaseToken"
    AND NEW."cleanupLeaseExpiresAt" = OLD."cleanupLeaseExpiresAt"
    AND NEW."cleanupAction" = 'ABORT'
    AND NEW."cleanupReason" = 'LATE_INITIALIZATION_RECOVERY'
    AND NEW."cleanupAvailableAt" IS NOT NULL
    AND NOT late_initialization_reopen_disallowed_changed;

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
  IF OLD."detectedMimeType" IS NOT NULL AND NEW."detectedMimeType" IS DISTINCT FROM OLD."detectedMimeType" THEN
    RAISE EXCEPTION 'mobile attachment detected MIME evidence is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."observedSha256" IS NOT NULL AND NEW."observedSha256" IS DISTINCT FROM OLD."observedSha256" THEN
    RAISE EXCEPTION 'mobile attachment observed hash evidence is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."providerAbsentConfirmedAt" IS NOT NULL
     AND NEW."providerAbsentConfirmedAt" IS DISTINCT FROM OLD."providerAbsentConfirmedAt"
     AND NOT late_initialization_reopen THEN
    RAISE EXCEPTION 'mobile attachment terminal provider absence cannot be reversed' USING ERRCODE = '23514';
  END IF;
  IF OLD."providerLifecycle" IS DISTINCT FROM NEW."providerLifecycle" AND NOT (
    (OLD."providerLifecycle" = 'ALLOCATING' AND NEW."providerLifecycle" IN ('MULTIPART', 'OBJECT', 'ABSENT'))
    OR (OLD."providerLifecycle" = 'MULTIPART' AND NEW."providerLifecycle" IN ('OBJECT', 'ABSENT'))
    OR (OLD."providerLifecycle" = 'OBJECT' AND NEW."providerLifecycle" = 'ABSENT')
    OR late_initialization_reopen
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
