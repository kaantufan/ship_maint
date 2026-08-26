import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    migrateS3StorageToLocal,
    verifyLocalStorageMigration,
} from './migrateS3StorageToLocal';

const roots: string[] = [];
const safeTemporaryRoot = fs.realpathSync.native(os.tmpdir());

function root(): { uploads: string; state: string } {
    const base = fs.mkdtempSync(path.join(safeTemporaryRoot, 'neryth-s3-local-migration-'));
    roots.push(base);
    const uploads = path.join(base, 'uploads');
    const state = path.join(base, 'state');
    fs.mkdirSync(uploads, { mode: 0o700 });
    fs.mkdirSync(state, { mode: 0o700 });
    return { uploads, state };
}

afterEach(() => {
    for (const directory of roots.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

function client(objects: Array<{ key: string; bytes: Buffer }>) {
    return {
        send: vi.fn(async (command: { input?: { Key?: string } }) => {
            if (command.constructor.name === 'ListObjectsV2Command') {
                return { Contents: objects.map((object) => ({ Key: object.key, Size: object.bytes.length })) };
            }
            const object = objects.find((candidate) => candidate.key === command.input?.Key);
            if (!object) throw new Error('unexpected object');
            return {
                ContentLength: object.bytes.length,
                Body: { transformToByteArray: async () => object.bytes },
            };
        }),
    };
}

describe('S3 to production-local storage migration', () => {
    it('copies exact current objects and publishes an idempotent owner-only receipt', async () => {
        const dirs = root();
        const objects = [
            { key: 'tenant-a/documents/a.pdf', bytes: Buffer.from('alpha') },
            { key: 'tenant-b/photos/b.jpg', bytes: Buffer.from('beta') },
        ];
        const fakeClient = client(objects);
        const input = {
            client: fakeClient,
            bucket: 'legacy-app-bucket',
            targetRoot: dirs.uploads,
            receiptPath: path.join(dirs.state, 'receipt.json'),
            sourceSha: 'a'.repeat(40),
            budgetBytes: 1024,
            now: () => new Date('2026-08-16T12:00:00.000Z'),
        };
        const receipt = await migrateS3StorageToLocal(input);
        expect(receipt).toMatchObject({ objectCount: 2, totalBytes: 9, sourceSha: 'a'.repeat(40) });
        expect(fs.readFileSync(path.join(dirs.uploads, objects[0].key))).toEqual(objects[0].bytes);
        expect(fs.lstatSync(path.join(dirs.uploads, objects[0].key)).mode & 0o777).toBe(0o600);
        await expect(migrateS3StorageToLocal(input)).resolves.toEqual(receipt);
        expect(fs.lstatSync(input.receiptPath).mode & 0o777).toBe(0o600);
        expect(fakeClient.send).toHaveBeenCalledTimes(3);
        expect(verifyLocalStorageMigration({
            targetRoot: dirs.uploads,
            receiptPath: input.receiptPath,
            sourceSha: input.sourceSha,
            sourceBucketSha256: receipt.sourceBucketSha256,
            budgetBytes: input.budgetBytes,
        })).toEqual(receipt);
    });

    it('fails closed when local bytes or the pinned legacy bucket identity drift', async () => {
        const dirs = root();
        const object = { key: 'tenant-a/documents/a.pdf', bytes: Buffer.from('alpha') };
        const input = {
            client: client([object]),
            bucket: 'legacy-app-bucket',
            targetRoot: dirs.uploads,
            receiptPath: path.join(dirs.state, 'receipt.json'),
            sourceSha: 'd'.repeat(40),
            budgetBytes: 1024,
        };
        const receipt = await migrateS3StorageToLocal(input);
        const verification = {
            targetRoot: dirs.uploads,
            receiptPath: input.receiptPath,
            sourceSha: input.sourceSha,
            sourceBucketSha256: receipt.sourceBucketSha256,
            budgetBytes: input.budgetBytes,
        };

        expect(() => verifyLocalStorageMigration({
            ...verification,
            sourceBucketSha256: 'e'.repeat(64),
        })).toThrow('MIGRATION_RECEIPT_MISMATCH');
        fs.writeFileSync(path.join(dirs.uploads, object.key), 'omega', { mode: 0o600 });
        expect(() => verifyLocalStorageMigration(verification))
            .toThrow('MIGRATION_LOCAL_INVENTORY_MISMATCH');
    });

    it('rejects unsafe keys before downloading or writing bytes', async () => {
        const dirs = root();
        const fakeClient = client([{ key: '../escape/file.pdf', bytes: Buffer.from('bad') }]);
        await expect(migrateS3StorageToLocal({
            client: fakeClient,
            bucket: 'legacy-app-bucket',
            targetRoot: dirs.uploads,
            receiptPath: path.join(dirs.state, 'receipt.json'),
            sourceSha: 'b'.repeat(40),
            budgetBytes: 1024,
        })).rejects.toThrow('STORAGE_SEGMENT_INVALID');
        expect(fakeClient.send).toHaveBeenCalledTimes(1);
    });

    it('rejects an over-budget inventory before issuing any object read', async () => {
        const dirs = root();
        const fakeClient = client([{ key: 'tenant-a/documents/a.pdf', bytes: Buffer.alloc(9) }]);
        await expect(migrateS3StorageToLocal({
            client: fakeClient,
            bucket: 'legacy-app-bucket',
            targetRoot: dirs.uploads,
            receiptPath: path.join(dirs.state, 'receipt.json'),
            sourceSha: 'c'.repeat(40),
            budgetBytes: 8,
        })).rejects.toThrow('MIGRATION_STORAGE_BUDGET_EXCEEDED');
        expect(fakeClient.send).toHaveBeenCalledTimes(1);
    });

    it('rejects a non-empty local target before listing or downloading provider objects', async () => {
        const dirs = root();
        fs.writeFileSync(path.join(dirs.uploads, 'preexisting-object'), 'preserve me', { mode: 0o600 });
        const fakeClient = client([{ key: 'tenant-a/documents/a.pdf', bytes: Buffer.from('alpha') }]);

        await expect(migrateS3StorageToLocal({
            client: fakeClient,
            bucket: 'legacy-app-bucket',
            targetRoot: dirs.uploads,
            receiptPath: path.join(dirs.state, 'receipt.json'),
            sourceSha: 'f'.repeat(40),
            budgetBytes: 1024,
        })).rejects.toThrow('MIGRATION_TARGET_NOT_EMPTY');

        expect(fakeClient.send).not.toHaveBeenCalled();
        expect(fs.readFileSync(path.join(dirs.uploads, 'preexisting-object'), 'utf8')).toBe('preserve me');
    });
});
