-- Forward-only separation of provider lease claims from provider-result commits.
CREATE OR REPLACE FUNCTION "mobile_attachment_completion_lease_guard"() RETURNS trigger AS $$
DECLARE
  current_clock TIMESTAMP(3);
  operation_phase TEXT;
  protected_changed BOOLEAN;
  provider_result_changed BOOLEAN;
  initialization_transition BOOLEAN;
  initialization_disallowed_changed BOOLEAN;
  cleanup_claim_disallowed_changed BOOLEAN;
  cleanup_scheduling_changed BOOLEAN;
  live_completion_owner BOOLEAN;
  live_cleanup_owner BOOLEAN;
  new_completion_claim BOOLEAN;
  new_cleanup_claim BOOLEAN;
  late_initialization_claim BOOLEAN;
  claim_only_transition BOOLEAN;
BEGIN
  current_clock := clock_timestamp();
  operation_phase := current_setting('neryth.mobile_attachment_operation', true);
  protected_changed :=
    (OLD."state", OLD."providerLifecycle", OLD."providerUploadHash", OLD."providerUploadIdCiphertext",
     OLD."uploadExpiresAt", OLD."detectedMimeType", OLD."observedSha256",
     OLD."finalizedObjectAt", OLD."completedAt",
     OLD."scannerStatus", OLD."quarantineReason", OLD."cleanupAction", OLD."cleanupReason",
     OLD."cleanupAttemptedAt", OLD."cleanupAttemptCount", OLD."cleanupAvailableAt",
     OLD."providerAbsentConfirmedAt", OLD."storageDeletedAt")
      IS DISTINCT FROM
    (NEW."state", NEW."providerLifecycle", NEW."providerUploadHash", NEW."providerUploadIdCiphertext",
     NEW."uploadExpiresAt", NEW."detectedMimeType", NEW."observedSha256",
     NEW."finalizedObjectAt", NEW."completedAt",
     NEW."scannerStatus", NEW."quarantineReason", NEW."cleanupAction", NEW."cleanupReason",
     NEW."cleanupAttemptedAt", NEW."cleanupAttemptCount", NEW."cleanupAvailableAt",
     NEW."providerAbsentConfirmedAt", NEW."storageDeletedAt");
  provider_result_changed :=
    (OLD."providerLifecycle", OLD."providerUploadHash", OLD."providerUploadIdCiphertext",
     OLD."uploadExpiresAt", OLD."detectedMimeType", OLD."observedSha256",
     OLD."finalizedObjectAt", OLD."completedAt",
     OLD."scannerStatus", OLD."quarantineReason", OLD."cleanupAttemptedAt",
     OLD."cleanupAttemptCount", OLD."providerAbsentConfirmedAt", OLD."storageDeletedAt")
      IS DISTINCT FROM
    (NEW."providerLifecycle", NEW."providerUploadHash", NEW."providerUploadIdCiphertext",
     NEW."uploadExpiresAt", NEW."detectedMimeType", NEW."observedSha256",
     NEW."finalizedObjectAt", NEW."completedAt",
     NEW."scannerStatus", NEW."quarantineReason", NEW."cleanupAttemptedAt",
     NEW."cleanupAttemptCount", NEW."providerAbsentConfirmedAt", NEW."storageDeletedAt");
  initialization_transition :=
    OLD."state" = 'STAGED' AND OLD."providerLifecycle" = 'ALLOCATING'
    AND NEW."state" = 'UPLOADING' AND NEW."providerLifecycle" = 'MULTIPART'
    AND OLD."providerUploadHash" IS NULL AND OLD."providerUploadIdCiphertext" IS NULL
    AND NEW."providerUploadHash" IS NOT NULL AND NEW."providerUploadIdCiphertext" IS NOT NULL
    AND OLD."cleanupLeaseToken" IS NULL AND OLD."completionLeaseToken" IS NULL;
  initialization_disallowed_changed :=
    (to_jsonb(OLD) - ARRAY[
      'state', 'providerLifecycle', 'providerUploadHash', 'providerUploadIdCiphertext',
      'uploadExpiresAt', 'updatedAt'
    ]::text[])
      IS DISTINCT FROM
    (to_jsonb(NEW) - ARRAY[
      'state', 'providerLifecycle', 'providerUploadHash', 'providerUploadIdCiphertext',
      'uploadExpiresAt', 'updatedAt'
    ]::text[]);
  cleanup_claim_disallowed_changed :=
    (to_jsonb(OLD) - ARRAY[
      'cleanupLeaseToken', 'cleanupLeaseExpiresAt',
      'completionLeaseToken', 'completionLeaseExpiresAt',
      'state', 'cleanupAction', 'cleanupReason', 'cleanupAvailableAt', 'updatedAt'
    ]::text[])
      IS DISTINCT FROM
    (to_jsonb(NEW) - ARRAY[
      'cleanupLeaseToken', 'cleanupLeaseExpiresAt',
      'completionLeaseToken', 'completionLeaseExpiresAt',
      'state', 'cleanupAction', 'cleanupReason', 'cleanupAvailableAt', 'updatedAt'
    ]::text[]);
  cleanup_scheduling_changed :=
    (OLD."state", OLD."cleanupAction", OLD."cleanupReason", OLD."cleanupAvailableAt")
      IS DISTINCT FROM
    (NEW."state", NEW."cleanupAction", NEW."cleanupReason", NEW."cleanupAvailableAt");
  live_completion_owner :=
    OLD."completionLeaseToken" IS NOT NULL
    AND OLD."completionLeaseExpiresAt" > current_clock
    AND (NEW."completionLeaseToken" = OLD."completionLeaseToken" OR NEW."completionLeaseToken" IS NULL);
  live_cleanup_owner :=
    OLD."cleanupLeaseToken" IS NOT NULL
    AND OLD."cleanupLeaseExpiresAt" > current_clock
    AND NEW."cleanupLeaseToken" = OLD."cleanupLeaseToken";
  new_completion_claim :=
    NEW."completionLeaseToken" IS NOT NULL
    AND NEW."completionLeaseToken" IS DISTINCT FROM OLD."completionLeaseToken";
  new_cleanup_claim :=
    NEW."cleanupLeaseToken" IS NOT NULL
    AND NEW."cleanupLeaseToken" IS DISTINCT FROM OLD."cleanupLeaseToken";
  late_initialization_claim :=
    operation_phase = 'late_initialization_claim'
    AND new_cleanup_claim
    AND OLD."state" = 'REJECTED' AND NEW."state" = 'REJECTED'
    AND OLD."providerLifecycle" IN ('ALLOCATING', 'MULTIPART', 'OBJECT', 'ABSENT')
    AND NEW."providerLifecycle" = OLD."providerLifecycle"
    AND NEW."storageDeletedAt" IS NOT DISTINCT FROM OLD."storageDeletedAt"
    AND NEW."providerAbsentConfirmedAt" IS NOT DISTINCT FROM OLD."providerAbsentConfirmedAt"
    AND (
      (OLD."providerLifecycle" = 'ABSENT'
       AND OLD."storageDeletedAt" IS NOT NULL AND OLD."providerAbsentConfirmedAt" IS NOT NULL)
      OR (OLD."providerLifecycle" <> 'ABSENT'
          AND OLD."storageDeletedAt" IS NULL AND OLD."providerAbsentConfirmedAt" IS NULL)
    )
    AND NEW."cleanupAction" = CASE WHEN OLD."providerLifecycle" = 'OBJECT' THEN 'DELETE' ELSE 'ABORT' END
    AND NEW."cleanupReason" = 'LATE_INITIALIZATION_RECOVERY'
    AND NEW."cleanupAvailableAt" IS NOT NULL
    AND NOT cleanup_claim_disallowed_changed;
  claim_only_transition := new_cleanup_claim AND NOT cleanup_claim_disallowed_changed;

  IF (NEW."completionLeaseToken" IS NULL) <> (NEW."completionLeaseExpiresAt" IS NULL) THEN
    RAISE EXCEPTION 'mobile attachment completion lease pair is invalid' USING ERRCODE = '23514';
  END IF;
  IF (NEW."cleanupLeaseToken" IS NULL) <> (NEW."cleanupLeaseExpiresAt" IS NULL) THEN
    RAISE EXCEPTION 'mobile attachment cleanup lease pair is invalid' USING ERRCODE = '23514';
  END IF;
  IF NEW."cleanupLeaseToken" IS NOT NULL AND NEW."completionLeaseToken" IS NOT NULL THEN
    RAISE EXCEPTION 'mobile attachment provider leases are mutually exclusive' USING ERRCODE = '23514';
  END IF;
  IF NEW."completionRequestHash" IS NOT NULL AND NEW."completionRequestHash" !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'mobile attachment completion request hash is invalid' USING ERRCODE = '23514';
  END IF;
  IF OLD."completionRequestHash" IS NOT NULL
     AND NEW."completionRequestHash" IS DISTINCT FROM OLD."completionRequestHash" THEN
    RAISE EXCEPTION 'mobile attachment completion request hash is immutable' USING ERRCODE = '23514';
  END IF;

  IF initialization_transition AND initialization_disallowed_changed THEN
    RAISE EXCEPTION 'mobile attachment initialization transition changed disallowed fields' USING ERRCODE = '23514';
  END IF;

  IF new_completion_claim THEN
    IF OLD."state" <> 'UPLOADING' OR OLD."providerLifecycle" <> 'MULTIPART'
       OR OLD."cleanupLeaseToken" IS NOT NULL
       OR (OLD."completionLeaseExpiresAt" IS NOT NULL AND OLD."completionLeaseExpiresAt" > current_clock)
       OR NEW."completionLeaseExpiresAt" <= current_clock
       OR NEW."completionRequestHash" IS NULL OR protected_changed THEN
      RAISE EXCEPTION 'mobile attachment completion claim is invalid' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF new_cleanup_claim THEN
    IF cleanup_claim_disallowed_changed THEN
      RAISE EXCEPTION 'mobile attachment cleanup claim cannot commit provider result' USING ERRCODE = '23514';
    END IF;
    IF (OLD."cleanupLeaseExpiresAt" IS NOT NULL AND OLD."cleanupLeaseExpiresAt" > current_clock
        AND NOT late_initialization_claim)
       OR NEW."cleanupLeaseExpiresAt" <= current_clock
       OR (OLD."completionLeaseExpiresAt" IS NOT NULL AND OLD."completionLeaseExpiresAt" > current_clock)
       OR NEW."completionLeaseToken" IS NOT NULL THEN
      RAISE EXCEPTION 'mobile attachment cleanup claim is invalid' USING ERRCODE = '23514';
    END IF;
    IF cleanup_scheduling_changed
       AND (NEW."state" <> 'REJECTED'
            OR NEW."cleanupAction" IS NULL OR NEW."cleanupAction" NOT IN ('ABORT', 'DELETE')
            OR NEW."cleanupReason" IS NULL OR NEW."cleanupAvailableAt" IS NULL) THEN
      RAISE EXCEPTION 'mobile attachment cleanup scheduling claim is invalid' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF OLD."completionLeaseToken" IS NOT NULL AND NEW."completionLeaseToken" IS NULL
     AND NOT (live_completion_owner AND protected_changed)
     AND NOT (new_cleanup_claim AND OLD."completionLeaseExpiresAt" <= current_clock) THEN
    RAISE EXCEPTION 'mobile attachment completion lease cannot be cleared without an owned transition' USING ERRCODE = '23514';
  END IF;
  IF OLD."cleanupLeaseToken" IS NOT NULL AND NEW."cleanupLeaseToken" IS NULL THEN
    RAISE EXCEPTION 'mobile attachment cleanup lease cannot be cleared without an owned transition' USING ERRCODE = '23514';
  END IF;
  IF OLD."cleanupLeaseToken" IS NOT NULL AND OLD."cleanupLeaseExpiresAt" <= current_clock
     AND protected_changed AND NOT new_cleanup_claim THEN
    RAISE EXCEPTION 'mobile attachment expired cleanup lease must be replaced atomically' USING ERRCODE = '23514';
  END IF;
  IF OLD."cleanupLeaseToken" IS NOT NULL AND OLD."cleanupLeaseExpiresAt" <= current_clock
     AND NEW."cleanupLeaseToken" = OLD."cleanupLeaseToken"
     AND NEW."cleanupLeaseExpiresAt" IS DISTINCT FROM OLD."cleanupLeaseExpiresAt" THEN
    RAISE EXCEPTION 'mobile attachment expired cleanup lease must be replaced atomically' USING ERRCODE = '23514';
  END IF;
  IF OLD."completionLeaseToken" IS NOT NULL AND OLD."completionLeaseExpiresAt" <= current_clock
     AND NEW."completionLeaseToken" = OLD."completionLeaseToken"
     AND NEW."completionLeaseExpiresAt" IS DISTINCT FROM OLD."completionLeaseExpiresAt" THEN
    RAISE EXCEPTION 'mobile attachment expired completion lease must be replaced atomically' USING ERRCODE = '23514';
  END IF;

  IF provider_result_changed
     AND NOT initialization_transition
     AND NOT live_completion_owner
     AND NOT live_cleanup_owner THEN
    RAISE EXCEPTION 'mobile attachment provider result requires a matching live owner' USING ERRCODE = '23514';
  END IF;
  IF protected_changed
     AND NOT initialization_transition
     AND NOT live_completion_owner
     AND NOT live_cleanup_owner
     AND NOT claim_only_transition THEN
    RAISE EXCEPTION 'mobile attachment protected mutation requires a matching live owner' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Preserve immutable allocation identity while permitting only the explicit,
-- two-phase late-initialization claim/reopen sequence introduced above.
CREATE OR REPLACE FUNCTION "mobile_attachment_upload_immutable_guard"() RETURNS trigger AS $$
DECLARE
  current_clock TIMESTAMP(3);
  operation_phase TEXT;
  late_initialization_claim BOOLEAN;
  late_initialization_recovery BOOLEAN;
BEGIN
  current_clock := clock_timestamp();
  operation_phase := current_setting('neryth.mobile_attachment_operation', true);
  late_initialization_claim :=
    operation_phase = 'late_initialization_claim'
    AND OLD."state" = 'REJECTED' AND NEW."state" = 'REJECTED'
    AND OLD."providerLifecycle" IN ('ALLOCATING', 'MULTIPART', 'OBJECT', 'ABSENT')
    AND NEW."providerLifecycle" = OLD."providerLifecycle"
    AND NEW."storageDeletedAt" IS NOT DISTINCT FROM OLD."storageDeletedAt"
    AND NEW."providerAbsentConfirmedAt" IS NOT DISTINCT FROM OLD."providerAbsentConfirmedAt"
    AND (
      (OLD."providerLifecycle" = 'ABSENT'
       AND OLD."storageDeletedAt" IS NOT NULL AND OLD."providerAbsentConfirmedAt" IS NOT NULL)
      OR (OLD."providerLifecycle" <> 'ABSENT'
          AND OLD."storageDeletedAt" IS NULL AND OLD."providerAbsentConfirmedAt" IS NULL)
    )
    AND NEW."cleanupLeaseToken" IS NOT NULL
    AND NEW."cleanupLeaseToken" IS DISTINCT FROM OLD."cleanupLeaseToken"
    AND NEW."cleanupLeaseExpiresAt" > current_clock
    AND NEW."cleanupAction" = CASE WHEN OLD."providerLifecycle" = 'OBJECT' THEN 'DELETE' ELSE 'ABORT' END
    AND NEW."cleanupReason" = 'LATE_INITIALIZATION_RECOVERY';
  late_initialization_recovery :=
    OLD."state" = 'REJECTED' AND NEW."state" = 'REJECTED'
    AND OLD."providerLifecycle" = 'ABSENT' AND NEW."providerLifecycle" IN ('ALLOCATING', 'MULTIPART')
    AND OLD."storageDeletedAt" IS NOT NULL AND NEW."storageDeletedAt" IS NULL
    AND OLD."providerAbsentConfirmedAt" IS NOT NULL AND NEW."providerAbsentConfirmedAt" IS NULL
    AND OLD."cleanupLeaseToken" IS NOT NULL
    AND NEW."cleanupLeaseToken" = OLD."cleanupLeaseToken"
    AND OLD."cleanupLeaseExpiresAt" > current_clock
    AND NEW."cleanupLeaseExpiresAt" > current_clock
    AND NEW."completionLeaseToken" IS NULL
    AND NEW."cleanupAction" = 'ABORT'
    AND NEW."cleanupReason" = 'LATE_INITIALIZATION_RECOVERY'
    AND (
      NEW."providerLifecycle" = 'ALLOCATING'
      OR (NEW."providerUploadHash" IS NOT NULL AND NEW."providerUploadIdCiphertext" IS NOT NULL)
    );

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
     AND NOT late_initialization_recovery THEN
    RAISE EXCEPTION 'mobile attachment provider absence evidence is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."providerLifecycle" IS DISTINCT FROM NEW."providerLifecycle" AND NOT (
    (OLD."providerLifecycle" = 'ALLOCATING' AND NEW."providerLifecycle" IN ('MULTIPART', 'OBJECT', 'ABSENT'))
    OR (OLD."providerLifecycle" = 'MULTIPART' AND NEW."providerLifecycle" IN ('OBJECT', 'ABSENT'))
    OR (OLD."providerLifecycle" = 'OBJECT' AND NEW."providerLifecycle" = 'ABSENT')
    OR late_initialization_recovery
  ) THEN
    RAISE EXCEPTION 'mobile attachment provider lifecycle transition is invalid' USING ERRCODE = '23514';
  END IF;
  IF OLD."cleanupAction" = 'DELETE' AND NEW."cleanupAction" = 'ABORT'
     AND NOT late_initialization_claim AND NOT late_initialization_recovery THEN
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
     AND NEW."cleanupLeaseToken" IS DISTINCT FROM OLD."cleanupLeaseToken"
     AND NOT late_initialization_claim THEN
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
