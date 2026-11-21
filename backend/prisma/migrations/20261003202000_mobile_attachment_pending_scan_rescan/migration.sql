-- Permit only an exact lease claim for previously verified private evidence
-- whose fresh malware scan was unavailable; keep all existing owner fencing.
CREATE OR REPLACE FUNCTION "mobile_attachment_completion_lease_guard"() RETURNS trigger AS $$
DECLARE
  current_clock TIMESTAMP(3);
  protected_changed BOOLEAN;
  provider_result_changed BOOLEAN;
  initialization_transition BOOLEAN;
  initialization_disallowed_changed BOOLEAN;
  completion_claim_disallowed_changed BOOLEAN;
  cleanup_claim_disallowed_changed BOOLEAN;
  cleanup_scheduling_changed BOOLEAN;
  live_completion_owner BOOLEAN;
  live_cleanup_owner BOOLEAN;
  new_completion_claim BOOLEAN;
  new_cleanup_claim BOOLEAN;
  claim_only_transition BOOLEAN;
  pending_rescan_claim BOOLEAN;
BEGIN
  current_clock := clock_timestamp();
  protected_changed :=
    (OLD."state", OLD."providerLifecycle", OLD."providerUploadHash", OLD."providerUploadIdCiphertext",
     OLD."uploadExpiresAt", OLD."detectedMimeType", OLD."observedSha256",
     OLD."finalizedObjectAt", OLD."completedAt", OLD."scannerStatus", OLD."quarantineReason",
     OLD."cleanupAction", OLD."cleanupReason", OLD."cleanupAttemptedAt", OLD."cleanupAttemptCount",
     OLD."cleanupAvailableAt", OLD."providerAbsentConfirmedAt", OLD."storageDeletedAt")
      IS DISTINCT FROM
    (NEW."state", NEW."providerLifecycle", NEW."providerUploadHash", NEW."providerUploadIdCiphertext",
     NEW."uploadExpiresAt", NEW."detectedMimeType", NEW."observedSha256",
     NEW."finalizedObjectAt", NEW."completedAt", NEW."scannerStatus", NEW."quarantineReason",
     NEW."cleanupAction", NEW."cleanupReason", NEW."cleanupAttemptedAt", NEW."cleanupAttemptCount",
     NEW."cleanupAvailableAt", NEW."providerAbsentConfirmedAt", NEW."storageDeletedAt");
  provider_result_changed :=
    (OLD."providerLifecycle", OLD."providerUploadHash", OLD."providerUploadIdCiphertext",
     OLD."uploadExpiresAt", OLD."detectedMimeType", OLD."observedSha256",
     OLD."finalizedObjectAt", OLD."completedAt", OLD."scannerStatus", OLD."quarantineReason",
     OLD."cleanupAttemptedAt", OLD."cleanupAttemptCount", OLD."providerAbsentConfirmedAt", OLD."storageDeletedAt")
      IS DISTINCT FROM
    (NEW."providerLifecycle", NEW."providerUploadHash", NEW."providerUploadIdCiphertext",
     NEW."uploadExpiresAt", NEW."detectedMimeType", NEW."observedSha256",
     NEW."finalizedObjectAt", NEW."completedAt", NEW."scannerStatus", NEW."quarantineReason",
     NEW."cleanupAttemptedAt", NEW."cleanupAttemptCount", NEW."providerAbsentConfirmedAt", NEW."storageDeletedAt");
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
  completion_claim_disallowed_changed :=
    (to_jsonb(OLD) - ARRAY[
      'completionRequestHash', 'completionLeaseToken', 'completionLeaseExpiresAt', 'updatedAt'
    ]::text[])
      IS DISTINCT FROM
    (to_jsonb(NEW) - ARRAY[
      'completionRequestHash', 'completionLeaseToken', 'completionLeaseExpiresAt', 'updatedAt'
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
  claim_only_transition := new_cleanup_claim AND NOT cleanup_claim_disallowed_changed;
  pending_rescan_claim :=
    OLD."state" IS NOT DISTINCT FROM 'PENDING_SCAN'
    AND OLD."providerLifecycle" IS NOT DISTINCT FROM 'OBJECT'
    AND OLD."scannerStatus" IS NOT DISTINCT FROM 'UNAVAILABLE'
    AND OLD."quarantineReason" IS NOT DISTINCT FROM 'SCANNER_UNAVAILABLE'
    AND OLD."completionRequestHash" IS NOT NULL
    AND NEW."completionRequestHash" IS NOT DISTINCT FROM OLD."completionRequestHash"
    AND OLD."observedSha256" IS NOT NULL
    AND OLD."declaredSha256" IS NOT NULL
    AND OLD."observedSha256" IS NOT DISTINCT FROM OLD."declaredSha256"
    AND OLD."detectedMimeType" IS NOT NULL
    AND OLD."declaredMimeType" IS NOT NULL
    AND OLD."detectedMimeType" IS NOT DISTINCT FROM OLD."declaredMimeType"
    AND OLD."finalizedObjectAt" IS NOT NULL AND OLD."completedAt" IS NOT NULL
    AND OLD."providerAbsentConfirmedAt" IS NULL AND OLD."storageDeletedAt" IS NULL
    AND OLD."cleanupAction" IS NULL AND OLD."cleanupReason" IS NULL
    AND OLD."cleanupAvailableAt" IS NULL AND OLD."cleanupLeaseToken" IS NULL;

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
  IF OLD."completionRequestHash" IS NULL AND NEW."completionRequestHash" IS NOT NULL
     AND NOT new_completion_claim THEN
    RAISE EXCEPTION 'mobile attachment completion request hash requires exact completion claim' USING ERRCODE = '23514';
  END IF;
  IF OLD."completionRequestHash" IS NOT NULL
     AND NEW."completionRequestHash" IS DISTINCT FROM OLD."completionRequestHash" THEN
    RAISE EXCEPTION 'mobile attachment completion request hash is immutable' USING ERRCODE = '23514';
  END IF;

  IF initialization_transition AND initialization_disallowed_changed THEN
    RAISE EXCEPTION 'mobile attachment initialization transition changed disallowed fields' USING ERRCODE = '23514';
  END IF;

  IF new_completion_claim THEN
    IF ((OLD."state" <> 'UPLOADING' OR OLD."providerLifecycle" <> 'MULTIPART') AND NOT pending_rescan_claim)
       OR OLD."cleanupLeaseToken" IS NOT NULL
       OR (OLD."completionLeaseExpiresAt" IS NOT NULL AND OLD."completionLeaseExpiresAt" > current_clock)
       OR NEW."completionLeaseExpiresAt" <= current_clock
       OR NEW."completionRequestHash" IS NULL OR completion_claim_disallowed_changed THEN
      RAISE EXCEPTION 'mobile attachment completion claim is invalid' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF new_cleanup_claim THEN
    IF cleanup_claim_disallowed_changed THEN
      RAISE EXCEPTION 'mobile attachment cleanup claim cannot commit provider result' USING ERRCODE = '23514';
    END IF;
    IF (OLD."cleanupLeaseExpiresAt" IS NOT NULL AND OLD."cleanupLeaseExpiresAt" > current_clock)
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
