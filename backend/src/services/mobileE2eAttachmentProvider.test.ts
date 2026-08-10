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

    it('fails closed on expiration, exact size mismatch and aborted calls', async () => {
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
        const short = PNG;
        fs.writeFileSync(path.join(root, 'uploads', sizeAllocation.uploadId, 'part-1.bin'), short, { mode: 0o600 });
        await expect(runtime.provider.complete({
            attachmentId: ATTACHMENT_ID, allocationId: ALLOCATION_ID, objectKey: OBJECT_KEY,
            uploadId: sizeAllocation.uploadId,
            parts: [{ partNumber: 1, etag: `"${crypto.createHash('sha256').update(short).digest('hex')}"` }],
        })).rejects.toThrow('byte size mismatch');
    });

    it('reports wrong MIME magic and detects an exact EICAR marker', async () => {
        const root = storageRoot();
        const runtime = createMobileE2eAttachmentProvider({
            runNonce: RUN_NONCE, storageRoot: root,
            uploadBaseUrl: 'https://neryth-e2e.local:3443/', capabilitySecret: SECRET,
        });
        const wrongMagic = Buffer.from('not-a-png');
        const wrongInput = input(wrongMagic);
        const wrongAllocation = await runtime.provider.initialize(wrongInput);
        fs.writeFileSync(path.join(root, 'uploads', wrongAllocation.uploadId, 'part-1.bin'), wrongMagic, { mode: 0o600 });
        await expect(runtime.provider.complete({
            attachmentId: ATTACHMENT_ID, allocationId: ALLOCATION_ID, objectKey: OBJECT_KEY,
            uploadId: wrongAllocation.uploadId,
            parts: [{ partNumber: 1, etag: `"${crypto.createHash('sha256').update(wrongMagic).digest('hex')}"` }],
        })).resolves.toMatchObject({ detectedMimeType: 'application/octet-stream', magicBytesVerified: false });

        const eicar = Buffer.concat([PNG, Buffer.from('EICAR-STANDARD-ANTIVIRUS-TEST-FILE')]);
        const maliciousInput = { ...input(eicar), allocationId: '44444444-4444-4444-8444-444444444444', objectKey: `mobile-private/${'5'.repeat(64)}` };
        const maliciousAllocation = await runtime.provider.initialize(maliciousInput);
        fs.writeFileSync(path.join(root, 'uploads', maliciousAllocation.uploadId, 'part-1.bin'), eicar, { mode: 0o600 });
        const observed = await runtime.provider.complete({
            attachmentId: ATTACHMENT_ID, allocationId: maliciousInput.allocationId, objectKey: maliciousInput.objectKey,
            uploadId: maliciousAllocation.uploadId,
            parts: [{ partNumber: 1, etag: `"${crypto.createHash('sha256').update(eicar).digest('hex')}"` }],
        });
        expect(observed.magicBytesVerified).toBe(true);
        await expect(runtime.scanner.scan({
            attachmentId: ATTACHMENT_ID, objectKey: maliciousInput.objectKey, sha256: observed.sha256,
            signal: new AbortController().signal,
        })).resolves.toBe('MALICIOUS');
        await expect(runtime.scanner.scan({
            attachmentId: ATTACHMENT_ID, objectKey: maliciousInput.objectKey, sha256: 'f'.repeat(64),
            signal: new AbortController().signal,
        })).resolves.toBe('MALICIOUS');
    });

    it('rejects child symlinks and cannot finalize a late write after abort cleanup', async () => {
        const root = storageRoot();
        const runtime = createMobileE2eAttachmentProvider({
            runNonce: RUN_NONCE, storageRoot: root,
            uploadBaseUrl: 'https://neryth-e2e.local:3443/', capabilitySecret: SECRET,
        });
        const symlinkAllocation = await runtime.provider.initialize(input());
        const external = path.join(root, 'external-part');
        fs.writeFileSync(external, PNG, { mode: 0o600 });
        fs.symlinkSync(external, path.join(root, 'uploads', symlinkAllocation.uploadId, 'part-1.bin'));
        await expect(runtime.provider.complete({
            attachmentId: ATTACHMENT_ID, allocationId: ALLOCATION_ID, objectKey: OBJECT_KEY,
            uploadId: symlinkAllocation.uploadId,
            parts: [{ partNumber: 1, etag: `"${crypto.createHash('sha256').update(PNG).digest('hex')}"` }],
        })).rejects.toThrow('unsafe');

        const lateInput = { ...input(), allocationId: '66666666-6666-4666-8666-666666666666', objectKey: `mobile-private/${'7'.repeat(64)}` };
        const lateAllocation = await runtime.provider.initialize(lateInput);
        const abortController = new AbortController();
        await runtime.provider.abort({
            attachmentId: ATTACHMENT_ID, allocationId: lateInput.allocationId, objectKey: lateInput.objectKey,
            uploadId: lateAllocation.uploadId, signal: abortController.signal,
        });
        expect(() => fs.writeFileSync(path.join(root, 'uploads', lateAllocation.uploadId, 'part-1.bin'), PNG, { mode: 0o600 })).toThrow();
        await expect(runtime.provider.reconcile({
            attachmentId: ATTACHMENT_ID, allocationId: lateInput.allocationId,
            objectKey: lateInput.objectKey, signal: new AbortController().signal,
        })).resolves.toBe('ABSENT');
    });
});
