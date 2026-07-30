-- PostgreSQL's native expression index keeps the bounded lexical branch
-- index-backed without changing the Prisma model or the vector(1536) contract.
-- The explicit simple configuration matches the production retrieval query.
-- Production precreates this index concurrently before Prisma migrations.
-- Fresh empty databases reach this migration with a newly-created empty table,
-- where the transaction-safe fallback is intentionally atomic.
CREATE INDEX IF NOT EXISTS "document_embeddings_content_simple_fts_idx"
  ON "document_embeddings"
  USING GIN (to_tsvector('simple'::regconfig, "content"))
  WHERE "embedding" IS NOT NULL;

-- IF NOT EXISTS alone would accept a stale or wrong same-name index. Fail the
-- migration unless PostgreSQL reports the exact, ready, valid GIN expression
-- index required by the production query.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index AS i
    INNER JOIN pg_class AS index_class ON index_class.oid = i.indexrelid
    INNER JOIN pg_class AS table_class ON table_class.oid = i.indrelid
    INNER JOIN pg_namespace AS table_namespace
      ON table_namespace.oid = table_class.relnamespace
    INNER JOIN pg_am AS access_method
      ON access_method.oid = index_class.relam
    WHERE table_namespace.nspname = 'public'
      AND table_class.relname = 'document_embeddings'
      AND index_class.relname = 'document_embeddings_content_simple_fts_idx'
      AND access_method.amname = 'gin'
      AND i.indisvalid
      AND i.indisready
      AND pg_get_expr(i.indpred, i.indrelid)
        = '(embedding IS NOT NULL)'
      AND pg_get_expr(i.indexprs, i.indrelid)
        = 'to_tsvector(''simple''::regconfig, content)'
  ) THEN
    RAISE EXCEPTION
      'document_embeddings_content_simple_fts_idx is missing, invalid, not ready, or has the wrong definition';
  END IF;
END
$$;
