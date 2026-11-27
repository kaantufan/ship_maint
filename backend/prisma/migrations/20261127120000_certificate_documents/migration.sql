-- Real certificate document upload: an optional link from a document to the
-- certificate it evidences. Purely additive; every existing row keeps a NULL
-- "certificateId", so no existing document changes its facility scope.
--
-- The foreign key is composite ("certificateId", "companyId") so a document can
-- never point at another tenant's certificate; "certificates" already has the
-- (id, companyId) unique key. ON DELETE CASCADE matches the other
-- facility-scoped document parents (system, part, maintenance record). SET NULL
-- would turn a certificate scan into an organization-wide document. The API
-- delete path queues each storage object in "storage_deletion_outbox" before
-- the rows are removed.
--
-- Locking assumption: ADD COLUMN without a default is metadata-only, the FK
-- validates against an all-NULL column, and plain CREATE INDEX briefly blocks
-- writes to "documents"; the table is small enough that this is milliseconds.
--
-- Rollback (UNSAFE as a bare DROP once certificate documents exist): a document
-- reaches its facility only through "certificateId" (its own "facilityId" is
-- NULL), so dropping the column, or running an application build that ignores
-- it, turns every certificate document into an organization-wide document.
-- Safe order:
--   1. Pin each document to its certificate's facility first (tenant-matched):
--        UPDATE "documents" d
--           SET "facilityId" = c."facilityId"
--          FROM "certificates" c
--         WHERE d."certificateId" = c."id"
--           AND d."companyId" = c."companyId"
--           AND d."certificateId" IS NOT NULL
--           AND d."facilityId" IS NULL;
--   2. Then drop the objects:
--        DROP INDEX IF EXISTS "documents_companyId_certificateId_idx";
--        ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_certificateId_companyId_fkey";
--        ALTER TABLE "documents" DROP COLUMN IF EXISTS "certificateId";
--   3. Remove this migration's row from "_prisma_migrations".

ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "certificateId" TEXT;

DO $$ BEGIN
  ALTER TABLE "documents" ADD CONSTRAINT "documents_certificateId_companyId_fkey"
    FOREIGN KEY ("certificateId", "companyId") REFERENCES "certificates"("id", "companyId")
    ON DELETE CASCADE ON UPDATE NO ACTION;
EXCEPTION WHEN duplicate_object THEN null; END $$;

CREATE INDEX IF NOT EXISTS "documents_companyId_certificateId_idx"
  ON "documents" ("companyId", "certificateId");
