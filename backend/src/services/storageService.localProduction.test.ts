import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => {
    const temporaryRoot = process.env.TMPDIR ?? process.env.TEMP ?? process.env.TMP ?? '/tmp';
    const canonicalTemporaryRoot = process.platform === 'darwin' && !temporaryRoot.startsWith('/private/')
        ? `/private${temporaryRoot}`
        : temporaryRoot;
    return {
        root: `${canonicalTemporaryRoot.replace(/[\\/]+$/, '')}/neryth-local-storage-prod-${process.pid}`,
    };
});

vi.mock('../config', () => ({
    config: {
        nodeEnv: 'production',
        storageProvider: 'local',
        localStorageProductionEnabled: true,
        storageBudgetHardLimitBytes: 8,
        uploadDir: state.root,
        signedUrlSecret: 'local-production-signed-url-secret',
        jwtSecret: '',
        s3: {},
    },
}));

import {
    getStorageService,
    LocalStorageService,
    StorageBudgetExceededError,
} from './storageService';

beforeAll(() => {
    fs.rmSync(state.root, { recursive: true, force: true });
    fs.mkdirSync(state.root, { mode: 0o700 });
});

beforeEach(() => {
    for (const entry of fs.readdirSync(state.root)) {
        fs.rmSync(path.join(state.root, entry), { recursive: true, force: true });
    }
});

afterAll(() => fs.rmSync(state.root, { recursive: true, force: true }));

describe('production local storage boundary', () => {
    it('selects the explicit local provider and commits owner-only files', async () => {
        const service = getStorageService();
        expect(service).toBeInstanceOf(LocalStorageService);
        const key = await service.upload(
            'tenant-one',
            'documents',
            'evidence.pdf',
            Buffer.from('clean'),
            'application/pdf',
        );
        const fullPath = path.join(state.root, key);
        const stat = fs.lstatSync(fullPath);
        expect(stat.isFile()).toBe(true);
        expect(stat.nlink).toBe(1);
        expect(stat.mode & 0o777).toBe(0o600);
        await expect(service.read(key, 8)).resolves.toEqual(Buffer.from('clean'));
        await expect(service.write(key, Buffer.from('x'), 'application/pdf'))
            .rejects.toMatchObject({ code: 'EEXIST' });
        await expect(service.read(key, 8)).resolves.toEqual(Buffer.from('clean'));
        expect(fs.existsSync(path.join(state.root, '.neryth-storage-budget.lock'))).toBe(false);
    });

    it('serializes concurrent writers and keeps the shared inventory below the hard ceiling', async () => {
        const service = getStorageService();
        const results = await Promise.allSettled([
            service.upload('tenant-two', 'documents', 'one.pdf', Buffer.from('first'), 'application/pdf'),
            service.upload('tenant-two', 'documents', 'two.pdf', Buffer.from('other'), 'application/pdf'),
        ]);
        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
        const rejection = results.find((result) => result.status === 'rejected');
        expect(rejection).toMatchObject({ reason: expect.any(StorageBudgetExceededError) });
        expect(fs.existsSync(path.join(state.root, '.neryth-storage-budget.lock'))).toBe(false);
    });

    it('rejects a tenant directory symlink before writing bytes', async () => {
        const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-local-storage-outside-'));
        fs.chmodSync(outside, 0o700);
        fs.symlinkSync(outside, path.join(state.root, 'tenant-link'));
        try {
            await expect(getStorageService().upload(
                'tenant-link',
                'documents',
                'escape.pdf',
                Buffer.from('x'),
                'application/pdf',
            )).rejects.toThrow('LOCAL_STORAGE_DIRECTORY_SYMLINK_REJECTED');
            expect(fs.readdirSync(outside)).toEqual([]);
        } finally {
            fs.unlinkSync(path.join(state.root, 'tenant-link'));
            fs.rmSync(outside, { recursive: true, force: true });
        }
    });
});
