-- CP4-E contract stage.
--
-- This migration must never guess how to repair an embedding. It first runs a
-- complete zero-result preflight. Reconciliation is an explicit, tenant-
-- confirmed operation and must be run while sourceKey is still nullable.
-- Any remaining finding aborts the migration before a constraint is changed.
BEGIN;

DO $$
DECLARE
  null_source_key_count BIGINT;
  null_facility_count BIGINT;
  detached_count BIGINT;
  cross_tenant_count BIGINT;
  cross_tenant_facility_count BIGINT;
  canonical_scope_count BIGINT;
  inactive_facility_count BIGINT;
  invalid_source_key_count BIGINT;
  duplicate_manual_count BIGINT;
BEGIN
  SELECT COUNT(*) INTO null_source_key_count
    FROM "document_embeddings"
   WHERE "sourceKey" IS NULL OR btrim("sourceKey") = '';

  SELECT COUNT(*) INTO null_facility_count
    FROM "document_embeddings"
   WHERE "facilityId" IS NULL;

  SELECT COUNT(*) INTO detached_count
    FROM "document_embeddings" e
    LEFT JOIN "documents" d ON d."id" = e."documentId"
   WHERE e."documentId" IS NOT NULL AND d."id" IS NULL;

  SELECT COUNT(*) INTO cross_tenant_count
    FROM "document_embeddings" e
    JOIN "documents" d ON d."id" = e."documentId"
   WHERE e."documentId" IS NOT NULL
     AND d."companyId" <> e."companyId";

  SELECT COUNT(*) INTO cross_tenant_facility_count
    FROM "document_embeddings" e
    JOIN "facilities" f ON f."id" = e."facilityId"
   WHERE e."facilityId" IS NOT NULL
     AND f."companyId" <> e."companyId";

  -- Every linked document must resolve to exactly one facility. Missing
  -- parents and conflicting parent facilities are intentionally included in
  -- this count; the application reconciliation report labels them as
  -- ambiguous/canonical-scope findings without deleting source data.
  WITH linked AS (
    SELECT
      e."id",
      e."companyId" AS embedding_company_id,
      e."facilityId" AS embedding_facility_id,
      e."sourceKey",
      e."documentId",
      d."companyId" AS document_company_id,
      d."facilityId" AS direct_facility_id,
      d."systemId",
      d."partId",
      d."maintenanceRecordId",
      d."workOrderId",
      s."facilityId" AS system_facility_id,
      ps."facilityId" AS part_facility_id,
      mps."facilityId" AS maintenance_facility_id,
      wo."facilityId" AS work_order_facility_id
    FROM "document_embeddings" e
    JOIN "documents" d ON d."id" = e."documentId"
    LEFT JOIN "systems" s ON s."id" = d."systemId"
    LEFT JOIN "parts" p ON p."id" = d."partId"
    LEFT JOIN "systems" ps ON ps."id" = p."systemId"
    LEFT JOIN "maintenance_records" mr ON mr."id" = d."maintenanceRecordId"
    LEFT JOIN "parts" mp ON mp."id" = mr."partId"
    LEFT JOIN "systems" mps ON mps."id" = mp."systemId"
    LEFT JOIN "work_orders" wo ON wo."id" = d."workOrderId"
   WHERE e."documentId" IS NOT NULL
  ), candidates AS (
    SELECT
      linked.*,
      ARRAY(
        SELECT DISTINCT value
          FROM unnest(ARRAY[
            linked.direct_facility_id,
            linked.system_facility_id,
            linked.part_facility_id,
            linked.maintenance_facility_id,
            linked.work_order_facility_id
          ]) AS value
         WHERE value IS NOT NULL
      ) AS facility_ids
    FROM linked
  )
  SELECT COUNT(*) INTO canonical_scope_count
    FROM candidates
   WHERE "documentId" IS NOT NULL
     AND (
       "document_company_id" IS DISTINCT FROM "embedding_company_id"
       OR cardinality("facility_ids") <> 1
       OR "embedding_facility_id" IS DISTINCT FROM "facility_ids"[1]
       OR "sourceKey" IS DISTINCT FROM 'doc:' || "documentId"
     );

  SELECT COUNT(*) INTO inactive_facility_count
    FROM "document_embeddings" e
    LEFT JOIN "facilities" f
      ON f."id" = e."facilityId" AND f."companyId" = e."companyId"
   WHERE f."id" IS NULL OR f."isActive" = FALSE OR f."deletedAt" IS NOT NULL;

  SELECT COUNT(*) INTO invalid_source_key_count
    FROM "document_embeddings"
   WHERE ("documentId" IS NULL AND "sourceKey" !~ '^manual:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$'
          AND "sourceKey" !~ '^manual:legacy:[^:[:space:]]+$')
      OR ("documentId" IS NOT NULL AND "sourceKey" IS DISTINCT FROM 'doc:' || "documentId");

  SELECT COUNT(*) INTO duplicate_manual_count
    FROM (
      SELECT "companyId", "facilityId", "sourceKey", "chunkIndex"
        FROM "document_embeddings"
       WHERE "documentId" IS NULL
       GROUP BY "companyId", "facilityId", "sourceKey", "chunkIndex"
      HAVING COUNT(*) > 1
    ) duplicate_groups;

  IF null_source_key_count > 0
     OR null_facility_count > 0
     OR detached_count > 0
     OR cross_tenant_count > 0
     OR cross_tenant_facility_count > 0
     OR canonical_scope_count > 0
     OR inactive_facility_count > 0
     OR invalid_source_key_count > 0
     OR duplicate_manual_count > 0 THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = format(
        'DOCUMENT_EMBEDDING_SCOPE_RECONCILIATION_REQUIRED null_source_key=%s null_facility=%s detached=%s cross_tenant=%s cross_tenant_facility=%s canonical_scope=%s inactive_facility=%s invalid_source_key=%s duplicate_manual=%s',
        null_source_key_count,
        null_facility_count,
        detached_count,
        cross_tenant_count,
        cross_tenant_facility_count,
        canonical_scope_count,
        inactive_facility_count,
        invalid_source_key_count,
        duplicate_manual_count
      );
  END IF;
END $$;

-- Parent composite keys are required so a document embedding can never link
-- a document/facility from a different tenant through a matching UUID.
CREATE UNIQUE INDEX IF NOT EXISTS "documents_id_companyId_key"
  ON "documents" ("id", "companyId");
CREATE UNIQUE INDEX IF NOT EXISTS "facilities_id_companyId_key"
  ON "facilities" ("id", "companyId");

-- Keep the legacy document uniqueness and add a separate manual-source
-- uniqueness rule. NULL documentId values are intentionally excluded from the
-- document-backed index and are handled by the partial manual index.
CREATE UNIQUE INDEX IF NOT EXISTS "document_embeddings_manual_source_chunk_key"
  ON "document_embeddings" ("companyId", "facilityId", "sourceKey", "chunkIndex")
  WHERE "documentId" IS NULL;

-- Remove the old single-column CASCADE FK. Keeping it alongside the
-- same-tenant RESTRICT FK would make the supposedly protected delete path
-- silently cascade through the legacy constraint.
ALTER TABLE "document_embeddings"
  DROP CONSTRAINT IF EXISTS "document_embeddings_documentId_fkey";

DO $$ BEGIN
  ALTER TABLE "document_embeddings"
    ADD CONSTRAINT "document_embeddings_document_company_fkey"
    FOREIGN KEY ("documentId", "companyId")
    REFERENCES "documents" ("id", "companyId")
    ON DELETE RESTRICT ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "document_embeddings"
    ADD CONSTRAINT "document_embeddings_facility_company_fkey"
    FOREIGN KEY ("facilityId", "companyId")
    REFERENCES "facilities" ("id", "companyId")
    ON DELETE RESTRICT ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "document_embeddings"
    ADD CONSTRAINT "document_embeddings_source_key_scope_check"
    CHECK (
      ("documentId" IS NULL AND (
        "sourceKey" ~ '^manual:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-5][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$'
        OR "sourceKey" ~ '^manual:legacy:[^:[:space:]]+$'
      ))
      OR
      ("documentId" IS NOT NULL AND "sourceKey" = 'doc:' || "documentId")
    ) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The preflight above is the explicit NOT NULL gate. The contract is applied
-- only after it has returned zero, so these statements cannot discard rows.
ALTER TABLE "document_embeddings"
  ALTER COLUMN "facilityId" SET NOT NULL,
  ALTER COLUMN "sourceKey" SET NOT NULL;

ALTER TABLE "document_embeddings"
  VALIDATE CONSTRAINT "document_embeddings_source_key_scope_check";

DROP INDEX IF EXISTS "document_embeddings_companyId_facilityId_idx";
DROP INDEX IF EXISTS "document_embeddings_companyId_sourceKey_idx";
CREATE INDEX IF NOT EXISTS "document_embeddings_companyId_facilityId_idx"
  ON "document_embeddings" ("companyId", "facilityId");
CREATE INDEX IF NOT EXISTS "document_embeddings_companyId_sourceKey_idx"
  ON "document_embeddings" ("companyId", "sourceKey");

COMMIT;
