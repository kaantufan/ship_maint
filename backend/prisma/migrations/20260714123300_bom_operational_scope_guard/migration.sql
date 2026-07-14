BEGIN;

-- Revalidate the complete operational relation at the write boundary. The
-- shared row locks keep concurrent soft-delete/deactivation/re-parenting
-- updates from invalidating the relation before this write commits.
CREATE OR REPLACE FUNCTION enforce_bom_inventory_facility_scope()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    relation_is_operational BOOLEAN := false;
BEGIN
    SELECT true
      INTO relation_is_operational
      FROM "parts" part
      JOIN "systems" system
        ON system."id" = part."systemId"
       AND system."companyId" = NEW."companyId"
       AND system."deletedAt" IS NULL
      JOIN "facilities" part_facility
        ON part_facility."id" = system."facilityId"
       AND part_facility."companyId" = NEW."companyId"
       AND part_facility."deletedAt" IS NULL
       AND part_facility."isActive" = true
      JOIN "inventory_items" item
        ON item."id" = NEW."inventoryItemId"
       AND item."companyId" = NEW."companyId"
       AND item."deletedAt" IS NULL
       AND item."facilityId" IS NOT NULL
       AND item."facilityId" = system."facilityId"
      JOIN "facilities" item_facility
        ON item_facility."id" = item."facilityId"
       AND item_facility."companyId" = NEW."companyId"
       AND item_facility."deletedAt" IS NULL
       AND item_facility."isActive" = true
     WHERE part."id" = NEW."partId"
       AND part."companyId" = NEW."companyId"
       AND part."deletedAt" IS NULL
     FOR SHARE OF part, system, part_facility, item, item_facility;

    IF relation_is_operational IS NOT TRUE THEN
        RAISE EXCEPTION USING
            ERRCODE = '23514',
            CONSTRAINT = 'bill_of_materials_operational_scope_guard',
            MESSAGE = 'BOM_OPERATIONAL_SCOPE_VIOLATION';
    END IF;

    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS "bill_of_materials_inventory_facility_guard" ON "bill_of_materials";
CREATE TRIGGER "bill_of_materials_inventory_facility_guard"
BEFORE INSERT OR UPDATE
ON "bill_of_materials"
FOR EACH ROW EXECUTE FUNCTION enforce_bom_inventory_facility_scope();

COMMIT;
