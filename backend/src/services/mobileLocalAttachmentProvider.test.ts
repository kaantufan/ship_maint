import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createMobileLocalAttachmentProvider } from './mobileLocalAttachmentProvider';

const roots: string[] = [];
const attachmentId = '11111111-1111-4111-8111-111111111111';
const allocationId = '22222222-2222-4222-8222-222222222222';
const objectKey = `mobile-private/${'3'.repeat(64)}`;
const signal = () => new AbortController().signal;
const identity = () => ({ attachmentId, allocationId, objectKey, signal: signal() });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf7kAAAAASUVORK5CYII=', 'base64');
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
function setup(clock?: () => Date) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neryth-local-private-provider-')); fs.chmodSync(root, 0o700); roots.push(root);
    const options = { storageRoot: root, uploadBaseUrl: 'https://uploads.example.test/', capabilitySecret: 'local-private-test-secret'.repeat(3), maxFileBytes: 10 * 1024 * 1024, ...(clock ? { now: clock } : {}) };
    return { root, options, runtime: createMobileLocalAttachmentProvider(options) };
}
function init(body = PNG, mimeType = 'image/png', partSize = 5 * 1024 * 1024) {
    return { ...identity(), mimeType, byteSize: body.length, partSize,
        parts: Array.from({ length: Math.ceil(body.length / partSize) }, (_, index) => {
            const start = index * partSize; const end = Math.min(body.length, start + partSize);
            return { partNumber: index + 1, byteStart: start, byteEndExclusive: end, byteLength: end - start };
        }) };
}
function put(part: { url: string; headers?: Record<string, string> }, body = PNG) {
    const url = new URL(part.url);
    const headers: Record<string, string> = { ...part.headers, 'content-length': String(body.length) };
    return { pathname: url.pathname, query: url.searchParams, headers, body, signal: signal() };
}
async function upload(runtime: ReturnType<typeof createMobileLocalAttachmentProvider>, bytes = PNG, mimeType = 'image/png', partSize = 5 * 1024 * 1024) {
    const initialized = await runtime.provider.initialize(init(bytes, mimeType, partSize)); const parts: Array<{partNumber: number; etag: string}> = [];
    for (let index = 0; index < initialized.parts.length; index += 1) {
        const result = await runtime.receivePart(put(initialized.parts[index], bytes.subarray(index * partSize, Math.min(bytes.length, (index + 1) * partSize))));
        parts.push({ partNumber: index + 1, etag: result.etag });
    }
    return { initialized, complete: { ...identity(), uploadId: initialized.uploadId, parts } };
}
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

describe('normal private LOCAL multipart custody', () => {
    it('uploads actual PNG, verifies hash/size/magic and exposes a bound real stream after restart', async () => {
        const { runtime, options } = setup(); const uploaded = await upload(runtime, PNG, 'image/png', 17);
        const result = await runtime.provider.complete(uploaded.complete);
        expect(result).toEqual({ byteSize: PNG.length, sha256: crypto.createHash('sha256').update(PNG).digest('hex'), detectedMimeType: 'image/png', magicBytesVerified: true });
        const restarted = createMobileLocalAttachmentProvider(options);
        expect(await restarted.provider.reconcile(identity())).toBe('OBJECT');
        const read = await restarted.openRead({ attachmentId, objectKey, signal: signal() });
        const chunks: Buffer[] = []; for await (const chunk of read.body) chunks.push(Buffer.from(chunk));
        expect(read.byteSize).toBe(PNG.length); expect(Buffer.concat(chunks)).toEqual(PNG);
        await expect(restarted.provider.complete(uploaded.complete)).resolves.toEqual(result);
    });
    it('uses exact streamed bytes for a PDF and a JPEG', async () => {
        for (const [body, mime] of [[PDF, 'application/pdf'], [Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 0xff, 0xd9]), 'image/jpeg']] as const) {
            const { runtime } = setup(); const uploaded = await upload(runtime, body, mime);
            await expect(runtime.provider.complete(uploaded.complete)).resolves.toMatchObject({ detectedMimeType: mime, magicBytesVerified: true });
        }
    });
    it('recovers the stable allocation and refreshes expired capabilities without creating another upload', async () => {
        let now = new Date('2026-10-03T00:00:00Z'); const { runtime, options } = setup(() => now);
        expect(await runtime.provider.recoverInitialization(init())).toEqual({ status: 'ABSENT' });
        const original = await runtime.provider.initialize(init()); now = new Date('2026-10-03T00:11:00Z');
        await expect(runtime.receivePart(put(original.parts[0]))).rejects.toThrow('CAPABILITY_INVALID');
        const restarted = createMobileLocalAttachmentProvider(options); const recovered = await restarted.provider.recoverInitialization(init());
        expect(recovered.status).toBe('FOUND'); if (recovered.status !== 'FOUND') throw new Error('Expected stable allocation');
        expect(recovered.initialization.uploadId).toBe(original.uploadId);
        await expect(runtime.receivePart(put(original.parts[0]))).rejects.toThrow('CAPABILITY_INVALID');
        await expect(runtime.receivePart(put(recovered.initialization.parts[0]))).resolves.toHaveProperty('etag');
    });
    it('serializes concurrent identical PUTs, rejects changed replay and produces the same ETag', async () => {
        const { runtime, options } = setup(); const initialized = await runtime.provider.initialize(init());
        const other = createMobileLocalAttachmentProvider(options);
        const results = await Promise.all([runtime.receivePart(put(initialized.parts[0])), other.receivePart(put(initialized.parts[0]))]);
        expect(results[0]).toEqual(results[1]);
        const different = Buffer.from(PNG); different[20] ^= 1;
        await expect(runtime.receivePart(put(initialized.parts[0], different))).rejects.toThrow('multipart completion');
    });
    it.each(['capability', 'range', 'type', 'path', 'size', 'duplicate', 'encoding'])('rejects %s mismatch without persisting bytes', async (change) => {
        const { root, runtime } = setup(); const allocated = await runtime.provider.initialize(init()); const request = put(allocated.parts[0]);
        if (change === 'capability') request.query.set('cap', 'invalid');
        if (change === 'range') request.headers['content-range'] = `bytes 1-${PNG.length}/${PNG.length}`;
        if (change === 'type') request.headers['content-type'] = 'application/pdf';
        if (change === 'path') request.pathname = `/mobile-private/${'4'.repeat(64)}`;
        if (change === 'size') request.body = PNG.subarray(1);
        if (change === 'duplicate') request.query.append('part', '1');
        if (change === 'encoding') request.headers['content-encoding'] = 'gzip';
        await expect(runtime.receivePart(request)).rejects.toThrow('CAPABILITY_INVALID');
        expect(fs.readdirSync(path.join(root, 'allocations', allocated.uploadId))).toEqual(['record.json']);
    });
    it('rejects incorrect ETags, ordering and mismatched magic without publishing an object', async () => {
        const { runtime, root } = setup(); const uploaded = await upload(runtime);
        await expect(runtime.provider.complete({ ...uploaded.complete, parts: [{ partNumber: 1, etag: 'bad' }] })).rejects.toThrow('multipart completion');
        await expect(runtime.provider.complete({ ...uploaded.complete, parts: [{ partNumber: 2, etag: uploaded.complete.parts[0].etag }] })).rejects.toThrow('multipart completion');
        expect(fs.readdirSync(path.join(root, 'objects')).filter((name) => !name.endsWith('.owner'))).toEqual([]);
        const other = setup(); const invalid = await upload(other.runtime, PDF, 'image/png');
        await expect(other.runtime.provider.complete(invalid.complete)).rejects.toThrow('multipart completion');
    });
    it('rejects truncated PNG/JPEG/PDF magic even when all hashes match', async () => {
        for (const [body, mime] of [[PNG.subarray(0, PNG.length - 12), 'image/png'], [Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'], [Buffer.from('%PDF-1.7\nno trailer'), 'application/pdf']] as const) {
            const { runtime } = setup(); const uploaded = await upload(runtime, body, mime);
            await expect(runtime.provider.complete(uploaded.complete)).rejects.toThrow('multipart completion');
        }
    });
    it('proves physical absence after abort and delete without reallocating the tombstone', async () => {
        const { runtime, root } = setup(); const uploaded = await upload(runtime);
        await runtime.provider.complete(uploaded.complete);
        expect(await runtime.provider.abort({ ...identity(), uploadId: uploaded.initialized.uploadId })).toBe('OBJECT');
        expect(await runtime.provider.delete(identity())).toBe('ABSENT');
        expect(await runtime.provider.reconcile(identity())).toBe('ABSENT');
        expect(fs.readdirSync(path.join(root, 'objects'))).toEqual([`${'3'.repeat(64)}.owner`]);
        expect(await runtime.provider.recoverInitialization(init())).toEqual({ status: 'AMBIGUOUS' });
        await expect(runtime.provider.initialize(init())).rejects.toThrow('AMBIGUOUS');
    });
    it('deletes completed objects and all multipart residue when the service requests DELETE directly', async () => {
        const { runtime, root } = setup(); const uploaded = await upload(runtime); await runtime.provider.complete(uploaded.complete);
        expect(await runtime.provider.delete(identity())).toBe('ABSENT');
        expect(fs.readdirSync(path.join(root, 'allocations', uploaded.initialized.uploadId))).toEqual(['absent', 'record.json']);
        expect(await runtime.provider.reconcile(identity())).toBe('ABSENT');
    });
    it('recovers a verified object published before the completion metadata was committed', async () => {
        const { runtime, root, options } = setup(); const uploaded = await upload(runtime); const first = await runtime.provider.complete(uploaded.complete);
        const metadata = path.join(root, 'allocations', uploaded.initialized.uploadId, 'record.json');
        const record = JSON.parse(fs.readFileSync(metadata, 'utf8')); record.state = 'MULTIPART'; fs.writeFileSync(metadata, JSON.stringify(record));
        const restarted = createMobileLocalAttachmentProvider(options);
        expect(await restarted.provider.reconcile(identity())).toBe('OBJECT');
        await expect(restarted.provider.complete(uploaded.complete)).resolves.toEqual(first);
    });
    it('fails closed on a stale lock and missing metadata after an interrupted creation', async () => {
        const { runtime, root } = setup(); const initialized = await runtime.provider.initialize(init());
        const dir = path.join(root, 'allocations', initialized.uploadId); fs.writeFileSync(path.join(dir, 'operation.lock'), 'stale', { mode: 0o600 });
        expect(await runtime.provider.recoverInitialization(init())).toEqual({ status: 'AMBIGUOUS' });
        await expect(runtime.provider.reconcile(identity())).rejects.toThrow('AMBIGUOUS');
        fs.unlinkSync(path.join(dir, 'operation.lock')); fs.unlinkSync(path.join(dir, 'record.json'));
        expect(await runtime.provider.recoverInitialization(init())).toEqual({ status: 'AMBIGUOUS' });
        await expect(runtime.provider.initialize(init())).rejects.toThrow('AMBIGUOUS');
    });
    it('rejects wrong ownership in completion, cleanup and scanner read', async () => {
        const { runtime } = setup(); const uploaded = await upload(runtime); await runtime.provider.complete(uploaded.complete);
        const other = '44444444-4444-4444-8444-444444444444';
        await expect(runtime.provider.complete({ ...uploaded.complete, attachmentId: other })).rejects.toThrow('OWNERSHIP_MISMATCH');
        await expect(runtime.provider.abort({ ...identity(), attachmentId: other })).rejects.toThrow('OWNERSHIP_MISMATCH');
        await expect(runtime.provider.delete({ ...identity(), attachmentId: other })).rejects.toThrow('OWNERSHIP_MISMATCH');
        await expect(runtime.openRead({ attachmentId: other, objectKey, signal: signal() })).rejects.toThrow('OWNERSHIP_MISMATCH');
    });
    it('rejects a second allocation attempting to claim the same private object key', async () => {
        const { runtime } = setup(); await runtime.provider.initialize(init());
        const other = { ...init(), allocationId: '55555555-5555-4555-8555-555555555555' };
        expect(await runtime.provider.recoverInitialization(other)).toEqual({ status: 'AMBIGUOUS' });
        await expect(runtime.provider.initialize(other)).rejects.toThrow('AMBIGUOUS');
    });
    it('refuses symlinked objects, symlinked parts and permissive root modes', async () => {
        const { runtime, root, options } = setup(); const uploaded = await upload(runtime); await runtime.provider.complete(uploaded.complete);
        const objectPath = path.join(root, 'objects', '3'.repeat(64)); fs.unlinkSync(objectPath); fs.symlinkSync('/etc/passwd', objectPath);
        await expect(runtime.openRead({ attachmentId, objectKey, signal: signal() })).rejects.toThrow();
        await expect(runtime.provider.delete(identity())).rejects.toThrow('STORAGE_UNSAFE');
        const partPath = path.join(root, 'allocations', uploaded.initialized.uploadId, 'part-1.bin'); fs.unlinkSync(partPath); fs.symlinkSync('/etc/passwd', partPath);
        await expect(runtime.provider.complete(uploaded.complete)).rejects.toThrow();
        fs.chmodSync(root, 0o755); expect(() => createMobileLocalAttachmentProvider(options)).toThrow('STORAGE_UNSAFE');
    });
    it('rejects hardlinked private parts and scanner objects', async () => {
        const { runtime, root } = setup(); const uploaded = await upload(runtime); await runtime.provider.complete(uploaded.complete);
        fs.linkSync(path.join(root, 'objects', '3'.repeat(64)), path.join(root, 'linked-object'));
        await expect(runtime.openRead({ attachmentId, objectKey, signal: signal() })).rejects.toThrow('STORAGE_UNSAFE');
        fs.linkSync(path.join(root, 'allocations', uploaded.initialized.uploadId, 'part-1.bin'), path.join(root, 'linked-part'));
        await expect(runtime.provider.complete(uploaded.complete)).rejects.toThrow('STORAGE_UNSAFE');
    });
    it('cancels without writes and rejects oversized or noncanonical allocation manifests', async () => {
        const { runtime } = setup(); const controller = new AbortController(); controller.abort();
        await expect(runtime.provider.initialize({ ...init(), signal: controller.signal })).rejects.toThrow('ABORTED');
        await expect(runtime.provider.initialize({ ...init(), byteSize: 10 * 1024 * 1024 + 1 })).rejects.toThrow('MANIFEST_INVALID');
        await expect(runtime.provider.initialize({ ...init(), parts: [{ partNumber: 1, byteStart: 1, byteEndExclusive: PNG.length + 1, byteLength: PNG.length }] })).rejects.toThrow('MANIFEST_INVALID');
    });
    it('wraps all allocating stages in the shared budget and leaves no transient hardlinks outside it', async () => {
        const { root, options } = setup(); const estimates: number[] = []; let active = false;
        function inspect(directory: string): void {
            for (const name of fs.readdirSync(directory)) {
                const entry = path.join(directory, name); const stat = fs.lstatSync(entry);
                if (stat.isDirectory()) inspect(entry); else expect(stat.nlink).toBe(1);
            }
        }
        const runtime = createMobileLocalAttachmentProvider({ ...options, withWriteBudget: async (bytes, operation) => {
            expect(active).toBe(false); active = true; estimates.push(bytes); inspect(root);
            try { return await operation(); } finally { inspect(root); active = false; }
        } });
        const uploaded = await upload(runtime); await runtime.provider.complete(uploaded.complete); await runtime.provider.delete(identity());
        expect(estimates).toEqual([8192, PNG.length, PNG.length + 4096, 0]);
    });
    it('does not allocate custody after budget rejection and rechecks cancellation after budget waiting', async () => {
        const { root, options } = setup();
        const denied = createMobileLocalAttachmentProvider({ ...options, withWriteBudget: async () => { throw new Error('BUDGET_FULL'); } });
        await expect(denied.provider.initialize(init())).rejects.toThrow('BUDGET_FULL');
        expect(fs.readdirSync(path.join(root, 'allocations'))).toEqual([]);
        const controller = new AbortController();
        const canceled = createMobileLocalAttachmentProvider({ ...options, withWriteBudget: async (_bytes, operation) => { controller.abort(); return operation(); } });
        await expect(canceled.provider.initialize({ ...init(), signal: controller.signal })).rejects.toThrow('ABORTED');
        expect(fs.readdirSync(path.join(root, 'allocations'))).toEqual([]);
    });
    it('returns the same stable initialization for concurrent direct calls', async () => {
        const { runtime, options } = setup(); const other = createMobileLocalAttachmentProvider(options);
        const both = await Promise.all([runtime.provider.initialize(init()), other.provider.initialize(init())]);
        expect(both[0]).toEqual(both[1]);
    });
    it('enforces the real 5 MiB plus one byte boundary and hashes both persisted parts', async () => {
        const { runtime } = setup(); const bytes = Buffer.alloc(5 * 1024 * 1024 + 1, 0x20);
        bytes.write('%PDF-1.7\n', 0, 'ascii'); bytes.write('%%EOF\n', bytes.length - 6, 'ascii');
        const uploaded = await upload(runtime, bytes, 'application/pdf');
        expect(uploaded.initialized.parts.map((part) => part.headers?.['content-range'])).toEqual([
            `bytes 0-5242879/${bytes.length}`, `bytes 5242880-5242880/${bytes.length}`,
        ]);
        await expect(runtime.provider.complete(uploaded.complete)).resolves.toMatchObject({ byteSize: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
    });
    it('authorizes the exact declared length before body parsing and revalidates expiry at receive', async () => {
        let now = new Date('2026-10-03T00:00:00Z'); const { runtime, root } = setup(() => now);
        const allocated = await runtime.provider.initialize(init()); const request = put(allocated.parts[0]);
        expect(() => runtime.authorizePart(request)).not.toThrow();
        for (const invalid of [undefined, '0', '068', String(PNG.length + 1)]) {
            expect(() => runtime.authorizePart({ ...request, headers: { ...request.headers, 'content-length': invalid } })).toThrow('CAPABILITY_INVALID');
        }
        expect(() => runtime.authorizePart({ ...request, headers: { ...request.headers, 'transfer-encoding': 'chunked' } })).toThrow('CAPABILITY_INVALID');
        expect(fs.readdirSync(path.join(root, 'allocations', allocated.uploadId))).toEqual(['record.json']);
        now = new Date('2026-10-03T00:11:00Z');
        await expect(runtime.receivePart(request)).rejects.toThrow('CAPABILITY_INVALID');
    });
    it('replays identical parts and finalized completion with zero growth when the shared budget is full', async () => {
        const { options, root } = setup(); let full = false; const estimates: number[] = [];
        const runtime = createMobileLocalAttachmentProvider({ ...options, withWriteBudget: async (bytes, operation) => {
            estimates.push(bytes); if (full && bytes > 0) throw new Error('BUDGET_FULL'); return operation();
        } });
        const uploaded = await upload(runtime); full = true;
        await expect(runtime.receivePart(put(uploaded.initialized.parts[0]))).resolves.toEqual({ etag: uploaded.complete.parts[0].etag });
        const altered = Buffer.from(PNG); altered[20] ^= 1;
        await expect(runtime.receivePart(put(uploaded.initialized.parts[0], altered))).rejects.toThrow('multipart completion');
        expect(estimates.slice(-2)).toEqual([0, 0]);
        full = false; const first = await runtime.provider.complete(uploaded.complete); full = true;
        await expect(runtime.provider.complete(uploaded.complete)).resolves.toEqual(first);
        await expect(runtime.provider.complete({ ...uploaded.complete, parts: [{ partNumber: 1, etag: 'invalid' }] })).rejects.toThrow('multipart completion');
        expect(estimates.slice(-2)).toEqual([0, 0]);
        expect(fs.readdirSync(path.join(root, 'allocations', uploaded.initialized.uploadId))).toEqual(['part-1.bin', 'record.json']);
        expect(await runtime.provider.delete(identity())).toBe('ABSENT');
    });
    it('recovers an already-published verified object at a full budget using a zero-byte completed marker', async () => {
        const { runtime: original, root, options } = setup(); const uploaded = await upload(original); const first = await original.provider.complete(uploaded.complete);
        const metadata = path.join(root, 'allocations', uploaded.initialized.uploadId, 'record.json');
        const record = JSON.parse(fs.readFileSync(metadata, 'utf8')); record.state = 'MULTIPART'; fs.writeFileSync(metadata, JSON.stringify(record));
        const runtime = createMobileLocalAttachmentProvider({ ...options, withWriteBudget: async (bytes, operation) => {
            expect(bytes).toBe(0); return operation();
        } });
        await expect(runtime.provider.complete(uploaded.complete)).resolves.toEqual(first);
        const marker = path.join(root, 'allocations', uploaded.initialized.uploadId, 'completed'); expect(fs.statSync(marker).size).toBe(0);
        const read = await runtime.openRead({ attachmentId, objectKey, signal: signal() }); const chunks: Buffer[] = [];
        for await (const chunk of read.body) chunks.push(Buffer.from(chunk)); expect(Buffer.concat(chunks)).toEqual(PNG);
        expect(await runtime.provider.delete(identity())).toBe('ABSENT');
        expect(await runtime.provider.reconcile(identity())).toBe('ABSENT');
        expect(await runtime.provider.recoverInitialization(init())).toEqual({ status: 'AMBIGUOUS' });
        await expect(runtime.openRead({ attachmentId, objectKey, signal: signal() })).rejects.toThrow('OWNERSHIP_MISMATCH');
        expect(fs.readdirSync(path.join(root, 'allocations', uploaded.initialized.uploadId))).toEqual(['absent', 'completed', 'record.json']);
    });
    it('rejects tampered final bytes and a completed marker whose physical object is absent', async () => {
        const { runtime, root, options } = setup(); const uploaded = await upload(runtime); await runtime.provider.complete(uploaded.complete);
        const target = path.join(root, 'objects', '3'.repeat(64)); const altered = Buffer.from(PNG); altered[20] ^= 1; fs.writeFileSync(target, altered);
        const full = createMobileLocalAttachmentProvider({ ...options, withWriteBudget: async (bytes, operation) => { expect(bytes).toBe(0); return operation(); } });
        await expect(full.provider.complete(uploaded.complete)).rejects.toThrow('multipart completion');
        const marker = path.join(root, 'allocations', uploaded.initialized.uploadId, 'completed'); fs.writeFileSync(marker, '', { mode: 0o600 }); fs.unlinkSync(target);
        expect(await full.provider.recoverInitialization(init())).toEqual({ status: 'AMBIGUOUS' });
        await expect(full.provider.reconcile(identity())).rejects.toThrow('ALLOCATION_AMBIGUOUS');
    });
});
