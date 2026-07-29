DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_type
    WHERE typname = 'DocumentRagStatus'
  ) THEN
    CREATE TYPE "DocumentRagStatus" AS ENUM (
      'NOT_INDEXED',
      'QUEUED',
      'PROCESSING',
      'READY',
      'FAILED'
    );
  END IF;
END
$$;

ALTER TABLE "documents"
  ADD COLUMN IF NOT EXISTS "ragStatus" "DocumentRagStatus" NOT NULL DEFAULT 'NOT_INDEXED',
  ADD COLUMN IF NOT EXISTS "ragLastAttemptErrorCode" TEXT,
  ADD COLUMN IF NOT EXISTS "ragChunkCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "ragPageCount" INTEGER,
  ADD COLUMN IF NOT EXISTS "ragQueuedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "ragStartedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "ragIndexedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "ragLastAttemptAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "ragAttemptCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "ragAttemptToken" UUID;

WITH existing_indexes AS (
  SELECT
    "documentId",
    "companyId",
    COUNT(*)::INTEGER AS chunk_count,
    MAX("createdAt") AS indexed_at
  FROM "document_embeddings"
  GROUP BY "documentId", "companyId"
)
UPDATE "documents" AS document
SET
  "ragStatus" = 'READY',
  "ragChunkCount" = existing_indexes.chunk_count,
  "ragIndexedAt" = COALESCE(document."ragIndexedAt", existing_indexes.indexed_at),
  "ragLastAttemptAt" = COALESCE(document."ragLastAttemptAt", existing_indexes.indexed_at),
  "ragLastAttemptErrorCode" = CASE
    WHEN document."fileType" = 'application/pdf'
      AND EXISTS (
        SELECT 1
        FROM "document_embeddings" AS embedding
        WHERE embedding."documentId" = document."id"
          AND embedding."companyId" = document."companyId"
          AND NOT (
            COALESCE(embedding."metadata", '{}'::jsonb) ? 'pageNumber'
            OR COALESCE(embedding."metadata", '{}'::jsonb) ? 'pageStart'
          )
      )
    THEN 'LEGACY_CITATION_METADATA_INCOMPLETE'
    ELSE NULL
  END
FROM existing_indexes
WHERE document."id" = existing_indexes."documentId"
  AND document."companyId" = existing_indexes."companyId";

UPDATE "documents"
SET
  "ragStatus" = 'NOT_INDEXED',
  "ragChunkCount" = 0,
  "ragIndexedAt" = NULL
WHERE "ragStatus" = 'READY'
  AND NOT EXISTS (
    SELECT 1
    FROM "document_embeddings"
    WHERE "document_embeddings"."documentId" = "documents"."id"
      AND "document_embeddings"."companyId" = "documents"."companyId"
  );

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'documents_rag_chunk_count_nonnegative'
  ) THEN
    ALTER TABLE "documents"
      ADD CONSTRAINT "documents_rag_chunk_count_nonnegative"
      CHECK ("ragChunkCount" >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'documents_rag_page_count_nonnegative'
  ) THEN
    ALTER TABLE "documents"
      ADD CONSTRAINT "documents_rag_page_count_nonnegative"
      CHECK ("ragPageCount" IS NULL OR "ragPageCount" >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'documents_rag_attempt_count_nonnegative'
  ) THEN
    ALTER TABLE "documents"
      ADD CONSTRAINT "documents_rag_attempt_count_nonnegative"
      CHECK ("ragAttemptCount" >= 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'documents_rag_state_consistent'
  ) THEN
    ALTER TABLE "documents"
      ADD CONSTRAINT "documents_rag_state_consistent"
      CHECK (
        (
          "ragStatus" = 'READY'
          AND "ragChunkCount" > 0
          AND "ragIndexedAt" IS NOT NULL
        )
        OR (
          "ragStatus" = 'FAILED'
          AND "ragLastAttemptErrorCode" IS NOT NULL
          AND "ragChunkCount" = 0
          AND "ragIndexedAt" IS NULL
        )
        OR "ragStatus" IN ('NOT_INDEXED', 'QUEUED', 'PROCESSING')
      );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS "documents_companyId_facilityId_ragStatus_idx"
  ON "documents"("companyId", "facilityId", "ragStatus");
