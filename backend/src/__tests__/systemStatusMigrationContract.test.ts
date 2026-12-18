import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..', '..', 'prisma');
const migration = readFileSync(path.join(root, 'migrations', '20261217120000_system_status_entries', 'migration.sql'), 'utf8');
const schema = readFileSync(path.join(root, 'schema.prisma'), 'utf8');
const model = /model SystemStatusEntry \{[\s\S]*?\n\}/.exec(schema)?.[0] ?? '';

describe('system_status_entries migration', () => {
    it('is additive: it only creates the one table', () => {
        const statements = migration.replace(/--.*$/gm, '').split(';').map((statement) => statement.trim()).filter(Boolean);
        expect(statements).toHaveLength(1);
        expect(statements[0]).toMatch(/^CREATE TABLE "system_status_entries"/);
        expect(statements[0]).not.toMatch(/\b(ALTER|DROP|UPDATE|DELETE|INSERT)\b/i);
    });

    it('is platform data: no tenant column or foreign key', () => {
        expect(migration).not.toMatch(/companyId|REFERENCES|FOREIGN KEY/i);
        expect(model).toContain('@@map("system_status_entries")');
        expect(model).not.toMatch(/companyId|@relation/);
    });

    it('constrains the key shape and the status values', () => {
        expect(migration).toContain(`CHECK ("key" ~ '^[a-z0-9-]{3,40}$')`);
        expect(migration).toContain(`CHECK ("status" IN ('OK', 'WARN', 'FAIL'))`);
    });

    it('has no fingerprint or free-text columns', () => {
        for (const column of ['kind', 'route2', 'method', 'statusCode', 'message']) expect(migration).not.toContain(`"${column}"`);
    });
});
