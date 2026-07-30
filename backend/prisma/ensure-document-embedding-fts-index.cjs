#!/usr/bin/env node
'use strict';

const { PrismaClient } = require('@prisma/client');

const INDEX_NAME = 'document_embeddings_content_simple_fts_idx';
const EXPECTED_EXPRESSION = "to_tsvector('simple'::regconfig, content)";
const EXPECTED_PREDICATE = '(embedding IS NOT NULL)';
const CREATE_INDEX_SQL = `
CREATE INDEX CONCURRENTLY IF NOT EXISTS "document_embeddings_content_simple_fts_idx"
ON "document_embeddings"
USING GIN (to_tsvector('simple'::regconfig, "content"))
WHERE "embedding" IS NOT NULL
`;
const TABLE_EXISTS_SQL = `
SELECT to_regclass('public.document_embeddings')::text AS "tableName"
`;
const INDEX_CATALOG_SQL = `
SELECT
  table_namespace.nspname AS "schemaName",
  table_class.relname AS "tableName",
  index_class.relname AS "indexName",
  access_method.amname AS "accessMethod",
  i.indisvalid AS "isValid",
  i.indisready AS "isReady",
  pg_get_expr(i.indpred, i.indrelid) AS predicate,
  pg_get_expr(i.indexprs, i.indrelid) AS expression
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
`;

function isExactIndex(row) {
  return row !== undefined
    && row.schemaName === 'public'
    && row.tableName === 'document_embeddings'
    && row.indexName === INDEX_NAME
    && row.accessMethod === 'gin'
    && row.isValid === true
    && row.isReady === true
    && row.predicate === EXPECTED_PREDICATE
    && row.expression === EXPECTED_EXPRESSION;
}

async function main() {
  const prisma = new PrismaClient();
  try {
    const tables = await prisma.$queryRawUnsafe(TABLE_EXISTS_SQL);
    if (!Array.isArray(tables) || tables.length !== 1) {
      throw new Error('document_embeddings table lookup returned an invalid result');
    }
    if (tables[0].tableName === null) {
      process.stdout.write('EMPTY_DB_SKIP\n');
      return;
    }
    if (typeof tables[0].tableName !== 'string') {
      throw new Error('document_embeddings table lookup returned an invalid value');
    }

    await prisma.$executeRawUnsafe(CREATE_INDEX_SQL);
    const indexes = await prisma.$queryRawUnsafe(INDEX_CATALOG_SQL);
    if (!Array.isArray(indexes) || indexes.length !== 1 || !isExactIndex(indexes[0])) {
      throw new Error(
        'document_embeddings_content_simple_fts_idx catalog verification failed',
      );
    }
    process.stdout.write('FTS_INDEX_READY\n');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch(() => {
  process.stderr.write('FTS_INDEX_PREFLIGHT_FAILED\n');
  process.exitCode = 1;
});
