-- Forward-only closure of lease-clear bypasses and expired-owner recovery.
CREATE OR REPLACE FUNCTION "mobile_attachment_completion_lease_guard"() RETURNS trigger AS $$
DECLARE
  current_clock TIMESTAMP(3);
  protected_changed BOOLEAN;
  initialization_transition BOOLEAN;
  live_completion_owner BOOLEAN;
  live_cleanup_owner BOOLEAN;
  new_completion_claim BOOLEAN;
  new_cleanup_claim BOOLEAN;
BEGIN
  current_clock := clock_timestamp();
  protected_changed :=
    (OLD."state", OLD."providerLifecycle", OLD."providerUploadHash", OLD."providerUploadIdCiphertext",
     OLD."uploadExpiresAt", OLD."finalizedObjectAt", OLD."completedAt",
     OLD."scannerStatus", OLD."quarantineReason", OLD."cleanupAction", OLD."cleanupReason",
     OLD."cleanupAttemptedAt", OLD."cleanupAttemptCount", OLD."cleanupAvailableAt",
     OLD."providerAbsentConfirmedAt", OLD."storageDeletedAt")
      IS DISTINCT FROM
    (NEW."state", NEW."providerLifecycle", NEW."providerUploadHash", NEW."providerUploadIdCiphertext",
     NEW."uploadExpiresAt", NEW."finalizedObjectAt", NEW."completedAt",
     NEW."scannerStatus", NEW."quarantineReason", NEW."cleanupAction", NEW."cleanupReason",
     NEW."cleanupAttemptedAt", NEW."cleanupAttemptCount", NEW."cleanupAvailableAt",
     NEW."providerAbsentConfirmedAt", NEW."storageDeletedAt");
  initialization_transition :=
    OLD."state" = 'STAGED' AND OLD."providerLifecycle" = 'ALLOCATING'
    AND NEW."state" = 'UPLOADING' AND NEW."providerLifecycle" = 'MULTIPART'
    AND NEW."providerUploadHash" IS NOT NULL AND NEW."providerUploadIdCiphertext" IS NOT NULL
    AND OLD."cleanupLeaseToken" IS NULL AND OLD."completionLeaseToken" IS NULL;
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
    IF (OLD."cleanupLeaseExpiresAt" IS NOT NULL AND OLD."cleanupLeaseExpiresAt" > current_clock)
       OR NEW."cleanupLeaseExpiresAt" <= current_clock
       OR (OLD."completionLeaseExpiresAt" IS NOT NULL AND OLD."completionLeaseExpiresAt" > current_clock)
       OR NEW."completionLeaseToken" IS NOT NULL THEN
      RAISE EXCEPTION 'mobile attachment cleanup claim is invalid' USING ERRCODE = '23514';
    END IF;
    IF protected_changed
       AND (NEW."state" <> 'REJECTED' OR NEW."cleanupAction" IS NULL OR NEW."cleanupAction" NOT IN ('ABORT', 'DELETE')) THEN
      RAISE EXCEPTION 'mobile attachment cleanup claim cannot mutate outside recovery state' USING ERRCODE = '23514';
    END IF;
  END IF;

  -- An owner token may never be erased in an isolated update. Completion may
  -- clear its live token only while atomically committing a protected result.
  IF OLD."completionLeaseToken" IS NOT NULL AND NEW."completionLeaseToken" IS NULL
     AND NOT (live_completion_owner AND protected_changed)
     AND NOT (new_cleanup_claim AND OLD."completionLeaseExpiresAt" <= current_clock) THEN
    RAISE EXCEPTION 'mobile attachment completion lease cannot be cleared without an owned transition' USING ERRCODE = '23514';
  END IF;
  -- Cleanup ownership remains attached to its durable result; expired cleanup
  -- rows are recoverable only by atomically replacing the token.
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

  IF protected_changed
     AND NOT initialization_transition
     AND NOT live_completion_owner
     AND NOT live_cleanup_owner
     AND NOT new_cleanup_claim THEN
    RAISE EXCEPTION 'mobile attachment protected mutation requires a matching live owner' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- A provider that ignores cancellation can resolve after an allocation tombstone
-- was recorded. Only the exact live cleanup owner may reopen that row, persist the
-- late provider handle, and leave a recoverable ABORT action before another call.
CREATE OR REPLACE FUNCTION "mobile_attachment_upload_immutable_guard"() RETURNS trigger AS $$
DECLARE
  current_clock TIMESTAMP(3);
  late_initialization_recovery BOOLEAN;
BEGIN
  current_clock := clock_timestamp();
  late_initialization_recovery :=
    OLD."state" = 'REJECTED' AND NEW."state" = 'REJECTED'
    AND OLD."providerLifecycle" = 'ABSENT' AND NEW."providerLifecycle" IN ('ALLOCATING', 'MULTIPART')
    AND OLD."storageDeletedAt" IS NOT NULL AND NEW."storageDeletedAt" IS NULL
    AND OLD."providerAbsentConfirmedAt" IS NOT NULL AND NEW."providerAbsentConfirmedAt" IS NULL
    AND OLD."cleanupLeaseToken" IS NOT NULL
    AND (
      (OLD."cleanupLeaseExpiresAt" > current_clock AND NEW."cleanupLeaseToken" = OLD."cleanupLeaseToken")
      OR (OLD."cleanupLeaseExpiresAt" <= current_clock
          AND NEW."cleanupLeaseToken" IS NOT NULL
          AND NEW."cleanupLeaseToken" IS DISTINCT FROM OLD."cleanupLeaseToken")
    )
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
     AND NEW."cleanupLeaseToken" IS DISTINCT FROM OLD."cleanupLeaseToken"
     AND NOT late_initialization_recovery THEN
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
