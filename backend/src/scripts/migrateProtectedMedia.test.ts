import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const {
    mockDisconnect,
    mockGetStorageService,
    mockGetTenantPrisma,
    mockRunProtectedMediaMigration,
} = vi.hoisted(() => ({
    mockDisconnect: vi.fn().mockResolvedValue(undefined),
    mockGetStorageService: vi.fn(() => ({ name: 'fake-storage' })),
    mockGetTenantPrisma: vi.fn(),
    mockRunProtectedMediaMigration: vi.fn(),
}));

vi.mock('../config', () => ({ config: { uploadDir: './uploads' } }));
vi.mock('../config/database', () => ({ prisma: { $disconnect: mockDisconnect } }));
vi.mock('../config/tenantPrisma', () => ({ getTenantPrisma: mockGetTenantPrisma }));
vi.mock('../services/storageService', () => ({ getStorageService: mockGetStorageService }));
vi.mock('../services/protectedMediaMigrationService', async (importOriginal) => ({
    ...await importOriginal<typeof import('../services/protectedMediaMigrationService')>(),
    runProtectedMediaMigration: mockRunProtectedMediaMigration,
}));

import { PROTECTED_MEDIA_SOURCE_CLEANUP_APPROVAL } from '../services/protectedMediaMigrationService';
import { main, parseProtectedMediaMigrationArgs } from './migrateProtectedMedia';

describe('protected media migration CLI contract', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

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

    it('returns the migration result code and disconnects without contacting real infrastructure', async () => {
        const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
        mockRunProtectedMediaMigration.mockResolvedValueOnce({ failures: [] });

        await expect(main(['--dry-run', '--source-root', '/app/uploads'])).resolves.toBe(0);
        expect(mockRunProtectedMediaMigration).toHaveBeenCalledWith(expect.objectContaining({
            mode: 'dry-run',
            sourceRoot: '/app/uploads',
            getTenantDb: mockGetTenantPrisma,
            storage: { name: 'fake-storage' },
        }));
        expect(stdout).toHaveBeenCalledWith('{"failures":[]}\n');
        expect(mockDisconnect).toHaveBeenCalledOnce();

        mockRunProtectedMediaMigration.mockResolvedValueOnce({ failures: [{ code: 'FAIL_CLOSED' }] });
        await expect(main(['--apply', '--source-root', '/app/uploads'])).resolves.toBe(1);
        expect(mockDisconnect).toHaveBeenCalledTimes(2);
    });

    it('redacts unexpected CLI failures and still releases the Prisma client', async () => {
        const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
        mockRunProtectedMediaMigration.mockRejectedValueOnce(new Error('provider key: super-secret'));

        await expect(main(['--apply', '--source-root', '/app/uploads'])).resolves.toBe(1);

        expect(stderr).toHaveBeenCalledWith(`${JSON.stringify({
            error: {
                code: 'PROTECTED_MEDIA_MIGRATION_ABORTED',
                message: 'Protected media migration aborted',
            },
        })}\n`);
        expect(String(stderr.mock.calls)).not.toContain('super-secret');
        expect(mockDisconnect).toHaveBeenCalledOnce();
    });
});
