-- CP4-E expand stage.
--
-- This migration is deliberately additive and nullable. Older binaries can
-- continue reading the legacy columns while the new binary dual-populates
-- sourceKey. The contract migration is the only place that makes the scope
-- immutable; it is gated by the reconciliation preflight there.
BEGIN;

ALTER TABLE "document_embeddings"
  ADD COLUMN IF NOT EXISTS "sourceKey" TEXT;

CREATE INDEX IF NOT EXISTS "document_embeddings_companyId_facilityId_idx"
  ON "document_embeddings" ("companyId", "facilityId");

CREATE INDEX IF NOT EXISTS "document_embeddings_companyId_sourceKey_idx"
  ON "document_embeddings" ("companyId", "sourceKey");

COMMIT;
