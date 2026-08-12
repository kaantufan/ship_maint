DO $$ BEGIN
  CREATE TYPE "SystemKbDocumentStatus" AS ENUM ('DRAFT', 'ACTIVE', 'RETIRED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "system_kb_documents" (
  "id" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "language" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "version" TEXT NOT NULL,
  "sourceSha256" TEXT NOT NULL,
  "publishedAt" TIMESTAMP(3),
  "status" "SystemKbDocumentStatus" NOT NULL DEFAULT 'DRAFT',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "system_kb_documents_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "system_kb_chunks" (
  "id" TEXT NOT NULL,
  "documentId" TEXT NOT NULL,
  "ordinal" INTEGER NOT NULL,
  "content" TEXT NOT NULL,
  "heading" TEXT NOT NULL,
  "embeddingModel" TEXT NOT NULL DEFAULT 'text-embedding-3-small',
  "embeddingDimensions" INTEGER NOT NULL DEFAULT 1536,
  "contentSha256" TEXT NOT NULL,
  "embedding" vector(1536),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "system_kb_chunks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "system_kb_chunks_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "system_kb_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "system_kb_documents_slug_language_version_key"
  ON "system_kb_documents"("slug", "language", "version");
CREATE INDEX IF NOT EXISTS "system_kb_documents_slug_language_status_idx"
  ON "system_kb_documents"("slug", "language", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "system_kb_chunks_documentId_ordinal_key"
  ON "system_kb_chunks"("documentId", "ordinal");
CREATE INDEX IF NOT EXISTS "system_kb_chunks_documentId_idx"
  ON "system_kb_chunks"("documentId");

CREATE INDEX IF NOT EXISTS "system_kb_chunks_embedding_hnsw_idx"
  ON "system_kb_chunks" USING hnsw ("embedding" vector_cosine_ops);
