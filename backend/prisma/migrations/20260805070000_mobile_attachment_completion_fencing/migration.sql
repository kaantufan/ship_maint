-- Forward-only completion ownership and database-clock lease fencing.
ALTER TABLE "mobile_attachment_uploads"
  ADD COLUMN "completionRequestHash" TEXT,
  ADD COLUMN "completionLeaseToken" TEXT,
  ADD COLUMN "completionLeaseExpiresAt" TIMESTAMP(3),
  ADD CONSTRAINT "mobile_attachment_completion_lease_pair_check"
    CHECK (("completionLeaseToken" IS NULL) = ("completionLeaseExpiresAt" IS NULL)),
  ADD CONSTRAINT "mobile_attachment_completion_hash_check"
    CHECK ("completionRequestHash" IS NULL OR "completionRequestHash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "mobile_attachment_provider_lease_exclusion_check"
    CHECK ("cleanupLeaseToken" IS NULL OR "completionLeaseToken" IS NULL);

CREATE INDEX "mobile_attachment_uploads_company_completion_recovery_idx"
  ON "mobile_attachment_uploads"("companyId", "state", "completionLeaseExpiresAt", "createdAt", "id");

CREATE OR REPLACE FUNCTION "mobile_attachment_completion_lease_guard"() RETURNS trigger AS $$
DECLARE
  cleanup_sensitive_changed BOOLEAN;
  completion_sensitive_changed BOOLEAN;
BEGIN
  cleanup_sensitive_changed :=
    (OLD."providerLifecycle", OLD."cleanupAction", OLD."cleanupAttemptCount", OLD."providerAbsentConfirmedAt", OLD."storageDeletedAt")
      IS DISTINCT FROM
    (NEW."providerLifecycle", NEW."cleanupAction", NEW."cleanupAttemptCount", NEW."providerAbsentConfirmedAt", NEW."storageDeletedAt");
  completion_sensitive_changed :=
    (OLD."state", OLD."providerLifecycle", OLD."finalizedObjectAt", OLD."completedAt", OLD."cleanupAction", OLD."storageDeletedAt")
      IS DISTINCT FROM
    (NEW."state", NEW."providerLifecycle", NEW."finalizedObjectAt", NEW."completedAt", NEW."cleanupAction", NEW."storageDeletedAt");

  IF (NEW."completionLeaseToken" IS NULL) <> (NEW."completionLeaseExpiresAt" IS NULL) THEN
    RAISE EXCEPTION 'mobile attachment completion lease pair is invalid' USING ERRCODE = '23514';
  END IF;
  IF NEW."completionRequestHash" IS NOT NULL AND NEW."completionRequestHash" !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'mobile attachment completion request hash is invalid' USING ERRCODE = '23514';
  END IF;
  IF OLD."completionRequestHash" IS NOT NULL
     AND NEW."completionRequestHash" IS DISTINCT FROM OLD."completionRequestHash" THEN
    RAISE EXCEPTION 'mobile attachment completion request hash is immutable' USING ERRCODE = '23514';
  END IF;
  IF NEW."cleanupLeaseToken" IS NOT NULL AND NEW."completionLeaseToken" IS NOT NULL THEN
    RAISE EXCEPTION 'mobile attachment provider leases are mutually exclusive' USING ERRCODE = '23514';
  END IF;

  -- A new or stolen completion claim is valid only after the old lease expired,
  -- while the durable row is still a multipart upload and no cleanup owns it.
  IF NEW."completionLeaseToken" IS NOT NULL
     AND NEW."completionLeaseToken" IS DISTINCT FROM OLD."completionLeaseToken" THEN
    IF OLD."state" <> 'UPLOADING'
       OR OLD."providerLifecycle" <> 'MULTIPART'
       OR OLD."cleanupLeaseToken" IS NOT NULL
       OR (OLD."completionLeaseExpiresAt" IS NOT NULL AND OLD."completionLeaseExpiresAt" > clock_timestamp())
       OR NEW."completionLeaseExpiresAt" <= clock_timestamp()
       OR NEW."completionRequestHash" IS NULL
       OR completion_sensitive_changed THEN
      RAISE EXCEPTION 'mobile attachment completion claim is invalid' USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Every completion side-effect write is fenced by the exact, unexpired owner.
  IF OLD."completionLeaseToken" IS NOT NULL AND completion_sensitive_changed THEN
    IF OLD."completionLeaseExpiresAt" <= clock_timestamp()
       OR NEW."completionLeaseToken" IS NOT NULL
          AND NEW."completionLeaseToken" IS DISTINCT FROM OLD."completionLeaseToken" THEN
      RAISE EXCEPTION 'mobile attachment completion owner fencing is invalid' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF OLD."state" = 'UPLOADING' AND NEW."state" = 'UPLOADED'
     AND OLD."completionLeaseToken" IS NULL THEN
    RAISE EXCEPTION 'mobile attachment finalization requires a completion owner' USING ERRCODE = '23514';
  END IF;
  IF OLD."providerLifecycle" = 'MULTIPART' AND NEW."providerLifecycle" = 'OBJECT'
     AND OLD."completionLeaseToken" IS NULL AND OLD."cleanupLeaseToken" IS NULL THEN
    RAISE EXCEPTION 'mobile attachment object promotion requires a provider lease' USING ERRCODE = '23514';
  END IF;

  -- Cleanup provider results cannot be committed after their database-clock lease expired.
  IF OLD."cleanupLeaseToken" IS NOT NULL AND cleanup_sensitive_changed THEN
    IF OLD."cleanupLeaseExpiresAt" <= clock_timestamp()
       OR NEW."cleanupLeaseToken" IS DISTINCT FROM OLD."cleanupLeaseToken" THEN
      RAISE EXCEPTION 'mobile attachment cleanup lease expired or changed' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."cleanupLeaseToken" IS NOT NULL
     AND NEW."cleanupLeaseToken" IS DISTINCT FROM OLD."cleanupLeaseToken" THEN
    IF (OLD."cleanupLeaseExpiresAt" IS NOT NULL AND OLD."cleanupLeaseExpiresAt" > clock_timestamp())
       OR NEW."cleanupLeaseExpiresAt" <= clock_timestamp()
       OR (OLD."completionLeaseToken" IS NOT NULL AND OLD."completionLeaseExpiresAt" > clock_timestamp())
       OR NEW."completionLeaseToken" IS NOT NULL THEN
      RAISE EXCEPTION 'mobile attachment cleanup claim is invalid' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "mobile_attachment_completion_lease_guard_trigger"
BEFORE UPDATE ON "mobile_attachment_uploads"
FOR EACH ROW EXECUTE FUNCTION "mobile_attachment_completion_lease_guard"();
