import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import {
    DeleteObjectCommand,
    GetObjectCommand,
    HeadObjectCommand,
    ListObjectVersionsCommand,
    PutObjectCommand,
    type S3Client,
} from '@aws-sdk/client-s3';

import { MobileMultipartCompletionConflictError } from './mobileAttachmentProviderErrors';
import type { MobileMultipartInitialization, MobileMultipartInitializationInput, MobileMultipartProvider } from './mobileAttachmentService';
import { magic, type MobileLocalObjectReader, type MobileLocalPartInput } from './mobileLocalAttachmentProvider';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX = /^[0-9a-f]{64}$/;
const OBJECT = /^mobile-private\/[0-9a-f]{64}$/;
const RANGE = /^bytes ([0-9]{1,12})-([0-9]{1,12})\/([0-9]{1,12})$/;
const PART_NAME = /^part-[1-9][0-9]*\.bin$/;
const MIME_TYPES = ['image/png', 'image/jpeg', 'application/pdf'];
const MAX_PART_BYTES = 5 * 1024 * 1024;
const TTL_MS = 10 * 60_000;
/** Durable ledger prefix. It never overlaps `mobile-private/<hex>`, the only key shape the service allocates. */
const LEDGER = 'mobile-private-ledger/';
const queues = new Map<string, Promise<unknown>>();

type PersistedRecord = {
    version: 1;
    attachmentId: string;
    allocationId: string;
    objectKey: string;
    uploadId: string;
    mimeType: string;
    byteSize: number;
    partSize: number;
    expiresAt: number;
};
type RecordState = PersistedRecord & { state: 'MULTIPART' | 'OBJECT' | 'ABSENT' };
type Identity = { attachmentId: string; allocationId: string; objectKey: string; signal?: AbortSignal };
type Verified = { byteSize: number; sha256: string; detectedMimeType: string; magicBytesVerified: true };
type Listed = { key: string; versionId?: string; bytes: boolean };

export type MobileS3AttachmentOptions = {
    client: Pick<S3Client, 'send'>;
    bucket: string;
    uploadBaseUrl: string;
    capabilitySecret: string;
    maxFileBytes: number;
    now?: () => Date;
    withWriteBudget?: <T>(additionalBytes: number, operation: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
};

function failure(code: string): never { throw new Error(code); }
function aborted(signal?: AbortSignal): void { if (signal?.aborted) failure('MOBILE_S3_ABORTED'); }
function equal(left: string, right: string): boolean {
    const a = Buffer.from(left); const b = Buffer.from(right);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function hash(bytes: Buffer | string): string { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function uploadId(allocationId: string): string { return hash(`mobile-s3-allocation-v1\0${allocationId}`); }
function assertIdentity(input: Omit<Identity, 'signal'>): void {
    if (!UUID.test(input.attachmentId) || !UUID.test(input.allocationId) || !OBJECT.test(input.objectKey)) failure('MOBILE_S3_IDENTITY_INVALID');
}
function sameIdentity(record: Omit<Identity, 'signal'>, input: Omit<Identity, 'signal'>): boolean {
    return record.attachmentId === input.attachmentId && record.allocationId === input.allocationId && record.objectKey === input.objectKey;
}
function httpStatus(error: unknown): number | undefined {
    return (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode;
}
function missing(error: unknown): boolean {
    const name = (error as { name?: string } | null)?.name;
    return httpStatus(error) === 404 || name === 'NoSuchKey' || name === 'NotFound';
}
function preconditionFailed(error: unknown): boolean {
    const name = (error as { name?: string } | null)?.name;
    return httpStatus(error) === 412 || httpStatus(error) === 409 || name === 'PreconditionFailed' || name === 'ConditionalRequestConflict';
}
function notImplemented(error: unknown): boolean {
    const { name, Code } = (error ?? {}) as { name?: string; Code?: string };
    return httpStatus(error) === 501 || name === 'NotImplemented' || Code === 'NotImplemented';
}

/**
 * Private S3 custody for mobile attachments. The bucket is only ever reached through this process: parts arrive over
 * the capability-signed `/mobile-private/<hex>` route, and no S3 URL or credential is ever handed to a client.
 * Ledger entries (record, owner claim, parts, lock, absent/completed markers) are S3 objects so that no database
 * migration is needed. Create-once semantics use If-None-Match plus a head check; the head check and an in-process
 * queue are the exclusion on stores that ignore the header or reject it as unimplemented (Backblaze B2 answers 501,
 * after which the header is dropped for this instance), so this provider assumes a single backend process.
 */
export function createMobileS3AttachmentProvider(options: MobileS3AttachmentOptions): {
    provider: MobileMultipartProvider;
    authorizePart(input: Omit<MobileLocalPartInput, 'body' | 'signal'>): void;
    receivePart(input: MobileLocalPartInput): Promise<{ etag: string }>;
    openRead: MobileLocalObjectReader;
} {
    const base = new URL(options.uploadBaseUrl);
    if (!options.bucket || base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash
        || Buffer.byteLength(options.capabilitySecret) < 32 || !Number.isSafeInteger(options.maxFileBytes)
        || options.maxFileBytes < 1 || options.maxFileBytes > 10 * 1024 * 1024) failure('MOBILE_S3_CONFIGURATION_INVALID');
    const { client, bucket } = options;
    const now = options.now ?? (() => new Date());
    async function budget<T>(additionalBytes: number, operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
        const guarded = async () => { aborted(signal); return operation(); };
        return options.withWriteBudget ? options.withWriteBudget(additionalBytes, guarded, signal) : guarded();
    }

    // ---- S3 primitives -------------------------------------------------------------------------------------
    let conditionalPut = true; // flips off once the store rejects If-None-Match, e.g. Backblaze B2 answers 501
    const send = client.send.bind(client) as unknown as (command: object, options?: { abortSignal: AbortSignal }) => Promise<Record<string, unknown>>;
    const call = (command: object, signal?: AbortSignal) => send(command, signal ? { abortSignal: signal } : undefined);
    async function head(key: string, signal?: AbortSignal): Promise<{ size: number } | null> {
        try {
            const result = await call(new HeadObjectCommand({ Bucket: bucket, Key: key }), signal);
            const size = result.ContentLength;
            if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) failure('MOBILE_S3_STORAGE_INVALID');
            return { size };
        } catch (error) { if (missing(error)) return null; throw error; }
    }
    async function getBytes(key: string, maxBytes: number, signal?: AbortSignal): Promise<Buffer | null> {
        let result: Record<string, unknown>;
        try { result = await call(new GetObjectCommand({ Bucket: bucket, Key: key }), signal); }
        catch (error) { if (missing(error)) return null; throw error; }
        const body = result.Body as { transformToByteArray?: () => Promise<Uint8Array>; destroy?: () => void } | undefined;
        const length = result.ContentLength;
        if (!body || typeof body.transformToByteArray !== 'function' || typeof length !== 'number' || length > maxBytes) {
            body?.destroy?.(); failure('MOBILE_S3_STORAGE_INVALID');
        }
        const bytes = Buffer.from(await body.transformToByteArray());
        if (bytes.length !== length) failure('MOBILE_S3_STORAGE_INVALID');
        return bytes;
    }
    /** false means the key already existed; nothing was written. */
    async function putOnce(key: string, body: Buffer | string, contentType: string, signal?: AbortSignal): Promise<boolean> {
        if (await head(key, signal)) return false;
        const write = (conditional: boolean) => call(new PutObjectCommand({
            Bucket: bucket, Key: key, Body: typeof body === 'string' ? Buffer.from(body) : body, ContentType: contentType,
            CacheControl: 'private, no-store', ...(conditional ? { IfNoneMatch: '*' } : {}),
        }), signal);
        try {
            if (conditionalPut) {
                try { await write(true); return true; }
                catch (error) { if (!notImplemented(error)) throw error; conditionalPut = false; }
            }
            await write(false);
            return true;
        } catch (error) { if (preconditionFailed(error)) return false; throw error; }
    }
    async function putReplace(key: string, body: Buffer | string, contentType: string, signal?: AbortSignal): Promise<void> {
        await call(new PutObjectCommand({
            Bucket: bucket, Key: key, Body: typeof body === 'string' ? Buffer.from(body) : body, ContentType: contentType,
            CacheControl: 'private, no-store',
        }), signal);
    }
    /** Every version and delete marker whose key starts with `prefix` and passes `keep`; throws on a malformed page. */
    async function listVersions(prefix: string, keep: (key: string) => boolean, signal?: AbortSignal): Promise<Listed[]> {
        const found: Listed[] = []; let keyMarker: string | undefined; let versionIdMarker: string | undefined;
        for (let pages = 0; pages < 100; pages += 1) {
            aborted(signal);
            const page = await call(new ListObjectVersionsCommand({
                Bucket: bucket, Prefix: prefix, KeyMarker: keyMarker, VersionIdMarker: versionIdMarker, MaxKeys: 1000,
            }), signal) as {
                Versions?: Array<{ Key?: string; VersionId?: string }>;
                DeleteMarkers?: Array<{ Key?: string; VersionId?: string }>;
                IsTruncated?: boolean; NextKeyMarker?: string; NextVersionIdMarker?: string;
            };
            for (const [entries, bytes] of [[page.Versions ?? [], true], [page.DeleteMarkers ?? [], false]] as const) {
                for (const entry of entries) {
                    if (typeof entry.Key !== 'string') failure('MOBILE_S3_STORAGE_INVALID');
                    if (entry.Key.startsWith(prefix) && keep(entry.Key)) found.push({ key: entry.Key, versionId: entry.VersionId, bytes });
                }
            }
            if (!page.IsTruncated) return found;
            keyMarker = page.NextKeyMarker; versionIdMarker = page.NextVersionIdMarker;
            if (!keyMarker) failure('MOBILE_S3_STORAGE_INVALID');
        }
        return failure('MOBILE_S3_STORAGE_INVALID');
    }
    /** Removes every version so versioned buckets cannot keep deleted bytes; callers must still prove absence. */
    async function purge(prefix: string, keep: (key: string) => boolean): Promise<void> {
        for (const entry of await listVersions(prefix, keep)) {
            await call(new DeleteObjectCommand({
                Bucket: bucket, Key: entry.key,
                ...(entry.versionId && entry.versionId !== 'null' ? { VersionId: entry.versionId } : {}),
            }));
        }
    }

    // ---- ledger layout -------------------------------------------------------------------------------------
    const ownerKey = (objectKey: string) => `${LEDGER}owner/${objectKey.slice('mobile-private/'.length)}.json`;
    function folder(id: string): string { if (!HEX.test(id)) failure('MOBILE_S3_UPLOAD_INVALID'); return `${LEDGER}${id}/`; }
    const partKey = (id: string, number: number) => `${folder(id)}part-${number}.bin`;
    const isPart = (id: string) => (key: string) => PART_NAME.test(key.slice(folder(id).length));

    async function readOwner(objectKey: string, signal?: AbortSignal): Promise<Identity> {
        const bytes = await getBytes(ownerKey(objectKey), 1024, signal);
        if (!bytes) failure('MOBILE_S3_ALLOCATION_AMBIGUOUS');
        let claim: Identity;
        try { claim = JSON.parse(bytes.toString('utf8')) as Identity; } catch { return failure('MOBILE_S3_ALLOCATION_AMBIGUOUS'); }
        assertIdentity(claim ?? {} as Identity);
        return claim;
    }
    async function record(id: string, signal?: AbortSignal): Promise<RecordState | null> {
        const dir = folder(id);
        const raw = await getBytes(`${dir}record.json`, 4096, signal);
        if (!raw) return null;
        let value: RecordState;
        try { value = JSON.parse(raw.toString('utf8')) as RecordState; } catch { return failure('MOBILE_S3_ALLOCATION_AMBIGUOUS'); }
        assertIdentity(value ?? {} as RecordState);
        if (value.version !== 1 || value.uploadId !== id || uploadId(value.allocationId) !== id
            || !MIME_TYPES.includes(value.mimeType)
            || !Number.isSafeInteger(value.byteSize) || value.byteSize < 1 || value.byteSize > options.maxFileBytes
            || !Number.isSafeInteger(value.partSize) || value.partSize < 1 || value.partSize > MAX_PART_BYTES
            || Math.ceil(value.byteSize / value.partSize) > 10000 || !Number.isSafeInteger(value.expiresAt)) failure('MOBILE_S3_ALLOCATION_AMBIGUOUS');
        if (!sameIdentity(value, await readOwner(value.objectKey, signal))) failure('MOBILE_S3_OWNERSHIP_MISMATCH');
        const [absent, object, completed] = await Promise.all([
            head(`${dir}absent`, signal), head(value.objectKey, signal), head(`${dir}completed`, signal),
        ]);
        if (absent) {
            if (absent.size !== 0) failure('MOBILE_S3_ALLOCATION_AMBIGUOUS');
            value.state = 'ABSENT';
        } else if (object) {
            value.state = 'OBJECT';
        } else {
            // A completion marker without its object means custody was lost outside this provider.
            if (completed) failure('MOBILE_S3_ALLOCATION_AMBIGUOUS');
            value.state = 'MULTIPART';
        }
        return value;
    }
    function validate(input: MobileMultipartInitializationInput): void {
        assertIdentity(input); aborted(input.signal);
        const count = Math.ceil(input.byteSize / input.partSize);
        if (!MIME_TYPES.includes(input.mimeType)
            || !Number.isSafeInteger(input.byteSize) || input.byteSize < 1 || input.byteSize > options.maxFileBytes
            || !Number.isSafeInteger(input.partSize) || input.partSize < 1 || input.partSize > MAX_PART_BYTES
            || count > 10000 || input.parts.length !== count || input.parts.some((part, index) => {
                const start = index * input.partSize; const end = Math.min(input.byteSize, start + input.partSize);
                return part.partNumber !== index + 1 || part.byteStart !== start || part.byteEndExclusive !== end || part.byteLength !== end - start;
            })) failure('MOBILE_S3_MANIFEST_INVALID');
    }
    function capability(objectKey: string, id: string, number: number, expiresAt: number, mimeType: string, range: string): string {
        return crypto.createHmac('sha256', options.capabilitySecret).update([
            'mobile-s3-put-v1', `/${objectKey}`, id, String(number), String(expiresAt), mimeType, range,
        ].join('\0')).digest('base64url');
    }
    const rangeHeader = (start: number, end: number, total: number) => `bytes ${start}-${end - 1}/${total}`;
    function initialized(rec: RecordState): MobileMultipartInitialization {
        return {
            uploadId: rec.uploadId, expiresAt: new Date(rec.expiresAt * 1000),
            parts: Array.from({ length: Math.ceil(rec.byteSize / rec.partSize) }, (_, index) => {
                const number = index + 1; const url = new URL(`/${rec.objectKey}`, base);
                const range = rangeHeader(index * rec.partSize, Math.min(rec.byteSize, number * rec.partSize), rec.byteSize);
                url.searchParams.set('upload', rec.uploadId); url.searchParams.set('part', String(number));
                url.searchParams.set('expires', String(rec.expiresAt));
                url.searchParams.set('cap', capability(rec.objectKey, rec.uploadId, number, rec.expiresAt, rec.mimeType, range));
                return { partNumber: number, url: url.toString(), headers: { 'content-type': rec.mimeType, 'content-range': range } };
            }),
        };
    }
    async function serial<T>(id: string, operation: () => Promise<T> | T): Promise<T> {
        const key = `${bucket}/${id}`; const previous = queues.get(key) ?? Promise.resolve();
        const current = previous.catch(() => undefined).then(operation); queues.set(key, current);
        try { return await current; } finally { if (queues.get(key) === current) queues.delete(key); }
    }
    /** A leftover lock means an earlier operation died mid-flight: fail closed until an operator reconciles. */
    async function locked<T>(id: string, operation: () => Promise<T>): Promise<T> {
        return serial(id, async () => {
            const lock = `${folder(id)}operation.lock`;
            if (!await putOnce(lock, '', 'application/octet-stream')) failure('MOBILE_S3_ALLOCATION_AMBIGUOUS');
            try { return await operation(); }
            finally { await call(new DeleteObjectCommand({ Bucket: bucket, Key: lock })); }
        });
    }
    /** Serialized, locked and re-read: the record seen here is the one the operation may act on. */
    function mutate<T>(id: string, signal: AbortSignal | undefined, operation: (rec: RecordState) => Promise<T>): Promise<T> {
        return locked(id, async () => {
            const rec = await record(id, signal);
            if (!rec) failure('MOBILE_S3_ALLOCATION_AMBIGUOUS');
            return operation(rec);
        });
    }
    async function owned(rec: RecordState, input: Identity): Promise<void> {
        assertIdentity(input); aborted(input.signal);
        if (!sameIdentity(rec, input)) failure('MOBILE_S3_OWNERSHIP_MISMATCH');
        if (!sameIdentity(rec, await readOwner(rec.objectKey, input.signal))) failure('MOBILE_S3_OWNERSHIP_MISMATCH');
    }
    async function physical(rec: RecordState, signal?: AbortSignal): Promise<'ABSENT' | 'MULTIPART' | 'OBJECT'> {
        // Version-level listing: noncurrent versions of a deleted object still count as bytes.
        const objects = await listVersions(rec.objectKey, (key) => key === rec.objectKey, signal);
        if (objects.some((entry) => entry.bytes)) return 'OBJECT';
        const parts = await listVersions(folder(rec.uploadId), isPart(rec.uploadId), signal);
        if (parts.some((entry) => entry.bytes)) return 'MULTIPART';
        return rec.state === 'ABSENT' ? 'ABSENT' : 'MULTIPART';
    }
    async function assertNoObjectCollision(input: Identity): Promise<void> {
        const [object, claim] = await Promise.all([head(input.objectKey, input.signal), head(ownerKey(input.objectKey), input.signal)]);
        if (object || claim) failure('MOBILE_S3_ALLOCATION_AMBIGUOUS');
    }
    async function marker(id: string, name: 'absent' | 'completed', signal?: AbortSignal): Promise<void> {
        const key = `${folder(id)}${name}`;
        if (!await putOnce(key, '', 'application/octet-stream', signal) && (await head(key, signal))?.size !== 0) failure('MOBILE_S3_ALLOCATION_AMBIGUOUS');
    }
    /** Reads and hashes every uploaded part against its ETag; returns assembled bytes only when asked. */
    async function verifyParts(rec: RecordState, parts: Array<{ partNumber: number; etag: string }>, signal: AbortSignal | undefined, assemble: boolean) {
        const count = Math.ceil(rec.byteSize / rec.partSize);
        if (parts.length !== count) throw new MobileMultipartCompletionConflictError();
        const digest = crypto.createHash('sha256'); const chunks: Buffer[] = []; let total = 0; let prefix = Buffer.alloc(0); let suffix = Buffer.alloc(0);
        try {
            for (let index = 0; index < count; index += 1) {
                aborted(signal); const supplied = parts[index];
                if (supplied?.partNumber !== index + 1) throw new MobileMultipartCompletionConflictError();
                const bytes = await getBytes(partKey(rec.uploadId, index + 1), MAX_PART_BYTES, signal);
                if (!bytes) throw new MobileMultipartCompletionConflictError();
                if (bytes.length !== Math.min(rec.partSize, rec.byteSize - index * rec.partSize)
                    || !equal(`"${hash(bytes)}"`, supplied.etag)) { bytes.fill(0); throw new MobileMultipartCompletionConflictError(); }
                digest.update(bytes); total += bytes.length;
                if (prefix.length < 32) prefix = Buffer.concat([prefix, bytes.subarray(0, 32 - prefix.length)]);
                suffix = Buffer.concat([suffix, bytes.subarray(-1024)]).subarray(-1024);
                if (assemble) chunks.push(bytes); else bytes.fill(0);
            }
            aborted(signal); const detectedMimeType = magic(prefix, suffix, total); const sha256 = digest.digest('hex');
            if (total !== rec.byteSize || detectedMimeType !== rec.mimeType) throw new MobileMultipartCompletionConflictError();
            const observed: Verified = { byteSize: total, sha256, detectedMimeType, magicBytesVerified: true };
            return { observed, assembled: assemble ? Buffer.concat(chunks, total) : null };
        } finally { for (const chunk of chunks) chunk.fill(0); prefix.fill(0); suffix.fill(0); }
    }

    // ---- provider ------------------------------------------------------------------------------------------
    const provider: MobileMultipartProvider = {
        async recoverInitialization(input) {
            validate(input); const id = uploadId(input.allocationId);
            try {
                if (await head(`${folder(id)}operation.lock`, input.signal)) return { status: 'AMBIGUOUS' };
                const rec = await record(id, input.signal);
                if (!rec) { await assertNoObjectCollision(input); return { status: 'ABSENT' }; }
                if (!sameIdentity(rec, input) || rec.mimeType !== input.mimeType || rec.byteSize !== input.byteSize || rec.partSize !== input.partSize || rec.state === 'ABSENT') return { status: 'AMBIGUOUS' };
                return await mutate(id, input.signal, async (latest) => {
                    if (latest.state === 'ABSENT') return { status: 'AMBIGUOUS' as const };
                    aborted(input.signal);
                    if (latest.expiresAt * 1000 <= now().getTime()) {
                        return budget(4096, async () => {
                            latest.expiresAt = Math.floor((now().getTime() + TTL_MS) / 1000);
                            await putReplace(`${folder(id)}record.json`, JSON.stringify(persisted(latest)), 'application/json', input.signal);
                            return { status: 'FOUND' as const, initialization: initialized(latest) };
                        }, input.signal);
                    }
                    return { status: 'FOUND' as const, initialization: initialized(latest) };
                });
            } catch { return { status: 'AMBIGUOUS' }; }
        },
        async initialize(input) {
            validate(input); const id = uploadId(input.allocationId);
            return serial(id, async () => {
                const existing = await record(id, input.signal);
                if (existing) {
                    if (!sameIdentity(existing, input) || existing.mimeType !== input.mimeType || existing.byteSize !== input.byteSize
                        || existing.partSize !== input.partSize || existing.state === 'ABSENT'
                        || await head(`${folder(id)}operation.lock`, input.signal) || existing.expiresAt * 1000 <= now().getTime()) failure('MOBILE_S3_ALLOCATION_AMBIGUOUS');
                    return initialized(existing);
                }
                return budget(8192, async () => {
                    await assertNoObjectCollision(input);
                    const rec: PersistedRecord = { version: 1, attachmentId: input.attachmentId, allocationId: input.allocationId,
                        objectKey: input.objectKey, uploadId: id, mimeType: input.mimeType, byteSize: input.byteSize,
                        partSize: input.partSize, expiresAt: Math.floor((now().getTime() + TTL_MS) / 1000) };
                    // Owner claim first: a crash before the record leaves the key claimed and therefore AMBIGUOUS, never reusable.
                    if (!await putOnce(ownerKey(rec.objectKey), JSON.stringify({ attachmentId: rec.attachmentId, allocationId: rec.allocationId, objectKey: rec.objectKey }), 'application/json', input.signal)
                        || !await putOnce(`${folder(id)}record.json`, JSON.stringify(rec), 'application/json', input.signal)) failure('MOBILE_S3_ALLOCATION_AMBIGUOUS');
                    return initialized({ ...rec, state: 'MULTIPART' });
                }, input.signal);
            });
        },
        async complete(input) {
            assertIdentity(input); aborted(input.signal);
            if (input.uploadId !== uploadId(input.allocationId)) failure('MOBILE_S3_OWNERSHIP_MISMATCH');
            return mutate(input.uploadId, input.signal, async (rec) => {
                await owned(rec, input);
                if (rec.state === 'ABSENT') failure('MOBILE_S3_ALLOCATION_AMBIGUOUS');
                if (input.parts.length !== Math.ceil(rec.byteSize / rec.partSize)) throw new MobileMultipartCompletionConflictError();
                if (rec.state === 'OBJECT') {
                    return budget(0, async () => {
                        const { observed } = await verifyParts(rec, input.parts, input.signal, false);
                        const existing = await getBytes(rec.objectKey, options.maxFileBytes, input.signal);
                        try {
                            if (!existing || existing.length !== observed.byteSize || !equal(hash(existing), observed.sha256)
                                || magic(existing.subarray(0, 32), existing.subarray(-1024), existing.length) !== observed.detectedMimeType) throw new MobileMultipartCompletionConflictError();
                        } finally { existing?.fill(0); }
                        aborted(input.signal);
                        await marker(rec.uploadId, 'completed', input.signal);
                        return observed;
                    }, input.signal);
                }
                return budget(rec.byteSize + 4096, async () => {
                    const { observed, assembled } = await verifyParts(rec, input.parts, input.signal, true);
                    try {
                        aborted(input.signal);
                        if (!await putOnce(rec.objectKey, assembled!, rec.mimeType, input.signal)) {
                            const existing = await getBytes(rec.objectKey, options.maxFileBytes, input.signal);
                            try { if (!existing || existing.length !== observed.byteSize || !equal(hash(existing), observed.sha256)) throw new MobileMultipartCompletionConflictError(); }
                            finally { existing?.fill(0); }
                        }
                        // The published object must carry exactly the verified byte count before it counts as custody.
                        if ((await head(rec.objectKey, input.signal))?.size !== observed.byteSize) failure('MOBILE_S3_STORAGE_INVALID');
                        await marker(rec.uploadId, 'completed', input.signal);
                        return observed;
                    } finally { assembled?.fill(0); }
                }, input.signal);
            });
        },
        async abort(input) {
            assertIdentity(input); aborted(input.signal); const id = uploadId(input.allocationId);
            if (input.uploadId && input.uploadId !== id) failure('MOBILE_S3_OWNERSHIP_MISMATCH');
            if (!await record(id, input.signal)) { await assertNoObjectCollision(input); return 'ABSENT'; }
            return mutate(id, input.signal, (rec) => budget(0, async () => {
                await owned(rec, input);
                await purge(folder(id), isPart(id));
                if (await physical(rec, input.signal) !== 'OBJECT') { await marker(id, 'absent', input.signal); rec.state = 'ABSENT'; }
                return physical(rec, input.signal);
            }, input.signal));
        },
        async delete(input) {
            assertIdentity(input); aborted(input.signal); const id = uploadId(input.allocationId);
            if (!await record(id, input.signal)) { await assertNoObjectCollision(input); return 'ABSENT'; }
            return mutate(id, input.signal, (rec) => budget(0, async () => {
                await owned(rec, input);
                // Tombstone before purging: a crash in between still reports OBJECT, never a false ABSENT.
                await marker(id, 'absent', input.signal); rec.state = 'ABSENT';
                await purge(rec.objectKey, (key) => key === rec.objectKey);
                await purge(folder(id), isPart(id));
                return physical(rec, input.signal);
            }, input.signal));
        },
        async reconcile(input) {
            assertIdentity(input); aborted(input.signal); const id = uploadId(input.allocationId);
            if (!await record(id, input.signal)) { await assertNoObjectCollision(input); return 'ABSENT'; }
            return mutate(id, input.signal, async (rec) => { await owned(rec, input); return physical(rec, input.signal); });
        },
    };
    function persisted(rec: RecordState): PersistedRecord {
        return {
            version: rec.version, attachmentId: rec.attachmentId, allocationId: rec.allocationId, objectKey: rec.objectKey,
            uploadId: rec.uploadId, mimeType: rec.mimeType, byteSize: rec.byteSize, partSize: rec.partSize, expiresAt: rec.expiresAt,
        };
    }

    /** Pure, I/O-free capability check: only a holder of the secret can mint a valid (path, upload, part, expiry, type, range). */
    function authorized(input: Omit<MobileLocalPartInput, 'body' | 'signal'>) {
        const keys = [...input.query.keys()];
        if (keys.length !== 4 || new Set(keys).size !== 4 || keys.some((key) => !['upload', 'part', 'expires', 'cap'].includes(key))) failure('MOBILE_S3_CAPABILITY_INVALID');
        const id = input.query.get('upload') ?? ''; const numberText = input.query.get('part') ?? ''; const expiresText = input.query.get('expires') ?? '';
        const range = RANGE.exec(input.headers['content-range'] ?? '');
        const objectKey = input.pathname.slice(1);
        if (!HEX.test(id) || !/^[1-9][0-9]{0,4}$/.test(numberText) || !/^[1-9][0-9]{0,11}$/.test(expiresText) || !range || !OBJECT.test(objectKey)) failure('MOBILE_S3_CAPABILITY_INVALID');
        const number = Number(numberText); const expiresAt = Number(expiresText);
        const start = Number(range[1]); const last = Number(range[2]); const total = Number(range[3]);
        const mimeType = input.headers['content-type'] ?? ''; const byteLength = last - start + 1;
        if (last < start || last >= total || total > options.maxFileBytes || byteLength > MAX_PART_BYTES || !MIME_TYPES.includes(mimeType)
            || expiresAt * 1000 <= now().getTime()
            || !equal(input.query.get('cap') ?? '', capability(objectKey, id, number, expiresAt, mimeType, input.headers['content-range']!))
            || input.headers['content-encoding'] || input.headers['content-length'] !== String(byteLength)
            || input.headers['transfer-encoding']) failure('MOBILE_S3_CAPABILITY_INVALID');
        return { id, number, objectKey, expiresAt, mimeType, start, end: last + 1, total, byteLength };
    }
    function authorizePart(input: Omit<MobileLocalPartInput, 'body' | 'signal'>): void { authorized(input); }
    async function receivePart(input: MobileLocalPartInput): Promise<{ etag: string }> {
        aborted(input.signal);
        const claimed = authorized(input);
        if (!Buffer.isBuffer(input.body) || input.body.length !== claimed.byteLength) failure('MOBILE_S3_CAPABILITY_INVALID');
        const etag = `"${hash(input.body)}"`;
        return mutate(claimed.id, input.signal, async (rec) => {
            // The record is authoritative: the signed claims must equal what was allocated and the upload must still be open.
            const start = (claimed.number - 1) * rec.partSize; const end = Math.min(rec.byteSize, start + rec.partSize);
            if (rec.state !== 'MULTIPART' || claimed.number > Math.ceil(rec.byteSize / rec.partSize)
                || claimed.objectKey !== rec.objectKey || claimed.expiresAt !== rec.expiresAt || claimed.mimeType !== rec.mimeType
                || claimed.start !== start || claimed.end !== end || claimed.total !== rec.byteSize
                || rec.expiresAt * 1000 <= now().getTime()) failure('MOBILE_S3_CAPABILITY_INVALID');
            aborted(input.signal);
            const key = partKey(claimed.id, claimed.number);
            const sameAsStored = async (): Promise<boolean> => {
                const prior = await getBytes(key, MAX_PART_BYTES, input.signal);
                try { return prior !== null && prior.length === input.body.length && equal(`"${hash(prior)}"`, etag); }
                finally { prior?.fill(0); }
            };
            if (await head(key, input.signal)) {
                return budget(0, async () => {
                    if (!await sameAsStored()) throw new MobileMultipartCompletionConflictError();
                    return { etag };
                }, input.signal);
            }
            return budget(input.body.length, async () => {
                if (!await putOnce(key, input.body, rec.mimeType, input.signal) && !await sameAsStored()) throw new MobileMultipartCompletionConflictError();
                return { etag };
            }, input.signal);
        });
    }
    const openRead: MobileLocalObjectReader = async (input) => {
        aborted(input.signal);
        if (!UUID.test(input.attachmentId) || !OBJECT.test(input.objectKey)) failure('MOBILE_S3_IDENTITY_INVALID');
        const claim = await readOwner(input.objectKey, input.signal);
        if (claim.attachmentId !== input.attachmentId || claim.objectKey !== input.objectKey) failure('MOBILE_S3_OWNERSHIP_MISMATCH');
        const matched = await record(uploadId(claim.allocationId), input.signal);
        if (!matched || !sameIdentity(matched, claim) || matched.state !== 'OBJECT'
            || await head(`${folder(matched.uploadId)}operation.lock`, input.signal)) failure('MOBILE_S3_OWNERSHIP_MISMATCH');
        const result = await call(new GetObjectCommand({ Bucket: bucket, Key: matched.objectKey }), input.signal);
        const body = result.Body; const length = result.ContentLength;
        if (!(body instanceof Readable)) failure('MOBILE_S3_STORAGE_INVALID');
        if (length !== matched.byteSize || matched.byteSize > options.maxFileBytes) { body.destroy(); failure('MOBILE_S3_STORAGE_INVALID'); }
        return { body, byteSize: matched.byteSize };
    };
    return { provider, authorizePart, receivePart, openRead };
}
