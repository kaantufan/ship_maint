import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '../config';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import {
    isProtectedStorageCategory,
    isProtectedStorageKey,
} from '../utils/protectedStorage';

/**
 * Storage service interface — abstracts file storage behind a common API.
 * Supports S3-compatible backends (AWS S3, Hetzner Object Storage, MinIO)
 * and local filesystem for development.
 */
export interface IStorageService {
    upload(tenantId: string, category: string, filename: string, buffer: Buffer, contentType: string): Promise<string>;
    write(key: string, buffer: Buffer, contentType: string, signal?: AbortSignal): Promise<void>;
    read(key: string, maxBytes: number, signal?: AbortSignal): Promise<Buffer>;
    getSignedUrl(key: string, expiresInSeconds?: number): Promise<string>;
    delete(key: string): Promise<void>;
    getFileSize(key: string): Promise<number>;
}

export class StorageObjectTooLargeError extends Error {
    constructor() {
        super('Stored object exceeds the allowed size');
        this.name = 'StorageObjectTooLargeError';
    }
}

function assertPositiveMaxBytes(maxBytes: number): void {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
        throw new Error('STORAGE_MAX_BYTES_INVALID');
    }
}

function storageAbortReason(signal: AbortSignal): Error {
    return signal.reason instanceof Error
        ? signal.reason
        : new Error('STORAGE_READ_ABORTED');
}

function throwIfStorageReadAborted(signal?: AbortSignal): void {
    if (signal?.aborted) throw storageAbortReason(signal);
}

async function awaitStorageRead<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise;
    throwIfStorageReadAborted(signal);
    let rejectAbort: ((reason: Error) => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
        rejectAbort = reject;
    });
    const onAbort = () => rejectAbort?.(storageAbortReason(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    try {
        return await Promise.race([promise, aborted]);
    } finally {
        signal.removeEventListener('abort', onAbort);
    }
}

const STORAGE_KEY_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/;

function assertStorageSegment(value: string): void {
    if (!STORAGE_KEY_SEGMENT.test(value)) {
        throw new Error('STORAGE_SEGMENT_INVALID');
    }
}

export function createStorageObjectKey(
    tenantId: string,
    category: string,
    filename: string,
): string {
    assertStorageSegment(tenantId);
    assertStorageSegment(category);
    const ext = path.extname(filename);
    return `${tenantId}/${category}/${crypto.randomUUID()}${ext}`;
}

export function assertTenantOwnedStorageKey(
    tenantId: string,
    key: string,
    expectedCategory?: string,
): void {
    assertStorageSegment(tenantId);
    const segments = key.split('/');
    if (
        Buffer.byteLength(key, 'utf8') > 1024
        || segments.length !== 3
        || segments[0] !== tenantId
        || segments.some((segment) => !STORAGE_KEY_SEGMENT.test(segment))
        || (expectedCategory !== undefined && segments[1] !== expectedCategory)
    ) {
        const error = new Error('STORAGE_OBJECT_KEY_SCOPE_INVALID');
        error.name = 'STORAGE_OBJECT_KEY_SCOPE_INVALID';
        throw error;
    }
}

/**
 * S3-compatible storage service.
 * Works with AWS S3, Hetzner Object Storage, MinIO, Cloudflare R2, etc.
 */
export class S3StorageService implements IStorageService {
    private client: S3Client;
    private bucket: string;

    constructor() {
        const s3Config = config.s3;
        if (
            !s3Config?.bucket
            || !s3Config?.region
            || !s3Config?.accessKeyId
            || !s3Config?.secretAccessKey
        ) {
            throw new Error('S3 storage configuration is required. Set S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY environment variables.');
        }

        this.bucket = s3Config.bucket;
        this.client = new S3Client({
            region: s3Config.region,
            endpoint: s3Config.endpoint || undefined,
            forcePathStyle: !!s3Config.endpoint, // Required for MinIO/Hetzner
            credentials: {
                accessKeyId: s3Config.accessKeyId,
                secretAccessKey: s3Config.secretAccessKey,
            },
        });
    }

    async upload(tenantId: string, category: string, filename: string, buffer: Buffer, contentType: string): Promise<string> {
        const key = createStorageObjectKey(tenantId, category, filename);

        await this.write(key, buffer, contentType);
        return key;
    }

    async write(key: string, buffer: Buffer, contentType: string, signal?: AbortSignal): Promise<void> {
        const [tenantId, category] = key.split('/');
        assertTenantOwnedStorageKey(tenantId, key, category);
        throwIfStorageReadAborted(signal);

        await this.client.send(new PutObjectCommand({
            Bucket: this.bucket,
            Key: key,
            Body: buffer,
            ContentType: contentType,
            // Presigned redirects do not transfer API response headers to the
            // final object response. Set object metadata so browsers/proxies also
            // receive the protected-media cache policy from S3/R2 itself.
            ...(isProtectedStorageCategory(category)
                ? { CacheControl: 'private, no-store' }
                : {}),
            // ServerSideEncryption: 'AES256', // Enable if supported
        }), signal ? { abortSignal: signal } : undefined);
        throwIfStorageReadAborted(signal);

    }

    async getSignedUrl(key: string, expiresInSeconds: number = 300): Promise<string> {
        const command = new GetObjectCommand({
            Bucket: this.bucket,
            Key: key,
            // Response overrides also protect objects uploaded before the
            // CacheControl metadata policy was introduced.
            ...(isProtectedStorageKey(key)
                ? { ResponseCacheControl: 'private, no-store' }
                : {}),
        });

        return getSignedUrl(this.client, command, { expiresIn: expiresInSeconds });
    }

    async read(key: string, maxBytes: number, signal?: AbortSignal): Promise<Buffer> {
        assertPositiveMaxBytes(maxBytes);
        throwIfStorageReadAborted(signal);
        const result = await this.client.send(new GetObjectCommand({
            Bucket: this.bucket,
            Key: key,
            // Request one byte beyond the public limit. A compliant S3 service
            // never sends an unbounded body, and the extra byte proves oversize.
            Range: `bytes=0-${maxBytes}`,
        }), signal ? { abortSignal: signal } : undefined);
        const destroyBody = () => {
            const body = result.Body as (typeof result.Body & { destroy?: () => void }) | undefined;
            body?.destroy?.();
        };
        if (signal?.aborted) {
            destroyBody();
            throw storageAbortReason(signal);
        }
        const totalSizeMatch = result.ContentRange?.match(/\/([0-9]+)$/);
        const totalSize = totalSizeMatch ? Number(totalSizeMatch[1]) : null;
        if (totalSize !== null && (!Number.isSafeInteger(totalSize) || totalSize > maxBytes)) {
            destroyBody();
            throw new StorageObjectTooLargeError();
        }
        if (typeof result.ContentLength === 'number' && result.ContentLength > maxBytes) {
            destroyBody();
            throw new StorageObjectTooLargeError();
        }
        if (!result.Body) {
            throw new Error('STORAGE_OBJECT_BODY_UNAVAILABLE');
        }
        const body = result.Body as typeof result.Body & {
            [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array | Buffer | string>;
            destroy?: () => void;
        };
        const onAbort = () => destroyBody();
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) onAbort();
        try {
            if (typeof body[Symbol.asyncIterator] === 'function') {
                const chunks: Buffer[] = [];
                let totalBytes = 0;
                for await (const chunk of body as AsyncIterable<Uint8Array | Buffer | string>) {
                    throwIfStorageReadAborted(signal);
                    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                    totalBytes += bytes.length;
                    if (totalBytes > maxBytes) {
                        destroyBody();
                        throw new StorageObjectTooLargeError();
                    }
                    chunks.push(bytes);
                }
                throwIfStorageReadAborted(signal);
                return Buffer.concat(chunks, totalBytes);
            }
            if (
                typeof result.ContentLength === 'number'
                && result.ContentLength <= maxBytes
                && typeof result.Body.transformToByteArray === 'function'
            ) {
                const bytes = Buffer.from(await awaitStorageRead(
                    result.Body.transformToByteArray(),
                    signal,
                ));
                if (bytes.length > maxBytes) throw new StorageObjectTooLargeError();
                throwIfStorageReadAborted(signal);
                return bytes;
            }
            throw new Error('STORAGE_OBJECT_BODY_UNAVAILABLE');
        } finally {
            signal?.removeEventListener('abort', onAbort);
        }
    }

    async delete(key: string): Promise<void> {
        await this.client.send(new DeleteObjectCommand({
            Bucket: this.bucket,
            Key: key,
        }));
    }

    async getFileSize(key: string): Promise<number> {
        const result = await this.client.send(new HeadObjectCommand({
            Bucket: this.bucket,
            Key: key,
        }));
        return result.ContentLength || 0;
    }
}

/**
 * Local filesystem storage service for development.
 * Stores files in uploads/{tenantId}/{category}/ directory.
 * Signed URLs are simulated using HMAC tokens with expiry.
 */
export class LocalStorageService implements IStorageService {
    private basePath: string;

    constructor() {
        this.basePath = path.isAbsolute(config.uploadDir)
            ? config.uploadDir
            : path.join(process.cwd(), config.uploadDir);
        
        // Ensure base directory exists
        if (!fs.existsSync(this.basePath)) {
            fs.mkdirSync(this.basePath, { recursive: true });
        }
    }

    private resolveKeyPath(key: string): string {
        if (!key || path.isAbsolute(key) || key.includes('\0')) {
            throw new Error('STORAGE_KEY_INVALID');
        }
        const fullPath = path.resolve(this.basePath, key);
        const baseResolved = path.resolve(this.basePath);
        if (!fullPath.startsWith(`${baseResolved}${path.sep}`)) {
            throw new Error('STORAGE_KEY_INVALID');
        }
        return fullPath;
    }

    async upload(tenantId: string, category: string, filename: string, buffer: Buffer, _contentType: string): Promise<string> {
        const key = createStorageObjectKey(tenantId, category, filename);

        await this.write(key, buffer, _contentType);
        return key;
    }

    async write(key: string, buffer: Buffer, _contentType: string, signal?: AbortSignal): Promise<void> {
        const [tenantId, category] = key.split('/');
        assertTenantOwnedStorageKey(tenantId, key, category);
        throwIfStorageReadAborted(signal);

        const fullPath = this.resolveKeyPath(key);
        const fullDir = path.dirname(fullPath);
        if (!fs.existsSync(fullDir)) {
            fs.mkdirSync(fullDir, { recursive: true });
        }
        if (fs.existsSync(fullPath) && fs.lstatSync(fullPath).isSymbolicLink()) {
            throw new Error('STORAGE_KEY_SYMLINK_REJECTED');
        }
        fs.writeFileSync(fullPath, buffer);
        throwIfStorageReadAborted(signal);
    }

    async getSignedUrl(key: string, expiresInSeconds: number = 300): Promise<string> {
        this.resolveKeyPath(key);
        // Generate a signed token for local download
        const expiry = Date.now() + expiresInSeconds * 1000;
        const payload = `${key}:${expiry}`;
        const signature = crypto
            .createHmac('sha256', getSignedUrlSecret())
            .update(payload)
            .digest('hex');

        return `/api/files/download?key=${encodeURIComponent(key)}&expires=${expiry}&sig=${signature}`;
    }

    async read(key: string, maxBytes: number, signal?: AbortSignal): Promise<Buffer> {
        assertPositiveMaxBytes(maxBytes);
        throwIfStorageReadAborted(signal);
        const fullPath = this.resolveKeyPath(key);
        const noFollow = (fs.constants as typeof fs.constants & { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;
        const descriptor = fs.openSync(fullPath, fs.constants.O_RDONLY | noFollow);
        try {
            const before = fs.fstatSync(descriptor);
            if (!before.isFile()) throw new Error('STORAGE_OBJECT_NOT_FILE');
            if (before.size > maxBytes) throw new StorageObjectTooLargeError();
            const value = Buffer.allocUnsafe(before.size);
            let offset = 0;
            while (offset < value.length) {
                throwIfStorageReadAborted(signal);
                const bytesRead = fs.readSync(descriptor, value, offset, value.length - offset, offset);
                if (bytesRead === 0) break;
                offset += bytesRead;
            }
            const after = fs.fstatSync(descriptor);
            if (after.size > maxBytes || after.size !== before.size || offset !== before.size) {
                throw new Error('STORAGE_OBJECT_CHANGED_DURING_READ');
            }
            throwIfStorageReadAborted(signal);
            return value;
        } finally {
            fs.closeSync(descriptor);
        }
    }

    async delete(key: string): Promise<void> {
        const fullPath = this.resolveKeyPath(key);
        if (fs.existsSync(fullPath)) {
            fs.unlinkSync(fullPath);
        }
    }

    async getFileSize(key: string): Promise<number> {
        const fullPath = this.resolveKeyPath(key);
        if (!fs.existsSync(fullPath)) return 0;
        const stats = fs.statSync(fullPath);
        return stats.size;
    }

    /**
     * Verify a signed URL token and return the file path if valid.
     *
     * P3-06 hardening (12 May 2026):
     *   - HMAC compare uses crypto.timingSafeEqual (was raw `!==` — timing-oracle risk)
     *   - Expiry parsed safely (NaN guard) + max-future-skew guard (anti replay-extension)
     *   - Secret rotated to SIGNED_URL_SECRET (falls back to JWT_SECRET so existing
     *     signed links keep working until env is updated)
     *   - Path traversal guard — final resolved path must stay inside basePath
     */
    verifyAndGetPath(key: string, expires: string, signature: string): string | null {
        // Expiry parsing — strict
        const expiry = parseInt(expires, 10);
        if (!Number.isFinite(expiry)) return null;
        if (Date.now() > expiry) return null;
        // Anti replay-extension: reject expiry more than 24h in the future
        if (expiry > Date.now() + 24 * 60 * 60 * 1000) return null;

        // Signature must be a hex string of the expected length (64 chars = sha256)
        if (typeof signature !== 'string' || !/^[a-f0-9]{64}$/i.test(signature)) {
            return null;
        }

        const payload = `${key}:${expiry}`;
        const expected = crypto
            .createHmac('sha256', getSignedUrlSecret())
            .update(payload)
            .digest('hex');

        // Constant-time compare — length already enforced by regex above, but
        // timingSafeEqual still requires identical buffer length.
        const sigBuf = Buffer.from(signature.toLowerCase(), 'hex');
        const expBuf = Buffer.from(expected, 'hex');
        if (sigBuf.length !== expBuf.length) return null;
        if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;

        // Path traversal guard — the resolved path must stay inside basePath.
        // Key normally looks like `<tenantId>/<category>/<uuid>.ext`; a key
        // containing `../` could escape basePath if path.join collapses it.
        let fullPath: string;
        try {
            fullPath = this.resolveKeyPath(key);
        } catch {
            return null;
        }

        if (!fs.existsSync(fullPath)) return null;

        return fullPath;
    }
}

/**
 * Get the secret used for signing/verifying local-storage signed URLs.
 * Uses a dedicated SIGNED_URL_SECRET in production so a file-link key can
 * never be reused as an authentication signing key. Non-production keeps the
 * historical fallback for local developer convenience only.
 */
function getSignedUrlSecret(): string {
    const secret = config.signedUrlSecret || (config.nodeEnv === 'production' ? '' : config.jwtSecret);
    if (!secret) throw new Error('SIGNED_URL_SECRET_REQUIRED');
    return secret;
}

/**
 * Factory: creates the appropriate storage service based on config.
 */
let storageInstance: IStorageService | null = null;

export function getStorageService(): IStorageService {
    if (storageInstance) return storageInstance;

    if (config.storageProvider === 's3') {
        storageInstance = new S3StorageService();
    } else if (config.storageProvider === 'local' && config.nodeEnv !== 'production') {
        storageInstance = new LocalStorageService();
    } else {
        throw new Error('STORAGE_PROVIDER_CONFIGURATION_INVALID');
    }

    return storageInstance;
}
