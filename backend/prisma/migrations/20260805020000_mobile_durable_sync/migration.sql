CREATE TYPE "MobileSyncBatchStatus" AS ENUM ('ACCEPTED', 'PROCESSING', 'COMPLETED');
CREATE TYPE "MobileSyncOperationStatus" AS ENUM ('ACCEPTED', 'PROCESSING', 'APPLIED', 'RETRYABLE', 'CONFLICT', 'REJECTED', 'QUARANTINED');
CREATE TYPE "MobileAttachmentUploadState" AS ENUM ('STAGED', 'UPLOADING', 'UPLOADED', 'PENDING_SCAN', 'SCANNING', 'QUARANTINED', 'AVAILABLE', 'REJECTED');
CREATE TYPE "MobileDeletionRequestStatus" AS ENUM ('PSEUDONYMIZATION_PENDING', 'PROCESSING', 'COMPLETED', 'REJECTED');

CREATE TABLE "mobile_sync_batches" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "protocolVersion" INTEGER NOT NULL,
    "schemaVersion" INTEGER NOT NULL,
    "authzFingerprint" TEXT NOT NULL,
    "leaseId" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "operationOrder" JSONB NOT NULL,
    "status" "MobileSyncBatchStatus" NOT NULL DEFAULT 'ACCEPTED',
    "clientTimestamp" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "mobile_sync_batches_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "mobile_sync_operations" (
    "id" TEXT NOT NULL,
    "opId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "operationType" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "baseVersion" TEXT,
    "batchOrder" INTEGER NOT NULL,
    "dependencyIds" JSONB NOT NULL,
    "payload" JSONB NOT NULL,
    "clientTimestamp" TIMESTAMP(3) NOT NULL,
    "status" "MobileSyncOperationStatus" NOT NULL DEFAULT 'ACCEPTED',
    "attemptCount" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" TIMESTAMP(3),
    "processedAt" TIMESTAMP(3),
    "retryAfterSeconds" INTEGER,
    "serverVersion" TEXT,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "mobile_sync_operations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "mobile_sync_operations_retry_after_check" CHECK ("retryAfterSeconds" IS NULL OR ("retryAfterSeconds" >= 0 AND "retryAfterSeconds" <= 300)),
    CONSTRAINT "mobile_sync_operations_attempt_count_check" CHECK ("attemptCount" >= 0)
);

CREATE TABLE "mobile_change_events" (
    "sequence" BIGSERIAL NOT NULL,
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "operationId" TEXT,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "serverVersion" TEXT NOT NULL,
    "tombstone" BOOLEAN NOT NULL DEFAULT false,
    "payload" JSONB NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "mobile_change_events_pkey" PRIMARY KEY ("sequence")
);

CREATE TABLE "mobile_attachment_uploads" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "declaredMimeType" TEXT NOT NULL,
    "detectedMimeType" TEXT,
    "byteSize" BIGINT NOT NULL,
    "declaredSha256" TEXT NOT NULL,
    "observedSha256" TEXT,
    "objectKey" TEXT NOT NULL,
    "providerUploadHash" TEXT NOT NULL,
    "state" "MobileAttachmentUploadState" NOT NULL DEFAULT 'STAGED',
    "scannerStatus" TEXT NOT NULL DEFAULT 'UNAVAILABLE',
    "quarantineReason" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "mobile_attachment_uploads_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "mobile_attachment_uploads_size_check" CHECK ("byteSize" > 0)
);

CREATE TABLE "mobile_deletion_requests" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "status" "MobileDeletionRequestStatus" NOT NULL DEFAULT 'PSEUDONYMIZATION_PENDING',
    "reason" TEXT,
    "legalHold" BOOLEAN NOT NULL DEFAULT false,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processingAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "mobile_deletion_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "mobile_sync_batches_id_companyId_userId_deviceId_key" ON "mobile_sync_batches"("id", "companyId", "userId", "deviceId");
CREATE INDEX "mobile_sync_batches_companyId_userId_acceptedAt_idx" ON "mobile_sync_batches"("companyId", "userId", "acceptedAt");
CREATE INDEX "mobile_sync_batches_companyId_deviceId_status_acceptedAt_idx" ON "mobile_sync_batches"("companyId", "deviceId", "status", "acceptedAt");

CREATE UNIQUE INDEX "mobile_sync_operations_opId_key" ON "mobile_sync_operations"("opId");
CREATE UNIQUE INDEX "mobile_sync_operations_companyId_idempotencyKey_key" ON "mobile_sync_operations"("companyId", "idempotencyKey");
CREATE UNIQUE INDEX "mobile_sync_operations_id_companyId_key" ON "mobile_sync_operations"("id", "companyId");
CREATE INDEX "mobile_sync_operations_companyId_facilityId_status_availableAt_idx" ON "mobile_sync_operations"("companyId", "facilityId", "status", "availableAt");
CREATE INDEX "mobile_sync_operations_companyId_batchId_createdAt_idx" ON "mobile_sync_operations"("companyId", "batchId", "createdAt");
CREATE INDEX "mobile_sync_operations_companyId_entityType_entityId_createdAt_idx" ON "mobile_sync_operations"("companyId", "entityType", "entityId", "createdAt");

CREATE UNIQUE INDEX "mobile_change_events_id_key" ON "mobile_change_events"("id");
CREATE INDEX "mobile_change_events_companyId_facilityId_sequence_idx" ON "mobile_change_events"("companyId", "facilityId", "sequence");
CREATE INDEX "mobile_change_events_companyId_entityType_entityId_sequence_idx" ON "mobile_change_events"("companyId", "entityType", "entityId", "sequence");

CREATE UNIQUE INDEX "mobile_attachment_uploads_id_companyId_userId_deviceId_key" ON "mobile_attachment_uploads"("id", "companyId", "userId", "deviceId");
CREATE INDEX "mobile_attachment_uploads_companyId_facilityId_state_createdAt_idx" ON "mobile_attachment_uploads"("companyId", "facilityId", "state", "createdAt");
CREATE INDEX "mobile_attachment_uploads_companyId_userId_createdAt_idx" ON "mobile_attachment_uploads"("companyId", "userId", "createdAt");

CREATE UNIQUE INDEX "mobile_deletion_requests_companyId_userId_key" ON "mobile_deletion_requests"("companyId", "userId");
CREATE UNIQUE INDEX "mobile_deletion_requests_id_companyId_userId_key" ON "mobile_deletion_requests"("id", "companyId", "userId");
CREATE INDEX "mobile_deletion_requests_companyId_status_requestedAt_idx" ON "mobile_deletion_requests"("companyId", "status", "requestedAt");

ALTER TABLE "mobile_sync_batches"
  ADD CONSTRAINT "mobile_sync_batches_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_sync_batches_facility_company_fkey" FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities"("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_sync_batches_user_company_fkey" FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_sync_batches_device_company_user_fkey" FOREIGN KEY ("deviceId", "companyId", "userId") REFERENCES "mobile_devices"("id", "companyId", "userId") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "mobile_sync_operations"
  ADD CONSTRAINT "mobile_sync_operations_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_sync_operations_facility_company_fkey" FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities"("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_sync_operations_user_company_fkey" FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_sync_operations_device_company_user_fkey" FOREIGN KEY ("deviceId", "companyId", "userId") REFERENCES "mobile_devices"("id", "companyId", "userId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_sync_operations_batch_company_user_device_fkey" FOREIGN KEY ("batchId", "companyId", "userId", "deviceId") REFERENCES "mobile_sync_batches"("id", "companyId", "userId", "deviceId") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "mobile_change_events"
  ADD CONSTRAINT "mobile_change_events_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_change_events_facility_company_fkey" FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities"("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_change_events_operation_company_fkey" FOREIGN KEY ("operationId", "companyId") REFERENCES "mobile_sync_operations"("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "mobile_attachment_uploads"
  ADD CONSTRAINT "mobile_attachment_uploads_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_attachment_uploads_facility_company_fkey" FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities"("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_attachment_uploads_user_company_fkey" FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_attachment_uploads_device_company_user_fkey" FOREIGN KEY ("deviceId", "companyId", "userId") REFERENCES "mobile_devices"("id", "companyId", "userId") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "mobile_deletion_requests"
  ADD CONSTRAINT "mobile_deletion_requests_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_deletion_requests_user_company_fkey" FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_deletion_requests_device_company_user_fkey" FOREIGN KEY ("deviceId", "companyId", "userId") REFERENCES "mobile_devices"("id", "companyId", "userId") ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE FUNCTION "mobile_sync_operation_immutable_guard"() RETURNS trigger AS $$
BEGIN
  IF OLD."opId" IS DISTINCT FROM NEW."opId"
     OR OLD."payloadHash" IS DISTINCT FROM NEW."payloadHash"
     OR OLD."idempotencyKey" IS DISTINCT FROM NEW."idempotencyKey"
     OR OLD."batchId" IS DISTINCT FROM NEW."batchId"
     OR OLD."companyId" IS DISTINCT FROM NEW."companyId"
     OR OLD."facilityId" IS DISTINCT FROM NEW."facilityId"
     OR OLD."userId" IS DISTINCT FROM NEW."userId"
     OR OLD."deviceId" IS DISTINCT FROM NEW."deviceId"
     OR OLD."operationType" IS DISTINCT FROM NEW."operationType"
     OR OLD."entityType" IS DISTINCT FROM NEW."entityType"
     OR OLD."entityId" IS DISTINCT FROM NEW."entityId"
     OR OLD."baseVersion" IS DISTINCT FROM NEW."baseVersion"
     OR OLD."batchOrder" IS DISTINCT FROM NEW."batchOrder"
     OR OLD."dependencyIds" IS DISTINCT FROM NEW."dependencyIds"
     OR OLD."payload" IS DISTINCT FROM NEW."payload"
     OR OLD."clientTimestamp" IS DISTINCT FROM NEW."clientTimestamp" THEN
    RAISE EXCEPTION 'mobile sync operation identity and payload hash are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "mobile_sync_operation_immutable_trigger"
BEFORE UPDATE ON "mobile_sync_operations"
FOR EACH ROW EXECUTE FUNCTION "mobile_sync_operation_immutable_guard"();

CREATE FUNCTION "mobile_sync_batch_immutable_guard"() RETURNS trigger AS $$
BEGIN
  IF OLD."id" IS DISTINCT FROM NEW."id"
     OR OLD."payloadHash" IS DISTINCT FROM NEW."payloadHash"
     OR OLD."operationOrder" IS DISTINCT FROM NEW."operationOrder"
     OR OLD."companyId" IS DISTINCT FROM NEW."companyId"
     OR OLD."facilityId" IS DISTINCT FROM NEW."facilityId"
     OR OLD."userId" IS DISTINCT FROM NEW."userId"
     OR OLD."deviceId" IS DISTINCT FROM NEW."deviceId"
     OR OLD."protocolVersion" IS DISTINCT FROM NEW."protocolVersion"
     OR OLD."schemaVersion" IS DISTINCT FROM NEW."schemaVersion"
     OR OLD."authzFingerprint" IS DISTINCT FROM NEW."authzFingerprint"
     OR OLD."leaseId" IS DISTINCT FROM NEW."leaseId"
     OR OLD."clientTimestamp" IS DISTINCT FROM NEW."clientTimestamp" THEN
    RAISE EXCEPTION 'mobile sync batch identity and payload are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "mobile_sync_batch_immutable_trigger"
BEFORE UPDATE ON "mobile_sync_batches"
FOR EACH ROW EXECUTE FUNCTION "mobile_sync_batch_immutable_guard"();
