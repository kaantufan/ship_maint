-- CP2 deterministic inventory scope backfill and database guards.
-- Static contract tests cover this file in Task 5. Real PostgreSQL 16
-- execution/rehearsal is intentionally deferred to Tasks 13 and 14.

-- Map only unambiguous, active inventory rows. Candidate SKU conflicts include
-- already-mapped rows as well as this cutover's candidate rows.
WITH active_facility_counts AS (
    SELECT
        f."companyId",
        COUNT(*) AS facility_count,
        MIN(f."id") AS single_facility_id
    FROM "facilities" f
    WHERE f."isActive" = true AND f."deletedAt" IS NULL
    GROUP BY f."companyId"
),
bom_facility_evidence AS (
    SELECT
        bom."inventoryItemId",
        bom."companyId",
        COUNT(DISTINCT facility."id") AS facility_count,
        MIN(facility."id") AS facility_id,
        jsonb_build_object(
            'partIds', jsonb_agg(DISTINCT part."id"),
            'facilityIds', jsonb_agg(DISTINCT facility."id")
        ) AS evidence
    FROM "bill_of_materials" bom
    JOIN "parts" part
      ON part."id" = bom."partId"
     AND part."companyId" = bom."companyId"
     AND part."deletedAt" IS NULL
    JOIN "systems" system
      ON system."id" = part."systemId"
     AND system."companyId" = bom."companyId"
     AND system."deletedAt" IS NULL
    JOIN "facilities" facility
      ON facility."id" = system."facilityId"
     AND facility."companyId" = bom."companyId"
     AND facility."isActive" = true
     AND facility."deletedAt" IS NULL
    GROUP BY bom."inventoryItemId", bom."companyId"
),
candidate_evidence AS (
    SELECT
        item."id",
        item."companyId",
        item."partNumber",
        CASE
            WHEN facilities.facility_count = 1 THEN facilities.single_facility_id
            WHEN bom.facility_count = 1 THEN bom.facility_id
            ELSE NULL
        END AS candidate_facility_id,
        CASE
            WHEN facilities.facility_count = 1 THEN 'single-active-facility'
            WHEN bom.facility_count = 1 THEN 'unanimous-active-bom-parents'
            ELSE NULL
        END AS algorithm,
        CASE
            WHEN facilities.facility_count = 1 THEN jsonb_build_object(
                'activeFacilityCount', facilities.facility_count,
                'activeFacilityId', facilities.single_facility_id
            )
            WHEN bom.facility_count = 1 THEN bom.evidence
            ELSE '{}'::jsonb
        END AS evidence
    FROM "inventory_items" item
    LEFT JOIN active_facility_counts facilities
      ON facilities."companyId" = item."companyId"
    LEFT JOIN bom_facility_evidence bom
      ON bom."inventoryItemId" = item."id"
     AND bom."companyId" = item."companyId"
    WHERE item."facilityId" IS NULL
      AND item."deletedAt" IS NULL
),
eligible_candidates AS (
    SELECT * FROM candidate_evidence
    WHERE candidate_facility_id IS NOT NULL
),
candidate_inventory_projection AS (
    SELECT
        item."id",
        item."companyId",
        item."facilityId" AS facility_id,
        item."partNumber"
    FROM "inventory_items" item
    WHERE item."facilityId" IS NOT NULL
      AND item."deletedAt" IS NULL
      AND item."partNumber" IS NOT NULL
      AND btrim(item."partNumber") <> ''
    UNION ALL
    SELECT
        candidate."id",
        candidate."companyId",
        candidate.candidate_facility_id,
        candidate."partNumber"
    FROM eligible_candidates candidate
    WHERE candidate."partNumber" IS NOT NULL
      AND btrim(candidate."partNumber") <> ''
),
normalized_sku_conflicts AS (
    SELECT
        projection."companyId",
        projection.facility_id,
        lower(btrim(projection."partNumber")) AS normalized_part_number,
        COUNT(*) AS duplicate_count
    FROM candidate_inventory_projection projection
    GROUP BY
        projection."companyId",
        projection.facility_id,
        lower(btrim(projection."partNumber"))
    HAVING COUNT(*) > 1
),
mappable_items AS (
    SELECT candidate.*
    FROM eligible_candidates candidate
    LEFT JOIN normalized_sku_conflicts conflicts
      ON conflicts."companyId" = candidate."companyId"
     AND conflicts.facility_id = candidate.candidate_facility_id
     AND conflicts.normalized_part_number = lower(btrim(candidate."partNumber"))
    WHERE candidate."partNumber" IS NULL
       OR btrim(candidate."partNumber") = ''
       OR conflicts.normalized_part_number IS NULL
),
updated_items AS (
    UPDATE "inventory_items" item
    SET "facilityId" = candidate.candidate_facility_id
    FROM mappable_items candidate
    WHERE item."id" = candidate."id"
      AND item."companyId" = candidate."companyId"
      AND item."facilityId" IS NULL
    RETURNING
        item."id",
        item."companyId",
        item."facilityId" AS new_facility_id,
        candidate.algorithm,
        candidate.evidence
)
INSERT INTO "activity_logs" (
    "id",
    "action",
    "entityType",
    "entityId",
    "description",
    "metadata",
    "ipAddress",
    "createdAt",
    "userId",
    "userNameSnapshot",
    "companyId"
)
SELECT
    md5('cp2-inventory-scope-v1:' || updated."id"),
    'UPDATE'::"LogAction",
    'InventoryItem',
    updated."id",
    'CP2 deterministic inventory facility backfill',
    jsonb_build_object(
        'oldFacilityId', NULL,
        'newFacilityId', updated.new_facility_id,
        'algorithm', updated.algorithm,
        'evidence', updated.evidence,
        'cutoverKey', 'cp2-inventory-scope-v1:' || updated."id"
    ),
    NULL,
    CURRENT_TIMESTAMP,
    NULL AS "userId",
    NULL,
    updated."companyId"
FROM updated_items updated
WHERE NOT EXISTS (
    SELECT 1
    FROM "activity_logs" prior
    WHERE prior."companyId" = updated."companyId"
      AND prior."entityType" = 'InventoryItem'
      AND prior."entityId" = updated."id"
      AND prior."metadata" ->> 'cutoverKey' = 'cp2-inventory-scope-v1:' || updated."id"
);

-- Snapshot movement scope only when parent evidence is consistent. A parent/item
-- disagreement remains quarantined rather than being guessed.
WITH movement_parent_evidence AS (
    SELECT
        movement."id",
        movement."companyId",
        movement."inventoryItemId",
        item."facilityId" AS item_facility_id,
        work_order."facilityId" AS work_order_facility_id,
        maintenance_facility."id" AS maintenance_facility_id,
        CASE
            WHEN work_order."facilityId" IS NOT NULL
             AND maintenance_facility."id" IS NOT NULL
             AND work_order."facilityId" <> maintenance_facility."id"
            THEN true
            ELSE false
        END AS parent_conflict
    FROM "stock_movements" movement
    JOIN "inventory_items" item
      ON item."id" = movement."inventoryItemId"
     AND item."companyId" = movement."companyId"
    LEFT JOIN "work_orders" work_order
      ON work_order."id" = movement."workOrderId"
     AND work_order."companyId" = movement."companyId"
    LEFT JOIN "maintenance_records" maintenance
      ON maintenance."id" = movement."maintenanceRecordId"
     AND maintenance."companyId" = movement."companyId"
    LEFT JOIN "parts" maintenance_part
      ON maintenance_part."id" = maintenance."partId"
     AND maintenance_part."companyId" = movement."companyId"
    LEFT JOIN "systems" maintenance_system
      ON maintenance_system."id" = maintenance_part."systemId"
     AND maintenance_system."companyId" = movement."companyId"
    LEFT JOIN "facilities" maintenance_facility
      ON maintenance_facility."id" = maintenance_system."facilityId"
     AND maintenance_facility."companyId" = movement."companyId"
    WHERE movement."facilityId" IS NULL
),
movement_candidates AS (
    SELECT
        evidence."id",
        evidence."companyId",
        evidence.item_facility_id,
        COALESCE(
            evidence.work_order_facility_id,
            evidence.maintenance_facility_id
        ) AS parent_facility_id,
        evidence.parent_conflict
    FROM movement_parent_evidence evidence
),
consistent_movement_candidates AS (
    SELECT
        candidate."id",
        candidate."companyId",
        COALESCE(candidate.parent_facility_id, candidate.item_facility_id) AS candidate_facility_id
    FROM movement_candidates candidate
    WHERE candidate.parent_conflict = false
      AND (
          candidate.parent_facility_id IS NULL
          OR candidate.item_facility_id IS NULL
          OR candidate.parent_facility_id = candidate.item_facility_id
      )
)
UPDATE "stock_movements" movement
SET "facilityId" = candidate.candidate_facility_id
FROM consistent_movement_candidates candidate
WHERE movement."id" = candidate."id"
  AND movement."companyId" = candidate."companyId"
  AND movement."facilityId" IS NULL
  AND candidate.candidate_facility_id IS NOT NULL;

-- Explicit preflight makes validation failures actionable and ensures quarantine
-- rows remain nullable while true cross-tenant corruption blocks the cutover.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "inventory_items" item
        LEFT JOIN "facilities" facility
          ON facility."id" = item."facilityId" AND facility."companyId" = item."companyId"
        WHERE item."facilityId" IS NOT NULL AND facility."id" IS NULL
    ) THEN
        RAISE EXCEPTION 'CP2 preflight: inventory item has a foreign tenant facility';
    END IF;

    IF EXISTS (
        SELECT 1 FROM "stock_movements" movement
        LEFT JOIN "inventory_items" item
          ON item."id" = movement."inventoryItemId" AND item."companyId" = movement."companyId"
        WHERE item."id" IS NULL
    ) THEN
        RAISE EXCEPTION 'CP2 preflight: stock movement has a foreign tenant inventory item';
    END IF;

    IF EXISTS (
        SELECT 1 FROM "stock_movements" movement
        LEFT JOIN "facilities" facility
          ON facility."id" = movement."facilityId" AND facility."companyId" = movement."companyId"
        WHERE movement."facilityId" IS NOT NULL AND facility."id" IS NULL
    ) THEN
        RAISE EXCEPTION 'CP2 preflight: stock movement has a foreign tenant facility';
    END IF;

    IF EXISTS (
        SELECT 1 FROM "bill_of_materials" bom
        LEFT JOIN "parts" part
          ON part."id" = bom."partId" AND part."companyId" = bom."companyId"
        LEFT JOIN "inventory_items" item
          ON item."id" = bom."inventoryItemId" AND item."companyId" = bom."companyId"
        WHERE part."id" IS NULL OR item."id" IS NULL
    ) THEN
        RAISE EXCEPTION 'CP2 preflight: BOM contains a cross-tenant reference';
    END IF;

    IF EXISTS (
        SELECT 1 FROM "stock_movements"
        WHERE "inventoryCommandId" IS NOT NULL
          AND NOT (
              ("type" = 'ADJUSTMENT' AND "quantity" <> 0) OR
              ("type" IN ('IN', 'OUT') AND "quantity" > 0)
          )
    ) THEN
        RAISE EXCEPTION 'CP2 preflight: command-linked movement has invalid signed quantity';
    END IF;
END
$$;

ALTER TABLE "inventory_items"
    VALIDATE CONSTRAINT "inventory_items_facilityId_companyId_fkey";
ALTER TABLE "stock_movements"
    VALIDATE CONSTRAINT "stock_movements_inventoryItemId_companyId_fkey";
ALTER TABLE "stock_movements"
    VALIDATE CONSTRAINT "stock_movements_facilityId_companyId_fkey";
ALTER TABLE "stock_movements"
    VALIDATE CONSTRAINT "stock_movements_inventoryCommandId_companyId_fkey";
ALTER TABLE "stock_movements"
    VALIDATE CONSTRAINT "inventory_command_movement_quantity_check";
ALTER TABLE "bill_of_materials"
    VALIDATE CONSTRAINT "bill_of_materials_partId_companyId_fkey";
ALTER TABLE "bill_of_materials"
    VALIDATE CONSTRAINT "bill_of_materials_inventoryItemId_companyId_fkey";
ALTER TABLE "stock_movements"
    VALIDATE CONSTRAINT "stock_movements_companyId_fkey";
ALTER TABLE "bill_of_materials"
    VALIDATE CONSTRAINT "bill_of_materials_companyId_fkey";
ALTER TABLE "inventory_commands"
    VALIDATE CONSTRAINT "inventory_commands_companyId_fkey";
ALTER TABLE "inventory_commands"
    VALIDATE CONSTRAINT "inventory_commands_actorId_fkey";

CREATE OR REPLACE FUNCTION enforce_bom_inventory_facility_scope()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    part_company_id TEXT;
    part_facility_id TEXT;
    item_company_id TEXT;
    item_facility_id TEXT;
BEGIN
    SELECT part."companyId", system."facilityId"
      INTO part_company_id, part_facility_id
      FROM "parts" part
      JOIN "systems" system
        ON system."id" = part."systemId" AND system."companyId" = part."companyId"
     WHERE part."id" = NEW."partId";

    SELECT item."companyId", item."facilityId"
      INTO item_company_id, item_facility_id
      FROM "inventory_items" item
     WHERE item."id" = NEW."inventoryItemId";

    IF part_company_id IS NULL OR item_company_id IS NULL
       OR part_company_id <> NEW."companyId"
       OR item_company_id <> NEW."companyId" THEN
        RAISE EXCEPTION 'cross-tenant BOM reference rejected';
    END IF;

    IF item_facility_id IS NULL OR part_facility_id IS DISTINCT FROM item_facility_id THEN
        RAISE EXCEPTION 'cross-facility BOM reference rejected';
    END IF;
    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS "bill_of_materials_inventory_facility_guard" ON "bill_of_materials";
CREATE TRIGGER "bill_of_materials_inventory_facility_guard"
BEFORE INSERT OR UPDATE OF "partId", "inventoryItemId", "companyId"
ON "bill_of_materials"
FOR EACH ROW EXECUTE FUNCTION enforce_bom_inventory_facility_scope();

CREATE OR REPLACE FUNCTION enforce_inventory_item_facility_scope()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND OLD."companyId" IS DISTINCT FROM NEW."companyId" THEN
        RAISE EXCEPTION 'inventory item tenant is immutable';
    END IF;

    IF TG_OP = 'UPDATE'
       AND OLD."facilityId" IS DISTINCT FROM NEW."facilityId"
       AND OLD."facilityId" IS NOT NULL THEN
        RAISE EXCEPTION 'inventory item facility is immutable after assignment/history';
    END IF;

    IF NEW."facilityId" IS NULL OR (TG_OP = 'UPDATE' AND OLD."facilityId" IS NOT DISTINCT FROM NEW."facilityId") THEN
        RETURN NEW;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM "facilities" facility
        WHERE facility."id" = NEW."facilityId"
          AND facility."companyId" = NEW."companyId"
          AND facility."deletedAt" IS NULL
    ) THEN
        RAISE EXCEPTION 'invalid null-to-facility inventory mapping rejected';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM "bill_of_materials" bom
        JOIN "parts" part ON part."id" = bom."partId" AND part."companyId" = bom."companyId"
        JOIN "systems" system ON system."id" = part."systemId" AND system."companyId" = part."companyId"
        WHERE bom."inventoryItemId" = NEW."id"
          AND bom."companyId" = NEW."companyId"
          AND system."facilityId" IS DISTINCT FROM NEW."facilityId"
    ) THEN
        RAISE EXCEPTION 'cross-facility BOM prevents inventory mapping';
    END IF;

    IF EXISTS (
        SELECT 1 FROM "stock_movements" movement
        WHERE movement."inventoryItemId" = NEW."id"
          AND movement."companyId" = NEW."companyId"
          AND movement."facilityId" IS NOT NULL
          AND movement."facilityId" IS DISTINCT FROM NEW."facilityId"
    ) THEN
        RAISE EXCEPTION 'movement facility history prevents inventory mapping';
    END IF;
    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS "inventory_items_facility_guard" ON "inventory_items";
CREATE TRIGGER "inventory_items_facility_guard"
BEFORE INSERT OR UPDATE OF "facilityId", "companyId"
ON "inventory_items"
FOR EACH ROW EXECUTE FUNCTION enforce_inventory_item_facility_scope();

CREATE OR REPLACE FUNCTION enforce_inventory_command_scope()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW."actorId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "users" actor
        WHERE actor."id" = NEW."actorId"
          AND actor."companyId" = NEW."companyId"
    ) THEN
        RAISE EXCEPTION 'cross-tenant inventory command actor rejected';
    END IF;

    IF TG_OP = 'UPDATE' AND (
        OLD."companyId" IS DISTINCT FROM NEW."companyId"
        OR OLD."idempotencyKey" IS DISTINCT FROM NEW."idempotencyKey"
        OR OLD."kind" IS DISTINCT FROM NEW."kind"
        OR OLD."payloadHash" IS DISTINCT FROM NEW."payloadHash"
        OR OLD."actorNameSnapshot" IS DISTINCT FROM NEW."actorNameSnapshot"
        OR OLD."createdAt" IS DISTINCT FROM NEW."createdAt"
    ) THEN
        RAISE EXCEPTION 'inventory command identity and actor snapshot are immutable';
    END IF;

    IF TG_OP = 'UPDATE'
       AND OLD."status" = 'COMPLETED'
       AND NEW."status" IS DISTINCT FROM OLD."status" THEN
        RAISE EXCEPTION 'completed inventory command status is immutable';
    END IF;
    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS "inventory_commands_scope_guard" ON "inventory_commands";
CREATE TRIGGER "inventory_commands_scope_guard"
BEFORE INSERT OR UPDATE OF "companyId", "actorId", "actorNameSnapshot", "idempotencyKey", "kind", "payloadHash", "status", "createdAt"
ON "inventory_commands"
FOR EACH ROW EXECUTE FUNCTION enforce_inventory_command_scope();

CREATE OR REPLACE FUNCTION enforce_stock_movement_facility_scope()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    item_company_id TEXT;
    item_facility_id TEXT;
    work_order_company_id TEXT;
    work_order_facility_id TEXT;
    maintenance_company_id TEXT;
    maintenance_facility_id TEXT;
BEGIN
    IF TG_OP = 'UPDATE' AND (
        OLD."facilityId" IS DISTINCT FROM NEW."facilityId"
        OR OLD."companyId" IS DISTINCT FROM NEW."companyId"
        OR OLD."inventoryItemId" IS DISTINCT FROM NEW."inventoryItemId"
        OR OLD."inventoryCommandId" IS DISTINCT FROM NEW."inventoryCommandId"
    ) THEN
        RAISE EXCEPTION 'stock movement scope snapshots are immutable';
    END IF;

    SELECT item."companyId", item."facilityId"
      INTO item_company_id, item_facility_id
      FROM "inventory_items" item
     WHERE item."id" = NEW."inventoryItemId";

    IF item_company_id IS NULL OR item_company_id <> NEW."companyId" THEN
        RAISE EXCEPTION 'cross-tenant stock movement rejected';
    END IF;
    IF item_facility_id IS NULL
       OR NEW."facilityId" IS NULL
       OR item_facility_id IS DISTINCT FROM NEW."facilityId" THEN
        RAISE EXCEPTION 'inconsistent movement facility snapshot rejected';
    END IF;

    IF NEW."inventoryCommandId" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "inventory_commands" command
        WHERE command."id" = NEW."inventoryCommandId"
          AND command."companyId" = NEW."companyId"
    ) THEN
        RAISE EXCEPTION 'cross-tenant inventory command movement rejected';
    END IF;

    IF NEW."performedById" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "users" actor
        WHERE actor."id" = NEW."performedById"
          AND actor."companyId" = NEW."companyId"
    ) THEN
        RAISE EXCEPTION 'cross-tenant stock movement actor rejected';
    END IF;

    IF NEW."workOrderId" IS NOT NULL THEN
        SELECT work_order."companyId", work_order."facilityId"
          INTO work_order_company_id, work_order_facility_id
          FROM "work_orders" work_order
         WHERE work_order."id" = NEW."workOrderId";
        IF work_order_company_id IS NULL OR work_order_company_id <> NEW."companyId" THEN
            RAISE EXCEPTION 'cross-tenant work-order movement rejected';
        END IF;
    END IF;

    IF NEW."maintenanceRecordId" IS NOT NULL THEN
        SELECT maintenance."companyId", system."facilityId"
          INTO maintenance_company_id, maintenance_facility_id
          FROM "maintenance_records" maintenance
          JOIN "parts" part
            ON part."id" = maintenance."partId" AND part."companyId" = maintenance."companyId"
          JOIN "systems" system
            ON system."id" = part."systemId" AND system."companyId" = maintenance."companyId"
         WHERE maintenance."id" = NEW."maintenanceRecordId";
        IF maintenance_company_id IS NULL OR maintenance_company_id <> NEW."companyId" THEN
            RAISE EXCEPTION 'cross-tenant maintenance movement rejected';
        END IF;
    END IF;

    IF work_order_facility_id IS NOT NULL
       AND maintenance_facility_id IS NOT NULL
       AND work_order_facility_id IS DISTINCT FROM maintenance_facility_id THEN
        RAISE EXCEPTION 'conflicting movement parent facilities rejected';
    END IF;
    IF COALESCE(work_order_facility_id, maintenance_facility_id) IS NOT NULL
       AND COALESCE(work_order_facility_id, maintenance_facility_id) IS DISTINCT FROM NEW."facilityId" THEN
        RAISE EXCEPTION 'inconsistent movement parent facility rejected';
    END IF;
    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS "stock_movements_facility_guard" ON "stock_movements";
CREATE TRIGGER "stock_movements_facility_guard"
BEFORE INSERT OR UPDATE OF "facilityId", "companyId", "inventoryItemId", "inventoryCommandId", "workOrderId", "maintenanceRecordId", "performedById"
ON "stock_movements"
FOR EACH ROW EXECUTE FUNCTION enforce_stock_movement_facility_scope();

-- A valid BOM must remain valid when its maintained part or parent system moves.
CREATE OR REPLACE FUNCTION enforce_inventory_parent_bom_scope()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    target_company_id TEXT;
    target_facility_id TEXT;
BEGIN
    IF TG_TABLE_NAME = 'parts' THEN
        SELECT system."companyId", system."facilityId"
          INTO target_company_id, target_facility_id
          FROM "systems" system
         WHERE system."id" = NEW."systemId";

        IF target_company_id IS NULL OR target_company_id <> NEW."companyId" THEN
            RAISE EXCEPTION 'cross-tenant part system mutation rejected';
        END IF;
        IF EXISTS (
            SELECT 1
            FROM "bill_of_materials" bom
            JOIN "inventory_items" item
              ON item."id" = bom."inventoryItemId" AND item."companyId" = bom."companyId"
            WHERE bom."partId" = NEW."id"
              AND (item."facilityId" IS NULL OR item."facilityId" IS DISTINCT FROM target_facility_id)
        ) THEN
            RAISE EXCEPTION 'cross-facility BOM part mutation rejected';
        END IF;
        IF EXISTS (
            SELECT 1
            FROM "maintenance_records" maintenance
            JOIN "stock_movements" movement
              ON movement."maintenanceRecordId" = maintenance."id"
             AND movement."companyId" = maintenance."companyId"
            WHERE maintenance."partId" = NEW."id"
              AND (movement."facilityId" IS NULL OR movement."facilityId" IS DISTINCT FROM target_facility_id)
        ) THEN
            RAISE EXCEPTION 'maintenance movement history blocks part facility mutation';
        END IF;
    ELSE
        target_company_id := NEW."companyId";
        target_facility_id := NEW."facilityId";
        IF EXISTS (
            SELECT 1
            FROM "parts" part
            JOIN "bill_of_materials" bom
              ON bom."partId" = part."id" AND bom."companyId" = part."companyId"
            JOIN "inventory_items" item
              ON item."id" = bom."inventoryItemId" AND item."companyId" = bom."companyId"
            WHERE part."systemId" = NEW."id"
              AND (item."facilityId" IS NULL OR item."facilityId" IS DISTINCT FROM target_facility_id)
        ) THEN
            RAISE EXCEPTION 'cross-facility BOM system mutation rejected';
        END IF;
        IF EXISTS (
            SELECT 1
            FROM "parts" part
            JOIN "maintenance_records" maintenance
              ON maintenance."partId" = part."id" AND maintenance."companyId" = part."companyId"
            JOIN "stock_movements" movement
              ON movement."maintenanceRecordId" = maintenance."id"
             AND movement."companyId" = maintenance."companyId"
            WHERE part."systemId" = NEW."id"
              AND (movement."facilityId" IS NULL OR movement."facilityId" IS DISTINCT FROM target_facility_id)
        ) THEN
            RAISE EXCEPTION 'maintenance movement history blocks system facility mutation';
        END IF;
    END IF;
    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS "parts_inventory_bom_scope_guard" ON "parts";
CREATE TRIGGER "parts_inventory_bom_scope_guard"
BEFORE UPDATE OF "systemId", "companyId" ON "parts"
FOR EACH ROW EXECUTE FUNCTION enforce_inventory_parent_bom_scope();

DROP TRIGGER IF EXISTS "systems_inventory_bom_scope_guard" ON "systems";
CREATE TRIGGER "systems_inventory_bom_scope_guard"
BEFORE UPDATE OF "facilityId", "companyId" ON "systems"
FOR EACH ROW EXECUTE FUNCTION enforce_inventory_parent_bom_scope();

CREATE OR REPLACE FUNCTION enforce_movement_parent_scope_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    target_facility_id TEXT;
    target_company_id TEXT;
BEGIN
    IF TG_TABLE_NAME = 'work_orders' THEN
        target_facility_id := NEW."facilityId";
        target_company_id := NEW."companyId";
        IF EXISTS (
            SELECT 1 FROM "stock_movements" movement
            WHERE movement."workOrderId" = NEW."id"
              AND (
                  movement."companyId" IS DISTINCT FROM target_company_id
                  OR movement."facilityId" IS NULL
                  OR movement."facilityId" IS DISTINCT FROM target_facility_id
              )
        ) THEN
            RAISE EXCEPTION 'stock movement history blocks work-order facility mutation';
        END IF;
    ELSE
        SELECT part."companyId", system."facilityId"
          INTO target_company_id, target_facility_id
          FROM "parts" part
          JOIN "systems" system
            ON system."id" = part."systemId" AND system."companyId" = part."companyId"
         WHERE part."id" = NEW."partId";

        IF target_company_id IS NULL OR target_company_id <> NEW."companyId" THEN
            RAISE EXCEPTION 'cross-tenant maintenance parent mutation rejected';
        END IF;
        IF EXISTS (
            SELECT 1 FROM "stock_movements" movement
            WHERE movement."maintenanceRecordId" = NEW."id"
              AND (
                  movement."companyId" IS DISTINCT FROM target_company_id
                  OR movement."facilityId" IS NULL
                  OR movement."facilityId" IS DISTINCT FROM target_facility_id
              )
        ) THEN
            RAISE EXCEPTION 'stock movement history blocks maintenance facility mutation';
        END IF;
    END IF;
    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS "work_orders_movement_scope_guard" ON "work_orders";
CREATE TRIGGER "work_orders_movement_scope_guard"
BEFORE UPDATE OF "facilityId", "companyId" ON "work_orders"
FOR EACH ROW EXECUTE FUNCTION enforce_movement_parent_scope_mutation();

DROP TRIGGER IF EXISTS "maintenance_records_movement_scope_guard" ON "maintenance_records";
CREATE TRIGGER "maintenance_records_movement_scope_guard"
BEFORE UPDATE OF "partId", "companyId" ON "maintenance_records"
FOR EACH ROW EXECUTE FUNCTION enforce_movement_parent_scope_mutation();

-- Cutover logs are evidence, not mutable application records.
CREATE OR REPLACE FUNCTION protect_inventory_scope_cutover_log()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD."metadata" ->> 'cutoverKey' LIKE 'cp2-inventory-scope-v1:%' THEN
        RAISE EXCEPTION 'inventory scope cutover audit logs are immutable';
    END IF;
    RETURN COALESCE(NEW, OLD);
END
$$;

DROP TRIGGER IF EXISTS "activity_logs_inventory_scope_cutover_guard" ON "activity_logs";
CREATE TRIGGER "activity_logs_inventory_scope_cutover_guard"
BEFORE UPDATE OR DELETE ON "activity_logs"
FOR EACH ROW EXECUTE FUNCTION protect_inventory_scope_cutover_log();
