CREATE TYPE "MobileSyncBatchStatus" AS ENUM ('ACCEPTED', 'PROCESSING', 'COMPLETED');
CREATE TYPE "MobileSyncOperationStatus" AS ENUM ('ACCEPTED', 'PROCESSING', 'APPLIED', 'RETRYABLE', 'CONFLICT', 'REJECTED', 'QUARANTINED');
CREATE TYPE "MobileAttachmentUploadState" AS ENUM ('STAGED', 'UPLOADING', 'UPLOADED', 'PENDING_SCAN', 'SCANNING', 'QUARANTINED', 'AVAILABLE', 'REJECTED');
CREATE TYPE "MobileDeletionRequestStatus" AS ENUM ('PSEUDONYMIZATION_PENDING', 'PROCESSING', 'COMPLETED', 'REJECTED');
CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE "users" ADD COLUMN "mobileDeletionRequestedAt" TIMESTAMP(3);

CREATE TABLE "mobile_sync_batches" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "deviceSessionId" TEXT NOT NULL,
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
    "lockToken" TEXT,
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
    "audienceType" TEXT NOT NULL,
    "audienceUserId" TEXT,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "serverVersion" TEXT NOT NULL,
    "tombstone" BOOLEAN NOT NULL DEFAULT false,
    "payload" JSONB NOT NULL,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "mobile_change_events_pkey" PRIMARY KEY ("sequence")
);

CREATE TABLE "mobile_sync_snapshots" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "authzFingerprint" TEXT NOT NULL,
    "watermark" BIGINT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "mobile_sync_snapshots_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "mobile_sync_snapshot_items" (
    "id" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "facilityId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "sortKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    CONSTRAINT "mobile_sync_snapshot_items_pkey" PRIMARY KEY ("id")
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
    "providerUploadIdCiphertext" TEXT NOT NULL,
    "uploadExpiresAt" TIMESTAMP(3) NOT NULL,
    "state" "MobileAttachmentUploadState" NOT NULL DEFAULT 'STAGED',
    "scannerStatus" TEXT NOT NULL DEFAULT 'UNAVAILABLE',
    "quarantineReason" TEXT,
    "completedAt" TIMESTAMP(3),
    "cleanupAttemptedAt" TIMESTAMP(3),
    "storageDeletedAt" TIMESTAMP(3),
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

CREATE UNIQUE INDEX "mobile_sync_batches_id_companyId_facilityId_userId_deviceId_key" ON "mobile_sync_batches"("id", "companyId", "facilityId", "userId", "deviceId");
CREATE INDEX "mobile_sync_batches_companyId_userId_acceptedAt_idx" ON "mobile_sync_batches"("companyId", "userId", "acceptedAt");
CREATE INDEX "mobile_sync_batches_companyId_deviceId_status_acceptedAt_idx" ON "mobile_sync_batches"("companyId", "deviceId", "status", "acceptedAt");

CREATE UNIQUE INDEX "mobile_sync_operations_opId_key" ON "mobile_sync_operations"("opId");
CREATE UNIQUE INDEX "mobile_sync_operations_companyId_idempotencyKey_key" ON "mobile_sync_operations"("companyId", "idempotencyKey");
CREATE UNIQUE INDEX "mobile_sync_operations_id_companyId_facilityId_key" ON "mobile_sync_operations"("id", "companyId", "facilityId");
CREATE INDEX "mobile_sync_operations_companyId_facilityId_status_availableAt_idx" ON "mobile_sync_operations"("companyId", "facilityId", "status", "availableAt");
CREATE INDEX "mobile_sync_operations_companyId_batchId_createdAt_idx" ON "mobile_sync_operations"("companyId", "batchId", "createdAt");
CREATE INDEX "mobile_sync_operations_companyId_entityType_entityId_createdAt_idx" ON "mobile_sync_operations"("companyId", "entityType", "entityId", "createdAt");

CREATE UNIQUE INDEX "mobile_change_events_id_key" ON "mobile_change_events"("id");
CREATE INDEX "mobile_change_events_companyId_facilityId_sequence_idx" ON "mobile_change_events"("companyId", "facilityId", "sequence");
CREATE INDEX "mobile_change_events_companyId_facilityId_audienceType_audienceUserId_sequence_idx" ON "mobile_change_events"("companyId", "facilityId", "audienceType", "audienceUserId", "sequence");
CREATE INDEX "mobile_change_events_companyId_entityType_entityId_sequence_idx" ON "mobile_change_events"("companyId", "entityType", "entityId", "sequence");

CREATE UNIQUE INDEX "mobile_sync_snapshots_id_companyId_facilityId_userId_key" ON "mobile_sync_snapshots"("id", "companyId", "facilityId", "userId");
CREATE INDEX "mobile_sync_snapshots_companyId_userId_expiresAt_idx" ON "mobile_sync_snapshots"("companyId", "userId", "expiresAt");
CREATE UNIQUE INDEX "mobile_sync_snapshot_items_snapshotId_sortKey_key" ON "mobile_sync_snapshot_items"("snapshotId", "sortKey");
CREATE INDEX "mobile_sync_snapshot_items_companyId_snapshotId_sortKey_idx" ON "mobile_sync_snapshot_items"("companyId", "snapshotId", "sortKey");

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
  ADD CONSTRAINT "mobile_sync_operations_batch_company_facility_user_device_fkey" FOREIGN KEY ("batchId", "companyId", "facilityId", "userId", "deviceId") REFERENCES "mobile_sync_batches"("id", "companyId", "facilityId", "userId", "deviceId") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "mobile_change_events"
  ADD CONSTRAINT "mobile_change_events_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_change_events_facility_company_fkey" FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities"("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_change_events_operation_company_facility_fkey" FOREIGN KEY ("operationId", "companyId", "facilityId") REFERENCES "mobile_sync_operations"("id", "companyId", "facilityId") ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_change_events_audience_user_company_fkey" FOREIGN KEY ("audienceUserId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "mobile_sync_snapshots"
  ADD CONSTRAINT "mobile_sync_snapshots_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_sync_snapshots_facility_company_fkey" FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities"("id", "companyId") ON DELETE CASCADE ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_sync_snapshots_user_company_fkey" FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "mobile_sync_snapshot_items"
  ADD CONSTRAINT "mobile_sync_snapshot_items_snapshot_scope_fkey" FOREIGN KEY ("snapshotId", "companyId", "facilityId", "userId") REFERENCES "mobile_sync_snapshots"("id", "companyId", "facilityId", "userId") ON DELETE CASCADE ON UPDATE NO ACTION;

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
  IF OLD."id" IS DISTINCT FROM NEW."id"
     OR OLD."opId" IS DISTINCT FROM NEW."opId"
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
  IF OLD."status" IS DISTINCT FROM NEW."status" AND NOT (
       (OLD."status" = 'ACCEPTED' AND NEW."status" = 'PROCESSING')
    OR (OLD."status" = 'RETRYABLE' AND NEW."status" = 'PROCESSING')
    OR (OLD."status" = 'PROCESSING' AND NEW."status" IN ('APPLIED', 'RETRYABLE', 'CONFLICT', 'REJECTED', 'QUARANTINED'))
  ) THEN
    RAISE EXCEPTION 'mobile sync operation lifecycle transition is invalid' USING ERRCODE = '23514';
  END IF;
  IF NEW."attemptCount" < OLD."attemptCount" OR NEW."attemptCount" > OLD."attemptCount" + 1 THEN
    RAISE EXCEPTION 'mobile sync operation attempt count is not monotonic' USING ERRCODE = '23514';
  END IF;
  IF NEW."status" = 'PROCESSING' AND NEW."lockToken" IS NULL THEN
    RAISE EXCEPTION 'mobile sync processing lock token is required' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'PROCESSING' AND NEW."status" <> 'PROCESSING' AND NEW."lockToken" IS NOT NULL THEN
    RAISE EXCEPTION 'mobile sync processing lock token must be cleared' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IS NOT DISTINCT FROM NEW."status" AND OLD."lockToken" IS DISTINCT FROM NEW."lockToken" THEN
    RAISE EXCEPTION 'mobile sync processing lock token changed outside a lifecycle transition' USING ERRCODE = '23514';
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
     OR OLD."deviceSessionId" IS DISTINCT FROM NEW."deviceSessionId"
     OR OLD."protocolVersion" IS DISTINCT FROM NEW."protocolVersion"
     OR OLD."schemaVersion" IS DISTINCT FROM NEW."schemaVersion"
     OR OLD."authzFingerprint" IS DISTINCT FROM NEW."authzFingerprint"
     OR OLD."leaseId" IS DISTINCT FROM NEW."leaseId"
     OR OLD."clientTimestamp" IS DISTINCT FROM NEW."clientTimestamp" THEN
    RAISE EXCEPTION 'mobile sync batch identity and payload are immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IS DISTINCT FROM NEW."status" AND NOT (
       (OLD."status" = 'ACCEPTED' AND NEW."status" = 'PROCESSING')
    OR (OLD."status" = 'PROCESSING' AND NEW."status" = 'COMPLETED')
  ) THEN
    RAISE EXCEPTION 'mobile sync batch lifecycle transition is invalid' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "mobile_sync_batch_immutable_trigger"
BEFORE UPDATE ON "mobile_sync_batches"
FOR EACH ROW EXECUTE FUNCTION "mobile_sync_batch_immutable_guard"();

CREATE FUNCTION "mobile_change_event_immutable_guard"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'mobile change events are immutable' USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "mobile_change_event_immutable_trigger"
BEFORE UPDATE OR DELETE ON "mobile_change_events"
FOR EACH ROW EXECUTE FUNCTION "mobile_change_event_immutable_guard"();

CREATE FUNCTION "mobile_sync_snapshot_immutable_guard"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'mobile sync snapshots are immutable' USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "mobile_sync_snapshot_immutable_trigger"
BEFORE UPDATE ON "mobile_sync_snapshots"
FOR EACH ROW EXECUTE FUNCTION "mobile_sync_snapshot_immutable_guard"();

CREATE TRIGGER "mobile_sync_snapshot_item_immutable_trigger"
BEFORE UPDATE ON "mobile_sync_snapshot_items"
FOR EACH ROW EXECUTE FUNCTION "mobile_sync_snapshot_immutable_guard"();

CREATE FUNCTION "mobile_work_order_change_feed"() RETURNS trigger AS $$
DECLARE
  row_data "work_orders"%ROWTYPE;
  is_tombstone BOOLEAN;
  facility_payload JSONB;
  requester_payload JSONB;
BEGIN
  IF TG_OP = 'DELETE' THEN
    row_data := OLD;
  ELSE
    row_data := NEW;
  END IF;
  IF row_data."facilityId" IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  is_tombstone := TG_OP = 'DELETE'
    OR row_data."deletedAt" IS NOT NULL
    OR row_data."status"::text = 'CANCELLED';
  facility_payload := CASE WHEN is_tombstone THEN
    jsonb_build_object('id', row_data."id", 'reason', 'ENTITY_REMOVED')
  ELSE
    jsonb_build_object(
      'id', row_data."id",
      'status', row_data."status"::text,
      'version', row_data."version",
      'title', row_data."title",
      'priority', row_data."priority"::text,
      'dueDate', row_data."dueDate",
      'assignedToId', row_data."assignedToId"
    )
  END;
  requester_payload := facility_payload - 'assignedToId';

  INSERT INTO "mobile_change_events" (
    "id", "companyId", "facilityId", "audienceType", "audienceUserId",
    "entityType", "entityId", "serverVersion", "tombstone", "payload"
  ) VALUES (
    gen_random_uuid()::text, row_data."companyId", row_data."facilityId", 'FACILITY', NULL,
    'WorkOrder', row_data."id", row_data."version"::text, is_tombstone, facility_payload
  );

  IF row_data."assignedToId" IS NOT NULL THEN
    INSERT INTO "mobile_change_events" (
      "id", "companyId", "facilityId", "audienceType", "audienceUserId",
      "entityType", "entityId", "serverVersion", "tombstone", "payload"
    ) VALUES (
      gen_random_uuid()::text, row_data."companyId", row_data."facilityId", 'ASSIGNEE', row_data."assignedToId",
      'WorkOrder', row_data."id", row_data."version"::text, is_tombstone, facility_payload
    );
  END IF;

  IF row_data."createdById" IS NOT NULL THEN
    INSERT INTO "mobile_change_events" (
      "id", "companyId", "facilityId", "audienceType", "audienceUserId",
      "entityType", "entityId", "serverVersion", "tombstone", "payload"
    ) VALUES (
      gen_random_uuid()::text, row_data."companyId", row_data."facilityId", 'REQUESTER', row_data."createdById",
      'WorkOrder', row_data."id", row_data."version"::text, is_tombstone, requester_payload
    );
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD."assignedToId" IS NOT NULL
     AND OLD."assignedToId" IS DISTINCT FROM NEW."assignedToId" THEN
    INSERT INTO "mobile_change_events" (
      "id", "companyId", "facilityId", "audienceType", "audienceUserId",
      "entityType", "entityId", "serverVersion", "tombstone", "payload"
    ) VALUES (
      gen_random_uuid()::text, OLD."companyId", OLD."facilityId", 'ASSIGNEE', OLD."assignedToId",
      'WorkOrder', OLD."id", NEW."version"::text, true,
      jsonb_build_object('id', OLD."id", 'reason', 'VISIBILITY_REVOKED')
    );
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "mobile_work_order_change_feed_trigger"
AFTER INSERT OR UPDATE OR DELETE ON "work_orders"
FOR EACH ROW EXECUTE FUNCTION "mobile_work_order_change_feed"();

CREATE FUNCTION "mobile_checklist_change_feed"() RETURNS trigger AS $$
DECLARE
  row_data "work_order_checklists"%ROWTYPE;
  parent "work_orders"%ROWTYPE;
  is_tombstone BOOLEAN;
  event_payload JSONB;
BEGIN
  IF TG_OP = 'DELETE' THEN
    row_data := OLD;
  ELSE
    row_data := NEW;
  END IF;
  SELECT * INTO parent FROM "work_orders" WHERE "id" = row_data."workOrderId";
  IF parent."facilityId" IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  is_tombstone := TG_OP = 'DELETE' OR parent."deletedAt" IS NOT NULL OR parent."status"::text = 'CANCELLED';
  event_payload := CASE WHEN is_tombstone THEN
    jsonb_build_object('id', row_data."id", 'workOrderId', row_data."workOrderId", 'reason', 'ENTITY_REMOVED')
  ELSE
    jsonb_build_object(
      'id', row_data."id",
      'workOrderId', row_data."workOrderId",
      'description', row_data."description",
      'isCompleted', row_data."isCompleted",
      'sortOrder', row_data."sortOrder"
    )
  END;

  INSERT INTO "mobile_change_events" (
    "id", "companyId", "facilityId", "audienceType", "audienceUserId",
    "entityType", "entityId", "serverVersion", "tombstone", "payload"
  ) VALUES (
    gen_random_uuid()::text, parent."companyId", parent."facilityId", 'FACILITY', NULL,
    'WorkOrderChecklist', row_data."id", parent."version"::text, is_tombstone, event_payload
  );
  IF parent."assignedToId" IS NOT NULL THEN
    INSERT INTO "mobile_change_events" (
      "id", "companyId", "facilityId", "audienceType", "audienceUserId",
      "entityType", "entityId", "serverVersion", "tombstone", "payload"
    ) VALUES (
      gen_random_uuid()::text, parent."companyId", parent."facilityId", 'ASSIGNEE', parent."assignedToId",
      'WorkOrderChecklist', row_data."id", parent."version"::text, is_tombstone, event_payload
    );
  END IF;
  IF parent."createdById" IS NOT NULL THEN
    INSERT INTO "mobile_change_events" (
      "id", "companyId", "facilityId", "audienceType", "audienceUserId",
      "entityType", "entityId", "serverVersion", "tombstone", "payload"
    ) VALUES (
      gen_random_uuid()::text, parent."companyId", parent."facilityId", 'REQUESTER', parent."createdById",
      'WorkOrderChecklist', row_data."id", parent."version"::text, is_tombstone, event_payload
    );
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "mobile_checklist_change_feed_trigger"
AFTER INSERT OR UPDATE OR DELETE ON "work_order_checklists"
FOR EACH ROW EXECUTE FUNCTION "mobile_checklist_change_feed"();

CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE "time_entries"
  ADD CONSTRAINT "time_entries_no_user_overlap" EXCLUDE USING gist (
    "companyId" WITH =,
    "userId" WITH =,
    tsrange("startTime", COALESCE("endTime", 'infinity'::timestamp), '[)') WITH &&
  ) WHERE ("userId" IS NOT NULL);
