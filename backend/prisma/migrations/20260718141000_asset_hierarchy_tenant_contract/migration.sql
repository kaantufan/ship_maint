BEGIN;

-- Never guess how a cross-tenant asset should be repaired. The asset and its
-- operational history need an explicit domain decision before this contract
-- can be validated.
DO $$
DECLARE
  missing_facility_count BIGINT;
  cross_tenant_facility_count BIGINT;
  missing_system_count BIGINT;
  cross_tenant_system_count BIGINT;
BEGIN
  SELECT
    COUNT(*) FILTER (WHERE facility_any."id" IS NULL),
    COUNT(*) FILTER (
      WHERE facility_any."id" IS NOT NULL
        AND facility_same."id" IS NULL
    )
  INTO missing_facility_count, cross_tenant_facility_count
  FROM "systems" asset_system
  LEFT JOIN "facilities" facility_same
    ON facility_same."id" = asset_system."facilityId"
   AND facility_same."companyId" = asset_system."companyId"
  LEFT JOIN "facilities" facility_any
    ON facility_any."id" = asset_system."facilityId"
  WHERE facility_same."id" IS NULL;

  SELECT
    COUNT(*) FILTER (WHERE system_any."id" IS NULL),
    COUNT(*) FILTER (
      WHERE system_any."id" IS NOT NULL
        AND system_same."id" IS NULL
    )
  INTO missing_system_count, cross_tenant_system_count
  FROM "parts" asset_part
  LEFT JOIN "systems" system_same
    ON system_same."id" = asset_part."systemId"
   AND system_same."companyId" = asset_part."companyId"
  LEFT JOIN "systems" system_any
    ON system_any."id" = asset_part."systemId"
  WHERE system_same."id" IS NULL;

  IF missing_facility_count > 0
    OR cross_tenant_facility_count > 0
    OR missing_system_count > 0
    OR cross_tenant_system_count > 0 THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = format(
        'ASSET_HIERARCHY_TENANT_RECONCILIATION_REQUIRED systems=%s parts=%s MISSING_FACILITY=%s CROSS_TENANT_FACILITY=%s MISSING_SYSTEM=%s CROSS_TENANT_SYSTEM=%s',
        missing_facility_count + cross_tenant_facility_count,
        missing_system_count + cross_tenant_system_count,
        missing_facility_count,
        cross_tenant_facility_count,
        missing_system_count,
        cross_tenant_system_count
      );
  END IF;
END $$;

ALTER TABLE "systems"
  VALIDATE CONSTRAINT "systems_facility_company_fkey";

ALTER TABLE "parts"
  VALIDATE CONSTRAINT "parts_system_company_fkey";

-- Remove the legacy single-column constraints only after the composite
-- ownership constraints have been validated successfully.
ALTER TABLE "systems"
  DROP CONSTRAINT IF EXISTS "systems_facilityId_fkey";

ALTER TABLE "parts"
  DROP CONSTRAINT IF EXISTS "parts_systemId_fkey";

COMMIT;
