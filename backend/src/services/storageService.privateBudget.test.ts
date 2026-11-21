import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    root: `${process.platform === 'darwin' ? '/private/tmp' : '/tmp'}/neryth-private-budget-${process.pid}`,
}));

vi.mock('../config', () => ({
    config: {
        nodeEnv: 'production', storageProvider: 'local', localStorageProductionEnabled: true,
        storageBudgetHardLimitBytes: 8, uploadDir: state.root, signedUrlSecret: 'private-budget-test-secret',
        jwtSecret: '', s3: {},
    },
}));

import { createLocalPrivateWriteBudget, LocalStorageService, StorageBudgetExceededError } from './storageService';

const options = () => ({
    storageRoot: state.root, productionMode: true, productionEnabled: true, hardLimitBytes: 8,
});

function writePrivate(relativePath: string, value: string): void {
    const target = path.join(state.root, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.writeFileSync(target, value, { mode: 0o600, flag: 'wx' });
}

beforeAll(() => fs.mkdirSync(state.root, { mode: 0o700 }));
beforeEach(() => {
    for (const entry of fs.readdirSync(state.root)) fs.rmSync(path.join(state.root, entry), { recursive: true });
});
afterAll(() => fs.rmSync(state.root, { recursive: true }));

describe('shared LOCAL private write budget', () => {
    it('never preempts an aged filesystem mutex while its original writer is still live', async () => {
        const firstBudget = createLocalPrivateWriteBudget(options());
        const secondBudget = createLocalPrivateWriteBudget(options());
        let enter!: () => void;
        let release!: () => void;
        const entered = new Promise<void>((resolve) => { enter = resolve; });
        const released = new Promise<void>((resolve) => { release = resolve; });
        const firstWrite = firstBudget(6, async () => {
            enter();
            await released;
            writePrivate('mobile-private/first-live.bin', '123456');
            return 'stored';
        }).then(() => 'STORED' as const, () => 'FAILED' as const);
        await entered;

        const lockPath = path.join(state.root, '.neryth-storage-budget.lock');
        const ownerPath = path.join(lockPath, 'owner');
        const firstOwner = fs.readFileSync(ownerPath, 'utf8');
        // Model a process paused beyond the old timeout without sleeping 120s.
        // The original callback is deliberately still alive and holds its lease.
        const aged = new Date(Date.now() - 180_000);
        fs.utimesSync(lockPath, aged, aged);
        const secondWriter = vi.fn(() => writePrivate('mobile-private/second-live.bin', 'abcd'));
        const controller = new AbortController();
        const deadline = setTimeout(() => controller.abort(new Error('bounded-live-owner-probe')), 75);
        let secondResult: 'STORED' | 'REJECTED';
        let originalOwnerIntact = false;
        let firstResult: 'STORED' | 'FAILED';
        try {
            secondResult = await secondBudget(4, secondWriter, controller.signal)
                .then(() => 'STORED' as const, () => 'REJECTED' as const);
            originalOwnerIntact = fs.existsSync(ownerPath)
                && fs.readFileSync(ownerPath, 'utf8') === firstOwner;
        } finally {
            clearTimeout(deadline);
            release();
            firstResult = await firstWrite;
        }

        expect(secondWriter).not.toHaveBeenCalled();
        expect(secondResult).toBe('REJECTED');
        expect(originalOwnerIntact).toBe(true);
        expect(firstResult).toBe('STORED');
        expect(fs.readFileSync(path.join(state.root, 'mobile-private/first-live.bin'), 'utf8')).toBe('123456');
        expect(fs.existsSync(path.join(state.root, 'mobile-private/second-live.bin'))).toBe(false);
        expect(fs.existsSync(lockPath)).toBe(false);
    });

    it('serializes private and generic writers through the same root filesystem mutex', async () => {
        const budget = createLocalPrivateWriteBudget(options());
        const generic = new LocalStorageService();
        let enter!: () => void;
        let release!: () => void;
        const entered = new Promise<void>((resolve) => { enter = resolve; });
        const released = new Promise<void>((resolve) => { release = resolve; });
        const privateWrite = budget(6, async () => {
            enter();
            await released;
            writePrivate('mobile-private/staged.bin', '123456');
            return 'stored';
        });
        await entered;
        expect(fs.existsSync(path.join(state.root, '.neryth-storage-budget.lock'))).toBe(true);
        const genericWrite = generic.write('tenant/documents/other.pdf', Buffer.from('abcd'), 'application/pdf');
        const genericResult = expect(genericWrite).rejects.toBeInstanceOf(StorageBudgetExceededError);
        release();
        await expect(privateWrite).resolves.toBe('stored');
        await genericResult;
        expect(fs.existsSync(path.join(state.root, 'tenant/documents/other.pdf'))).toBe(false);
        expect(fs.existsSync(path.join(state.root, '.neryth-storage-budget.lock'))).toBe(false);
    });

    it('counts staging, finalized, temporary and metadata bytes in the complete root inventory', async () => {
        writePrivate('mobile-private/uploads/part.bin', '12');
        writePrivate('mobile-private/objects/final.bin', '34');
        writePrivate('mobile-private/uploads/.part.tmp', '5');
        writePrivate('mobile-private/uploads/allocation.json', '6');
        const callback = vi.fn(() => 'ok');
        const budget = createLocalPrivateWriteBudget(options());
        await expect(budget(3, callback)).rejects.toBeInstanceOf(StorageBudgetExceededError);
        expect(callback).not.toHaveBeenCalled();
        await expect(budget(2, callback)).resolves.toBe('ok');
    });

    it('permits safe zero-growth cleanup above a lowered ceiling while rejecting any new growth', async () => {
        writePrivate('mobile-private/objects/over-ceiling.bin', '123456789');
        const budget = createLocalPrivateWriteBudget(options());
        const growth = vi.fn(() => writePrivate('mobile-private/new.bin', '1'));
        await expect(budget(1, growth)).rejects.toBeInstanceOf(StorageBudgetExceededError);
        expect(growth).not.toHaveBeenCalled();
        await expect(budget(0, () => {
            fs.unlinkSync(path.join(state.root, 'mobile-private/objects/over-ceiling.bin'));
            return 'removed';
        })).resolves.toBe('removed');
        expect(fs.existsSync(path.join(state.root, 'mobile-private/objects/over-ceiling.bin'))).toBe(false);
        expect(fs.existsSync(path.join(state.root, '.neryth-storage-budget.lock'))).toBe(false);
        await expect(budget(1, () => writePrivate('mobile-private/new.bin', '1'))).resolves.toBeUndefined();
    });

    it('releases the shared lock on callback failure and rejects aborted work before writing', async () => {
        const budget = createLocalPrivateWriteBudget(options());
        await expect(budget(1, () => { throw new Error('owned-write-failed'); })).rejects.toThrow('owned-write-failed');
        expect(fs.existsSync(path.join(state.root, '.neryth-storage-budget.lock'))).toBe(false);
        const controller = new AbortController();
        controller.abort(new Error('owned-abort'));
        const callback = vi.fn();
        await expect(budget(1, callback, controller.signal)).rejects.toThrow('owned-abort');
        expect(callback).not.toHaveBeenCalled();
        await expect(budget(0, () => 'available')).resolves.toBe('available');
    });

    it('preserves production enablement and hard ceiling requirements and rejects invalid reservations', async () => {
        expect(() => createLocalPrivateWriteBudget({ ...options(), productionEnabled: false }))
            .toThrow('LOCAL_STORAGE_PRODUCTION_DISABLED');
        const missing = createLocalPrivateWriteBudget({ ...options(), hardLimitBytes: null });
        await expect(missing(0, () => undefined)).rejects.toThrow('LOCAL_STORAGE_BUDGET_REQUIRED');
        const budget = createLocalPrivateWriteBudget(options());
        for (const bytes of [-1, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
            await expect(budget(bytes, () => undefined)).rejects.toThrow('LOCAL_STORAGE_BUDGET_INPUT_INVALID');
        }
        expect(fs.existsSync(path.join(state.root, '.neryth-storage-budget.lock'))).toBe(false);
    });

    it('fails closed when the shared inventory contains a hardlinked or symlinked file', async () => {
        writePrivate('mobile-private/first.bin', '1');
        fs.linkSync(path.join(state.root, 'mobile-private/first.bin'), path.join(state.root, 'mobile-private/second.bin'));
        const budget = createLocalPrivateWriteBudget(options());
        await expect(budget(1, () => undefined)).rejects.toThrow('LOCAL_STORAGE_OBJECT_UNSAFE');
        fs.unlinkSync(path.join(state.root, 'mobile-private/second.bin'));
        fs.symlinkSync(path.join(state.root, 'mobile-private/first.bin'), path.join(state.root, 'mobile-private/link.bin'));
        await expect(budget(1, () => undefined)).rejects.toThrow('LOCAL_STORAGE_OBJECT_UNSAFE');
        expect(fs.existsSync(path.join(state.root, '.neryth-storage-budget.lock'))).toBe(false);
    });
});
