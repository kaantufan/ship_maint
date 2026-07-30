-- PostgreSQL's native expression index keeps the bounded lexical branch
-- index-backed without changing the Prisma model or the vector(1536) contract.
-- The explicit simple configuration matches the production retrieval query.
CREATE INDEX IF NOT EXISTS "document_embeddings_content_simple_fts_idx"
  ON "document_embeddings"
  USING GIN (to_tsvector('simple'::regconfig, "content"));
