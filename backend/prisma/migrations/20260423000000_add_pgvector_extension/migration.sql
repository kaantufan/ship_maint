-- pgvector extension for RAG embeddings (A-03)
-- Required by: documentEmbedding table, ragPipeline.searchVectors()
-- Safe for re-run: IF NOT EXISTS prevents double-creation.
CREATE EXTENSION IF NOT EXISTS vector;
