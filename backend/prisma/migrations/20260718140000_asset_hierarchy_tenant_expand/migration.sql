BEGIN;

-- The composite parent key lets PostgreSQL enforce tenant ownership through
-- Facility -> System -> Part without relying on application-only filters.
CREATE UNIQUE INDEX IF NOT EXISTS "systems_id_companyId_key"
  ON "systems" ("id", "companyId");

CREATE INDEX IF NOT EXISTS "systems_companyId_facilityId_idx"
  ON "systems" ("companyId", "facilityId");

DO $$
DECLARE
  existing_definition TEXT;
BEGIN
  SELECT pg_get_constraintdef(oid)
  INTO existing_definition
  FROM pg_catalog.pg_constraint
  WHERE conrelid = '"systems"'::regclass
    AND conname = 'systems_facility_company_fkey';

  IF existing_definition IS NULL THEN
    ALTER TABLE "systems"
      ADD CONSTRAINT "systems_facility_company_fkey"
      FOREIGN KEY ("facilityId", "companyId")
      REFERENCES "facilities" ("id", "companyId")
      ON DELETE CASCADE ON UPDATE CASCADE
      NOT VALID;
  ELSIF position('("facilityId", "companyId")' IN existing_definition) = 0
    OR position('facilities' IN existing_definition) = 0
    OR (
      position('(id, "companyId")' IN existing_definition) = 0
      AND position('("id", "companyId")' IN existing_definition) = 0
    )
    OR position('ON DELETE CASCADE' IN existing_definition) = 0
    OR position('ON UPDATE CASCADE' IN existing_definition) = 0 THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = 'ASSET_HIERARCHY_CONSTRAINT_DEFINITION_MISMATCH systems_facility_company_fkey';
  END IF;

  SELECT pg_get_constraintdef(oid)
  INTO existing_definition
  FROM pg_catalog.pg_constraint
  WHERE conrelid = '"parts"'::regclass
    AND conname = 'parts_system_company_fkey';

  IF existing_definition IS NULL THEN
    ALTER TABLE "parts"
      ADD CONSTRAINT "parts_system_company_fkey"
      FOREIGN KEY ("systemId", "companyId")
      REFERENCES "systems" ("id", "companyId")
      ON DELETE CASCADE ON UPDATE CASCADE
      NOT VALID;
  ELSIF position('("systemId", "companyId")' IN existing_definition) = 0
    OR position('systems' IN existing_definition) = 0
    OR (
      position('(id, "companyId")' IN existing_definition) = 0
      AND position('("id", "companyId")' IN existing_definition) = 0
    )
    OR position('ON DELETE CASCADE' IN existing_definition) = 0
    OR position('ON UPDATE CASCADE' IN existing_definition) = 0 THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = 'ASSET_HIERARCHY_CONSTRAINT_DEFINITION_MISMATCH parts_system_company_fkey';
  END IF;
END $$;

COMMIT;
