CREATE FUNCTION "mobile_bind_change_event_operation_context"() RETURNS trigger AS $$
DECLARE
  requested_operation_id TEXT;
  durable_operation_id TEXT;
BEGIN
  requested_operation_id := NULLIF(current_setting('neryth.mobile_operation_id', true), '');
  IF requested_operation_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT operation."id"
  INTO durable_operation_id
  FROM "mobile_sync_operations" AS operation
  WHERE operation."id" = requested_operation_id
    AND operation."companyId" = NEW."companyId"
    AND operation."facilityId" = NEW."facilityId"
    AND operation."entityType" = NEW."entityType"
    AND operation."entityId" = NEW."entityId"
    AND operation."status" = 'PROCESSING'
    AND operation."operationType" IN ('WORK_ORDER_START', 'WORK_ORDER_PAUSE', 'WORK_ORDER_COMPLETION_SUBMIT', 'CHECKLIST_ITEM_CAS');

  IF durable_operation_id IS NULL THEN
    RAISE EXCEPTION 'mobile change event operation context is invalid'
      USING ERRCODE = '23514';
  END IF;
  IF NEW."operationId" IS NOT NULL AND NEW."operationId" IS DISTINCT FROM durable_operation_id THEN
    RAISE EXCEPTION 'mobile change event operation context conflicts with an explicit operation'
      USING ERRCODE = '23514';
  END IF;

  NEW."operationId" := durable_operation_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "mobile_change_event_operation_context_trigger"
BEFORE INSERT ON "mobile_change_events"
FOR EACH ROW EXECUTE FUNCTION "mobile_bind_change_event_operation_context"();
