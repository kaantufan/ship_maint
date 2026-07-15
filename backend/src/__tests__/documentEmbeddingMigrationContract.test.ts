import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const migrations = path.resolve(__dirname, '../../prisma/migrations');
const expandPath = path.join(
    migrations,
    '20260714140500_document_embedding_source_key_expand/migration.sql',
);
const contractPath = path.join(
    migrations,
    '20260714141000_document_embedding_scope_enforce/migration.sql',
);
const schemaPath = path.resolve(__dirname, '../../prisma/schema.prisma');
const reconciliationPath = path.resolve(
    __dirname,
    '../audits/documentEmbeddingScopeReconciliation.ts',
);
const workerPath = path.resolve(__dirname, '../workers/documentWorker.ts');
const ragPath = path.resolve(__dirname, '../services/ai/ragPipeline.ts');

describe('CP4-E document embedding scope contract', () => {
    it('keeps expand additive and compatible with legacy nullable rows', () => {
        expect(existsSync(expandPath)).toBe(true);
        const sql = readFileSync(expandPath, 'utf8');
        expect(sql).toMatch(/BEGIN;[\s\S]*ADD COLUMN IF NOT EXISTS "sourceKey" TEXT[\s\S]*COMMIT;/);
        expect(sql).not.toMatch(/SET NOT NULL|DROP\s+(?:TABLE|COLUMN)|DELETE\s+FROM/i);
    });

    it('gates the contract on explicit zero-result categories before constraints', () => {
        expect(existsSync(contractPath)).toBe(true);
        const sql = readFileSync(contractPath, 'utf8');
        const preflight = sql.indexOf('DOCUMENT_EMBEDDING_SCOPE_RECONCILIATION_REQUIRED');
        const notNull = sql.indexOf('ALTER COLUMN "facilityId" SET NOT NULL');
        expect(preflight).toBeGreaterThan(-1);
        expect(notNull).toBeGreaterThan(preflight);
        for (const token of [
            'null_source_key=',
            'null_facility=',
            'detached=',
            'cross_tenant=',
            'canonical_scope=',
            'inactive_facility=',
            'invalid_source_key=',
            'duplicate_manual=',
            'ON DELETE RESTRICT ON UPDATE NO ACTION',
            'CHECK (',
            'WHERE "documentId" IS NULL',
        ]) {
            expect(sql).toContain(token);
        }
        expect(sql).toContain('DROP CONSTRAINT IF EXISTS "document_embeddings_documentId_fkey"');
        expect(sql).not.toMatch(/DELETE\s+FROM|TRUNCATE\s+/i);
    });

    it('models required composite ownership and stable source identity', () => {
        const schema = readFileSync(schemaPath, 'utf8');
        const embedding = schema.match(/model DocumentEmbedding \{([\s\S]*?)\n\}/)?.[1] ?? '';
        expect(schema).toMatch(/model Document \{[\s\S]*@@unique\(\[id, companyId\]\)/);
        expect(embedding).toMatch(/sourceKey\s+String/);
        expect(embedding).toMatch(/facilityId\s+String/);
        expect(embedding).toContain('fields: [documentId, companyId], references: [id, companyId], onDelete: Restrict');
        expect(embedding).toContain('fields: [facilityId, companyId], references: [id, companyId], onDelete: Restrict');
    });

    it('keeps repair read-only by default and never deletes unresolved rows', () => {
        const reconciliation = readFileSync(reconciliationPath, 'utf8');
        expect(reconciliation).toContain('const apply = options.apply === true;');
        expect(reconciliation).toContain('manual:legacy:${embeddingId}');
        expect(reconciliation).not.toContain('deleteMany');
    });

    it('dual-populates sourceKey in every document writer', () => {
        const worker = readFileSync(workerPath, 'utf8');
        const rag = readFileSync(ragPath, 'utf8');
        expect(worker).toContain('"sourceKey"');
        expect(worker).toContain('`doc:${documentId}`');
        expect(rag).toContain('"sourceKey"');
        expect(rag).toContain('manual:${randomUUID()}');
        expect(rag).toContain('getTenantPrisma(companyId)');
    });
});
