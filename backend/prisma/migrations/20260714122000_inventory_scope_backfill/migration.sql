-- CP2 deterministic inventory scope backfill and database guards.
-- Static contract tests cover this file in Task 5. Real PostgreSQL 16
-- execution/rehearsal is intentionally deferred to Tasks 13 and 14.

BEGIN;

-- A safe manual rerun may encounter this stage's guards from a prior completed
-- execution. Remove them inside the transaction before deterministic backfill;
-- every guard is recreated before COMMIT, so no partial unguarded state escapes.
DROP TRIGGER IF EXISTS "activity_logs_inventory_scope_cutover_guard" ON "activity_logs";
DROP TRIGGER IF EXISTS "maintenance_records_movement_scope_guard" ON "maintenance_records";
DROP TRIGGER IF EXISTS "work_orders_movement_scope_guard" ON "work_orders";
DROP TRIGGER IF EXISTS "systems_inventory_bom_scope_guard" ON "systems";
DROP TRIGGER IF EXISTS "parts_inventory_bom_scope_guard" ON "parts";
DROP TRIGGER IF EXISTS "stock_movements_facility_guard" ON "stock_movements";
DROP TRIGGER IF EXISTS "users_inventory_actor_company_guard" ON "users";
DROP TRIGGER IF EXISTS "inventory_commands_scope_guard" ON "inventory_commands";
DROP TRIGGER IF EXISTS "inventory_items_facility_guard" ON "inventory_items";
DROP TRIGGER IF EXISTS "bill_of_materials_inventory_facility_guard" ON "bill_of_materials";

-- Resolve each WorkOrder evidence chain without guessing. This argument-based
-- core is also usable by BEFORE UPDATE guards where NEW is not visible through
-- a table lookup yet.
CREATE OR REPLACE FUNCTION resolve_work_order_facility_evidence(
    p_company_id TEXT,
    p_direct_facility_id TEXT,
    p_system_id TEXT,
    p_part_id TEXT
)
RETURNS TABLE (is_valid BOOLEAN, facility_id TEXT, reason TEXT)
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    evidence_facilities TEXT[] := ARRAY[]::TEXT[];
    resolved_facility_id TEXT;
BEGIN
    is_valid := true;
    facility_id := NULL;
    reason := NULL;

    IF p_direct_facility_id IS NOT NULL THEN
        SELECT facility."id"
          INTO resolved_facility_id
          FROM "facilities" facility
         WHERE facility."id" = p_direct_facility_id
           AND facility."companyId" = p_company_id;
        IF NOT FOUND THEN
            is_valid := false;
            reason := 'work-order direct facility is missing or foreign';
            RETURN NEXT;
            RETURN;
        END IF;
        evidence_facilities := array_append(evidence_facilities, resolved_facility_id);
    END IF;

    IF p_system_id IS NOT NULL THEN
        SELECT facility."id"
          INTO resolved_facility_id
          FROM "systems" system
          JOIN "facilities" facility
            ON facility."id" = system."facilityId"
           AND facility."companyId" = system."companyId"
         WHERE system."id" = p_system_id
           AND system."companyId" = p_company_id;
        IF NOT FOUND THEN
            is_valid := false;
            reason := 'work-order system chain is missing or foreign';
            RETURN NEXT;
            RETURN;
        END IF;
        evidence_facilities := array_append(evidence_facilities, resolved_facility_id);
    END IF;

    IF p_part_id IS NOT NULL THEN
        SELECT facility."id"
          INTO resolved_facility_id
          FROM "parts" part
          JOIN "systems" system
            ON system."id" = part."systemId"
           AND system."companyId" = part."companyId"
          JOIN "facilities" facility
            ON facility."id" = system."facilityId"
           AND facility."companyId" = system."companyId"
         WHERE part."id" = p_part_id
           AND part."companyId" = p_company_id;
        IF NOT FOUND THEN
            is_valid := false;
            reason := 'work-order part chain is missing or foreign';
            RETURN NEXT;
            RETURN;
        END IF;
        evidence_facilities := array_append(evidence_facilities, resolved_facility_id);
    END IF;

    IF cardinality(evidence_facilities) > 0 THEN
        facility_id := evidence_facilities[1];
        IF EXISTS (
            SELECT 1 FROM unnest(evidence_facilities) evidence(facility)
            WHERE evidence.facility IS DISTINCT FROM facility_id
        ) THEN
            is_valid := false;
            facility_id := NULL;
            reason := 'internal parent facility disagreement';
        END IF;
    END IF;
    RETURN NEXT;
END
$$;

CREATE OR REPLACE FUNCTION resolve_maintenance_facility_evidence(
    p_company_id TEXT,
    p_part_id TEXT
)
RETURNS TABLE (is_valid BOOLEAN, facility_id TEXT, reason TEXT)
LANGUAGE plpgsql
STABLE
AS $$
BEGIN
    IF p_part_id IS NULL THEN
        is_valid := false;
        facility_id := NULL;
        reason := 'maintenance part is missing';
        RETURN NEXT;
        RETURN;
    END IF;

    SELECT evidence.is_valid, evidence.facility_id, evidence.reason
      INTO is_valid, facility_id, reason
      FROM resolve_work_order_facility_evidence(p_company_id, NULL, NULL, p_part_id) evidence;
    RETURN NEXT;
END
$$;

-- This is the canonical persisted-parent resolver used by backfill, mapping,
-- movement insertion, and mutation guards. It returns one row and never guesses.
CREATE OR REPLACE FUNCTION resolve_inventory_movement_parent_facility(
    p_company_id TEXT,
    work_order_id TEXT,
    maintenance_record_id TEXT
)
RETURNS TABLE (is_valid BOOLEAN, has_parent BOOLEAN, facility_id TEXT, reason TEXT)
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    work_order_valid BOOLEAN := true;
    maintenance_valid BOOLEAN := true;
    work_order_facility_id TEXT;
    maintenance_facility_id TEXT;
    work_order_reason TEXT;
    maintenance_reason TEXT;
    work_order_direct_facility_id TEXT;
    work_order_system_id TEXT;
    work_order_part_id TEXT;
    maintenance_part_id TEXT;
BEGIN
    is_valid := true;
    has_parent := work_order_id IS NOT NULL OR maintenance_record_id IS NOT NULL;
    facility_id := NULL;
    reason := NULL;

    IF work_order_id IS NOT NULL THEN
        SELECT
            work_order."facilityId",
            work_order."systemId",
            work_order."partId"
          INTO
            work_order_direct_facility_id,
            work_order_system_id,
            work_order_part_id
          FROM "work_orders" work_order
         WHERE work_order."id" = work_order_id
           AND work_order."companyId" = p_company_id;

        IF NOT FOUND THEN
            is_valid := false;
            reason := 'work-order parent is missing or foreign';
            RETURN NEXT;
            RETURN;
        END IF;

        SELECT evidence.is_valid, evidence.facility_id, evidence.reason
          INTO work_order_valid, work_order_facility_id, work_order_reason
          FROM resolve_work_order_facility_evidence(
              p_company_id,
              work_order_direct_facility_id,
              work_order_system_id,
              work_order_part_id
          ) evidence;
        IF work_order_valid IS NOT TRUE THEN
            is_valid := false;
            reason := work_order_reason;
            RETURN NEXT;
            RETURN;
        END IF;
    END IF;

    IF maintenance_record_id IS NOT NULL THEN
        SELECT maintenance."partId"
          INTO maintenance_part_id
          FROM "maintenance_records" maintenance
         WHERE maintenance."id" = maintenance_record_id
           AND maintenance."companyId" = p_company_id;

        IF NOT FOUND THEN
            is_valid := false;
            reason := 'maintenance parent is missing or foreign';
            RETURN NEXT;
            RETURN;
        END IF;

        SELECT evidence.is_valid, evidence.facility_id, evidence.reason
          INTO maintenance_valid, maintenance_facility_id, maintenance_reason
          FROM resolve_maintenance_facility_evidence(p_company_id, maintenance_part_id) evidence;
        IF maintenance_valid IS NOT TRUE THEN
            is_valid := false;
            reason := maintenance_reason;
            RETURN NEXT;
            RETURN;
        END IF;
    END IF;

    IF work_order_facility_id IS NOT NULL
       AND maintenance_facility_id IS NOT NULL
       AND work_order_facility_id IS DISTINCT FROM maintenance_facility_id THEN
        is_valid := false;
        reason := 'internal parent facility disagreement';
        RETURN NEXT;
        RETURN;
    END IF;

    facility_id := COALESCE(work_order_facility_id, maintenance_facility_id);
    RETURN NEXT;
END
$$;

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
            'partIds', jsonb_agg(DISTINCT part."id" ORDER BY part."id"),
            'facilityIds', jsonb_agg(DISTINCT facility."id" ORDER BY facility."id")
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
        item."facilityId" AS item_facility_id,
        resolver.facility_id AS parent_facility_id,
        resolver.is_valid AS parent_is_valid,
        resolver.reason AS parent_invalid_reason
    FROM "stock_movements" movement
    JOIN "inventory_items" item
      ON item."id" = movement."inventoryItemId"
     AND item."companyId" = movement."companyId"
    JOIN LATERAL resolve_inventory_movement_parent_facility(
        movement."companyId",
        movement."workOrderId",
        movement."maintenanceRecordId"
    ) resolver ON true
    WHERE movement."facilityId" IS NULL
),
consistent_movement_candidates AS (
    SELECT
        evidence."id",
        evidence."companyId",
        COALESCE(evidence.parent_facility_id, evidence.item_facility_id) AS candidate_facility_id
    FROM movement_parent_evidence evidence
    WHERE evidence.parent_is_valid IS TRUE
      AND (
          evidence.parent_facility_id IS NULL
          OR evidence.item_facility_id IS NULL
          OR evidence.parent_facility_id = evidence.item_facility_id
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
        SELECT 1
        FROM "stock_movements" movement
        JOIN "inventory_items" item
          ON item."id" = movement."inventoryItemId"
         AND item."companyId" = movement."companyId"
        JOIN LATERAL resolve_inventory_movement_parent_facility(
            movement."companyId",
            movement."workOrderId",
            movement."maintenanceRecordId"
        ) resolver ON true
        WHERE movement."facilityId" IS NOT NULL
          AND (
              resolver.is_valid IS NOT TRUE
              OR (resolver.facility_id IS NOT NULL AND resolver.facility_id IS DISTINCT FROM movement."facilityId")
              OR (item."facilityId" IS NOT NULL AND item."facilityId" IS DISTINCT FROM movement."facilityId")
          )
    ) THEN
        RAISE EXCEPTION 'CP2 preflight: non-quarantined movement has invalid or conflicting parent evidence';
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
ALTER TABLE "stock_movements"
    VALIDATE CONSTRAINT "stock_movements_workOrderId_fkey";
ALTER TABLE "stock_movements"
    VALIDATE CONSTRAINT "stock_movements_maintenanceRecordId_fkey";
ALTER TABLE "stock_movements"
    VALIDATE CONSTRAINT "stock_movements_performedById_fkey";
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
          AND facility."isActive" = true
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
        SELECT 1
        FROM "stock_movements" movement
        JOIN LATERAL resolve_inventory_movement_parent_facility(
            movement."companyId",
            movement."workOrderId",
            movement."maintenanceRecordId"
        ) resolver ON true
        WHERE movement."inventoryItemId" = NEW."id"
          AND movement."companyId" = NEW."companyId"
          AND (
              resolver.is_valid IS NOT TRUE
              OR (resolver.facility_id IS NOT NULL AND resolver.facility_id IS DISTINCT FROM NEW."facilityId")
              OR (movement."facilityId" IS NOT NULL AND movement."facilityId" IS DISTINCT FROM NEW."facilityId")
          )
    ) THEN
        RAISE EXCEPTION 'movement parent or facility history prevents inventory mapping';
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

    IF TG_OP = 'INSERT' THEN
        IF NEW."status" <> 'PENDING' OR NEW."result" IS NOT NULL OR NEW."completedAt" IS NOT NULL THEN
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
       OR OLD."createdAt" IS DISTINCT FROM NEW."createdAt" THEN
        RAISE EXCEPTION 'inventory command identity and actor snapshot are immutable';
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

DROP TRIGGER IF EXISTS "inventory_commands_scope_guard" ON "inventory_commands";
CREATE TRIGGER "inventory_commands_scope_guard"
BEFORE INSERT OR UPDATE
ON "inventory_commands"
FOR EACH ROW EXECUTE FUNCTION enforce_inventory_command_scope();

CREATE OR REPLACE FUNCTION enforce_inventory_actor_company_immutability()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF OLD."companyId" IS DISTINCT FROM NEW."companyId"
       AND (
           EXISTS (SELECT 1 FROM "inventory_commands" command WHERE command."actorId" = OLD."id")
           OR EXISTS (SELECT 1 FROM "stock_movements" movement WHERE movement."performedById" = OLD."id")
       ) THEN
        RAISE EXCEPTION 'inventory ledger actor company is immutable while referenced';
    END IF;
    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS "users_inventory_actor_company_guard" ON "users";
CREATE TRIGGER "users_inventory_actor_company_guard"
BEFORE UPDATE OF "companyId" ON "users"
FOR EACH ROW EXECUTE FUNCTION enforce_inventory_actor_company_immutability();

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
BEGIN
    IF TG_OP = 'UPDATE' THEN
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
           OR OLD."maintenanceRecordId" IS DISTINCT FROM NEW."maintenanceRecordId"
           OR OLD."performedByNameSnapshot" IS DISTINCT FROM NEW."performedByNameSnapshot" THEN
            RAISE EXCEPTION 'canonical stock movement ledger fields are immutable';
        END IF;
        IF OLD."performedById" IS DISTINCT FROM NEW."performedById"
           AND NOT (OLD."performedById" IS NOT NULL AND NEW."performedById" IS NULL) THEN
            RAISE EXCEPTION 'stock movement performer reassignment is forbidden';
        END IF;
        -- The only meaningful update is the actor FK's non-null-to-null action.
        -- Do not revalidate quarantined legacy scope during that FK action.
        RETURN NEW;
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

    SELECT resolver.is_valid, resolver.facility_id, resolver.reason
      INTO parent_is_valid, parent_facility_id, parent_invalid_reason
      FROM resolve_inventory_movement_parent_facility(
          NEW."companyId",
          NEW."workOrderId",
          NEW."maintenanceRecordId"
      ) resolver;
    IF parent_is_valid IS NOT TRUE THEN
        RAISE EXCEPTION 'invalid movement parent evidence: %', parent_invalid_reason;
    END IF;
    IF parent_facility_id IS NOT NULL
       AND parent_facility_id IS DISTINCT FROM NEW."facilityId" THEN
        RAISE EXCEPTION 'inconsistent movement parent facility rejected';
    END IF;
    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS "stock_movements_facility_guard" ON "stock_movements";
CREATE TRIGGER "stock_movements_facility_guard"
BEFORE INSERT OR UPDATE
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
        IF (OLD."systemId" IS DISTINCT FROM NEW."systemId" OR OLD."companyId" IS DISTINCT FROM NEW."companyId")
           AND EXISTS (
               SELECT 1
               FROM "stock_movements" movement
               LEFT JOIN "maintenance_records" maintenance
                 ON maintenance."id" = movement."maintenanceRecordId"
                AND maintenance."companyId" = movement."companyId"
               LEFT JOIN "work_orders" work_order
                 ON work_order."id" = movement."workOrderId"
                AND work_order."companyId" = movement."companyId"
               WHERE maintenance."partId" = OLD."id" OR work_order."partId" = OLD."id"
           ) THEN
            RAISE EXCEPTION 'movement history blocks maintained-part reparenting';
        END IF;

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
        IF (OLD."facilityId" IS DISTINCT FROM NEW."facilityId" OR OLD."companyId" IS DISTINCT FROM NEW."companyId")
           AND EXISTS (
               SELECT 1
               FROM "stock_movements" movement
               LEFT JOIN "maintenance_records" maintenance
                 ON maintenance."id" = movement."maintenanceRecordId"
                AND maintenance."companyId" = movement."companyId"
               LEFT JOIN "parts" maintenance_part
                 ON maintenance_part."id" = maintenance."partId"
                AND maintenance_part."companyId" = maintenance."companyId"
               LEFT JOIN "work_orders" work_order
                 ON work_order."id" = movement."workOrderId"
                AND work_order."companyId" = movement."companyId"
               LEFT JOIN "parts" work_order_part
                 ON work_order_part."id" = work_order."partId"
                AND work_order_part."companyId" = work_order."companyId"
               WHERE maintenance_part."systemId" = OLD."id"
                  OR work_order."systemId" = OLD."id"
                  OR work_order_part."systemId" = OLD."id"
           ) THEN
            RAISE EXCEPTION 'movement history blocks maintained-system reparenting';
        END IF;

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
    target_is_valid BOOLEAN;
    target_facility_id TEXT;
    target_invalid_reason TEXT;
BEGIN
    IF TG_TABLE_NAME = 'work_orders' THEN
        SELECT evidence.is_valid, evidence.facility_id, evidence.reason
          INTO target_is_valid, target_facility_id, target_invalid_reason
          FROM resolve_work_order_facility_evidence(
              NEW."companyId",
              NEW."facilityId",
              NEW."systemId",
              NEW."partId"
          ) evidence;
        IF target_is_valid IS NOT TRUE THEN
            RAISE EXCEPTION 'invalid work-order parent mutation: %', target_invalid_reason;
        END IF;

        IF EXISTS (
            SELECT 1
            FROM "stock_movements" movement
            JOIN LATERAL resolve_inventory_movement_parent_facility(
                movement."companyId",
                movement."workOrderId",
                movement."maintenanceRecordId"
            ) resolver ON true
            WHERE movement."workOrderId" = OLD."id"
              AND resolver.is_valid IS NOT TRUE
        ) THEN
            RAISE EXCEPTION 'invalid persisted movement parent blocks work-order mutation';
        END IF;
        IF (
            OLD."facilityId" IS DISTINCT FROM NEW."facilityId"
            OR OLD."companyId" IS DISTINCT FROM NEW."companyId"
            OR OLD."systemId" IS DISTINCT FROM NEW."systemId"
            OR OLD."partId" IS DISTINCT FROM NEW."partId"
        ) AND EXISTS (
            SELECT 1 FROM "stock_movements" movement WHERE movement."workOrderId" = OLD."id"
        ) THEN
            RAISE EXCEPTION 'stock movement history blocks work-order reparenting';
        END IF;
    ELSE
        SELECT evidence.is_valid, evidence.facility_id, evidence.reason
          INTO target_is_valid, target_facility_id, target_invalid_reason
          FROM resolve_maintenance_facility_evidence(NEW."companyId", NEW."partId") evidence;
        IF target_is_valid IS NOT TRUE THEN
            RAISE EXCEPTION 'invalid maintenance parent mutation: %', target_invalid_reason;
        END IF;

        IF EXISTS (
            SELECT 1
            FROM "stock_movements" movement
            JOIN LATERAL resolve_inventory_movement_parent_facility(
                movement."companyId",
                movement."workOrderId",
                movement."maintenanceRecordId"
            ) resolver ON true
            WHERE movement."maintenanceRecordId" = OLD."id"
              AND resolver.is_valid IS NOT TRUE
        ) THEN
            RAISE EXCEPTION 'invalid persisted movement parent blocks maintenance mutation';
        END IF;
        IF (
            OLD."partId" IS DISTINCT FROM NEW."partId"
            OR OLD."companyId" IS DISTINCT FROM NEW."companyId"
        ) AND EXISTS (
            SELECT 1 FROM "stock_movements" movement WHERE movement."maintenanceRecordId" = OLD."id"
        ) THEN
            RAISE EXCEPTION 'stock movement history blocks maintenance reparenting';
        END IF;
    END IF;
    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS "work_orders_movement_scope_guard" ON "work_orders";
CREATE TRIGGER "work_orders_movement_scope_guard"
BEFORE UPDATE OF "facilityId", "companyId", "systemId", "partId" ON "work_orders"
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

COMMIT;
