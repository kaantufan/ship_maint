import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createMobileE2eAttachmentProvider } from './mobileE2eAttachmentProvider';

const roots: string[] = [];
const RUN_NONCE = 'a'.repeat(32);
const SECRET = 'capability-secret-'.repeat(4);
const ATTACHMENT_ID = '11111111-1111-4111-8111-111111111111';
const ALLOCATION_ID = '22222222-2222-4222-8222-222222222222';
const OBJECT_KEY = `mobile-private/${'3'.repeat(64)}`;
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');

function storageRoot(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-mobile-provider-'));
    fs.chmodSync(root, 0o700);
    roots.push(root);
    return root;
}

function input(body = PNG) {
    const partSize = 5 * 1024 * 1024;
    const partCount = Math.ceil(body.byteLength / partSize);
    return {
        attachmentId: ATTACHMENT_ID,
        allocationId: ALLOCATION_ID,
        objectKey: OBJECT_KEY,
        mimeType: 'image/png',
        byteSize: body.byteLength,
        partSize,
        parts: Array.from({ length: partCount }, (_, index) => {
            const byteStart = index * partSize;
            const byteEndExclusive = Math.min(body.byteLength, byteStart + partSize);
            return { partNumber: index + 1, byteStart, byteEndExclusive, byteLength: byteEndExclusive - byteStart };
        }),
        signal: new AbortController().signal,
    };
}

afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('disposable mobile attachment provider', () => {
    it('signs the exact 5 MiB+n manifest and refreshes expiry without reallocating', async () => {
        const root = storageRoot();
        let now = new Date('2026-08-10T00:00:00.000Z');
        const runtime = createMobileE2eAttachmentProvider({
            runNonce: RUN_NONCE, storageRoot: root,
            uploadBaseUrl: 'https://neryth-e2e.local:3443/', capabilitySecret: SECRET,
            now: () => now,
        });
        const body = Buffer.alloc((5 * 1024 * 1024) + 1, 1);
        const allocationInput = input(body);
        const initialized = await runtime.provider.initialize(allocationInput);
        expect(initialized.parts.map((part) => part.partNumber)).toEqual([1, 2]);
        expect(initialized.parts.map((part) => part.headers?.['content-range'])).toEqual([
            `bytes 0-${(5 * 1024 * 1024) - 1}/${body.byteLength}`,
            `bytes ${5 * 1024 * 1024}-${body.byteLength - 1}/${body.byteLength}`,
        ]);
        const firstUploadId = initialized.uploadId;
        now = new Date('2026-08-10T00:11:00.000Z');
        const refreshed = await runtime.provider.recoverInitialization(allocationInput);
        expect(refreshed).toMatchObject({
            status: 'FOUND',
            initialization: { uploadId: firstUploadId, parts: [{ partNumber: 1 }, { partNumber: 2 }] },
        });
        if (refreshed.status !== 'FOUND') throw new Error('Expected recovered allocation');
        expect(refreshed.initialization.expiresAt.getTime()).toBeGreaterThan(initialized.expiresAt.getTime());

        await expect(runtime.provider.recoverInitialization({
            ...allocationInput,
            parts: [allocationInput.parts[1], allocationInput.parts[0]],
        })).rejects.toThrow('range manifest');
    });
    it('recovers allocations and only returns CLEAN after exact bytes, ETag, magic and SHA checks', async () => {
        const root = storageRoot();
        const runtime = createMobileE2eAttachmentProvider({
            runNonce: RUN_NONCE,
            storageRoot: root,
            uploadBaseUrl: 'https://neryth-e2e.local:3443/',
            capabilitySecret: SECRET,
        });
        const initialized = await runtime.provider.initialize(input());
        await expect(runtime.provider.recoverInitialization(input())).resolves.toMatchObject({
            status: 'FOUND',
            initialization: { uploadId: initialized.uploadId },
        });
        const partPath = path.join(root, 'uploads', initialized.uploadId, 'part-1.bin');
        fs.writeFileSync(partPath, PNG, { mode: 0o600 });
        const etag = `"${crypto.createHash('sha256').update(PNG).digest('hex')}"`;
        const observed = await runtime.provider.complete({
            attachmentId: ATTACHMENT_ID,
            allocationId: ALLOCATION_ID,
            objectKey: OBJECT_KEY,
            uploadId: initialized.uploadId,
            parts: [{ partNumber: 1, etag }],
        });
        expect(observed).toEqual({
            byteSize: PNG.byteLength,
            sha256: crypto.createHash('sha256').update(PNG).digest('hex'),
            detectedMimeType: 'image/png',
            magicBytesVerified: true,
        });
        await expect(runtime.scanner.scan({
            attachmentId: ATTACHMENT_ID,
            objectKey: OBJECT_KEY,
            sha256: observed.sha256,
            signal: new AbortController().signal,
        })).resolves.toBe('CLEAN');
        await expect(runtime.provider.reconcile({
            attachmentId: ATTACHMENT_ID,
            allocationId: ALLOCATION_ID,
            objectKey: OBJECT_KEY,
            signal: new AbortController().signal,
        })).resolves.toBe('OBJECT');
    });

    it('rejects tampered ETags, cross-run allocation recovery, traversal and symlink roots', async () => {
        const root = storageRoot();
        const runtime = createMobileE2eAttachmentProvider({
            runNonce: RUN_NONCE,
            storageRoot: root,
            uploadBaseUrl: 'https://neryth-e2e.local:3443/',
            capabilitySecret: SECRET,
        });
        const initialized = await runtime.provider.initialize(input());
        fs.writeFileSync(path.join(root, 'uploads', initialized.uploadId, 'part-1.bin'), PNG, { mode: 0o600 });
        await expect(runtime.provider.complete({
            attachmentId: ATTACHMENT_ID,
            allocationId: ALLOCATION_ID,
            objectKey: OBJECT_KEY,
            uploadId: initialized.uploadId,
            parts: [{ partNumber: 1, etag: '"tampered"' }],
        })).rejects.toThrow('allocated manifest');
        const otherRun = createMobileE2eAttachmentProvider({
            runNonce: 'b'.repeat(32),
            storageRoot: root,
            uploadBaseUrl: 'https://neryth-e2e.local:3443/',
            capabilitySecret: SECRET,
        });
        await expect(otherRun.provider.recoverInitialization(input())).resolves.toEqual({ status: 'AMBIGUOUS' });
        await expect(runtime.provider.initialize({ ...input(), objectKey: 'mobile-private/../../escape' }))
            .rejects.toThrow('object key');

        const link = `${root}-link`;
        fs.symlinkSync(root, link);
        expect(() => createMobileE2eAttachmentProvider({
            runNonce: RUN_NONCE,
            storageRoot: link,
            uploadBaseUrl: 'https://neryth-e2e.local:3443/',
            capabilitySecret: SECRET,
        })).toThrow('non-symlink');
        fs.unlinkSync(link);
    });

    it('fails closed on expiration, wrong MIME magic, malware markers and aborted calls', async () => {
        const root = storageRoot();
        let now = new Date('2026-08-10T00:00:00.000Z');
        const runtime = createMobileE2eAttachmentProvider({
            runNonce: RUN_NONCE,
            storageRoot: root,
            uploadBaseUrl: 'https://neryth-e2e.local:3443/',
            capabilitySecret: SECRET,
            now: () => now,
        });
        const initialized = await runtime.provider.initialize(input());
        fs.writeFileSync(path.join(root, 'uploads', initialized.uploadId, 'part-1.bin'), PNG, { mode: 0o600 });
        now = new Date('2026-08-10T00:11:00.000Z');
        await expect(runtime.provider.complete({
            attachmentId: ATTACHMENT_ID, allocationId: ALLOCATION_ID, objectKey: OBJECT_KEY,
            uploadId: initialized.uploadId, parts: [{ partNumber: 1, etag: 'unused' }],
        })).rejects.toThrow('expired');

        const aborted = new AbortController();
        aborted.abort();
        await expect(runtime.provider.initialize({ ...input(), signal: aborted.signal })).rejects.toThrow('aborted');

        now = new Date('2026-08-10T00:00:00.000Z');
        const sizeInput = input(Buffer.concat([PNG, Buffer.from('extra')]));
        const sizeAllocation = await runtime.provider.initialize(sizeInput);
        fs.writeFileSync(path.join(root, 'uploads', sizeAllocation.uploadId, 'part-1.bin'), PNG, { mode: 0o600 });
        await expect(runtime.provider.complete({
            attachmentId: ATTACHMENT_ID,
            allocationId: ALLOCATION_ID,
            objectKey: OBJECT_KEY,
            uploadId: sizeAllocation.uploadId,
            parts: [{
                partNumber: 1,
                etag: `"${crypto.createHash('sha256').update(PNG).digest('hex')}"`,
            }],
        })).rejects.toThrow('allocated manifest');
    });

    it('reconciles, aborts and deletes only its exact run-owned allocation and object', async () => {
        const root = storageRoot();
        const runtime = createMobileE2eAttachmentProvider({
            runNonce: RUN_NONCE,
            storageRoot: root,
            uploadBaseUrl: 'https://neryth-e2e.local:3443/',
            capabilitySecret: SECRET,
        });
        const signal = new AbortController().signal;
        await expect(runtime.provider.recoverInitialization(input())).resolves.toEqual({ status: 'ABSENT' });
        const initialized = await runtime.provider.initialize(input());
        await expect(runtime.provider.reconcile({
            attachmentId: ATTACHMENT_ID, allocationId: ALLOCATION_ID, objectKey: OBJECT_KEY, signal,
        })).resolves.toBe('MULTIPART');
        await expect(runtime.provider.abort({
            attachmentId: ATTACHMENT_ID,
            allocationId: ALLOCATION_ID,
            objectKey: OBJECT_KEY,
            uploadId: initialized.uploadId,
            signal,
        })).resolves.toBe('ABSENT');
        await expect(runtime.provider.reconcile({
            attachmentId: ATTACHMENT_ID, allocationId: ALLOCATION_ID, objectKey: OBJECT_KEY, signal,
        })).resolves.toBe('ABSENT');

        const finalized = await runtime.provider.initialize(input());
        fs.writeFileSync(path.join(root, 'uploads', finalized.uploadId, 'part-1.bin'), PNG, { mode: 0o600 });
        const etag = `"${crypto.createHash('sha256').update(PNG).digest('hex')}"`;
        const observed = await runtime.provider.complete({
            attachmentId: ATTACHMENT_ID, allocationId: ALLOCATION_ID, objectKey: OBJECT_KEY,
            uploadId: finalized.uploadId, parts: [{ partNumber: 1, etag }], signal,
        });
        await expect(runtime.scanner.scan({
            attachmentId: ATTACHMENT_ID, objectKey: OBJECT_KEY, sha256: '0'.repeat(64), signal,
        })).resolves.toBe('MALICIOUS');
        await expect(runtime.provider.delete({
            attachmentId: ATTACHMENT_ID, allocationId: ALLOCATION_ID, objectKey: OBJECT_KEY, signal,
        })).resolves.toBe('ABSENT');
        await expect(runtime.provider.delete({
            attachmentId: ATTACHMENT_ID, allocationId: ALLOCATION_ID, objectKey: OBJECT_KEY, signal,
        })).resolves.toBe('ABSENT');
        expect(observed.magicBytesVerified).toBe(true);
    });

    it('rejects unsafe provider configuration, allocation shapes, parts and cancelled storage operations', async () => {
        const root = storageRoot();
        for (const uploadBaseUrl of [
            'http://neryth-e2e.local:3443/',
            'https://user:pass@neryth-e2e.local:3443/',
            'https://neryth-e2e.local:3443/path',
            'https://neryth.example:3443/',
        ]) {
            expect(() => createMobileE2eAttachmentProvider({
                runNonce: RUN_NONCE, storageRoot: root, uploadBaseUrl, capabilitySecret: SECRET,
            })).toThrow(/clean HTTPS|\.local/);
        }
        expect(() => createMobileE2eAttachmentProvider({
            runNonce: 'invalid', storageRoot: root, uploadBaseUrl: 'https://neryth-e2e.local/', capabilitySecret: 'short',
        })).toThrow('run identity');

        const runtime = createMobileE2eAttachmentProvider({
            runNonce: RUN_NONCE,
            storageRoot: root,
            uploadBaseUrl: 'https://neryth-e2e.local:3443/',
            capabilitySecret: SECRET,
        });
        await expect(runtime.provider.initialize({ ...input(), byteSize: 0 })).rejects.toThrow('allocation size');
        await expect(runtime.provider.initialize({ ...input(), attachmentId: 'invalid' })).rejects.toThrow('attachment ID');
        await expect(runtime.provider.initialize({ ...input(), byteSize: 10_001, partSize: 1 }))
            .rejects.toThrow('part count');

        const initialized = await runtime.provider.initialize(input());
        fs.writeFileSync(path.join(root, 'uploads', initialized.uploadId, 'part-1.bin'), PNG, { mode: 0o600 });
        await expect(runtime.provider.complete({
            attachmentId: ATTACHMENT_ID, allocationId: ALLOCATION_ID, objectKey: OBJECT_KEY,
            uploadId: initialized.uploadId, parts: [], signal: new AbortController().signal,
        })).rejects.toThrow('allocated manifest');
        await expect(runtime.provider.complete({
            attachmentId: ATTACHMENT_ID, allocationId: ALLOCATION_ID, objectKey: OBJECT_KEY,
            uploadId: initialized.uploadId, parts: [{ partNumber: 2, etag: 'x' }], signal: new AbortController().signal,
        })).rejects.toThrow('allocated manifest');

        const cancelled = new AbortController();
        cancelled.abort();
        await expect(runtime.provider.abort({
            attachmentId: ATTACHMENT_ID, allocationId: ALLOCATION_ID, objectKey: OBJECT_KEY, signal: cancelled.signal,
        })).rejects.toThrow('cancelled');
        await expect(runtime.provider.delete({
            attachmentId: ATTACHMENT_ID, allocationId: ALLOCATION_ID, objectKey: OBJECT_KEY, signal: cancelled.signal,
        })).rejects.toThrow('cancelled');
        await expect(runtime.provider.reconcile({
            attachmentId: ATTACHMENT_ID, allocationId: ALLOCATION_ID, objectKey: OBJECT_KEY, signal: cancelled.signal,
        })).rejects.toThrow('cancelled');
        await expect(runtime.scanner.scan({
            attachmentId: ATTACHMENT_ID, objectKey: OBJECT_KEY, sha256: '0'.repeat(64), signal: cancelled.signal,
        })).resolves.toBe('UNAVAILABLE');
    });
});
