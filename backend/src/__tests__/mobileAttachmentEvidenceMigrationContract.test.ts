import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const migration = readFileSync(path.resolve(
    __dirname,
    '../../prisma/migrations/20260827010000_mobile_attachment_evidence_manifest/migration.sql',
), 'utf8');
const postgresProbe = readFileSync(path.resolve(
    __dirname,
    'integration/mobile-attachment-trigger.postgres.test.ts',
), 'utf8');

describe('mobile attachment evidence manifest migration', () => {
    it('encodes canonical NUL separators as bytea instead of forbidden PostgreSQL text', () => {
        expect(migration).not.toContain('chr(0)');
        expect(postgresProbe).not.toContain('chr(0)');
        expect(migration.match(/decode\('00', 'hex'\)/g)).toHaveLength(6);
        expect(migration).toContain("convert_to('mobile-multipart-manifest-v2', 'UTF8')");
        expect(migration).toContain('convert_to("byteSize"::text, \'UTF8\')');
        expect(migration).toContain('convert_to("multipartPartCount"::text, \'UTF8\')');
    });
});
