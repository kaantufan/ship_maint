-- Bind every mobile evidence intent to a client-stable identity and fence
-- provider allocation so response loss can never reserve a second object.
ALTER TABLE "mobile_attachment_uploads"
  ADD COLUMN "clientEvidenceId" TEXT,
  ADD COLUMN "initIdempotencyKey" TEXT,
  ADD COLUMN "initRequestHash" TEXT,
  ADD COLUMN "clientUploadTokenHash" TEXT,
  ADD COLUMN "initializationLeaseToken" TEXT,
  ADD COLUMN "initializationLeaseExpiresAt" TIMESTAMP(3);

-- Existing pre-v2 rows retain a deterministic, non-client-reusable identity.
UPDATE "mobile_attachment_uploads"
SET "clientEvidenceId" = "id",
    "initIdempotencyKey" = 'legacy-attachment-' || replace("id", '-', ''),
    "initRequestHash" = md5(
      "companyId" || chr(31) || "deviceId" || chr(31) || "id"
    ) || md5(
      "facilityId" || chr(31) || "entityType" || chr(31) || "entityId"
    );

ALTER TABLE "mobile_attachment_uploads"
  ALTER COLUMN "clientEvidenceId" SET NOT NULL,
  ALTER COLUMN "initIdempotencyKey" SET NOT NULL,
  ALTER COLUMN "initRequestHash" SET NOT NULL,
  ADD CONSTRAINT "mobile_attachment_client_evidence_id_check"
    CHECK ("clientEvidenceId" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  ADD CONSTRAINT "mobile_attachment_init_idempotency_key_check"
    CHECK (length("initIdempotencyKey") BETWEEN 16 AND 256
      AND "initIdempotencyKey" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]*$'),
  ADD CONSTRAINT "mobile_attachment_init_request_hash_check"
    CHECK ("initRequestHash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "mobile_attachment_client_upload_token_hash_check"
    CHECK ("clientUploadTokenHash" IS NULL OR "clientUploadTokenHash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "mobile_attachment_initialization_lease_pair_check"
    CHECK (("initializationLeaseToken" IS NULL) = ("initializationLeaseExpiresAt" IS NULL));

CREATE UNIQUE INDEX "mobile_attachment_company_device_evidence_uidx"
  ON "mobile_attachment_uploads"("companyId", "deviceId", "clientEvidenceId");
CREATE UNIQUE INDEX "mobile_attachment_company_device_init_key_uidx"
  ON "mobile_attachment_uploads"("companyId", "deviceId", "initIdempotencyKey");

CREATE OR REPLACE FUNCTION "mobile_attachment_init_idempotency_guard"() RETURNS trigger AS $$
DECLARE
  current_clock TIMESTAMP(3);
  new_initialization_claim BOOLEAN;
  initialization_claim_disallowed_changed BOOLEAN;
  initialization_transition BOOLEAN;
BEGIN
  current_clock := clock_timestamp();
  new_initialization_claim :=
    NEW."initializationLeaseToken" IS NOT NULL
    AND NEW."initializationLeaseToken" IS DISTINCT FROM OLD."initializationLeaseToken";
  initialization_claim_disallowed_changed :=
    (to_jsonb(OLD) - ARRAY[
      'initializationLeaseToken', 'initializationLeaseExpiresAt', 'updatedAt'
    ]::text[])
      IS DISTINCT FROM
    (to_jsonb(NEW) - ARRAY[
      'initializationLeaseToken', 'initializationLeaseExpiresAt', 'updatedAt'
    ]::text[]);
  initialization_transition :=
    OLD."state" = 'STAGED' AND OLD."providerLifecycle" = 'ALLOCATING'
    AND NEW."state" = 'UPLOADING' AND NEW."providerLifecycle" = 'MULTIPART';

  IF OLD."clientEvidenceId" IS DISTINCT FROM NEW."clientEvidenceId"
     OR OLD."initIdempotencyKey" IS DISTINCT FROM NEW."initIdempotencyKey"
     OR OLD."initRequestHash" IS DISTINCT FROM NEW."initRequestHash"
     OR OLD."facilityId" IS DISTINCT FROM NEW."facilityId"
     OR OLD."userId" IS DISTINCT FROM NEW."userId"
     OR OLD."deviceId" IS DISTINCT FROM NEW."deviceId"
     OR OLD."entityType" IS DISTINCT FROM NEW."entityType"
     OR OLD."entityId" IS DISTINCT FROM NEW."entityId"
     OR OLD."fileName" IS DISTINCT FROM NEW."fileName"
     OR OLD."declaredMimeType" IS DISTINCT FROM NEW."declaredMimeType"
     OR OLD."byteSize" IS DISTINCT FROM NEW."byteSize"
     OR OLD."declaredSha256" IS DISTINCT FROM NEW."declaredSha256" THEN
    RAISE EXCEPTION 'mobile attachment client evidence identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."clientUploadTokenHash" IS NOT NULL
     AND NEW."clientUploadTokenHash" IS DISTINCT FROM OLD."clientUploadTokenHash" THEN
    RAISE EXCEPTION 'mobile attachment client upload token hash is immutable' USING ERRCODE = '23514';
  END IF;
  IF (NEW."initializationLeaseToken" IS NULL) <>
     (NEW."initializationLeaseExpiresAt" IS NULL) THEN
    RAISE EXCEPTION 'mobile attachment initialization lease pair is invalid' USING ERRCODE = '23514';
  END IF;
  IF NEW."initializationLeaseToken" IS NOT NULL
     AND (NEW."cleanupLeaseToken" IS NOT NULL OR NEW."completionLeaseToken" IS NOT NULL) THEN
    RAISE EXCEPTION 'mobile attachment provider leases are mutually exclusive' USING ERRCODE = '23514';
  END IF;

  IF new_initialization_claim THEN
    IF OLD."state" NOT IN ('STAGED', 'UPLOADING')
       OR OLD."providerLifecycle" NOT IN ('ALLOCATING', 'MULTIPART')
       OR (OLD."initializationLeaseExpiresAt" IS NOT NULL
           AND OLD."initializationLeaseExpiresAt" > current_clock)
       OR NEW."initializationLeaseExpiresAt" <= current_clock
       OR NEW."cleanupLeaseToken" IS NOT NULL
       OR NEW."completionLeaseToken" IS NOT NULL
       OR initialization_claim_disallowed_changed THEN
      RAISE EXCEPTION 'mobile attachment initialization claim is invalid' USING ERRCODE = '23514';
    END IF;
  END IF;

  IF OLD."clientUploadTokenHash" IS NULL AND NEW."clientUploadTokenHash" IS NOT NULL
     AND NOT (
       OLD."state" = 'STAGED' AND NEW."state" = 'STAGED'
       AND OLD."providerLifecycle" = 'ALLOCATING' AND NEW."providerLifecycle" = 'ALLOCATING'
       AND OLD."initializationLeaseToken" IS NOT NULL
       AND OLD."initializationLeaseExpiresAt" > current_clock
       AND NEW."initializationLeaseToken" = OLD."initializationLeaseToken"
       AND NEW."initializationLeaseExpiresAt" = OLD."initializationLeaseExpiresAt"
     ) THEN
    RAISE EXCEPTION 'mobile attachment client upload token requires a live initialization owner' USING ERRCODE = '23514';
  END IF;

  IF initialization_transition AND NOT (
    OLD."initializationLeaseToken" IS NOT NULL
    AND OLD."initializationLeaseExpiresAt" > current_clock
    AND NEW."initializationLeaseToken" = OLD."initializationLeaseToken"
    AND NEW."initializationLeaseExpiresAt" = OLD."initializationLeaseExpiresAt"
  ) THEN
    RAISE EXCEPTION 'mobile attachment provider allocation requires a live initialization owner' USING ERRCODE = '23514';
  END IF;

  IF OLD."initializationLeaseToken" IS NOT NULL
     AND NEW."initializationLeaseToken" IS NULL
     AND NOT (
       NOT initialization_claim_disallowed_changed
     ) THEN
    RAISE EXCEPTION 'mobile attachment initialization lease cannot be cleared without live ownership' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "c_mobile_attachment_init_idempotency_guard"
BEFORE UPDATE ON "mobile_attachment_uploads"
FOR EACH ROW EXECUTE FUNCTION "mobile_attachment_init_idempotency_guard"();
