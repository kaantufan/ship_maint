-- CP3 P0-A: database guards for the work-order material command ledger.
--
-- This is a forward-only repair for the inventory scope guards introduced by
-- CP2.  WORK_ORDER_CONSUME owns one or more OUT movements and
-- WORK_ORDER_RETURN owns exactly one IN movement.  The command may only be
-- completed when its JSON result is an exact projection of the immutable
-- movement/line rows committed in the same transaction.
BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'inventory_commands_work_order_context_check'
    ) THEN
        ALTER TABLE "inventory_commands"
            ADD CONSTRAINT "inventory_commands_work_order_context_check"
            CHECK (
                (
                    "kind" IN ('WORK_ORDER_CONSUME', 'WORK_ORDER_RETURN')
                    AND "workOrderId" IS NOT NULL
                    AND "workOrderFacilityId" IS NOT NULL
                    AND "mappingItemId" IS NULL
                    AND "mappingFacilityId" IS NULL
                )
                OR (
                    "kind" NOT IN ('WORK_ORDER_CONSUME', 'WORK_ORDER_RETURN')
                    AND "workOrderId" IS NULL
                    AND "workOrderFacilityId" IS NULL
                )
            ) NOT VALID;
    END IF;
END
$$;

ALTER TABLE "inventory_commands"
    VALIDATE CONSTRAINT "inventory_commands_work_order_context_check";

-- A command is the idempotency boundary.  One item may not produce two
-- canonical movements under that command, even if a caller retries inside a
-- transaction or bypasses the application service.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "stock_movements"
        WHERE "inventoryCommandId" IS NOT NULL
        GROUP BY "inventoryCommandId", "inventoryItemId"
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION
            'cannot create work-order movement uniqueness guard: duplicate command/item history exists';
    END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS
    "stock_movements_inventoryCommandId_inventoryItemId_key"
    ON "stock_movements" ("inventoryCommandId", "inventoryItemId")
    WHERE "inventoryCommandId" IS NOT NULL;

CREATE OR REPLACE FUNCTION enforce_work_order_material_line_scope()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    work_order_company_id TEXT;
    work_order_facility_id TEXT;
    item_company_id TEXT;
    item_facility_id TEXT;
BEGIN
    IF NEW."issuedQuantity" < 0
       OR NEW."returnedQuantity" < 0
       OR NEW."returnedQuantity" > NEW."issuedQuantity" THEN
        RAISE EXCEPTION 'invalid work-order material quantities';
    END IF;
    IF NEW."version" < 1 THEN
        RAISE EXCEPTION 'work-order material line version must be positive';
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF OLD."id" IS DISTINCT FROM NEW."id"
           OR OLD."companyId" IS DISTINCT FROM NEW."companyId"
           OR OLD."facilityId" IS DISTINCT FROM NEW."facilityId"
           OR OLD."workOrderId" IS DISTINCT FROM NEW."workOrderId"
           OR OLD."inventoryItemId" IS DISTINCT FROM NEW."inventoryItemId"
           OR OLD."unitSnapshot" IS DISTINCT FROM NEW."unitSnapshot"
           OR OLD."itemNameSnapshot" IS DISTINCT FROM NEW."itemNameSnapshot"
           OR OLD."partNumberSnapshot" IS DISTINCT FROM NEW."partNumberSnapshot"
           OR OLD."createdAt" IS DISTINCT FROM NEW."createdAt" THEN
            RAISE EXCEPTION 'work-order material line identity and snapshots are immutable';
        END IF;
        IF NEW."version" < OLD."version"
           OR NEW."version" > OLD."version" + 1 THEN
            RAISE EXCEPTION 'work-order material line version must advance monotonically';
        END IF;
        IF (NEW."issuedQuantity" IS DISTINCT FROM OLD."issuedQuantity"
            OR NEW."returnedQuantity" IS DISTINCT FROM OLD."returnedQuantity")
           AND NEW."version" <> OLD."version" + 1 THEN
            RAISE EXCEPTION 'work-order material quantity change requires a version advance';
        END IF;
    END IF;

    SELECT work_order."companyId", work_order."facilityId"
      INTO work_order_company_id, work_order_facility_id
      FROM "work_orders" work_order
     WHERE work_order."id" = NEW."workOrderId";
    SELECT item."companyId", item."facilityId"
      INTO item_company_id, item_facility_id
      FROM "inventory_items" item
     WHERE item."id" = NEW."inventoryItemId";

    IF work_order_company_id IS NULL
       OR item_company_id IS NULL
       OR work_order_company_id IS DISTINCT FROM NEW."companyId"
       OR item_company_id IS DISTINCT FROM NEW."companyId"
       OR work_order_facility_id IS NULL
       OR item_facility_id IS NULL
       OR work_order_facility_id IS DISTINCT FROM NEW."facilityId"
       OR item_facility_id IS DISTINCT FROM NEW."facilityId" THEN
        RAISE EXCEPTION 'work-order material line tenant or facility scope is invalid';
    END IF;
    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS "work_order_material_lines_scope_guard"
    ON "work_order_material_lines";
CREATE TRIGGER "work_order_material_lines_scope_guard"
BEFORE INSERT OR UPDATE
ON "work_order_material_lines"
FOR EACH ROW EXECUTE FUNCTION enforce_work_order_material_line_scope();

CREATE OR REPLACE FUNCTION enforce_inventory_command_scope()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    movement_count BIGINT;
    movement_item_count BIGINT;
    result_key_count BIGINT;
    result_line_item_count BIGINT;
    command_movement_id TEXT;
    command_item_id TEXT;
    command_facility_id TEXT;
    command_work_order_id TEXT;
    command_movement_type TEXT;
    command_movement_quantity NUMERIC(18,3);
    command_previous_stock NUMERIC(18,3);
    command_new_stock NUMERIC(18,3);
    command_item_version INTEGER;
    command_item_current_stock NUMERIC(18,3);
    available_quantity NUMERIC(18,3);
    issued_quantity NUMERIC(18,3);
    returned_quantity NUMERIC(18,3);
BEGIN
    IF NEW."actorId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "users" actor
        WHERE actor."id" = NEW."actorId"
          AND actor."companyId" = NEW."companyId"
    ) THEN
        RAISE EXCEPTION 'cross-tenant inventory command actor rejected';
    END IF;

    IF (NEW."kind" = 'ASSIGN_FACILITY') IS DISTINCT FROM
       (NEW."mappingItemId" IS NOT NULL AND NEW."mappingFacilityId" IS NOT NULL) THEN
        RAISE EXCEPTION 'inventory mapping command context is invalid';
    END IF;
    IF (NEW."kind" IN ('WORK_ORDER_CONSUME', 'WORK_ORDER_RETURN')) IS DISTINCT FROM
       (NEW."workOrderId" IS NOT NULL AND NEW."workOrderFacilityId" IS NOT NULL) THEN
        RAISE EXCEPTION 'work-order inventory command context is invalid';
    END IF;
    IF NEW."workOrderId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "work_orders" work_order
        WHERE work_order."id" = NEW."workOrderId"
          AND work_order."companyId" = NEW."companyId"
          AND work_order."facilityId" = NEW."workOrderFacilityId"
    ) THEN
        RAISE EXCEPTION 'cross-tenant or missing work-order command parent rejected';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'PENDING'
           OR NEW."result" IS NOT NULL
           OR NEW."completedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'inventory command must start pending without a result';
        END IF;
        RETURN NEW;
    END IF;

    IF OLD."id" IS DISTINCT FROM NEW."id"
       OR OLD."companyId" IS DISTINCT FROM NEW."companyId"
       OR OLD."actorNameSnapshot" IS DISTINCT FROM NEW."actorNameSnapshot"
       OR OLD."idempotencyKey" IS DISTINCT FROM NEW."idempotencyKey"
       OR OLD."kind" IS DISTINCT FROM NEW."kind"
       OR OLD."payloadHash" IS DISTINCT FROM NEW."payloadHash"
       OR OLD."createdAt" IS DISTINCT FROM NEW."createdAt"
       OR OLD."mappingItemId" IS DISTINCT FROM NEW."mappingItemId"
       OR OLD."mappingFacilityId" IS DISTINCT FROM NEW."mappingFacilityId"
       OR OLD."workOrderId" IS DISTINCT FROM NEW."workOrderId"
       OR OLD."workOrderFacilityId" IS DISTINCT FROM NEW."workOrderFacilityId" THEN
        RAISE EXCEPTION 'inventory command identity, actor snapshot, and context are immutable';
    END IF;
    IF OLD."actorId" IS DISTINCT FROM NEW."actorId"
       AND NOT (OLD."actorId" IS NOT NULL AND NEW."actorId" IS NULL) THEN
        RAISE EXCEPTION 'inventory command actor reassignment is forbidden';
    END IF;

    IF OLD."status" = 'PENDING' AND NEW."status" = 'COMPLETED' THEN
        IF OLD."result" IS NOT NULL
           OR OLD."completedAt" IS NOT NULL
           OR NEW."result" IS NULL
           OR NEW."completedAt" IS NULL THEN
            RAISE EXCEPTION 'inventory command completion must atomically set result and completedAt';
        END IF;

        IF NEW."kind" = 'ASSIGN_FACILITY' THEN
            IF NOT EXISTS (
                SELECT 1 FROM "inventory_items" item
                WHERE item."id" = NEW."mappingItemId"
                  AND item."companyId" = NEW."companyId"
                  AND item."facilityId" = NEW."mappingFacilityId"
            ) THEN
                RAISE EXCEPTION 'mapping command completed before item assignment';
            END IF;
            SELECT item."currentStock", item."version"
              INTO command_new_stock, command_item_version
              FROM "inventory_items" item
             WHERE item."id" = NEW."mappingItemId"
               AND item."companyId" = NEW."companyId";
            IF EXISTS (
                SELECT 1 FROM "stock_movements" movement
                WHERE movement."inventoryItemId" = NEW."mappingItemId"
                  AND movement."companyId" = NEW."companyId"
                  AND movement."facilityId" IS DISTINCT FROM NEW."mappingFacilityId"
            ) THEN
                RAISE EXCEPTION 'mapping command completed with incomplete movement snapshots';
            END IF;
            IF EXISTS (
                SELECT 1 FROM "bill_of_materials" bom
                JOIN "parts" part
                  ON part."id" = bom."partId" AND part."companyId" = bom."companyId"
                JOIN "systems" system
                  ON system."id" = part."systemId" AND system."companyId" = part."companyId"
                WHERE bom."inventoryItemId" = NEW."mappingItemId"
                  AND bom."companyId" = NEW."companyId"
                  AND system."facilityId" IS DISTINCT FROM NEW."mappingFacilityId"
            ) THEN
                RAISE EXCEPTION 'mapping command completed with incompatible BOM';
            END IF;
            SELECT COUNT(*) INTO movement_count
              FROM "stock_movements" movement
             WHERE movement."inventoryCommandId" = NEW."id"
               AND movement."companyId" = NEW."companyId";
            IF movement_count <> 0 THEN
                RAISE EXCEPTION 'ASSIGN_FACILITY command cannot own movements';
            END IF;
            IF jsonb_typeof(NEW."result") <> 'object'
               OR NEW."result"->>'kind' <> 'ASSIGN_FACILITY'
               OR NEW."result"->>'commandId' IS DISTINCT FROM NEW."id"
               OR NEW."result"->>'itemId' IS DISTINCT FROM NEW."mappingItemId"
               OR NEW."result"->>'facilityId' IS DISTINCT FROM NEW."mappingFacilityId"
               OR NEW."result"->'movementId' IS DISTINCT FROM 'null'::jsonb
               OR NEW."result"->>'previousStock' IS DISTINCT FROM trim_scale(command_new_stock)::text
               OR NEW."result"->>'newStock' IS DISTINCT FROM trim_scale(command_new_stock)::text
               OR NEW."result"->>'version' IS DISTINCT FROM command_item_version::text
               OR NEW."result"->>'replayed' IS DISTINCT FROM 'false'
               OR (SELECT COUNT(*) FROM jsonb_object_keys(NEW."result")) <> 9 THEN
                RAISE EXCEPTION 'mapping command result identity is invalid';
            END IF;
        ELSIF NEW."kind" = 'WORK_ORDER_CONSUME' THEN
            SELECT COUNT(*), COUNT(DISTINCT movement."inventoryItemId")
              INTO movement_count, movement_item_count
              FROM "stock_movements" movement
             WHERE movement."inventoryCommandId" = NEW."id"
               AND movement."companyId" = NEW."companyId";
            IF movement_count < 1 OR movement_count <> movement_item_count THEN
                RAISE EXCEPTION 'work-order consume command must own one movement per item';
            END IF;
            IF EXISTS (
                SELECT 1 FROM "stock_movements" movement
                WHERE movement."inventoryCommandId" = NEW."id"
                  AND (
                      movement."type" <> 'OUT'
                      OR movement."quantity" <= 0
                      OR movement."workOrderId" IS DISTINCT FROM NEW."workOrderId"
                      OR movement."maintenanceRecordId" IS NOT NULL
                  )
            ) THEN
                RAISE EXCEPTION 'work-order consume movement context is invalid';
            END IF;
            IF jsonb_typeof(NEW."result") <> 'object'
               OR jsonb_typeof(NEW."result"->'movements') <> 'array'
               OR jsonb_typeof(NEW."result"->'lines') <> 'array' THEN
                RAISE EXCEPTION 'work-order consume result must contain movement and line arrays';
            END IF;
            SELECT COUNT(*) INTO result_key_count
              FROM jsonb_object_keys(NEW."result");
            IF result_key_count <> 6
               OR NEW."result"->>'kind' <> 'WORK_ORDER_CONSUME'
               OR NEW."result"->>'commandId' IS DISTINCT FROM NEW."id"
               OR NEW."result"->>'workOrderId' IS DISTINCT FROM NEW."workOrderId"
               OR NEW."result"->>'replayed' IS DISTINCT FROM 'false'
               OR jsonb_array_length(NEW."result"->'movements') <> movement_count
               OR jsonb_array_length(NEW."result"->'lines') <> movement_count THEN
                RAISE EXCEPTION 'work-order consume result cardinality or identity is invalid';
            END IF;
            SELECT COUNT(DISTINCT entry->>'inventoryItemId')
              INTO result_line_item_count
              FROM jsonb_array_elements(NEW."result"->'lines') entry;
            IF result_line_item_count <> movement_count THEN
                RAISE EXCEPTION 'work-order consume result lines are not one-per-item';
            END IF;
            IF EXISTS (
                SELECT 1
                FROM "stock_movements" movement
                WHERE movement."inventoryCommandId" = NEW."id"
                  AND NOT EXISTS (
                      SELECT 1
                      FROM jsonb_array_elements(NEW."result"->'movements') entry
                      WHERE entry->>'id' IS NOT DISTINCT FROM movement."id"
                        AND entry->>'type' IS NOT DISTINCT FROM movement."type"::text
                        AND entry->>'quantity' IS NOT DISTINCT FROM trim_scale(movement."quantity")::text
                        AND entry->>'previousStock' IS NOT DISTINCT FROM trim_scale(movement."previousStock")::text
                        AND entry->>'newStock' IS NOT DISTINCT FROM trim_scale(movement."newStock")::text
                        AND entry->>'inventoryItemId' IS NOT DISTINCT FROM movement."inventoryItemId"
                        AND entry->>'facilityId' IS NOT DISTINCT FROM movement."facilityId"
                        AND entry->>'workOrderId' IS NOT DISTINCT FROM movement."workOrderId"
                        AND entry->>'inventoryCommandId' IS NOT DISTINCT FROM movement."inventoryCommandId"
                  )
            ) THEN
                RAISE EXCEPTION 'work-order consume result movement projection is invalid';
            END IF;
            IF EXISTS (
                SELECT 1
                FROM jsonb_array_elements(NEW."result"->'lines') entry
                WHERE NOT EXISTS (
                    SELECT 1 FROM "work_order_material_lines" line
                    WHERE line."id" = entry->>'id'
                      AND line."companyId" = NEW."companyId"
                      AND line."workOrderId" = NEW."workOrderId"
                      AND line."inventoryItemId" = entry->>'inventoryItemId'
                      AND trim_scale(line."issuedQuantity")::text = entry->>'issuedQuantity'
                      AND trim_scale(line."returnedQuantity")::text = entry->>'returnedQuantity'
                      AND line."version"::text = entry->>'version'
                )
            ) THEN
                RAISE EXCEPTION 'work-order consume result line projection is invalid';
            END IF;
            IF EXISTS (
                SELECT 1
                FROM "stock_movements" movement
                WHERE movement."inventoryCommandId" = NEW."id"
                  AND NOT EXISTS (
                      SELECT 1
                      FROM "work_order_material_lines" line
                      WHERE line."companyId" = NEW."companyId"
                        AND line."workOrderId" = NEW."workOrderId"
                        AND line."inventoryItemId" = movement."inventoryItemId"
                        AND line."issuedQuantity" >= movement."quantity"
                  )
            ) THEN
                RAISE EXCEPTION 'work-order consume movement has no matching material line';
            END IF;
            IF EXISTS (
                SELECT 1
                FROM "stock_movements" movement
                JOIN "inventory_items" item
                  ON item."id" = movement."inventoryItemId"
                 AND item."companyId" = movement."companyId"
                WHERE movement."inventoryCommandId" = NEW."id"
                  AND item."currentStock" IS DISTINCT FROM movement."newStock"
            ) THEN
                RAISE EXCEPTION 'work-order consume movement closing stock is stale';
            END IF;
            IF EXISTS (
                SELECT 1
                FROM "stock_movements" movement
                JOIN "work_order_material_lines" line
                  ON line."companyId" = NEW."companyId"
                 AND line."workOrderId" = NEW."workOrderId"
                 AND line."inventoryItemId" = movement."inventoryItemId"
                WHERE movement."inventoryCommandId" = NEW."id"
                  AND (
                      line."issuedQuantity" <> (
                          SELECT COALESCE(SUM(previous."quantity"), 0)
                          FROM "stock_movements" previous
                          JOIN "inventory_commands" previous_command
                            ON previous_command."id" = previous."inventoryCommandId"
                           AND previous_command."companyId" = previous."companyId"
                          WHERE previous."companyId" = NEW."companyId"
                            AND previous."workOrderId" = NEW."workOrderId"
                            AND previous."inventoryItemId" = movement."inventoryItemId"
                            AND previous."type" = 'OUT'
                            AND previous_command."kind" = 'WORK_ORDER_CONSUME'
                            AND (previous_command."status" = 'COMPLETED' OR previous_command."id" = NEW."id")
                      )
                      OR line."returnedQuantity" <> (
                          SELECT COALESCE(SUM(previous."quantity"), 0)
                          FROM "stock_movements" previous
                          JOIN "inventory_commands" previous_command
                            ON previous_command."id" = previous."inventoryCommandId"
                           AND previous_command."companyId" = previous."companyId"
                          WHERE previous."companyId" = NEW."companyId"
                            AND previous."workOrderId" = NEW."workOrderId"
                            AND previous."inventoryItemId" = movement."inventoryItemId"
                            AND previous."type" = 'IN'
                            AND previous_command."kind" = 'WORK_ORDER_RETURN'
                            AND previous_command."status" = 'COMPLETED'
                      )
                  )
            ) THEN
                RAISE EXCEPTION 'work-order consume ledger and material line totals diverge';
            END IF;
        ELSIF NEW."kind" = 'WORK_ORDER_RETURN' THEN
            SELECT COUNT(*), MIN(movement."id"), MIN(movement."inventoryItemId"),
                   MIN(movement."facilityId"), MIN(movement."workOrderId"),
                   MIN(movement."type"::text), MIN(movement."quantity"),
                   MIN(movement."previousStock"), MIN(movement."newStock")
              INTO movement_count, command_movement_id, command_item_id,
                   command_facility_id, command_work_order_id, command_movement_type,
                   command_movement_quantity, command_previous_stock, command_new_stock
              FROM "stock_movements" movement
             WHERE movement."inventoryCommandId" = NEW."id"
               AND movement."companyId" = NEW."companyId";
            IF movement_count <> 1
               OR command_movement_type <> 'IN'
               OR command_movement_quantity IS NULL
               OR command_movement_quantity <= 0
               OR command_work_order_id IS DISTINCT FROM NEW."workOrderId" THEN
                RAISE EXCEPTION 'work-order return command must own exactly one IN movement';
            END IF;
            SELECT COALESCE(SUM(
                CASE
                    WHEN previous_command."kind" = 'WORK_ORDER_CONSUME' THEN previous."quantity"
                    WHEN previous_command."kind" = 'WORK_ORDER_RETURN' THEN -previous."quantity"
                    ELSE 0
                END
            ), 0)
              INTO available_quantity
              FROM "stock_movements" previous
              JOIN "inventory_commands" previous_command
                ON previous_command."id" = previous."inventoryCommandId"
               AND previous_command."companyId" = previous."companyId"
             WHERE previous."companyId" = NEW."companyId"
               AND previous."workOrderId" = NEW."workOrderId"
               AND previous."inventoryItemId" = command_item_id
               AND previous_command."kind" IN ('WORK_ORDER_CONSUME', 'WORK_ORDER_RETURN')
               AND previous_command."status" = 'COMPLETED'
               AND previous_command."id" <> NEW."id";
            IF available_quantity < command_movement_quantity THEN
                RAISE EXCEPTION 'work-order return exceeds the immutable consumed balance';
            END IF;
            IF jsonb_typeof(NEW."result") <> 'object'
               OR jsonb_typeof(NEW."result"->'movement') <> 'object' THEN
                RAISE EXCEPTION 'work-order return result must contain one movement object';
            END IF;
            SELECT COUNT(*) INTO result_key_count
              FROM jsonb_object_keys(NEW."result");
            IF result_key_count <> 7
               OR NEW."result"->>'kind' <> 'WORK_ORDER_RETURN'
               OR NEW."result"->>'commandId' IS DISTINCT FROM NEW."id"
               OR NEW."result"->>'workOrderId' IS DISTINCT FROM NEW."workOrderId"
               OR NEW."result"->>'lineId' IS NULL
               OR NEW."result"->>'returnedQuantity' IS DISTINCT FROM trim_scale(command_movement_quantity)::text
               OR NEW."result"->>'replayed' IS DISTINCT FROM 'false'
               OR NEW."result"->'movement'->>'id' IS DISTINCT FROM command_movement_id
               OR NEW."result"->'movement'->>'type' IS DISTINCT FROM command_movement_type
               OR NEW."result"->'movement'->>'quantity' IS DISTINCT FROM trim_scale(command_movement_quantity)::text
               OR NEW."result"->'movement'->>'previousStock' IS DISTINCT FROM trim_scale(command_previous_stock)::text
               OR NEW."result"->'movement'->>'newStock' IS DISTINCT FROM trim_scale(command_new_stock)::text
               OR NEW."result"->'movement'->>'inventoryItemId' IS DISTINCT FROM command_item_id
               OR NEW."result"->'movement'->>'facilityId' IS DISTINCT FROM command_facility_id
               OR NEW."result"->'movement'->>'workOrderId' IS DISTINCT FROM command_work_order_id
               OR NEW."result"->'movement'->>'inventoryCommandId' IS DISTINCT FROM NEW."id" THEN
                RAISE EXCEPTION 'work-order return result identity is invalid';
            END IF;
            SELECT line."issuedQuantity", line."returnedQuantity"
              INTO issued_quantity, returned_quantity
              FROM "work_order_material_lines" line
             WHERE line."id" = NEW."result"->>'lineId'
               AND line."companyId" = NEW."companyId"
               AND line."workOrderId" = NEW."workOrderId"
               AND line."inventoryItemId" = command_item_id;
            IF issued_quantity IS NULL
               OR returned_quantity IS NULL
               OR returned_quantity > issued_quantity
               OR returned_quantity < command_movement_quantity THEN
                RAISE EXCEPTION 'work-order return line identity or balance is invalid';
            END IF;
            SELECT item."currentStock", item."version"
              INTO command_item_current_stock, command_item_version
              FROM "inventory_items" item
             WHERE item."id" = command_item_id
               AND item."companyId" = NEW."companyId";
            IF command_item_current_stock IS DISTINCT FROM command_new_stock THEN
                RAISE EXCEPTION 'work-order return movement closing stock is stale';
            END IF;
            IF issued_quantity <> (
                    SELECT COALESCE(SUM(previous."quantity"), 0)
                    FROM "stock_movements" previous
                    JOIN "inventory_commands" previous_command
                      ON previous_command."id" = previous."inventoryCommandId"
                     AND previous_command."companyId" = previous."companyId"
                    WHERE previous."companyId" = NEW."companyId"
                      AND previous."workOrderId" = NEW."workOrderId"
                      AND previous."inventoryItemId" = command_item_id
                      AND previous."type" = 'OUT'
                      AND previous_command."kind" = 'WORK_ORDER_CONSUME'
                      AND previous_command."status" = 'COMPLETED'
                )
                OR returned_quantity <> (
                    SELECT COALESCE(SUM(previous."quantity"), 0)
                    FROM "stock_movements" previous
                    JOIN "inventory_commands" previous_command
                      ON previous_command."id" = previous."inventoryCommandId"
                     AND previous_command."companyId" = previous."companyId"
                    WHERE previous."companyId" = NEW."companyId"
                      AND previous."workOrderId" = NEW."workOrderId"
                      AND previous."inventoryItemId" = command_item_id
                      AND previous."type" = 'IN'
                      AND previous_command."kind" = 'WORK_ORDER_RETURN'
                      AND (previous_command."status" = 'COMPLETED' OR previous_command."id" = NEW."id")
                ) THEN
                RAISE EXCEPTION 'work-order return ledger and material line totals diverge';
            END IF;
        ELSE
            SELECT COUNT(*), MIN(movement."id"), MIN(movement."inventoryItemId"),
                   MIN(movement."facilityId"), MIN(movement."previousStock"),
                   MIN(movement."newStock")
              INTO movement_count, command_movement_id, command_item_id,
                   command_facility_id, command_previous_stock, command_new_stock
              FROM "stock_movements" movement
             WHERE movement."inventoryCommandId" = NEW."id"
               AND movement."companyId" = NEW."companyId";
            IF movement_count <> 1 THEN
                RAISE EXCEPTION 'adjustment command must own exactly one movement';
            END IF;
            SELECT item."version", item."currentStock"
              INTO command_item_version, command_item_current_stock
              FROM "inventory_items" item
             WHERE item."id" = command_item_id
               AND item."companyId" = NEW."companyId";
            IF jsonb_typeof(NEW."result") <> 'object'
               OR NEW."result"->>'kind' <> 'ADJUSTMENT'
               OR NEW."result"->>'commandId' IS DISTINCT FROM NEW."id"
               OR NEW."result"->>'movementId' IS DISTINCT FROM command_movement_id
               OR NEW."result"->>'itemId' IS DISTINCT FROM command_item_id
               OR NEW."result"->>'facilityId' IS DISTINCT FROM command_facility_id
               OR NEW."result"->>'previousStock' IS DISTINCT FROM trim_scale(command_previous_stock)::text
               OR NEW."result"->>'newStock' IS DISTINCT FROM trim_scale(command_new_stock)::text
               OR command_new_stock IS DISTINCT FROM command_item_current_stock
               OR NEW."result"->>'version' IS DISTINCT FROM command_item_version::text
               OR NEW."result"->>'replayed' IS DISTINCT FROM 'false'
               OR (SELECT COUNT(*) FROM jsonb_object_keys(NEW."result")) <> 9 THEN
                RAISE EXCEPTION 'adjustment command result identity is invalid';
            END IF;
        END IF;
    ELSIF OLD."status" = 'PENDING' AND NEW."status" = 'PENDING' THEN
        IF OLD."result" IS DISTINCT FROM NEW."result"
           OR OLD."completedAt" IS DISTINCT FROM NEW."completedAt" THEN
            RAISE EXCEPTION 'pending inventory command result is immutable until completion';
        END IF;
    ELSIF OLD."status" = 'COMPLETED' THEN
        IF OLD."status" IS DISTINCT FROM NEW."status"
           OR OLD."result" IS DISTINCT FROM NEW."result"
           OR OLD."completedAt" IS DISTINCT FROM NEW."completedAt" THEN
            RAISE EXCEPTION 'completed inventory command status, result, and completedAt are immutable';
        END IF;
    ELSE
        RAISE EXCEPTION 'invalid inventory command status transition';
    END IF;
    RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION enforce_stock_movement_facility_scope()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    item_company_id TEXT;
    item_facility_id TEXT;
    parent_is_valid BOOLEAN;
    parent_facility_id TEXT;
    parent_invalid_reason TEXT;
    proof_command_id TEXT;
    command_kind "InventoryCommandKind";
    command_status "InventoryCommandStatus";
    command_actor_id TEXT;
    command_work_order_id TEXT;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD."facilityId" IS NULL AND NEW."facilityId" IS NOT NULL
           AND OLD."id" IS NOT DISTINCT FROM NEW."id"
           AND OLD."type" IS NOT DISTINCT FROM NEW."type"
           AND OLD."quantity" IS NOT DISTINCT FROM NEW."quantity"
           AND OLD."previousStock" IS NOT DISTINCT FROM NEW."previousStock"
           AND OLD."newStock" IS NOT DISTINCT FROM NEW."newStock"
           AND OLD."reason" IS NOT DISTINCT FROM NEW."reason"
           AND OLD."createdAt" IS NOT DISTINCT FROM NEW."createdAt"
           AND OLD."inventoryItemId" IS NOT DISTINCT FROM NEW."inventoryItemId"
           AND OLD."companyId" IS NOT DISTINCT FROM NEW."companyId"
           AND OLD."inventoryCommandId" IS NOT DISTINCT FROM NEW."inventoryCommandId"
           AND OLD."workOrderId" IS NOT DISTINCT FROM NEW."workOrderId"
           AND OLD."source" IS NOT DISTINCT FROM NEW."source"
           AND OLD."maintenanceRecordId" IS NOT DISTINCT FROM NEW."maintenanceRecordId"
           AND OLD."performedById" IS NOT DISTINCT FROM NEW."performedById"
           AND OLD."performedByNameSnapshot" IS NOT DISTINCT FROM NEW."performedByNameSnapshot" THEN
            proof_command_id := NULLIF(current_setting('neryth.inventory_mapping_command_id', true), '');
            IF proof_command_id IS NULL OR NOT inventory_mapping_command_is_valid(
                proof_command_id, NEW."companyId", NEW."inventoryItemId", NEW."facilityId"
            ) THEN
                RAISE EXCEPTION 'invalid movement mapping proof rejected';
            END IF;
            SELECT item."companyId", item."facilityId"
              INTO item_company_id, item_facility_id
              FROM "inventory_items" item
             WHERE item."id" = NEW."inventoryItemId";
            IF item_company_id IS DISTINCT FROM NEW."companyId"
               OR item_facility_id IS DISTINCT FROM NEW."facilityId" THEN
                RAISE EXCEPTION 'movement mapping item target mismatch rejected';
            END IF;
            SELECT resolver.is_valid, resolver.facility_id, resolver.reason
              INTO parent_is_valid, parent_facility_id, parent_invalid_reason
              FROM resolve_inventory_movement_parent_facility(
                  NEW."companyId", NEW."workOrderId", NEW."maintenanceRecordId"
              ) resolver;
            IF parent_is_valid IS NOT TRUE
               OR (parent_facility_id IS NOT NULL AND parent_facility_id IS DISTINCT FROM NEW."facilityId") THEN
                RAISE EXCEPTION 'movement mapping parent scope mismatch rejected: %', parent_invalid_reason;
            END IF;
        END IF;
        IF OLD."id" IS DISTINCT FROM NEW."id"
           OR OLD."type" IS DISTINCT FROM NEW."type"
           OR OLD."quantity" IS DISTINCT FROM NEW."quantity"
           OR OLD."previousStock" IS DISTINCT FROM NEW."previousStock"
           OR OLD."newStock" IS DISTINCT FROM NEW."newStock"
           OR OLD."reason" IS DISTINCT FROM NEW."reason"
           OR OLD."createdAt" IS DISTINCT FROM NEW."createdAt"
           OR OLD."inventoryItemId" IS DISTINCT FROM NEW."inventoryItemId"
           OR OLD."companyId" IS DISTINCT FROM NEW."companyId"
           OR OLD."facilityId" IS DISTINCT FROM NEW."facilityId"
           OR OLD."inventoryCommandId" IS DISTINCT FROM NEW."inventoryCommandId"
           OR OLD."workOrderId" IS DISTINCT FROM NEW."workOrderId"
           OR OLD."source" IS DISTINCT FROM NEW."source"
           OR OLD."maintenanceRecordId" IS DISTINCT FROM NEW."maintenanceRecordId"
           OR OLD."performedByNameSnapshot" IS DISTINCT FROM NEW."performedByNameSnapshot" THEN
            RAISE EXCEPTION 'canonical stock movement ledger fields are immutable';
        END IF;
        IF OLD."performedById" IS DISTINCT FROM NEW."performedById"
           AND NOT (OLD."performedById" IS NOT NULL AND NEW."performedById" IS NULL) THEN
            RAISE EXCEPTION 'stock movement performer reassignment is forbidden';
        END IF;
        RETURN NEW;
    END IF;

    SELECT item."companyId", item."facilityId"
      INTO item_company_id, item_facility_id
      FROM "inventory_items" item
     WHERE item."id" = NEW."inventoryItemId";
    IF item_company_id IS NULL
       OR item_company_id <> NEW."companyId"
       OR item_facility_id IS NULL
       OR NEW."facilityId" IS NULL
       OR item_facility_id IS DISTINCT FROM NEW."facilityId" THEN
        RAISE EXCEPTION 'inconsistent movement tenant or facility snapshot rejected';
    END IF;
    IF NEW."newStock" < 0
       OR (NEW."type" = 'IN' AND NEW."newStock" <> NEW."previousStock" + NEW."quantity")
       OR (NEW."type" = 'OUT' AND NEW."newStock" <> NEW."previousStock" - NEW."quantity")
       OR (NEW."type" = 'ADJUSTMENT' AND NEW."newStock" <> NEW."previousStock" + NEW."quantity") THEN
        RAISE EXCEPTION 'stock movement closing balance invariant rejected';
    END IF;

    IF NEW."inventoryCommandId" IS NOT NULL THEN
        SELECT command."kind", command."status", command."actorId", command."workOrderId"
          INTO command_kind, command_status, command_actor_id, command_work_order_id
          FROM "inventory_commands" command
         WHERE command."id" = NEW."inventoryCommandId"
           AND command."companyId" = NEW."companyId";
        IF command_kind IS NULL OR command_status <> 'PENDING' THEN
            RAISE EXCEPTION 'invalid or completed inventory command movement rejected';
        END IF;
        IF command_actor_id IS DISTINCT FROM NEW."performedById" THEN
            RAISE EXCEPTION 'command-linked movement actor mismatch rejected';
        END IF;
        IF command_kind = 'WORK_ORDER_CONSUME' THEN
            IF NEW."type" <> 'OUT'
               OR NEW."quantity" <= 0
               OR NEW."source" <> 'WORK_ORDER_USE'
               OR NEW."workOrderId" IS DISTINCT FROM command_work_order_id
               OR NEW."maintenanceRecordId" IS NOT NULL THEN
                RAISE EXCEPTION 'work-order consume movement context is invalid';
            END IF;
        ELSIF command_kind = 'WORK_ORDER_RETURN' THEN
            IF NEW."type" <> 'IN'
               OR NEW."quantity" <= 0
               OR NEW."source" <> 'WORK_ORDER_RETURN'
               OR NEW."workOrderId" IS DISTINCT FROM command_work_order_id
               OR NEW."maintenanceRecordId" IS NOT NULL THEN
                RAISE EXCEPTION 'work-order return movement context is invalid';
            END IF;
        ELSIF command_kind = 'ASSIGN_FACILITY' THEN
            RAISE EXCEPTION 'ASSIGN_FACILITY command cannot own a movement';
        ELSIF (command_kind = 'RESTOCK' AND (NEW."type" <> 'IN' OR NEW."quantity" <= 0 OR NEW."source" <> 'ADJUSTMENT'))
           OR (command_kind = 'REMOVE' AND (NEW."type" <> 'OUT' OR NEW."quantity" <= 0 OR NEW."source" <> 'ADJUSTMENT'))
           OR (command_kind = 'COUNT_CORRECTION' AND (NEW."type" <> 'ADJUSTMENT' OR NEW."quantity" = 0 OR NEW."source" <> 'ADJUSTMENT')) THEN
            RAISE EXCEPTION 'inventory command kind does not match movement';
        END IF;
    END IF;
    IF NEW."performedById" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "users" actor
        WHERE actor."id" = NEW."performedById"
          AND actor."companyId" = NEW."companyId"
    ) THEN
        RAISE EXCEPTION 'cross-tenant stock movement actor rejected';
    END IF;

    SELECT resolver.is_valid, resolver.facility_id, resolver.reason
      INTO parent_is_valid, parent_facility_id, parent_invalid_reason
      FROM resolve_inventory_movement_parent_facility(
          NEW."companyId", NEW."workOrderId", NEW."maintenanceRecordId"
      ) resolver;
    IF parent_is_valid IS NOT TRUE THEN
        RAISE EXCEPTION 'invalid movement parent evidence: %', parent_invalid_reason;
    END IF;
    IF parent_facility_id IS NOT NULL
       AND parent_facility_id IS DISTINCT FROM NEW."facilityId" THEN
        RAISE EXCEPTION 'inconsistent movement parent facility rejected';
    END IF;

    IF command_kind = 'WORK_ORDER_RETURN' THEN
        IF NOT EXISTS (
            SELECT 1
            FROM "work_order_material_lines" line
            WHERE line."companyId" = NEW."companyId"
              AND line."workOrderId" = NEW."workOrderId"
              AND line."inventoryItemId" = NEW."inventoryItemId"
              AND line."issuedQuantity" - line."returnedQuantity" >= NEW."quantity"
        ) THEN
            RAISE EXCEPTION 'work-order return has no outstanding issued balance';
        END IF;
        IF COALESCE((
            SELECT SUM(
                CASE
                    WHEN previous_command."kind" = 'WORK_ORDER_CONSUME' THEN previous."quantity"
                    WHEN previous_command."kind" = 'WORK_ORDER_RETURN' THEN -previous."quantity"
                    ELSE 0
                END
            )
            FROM "stock_movements" previous
            JOIN "inventory_commands" previous_command
              ON previous_command."id" = previous."inventoryCommandId"
             AND previous_command."companyId" = previous."companyId"
            WHERE previous."companyId" = NEW."companyId"
              AND previous."workOrderId" = NEW."workOrderId"
              AND previous."inventoryItemId" = NEW."inventoryItemId"
              AND previous_command."kind" IN ('WORK_ORDER_CONSUME', 'WORK_ORDER_RETURN')
              AND previous_command."status" = 'COMPLETED'
        ), 0) < NEW."quantity" THEN
            RAISE EXCEPTION 'work-order return exceeds the immutable consumed balance';
        END IF;
    END IF;
    RETURN NEW;
END
$$;

COMMIT;
