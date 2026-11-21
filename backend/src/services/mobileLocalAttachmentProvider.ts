import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';

import { MobileMultipartCompletionConflictError } from './mobileAttachmentProviderErrors';
import type { MobileMultipartInitialization, MobileMultipartInitializationInput, MobileMultipartProvider } from './mobileAttachmentService';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX = /^[0-9a-f]{64}$/;
const OBJECT = /^mobile-private\/[0-9a-f]{64}$/;
const MAX_PART_BYTES = 5 * 1024 * 1024;
const TTL_MS = 10 * 60_000;
const queues = new Map<string, Promise<unknown>>();

type RecordState = {
    version: 1;
    attachmentId: string;
    allocationId: string;
    objectKey: string;
    uploadId: string;
    mimeType: string;
    byteSize: number;
    partSize: number;
    expiresAt: number;
    state: 'MULTIPART' | 'OBJECT' | 'ABSENT';
};
type Identity = { attachmentId: string; allocationId: string; objectKey: string; signal?: AbortSignal };
export type MobileLocalObjectReader = (input: {
    attachmentId: string; objectKey: string; signal: AbortSignal;
}) => Promise<{ body: Readable; byteSize: number }>;
export type MobileLocalPartInput = {
    pathname: string;
    query: URLSearchParams;
    headers: Record<string, string | undefined>;
    body: Buffer;
    signal?: AbortSignal;
};
export type MobileLocalAttachmentOptions = {
    storageRoot: string;
    uploadBaseUrl: string;
    capabilitySecret: string;
    maxFileBytes: number;
    now?: () => Date;
    withWriteBudget?: <T>(additionalBytes: number, operation: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
};

function failure(code: string): never { throw new Error(code); }
function aborted(signal?: AbortSignal): void { if (signal?.aborted) failure('MOBILE_LOCAL_ABORTED'); }
function missing(error: unknown): boolean { return (error as NodeJS.ErrnoException).code === 'ENOENT'; }
function equal(left: string, right: string): boolean {
    const a = Buffer.from(left); const b = Buffer.from(right);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function hash(bytes: Buffer | string): string { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function uploadId(allocationId: string): string { return hash(`mobile-local-allocation-v1\0${allocationId}`); }
function assertIdentity(input: Omit<Identity, 'signal'>): void {
    if (!UUID.test(input.attachmentId) || !UUID.test(input.allocationId) || !OBJECT.test(input.objectKey)) failure('MOBILE_LOCAL_IDENTITY_INVALID');
}
function assertOwned(stat: fs.Stats, mode: number, directory: boolean): void {
    if ((directory ? !stat.isDirectory() : !stat.isFile()) || stat.isSymbolicLink()
        || (!directory && stat.nlink !== 1) || (stat.mode & 0o777) !== mode || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) {
        failure('MOBILE_LOCAL_STORAGE_UNSAFE');
    }
}
function syncDirectory(directory: string): void {
    const fd = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try { assertOwned(fs.fstatSync(fd), 0o700, true); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function readPrivate(file: string, maxBytes: number): Buffer {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
        const stat = fs.fstatSync(fd); assertOwned(stat, 0o600, false);
        if (stat.size > maxBytes) failure('MOBILE_LOCAL_STORAGE_INVALID');
        const bytes = fs.readFileSync(fd);
        if (bytes.byteLength !== stat.size) failure('MOBILE_LOCAL_STORAGE_INVALID');
        return bytes;
    } finally { fs.closeSync(fd); }
}
function writePrivate(file: string, bytes: Buffer | string): void {
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function replaceRecord(directory: string, record: RecordState): void {
    const temporary = path.join(directory, `.record-${crypto.randomBytes(16).toString('hex')}`);
    writePrivate(temporary, JSON.stringify(record));
    try { fs.renameSync(temporary, path.join(directory, 'record.json')); syncDirectory(directory); }
    finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}
function sameIdentity(record: RecordState, input: Omit<Identity, 'signal'>): boolean {
    return record.attachmentId === input.attachmentId && record.allocationId === input.allocationId && record.objectKey === input.objectKey;
}
export function magic(prefix: Buffer, suffix: Buffer, size: number): string | null {
    if (size >= 45 && prefix.length >= 29 && prefix.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
        && prefix.readUInt32BE(8) === 13 && prefix.subarray(12, 16).toString('ascii') === 'IHDR'
        && prefix.readUInt32BE(16) > 0 && prefix.readUInt32BE(20) > 0
        && suffix.subarray(-12).equals(Buffer.from('0000000049454e44ae426082', 'hex'))) return 'image/png';
    if (size >= 4 && prefix[0] === 0xff && prefix[1] === 0xd8 && prefix[2] === 0xff
        && suffix.subarray(-2).equals(Buffer.from([0xff, 0xd9]))) return 'image/jpeg';
    if (size >= 14 && /^%PDF-[12]\.[0-9]/.test(prefix.toString('ascii')) && /%%EOF[\t\r\n ]*$/.test(suffix.toString('ascii'))) return 'application/pdf';
    return null;
}

/** Private single-host filesystem custody. Stale operation locks require an explicit operator reconciliation. */
export function createMobileLocalAttachmentProvider(options: MobileLocalAttachmentOptions): {
    provider: MobileMultipartProvider;
    authorizePart(input: Omit<MobileLocalPartInput, 'body' | 'signal'>): void;
    receivePart(input: MobileLocalPartInput): Promise<{ etag: string }>;
    openRead: MobileLocalObjectReader;
} {
    assertOwned(fs.lstatSync(options.storageRoot), 0o700, true);
    const root = fs.realpathSync(options.storageRoot);
    const base = new URL(options.uploadBaseUrl);
    if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash
        || Buffer.byteLength(options.capabilitySecret) < 32 || !Number.isSafeInteger(options.maxFileBytes)
        || options.maxFileBytes < 1 || options.maxFileBytes > 10 * 1024 * 1024) failure('MOBILE_LOCAL_CONFIGURATION_INVALID');
    const now = options.now ?? (() => new Date());
    async function budget<T>(additionalBytes: number, operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
        const guarded = async () => { aborted(signal); return operation(); };
        return options.withWriteBudget ? options.withWriteBudget(additionalBytes, guarded, signal) : guarded();
    }
    const allocations = path.join(root, 'allocations'); const objects = path.join(root, 'objects');
    for (const directory of [allocations, objects]) {
        try { fs.mkdirSync(directory, { mode: 0o700 }); syncDirectory(root); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
        assertOwned(fs.lstatSync(directory), 0o700, true);
    }
    function storageGuard(): void {
        assertOwned(fs.lstatSync(root), 0o700, true);
        if (fs.realpathSync(root) !== root) failure('MOBILE_LOCAL_STORAGE_UNSAFE');
        assertOwned(fs.lstatSync(allocations), 0o700, true); assertOwned(fs.lstatSync(objects), 0o700, true);
    }
    function directory(id: string): string { if (!HEX.test(id)) failure('MOBILE_LOCAL_UPLOAD_INVALID'); return path.join(allocations, id); }
    function record(id: string): RecordState | null {
        storageGuard(); const dir = directory(id);
        try { assertOwned(fs.lstatSync(dir), 0o700, true); } catch (error) { if (missing(error)) return null; throw error; }
        let value: RecordState;
        try { value = JSON.parse(readPrivate(path.join(dir, 'record.json'), 4096).toString('utf8')) as RecordState; }
        catch (error) {
            if (missing(error) || error instanceof SyntaxError) failure('MOBILE_LOCAL_ALLOCATION_AMBIGUOUS');
            throw error;
        }
        assertIdentity(value);
        if (value.version !== 1 || value.uploadId !== id || uploadId(value.allocationId) !== id
            || !['image/png', 'image/jpeg', 'application/pdf'].includes(value.mimeType)
            || !Number.isSafeInteger(value.byteSize) || value.byteSize < 1 || value.byteSize > options.maxFileBytes
            || !Number.isSafeInteger(value.partSize) || value.partSize < 1 || value.partSize > MAX_PART_BYTES
            || Math.ceil(value.byteSize / value.partSize) > 10000 || !Number.isSafeInteger(value.expiresAt)
            || !['MULTIPART', 'OBJECT', 'ABSENT'].includes(value.state)) failure('MOBILE_LOCAL_ALLOCATION_AMBIGUOUS');
        const claim = JSON.parse(readPrivate(path.join(objects, `${value.objectKey.slice('mobile-private/'.length)}.owner`), 1024).toString('utf8')) as Identity;
        if (!sameIdentity(value, claim)) failure('MOBILE_LOCAL_OWNERSHIP_MISMATCH');
        try {
            const absent = readPrivate(path.join(dir, 'absent'), 0);
            if (absent.length !== 0) failure('MOBILE_LOCAL_ALLOCATION_AMBIGUOUS');
            value.state = 'ABSENT';
        } catch (error) { if (!missing(error)) throw error; }
        if (value.state !== 'ABSENT') {
            try {
                readPrivate(path.join(dir, 'completed'), 0);
                const stat = fs.lstatSync(path.join(objects, value.objectKey.slice('mobile-private/'.length)));
                assertOwned(stat, 0o600, false);
                if (stat.size !== value.byteSize) failure('MOBILE_LOCAL_ALLOCATION_AMBIGUOUS');
                value.state = 'OBJECT';
            } catch (error) {
                if (!missing(error)) throw error;
                if (fs.existsSync(path.join(dir, 'completed'))) failure('MOBILE_LOCAL_ALLOCATION_AMBIGUOUS');
            }
        }
        return value;
    }
    function validate(input: MobileMultipartInitializationInput): void {
        assertIdentity(input); aborted(input.signal);
        const count = Math.ceil(input.byteSize / input.partSize);
        if (!['image/png', 'image/jpeg', 'application/pdf'].includes(input.mimeType)
            || !Number.isSafeInteger(input.byteSize) || input.byteSize < 1 || input.byteSize > options.maxFileBytes
            || !Number.isSafeInteger(input.partSize) || input.partSize < 1 || input.partSize > MAX_PART_BYTES
            || count > 10000 || input.parts.length !== count || input.parts.some((part, index) => {
                const start = index * input.partSize; const end = Math.min(input.byteSize, start + input.partSize);
                return part.partNumber !== index + 1 || part.byteStart !== start || part.byteEndExclusive !== end || part.byteLength !== end - start;
            })) failure('MOBILE_LOCAL_MANIFEST_INVALID');
    }
    function capability(rec: RecordState, number: number): string {
        return crypto.createHmac('sha256', options.capabilitySecret).update([
            'mobile-local-put-v1', `/${rec.objectKey}`, rec.uploadId, String(number), String(rec.expiresAt), rec.mimeType,
            `bytes ${(number - 1) * rec.partSize}-${Math.min(rec.byteSize, number * rec.partSize) - 1}/${rec.byteSize}`,
        ].join('\0')).digest('base64url');
    }
    function initialized(rec: RecordState): MobileMultipartInitialization {
        return {
            uploadId: rec.uploadId, expiresAt: new Date(rec.expiresAt * 1000),
            parts: Array.from({ length: Math.ceil(rec.byteSize / rec.partSize) }, (_, index) => {
                const number = index + 1; const url = new URL(`/${rec.objectKey}`, base);
                url.searchParams.set('upload', rec.uploadId); url.searchParams.set('part', String(number));
                url.searchParams.set('expires', String(rec.expiresAt)); url.searchParams.set('cap', capability(rec, number));
                return { partNumber: number, url: url.toString(), headers: {
                    'content-type': rec.mimeType,
                    'content-range': `bytes ${index * rec.partSize}-${Math.min(rec.byteSize, number * rec.partSize) - 1}/${rec.byteSize}`,
                } };
            }),
        };
    }
    async function serial<T>(id: string, operation: () => Promise<T> | T): Promise<T> {
        const key = `${root}/${id}`; const previous = queues.get(key) ?? Promise.resolve();
        const current = previous.catch(() => undefined).then(operation); queues.set(key, current);
        try { return await current; } finally { if (queues.get(key) === current) queues.delete(key); }
    }
    async function locked<T>(id: string, operation: () => Promise<T> | T): Promise<T> {
        return serial(id, async () => {
            storageGuard(); assertOwned(fs.lstatSync(directory(id)), 0o700, true);
            const lock = path.join(directory(id), 'operation.lock');
            try { writePrivate(lock, ''); syncDirectory(directory(id)); }
            catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') failure('MOBILE_LOCAL_ALLOCATION_AMBIGUOUS'); throw error; }
            try { return await operation(); }
            finally { fs.unlinkSync(lock); syncDirectory(directory(id)); }
        });
    }
    function owned(rec: RecordState, input: Identity): void {
        assertIdentity(input); aborted(input.signal); if (!sameIdentity(rec, input)) failure('MOBILE_LOCAL_OWNERSHIP_MISMATCH');
        const claim = JSON.parse(readPrivate(`${objectPath(rec)}.owner`, 1024).toString('utf8')) as Identity;
        if (!sameIdentity(rec, claim)) failure('MOBILE_LOCAL_OWNERSHIP_MISMATCH');
    }
    function objectPath(rec: RecordState): string { return path.join(objects, rec.objectKey.slice('mobile-private/'.length)); }
    function physical(rec: RecordState): 'ABSENT' | 'MULTIPART' | 'OBJECT' {
        try { assertOwned(fs.lstatSync(objectPath(rec)), 0o600, false); return 'OBJECT'; }
        catch (error) { if (!missing(error)) throw error; }
        const entries = fs.readdirSync(directory(rec.uploadId));
        if (entries.some((name) => !['record.json', 'operation.lock', 'absent', 'completed'].includes(name))) return 'MULTIPART';
        return rec.state === 'ABSENT' ? 'ABSENT' : 'MULTIPART';
    }
    function assertNoObjectCollision(input: Identity): void {
        const target = path.join(objects, input.objectKey.slice('mobile-private/'.length));
        try { fs.lstatSync(target); failure('MOBILE_LOCAL_ALLOCATION_AMBIGUOUS'); } catch (error) { if (!missing(error)) throw error; }
        try { fs.lstatSync(`${target}.owner`); failure('MOBILE_LOCAL_ALLOCATION_AMBIGUOUS'); } catch (error) { if (!missing(error)) throw error; }
    }
    function verifyParts(rec: RecordState, parts: Array<{ partNumber: number; etag: string }>, signal?: AbortSignal, out?: number) {
        const count = Math.ceil(rec.byteSize / rec.partSize);
        if (parts.length !== count) throw new MobileMultipartCompletionConflictError();
        const digest = crypto.createHash('sha256'); let total = 0; let prefix = Buffer.alloc(0); let suffix = Buffer.alloc(0);
        try {
            for (let index = 0; index < count; index += 1) {
                aborted(signal); const supplied = parts[index];
                if (supplied?.partNumber !== index + 1) throw new MobileMultipartCompletionConflictError();
                const bytes = readPrivate(path.join(directory(rec.uploadId), `part-${index + 1}.bin`), MAX_PART_BYTES);
                try {
                    if (bytes.length !== Math.min(rec.partSize, rec.byteSize - index * rec.partSize)
                        || !equal(`"${hash(bytes)}"`, supplied.etag)) throw new MobileMultipartCompletionConflictError();
                    digest.update(bytes); if (out !== undefined) fs.writeFileSync(out, bytes); total += bytes.length;
                    if (prefix.length < 32) prefix = Buffer.concat([prefix, bytes.subarray(0, 32 - prefix.length)]);
                    suffix = Buffer.concat([suffix, bytes.subarray(-1024)]).subarray(-1024);
                } finally { bytes.fill(0); }
            }
            aborted(signal); const detectedMimeType = magic(prefix, suffix, total); const sha256 = digest.digest('hex');
            if (total !== rec.byteSize || detectedMimeType !== rec.mimeType) throw new MobileMultipartCompletionConflictError();
            return { byteSize: total, sha256, detectedMimeType, magicBytesVerified: true };
        } finally { prefix.fill(0); suffix.fill(0); }
    }
    const provider: MobileMultipartProvider = {
        async recoverInitialization(input) {
            validate(input); const id = uploadId(input.allocationId);
            try {
                if (fs.existsSync(path.join(directory(id), 'operation.lock'))) return { status: 'AMBIGUOUS' };
                const rec = record(id);
                if (!rec) { assertNoObjectCollision(input); return { status: 'ABSENT' }; }
                if (!sameIdentity(rec, input) || rec.mimeType !== input.mimeType || rec.byteSize !== input.byteSize || rec.partSize !== input.partSize || rec.state === 'ABSENT') return { status: 'AMBIGUOUS' };
                return await locked(id, () => {
                    const latest = record(id); if (!latest || latest.state === 'ABSENT') return { status: 'AMBIGUOUS' as const };
                    aborted(input.signal);
                    if (latest.expiresAt * 1000 <= now().getTime()) {
                        return budget(4096, async () => {
                            latest.expiresAt = Math.floor((now().getTime() + TTL_MS) / 1000); replaceRecord(directory(id), latest);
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
                const existing = record(id);
                if (existing) {
                    if (!sameIdentity(existing, input) || existing.mimeType !== input.mimeType || existing.byteSize !== input.byteSize
                        || existing.partSize !== input.partSize || existing.state === 'ABSENT'
                        || fs.existsSync(path.join(directory(id), 'operation.lock')) || existing.expiresAt * 1000 <= now().getTime()) failure('MOBILE_LOCAL_ALLOCATION_AMBIGUOUS');
                    return initialized(existing);
                }
                return budget(8192, async () => {
                storageGuard(); assertNoObjectCollision(input);
                try { fs.mkdirSync(directory(id), { mode: 0o700 }); syncDirectory(allocations); }
                catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') failure('MOBILE_LOCAL_ALLOCATION_AMBIGUOUS'); throw error; }
                const rec: RecordState = { version: 1, attachmentId: input.attachmentId, allocationId: input.allocationId,
                    objectKey: input.objectKey, uploadId: id, mimeType: input.mimeType, byteSize: input.byteSize,
                    partSize: input.partSize, expiresAt: Math.floor((now().getTime() + TTL_MS) / 1000), state: 'MULTIPART' };
                writePrivate(`${objectPath(rec)}.owner`, JSON.stringify({ attachmentId: rec.attachmentId, allocationId: rec.allocationId, objectKey: rec.objectKey }));
                syncDirectory(objects);
                writePrivate(path.join(directory(id), 'record.json'), JSON.stringify(rec)); syncDirectory(directory(id));
                return initialized(rec);
                }, input.signal);
            });
        },
        async complete(input) {
            assertIdentity(input); aborted(input.signal);
            if (input.uploadId !== uploadId(input.allocationId)) failure('MOBILE_LOCAL_OWNERSHIP_MISMATCH');
            return locked(input.uploadId, async () => {
                const rec = record(input.uploadId); if (!rec) failure('MOBILE_LOCAL_ALLOCATION_AMBIGUOUS'); owned(rec, input);
                if (rec.state === 'ABSENT') failure('MOBILE_LOCAL_ALLOCATION_AMBIGUOUS');
                const count = Math.ceil(rec.byteSize / rec.partSize);
                if (input.parts.length !== count) throw new MobileMultipartCompletionConflictError();
                let exists = false;
                try { assertOwned(fs.lstatSync(objectPath(rec)), 0o600, false); exists = true; }
                catch (error) { if (!missing(error)) throw error; }
                if (exists) {
                    return budget(0, async () => {
                        const observed = verifyParts(rec, input.parts, input.signal);
                        const existing = readPrivate(objectPath(rec), options.maxFileBytes);
                        try {
                            if (existing.length !== observed.byteSize || !equal(hash(existing), observed.sha256)
                                || magic(existing.subarray(0, 32), existing.subarray(-1024), existing.length) !== observed.detectedMimeType) throw new MobileMultipartCompletionConflictError();
                        } finally { existing.fill(0); }
                        aborted(input.signal);
                        if (rec.state !== 'OBJECT') markCompleted(rec.uploadId);
                        return observed;
                    }, input.signal);
                }
                return budget(rec.byteSize + 4096, async () => {
                const temporary = path.join(directory(rec.uploadId), `.object-${crypto.randomBytes(16).toString('hex')}`);
                const out = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
                try {
                    const observed = verifyParts(rec, input.parts, input.signal, out);
                    aborted(input.signal); fs.fsyncSync(out);
                    try { fs.linkSync(temporary, objectPath(rec)); syncDirectory(objects); }
                    catch (error) {
                        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
                        const existing = readPrivate(objectPath(rec), options.maxFileBytes);
                        try { if (existing.length !== observed.byteSize || !equal(hash(existing), observed.sha256)) throw new MobileMultipartCompletionConflictError(); }
                        finally { existing.fill(0); }
                    }
                    rec.state = 'OBJECT'; replaceRecord(directory(rec.uploadId), rec);
                    return observed;
                } finally { fs.closeSync(out); fs.unlinkSync(temporary); syncDirectory(directory(rec.uploadId)); }
                }, input.signal);
            });
        },
        async abort(input) {
            assertIdentity(input); aborted(input.signal); const id = uploadId(input.allocationId);
            if (input.uploadId && input.uploadId !== id) failure('MOBILE_LOCAL_OWNERSHIP_MISMATCH');
            const rec = record(id); if (!rec) { assertNoObjectCollision(input); return 'ABSENT'; }
            return locked(id, () => budget(0, async () => {
                owned(rec, input);
                for (const name of fs.readdirSync(directory(id))) {
                    if (['record.json', 'operation.lock', 'absent', 'completed'].includes(name)) continue;
                    if (!/^part-[1-9][0-9]*\.bin$/.test(name)) failure('MOBILE_LOCAL_ALLOCATION_AMBIGUOUS');
                    const target = path.join(directory(id), name); assertOwned(fs.lstatSync(target), 0o600, false); fs.unlinkSync(target);
                }
                if (physical(rec) !== 'OBJECT') {
                    markAbsent(id); rec.state = 'ABSENT';
                }
                return physical(rec);
            }, input.signal));
        },
        async delete(input) {
            assertIdentity(input); aborted(input.signal); const id = uploadId(input.allocationId); const rec = record(id);
            if (!rec) { assertNoObjectCollision(input); return 'ABSENT'; }
            return locked(id, () => budget(0, async () => {
                owned(rec, input);
                try { assertOwned(fs.lstatSync(objectPath(rec)), 0o600, false); fs.unlinkSync(objectPath(rec)); syncDirectory(objects); }
                catch (error) { if (!missing(error)) throw error; }
                for (const name of fs.readdirSync(directory(id))) {
                    if (['record.json', 'operation.lock', 'absent', 'completed'].includes(name)) continue;
                    if (!/^part-[1-9][0-9]*\.bin$/.test(name)) failure('MOBILE_LOCAL_ALLOCATION_AMBIGUOUS');
                    const target = path.join(directory(id), name); assertOwned(fs.lstatSync(target), 0o600, false); fs.unlinkSync(target);
                }
                markAbsent(id); rec.state = 'ABSENT'; return physical(rec);
            }, input.signal));
        },
        async reconcile(input) {
            assertIdentity(input); aborted(input.signal); const id = uploadId(input.allocationId); const rec = record(id);
            if (!rec) { assertNoObjectCollision(input); return 'ABSENT'; }
            return locked(id, () => { owned(rec, input); return physical(rec); });
        },
    };
    function markAbsent(id: string): void {
        const marker = path.join(directory(id), 'absent');
        try { writePrivate(marker, ''); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; readPrivate(marker, 0); }
        syncDirectory(directory(id));
    }
    function markCompleted(id: string): void {
        const marker = path.join(directory(id), 'completed');
        try { writePrivate(marker, ''); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; readPrivate(marker, 0); }
        syncDirectory(directory(id));
    }
    function authorized(input: Omit<MobileLocalPartInput, 'body' | 'signal'>): { id: string; rec: RecordState; number: number; byteLength: number } {
        const keys = [...input.query.keys()];
        if (keys.length !== 4 || new Set(keys).size !== 4 || keys.some((key) => !['upload', 'part', 'expires', 'cap'].includes(key))) failure('MOBILE_LOCAL_CAPABILITY_INVALID');
        const id = input.query.get('upload') ?? ''; const numberText = input.query.get('part') ?? '';
        if (!HEX.test(id) || !/^[1-9][0-9]{0,4}$/.test(numberText)) failure('MOBILE_LOCAL_CAPABILITY_INVALID');
            const rec = record(id); if (!rec || rec.state !== 'MULTIPART') failure('MOBILE_LOCAL_CAPABILITY_INVALID');
            const number = Number(numberText); const start = (number - 1) * rec.partSize; const end = Math.min(rec.byteSize, start + rec.partSize);
            if (number > Math.ceil(rec.byteSize / rec.partSize) || input.pathname !== `/${rec.objectKey}`
                || input.query.get('expires') !== String(rec.expiresAt) || rec.expiresAt * 1000 <= now().getTime()
                || !equal(input.query.get('cap') ?? '', capability(rec, number))
                || input.headers['content-type'] !== rec.mimeType || input.headers['content-range'] !== `bytes ${start}-${end - 1}/${rec.byteSize}`
                || input.headers['content-encoding'] || input.headers['content-length'] !== String(end - start)
                || input.headers['transfer-encoding']) failure('MOBILE_LOCAL_CAPABILITY_INVALID');
        return { id, rec, number, byteLength: end - start };
    }
    function authorizePart(input: Omit<MobileLocalPartInput, 'body' | 'signal'>): void {
        authorized(input);
    }
    async function receivePart(input: MobileLocalPartInput): Promise<{ etag: string }> {
        aborted(input.signal);
        const first = authorized(input);
        return locked(first.id, () => {
            const { id, number, byteLength } = authorized(input);
            if (!Buffer.isBuffer(input.body) || input.body.length !== byteLength) failure('MOBILE_LOCAL_CAPABILITY_INVALID');
            aborted(input.signal);
            const finalPath = path.join(directory(id), `part-${number}.bin`); const etag = `"${hash(input.body)}"`;
            let exists = false;
            try { assertOwned(fs.lstatSync(finalPath), 0o600, false); exists = true; }
            catch (error) { if (!missing(error)) throw error; }
            if (exists) {
                return budget(0, async () => {
                    const prior = readPrivate(finalPath, MAX_PART_BYTES);
                    try { if (prior.length !== input.body.length || !equal(`"${hash(prior)}"`, etag)) throw new MobileMultipartCompletionConflictError(); }
                    finally { prior.fill(0); }
                    return { etag };
                }, input.signal);
            }
            return budget(input.body.length, async () => {
            const temporary = path.join(directory(id), `.part-${crypto.randomBytes(16).toString('hex')}`);
            writePrivate(temporary, input.body);
            try {
                try { fs.linkSync(temporary, finalPath); syncDirectory(directory(id)); }
                catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
                    const prior = readPrivate(finalPath, MAX_PART_BYTES);
                    try { if (prior.length !== input.body.length || !equal(`"${hash(prior)}"`, etag)) throw new MobileMultipartCompletionConflictError(); }
                    finally { prior.fill(0); }
                }
                return { etag };
            } finally { fs.unlinkSync(temporary); syncDirectory(directory(id)); }
            }, input.signal);
        });
    }
    const openRead: MobileLocalObjectReader = async (input) => {
        aborted(input.signal); storageGuard();
        if (!UUID.test(input.attachmentId) || !OBJECT.test(input.objectKey)) failure('MOBILE_LOCAL_IDENTITY_INVALID');
        const target = path.join(objects, input.objectKey.slice('mobile-private/'.length));
        const claim = JSON.parse(readPrivate(`${target}.owner`, 1024).toString('utf8')) as Identity;
        assertIdentity(claim);
        if (claim.attachmentId !== input.attachmentId || claim.objectKey !== input.objectKey) failure('MOBILE_LOCAL_OWNERSHIP_MISMATCH');
        const matched = record(uploadId(claim.allocationId));
        if (!matched || !sameIdentity(matched, claim) || matched.state !== 'OBJECT'
            || fs.existsSync(path.join(directory(matched.uploadId), 'operation.lock'))) failure('MOBILE_LOCAL_OWNERSHIP_MISMATCH');
        const fd = fs.openSync(objectPath(matched), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
        try {
            const stat = fs.fstatSync(fd); assertOwned(stat, 0o600, false);
            if (stat.size !== matched.byteSize || stat.size > options.maxFileBytes) failure('MOBILE_LOCAL_STORAGE_INVALID');
            aborted(input.signal);
            const body = fs.createReadStream(objectPath(matched), { fd, autoClose: true, start: 0, end: stat.size - 1, signal: input.signal });
            return { body, byteSize: stat.size };
        } catch (error) { fs.closeSync(fd); throw error; }
    };
    return { provider, authorizePart, receivePart, openRead };
}
