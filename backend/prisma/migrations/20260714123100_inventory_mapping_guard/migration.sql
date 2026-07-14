BEGIN;

ALTER TABLE "inventory_commands"
    ADD COLUMN IF NOT EXISTS "mappingItemId" TEXT,
    ADD COLUMN IF NOT EXISTS "mappingFacilityId" TEXT;

CREATE INDEX IF NOT EXISTS "inventory_commands_companyId_mappingItemId_idx"
    ON "inventory_commands" ("companyId", "mappingItemId");
CREATE INDEX IF NOT EXISTS "inventory_commands_companyId_mappingFacilityId_idx"
    ON "inventory_commands" ("companyId", "mappingFacilityId");

ALTER TABLE "inventory_commands"
    ADD CONSTRAINT "inventory_commands_mapping_context_check"
    CHECK (
        ("kind" = 'ASSIGN_FACILITY' AND "mappingItemId" IS NOT NULL AND "mappingFacilityId" IS NOT NULL)
        OR
        ("kind" <> 'ASSIGN_FACILITY' AND "mappingItemId" IS NULL AND "mappingFacilityId" IS NULL)
    ) NOT VALID;
ALTER TABLE "inventory_commands" VALIDATE CONSTRAINT "inventory_commands_mapping_context_check";

ALTER TABLE "inventory_commands"
    ADD CONSTRAINT "inventory_commands_mappingItemId_companyId_fkey"
    FOREIGN KEY ("mappingItemId", "companyId") REFERENCES "inventory_items"("id", "companyId")
    ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
ALTER TABLE "inventory_commands"
    ADD CONSTRAINT "inventory_commands_mappingFacilityId_companyId_fkey"
    FOREIGN KEY ("mappingFacilityId", "companyId") REFERENCES "facilities"("id", "companyId")
    ON DELETE RESTRICT ON UPDATE NO ACTION NOT VALID;
ALTER TABLE "inventory_commands" VALIDATE CONSTRAINT "inventory_commands_mappingItemId_companyId_fkey";
ALTER TABLE "inventory_commands" VALIDATE CONSTRAINT "inventory_commands_mappingFacilityId_companyId_fkey";

CREATE OR REPLACE FUNCTION inventory_mapping_command_is_valid(
    proof_command_id TEXT,
    expected_company_id TEXT,
    expected_item_id TEXT,
    expected_facility_id TEXT
) RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM "inventory_commands" command
        JOIN "users" actor ON actor."id" = command."actorId" AND actor."companyId" = command."companyId"
        JOIN "facilities" facility ON facility."id" = command."mappingFacilityId" AND facility."companyId" = command."companyId"
        WHERE command."id" = proof_command_id
          AND command."companyId" = expected_company_id
          AND command."kind" = 'ASSIGN_FACILITY'
          AND command."status" = 'PENDING'
          AND command."mappingItemId" = expected_item_id
          AND command."mappingFacilityId" = expected_facility_id
          AND actor."role" IN ('ADMIN', 'SUPER_ADMIN')
          AND actor."status" = 'APPROVED'
          AND actor."isActive" = true
          AND actor."deletedAt" IS NULL
          AND facility."isActive" = true
          AND facility."deletedAt" IS NULL
    );
$$;

CREATE OR REPLACE FUNCTION enforce_inventory_item_facility_scope()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    proof_command_id TEXT;
BEGIN
    IF TG_OP = 'UPDATE' AND OLD."companyId" IS DISTINCT FROM NEW."companyId" THEN
        RAISE EXCEPTION 'inventory item tenant is immutable';
    END IF;
    IF TG_OP = 'UPDATE' AND OLD."facilityId" IS DISTINCT FROM NEW."facilityId" THEN
        IF OLD."facilityId" IS NOT NULL OR NEW."facilityId" IS NULL THEN
            RAISE EXCEPTION 'inventory item facility is immutable after assignment/history';
        END IF;
        proof_command_id := NULLIF(current_setting('neryth.inventory_mapping_command_id', true), '');
        IF proof_command_id IS NULL OR NOT inventory_mapping_command_is_valid(
            proof_command_id, NEW."companyId", NEW."id", NEW."facilityId"
        ) THEN
            RAISE EXCEPTION 'invalid null-to-facility inventory mapping proof rejected';
        END IF;
    END IF;
    IF NEW."facilityId" IS NULL THEN RETURN NEW; END IF;
    IF NOT EXISTS (
        SELECT 1 FROM "facilities" facility
        WHERE facility."id" = NEW."facilityId" AND facility."companyId" = NEW."companyId"
          AND facility."isActive" = true AND facility."deletedAt" IS NULL
    ) THEN
        RAISE EXCEPTION 'invalid null-to-facility inventory mapping rejected';
    END IF;
    IF EXISTS (
        SELECT 1 FROM "bill_of_materials" bom
        JOIN "parts" part ON part."id" = bom."partId" AND part."companyId" = bom."companyId"
        JOIN "systems" system ON system."id" = part."systemId" AND system."companyId" = part."companyId"
        WHERE bom."inventoryItemId" = NEW."id" AND bom."companyId" = NEW."companyId"
          AND system."facilityId" IS DISTINCT FROM NEW."facilityId"
    ) THEN RAISE EXCEPTION 'cross-facility BOM prevents inventory mapping'; END IF;
    IF EXISTS (
        SELECT 1 FROM "stock_movements" movement
        JOIN LATERAL resolve_inventory_movement_parent_facility(
            movement."companyId", movement."workOrderId", movement."maintenanceRecordId"
        ) resolver ON true
        WHERE movement."inventoryItemId" = NEW."id" AND movement."companyId" = NEW."companyId"
          AND (resolver.is_valid IS NOT TRUE
               OR (resolver.facility_id IS NOT NULL AND resolver.facility_id IS DISTINCT FROM NEW."facilityId")
               OR (movement."facilityId" IS NOT NULL AND movement."facilityId" IS DISTINCT FROM NEW."facilityId"))
    ) THEN RAISE EXCEPTION 'movement parent or facility history prevents inventory mapping'; END IF;
    -- Keep the partial unique index as the final normalized SKU authority.
    PERFORM 1 FROM pg_indexes WHERE indexname = 'inventory_items_active_facility_part_number_uq';
    RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION enforce_inventory_command_scope()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    movement_count INTEGER;
    command_movement_id TEXT;
    command_item_id TEXT;
    command_facility_id TEXT;
    command_previous_stock INTEGER;
    command_new_stock INTEGER;
    command_item_version INTEGER;
    command_item_current_stock INTEGER;
BEGIN
    IF NEW."actorId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "users" actor WHERE actor."id" = NEW."actorId" AND actor."companyId" = NEW."companyId"
    ) THEN RAISE EXCEPTION 'cross-tenant inventory command actor rejected'; END IF;
    IF (NEW."kind" = 'ASSIGN_FACILITY') IS DISTINCT FROM
       (NEW."mappingItemId" IS NOT NULL AND NEW."mappingFacilityId" IS NOT NULL) THEN
        RAISE EXCEPTION 'inventory mapping command context is invalid';
    END IF;
    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'PENDING' OR NEW."result" IS NOT NULL OR NEW."completedAt" IS NOT NULL THEN
            RAISE EXCEPTION 'inventory command must start pending without a result';
        END IF;
        RETURN NEW;
    END IF;
    IF OLD."id" IS DISTINCT FROM NEW."id" OR OLD."companyId" IS DISTINCT FROM NEW."companyId"
       OR OLD."actorNameSnapshot" IS DISTINCT FROM NEW."actorNameSnapshot"
       OR OLD."idempotencyKey" IS DISTINCT FROM NEW."idempotencyKey"
       OR OLD."kind" IS DISTINCT FROM NEW."kind" OR OLD."payloadHash" IS DISTINCT FROM NEW."payloadHash"
       OR OLD."createdAt" IS DISTINCT FROM NEW."createdAt"
       OR OLD."mappingItemId" IS DISTINCT FROM NEW."mappingItemId"
       OR OLD."mappingFacilityId" IS DISTINCT FROM NEW."mappingFacilityId" THEN
        RAISE EXCEPTION 'inventory command identity, actor snapshot, and mapping context are immutable';
    END IF;
    IF OLD."actorId" IS DISTINCT FROM NEW."actorId"
       AND NOT (OLD."actorId" IS NOT NULL AND NEW."actorId" IS NULL) THEN
        RAISE EXCEPTION 'inventory command actor reassignment is forbidden';
    END IF;
    IF OLD."status" = 'PENDING' AND NEW."status" = 'COMPLETED' THEN
        IF OLD."result" IS NOT NULL OR OLD."completedAt" IS NOT NULL OR NEW."result" IS NULL OR NEW."completedAt" IS NULL THEN
            RAISE EXCEPTION 'inventory command completion must atomically set result and completedAt';
        END IF;
        IF NEW."kind" = 'ASSIGN_FACILITY' THEN
            IF NOT EXISTS (
                SELECT 1 FROM "inventory_items" item
                WHERE item."id" = NEW."mappingItemId" AND item."companyId" = NEW."companyId"
                  AND item."facilityId" = NEW."mappingFacilityId"
            ) THEN RAISE EXCEPTION 'mapping command completed before item assignment'; END IF;
            SELECT item."currentStock", item."version"
              INTO command_new_stock, command_item_version
              FROM "inventory_items" item
             WHERE item."id" = NEW."mappingItemId" AND item."companyId" = NEW."companyId";
            IF EXISTS (
                SELECT 1 FROM "stock_movements" movement
                WHERE movement."inventoryItemId" = NEW."mappingItemId" AND movement."companyId" = NEW."companyId"
                  AND movement."facilityId" IS DISTINCT FROM NEW."mappingFacilityId"
            ) THEN RAISE EXCEPTION 'mapping command completed with incomplete movement snapshots'; END IF;
            IF EXISTS (
                SELECT 1 FROM "bill_of_materials" bom
                JOIN "parts" part ON part."id" = bom."partId" AND part."companyId" = bom."companyId"
                JOIN "systems" system ON system."id" = part."systemId" AND system."companyId" = part."companyId"
                WHERE bom."inventoryItemId" = NEW."mappingItemId" AND bom."companyId" = NEW."companyId"
                  AND system."facilityId" IS DISTINCT FROM NEW."mappingFacilityId"
            ) THEN RAISE EXCEPTION 'mapping command completed with incompatible BOM'; END IF;
            SELECT COUNT(*) INTO movement_count FROM "stock_movements" movement
             WHERE movement."inventoryCommandId" = NEW."id" AND movement."companyId" = NEW."companyId";
            IF movement_count <> 0 THEN RAISE EXCEPTION 'ASSIGN_FACILITY command cannot own movements'; END IF;
            IF NEW."result"->>'kind' <> 'ASSIGN_FACILITY'
               OR NEW."result"->>'commandId' IS DISTINCT FROM NEW."id"
               OR NEW."result"->>'itemId' IS DISTINCT FROM NEW."mappingItemId"
               OR NEW."result"->>'facilityId' IS DISTINCT FROM NEW."mappingFacilityId"
               OR NEW."result"->'movementId' IS DISTINCT FROM 'null'::jsonb
               OR NEW."result"->>'previousStock' IS DISTINCT FROM command_new_stock::text
               OR NEW."result"->>'newStock' IS DISTINCT FROM command_new_stock::text
               OR NEW."result"->>'version' IS DISTINCT FROM command_item_version::text
               OR NEW."result"->>'replayed' IS DISTINCT FROM 'false'
               OR (SELECT COUNT(*) FROM jsonb_object_keys(NEW."result")) <> 9
               OR jsonb_array_length(jsonb_build_array(NEW."result")) <> 1 THEN
                RAISE EXCEPTION 'mapping command result identity is invalid';
            END IF;
        ELSE
            SELECT COUNT(*), MIN(movement."id"), MIN(movement."inventoryItemId"), MIN(movement."facilityId"),
                   MIN(movement."previousStock"), MIN(movement."newStock")
              INTO movement_count, command_movement_id, command_item_id, command_facility_id,
                   command_previous_stock, command_new_stock
              FROM "stock_movements" movement
             WHERE movement."inventoryCommandId" = NEW."id" AND movement."companyId" = NEW."companyId";
            IF movement_count <> 1 THEN RAISE EXCEPTION 'adjustment command must own exactly one movement'; END IF;
            SELECT item."version", item."currentStock" INTO command_item_version, command_item_current_stock
              FROM "inventory_items" item
             WHERE item."id" = command_item_id AND item."companyId" = NEW."companyId";
            IF NEW."result"->>'kind' <> 'ADJUSTMENT'
               OR NEW."result"->>'commandId' IS DISTINCT FROM NEW."id"
               OR NEW."result"->>'movementId' IS DISTINCT FROM command_movement_id
               OR NEW."result"->>'itemId' IS DISTINCT FROM command_item_id
               OR NEW."result"->>'facilityId' IS DISTINCT FROM command_facility_id
               OR NEW."result"->>'previousStock' IS DISTINCT FROM command_previous_stock::text
               OR NEW."result"->>'newStock' IS DISTINCT FROM command_new_stock::text
               OR command_new_stock IS DISTINCT FROM command_item_current_stock
               OR NEW."result"->>'version' IS DISTINCT FROM command_item_version::text
               OR NEW."result"->>'replayed' IS DISTINCT FROM 'false'
               OR (SELECT COUNT(*) FROM jsonb_object_keys(NEW."result")) <> 9 THEN
                RAISE EXCEPTION 'adjustment command result identity is invalid';
            END IF;
        END IF;
    ELSIF OLD."status" = 'PENDING' AND NEW."status" = 'PENDING' THEN
        IF OLD."result" IS DISTINCT FROM NEW."result" OR OLD."completedAt" IS DISTINCT FROM NEW."completedAt" THEN
            RAISE EXCEPTION 'pending inventory command result is immutable until completion';
        END IF;
    ELSIF OLD."status" = 'COMPLETED' THEN
        IF OLD."status" IS DISTINCT FROM NEW."status" OR OLD."result" IS DISTINCT FROM NEW."result"
           OR OLD."completedAt" IS DISTINCT FROM NEW."completedAt" THEN
            RAISE EXCEPTION 'completed inventory command status, result, and completedAt are immutable';
        END IF;
    ELSE RAISE EXCEPTION 'invalid inventory command status transition'; END IF;
    RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION enforce_stock_movement_facility_scope()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    item_company_id TEXT; item_facility_id TEXT; parent_is_valid BOOLEAN;
    parent_facility_id TEXT; parent_invalid_reason TEXT; proof_command_id TEXT;
    command_kind "InventoryCommandKind"; command_status "InventoryCommandStatus";
    command_actor_id TEXT;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD."facilityId" IS NULL AND NEW."facilityId" IS NOT NULL
           AND OLD."id" IS NOT DISTINCT FROM NEW."id" AND OLD."type" IS NOT DISTINCT FROM NEW."type"
           AND OLD."quantity" IS NOT DISTINCT FROM NEW."quantity" AND OLD."previousStock" IS NOT DISTINCT FROM NEW."previousStock"
           AND OLD."newStock" IS NOT DISTINCT FROM NEW."newStock" AND OLD."reason" IS NOT DISTINCT FROM NEW."reason"
           AND OLD."createdAt" IS NOT DISTINCT FROM NEW."createdAt" AND OLD."inventoryItemId" IS NOT DISTINCT FROM NEW."inventoryItemId"
           AND OLD."companyId" IS NOT DISTINCT FROM NEW."companyId" AND OLD."inventoryCommandId" IS NOT DISTINCT FROM NEW."inventoryCommandId"
           AND OLD."workOrderId" IS NOT DISTINCT FROM NEW."workOrderId" AND OLD."maintenanceRecordId" IS NOT DISTINCT FROM NEW."maintenanceRecordId"
           AND OLD."performedById" IS NOT DISTINCT FROM NEW."performedById" AND OLD."performedByNameSnapshot" IS NOT DISTINCT FROM NEW."performedByNameSnapshot" THEN
            proof_command_id := NULLIF(current_setting('neryth.inventory_mapping_command_id', true), '');
            IF proof_command_id IS NULL OR NOT inventory_mapping_command_is_valid(
                proof_command_id, NEW."companyId", NEW."inventoryItemId", NEW."facilityId"
            ) THEN RAISE EXCEPTION 'invalid movement mapping proof rejected'; END IF;
            SELECT item."companyId", item."facilityId" INTO item_company_id, item_facility_id
              FROM "inventory_items" item WHERE item."id" = NEW."inventoryItemId";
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
        ELSIF OLD."id" IS DISTINCT FROM NEW."id" OR OLD."type" IS DISTINCT FROM NEW."type"
           OR OLD."quantity" IS DISTINCT FROM NEW."quantity" OR OLD."previousStock" IS DISTINCT FROM NEW."previousStock"
           OR OLD."newStock" IS DISTINCT FROM NEW."newStock" OR OLD."reason" IS DISTINCT FROM NEW."reason"
           OR OLD."createdAt" IS DISTINCT FROM NEW."createdAt" OR OLD."inventoryItemId" IS DISTINCT FROM NEW."inventoryItemId"
           OR OLD."companyId" IS DISTINCT FROM NEW."companyId" OR OLD."facilityId" IS DISTINCT FROM NEW."facilityId"
           OR OLD."inventoryCommandId" IS DISTINCT FROM NEW."inventoryCommandId" OR OLD."workOrderId" IS DISTINCT FROM NEW."workOrderId"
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
    SELECT item."companyId", item."facilityId" INTO item_company_id, item_facility_id
      FROM "inventory_items" item WHERE item."id" = NEW."inventoryItemId";
    IF item_company_id IS NULL OR item_company_id <> NEW."companyId" THEN RAISE EXCEPTION 'cross-tenant stock movement rejected'; END IF;
    IF item_facility_id IS NULL OR NEW."facilityId" IS NULL OR item_facility_id IS DISTINCT FROM NEW."facilityId" THEN
        RAISE EXCEPTION 'inconsistent movement facility snapshot rejected';
    END IF;
    IF NEW."newStock" < 0
       OR (NEW."type" = 'IN' AND NEW."newStock" <> NEW."previousStock" + NEW."quantity")
       OR (NEW."type" = 'OUT' AND NEW."newStock" <> NEW."previousStock" - NEW."quantity")
       OR (NEW."type" = 'ADJUSTMENT' AND NEW."newStock" <> NEW."previousStock" + NEW."quantity") THEN
        RAISE EXCEPTION 'stock movement closing balance invariant rejected';
    END IF;
    IF NEW."inventoryCommandId" IS NOT NULL THEN
        SELECT command."kind", command."status", command."actorId" INTO command_kind, command_status, command_actor_id
          FROM "inventory_commands" command
         WHERE command."id" = NEW."inventoryCommandId" AND command."companyId" = NEW."companyId";
        IF command_kind IS NULL OR command_status <> 'PENDING' OR command_kind = 'ASSIGN_FACILITY' THEN
            RAISE EXCEPTION 'invalid or completed inventory command movement rejected';
        END IF;
        IF command_actor_id IS DISTINCT FROM NEW."performedById" THEN
            RAISE EXCEPTION 'command-linked movement actor mismatch rejected';
        END IF;
        IF (command_kind = 'RESTOCK' AND (NEW."type" <> 'IN' OR NEW."quantity" <= 0))
           OR (command_kind = 'REMOVE' AND (NEW."type" <> 'OUT' OR NEW."quantity" <= 0))
           OR (command_kind = 'COUNT_CORRECTION' AND (NEW."type" <> 'ADJUSTMENT' OR NEW."quantity" = 0)) THEN
            RAISE EXCEPTION 'inventory command kind does not match movement';
        END IF;
    END IF;
    IF NEW."performedById" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "users" actor WHERE actor."id" = NEW."performedById" AND actor."companyId" = NEW."companyId"
    ) THEN RAISE EXCEPTION 'cross-tenant stock movement actor rejected'; END IF;
    SELECT resolver.is_valid, resolver.facility_id, resolver.reason
      INTO parent_is_valid, parent_facility_id, parent_invalid_reason
      FROM resolve_inventory_movement_parent_facility(NEW."companyId", NEW."workOrderId", NEW."maintenanceRecordId") resolver;
    IF parent_is_valid IS NOT TRUE THEN RAISE EXCEPTION 'invalid movement parent evidence: %', parent_invalid_reason; END IF;
    IF parent_facility_id IS NOT NULL AND parent_facility_id IS DISTINCT FROM NEW."facilityId" THEN
        RAISE EXCEPTION 'inconsistent movement parent facility rejected';
    END IF;
    RETURN NEW;
END
$$;

COMMIT;
