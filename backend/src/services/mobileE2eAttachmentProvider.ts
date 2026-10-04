import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { MobileMultipartCompletionConflictError } from './mobileAttachmentProviderErrors';
import type {
    MobileAttachmentProviderReconciliation,
    MobileMalwareScanner,
    MobileMultipartInitialization,
    MobileMultipartInitializationInput,
    MobileMultipartProvider,
} from './mobileAttachmentService';

const UPLOAD_ID_PATTERN = /^[0-9a-f]{64}$/;
const OBJECT_KEY_PATTERN = /^mobile-private\/[0-9a-f]{64}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_PARTS = 10_000;
const UPLOAD_TTL_MS = 10 * 60_000;

type AllocationRecord = {
    schemaVersion: 2;
    runNonce: string;
    attachmentId: string;
    allocationId: string;
    objectKey: string;
    uploadId: string;
    mimeType: string;
    byteSize: number;
    partSize: number;
    partCount: number;
    manifestHash: string;
    expiresAt: string;
};

export type MobileE2eAttachmentProviderOptions = {
    runNonce: string;
    storageRoot: string;
    uploadBaseUrl: string;
    capabilitySecret: string;
    now?: () => Date;
};

function safeEqual(left: string, right: string): boolean {
    const a = Buffer.from(left);
    const b = Buffer.from(right);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function mobileE2eUploadCapability(input: {
    secret: string;
    runNonce: string;
    pathname: string;
    uploadId: string;
    partNumber: number;
    expiresAtSeconds: number;
}): string {
    return crypto.createHmac('sha256', input.secret).update([
        'PUT',
        input.runNonce,
        input.pathname,
        input.uploadId,
        String(input.partNumber),
        String(input.expiresAtSeconds),
    ].join('\u0000')).digest('base64url');
}

function assertIdentifier(value: string, pattern: RegExp, label: string): void {
    if (!pattern.test(value)) throw new Error(`Invalid disposable attachment ${label}`);
}

function assertOwnedDirectory(directory: string): string {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o700) {
        throw new Error('Disposable attachment storage must be a non-symlink 0700 directory');
    }
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
        throw new Error('Disposable attachment storage must be owned by the current user');
    }
    return fs.realpathSync(directory);
}

function assertChild(root: string, candidate: string): string {
    const resolved = path.resolve(candidate);
    const relative = path.relative(root, resolved);
    if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) {
        throw new Error('Disposable attachment path escaped its run storage');
    }
    return resolved;
}

function ensurePrivateDirectory(root: string, directory: string): string {
    const safe = assertChild(root, directory);
    fs.mkdirSync(safe, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(safe);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Disposable attachment directory is unsafe');
    fs.chmodSync(safe, 0o700);
    return safe;
}

function writePrivateJson(filePath: string, value: unknown): void {
    const descriptor = fs.openSync(filePath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try {
        fs.writeFileSync(descriptor, `${JSON.stringify(value)}\n`, 'utf8');
        fs.fsyncSync(descriptor);
    } finally {
        fs.closeSync(descriptor);
    }
}

function replacePrivateJson(filePath: string, value: unknown): void {
    const directory = path.dirname(filePath);
    const temporary = path.join(directory, `.allocation.${crypto.randomBytes(12).toString('hex')}.tmp`);
    writePrivateJson(temporary, value);
    fs.renameSync(temporary, filePath);
    const directoryDescriptor = fs.openSync(directory, fs.constants.O_RDONLY);
    try { fs.fsyncSync(directoryDescriptor); } finally { fs.closeSync(directoryDescriptor); }
}

function manifestHash(byteSize: number, partSize: number, partCount: number): string {
    return crypto.createHash('sha256').update([
        'mobile-multipart-manifest-v2', String(byteSize), String(partSize), String(partCount),
    ].join('\u0000')).digest('hex');
}

function readAllocation(root: string, uploadId: string): AllocationRecord | null {
    assertIdentifier(uploadId, UPLOAD_ID_PATTERN, 'upload ID');
    const allocationPath = assertChild(root, path.join(root, 'uploads', uploadId, 'allocation.json'));
    try {
        const stat = fs.lstatSync(allocationPath);
        if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o600) throw new Error('unsafe allocation');
        const value = JSON.parse(fs.readFileSync(allocationPath, 'utf8')) as AllocationRecord;
        return value;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
}

function allocationMatches(record: AllocationRecord, input: MobileMultipartInitializationInput, runNonce: string): boolean {
    const expectedCount = Math.ceil(input.byteSize / input.partSize);
    return record.schemaVersion === 2
        && record.runNonce === runNonce
        && record.attachmentId === input.attachmentId
        && record.allocationId === input.allocationId
        && record.objectKey === input.objectKey
        && record.mimeType === input.mimeType
        && record.byteSize === input.byteSize
        && record.partSize === input.partSize
        && record.partCount === expectedCount
        && record.manifestHash === manifestHash(input.byteSize, input.partSize, expectedCount)
        && input.parts.length === expectedCount
        && input.parts.every((part, index) => {
            const byteStart = index * input.partSize;
            const byteEndExclusive = Math.min(input.byteSize, byteStart + input.partSize);
            return part.partNumber === index + 1
                && part.byteStart === byteStart
                && part.byteEndExclusive === byteEndExclusive
                && part.byteLength === byteEndExclusive - byteStart;
        })
        && Number.isFinite(Date.parse(record.expiresAt));
}

function detectMimeType(bytes: Buffer): string | null {
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
    if (bytes.length >= 5 && bytes.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
    if (bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp') return 'video/mp4';
    return null;
}

function removeExactTree(root: string, target: string): void {
    const safe = assertChild(root, target);
    try {
        const stat = fs.lstatSync(safe);
        if (stat.isSymbolicLink()) throw new Error('Refusing to remove a symlinked disposable attachment path');
        fs.rmSync(safe, { recursive: true, force: false });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
}

function allocationToInitialization(
    record: AllocationRecord,
    uploadBaseUrl: string,
    secret: string,
): MobileMultipartInitialization {
    const expiresAt = new Date(record.expiresAt);
    const expiresAtSeconds = Math.floor(expiresAt.getTime() / 1_000);
    const count = record.partCount;
    if (count < 1 || count > MAX_PARTS) throw new Error('Disposable attachment part count is invalid');
    const pathname = `/${record.objectKey}`;
    return {
        uploadId: record.uploadId,
        expiresAt,
        parts: Array.from({ length: count }, (_, index) => {
            const partNumber = index + 1;
            const byteStart = index * record.partSize;
            const byteEndExclusive = Math.min(record.byteSize, byteStart + record.partSize);
            const capability = mobileE2eUploadCapability({
                secret,
                runNonce: record.runNonce,
                pathname,
                uploadId: record.uploadId,
                partNumber,
                expiresAtSeconds,
            });
            const url = new URL(pathname, uploadBaseUrl);
            url.searchParams.set('upload', record.uploadId);
            url.searchParams.set('part', String(partNumber));
            url.searchParams.set('expires', String(expiresAtSeconds));
            url.searchParams.set('cap', capability);
            return {
                partNumber,
                url: url.toString(),
                headers: {
                    'content-type': record.mimeType,
                    'content-range': `bytes ${byteStart}-${byteEndExclusive - 1}/${record.byteSize}`,
                },
            };
        }),
    };
}

export function createMobileE2eAttachmentProvider(options: MobileE2eAttachmentProviderOptions): {
    provider: MobileMultipartProvider;
    scanner: MobileMalwareScanner;
} {
    const root = assertOwnedDirectory(options.storageRoot);
    const baseUrl = new URL(options.uploadBaseUrl);
    if (baseUrl.protocol !== 'https:' || baseUrl.username || baseUrl.password || baseUrl.pathname !== '/' || baseUrl.search || baseUrl.hash) {
        throw new Error('Disposable attachment upload base URL must be a clean HTTPS origin');
    }
    if (!baseUrl.hostname.toLowerCase().endsWith('.local')) {
        throw new Error('Disposable attachment upload hostname must use an explicit .local name');
    }
    if (!/^[0-9a-f]{32,64}$/.test(options.runNonce) || Buffer.byteLength(options.capabilitySecret, 'utf8') < 32) {
        throw new Error('Disposable attachment run identity or capability secret is invalid');
    }
    ensurePrivateDirectory(root, path.join(root, 'uploads'));
    ensurePrivateDirectory(root, path.join(root, 'objects'));
    const now = options.now ?? (() => new Date());

    function validateInput(input: MobileMultipartInitializationInput): void {
        assertIdentifier(input.attachmentId, UUID_PATTERN, 'attachment ID');
        assertIdentifier(input.allocationId, UUID_PATTERN, 'allocation ID');
        assertIdentifier(input.objectKey, OBJECT_KEY_PATTERN, 'object key');
        if (!Number.isSafeInteger(input.byteSize) || input.byteSize < 1 || !Number.isSafeInteger(input.partSize) || input.partSize < 1) {
            throw new Error('Disposable attachment allocation size is invalid');
        }
        const expectedCount = Math.ceil(input.byteSize / input.partSize);
        if (expectedCount < 1 || expectedCount > MAX_PARTS) {
            throw new Error('Disposable attachment part count is invalid');
        }
        if (input.parts.length !== expectedCount || input.parts.some((part, index) => {
                const byteStart = index * input.partSize;
                const byteEndExclusive = Math.min(input.byteSize, byteStart + input.partSize);
                return part.partNumber !== index + 1 || part.byteStart !== byteStart
                    || part.byteEndExclusive !== byteEndExclusive
                    || part.byteLength !== byteEndExclusive - byteStart;
        })) {
            throw new Error('Disposable attachment range manifest is invalid');
        }
        if (input.signal.aborted) throw new Error('Disposable attachment allocation aborted');
    }

    const provider: MobileMultipartProvider = {
        async recoverInitialization(input) {
            validateInput(input);
            const uploadsRoot = assertChild(root, path.join(root, 'uploads'));
            for (const entry of fs.readdirSync(uploadsRoot, { withFileTypes: true })) {
                if (!entry.isDirectory() || !UPLOAD_ID_PATTERN.test(entry.name)) continue;
                const record = readAllocation(root, entry.name);
                if (record?.allocationId !== input.allocationId) continue;
                if (!allocationMatches(record, input, options.runNonce)) return { status: 'AMBIGUOUS' };
                if (new Date(record.expiresAt) <= now()) {
                    record.expiresAt = new Date(Math.floor((now().getTime() + UPLOAD_TTL_MS) / 1_000) * 1_000).toISOString();
                    replacePrivateJson(path.join(root, 'uploads', record.uploadId, 'allocation.json'), record);
                }
                return { status: 'FOUND', initialization: allocationToInitialization(record, baseUrl.toString(), options.capabilitySecret) };
            }
            return { status: 'ABSENT' };
        },

        async initialize(input) {
            validateInput(input);
            const uploadId = crypto.randomBytes(32).toString('hex');
            const uploadDirectory = ensurePrivateDirectory(root, path.join(root, 'uploads', uploadId));
            const expiresAt = new Date(Math.floor((now().getTime() + UPLOAD_TTL_MS) / 1_000) * 1_000);
            const record: AllocationRecord = {
                schemaVersion: 2,
                runNonce: options.runNonce,
                attachmentId: input.attachmentId,
                allocationId: input.allocationId,
                objectKey: input.objectKey,
                uploadId,
                mimeType: input.mimeType,
                byteSize: input.byteSize,
                partSize: input.partSize,
                partCount: input.parts.length,
                manifestHash: manifestHash(input.byteSize, input.partSize, input.parts.length),
                expiresAt: expiresAt.toISOString(),
            };
            writePrivateJson(path.join(uploadDirectory, 'allocation.json'), record);
            return allocationToInitialization(record, baseUrl.toString(), options.capabilitySecret);
        },

        async complete(input) {
            assertIdentifier(input.attachmentId, UUID_PATTERN, 'attachment ID');
            assertIdentifier(input.allocationId, UUID_PATTERN, 'allocation ID');
            assertIdentifier(input.objectKey, OBJECT_KEY_PATTERN, 'object key');
            assertIdentifier(input.uploadId, UPLOAD_ID_PATTERN, 'upload ID');
            if (input.signal?.aborted) throw new Error('Disposable attachment completion aborted');
            const record = readAllocation(root, input.uploadId);
            if (!record || record.runNonce !== options.runNonce || record.attachmentId !== input.attachmentId
                || record.allocationId !== input.allocationId || record.objectKey !== input.objectKey) {
                throw new Error('Disposable attachment allocation ownership mismatch');
            }
            if (new Date(record.expiresAt) <= now()) throw new Error('Disposable attachment allocation expired');
            const expectedCount = record.partCount;
            if (input.parts.length !== expectedCount) throw new MobileMultipartCompletionConflictError();
            const buffers: Buffer[] = [];
            for (let index = 0; index < expectedCount; index += 1) {
                const partNumber = index + 1;
                const supplied = input.parts[index];
                if (supplied?.partNumber !== partNumber) throw new MobileMultipartCompletionConflictError();
                const partPath = assertChild(root, path.join(root, 'uploads', input.uploadId, `part-${partNumber}.bin`));
                const stat = fs.lstatSync(partPath);
                if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o600) throw new Error('Disposable attachment part is unsafe');
                const bytes = fs.readFileSync(partPath);
                const expectedStart = index * record.partSize;
                const expectedEndExclusive = Math.min(record.byteSize, expectedStart + record.partSize);
                if (bytes.byteLength !== expectedEndExclusive - expectedStart) {
                    throw new MobileMultipartCompletionConflictError();
                }
                const etag = `"${crypto.createHash('sha256').update(bytes).digest('hex')}"`;
                if (!safeEqual(etag, supplied.etag)) throw new MobileMultipartCompletionConflictError();
                buffers.push(bytes);
            }
            const body = Buffer.concat(buffers);
            if (body.byteLength !== record.byteSize) throw new MobileMultipartCompletionConflictError();
            const sha256 = crypto.createHash('sha256').update(body).digest('hex');
            const detectedMimeType = detectMimeType(body) ?? 'application/octet-stream';
            const objectPath = assertChild(root, path.join(root, 'objects', input.objectKey));
            ensurePrivateDirectory(root, path.dirname(objectPath));
            const descriptor = fs.openSync(objectPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
            try {
                fs.writeFileSync(descriptor, body);
                fs.fsyncSync(descriptor);
            } finally {
                fs.closeSync(descriptor);
            }
            return {
                byteSize: body.byteLength,
                sha256,
                detectedMimeType,
                magicBytesVerified: detectedMimeType === record.mimeType,
            };
        },

        async abort(input) {
            assertIdentifier(input.allocationId, UUID_PATTERN, 'allocation ID');
            if (input.signal.aborted) throw new Error('Disposable attachment abort was cancelled');
            if (input.uploadId) {
                const record = readAllocation(root, input.uploadId);
                if (record && (record.runNonce !== options.runNonce || record.allocationId !== input.allocationId)) {
                    throw new Error('Disposable attachment abort ownership mismatch');
                }
                if (record) removeExactTree(root, path.join(root, 'uploads', input.uploadId));
            }
            return 'ABSENT';
        },

        async delete(input) {
            assertIdentifier(input.objectKey, OBJECT_KEY_PATTERN, 'object key');
            if (input.signal.aborted) throw new Error('Disposable attachment delete was cancelled');
            const objectPath = assertChild(root, path.join(root, 'objects', input.objectKey));
            try {
                const stat = fs.lstatSync(objectPath);
                if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Disposable attachment object is unsafe');
                fs.unlinkSync(objectPath);
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            }
            return 'ABSENT';
        },

        async reconcile(input): Promise<MobileAttachmentProviderReconciliation> {
            assertIdentifier(input.objectKey, OBJECT_KEY_PATTERN, 'object key');
            if (input.signal.aborted) throw new Error('Disposable attachment reconciliation was cancelled');
            const objectPath = assertChild(root, path.join(root, 'objects', input.objectKey));
            if (fs.existsSync(objectPath)) return 'OBJECT';
            const uploadsRoot = assertChild(root, path.join(root, 'uploads'));
            for (const entry of fs.readdirSync(uploadsRoot, { withFileTypes: true })) {
                if (!entry.isDirectory() || !UPLOAD_ID_PATTERN.test(entry.name)) continue;
                const record = readAllocation(root, entry.name);
                if (record?.allocationId === input.allocationId) return 'MULTIPART';
            }
            return 'ABSENT';
        },
    };

    const scanner: MobileMalwareScanner = {
        async scan(input) {
            if (input.signal.aborted) return 'UNAVAILABLE';
            assertIdentifier(input.objectKey, OBJECT_KEY_PATTERN, 'object key');
            const objectPath = assertChild(root, path.join(root, 'objects', input.objectKey));
            const stat = fs.lstatSync(objectPath);
            if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o600) return 'MALICIOUS';
            const bytes = fs.readFileSync(objectPath);
            const observed = crypto.createHash('sha256').update(bytes).digest('hex');
            if (!safeEqual(observed, input.sha256) || bytes.includes(Buffer.from('EICAR-STANDARD-ANTIVIRUS-TEST-FILE'))) return 'MALICIOUS';
            return 'CLEAN';
        },
    };

    return { provider, scanner };
}
