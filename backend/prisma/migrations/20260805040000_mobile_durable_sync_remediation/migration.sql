CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "users"
  ADD COLUMN "mobileDeletionRequestedAt" TIMESTAMP(3);

ALTER TABLE "mobile_sync_batches"
  ADD COLUMN "deviceSessionId" TEXT;

UPDATE "mobile_sync_batches" AS batch
SET "deviceSessionId" = device."sessionId"
FROM "mobile_devices" AS device
WHERE device."id" = batch."deviceId"
  AND device."companyId" = batch."companyId"
  AND device."userId" = batch."userId";

ALTER TABLE "mobile_sync_batches"
  ALTER COLUMN "deviceSessionId" SET NOT NULL;

ALTER TABLE "mobile_sync_operations"
  ADD COLUMN "lockToken" TEXT;

ALTER TABLE "mobile_change_events"
  ADD COLUMN "audienceType" TEXT NOT NULL DEFAULT 'FACILITY',
  ADD COLUMN "audienceUserId" TEXT;

ALTER TABLE "mobile_change_events"
  ALTER COLUMN "audienceType" DROP DEFAULT;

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

ALTER TABLE "mobile_attachment_uploads"
  ADD COLUMN "providerUploadIdCiphertext" TEXT,
  ADD COLUMN "uploadExpiresAt" TIMESTAMP(3),
  ADD COLUMN "cleanupAttemptedAt" TIMESTAMP(3),
  ADD COLUMN "storageDeletedAt" TIMESTAMP(3);

UPDATE "mobile_attachment_uploads"
SET "providerUploadIdCiphertext" = 'migration-unavailable',
    "uploadExpiresAt" = COALESCE("completedAt", "createdAt"),
    "state" = CASE WHEN "state" = 'UPLOADING' THEN 'REJECTED'::"MobileAttachmentUploadState" ELSE "state" END,
    "quarantineReason" = CASE
      WHEN "state" = 'UPLOADING' THEN 'MIGRATION_PROVIDER_STATE_UNRECOVERABLE'
      ELSE "quarantineReason"
    END;

ALTER TABLE "mobile_attachment_uploads"
  ALTER COLUMN "providerUploadIdCiphertext" SET NOT NULL,
  ALTER COLUMN "uploadExpiresAt" SET NOT NULL;

ALTER TABLE "mobile_sync_operations"
  DROP CONSTRAINT "mobile_sync_operations_batch_company_user_device_fkey";

ALTER TABLE "mobile_change_events"
  DROP CONSTRAINT "mobile_change_events_operation_company_fkey";

DROP INDEX "mobile_sync_batches_id_companyId_userId_deviceId_key";
DROP INDEX "mobile_sync_operations_id_companyId_key";

CREATE UNIQUE INDEX "mobile_sync_batches_id_companyId_facilityId_userId_deviceId_key"
  ON "mobile_sync_batches"("id", "companyId", "facilityId", "userId", "deviceId");
CREATE UNIQUE INDEX "mobile_sync_operations_id_companyId_facilityId_key"
  ON "mobile_sync_operations"("id", "companyId", "facilityId");
CREATE INDEX "mobile_change_events_companyId_facilityId_audienceType_audienceUserId_sequence_idx"
  ON "mobile_change_events"("companyId", "facilityId", "audienceType", "audienceUserId", "sequence");
CREATE UNIQUE INDEX "mobile_sync_snapshots_id_companyId_facilityId_userId_key"
  ON "mobile_sync_snapshots"("id", "companyId", "facilityId", "userId");
CREATE INDEX "mobile_sync_snapshots_companyId_userId_expiresAt_idx"
  ON "mobile_sync_snapshots"("companyId", "userId", "expiresAt");
CREATE UNIQUE INDEX "mobile_sync_snapshot_items_snapshotId_sortKey_key"
  ON "mobile_sync_snapshot_items"("snapshotId", "sortKey");
CREATE INDEX "mobile_sync_snapshot_items_companyId_snapshotId_sortKey_idx"
  ON "mobile_sync_snapshot_items"("companyId", "snapshotId", "sortKey");

ALTER TABLE "mobile_sync_operations"
  ADD CONSTRAINT "mobile_sync_operations_batch_company_facility_user_device_fkey"
  FOREIGN KEY ("batchId", "companyId", "facilityId", "userId", "deviceId")
  REFERENCES "mobile_sync_batches"("id", "companyId", "facilityId", "userId", "deviceId")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "mobile_change_events"
  ADD CONSTRAINT "mobile_change_events_operation_company_facility_fkey"
  FOREIGN KEY ("operationId", "companyId", "facilityId")
  REFERENCES "mobile_sync_operations"("id", "companyId", "facilityId")
  ON DELETE RESTRICT ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_change_events_audience_user_company_fkey"
  FOREIGN KEY ("audienceUserId", "companyId")
  REFERENCES "users"("id", "companyId")
  ON DELETE RESTRICT ON UPDATE NO ACTION;

ALTER TABLE "mobile_sync_snapshots"
  ADD CONSTRAINT "mobile_sync_snapshots_companyId_fkey"
  FOREIGN KEY ("companyId") REFERENCES "companies"("id")
  ON DELETE CASCADE ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_sync_snapshots_facility_company_fkey"
  FOREIGN KEY ("facilityId", "companyId") REFERENCES "facilities"("id", "companyId")
  ON DELETE CASCADE ON UPDATE NO ACTION,
  ADD CONSTRAINT "mobile_sync_snapshots_user_company_fkey"
  FOREIGN KEY ("userId", "companyId") REFERENCES "users"("id", "companyId")
  ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "mobile_sync_snapshot_items"
  ADD CONSTRAINT "mobile_sync_snapshot_items_snapshot_scope_fkey"
  FOREIGN KEY ("snapshotId", "companyId", "facilityId", "userId")
  REFERENCES "mobile_sync_snapshots"("id", "companyId", "facilityId", "userId")
  ON DELETE CASCADE ON UPDATE NO ACTION;

CREATE OR REPLACE FUNCTION "mobile_sync_operation_immutable_guard"() RETURNS trigger AS $$
BEGIN
  IF OLD."status" IN ('APPLIED', 'CONFLICT', 'REJECTED', 'QUARANTINED')
     AND OLD IS DISTINCT FROM NEW THEN
    RAISE EXCEPTION 'mobile sync terminal operation row is immutable' USING ERRCODE = '23514';
  END IF;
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
  IF NEW."status" IN ('APPLIED', 'CONFLICT', 'REJECTED', 'QUARANTINED')
     AND NEW."processedAt" IS NULL THEN
    RAISE EXCEPTION 'mobile sync terminal operation requires processedAt' USING ERRCODE = '23514';
  END IF;
  IF NEW."status" = 'APPLIED' AND NEW."serverVersion" IS NULL THEN
    RAISE EXCEPTION 'mobile sync applied operation requires serverVersion' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('APPLIED', 'CONFLICT', 'REJECTED', 'QUARANTINED')
     AND (
       OLD."processedAt" IS DISTINCT FROM NEW."processedAt"
       OR OLD."serverVersion" IS DISTINCT FROM NEW."serverVersion"
       OR OLD."retryAfterSeconds" IS DISTINCT FROM NEW."retryAfterSeconds"
       OR OLD."errorCode" IS DISTINCT FROM NEW."errorCode"
       OR OLD."errorMessage" IS DISTINCT FROM NEW."errorMessage"
     ) THEN
    RAISE EXCEPTION 'mobile sync terminal operation receipt is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "mobile_sync_batch_immutable_guard"() RETURNS trigger AS $$
BEGIN
  IF OLD."status" = 'COMPLETED' AND OLD IS DISTINCT FROM NEW THEN
    RAISE EXCEPTION 'mobile sync completed batch row is immutable' USING ERRCODE = '23514';
  END IF;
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
  IF NEW."status" = 'COMPLETED' AND NEW."completedAt" IS NULL THEN
    RAISE EXCEPTION 'mobile sync completed batch requires completedAt' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'COMPLETED'
     AND OLD."completedAt" IS DISTINCT FROM NEW."completedAt" THEN
    RAISE EXCEPTION 'mobile sync completed batch receipt is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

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

CREATE FUNCTION "mobile_emit_work_order_audience"(
  p_company_id TEXT,
  p_facility_id TEXT,
  p_work_order_id TEXT,
  p_server_version TEXT,
  p_status TEXT,
  p_title TEXT,
  p_priority TEXT,
  p_due_date TIMESTAMP(3),
  p_assigned_to_id TEXT,
  p_audience_type TEXT,
  p_audience_user_id TEXT,
  p_tombstone BOOLEAN,
  p_reason TEXT,
  p_include_checklists BOOLEAN
) RETURNS void AS $$
DECLARE
  parent_payload JSONB;
BEGIN
  parent_payload := CASE WHEN p_tombstone THEN
    jsonb_build_object('id', p_work_order_id, 'reason', p_reason)
  ELSE
    jsonb_build_object(
      'id', p_work_order_id,
      'status', p_status,
      'version', p_server_version::integer,
      'title', p_title,
      'priority', p_priority,
      'dueDate', p_due_date,
      'assignedToId', p_assigned_to_id
    )
  END;
  IF p_audience_type = 'REQUESTER' THEN
    parent_payload := parent_payload - 'assignedToId';
  END IF;

  INSERT INTO "mobile_change_events" (
    "id", "companyId", "facilityId", "audienceType", "audienceUserId",
    "entityType", "entityId", "serverVersion", "tombstone", "payload"
  ) VALUES (
    gen_random_uuid()::text, p_company_id, p_facility_id, p_audience_type, p_audience_user_id,
    'WorkOrder', p_work_order_id, p_server_version, p_tombstone, parent_payload
  );

  IF p_include_checklists THEN
    INSERT INTO "mobile_change_events" (
      "id", "companyId", "facilityId", "audienceType", "audienceUserId",
      "entityType", "entityId", "serverVersion", "tombstone", "payload"
    )
    SELECT
      gen_random_uuid()::text,
      p_company_id,
      p_facility_id,
      p_audience_type,
      p_audience_user_id,
      'WorkOrderChecklist',
      checklist."id",
      p_server_version,
      p_tombstone,
      CASE WHEN p_tombstone THEN
        jsonb_build_object(
          'id', checklist."id",
          'workOrderId', checklist."workOrderId",
          'reason', p_reason
        )
      ELSE
        jsonb_build_object(
          'id', checklist."id",
          'workOrderId', checklist."workOrderId",
          'description', checklist."description",
          'isCompleted', checklist."isCompleted",
          'sortOrder', checklist."sortOrder"
        )
      END
    FROM "work_order_checklists" AS checklist
    WHERE checklist."workOrderId" = p_work_order_id;
  END IF;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION "mobile_work_order_change_feed"() RETURNS trigger AS $$
DECLARE
  row_data "work_orders"%ROWTYPE;
  facility_changed BOOLEAN := false;
  assignee_changed BOOLEAN := false;
  requester_changed BOOLEAN := false;
  is_removed BOOLEAN := false;
  was_removed BOOLEAN := false;
  visibility_restored BOOLEAN := false;
BEGIN
  IF TG_OP = 'DELETE' THEN
    row_data := OLD;
    IF row_data."facilityId" IS NULL THEN RETURN OLD; END IF;
    PERFORM "mobile_emit_work_order_audience"(
      row_data."companyId", row_data."facilityId", row_data."id", row_data."version"::text,
      row_data."status"::text, row_data."title", row_data."priority"::text, row_data."dueDate",
      row_data."assignedToId", 'FACILITY', NULL, true, 'ENTITY_REMOVED', true
    );
    IF row_data."assignedToId" IS NOT NULL THEN
      PERFORM "mobile_emit_work_order_audience"(
        row_data."companyId", row_data."facilityId", row_data."id", row_data."version"::text,
        row_data."status"::text, row_data."title", row_data."priority"::text, row_data."dueDate",
        row_data."assignedToId", 'ASSIGNEE', row_data."assignedToId", true, 'ENTITY_REMOVED', true
      );
    END IF;
    IF row_data."createdById" IS NOT NULL THEN
      PERFORM "mobile_emit_work_order_audience"(
        row_data."companyId", row_data."facilityId", row_data."id", row_data."version"::text,
        row_data."status"::text, row_data."title", row_data."priority"::text, row_data."dueDate",
        row_data."assignedToId", 'REQUESTER', row_data."createdById", true, 'ENTITY_REMOVED', true
      );
    END IF;
    RETURN OLD;
  END IF;

  row_data := NEW;
  IF TG_OP = 'UPDATE' THEN
    facility_changed := OLD."facilityId" IS DISTINCT FROM NEW."facilityId";
    assignee_changed := OLD."assignedToId" IS DISTINCT FROM NEW."assignedToId";
    requester_changed := OLD."createdById" IS DISTINCT FROM NEW."createdById";
    was_removed := OLD."deletedAt" IS NOT NULL OR OLD."status"::text = 'CANCELLED';
    is_removed := NEW."deletedAt" IS NOT NULL OR NEW."status"::text = 'CANCELLED';
    visibility_restored := was_removed AND NOT is_removed;

    IF OLD."facilityId" IS NOT NULL AND facility_changed THEN
      PERFORM "mobile_emit_work_order_audience"(
        OLD."companyId", OLD."facilityId", OLD."id", NEW."version"::text,
        OLD."status"::text, OLD."title", OLD."priority"::text, OLD."dueDate",
        OLD."assignedToId", 'FACILITY', NULL, true, 'VISIBILITY_REVOKED', true
      );
    END IF;
    IF OLD."facilityId" IS NOT NULL
       AND OLD."assignedToId" IS NOT NULL
       AND (facility_changed OR assignee_changed) THEN
      PERFORM "mobile_emit_work_order_audience"(
        OLD."companyId", OLD."facilityId", OLD."id", NEW."version"::text,
        OLD."status"::text, OLD."title", OLD."priority"::text, OLD."dueDate",
        OLD."assignedToId", 'ASSIGNEE', OLD."assignedToId", true, 'VISIBILITY_REVOKED', true
      );
    END IF;
    IF OLD."facilityId" IS NOT NULL
       AND OLD."createdById" IS NOT NULL
       AND (facility_changed OR requester_changed) THEN
      PERFORM "mobile_emit_work_order_audience"(
        OLD."companyId", OLD."facilityId", OLD."id", NEW."version"::text,
        OLD."status"::text, OLD."title", OLD."priority"::text, OLD."dueDate",
        OLD."assignedToId", 'REQUESTER', OLD."createdById", true, 'VISIBILITY_REVOKED', true
      );
    END IF;
  ELSE
    is_removed := row_data."deletedAt" IS NOT NULL OR row_data."status"::text = 'CANCELLED';
  END IF;

  IF row_data."facilityId" IS NULL THEN RETURN NEW; END IF;

  PERFORM "mobile_emit_work_order_audience"(
    row_data."companyId", row_data."facilityId", row_data."id", row_data."version"::text,
    row_data."status"::text, row_data."title", row_data."priority"::text, row_data."dueDate",
    row_data."assignedToId", 'FACILITY', NULL, is_removed, 'ENTITY_REMOVED',
    is_removed OR facility_changed OR visibility_restored
  );
  IF row_data."assignedToId" IS NOT NULL THEN
    PERFORM "mobile_emit_work_order_audience"(
      row_data."companyId", row_data."facilityId", row_data."id", row_data."version"::text,
      row_data."status"::text, row_data."title", row_data."priority"::text, row_data."dueDate",
      row_data."assignedToId", 'ASSIGNEE', row_data."assignedToId", is_removed, 'ENTITY_REMOVED',
      is_removed OR facility_changed OR assignee_changed OR visibility_restored
    );
  END IF;
  IF row_data."createdById" IS NOT NULL THEN
    PERFORM "mobile_emit_work_order_audience"(
      row_data."companyId", row_data."facilityId", row_data."id", row_data."version"::text,
      row_data."status"::text, row_data."title", row_data."priority"::text, row_data."dueDate",
      row_data."assignedToId", 'REQUESTER', row_data."createdById", is_removed, 'ENTITY_REMOVED',
      is_removed OR facility_changed OR requester_changed OR visibility_restored
    );
  END IF;
  RETURN NEW;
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
  IF TG_OP = 'DELETE' THEN row_data := OLD; ELSE row_data := NEW; END IF;
  SELECT * INTO parent
  FROM "work_orders"
  WHERE "id" = row_data."workOrderId";
  IF parent."facilityId" IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  is_tombstone := TG_OP = 'DELETE'
    OR parent."deletedAt" IS NOT NULL
    OR parent."status"::text = 'CANCELLED';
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

ALTER TABLE "time_entries"
  ADD CONSTRAINT "time_entries_no_user_overlap" EXCLUDE USING gist (
    "companyId" WITH =,
    "userId" WITH =,
    tsrange("startTime", COALESCE("endTime", 'infinity'::timestamp), '[)') WITH &&
  ) WHERE ("userId" IS NOT NULL);
