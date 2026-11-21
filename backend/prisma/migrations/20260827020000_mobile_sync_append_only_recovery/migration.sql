-- Recovery is an append-only protocol. Terminal sync operations and their
-- signed wire identity remain immutable; user intent is recorded separately.
CREATE TYPE "MobileSyncRecoveryAction" AS ENUM ('RETRY', 'DEFER', 'CORRECT', 'OMIT');
CREATE TYPE "MobileSyncRecoveryOutcome" AS ENUM ('REQUEUED', 'DEFERRED', 'CORRECTION_REQUIRED', 'OMITTED');

ALTER TABLE "mobile_sync_operations"
  ADD COLUMN "correctionForOperationId" TEXT;

CREATE UNIQUE INDEX "mobile_sync_operations_opId_companyId_facilityId_userId_deviceId_key"
  ON "mobile_sync_operations"("opId", "companyId", "facilityId", "userId", "deviceId");
CREATE UNIQUE INDEX "mobile_sync_operations_id_companyId_facilityId_userId_deviceId_key"
  ON "mobile_sync_operations"("id", "companyId", "facilityId", "userId", "deviceId");
CREATE UNIQUE INDEX "mobile_sync_operations_correctionForOperationId_companyId_facilityId_userId_deviceId_key"
  ON "mobile_sync_operations"("correctionForOperationId", "companyId", "facilityId", "userId", "deviceId");

ALTER TABLE "mobile_sync_operations"
  ADD CONSTRAINT "mobile_sync_operations_correction_scope_fkey"
  FOREIGN KEY ("correctionForOperationId", "companyId", "facilityId", "userId", "deviceId")
  REFERENCES "mobile_sync_operations"("opId", "companyId", "facilityId", "userId", "deviceId")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE TABLE "mobile_sync_recovery_receipts" (
  "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  "companyId" TEXT NOT NULL,
  "facilityId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "deviceId" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "action" "MobileSyncRecoveryAction" NOT NULL,
  "outcome" "MobileSyncRecoveryOutcome" NOT NULL,
  "originalOperationId" TEXT NOT NULL,
  "successorOperationId" TEXT,
  "response" JSONB NOT NULL,
  "responseHash" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolvedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "mobile_sync_recovery_receipts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "mobile_sync_recovery_receipts_request_hash_check"
    CHECK ("requestHash" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "mobile_sync_recovery_receipts_response_hash_check"
    CHECK ("responseHash" ~ '^[a-f0-9]{64}$'),
  CONSTRAINT "mobile_sync_recovery_receipts_successor_action_check"
    CHECK ("successorOperationId" IS NULL OR "action" = 'CORRECT')
);

CREATE UNIQUE INDEX "mobile_sync_recovery_receipts_companyId_userId_deviceId_idempotencyKey_key"
  ON "mobile_sync_recovery_receipts"("companyId", "userId", "deviceId", "idempotencyKey");
CREATE INDEX "mobile_sync_recovery_receipts_companyId_facilityId_originalOperationId_createdAt_idx"
  ON "mobile_sync_recovery_receipts"("companyId", "facilityId", "originalOperationId", "createdAt");
CREATE INDEX "mobile_sync_recovery_receipts_companyId_successorOperationId_idx"
  ON "mobile_sync_recovery_receipts"("companyId", "successorOperationId");

ALTER TABLE "mobile_sync_recovery_receipts"
  ADD CONSTRAINT "mobile_sync_recovery_receipts_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "companies"("id")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_sync_recovery_receipts_facility_company_fkey"
    FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities"("id", "companyId")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_sync_recovery_receipts_user_company_fkey"
    FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_sync_recovery_receipts_device_company_user_fkey"
    FOREIGN KEY ("deviceId", "companyId", "userId") REFERENCES "mobile_devices"("id", "companyId", "userId")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_sync_recovery_receipts_original_operation_scope_fkey"
    FOREIGN KEY ("originalOperationId", "companyId", "facilityId", "userId", "deviceId")
    REFERENCES "mobile_sync_operations"("id", "companyId", "facilityId", "userId", "deviceId")
    ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_sync_recovery_receipts_successor_operation_scope_fkey"
    FOREIGN KEY ("successorOperationId", "companyId", "facilityId", "userId", "deviceId")
    REFERENCES "mobile_sync_operations"("id", "companyId", "facilityId", "userId", "deviceId")
    ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE FUNCTION "mobile_sync_recovery_receipt_immutable_guard"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'mobile sync recovery receipts are immutable' USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "mobile_sync_recovery_receipt_immutable_trigger"
BEFORE UPDATE OR DELETE ON "mobile_sync_recovery_receipts"
FOR EACH ROW EXECUTE FUNCTION "mobile_sync_recovery_receipt_immutable_guard"();

CREATE FUNCTION "mobile_sync_operation_correction_lineage_guard"() RETURNS trigger AS $$
BEGIN
  IF OLD."correctionForOperationId" IS DISTINCT FROM NEW."correctionForOperationId" THEN
    RAISE EXCEPTION 'mobile sync correction lineage is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'RETRYABLE' AND NEW."status" = 'RETRYABLE'
     AND (to_jsonb(OLD) - 'availableAt' - 'updatedAt')
       IS DISTINCT FROM (to_jsonb(NEW) - 'availableAt' - 'updatedAt') THEN
    RAISE EXCEPTION 'mobile sync retry scheduling may only change availableAt' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "mobile_sync_operation_correction_lineage_trigger"
BEFORE UPDATE ON "mobile_sync_operations"
FOR EACH ROW EXECUTE FUNCTION "mobile_sync_operation_correction_lineage_guard"();
