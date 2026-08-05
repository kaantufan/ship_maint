import path from 'path';
import { describe, expect, it } from 'vitest';
import { PROTECTED_MEDIA_SOURCE_CLEANUP_APPROVAL } from '../services/protectedMediaMigrationService';
import { parseProtectedMediaMigrationArgs } from './migrateProtectedMedia';

describe('protected media migration CLI contract', () => {
    it('accepts the restore-time dry-run and apply contracts', () => {
        expect(parseProtectedMediaMigrationArgs(['--dry-run', '--source-root', '/app/uploads']))
            .toEqual({ mode: 'dry-run', sourceRoot: '/app/uploads', cleanupApproval: undefined });
        expect(parseProtectedMediaMigrationArgs(['--apply', '--source-root', '/app/uploads']))
            .toEqual({ mode: 'apply', sourceRoot: '/app/uploads', cleanupApproval: undefined });
    });

    it('resolves the configured source root and rejects ambiguous or unknown modes', () => {
        expect(parseProtectedMediaMigrationArgs(['--dry-run']).sourceRoot)
            .toBe(path.resolve(process.cwd(), './uploads'));
        expect(() => parseProtectedMediaMigrationArgs(['--dry-run', '--apply']))
            .toThrow('Select exactly one');
        expect(() => parseProtectedMediaMigrationArgs(['--dry-run', '--bogus']))
            .toThrow('Unknown command-line argument');
        expect(() => parseProtectedMediaMigrationArgs(['--dry-run', '--dry-run']))
            .toThrow('Duplicate option');
        expect(() => parseProtectedMediaMigrationArgs([
            '--dry-run',
            '--source-root',
            '/app/uploads',
            '--source-root',
            '/other/uploads',
        ])).toThrow('Duplicate option');
    });

    it('requires the exact destructive cleanup approval and rejects it on non-cleanup modes', () => {
        expect(() => parseProtectedMediaMigrationArgs(['--cleanup-source']))
            .toThrow('requires --approval');
        expect(parseProtectedMediaMigrationArgs([
            '--cleanup-source',
            '--source-root',
            '/app/uploads',
            '--approval',
            PROTECTED_MEDIA_SOURCE_CLEANUP_APPROVAL,
        ])).toEqual({
            mode: 'cleanup-source',
            sourceRoot: '/app/uploads',
            cleanupApproval: PROTECTED_MEDIA_SOURCE_CLEANUP_APPROVAL,
        });
        expect(() => parseProtectedMediaMigrationArgs([
            '--apply',
            '--approval',
            PROTECTED_MEDIA_SOURCE_CLEANUP_APPROVAL,
        ])).toThrow('--approval is only valid');
    });
});
