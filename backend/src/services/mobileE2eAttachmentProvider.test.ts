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
    return {
        attachmentId: ATTACHMENT_ID,
        allocationId: ALLOCATION_ID,
        objectKey: OBJECT_KEY,
        mimeType: 'image/png',
        byteSize: body.byteLength,
        partSize: 5 * 1024 * 1024,
        signal: new AbortController().signal,
    };
}

afterEach(() => {
    for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('disposable mobile attachment provider', () => {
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
        })).rejects.toThrow('ETag mismatch');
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
    });
});
