import crypto from 'node:crypto';
import http from 'node:http';
import { Readable } from 'node:stream';
import express from 'express';
import {
    DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectVersionsCommand, PutObjectCommand,
} from '@aws-sdk/client-s3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getMalwareScannerConfig } from '../config/malwareScanner';
import { mountMobilePrivateUploads } from '../routes/mobilePrivateUploads';
import { createMobileMalwareScanner } from './mobileMalwareScanner';
import { createMobileS3AttachmentProvider, type MobileS3AttachmentOptions } from './mobileS3AttachmentProvider';

vi.mock('./clamAvScannerClient', () => ({
    scanBufferWithClamAv: vi.fn(async () => ({ status: 'CLEAN', signatureDate: new Date() })),
}));

const attachmentId = '11111111-1111-4111-8111-111111111111';
const allocationId = '22222222-2222-4222-8222-222222222222';
const objectKey = `mobile-private/${'3'.repeat(64)}`;
const sha = (value: Buffer | string) => crypto.createHash('sha256').update(value).digest('hex');
const uploadIdOf = (allocation = allocationId) => sha(`mobile-s3-allocation-v1\0${allocation}`);
const ledger = (id: string, name: string) => `mobile-private-ledger/${id}/${name}`;
const ownerKeyOf = `mobile-private-ledger/owner/${'3'.repeat(64)}.json`;
const signal = () => new AbortController().signal;
const identity = () => ({ attachmentId, allocationId, objectKey, signal: signal() });
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf7kAAAAASUVORK5CYII=', 'base64');
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 0xff, 0xd9]);

type Entry = { id: string; body: Buffer | null };
type FakeOptions = { versioned?: boolean; ignoreConditional?: boolean; rejectConditional?: boolean; pageSize?: number };
function s3Error(status: number, name: string): Error {
    return Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });
}
/** In-memory S3 honouring If-None-Match, versioning, delete markers and paginated version listings. */
function fakeS3(options: FakeOptions = {}) {
    const store = new Map<string, Entry[]>(); let counter = 0;
    const hooks: { fail?: (name: string, input: Record<string, unknown>) => Error | undefined; log: string[] } = { log: [] };
    const current = (key: string) => { const last = store.get(key)?.at(-1); return last?.body ? last : undefined; };
    const client = {
        send: vi.fn(async (command: { input: Record<string, unknown> }, requestOptions?: { abortSignal?: AbortSignal }): Promise<Record<string, unknown>> => {
            const input = command.input; const key = input.Key as string; const name = command.constructor.name;
            hooks.log.push(`${name}:${key ?? input.Prefix}`);
            if (requestOptions?.abortSignal?.aborted) throw new Error('aborted');
            const injected = hooks.fail?.(name, input); if (injected) throw injected;
            if (command instanceof PutObjectCommand) {
                if (input.IfNoneMatch !== undefined && options.rejectConditional) throw Object.assign(s3Error(501, 'NotImplemented'), { Code: 'NotImplemented' });
                if (input.IfNoneMatch === '*' && !options.ignoreConditional && current(key)) throw s3Error(412, 'PreconditionFailed');
                const entry = { id: options.versioned ? `v${++counter}` : 'null', body: Buffer.from(input.Body as Buffer) };
                store.set(key, options.versioned ? [...(store.get(key) ?? []), entry] : [entry]);
                return {};
            }
            if (command instanceof DeleteObjectCommand) {
                const versions = store.get(key) ?? [];
                if (input.VersionId) {
                    const remaining = versions.filter((entry) => entry.id !== input.VersionId);
                    if (remaining.length) store.set(key, remaining); else store.delete(key);
                } else if (options.versioned) store.set(key, [...versions, { id: `v${++counter}`, body: null }]);
                else store.delete(key);
                return {};
            }
            if (command instanceof HeadObjectCommand || command instanceof GetObjectCommand) {
                const entry = current(key); if (!entry) throw s3Error(404, command instanceof GetObjectCommand ? 'NoSuchKey' : 'NotFound');
                if (command instanceof HeadObjectCommand) return { ContentLength: entry.body!.length };
                const body = entry.body!;
                return { ContentLength: body.length, Body: Object.assign(Readable.from([body]), { transformToByteArray: async () => new Uint8Array(body) }) };
            }
            if (command instanceof ListObjectVersionsCommand) {
                const flat = [...store.entries()].filter(([k]) => k.startsWith(input.Prefix as string)).sort(([a], [b]) => (a < b ? -1 : 1))
                    .flatMap(([k, entries]) => entries.map((entry) => ({ Key: k, VersionId: entry.id, marker: entry.body === null })));
                const start = input.KeyMarker ? Number(input.KeyMarker) : 0; const size = options.pageSize ?? 1000; const page = flat.slice(start, start + size);
                const truncated = start + size < flat.length;
                return {
                    Versions: page.filter((entry) => !entry.marker).map(({ Key, VersionId }) => ({ Key, VersionId })),
                    DeleteMarkers: page.filter((entry) => entry.marker).map(({ Key, VersionId }) => ({ Key, VersionId })),
                    IsTruncated: truncated, ...(truncated ? { NextKeyMarker: String(start + size), NextVersionIdMarker: 'x' } : {}),
                };
            }
            throw new Error(`unexpected command ${name}`);
        }),
    };
    return {
        client, hooks, store,
        keys: () => [...store.keys()].filter((key) => current(key)).sort(),
        raw: (key: string) => current(key)?.body ?? null,
        put: (key: string, body: Buffer | string) => { store.set(key, [{ id: 'null', body: Buffer.from(body) }]); },
        remove: (key: string) => { store.delete(key); },
    };
}
function setup(fakeOptions: FakeOptions = {}, overrides: Record<string, unknown> = {}) {
    const fake = fakeS3(fakeOptions);
    const options = {
        client: fake.client as unknown as MobileS3AttachmentOptions['client'], bucket: 'private-bucket', uploadBaseUrl: 'https://uploads.example.test/',
        capabilitySecret: 's3-private-test-secret'.repeat(3), maxFileBytes: 10 * 1024 * 1024, ...overrides,
    };
    return { fake, options, runtime: createMobileS3AttachmentProvider(options) };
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
    return { pathname: url.pathname, query: url.searchParams, headers: { ...part.headers, 'content-length': String(body.length) } as Record<string, string | undefined>, body, signal: signal() };
}
type Runtime = ReturnType<typeof createMobileS3AttachmentProvider>;
async function upload(runtime: Runtime, bytes = PNG, mimeType = 'image/png', partSize = 5 * 1024 * 1024) {
    const initialized = await runtime.provider.initialize(init(bytes, mimeType, partSize)); const parts: Array<{ partNumber: number; etag: string }> = [];
    for (let index = 0; index < initialized.parts.length; index += 1) {
        const result = await runtime.receivePart(put(initialized.parts[index], bytes.subarray(index * partSize, Math.min(bytes.length, (index + 1) * partSize))));
        parts.push({ partNumber: index + 1, etag: result.etag });
    }
    return { initialized, complete: { ...identity(), uploadId: initialized.uploadId, parts } };
}
async function readAll(body: Readable): Promise<Buffer> { const chunks: Buffer[] = []; for await (const chunk of body) chunks.push(Buffer.from(chunk)); return Buffer.concat(chunks); }
const servers: http.Server[] = [];
afterEach(() => { for (const server of servers.splice(0)) server.close(); vi.clearAllMocks(); });

describe('normal private S3 multipart custody', () => {
    it('uploads actual PNG, verifies hash/size/magic and exposes a bound real stream after restart', async () => {
        const { runtime, options } = setup(); const uploaded = await upload(runtime, PNG, 'image/png', 17);
        const result = await runtime.provider.complete(uploaded.complete);
        expect(result).toEqual({ byteSize: PNG.length, sha256: sha(PNG), detectedMimeType: 'image/png', magicBytesVerified: true });
        const restarted = createMobileS3AttachmentProvider(options);
        expect(await restarted.provider.reconcile(identity())).toBe('OBJECT');
        const read = await restarted.openRead({ attachmentId, objectKey, signal: signal() });
        expect(read.byteSize).toBe(PNG.length); expect(await readAll(read.body)).toEqual(PNG);
        await expect(restarted.provider.complete(uploaded.complete)).resolves.toEqual(result);
    });
    it('uses exact assembled bytes for a PDF and a JPEG', async () => {
        for (const [body, mime] of [[PDF, 'application/pdf'], [JPEG, 'image/jpeg']] as const) {
            const { runtime } = setup(); const uploaded = await upload(runtime, body, mime);
            await expect(runtime.provider.complete(uploaded.complete)).resolves.toMatchObject({ detectedMimeType: mime, magicBytesVerified: true });
        }
    });
    it('never writes outside the private object key and the private ledger prefix', async () => {
        const { runtime, fake } = setup(); const uploaded = await upload(runtime); await runtime.provider.complete(uploaded.complete);
        expect(fake.keys().every((key) => key === objectKey || key.startsWith('mobile-private-ledger/'))).toBe(true);
        const puts = fake.client.send.mock.calls.filter(([command]) => command instanceof PutObjectCommand).map(([command]) => command.input);
        expect(puts.every((input) => input.ACL === undefined && input.CacheControl === 'private, no-store')).toBe(true);
        expect(fake.raw(objectKey)).toEqual(PNG);
    });
    it('recovers the stable allocation and refreshes expired capabilities without creating another upload', async () => {
        let now = new Date('2026-10-03T00:00:00Z'); const { runtime, options } = setup({}, { now: () => now });
        expect(await runtime.provider.recoverInitialization(init())).toEqual({ status: 'ABSENT' });
        const original = await runtime.provider.initialize(init()); now = new Date('2026-10-03T00:11:00Z');
        await expect(runtime.receivePart(put(original.parts[0]))).rejects.toThrow('CAPABILITY_INVALID');
        const restarted = createMobileS3AttachmentProvider(options); const recovered = await restarted.provider.recoverInitialization(init());
        expect(recovered.status).toBe('FOUND'); if (recovered.status !== 'FOUND') throw new Error('Expected stable allocation');
        expect(recovered.initialization.uploadId).toBe(original.uploadId);
        await expect(runtime.receivePart(put(original.parts[0]))).rejects.toThrow('CAPABILITY_INVALID');
        await expect(runtime.receivePart(put(recovered.initialization.parts[0]))).resolves.toHaveProperty('etag');
        const again = await restarted.provider.recoverInitialization(init());
        expect(again.status).toBe('FOUND');
        await expect(restarted.provider.initialize(init())).resolves.toMatchObject({ uploadId: original.uploadId });
    });
    it('refuses to re-initialize an expired allocation and a changed manifest', async () => {
        let now = new Date('2026-10-03T00:00:00Z'); const { runtime } = setup({}, { now: () => now });
        await runtime.provider.initialize(init());
        await expect(runtime.provider.initialize(init(PNG, 'application/pdf'))).rejects.toThrow('AMBIGUOUS');
        expect(await runtime.provider.recoverInitialization(init(PNG, 'application/pdf'))).toEqual({ status: 'AMBIGUOUS' });
        now = new Date('2026-10-03T00:11:00Z');
        await expect(runtime.provider.initialize(init())).rejects.toThrow('AMBIGUOUS');
    });
    it('serializes concurrent identical PUTs, rejects changed replay and produces the same ETag', async () => {
        const { runtime, options } = setup(); const initialized = await runtime.provider.initialize(init());
        const other = createMobileS3AttachmentProvider(options);
        const results = await Promise.all([runtime.receivePart(put(initialized.parts[0])), other.receivePart(put(initialized.parts[0]))]);
        expect(results[0]).toEqual(results[1]);
        const different = Buffer.from(PNG); different[20] ^= 1;
        await expect(runtime.receivePart(put(initialized.parts[0], different))).rejects.toThrow('multipart completion');
    });
    it.each(['capability', 'range', 'type', 'path', 'size', 'duplicate', 'encoding', 'expires', 'number'])('rejects %s mismatch without persisting bytes', async (change) => {
        const { runtime, fake } = setup(); const allocated = await runtime.provider.initialize(init()); const request = put(allocated.parts[0]);
        if (change === 'capability') request.query.set('cap', 'invalid');
        if (change === 'range') request.headers['content-range'] = `bytes 1-${PNG.length}/${PNG.length}`;
        if (change === 'type') request.headers['content-type'] = 'application/pdf';
        if (change === 'path') request.pathname = `/mobile-private/${'4'.repeat(64)}`;
        if (change === 'size') request.body = PNG.subarray(1);
        if (change === 'duplicate') request.query.append('part', '1');
        if (change === 'encoding') request.headers['content-encoding'] = 'gzip';
        if (change === 'expires') request.query.set('expires', String(Number(request.query.get('expires')) + 1));
        if (change === 'number') request.query.set('part', '2');
        await expect(runtime.receivePart(request)).rejects.toThrow('CAPABILITY_INVALID');
        expect(fake.keys().filter((key) => key.includes('part-'))).toEqual([]);
    });
    it('rejects a validly signed capability whose claims differ from the allocated record', async () => {
        const { runtime, options, fake } = setup(); const forged = createMobileS3AttachmentProvider({ ...options, uploadBaseUrl: 'https://uploads.example.test/' });
        const allocated = await runtime.provider.initialize(init());
        const record = JSON.parse(fake.raw(ledger(allocated.uploadId, 'record.json'))!.toString());
        // Same secret, but the record says the upload is a PDF: a PNG-claiming capability must not be accepted.
        fake.put(ledger(allocated.uploadId, 'record.json'), JSON.stringify({ ...record, mimeType: 'application/pdf' }));
        await expect(forged.receivePart(put(allocated.parts[0]))).rejects.toThrow('CAPABILITY_INVALID');
    });
    it('rejects incorrect ETags, ordering and mismatched magic without publishing an object', async () => {
        const { runtime, fake } = setup(); const uploaded = await upload(runtime);
        await expect(runtime.provider.complete({ ...uploaded.complete, parts: [{ partNumber: 1, etag: 'bad' }] })).rejects.toThrow('multipart completion');
        await expect(runtime.provider.complete({ ...uploaded.complete, parts: [{ partNumber: 2, etag: uploaded.complete.parts[0].etag }] })).rejects.toThrow('multipart completion');
        await expect(runtime.provider.complete({ ...uploaded.complete, parts: [] })).rejects.toThrow('multipart completion');
        expect(fake.raw(objectKey)).toBeNull();
        const other = setup(); const invalid = await upload(other.runtime, PDF, 'image/png');
        await expect(other.runtime.provider.complete(invalid.complete)).rejects.toThrow('multipart completion');
        expect(other.fake.raw(objectKey)).toBeNull();
    });
    it('rejects a missing part even when the caller supplies a plausible ETag', async () => {
        const { runtime, fake } = setup(); const uploaded = await upload(runtime);
        fake.remove(ledger(uploaded.initialized.uploadId, 'part-1.bin'));
        await expect(runtime.provider.complete(uploaded.complete)).rejects.toThrow('multipart completion');
        const second = setup(); const other = await upload(second.runtime, PNG, 'image/png', 17);
        second.fake.put(ledger(other.initialized.uploadId, 'part-1.bin'), Buffer.alloc(17));
        await expect(second.runtime.provider.complete(other.complete)).rejects.toThrow('multipart completion');
    });
    it('rejects truncated PNG/JPEG/PDF magic even when all hashes match', async () => {
        for (const [body, mime] of [[PNG.subarray(0, PNG.length - 12), 'image/png'], [Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg'], [Buffer.from('%PDF-1.7\nno trailer'), 'application/pdf']] as const) {
            const { runtime, fake } = setup(); const uploaded = await upload(runtime, body, mime);
            await expect(runtime.provider.complete(uploaded.complete)).rejects.toThrow('multipart completion');
            expect(fake.raw(objectKey)).toBeNull();
        }
    });
    it('proves physical absence after abort and delete without reallocating the tombstone', async () => {
        const { runtime, fake } = setup(); const uploaded = await upload(runtime);
        await runtime.provider.complete(uploaded.complete);
        expect(await runtime.provider.abort({ ...identity(), uploadId: uploaded.initialized.uploadId })).toBe('OBJECT');
        expect(await runtime.provider.delete(identity())).toBe('ABSENT');
        expect(await runtime.provider.reconcile(identity())).toBe('ABSENT');
        expect(fake.keys()).toEqual([
            ledger(uploaded.initialized.uploadId, 'absent'), ledger(uploaded.initialized.uploadId, 'completed'),
            ledger(uploaded.initialized.uploadId, 'record.json'), ownerKeyOf,
        ].sort());
        expect(await runtime.provider.recoverInitialization(init())).toEqual({ status: 'AMBIGUOUS' });
        await expect(runtime.provider.initialize(init())).rejects.toThrow('AMBIGUOUS');
    });
    it('aborts an incomplete multipart upload by deleting parts and reports ABSENT', async () => {
        const { runtime, fake } = setup(); const uploaded = await upload(runtime);
        expect(await runtime.provider.abort({ ...identity(), uploadId: uploaded.initialized.uploadId })).toBe('ABSENT');
        expect(fake.keys().filter((key) => key.includes('part-'))).toEqual([]);
        expect(await runtime.provider.abort(identity())).toBe('ABSENT');
        await expect(runtime.receivePart(put(uploaded.initialized.parts[0]))).rejects.toThrow('CAPABILITY_INVALID');
        await expect(runtime.provider.complete(uploaded.complete)).rejects.toThrow('AMBIGUOUS');
    });
    it('reports ABSENT for an allocation that never existed and refuses a claimed-but-unrecorded key', async () => {
        const { runtime, fake } = setup();
        for (const method of ['abort', 'delete', 'reconcile'] as const) expect(await runtime.provider[method](identity())).toBe('ABSENT');
        fake.put(objectKey, PNG);
        for (const method of ['abort', 'delete', 'reconcile'] as const) await expect(runtime.provider[method](identity())).rejects.toThrow('AMBIGUOUS');
    });
    it('deletes completed objects and all multipart residue when the service requests DELETE directly', async () => {
        const { runtime, fake } = setup(); const uploaded = await upload(runtime); await runtime.provider.complete(uploaded.complete);
        expect(await runtime.provider.delete(identity())).toBe('ABSENT');
        expect(fake.raw(objectKey)).toBeNull(); expect(fake.keys().filter((key) => key.includes('part-'))).toEqual([]);
        expect(await runtime.provider.reconcile(identity())).toBe('ABSENT');
    });
    it('removes every version of a deleted object in a versioned bucket and paginates the proof of absence', async () => {
        const { runtime, fake } = setup({ versioned: true, pageSize: 1 }); const uploaded = await upload(runtime, PNG, 'image/png', 17);
        await runtime.provider.complete(uploaded.complete);
        fake.store.get(objectKey)!.unshift({ id: 'old', body: PNG }); // a noncurrent version left by an earlier write
        expect(await runtime.provider.delete(identity())).toBe('ABSENT');
        expect([...fake.store.keys()].filter((key) => key === objectKey || key.includes('part-'))).toEqual([]);
        expect(await runtime.provider.reconcile(identity())).toBe('ABSENT');
    });
    it('never reports ABSENT while a noncurrent object version still holds bytes', async () => {
        const { runtime, fake } = setup({ versioned: true }); const uploaded = await upload(runtime); await runtime.provider.complete(uploaded.complete);
        await runtime.provider.delete(identity());
        fake.store.set(objectKey, [{ id: 'ghost', body: PNG }, { id: 'marker', body: null }]);
        expect(await runtime.provider.reconcile(identity())).toBe('OBJECT');
        fake.hooks.fail = (name, input) => (name === 'DeleteObjectCommand' && input.Key === objectKey ? s3Error(403, 'AccessDenied') : undefined);
        await expect(runtime.provider.delete(identity())).rejects.toThrow('AccessDenied');
        expect(await runtime.provider.reconcile(identity())).toBe('OBJECT');
    });
    it('deleting after a crash between tombstone and purge still reports OBJECT, never a false ABSENT', async () => {
        const { runtime, fake } = setup(); const uploaded = await upload(runtime); await runtime.provider.complete(uploaded.complete);
        fake.put(ledger(uploaded.initialized.uploadId, 'absent'), '');
        expect(await runtime.provider.reconcile(identity())).toBe('OBJECT');
        expect(await runtime.provider.delete(identity())).toBe('ABSENT');
    });
    it('recovers a verified object published before the completion marker was written', async () => {
        const { runtime, fake, options } = setup(); const uploaded = await upload(runtime); const first = await runtime.provider.complete(uploaded.complete);
        fake.remove(ledger(uploaded.initialized.uploadId, 'completed'));
        const restarted = createMobileS3AttachmentProvider(options);
        expect(await restarted.provider.reconcile(identity())).toBe('OBJECT');
        await expect(restarted.provider.complete(uploaded.complete)).resolves.toEqual(first);
        expect(fake.raw(ledger(uploaded.initialized.uploadId, 'completed'))?.length).toBe(0);
    });
    it('accepts an already-published identical object when the store ignores If-None-Match', async () => {
        const { runtime, fake } = setup({ ignoreConditional: true }); const uploaded = await upload(runtime);
        fake.put(objectKey, PNG);
        await expect(runtime.provider.complete(uploaded.complete)).resolves.toMatchObject({ byteSize: PNG.length });
        const other = setup({ ignoreConditional: true }); const second = await upload(other.runtime);
        const altered = Buffer.from(PNG); altered[20] ^= 1; other.fake.put(objectKey, altered);
        await expect(other.runtime.provider.complete(second.complete)).rejects.toThrow();
    });
    it('keeps create-once exclusion through the head check when the store ignores If-None-Match', async () => {
        const { runtime, fake } = setup({ ignoreConditional: true });
        await runtime.provider.initialize(init());
        const other = { ...init(), allocationId: '55555555-5555-4555-8555-555555555555' };
        await expect(runtime.provider.initialize(other)).rejects.toThrow('AMBIGUOUS');
        expect(fake.keys().filter((key) => key.endsWith('record.json')).length).toBe(1);
    });
    it('retries a put without If-None-Match once the store answers NotImplemented, then stops sending the header', async () => {
        const { runtime, fake } = setup({ rejectConditional: true });
        const puts = () => fake.client.send.mock.calls.map(([command]) => command as { input: Record<string, unknown> })
            .filter((command) => command instanceof PutObjectCommand).map((command) => command.input);
        const uploaded = await upload(runtime);
        await expect(runtime.provider.complete(uploaded.complete)).resolves.toMatchObject({ byteSize: PNG.length });
        expect(fake.raw(objectKey)?.equals(PNG)).toBe(true);
        const sent = puts();
        expect(sent.filter((input) => input.IfNoneMatch !== undefined)).toHaveLength(1); // only the first, rejected attempt
        expect(sent[0]).toMatchObject({ Key: ownerKeyOf, IfNoneMatch: '*' });
        expect(sent[1]).toMatchObject({ Key: ownerKeyOf }); expect(sent[1]).not.toHaveProperty('IfNoneMatch');
        // The head check is still the create-once exclusion on such a store.
        const other = { ...init(), allocationId: '55555555-5555-4555-8555-555555555555' };
        await expect(runtime.provider.initialize(other)).rejects.toThrow('AMBIGUOUS');
    });
    it('propagates a NotImplemented answer to the unconditional retry and every other put error without retrying', async () => {
        const { runtime, fake } = setup({ rejectConditional: true });
        fake.hooks.fail = (name, input) => (name === 'PutObjectCommand' && input.IfNoneMatch === undefined ? s3Error(501, 'NotImplemented') : undefined);
        await expect(runtime.provider.initialize(init())).rejects.toThrow('NotImplemented');
        const broken = setup();
        broken.fake.hooks.fail = (name) => (name === 'PutObjectCommand' ? s3Error(500, 'InternalError') : undefined);
        await expect(broken.runtime.provider.initialize(init())).rejects.toThrow('InternalError');
        expect(broken.fake.hooks.log.filter((entry) => entry.startsWith('PutObjectCommand'))).toHaveLength(1);
    });
    it('treats a precondition failure on a part write as a replay and compares bytes', async () => {
        const { runtime, fake } = setup(); const initialized = await runtime.provider.initialize(init());
        // Another writer lands between the head check and the conditional put.
        let raced = false;
        fake.hooks.fail = (name, input) => {
            if (!raced && name === 'PutObjectCommand' && String(input.Key).includes('part-')) {
                raced = true; fake.put(String(input.Key), PNG);
                return s3Error(412, 'PreconditionFailed');
            }
            return undefined;
        };
        await expect(runtime.receivePart(put(initialized.parts[0]))).resolves.toHaveProperty('etag');
        raced = false; fake.remove(ledger(initialized.uploadId, 'part-1.bin'));
        const altered = Buffer.from(PNG); altered[20] ^= 1;
        fake.hooks.fail = (name, input) => {
            if (name === 'PutObjectCommand' && String(input.Key).includes('part-')) { fake.put(String(input.Key), altered); return s3Error(409, 'ConditionalRequestConflict'); }
            return undefined;
        };
        await expect(runtime.receivePart(put(initialized.parts[0]))).rejects.toThrow('multipart completion');
    });
    it('fails closed on a stale lock and on an interrupted creation that left only the owner claim', async () => {
        const { runtime, fake } = setup(); const initialized = await runtime.provider.initialize(init());
        fake.put(ledger(initialized.uploadId, 'operation.lock'), 'stale');
        expect(await runtime.provider.recoverInitialization(init())).toEqual({ status: 'AMBIGUOUS' });
        await expect(runtime.provider.reconcile(identity())).rejects.toThrow('AMBIGUOUS');
        await expect(runtime.provider.initialize(init())).rejects.toThrow('AMBIGUOUS');
        await expect(runtime.receivePart(put(initialized.parts[0]))).rejects.toThrow('AMBIGUOUS');
        fake.remove(ledger(initialized.uploadId, 'operation.lock')); fake.remove(ledger(initialized.uploadId, 'record.json'));
        expect(await runtime.provider.recoverInitialization(init())).toEqual({ status: 'AMBIGUOUS' });
        await expect(runtime.provider.initialize(init())).rejects.toThrow('AMBIGUOUS');
    });
    it('fails closed when the owner claim is lost or the record is corrupt or inconsistent', async () => {
        for (const corrupt of ['claim-missing', 'claim-garbage', 'claim-other', 'record-garbage', 'record-null', 'record-field', 'record-id', 'absent-size', 'completed-lost']) {
            const { runtime, fake } = setup(); const uploaded = await upload(runtime); await runtime.provider.complete(uploaded.complete);
            const recordKey = ledger(uploaded.initialized.uploadId, 'record.json'); const record = JSON.parse(fake.raw(recordKey)!.toString());
            if (corrupt === 'claim-missing') fake.remove(ownerKeyOf);
            if (corrupt === 'claim-garbage') fake.put(ownerKeyOf, 'not json');
            if (corrupt === 'claim-other') fake.put(ownerKeyOf, JSON.stringify({ attachmentId: '44444444-4444-4444-8444-444444444444', allocationId, objectKey }));
            if (corrupt === 'record-garbage') fake.put(recordKey, '{');
            if (corrupt === 'record-null') fake.put(recordKey, 'null');
            if (corrupt === 'record-field') fake.put(recordKey, JSON.stringify({ ...record, byteSize: 0 }));
            if (corrupt === 'record-id') fake.put(recordKey, JSON.stringify({ ...record, uploadId: 'f'.repeat(64) }));
            if (corrupt === 'absent-size') fake.put(ledger(uploaded.initialized.uploadId, 'absent'), 'x');
            if (corrupt === 'completed-lost') fake.remove(objectKey);
            await expect(runtime.provider.reconcile(identity())).rejects.toThrow();
            expect(await runtime.provider.recoverInitialization(init())).toEqual({ status: 'AMBIGUOUS' });
            if (corrupt.startsWith('claim') || corrupt.startsWith('record')) await expect(runtime.openRead({ attachmentId, objectKey, signal: signal() })).rejects.toThrow();
        }
    });
    it('rejects wrong ownership in completion, cleanup and scanner read', async () => {
        const { runtime } = setup(); const uploaded = await upload(runtime); await runtime.provider.complete(uploaded.complete);
        const other = '44444444-4444-4444-8444-444444444444';
        await expect(runtime.provider.complete({ ...uploaded.complete, attachmentId: other })).rejects.toThrow('OWNERSHIP_MISMATCH');
        await expect(runtime.provider.complete({ ...uploaded.complete, uploadId: 'f'.repeat(64) })).rejects.toThrow('OWNERSHIP_MISMATCH');
        await expect(runtime.provider.abort({ ...identity(), attachmentId: other })).rejects.toThrow('OWNERSHIP_MISMATCH');
        await expect(runtime.provider.abort({ ...identity(), uploadId: 'f'.repeat(64) })).rejects.toThrow('OWNERSHIP_MISMATCH');
        await expect(runtime.provider.delete({ ...identity(), attachmentId: other })).rejects.toThrow('OWNERSHIP_MISMATCH');
        await expect(runtime.provider.reconcile({ ...identity(), attachmentId: other })).rejects.toThrow('OWNERSHIP_MISMATCH');
        await expect(runtime.openRead({ attachmentId: other, objectKey, signal: signal() })).rejects.toThrow('OWNERSHIP_MISMATCH');
    });
    it('rejects malformed identities and object keys before touching S3', async () => {
        const { runtime, fake } = setup();
        for (const bad of [{ attachmentId: 'x' }, { allocationId: 'x' }, { objectKey: 'mobile-private/../etc' }, { objectKey: `other/${'3'.repeat(64)}` }]) {
            await expect(runtime.provider.reconcile({ ...identity(), ...bad })).rejects.toThrow('IDENTITY_INVALID');
            await expect(runtime.provider.initialize({ ...init(), ...bad })).rejects.toThrow('IDENTITY_INVALID');
        }
        await expect(runtime.openRead({ attachmentId: 'x', objectKey, signal: signal() })).rejects.toThrow('IDENTITY_INVALID');
        expect(fake.client.send).not.toHaveBeenCalled();
    });
    it('rejects a second allocation attempting to claim the same private object key', async () => {
        const { runtime } = setup(); await runtime.provider.initialize(init());
        const other = { ...init(), allocationId: '55555555-5555-4555-8555-555555555555' };
        expect(await runtime.provider.recoverInitialization(other)).toEqual({ status: 'AMBIGUOUS' });
        await expect(runtime.provider.initialize(other)).rejects.toThrow('AMBIGUOUS');
    });
    it('gates scanner reads: nothing is readable before completion, while locked, or after deletion', async () => {
        const { runtime, fake } = setup(); const uploaded = await upload(runtime);
        await expect(runtime.openRead({ attachmentId, objectKey, signal: signal() })).rejects.toThrow('OWNERSHIP_MISMATCH');
        await runtime.provider.complete(uploaded.complete);
        fake.put(ledger(uploaded.initialized.uploadId, 'operation.lock'), '');
        await expect(runtime.openRead({ attachmentId, objectKey, signal: signal() })).rejects.toThrow('OWNERSHIP_MISMATCH');
        fake.remove(ledger(uploaded.initialized.uploadId, 'operation.lock'));
        await expect(runtime.openRead({ attachmentId, objectKey, signal: signal() })).resolves.toHaveProperty('byteSize', PNG.length);
        await runtime.provider.delete(identity());
        await expect(runtime.openRead({ attachmentId, objectKey, signal: signal() })).rejects.toThrow('OWNERSHIP_MISMATCH');
    });
    it('rejects reads whose stored byte size or body shape differ from the verified allocation', async () => {
        const { runtime, fake } = setup(); const uploaded = await upload(runtime); await runtime.provider.complete(uploaded.complete);
        const original = fake.client.send.getMockImplementation()!;
        fake.client.send.mockImplementation(async (command, requestOptions) => {
            const result = await original(command, requestOptions) as { ContentLength?: number; Body?: Readable };
            if (command instanceof GetObjectCommand && command.input.Key === objectKey) return { ...result, ContentLength: PNG.length + 1 };
            return result;
        });
        await expect(runtime.openRead({ attachmentId, objectKey, signal: signal() })).rejects.toThrow('STORAGE_INVALID');
        fake.client.send.mockImplementation(async (command, requestOptions) => {
            const result = await original(command, requestOptions);
            if (command instanceof GetObjectCommand && command.input.Key === objectKey) return { ...result, Body: { not: 'a stream' } };
            return result;
        });
        await expect(runtime.openRead({ attachmentId, objectKey, signal: signal() })).rejects.toThrow('STORAGE_INVALID');
        fake.client.send.mockImplementation(original);
        const controller = new AbortController(); controller.abort();
        await expect(runtime.openRead({ attachmentId, objectKey, signal: controller.signal })).rejects.toThrow('ABORTED');
    });
    it('rejects tampered final bytes at completion replay and a lost object behind a completion marker', async () => {
        const { runtime, fake } = setup(); const uploaded = await upload(runtime); await runtime.provider.complete(uploaded.complete);
        const altered = Buffer.from(PNG); altered[20] ^= 1; fake.put(objectKey, altered);
        await expect(runtime.provider.complete(uploaded.complete)).rejects.toThrow('multipart completion');
        fake.put(objectKey, Buffer.from('short'));
        await expect(runtime.provider.complete(uploaded.complete)).rejects.toThrow('multipart completion');
        fake.remove(objectKey);
        expect(await runtime.provider.recoverInitialization(init())).toEqual({ status: 'AMBIGUOUS' });
        await expect(runtime.provider.reconcile(identity())).rejects.toThrow('ALLOCATION_AMBIGUOUS');
    });
    it('fails closed if the published object size cannot be verified after the write', async () => {
        const { runtime, fake } = setup(); const uploaded = await upload(runtime);
        const original = fake.client.send.getMockImplementation()!;
        fake.client.send.mockImplementation(async (command, requestOptions) => {
            const result = await original(command, requestOptions) as { ContentLength?: number };
            if (command instanceof HeadObjectCommand && command.input.Key === objectKey && fake.raw(objectKey)) return { ContentLength: 1 };
            return result;
        });
        await expect(runtime.provider.complete(uploaded.complete)).rejects.toThrow('STORAGE_INVALID');
    });
    it('cancels without writes and rejects oversized or noncanonical allocation manifests', async () => {
        const { runtime, fake } = setup(); const controller = new AbortController(); controller.abort();
        await expect(runtime.provider.initialize({ ...init(), signal: controller.signal })).rejects.toThrow('ABORTED');
        await expect(runtime.provider.initialize({ ...init(), byteSize: 10 * 1024 * 1024 + 1 })).rejects.toThrow('MANIFEST_INVALID');
        await expect(runtime.provider.initialize({ ...init(), parts: [{ partNumber: 1, byteStart: 1, byteEndExclusive: PNG.length + 1, byteLength: PNG.length }] })).rejects.toThrow('MANIFEST_INVALID');
        await expect(runtime.provider.initialize({ ...init(), mimeType: 'text/html' })).rejects.toThrow('MANIFEST_INVALID');
        await expect(runtime.provider.initialize({ ...init(), partSize: 5 * 1024 * 1024 + 1 })).rejects.toThrow('MANIFEST_INVALID');
        expect(fake.client.send).not.toHaveBeenCalled();
    });
    it('rejects invalid provider configuration', () => {
        const { options } = setup();
        for (const change of [{ bucket: '' }, { uploadBaseUrl: 'http://uploads.example.test/' }, { uploadBaseUrl: 'https://u:p@uploads.example.test/' },
            { uploadBaseUrl: 'https://uploads.example.test/x' }, { capabilitySecret: 'short' }, { maxFileBytes: 0 }, { maxFileBytes: 11 * 1024 * 1024 }]) {
            expect(() => createMobileS3AttachmentProvider({ ...options, ...change })).toThrow('CONFIGURATION_INVALID');
        }
    });
    it('wraps all allocating stages in the shared budget with exact peak reservations', async () => {
        const estimates: number[] = []; let active = false;
        const { runtime } = setup({}, { withWriteBudget: async (bytes: number, operation: () => Promise<unknown>) => {
            expect(active).toBe(false); active = true; estimates.push(bytes);
            try { return await operation(); } finally { active = false; }
        } });
        const uploaded = await upload(runtime); await runtime.provider.complete(uploaded.complete); await runtime.provider.delete(identity());
        expect(estimates).toEqual([8192, PNG.length, PNG.length + 4096, 0]);
    });
    it('does not allocate custody after budget rejection and rechecks cancellation after budget waiting', async () => {
        const denied = setup({}, { withWriteBudget: async () => { throw new Error('BUDGET_FULL'); } });
        await expect(denied.runtime.provider.initialize(init())).rejects.toThrow('BUDGET_FULL');
        expect(denied.fake.keys()).toEqual([]);
        const controller = new AbortController();
        const canceled = setup({}, { withWriteBudget: async (_bytes: number, operation: () => Promise<unknown>) => { controller.abort(); return operation(); } });
        await expect(canceled.runtime.provider.initialize({ ...init(), signal: controller.signal })).rejects.toThrow('ABORTED');
        expect(canceled.fake.keys()).toEqual([]);
    });
    it('returns the same stable initialization for concurrent direct calls', async () => {
        const { runtime, options } = setup(); const other = createMobileS3AttachmentProvider(options);
        const both = await Promise.all([runtime.provider.initialize(init()), other.provider.initialize(init())]);
        expect(both[0]).toEqual(both[1]);
    });
    it('enforces the 5 MiB plus one byte boundary and hashes both persisted parts', async () => {
        const { runtime } = setup(); const bytes = Buffer.alloc(5 * 1024 * 1024 + 1, 0x20);
        bytes.write('%PDF-1.7\n', 0, 'ascii'); bytes.write('%%EOF\n', bytes.length - 6, 'ascii');
        const uploaded = await upload(runtime, bytes, 'application/pdf');
        expect(uploaded.initialized.parts.map((part) => part.headers?.['content-range'])).toEqual([
            `bytes 0-5242879/${bytes.length}`, `bytes 5242880-5242880/${bytes.length}`,
        ]);
        await expect(runtime.provider.complete(uploaded.complete)).resolves.toMatchObject({ byteSize: bytes.length, sha256: sha(bytes) });
    });
    it('authorizes the exact declared length without any S3 access and revalidates expiry at receive', async () => {
        let now = new Date('2026-10-03T00:00:00Z'); const { runtime, fake } = setup({}, { now: () => now });
        const allocated = await runtime.provider.initialize(init()); const request = put(allocated.parts[0]); fake.client.send.mockClear();
        expect(() => runtime.authorizePart(request)).not.toThrow();
        for (const invalid of [undefined, '0', '068', String(PNG.length + 1)]) {
            expect(() => runtime.authorizePart({ ...request, headers: { ...request.headers, 'content-length': invalid } })).toThrow('CAPABILITY_INVALID');
        }
        expect(() => runtime.authorizePart({ ...request, headers: { ...request.headers, 'transfer-encoding': 'chunked' } })).toThrow('CAPABILITY_INVALID');
        expect(() => runtime.authorizePart({ ...request, headers: { ...request.headers, 'content-range': 'bytes 0-x/1' } })).toThrow('CAPABILITY_INVALID');
        expect(() => runtime.authorizePart({ ...request, headers: { ...request.headers, 'content-range': undefined } })).toThrow('CAPABILITY_INVALID');
        expect(() => runtime.authorizePart({ ...request, pathname: '/mobile-private/short' })).toThrow('CAPABILITY_INVALID');
        expect(() => runtime.authorizePart({ ...request, query: new URLSearchParams('upload=x&part=1&expires=1&cap=y') })).toThrow('CAPABILITY_INVALID');
        expect(() => runtime.authorizePart({ ...request, query: new URLSearchParams('upload=x&part=1&expires=1&other=y') })).toThrow('CAPABILITY_INVALID');
        expect(fake.client.send).not.toHaveBeenCalled();
        now = new Date('2026-10-03T00:11:00Z');
        expect(() => runtime.authorizePart(request)).toThrow('CAPABILITY_INVALID');
        await expect(runtime.receivePart(request)).rejects.toThrow('CAPABILITY_INVALID');
        const aborted = new AbortController(); aborted.abort();
        await expect(runtime.receivePart({ ...request, signal: aborted.signal })).rejects.toThrow('ABORTED');
    });
    it('rejects a body that is not a buffer of the signed length without persisting it', async () => {
        const { runtime, fake } = setup(); const allocated = await runtime.provider.initialize(init()); const request = put(allocated.parts[0]);
        await expect(runtime.receivePart({ ...request, body: 'text' as unknown as Buffer })).rejects.toThrow('CAPABILITY_INVALID');
        expect(fake.keys().filter((key) => key.includes('part-'))).toEqual([]);
    });
    it('replays identical parts and finalized completion with zero growth when the shared budget is full', async () => {
        let full = false; const estimates: number[] = [];
        const { runtime, fake } = setup({}, { withWriteBudget: async (bytes: number, operation: () => Promise<unknown>) => {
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
        expect(fake.keys().filter((key) => key.includes('part-'))).toEqual([ledger(uploaded.initialized.uploadId, 'part-1.bin')]);
        expect(await runtime.provider.delete(identity())).toBe('ABSENT');
    });
    it('fails closed on S3 errors instead of treating them as absence', async () => {
        const { runtime, fake } = setup(); await runtime.provider.initialize(init());
        fake.hooks.fail = (name) => (name === 'HeadObjectCommand' ? s3Error(403, 'Forbidden') : undefined);
        expect(await runtime.provider.recoverInitialization(init())).toEqual({ status: 'AMBIGUOUS' });
        await expect(runtime.provider.reconcile(identity())).rejects.toThrow('Forbidden');
        fake.hooks.fail = (name) => (name === 'GetObjectCommand' ? s3Error(500, 'InternalError') : undefined);
        await expect(runtime.provider.reconcile(identity())).rejects.toThrow('InternalError');
        fake.hooks.fail = (name) => (name === 'PutObjectCommand' ? s3Error(503, 'SlowDown') : undefined);
        await expect(runtime.provider.initialize({ ...init(), allocationId: '55555555-5555-4555-8555-555555555555', objectKey: `mobile-private/${'6'.repeat(64)}` })).rejects.toThrow('SlowDown');
        fake.hooks.fail = (name) => (name === 'HeadObjectCommand' ? Object.assign(new Error('weird'), { $metadata: {} }) : undefined);
        await expect(runtime.provider.reconcile(identity())).rejects.toThrow('weird');
    });
    it('fails closed on malformed S3 responses', async () => {
        const { runtime, fake } = setup(); const uploaded = await upload(runtime);
        const original = fake.client.send.getMockImplementation()!;
        const override = (match: (command: unknown) => boolean, value: unknown) => fake.client.send.mockImplementation(async (command, requestOptions) => (
            match(command) ? value as never : original(command, requestOptions)));
        override((command) => command instanceof HeadObjectCommand, { ContentLength: -1 });
        await expect(runtime.provider.reconcile(identity())).rejects.toThrow('STORAGE_INVALID');
        override((command) => command instanceof GetObjectCommand, { ContentLength: 2, Body: undefined });
        await expect(runtime.provider.reconcile(identity())).rejects.toThrow('STORAGE_INVALID');
        const destroy = vi.fn();
        override((command) => command instanceof GetObjectCommand, { ContentLength: 10_000_000, Body: { transformToByteArray: async () => new Uint8Array(1), destroy } });
        await expect(runtime.provider.reconcile(identity())).rejects.toThrow('STORAGE_INVALID');
        expect(destroy).toHaveBeenCalled();
        override((command) => command instanceof GetObjectCommand, { ContentLength: 5, Body: { transformToByteArray: async () => new Uint8Array(1) } });
        await expect(runtime.provider.reconcile(identity())).rejects.toThrow('STORAGE_INVALID');
        override((command) => command instanceof ListObjectVersionsCommand, { Versions: [{ VersionId: 'x' }] });
        await expect(runtime.provider.delete(identity())).rejects.toThrow('STORAGE_INVALID');
        override((command) => command instanceof ListObjectVersionsCommand, { IsTruncated: true });
        await expect(runtime.provider.delete(identity())).rejects.toThrow('STORAGE_INVALID');
        override((command) => command instanceof ListObjectVersionsCommand, { IsTruncated: true, NextKeyMarker: 'k', NextVersionIdMarker: 'v' });
        await expect(runtime.provider.delete(identity())).rejects.toThrow('STORAGE_INVALID');
        fake.client.send.mockImplementation(original);
        expect(uploaded.initialized.uploadId).toBe(uploadIdOf());
    });
    it('serves the unchanged signed PUT route end to end and keeps the scan gate fail-closed', async () => {
        const { runtime } = setup(); const initialized = await runtime.provider.initialize(init());
        const app = express();
        mountMobilePrivateUploads(app, { ...runtime, scanner: { scan: async () => 'UNAVAILABLE' }, allowedUploadHosts: ['uploads.example.test'] });
        const server = app.listen(0, '127.0.0.1'); servers.push(server); await new Promise<void>((resolve) => server.once('listening', resolve));
        const address = server.address(); if (!address || typeof address === 'string') throw new Error('listen failed');
        const part = initialized.parts[0]; const url = new URL(part.url);
        const send = (search: string) => fetch(`http://127.0.0.1:${address.port}${url.pathname}${search}`, { method: 'PUT', headers: part.headers, body: PNG });
        const bad = await send(url.search.replace(/cap=[^&]+/, 'cap=forged')); expect(bad.status).toBe(403);
        const good = await send(url.search); expect(good.status).toBe(200);
        const etag = good.headers.get('etag')!; expect(etag).toBe(`"${sha(PNG)}"`);
        await runtime.provider.complete({ ...identity(), uploadId: initialized.uploadId, parts: [{ partNumber: 1, etag }] });
        const scanner = createMobileMalwareScanner({ reader: { openRead: runtime.openRead }, config: getMalwareScannerConfig({ CLAMAV_HOST: 'scanner.internal' }) });
        const receipt = { attachmentId, objectKey, signal: signal() };
        expect(await scanner.scan({ ...receipt, sha256: sha(PNG) })).toBe('CLEAN');
        expect(await scanner.scan({ ...receipt, sha256: sha(Buffer.from('different bytes')) })).toBe('UNAVAILABLE');
        expect(await scanner.scan({ ...receipt, attachmentId: '44444444-4444-4444-8444-444444444444', sha256: sha(PNG) })).toBe('UNAVAILABLE');
        await runtime.provider.delete(identity());
        expect(await scanner.scan({ ...receipt, sha256: sha(PNG) })).toBe('UNAVAILABLE');
    });
});
