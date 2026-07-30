import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const migrations = path.resolve(__dirname, '../../prisma/migrations');
const indexPath = path.join(
    migrations,
    '20260730120000_document_embedding_simple_fts/migration.sql',
);
const ragPipelinePath = path.resolve(__dirname, '../services/ai/ragPipeline.ts');
const helperPath = path.resolve(
    __dirname,
    '../../prisma/ensure-document-embedding-fts-index.cjs',
);
const deployPath = path.resolve(__dirname, '../../../scripts/deploy.sh');
const dockerfilePath = path.resolve(__dirname, '../../../Dockerfile.backend');

describe('document embedding lexical index migration contract', () => {
    it('keeps the migration transaction-safe with an exact catalog assertion', () => {
        expect(existsSync(indexPath)).toBe(true);
        const sql = readFileSync(indexPath, 'utf8');

        expect(sql).toContain(
            'CREATE INDEX IF NOT EXISTS "document_embeddings_content_simple_fts_idx"',
        );
        expect(sql).toContain(
            'USING GIN (to_tsvector(\'simple\'::regconfig, "content"))',
        );
        expect(sql).toContain('WHERE "embedding" IS NOT NULL');
        expect(sql).not.toContain('CREATE INDEX CONCURRENTLY');
        expect(sql).toContain('DO $$');
        expect(sql).toContain('RAISE EXCEPTION');
    });

    it('fails closed unless the exact index is ready and valid', () => {
        const sql = readFileSync(indexPath, 'utf8');

        for (const token of [
            "table_namespace.nspname = 'public'",
            "table_class.relname = 'document_embeddings'",
            "index_class.relname = 'document_embeddings_content_simple_fts_idx'",
            "access_method.amname = 'gin'",
            'i.indisvalid',
            'i.indisready',
            "pg_get_expr(i.indpred, i.indrelid)",
            "(embedding IS NOT NULL)",
            "pg_get_expr(i.indexprs, i.indrelid)",
            "to_tsvector(''simple''::regconfig, content)",
            'RAISE EXCEPTION',
        ]) {
            expect(sql).toContain(token);
        }
    });

    it('keeps the production preflight constant-only and non-destructive', () => {
        expect(existsSync(helperPath)).toBe(true);
        const helper = readFileSync(helperPath, 'utf8');

        expect(helper).toContain(
            'CREATE INDEX CONCURRENTLY IF NOT EXISTS "document_embeddings_content_simple_fts_idx"',
        );
        expect(helper).toContain('WHERE "embedding" IS NOT NULL');
        expect(helper).toContain("to_regclass('public.document_embeddings')");
        expect(helper).toContain("EXPECTED_EXPRESSION = \"to_tsvector('simple'::regconfig, content)\"");
        expect(helper).toContain("EXPECTED_PREDICATE = '(embedding IS NOT NULL)'");
        expect(helper).toContain('row.isValid === true');
        expect(helper).toContain('row.isReady === true');
        expect(helper).toContain('row.predicate === EXPECTED_PREDICATE');
        expect(helper).toContain('FTS_INDEX_PREFLIGHT_FAILED');
        expect(helper).not.toMatch(/\b(?:DROP|ALTER|DELETE|UPDATE|TRUNCATE)\b/i);
        expect(helper).not.toContain('process.argv');
    });

    it('runs the copied helper with named owner env before Prisma migrate deploy', () => {
        const deploy = readFileSync(deployPath, 'utf8');
        const dockerfile = readFileSync(dockerfilePath, 'utf8');
        const preflight = deploy.indexOf(
            'backend node prisma/ensure-document-embedding-fts-index.cjs',
        );
        const migrate = deploy.indexOf('backend npx prisma migrate deploy');
        const replacement = deploy.indexOf(
            'docker compose -f "$COMPOSE_FILE" up -d --remove-orphans',
        );

        expect(dockerfile).toContain('COPY backend/prisma ./prisma/');
        expect(preflight).toBeGreaterThan(-1);
        expect(migrate).toBeGreaterThan(preflight);
        expect(replacement).toBeGreaterThan(migrate);
        expect(deploy).toMatch(
            /DATABASE_URL="\$MIGRATION_DATABASE_URL" DIRECT_URL="\$MIGRATION_DATABASE_URL"[\s\S]*-e DATABASE_URL[\s\S]*-e DIRECT_URL[\s\S]*ensure-document-embedding-fts-index\.cjs/,
        );
    });

    it('keeps the retrieval expression aligned with the indexed configuration', () => {
        const ragPipeline = readFileSync(ragPipelinePath, 'utf8');

        expect(ragPipeline).toContain(
            "to_tsvector('simple', de.content) @@ lexical_query.query",
        );
        expect(ragPipeline.match(/de\.embedding IS NOT NULL/g)).toHaveLength(3);
        expect(ragPipeline).toContain(
            "websearch_to_tsquery('simple', $5)",
        );
        expect(ragPipeline).toContain(
            'AND d."facilityId" = de."facilityId"',
        );
        expect(ragPipeline).toContain(
            'AND d."facilityId" = ra."facilityId"',
        );
    });
});
